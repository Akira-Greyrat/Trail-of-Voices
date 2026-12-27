"""Isolated, chapter-indexed reader library. Never open a user-supplied filesystem path."""
import hashlib
import os
import re
import secrets
import shutil
import tempfile
import threading
import zipfile
from pathlib import Path
from uuid import uuid4
from xml.etree.ElementTree import ParseError

from fastapi import Request
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

import books
import illustrations
import ebook_formats as formats
from common import DATA, load, save
from tts import check, uid

ROOT = DATA/'ebooks'
LOCK = threading.RLock()
LIMITS = {'txt': 32 * 1024**2, 'epub': 160 * 1024**2}


def chunks(rows, epub=False):
    # EPUB sections already have natural boundaries. Retain a safety cap for extreme files.
    max_rows, max_size, max_pictures = (9000, 320000, 256) if epub else (600, 24000, 16)
    part, size, pictures = [], 0, 0
    for row in rows:
        weight = len(row['text']) + 8 * len(row.get('parts', []))
        if part and (len(part) >= max_rows or size + weight > max_size or pictures >= max_pictures):
            yield part
            part, size, pictures = [], 0, 0
        part.append(row)
        size += weight
        pictures += int('image' in row)
    if part:
        yield part


def store(folder, key, title, kind, source):
    index = dict(id=key, title=title[:160], format=kind, author='', cover='', chapters=[])
    (folder/'chapters').mkdir()
    previous, part = None, 0
    toc = []
    for name, rows, *navigation in source:
        if name != previous:
            previous, part = name, 0
        for segment, lines in enumerate(chunks(rows, kind == 'epub')):
            part += 1
            slot = len(index['chapters'])
            check(slot < 10000, '章节超过一万，请检查分章规则或分卷导入')
            cid = str(slot)
            label = name[:160] + (f' · 续 {part}' if kind != 'epub' and part > 1 else '')
            if navigation and navigation[0] and not segment:
                toc.append(cid)
            index['chapters'].append(dict(id=cid, title=label, count=len(lines)))
            save(folder/'chapters'/(cid+'.json'), lines)
    check(index['chapters'], '没有找到可阅读的正文')
    if toc:
        index['toc'] = toc
    return index


def ingest(file, kind, title, encoding, pattern, digest):
    key = digest[:32]
    ROOT.mkdir(parents=True, exist_ok=True)
    with LOCK:
        if (ROOT/key/'index.json').is_file():
            return dict(id=key, existing=True)
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        folder = Path(tmp)/'book'
        folder.mkdir()
        if kind == 'txt':
            text = formats.decode(file.read(), encoding)
            index = store(folder, key, title, kind, formats.plain(text, pattern))
        else:
            (folder/'images').mkdir()
            try:
                with zipfile.ZipFile(file) as archive:
                    epub = formats.Epub(archive, folder/'images')
                    index = store(folder, key, epub.title or title, kind, epub.chapters())
                    index.update(author=epub.author, cover=epub.cover)
            except (KeyError, ParseError, UnicodeError, ValueError, zipfile.BadZipFile, NotImplementedError):
                check(False, 'EPUB 文件不完整、加密或格式不支持，请检查目录和正文')
        save(folder/'index.json', index)
        with LOCK:
            if (ROOT/key/'index.json').is_file():
                return dict(id=key, existing=True)
            folder.rename(ROOT/key)
        return dict(id=key, existing=False)


def index_for(key):
    index = load(ROOT/books.ident(key)/'index.json')
    check(index and index['id'] == key, '电子书不存在')
    return index


def chapter_for(index, cid):
    check(isinstance(cid, str) and re.fullmatch(r'[0-9]{1,5}', cid)
          and int(cid) < len(index['chapters']), '章节不存在')
    chapter = index['chapters'][int(cid)]
    check(chapter['id'] == cid, '章节编号无效')
    return chapter


def rows_for(key, chapter):
    return load(ROOT/key/'chapters'/(chapter['id']+'.json'))


