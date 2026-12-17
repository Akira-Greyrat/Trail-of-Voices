"""Bandit v2 multi, 48 kHz inference with bounded-memory overlap/add."""
import os
import wave
from contextlib import ExitStack
from pathlib import Path
import numpy as np
import torch
from torchaudio.transforms import Resample
from bandit_v2.bandit import Bandit
from common import SR

def separate(audio, path, job, device, shifts, progress):
    stems=['speech','music','sfx']
    # The original checkpoint includes training state. The caller pins its SHA-256.
    model=Bandit(in_channels=1, stems=stems, fs=48000, n_sqm_modules=8,
                 rnn_type='GRU', pad_mode='reflect')
    state=torch.load(path,map_location='cpu',weights_only=False,mmap=True)['state_dict']
    model.load_state_dict({k[6:].replace('_orig_mod.',''):v for k,v in state.items()
                           if k.startswith('model.')},strict=True)
    del state
    model.to(device).eval()
    # Independent channels as in the upstream inference handler. Keep the stereo
    # music and effects, downmix dialogue for the existing review pipeline.
    width=8*SR
    hop=4*SR//shifts
    window=torch.hann_window(width)*(2*hop/width)
    up=Resample(SR,48000).to(device)
    down=Resample(48000,SR).to(device)
    n=len(audio)
    starts=range(hop-width,n,hop)
    accum=torch.zeros(3,2,width)
    speech=np.empty(n,dtype=np.float32)
    with torch.inference_mode(),ExitStack() as stack:
        writers=[]
        for key in stems[1:]:
            f=stack.enter_context(wave.open(str(job/(key+'.wav.part')),'wb'))
            f.setparams((2,2,SR,0,'NONE',''))
            writers.append(f)
        for index,start in enumerate(starts,1):
            progress(10+30*(index-1)/len(starts),f'Bandit v2 · {device.upper()} · 分离第 {index} / {len(starts)} 块')
            left=max(0,-start)
            right=max(0,start+width-n)
            block=audio[max(0,start):start+width]
            if left or right:block=np.pad(block,((left,right),(0,0)),mode='reflect')
            x=up(torch.from_numpy(block.T.copy()).to(device))
            estimates=model({'mixture':{'audio':x[:,None,:]}})['estimates']
            parts=torch.stack([estimates[k]['audio'][:,0] for k in stems])
            del estimates
            accum.addcmul_(down(parts).cpu(),window)
            if start>=0:
                count=min(hop,n-start)
                final=accum[:,:,:count]
                if not torch.isfinite(final).all():raise ValueError('Bandit v2 输出异常，请检查音轨和设备')
                speech[start:start+count]=final[0].mean(0).numpy()
                for f,track in zip(writers,final[1:]):
                    f.writeframesraw((track.T.clamp(-1,1)*32767).round().short().numpy().tobytes())
            accum=torch.roll(accum,-hop,dims=-1)
            accum[:,:,-hop:]=0
    for key in stems[1:]:os.replace(job/(key+'.wav.part'),job/(key+'.wav'))
    return speech