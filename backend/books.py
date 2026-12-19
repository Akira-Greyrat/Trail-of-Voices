"""Local audiobook scripts, immutable takes and sample-accurate chapter mixes."""
import hashlib
import json
import os
import re
import threading
import time
import wave
from functools import lru_cache
from pathlib import Path
from uuid import uuid4

from fastapi import HTTPException
from fastapi.responses import FileResponse

import tts
from common import DATA, load, save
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
            check(v in ('v5', 'v5-int8', 'v4.1', 'v4.1-int8'), '模型无效')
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
    catalog = tts.tag_catalog(state)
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
    roles = req.get('roles')
    check(isinstance(roles, dict) and len(roles) <= 200, '每本书最多 200 个角色')
    cast = {}
    for name, r in roles.items():
        check(string(name, 40) == name and isinstance(r, dict) and
              name not in ('__proto__', 'constructor', 'prototype'), '请检查角色名')
        cast[name] = settings(r)
    check(all(r['role'] in cast for other in book['chapters'] if other != c for r in other['lines']),
          '其他章节仍在使用该角色')
    book['roles'] = cast
    lines = req.get('lines')
    check(isinstance(lines, list) and len(lines) <= 3000, '每章最多 3000 句，请拆分章节')
    seen = {x['id'] for other in book['chapters'] if other != c for x in other['lines']}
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
        if 'defaults' not in req:
            result[-1]['style'] = result[-1].pop('params').get('style', '')
    if migrating:
        original = ROOT / book['id'] / 'book.json'
        backup = original.with_name('book.before-061.json')
        if original.exists() and not backup.exists():
            save(backup, load(original))
    c['lines'] = result
    return write(book)


def signature(job, line_id, assets=None):
    """Do not let script position, pause, display names or queue ids affect audio."""
    r = job['record']
    assets = {} if assets is None else assets
    key = (r['voice'], r['model'], tuple(r.get('references', [])))
    if key not in assets:
        assets[key] = file_stamps(job)
    return digest([line_id, job['args'], r['voice'], assets[key]])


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
    subtitle(row['text'], control_tags(state), state['version'] == 'v5')
    job = tts.prepare_job(effective({'roles': {}}, row), state)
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


def inventory(key, cid):
    takes = {}
    for path in sorted((ROOT / key / 'audio').glob('*/info.json'), reverse=True):
        try:
            record = take_info(path, path.stat().st_mtime_ns)
            if record['chapterId'] != cid or (path.parent / 'sample.wav').stat().st_size <= 44:
                continue
            takes.setdefault(record['lineId'], []).append(record)
        except (OSError, KeyError, ValueError, wave.Error, EOFError):
            continue
    return takes


def plan(book, c, live, line_id=None, recent=()):
    state = tts.engine.inspect()
    takes = inventory(book['id'], c['id'])
    pending = {t['audioKey']: t['state'] for t in live if t.get('bookId') == book['id']}
    failures = {t['audioKey']: t['msg'] for t in reversed(recent)
                if t.get('bookId') == book['id'] and t['state'] == 'error'}
    tags = control_tags(state)
    statuses, specs, assets = {}, [], {}
    for i, row in enumerate(c['lines'], 1):
        key = row['id']
        if line_id and key != line_id:
            continue
        history = takes.get(key, [])
        status = statuses[key] = dict(takes=history, current='', reason='', pending='')
        try:
            check(row['text'], '缺台词')
            status['subtitle'] = subtitle(row['text'], tags, validate=state.get('version') == 'v5' and not row['pin'])
            if row['pin']:
                take = next((t for t in history if t['id'] == row['pin']), None)
                check(take and take['text'] == row['text'] and take['role'] == row['role'], '选用的录音已失效')
                status['current'] = take['id']
                status['subtitle'] = take.get('subtitle', status['subtitle'])
                continue
            job = tts.prepare_job(effective(book, row), state)
            audio_key = signature(job, key, assets)
            hit = next((t for t in history if t['audioKey'] == audio_key), None)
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


def install(app, mutex, live, enqueue, recent):
    @app.get('/api/books')
    def catalog():
        with mutex:
            result = []
            for path in sorted(ROOT.glob('*/book.json'), reverse=True):
                b = load(path)
                result.append(dict(id=b['id'], title=b['title'], chapters=[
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
                    roles=editable_roles(b), defaults=b.get('defaults', {}),
                    lines=[dict(x, params=line_settings(x)) for x in c['lines']], lead=c['lead'], statuses=statuses)

    @app.post('/api/books/{key}/{action}')
    def command(key: str, action: str, req: dict):
        with mutex:
            check(type(req.get('revision')) is int, '请刷新书籍')
            b = read(key, req['revision'])
            if action == 'save':
                return dict(revision=update(b, req)['revision'])
            if action == 'append':
                new = chapter(req.get('name'))
                b['chapters'].append(new)
                write(b)
                return dict(book=key, chapter=new['id'])
            c = find(b, req.get('chapter'))
            if action == 'excerpt':
                spec = excerpt_spec(b, req)
                prune_excerpts(key)
                return dict(id=enqueue([spec])[0])
            if action == 'render':
                line_id = ident(req['line']) if req.get('line') else None
                statuses, specs = plan(b, c, live(), line_id)
                check(statuses, '没有可生成的台词')
                if line_id:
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
