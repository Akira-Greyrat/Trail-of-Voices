"""Local novel import. Return plain text, ruby annotations and local raster images only."""
import hashlib
import html.entities
import posixpath
import re
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree as ET

from tts import check

HEAD = re.compile(
    r'^(?:第\s*[〇零一二三四五六七八九十百千万两壱弐参拾0-9０-９]+\s*[章节節卷巻話话回幕部篇編夜集]'
    r'|(?:序章|序言|序幕|終章|终章|尾声|尾聲|后记|後記|前言|番外|楔子|引子|プロローグ|エピローグ|あとがき|まえがき|幕間)(?=$|[\s:：・【「（])'
    r'|chapter\s+[0-9ivxlcdm]+\b)', re.I)
ENCODINGS = ('utf-8-sig', 'utf-16', 'utf-16-le', 'utf-16-be', 'gb18030', 'cp932', 'big5')


def heading(line, pattern):
    if not line or len(line) > 100:
        return False
    if not pattern:
        return bool(HEAD.match(line))
    before, number, after = pattern.partition('{n}')
    if not number:
        return line.startswith(before)
    return bool(re.match(re.escape(before) + r'[0-9０-９〇零一二三四五六七八九十百千万]+' + re.escape(after), line))


def plain(text, pattern):
    check(len(pattern) <= 48, '分章规则过长')
    title, lines, part = '', [], 1
    # Bound temporary memory even for a whole novel without chapter headings.
    for match in re.finditer(r'[^\n\r\u2028\u2029]+', text):
        line = match[0].strip()
        if not line:
            continue
        if heading(line, pattern):
            if lines or (title and part == 1):
                yield title or '开篇', lines or [dict(text=title)]
            title, lines, part = line, [], 1
        else:
            for i in range(0, len(line), 1800):
                if len(lines) == 600:
                    title = title or '正文'
                    yield title, lines
                    part += 1
                    lines = []
                lines.append(dict(text=line[i:i+1800]))
    if lines or title:
        yield title or '正文', lines or [dict(text=title)]


def decode(raw, encoding):
    check(encoding in ENCODINGS, '请选择文本编码')
    try:
        text = raw.decode(encoding)
    except UnicodeError:
        check(False, '无法按所选编码读取，请切换编码后重试')
    check('\x00' not in text, '检测到空字符，请检查文件和编码')
    return text


def tag(node):
    return node.tag.rsplit('}', 1)[-1].lower()


def contents(node):
    return ''.join(node.itertext()).strip() if node is not None else ''


def resolve(base, link):
    url = urlsplit(link)
    if url.scheme or url.netloc or not url.path:
        return ''
    return posixpath.normpath(posixpath.join(posixpath.dirname(base), unquote(url.path)))


def raster(data):
    if data.startswith(b'\xff\xd8\xff'):
        return 'jpeg'
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'png'
    if data[:6] in (b'GIF87a', b'GIF89a'):
        return 'gif'
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return 'webp'
    return ''


# Some Japanese editions use unlabelled bitmap gaiji, including inside ruby bases.
# Match verified image bytes only, never a publisher-specific filename or class.
GLYPHS = {
    '1e15e3712d74d704318c0fcbb1c800337b32f6e1d51d5681becf063db14e8405': '櫛',
    '89b649a525ecf4d665b932fb2eb38e4a91073d5569b8ec03c77a173482fd5816': '梗',
    '4f8a9b03a899a3d863677e6a4266015b3a8d37db8b2044af4f566ec783514e3e': '−',
}


def glyph_style(style):
    return bool(re.search(r'(?:^|;)\s*(?:width|height)\s*:\s*(?:0?\.[5-9]\d*|1(?:\.\d+)?)(?:r?em)\b',
                          style, re.I))


