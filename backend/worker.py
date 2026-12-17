import gc, hashlib, os, random, subprocess, sys, traceback, wave, time
import numpy as np
from common import ASR, SR, FF, save, load, wav, classify, Path

job=Path(sys.argv[1])
cfg=load(job/'request.json')
action=sys.argv[2]
last=0
def progress(p,msg,state='running',**extra):
    global last
    if time.time()-last<.15 and state=='running' and int(p)==int(load(job/'status.json',{}).get('percent',-1)): return
    last=time.time()
    print(p,msg,flush=True)
    save(job/'status.json',dict(percent=int(p),msg=msg,state=state,action=action,**extra))

def device():
    import torch
    if cfg['device']=='cuda' and not torch.cuda.is_available(): raise ValueError('CUDA 不可用，请选择 CPU')
    return 'cuda' if cfg['device']!='cpu' and torch.cuda.is_available() else 'cpu'

def separate(audio):
    import torch
    from demucs.htdemucs import HTDemucs
    from demucs.apply import apply_model
    dev=device()
    from environment import MODEL, SEPARATORS, valid
    key=cfg.get('separator','ht')
    label=SEPARATORS[key]
    path=Path(os.environ.get('VOICE_'+key.upper(),MODEL[key][0]))
    progress(8,'校验 '+label+' · '+dev.upper())
    if not valid(path,MODEL[key][2]):raise ValueError(label+' 权重校验失败')
    if key=='bandit':
        import cinematic
        return cinematic.separate(audio,path,job,dev,cfg.get('shifts',1),progress)
    # htdemucs_ft uses only 04573f0d for vocals (fourth column of the bag).
    data=torch.load(path,map_location='cpu',weights_only=False)
    model=HTDemucs(*data['args'],**data['kwargs'])
    model.load_state_dict(data['state'])
    model.to(dev).eval()
    random.seed(428)
    x=torch.from_numpy(audio.T)
    ref=x.mean(0)
    mean,std=ref.mean(),ref.std().clamp_min(1e-6)
    count=0
    shifts=cfg.get('shifts',1)
    total=(int(len(ref)/(.70*float(model.segment)*SR))+1)*shifts
    def chunk(*args):
        nonlocal count
        count+=1
        progress(10+30*min(count/total,1),f'{label} · {dev.upper()} · 分离第 {count} 块，共约 {total} 块')
    model.register_forward_pre_hook(chunk)
    with torch.inference_mode():
        out=apply_model(model,((x-mean)/std)[None],device=dev,shifts=shifts,overlap=.3)
        return (out[0,model.sources.index('vocals')].mean(0)*std+mean).cpu().numpy()

def extract():
    progress(2,'FFmpeg · 解码所选音轨')
    args=FF+['-ss',str(cfg['start']),'-i',cfg['source'],'-map',f"0:a:{cfg['track']}"]
    if cfg['length']: args+=['-t',str(cfg['length'])]
    subprocess.run(args+['-ac','2','-ar','44100','-c:a','pcm_s16le',str(job/'mix.wav')],check=True)
    with wave.open(str(job/'mix.wav')) as fp:
        x=np.frombuffer(fp.readframes(fp.getnframes()),'<i2').reshape(-1,2).astype(np.float32)/32768
    if len(x)<SR*.3: raise ValueError('选定区间不足 0.3 秒，请检查起点或音轨')
    if np.max(np.abs(x))<1e-5: raise ValueError('选定音轨为静音，请切换音轨或区间')
    vox=x.mean(1) if cfg['clean'] else separate(x)
    if not np.isfinite(vox).all(): raise ValueError('分离结果异常，请更换音轨或设备')
    np.save(job/'vox.npy',vox)
    wav(job/'vox.wav',np.round(vox.clip(-.999,.999)*32767))
    save(job/'media.json',dict(duration=len(vox)/SR))

def transcribe(rows,x):
    targets=[r for r in rows if not r.get('edited') and not r.get('asr') and not r['overlap']
             and .94<=r['end']-r['start']<29.7 and r['speech']>=cfg.get('speech',.35) and max(r['edges'])<=-25]
    if not targets: return
    import torch,whisper
    progress(82,'载入 Whisper small · 日语')
    if not ASR.exists() or hashlib.sha256(ASR.read_bytes()).hexdigest()!=whisper._MODELS['small'].split('/')[-2]:
        raise ValueError('请检查 Whisper small 权重')
    dev=device()
    model=whisper.load_model(str(ASR),device=dev)
    opts=whisper.DecodingOptions(language='ja',without_timestamps=True,temperature=0,fp16=dev=='cuda',sample_len=100)
    batchsize=cfg.get('batch',6) if dev=='cuda' else min(2,cfg.get('batch',6))
    with torch.inference_mode():
        for i in range(0,len(targets),batchsize):
            batch=targets[i:i+batchsize]
            progress(83+16*i/len(targets),f'Whisper · 日文转写 {i+1} / {len(targets)}')
            audio=np.stack([whisper.pad_or_trim(np.pad(x[round(r['start']*16000):round(r['end']*16000)],2400)) for r in batch])
            mel=whisper.log_mel_spectrogram(torch.from_numpy(audio).to(dev))
            results=model.decode(mel.half() if dev=='cuda' else mel,opts)
            for r,t in zip(batch,results):
                r['asr']=[t.text.strip(),round(t.avg_logprob,4),round(t.no_speech_prob,4)]
                r['text']=r['asr'][0]

def main():
    if action=='export':
        from package import export
        out=export(job,cfg,classify(load(job/'rows.json')),progress)
        save(job/'export.json',{'folder':str(out)})
        progress(100,'已导出到 '+out.name,'done')
        return
    if action=='process':
        extract()
        if cfg['mode']=='track':
            progress(100,'人声音轨已生成','done')
            return
        gc.collect()
        if 'torch' in sys.modules: sys.modules['torch'].cuda.empty_cache()
    from analysis import analyze
    rows,x=analyze(job,cfg,load(job/'rows.json') if action=='match' else None,progress)
    if cfg['asr'] and not cfg['japanese']: transcribe(rows,x)
    save(job/'rows.json',classify(rows))
    progress(100,f'已分析 {len(rows)} 句','done')

if __name__=='__main__':
    try: main()
    except Exception as exc:
        traceback.print_exc()
        progress(0,str(exc)[:500] or '请查看任务日志','error')
        sys.exit(1)