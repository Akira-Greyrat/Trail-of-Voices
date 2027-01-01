"""Single-speaker RVC v2 training with the configured NVIDIA toolkit."""
import os
import wave
from contextlib import contextmanager
import logging
from pathlib import Path
from zipfile import is_zipfile, ZipFile, BadZipFile
import re
import shutil
import subprocess
import tempfile
import hashlib
import math
import statistics
import uuid

import rvc
from rvc import check, valid_file

SCRIPTS = ('train/preprocess.py','train/dataset/extract_f0.py',
           'train/dataset/extract_hubert_feature.py','train/train.py','train/train_index.py')
BASE = ('configs/v1/40k.json','assets/pretrained_v2/f0G40k.pth','assets/pretrained_v2/f0D40k.pth',
        'assets/hubert_base/config.json','assets/rmvpe/rmvpe.pt')
AUDIO = {'.wav','.mp3','.flac','.ogg','.m4a','.aac'}

def available(files):
    root = files.get('root')
    return bool(files.get('engine') == 'nvidia' and root and files.get('python') and
                all(valid_file(root/f) for f in SCRIPTS+BASE) and
                any(valid_file(root/'assets/hubert_base'/p) for p in ('pytorch_model.bin','model.safetensors')))

def recordings(folder):
    check(folder.is_absolute() and folder.is_dir(), '请选择训练素材目录')
    return sorted(p for p in folder.iterdir() if p.suffix.lower() in AUDIO
                  and not p.is_symlink() and p.is_file())

def stamp(path):
    info = path.stat()
    return f'{info.st_size}:{info.st_mtime_ns}'

