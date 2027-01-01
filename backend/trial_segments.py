"""Find audition windows locally without running separation or model inference."""
import math
from pathlib import Path

from fastapi import HTTPException, Response

import song_lyrics
import song_mix
from rvc import check, valid_file

RATE = 8000
TICKS = 10  # Trial controls use 100 ms steps.


def source(req):
    length = req.get('length')
    check(type(length) in (int,float) and 1 <= length <= song_mix.PREVIEW, '试唱时长需为 1 到 20 秒')
    if 'song' in req:
        path, _ = song_lyrics.track(req['song'])
        return path, 0, length
    value, track = req.get('source'), req.get('track',0)
    check(isinstance(value,str) and Path(value).is_absolute() and valid_file(Path(value)), '歌曲源文件已移走')
    check(type(track) is int and 0 <= track < 2**31, '请选择有效音轨')
    return Path(value), track, length


def decode(path, track, start, length, output):
    return song_mix.analysis(['-ss',str(start),'-i',str(path),'-map',f'0:a:{track}',
                              '-t',str(length), *output,'pipe:1']).stdout


def selection(req):
    path, track, length = source(req)
    start = req.get('start')
    check(type(start) in (int,float) and 0 <= start <= 86400, '请选择有效的试唱起点')
    return path, track, start, length


def preview(req):
    wav = decode(*selection(req),['-ac','2','-ar','44100','-f','wav'])
    check(len(wav)>1000, '该位置没有可播放的音频')
    return Response(wav,media_type='audio/wav')


