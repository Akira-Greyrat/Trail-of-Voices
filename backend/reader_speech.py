"""Short reader auditions, serialized by the workstation's existing TTS queue."""
import hashlib
import json
import os
import re
import tempfile
import threading
from contextlib import suppress
from pathlib import Path

from fastapi import HTTPException
from fastapi.responses import Response

from common import DATA, load, save
import pronunciation
import tts

CACHE = DATA / 'reader-speech'
PREFS = DATA / 'reader-speech.json'
LIMIT = 1024 ** 3
cache_lock = threading.RLock()


def audio_path(key):
    tts.check(isinstance(key, str) and re.fullmatch('[a-f0-9]{64}', key), '发音缓存编号无效')
    return CACHE / (key + '.wav')


def cached(key):
    with cache_lock:
        path = audio_path(key)
        return path.is_file() and not path.is_symlink() and path.stat().st_size > 44


def cache_info(limit=None, keep=None):
    with cache_lock:
        items = []
        for path in CACHE.glob('*.wav'):
            if re.fullmatch('[a-f0-9]{64}', path.stem) and path.is_file() and not path.is_symlink():
                with suppress(FileNotFoundError):
                    stat = path.stat()
                    items.append((stat.st_mtime_ns, stat.st_size, path))
        size, count = sum(row[1] for row in items), len(items)
        if limit is not None:
            for _, length, path in sorted(items):
                if size <= limit:
                    break
                if path != keep:
                    with suppress(OSError):
                        path.unlink(missing_ok=True)
                        size -= length
                        count -= 1
        return dict(bytes=size, count=count, limit=LIMIT)


def render(job, key):
    # Keep worker logs and incomplete samples outside the published WAV cache.
    with tempfile.TemporaryDirectory(prefix='reader-', dir=DATA) as tmp:
        folder = Path(tmp) / 'clip'
        job['destination'] = folder
        tts.run_queue(job)
        result = tts.progress()
        if result['state'] == 'done':
            with cache_lock:
                CACHE.mkdir(exist_ok=True)
                path = audio_path(key)
                os.replace(folder / 'sample.wav', path)
                cache_info(LIMIT, keep=path)
        return result


def settings():
    voices = [dict(id=v['id'], name=v['name'], kind=v['kind'], base=v.get('base'))
              for v in tts.records(tts.VOICES)]
    return dict(voice=load(PREFS, {}).get('voice', ''), voices=voices, **cache_info())


def model_for(state, voice):
    # Discover other runtimes only when the preferred runtime has no matching model.
    def candidates():
        yield from dict.fromkeys([state['model'], *tts.engine.MODELS[state['version']]])
        yield from tts.engine.alternatives(state)

    for model in candidates():
        env = tts.engine.for_model(state, model)
        if not env['ready'] or not env['paths'].get(model):
            continue
        if voice.get('kind') == 'lora':
            if model == 'v5-int8' or (voice.get('base') and voice['base'] != tts.engine.base_id(model)):
                continue
        return model
    raise HTTPException(400, '没有匹配的基础模型，请更换选词音色或到「环境配置」配置生成环境。')


def prepare(req):
    text, reading = req.get('text'), req.get('reading', '')
    tts.check(isinstance(text, str) and 0 < len(text.strip()) <= 128, '请选择 1 至 128 字生成配音。')
    tts.check(isinstance(reading, str) and len(reading) <= 128, '假名过长。')
    book = req.get('book', '')
    tts.check(isinstance(book, str), '书籍编号无效')
    text = text.strip()
    spoken = pronunciation.snapshot(book)(text)
    if spoken == text and re.fullmatch(r'[ぁ-ゖァ-ヺー]+', reading):
        spoken = reading
    voice_id = load(PREFS, {}).get('voice', '')
    voice, stamp = {}, []
    if voice_id:
        try:
            source = tts.directory(tts.VOICES, voice_id)
        except HTTPException as exc:
            raise HTTPException(400, '默认音色已删除，请在阅读设置中重新选择。') from exc
        voice = load(source / 'info.json')
        files = (source / 'adapter').rglob('*') if voice['kind'] == 'lora' else [source / 'sample.wav']
        for path in sorted(files):
            if path.is_file():
                stat = path.stat()
                stamp.append((path.name, stat.st_size, stat.st_mtime_ns))
    state = tts.engine.inspect()
    model = model_for(state, voice)
    identity = json.dumps([1, spoken, model, voice_id, stamp], ensure_ascii=False)
    key = hashlib.sha256(identity.encode()).hexdigest()
    job = tts.prepare_job(dict(model=model, text=text, voice=voice_id, seed=42), state)
    pronunciation.apply(job, spoken)
    record = job['record']
    return dict(kind='tts', label='阅读选词配音', readerKey=key, request=record,
                text=text, model=model, voice=voice_id, voiceName=record['voiceName'], steps=record['steps'])


def install(app, mutex, enqueue, live):
    @app.get('/api/reader-speech')
    def speech_settings():
        return settings()

    @app.post('/api/reader-speech/voice')
    def speech_voice(req: dict):
        voice = req.get('voice')
        tts.check(isinstance(voice, str), '请指定默认音色')
        with mutex:
            if voice:
                tts.directory(tts.VOICES, voice)
            save(PREFS, dict(voice=voice))
            return settings()

    @app.post('/api/reader-speech/open')
    def speech_open():
        try:
            CACHE.mkdir(exist_ok=True)
            os.startfile(str(CACHE))
        except OSError as exc:
            raise HTTPException(400, '无法打开发音缓存目录。') from exc
        return {}

    @app.post('/api/reader-speech/clear')
    def speech_clear():
        cache_info(0)
        return settings()

    @app.post('/api/reader-speech/generate')
    def speech_generate(req: dict):
        with mutex:
            spec = prepare(req)
            key = spec['readerKey']
            if cached(key):
                return dict(key=key, cached=True)
            task = next((t['id'] for t in live() if t.get('readerKey') == key), None)
            return dict(key=key, cached=False, task=task or enqueue([spec])[0])

    @app.get('/api/reader-speech/audio/{key}')
    def speech_audio(key: str):
        with cache_lock:
            if not cached(key):
                raise HTTPException(404, '缓存已清理，请重新生成。')
            path = audio_path(key)
            with suppress(OSError):
                os.utime(path)
            return Response(path.read_bytes(), media_type='audio/wav')
