"""Portable, editable audiobook projects. Only manifest-owned resources cross profiles."""
import filecmp
import json
import os
import shutil
import subprocess
import tempfile
import wave
import zipfile
import zlib
from pathlib import Path

from fastapi import HTTPException

import books
import illustrations
from ebook_formats import raster
import pronunciation
import tts
import voice_packages as voices
from common import FF, load, safe, save
from tts import check

MANIFEST = 'trail-book.json'
FORMAT = 'TrailOfVoices/Book/1'
MAX_JSON = 128 * 1024**2
MAX_TAKE = 2_000_000_000
MAX_REF = 64_000_000
MAX_FILES = 100_000


def layers(book):
    yield book['defaults']
    yield from book['roles'].values()
    for chapter in book['chapters']:
        for row in chapter['lines']:
            yield row['params']


def audio_duration(path, rate=None):
    with wave.open(str(path), 'rb') as wav:
        frames = wav.getnframes()
        actual = wav.getframerate()
        check(wav.getparams()[:2] == (1, 2) and 8000 <= actual <= 192000 and
              (rate is None or actual == rate) and frames > 0, '项目中的 WAV 音频格式无效')
        wav.setpos(frames - 1)
        check(len(wav.readframes(1)) == 2, '项目中的录音不完整')
        return round(frames / actual, 2)


def voice_metadata(item):
    return {k: item[k] for k in ('name', 'kind', 'base', 'note', 'tags', 'groups',
                                 'referenceText', 'sampleName', 'extraSamples') if k in item}


def add_file(z, source, name, limit):
    check(source.is_file() and 0 < source.stat().st_size <= limit, '项目资源缺失或过大：' + name)
    z.write(source, name)


def add_reference(z, path, name, temp):
    # A reference may be a video. Package only the audio usable for speech.
    target = temp / name
    check(Path(path).is_file(), '找不到参考音频，请重新选择或取消包含音色资源')
    cmd = FF + ['-protocol_whitelist', 'file', '-i', path, '-map', '0:a:0', '-map_metadata', '-1',
                '-t', '120', '-ar', '44100', '-ac', '1', '-c:a', 'pcm_s16le', str(target)]
    result = subprocess.run(cmd, capture_output=True, timeout=120, creationflags=tts.flags)
    check(result.returncode == 0, '无法读取参考音频，请检查文件或取消包含音色资源')
    audio_duration(target, 44100)
    add_file(z, target, 'references/' + name, MAX_REF)
    target.unlink()


