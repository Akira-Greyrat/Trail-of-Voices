"""Local audiobook scripts, immutable takes and sample-accurate chapter mixes."""
import hashlib
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import wave
from functools import lru_cache
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException
from fastapi.responses import FileResponse

import tts
import pronunciation
import illustrations
from common import DATA, FF, load, save
from tts import check

ROOT = DATA / 'books'
mix_lock = threading.Lock()


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def uid(value):
    check(isinstance(value, str) and re.fullmatch(r'\d{8}_\d{6}_\d{6}', value), '编号无效')
    return value


def ident(value):
    check(isinstance(value, str) and re.fullmatch('[a-f0-9]{32}', value), '剧本编号无效')
    return value


def string(value, limit=80, required=True):
    check(isinstance(value, str) and len(value.strip()) <= limit and (not required or value.strip()),
          f'请检查名称或文本，最多 {limit} 字')
    return value.strip()


def number(value, low=0, high=60):
    check(type(value) in (int, float) and low <= value <= high, f'数值范围为 {low} 到 {high}')
    return value


def chapter(title):
    return dict(id=uuid4().hex, title=string(title), lead=0, lines=[])


def read(key, revision=None):
    book = load(ROOT / uid(key) / 'book.json')
    check(book, '找不到书籍')
    if revision is not None and book['revision'] != revision:
        raise HTTPException(409, '书籍已更新，请重新打开后再修改')
    return book


def editable_roles(book):
    if 'defaults' in book or os.environ.get('VOICE_STUDIO_PREVIEW') == '060':
        return book['roles']
    # A legacy book stores UI defaults on every character. Don't write a
    # conversion just because someone previews a chapter or adds a chapter.
    roles = {}
    for name, role in book['roles'].items():
        defaults = dict(steps=40, scale=1, style='')
        if name != '旁白':
            defaults['voice'] = ''
        roles[name] = {k: v for k, v in role.items() if v != defaults.get(k)}
    return roles


def write(book):
    book['revision'] += 1
    save(ROOT / book['id'] / 'book.json', book)
    return book


def find(book, key):
    item = next((c for c in book['chapters'] if c['id'] == key), None)
    check(item, '章节不存在')
    return item


# Keep only explicitly changed fields. Absent keys inherit, including empty strings
# and empty reference lists when a narrower scope intentionally clears a value.
LIMITS = {'steps': (4, 100), 'scale': (.5, 2), 'seconds': (0, 60), 'seed': (-1, 2147483647),
          **{k: (0, 10) for k in ('cfgText','cfgVoice','cfgSpeaker','cfgStyle','cfgTag')}}


def settings(raw):
    check(isinstance(raw, dict), '参数格式错误')
    out = {}
    for k, v in raw.items():
        if k in LIMITS:
            number(v, *LIMITS[k])
            if k in ('steps', 'seed'):
                check(v == int(v), '步数和种子必须为整数')
                v = int(v)
            if k == 'seconds':
                check(v == 0 or v >= .5, '指定时长最短为 0.5 秒')
        elif k == 'voice':
            if v not in ('', 'base'):
                uid(v)
        elif k == 'model':
            check(any(v in options for options in tts.engine.MODELS.values()), '模型无效')
        elif k in ('style', 'voiceCaption'):
            v = string(v, 300, False)
        elif k == 'describe':
            check(type(v) is bool, '音色模式无效')
        elif k == 'references':
            check(isinstance(v, list) and len(v) <= 20 and all(
                isinstance(f, str) and '\0' not in f and Path(f).is_absolute() for f in v), '参考音频路径无效')
        else:
            raise HTTPException(400, '未知的配音参数')
        out[k] = v
    return out


def line_settings(row):
    return row.get('params', {'style':row['style']} if row.get('style') else {})


def effective(book, row):
    narrator = {'voice': 'base'} if row['role'] == '旁白' else {}
    args = {**narrator, **book.get('defaults', {}), **book['roles'].get(row['role'], {}), **line_settings(row)}
    if args.get('seed', -1) == -1:
        args['seed'] = row['seed']
    if args.get('describe'):
        check(args.get('voiceCaption','').strip(), '请填写声音描述')
        args.update(voice='', references=[], cfgSpeaker=5)
    else:
        check(args.get('voice') or args.get('references'), '未分配音色')
        if args.get('voice') == 'base':
            args['voice'] = ''
        args.update(voiceCaption='', cfgVoice=3)
    if args.get('seconds'):
        args['scale'] = 1
    return dict(args, text=row['text'])


