import re, subprocess
import numpy as np
from scipy.ndimage import uniform_filter1d
from common import MODELS, FF, Path, classify, save

def read_subs(path,style='',offset=0):
    raw = path.read_bytes()
    for enc in ('utf-8-sig','utf-16' if raw[:2] in (b'\xff\xfe',b'\xfe\xff') else 'gb18030','cp932'):
        try:
            text = raw.decode(enc)
            break
        except UnicodeError: pass
    else: raise ValueError('请将字幕转存为 UTF-8')
    def seconds(s):
        h,m,s=s.strip().replace(',','.').split(':')
        return int(h)*3600+int(m)*60+float(s)+offset
    result=[]
    if path.suffix.lower()=='.srt':
        chunks=re.split(r'\n\s*\n',text.replace('\r','').strip())
        for block in chunks:
            match=re.search(r'([\d:,\.]+)\s*-->\s*([\d:,\.]+)[^\n]*\n(.+)',block,re.S)
            if match: result.append(match.groups())
    else:
        for line in text.splitlines():
            if not line.startswith('Dialogue:'): continue
            fields=line.split(',',9)
            if len(fields)!=10 or (style and fields[3].strip()!=style): continue
            if re.search(r'\\p[1-9]|m 0 0 l ',fields[9]): continue
            result.append((fields[1],fields[2],fields[9]))
    clean=[]
    for s,t,content in result:
        val=re.sub(r'\{.*?\}|<[^>]*>','',content).replace('\\N',' ').replace('\\n',' ')
        val=' '.join(val.split())
        if val and seconds(t)>seconds(s): clean.append((seconds(s),seconds(t),val))
    return sorted(set(clean))

def session(file):
    import onnxruntime as ort
    options=ort.SessionOptions()
    options.intra_op_num_threads=3
    options.inter_op_num_threads=1
    return ort.InferenceSession(str(MODELS/file),options,providers=['CPUExecutionProvider'])

def vad(x):
    net=session('silero.onnx')
    frames=np.pad(x,(0,-len(x)%512)).reshape(-1,512)
    prior=np.zeros((len(frames),64),np.float32)
    prior[1:]=frames[:-1,-64:]
    feat=np.column_stack((prior,frames))
    h=c=np.zeros((1,1,128),np.float32)
    result=[]
    for i in range(0,len(feat),8192):
        y,h,c=net.run(None,dict(input=feat[i:i+8192],h=h,c=c))
        result.append(y.flatten())
    return np.concatenate(result)

def spoken(prob):
    ids=np.flatnonzero(prob>.45)
    for seq in np.split(ids,np.flatnonzero(np.diff(ids)>12)+1):
        if len(seq)<6: continue
        start=seq[0]
        for i in seq:
            if i-start>=375:
                yield start*.032,i*.032,''
                start=i
        if seq[-1]+1-start>=5: yield start*.032,(seq[-1]+1)*.032,''

def cuts(cfg,e,v):
    if cfg['sub']:
        src=read_subs(Path(cfg['sub']),cfg['style'],cfg['offset']-cfg['start'])
    else: src=list(spoken(v))
    n=len(e)
    src=[(max(0,round(s*100)),min(n,round(t*100)),text) for s,t,text in src
         if min(n,round(t*100))-max(0,round(s*100))>=10]
    if not src: raise ValueError('没有可用台词，请检查时间范围、字幕样式或改用无字幕检测')
    def minimum(a,b,target):
        ix=np.arange(max(0,a),min(n,b+1))
        return int(ix[np.argmin(e[ix].clip(-76)+10*((ix-target)/max(1,(b-a)/2))**2)]) if len(ix) else target
    def edge(a,b,left):
        if 0<=b-a<=70:
            mid=(a+b)//2
            return minimum(max(a-8,mid-28),min(b+8,mid+28),mid)
        return minimum(b-35,b+8,b-10) if left else minimum(a-8,a+35,a+10)
    rows=[]
    for i,(a,b,text) in enumerate(src):
        prev=src[i-1][1] if i else -100
        nex=src[i+1][0] if i+1<len(src) else n+100
        l,r=edge(prev,a,True),edge(b,nex,False)
        if r-l<23: l,r=a,b
        act=np.flatnonzero(e[l:r]>max(-61,np.percentile(e[l:r],90)-33))
        if len(act):
            l,r=max(l,l+int(act[0])-13),min(r,l+int(act[-1])+15)
        overlap=any(min(y,b)-max(x,a)>7 for j,(x,y,_) in enumerate(src) if i!=j)
        rows.append(dict(id=i+1,start=l/100,end=r/100,sub=text,text=text if cfg['japanese'] else '',
                         overlap=overlap,decision='review',role='',note='',reference=False))
    return rows

def fbank(audio):
    import torch, torchaudio
    x=torch.from_numpy(audio)
    return torch.cat([torchaudio.compliance.kaldi.fbank(x[i:i+480240][None]*32768,
                      num_mel_bins=80,sample_frequency=16000,dither=0)
                      for i in range(0,len(x)-399,480000)]).numpy()

