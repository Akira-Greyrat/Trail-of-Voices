"""Song stems are independent of dialogue projects and speaker models."""
import os
from contextlib import ExitStack
from pathlib import Path
import re
import shutil
import struct
import tempfile
from typing import Annotated
import wave

from fastapi import APIRouter, Header
from fastapi.responses import FileResponse, Response, StreamingResponse

import cover_env as cover
from common import DATA, FF, ROOT, SR, load, safe, save
from rvc import MediaSession, check, valid_file

router = APIRouter(prefix='/api/songs')
OUTPUTS = DATA/'song-outputs'
ID = re.compile(r'[0-9]{8}_[0-9]{6}_[0-9]{6}')
LABELS = dict(vocals='人声', instrumental='伴奏', lead='主唱', backing='和声', dry='干声', reverb='混响')
STAGES = {
    '368': ('人声与伴奏', 'bs_roformer', 'vocals', 'vocals', 'instrumental', 264600),
    '317': ('人声与伴奏', 'bs_roformer', 'vocals', 'vocals', 'instrumental', 176400),
    'harmony': ('主唱与和声', 'mel_band_roformer', 'karaoke', 'lead', 'backing', 264600),
    'dry': ('去混响', 'mel_band_roformer', 'noreverb', 'dry', 'reverb', 176400),
}


def environment():
    paths = cover.settings()['paths']
    files = cover.song_files(paths)
    root = files['root']
    models = cover.song_models(root, paths)
    missing = []
    if not root or not valid_file(root/'tools/pymss/separator.py'):
        missing.append('含 PyMSS 的 RVC 整合包')
    if not files['python']:
        missing.append('RVC Python')
    if not all(shutil.which(name) for name in ('ffmpeg', 'ffprobe')):
        missing.append('FFmpeg / FFprobe')
    if not ('368' in models or '317' in models):
        missing.append('BS-RoFormer 权重与 YAML 配置')
    default = next((k for k in ('368','317') if k in models and
                    models[k]['weight'] == paths.get('vocals')), '368' if '368' in models else '317')
    return files, models, missing, default


def tracks(folder):
    return [dict(id=k, label=label, path=str(folder/(k+'.wav'))) for k, label in LABELS.items()
            if valid_file(folder/(k+'.wav'))]


@router.get('/info')
def info():
    _, models, missing, default = environment()
    history = []
    missing_takes = {}
    import rvc
    for meta in rvc.OUTPUTS.glob('*/info.json'):
        if not ID.fullmatch(meta.parent.name) or (meta.parent/'sample.wav').exists():
            continue
        try:
            row = load(meta)
        except (OSError,ValueError):
            continue
        if isinstance(row,dict) and isinstance(row.get('songKey'),str):
            missing_takes.setdefault(row['songKey'],[]).append(
                dict(take=meta.parent.name,label=row.get('name') or '换声版本'))
    for meta in sorted(OUTPUTS.glob('*/info.json'), reverse=True):
        if ID.fullmatch(meta.parent.name):
            available = tracks(meta.parent)
            lost = [dict(stem=k,label=label) for k,label in LABELS.items()
                    if valid_file(meta.parent/(k+'.json')) and not (meta.parent/(k+'.wav')).exists()]
            lost.extend(missing_takes.get(meta.parent.name,[]))
            if available or lost:
                history.append(dict(load(meta), id=meta.parent.name, tracks=available, missingFiles=lost))
    return dict(history=history, missing=missing, models=list(models), default=default)


