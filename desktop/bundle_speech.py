"""Stage the two portable speech interpreters from the pinned offline kits."""
import hashlib
from pathlib import Path
import subprocess


ROOT = Path(__file__).resolve().parents[1]
KITS = {
    'v5': ('04-V5-Runtime-Python312.7z',
           '0d3e40000c56341a1e6137a864280de39bb909844be554f5f186b2312ba435ff',
           'Irodori TTS Desktop', 'python', 'backend/third_party/Irodori-TTS',
           ['backend/irodori_tts/desktop/tags/dictionary.json', 'resources/huggingface/hub/models--sony--silentcipher']),
    'v4.1': ('11-V4-Runtime-Python310.7z',
             '619a6ecc4e5b79f88b318bd1b9511c6a93ceca86b700ba3d064e23f451085a13',
             'Irodori-TTS-Desktop', 'runtime/python', 'app', ['LICENSE']),
}


def stage(destination):
    destination.mkdir(parents=True, exist_ok=True)
    for version, (name, digest, prefix, python, scripts, extra) in KITS.items():
        target = destination/version
        if (target/'.bundle').is_file() and (target/'.bundle').read_text('ascii') == digest:
            continue
        source = ROOT/'离线配置包-0.7.0'/name
        sha = hashlib.sha256()
        with source.open('rb') as stream:
            for chunk in iter(lambda: stream.read(4 * 1024 * 1024), b''):
                sha.update(chunk)
        if sha.hexdigest() != digest:
            raise ValueError(f'运行包校验失败 {name}')
        print('Preparing', version, flush=True)
        out = target
        out.mkdir()
        # PyTorch is installed separately by the resource manager.
        excluded = ['__pycache__', '*.pyc', '*.pyo', 'direct_url.json', 'irodori-backend.pth',
                    'pytorch-layer.pth', 'package-manifest.json']
        excluded.extend(f'*/site-packages/{p}' for p in (
            'torch', 'torch-*.dist-info', 'torchgen', 'functorch', 'torchaudio',
            'torchaudio-*.dist-info', 'PySide6*', 'shiboken6*'))
        paths = [python, *extra, *(scripts+'/'+s for s in (
            'LICENSE', 'infer.py', 'train.py', 'irodori_tts', 'configs'))]
        subprocess.run(['tar.exe', '-xf', source, '-C', out, '--strip-components', '1',
                        *('--exclude='+s for s in excluded),
                        *(prefix+'/'+s for s in paths)], check=True)
        recipe = 'train_v5_small_lora.yaml' if version == 'v5' else 'train_v4_small_lora.yaml'
        for relative in (python+'/python.exe', scripts+'/configs/'+recipe,
                         scripts+'/irodori_tts/inference_runtime.py', scripts+'/train.py',
                         scripts+'/infer.py', scripts+'/LICENSE'):
            if not (out/relative).is_file():
                raise FileNotFoundError(relative)
        if (out/python/'Lib/site-packages/torch').exists():
            raise ValueError('Unexpected bundled PyTorch')
        (target/'.bundle').write_text(digest, 'ascii')


if __name__ == '__main__':
    stage(ROOT/'runtime/tts')
