"""On-demand audio.cpp installation. Only fetch files from the built-in catalog."""
import hashlib
from pathlib import Path
import re
import shutil
import tempfile
import threading
import zipfile

import requests

import environment as env
import qwen_tts as qwen

# SHA-256 of the Windows x64 v0.9.3 release assets, in installation order.
PACKS = {
    'cpu-portable': [
        ('bin', 30409504, 'f5fa4662b7ec323dbe31d37e224e46159b064836a9005da384551a5248771eeb'),
    ],
    'vulkan': [
        ('bin', 82301824, 'd1741e16154f99ef96382a36d5e89ccf12fd4fda6ec7dcdcdbd122d82f525c11'),
    ],
    'cuda12.4': [
        ('bin', 465913709, '976b1fe4329407be45b272fc656d91006f081d22706f453f8879bc69dbb4a9b3'),
        ('cudart', 607273675, '866a2bc12c4d887eb3b1b62f82f7a8fdd93391cb77ea02b63b0f360cfb3bb4d8'),
    ],
    'cuda13.3': [
        ('bin', 277336614, '0bd3988be10c31ec078c40df2bd0d4266e660804f6d5083aeb05d1309d091e43'),
        ('cudart', 575457454, '839eb20f684a8aab64895b1e466b32ce9b29dfc19dc1ce15b2ef35218512ac0a'),
    ],
}
REPO = 'audio-cpp/audio.cpp-gguf'
FILES = {
    qwen.SMALL: 'qwen3-tts-12hz-0.6b-base-q8_0.gguf',
    qwen.LARGE: 'qwen3-tts-12hz-1.7b-base-q8_0_v2.gguf',
    qwen.INDEX: 'index-tts2_5-q8_0.gguf',
    qwen.COSY: 'cosyvoice3-q8_0.gguf',
}


def checkpoint():
    if env.cancel.is_set():
        raise InterruptedError()


def unpack(path, stage, size, sha):
    # Verify the same open file used by ZipFile, including for cached downloads.
    env.report(msg='校验运行包 · ' + path.name, importing=True, done=0, total=size)
    with path.open('rb') as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(4 * 1024**2), b''):
            checkpoint()
            digest.update(block)
            env.report(done=stream.tell())
        if stream.tell() != size or digest.hexdigest() != sha:
            raise ValueError('运行包校验失败，请检查缓存文件。')
        with zipfile.ZipFile(stream) as archive:
            total = sum(entry.file_size for entry in archive.infolist())
            if shutil.disk_usage(stage).free < total:
                raise ValueError('运行包安装目录所在磁盘空间不足。')
            env.report(msg='解压运行包 · ' + path.name, done=0, total=total)
            done = 0
            for entry in archive.infolist():
                checkpoint()
                rel = Path(entry.filename)
                if rel.anchor or '..' in rel.parts or ':' in entry.filename:
                    raise ValueError('运行包内的文件路径无效。')
                if entry.is_dir():
                    continue
                dest = stage / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(entry) as source, dest.open('xb') as output:
                    for block in iter(lambda: source.read(2 * 1024**2), b''):
                        checkpoint()
                        output.write(block)
                        done += len(block)
                        env.report(done=done)


