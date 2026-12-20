"""Run only in the selected Irodori interpreter, never inside the API process."""
import gc
from training_fit import checksum
import json
import math
import sys
import time
from dataclasses import fields
from pathlib import Path


def emit(**data):
    print('TRAIN_CHECK ' + json.dumps(data, ensure_ascii=False), flush=True)


def check(spec, work):
    sys.path.insert(0, str(Path.cwd()))
    emit(percent=5, msg='核验标准权重、分词器和编解码器')
    for filename, expected in spec['files']:
        if checksum(Path(filename)) != expected:
            raise ValueError('SHA-256 校验失败，请更换文件 · ' + filename)
    emit(percent=15, msg='检查 PyTorch、PEFT 和 CUDA')
    import torch
    import torchaudio
    import peft
    import accelerate
    import transformers
    import yaml
    import train
    from safetensors import safe_open
    from irodori_tts.config import ModelConfig
    version = spec['version']
    from irodori_tts.codec import DACVAECodec

    if not torch.cuda.is_available():
        raise RuntimeError('CUDA 不可用，请检查 NVIDIA 驱动和计算环境')
    if not Path(torch.__file__).resolve().is_relative_to(Path(spec['torch']).resolve()):
        raise RuntimeError('实际加载的 PyTorch 与所选计算环境不一致')
    free, total = torch.cuda.mem_get_info()
    precision = 'bf16' if torch.cuda.is_bf16_supported() else 'fp32'
    report = dict(python=sys.version.split()[0], torch=torch.__version__, audio=torchaudio.__version__,
                  peft=peft.__version__, accelerate=accelerate.__version__, transformers=transformers.__version__,
                  cuda=torch.version.cuda, gpu=torch.cuda.get_device_name(), free=free, total=total,
                  precision=precision)
    emit(percent=35, msg='加载本地分词器和训练配置', **report)
    model = Path(spec['model'])
    recipe = yaml.safe_load(Path(spec['recipe']).read_text('utf8'))
    with safe_open(str(model), framework='np') as stream:
        meta = stream.metadata()
        if not meta.get('text_encoder_config_json'):
            raise ValueError('模型缺少离线文本编码器配置')
        config = json.loads(meta['config_json'])
    recipe['model'] = {f.name: config[f.name] for f in fields(ModelConfig) if f.name in config}
    if version == 'v4.1':
        from dataclasses import replace
        config = replace(ModelConfig(**recipe['model']), text_tokenizer_repo=str(model.parent/'tokenizer'))
        train.build_text_tokenizer(config, local_files_only=True)
    else:
        from irodori_tts.checkpoint import build_tokenizer
        build_tokenizer(ModelConfig(**recipe['model']), tokenizer_dir=model.parent/'tokenizer',
                        local_files_only=True)
    if not spec['trial']:
        emit(percent=100, msg='依赖、模型文件及 CUDA 验证通过', passed=True)
        return
    if free < model.stat().st_size + 1024**3:
        raise RuntimeError('可用显存不足，请先释放显存后再试')
    torch.cuda.reset_peak_memory_stats()
    if spec.get('formal'):
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from training_fit import fit
        return fit(spec, work, recipe, precision, emit, validate_adapter)
    emit(percent=45, msg='使用 DACVAE 编码两段合成测试音')
    codec = DACVAECodec.load(repo_id=spec['codec'], device='cuda', dtype=torch.float32)
    manifest = work/'manifest.jsonl'
    with manifest.open('w', encoding='utf8') as out, torch.inference_mode():
        for index, text in enumerate(('おはよう。', 'こんにちは。')):
            t = torch.arange(48000 * 2, dtype=torch.float32) / 48000
            signal = (0.1 * torch.sin(2 * math.pi * (240 + 90 * index) * t)).unsqueeze(0)
            latent = codec.encode_waveform(signal, sample_rate=48000)[0].cpu()
            if not torch.isfinite(latent).all():
                raise ValueError('音频编码结果异常')
            file = work/f'{index}.pt'
            torch.save(latent, file)
            row = dict(text=text, speaker_id='test', latent_path=file.name, num_frames=latent.shape[0])
            out.write(json.dumps(row, ensure_ascii=False) + '\n')
    del codec
    gc.collect()
    torch.cuda.empty_cache()
    recipe['train'].update(batch_size=1, gradient_accumulation_steps=1, num_workers=0,
        gradient_checkpointing=True, dataloader_cuda_prefetch=False, length_bucket_enabled=False,
        precision=precision, max_steps=1, warmup_steps=0, stable_steps=0, lr_scheduler='cosine',
        log_every=1, save_every=1, valid_ratio=0.0, valid_every=0, wandb_enabled=False,
        progress=False, lora_enabled=True, lora_r=16, lora_alpha=32, lora_target_modules='diffusion_attn')
    recipe_path = work/'trial.yaml'
    recipe_path.write_text(yaml.safe_dump(recipe, allow_unicode=True), 'utf8')
    out_dir = work/'checkpoints'
    sys.argv = [train.__file__, '--config', str(recipe_path), '--manifest', str(manifest),
                '--output-dir', str(out_dir), '--init-checkpoint', str(model), '--device', 'cuda']
    emit(percent=60, msg='加载 '+version+' 标准模型，执行一步 LoRA 训练')
    metrics = {}

    def event(name, data):
        if name == 'progress' and data['step'] == 1 and math.isfinite(data['loss']):
            metrics['loss'] = data['loss']
            emit(percent=90, msg='验证 LoRA 检查点')

    train.main(event_callback=event)
    adapter = next(out_dir.rglob('adapter_model.safetensors'), None)
    if not adapter or not (adapter.parent/'adapter_config.json').is_file() or not metrics:
        raise ValueError('未得到有效损失值或缺少 LoRA 检查点')
    validate_adapter(adapter)
    emit(percent=100, msg='一步训练与权重验证通过', passed=True,
         peak=torch.cuda.max_memory_allocated(), reserved=torch.cuda.max_memory_reserved(), **metrics)


def validate_adapter(adapter):
    import torch
    from safetensors import safe_open
    if json.loads((adapter.parent/'adapter_config.json').read_text('utf8')).get('peft_type') != 'LORA':
        raise ValueError('检查点不符合音色库的 PEFT LoRA 格式')
    with safe_open(str(adapter), framework='pt', device='cpu') as stream:
        updated = False
        for name in stream.keys():
            tensor = stream.get_tensor(name)
            if not torch.isfinite(tensor).all():
                raise ValueError('LoRA 权重出现无效数值')
            if 'lora_B' in name and torch.count_nonzero(tensor):
                updated = True
        if not updated:
            raise ValueError('未检测到 LoRA 权重更新')


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    started = time.monotonic()
    try:
        check(json.loads((folder/'spec.json').read_text('utf8')), folder)
    except Exception as exc:
        message = (str(exc) or type(exc).__name__)[-500:]
        if isinstance(exc, ImportError):
            message = '无法加载训练依赖，请选择包含完整训练组件的 对应版本的 Irodori 目录。' + message
        emit(error=message)
        raise
    finally:
        emit(seconds=round(time.monotonic()-started, 1))
