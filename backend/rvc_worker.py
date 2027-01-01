"""One local conversion, executed by the selected RVC Python, never the desktop interpreter."""
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace


def report(percent, msg):
    print(json.dumps(dict(percent=percent, msg=msg)), flush=True)


def tune_f0(values, amount, audio=None):
    """Correct isolated tracking errors and stable note centres at RMVPE's 10 ms hop."""
    import numpy as np
    if not amount:
        return values
    output = values.copy()
    voiced = np.isfinite(values) & (values > 0)
    output[~voiced] = 0
    edges = np.flatnonzero(np.diff(np.r_[False, voiced, False]))
    strength = amount / 100
    floor = None
    if audio is not None and len(audio) >= 1600:
        # Isolated detections in quiet gaps only. Keep weak voiced note tails.
        blocks = np.asarray(audio[:len(audio)//160*160], dtype=np.float32).reshape(-1,160)
        rms = np.sqrt(np.mean(blocks**2, axis=1))
        floor = np.percentile(rms, 95) * .025 * min(1, strength*3)
    for start, stop in edges.reshape(-1, 2):
        if floor and stop-start <= 5 and stop <= len(rms) and rms[start:stop].max() < floor:
            output[start:stop] = 0
            continue
        if stop - start < 7:
            continue
        notes = 69 + 12 * np.log2(values[start:stop].astype('float64') / 440)
        # A short octave error can last longer than a median window. Check
        # the jumps in pairs and preserve modulation inside the shifted span.
        jumps = np.flatnonzero(np.abs(np.diff(notes)) > 9) + 1
        for left, right in zip(jumps, jumps[1:]):
            if right-left > 12 or left < 3 or right+3 > len(notes):
                continue
            before, after = notes[left-3:left], notes[right:right+3]
            anchor = (before.mean()+after.mean())/2
            octave = np.sign(notes[left]-anchor)*12
            if (np.ptp(np.r_[before,after]) < 1.1 and
                    np.max(np.abs(notes[left:right]-anchor-octave)) < 1.35):
                notes[left:right] -= octave*min(1, strength*3)
        # Require agreement on both sides. Never interpolate across a rest.
        windows = np.lib.stride_tricks.sliding_window_view(notes, 7)
        local = np.median(windows, axis=1)
        spike = ((np.abs(notes[3:-3]-local) > 3) &
                 (np.abs(windows[:, 0]-local) < .6) & (np.abs(windows[:, -1]-local) < .6))
        notes[3:-3] += np.where(spike, (local-notes[3:-3])*min(1, strength*3), 0)
        if len(notes) >= 25:
            spans = np.lib.stride_tricks.sliding_window_view(notes, 25)
            centre = spans.mean(axis=1)
            drift = np.abs(spans[:, :6].mean(axis=1)-spans[:, -6:].mean(axis=1))
            # Fade the correction out on glides and transitions. Shift the centre,
            # leaving fast expressive changes in the original contour intact.
            steady = np.clip((.55-drift)/.35, 0, 1) * np.clip((1.1-np.ptp(spans,axis=1))/.5, 0, 1)
            delta = np.rint(centre)-centre
            weight = np.clip((.5-np.abs(delta))/.12, 0, 1)
            adjustment = np.pad(steady*weight*delta*strength, 12)
            notes += np.convolve(adjustment, np.hanning(15)/7, mode='same')
        output[start:stop] = 440 * np.exp2((notes-69)/12)
    return output


def track_pitch(audio, infer, frames_per_chunk, **kwargs):
    """Keep RMVPE's 10 ms grid, including the final centred STFT frame."""
    import numpy as np
    hop = 160
    frames = len(audio) // hop + 1
    if frames <= frames_per_chunk:
        return infer(audio, **kwargs)
    # Keep offsets aligned with the network's 32-frame downsampling grid.
    # Discard the reflected edges of internal windows, not any real frames.
    context = 128
    parts = []
    for start in range(0, frames, frames_per_chunk):
        end = min(start + frames_per_chunk, frames)
        left = max(0, start - context)
        window = audio[left * hop:(end + context) * hop]
        pitch = infer(window, **kwargs)
        part = pitch[start - left:end - left]
        if len(part) != end - start:
            raise ValueError('音高提取返回的帧数异常')
        parts.append(part)
        report(65 + 12 * end // frames, f'分段提取音高 · {end * 100 // frames}%')
    return np.concatenate(parts)


def run_with_retry(pipeline, run, cuda):
    """Retry CUDA allocation failures once, after releasing the failed call's tensors."""
    try:
        return run(1600)
    except RuntimeError as exc:
        if cuda is None or 'cuda out of memory' not in str(exc).lower():
            raise
    import gc
    gc.collect()
    cuda.empty_cache()
    report(65, '显存不足，正在缩短分段重试')
    pipeline.t_center = 8 * pipeline.sr
    pipeline.t_query = pipeline.sr
    pipeline.t_max = 10 * pipeline.sr
    return run(640)


def convert(req):
    root = Path.cwd()
    sys.path.insert(0, str(root))
    # Offline chunks vary in length. Graphs would keep a private GPU pool for
    # each distinct shape. Disable capture before importing RVC's config.
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', RVC_AUDIO_FORCE_CPU='1',
                      RVC_CUDA_GRAPH='0', TORCH_FORCE_WEIGHTS_ONLY_LOAD='1', weight_root=str(Path(req['model']).parent),
                      rmvpe_root=str(Path(req['rmvpe']).parent))
    report(10, '加载 RVC 运行环境')
    import torch
    import faiss
    import numpy as np
    import soundfile as sf
    import infer.hubert as hubert
    from infer.vc.modules import VC
    from infer.rmvpe import RMVPE

    gpu = torch.cuda.is_available()
    cfg = SimpleNamespace(device='cuda:0' if gpu else 'cpu',
                          is_half=gpu and torch.cuda.get_device_capability(0)[0] >= 7,
                          x_pad=1, x_query=5, x_center=30, x_max=32)
    torch.set_num_threads(min(os.cpu_count() or 1, 6))
    hubert.HUBERT_MODEL_PATH = Path(req['hubert'])
    report(24, '加载角色模型 · ' + cfg.device)
    vc = VC(cfg)
    vc.get_vc(Path(req['model']).name)
    correction = req.get('correction', 0)
    if correction and not vc.if_f0:
        raise ValueError('该模型没有音高输入，请将音高校正设为 0')
    if not vc.if_f0 and req['pitch']:
        raise ValueError('该模型不支持音高调整，请设为 0 半音')
    index = req['index'] if req['indexRate'] else ''
    if index:
        # FAISS's Windows path reader can fail on CJK paths. Decode once using numpy.
        report(35, '校验角色检索索引')
        db = faiss.deserialize_index(np.fromfile(index, dtype='uint8'))
        if db.d != (256 if vc.version == 'v1' else 768) or db.ntotal < 8 or not db.is_trained:
            raise ValueError('检索索引与角色版本不匹配或未训练，请重新关联')
        class CheckedIndex:
            def __init__(self):
                self.used = False

            def read_index(self, path):
                if path != index:
                    raise ValueError('索引路径已变更')
                return self

            def reconstruct_n(self, start, count):
                return db.reconstruct_n(start, count)

            ntotal = db.ntotal

            def search(self, *args, **kwargs):
                self.used = True
                return db.search(*args, **kwargs)
        import infer.vc.pipeline as pipeline
        checked = CheckedIndex()
        pipeline.faiss = checked
    report(44, '加载 HuBERT 特征模型')
    features = hubert.load_hubert_model(cfg.device, cfg.is_half)
    if vc.if_f0:
        report(55, '加载 RMVPE 音高模型')
        class VocalPitch(RMVPE):
            def infer_from_audio(self, audio, thred=.03):
                values = track_pitch(audio, super().infer_from_audio, self.chunk_frames, thred=thred)
                report(78, '提取特征并转换音色 · ' + cfg.device)
                return tune_f0(values, correction, audio)
        vc.pipeline.model_rmvpe = VocalPitch(req['rmvpe'], is_half=cfg.is_half, device=cfg.device)
    audio, rate = sf.read(req['input'], dtype='float32')
    if rate != 16000 or audio.ndim != 1 or len(audio) < 4000:
        raise ValueError('输入人声过短或格式异常')
    audio /= max(1., np.max(np.abs(audio)) / .95)
    report(65, ('提取音高' if vc.if_f0 else '提取特征并转换音色') + ' · ' + cfg.device)
    def run(chunk_frames):
        if vc.if_f0:
            vc.pipeline.model_rmvpe.chunk_frames = chunk_frames
        if index:
            checked.used = False
        return vc.pipeline.pipeline(features, vc.net_g, 0, audio, [0,0,0], req['pitch'],
            'rmvpe', index, req['indexRate'], vc.if_f0, vc.tgt_sr, 0, req['rms'],
            vc.version, req['protect'])

    with torch.no_grad():
        result = run_with_retry(vc.pipeline, run, torch.cuda if gpu else None)
    if index and not checked.used:
        raise ValueError('索引未能生效，请检查配套文件或关闭检索')
    if not len(result) or not np.any(result):
        raise ValueError('转换结果为空或全程静音，请检查输入人声')
    report(96, '写入 WAV')
    sf.write(req['output'], result, vc.tgt_sr, subtype='PCM_16')


if __name__ == '__main__':
    path = Path(sys.argv[1])
    sys.argv = sys.argv[:1]
    try:
        convert(json.loads(path.read_text('utf-8')))
    except RuntimeError as exc:
        if 'cuda out of memory' not in str(exc).lower():
            raise
        print(json.dumps(dict(phase='error', message='显存不足，请释放其他程序或驻留模型占用的显存后重试。')), flush=True)
        sys.exit(1)
