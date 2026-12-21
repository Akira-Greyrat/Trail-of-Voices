"""Offline Japanese → Chinese lookup. Only an explicit download contacts GitHub."""
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
import unicodedata
import urllib.request
from contextlib import closing
from zipfile import ZipFile, BadZipFile

from fastapi import HTTPException

from common import DATA

RELEASE = 'https://github.com/greyindex/jitendex-yomitan-zh/releases/download/v2026.08.11-zh.4/'
NAME = 'jitendex-yomitan-zh-full-review-dedup-20260927.zip'
SIZE = 36703585
SHA = '9872fc32d05e3f7ea9b5b70a253610e49d99b6eef7db519b96faad1bbec2b678'
MB = 1024 * 1024


def checksum(file):
    digest = hashlib.sha256()
    while block := file.read(MB):
        digest.update(block)
    return digest.hexdigest()


def normalize(text):
    return unicodedata.normalize('NFKC', text).strip()


def kana(text):
    return ''.join(chr(ord(c) - 96) if 'ァ' <= c <= 'ヶ' else c for c in text)


def definitions(nodes):
    """Jitendex nests examples, tags and links alongside glosses. Never render HTML."""
    glosses, plain = [], []

    def walk(node, gloss=False):
        if isinstance(node, str):
            value = node.strip()
            if value:
                (glosses if gloss else plain).append(value)
        elif isinstance(node, list):
            for child in node:
                walk(child, gloss)
        elif isinstance(node, dict):
            data = node.get('data')
            kind = data.get('content') if isinstance(data, dict) else None
            if kind in ('example-sentence', 'forms', 'attribution', 'xref', 'part-of-speech-info',
                        'redirect-glossary', 'misc-info', 'info-gloss-label'):
                return
            if node.get('tag') in ('rt', 'script', 'style', 'img'):
                return
            walk(node.get('content', node.get('text')), gloss or kind in ('glossary', 'info-gloss-content'))

    walk(nodes)
    return '；'.join(dict.fromkeys(glosses or plain))[:3000]


def read_banks(archive):
    files = archive.infolist()
    indices = [f for f in files if f.filename.split('/')[-1] == 'index.json' and
               not f.filename.startswith('__MACOSX/')]
    if len(indices) != 1 or indices[0].file_size > MB:
        raise ValueError('请选择单本 Yomitan 词典 ZIP，包内需有一份 index.json。')
    header = json.loads(archive.read(indices[0]))
    if not isinstance(header, dict) or header.get('format', header.get('version')) not in (2, 3):
        raise ValueError('仅支持 Yomitan 词典格式 2 或 3。')
    if not str(header.get('sourceLanguage', 'ja')).lower().startswith('ja') or not str(
            header.get('targetLanguage', 'zh')).lower().startswith(('zh', 'cmn')):
        raise ValueError('请选择日语到中文的词典。')
    prefix = indices[0].filename[:-len('index.json')]
    pattern = re.compile(re.escape(prefix) + r'term_bank_[0-9]+\.json')
    banks = [f for f in files if pattern.fullmatch(f.filename)]
    if not banks:
        raise ValueError('词典内没有 term_bank 词条，不能导入词频包或校订记录。')
    if (len(banks) > 4096 or len({b.filename for b in banks}) != len(banks)
            or sum(f.file_size for f in banks) > 1024 * MB
            or any(f.file_size > 32 * MB or f.flag_bits & 1 for f in banks)):
        raise ValueError('词库过大、包含重复文件或已加密。')
    return str(header.get('title') or '本地日中词典')[:128], banks


def parse_rows(rows):
    if not isinstance(rows, list):
        raise ValueError('词条文件格式错误。')
    for row in rows:
        if not (isinstance(row, list) and len(row) >= 6 and isinstance(row[0], str)
                and isinstance(row[1], str) and isinstance(row[5], list)):
            raise ValueError('词条记录格式错误。')
        word = normalize(row[0])
        reading = normalize(row[1]) or word
        # Negative sequences in Jitendex redirect to an alternative spelling.
        if not word or (len(row) > 6 and isinstance(row[6], int) and row[6] < -1):
            continue
        meaning = definitions(row[5])
        if meaning:
            yield (word, reading, kana(reading), meaning, str(row[3])[:100],
                   row[4] if type(row[4]) is int and abs(row[4]) < 2**31 else 0)