MARK = re.compile(r'</?([a-zA-Z][\w-]*)>|\[([^\]\r\n]+)\]')


def control_tags(state):
    catalog = tts.tag_catalog(tts.engine.for_model(state, 'v5'))
    scopes = {x['tag'] for x in catalog.get('scopes', [])} | {'soft', 'whisper'}
    phrases = {x['en'] for x in catalog.get('phrases', [])} | {'sigh', 'short pause'}
    return scopes, phrases


def subtitle(text, tags, validate=False):
    scopes, phrases = tags
    stack = []

    def clean(match):
        full = match.group()
        scope, phrase = match.groups()
        if phrase:
            return '' if phrase in phrases else full
        if validate:
            check(scope in scopes, '无法识别 ' + full)
            if full.startswith('</'):
                check(stack and stack.pop() == scope, '请检查语气标签的配对顺序')
            else:
                stack.append(scope)
        return '' if scope in scopes else full

    result = MARK.sub(clean, text).strip()
    if validate:
        check(not stack, '请补全语气结束标记')
        check(not re.search(r'<([\w-]+)>\s*</\1>', text), '请在语气标记中填写台词')
    return result


def update(book, req):
    check('defaults' in req or 'defaults' not in book, '请使用新版编辑器保存书籍')
    migrating = 'defaults' in req and 'defaults' not in book and any(c['lines'] for c in book['chapters'])
    if 'defaults' in req:
        book['defaults'] = settings(req['defaults'])
    c = find(book, req.get('chapter'))
    book['title'] = string(req.get('title'))
    c['title'] = string(req.get('name'))
    c['lead'] = number(req.get('lead'))
    cast = validate_roles(req.get('roles'))
    check(all(r['role'] in cast for other in book['chapters'] if other != c for r in other['lines']),
          '其他章节仍在使用该角色')
    book['roles'] = cast
    seen = {x['id'] for other in book['chapters'] if other != c for x in other['lines']}
    result = validate_lines(req.get('lines'), cast, seen)
    if 'defaults' not in req:
        for row in result:
            row['style'] = row.pop('params').get('style', '')
    if migrating:
        original = ROOT / book['id'] / 'book.json'
        backup = original.with_name('book.before-061.json')
        if original.exists() and not backup.exists():
            save(backup, load(original))
    illustrations.reanchor(c, result)
    c['lines'] = result
    if 'artwork' in req:
        illustrations.edit(ROOT / book['id'], book, c, req['artwork'])
    return write(book)


def validate_roles(roles):
    check(isinstance(roles, dict) and len(roles) <= 200, '每本书最多 200 个角色')
    cast = {}
    for name, r in roles.items():
        check(string(name, 40) == name and isinstance(r, dict) and
              name not in ('__proto__', 'constructor', 'prototype'), '请检查角色名')
        cast[name] = settings(r)
    return cast


def validate_lines(lines, cast, seen):
    check(isinstance(lines, list) and len(lines) <= 3000, '每章最多 3000 句，请拆分章节')
    result = []
    for row in lines:
        check(isinstance(row, dict), '台词格式错误')
        key = ident(row.get('id'))
        check(key not in seen, '台词编号重复')
        seen.add(key)
        seed = row.get('seed')
        check(type(seed) is int and 0 <= seed < 2**31, '种子范围为 0 到 2147483647')
        check(isinstance(row.get('role'), str) and row['role'] in cast, '请先添加角色')
        result.append(dict(id=key, text=string(row.get('text'), 500, False),
                           role=string(row.get('role'), 40), gap=number(row.get('gap')), seed=seed,
                           params=settings(line_settings(row)),
                           pin=uid(row['pin']) if row.get('pin') else ''))
    return result


def signature(job, line_id, assets=None):
    """Do not let script position, pause, display names or queue ids affect audio."""
    r = job['record']
    assets = {} if assets is None else assets
    key = (r['voice'], r['model'], tuple(r.get('references', [])))
    if key not in assets:
        assets[key] = file_stamps(job)
    inputs = [line_id, job['args'], r['voice'], assets[key]]
    if 'spokenText' in r:
        inputs.append(r['text'])
    return digest(inputs)


def file_stamps(job):
    r = job['record']
    paths = job['engine']['paths']
    files = [paths[r['model']], paths['codec']]
    files.extend(Path(f) for f in r.get('references', []))
    if 'ref_wav' in job['args']:
        files.append(Path(job['args']['ref_wav']))
    if 'lora_adapter' in job['args']:
        files.extend(sorted(p for p in Path(job['args']['lora_adapter']).rglob('*') if p.is_file()))
    stamps = []
    for path in files:
        st = path.stat()
        stamps.append((str(path), st.st_size, st.st_mtime_ns))
    return stamps


