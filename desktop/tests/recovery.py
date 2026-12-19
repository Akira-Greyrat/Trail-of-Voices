"""Opt-in CPU integration test. Requires existing HTDemucs and Whisper small weights."""
import os
from pathlib import Path
import sys
import tempfile
import subprocess
import time
import wave

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import environment as env
from common import save, load
import numpy as np

def run(job, cfg, action, stop_at=None):
    settings = env.worker_env(cfg, action)
    settings.update(VOICE_ATTEMPT=str(time.time_ns()), VOICE_TASK_ID=action, CUDA_VISIBLE_DEVICES='-1',
                    OMP_NUM_THREADS='3', MKL_NUM_THREADS='3', PYTHONNOUSERSITE='1')
    log = job/'worker.log'
    with log.open('ab') as out, subprocess.Popen(
        [sys.executable, '-B','-u','-X','utf8', str(ROOT/'backend/worker.py'),str(job),action],
        env=settings, stdout=out, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW
    ) as worker:
        try:
            until = time.monotonic()+180
            while worker.poll() is None:
                if stop_at and load(job/'resume.json',{}).get('stage')==stop_at:
                    worker.kill()
                    worker.wait()
                    print('Interrupted at',stop_at,flush=True)
                    return
                if time.monotonic()>until:
                    raise TimeoutError(action)
                time.sleep(.025)
            assert worker.returncode==0 and not stop_at, log.read_text('utf8')[-1600:]
            assert not (job/'resume.json').exists()
        finally:
            if worker.poll() is None:
                worker.kill()


def main():
    (ROOT/'work').mkdir(exist_ok=True)
    job=Path(tempfile.mkdtemp(dir=ROOT/'work', prefix='resume-'))
    print(job,flush=True)
    source=job/'source.wav'
    x=np.sin(np.arange(64000)*2*np.pi*330/16000).astype(np.float32)*.15
    with wave.open(str(source),'wb') as fp:
        fp.setparams((1,2,16000,0,'NONE',''))
        fp.writeframes((x*32767).astype('<i2').tobytes())
    sub=job/'test.srt'
    sub.write_text('1\n00:00:00,300 --> 00:00:03,600\nテスト\n','utf8')
    cfg=dict(source=str(source),name='recovery',device='cpu',mode='roles',asr=True,style='',
             clean=False,shifts=1,separator='ht',speech=.35,batch=1,track=0,sub=str(sub),
             refs='',japanese=True,start=0,length=0,offset=0)
    save(job/'request.json',cfg)
    run(job,cfg,'process','extract')
    run(job,cfg,'process')
    log=(job/'worker.log').read_text('utf8')
    assert log.count('校验 HTDemucs')==1 and '复用已提取的人声' in log,log
    print('PASS HTDemucs CPU recovery',flush=True)
    cfg.update(japanese=False)
    save(job/'request.json',cfg)
    # Force two eligible ASR batches regardless of VAD on the synthetic tone.
    rows=[dict(id=i+1,start=i*2,end=i*2+1.6,speech=1.5,text='',decision='review',role='',
               overlap=False,edges=[-60,-60]) for i in range(2)]
    save(job/'rows.json', rows)
    np.save(job/'x.npy',x)
    run(job,cfg,'fill','asr')
    progress=load(job/'resume.json')
    assert progress['done']==1 and load(job/'rows.json')==rows
    run(job,cfg,'fill')
    log=(job/'worker.log').read_text('utf8')
    assert '已转写 1 / 2' in log and log.count('日文转写 1 / 2')==1,log
    restored=load(job/'rows.json')
    assert restored[0]['asr']==progress['values'][0] and 'asr' in restored[1]
    print('PASS Whisper small CPU batch recovery')

if __name__=='__main__':
    main()
