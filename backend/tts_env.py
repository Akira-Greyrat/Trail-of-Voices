"""Portable speech runtimes with optional user-selected overrides."""
import os
import shutil
import subprocess
import tempfile
import threading
import zipfile
from pathlib import Path

import environment as env
from common import ROOT

# Hugging Face snapshots. Both variants of each model use the same tokenizer.
MODELS = {'v5': ('v5', 'v5-int8'),
          'v4.1': ('v4.1', 'v4.1-int8', 'v4-large-int8', 'v4-large')}


def base_id(key):
    family = key.removesuffix('-int8')
    return family if family == 'v4-large' else family + '-small'


TOKENIZERS = {
    'v4-large': ((33384387, 'f5b325224482ec441ec5fbe2a5ac08c3758e0f9605f6e54368e31f736fcfb01d'),
                 (802, '1007769ea58b3c60a23a2ec21d99625f3433a18913492b9a7ea525759e312713')),
    'v5': ((6721090, '49db3a9c8fd42d33e573900414a3533867ba50119853cea8efeca9c451b2d785'),
           (928, 'f099107fde98d0c2d77a759f0f0212ae941ae2c55251be1f95147e0d0a9dc877')),
    'v4.1': ((6718495, '6a0734cf21c802169defaffe719bc2ef12bb9d0be37e54b61ed27aa89394723d'),
             (668, 'd229a271c64de1a7939d20d3665498e873fa91d5ee2edf135d73ec752cb9c9d3')),
}
PINS = {
    'v4-large': ('2e0c55428ce97268a507f1feeb2478f8d9148e8b', 13152893348, '0f3de3cdcb8cb82ac2d0089f2c051ab99e12eb7270625d06e3d1d303bad9e63c'),
    'v4-large-int8': ('bdef9592db4426bd1c99ccdf0cfc3a213223fb61', 3839580074, 'b044816d341ae0f56137241d6d9821fe563b63412b693e6fc411d051116eb83a'),
    'v5': ('041d283300abd513046421c706165700e0b2c1dd', 4747968826, '2f586748437a555f8d319b4c9b80c17563a50542715a6565ac351022c35ba718'),
    'v5-int8': ('2863dc44857293adfc90f3a54fb1480f38d6adea', 1421459076, '8aa5745e21f6271ccbcc70946f5002defa1f9070966b309c54c9e5dd0e68f9ea'),
    'v4.1': ('2b28324dc263ed5e6638b3cf3dd94c82ead07b4b', 3064295596, 'c85de88c01700cb53538e706f128ebcb1b8513ad21d7d0e75f58bc82cdbf89f6'),
    'v4.1-int8': ('ef04e6c3ba56138ae23e86a2eabc004f76990e37', 914316834, '1fb6394b52c11329fd19d6c6f388a1e224721752a32aad906cae8653f5b25dcc'),
    'codec': ('47376ee24834d7a05a48ebabfe3cde29b3c5e214', 429620065, 'db120339c5ee7eca1912cdf29bc612b947a0808e69c3cebfb4936b45a762c1d5')
}
WHEELS = {
    'v5': [('torch-2.11.0+cu128-cp312-cp312-win_amd64.whl', 2753189216, '7c78215c3af4f62e63f2b2e360f1722fc719b0853c7ac22666483d9810613a4c'),
           ('torchaudio-2.11.0+cu128-cp312-cp312-win_amd64.whl', 1671595, 'e0203d44b6dcf4c59f2ce38f997616e663b2a23a9e0b20ebb90ea0c787b5e86a')],
    'v4.1': [(env.wheel('cu128', k), size, sha) for k, size, sha in
             zip(('torch','torchaudio'), (2800000000,2000000), env.CHECKS['cu128'])]
}


def repository(key):
    if key == 'codec':
        return 'Semantic-DACVAE-Japanese-32dim'
    family = key.removesuffix('-int8')
    name = 'v4-Large' if family == 'v4-large' else family+'-Small'
    return 'Irodori-TTS-'+name+('-Quantized' if key.endswith('-int8') else '')


def files(key):
    _, size, digest = PINS[key]
    if key == 'codec':
        return [('weights.pth', size, digest)]
    weights = 'int8-weight-only/model.safetensors' if key.endswith('-int8') else 'model.safetensors'
    tok, cfg = TOKENIZERS[key.removesuffix('-int8')]
    return [(weights, size, digest), ('tokenizer/tokenizer.json', *tok), ('tokenizer/tokenizer_config.json', *cfg)]


def runtime(path):
    for ver, python, script in [('v5', 'python', 'backend/third_party/Irodori-TTS/infer.py'),
                                ('v4.1', 'runtime/python', 'app/infer.py')]:
        if (path/python/'python.exe').is_file() and (path/script).is_file():
            return ver, path/python/'python.exe', path/script
    raise ValueError('未检测到完整的运行环境。V5 请选择包含 python 和 backend 的根目录，V4 请选择包含 runtime 和 app 的根目录。')


