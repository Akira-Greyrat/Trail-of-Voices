"""Reviewable singer turns on a separated lead, with one conversion per assigned voice."""
import tempfile
import logging
from pathlib import Path

import numpy as np

import rvc
import seed_vc
import song_lyrics
import song_mix
from common import FF, SR, load, save
from rvc import check


def boundaries(levels, duration, lines):
    # 5 ms energy bins. Centre the handoff in a breath, not on the next syllable.
    check(len(levels)>0,'所选分轨为空')
    gate = max(.001, np.percentile(levels, 95)*.06)
    loud = np.flatnonzero(levels > gate)
    check(len(loud) >= 100, '主唱分轨没有足够的有效人声')
    cuts = [0.]
    if lines:
        for line in lines:
            t = line['start']
            if cuts[-1]+.5 <= t <= duration-.5:
                cuts.append(t)
    else:
        for i in np.flatnonzero(np.diff(loud) >= 55):
            t = (loud[i]+loud[i+1])/400
            if t-cuts[-1]>=1.25 and duration-t>=1.25:
                cuts.append(t)
    cuts.append(duration)
    out = []
    for start,end in zip(cuts,cuts[1:]):
        active = loud[(loud>=start*200)&(loud<end*200)]
        if not len(active):
            continue
        a,b = max(start,active[0]/200-.12),min(end,active[-1]/200+.15)
        while b-a>8:
            step = int((a+3)*200)
            stop = int((a+6)*200)
            split = (step+int(np.argmin(np.convolve(levels[step:stop],np.ones(20),'valid')))+10)/200
            out.append((a,split))
            a = split
        out.append((a,b))
    return [(round(float(a),3),round(float(b),3)) for a,b in out if b-a>=.1]


