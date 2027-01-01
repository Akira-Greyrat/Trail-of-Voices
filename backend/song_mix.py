"""Local cover mixdown. Preview and export share the same sample timeline and DSP."""
import io
from collections import OrderedDict
import threading
import json
import math
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from fastapi import APIRouter, HTTPException, Response

from common import FF, SR, load, safe
import cover_env
import mix_timeline
import rvc
import song
from rvc import check, valid_file

router = APIRouter(prefix='/api/mix')
PREVIEW = 20
GAINS = ('voice', 'instrumental', 'backing')


def loudness_target(req, default=0):
    value = req.get('loudness', default)
    check(type(value) in (int, float) and value in (0, -14, -16, -18), '无效的目标响度')
    return int(value)


def sources(req):
    import soundfile as sf
    key, take = req.get('song'), req.get('take')
    check(isinstance(key, str) and isinstance(take, str), '请选择分轨和换声结果')
    stems = song.result_dir(key)
    output = rvc.result_dir(take)
    meta = load(output/'info.json')
    check(not meta.get('songKey') or meta['songKey'] == key, '换声结果属于其他歌曲')
    stem = meta.get('stem') or Path(meta['source']).stem
    check(stem != 'backing', '请使用主唱、人声或干声的换声结果')
    reference = next((stems/(name+'.wav') for name in ('dry','lead','vocals')
                      if name == stem and valid_file(stems/(name+'.wav'))), None)
    if not reference:
        reference = next((stems/(name+'.wav') for name in ('lead','vocals')
                          if valid_file(stems/(name+'.wav'))), None)
    files = dict(voice=output/'sample.wav', instrumental=stems/'instrumental.wav')
    check(valid_file(files['instrumental']), '此分离结果缺少伴奏')
    # A full vocals conversion already contains its backing singers.
    if stem != 'vocals' and valid_file(stems/'backing.wav'):
        files['backing'] = stems/'backing.wav'
    backing_take = req.get('backingTake')
    if backing_take:
        check('backing' in files and isinstance(backing_take, str), '此主唱无法单独叠加和声')
        folder = rvc.result_dir(backing_take)
        info = load(folder/'info.json')
        check(info.get('songKey') == key and info.get('stem') == 'backing',
              '请选择同一次分轨的和声换声结果')
        files['backing'] = folder/'sample.wav'
    with sf.SoundFile(str(files['instrumental'])) as audio:
        frames = len(audio)
        check(frames > 0 and audio.samplerate == SR, '伴奏音轨格式异常')
    for part in ('voice', 'backing'):
        if part in files:
            with sf.SoundFile(str(files[part])) as audio:
                duration = len(audio)/audio.samplerate
                check(duration > 0 and abs(duration - frames/SR) <= max(.5, frames/SR * .01),
                      '主唱或和声与伴奏时长不符，请选择同一首歌的完整分轨')
    return files, frames, reference, meta


@router.post('/vocal-check')
def vocal_check(req:dict):
    import cover_quality
    files, frames, original, meta = sources(dict(song=req.get('song'),take=req.get('take')))
    check(original and meta.get('songKey')==req['song'],'缺少关联的原始人声分轨')
    check(not meta.get('singers'),'多人分段版本请在分段编辑中复查，避免把换人误判为音色漂移')
    job = dict(engine=meta.get('engine','rvc'),params=dict(meta,source=str(original)))
    offset = number(req,'offset',-1000,1000)
    return cover_quality.inspect(job,files['voice'],frames/SR,offset,lambda:None)