def periodicity(samples, lags):
    """Normalized autocorrelation over 50 ms frames."""
    import numpy as np
    x = samples.reshape(-1, RATE//(2*TICKS))
    x = x - x.mean(axis=1,keepdims=True)
    power = np.cumsum(x*x,axis=1,dtype=np.float64)
    level = 10*np.log10(power[:,-1]/x.shape[1]+1e-12)
    spectrum = np.abs(np.fft.rfft(x, n=1024))**2
    # Normalized autocorrelation over typical vocal periods. Broadband
    # noise and transients have little energy repeating at these lags.
    corr = np.fft.irfft(spectrum,n=1024)[:,lags]
    norm = np.sqrt(power[:,-1-lags]*np.maximum(0,power[:,[-1]]-power[:,lags-1]))
    return level, spectrum, corr/(norm+1e-10)


def features(samples):
    """Estimate voicing over 50 ms frames, then aggregate pairs into UI ticks."""
    import numpy as np
    level, spectrum, corr = periodicity(samples,np.arange(10,101))
    harmonic = np.max(corr,axis=1)
    # Discount bass-only sections and upper-band hiss.
    band = spectrum[:,19:410].sum(axis=1)/(spectrum.sum(axis=1)+1e-10)
    voiced = np.clip((harmonic-.24)/.51,0,1)*np.clip(band*3,0,1)
    return np.column_stack((level,voiced)).reshape(-1,2,2).mean(axis=1)


def pitch_profile(path, track=0, start=0, length=20):
    """Measure typical voiced frequencies, not the limits of a singer's range."""
    import numpy as np
    raw = decode(path,track,start,length,['-ac','1','-ar',str(RATE),'-f','f32le'])
    samples = np.frombuffer(raw,dtype='<f4')
    frame = RATE//(2*TICKS)
    count = len(samples)//frame
    if count < 8 or not np.isfinite(samples).all():
        return None
    level, hz = pitch_frames(samples[:count*frame])
    voiced = (hz>0) & (level > max(-60,np.percentile(level,90)-25))
    if voiced.sum() < max(8,count*.12):
        return None
    low, center, high = np.percentile(hz[voiced],[10,50,90])
    return dict(low=round(float(low)), median=round(float(center)), high=round(float(high)))


def pitch_frames(samples):
    import numpy as np
    lags = np.arange(8,126)
    level, _, corr = periodicity(samples,lags)
    # Prefer the earliest strong local maximum. Multiples of the period can
    # otherwise be almost as strong and lead to spurious octave drops.
    mid = corr[:,1:-1]
    peaks = (mid > corr[:,:-2]) & (mid >= corr[:,2:])
    strong = peaks & (mid >= np.maximum(.62,.91*mid.max(axis=1,keepdims=True)))
    voiced = strong.any(axis=1)
    rows = np.flatnonzero(voiced)
    idx = 1 + strong[voiced].argmax(axis=1)
    # Parabolic interpolation reduces quantization at high pitches.
    a,b,c = (corr[rows,idx+i] for i in (-1,0,1))
    period = lags[idx]+.5*(a-c)/(a-2*b+c)
    hz = np.zeros(len(level))
    hz[rows] = RATE/period
    return level,hz


def octave_shift(original, target):
    # Accompaniment and harmonies stay in the original key. Require a clear
    # benefit over unison before moving the entire vocal by one octave.
    delta = sum(weight*12*math.log2(target[k]/original[k])
                for k,weight in [('low',.2),('median',.6),('high',.2)])
    return 12 if delta >= 7.5 else -12 if delta <= -7.5 else 0


def scan(path, track, backing=None):
    import numpy as np
    output = ['-ac','1','-ar',str(RATE),'-f','f32le']
    step = RATE//TICKS
    blocks = []
    # Bound decoded memory independently of the song's length.
    for start in range(0,86400,120):
        pcm = np.frombuffer(decode(path,track,start,120,output),dtype='<f4')
        count = len(pcm)//step
        if not count:
            break
        frames = np.concatenate([features(pcm[i:min(i+RATE*5,count*step)])
                                 for i in range(0,count*step,RATE*5)])
        contrast = np.full(count,.5)
        if backing:
            try:
                bed = np.frombuffer(decode(backing,0,start,120,output),dtype='<f4')
                n = min(count,len(bed)//step)
                power = (bed[:n*step].reshape(n,step)**2).mean(axis=1)
                contrast[:n] = np.clip((frames[:n,0]-10*np.log10(power+1e-12)+16)/24,0,1)
            except HTTPException:
                backing = None
        blocks.append(np.column_stack((frames,contrast)))
        if len(pcm) < RATE*120:
            break
    check(blocks, '所选音轨没有可分析的音频')
    return np.concatenate(blocks)


def rank(frames, length, separated):
    import numpy as np
    level, harmonic, contrast = frames.T
    size = min(len(level),int(np.ceil(length*TICKS)))
    if size < TICKS or not np.isfinite(frames).all():
        return []
    threshold = max(-60., np.percentile(level,90)-23)
    active = np.clip((level-threshold)/9,0,1)
    voice = active*harmonic

    def mean(values):
        totals = np.concatenate(([0.],np.cumsum(values)))
        return (totals[size:]-totals[:-size])/size

    # Prefer sustained phrases over a single loud syllable or a steady tone.
    coverage = mean(active)
    clarity = mean(voice)
    changes = mean(np.clip(np.abs(np.diff(level,prepend=level[0]))/6,0,1)*active)
    score = .32*coverage + .42*clarity + .16*mean(contrast*active) + .10*changes
    # Prefer quiet cut points when otherwise comparable.
    edges = (np.r_[0.,active[:-size]] + np.r_[active[size:],0.])/2
    score -= .04*edges
    valid = (coverage >= .45) & (clarity >= (.15 if separated else .23)) & (changes > .035)
    score[~valid] = -1
    picks = []
    for _ in range(3):
        i = int(np.argmax(score))
        if score[i] < 0:
            break
        picks.append(i/TICKS)
        score[max(0,i-size+1):i+size] = -1
    return picks


def recommend(req):
    path, track, length = source(req)
    separated = 'song' in req
    bed = path.with_name('instrumental.wav')
    frames = scan(path,track,bed if separated and valid_file(bed) else None)
    return dict(starts=rank(frames,length,separated), stem=path.stem if separated else None)
