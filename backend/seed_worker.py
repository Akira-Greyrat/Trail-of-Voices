"""Run the pinned Seed-VC 44k F0 pipeline in its own offline Python process."""
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import zipfile


def report(percent, msg):
    print(json.dumps(dict(percent=percent, msg=msg)), flush=True)


def convert(job, folder):
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                      TORCH_FORCE_WEIGHTS_ONLY_LOAD='1')
    root = Path.cwd()
    # DAC's top-level import enables training tools. This inference graph only imports two NN modules.
    deps = Path(job['deps'])
    with zipfile.ZipFile(deps/'descript_audio_codec-1.0.0-py3-none-any.whl') as z:
        for name in ('dac/nn/layers.py','dac/nn/quantize.py'):
            z.extract(name,folder)
    sys.path[:0] = [str(root),str(folder),str(deps/'munch-4.0.0-py2.py3-none-any.whl')]
    os.chdir(folder)
    report(9,'加载 Seed-VC 运行环境')
    import numpy as np
    import torch
    import yaml
    import soundfile as sf
    import inference

    torch.set_num_threads(min(os.cpu_count() or 1,6))
    torch.manual_seed(2026)
    gpu = torch.cuda.is_available()
    audio = Path(job['input'])
    assets = Path(job['assets'])
    cfg = yaml.safe_load(Path(job['config']).read_text('utf8'))
    model = cfg['model_params']
    if cfg['preprocess_params']['sr'] != 44100 or model['vocoder']['type'] != 'bigvgan' or model['speech_tokenizer']['type'] != 'whisper':
        raise ValueError('需要 Seed-VC 44.1 kHz Whisper + BigVGAN 歌声配置')
    model['vocoder']['name'] = str(assets/'bigvgan')
    model['speech_tokenizer']['name'] = str(assets/'whisper-small')
    config = folder/'local.yml'
    config.write_text(yaml.safe_dump(cfg),'utf8')
    weights = {'campplus_cn_common.bin':str(assets/'campplus_cn_common.bin'),'rmvpe.pt':job['rmvpe']}
    def local_weight(repo_id, model_filename, config_filename=None):
        return weights[model_filename]
    inference.load_custom_model_from_hf = local_weight
    args = SimpleNamespace(f0_condition=True, auto_f0_adjust=False, semi_tone_shift=job['pitch'],
        diffusion_steps=job['diffusion'], inference_cfg_rate=job['guidance'], length_adjust=1.,
        fp16=gpu, checkpoint=job['model'], config=str(config), target=job['target'],
        source=str(folder/'chunk.wav'), output=str(folder/'generated'))
    report(16,'加载歌声模型与参考音色 · '+('CUDA' if gpu else 'CPU'))
    loaded = inference.load_models(args)
    inference.load_models = lambda _:loaded
    # Keep the model's float samples until we can apply one peak gain across all chunks.
    def save_float(path, waveform, rate):
        sf.write(path,waveform.detach().cpu().numpy().T,rate,subtype='FLOAT')
    inference.torchaudio.save = save_float
    # Bound RMVPE memory for full-length songs. Keep extra context and crossfade each join.
    sr = 44100
    overlap = int(.12*sr)
    pad = int(.6*sr)
    block = 24*sr
    scratch = folder/'float.wav'
    peak = 0.
    with sf.SoundFile(audio) as src, sf.SoundFile(scratch,'w',sr,1,subtype='FLOAT') as dest:
        if src.samplerate != sr or src.channels != 1:
            raise ValueError('输入人声格式异常')
        tail = None
        for start in range(0,len(src),block):
            end = min(len(src),start+block)
            left,right = max(0,start-pad),min(len(src),end+pad)
            src.seek(left)
            wave = src.read(right-left,dtype='float32')
            sf.write(args.source,wave,sr,subtype='PCM_24')
            report(30+int(65*start/len(src)),f'Seed-VC 换声 · {start//block+1}/{(len(src)+block-1)//block}')
            inference.main(args)
            out, = Path(args.output).glob('*.wav')
            data,rate = sf.read(out,dtype='float32')
            out.unlink()
            if rate != sr or data.ndim != 1 or abs(len(data)-len(wave)) > sr*.15 or not np.isfinite(data).all():
                raise ValueError('Seed-VC 返回音频时长或采样异常')
            if len(data)<len(wave):
                data = np.pad(data,(0,len(wave)-len(data)))
            peak = max(peak,float(np.max(np.abs(data))))
            offset = start-left
            if tail is not None:
                fade = np.linspace(0,1,len(tail),dtype='float32')
                dest.write(tail*(1-fade)+data[offset-len(tail):offset]*fade)
            stop = end-left
            keep = overlap if end < len(src) else 0
            dest.write(data[offset:stop-keep])
            tail = data[stop-keep:stop]
    if peak < .00001:
        raise ValueError('换声结果近乎静音，请检查输入人声和参考录音')
    gain = min(1.,.95/peak)
    with sf.SoundFile(scratch) as src, sf.SoundFile(job['output'],'w',sr,1,subtype='PCM_24') as dest:
        for section in src.blocks(blocksize=sr*5,dtype='float32'):
            dest.write(section*gain)
    report(98,'已生成 Seed-VC 主唱')


if __name__ == '__main__':
    path = Path(sys.argv[1])
    try:
        convert(json.loads(path.read_text('utf8')),path.parent)
    except Exception as exc:
        import traceback
        traceback.print_exc()
        print(json.dumps(dict(phase='error',message='Seed-VC · '+str(exc)[:350])),flush=True)
        sys.exit(1)
