"""Single-speaker training projects. Imports copy audio, never link to editable sources."""
import hashlib
import os
import re
import subprocess
import tempfile
import threading
import time
import wave
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import FileResponse

from common import DATA, FF, SR, classify, load, save
from tts import uid
from dialogue import language

ROOT = DATA/'training'
FORMATS = {'.wav', '.flac', '.mp3', '.aac', '.m4a', '.ogg', '.opus', '.wma'}
# Serialise imports separately from the scheduler. Reads see the last complete manifest.
mutation = threading.Lock()


def require(ok, message):
    if not ok:
        raise HTTPException(400, message)


def field(value, label):
    require(isinstance(value, str) and 0 < len(value.strip()) <= 80 and
            not any(ord(c) < 32 for c in value), label+'需填写 1 至 80 个字符')
    return value.strip()


def directory(key):
    require(isinstance(key, str) and re.fullmatch(r'[0-9]{8}_[0-9]{6}_[0-9]{6}', key), '训练项目编号无效')
    path = ROOT/key
    require(path.resolve() == ROOT.resolve()/key and (path/'project.json').is_file(), '找不到训练项目')
    return path


def summary(record):
    clips = record['clips']
    return dict(id=record['id'], name=record['name'], role=record['role'], updated=record['updated'],
                count=len(clips), missing=sum(not c['text'] for c in clips),
                seconds=round(sum(c['seconds'] for c in clips), 2))


def projects():
    items = []
    # Detaching RVC or a damaged library must not block Irodori projects.
    try:
        models = load(DATA/'rvc-library.json', {})
        linked = {v['training']['dataset'] for v in models.values()
                  if isinstance(v, dict) and isinstance(v.get('training'), dict)
                  and isinstance(v['training'].get('dataset'), str)}
    except (AttributeError, OSError, ValueError):
        linked = set()
    for path in ROOT.glob('*/project.json'):
        if not re.fullmatch(r'[0-9]{8}_[0-9]{6}_[0-9]{6}', path.parent.name):
            continue
        try:
            record = load(path)
            if record['id'] == path.parent.name:
                methods = set()
                for status in (path.parent/'runs').glob('*/status.json'):
                    try:
                        run = load(status, {})
                        if run.get('state') == 'done':
                            methods.add('说话人嵌入' if run.get('params', {}).get('method') == 'embedding' else 'LoRA')
                    except (OSError, ValueError, TypeError, AttributeError):
                        continue
                if record['id'] in linked:
                    methods.add('RVC')
                items.append(dict(summary(record), methods=sorted(methods)))
        except (KeyError, ValueError, TypeError, OSError):
            continue
    return sorted(items, key=lambda x: x['updated'], reverse=True)


def audio_info(path):
    import numpy as np
    digest = hashlib.sha256()
    audible = False
    with wave.open(str(path)) as fp:
        require(fp.getparams()[:3] == (1, 2, SR), '音频格式异常')
        frames = 0
        while chunk := fp.readframes(SR):
            digest.update(chunk)
            frames += len(chunk)//2
            audible = audible or bool(np.frombuffer(chunk, dtype='<i2').any())
        require(frames == fp.getnframes() and audible, '音频为空、静音或不完整')
    return digest.hexdigest(), round(frames/SR, 4)


def local_files(source):
    if source.get('kind') == 'folder':
        value = source.get('folder')
        require(isinstance(value, str) and Path(value).is_absolute() and Path(value).is_dir(), '请选择录音目录')
        files = sorted(p for p in Path(value).iterdir() if p.is_file() and p.suffix.lower() in FORMATS)
    else:
        paths = source.get('files')
        require(isinstance(paths, list) and all(isinstance(p,str) for p in paths), '请选择本地录音')
        files = [Path(p) for p in paths]
    require(files, '没有找到可导入的录音')
    for path in files:
        require(path.is_absolute() and path.suffix.lower() in FORMATS and path.is_file(),
                '文件不存在或格式不支持 · '+path.name)
    return files


def convert(source, target, audio_only=False):
    result = subprocess.run([*FF, '-protocol_whitelist','file,pipe','-i',str(source),
        '-map','0:a:0','-vn','-ac','1','-ar',str(SR),'-c:a','pcm_s16le',str(target)],
        creationflags=subprocess.CREATE_NO_WINDOW, stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=180)
    require(not result.returncode, '无法解码录音 · '+source.name)
    text = source.with_suffix('.txt')
    try:
        if not text.is_file():
            return ''
        if text.stat().st_size > 1024*1024:
            if audio_only:
                return ''
            raise HTTPException(400, '配套文本过大 · '+text.name)
        return text.read_text('utf-8-sig').strip()
    except (UnicodeError, OSError):
        if audio_only:
            return ''
        raise HTTPException(400, '请将配套文本保存为 UTF-8 · '+text.name)