def take_folder(task):
    return ROOT / uid(task['bookId']) / ('excerpts' if task.get('excerpt') else 'audio') / uid(task['attempt'])


def excerpt_spec(book, req):
    # Only the selected text is queued. It must never replace a full take.
    row = dict(id=uuid4().hex, text=string(req.get('text'), 500), role=string(req.get('role'), 40),
               seed=0, params=settings(req.get('params')), pin='')
    check(row['params'].get('seed', -1) >= 0, '缺少试听种子')
    state = tts.engine.inspect()
    job = tts.prepare_job(effective({'roles': {}}, row), state)
    pronunciation.apply(job, pronunciation.snapshot(book['id'])(row['text']))
    subtitle(row['text'], control_tags(state), job['engine']['version'] == 'v5')
    public = tts.public_job({'record': dict(job['record'], id='')})
    public.pop('id')
    return dict(kind='tts', label='选区试听', request=job['record'], bookId=book['id'],
                chapterId=find(book, req.get('chapter'))['id'], lineId=row['id'], excerpt=True,
                role=row['role'], audioKey=signature(job, row['id']), **public)


def prune_excerpts(key):
    cutoff = time.time() - 86400
    for folder in (ROOT / key / 'excerpts').glob('*'):
        try:
            if (not re.fullmatch(r'\d{8}_\d{6}_\d{6}', folder.name)
                    or folder.is_symlink() or folder.stat().st_mtime >= cutoff):
                continue
            for name in ('sample.wav', 'info.json', 'synthesis.log'):
                (folder / name).unlink(missing_ok=True)
            folder.rmdir()
        except OSError:
            pass


def attach(task, job):
    """Only the queued snapshot can be written, never mutate the live script."""
    check(signature(job, task['lineId']) == task['audioKey'], '生成模型或音色已变化，请在有声书中重新生成')
    job['destination'] = take_folder(task)
    if 'subtitle' in task:
        job['record']['subtitle'] = task['subtitle']
    for field in ('lineId', 'audioKey', 'role', 'chapterId'):
        job['record'][field] = task[field]


def completed(task):
    if not task.get('attempt'):
        return False
    folder = take_folder(task)
    return (folder / 'info.json').is_file() and (folder / 'sample.wav').is_file()


@lru_cache(maxsize=8192)
def take_info(path, modified):
    record = load(path)
    # TTS metadata is rounded for display. Use exact frame counts for cue times.
    with wave.open(str(path.parent/'sample.wav'), 'rb') as audio:
        return dict(record, frames=audio.getnframes(), rate=audio.getframerate())


