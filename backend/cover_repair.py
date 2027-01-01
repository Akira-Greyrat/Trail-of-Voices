"""Create a separate lead from locally re-converted vocal regions."""
from pathlib import Path
import tempfile

import rvc
import seed_vc
import song_mix
import song_lyrics
import cover_projects
from common import SR, load, save
from rvc import check


def ranges(report, duration, offset):
    check(isinstance(report,dict),'请先完成人声检测')
    flags = report.get('flags',[])
    stability = report.get('stability') or {}
    check(isinstance(stability,dict),'音色检测结果无效')
    drift = stability.get('regions',[])
    check(isinstance(flags,list) and isinstance(drift,list) and len(flags)+len(drift)<=2000,
          '异常区间无效')
    intervals = []
    for row in flags+drift:
        check(isinstance(row,dict),'异常区间无效')
        start = song_mix.number(row,'start',0,duration+2,None)
        end = song_mix.number(row,'end',0,duration+2,None)
        check(end>start,'异常区间无效')
        a = max(0,offset/1000,start-.16)
        b = min(duration,duration+offset/1000,end+.16)
        if b-a>=.1:
            intervals.append((round(a,3),round(b,3),str(row.get('reason','人声异常'))[:60]))
    joined = []
    for a,b,reason in sorted(intervals):
        if joined and a<=joined[-1]['end']+.12:
            prev = joined[-1]
            prev['end'] = max(b,prev['end'])
            if reason not in prev['reasons']:
                prev['reasons'].append(reason)
        else:
            joined.append(dict(start=a,end=b,reasons=[reason]))
    return joined


def prepare(key, take, draft, report, run):
    _, frames, source, meta = song_mix.sources(dict(song=key,take=take))
    check(meta.get('songKey')==key and source and meta.get('stem')==source.stem,
          '请选择同一工程中的完整主唱和原始人声分轨')
    check(not meta.get('singers') and not meta.get('patch'),'分段换声版本请在分段编辑中手动调整')
    draft = cover_projects.validate_draft(key,draft,frames/SR)
    check(not draft['muted']['voice'],'请先取消主唱静音')
    if draft['muted']['backing']:
        draft['backingTake'] = ''
    offset = draft['levels']['offset']
    _,duration = song_lyrics.track(key,source.stem)
    spans = ranges(report,min(duration,frames/SR),offset)
    check(spans,'未发现可修复的异常片段')
    engine = meta.get('engine','rvc')
    params = dict(source=str(source),pitch=meta.get('pitch',0))
    if engine=='seed':
        params.update(reference=meta.get('reference'),diffusion=min(50,meta.get('diffusion',25)+8),
                      guidance=meta.get('guidance',.7))
        voice = seed_vc.prepare(params)
    else:
        check(engine=='rvc','此版本不支持自动修复')
        params.update(model=meta.get('model'),protect=meta.get('protect',.33),
                      indexRate=meta.get('indexRate',.6),rms=meta.get('rms',.25))
        if rvc.environment()[0]['engine']=='nvidia':
            params['correction'] = max(meta.get('correction',0),35)
        voice = rvc.prepare(params)
        params['indexRate'] = voice['request']['indexRate']
    project = cover_projects.catalog()['items'].get(key,{})
    title = load(source.parent/'info.json').get('source',source.name)
    repair = dict(take=take,regions=spans,offset=offset,
                  before=len(report.get('flags',[]))+len((report.get('stability') or {}).get('regions',[])))
    job = dict(run=run,song=key,split=None,engine=engine,params=params,repair=repair,
               mixDraft=draft,revision=project.get('revision',''),dest='',format=draft['format'],
               steps=dict(master=True,timing=True,mix=True),plan=['voice','align','mix','master'])
    return dict(kind='cover_run',label='异常片段修复',text=Path(title).name,
                model=voice['model'],songKey=key,runId=run,request=job)