def make_package(z, book, rules, include, temp):
    key = book['id']
    history = books.inventory(key)
    records = []
    for chapter in book['chapters']:
        ids = {row['id'] for row in chapter['lines'] if row['id'] in history}
        statuses = books.plan(book, chapter, [], targets=ids, takes=history)[0] if ids else {}
        for row in chapter['lines']:
            row['params'] = books.line_settings(row)
            status = statuses.get(row['id'], {})
            # Generation signatures depend on absolute paths and model timestamps.
            # Pin the selected recording in the copy, never in the original.
            row['pin'] = status.get('current', '')
            for take in status.get('takes', []):
                tid = books.uid(take['id'])
                check(take['chapterId'] == chapter['id'], '录音章节不匹配')
                path = books.ROOT / key / 'audio' / tid / 'sample.wav'
                add_file(z, path, 'audio/' + tid + '.wav', MAX_TAKE)
                record = {k: take[k] for k in ('id', 'chapterId', 'lineId', 'text', 'role',
                          'subtitle', 'importedFile', 'voiceName', 'style', 'seed') if k in take}
                record['completedNs'] = (path.parent / 'info.json').stat().st_mtime_ns
                records.append(record)
    book['roles'] = books.editable_roles(book)
    book.setdefault('defaults', {})
    resources, references = {}, {}
    for params in layers(book):
        voice = params.get('voice')
        if include and voice and voice != 'base' and voice not in resources:
            folder = tts.directory(tts.VOICES, voice)
            item = load(folder / 'info.json')
            resources[voice] = voice_metadata(item)
            for rel in voices.voice_files(item):
                path = folder / rel
                if path.is_file():
                    add_file(z, path, f'voices/{voice}/{rel}', MAX_TAKE if rel.endswith(voices.WEIGHT)
                             else MAX_REF if rel.endswith('.wav') else 2_000_000)
            if item['kind'] == 'lora':
                check((folder / 'adapter' / voices.WEIGHT).is_file() and
                      (folder / 'adapter/adapter_config.json').is_file(), 'LoRA 文件缺失')
            else:
                check((folder / 'sample.wav').is_file(), '音色参考录音缺失')
        if 'references' in params:
            paths = params['references']
            for path in paths:
                if path not in references:
                    index = len(references)
                    references[path] = index
                    if include:
                        add_reference(z, path, f'{index}.wav', temp)
            params['references'] = [references[path] for path in paths]
    doc = dict(format=FORMAT, title=book['title'], roles=book['roles'], defaults=book['defaults'],
               chapters=book['chapters'], readings=rules, takes=records, voices=resources, included=include)
    for field in ('author', 'description', 'cover'):
        if book.get(field):
            doc[field] = book[field]
    for name in sorted(illustrations.assets(book)):
        add_file(z, illustrations.path_for(books.ROOT / key, name), 'images/' + name, illustrations.MAX_IMAGE)
    payload = json.dumps(doc, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
    check(len(payload) <= MAX_JSON and len(z.filelist) < MAX_FILES, '项目过大，请拆分后再导出')
    z.writestr(MANIFEST, payload, compress_type=zipfile.ZIP_DEFLATED)
    return dict(takes=len(records), voices=len(resources), references=len(references) if include else 0)


def export(key, req, mutex, live):
    check(isinstance(req.get('path'), str), '请选择导出目录')
    dest = Path(req['path'])
    include = req.get('includeVoices')
    check(type(include) is bool and type(req.get('revision')) is int, '请刷新书籍并选择导出选项')
    check(dest.is_absolute() and dest.is_dir(), '请选择导出目录')

    def snapshot():
        book = books.read(key, req['revision'])
        check(book['id'] == key, '书籍编号与目录不符')
        check(not any(t.get('bookId') == key for t in live()), '请先等待本书的配音任务完成或取消任务')
        return book

    with mutex:
        book = snapshot()
        rules = pronunciation.state()['books'].get(key, [])
    target = dest / (safe(book['title']) + '_' + tts.uid() + '.book.zip')
    try:
        with tempfile.TemporaryDirectory(dir=dest, prefix='.book-') as tmp:
            stage = Path(tmp) / 'project.zip'
            with zipfile.ZipFile(stage, 'x') as z:
                result = make_package(z, book, rules, include, Path(tmp))
            with mutex:
                snapshot()
                check(not target.exists(), '文件已存在，请重试')
                stage.rename(target)
        return dict(path=str(target), **result)
    except (OSError, ValueError, subprocess.TimeoutExpired, zipfile.LargeZipFile) as exc:
        raise HTTPException(400, '导出失败，请检查项目资源、目录权限和剩余空间') from exc


class Package:
    def __init__(self, z):
        self.z = z
        self.files = set(z.namelist())
        check(len(self.files) == len(z.filelist) <= MAX_FILES and MANIFEST in self.files,
              '请选择完整的有声书项目 ZIP')
        check(all(not item.flag_bits & 1 and item.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                  for item in z.filelist), '项目包包含加密文件或不支持的压缩方式')
        check(sum(item.file_size for item in z.filelist) <= shutil.disk_usage(books.DATA).free,
              '数据目录所在磁盘的可用空间不足')
        check(0 < z.getinfo(MANIFEST).file_size <= MAX_JSON, '项目清单过大或为空')
        self.files.remove(MANIFEST)
        self.doc = json.loads(z.read(MANIFEST))
        check(self.doc['format'] == FORMAT and type(self.doc['included']) is bool, '不支持此项目包版本')

    def copy(self, name, target, limit):
        # Never use an archive member name as a local path.
        check(name in self.files and 0 < self.z.getinfo(name).file_size <= limit, '项目资源缺失或过大：' + name)
        self.files.remove(name)
        target.parent.mkdir(exist_ok=True, parents=True)
        with self.z.open(name) as src, target.open('xb') as dst:
            shutil.copyfileobj(src, dst, 1024 * 1024)
        check(target.stat().st_size == self.z.getinfo(name).file_size, '项目资源不完整')

    def voice(self, key, folder):
        source = self.doc['voices'][key]
        kind = source['kind']
        check(kind in ('audio', 'lora'), '音色类型无效')
        item = dict(kind=kind, name=books.string(source['name'], 90), duration=0,
                    base=books.string(source.get('base', ''), 80, False), **tts.metadata({}, source))
        extra = source.get('extraSamples', [])
        check(isinstance(extra, list) and len(extra) < 100, '音色参考音频数量无效')
        prefix = 'voices/' + key + '/'
        if kind == 'audio' or extra or prefix + 'sample.wav' in self.files:
            for i in range(1 + len(extra)):
                name = voices.sample_file(i)
                self.copy(prefix + name, folder / name, MAX_REF)
                duration = audio_duration(folder / name, 44100)
                if not i:
                    item['duration'] = duration
                    if 'sampleName' in source:
                        item['sampleName'] = books.string(source['sampleName'], 256, False)
                else:
                    entry = extra[i-1]
                    item.setdefault('extraSamples', []).append(dict(duration=duration,
                        name=books.string(entry.get('name', name), 256, False),
                        text=books.string(entry.get('text', ''), 1000, False)))
        if kind == 'lora':
            adapter = folder / 'adapter'
            for name in voices.FILES:
                path = prefix + 'adapter/' + name
                if name in (voices.WEIGHT, 'adapter_config.json') or path in self.files:
                    self.copy(path, adapter / name, MAX_TAKE if name == voices.WEIGHT else 2_000_000)
            check(load(adapter / 'adapter_config.json')['peft_type'] == 'LORA', 'LoRA 配置无效')
            voices.validate_weights(adapter)
        return item

    def manuscript(self, stage, key):
        doc = self.doc
        check(isinstance(doc['roles'], dict) and isinstance(doc['voices'], dict), '角色或音色清单无效')
        check(isinstance(doc['chapters'], list) and doc['chapters'], '项目没有章节')
        book = dict(id=key, revision=1, title=books.string(doc['title']), defaults=doc['defaults'],
                    roles=doc['roles'], chapters=doc['chapters'])
        requested, references = set(), set()
        for params in layers(book):
            voice = params.get('voice')
            if voice and voice != 'base':
                requested.add(books.uid(voice))
            if 'references' in params:
                refs = params['references']
                check(isinstance(refs, list) and len(refs) <= 20 and
                      all(type(i) is int and 0 <= i < MAX_FILES for i in refs), '项目参考音频编号无效')
                references.update(refs)
                params['references'] = [str(books.ROOT / key / 'references' / f'{i}.wav')
                                        for i in refs] if doc['included'] else []
        check(set(doc['voices']) == (requested if doc['included'] else set()), '音色资源与剧本不匹配')
        book['defaults'] = books.settings(book['defaults'])
        book['roles'] = books.validate_roles(book['roles'])
        chapters, ids, seen = [], set(), set()
        for chapter in book['chapters']:
            cid = books.ident(chapter['id'])
            check(cid not in ids, '章节编号重复')
            ids.add(cid)
            chapters.append(dict(id=cid, title=books.string(chapter['title']), lead=books.number(chapter['lead']),
                                 lines=books.validate_lines(chapter['lines'], book['roles'], seen)))
            illustrations.validate(chapters[-1], chapter.get('pictures', []))
        book['chapters'] = chapters
        for field, limit in (('author', 160), ('description', 2000), ('cover', 80)):
            if field in doc:
                book[field] = books.string(doc[field], limit, False)
        for name in illustrations.assets(book):
            path = illustrations.path_for(stage, name)
            self.copy('images/' + name, path, illustrations.MAX_IMAGE)
            with path.open('rb') as f:
                check(raster(f.read(16)) == path.suffix[1:], '插图格式无效')
        if doc['included']:
            for i in references:
                path = stage / 'references' / f'{i}.wav'
                self.copy('references/' + path.name, path, MAX_REF)
                audio_duration(path, 44100)
        return book, requested, 0 if doc['included'] else len(references)

    def recordings(self, book, stage):
        rows = {(c['id'], r['id']): r for c in book['chapters'] for r in c['lines']}
        pinned = {pair for pair, row in rows.items() if row['pin']}
        check(isinstance(self.doc['takes'], list), '录音清单无效')
        for take in self.doc['takes']:
            tid = books.uid(take['id'])
            pair = (take['chapterId'], take['lineId'])
            row = rows[pair]
            folder = stage / 'audio' / tid
            wav = folder / 'sample.wav'
            self.copy('audio/' + tid + '.wav', wav, MAX_TAKE)
            record = dict(id=tid, chapterId=pair[0], lineId=pair[1], duration=audio_duration(wav),
                          text=books.string(take['text'], 500), role=books.string(take['role'], 40))
            if 'subtitle' in take:
                record['subtitle'] = books.string(take['subtitle'], 500, False)
            if 'importedFile' in take:
                record['importedFile'] = books.string(take['importedFile'], 512)
            else:
                record.update(voiceName=books.string(take['voiceName'], 512),
                              style=books.string(take.get('style', ''), 300, False),
                              seed=books.number(take['seed'], -1, 2**31 - 1))
            if row['pin'] == tid:
                check(row['text'] == record['text'] and row['role'] == record['role'], '当前录音与台词不匹配')
                pinned.remove(pair)
            info = folder / 'info.json'
            save(info, record)
            # inventory sorts by completion time, not by recording ID.
            stamp = take['completedNs']
            check(type(stamp) is int and 0 <= stamp < 2**63, '录音时间无效')
            os.utime(info, ns=(stamp, stamp))
        check(not pinned, '项目缺少当前录音')


def matches(folder, item, current):
    if voice_metadata(item) != voice_metadata(load(current / 'info.json')):
        return False
    for name in voices.voice_files(item):
        a, b = folder / name, current / name
        if a.is_file() != b.is_file() or (a.is_file() and not filecmp.cmp(a, b, shallow=False)):
            return False
    return True


def publish(book, stage, requested, assets, rules):
    names = {load(path)['title'] for path in books.ROOT.glob('*/book.json')}
    original = book['title']
    n = 1
    while book['title'] in names:
        suffix = '（导入）' if n == 1 else f'（导入 {n}）'
        book['title'] = original[:80-len(suffix)] + suffix
        n += 1
    mapping, installs = {}, []
    for old in requested:
        current = tts.directory(tts.VOICES, old) if (tts.VOICES / old / 'info.json').is_file() or tts.builtin_voice(old) else None
        if old not in assets:
            mapping[old] = old if current else ''
            continue
        folder, item = assets[old]
        if current and matches(folder, item, current):
            mapping[old] = old
            continue
        new = tts.uid() if current or (tts.VOICES / old).exists() else old
        mapping[old] = new
        save(folder / 'info.json', dict(item, id=new))
        installs.append((folder, tts.VOICES / new))
    for params in layers(book):
        if params.get('voice') in mapping:
            params['voice'] = mapping[params['voice']]
    save(stage / 'book.json', book)
    installs.append((stage, books.ROOT / book['id']))
    moved = []
    try:
        for source, dest in installs:
            dest.parent.mkdir(exist_ok=True, parents=True)
            check(not dest.exists(), '项目或音色已存在，请重试')
            source.rename(dest)
            moved.append((source, dest))
        if rules:
            data = pronunciation.state()
            data['books'][book['id']] = rules
            data['revision'] += 1
            save(pronunciation.STORE, data)
    except Exception:
        for source, dest in reversed(moved):
            dest.rename(source)
        raise
    return dict(book=book['id'], chapter=book['chapters'][0]['id'], title=book['title'],
                voices=len(installs)-1, missing=sum(not v for v in mapping.values()))


def restore(req, mutex):
    check(isinstance(req.get('path'), str), '请选择有声书项目 ZIP')
    source = Path(req['path'])
    check(source.is_absolute() and source.is_file() and source.suffix.lower() == '.zip', '请选择有声书项目 ZIP')
    try:
        with tempfile.TemporaryDirectory(dir=books.DATA, prefix='.book-') as tmp:
            stage = Path(tmp) / 'project'
            stage.mkdir()
            with zipfile.ZipFile(source) as z:
                package = Package(z)
                rules = pronunciation.validate(package.doc['readings'])
                book, requested, omitted = package.manuscript(stage, tts.uid())
                package.recordings(book, stage)
                assets = {}
                for old in package.doc['voices']:
                    folder = Path(tmp) / old
                    assets[old] = folder, package.voice(old, folder)
                check(not package.files, '项目包包含未声明的文件')
            with mutex, tts.lock:
                return dict(publish(book, stage, requested, assets, rules), omitted=omitted,
                            takes=len(package.doc['takes']))
    except (ValueError, KeyError, TypeError, AttributeError, RuntimeError, EOFError, wave.Error,
            zipfile.BadZipFile, zlib.error, OverflowError) as exc:
        raise HTTPException(400, '项目包损坏或内容无效，请重新导出') from exc
    except OSError as exc:
        raise HTTPException(400, '导入失败，请检查文件权限和剩余空间') from exc