def convert(index, cid, mutex):
    chapters = [chapter_for(index, cid)] if cid is not None else index['chapters']
    book = dict(id=uid(), title=index['title'][:80], roles={'旁白': {}}, revision=0,
                defaults={}, chapters=[])
    pending = []
    source = ROOT/index['id']
    book.update(author=index.get('author', ''), description=index.get('description', ''))
    for chapter in chapters:
        current = None
        for row in rows_for(index['id'], chapter):
            if row.get('image'):
                if row['image'] != index.get('cover') or current or chapter['id'] != '0':
                    pending.append(row['image'])
                continue
            text = row['text'].strip()
            for sentence in re.split(r'(?<=[。！？!?])(?=[^」』”’！？，。!?])', text):
                for i in range(0, len(sentence), 480):
                    line = sentence[i:i+480].strip()
                    if not line:
                        continue
                    if current is None or len(current['lines']) >= 3000:
                        suffix = ' · 续' if current else ''
                        current = books.chapter(chapter['title'][:76] + suffix)
                        book['chapters'].append(current)
                    for name in pending:
                        current.setdefault('pictures', []).append(dict(image=name,
                            after=current['lines'][-1]['id'] if current['lines'] else ''))
                    pending.clear()
                    current['lines'].append(dict(id=uuid4().hex, text=line, role='旁白', gap=.4,
                                                 seed=secrets.randbelow(2**31), params={}, pin=''))
    check(book['chapters'], '所选章节只有插图，没有可配音的文字')
    last = book['chapters'][-1]
    for name in pending:
        last.setdefault('pictures', []).append(dict(image=name, after=last['lines'][-1]['id']))
    books.ROOT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=books.ROOT.parent) as tmp:
        stage = Path(tmp)/'book'
        stage.mkdir()
        copied = {}
        def copy(name):
            if name not in copied:
                copied[name] = illustrations.copy_from(source, stage, name)
            return copied[name]
        if index.get('cover'):
            book['cover'] = copy(index['cover'])
        for chapter in book['chapters']:
            for pic in chapter.get('pictures', []):
                pic['image'] = copy(pic['image'])
        book['revision'] = 1
        save(stage/'book.json', book)
        with mutex:
            stage.rename(books.ROOT/book['id'])
    return dict(book=book['id'], chapter=book['chapters'][0]['id'])


def supplement(book, cid, index, start, end, source=None, *, include_front=False):
    """Attach illustrations only when all spoken words and image boundaries match."""
    chapter = books.find(book, cid)
    check(index['format'] == 'epub' and chapter['lines'], '需要 EPUB 和非空的有声书章节')
    check(not chapter.get('pictures'), '本章已有插图，不会覆盖')
    first, last = int(chapter_for(index, start)['id']), int(chapter_for(index, end)['id'])
    check(first <= last, '请检查章节范围')
    def normalized(text):
        return re.sub(r'[\W_]+', '', text)
    script, boundaries, size = [], {0: ''}, 0
    for line in chapter['lines']:
        text = normalized(re.sub(r'<[^>]+>|\[[a-zA-Z][^\]]*\]', '', line['text']))
        script.append(text)
        size += len(text)
        boundaries[size] = line['id']
    source = source or ROOT/index['id']
    original, pictures, offset = [], [], 0
    if include_front:
        check(chapter is book['chapters'][0], '卷首图片只能放在有声书第一章')
        # Illustration-only pages can be separated by the contents or publisher notes.
        for part in index['chapters'][:first]:
            for row in load(source/'chapters'/(part['id']+'.json')):
                if row.get('image') and row['image'] != index.get('cover'):
                    pictures.append((row['image'], ''))
    front_count = len(pictures)
    for part in index['chapters'][first:last+1]:
        for row in load(source/'chapters'/(part['id']+'.json')):
            if row.get('image') and (row['image'] != index.get('cover') or part['id'] != '0'):
                check(offset in boundaries, '插图位于一句台词中间，请先核对断句')
                pictures.append((row['image'], boundaries[offset]))
            text = normalized(row['text'])
            original.append(text)
            offset += len(text)
    check(size and ''.join(original) == ''.join(script), '正文与台词不一致，请核对所选 EPUB 章节范围')
    check(pictures or (index.get('cover') and not book.get('cover')), '所选范围没有可补充的图片')
    dest = books.ROOT/book['id']
    if index.get('cover') and not book.get('cover'):
        book['cover'] = illustrations.copy_from(source, dest, index['cover'])
    if not book.get('author'):
        book['author'] = index.get('author', '')
    chapter['pictures'] = [dict(image=illustrations.copy_from(source, dest, name), after=anchor)
                           for name, anchor in pictures]
    books.write(book)
    return dict(revision=book['revision'], pictures=len(pictures), front=front_count, cover=bool(book.get('cover')))


