"""LoRA training in the selected offline worker, isolated from the API."""
import gc
import hashlib
import json
import math
from pathlib import Path
import sys
import wave


def checksum(path):
    with path.open('rb') as f:
        digest = hashlib.sha256()
        for block in iter(lambda: f.read(2**20), b''):
            digest.update(block)
        return digest.hexdigest()


def encode(rows, spec, work, emit):
    import torch
    from irodori_tts.codec import DACVAECodec
    codec = None
    entries = []
    with torch.inference_mode():
        for i, row in enumerate(rows):
            if (work/'stop').exists():
                return False
            emit(percent=36+int(14*i/len(rows)), msg=f'编码训练录音 · {i+1} / {len(rows)}')
            dest = work/f'latent_{i}.pt'
            marker = dest.with_suffix('.json')
            info = json.loads(marker.read_text('utf8')) if marker.exists() else {}
            if not dest.is_file() or info.get('sha') != checksum(dest):
                if codec is None:
                    codec = DACVAECodec.load(repo_id=spec['codec'], device='cuda', dtype=torch.float32)
                with wave.open(row['path']) as fp:
                    if fp.getparams()[:3] != (1, 2, 44100):
                        raise ValueError('录音格式已变化，请重新导入')
                    digest = hashlib.sha256()
                    while chunk := fp.readframes(44100):
                        digest.update(chunk)
                    if digest.hexdigest()!=row['id']:
                        raise ValueError('训练录音内容已变化，请重新导入')
                    start = round(row['start']*44100)
                    fp.setpos(start)
                    data = bytearray(fp.readframes(round(row['end']*44100)-start))
                signal = torch.frombuffer(data, dtype=torch.int16).float().unsqueeze(0)/32768
                latent = codec.encode_waveform(signal, sample_rate=44100)[0].cpu().contiguous()
                if not torch.isfinite(latent).all() or len(latent)<25:
                    raise ValueError(f'第 {i+1} 条录音过短或编码异常')
                torch.save(latent, dest)
                info = dict(frames=len(latent), sha=checksum(dest))
                temp = marker.with_suffix('.tmp')
                temp.write_text(json.dumps(info), 'utf8')
                temp.replace(marker)
            entries.append(dict(text=row['text'], speaker_id='role', latent_path=dest.name,
                                num_frames=info['frames']))
    del codec
    gc.collect()
    torch.cuda.empty_cache()
    (work/'manifest.jsonl').write_text(''.join(json.dumps(e)+'\n' for e in entries),'utf8')
    return True


