"""Local vocal checks. Flags are listening suggestions, not a judgement of the performance."""
import logging
from pathlib import Path

import numpy as np

from common import SR, MODELS
from trial_segments import decode, RATE, pitch_frames


def mono(path, start, seconds, rate):
    return np.frombuffer(decode(path,0,start,seconds,['-ac','1','-ar',str(rate),'-f','f32le']),'<f4')


def frames(path, start, seconds):
    x = mono(path,start,seconds,RATE)
    count = len(x)//(RATE//20)
    if not count:
        return np.empty((0,4))
    x = x[:count*(RATE//20)]
    level, hz = pitch_frames(x)
    blocks = x.reshape(count,-1)
    spectrum = abs(np.fft.rfft(blocks*np.hanning(blocks.shape[1]),axis=1)[:,4:190])**2 + 1e-12
    flatness = np.exp(np.mean(np.log(spectrum),axis=1))/np.mean(spectrum,axis=1)
    return np.column_stack((level,hz,np.mean(abs(blocks)>=.999,axis=1),flatness))


def regions(mask, minimum, label):
    edges = np.flatnonzero(np.diff(np.r_[False,mask,False]))
    return [dict(start=int(a)/20,end=int(b)/20,reason=label)
            for a,b in edges.reshape(-1,2) if b-a>=minimum]


def diagnose(before, after, shift, offset):
    # Apply the same signed delay the mixer applies to the converted track.
    delay = int(round(offset/50))
    n = min(len(before),len(after)+delay)
    if n<8 or not len(after):
        return []
    ref = before[:n]
    idx = np.arange(n)-delay
    out = after[np.maximum(idx,0)]
    voice = (ref[:,0]>max(-48,np.percentile(ref[:,0],95)-24)) & (ref[:,1]>0) & (idx>=0)
    gone = (out[:,0]<-55) & (ref[:,0]-out[:,0]>24)
    interval = 12*np.log2(np.maximum(out[:,1],1)/np.maximum(ref[:,1],1))
    targets = np.asarray(shift)
    if targets.ndim == 2:
        errors = interval[:,None]-targets[:n]
        err = errors[np.arange(n), np.argmin(abs(errors), axis=1)]
    else:
        err = interval-targets.reshape(-1)[:n]
    detuned = (out[:,1]>0) & (abs(err)>2.5) & (out[:,0]>-50)
    # Ignore short consonants. An extended loss of periodicity can also be breath or growl.
    rough = (out[:,1]==0) & (out[:,0]>-36)
    flags = regions(voice & gone,6,'异常静音') + regions(voice & detuned,7,'音高偏移')
    # Measure new broadband bursts only in previously voiced regions. Breaths
    # and sibilants already present on the source should not trigger a warning.
    if out.shape[1]>3 and ref.shape[1]>3:
        burst = rough & (out[:,3]>.12) & (out[:,3]>ref[:,3]*5) & (out[:,0]>ref[:,0]-6)
        flags += regions(voice & burst,3,'疑似破音 · 谐波突然转为噪声')
        rough &= ~burst
    flags += regions(voice & rough,9,'谐波中断，建议复听')
    # Recurrent jumps in *relative* pitch are more informative than the
    # absolute contour: smooth shared vibrato and intentional shifts cancel.
    pitched = voice & (out[:,1]>0) & (out[:,0]>-45)
    jumps = np.diff(err)
    flips = (jumps[:-1]*jumps[1:]<0) & (np.minimum(abs(jumps[:-1]),abs(jumps[1:]))>1.4)
    # A pitch tracker can alternate between harmonics on the source alone.
    # Require the converted lead itself to reverse direction more abruptly.
    actual = np.diff(12*np.log2(np.maximum(out[:,1],1)))
    expected = actual-jumps
    flips &= (actual[:-1]*actual[1:]<0) & (np.minimum(abs(actual[:-1]),abs(actual[1:]))>1.0)
    flips &= abs(np.diff(actual))>abs(np.diff(expected))+.8
    flips &= pitched[2:] & pitched[1:-1] & pitched[:-2]
    jitter = np.convolve(np.r_[False,flips,False].astype(int),np.ones(7),'same')>=3
    flags += regions(jitter,2,'疑似电音感 · 音高反复跳变')
    flags += regions(out[:,2]>.005,2,'疑似削波')
    return sorted(flags,key=lambda x:x['start'])


def check_voice(source, converted, seconds, shift, offset, guard):
    original, changed = [],[]
    for at in range(0,int(np.ceil(seconds)),30):
        guard()
        original.append(frames(source,at,30))
        changed.append(frames(converted,at,30))
    a,b = np.vstack(original),np.vstack(changed)
    flags = diagnose(a,b,shift,offset)
    return dict(flags=flags,count=len(flags)),a,b


def voice_vector(samples):
    import analysis
    import training_analysis as ta
    if len(samples)<SR or np.mean(samples*samples)<1e-8:
        return None
    vector = analysis.embed(ta.speaker_model(), ta.features(samples*32768))
    if np.isfinite(vector).all() and np.linalg.norm(vector)>.9:
        return vector


def consistency(windows, vectors, target=None):
    """A relative song baseline. Neighbouring windows share samples, so leave them out."""
    if len(windows)<6:
        return dict(status='short',count=len(windows))
    x = np.stack(vectors).astype('float64')
    center = np.median(x,axis=0)
    norm = np.linalg.norm(center)
    if norm<1e-5:
        return dict(status='uncertain',count=len(windows))
    # Limit the influence of unusual voices on their own baseline.
    typical = x @ (center/norm)
    weights = np.clip(1+(typical-np.median(typical))*3,.15,1)
    weighted = x*weights[:,None]
    total = weighted.sum(axis=0)
    scores = []
    for i,w in enumerate(windows):
        other = total.copy()
        for j in range(max(0,i-1),min(len(windows),i+2)):
            if windows[j]['start']<w['end'] and windows[j]['end']>w['start']:
                other -= weighted[j]
        scores.append(float(x[i] @ other)/max(1e-8,np.linalg.norm(other)))
    scores = np.clip(scores,-1,1)
    median = float(np.median(scores))
    mad = float(np.median(abs(scores-median)))
    # Keep the threshold conservative for large register and expression changes.
    threshold = median-max(.16,3.5*mad)
    low = scores < threshold
    if target is not None:
        match = np.clip(x @ target,-1,1)
        # A window that still resembles a well-matched reference is less suspicious.
        if np.median(match)>.35:
            low &= match < np.median(match)-.07
    regions_found = []
    points = []
    for i,w in enumerate(windows):
        adjacent = any(0<=j<len(windows) and low[j] and
                       abs(windows[j]['start']-w['start'])<=2.01 for j in (i-1,i+1))
        suspect = bool(low[i] and (adjacent or scores[i]<threshold-.1))
        point = dict(**w,score=round(float(scores[i]),3),suspect=suspect)
        if target is not None:
            point['target'] = round(float(match[i]),3)
        points.append(point)
        if suspect:
            if regions_found and regions_found[-1]['end']>w['start']:
                regions_found[-1]['end'] = w['end']
            else:
                regions_found.append(dict(**w,reason='疑似音色漂移'))
    return dict(status='ok',count=len(points),median=round(median,3),threshold=round(threshold,3),
                windows=points,regions=regions_found)


def scan_voice(converted, b, offset, guard, target, progress):
    # Store times on the mix timeline. Decode overlapping windows in blocks
    # instead of seeking and launching FFmpeg separately for each window.
    active = (b[:,1]>0) & (b[:,0]>max(-48,float(np.percentile(b[:,0],95))-24))
    windows, vectors = [], []
    for block in range(0,len(b),600):
        guard()
        if progress:
            progress(block/len(b))
        starts = [i for i in range(block,min(block+600,len(b)),40)
                  if active[i:i+80].sum()>=40 and (i==0 or i+40<len(b))]
        if not starts:
            continue
        samples = mono(converted,block/20,32,SR)
        for i in starts:
            guard()
            voiced = np.flatnonzero(active[i:i+80])
            first = max(0,int(voiced[0])-3)
            last = min(80,int(voiced[-1])+4)
            start = (i-block+first)*SR//20
            vec = voice_vector(samples[start:(i-block+last)*SR//20])
            if vec is None:
                continue
            windows.append(dict(start=max(0,round(i/20+offset/1000,3)),
                                end=round(min(i+80,len(b))/20+offset/1000,3)))
            vectors.append(vec)
    return consistency(windows,vectors,target)


def target_vector(job):
    import rvc
    import cover_env
    params = job['params']
    try:
        if job.get('engine')=='seed':
            path = cover_env.reference_path(params['reference'])
        else:
            row = rvc.registered_model(params)
            if not row.get('reference'):
                return None
            path = rvc.sample_path(row['reference']['id'])
        return voice_vector(mono(path,0,12,SR))
    except Exception:
        # Removing an old model or its sample must not disable self-comparison.
        logging.info('Reference unavailable for vocal check')
        return None


def inspect(job, converted, seconds, offset, guard, progress=None):
    import rvc
    params = job['params']
    source = Path(params['source'])
    report,a,b = check_voice(source,converted,seconds,params.get('pitch',0),offset,guard)
    width = min(160,len(a),len(b))
    if not (MODELS/'campplus.onnx').is_file():
        report['stability'] = dict(status='missing')
        return report
    if width<40:
        report['stability'] = dict(status='short',count=0)
        return report
    guard()
    target = target_vector(job)
    try:
        stable = scan_voice(converted,b,offset,guard,target,progress)
        report['stability'] = stable
        report['count'] += len(stable.get('regions',[]))
        # The first 60 ordinary warnings are listed separately from timbre flags.
    except rvc.MediaInterrupted:
        raise
    except Exception:
        logging.exception('Voice stability unavailable')
        report['stability'] = dict(status='failed')
    guard()
    voiced = (a[:,0]>-42)&(a[:,1]>0)
    counts = np.convolve(voiced.astype(int),np.ones(width),'valid')
    best = int(np.argmax(counts))
    if counts[best] >= width*.4:
        try:
            start = max(best/20,offset/1000)
            original = voice_vector(mono(source,start,width/20,SR))
            changed = voice_vector(mono(converted,start-offset/1000,width/20,SR))
            if original is not None and changed is not None:
                def score(x,y):
                    return round(float(np.clip(x@y,-1,1)),3)
                sim = dict(start=start,original=score(original,changed))
                if target is not None:
                    sim.update(before=score(original,target),after=score(changed,target))
                report['similarity'] = sim
        except Exception:
            logging.exception('Voice comparison unavailable')
    return report