def install(app, mutex):
    @app.post('/api/shelf/{key}/locations')
    def locations(key: str, req: dict):
        ebook = len(key) == 32
        with LOCK if ebook else mutex:
            doc = index_for(key) if ebook else books.read(key)
            folder = (ROOT if ebook else books.ROOT)/key
            path = folder/'bookmarks.json'
            marks = load(path, [])
            if 'query' in req:
                query = books.string(req['query'], 128).lower()
                hits = []
                for c in doc['chapters']:
                    rows = rows_for(key, c) if ebook else c['lines']
                    for i, row in enumerate(rows):
                        text = row['text']
                        pos = text.lower().find(query)
                        if pos < 0:
                            continue
                        hits.append(dict(chapter=c['id'], line=str(i) if ebook else row['id'],
                                         offset=len(text[:pos].encode('utf-16-le'))//2,
                                         label=text[max(0,pos-12):pos+52]))
                        if len(hits) >= 100:
                            return hits
                return hits
            if 'add' in req:
                data = req['add']
                check(isinstance(data, dict), '书签无效')
                cid = data.get('chapter')
                line = books.string(data.get('line'), 100)
                if ebook:
                    c = chapter_for(doc, cid)
                    check(line.isascii() and line.isdigit() and int(line) < c['count'], '段落不存在')
                else:
                    c = books.find(doc, cid)
                    check(any(r['id'] == line for r in c['lines']) or
                          any(line == f"pic-{i}-{p['image']}" for i,p in enumerate(c.get('pictures', []))),
                          '台词或插图不存在')
                offset = int(books.number(data.get('offset'), 0, 10000000))
                label = books.string(data.get('label'), 120)
                marks = [m for m in marks if (m['chapter'],m['line'],m['offset']) != (cid,line,offset)]
                marks.insert(0, dict(id=uuid4().hex, chapter=cid, line=line, offset=offset, label=label))
                save(path, marks)
            elif 'remove' in req:
                marks = [m for m in marks if m['id'] != books.ident(req['remove'])]
                save(path, marks)
            return marks

    @app.post('/api/shelf/recording')
    def recording(req: dict):
        import listening
        return listening.ingest(ROOT, LOCK, req.get('path'))

    @app.get('/api/ebooks/{key}/audio')
    def stream(key: str):
        index = index_for(key)
        check(index.get('codec') in ('wav', 'mp3'), '音频不存在')
        return FileResponse(ROOT/key/('track.'+index['codec']), media_type='audio/mpeg' if index['codec']=='mp3' else 'audio/wav')

    @app.post('/api/ebooks/import')
    async def upload(request: Request, kind: str, title: str, encoding: str = 'utf-8-sig', pattern: str = ''):
        check(kind in LIMITS, '仅支持 TXT 和 EPUB')
        limit = LIMITS[kind]
        size = 0
        digest = hashlib.sha256()
        if kind == 'txt':
            digest.update((encoding+'\0'+pattern+'\0').encode())
        with tempfile.TemporaryFile() as stream:
            async for block in request.stream():
                size += len(block)
                check(size <= limit, f'文件超过 {limit//1024**2} MB')
                digest.update(block)
                await run_in_threadpool(stream.write, block)
            check(size, '文件为空')
            stream.seek(0)
            return await run_in_threadpool(ingest, stream, kind, title.strip() or '未命名',
                                           encoding, pattern.strip(), digest.hexdigest())

    @app.get('/api/ebooks')
    def shelf():
        result = []
        with LOCK:
            for path in ROOT.glob('*/index.json'):
                index = load(path)
                mark = load(path.parent/'reading.json')
                if mark:
                    index['progress'] = mark
                index.update(books.shelf_info(index, path.parent))
                result.append(index)
        return result

    @app.get('/api/ebooks/{key}/image/{name}')
    def image(key: str, name: str):
        return illustrations.response(ROOT/books.ident(key), name)

    @app.post('/api/ebooks/{key}/chapter/{cid}')
    def read(key: str, cid: str):
        with LOCK:
            index = index_for(key)
            chapter = chapter_for(index, cid)
            rows = rows_for(key, chapter)
            mark = load(ROOT/key/'reading.json')
        if mark and (mark['chapter'] != cid or not 0 <= mark['index'] < len(rows)):
            mark = None
        result = dict(ebook=True, book=key, chapter=cid, title=index['title'], name=chapter['title'],
                    lines=[dict(row, id=str(i), voiced=False) for i, row in enumerate(rows)],
                    prefs=books.reader_preferences(), defaults=books.READER_DEFAULTS, limits=books.READER_RANGES,
                    path='', cues=[], cueLines=[], missing=len(rows), position=0, mark=mark)

        if index.get('format') == 'audio':
            for row in result['lines']:
                row['voiced'] = True
            result.update(path=f'ebooks/{key}/audio', captions=index['captions'], missing=0,
                          position=mark.get('seconds',0) if mark else 0,
                          cues=load(ROOT/key/'timeline.json'),cueLines=list(range(len(rows))))
        return result

    @app.post('/api/ebooks/{key}/bookmark/{cid}')
    def bookmark(key: str, cid: str, req: dict):
        with LOCK:
            index = index_for(key)
            chapter = chapter_for(index, cid)
            line = req.get('line')
            check(isinstance(line, str) and re.fullmatch('[0-9]{1,4}', line) and int(line) < chapter['count'],
                  '阅读位置无效')
            position = {}
            if index['format']=='audio':
                position = dict(signature='audio',seconds=books.number(req.get('seconds'),0,index['duration']+1))
            save(ROOT/key/'reading.json', dict(chapter=cid, index=int(line), **position,
                 offset=int(books.number(req.get('offset'), 0, 10000000)),
                 align=books.number(req.get('align'), 0, 1)))
        return {'ok': True}

    @app.post('/api/ebooks/{key}/{action}')
    def manage(key: str, action: str, req: dict):
        with LOCK:
            index = index_for(key)
            if action == 'convert':
                check(index['format'] != 'audio', '不能重复转换音频')
                return convert(index, req.get('chapter'), mutex)
            if action == 'metadata':
                books.set_metadata(index, ROOT/key, req)
                save(ROOT/key/'index.json', index)
            elif action == 'open':
                os.startfile(ROOT/key)
            elif action == 'remove':
                folder = ROOT/key
                check(folder.resolve() == ROOT.resolve()/key, '电子书目录无效')
                shutil.rmtree(folder)
            else:
                check(False, '操作无效')
            return {'ok': True}