def fit(spec, work, recipe, precision, emit, validate_adapter):
    import torch
    import train
    import yaml
    cfg = spec['params']
    embedding = cfg.get('method') == 'embedding'
    label = '说话人嵌入' if embedding else 'LoRA'
    if embedding and (spec['version'] != 'v5' or not recipe['train'].get('speaker_inversion_enabled')):
        raise ValueError('请检查 V5 说话人嵌入配置')
    total = cfg['steps']
    if not encode(spec['clips'], spec, work, emit) or (work/'stop').exists():
        emit(stopped=True, msg='已暂停编码')
        return
    recipe['train'].update(
        batch_size=1, gradient_accumulation_steps=cfg['accumulation'], num_workers=0,
        gradient_checkpointing=True, dataloader_cuda_prefetch=False, length_bucket_enabled=False,
        precision=precision, max_steps=total, warmup_steps=min(100, total//10), stable_steps=0,
        lr_scheduler='cosine', learning_rate=cfg['rate'], seed=cfg['seed'],
        log_every=10, save_every=cfg['interval'] if cfg['interval']<total else 0,
        checkpoint_best_n=1, valid_ratio=0.0, valid_every=0, wandb_enabled=False,
        progress=False, lora_enabled=not embedding)
    if not embedding:
        recipe['train'].update(lora_r=cfg['rank'], lora_alpha=2*cfg['rank'], lora_target_modules='diffusion_attn')
    config = work/'train.yaml'
    config.write_text(yaml.safe_dump(recipe, allow_unicode=True), 'utf8')
    out = work/'checkpoints'
    sys.argv = [train.__file__, '--config', str(config), '--manifest', str(work/'manifest.jsonl'),
                '--output-dir', str(out), '--init-checkpoint', spec['model'], '--device', 'cuda',
                '--stop-file', str(work/'stop')]
    resume = spec.get('resume', 0)
    if resume:
        sys.argv += ['--resume', str(out/f'checkpoint_{resume:07d}')]
    emit(percent=50, msg='加载标准模型与'+label+'参数', step=resume)
    metrics = {}
    stopped = False

    def event(name, data):
        nonlocal stopped
        step = data.get('step',0)
        if name=='running' and step!=resume:
            raise ValueError('实际恢复步数与检查点不符')
        if name=='progress':
            if not math.isfinite(data['loss']):
                raise ValueError('损失值异常，建议降低学习率')
            metrics.update(step=step, loss=round(data['loss'],6))
            if 'lr' in data:
                metrics['lr'] = data['lr']
            emit(percent=50+48*step/total, msg=f'{label}训练 · {step} / {total} 步', **metrics)
        if name=='saving':
            emit(msg=f'正在保存第 {step} 步检查点')
        if name=='saved' and step<total:
            path = Path(data['checkpoint'])
            key = f'checkpoint_{step:07d}'
            if path.resolve()!=(out/(key+('.speaker.safetensors' if embedding else ''))).resolve():
                raise ValueError('训练器返回的检查点路径异常')
            if not embedding:
                files = ['adapter_model.safetensors','adapter_config.json','trainer_state.pt']
                hashes = {f:checksum(path/f) for f in files}
            manifest = work/'hashes.json'
            saved = json.loads(manifest.read_text('utf8')) if manifest.exists() else {}
            saved[key] = checksum(path) if embedding else hashes['adapter_model.safetensors']
            temp = manifest.with_suffix('.tmp')
            temp.write_text(json.dumps(saved), 'utf8')
            temp.replace(manifest)
            if not embedding:
                marker = work/'resume.tmp'
                marker.write_text(json.dumps(dict(step=step, files=hashes)), 'utf8')
                marker.replace(work/'resume.json')
            emit(savedStep=step, msg=f'已保存第 {step} 步')
        if name=='stopped':
            stopped = True

    if spec['version']=='v4.1':
        # Desktop V4 reports progress but never emits "saved". Only index fully
        # written checkpoints, including the last one on a stop request.
        save_checkpoint = train.save_checkpoint
        def save_and_notify(path, *args, **kwargs):
            save_checkpoint(path, *args, **kwargs)
            path = Path(path)
            suffix = path.name.removeprefix('checkpoint_')
            if suffix.isdigit() and path.parent == out:
                event('saved', dict(step=int(suffix), checkpoint=path))
        train.save_checkpoint = save_and_notify
        try:
            train.main(event_callback=event)
        finally:
            train.save_checkpoint = save_checkpoint
    else:
        train.main(event_callback=event)
    if stopped:
        emit(stopped=True, msg='嵌入训练已停止' if embedding else '已保存训练断点')
        return
    if metrics.get('step')!=total:
        raise ValueError('训练未达到目标步数')
    if embedding:
        from irodori_tts.speaker_inversion import load_speaker_inversion_payload
        path = out/'checkpoint_final.speaker.safetensors'
        tensor = load_speaker_inversion_payload(path)['speaker_embedding']
        if not torch.isfinite(tensor).all() or not torch.count_nonzero(tensor) or tensor.shape[1]!=768:
            raise ValueError('说话人嵌入权重无效')
        emit(percent=100, passed=True, msg='说话人嵌入训练完成，可加入音色库', **metrics,
             peak=torch.cuda.max_memory_allocated(), sha=checksum(path))
        return
    adapter = out/'checkpoint_final'/'adapter_model.safetensors'
    emit(percent=99, msg='验证训练结果与权重')
    validate_adapter(adapter)
    meta = dict(name=spec['name'], base=dict(id=spec['version']+'-small'))
    (adapter.parent/'voice.json').write_text(json.dumps(meta,ensure_ascii=False),'utf8')
    emit(percent=100, passed=True, msg='训练完成，可加入音色库', **metrics,
         peak=torch.cuda.max_memory_allocated(), sha=checksum(adapter))