def cluster(vectors, requested):
    from scipy.cluster.hierarchy import cut_tree, linkage
    from scipy.spatial.distance import pdist, squareform
    n = len(vectors)
    check(n and requested <= n,'有效片段不足，请减少歌手人数或检查人声分轨')
    labels = np.zeros(n,dtype=int)
    if n>1 and requested!=1:
        distances = np.maximum(0,pdist(vectors,'cosine'))
        tree = linkage(distances,method='average')
        if requested:
            labels = cut_tree(tree,n_clusters=requested).ravel()
        else:
            # Require coherent groups with multiple examples before suggesting a duet.
            d = squareform(distances)
            best = .18
            for k in range(2,min(4,n//2)+1):
                choice = cut_tree(tree,n_clusters=k).ravel()
                counts = np.bincount(choice)
                if min(counts)<2:
                    continue
                avg = np.stack([d[:,choice==i].mean(axis=1) for i in range(k)],axis=1)
                a = avg[np.arange(n),choice]*counts[choice]/(counts[choice]-1)
                avg[np.arange(n),choice] = np.inf
                b = avg.min(axis=1)
                score = float(np.mean((b-a)/np.maximum(1e-6,np.maximum(a,b))))-.04*(k-2)
                if score>best and np.mean(b)>.42:
                    best, labels = score, choice
    names = list(dict.fromkeys(labels))
    centers = np.stack([vectors[labels==i].mean(axis=0) for i in names])
    scores = vectors @ (centers / np.maximum(1e-6,np.linalg.norm(centers,axis=1,keepdims=True))).T
    groups = []
    for label,row in zip(labels,scores):
        idx = names.index(label)
        weak = row[idx]<.48 or (len(row)>1 and row[idx]-np.delete(row,idx).max()<.12)
        groups.append((idx,bool(weak or (n>1 and np.sum(labels==label)==1))))
    return groups


def detect(key, req):
    import soundfile as sf
    import training_analysis as ta
    import analysis
    count = req.get('count',0)
    check(type(count) is int and 0<=count<=4,'请选择自动判断或 1 至 4 人')
    source,duration = song_lyrics.track(key,req.get('stem'))
    lines = load(source.parent/'lyrics.json',{}).get('lines',[])
    levels = song_mix.envelope(source)
    spans = boundaries(levels,duration,lines)
    check(len(spans)<=800,'片段过多，请分曲处理或合并过短的歌词')
    items, usable, vectors = [], [], []
    from common import MODELS
    check((MODELS/'campplus.onnx').is_file(),'请先配置分离提取的声纹模型')
    net = ta.speaker_model()
    with sf.SoundFile(source) as audio:
        check(audio.samplerate==SR,'请使用工程原始分轨')
        for a,b in spans:
            item = dict(start=a,end=b,group=-1,review=True)
            items.append(item)
            if b-a<.65:
                continue
            audio.seek(round(a*SR))
            samples = audio.read(round((b-a)*SR),dtype='float32',always_2d=True).mean(axis=1)
            if np.max(abs(samples))<.004:
                continue
            vec = analysis.embed(net,ta.features(samples*32768))
            if np.isfinite(vec).all() and np.linalg.norm(vec)>.9:
                usable.append(item)
                vectors.append(vec)
    for item,(group,weak) in zip(usable,cluster(np.asarray(vectors),count)):
        item.update(group=group,review=weak or item['end']-item['start']<1.5)
    backing = source.with_name('backing.wav')
    if source.stem != 'vocals' and rvc.valid_file(backing):
        harmony = song_mix.envelope(backing)
        for item, overlap in zip(items, overlap_hints(items, levels, harmony)):
            if overlap:
                item['overlap'] = True
    return dict(count=max(v['group'] for v in items)+1,segments=items,lyrics=bool(lines))


def overlap_hints(rows, lead, backing):
    """Suggest simultaneous activity only. Bleed and reverb can trigger this too."""
    n = min(len(lead), len(backing))
    if not n:
        return [False]*len(rows)
    both = ((lead[:n] > max(.002, np.percentile(lead, 95)*.09)) &
            (backing[:n] > max(.002, np.percentile(backing, 95)*.12)) &
            (backing[:n] > lead[:n]*.065))
    flags = []
    for row in rows:
        window = both[round(row['start']*200):round(row['end']*200)]
        flags.append(bool(np.count_nonzero(window) >= max(50, len(window)*.18)))
    return flags


def prepare(req):
    check(req.get('stem') in ('lead','vocals','dry'),'请选择人声分轨')
    source,duration = song_lyrics.track(req.get('song'),req.get('stem'))
    groups, segments = req.get('groups'),req.get('segments')
    check(isinstance(groups,list) and 1<=len(groups)<=4 and isinstance(segments,list)
          and 1<=len(segments)<=800,'请选择歌手和演唱片段')
    rows, needed = [], set()
    end = 0
    for row in segments:
        check(isinstance(row,dict),'分段无效')
        group = row.get('group')
        check(type(group) is int and -1<=group<len(groups),'请检查片段对应的歌手')
        start = song_mix.number(row,'start',end,duration,-1)
        end = song_mix.number(row,'end',start+.099,duration+.001,-1)
        rows.append(dict(group=group,start=start,end=end))
        if group>=0:
            needed.add(group)
        if 'chorus' in row:
            layer = row['chorus']
            check(isinstance(layer,dict) and layer.get('source') in ('lead','backing'), '请选择合唱声部')
            ids = layer.get('groups')
            check(isinstance(ids,list) and 1<=len(ids)<=3 and
                  all(type(i) is int and 0<=i<len(groups) and i!=group for i in ids)
                  and len(set(ids))==len(ids), '合唱歌手不能重复或与主唱相同')
            a = song_mix.number(layer,'start',start,end,start)
            b = song_mix.number(layer,'end',a+.099,end,end)
            check(b-a>=.0999, '合唱区间至少需要 0.1 秒')
            harmony = layer['source']=='backing'
            if harmony:
                check(source.stem in ('lead','dry') and rvc.valid_file(source.with_name('backing.wav')),
                      '独立和声需要主唱或干声以及同曲和声分轨')
            rows[-1]['chorus'] = dict(source=layer['source'],groups=ids,start=a,end=b,
                                      gain=song_mix.number(layer,'gain',-24,0))
            # 0..3 use the melody, 4..7 the independent harmony. Reuse each conversion.
            needed.update(i+4 if harmony else i for i in ids)
    jobs = {}
    for i in sorted(needed):
        g = groups[i%4]
        track = source if i<4 else source.with_name('backing.wav')
        check(isinstance(g,dict),'请指定目标音色')
        check(g.get('engine','rvc') in ('seed','rvc'),'换声引擎无效')
        if g.get('engine')=='seed':
            check(isinstance(g.get('reference'),str) and g['reference'],'请指定参考音色')
            spec = seed_vc.manual(dict(source=str(track),reference=g.get('reference'),pitch=g.get('pitch',0)))
        else:
            spec = rvc.prepare(dict(source=str(track),model=g.get('model'),pitch=g.get('pitch',0)))
        jobs[str(i)] = spec['request']
    check(jobs,'至少为一段选择换声音色')
    name = ' / '.join(dict.fromkeys(v['name'] for v in jobs.values()))
    job = dict(engine='singers',source=str(source),parts=jobs,segments=rows,name=name)
    label = '多人合唱换声' if any('chorus' in r for r in rows) else '多人分段换声'
    return dict(kind='rvc',text=source.name,label=label,model=name,request=job,**rvc.song_origin(str(source)))


def engine(part):
    return seed_vc if part.get('engine')=='seed' else rvc


def validate(job):
    for part in job['parts'].values():
        engine(part).validate(part)


def pitch_track(job, seconds):
    shifts = np.zeros(int(np.ceil(seconds*20))+2)
    pos = 0
    segments = job['segments']
    for i,row in enumerate(segments):
        end = round(10*(row['end']+segments[i+1]['start'])) if i+1<len(segments) else len(shifts)
        if row['group']>=0:
            shifts[pos:end] = job['parts'][str(row['group'])]['pitch']
        pos = end
    layers = [r['chorus'] for r in segments if r.get('chorus',{}).get('source')=='lead']
    if not layers:
        return shifts
    # A monophonic pitch tracker may follow any of the layered singers.
    targets = np.repeat(shifts[:,None], 1+max(len(c['groups']) for c in layers), axis=1)
    for layer in layers:
        a, b = round(layer['start']*20), round(layer['end']*20)
        for col, group in enumerate(layer['groups'], 1):
            targets[a:b,col] = job['parts'][str(group)]['pitch']
    return targets


def stitch(source, tracks, segments, target, guard, *, harmony=False):
    """Read only one block per voice. Retain the original in explicitly skipped turns."""
    import soundfile as sf
    from contextlib import ExitStack
    ref = song_mix.envelope(source)
    offsets = {i:song_mix.alignment(ref,song_mix.envelope(p)) or 0 for i,p in tracks.items()}
    info = sf.info(source)
    check(info.samplerate==SR, '请使用工程原始分轨')
    total = info.frames
    channel_count = info.channels if harmony else 1
    lane = 'backing' if harmony else 'lead'
    layers = [r['chorus'] for r in segments if r.get('chorus',{}).get('source')==lane]
    if harmony:
        segments = [dict(group=-1)]
    transitions = []
    last = segments[0]['group']
    for left,right in zip(segments,segments[1:]):
        if left['group']!=right['group']:
            transitions.append((round((left['end']+right['start'])*SR/2),right['group']))
    fade = round(.025*SR)
    with ExitStack() as stack:
        handles = {i:stack.enter_context(sf.SoundFile(path)) for i,path in tracks.items()}
        handles[-1] = stack.enter_context(sf.SoundFile(source))
        out = stack.enter_context(sf.SoundFile(target,'w',samplerate=SR,channels=channel_count,subtype='PCM_24'))
        def read(group, start, count):
            f = handles[group]
            at = start-round(offsets.get(group,0)*SR/1000)
            buf = np.zeros(count,dtype='float32')
            if at < len(f) and at+count>0:
                f.seek(max(0,at))
                pad = max(0,-at)
                arr = f.read(count-pad,dtype='float32',always_2d=True).mean(axis=1)
                buf[pad:pad+len(arr)] = arr
            return buf
        def write(start, pcm):
            # Apply the layer strictly inside the selected interval. Solo handoffs
            # still use breath midpoints, which can be outside the selected words.
            for layer in layers:
                first, stop = round(layer['start']*SR), round(layer['end']*SR)
                if first >= start+len(pcm):
                    break
                a, b = max(start,first), min(start+len(pcm),stop)
                if a>=b:
                    continue
                ids = layer['groups']
                extra = sum(read(i,a,b-a) for i in ids)
                gain = 10**(layer['gain']/20)
                at = np.arange(a,b)
                depth = np.minimum(1,np.minimum(at-first,stop-1-at)/fade)
                alpha = .5-.5*np.cos(np.pi*depth)
                original = pcm[a-start:b-start]
                if harmony:
                    # Replace backing only here. Retain its stereo image elsewhere.
                    target = (gain/len(ids)*extra)[:,None]
                    alpha = alpha[:,None]
                else:
                    # Normalized weights also bound the peak for correlated doubles.
                    target = (original+gain*extra)/(1+gain*len(ids))
                original += (target-original)*alpha
            out.write(pcm)

        pos = 0
        for stop,next_group in [*transitions,(total,None)]:
            edge = stop-fade if next_group is not None else stop
            while pos<edge:
                guard()
                count = min(SR*5,edge-pos)
                if harmony:
                    handles[-1].seek(pos)
                    pcm = handles[-1].read(count,dtype='float32',always_2d=True)
                else:
                    pcm = read(last,pos,count)
                write(pos,pcm)
                pos += count
            if next_group is not None:
                alpha = .5-.5*np.cos(np.linspace(0,np.pi,fade*2))
                write(pos,read(last,pos,fade*2)*(1-alpha)+read(next_group,pos,fade*2)*alpha)
                pos += 2*fade
                last = next_group
    return total/SR,offsets


class Session(rvc.MediaSession):
    child = None
    index = 0

    @property
    def progress(self):
        child = self.child
        if not child:
            return self.status
        state = child.progress
        n = len(self.job['parts'])
        return dict(percent=int((self.index+state['percent']/100)*95/n),
                    msg=f"歌手 {self.index+1}/{n} · {state['msg']}")

    @progress.setter
    def progress(self,value):
        self.status = value

    def __init__(self,task):
        super().__init__(task)
        self.task_id = task['id']

    def guard(self):
        if self.stopped:
            raise rvc.MediaInterrupted()

    def cancel(self):
        super().cancel()
        child = self.child
        if child:
            child.cancel()

    def process(self):
        job = self.job
        validate(job)
        rvc.OUTPUTS.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=rvc.OUTPUTS) as tmp:
            folder = Path(tmp)
            tracks, harmonies, voices = {}, {}, {}
            for self.index,(key,part) in enumerate(job['parts'].items()):
                dest = folder/key
                self.child = engine(part).Session(dict(request=part,attempt=self.key,id=self.task_id,preview_target=dest))
                self.guard()
                result = self.child.wait()
                self.child = None
                self.guard()
                check(result['state']=='done','歌手换声未完成')
                audio = folder/(key+'.wav')
                group = int(key)%4
                (harmonies if int(key)>=4 else tracks)[group] = audio
                self.run(FF+['-i',str(dest/'sample.wav'),'-ar',str(SR),'-ac','1','-c:a','pcm_f32le',str(audio)])
                voices[str(group)] = {k:part[k] for k in ('name','model','reference','pitch','indexRate',
                              'rms','protect','correction','guidance','diffusion') if k in part}
            final = folder/'published'
            final.mkdir()
            self.progress = dict(percent=96,msg='对齐分段并交叉淡化')
            duration,offsets = stitch(job['source'],tracks,job['segments'],final/'sample.wav',self.guard)
            linked = {}
            if harmonies:
                from tts import uid
                backing_id = uid()
                separate = folder/'harmony'
                separate.mkdir()
                source = Path(job['source']).with_name('backing.wav')
                seconds, delays = stitch(source,harmonies,job['segments'],separate/'sample.wav',
                                         self.guard,harmony=True)
                check(abs(seconds-duration)<=.05,'主唱与和声分轨时长不一致')
                regions = [dict(start=c['start'],end=c['end'],name=' + '.join(voices[str(i)]['name'] for i in c['groups']))
                           for row in job['segments'] if (c:=row.get('chorus')) and c['source']=='backing']
                save(separate/'info.json', dict(**rvc.song_origin(str(source)), id=backing_id,harmonyRegions=regions,
                     source=source.name, name='合唱 · '+' / '.join(voices[str(i)]['name'] for i in harmonies),
                     pitch=0,rate=SR,duration=round(seconds,3),offsets=delays,taskId=self.task_id+'-backing'))
                linked['ensembleTake'] = backing_id
            self.progress = dict(percent=98,msg='检查分段音高和异常人声')
            report = None
            try:
                from cover_quality import check_voice
                report,_,_ = check_voice(job['source'],final/'sample.wav',duration,pitch_track(job,duration),0,self.guard)
            except rvc.MediaInterrupted:
                raise
            except Exception:
                logging.exception('Failed to check singer turns')
            self.guard()
            save(final/'info.json',dict(**rvc.song_origin(job['source']),source=Path(job['source']).name,
                id=self.key,taskId=self.task_id,name=job['name'],pitch=0,rate=SR,duration=round(duration,3),
                singers=voices,segments=job['segments'],offsets=offsets,vocalCheck=report,**linked))
            if harmonies:
                separate.rename(rvc.OUTPUTS/backing_id)
            try:
                final.rename(rvc.OUTPUTS/self.key)
            except OSError:
                if harmonies:
                    (rvc.OUTPUTS/backing_id).rename(separate)
                raise
        chorus = any('chorus' in r for r in job['segments'])
        return dict(state='done',msg='多人合唱换声完成' if chorus else '多人分段换声完成')