def prepare(req, track_count):
    files, models, missing, default = environment()
    check(not missing, '请先配置 ' + '、'.join(missing))
    track = req.get('track', 0)
    check(type(track) is int and 0 <= track < track_count, '请选择有效音轨')
    model = req.get('model', default)
    check(model in ('368','317'), '请选择人声分离模型')
    stages = []
    for key in [model] + [k for k in ('harmony','dry') if req.get(k) is True]:
        title, kind, target, primary, residual, overlap = STAGES[key]
        check(key in models, '缺少'+title+'模型或 YAML 配置')
        stages.append(dict(**models[key], title=title, type=kind, target=target,
                           primary=primary, residual=residual, overlap=overlap))
    job = dict(source=req['source'], track=track, model=model, stages=stages,
               root=str(files['root']), python=str(files['python']))
    validate(job)
    return dict(kind='song', label='歌曲分离', text=Path(job['source']).name,
                model='BS-RoFormer '+model, request=job)


def validate(job):
    check(valid_file(Path(job['source'])), '歌曲源文件已移走')
    paths = [Path(job['python']), Path(job['root'])/'tools/pymss/separator.py']
    paths.extend(Path(s[k]) for s in job['stages'] for k in ('weight','config'))
    check(all(map(valid_file, paths)), '分离环境或模型已变更，请重新选择')


def result_dir(key):
    check(ID.fullmatch(key), '无效的分离编号')
    folder = OUTPUTS/key
    check(valid_file(folder/'info.json'), '分离结果不存在')
    return folder


@router.get('/{key}/{stem}/peaks')
def peaks(key:str, stem:str):
    folder = result_dir(key)
    check(stem in LABELS, '音轨不存在')
    return load(folder/(stem+'.json'), [])


@router.get('/{key}/{stem}/audio')
def audio(key:str, stem:str):
    folder = result_dir(key)
    check(stem in LABELS and valid_file(folder/(stem+'.wav')), '音轨不存在')
    return FileResponse(folder/(stem+'.wav'), media_type='audio/wav')