def build_index(path, archive_path, digest, progress):
    with ZipFile(archive_path) as archive, closing(sqlite3.connect(path)) as db:
        title, banks = read_banks(archive)
        db.execute('PRAGMA journal_mode=OFF')  # disposable staging file, never the live database
        db.execute('CREATE TABLE terms(word TEXT, reading TEXT, kana TEXT, meaning TEXT, rules TEXT, score INTEGER)')
        for i, bank in enumerate(banks):
            progress('正在导入词条', i, len(banks))
            db.executemany('INSERT INTO terms VALUES (?,?,?,?,?,?)', parse_rows(json.loads(archive.read(bank))))
        count = db.total_changes
        if not count:
            raise ValueError('词库中没有可用释义。')
        progress('正在建立查词索引', 0, 0)
        db.execute('CREATE INDEX spelling ON terms(word)')
        db.execute('CREATE INDEX phonetic ON terms(kana)')
        db.execute('CREATE TABLE info(title TEXT, digest TEXT, entries INTEGER)')
        db.execute('INSERT INTO info VALUES (?,?,?)', (title, digest, count))
        db.commit()


# Restrict candidate lemmas by the term bank's grammar tags. Direct hits always win.
def lemmas(word):
    if word.endswith(('かった', 'くない', 'くなかった', 'くて')):
        yield re.sub('(くなかった|かった|くない|くて)$', 'い', word), 'adj-i'
    for ending in ('ませんでした', 'ました', 'ません', 'ます', 'なかった', 'ない', 'ている', 'ていた', 'て', 'た'):
        if not word.endswith(ending) or len(word) <= len(ending):
            continue
        stem = word[:-len(ending)]
        yield stem + 'る', 'v1'
        if stem.endswith('し'):
            yield stem[:-1] + 'する', 'vs'
        if stem.endswith('来'):
            yield stem + 'る', 'vk'
        if ending.startswith('ま'):
            table = dict(zip('いきぎしちにびみり', 'うくぐすつぬぶむる'))
        elif ending.startswith('な'):
            table = dict(zip('わかがさたなばまら', 'うくぐすつぬぶむる'))
        else:
            table = {'っ': 'うつるく', 'い': 'く', 'し': 'す'}
        for final in table.get(stem[-1], ''):
            yield stem[:-1] + final, 'v5'
        break
    for ending, finals in (('んだ', 'むぶぬ'), ('んで', 'むぶぬ'), ('いだ', 'ぐ'), ('いで', 'ぐ')):
        if word.endswith(ending):
            for final in finals:
                yield word[:-2] + final, 'v5'


def lookup(db, word):
    results = []
    seen = set()

    def search(value, rule=''):
        sql = 'SELECT word,reading,meaning,rules FROM terms WHERE word=? OR kana=? ORDER BY score DESC, rowid LIMIT 80'
        for head, reading, meaning, tags in db.execute(sql, (value, kana(value))):
            if rule and not any(tag.startswith(rule) for tag in tags.split()):
                continue
            key = head, reading, meaning
            if key not in seen:
                seen.add(key)
                results.append(dict(word=head, reading=reading, meaning=meaning))
            if len(results) >= 10:
                return

    search(word)
    if not results:
        for value, rule in lemmas(word):
            search(value, rule)
            if len(results) >= 10:
                break
    return results


class Cancelled(Exception):
    pass