def levels(path):
    import numpy as np
    import soundfile as sf
    frames = clipped = 0
    energy = 0.
    with sf.SoundFile(str(path)) as stream:
        fingerprint = hashlib.sha256(str(stream.samplerate).encode())
        windows = []
        segments = []
        tail = np.empty(0,dtype='float32')
        radius = stream.samplerate//2
        width = max(1,stream.samplerate//50)
        for block in stream.blocks(blocksize=width*100, dtype='float32', always_2d=True):
            mono = block.mean(axis=1)
            fingerprint.update(mono.tobytes())
            # Anchor one-second windows to strong waveform peaks so trimming a
            # recording by a few samples doesn't defeat detection. Skip silence.
            combined = np.concatenate((tail,mono))
            for start in range(radius,len(combined)-radius,width*10):
                chunk = abs(combined[start:min(start+width*10,len(combined)-radius)])
                center = start+int(chunk.argmax())
                if abs(combined[center])<.04:
                    continue
                snippet = combined[center-radius:center+radius]
                if np.std(snippet)<.008:
                    continue
                digest = hashlib.blake2b(snippet.tobytes(),digest_size=16).digest()
                segments.append((digest,round((frames-len(tail)+center-radius)/stream.samplerate,3)))
            tail = combined[-2*radius:].copy()
            count = len(mono)//width
            if count:
                windows.append(np.sqrt(np.mean(mono[:count*width].reshape(count,width)**2,axis=1)))
            frames += len(mono)
            clipped += np.count_nonzero(abs(mono) >= .999)
            energy += np.sum(mono * mono, dtype='float64')
        if not frames or not np.isfinite(energy):
            raise ValueError('invalid samples')
        rms = (energy / frames)**.5
        env = np.concatenate(windows) if windows else np.array([rms])
        low, high = np.percentile(env,[10,90])
        quiet = float(np.mean(env < .00316))
        # Only infer a floor when there is level contrast and some sustained low energy.
        pause = env <= low*1.5
        sustained = len(env)>=8 and np.convolve(pause.astype(int),np.ones(8),'valid').max()>=7
        floor = round(20*math.log10(max(1e-6,float(low))),1) if sustained and high>2*low else None
        return frames / stream.samplerate,rms,dict(clipRatio=round(clipped/frames,5),
            silence=round(quiet,3),floor=floor,fingerprint=fingerprint.hexdigest(),segments=segments)

def inspect_clip(path):
    row = dict(name=path.name, seconds=0, stamp='', blocked=True, issue='无法读取')
    try:
        row['stamp'] = stamp(path)
        if not valid_file(path):
            return dict(row, issue='空文件')
        try:
            seconds, rms, stats = levels(path)
        except RuntimeError:
            # Use the bundled decoder for containers not supported by libsndfile.
            with tempfile.TemporaryDirectory() as tmp:
                wav = Path(tmp)/'decoded.wav'
                subprocess.run(rvc.FF+['-xerror','-i',str(path),'-map','0:a:0','-ac','1',
                                       '-c:a','pcm_f32le',str(wav)], check=True, timeout=90,
                               capture_output=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
                seconds, rms, stats = levels(wav)
        if stamp(path) != row['stamp']:
            return dict(row, issue='文件已变动，请重新检查')
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        return row
    row['seconds'] = round(seconds,3)
    row.update(stats)
    if rms < .0001:
        return dict(row, issue='接近静音')
    issues = []
    if seconds < 1.2:
        issues.append('短于 1.2 秒')
    if rms < .01:
        issues.append('音量偏低')
    if stats['clipRatio'] > .001:
        issues.append('疑似削波')
    if stats['silence'] >= .5:
        issues.append('静音过多')
    if stats['floor'] is not None and stats['floor'] > -40:
        issues.append('疑似底噪偏高')
    return dict(row, blocked=False, issue='、'.join(issues))

def dataset_source(req):
    """Resolve shared projects server-side. Older directory jobs keep their original inputs."""
    if 'dataset' not in req:
        return Path(str(req.get('source') or '')), None
    import training_projects
    from training_review import audio_path
    root = training_projects.directory(req['dataset'])
    record = training_projects.load(root/'project.json')
    check(record['updated'] == req.get('updated'), '训练项目已更新，请重新检查素材')
    clips = {audio_path(root, c['id']).name:c for c in record['clips'] if not c.get('excluded')}
    return root/'clips', clips


@contextmanager
def audio_region(path, clip):
    """Use exactly the same range for inspection, cleaning and preprocessing."""
    if not clip or (not clip.get('trimStart') and clip.get('trimEnd', clip['seconds']) == clip['seconds']):
        yield path
        return
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp)/path.name
        with wave.open(str(path)) as src, wave.open(str(target), 'wb') as out:
            rate = src.getframerate()
            start = round(clip.get('trimStart', 0)*rate)
            end = round(clip.get('trimEnd', clip['seconds'])*rate)
            if abs(end-src.getnframes()) <= 3:
                end = src.getnframes()
            if not 0 <= start < end <= src.getnframes():
                raise ValueError('录音裁剪范围无效')
            src.setpos(start)
            out.setparams(src.getparams())
            remaining = end-start
            while remaining:
                data = src.readframes(min(rate, remaining))
                if not data:
                    raise ValueError('录音不完整')
                out.writeframesraw(data)
                remaining -= len(data)//(src.getsampwidth()*src.getnchannels())
        yield target


def inspect_dataset(req):
    folder, clips = dataset_source(req)
    try:
        rows = []
        seen = {}
        parts = {}
        paths = recordings(folder) if clips is None else (folder/n for n in clips)
        for p in paths:
            if clips is None:
                row = inspect_clip(p)
            else:
                try:
                    original = stamp(p)
                    with audio_region(p, clips[p.name]) as source:
                        row = inspect_clip(source)
                    row['stamp'] = original
                    if stamp(p) != original:
                        row.update(blocked=True, issue='文件已变动，请重新检查')
                except (OSError, EOFError, wave.Error, ValueError):
                    row = dict(name=p.name, seconds=0, stamp='', blocked=True, issue='文件缺失或损坏')
            digest = row.pop('fingerprint',None)
            segments = row.pop('segments',[])
            if digest and not row['blocked']:
                if digest in seen:
                    row['duplicate'] = seen[digest]
                    row['issue'] = '、'.join(filter(None,[row['issue'],'重复录音']))
                else:
                    seen[digest] = row['name']
                    for signature, at in segments:
                        other, first = parts.setdefault(signature,(row['name'],at))
                        if other != row['name'] or at - first >= 1:
                            row['overlap'] = dict(name=other,at=at,first=first)
                            row['issue'] = '、'.join(filter(None,[row['issue'],'重复片段']))
                            break
            rows.append(row)
        return rows
    except OSError:
        check(False, '无法读取训练素材目录，请检查访问权限')

def inputs(folder, selection=None):
    paths = [p for p in recordings(folder) if valid_file(p)]
    if selection is None:  # Previously queued tasks used the entire folder.
        return paths
    check(isinstance(selection,list) and selection, '请至少选择一段录音')
    chosen = {}
    for item in selection:
        check(isinstance(item,dict) and isinstance(item.get('name'),str) and
              item['name'] not in chosen, '训练录音清单无效')
        chosen[item['name']] = item.get('stamp')
    selected = [p for p in paths if p.name in chosen]
    actual = {p.name:stamp(p) for p in selected}
    changed = [n for n,v in chosen.items() if n not in actual or actual[n]!=v]
    check(not changed, '所选录音已变动或移走，请重新检查素材 · '+'、'.join(changed[:3]))
    return selected

def validate(job):
    check(rvc.cover.env.enabled('rvc'), 'RVC 已停用，请在环境配置中启用')
    files = rvc.cover.rvc_files(rvc.cover.settings()['paths'])
    check(available(files) and str(files['root'])==job['root'] and str(files['python'])==job['python'],
          '请配置含训练脚本及 40k 预训练权重的 NVIDIA 整合包')
    check(re.fullmatch(r'tov_\d{8}_\d{6}_\d{6}',job['key']), '训练编号无效')
    work, model = paths(job)
    cached = split_available(work) or features_available(work)
    clips = []
    if not cached:
        folder, project = dataset_source(job)
        clips = inputs(folder, job.get('selection'))
        if project is not None:
            check(job.get('selection') and all(p.name in project for p in clips), '请重新选择项目内未排除的录音')
    check(clips or cached, '请选择直接包含单人录音的文件夹')
    check(type(job['epochs']) is int and 1 <= job['epochs'] <= 1000 and
          type(job['batch']) is int and 1 <= job['batch'] <= 16,'训练轮数或批量无效')
    return clips

def prepare(req, uid):
    files = rvc.cover.rvc_files(rvc.cover.settings()['paths'])
    name = str(req.get('name') or '').strip()
    check(0 < len(name) <= 80,'请填写音色名称')
    job = dict(name=name, key='tov_'+uid, source=str(req.get('source') or ''),
               root=str(files['root']), python=str(files['python']),
               reference=req.get('reference', True) is True,
               clean=req.get('clean') is True,
               checkpoints=req.get('checkpoints', True) is True,
               selection=req.get('selection'),
               epochs=req.get('epochs',100), batch=req.get('batch',2))
    if 'dataset' in req:
        job.update(dataset=req['dataset'], updated=req.get('updated'), source='')
    validate(job)
    return dict(kind='rvc_train', label='RVC 音色训练', text=name, model='RVC v2 · 40 kHz',
                totalEpochs=job['epochs'],batchSize=job['batch'],
                trainingId=job['key'],datasetId=job.get('dataset'),request=job)

def paths(job):
    root, key = Path(job['root']), job['key']
    return root/'logs'/key, root/'assets/weights'/(key+'.pth')

def save_interval(job):
    total = job['epochs']
    return min(10, (total+3)//4 if job.get('checkpoints') else total)

def archive_epochs(job):
    """Keep three inference snapshots apart from the trainer's resumable G/D pair."""
    folder, model = paths(job)
    total = job['epochs']
    interval = save_interval(job)
    candidates = list(range(interval,total,interval))
    keep = set(candidates if len(candidates)<=3 else
               [min(candidates, key=lambda n:abs(n-total*f)) for f in (.2,.5,.8)])
    store = folder/'epochs'
    store.mkdir(exist_ok=True)
    # Only the toolkit's automatic exports for this experiment are staging files.
    for path in model.parent.glob(model.stem+'_e*_s*.pth'):
        match = re.fullmatch(re.escape(model.stem)+r'_e(\d+)_s\d+\.pth',path.name)
        if not match or path.is_symlink() or not path.is_file():
            continue
        epoch = int(match[1])
        if not 0 < epoch <= total or epoch % interval:
            continue
        if epoch in keep and is_zipfile(path):
            path.replace(store/f'{epoch}.pth')
        elif epoch not in keep:
            path.unlink()
    saved = [e for e in sorted(keep) if valid_file(store/f'{e}.pth')]
    rvc.save(store/'versions.json',dict(total=total,saved=saved))
    return len(saved)

def completed(task):
    folder, model = paths(task['request'])
    return valid_file(model) and valid_file(folder/'published.txt')

def recommended_batch(stats):
    if not stats:
        return 2
    free = stats['free']
    return 1 if free<4096 else 2 if free<6144 else 4 if free<10240 else 8

def loss_hint(versions, points):
    """Compare recent mel losses only within each saved stage, never extrapolate."""
    if len(versions) < 2:
        return None
    scores = []
    previous = 0
    for epoch in sorted(versions):
        recent = [v for v in points if previous < v[0] <= epoch and v[3] >= 0][-3:]
        if not recent or epoch - recent[-1][0] > (epoch-previous)/2:
            return None
        scores.append((statistics.median(v[3] for v in recent),epoch))
        previous = epoch
    scores.sort()
    best, epoch = scores[0]
    if scores[1][0]-best <= max(.01,best*.01):
        return None
    return dict(epoch=epoch,mel=round(best,3))


def training_metrics(key):
    check(re.fullmatch(r'tov_\d{8}_\d{6}_\d{6}',key),'训练编号无效')
    files = rvc.cover.rvc_files(rvc.cover.settings()['paths'])
    check(files.get('root'),'请配置 RVC 环境')
    folder = files['root']/'logs'/key
    log = folder/'train.log'
    epoch = completed_epoch = 0
    losses = {}
    seconds = []
    if log.is_file():
        with log.open(encoding='utf8',errors='replace') as stream:
            for line in stream:
                match = re.search(r'(?:轮次|epoch)\s*[:：]?\s*(\d+)',line,re.I)
                if match:
                    epoch = int(match[1])
                if '====>' in line and match:
                    completed_epoch = epoch
                    stamp = re.search(r'\((\d+):(\d+):([\d.]+)\)',line)
                    if stamp:
                        h,m,s = map(float,stamp.groups())
                        seconds.append(h*3600+m*60+s)
                if epoch and 'loss_disc=' in line:
                    parts = dict(re.findall(r'loss_(gen|disc|mel)=([-+.\deE]+)',line))
                    if len(parts)==3:
                        values = [float(parts[k]) for k in ('gen','disc','mel')]
                        if all(math.isfinite(x) for x in values):
                            losses.setdefault(epoch,[]).append(values)
    points = [[n,*(statistics.median(col) for col in zip(*rows))] for n,rows in sorted(losses.items())]
    final = files['root']/'assets/weights'/(key+'.pth')
    versions = rvc.epoch_files(final) if valid_file(final) else {}
    return dict(epoch=completed_epoch,seconds=statistics.median(seconds[-6:]) if seconds else None,
                points=points, hint=loss_hint(versions,points),
                recovery=rvc.load(folder/'recovery.json',{}),diagnosis=rvc.load(folder/'diagnosis.json',{}),
                cleaning=rvc.load(folder/'cleaning.json',{}))

def pairs(folder):
    found = {}
    for path in folder.glob('[GD]_*.pth'):
        m = re.fullmatch(r'([GD])_(\d+)\.pth',path.name)
        if m and not path.is_symlink():
            found.setdefault(int(m[2]),[]).append(path)
    return found

def intact(path):
    try:
        with ZipFile(path) as archive:
            return bool(archive.namelist()) and archive.testzip() is None
    except (OSError, BadZipFile, EOFError):
        return False


def checkpoints(folder, *, recover=False, retain=2):
    """Never let the toolkit pair a new generator with an older discriminator."""
    groups = pairs(folder)
    good = []
    for step, files in sorted(groups.items(),reverse=True):
        if len(files)==2 and all((intact if recover else is_zipfile)(p) for p in files):
            good.append(step)
        elif recover:
            for p in files:
                p.rename(p.with_suffix('.incomplete-'+uuid.uuid4().hex))
    for step in good[retain:]:
        for p in groups[step]:
            p.unlink(missing_ok=True)
    return good[0] if good else None

def save_recovery(folder, stage, **values):
    rvc.save(folder/'recovery.json',dict(stage=stage,**values))

def split_available(folder):
    if not (folder/'split.done').is_file():
        return False
    waves = list((folder/'0_gt_wavs').glob('*.wav'))
    return bool(waves) and all(valid_file(w) and valid_file(folder/'1_16k_wavs'/w.name) for w in waves)


def features_available(folder):
    return (valid_file(folder/'filelist.txt') and valid_file(folder/'config.json')
            and not missing_features(folder,True) and not missing_features(folder,False)
            and len((folder/'filelist.txt').read_text(encoding='utf8').splitlines())
                == len(list((folder/'0_gt_wavs').glob('*.wav'))))


def missing_features(folder, pitch, *, repair=False):
    import numpy as np
    waves = list((folder/'0_gt_wavs').glob('*.wav'))
    def outputs(wav):
        if pitch:
            return [folder/sub/(wav.name+'.npy') for sub in ('2a_f0','2b-f0nsf')]
        return [folder/'3_feature768'/(wav.stem+'.npy')]
    if not waves:
        return ['无切分录音']
    missing = []
    for wav in waves:
        for p in outputs(wav):
            if not p.is_file():
                missing.append(wav.name)
                continue
            try:
                # Only read the header. A truncated file must be closed before
                # moving it on Windows, even when the header itself is corrupt.
                with p.open('rb') as stream:
                    fmt = np.lib.format
                    version = fmt.read_magic(stream)
                    reader = {(1,0):fmt.read_array_header_1_0,(2,0):fmt.read_array_header_2_0}.get(version)
                    if reader is None:
                        raise ValueError('未知数组格式')
                    shape, _, dtype = reader(stream)
                    valid = (dtype.kind in 'iuf' and all(s>0 for s in shape)
                             and (len(shape)==1 if pitch else len(shape)==2 and shape[1]==768)
                             and stream.tell()+math.prod(shape)*dtype.itemsize == p.stat().st_size)
            except (ValueError, EOFError, OSError, SyntaxError, TypeError):
                valid = False
            if not valid:
                missing.append(wav.name)
                # Toolkit skips any existing filename, even a truncated array.
                if repair and not p.is_symlink():
                    # Index creation iterates every entry in the feature directory.
                    quarantine = folder/'invalid-arrays'
                    quarantine.mkdir(exist_ok=True)
                    check(quarantine.resolve().parent==folder.resolve(),'隔离目录异常')
                    p.rename(quarantine/(uuid.uuid4().hex+'-'+p.name))
    return list(dict.fromkeys(missing))


def repair_samples(x, rate):
    """Only repair isolated impulses and short, smoothly approached flat peaks."""
    import numpy as np
    check(np.isfinite(x).all(),'录音包含无效采样值')
    clicks = peaks = skipped = 0
    # Require a discontinuity on both sides and quiet, continuous neighbours.
    edges = np.diff(x)
    spikes = np.flatnonzero((np.abs(edges[:-1])>.32) & (np.abs(edges[1:])>.32)
                            & (np.abs(edges[:-1]+edges[1:])<.04))+1
    for i in spikes:
        if i<6 or i+6>=len(x):
            continue
        if max(abs(edges[i-6:i-1]).max(),abs(edges[i+1:i+6]).max())<.035:
            x[i] = (x[i-1]+x[i+1])*.5
            clicks += 1
    borders = np.flatnonzero(np.diff(np.r_[False,np.abs(x)>=.999,False]))
    for a,b in borders.reshape(-1,2):
        if b-a<3:
            continue
        if a<3 or b+2>=len(x) or b-a>rate*.0012:
            skipped += 1
            continue
        sign = np.sign(x[a])
        left,right = sign*x[a-1], sign*x[b]
        rising,falling = left-sign*x[a-2],right-sign*x[b+1]
        if (min(left,right)<.88 or min(rising,falling)<=0 or
                max(rising,falling)>.12 or np.min(sign*x[a:b])<.999):
            skipped += 1
            continue
        # Hermite interpolation matches the slope either side of the plateau.
        width = b-a+1
        t = np.arange(1,width)/width
        curve = left+(right-left)*t*t*(3-2*t)+width*t*(1-t)*(rising*(1-t)+falling*t)
        if curve.max()>1.25 or curve.max()<=1:
            skipped += 1
            continue
        x[a:b] = sign*np.maximum(curve,sign*x[a:b])
        peaks += 1
    return dict(clicks=clicks,peaks=peaks,skipped=skipped)


def clean_clip(source, target, run):
    """Bounded working memory, no cuts within the performance."""
    import numpy as np
    import soundfile as sf
    decoded = target.with_suffix('.decoded.wav')
    raw = target.with_suffix('.raw.wav')
    fixed = target.with_suffix('.fixed.wav')
    stats = dict(clicks=0,peaks=0,skipped=0)
    try:
        run(rvc.FF+['-i',str(source),'-map','0:a:0','-map_metadata','-1','-bitexact',
                    '-ac','1','-c:a','pcm_f32le',str(raw)])
        with sf.SoundFile(str(raw)) as audio, sf.SoundFile(
                str(fixed),'w',audio.samplerate,1,subtype='FLOAT') as repaired:
            for block in audio.blocks(blocksize=5*audio.samplerate,dtype='float32'):
                counts = repair_samples(block,audio.samplerate)
                for name,value in counts.items():
                    stats[name] += value
                repaired.write(block)
        raw.unlink()
        # afftdn buffers 25 ms at the explicitly selected 40 kHz.
        chain = 'aresample=40000,apad=pad_len=1000,afftdn=nr=6:nf=-48:gs=4,atrim=start_sample=1000'
        run(rvc.FF+['-i',str(fixed),'-af',chain,'-c:a','pcm_f32le',str(decoded)])
        with sf.SoundFile(str(decoded)) as clip:
            peak = end = 0
            start = len(clip)
            for block in clip.blocks(blocksize=200000, dtype='float32'):
                peak = max(peak,float(np.max(np.abs(block))))
                frames = np.pad(block,(0,-len(block)%400)).reshape(-1,400)
                active = np.flatnonzero(np.mean(frames**2,axis=1)>1e-5)
                if len(active):
                    offset = clip.tell()-len(block)
                    start = min(start,offset+int(active[0])*400)
                    end = offset+(int(active[-1])+1)*400
            check(end>start and math.isfinite(peak),'未检测到有效人声，请检查录音')
            start, end = max(0,start-6000), min(len(clip),end+8000)
            clip.seek(start)
            gain = min(2.,.9/peak)
            with sf.SoundFile(str(target),'w',40000,1,subtype='PCM_24') as output:
                for block in clip.blocks(blocksize=200000,frames=end-start,dtype='float32'):
                    output.write(block*gain)
            return stats
    finally:
        raw.unlink(missing_ok=True)
        fixed.unlink(missing_ok=True)
        decoded.unlink(missing_ok=True)


def manifest(folder):
    rows=[]
    for wav in sorted((folder/'0_gt_wavs').glob('*.wav')):
        files = (wav, folder/'3_feature768'/(wav.stem+'.npy'),
                 folder/'2a_f0'/(wav.name+'.npy'),folder/'2b-f0nsf'/(wav.name+'.npy'))
        if all(valid_file(p) for p in files):
            rows.append('|'.join(p.as_posix() for p in files)+'|0')
    check(rows,'未提取到可训练的语音，请检查录音与特征提取日志')
    (folder/'filelist.txt').write_text('\n'.join(rows),encoding='utf8')

def training_reference(model, folder):
    """Prefer a continuous, unclipped segment with a clear pitch, then try the next candidate."""
    import soundfile as sf
    import numpy as np
    candidates = []
    for clip in (folder/'0_gt_wavs').glob('*.wav'):
        try:
            with sf.SoundFile(str(clip)) as stream:
                x = stream.read(stream.samplerate*20, dtype='float32', always_2d=True).mean(axis=1)
                frames = len(x)//(stream.samplerate//50)
                if frames < 50 or not np.isfinite(x).all() or (abs(x) >= .999).mean() > .001:
                    continue
                rms = np.sqrt(np.mean(x[:frames*(stream.samplerate//50)].reshape(frames,-1)**2,axis=1))
                floor, level = np.percentile(rms, [10,90])
                if level < .008:
                    continue
                busy = (rms > max(.008, level*.07)).mean()
                # A hard cut inside a syllable or a loud noise floor makes a poor preview.
                edges = rms[:3].mean() + rms[-3:].mean()
                quality = busy * min(frames, 250) / (1 + (edges + 3*floor)/level)
                candidates.append((quality,clip))
        except (OSError, RuntimeError):
            continue
    for _,clip in sorted(candidates, reverse=True)[:5]:
        try:
            rvc.attach_reference(str(model), clip, automatic=True)
            return True
        except rvc.HTTPException:
            continue
    return False


class Session(rvc.MediaSession):
    operation = 'RVC 训练'

    def on_log(self, line):
        if any(s in line.lower() for s in ('out of memory','cuda error','no space left','disk full')):
            self.cause = line[:300]
        match = re.search(r'(?:轮次|epoch)\s*[:：]?\s*(\d+)', line, re.I)
        if match and 38 <= self.progress['percent'] < 92:
            total = self.job['epochs']
            epoch = min(int(match[1]), total)
            percent = 38 + int(53 * epoch / total)
            self.progress = dict(percent=percent, msg=f'训练 RVC v2 · 第 {epoch} / {total} 轮')
            if '====>' in line and epoch % save_interval(self.job)==0 and self.proc:
                folder,_ = paths(self.job)
                step = checkpoints(folder)
                if step is not None:
                    save_recovery(folder,'训练检查点',epoch=epoch,step=step)

    def cancel(self):
        self.stopped = True
        proc = self.proc
        if proc and proc.poll() is None:
            if os.name=='nt':
                subprocess.run(['taskkill','/PID',str(proc.pid),'/T','/F'],capture_output=True,
                               creationflags=subprocess.CREATE_NO_WINDOW)
            else:
                proc.terminate()

    def process(self):
        folder,_ = paths(self.job)
        self.phase, self.cause = '检查录音与环境', ''
        if folder.exists():
            (folder/'diagnosis.json').unlink(missing_ok=True)
        try:
            return self.train()
        except rvc.MediaInterrupted:
            raise
        except Exception as exc:
            detail = self.cause or str(getattr(exc,'detail',exc))
            message = detail.lower()
            hint = '检查录音格式和目录权限，重试时会复用已完成的阶段。'
            if 'out of memory' in message or 'cuda error' in message:
                hint = '释放显存后重试。若仍失败，请降低批量重新建任务。'
            elif any(x in message for x in ('no space','disk full','空间不足','磁盘已满')):
                hint = '清理运行目录所在磁盘的可用空间后重试。'
            elif '索引' in self.phase:
                hint = '已保留训练权重，检查内存和磁盘空间后重试生成索引。'
            elif '训练 RVC' in self.phase:
                hint = '重试时检查成对的 G/D 权重，从最近完整检查点继续。'
            elif '提取' in self.phase:
                hint = '检查模型文件和显存后重试，将重新检查缺失的特征。'
            try:
                folder.mkdir(parents=True, exist_ok=True)
                rvc.save(folder/'diagnosis.json',dict(stage=self.phase,detail=detail[:350],hint=hint))
            except OSError:
                logging.warning('Could not persist training diagnosis')
            raise ValueError(self.phase+' · '+detail[:220]) from exc

    def train(self):
        job = self.job
        clips = validate(job)
        root, key = Path(job['root']), job['key']
        folder, model = paths(job)
        folder.mkdir(parents=True,exist_ok=True)
        model.parent.mkdir(parents=True,exist_ok=True)
        env = os.environ.copy()
        env.pop('PYTHONPATH',None)
        env.update(PATH=str(Path(job['python']).parent)+os.pathsep+env['PATH'],
                   RVC_CUDA_GRAPH='0',HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',
                   rmvpe_root=str(root/'assets/rmvpe'),CUDA_VISIBLE_DEVICES='0')
        def stage(i, pct, label, *args):
            self.phase, self.cause = label, ''
            self.progress=dict(percent=pct,msg=label)
            self.run([job['python'],'-I','-B','-u','-X','utf8',SCRIPTS[i],*map(str,args)],cwd=root,env=env)
        # Reuse the same experiment for queue retries. Keep the original data read-only.
        if clips or not features_available(folder):
            if clips:
                with tempfile.TemporaryDirectory(dir=folder) as scratch:
                    totals = dict(clicks=0,peaks=0,skipped=0,clips=len(clips))
                    _, project = dataset_source(job)
                    for i,p in enumerate(clips):
                        if self.stopped: raise rvc.MediaInterrupted()
                        self.phase = ('清洗录音' if job.get('clean') else '准备录音')+' · '+p.name
                        self.progress=dict(percent=1+int(3*i/len(clips)),msg=f'{self.phase} · {i+1}/{len(clips)}')
                        with audio_region(p, project[p.name] if project is not None else None) as source:
                            if job.get('clean'):
                                counts = clean_clip(source,Path(scratch)/(str(i)+'.wav'),self.run)
                                for name,value in counts.items():
                                    totals[name] += value
                            else:
                                shutil.copyfile(source,Path(scratch)/(str(i)+p.suffix.lower()))
                    if job.get('clean'):
                        rvc.save(folder/'cleaning.json',totals)
                    stage(0,5,'切分训练录音',scratch,40000,1,folder,'True',3.7)
                (folder/'split.done').touch()
                check(split_available(folder),'切分录音不完整，请检查素材长度和格式')
                save_recovery(folder,'录音切分完成')
            if missing_features(folder,True,repair=True):
                stage(1,16,'提取 RMVPE 音高','cuda',1,0,0,folder,'True')
                missing = missing_features(folder,True)
                check(not missing,'缺少音高 · '+'、'.join(missing[:3]))
                (folder/'pitch.done').touch()
                save_recovery(folder,'音高提取完成')
            if missing_features(folder,False,repair=True):
                stage(2,27,'提取 HuBERT 特征','cuda:0',1,0,0,folder,'v2','True')
                missing = missing_features(folder,False)
                check(not missing,'缺少特征 · '+'、'.join(missing[:3]))
                (folder/'features.done').touch()
            manifest(folder)
            cfg = rvc.load(root/BASE[0])
            count = len((folder/'filelist.txt').read_text(encoding='utf8').splitlines())
            cfg['train']['log_interval'] = max(1,count//job['batch'])
            rvc.save(folder/'config.json',cfg)
            save_recovery(folder,'训练特征就绪')
        if not intact(model):
            checkpoints(folder,recover=True)
            stage(3,38,'训练 RVC v2 · 共 '+str(job['epochs'])+' 轮','-e',key,'-sr','40k','-f0',1,
                  '-bs',job['batch'],'-g',0,'-te',job['epochs'],'-se',save_interval(job),
                  '-pg',BASE[1],'-pd',BASE[2],'-l',0,'-c',0,'-sw',int(bool(job.get('checkpoints'))),'-v','v2')
        check(intact(model),'训练未生成完整推理权重，请查看训练日志')
        checkpoints(folder,retain=1)
        save_recovery(folder,'权重已生成',epoch=job['epochs'])
        snapshots = archive_epochs(job) if job.get('checkpoints') else 0
        if not (folder/'index.done').exists() or not any(valid_file(p) for p in folder.glob('added_*.index')):
            stage(4,92,'生成检索索引',key,'v2',folder,2)
        index = next((p for p in folder.glob('added_*.index') if valid_file(p)),None)
        check(index,'索引未生成，已保留权重和训练数据')
        (folder/'index.done').touch()
        if self.stopped: raise rvc.MediaInterrupted()
        self.phase = '登记训练音色'
        rvc.register_voice(dict(model=str(model), name=job['name'], index=str(index),dataset=job.get('dataset')),epoch=job['epochs'])
        message = '音色与索引已加入音色库'
        if job.get('checkpoints') and job['epochs'] > 1:
            message += f'，保留 {snapshots} 个中间版本' if snapshots else '，未找到可用中间版本'
            if snapshots:
                try:
                    hint = training_metrics(key).get('hint')
                    if hint:
                        message += f"，按训练损失建议先听第 {hint['epoch']} 轮"
                except Exception:
                    logging.exception('Could not compare training metrics for %s',key)
        if job.get('reference'):
            self.progress = dict(percent=98, msg='选择参考录音')
            attached = False
            try:
                attached = training_reference(model, folder)
            except Exception:
                logging.exception('RVC reference selection failed for %s',key)
            message += '，已附参考录音' if attached else '，请手动添加参考录音'
        (folder/'published.txt').write_text(job['name'],encoding='utf8')
        return dict(state='done',msg=message)
