import gc, hashlib, os, random, subprocess, sys, traceback, wave, time
import numpy as np
import dialogue
from checkpoints import Checkpoints
from common import ASR, SR, FF, save, load, wav, classify, Path, asr_block

job=Path(sys.argv[1])
cfg=load(job/'request.json')
action=sys.argv[2]
last=0
checkpoint=None

def progress(p,msg,state='running',**extra):
    global last
    if time.time()-last<.15 and state=='running' and int(p)==int(load(job/'status.json',{}).get('percent',-1)): return
    last=time.time()
    print(p,msg,flush=True)
    if os.getenv('VOICE_ATTEMPT'):
        extra['attempt']=os.environ['VOICE_ATTEMPT']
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

def decode_track():
    progress(2,'FFmpeg · 解码所选音轨')
    args=FF+['-ss',str(cfg['start']),'-i',cfg['source'],'-map',f"0:a:{cfg['track']}"]
    if cfg['length']: args+=['-t',str(cfg['length'])]
    # The queue can restart an interrupted decode. Publish only a complete WAV.
    temp=job/'mix.decoding.wav'
    if os.getenv('VOICE_ATTEMPT'):
        temp.unlink(missing_ok=True)
        subprocess.run(args+['-ac','2','-ar','44100','-c:a','pcm_s16le',str(temp)],check=True)
        os.replace(temp,job/'mix.wav')
    else:
        subprocess.run(args+['-ac','2','-ar','44100','-c:a','pcm_s16le',str(job/'mix.wav')],check=True)

def extract():
    files=['vox.wav','vox.npy','media.json']
    if not cfg['clean'] and cfg.get('separator')=='bandit':
        files += ['music.wav','sfx.wav']
    if checkpoint.has('decode',['mix.wav']):
        if checkpoint.has('extract',files):
            progress(42,'从断点恢复 · 复用已提取的人声')
            return
        progress(6,'从断点恢复 · 复用已解码的音轨')
    else:
        decode_track()
        checkpoint.commit('decode',['mix.wav'])
    with wave.open(str(job/'mix.wav')) as fp:
        x=np.frombuffer(fp.readframes(fp.getnframes()),'<i2').reshape(-1,2).astype(np.float32)/32768
    if len(x)<SR*.3: raise ValueError('选定区间不足 0.3 秒，请检查起点或音轨')
    if np.max(np.abs(x))<1e-5: raise ValueError('选定音轨为静音，请切换音轨或区间')
    vox=x.mean(1) if cfg['clean'] else separate(x)
    if not np.isfinite(vox).all(): raise ValueError('分离结果异常，请更换音轨或设备')
    np.save(job/'vox.npy',vox)
    wav(job/'vox.wav',np.round(vox.clip(-.999,.999)*32767))
    save(job/'media.json',dict(duration=len(vox)/SR))
    checkpoint.commit('extract',files)

def transcribe(rows,x):
    retry = cfg.get('_retryClip')
    if retry is not None:
        targets = [r for r in rows if r['id'] == retry and not asr_block(r, cfg, retry=True)]
        if not targets:
            raise ValueError('片段已变更，请重新选择')
    else:
        targets=[r for r in rows if not r['text'] and not asr_block(r,cfg)
                 and (action=='fill' or not r.get('asr'))]
    if not targets: return 0
    i=checkpoint.restore_batch(targets)
    if i:
        progress(82,f'从断点恢复 · 已转写 {i} / {len(targets)} 句')
        if i==len(targets):
            return sum(bool(r['text']) for r in targets)
    import torch,whisper
    code = cfg.get('asrLanguage', 'ja')
    label = dialogue.LANGUAGES[code]
    progress(82,'载入 Whisper small · ' + label)
    if not ASR.exists() or hashlib.sha256(ASR.read_bytes()).hexdigest()!=whisper._MODELS['small'].split('/')[-2]:
        raise ValueError('请检查 Whisper small 权重')
    dev=device()
    model=whisper.load_model(str(ASR),device=dev)
    batchsize=cfg.get('batch',6) if dev=='cuda' else min(2,cfg.get('batch',6))
    def decode(batch):
        audio=np.stack([whisper.pad_or_trim(np.pad(x[round(r['start']*16000):round(r['end']*16000)],2400)) for r in batch])
        mel=whisper.log_mel_spectrogram(torch.from_numpy(audio).to(dev))
        return dialogue.decode(model, mel.half() if dev=='cuda' else mel, code, whisper, dev=='cuda')
    with torch.inference_mode():
        while i<len(targets):
            batch=targets[i:i+batchsize]
            progress(83+16*i/len(targets),f'Whisper · {label}转写 {i+1} / {len(targets)}')
            try:
                results=decode(batch)
            except torch.cuda.OutOfMemoryError:
                if dev!='cuda' or len(batch)<=1: raise
                batchsize=max(1,len(batch)//2)
                results=None
            if results is None:
                gc.collect()
                torch.cuda.empty_cache()
                progress(83+16*i/len(targets),f'显存不足，转写批量降至 {batchsize}')
                continue
            i+=len(batch)
            for r,(t,lang,confidence) in zip(batch,results):
                result = [t.text.strip(),round(t.avg_logprob,4),round(t.no_speech_prob,4)]
                if retry is not None:
                    if not result[0]:
                        raise ValueError('本次未识别到台词，已保留原文')
                    r['asrSuggestion'] = dict(text=result[0], language=lang, languageConfidence=confidence, asr=result)
                    return 1
                r.update(asr=result, text=result[0], language=lang, languageConfidence=confidence)
            checkpoint.save_batch(targets,i)
    return sum(bool(r['text']) for r in targets)

def main():
    if action=='fill':
        rows=load(job/'rows.json')
        count=transcribe(rows,np.load(job/'x.npy',mmap_mode='r'))
        save(job/'rows.json',classify(rows))
        progress(100, '已生成本句转写候选，请核对后采用' if '_retryClip' in cfg else f'已补转写 {count} 句，请复听核对','done')
        return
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
    rows=None
    if action=='match':
        rows=load(job/'rows.json')
    elif checkpoint.has('cuts',['cuts.json','f.npy','x.npy','vad.npy','e.npy']):
        rows=load(job/'cuts.json')
        progress(50,'从断点恢复 · 复用切句与声纹特征')
    compared=checkpoint.compared() if rows is not None else None
    if compared:
        progress(81,'从断点恢复 · 复用声纹比对结果')
        rows=compared
        x=np.load(job/'x.npy',mmap_mode='r')
    else:
        rows,x=analyze(job,cfg,rows,progress,checkpoint)
        if cfg['asr'] and not cfg['japanese']:
            checkpoint.save_comparison(rows)
    if cfg['asr'] and not cfg['japanese']: transcribe(rows,x)
    save(job/'rows.json',classify(rows))
    progress(100,f'已分析 {len(rows)} 句','done')

if __name__=='__main__':
    try:
        if action == 'fill' and len(sys.argv) == 5:
            cfg.update(_retryClip=int(sys.argv[3]), asrLanguage=sys.argv[4])
        checkpoint=Checkpoints(job,cfg,action,os.getenv('VOICE_TASK_ID'))
        main()
        checkpoint.clear()
    except Exception as exc:
        traceback.print_exc()
        progress(0,str(exc)[:500] or '请查看任务日志','error')
        sys.exit(1)