def candidates():
    found = []
    for parent in (ROOT.parent, ROOT, Path(r'D:\Software\LrodoriTTS')):
        for path in [parent/'Irodori TTS Desktop', parent/'Irodori-TTS-Desktop', *parent.glob('Irodori-TTS-Desktop-*/Irodori-TTS-Desktop')]:
            try:
                ver = runtime(path)[0]
            except ValueError:
                continue
            found.append(dict(version=ver, path=str(path)))
    return found


def resolve_model(key, folders):
    names = files(key)
    repo = 'models--Aratako--'+repository(key)
    for folder in folders:
        for root in (folder/'huggingface/hub', folder/'hub', folder):
            snapshots = root/repo/'snapshots'
            for loc in [snapshots/PINS[key][0], *snapshots.glob('*'), root/repository(key), root]:
                if all((loc/f).is_file() and (loc/f).stat().st_size == size for f,size,_ in names):
                    return loc/names[0][0]


def bundled(version):
    return ROOT/'runtime/tts'/version


def inspect():
    prefs = env.prefs()
    root = Path(prefs['ttsRuntime']) if prefs.get('ttsRuntime') else None
    if root:
        selected = inspect_runtime(root, prefs)
        if selected['python']:
            return selected
    # Resolve relative to the current installation, including after a portable move.
    # Prefer V5 on first launch, but support a V4-only model download.
    preferred = 'v4.1' if prefs.get('ttsModel') in MODELS['v4.1'] else 'v5'
    first = None
    for version in dict.fromkeys((preferred, *MODELS)):
        for path in (prefs.get('ttsRuntimes', {}).get(version), bundled(version)):
            if not path:
                continue
            state = inspect_runtime(Path(path), prefs, version)
            if not state['python'] or state['version'] != version:
                continue
            if state['ready']:
                return state
            first = first or state
            break
    return first or inspect_runtime(root, prefs, preferred)


def inspect_runtime(root, prefs, version='v5'):
    dest = Path(prefs.get('ttsFolder', ROOT/'resources/tts'))
    python, script = None, None
    if root:
        try:
            version, python, script = runtime(root)
        except ValueError:
            pass
    roots = [dest]
    if root:
        roots.append(root/'resources')
    layers = [dest/('pytorch-'+version), dest/'pytorch', dest]
    if python:
        layers.extend([root/'resources/pytorch', python.parent/'Lib/site-packages'])
    if version=='v4.1':
        layers.append(ROOT/'runtime/engines/cu128')
    abi = 'cp312' if version=='v5' else 'cp310'
    layer = next((p for p in layers if (p/f'torch/_C.{abi}-win_amd64.pyd').is_file() and
                  (p/'torch/lib/torch_cpu.dll').is_file() and
                  (p/'torch/lib/torch_cuda.dll').is_file() and
                  (p/'torchaudio/__init__.py').is_file()), None)
    paths = {'torch':layer}
    assets = {'torch':sum(w[1] for w in WHEELS[version])}
    for key in ('codec', *MODELS[version]):
        paths[key] = resolve_model(key, roots)
        assets[key] = sum(f[1] for f in files(key))
    default = prefs.get('ttsModel')
    if default not in MODELS[version] or not paths[default]:
        default = next((key for key in MODELS[version] if paths[key]), version)
    ready = bool(python and layer and paths['codec'])
    disk = next((p for p in (dest,*dest.parents) if p.is_dir()),None)
    free = shutil.disk_usage(disk).free if disk else 0
    return dict(version=version, root=root, folder=dest, free=free, python=python, script=script,
                bundled=bool(python and root == bundled(version)),
                paths=paths, sizes=assets, model=default, ready=ready and bool(paths[default]),
                training=ready and bool(paths[version]) and (script.parent/'train.py').is_file())


def runtimes(state):
    """Keep discovery independent of model readiness, including installs missing a training base."""
    found = {state['version']: state} if state.get('python') else {}
    root = state.get('root')
    if not root or not state.get('python'):
        return found
    prefs = env.prefs()
    siblings = root.parent.parent if (root.name == 'Irodori-TTS-Desktop'
               and root.parent.name.startswith('Irodori-TTS-Desktop-')) else root.parent
    roots = [Path(p) for p in prefs.get('ttsRuntimes', {}).values()]
    if not state.get('bundled'):
        roots.extend([siblings/'Irodori TTS Desktop', siblings/'Irodori-TTS-Desktop',
                      *siblings.glob('Irodori-TTS-Desktop-*/Irodori-TTS-Desktop')])
    roots.extend(bundled(version) for version in MODELS if version not in found)
    for path in dict.fromkeys(roots):
        if path == root:
            continue
        try:
            version = runtime(path)[0]
        except ValueError:
            continue
        if version not in found:
            found[version] = inspect_runtime(path, prefs)
    return found