def runtime(package):
    device = 'cuda' if package.startswith('cuda') else 'cpu' if package == 'cpu-portable' else 'vulkan'
    dest = qwen.RUNTIME_DIR / package
    dest.parent.mkdir(parents=True, exist_ok=True)
    binary = 'audiocpp_server.exe'
    parts = PACKS[package]
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix='install-') as temp:
        stage = Path(temp) / 'engine'
        stage.mkdir()
        for n, (part, size, sha) in enumerate(parts, 1):
            checkpoint()
            url = qwen.runtime_url(package, part)
            cache = env.base() / 'downloads' / url.rsplit('/', 1)[1]
            label = '运行库' if part == 'cudart' else '程序包'
            env.report(msg=f'下载 audio.cpp {package} {label} · {n}/{len(parts)}',
                       importing=False, done=0, total=size)
            env.fetch([url], cache, sha)
            unpack(cache, stage, size, sha)
        required = [binary]
        if device != 'cpu':
            required.append(f'ggml-{device}.dll')
        if device == 'cuda':
            major = package[4:].split('.')[0]
            required.extend([f'cudart64_{major}.dll', f'cublas64_{major}.dll',
                             f'cublasLt64_{major}.dll'])
        if not all(any(f.is_file() and f.stat().st_size for f in stage.glob(name)) for name in required):
            raise ValueError('运行包缺少程序或配套动态库，请检查版本。')
        checkpoint()
        if dest.exists():
            # Allow switching back to a previously installed, identical package.
            env.report(msg='核对已安装的运行包', done=0, total=0)
            for file in stage.rglob('*'):
                checkpoint()
                other = dest / file.relative_to(stage)
                if file.is_file() and (not other.is_file() or env.digest(file) != env.digest(other)):
                    raise ValueError('安装目录中已有其他版本，未覆盖文件。请手动导入或更换版本。')
        else:
            stage.rename(dest)
    return dest / binary, device


def model(key):
    directory = qwen.CATALOG[key][1]
    name = FILES[key]
    dest = qwen.MODEL_DIR / directory / name
    if dest.exists():
        if qwen.identify(dest) != key:
            raise ValueError('同名文件与所选模型不符，已保留原文件。')
        return dest
    env.report(msg='获取模型校验信息 · ' + name, done=0, total=0)
    url = f'https://huggingface.co/api/models/{REPO}/tree/main/{directory}'
    with requests.get(url, timeout=(12, 30)) as response:
        response.raise_for_status()
        entries = response.json()
    path = directory + '/' + name
    lfs = next((item.get('lfs') for item in entries if item.get('path') == path), None) or {}
    sha, size = lfs.get('oid', ''), lfs.get('size', 0)
    if not re.fullmatch('[0-9a-f]{64}', sha) or not isinstance(size, int) or size < 100_000_000:
        raise ValueError('无法获取所选模型的大小和 SHA-256，请前往模型下载页手动导入。')
    checkpoint()
    dest.parent.mkdir(parents=True, exist_ok=True)
    pending = dest.parent / '.incoming' / name
    part = pending.with_suffix('.gguf.part')
    remaining = max(0, size - part.stat().st_size) if part.is_file() else size
    if not pending.exists() and shutil.disk_usage(dest.parent).free < remaining:
        raise ValueError('模型安装目录所在磁盘空间不足。')
    env.report(msg='下载多语种模型 · ' + name, done=0, total=size)
    env.fetch([f'https://huggingface.co/{REPO}/resolve/main/{path}'], pending, sha)
    checkpoint()
    if pending.stat().st_size != size or qwen.identify(pending) != key:
        raise ValueError('模型格式或版本与所选项不匹配，未更改配置。')
    if dest.exists():
        raise ValueError('目标位置已有同名模型，未覆盖文件。')
    pending.rename(dest)
    return dest


def start(item, value, activate):
    if not isinstance(value, str) or not (
            (item == 'binary' and value in PACKS) or (item == 'model' and value in FILES)):
        raise ValueError('请选择有效的多语种运行包或模型。')
    env.cancel.clear()
    env.transfer = dict(state='running', scope='tts', multilingual=True, msg='准备下载多语种资源',
                        done=0, total=0, importing=False)

    def run():
        try:
            checkpoint()
            if item == 'binary':
                path, device = runtime(value)
                target, name = None, 'audio.cpp ' + value
            else:
                path = model(value)
                device, target, name = None, value, path.name
            checkpoint()
            activate(item, path, target, device)
            env.report(state='done', msg='已安装并关联 · ' + name)
        except InterruptedError:
            env.report(state='error', msg='已停止安装。再次点击自动下载安装可继续。')
        except requests.RequestException:
            env.report(state='error', msg='下载失败，请检查网络后重试，或手动下载并导入。')
        except Exception as exc:
            env.report(state='error', msg='多语种资源安装失败 · ' + str(exc)[:300])

    threading.Thread(target=run, daemon=True).start()
    return {}
