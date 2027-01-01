"""Optional local diagnostics. Return IDs only, never change project or training state."""
from collections import defaultdict
from functools import lru_cache
import hashlib
import json
from pathlib import Path
import subprocess
import threading
import wave

import numpy as np
from fastapi.responses import StreamingResponse

from common import MODELS, SR, load
from training_cache import features as cache_for
from training_projects import directory, require
from training_quality import MARKERS
from training_review import audio_path, review

# The dictionary is bundled in some Irodori environments. Do not bootstrap it.
G2P = """
import contextlib, sys, json
with contextlib.redirect_stdout(sys.stderr):
    import pyopenjtalk
    result = [pyopenjtalk.g2p(text).split() for text in json.load(sys.stdin)]
print(json.dumps(result))
"""
PHONES = 'a i u e o k ky g gy s sh z j t ch ts d n ny h hy f b by p py m my y r ry w N cl'.split()


def local_python():
    import tts_env
    prefs = tts_env.env.prefs()
    for root in [prefs.get('ttsRuntime'), *prefs.get('ttsRuntimes', {}).values(),
                 *(tts_env.bundled(v) for v in tts_env.MODELS)]:
        if not root:
            continue
        try:
            _, exe, _ = tts_env.runtime(Path(root))
        except ValueError:
            continue
        dictionary = exe.parent/'Lib/site-packages/pyopenjtalk/dictionary'
        if all((dictionary/name).is_file() for name in ('sys.dic', 'matrix.bin', 'char.bin')):
            return exe