def for_version(version):
    if version not in ('v5','v4.1'):
        raise ValueError('无效的环境版本')
    primary = inspect()
    if primary['version'] == version:
        return primary
    alt = runtimes(primary).get(version)
    if alt:
        return alt
    return inspect_runtime(None, env.prefs(), version)


def alternatives(state):
    if '_alternatives' not in state:
        state['_alternatives'] = {key: alt for version, alt in runtimes(state).items()
                                  if version != state['version'] and alt['ready']
                                  for key in MODELS[version] if alt['paths'][key]}
    return state['_alternatives']


def for_model(state, key):
    if isinstance(key, str) and key not in MODELS[state['version']] and key in PINS:
        return alternatives(state).get(key, state)
    return state


def process_env(info):
    root = info['root']
    return {**os.environ,'PYTHONPATH':str(info['paths']['torch']),'PYTHONNOUSERSITE':'1',
            'PYTHONDONTWRITEBYTECODE':'1','HF_HOME':str(root/'resources/huggingface'),
            'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1','HF_HUB_DISABLE_TELEMETRY':'1',
            'PATH':str(ROOT/'runtime/ffmpeg')+os.pathsep+os.environ['PATH']}


def verify_models(info):
    for key, path in info['paths'].items():
        if key=='torch' or not path:
            continue
        root = path.parent.parent if key.endswith('-int8') else path.parent
        for name, _, sha in files(key):
            if not env.valid(root/name,sha):
                raise ValueError('模型文件校验失败 · '+str(root/name))


def validate(info):
    if not info['python'] or not info['paths']['torch']:
        raise ValueError('请先配置 Irodori 运行目录和 PyTorch')
    cmd = [str(info['python']), '-X', 'utf8', '-c',
           'import torch, torchaudio, irodori_tts.inference_runtime;'
           'assert torch.cuda.is_available(), "CUDA unavailable";print(torch.__version__,torch.cuda.get_device_name(0))']
    p = subprocess.run(cmd, env=process_env(info), cwd=info['script'].parent, capture_output=True,
                       timeout=150, creationflags=subprocess.CREATE_NO_WINDOW)
    if p.returncode:
        raise ValueError('环境验证失败，请核对驱动和依赖。'+p.stderr.decode('utf8','replace')[-320:])
    return p.stdout.decode('utf8','replace').strip().splitlines()[-1]


def install_torch(info, source, mirror):
    ver, dest = info['version'], info['folder']
    target = dest/('pytorch-'+ver)
    if target.exists():
        raise ValueError('已有同名环境，请更换资源目录')
    with tempfile.TemporaryDirectory(dir=dest) as temp:
        for name,_,sha in WHEELS[ver]:
            env.report(msg=('导入 ' if source else '下载 ')+name, done=0, total=0)
            url = mirror+'/cu128/'+name.replace('+','%2B')
            wheel = env.fetch([url], dest/'wheels'/name, sha, source/name if source else None)
            env.report(msg='解压计算环境', done=0, total=0)
            with zipfile.ZipFile(wheel) as z:
                for member in z.infolist():
                    if env.cancel.is_set():
                        raise InterruptedError()
                    z.extract(member,temp)
        env.report(msg='验证 PyTorch 和 CUDA', done=0,total=0)
        if info['python']:
            validate({**info,'paths':{'torch':Path(temp)}})
        if env.cancel.is_set():
            raise InterruptedError()
        Path(temp).rename(target)


def install(key, source=None, mirror=False, info=None):
    info = info or inspect()
    if key not in info['sizes'] or (source and key!='torch'):
        raise ValueError('请选择匹配的组件')
    if info['paths'].get(key):
        raise ValueError('已找到本地组件，无需重复安装')
    if info['free'] < info['sizes'][key]+(6500000000 if key=='torch' else 0):
        raise ValueError('资源目录空间不足')
    dest = info['folder']
    env.cancel.clear()
    env.transfer = dict(state='running',msg='准备生成环境',done=0,total=0,scope='tts')

    def run():
        try:
            dest.mkdir(parents=True,exist_ok=True)
            if key == 'torch':
                install_torch(info,source,'https://mirrors.aliyun.com/pytorch-wheels' if mirror else 'https://download.pytorch.org/whl')
            else:
                host = 'https://hf-mirror.com' if mirror else 'https://huggingface.co'
                repo, revision = repository(key), PINS[key][0]
                folder = dest/'huggingface/hub'/('models--Aratako--'+repo)/'snapshots'/revision
                for name,_,sha in files(key):
                    if env.cancel.is_set():
                        raise InterruptedError()
                    env.report(msg='下载 '+repo+' · '+name,done=0,total=0)
                    env.fetch([f'{host}/Aratako/{repo}/resolve/{revision}/{name}'],folder/name,sha)
            env.report(state='done',msg='生成组件已校验并配置')
        except InterruptedError:
            env.report(state='error',msg='已暂停，再次下载可继续')
        except Exception as exc:
            env.report(state='error',msg=str(exc)[:440])
    threading.Thread(target=run,daemon=True).start()