def import_recording(key, req, mutex):
    """Decode outside the scheduler lock, then publish one immutable take and pin it."""
    revision = req.get('revision')
    check(type(revision) is int, '请刷新书籍')
    with mutex:
        book = read(key, revision)
        c = find(book, req.get('chapter'))
        line_id = ident(req.get('line'))
        row = next((r for r in c['lines'] if r['id'] == line_id), None)
        check(row and row['text'].strip(), '请先填写本句台词')
    source = req.get('path')
    check(isinstance(source, str) and Path(source).is_absolute() and Path(source).is_file(),
          '请选择存在的本地录音文件')
    source = Path(source)
    check(source.suffix.lower() in {'.wav', '.flac', '.mp3', '.aac', '.m4a', '.ogg', '.opus', '.wma'},
          '请选择 WAV、FLAC、MP3、AAC、M4A、OGG、Opus 或 WMA 录音')
    base = ROOT / key
    attempt = tts.uid()
    dest = base / 'audio' / attempt
    try:
        # Keep an in-flight decode outside the project if it is archived meanwhile.
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            staging = Path(tmp) / attempt
            staging.mkdir()
            wav = staging / 'sample.wav'
            cmd = FF + ['-xerror', '-protocol_whitelist', 'file', '-format_whitelist',
                        'wav,flac,mp3,aac,mov,ogg,asf', '-i', str(source), '-map', '0:a:0',
                        '-map_metadata', '-1', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', str(wav)]
            result = subprocess.run(cmd, timeout=120, creationflags=tts.flags, capture_output=True)
            check(not result.returncode and wav.is_file(), '无法读取录音，请检查音频格式和文件完整性')
            with wave.open(str(wav), 'rb') as audio:
                check(audio.getnframes() > 0, '录音没有声音数据')
                duration = audio.getnframes() / audio.getframerate()
            record = dict(id=attempt, chapterId=c['id'], lineId=line_id, role=row['role'],
                          text=row['text'], importedFile=source.name, duration=round(duration, 2))
            save(staging / 'info.json', record)
            with mutex:
                read(key, revision)
                dest.parent.mkdir(exist_ok=True)
                staging.rename(dest)
                row['pin'] = attempt
                try:
                    write(book)
                except Exception:
                    dest.rename(staging)
                    raise
        return dict(id=attempt, revision=book['revision'])
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(400, '导入录音超时，请检查文件或先裁剪至单句') from exc
    except (OSError, wave.Error, EOFError) as exc:
        raise HTTPException(400, '导入失败，请检查录音、磁盘空间和文件权限') from exc


def inventory(key, cid=None):
    takes = {}
    for path in (ROOT / key / 'audio').glob('*/info.json'):
        try:
            modified = path.stat().st_mtime_ns
            record = take_info(path, modified)
            if (cid is not None and record['chapterId'] != cid) or (path.parent / 'sample.wav').stat().st_size <= 44:
                continue
            takes.setdefault(record['lineId'], []).append((modified, record['id'], record))
        except (OSError, KeyError, ValueError, wave.Error, EOFError):
            continue
    # A render can finish after an import even though its task ID is older.
    # Each immutable info.json is written when the recording is complete.
    return {line: [item[2] for item in sorted(history, key=lambda item: item[:2], reverse=True)]
            for line, history in takes.items()}


def render_targets(req, chapter):
    if 'lines' in req:
        raw = req['lines']
        check('line' not in req and isinstance(raw, list) and 0 < len(raw) <= 3000, '请选择要生成的台词')
        targets = {ident(key) for key in raw}
    elif 'line' in req:
        targets = {ident(req['line'])}
    else:
        return None
    check(targets.issubset({row['id'] for row in chapter['lines']}), '部分台词已不在本章，请重新选择')
    return targets


def plan(book, c, live, *, targets=None, recent=(), takes=None):
    state = tts.engine.inspect()
    read_text = pronunciation.snapshot(book['id'])
    if takes is None:
        takes = inventory(book['id'], c['id'])
    pending = {t['audioKey']: t['state'] for t in live if t.get('bookId') == book['id']}
    failures = {t['audioKey']: t['msg'] for t in reversed(recent)
                if t.get('bookId') == book['id'] and t['state'] == 'error'}
    tags = control_tags(state)
    statuses, specs, assets = {}, [], {}
    for i, row in enumerate(c['lines'], 1):
        key = row['id']
        if targets is not None and key not in targets:
            continue
        history = takes.get(key, [])
        status = statuses[key] = dict(takes=history, current='', reason='', pending='')
        try:
            check(row['text'], '缺台词')
            model = (line_settings(row).get('model') or book['roles'].get(row['role'], {}).get('model')
                     or book.get('defaults', {}).get('model') or state['model'])
            status['subtitle'] = subtitle(row['text'], tags, validate=model.startswith('v5') and not row['pin'])
            if row['pin']:
                take = next((t for t in history if t['id'] == row['pin']), None)
                check(take and take['text'] == row['text'] and take['role'] == row['role'], '选用的录音已失效')
                status['current'] = take['id']
                status['subtitle'] = take.get('subtitle', status['subtitle'])
                continue
            job = tts.prepare_job(effective(book, row), state)
            pronunciation.apply(job, read_text(job['record']['text']))
            audio_key = signature(job, key, assets)
            hit = next((t for t in history if t.get('audioKey') == audio_key), None)
            if hit:
                status['current'] = hit['id']
                status['subtitle'] = hit.get('subtitle', status['subtitle'])
            elif audio_key in pending:
                status['pending'] = pending[audio_key]
            else:
                status['failure'] = failures.get(audio_key, '')
                public = tts.public_job({'record':dict(job['record'], id='')})
                public.pop('id')
                specs.append(dict(kind='tts', label='有声书', request=job['record'], bookId=book['id'],
                                  chapterId=c['id'], lineId=key, role=row['role'], audioKey=audio_key,
                                  subtitle=status['subtitle'], batchName=c['title'], lineNo=i, batchSize=len(c['lines']), **public))
        except HTTPException as exc:
            status['reason'] = exc.detail
        except OSError:
            status['reason'] = '找不到模型或参考录音'
    return statuses, specs


def stamp(frames, rate):
    minutes, ms = divmod(round(frames * 1000 / rate), 60000)
    return f'{minutes//60:02}:{minutes%60:02}:{ms//1000:02},{ms%1000:03}'


def mix(base, c, statuses):
    check(c['lines'], '请先添加台词')
    ids = [statuses[row['id']]['current'] for row in c['lines']]
    missing = [str(i) for i, take in enumerate(ids, 1) if not take]
    check(not missing, '请先完成第 ' + '、'.join(missing[:10]) + ' 句')
    subtitles = [statuses[x['id']].get('subtitle', x['text']) for x in c['lines']]
    key = digest([subtitles, c['id'], c['title'], c['lead'], ids, [r['gap'] for r in c['lines']]])
    folder = base / 'exports' / key
    wav, srt = folder / 'chapter.wav', folder / 'chapter.srt'
    with mix_lock:
        check((base / 'book.json').is_file(), '找不到书籍')
        if not (wav.exists() and srt.exists() and (folder/'timeline.json').exists()):
            folder.mkdir(parents=True, exist_ok=True)
            tmp = folder / 'mix.tmp'
            captions, cues, rate = [], [], 0
            try:
                with wave.open(str(tmp), 'wb') as out:
                    for i, (row, take) in enumerate(zip(c['lines'], ids), 1):
                        with wave.open(str(base / 'audio' / uid(take) / 'sample.wav'), 'rb') as src:
                            if not rate:
                                rate = src.getframerate()
                                out.setparams((1, 2, rate, 0, 'NONE', ''))
                                out.writeframesraw(bytes(2 * round(c['lead'] * rate)))
                            check(src.getparams()[:3] == (1, 2, rate), f'第 {i} 句音频格式不一致，请重新生成')
                            start = out.tell()
                            check(start + src.getnframes() + row['gap'] * rate < 2147483600, '章节过长，请拆分后导出')
                            while chunk := src.readframes(65536):
                                out.writeframesraw(chunk)
                            end = out.tell()
                            check(end > start and end-start == src.getnframes(), f'第 {i} 句录音已损坏')
                            cues.append([start / rate, end / rate])
                            if subtitles[i-1]:
                                captions.append(f"{len(captions)+1}\n{stamp(start,rate)} --> {stamp(end,rate)}\n{subtitles[i-1]}\n")
                            out.writeframesraw(bytes(2 * round(row['gap'] * rate)))
                srt.write_text('\n'.join(captions), encoding='utf8')
                save(folder/'timeline.json', cues)
                tmp.replace(wav)
            except (OSError, wave.Error, EOFError) as exc:
                raise HTTPException(400, '拼接失败，请检查磁盘空间与录音完整性') from exc
            finally:
                tmp.unlink(missing_ok=True)
    return key


READER_DEFAULTS = dict(
    ruby=True, chapter=False, status=False, vertical=False, paged=False, curl=True, picturePage=True,
    bold=False, highlight=True, progressive=True, speed=1,
    font='serif', theme='auto', size=21, leading=1.9, tracking=.04, gap=.8, indent=0,
    top=9, bottom=9, left=18, right=18,
)
READER_RANGES = dict(size=(12, 48), leading=(1, 3), tracking=(0, .5), gap=(0, 3),
                     indent=(0, 4), top=(0, 35), bottom=(0, 35), left=(0, 35), right=(0, 35))
READER_CHOICES = dict(font=('serif', 'sans', 'kai'), theme=('auto', 'paper', 'green', 'night'))


def valid_preference(key, value):
    if key == 'speed':
        return type(value) in (int, float) and value in (.5, .75, 1, 1.25, 1.5, 1.75, 2)
    if key in READER_RANGES:
        low, high = READER_RANGES[key]
        return type(value) in (float, int) and low <= value <= high
    if key in READER_CHOICES:
        return value in READER_CHOICES[key]
    return key in READER_DEFAULTS and type(value) is bool


def reader_preferences():
    saved = load(DATA / 'reader.json', {})
    options = READER_DEFAULTS.copy()
    if isinstance(saved, dict):
        options.update((k, v) for k, v in saved.items() if valid_preference(k, v))
    return options


def reading_mark(book):
    # Keep reading state out of the editable manuscript and its revision counter.
    try:
        mark = load(ROOT / uid(book['id']) / 'reading.json')
    except (ValueError, OSError):
        return None
    if not isinstance(mark, dict):
        return None
    c = next((c for c in book['chapters'] if c['id'] == mark.get('chapter')), None)
    if not c or not c['lines']:
        return None
    rows = c['lines']
    index = next((i for i, row in enumerate(rows) if row['id'] == mark.get('line')), None)
    if index is None:
        old = mark.get('index')
        index = min(old, len(rows)-1) if type(old) is int and old >= 0 else 0
        mark = {}
    def bounded(field, limit, default=0):
        v = mark.get(field)
        return v if type(v) in (int, float) and 0 <= v <= limit else default
    return dict(chapter=c['id'], index=index, line=rows[index]['id'],
                offset=int(bounded('offset', 100000)), align=bounded('align', 1),
                picture=mark.get('picture'), signature=mark.get('signature'), seconds=bounded('seconds', 2147483600))


def shelf_info(book, folder):
    mark = folder / 'reading.json'
    return dict(author=book.get('author', ''), description=book.get('description', ''),
                cover=book.get('cover', ''), tags=book.get('tags', []),
                favorite=book.get('favorite', False), finished=book.get('finished', False),
                added=folder.stat().st_ctime, lastRead=mark.stat().st_mtime if mark.exists() else 0)


def set_metadata(book, folder, req):
    import base64
    import binascii
    for field, limit in [('title', 160 if book.get('format') else 80), ('author', 160), ('description', 2000)]:
        if field in req:
            book[field] = string(req[field], limit, field == 'title')
    for key in ('favorite', 'finished'):
        if key in req:
            check(type(req[key]) is bool, '书籍状态无效')
            book[key] = req[key]
    if 'tags' in req:
        tags = req['tags']
        check(isinstance(tags, list) and len(tags) <= 24, '每本书最多 24 个标签')
        book['tags'] = list(dict.fromkeys(string(t, 32) for t in tags))
    if 'coverData' in req:
        data = req['coverData']
        check(isinstance(data, str) and len(data) <= illustrations.MAX_IMAGE * 4 // 3, '封面过大')
        try:
            raw = base64.b64decode(data, validate=True)
        except (ValueError, binascii.Error):
            check(False, '封面数据无效')
        book['cover'] = illustrations.store(folder, raw) if data else ''


def install(app, mutex, live, enqueue, recent):
    import book_packages

    @app.post('/api/books/import')
    def import_book(req: dict):
        return book_packages.restore(req, mutex)

    @app.post('/api/reader/{key}/bookmark/{cid}')
    def bookmark(key: str, cid: str, req: dict):
        line = req.get('line')
        offset = req.get('offset')
        check(type(offset) is int and 0 <= offset <= 100000, '阅读位置有误')
        mark = dict(chapter=cid, line=line, offset=offset, align=number(req.get('align'), 0, 1))
        signature = req.get('signature')
        if signature is not None:
            check(isinstance(signature, str) and re.fullmatch('[0-9a-f]{64}', signature), '章节音频编号无效')
            mark.update(signature=signature, seconds=number(req.get('seconds'), 0, 2147483600))
        with mutex:
            c = find(read(key), cid)
            if isinstance(line, str) and line.startswith('pic-'):
                pic = next((p for i, p in enumerate(c.get('pictures', []))
                            if line == f"pic-{i}-{p['image']}"), None)
                check(pic and c['lines'], '插图已变更，请重新打开章节')
                line = pic['after'] or c['lines'][0]['id']
                mark.update(picture=mark['line'], line=line)
            index = next((i for i, row in enumerate(c['lines']) if row['id'] == ident(line)), None)
            check(index is not None, '本句已被移除，请重新打开章节')
            save(ROOT / key / 'reading.json', dict(mark, index=index))
        return {'ok': True}

    @app.get('/api/reader/shortcuts')
    def reader_shortcuts():
        keys = load(DATA / 'reader-shortcuts.json', {})
        return keys if isinstance(keys, dict) else {}

    @app.post('/api/reader/shortcuts')
    def save_reader_shortcuts(req: dict):
        check(len(req) <= 64 and all(
            re.fullmatch(r'[A-Za-z]{1,32}', action) and isinstance(key, str) and
            (not key or re.fullmatch(r'(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?[A-Za-z0-9]{1,24}', key))
            for action, key in req.items()), '快捷键格式有误')
        assigned = [key for key in req.values() if key]
        check(len(set(assigned)) == len(assigned), '快捷键不能重复')
        with mutex:
            save(DATA / 'reader-shortcuts.json', req)
        return req

    @app.post('/api/reader/preferences')
    def preferences(req: dict):
        check(req and all(valid_preference(k, v) for k, v in req.items()), '阅读设置有误')
        with mutex:
            options = reader_preferences()
            options.update(req)
            save(DATA / 'reader.json', options)
        return options

    @app.post('/api/reader/{key}/{cid}')
    def reader(key: str, cid: str):
        # Always use a single saved revision for both the captions and the mix.
        with mutex:
            b = read(key)
            c = find(b, cid)
            prefs = reader_preferences()
            mark = reading_mark(b)
            if mark and mark['chapter'] != cid:
                mark = None
        check(c['lines'], '本章还没有台词')
        statuses, _ = plan(b, c, [])
        lines = [dict(id=row['id'], text=statuses[row['id']].get('subtitle', row['text']),
                      voiced=bool(statuses[row['id']]['current'])) for row in c['lines']]
        # A partial mix has a dense audio timeline but the manuscript keeps every row.
        cue_lines = [i for i, line in enumerate(lines) if line['voiced']]
        missing = len(lines) - len(cue_lines)
        result = dict(title=b['title'], name=c['title'], lines=lines, missing=missing,
                      book=key, chapter=cid, mark=mark,
                      prefs=prefs, defaults=READER_DEFAULTS, limits=READER_RANGES, path='', cues=[], position=0)
        result['cueLines'] = []
        if cue_lines:
            try:
                # Only the reader skips missing lines. Export still requires a complete chapter.
                playable = dict(c, lines=[c['lines'][i] for i in cue_lines], lead=0) if missing else c
                signature = mix(ROOT / key, playable, statuses)
                folder = ROOT / key / 'exports' / signature
                result.update(path=f'books/audio/{key}/chapter/{signature}',
                              cues=load(folder / 'timeline.json'), cueLines=cue_lines,
                              position=load(folder / 'resume.json', 0) if not mark else 0)
                if mark and mark['signature'] == signature:
                    result.update(position=mark['seconds'])
            except HTTPException as exc:
                result.update(warning=exc.detail)
        return illustrations.interleave(result, c) if os.getenv('VOICE_STUDIO_PREVIEW') in ('070','071') else result

    @app.get('/api/books/{key}/image/{name}')
    def book_image(key: str, name: str):
        return illustrations.response(ROOT / uid(key), name)

    @app.post('/api/reader/{key}/position/{signature}')
    def resume(key: str, signature: str, req: dict):
        check(re.fullmatch('[0-9a-f]{64}', signature), '章节音频编号无效')
        folder = ROOT / uid(key) / 'exports' / signature
        with mutex:
            check((folder / 'chapter.wav').is_file(), '章节音频不存在')
            save(folder / 'resume.json', number(req.get('seconds'), 0, 2147483600))
        return {'ok': True}

    @app.get('/api/books')
    def catalog():
        with mutex:
            result = []
            for path in sorted(ROOT.glob('*/book.json'), reverse=True):
                b = load(path)
                mark = reading_mark(b)
                progress = dict(chapter=mark['chapter'], index=mark['index']) if mark else None
                result.append(dict(id=b['id'], title=b['title'], revision=b['revision'], progress=progress, **shelf_info(b, path.parent), chapters=[
                    dict(id=c['id'], title=c['title'], count=len(c['lines'])) for c in b['chapters']]))
            return result

    @app.post('/api/books')
    def create(req: dict):
        with mutex:
            book = dict(id=tts.uid(), revision=0, title=string(req.get('title')),
                        roles={}, chapters=[chapter('第一章')])
            (ROOT / book['id']).mkdir(parents=True)
            write(book)
            return dict(book=book['id'], chapter=book['chapters'][0]['id'])

    @app.get('/api/books/{key}/{cid}')
    def view(key: str, cid: str):
        with mutex:
            b = read(key)
            c = find(b, cid)
            active = list(live())
            history = list(recent())
        statuses, _ = plan(b, c, active, recent=history)
        return dict(title=b['title'], revision=b['revision'], name=c['title'], chapter=cid,
                    cover=b.get('cover',''), pictures=c.get('pictures', []),
                    roles=editable_roles(b), defaults=b.get('defaults', {}),
                    lines=[dict(x, params=line_settings(x)) for x in c['lines']], lead=c['lead'], statuses=statuses)

    @app.post('/api/books/{key}/{action}')
    def command(key: str, action: str, req: dict):
        if action == 'package':
            return book_packages.export(key, req, mutex, live)
        if action == 'import':
            return import_recording(key, req, mutex)
        if action in ('folder', 'delete'):
            folder = ROOT / uid(key)
            check(folder.resolve() == ROOT.resolve() / key, '有声书项目目录无效')
            if action == 'folder':
                check((folder / 'book.json').is_file(), '找不到书籍')
                images = req.get('images') is True
                try:
                    if images:
                        folder = folder / 'images'
                        check(folder.resolve() == ROOT.resolve() / key / 'images', '图片目录无效')
                        folder.mkdir(exist_ok=True)
                    os.startfile(folder)
                except OSError as exc:
                    raise HTTPException(400, '无法打开图片目录' if images else '无法打开项目所在文件夹') from exc
                return {'ok': True}
            check(type(req.get('revision')) is int, '请刷新书籍')
            with mix_lock, mutex:
                book = read(key, req['revision'])
                check(book['id'] == key, '书籍编号与目录不符')
                check(not any(t.get('bookId') == key for t in live()),
                      '本书还有配音任务，请先等待完成或在任务队列中取消')
                archive = DATA / 'archived-books'
                try:
                    archive.mkdir(exist_ok=True)
                    check(archive.resolve() == DATA.resolve() / archive.name, '归档目录无效')
                    check(not (archive / key).exists(), '归档目录中已有同编号项目，请先检查归档')
                    folder.rename(archive / key)
                except OSError as exc:
                    raise HTTPException(400, '无法删除项目，请检查文件是否被占用或目录是否可写') from exc
            return {'ok': True}
        with mutex:
            check(type(req.get('revision')) is int, '请刷新书籍')
            b = read(key, req['revision'])
            if action == 'metadata':
                set_metadata(b, ROOT / key, req)
                return dict(revision=write(b)['revision'])
            if action == 'save':
                return dict(revision=update(b, req)['revision'])
            if action == 'append':
                new = chapter(req.get('name'))
                b['chapters'].append(new)
                write(b)
                return dict(book=key, chapter=new['id'])
            c = find(b, req.get('chapter'))
            if action == 'artwork':
                illustrations.edit(ROOT / key, b, c, req.get('artwork'))
                return dict(revision=write(b)['revision'])
            if action == 'excerpt':
                spec = excerpt_spec(b, req)
                prune_excerpts(key)
                return dict(id=enqueue([spec])[0])
            if action == 'render':
                targets = render_targets(req, c)
                statuses, specs = plan(b, c, live(), targets=targets)
                check(statuses, '没有可生成的台词')
                if 'line' in req:
                    line_id = req['line']
                    check(not statuses[line_id]['reason'], statuses[line_id]['reason'] or '无法生成')
                slots = max(0, 500 - len(live()))
                check(slots or not specs, '队列已满，请稍后补齐')
                accepted = enqueue(specs[:slots]) if specs else []
                return dict(count=len(accepted), remaining=len(specs)-len(accepted),
                            blocked=sum(bool(s['reason']) for s in statuses.values()))
            check(action in ('preview', 'export'), '未知操作')
            active = list(live())
        statuses, _ = plan(b, c, active)
        signature = mix(ROOT / key, c, statuses)
        folder = ROOT / key / 'exports' / signature
        if action == 'export' and req.get('open') is True:
            os.startfile(folder)
        return dict(path=f'books/audio/{key}/chapter/{signature}', folder=str(folder), cues=load(folder/'timeline.json'))

    @app.post('/api/books/audio/{key}/{take}/folder')
    def open_take_folder(key: str, take: str):
        folder = tts.directory(ROOT / uid(key) / 'audio', uid(take))
        check((folder / 'sample.wav').is_file(), '录音已移动或不存在')
        try:
            os.startfile(folder)
        except OSError as exc:
            raise HTTPException(400, '无法打开录音所在文件夹') from exc
        return {'ok': True}

    @app.get('/api/books/audio/{key}/{take}')
    def audio(key: str, take: str):
        folder = tts.directory(ROOT / uid(key) / 'audio', uid(take))
        return FileResponse(folder / 'sample.wav', media_type='audio/wav')

    @app.get('/api/books/audio/{key}/excerpt/{take}')
    def excerpt_audio(key: str, take: str):
        folder = tts.directory(ROOT / uid(key) / 'excerpts', uid(take))
        return FileResponse(folder / 'sample.wav', media_type='audio/wav')

    @app.get('/api/books/audio/{key}/chapter/{signature}')
    def chapter_audio(key: str, signature: str):
        check(re.fullmatch('[0-9a-f]{64}', signature), '章节音频编号无效')
        wav = ROOT / uid(key) / 'exports' / signature / 'chapter.wav'
        check(wav.is_file(), '章节音频不存在')
        return FileResponse(wav, media_type='audio/wav')