class Epub:
    def __init__(self, archive, images):
        self.zip, self.images = archive, images
        self.used, self.pictures = 0, {}
        check(len(archive.infolist()) <= 16000, 'EPUB 文件条目过多')
        container = self.xml('META-INF/container.xml')
        self.opf = next((n.get('full-path') for n in container.iter() if tag(n) == 'rootfile'), None)
        check(self.opf, '缺少 EPUB 书籍清单')
        package = self.xml(self.opf)
        self.title = next((contents(n) for n in package.iter() if tag(n) == 'title'), '')[:160]
        self.author = next((contents(n) for n in package.iter() if tag(n) == 'creator'), '')[:120]
        items = {n.get('id'): n for n in package.iter() if tag(n) == 'item' and n.get('id')}
        paths = {key: resolve(self.opf, item.get('href', '')) for key, item in items.items()}
        cover = next((n.get('content') for n in package.iter() if n.get('name') == 'cover'), '')
        self.cover = ''
        self.toc = {}
        self.glyphs = {}
        self.glyph_classes = set()
        nav, ncx = [], []
        for key, item in items.items():
            path = paths[key]
            props = item.get('properties', '').split()
            if item.get('media-type') == 'text/css' and path in archive.NameToInfo:
                if archive.getinfo(path).file_size <= 1024**2:
                    css = self.read(path, 1024**2).decode('utf8', 'ignore')
                    for rule in css.split('}'):
                        selectors, _, style = rule.partition('{')
                        if glyph_style(style):
                            self.glyph_classes.update(re.findall(r'\.([\w-]+)\s*(?=,|$)', selectors))
            if 'cover-image' in props or key == cover:
                self.cover = self.picture(path)
            if 'nav' in props:
                nav.append(path)
            elif item.get('media-type') == 'application/x-dtbncx+xml':
                ncx.append(path)
        self.order = [paths.get(n.get('idref'), '') for n in package.iter()
                      if tag(n) == 'itemref' and n.get('linear') != 'no']
        self.order = [path for path in self.order if path and path not in nav]
        check(self.order, '没有可阅读的章节')
        # Prefer the EPUB 3 table of contents. Never merge a second, legacy outline.
        for path in nav + ncx:
            self.navigation(path)
            if self.toc.keys() & set(self.order):
                break
            self.toc.clear()

    def read(self, name, limit):
        entry = self.zip.getinfo(name)
        check(not entry.flag_bits & 1, '不支持加密电子书')
        self.used += entry.file_size
        check(entry.file_size <= limit and self.used <= 384 * 1024**2, 'EPUB 解压内容过大')
        return self.zip.read(entry)

    def xml(self, name):
        raw = self.read(name, 12 * 1024**2)
        text = raw.decode('utf-16' if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else 'utf-8-sig')
        check('<!ENTITY' not in text and '\x00' not in text, '不支持自定义实体')
        # Some EPUB 2 files use XHTML named characters without an embedded DTD.
        text = re.sub(r'&([a-zA-Z][a-zA-Z0-9]+);',
                      lambda m: '&#%d;' % html.entities.name2codepoint[m[1]]
                      if m[1] in html.entities.name2codepoint else m[0], text)
        return ET.fromstring(text)

    def navigation(self, path):
        try:
            root = self.xml(path)
        except (KeyError, ET.ParseError):
            return
        navs = [n for n in root.iter() if tag(n) == 'nav']
        for node in root.iter():
            if tag(node) == 'nav':
                kind = node.get('{http://www.idpf.org/2007/ops}type', '')
                if not kind and (node.get('role') == 'doc-toc' or (len(navs) == 1 and not node.get('role'))):
                    kind = 'toc'
                if 'toc' in kind.split():
                    for a in node.iter():
                        if tag(a) == 'a':
                            self.link(path, a.get('href', ''), contents(a))
            elif tag(node) == 'navpoint':
                source = next((n.get('src') for n in node if tag(n) == 'content'), '')
                label = next((contents(n) for n in node if tag(n) == 'navlabel'), '')
                self.link(path, source, label)

    def link(self, path, link, label):
        if label and link:
            target = resolve(path, link)
            self.toc.setdefault(target, {}).setdefault(unquote(urlsplit(link).fragment), label[:160])

    def picture(self, path):
        if not path or path not in self.zip.NameToInfo:
            return ''
        if path not in self.pictures:
            data = self.read(path, 24 * 1024**2)
            self.glyphs[path] = GLYPHS.get(hashlib.sha256(data).hexdigest())
            ext = raster(data)
            if not ext:
                return ''
            name = f'{len(self.pictures)}.{ext}'
            (self.images/name).write_bytes(data)
            self.pictures[path] = name
        return self.pictures[path]

    def inline_images(self, body, path):
        # Turn glyphs into text before collecting paragraphs, including nested <rb>.
        # Retain an inline image with one placeholder character if no reading is known.
        glyph_files = {}
        for node in body.iter():
            if tag(node) != 'img':
                continue
            src = resolve(path, node.get('src', ''))
            if src not in self.zip.NameToInfo:
                continue
            inline = (self.glyph_classes.intersection(node.get('class', '').split())
                      or glyph_style(node.get('style', ''))
                      or re.search(r'\b(?:gaiji|glyph)\b', node.get('class', ''), re.I))
            if not inline:
                continue
            name = self.picture(src)
            if not name:
                continue
            alt = node.get('alt', '').strip()
            text = self.glyphs.get(src) or (alt if len(alt) == 1 else '')
            node.tag = 'span'
            node.text = text or '\ufffc'
            if not text:
                glyph_files[node] = name
        return glyph_files

    def chapters(self):
        for i, path in enumerate(self.order):
            doc = self.xml(path)
            body = next((n for n in doc.iter() if tag(n) == 'body'), None)
            if body is None:
                continue
            glyph_files = self.inline_images(body, path)
            labels = self.toc.get(path, {})
            title = labels.get('', '')
            rows, parts = [], []
            fallback = next((contents(n) for n in doc.iter() if tag(n) == 'title'), '')

            if fallback == posixpath.splitext(posixpath.basename(path))[0] or not fallback or fallback == self.title:
                fallback = ''
            def section():
                first = rows[0]['text'].strip()
                label = title or fallback or (first if first and len(first) <= 24 else '')
                if not label:
                    label = f'插图 {i+1}' if all('image' in r for r in rows) else f'第 {i+1} 节'
                return label, rows, title in labels.values()

            def flush():
                text = ''.join(p[0] for p in parts)
                rich = any(p[1] or len(p) > 2 for p in parts)
                if text.strip():
                    if not rich and len(text) > 1800:
                        rows.extend(dict(text=text[j:j+1800]) for j in range(0, len(text), 1800))
                        parts.clear()
                        return
                    row = dict(text=text)
                    if rich:
                        row['parts'] = parts.copy()
                    rows.append(row)
                parts.clear()

            def collect(node, depth=0):
                nonlocal title, rows
                check(depth < 100, 'EPUB 标签嵌套过深')
                kind = tag(node)
                if kind in ('style', 'script', 'iframe', 'object', 'rt', 'rp', 'audio', 'video'):
                    return
                anchor = node.get('id') or node.get('name')
                if anchor and anchor in labels:
                    flush()
                    if rows:
                        yield section()
                        rows = []
                    title = labels[anchor]
                if node in glyph_files:
                    parts.append((node.text, '', glyph_files[node]))
                    return
                if kind in ('img', 'image'):
                    flush()
                    src = node.get('src') or node.get('href') or node.get('{http://www.w3.org/1999/xlink}href', '')
                    image = self.picture(resolve(path, src))
                    if image:
                        rows.append(dict(text='', image=image))
                    return
                if kind == 'ruby':
                    base = node.text or ''
                    glyph = None
                    for child in node:
                        if tag(child) == 'rt':
                            if base:
                                parts.append((base, contents(child), glyph) if glyph else (base, contents(child)))
                            glyph = None
                            base = ''
                        elif tag(child) != 'rp':
                            base += contents(child)
                            glyph = next((glyph_files[n] for n in child.iter() if n in glyph_files), glyph)
                        base += child.tail or ''
                    if base:
                        parts.append((base, '', glyph) if glyph else (base, ''))
                    return
                block = kind in ('section','article','div','p','li','br','h1','h2','h3','h4','hr','blockquote','tr','figure','figcaption')
                if block:
                    flush()
                if not title and kind in ('h1','h2','h3'):
                    title = contents(node)[:160]
                if node.text:
                    parts.append((node.text, ''))
                for child in node:
                    yield from collect(child, depth+1)
                    if child.tail:
                        parts.append((child.tail, ''))
                if block:
                    flush()

            yield from collect(body)
            flush()
            if rows:
                if not self.cover and i == 0 and rows[0].get('image'):
                    self.cover = rows[0]['image']
                yield section()