def settings(params, engine, reasons):
    """Preserve key and expression. Change only controls related to the local warning."""
    out = dict(params)
    if engine=='rvc':
        if '音色漂移' in reasons and out['indexRate']:
            out['indexRate'] = min(1,out['indexRate']+.2)
        if '电音' in reasons or '破音' in reasons or '谐波' in reasons:
            out['protect'] = min(out['protect'],max(.1,out['protect']-.12))
            if '音色漂移' not in reasons:
                out['indexRate'] = max(0,out['indexRate']-.12)
        if '音高' in reasons and 'correction' in out:
            out['correction'] = max(55,out['correction'])
    return out


def render(session):
    import soundfile as sf
    import numpy as np
    job = session.job
    repair = job['repair']
    base = rvc.result_dir(repair['take'])
    meta = load(base/'info.json')
    source = Path(job['params']['source'])
    check(meta.get('songKey')==job['song'] and meta.get('stem')==source.stem,'原主唱与分轨不匹配')
    groups = {}
    rendered = []
    for span in repair['regions']:
        params = settings(job['params'],job['engine'],' '.join(span['reasons']))
        controls = {k:params[k] for k in ('pitch','indexRate','rms','protect','correction',
                                          'guidance','diffusion') if k in params}
        rendered.append(dict(span,controls=controls))
        groups.setdefault(tuple(params.items()),[]).append(span)
    with tempfile.TemporaryDirectory(dir=rvc.OUTPUTS) as tmp:
        root = Path(tmp)
        final = root/'result'
        final.mkdir()
        merged = final/'sample.wav'
        # Use a canonical WAV header so libsndfile can update only the selected samples.
        with sf.SoundFile(base/'sample.wav') as src, sf.SoundFile(
                merged,'w',src.samplerate,src.channels,subtype=src.subtype) as out:
            for block in src.blocks(blocksize=src.samplerate*10,dtype='float64'):
                session.guard()
                out.write(block)
        sr = sf.info(merged).samplerate
        count = len(groups)
        for i,(controls,items) in enumerate(groups.items()):
            session.repair_group = (i,count)
            pack = root/f'input{i}.wav'
            converted = root/f'output{i}'
            cuts = []
            # One model load per parameter set. Context and gaps are never inserted
            # into the output. All slice boundaries are computed in samples.
            with sf.SoundFile(source) as original, sf.SoundFile(pack,'w',SR,1,subtype='PCM_24') as audio:
                check(original.samplerate==SR,'原始分轨采样率异常')
                for span in items:
                    session.guard()
                    first = max(0,round((span['start']-1.2)*SR))
                    stop = min(len(original),round((span['end']+1.2)*SR))
                    original.seek(first)
                    samples = original.read(stop-first,dtype='float32',always_2d=True).mean(axis=1)
                    cuts.append((span,first/SR,audio.tell()/SR,len(samples)/SR))
                    audio.write(samples)
                    audio.write(np.zeros(SR//2,dtype='float32'))
            spec = session.converter.prepare(dict(controls,source=str(pack)))
            session.execute(session.converter,spec['request'],preview_target=converted)
            with sf.SoundFile(converted/'sample.wav') as voice, sf.SoundFile(pack) as original:
                for span,context,at,seconds in cuts:
                    session.guard()
                    paths = [root/'original.wav',root/'changed.wav']
                    for read,path in zip((original,voice),paths):
                        rate = read.samplerate
                        read.seek(round(at*rate))
                        data = read.read(round(seconds*rate),dtype='float32')
                        check(len(data)>=.1*rate,'重新换声片段过短')
                        sf.write(path,data,rate,subtype='FLOAT')
                    patch = dict(span,offset=repair['offset'])
                    rvc.splice(merged,paths[1],merged,patch,context,paths[0])
        session.guard()
        patch = dict(song=job['song'],stem=source.stem,take=repair['take'],offset=repair['offset'],
                     start=repair['regions'][0]['start'],end=repair['regions'][0]['end'])
        meta.update(id=session.key,taskId=session.task['id'],name=meta['name']+' · 修复版',
                    patch=patch,repair=dict(repair,regions=rendered),rate=sr)
        save(final/'info.json',meta)
        final.rename(rvc.OUTPUTS/session.key)