class Dictionary:
    def __init__(self, folder):
        self.folder = folder
        self.path = folder / 'terms.sqlite'
        self.lock = threading.RLock()
        self.cancel = threading.Event()
        self.job = dict(running=False, message='')
        self.active = None
        if self.path.is_file():
            try:
                self.active = self.info()
            except (sqlite3.Error, TypeError, OSError):
                self.job['message'] = '本地索引损坏，请重新导入。'
                self.job['error'] = True

    def info(self):
        with closing(sqlite3.connect(self.path)) as db:
            title, digest, count = db.execute('SELECT * FROM info').fetchone()
        return dict(title=title, entries=count, size=self.path.stat().st_size, official=digest == SHA,
                    digest=digest)

    def state(self):
        with self.lock:
            return dict(active=self.active, job=self.job, cached=(self.folder / NAME).is_file())

    def query(self, word):
        with self.lock:
            if not self.active:
                return dict(installed=False, results=[])
            with closing(sqlite3.connect(self.path.as_uri() + '?mode=ro', uri=True)) as db:
                return dict(installed=True, results=lookup(db, normalize(word)))

    def progress(self, message, done=0, total=0):
        if self.cancel.is_set():
            raise Cancelled()
        with self.lock:
            self.job = dict(running=True, message=message, done=done, total=total)

    def start(self, source):
        with self.lock:
            if self.job['running']:
                raise HTTPException(409, '已有词库任务正在执行。')
            if source is None and self.active and self.active['official']:
                return self.state()
            self.cancel.clear()
            self.progress('正在准备词库')
            threading.Thread(target=self.run, args=(source,), name='dictionary-import', daemon=True).start()
            return self.state()

    def download(self):
        dest = self.folder / NAME
        if dest.is_file() and dest.stat().st_size == SIZE:
            with dest.open('rb') as f:
                if checksum(f) == SHA:
                    return dest
        tmp = dest.with_suffix('.part')
        self.progress('正在下载日中词库', 0, SIZE)
        try:
            digest = hashlib.sha256()
            with urllib.request.urlopen(RELEASE + NAME, timeout=30) as response, tmp.open('wb') as out:
                while block := response.read(256 * 1024):
                    out.write(block)
                    digest.update(block)
                    self.progress('正在下载日中词库', out.tell(), SIZE)
                    if out.tell() > SIZE:
                        break
            if tmp.stat().st_size != SIZE or digest.hexdigest() != SHA:
                raise ValueError('下载内容校验失败，请重试或从本地导入。')
            os.replace(tmp, dest)
            return dest
        finally:
            tmp.unlink(missing_ok=True)

    def run(self, source):
        stage = self.path.with_suffix('.tmp')
        error = False
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
            stage.unlink(missing_ok=True)
            if source is None:
                source = self.download()
            self.progress('正在校验词库')
            with source.open('rb') as f:
                digest = checksum(f)
                if self.active and self.active['digest'] == digest:
                    message = '当前已使用这份词库，无需重复导入。'
                else:
                    f.seek(0)
                    build_index(stage, f, digest, self.progress)
                    with self.lock:
                        self.progress('正在启用词库')
                        os.replace(stage, self.path)
                        self.active = self.info()
                    message = ''
        except Cancelled:
            message = '已取消。'
        except (urllib.error.URLError, TimeoutError):
            error, message = True, '无法下载词库，请检查网络后重试，或导入本地 ZIP。'
        except (BadZipFile, json.JSONDecodeError, UnicodeError):
            error, message = True, '词典 ZIP 已损坏或内容格式错误，请重新选择。'
        except Exception as exc:
            error, message = True, '词库导入失败 · ' + str(exc)[:200]
        finally:
            try:
                stage.unlink(missing_ok=True)
            finally:
                with self.lock:
                    self.job = dict(running=False, message=message, error=error)


def install(app):
    library = Dictionary(DATA / 'reading-dictionary')

    @app.get('/api/dictionary')
    def dictionary_status():
        return library.state()

    @app.post('/api/dictionary/lookup')
    def dictionary_lookup(req: dict):
        word = req.get('word')
        if not isinstance(word, str) or not 0 < len(word.strip()) <= 128:
            raise HTTPException(400, '选词长度应为 1 至 128 个字符。')
        return library.query(word)

    @app.post('/api/dictionary/{action}')
    def dictionary_action(action: str, req: dict):
        if action == 'open':
            try:
                library.folder.mkdir(parents=True, exist_ok=True)
                os.startfile(str(library.folder))
            except OSError as exc:
                raise HTTPException(400, '无法打开词库目录，请检查文件夹访问权限。') from exc
            return {'folder': str(library.folder)}
        if action == 'cancel':
            library.cancel.set()
            return library.state()
        if action == 'download':
            return library.start(None)
        if action != 'import' or not isinstance(req.get('path'), str):
            raise HTTPException(400, '请选择词典 ZIP。')
        source = Path(req['path'].strip().strip('"'))
        if not source.is_absolute() or source.suffix.lower() != '.zip' or not source.is_file():
            raise HTTPException(400, '请选择存在的本地 ZIP 文件。')
        if source.stat().st_size > 256 * MB:
            raise HTTPException(400, '仅支持 256 MiB 以内的词典 ZIP。')
        return library.start(source)

    return library
