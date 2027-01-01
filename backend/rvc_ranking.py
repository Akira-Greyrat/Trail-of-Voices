"""Compare the same short dry vocal through saved RVC checkpoints."""
import logging
import numpy as np

import cover_quality as quality
import rvc
from common import MODELS, SR


def target(model):
    if not (MODELS/'campplus.onnx').is_file():
        return None, None
    try:
        ref = rvc.registered_model(dict(model=model)).get('reference')
        if ref:
            audio = quality.mono(rvc.reference_path(ref),0,12,SR)
            vector = quality.voice_vector(audio)
            if vector is not None:
                return vector, ref['revision']
    except Exception:
        logging.exception('RVC audition reference unavailable')
    return None, None


def assess(source, changed, active, pitch, offset):
    # Same 50 ms timeline as the vocal checker. Treat a truncated tail as
    # silence instead of rewarding it for having fewer detected issues.
    out = np.zeros_like(source)
    out[:,0] = -120
    idx = np.arange(len(source))-int(round(offset/50))
    valid = (idx>=0) & (idx<len(changed))
    out[valid] = changed[idx[valid]]
    flags = quality.diagnose(source,out,pitch,0)
    bad = np.zeros(len(source),dtype=bool)
    for flag in flags:
        bad[round(flag['start']*20):round(flag['end']*20)] = True
    # Require an audible, periodic result on most of the voiced input.
    voiced = (out[:,0]>-52) & (out[:,1]>0)
    err = 12*np.log2(np.maximum(out[:,1],1)/np.maximum(source[:,1],1))-pitch
    preserved = voiced & (abs(err)<=2.5)
    coverage = float(preserved[active].mean())
    risk = min(1.,float(bad.sum()/active.sum()))
    return dict(coverage=round(100*coverage),issues=len(flags),seconds=round(int(bad.sum())/20,2),
                risk=risk,similarity=None)


def choose(rows, revision):
    # An embedding failure on one viable version must not grant the others
    # a scoring advantage. Compare everyone on the same available signals.
    viable = [r for r in rows if r['coverage']>=50 and r['risk']<.45]
    matched = bool(revision and viable and all(r['similarity'] is not None for r in viable))
    def score(row):
        return (row['similarity'] if matched else 0) - .8*row['risk'] + .003*row['coverage']
    order = sorted(viable,key=score,reverse=True)
    status, epoch = 'weak', None
    if order:
        if len(order)>1 and score(order[0])-score(order[1]) < (.025 if matched else .05):
            status = 'similar'
        else:
            status, epoch = 'ok', order[0]['epoch']
    return dict(status=status,epoch=epoch,reference=revision if matched else None,
                rows=[{k:v for k,v in r.items() if k!='risk'} for r in rows])


def evaluate(job, original, converted, tracks, offsets, duration, guard):
    source = quality.frames(original,0,duration)
    if len(source)<20:
        return dict(status='short')
    active = (source[:,1]>0) & (source[:,0]>max(-48,np.percentile(source[:,0],95)-24))
    if active.sum()<20:
        return dict(status='short')
    guard()
    vector, revision = target(job['model'])
    rows = []
    for i,epoch in enumerate(job['epochs']):
        guard()
        changed = quality.frames(converted[i],0,duration)
        row = assess(source,changed,active,job.get('pitch',0),offsets[i] or 0)
        if vector is not None and row['coverage']>=50:
            try:
                # All candidates share aligned, un-normalized samples. Exclude
                # leading and trailing silence using the source boundaries.
                voiced = np.flatnonzero(active)
                start = max(0,voiced[0]-4)*SR//20
                end = (voiced[-1]+5)*SR//20
                embedding = quality.voice_vector(tracks[i][start:end])
                if embedding is not None:
                    row['similarity'] = round(float(np.clip(vector @ embedding,-1,1)),3)
            except Exception:
                logging.exception('RVC checkpoint embedding unavailable')
        rows.append(dict(epoch=epoch,**row))
    return choose(rows,revision)
