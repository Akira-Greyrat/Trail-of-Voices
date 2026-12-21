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
import ebook_formats as formats
from common import DATA, load, save
from tts import check, uid

ROOT = DATA/'ebooks'
LOCK = threading.RLock()
LIMITS = {'txt': 32 * 1024**2, 'epub': 160 * 1024**2}


def chunks(rows):
    part, size, pictures = [], 0, 0
    for row in rows:
        weight = len(row['text']) + 8 * len(row.get('parts', []))
        if part and (len(part) >= 600 or size + weight > 24000 or pictures >= 16):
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
    for name, rows in source:
        if name != previous:
            previous, part = name, 0
        for lines in chunks(rows):
            part += 1
            slot = len(index['chapters'])
            check(slot < 10000, '章节超过一万，请检查分章规则或分卷导入')
            cid = str(slot)
            label = name[:160] + (f' · 续 {part}' if part > 1 else '')
            index['chapters'].append(dict(id=cid, title=label, count=len(lines)))
            save(folder/'chapters'/(cid+'.json'), lines)
    check(index['chapters'], '没有找到可阅读的正文')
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
    for chapter in chapters:
        current = None
        for row in rows_for(index['id'], chapter):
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
                    current['lines'].append(dict(id=uuid4().hex, text=line, role='旁白', gap=.4,
                                                 seed=secrets.randbelow(2**31), params={}, pin=''))
    check(book['chapters'], '所选章节只有插图，没有可配音的文字')
    with mutex:
        (books.ROOT/book['id']).mkdir(parents=True)
        books.write(book)
    return dict(book=book['id'], chapter=book['chapters'][0]['id'])


def install(app, mutex):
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
                result.append(index)
        return result

    @app.get('/api/ebooks/{key}/image/{name}')
    def image(key: str, name: str):
        check(re.fullmatch(r'[0-9]+\.(png|jpeg|webp|gif)', name), '插图编号无效')
        path = ROOT/books.ident(key)/'images'/name
        check(path.is_file(), '找不到插图')
        return FileResponse(path, media_type='image/'+path.suffix[1:], headers={'X-Content-Type-Options':'nosniff'})

    @app.post('/api/ebooks/{key}/chapter/{cid}')
    def read(key: str, cid: str):
        with LOCK:
            index = index_for(key)
            chapter = chapter_for(index, cid)
            rows = rows_for(key, chapter)
            mark = load(ROOT/key/'reading.json')
        if mark and (mark['chapter'] != cid or not 0 <= mark['index'] < len(rows)):
            mark = None
        return dict(ebook=True, book=key, chapter=cid, title=index['title'], name=chapter['title'],
                    lines=[dict(row, id=str(i), voiced=False) for i, row in enumerate(rows)],
                    prefs=books.reader_preferences(), defaults=books.READER_DEFAULTS, limits=books.READER_RANGES,
                    path='', cues=[], cueLines=[], missing=len(rows), position=0, mark=mark)

    @app.post('/api/ebooks/{key}/bookmark/{cid}')
    def bookmark(key: str, cid: str, req: dict):
        with LOCK:
            chapter = chapter_for(index_for(key), cid)
            line = req.get('line')
            check(isinstance(line, str) and re.fullmatch('[0-9]{1,4}', line) and int(line) < chapter['count'],
                  '阅读位置无效')
            save(ROOT/key/'reading.json', dict(chapter=cid, index=int(line),
                 offset=int(books.number(req.get('offset'), 0, 10000000)),
                 align=books.number(req.get('align'), 0, 1)))
        return {'ok': True}

    @app.post('/api/ebooks/{key}/{action}')
    def manage(key: str, action: str, req: dict):
        with LOCK:
            index = index_for(key)
            if action == 'convert':
                return convert(index, req.get('chapter'), mutex)
            if action == 'open':
                os.startfile(ROOT/key)
            elif action == 'remove':
                folder = ROOT/key
                check(folder.resolve() == ROOT.resolve()/key, '电子书目录无效')
                shutil.rmtree(folder)
            else:
                check(False, '操作无效')
            return {'ok': True}