def envelope(path):
    """5 ms RMS bins at the source rate. Read in blocks to bound memory."""
    import numpy as np
    import soundfile as sf
    parts = []
    with sf.SoundFile(str(path)) as audio:
        sr = audio.samplerate
        for block in audio.blocks(blocksize=sr * 4, dtype='float32', always_2d=True):
            edges = np.arange(len(block)*200//sr + 1, dtype=np.int64) * sr // 200
            if len(edges) > 1:
                power = (block[:edges[-1]]**2).mean(axis=1)
                parts.append(np.sqrt(np.add.reduceat(power, edges[:-1])/np.diff(edges)))
    return np.concatenate(parts) if parts else np.zeros(0)


def alignment(original, converted):
    """Correlate local changes in vocal energy, not absolute phase or pitch."""
    import numpy as np
    n = min(len(original), len(converted))
    if n < 80:
        return None
    def features(x):
        x = x[:n]
        scale = max(float(x.max()), .0001)
        level = np.log1p(80*x/scale)
        return level - np.convolve(level, np.ones(41)/41, mode='same')
    ref, voice = features(original), features(converted)
    norm = np.linalg.norm(ref) * np.linalg.norm(voice)
    if norm < 1e-5:
        return None
    # Positive lag delays the converted voice. Zero-padding prevents wraparound.
    size = 1 << (2*n-1).bit_length()
    corr = np.fft.irfft(np.fft.rfft(ref, size)*np.fft.rfft(voice, size).conj(), size)
    radius = min(100, n//4)
    lags = np.arange(-radius, radius+1)
    scores = corr[lags]/norm
    peak = scores.argmax()
    if scores[peak] < .32 or abs(lags[peak]) == radius:
        return None
    if scores[peak] - max(scores[abs(lags-lags[peak]) > 5]) < .04:
        return None
    return int(lags[peak])*5


@router.post('/waves')
def waves(req:dict):
    import numpy as np
    files, _, _, _ = sources(req)
    result = {}
    for name,path in files.items():
        values = envelope(path)
        if not len(values):
            continue
        stride = max(1,math.ceil(len(values)/30000))
        bins = np.maximum.reduceat(values,np.arange(0,len(values),stride))
        result[name] = dict(step=stride/200,
            peaks=np.rint(255*bins/max(.0001,float(bins.max()))).astype(int).tolist())
    return result


@router.post('/align')
def align(req:dict):
    files, frames, reference, meta = sources(req)
    cfg = cover_env.settings()
    steps = cover_env.PRESETS.get(cfg['mode'], cfg['custom'])
    offset = alignment(envelope(reference), envelope(files['voice'])) if reference and steps['timing'] else None
    return dict(offset=offset, timing=steps['timing'], mix=steps['mix'],
                backing='backing' in files, linked=bool(meta.get('songKey')),
                duration=frames/SR, preview=PREVIEW, compare=steps['compare'], master=steps['master'],
                original=bool(reference and meta.get('songKey') and reference.stem == meta.get('stem')))


def number(req, key, low, high, default=0):
    value = req.get(key, default)
    check(type(value) in (int, float) and low <= value <= high, '无效的混音参数 · ' + key)
    return value


def analysis(args, pcm=None, timeout=120):
    try:
        result = subprocess.run(FF+args, input=pcm, capture_output=True, timeout=timeout,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(400, '音频分析失败，请检查 FFmpeg 和音轨文件') from exc
    check(not result.returncode, '无法分析音轨，请检查音频和 FFmpeg 的 ebur128 支持')
    return result


def measure(source, seconds, mono=False):
    """Use the same EBU R128 meter for mono comparison and encoded stereo masters."""
    pcm = source if isinstance(source, bytes) else None
    args = ['-f','f32le','-ar',str(SR),'-ac','1','-i','pipe:0'] if pcm is not None else ['-i', str(source)]
    filt = ('aformat=channel_layouts=mono,' if mono else '') + 'ebur128=peak=true:framelog=verbose'
    proc = analysis(['-loglevel','info','-nostats'] + args + ['-af',filt,'-f','null','-'],
                    pcm, max(60, seconds))
    summary = proc.stderr.decode('utf-8','replace').rsplit('Summary:', 1)[-1]

    def metric(label):
        match = re.search(r'(?m)^\s*'+label+r':\s*(-?\d+(?:\.\d+)?|-?inf)\s', summary)
        check(match, '未能读取 FFmpeg 响度报告')
        n = float(match[1])
        return n if math.isfinite(n) else None

    level = metric('I')
    return dict(lufs=level if level is not None and level > -70 else None,
                peak=metric('Peak'), range=metric('LRA') if seconds >= 3 else None)


def original_track(meta, reference):
    check(meta.get('songKey') and reference and reference.stem == meta.get('stem'),
          '缺少本次换声使用的原始人声分轨')
    return reference


@router.post('/match')
def match_voice(req:dict):
    files, frames, reference, meta = sources(req)
    original = original_track(meta, reference)
    levels = [measure(path, frames/SR, mono=True)['lufs'] for path in (original, files['voice'])]
    check(None not in levels, '人声过短或过轻，无法可靠匹配响度')
    delta = levels[0] - levels[1]
    return dict(original=levels[0], converted=levels[1], limited=abs(delta)>12,
                gain=max(-12, min(12, round(delta*2)/2)))


@router.post('/balance')
def smart_balance(req:dict):
    """Compare simultaneous active 400 ms windows, excluding breaks and solos."""
    import numpy as np
    files, frames, reference, meta = sources(req)
    check(req.get('voice', 0) is not None and req.get('instrumental', 0) is not None,
          '请开启主唱和伴奏后再平衡音量')
    bins = int(frames * 200 / SR) // 80 * 80

    def windows(name, key=None, during=None):
        offset = round(number(req,key,-1000,1000)/5) if key else 0
        x = envelope(files[name])
        x = np.pad(x[max(0,-offset):], (max(0,offset),max(0,bins-len(x)-offset)))[:bins]
        rms = np.sqrt(np.mean(x.reshape(-1,80)**2, axis=1))
        db = 20*np.log10(np.maximum(rms,1e-6))
        # The gate for the bed and harmonies must also ignore instrumental
        # breaks: a loud intro can otherwise hide the entire sung section.
        reference_db = db if during is None else db[during]
        return db, db >= max(-55, float(np.percentile(reference_db,95))-16)

    check(bins >= 240, '有效演唱片段太短，无法平衡音量')
    voice, active = windows('voice','offset')
    check(active.sum() >= 3, '主唱过短或过轻，请手动调整音量')
    bed, music = windows('instrumental',during=active)
    both = active & music
    check(both.sum() >= 3, '缺少同时可听的主唱与伴奏，请手动调整音量')
    # Anchor the lead to the original when available, then correct only a
    # modest amount for masking. Don't let a loud instrumental solo bias it.
    base = None
    if reference and meta.get('songKey') and reference.stem == meta.get('stem'):
        try:
            base = match_voice(req)['gain']
        except HTTPException:
            pass
    gap = float(np.median(voice[both]-bed[both]))
    gain = -2 - gap if base is None else base + np.clip(-2-gap-base,-3,3)
    levels = dict(voice=round(float(np.clip(gain,-12,12))*2)/2, instrumental=0)
    if 'backing' in files and req.get('backing',0) is not None:
        harmony, audible = windows('backing','backingOffset',active)
        overlap = active & audible
        if overlap.sum() >= 3:
            delta = float(np.median(voice[overlap]-harmony[overlap]))+levels['voice']-8
            levels['backing'] = round(float(np.clip(delta,-12,0))*2)/2
    return dict(levels=levels, seconds=round(int(both.sum())*.4,1), anchored=base is not None)


def clip(path, start, count, offset):
    import numpy as np
    first = start - round(offset * SR/1000)
    pad = min(count, max(0, -first))
    out = np.zeros(count, dtype='<f4')
    if pad < count:
        proc = analysis(['-ss',str(max(0,first)/SR),'-i',str(path),'-t',str((count-pad)/SR),
                         '-ac','1','-ar',str(SR),'-f','f32le','pipe:1'])
        data = np.frombuffer(proc.stdout, dtype='<f4')[:count-pad]
        out[pad:pad+len(data)] = data
    return out


@router.post('/compare')
def compare(req:dict):
    """Pack synchronized mono versions into one stereo stream with a single playback clock."""
    files, frames, reference, meta = sources(req)
    check(meta.get('songKey'), '仅支持已关联本曲的换声结果')
    start = round(number(req,'start',0,frames/SR)*SR)
    count = min(PREVIEW*SR, frames-start)
    if req.get('repair') is True:
        end = number(req,'end',0,frames/SR+2,frames/SR)
        count = min(count,round(end*SR)-start)
    check(count >= .4*SR, '片段过短，请将试听起点提前')
    other = req.get('other')
    if other == 'original':
        b = original_track(meta, reference)
        offset = 0
    else:
        check(other != req['take'], '请另选一个换声版本')
        second, _, ref, info = sources(dict(song=req['song'], take=other))
        check(info.get('songKey') == req['song'], '只能对比同一首歌的换声结果')
        b = second['voice']
        offset = (number(req,'offset',-1000,1000) if (info.get('repair') or {}).get('take')==req['take']
                  else alignment(envelope(ref), envelope(b)) if ref else None)
    versions = [clip(files['voice'], start, count, number(req,'offset',-1000,1000)),
                clip(b, start, count, offset or 0)]
    wav, info = compare_audio(versions, offset)
    return Response(wav, media_type='audio/wav', headers={'X-Comparison':json.dumps(info)})


def compare_audio(versions, offset, *, instrumental=None):
    import numpy as np
    import soundfile as sf
    stats = [measure(x.tobytes(), len(x)/SR) for x in versions]
    levels = [s['lufs'] for s in stats]
    matched = None not in levels
    gains = [round(min(levels)-v,1) for v in levels] if matched else [0.] * len(versions)
    # Reserve the same peak headroom across all comparison channels.
    headroom = max([0.] + [s['peak']+g+1 for s,g in zip(stats,gains) if s['peak'] is not None])
    if instrumental is not None:
        # The final vocal is the original. Keep the backing track at its relative
        # level and leave room for any crossfade, even at full backing volume.
        bed = np.abs(instrumental)*10**(gains[-1]/20)
        peak = max(float(np.max(np.abs(x)*10**(g/20) + bed)) for x,g in zip(versions,gains))
        if peak > 0:
            headroom = max(headroom, math.ceil((20*math.log10(peak)+1)*10)/10)
    gains = [round(g-headroom,1) for g in gains]
    tracks = [x*10**(g/20) for x,g in zip(versions,gains)]
    if instrumental is not None:
        tracks.append(instrumental*10**(gains[-1]/20))
    channels = np.column_stack(tracks)
    stream = io.BytesIO()
    sf.write(stream, channels, SR, format='WAV', subtype='PCM_24')
    info = dict(levels=levels, gains=gains, matched=matched, offset=offset)
    if instrumental is not None:
        info['instrumental'] = True
    return stream.getvalue(), info


def room_response(path, amount):
    """Stereo early reflections and a diffuse, damped tail with 1.2 s decay."""
    import numpy as np
    import soundfile as sf
    rng = np.random.default_rng(81)
    t = np.arange(round(SR*1.2)) / SR
    ir = np.zeros((len(t), 2))
    for ch in range(2):
        tail = np.convolve(rng.standard_normal(len(t)), [.15,.35,.35,.15], mode='same')
        tail *= np.exp(-5.76*t) * np.clip((t-.025)*55, 0, 1)
        ir[:,ch] = .62 * tail/np.linalg.norm(tail)
        for delay, gain in zip((.017,.029,.043,.061), (.46,-.36,.28,.19)):
            ir[round(SR*(delay+rng.uniform(-.003,.003))),ch] += gain
    ir *= amount/100
    ir[0] = 1
    sf.write(str(path), ir, SR, subtype='FLOAT')


def _limiter(gain, limit):
    return (f'volume={gain}dB,alimiter=limit={limit}:level=false:latency=true:'
            'attack=5:release=80,')


def _mix(req, tmp, preview, runner, *, raw=False, gain=0, limit=.89125):
    import soundfile as sf
    files, frames, _, meta = sources(req)
    timeline = mix_timeline.validate(req.get('timeline',{}),frames/SR)
    offsets = {name:round(number(req,key,-1000,1000)*SR/1000)
               for name,key in [('voice','offset'), ('backing','backingOffset')]}
    comp = number(req, 'compression', 0, 100)
    rooms = {'voice':number(req,'reverb',0,40), 'backing':number(req,'backingReverb',0,40)}
    width = number(req, 'backingWidth', 0, 180, 100)
    tone = [(freq, number(req,key,-9,9)) for freq,key in
            [(220,'body'), (3200,'presence'), (10000,'air')]]
    deess = number(req,'deess',0,100)
    fmt = 'wav' if preview else req.get('format', 'wav')
    check(fmt in ('wav','flac','mp3'), '请选择 WAV、FLAC 或 MP3')
    start = round(number(req, 'start', 0, frames/SR)*SR) if preview else 0
    check(start < frames, '试听起点超出歌曲长度')
    count = min(PREVIEW*SR, frames-start) if preview else frames
    if preview and 'previewEnd' in req:
        end = round(number(req,'previewEnd',0,frames/SR+.001)*SR)
        count = min(count,end-start)
        check(count>0,'请选择有效的试听范围')
    # Include the lead-in so the limiter, compressor and room have settled at preview start.
    seek = max(0, start-3*SR)
    skip = start-seek
    length = skip+count+round(SR*.05)
    args = FF.copy()
    graph, labels = [], []
    for name in GAINS:
        if name not in files or req.get(name) is None:
            continue
        stem_gain = number(req, name, -36, 12)
        index = len(labels)
        lane = timeline.get(name,{})
        if 'clips' in lane or lane.get('points'):
            path = mix_timeline.edited_audio(files[name],lane,name,tmp,frames,offsets.get(name,0),
                                             seek,length,(lambda cmd: runner(FF+cmd)) if runner else analysis)
            args += ['-i',str(path)]
            offsets[name] = 0
        else:
            args += ['-ss',str(seek/SR),'-t',str(length/SR+1.1),'-i',str(files[name])]
        filters = ['aresample=44100']
        if name in offsets and sf.info(str(files[name])).channels == 1:
            filters.append('pan=stereo|c0=c0|c1=c0')
        filters += ['aformat=sample_fmts=fltp:channel_layouts=stereo', 'asetpts=N/SR/TB']
        if name in offsets:
            offset = offsets[name]
            if offset < 0:
                filters += [f'atrim=start_sample={-offset}', 'asetpts=N/SR/TB']
            elif offset > 0:
                filters.append(f'adelay={offset}S:all=1')
        filters += [f'apad=whole_len={length}', f'atrim=end_sample={length}']
        if name == 'voice':
            for frequency, db in tone:
                if db:
                    filters.append(f'equalizer=f={frequency}:t=q:w=0.8:g={db}')
            if deess:
                filters.append('adynamicequalizer=mode=cutabove:dfrequency=6800:dqfactor=1.6:'
                               'tfrequency=6800:tqfactor=1.25:threshold=0.02:attack=2:release=65:'
                               f'ratio={deess/250}:range={10**(deess*.09/20)}')
        if name == 'voice' and comp:
            filters.append(f'acompressor=threshold=0.105:ratio={1+comp*.05}:attack=12:release=140:makeup={10**(comp*.045/20)}')
        filters.append(f'volume={stem_gain}dB')
        graph.append(f'[{index}:a:0]' + ','.join(filters) + f'[{name}]')
        labels.append(f'[{name}]')
    check(labels, '请至少开启一条音轨')
    input_count = len(labels)
    for name, wet in rooms.items():
        if f'[{name}]' not in labels:
            continue
        slot = labels.index(f'[{name}]')
        if wet:
            ir = tmp/(name+'-room.wav')
            room_response(ir, wet)
            args += ['-i',str(ir)]
            graph.append(f'[{name}][{input_count}:a:0]afir=irnorm=-1:minp=1024:maxp=4096[{name}room]')
            labels[slot] = f'[{name}room]'
            input_count += 1
        if name == 'backing' and width != 100:
            graph.append(f'{labels[slot]}extrastereo=m={width/100}:c=0[wide]')
            labels[slot] = '[wide]'
    final = '' if raw else _limiter(gain, limit)
    graph.append(''.join(labels) + f'amix=inputs={len(labels)}:normalize=0,' + final +
                 f'apad=whole_len={skip+count},atrim=start_sample={skip}:end_sample={skip+count},'
                 'asetpts=N/SR/TB[master]')
    target = tmp/('premix.wav' if raw else 'mix.'+fmt)
    codec = ['-c:a','pcm_f32le'] if raw else _codec(fmt)
    command = args+['-filter_complex',';'.join(graph),'-map','[master]','-ar',str(SR),'-ac','2']+codec+[str(target)]
    _encode(command,target,count,runner)
    return target, meta


def _codec(fmt):
    return ['-c:a','libmp3lame','-b:a','320k'] if fmt == 'mp3' else lossless_codec(fmt)


def _encode(command,target,count,runner):
    import soundfile as sf
    if runner:
        runner(command)
        check(valid_file(target), '混音没有生成有效文件')
    else:
        try:
            proc = subprocess.run(command, capture_output=True, timeout=max(60, count/SR),
                                  creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(400,'无法完成混音，请检查 FFmpeg 与可用磁盘空间') from exc
        check(not proc.returncode and valid_file(target), '混音失败 · '+proc.stderr.decode('utf8','replace')[-300:])
    if target.suffix in ('.wav','.flac'):
        check(sf.info(str(target)).frames == count, '混音长度异常')


# Reuse only numeric settings for subsequent seeks. Never retain user audio.
_preview_gains = OrderedDict()
_gain_lock = threading.Lock()


def render(req, tmp, preview, runner=None):
    import soundfile as sf
    target = loudness_target(req)
    if not target:
        return _mix(req,tmp,preview,runner)
    files, frames, _, _ = sources(req)
    fmt = req.get('format','wav')
    check(fmt in ('wav','mp3','flac'), '请选择 WAV、FLAC 或 MP3')
    fields = (*GAINS,'offset','backingOffset','compression','reverb','backingReverb',
              'backingWidth','body','presence','air','deess','timeline')
    key = (tuple((str(p),p.stat().st_mtime_ns,p.stat().st_size) for p in files.values()),
           target, fmt, json.dumps({k:req[k] for k in fields if k in req},sort_keys=True))
    if preview:
        check(number(req,'start',0,frames/SR) < frames/SR, '试听起点超出歌曲长度')
        with _gain_lock:
            cached = _preview_gains.get(key)
        if cached:
            return _mix(req,tmp,True,runner,gain=cached[0],limit=cached[1])

    # Keep overs in float until the whole-song gain is known. Lowering a
    # previously limited master would not restore the original transients.
    raw, meta = _mix(req,tmp,False,runner,raw=True)
    before = measure(raw,frames/SR)
    limit = 10**((-2 if fmt == 'mp3' else -1.3)/20)
    gain = 0.
    if before['lufs'] is not None and before['peak'] is not None:
        # Allow up to 3 dB of transient limiting, never amplify silence.
        gain = round(min(12.,target-before['lufs'],20*math.log10(limit)+3-before['peak']),1)
    for attempt in range(3):
        path = tmp/f'master-{attempt}.{fmt}'
        chain = _limiter(gain,limit)+f'apad=whole_len={frames},atrim=end_sample={frames}'
        _encode(FF+['-i',str(raw),'-af',chain,*_codec(fmt),str(path)],path,frames,runner)
        after = measure(path,frames/SR)
        if after['peak'] is None or after['peak'] <= -1:
            break
        # Re-encode from float, including for lossy output. Lower the ceiling
        # too, otherwise the same limited peaks could recur on the next pass.
        correction = round(-1.3-after['peak'],1)
        gain = round(gain+correction,1)
        limit *= 10**(correction/20)
    else:
        raise HTTPException(400,'成品真峰值仍超出 −1 dBTP，请降低分轨音量后重试')
    with _gain_lock:
        _preview_gains[key] = (gain,limit)
        if len(_preview_gains)>24:
            _preview_gains.popitem(last=False)
    if preview:
        return _mix(req,tmp,True,runner,gain=gain,limit=limit)
    report = dict(target=target,gain=gain,original=before['lufs'],actual=after['lufs'],peak=after['peak'])
    return path, dict(meta,normalization=report)


def normalization_note(report):
    target, actual = report['target'], report['actual']
    if actual is None:
        return '有效音频不足，未能测出整曲响度'
    note = f"目标 {target} LUFS · 实测 {actual} LUFS · 整体 {report['gain']:+.1f} dB"
    if abs(target-actual) > .5:
        note += '（受峰值或增益限制，未达到目标）'
    return note


@router.post('/preview')
def preview(req:dict):
    with tempfile.TemporaryDirectory() as tmp:
        path, _ = render(req, Path(tmp), True)
        return Response(path.read_bytes(), media_type='audio/wav')


def lossless_codec(fmt):
    return ['-c:a','flac','-sample_fmt','s32','-bits_per_raw_sample','24'] if fmt == 'flac' else ['-c:a','pcm_s24le']


def reserve_headroom(path, runner):
    """Correct inter-sample peaks in a newly rendered, unpublished PCM master."""
    import soundfile as sf
    seconds = sf.info(str(path)).duration
    peak = measure(path,seconds)['peak']
    if peak is None or peak <= -1:
        return path, 0
    gain = round(-1.2 - peak,1)
    corrected = path.with_stem('headroom')
    runner(FF+['-i',str(path),'-af',f'volume={gain}dB',*lossless_codec(path.suffix[1:]),str(corrected)])
    check(valid_file(corrected),'真峰值修正未生成有效文件')
    return corrected, gain


def quality(path):
    import soundfile as sf
    with sf.SoundFile(str(path)) as audio:
        duration = len(audio)/audio.samplerate
    metrics = measure(path, duration)
    warnings = []
    if metrics['lufs'] is None:
        warnings.append('静音、音量过低或片段过短，无法测出综合响度')
    if metrics['peak'] is not None and metrics['peak'] > -1:
        warnings.append('真峰值超过 −1 dBTP，建议降低分轨音量后复查')
    return dict(**metrics, warnings=warnings, duration=duration, format=path.suffix[1:])


@router.post('/check')
def inspect_mix(req:dict):
    with tempfile.TemporaryDirectory() as tmp:
        path, meta = render(req, Path(tmp), False)
        report = quality(path)
        if meta.get('normalization'):
            report['normalization'] = meta['normalization']
        return report


def original_tags(folder, tmp):
    """Read a small allowlist from the linked media. Never copy a video stream or path tags."""
    info = load(folder/'info.json',{})
    source = Path(info.get('sourcePath') or '')
    if not source.is_absolute() or not valid_file(source):
        return {}, None
    flags = dict(timeout=20, creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),
                 stderr=subprocess.DEVNULL)
    doc = json.loads(subprocess.check_output(['ffprobe','-v','error','-protocol_whitelist','file,pipe',
        '-show_entries','format_tags:stream_tags:stream=index,codec_type,codec_name:stream_disposition=attached_pic',
        '-of','json',str(source)],**flags))
    streams = doc.get('streams',[])
    audio = [s for s in streams if s.get('codec_type')=='audio']
    track = info.get('track',0)
    tags = dict(doc.get('format',{}).get('tags',{}))
    if type(track) is int and 0<=track<len(audio):
        tags.update(audio[track].get('tags',{}))
    fields = {}
    for name, value in tags.items():
        key = name.lower()
        if key.startswith('lyrics-') or key in ('unsyncedlyrics','unsynced lyrics'):
            key = 'lyrics'
        if key in ('title','artist','album','date','track','genre','album_artist','disc','lyrics'):
            fields[key] = value.strip().replace('\0','')[:500000 if key=='lyrics' else 256]
    pic = next((s for s in streams if s.get('disposition',{}).get('attached_pic') and
                s.get('codec_name') in ('mjpeg','png')),None)
    art = None
    if pic:
        out = tmp/('front.png' if pic['codec_name']=='png' else 'front.jpg')
        proc = subprocess.run(FF+['-protocol_whitelist','file,pipe','-i',str(source),'-map','0:'+str(pic['index']),
                             '-c:v','copy','-frames:v','1','-f','image2',str(out)],**flags)
        if not proc.returncode and valid_file(out) and out.stat().st_size<=10*1024**2:
            with out.open('rb') as f:
                if f.read(8).startswith((b'\x89PNG\r\n\x1a\n',b'\xff\xd8\xff')):
                    art = out
    return fields,art


def tag_output(path, song_key, fields, inherit, notes):
    if path.suffix not in ('.mp3','.flac') or not (inherit or fields):
        return path
    check(isinstance(fields,dict),'歌曲信息无效')
    folder = song.result_dir(song_key)
    tags, art = {}, None
    if inherit:
        try:
            tags,art = original_tags(folder,path.parent)
        except (OSError,ValueError,subprocess.SubprocessError):
            notes.append('无法读取原曲信息，已保留混音')
    for name in ('title','album','artist'):
        value = fields.get(name,'')
        check(isinstance(value,str) and len(value)<=256 and '\0' not in value,'歌曲信息无效')
        if value.strip():
            tags[name] = value.strip()
    if fields.get('art'):
        check(isinstance(fields['art'],str),'封面路径无效')
        art = Path(fields['art'])
        check(art.is_absolute() and art.suffix.lower() in ('.png','.jpg','.jpeg') and
              valid_file(art) and art.stat().st_size<=10*1024*1024,'请选择不超过 10 MB 的 PNG 或 JPEG 封面')
    if art:
        with art.open('rb') as f:
            check(f.read(8).startswith((b'\x89PNG\r\n\x1a\n',b'\xff\xd8\xff')),'封面格式无效')
    rows = []
    if fields.get('lyrics') or (inherit and not tags.get('lyrics')):
        lyrics = load(folder/'lyrics.json',{})
        lines = lyrics.get('lines') if isinstance(lyrics,dict) else None
        for line in lines if isinstance(lines,list) else []:
            if not isinstance(line,dict):
                continue
            start,text = line.get('start'),line.get('text')
            if (type(start) in (int,float) and 0<=start<4294967 and
                    isinstance(text,str) and text.strip()):
                rows.append((round(start*1000),text.strip()))
        check(rows or not fields.get('lyrics'),'请先保存歌词，或取消嵌入歌词')
        if rows:
            tags['lyrics'] = '\n'.join(f'[{ms//60000:02}:{ms%60000/1000:06.3f}]{text}' for ms,text in rows)
    if path.suffix=='.mp3':
        return tagged_mp3(path,tags,art,rows)
    if not tags and not art:
        return path
    # FFmetadata avoids command line limits on long lyrics. Copy the encoded audio unchanged.
    meta = path.with_name('tags.ffmeta')
    def escape(s):
        return re.sub(r'([\\=;#\n])', r'\\\1', s.replace('\r',''))
    meta.write_text(';FFMETADATA1\n'+''.join(k+'='+escape(v)+'\n' for k,v in tags.items()),
                    encoding='utf8',newline='\n')
    target = path.with_name('tagged.flac')
    args = FF+['-i',str(path),'-f','ffmetadata','-i',str(meta)]
    if art:
        args += ['-i',str(art),'-map','0:a:0','-map','2:v:0','-disposition:v','attached_pic']
    else:
        args += ['-map','0:a:0']
    proc = subprocess.run(args+['-map_metadata','1','-c','copy',str(target)],timeout=120,
                          stderr=subprocess.PIPE,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    check(not proc.returncode and valid_file(target),'FLAC 信息写入失败，请检查封面和可用空间')
    return target


def tagged_mp3(path, fields, art, rows):
    """Write ID3v2.3, preserving the audio stream and its original Xing gapless header."""
    check(path.suffix.lower()=='.mp3' and isinstance(fields,dict),'歌曲信息仅适用于 MP3')
    frames = bytearray()
    def add(name, body):
        frames.extend(name + len(body).to_bytes(4,'big') + b'\0\0' + body)
    for key,name in [('title',b'TIT2'),('artist',b'TPE1'),('album',b'TALB'),('date',b'TYER'),
                     ('track',b'TRCK'),('disc',b'TPOS'),('album_artist',b'TPE2'),('genre',b'TCON')]:
        value = fields.get(key,'')
        check(isinstance(value,str) and len(value)<=256 and '\0' not in value,'歌曲信息无效')
        if value.strip():
            add(name,b'\1'+value.strip().encode('utf-16'))
    if fields.get('lyrics'):
        empty = ''.encode('utf-16') + b'\0\0'
        text = '\r\n'.join(text for _,text in rows) if rows else fields['lyrics']
        add(b'USLT',b'\1und'+empty+text.encode('utf-16'))
    if rows:
        add(b'SYLT',b'\1und\2\1'+empty+b''.join(
            text.encode('utf-16')+b'\0\0'+ms.to_bytes(4,'big') for ms,text in rows))
    if art:
        data = art.read_bytes()
        png = data.startswith(b'\x89PNG\r\n\x1a\n')
        check(png or data.startswith(b'\xff\xd8\xff'),'封面格式无效')
        add(b'APIC',b'\0image/'+(b'png' if png else b'jpeg')+b'\0\3\0'+data)
    if not frames:
        return path
    tagged = path.with_name('tagged.mp3')
    size = bytes((len(frames)>>n)&127 for n in (21,14,7,0))
    with path.open('rb') as src, tagged.open('xb') as dst:
        header = src.read(10)
        skip = 0
        if header.startswith(b'ID3'):
            skip = 10+sum(v<<n for v,n in zip(header[6:],(21,14,7,0)))
        src.seek(skip)
        dst.write(b'ID3\3\0\0'+size+frames)
        shutil.copyfileobj(src,dst)
    return tagged


@router.post('/export')
def export(req:dict):
    dest = req.get('path')
    check(isinstance(dest,str) and Path(dest).is_absolute() and Path(dest).is_dir(), '请选择导出目录')
    with tempfile.TemporaryDirectory() as tmp:
        path, meta = render(req, Path(tmp), False)
        notes = []
        path = tag_output(path,req['song'],req.get('tags') or {},req.get('inherit',True) is True,notes)
        name = Path(load(song.result_dir(req['song'])/'info.json')['source']).stem
        prefix = safe(name)+'_'+safe(meta['name'])+'_混音'
        for i in range(1000):
            output = Path(dest)/(prefix + (f'_{i+1}' if i else '') + path.suffix)
            try:
                out = output.open('xb')
            except FileExistsError:
                continue
            try:
                with out, path.open('rb') as src:
                    shutil.copyfileobj(src, out)
            except OSError:
                output.unlink(missing_ok=True)
                raise
            result = dict(path=str(output))
            if notes:
                result['tagWarning'] = notes[0]
            if meta.get('normalization'):
                result['normalization'] = normalization_note(meta['normalization'])
            if req.get('master', True):
                try:
                    result['quality'] = quality(output)
                    if 'normalization' in result:
                        result['quality']['normalization'] = meta['normalization']
                except (OSError, RuntimeError, HTTPException):
                    result['qualityError'] = '文件已导出，未能完成响度测量，请检查 FFmpeg 后重试'
            return result
    raise HTTPException(400,'同名结果过多，请更换导出目录')