def _mix_blocks(paths, header, start, stop):
    """Yield exactly [start, stop) bytes, including seeks inside a PCM frame."""
    import numpy as np
    import soundfile as sf

    if start < len(header):
        yield header[start:stop]
    if stop <= len(header):
        return
    frame, skip = divmod(max(0, start - len(header)), 6)
    remaining = stop - max(start, len(header))
    with ExitStack() as stack:
        sources = [stack.enter_context(sf.SoundFile(path)) for path in paths]
        for src in sources:
            src.seek(frame)
        while remaining:
            count = min(16384, (remaining + skip + 5) // 6)
            mix = np.zeros((count, 2), dtype=np.float32)
            for src in sources:
                mix += src.read(count, dtype='float32', always_2d=True, fill_value=0)
            # Keep complementary stems at unity gain. Saturate only the preview on overload.
            pcm = np.clip(mix * 8388608, -8388608, 8388607).astype('<i4')
            block = pcm.view('u1').reshape(-1, 4)[:, :3].tobytes()[skip:skip + remaining]
            yield block
            remaining -= len(block)
            skip = 0


@router.get('/{key}/listen/{stems}/audio')
def listen(key: str, stems: str, byte_range: Annotated[str, Header(alias='Range')] = ''):
    import soundfile as sf

    folder = result_dir(key)
    names = stems.split(',')
    check(2 <= len(names) <= len(LABELS) and len(set(names)) == len(names)
          and all(name in LABELS for name in names), '请选择不同的分轨')
    paths = [folder/(name+'.wav') for name in names]
    check(all(valid_file(path) for path in paths), '分轨已移走，请重新关联')
    info = [sf.info(path) for path in paths]
    check(all(s.samplerate == SR and s.channels in (1, 2) for s in info), '分轨格式不匹配')
    frames = max(s.frames for s in info)
    check(0 < frames * 6 <= 0xffffffff - 36, '分轨长度超出 WAV 限制')
    # Standard 44-byte PCM WAV header. The audio body is generated only for requested frames.
    length = frames * 6
    header = struct.pack('<4sI8sIHHIIHH4sI', b'RIFF', 36 + length, b'WAVEfmt ', 16,
                         1, 2, SR, SR * 6, 6, 24, b'data', length)
    size = len(header) + length
    start, stop = 0, size
    headers = {'Accept-Ranges': 'bytes'}
    if byte_range:
        match = re.fullmatch(r'bytes=([0-9]{0,12})-([0-9]{0,12})', byte_range)
        if not match or not any(match.groups()):
            return Response(status_code=416, headers={'Content-Range': f'bytes */{size}'})
        first, last = match.groups()
        start = int(first) if first else max(0, size - int(last))
        if first and last:
            stop = min(size, int(last) + 1)
        if start >= stop:
            return Response(status_code=416, headers={'Content-Range': f'bytes */{size}'})
        headers['Content-Range'] = f'bytes {start}-{stop-1}/{size}'
    headers['Content-Length'] = str(stop - start)
    return StreamingResponse(_mix_blocks(paths, header, start, stop), headers=headers,
                             status_code=206 if byte_range else 200, media_type='audio/wav')


@router.post('/{key}/result')
def result(key:str, req:dict):
    folder = result_dir(key)
    if req.get('open'):
        os.startfile(folder)
        return {}
    dest = Path(req.get('path') or '')
    check(dest.is_absolute() and dest.is_dir(), '请选择导出目录')
    meta = load(folder/'info.json')
    prefix = safe(Path(meta['source']).stem)+'_'+key+'_'
    selected = req.get('stems')
    if selected is not None:
        check(isinstance(selected, list) and all(isinstance(k, str) and k in LABELS for k in selected)
              and not req.get('stem'), '请选择有效分轨')
    chosen = [s for s in tracks(folder) if req.get('stem') in (None, s['id'])
              and (selected is None or s['id'] in selected)]
    check(selected is None or len(chosen) == len(selected), '所选分轨不可用')
    check(chosen, '音轨不存在')
    targets = [dest/(prefix+s['label']+'.wav') for s in chosen]
    check(not any(p.exists() for p in targets), '目录里已有同名音轨，请选择其他目录')
    created = []
    try:
        for stem, target in zip(chosen, targets):
            with Path(stem['path']).open('rb') as src, target.open('xb') as out:
                created.append(target)
                shutil.copyfileobj(src, out)
    except OSError:
        for target in created:
            target.unlink(missing_ok=True)
        raise
    return dict(count=len(created))


class Session(MediaSession):
    operation = '歌曲分离'

    def __init__(self, task):
        super().__init__(task)
        self.task_id = task['id']
        self.target = task.get('preview_target') or OUTPUTS/self.key
        self.window = task.get('preview_window')

    def process(self):
        job = self.job
        validate(job)
        self.target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=self.target.parent) as tmp:
            folder = Path(tmp)
            result = folder/'result'
            result.mkdir()
            source = folder/'input.f32'
            self.progress = dict(percent=2, msg='解码歌曲音轨')
            trim = ['-ss',str(self.window[0]),'-t',str(self.window[1])] if self.window else []
            self.run(FF+trim+['-i', job['source'], '-map', f"0:a:{job['track']}", '-ac','2',
                         '-ar',str(SR), '-f','f32le', str(source)])
            frames = source.stat().st_size // 8  # two 32-bit samples per frame
            check(frames > 0, '音轨没有可用音频')
            request = folder/'request.json'
            save(request, job)
            self.progress = dict(percent=5, msg='加载 PyMSS')
            self.worker(ROOT/'backend/song_worker.py', request)
            for stage in job['stages']:
                for name in (stage['primary'], stage['residual']):
                    with wave.open(str(result/(name+'.wav')), 'rb') as stem:
                        check((stem.getframerate(), stem.getnchannels(), stem.getsampwidth(), stem.getnframes())
                              == (SR, 2, 3, frames), '分轨格式或时长异常')
            if self.stopped:
                return dict(state='stopped')
            save(result/'info.json', dict(taskId=self.task_id, source=Path(job['source']).name, track=job['track'],
                 sourcePath=job['source'], model=job['model'], duration=round(frames/SR, 3)))
            result.rename(self.target)
        return dict(state='done', msg='歌曲分离完成')
