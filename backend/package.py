import csv, hashlib, json, os, wave
from datetime import datetime
from collections import defaultdict
import numpy as np
from scipy.signal import butter,sosfiltfilt
from dialogue import language
from common import SR,ROOT,Path,wav,safe,save,load

def render(x):
    x=sosfiltfilt(butter(2,55,'highpass',fs=SR,output='sos'),x.astype(float))
    fade=np.linspace(0,1,441)
    x[:441]*=fade
    x[-441:]*=fade[::-1]
    rms=np.sqrt((x[:len(x)//441*441].reshape(-1,441)**2).mean(1))
    active=rms[rms>rms.max()*.05]
    if not len(active) or max(abs(x))<1e-5: return None
    gain=min(.8/np.max(abs(x)),10**(-22/20)/np.sqrt((active**2).mean()),6.31)
    return np.round(np.pad(x*gain,(2646,3528))*32767).astype('<i2')

def clip_key(r,cfg):
    return f"{r['id']:04d}_{round((r['start']+cfg['start'])*100):07d}"

def clip_role(r):
    return '多人重叠' if r['overlap'] else r['role'] or '未标角色'

def write_clip(path,audio):
    wav(path,audio)
    with wave.open(str(path)) as fp:
        if fp.getparams()[:4]!=(1,2,SR,len(audio)) or np.abs(audio).max()>=32767:
            raise ValueError('音频格式或峰值异常 '+path.name)

def export_clip(job,cfg,r):
    if r['group']=='不导出':raise ValueError('请先将该句改为待复核或训练候选并保存')
    source=np.load(job/'vox.npy',mmap_mode='r')
    audio=render(source[round(r['start']*SR):round(r['end']*SR)])
    if audio is None:raise ValueError('该片段为静音，请检查切点')
    folder=job/'导出'/'单句'
    folder.mkdir(parents=True,exist_ok=True)
    tag=datetime.now().strftime('%Y%m%d_%H%M%S_%f')
    name=f"{clip_key(r,cfg)}_{safe(clip_role(r))}_{tag}.wav"
    path=folder/name
    tmp=path.with_suffix('.part')
    try:
        write_clip(tmp,audio)
        tmp.rename(path)
    finally:
        tmp.unlink(missing_ok=True)
    files=load(job/'singles.json',{})
    files[str(r['id'])]=name
    save(job/'singles.json',files)
    return path

def clip_paths(job):
    # Resolve paths from the application's own export records, never from the client.
    files={}
    batch=(load(job/'export.json') or {}).get('folder')
    if batch:
        folder=Path(batch).resolve()
        try:
            with (folder/'全部片段.csv').open(encoding='utf-8-sig',newline='') as fp:
                for rec in csv.DictReader(fp):
                    p=(folder/rec['路径']).resolve()
                    if p.is_relative_to(folder) and p.suffix.lower()=='.wav':
                        files[str(int(rec['编号'].split('_')[0]))]=p
        except (OSError,ValueError,KeyError,TypeError,csv.Error):
            pass
    folder=job/'导出'/'单句'
    for key,name in load(job/'singles.json',{}).items():
        if Path(name).name==name and name.endswith('.wav') and (folder/name).is_file():
            files[key]=folder/name
    return files

def export(job,cfg,rows,progress):
    folder=Path(cfg.get('out') or job/'导出')
    folder.mkdir(parents=True,exist_ok=True)
    tag=datetime.now().strftime('%Y%m%d_%H%M%S_%f')
    out=folder/(safe(cfg['name'])+'_'+tag)
    tmp=folder/('.partial_'+tag)
    tmp.mkdir()
    source=np.load(job/'vox.npy',mmap_mode='r')
    seen=set()
    records=[]
    seconds=defaultdict(float)
    skipped=[]
    lines=[]
    training=[]
    for i,r in enumerate(sorted(rows,key=lambda r:(r['group']!='训练候选',r['start']))):
        progress(5+90*i/len(rows),f'渲染与校验 {i+1} / {len(rows)}')
        key=clip_key(r,cfg)
        if r['group']=='不导出': skipped.append(key+' 已排除'); continue
        audio=render(source[round(r['start']*SR):round(r['end']*SR)])
        if audio is None: skipped.append(key+' 静音'); continue
        digest=hashlib.sha256(audio.tobytes()).hexdigest()
        if digest in seen: skipped.append(key+' 重复'); continue
        seen.add(digest)
        role=clip_role(r)
        rel=Path(r['group'])/safe(role)/(key+'.wav')
        path=tmp/rel
        path.parent.mkdir(exist_ok=True,parents=True)
        write_clip(path,audio)
        code=language(r,cfg)
        train=r['group']=='训练候选'
        if train:
            training.append(dict(audio=rel.as_posix(),speaker=role,language=code,text=r['text']))
            lines.append(f"{out/rel}|{role}|{code.upper()}|{r['text']}\n")
            seconds[role]+=len(audio)/SR
        votes=r.get('votes',[])
        records.append(dict(编号=key,分组=r['group'],角色=role,语言=code,语言置信度=r.get('languageConfidence'),原文=r['text'],字幕=r['sub'],
            原片开始=round(cfg['start']+r['start'],2),原片结束=round(cfg['start']+r['end'],2),
            时长=round(len(audio)/SR,3),有效语音=r['speech'],边界dB=str(r['edges']),
            声纹首选=' / '.join(v['role'] for v in votes),分差=' / '.join(str(v['gap']) for v in votes),
            提示='，'.join(r['why']),备注=r['note'],路径=rel.as_posix(),原始识别=(r.get('asr') or [''])[0]))
    if not records: raise ValueError('没有可导出的人声，请检查切点和排除状态')
    for group in ('全部片段','训练候选','待复核'):
        with (tmp/(group+'.csv')).open('w',encoding='utf-8-sig',newline='') as fp:
            writer=csv.DictWriter(fp,fieldnames=list(records[0]))
            writer.writeheader()
            for rec in records:
                if group=='全部片段' or rec['分组']==group:
                    writer.writerow({k:("'"+v if isinstance(v,str) and v.startswith(('=','+','-','@')) else v) for k,v in rec.items()})
    (tmp/'训练候选.list').write_text(''.join(lines),encoding='utf-8')
    (tmp/'训练候选.jsonl').write_text(''.join(json.dumps(t,ensure_ascii=False)+'\n' for t in training),encoding='utf-8')
    info=[cfg['name'],cfg['source'],f'共 {len(records)} 段，人工确认 {len(training)} 段，待复核 {len(records)-len(training)} 段。',
          '训练清单只含人工确认、角色与原文齐全且无重叠的单人片段。语言 und 表示未标注。音频为 44.1 kHz 单声道 16 位 PCM。']
    info.extend(f'{r}  {s:.2f} 秒' for r,s in seconds.items())
    (tmp/'说明.txt').write_text('\n'.join(info+skipped),encoding='utf-8')
    payload=json.dumps(records,ensure_ascii=False).replace('<',r'\u003c')
    template=(ROOT/'backend/listen.html').read_text('utf-8')
    (tmp/'试听与筛选.html').write_text(template.replace('/*DATA*/',payload),encoding='utf-8')
    tmp.rename(out)
    return out