def unit(a):
    return a/max(float(np.linalg.norm(a)),1e-8)

def embed(model,x):
    if len(x)<40: x=np.pad(x,((0,40-len(x)),(0,0)))
    return unit(model.run(None,{model.get_inputs()[0].name:(x-x.mean(0))[None]})[0].flatten())

def get_refs(folder,progress):
    if not folder: return []
    items=[]
    for d in sorted(Path(folder).iterdir()):
        if not d.is_dir(): continue
        for file in sorted(d.iterdir()):
            if file.suffix.lower() in {'.wav','.flac','.mp3','.m4a','.ogg'}: items.append(file)
    if not items: raise ValueError('参考库内应有「角色名」子文件夹，里面放单人语音文件')
    refs=[]
    for i,p in enumerate(items):
        progress(51+6*i/len(items),f'读取参考音频 {i+1} / {len(items)}')
        data=subprocess.check_output(FF+['-i',str(p),'-t','30','-ac','1','-ar','16000','-f','f32le','-'])
        audio=np.frombuffer(data,dtype='<f4').copy()
        if len(audio)>=8000 and np.max(abs(audio))>.001: refs.append((p.parent.name,fbank(audio)))
    if not refs: raise ValueError('没有有效参考音频，请检查时长和音量')
    return refs

def compare(rows,f,refs,progress,job):
    for r in rows: r['votes']=[]
    for m,name in enumerate(['eres2net.onnx','campplus.onnx']):
        model=session(name)
        grouped={}
        for role,feat in refs: grouped.setdefault(role,[]).append((None,embed(model,feat)))
        vectors=[]
        for i,r in enumerate(rows):
            if i%5==0: progress(57+12*(m+i/len(rows)),f'{["ERes2Net","CAM++"][m]} 声纹比对  {i+1} / {len(rows)}')
            a,b=round(r['start']*100),round(r['end']*100)
            feat=f[a:b]
            z=embed(model,feat)
            vectors.append((z,embed(model,feat[:125]),embed(model,feat[-125:])))
            if r['reference'] and r['role'] and not r['overlap'] and not r['collision'] and r['decision']!='skip':
                grouped.setdefault(r['role'],[]).append((r['id'],z))
        np.save(job/f'z{m}.npy',np.stack([z[0] for z in vectors]))
        for r,(z,head,tail) in zip(rows,vectors):
            pool={k:[v for idx,v in values if idx!=r['id']] for k,values in grouped.items()}
            names=[k for k,values in pool.items() if values]
            if not names: continue
            anchors=np.stack([unit(np.mean(pool[k],0)) for k in names])
            scores=anchors@z
            idx=int(scores.argmax())
            gap=float(scores[idx]-np.partition(scores,-2)[-2]) if len(names)>1 else 0.
            r['votes'].append(dict(role=names[idx],score=round(float(scores[idx]),4),gap=round(gap,4),
                               ends=[names[int((anchors@v).argmax())] for v in (head,tail)]))
    for r in rows:
        v=r['votes']
        if not r.get('manual'):
            agreed = (len(v)==2 and v[0]['role']==v[1]['role']
                      and min(a['gap'] for a in v)>=.10 and sum(a['score'] for a in v)>=1.18
                      and all(any(a['ends'][i]==v[0]['role'] for a in v) for i in (0,1)))
            r['role']=v[0]['role'] if agreed and not r['overlap'] and not r['collision'] else ''

def analyze(job,cfg,rows,progress,checkpoint=None):
    import torch, torchaudio
    torch.set_num_threads(4)
    if rows is None:
        progress(43,'转为 16 kHz 分析音轨')
        x=torchaudio.functional.resample(torch.from_numpy(np.load(job/'vox.npy')),44100,16000).numpy()
        progress(45,'Silero VAD · 检测说话区间')
        v=vad(x)
        e=10*np.log10(uniform_filter1d((x[:len(x)//160*160].reshape(-1,160)**2).mean(1).astype(float),5).clip(1e-12))
        rows=cuts(cfg,e,v)
        progress(48,'生成 80 维声纹特征')
        f=fbank(x)
        for name,array in [('x',x),('e',e),('vad',v),('f',f)]: np.save(job/f'{name}.npy',array)
        save(job/'cuts.json',rows)
        if checkpoint:
            checkpoint.commit('cuts', ['cuts.json','f.npy','x.npy','vad.npy','e.npy'])
    else:
        x,e,v,f=[np.load(job/f'{name}.npy',mmap_mode='r') for name in ('x','e','vad','f')]
    for r in rows:
        a,b=round(r['start']*100),round(r['end']*100)
        r['edges']=[round(float(e[min(len(e)-1,t)]),1) for t in (a,b)]
        r['speech']=round(float(np.sum(v[round(a/3.2):round(b/3.2)]>.45))*.032,2)
        r['stale']=False
    classify(rows)
    compare(rows,f,get_refs(cfg['refs'],progress),progress,job)
    return rows,x