def transcribe_phones(exe, texts):
    result = subprocess.run(
        [str(exe), '-I', '-B', '-X', 'utf8', '-c', G2P],
        input=json.dumps(texts), capture_output=True, encoding='utf8', errors='replace',
        timeout=40, check=True, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    return json.loads(result.stdout)


def phone_coverage(rows, cache=None, hits=None):
    if not rows:
        return None, '暂无可训练的日语台词。'
    exe = local_python()
    if not exe:
        return None, '未找到本地日语词典。可在「环境配置」关联带 Open JTalk 词典的 Irodori 环境。'
    matches = defaultdict(list)
    try:
        language_key = file_key(dictionary_version(exe)) if cache else ''
        for i in range(0, len(rows), 256):
            group = rows[i:i+256]
            missing = {}
            ready = {}
            for c in group:
                text = MARKERS.sub('', c['text'])
                stamp = [language_key, hashlib.sha256(text.encode()).hexdigest()]
                result = cache.read('phones1', c['id'], stamp) if cache else None
                if isinstance(result, list) and all(isinstance(p, str) for p in result):
                    ready[c['id']] = result
                    if hits is not None:
                        hits['phones'] += 1
                else:
                    missing[c['id']] = (text, stamp)
            if missing:
                texts = tuple(text for text, _ in missing.values())
                for key, phones in zip(missing, transcribe_phones(exe, texts), strict=True):
                    ready[key] = phones
                    if cache:
                        cache.write('phones1', key, missing[key][1], phones)
            for key, phones in ready.items():
                for phone in set(p.lower() if p in ('I', 'U') else p for p in phones):
                    matches[phone].append(key)
    except (OSError, subprocess.SubprocessError, ValueError):
        return None, '本地日语词典处理失败，请检查 Irodori 环境与台词。'
    return {p: matches[p] for p in PHONES}, ''


@lru_cache(maxsize=1)
def filters():
    # Match the 80-channel Kaldi filterbank used by analysis.embed without loading CUDA.
    mel = lambda hz: 1127*np.log1p(hz/700)
    edges = np.linspace(mel(20), mel(8000), 82)
    bins = mel(np.arange(257)*16000/512)
    return np.maximum(0, 1-np.abs(bins[:, None]-edges[1:-1])/(edges[1]-edges[0])).astype('f')


def features(samples):
    from scipy.signal import resample_poly
    x = resample_poly(samples.astype('f'), 16000, SR)
    frames = np.lib.stride_tricks.sliding_window_view(x, 400)[::160]
    centered = frames - frames.mean(axis=1, keepdims=True)
    emphasized = centered - .97*np.pad(centered, ((0, 0), (1, 0)), mode='edge')[:, :-1]
    power = abs(np.fft.rfft(emphasized * np.hanning(400)**.85, 512))**2
    return np.log(np.maximum(power.astype('f') @ filters(), np.finfo('f').eps))


@lru_cache(maxsize=1)
def speaker_model(version=None):
    from analysis import session
    return session('campplus.onnx')


def vector(path, start, end, model):
    from analysis import embed
    with wave.open(str(path)) as fp:
        fp.setpos(round(SR*start))
        samples = np.frombuffer(fp.readframes(round(SR*end)-round(SR*start)), '<i2')
    result = embed(model, features(samples))
    if not np.isfinite(result).all() or np.linalg.norm(result) < .9:
        raise ValueError('无效声纹')
    return result


def similarity(vectors):
    if len(vectors) < 5:
        return None
    # Exclude the sample being scored from its reference. Robust spread with a
    # minimum margin to avoid flagging tiny changes in homogeneous recordings.
    rows = np.stack(list(vectors.values())).astype(float)
    others = rows.sum(axis=0) - rows
    scores = (rows*others).sum(axis=1)/np.maximum(1e-8, np.linalg.norm(others, axis=1))
    center = float(np.median(scores))
    threshold = center - max(.12, 3*1.4826*float(np.median(abs(scores-center))))
    return dict(median=round(center, 3), threshold=round(threshold, 3),
                rows=sorted([dict(id=key, score=round(float(score), 3), flag=bool(score < threshold))
                             for key, score in zip(vectors, scores)], key=lambda x: x['score']))


def line(**data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False)+'\n'


inference = threading.Lock()


def file_key(stamp):
    return hashlib.sha256(json.dumps(stamp).encode()).hexdigest()


def version(path):
    try:
        stat = path.stat()
        return [stat.st_mtime_ns, stat.st_size]
    except OSError:
        return []


def dictionary_version(exe):
    package = exe.parent/'Lib/site-packages/pyopenjtalk'
    return [str(exe), version(exe), version(package/'__init__.py'),
            *[version(p) for p in sorted(package.glob('*.pyd'))],
            *[version(p) for p in sorted((package/'dictionary').glob('*'))]]


def scan(folder, project):
    clips = [c for c in project['clips'] if c['state'] not in ('excluded', 'broken')
             and 1 <= c['length'] <= 30]
    vectors = {}
    hits = dict(voice=0, phones=0)
    warning = ''
    yield line(done=0, total=len(clips), stage='音色一致性')
    with cache_for(folder) as cache:
        if len(clips) >= 5:
            model_stamp = version(MODELS/'campplus.onnx')
            model = None
            for i, c in enumerate(clips):
                path = audio_path(folder, c['id'])
                stamp = [model_stamp, version(path), c['trimStart'], c['trimEnd']]
                try:
                    saved = cache.read('voice1', c['id'], stamp)
                    if (isinstance(saved, list) and len(saved) == 192 and
                            all(isinstance(v, (int, float)) for v in saved)
                            and .99 < np.linalg.norm(saved) < 1.01):
                        vectors[c['id']] = np.array(saved)
                        hits['voice'] += 1
                    else:
                        with inference:
                            if model is None:
                                model = speaker_model(tuple(model_stamp))
                            vec = vector(path, c['trimStart'], c['trimEnd'], model)
                        vectors[c['id']] = vec
                        cache.write('voice1', c['id'], stamp, vec.tolist())
                except Exception:
                    if model is None:
                        warning = '无法加载本地 CAMPPlus 模型，请检查分离提取环境。'
                        break
                yield line(done=i+1, total=len(clips), stage='音色一致性')
        yield line(done=len(clips), total=len(clips), stage='日语音素覆盖')
        eligible = [c for c in project['clips'] if c['state']=='ready'
                    and (c.get('language') or 'ja')=='ja']
        phones, message = phone_coverage(eligible, cache, hits)
    if load(folder/'project.json')['updated'] != project['updated']:
        yield line(error='项目已发生变更，请重新分析。')
        return
    yield line(result=dict(voice=similarity(vectors), warning=warning, total=len(clips),
                           measured=len(vectors), phones=phones, message=message, hits=hits))


def install(app):
    @app.post('/api/training/projects/{key}/analysis')
    def diagnostics(key: str, data: dict):
        folder = directory(key)
        record = load(folder/'project.json')
        require(data.get('updated') == record['updated'], '训练项目已更新，请刷新后重新分析')
        return StreamingResponse(scan(folder, review(record)), media_type='application/x-ndjson')