def import_source(record, source, stage, resolve, status):
    known = {c['id']: c for c in record['clips']}
    added = []
    duplicates = 0
    filled = 0
    conflicts = 0

    def include(**item):
        nonlocal duplicates, filled, conflicts
        key, seconds = audio_info(temp)
        if key in known:
            duplicates += 1
            current = known[key]
            if item['text'] and not current['text']:
                current['text'] = item['text']
                if 'language' in item:
                    current['language'] = item['language']
                current['revision'] = current.get('revision', 0)+1
                filled += 1
            elif item['text'] and item['text'] != current['text']:
                conflicts += 1
            temp.unlink()
            return
        temp.rename(stage/(key+'.wav'))
        clip = dict(item, id=key, seconds=seconds)
        known[key] = clip
        added.append(clip)

    temp = stage/'input.wav'
    require(isinstance(source,dict), '请指定素材来源')
    kind = source.get('kind')
    audio_only = source.get('audioOnly') is True
    if kind in ('files','folder'):
        for path in local_files(source):
            include(kind='local', label=path.name, text=convert(path, temp, audio_only))
    elif kind == 'project':
        import numpy as np
        from package import render, write_clip
        key = source.get('uid')
        require(isinstance(key,str), '请选择分离项目')
        job = resolve(key)
        def fingerprint():
            require(status(job)['state'] == 'done', '请等待分离项目完成后导入')
            files = [job/'rows.json',job/'vox.npy',job/'request.json']
            require(all(f.is_file() for f in files), '分离项目缺少校对记录或人声数据')
            return [(p.stat().st_mtime_ns, p.stat().st_size) for p in files]
        before = fingerprint()
        cfg = load(job/'request.json')
        selected = [r for r in classify(load(job/'rows.json'))
                    if (audio_only or language(r,cfg)=='ja') and r['role'].strip()==record['role'] and
                    ((r['group']=='训练候选' and r['text'].strip()) or
                     (audio_only and r['decision']=='accept' and not r['overlap']
                      and not r['collision'] and not r.get('stale')))]
        require(selected, '该角色没有已确认的训练候选，请先保存校对结果' if audio_only else 'Irodori 仅支持已确认的日语训练候选，请检查原文语言')
        samples = np.load(job/'vox.npy', mmap_mode='r')
        for row in selected:
            start, end = (round(row[k]*SR) for k in ('start','end'))
            require(0 <= start < end <= len(samples) and end-start >= 441, f"片段 #{row['id']} 切点无效")
            pcm = render(samples[start:end])
            require(pcm is not None, f"片段 #{row['id']} 为静音，请检查切点")
            write_clip(temp, pcm)
            include(kind='project', label=f"{cfg['name']} · #{row['id']}", text=row['text'].strip(),
                    language=language(row,cfg), project=key, row=row['id'], start=cfg['start']+row['start'], end=cfg['start']+row['end'])
        require(before == fingerprint(), '分离项目已更改，请重新导入')
    else:
        raise HTTPException(400,'无效的素材来源')
    record['clips'].extend(added)
    return dict(added=len(added), duplicates=duplicates, filled=filled, conflicts=conflicts)


def update(data, resolve, status, key=None):
    with mutation:
        ROOT.mkdir(parents=True,exist_ok=True)
        if key is None:
            record = dict(id=uid(), name=field(data.get('name'),'项目名称'),
                          role=field(data.get('role'),'角色名'), clips=[], version=1)
            target = ROOT/record['id']
        else:
            target = directory(key)
            record = load(target/'project.json')
        with tempfile.TemporaryDirectory(dir=ROOT, prefix='.import-') as tmp:
            stage = Path(tmp)
            result = {}
            if key is not None or data.get('source') is not None:
                result = import_source(record, data.get('source'), stage, resolve, status)
            record['updated'] = time.time_ns()//1000000
            # Commit clips before publishing the manifest. Roll back only files created here.
            created = []
            try:
                dest = target/'clips'
                dest.mkdir(parents=True, exist_ok=True)
                require(dest.resolve() == ROOT.resolve()/target.name/'clips', '训练目录无效')
                for wav in stage.glob('*.wav'):
                    final = dest/wav.name
                    if not final.exists():
                        wav.rename(final)
                        created.append(final)
                save(target/'project.json', record)
            except Exception:
                for wav in created:
                    wav.unlink(missing_ok=True)
                raise
        return dict(project=record, **result)


def install(app, resolve, status, review=lambda record:record):
    def result(data, key=None):
        output = update(data, resolve, status, key)
        output['project'] = review(output['project'])
        return output

    @app.get('/api/training/projects')
    def listing():
        return projects()

    @app.post('/api/training/projects')
    def create(data:dict):
        return result(data)

    @app.get('/api/training/projects/{key}')
    def detail(key:str):
        return review(load(directory(key)/'project.json'))

    @app.post('/api/training/projects/{key}/import')
    def append(key:str, data:dict):
        return result(data, key)

    @app.post('/api/training/projects/{key}/rename')
    def rename(key:str, data:dict):
        with mutation:
            path = directory(key)/'project.json'
            record = load(path)
            record.update(name=field(data.get('name'),'项目名称'), updated=time.time_ns()//1000000)
            save(path,record)
        return review(record)

    @app.post('/api/training/projects/{key}/open')
    def reveal(key:str):
        os.startfile(directory(key))
        return {}

    @app.get('/api/training/audio/{key}/{clip}')
    def audio(key:str, clip:str):
        folder = directory(key)
        require(re.fullmatch('[a-f0-9]{64}',clip), '素材编号无效')
        path = folder/'clips'/(clip+'.wav')
        require(path.resolve()==path and path.is_file(), '素材文件不存在')
        return FileResponse(path,media_type='audio/wav')
