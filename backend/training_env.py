"""Read-only discovery and serial, offline training checks for Irodori."""
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from common import DATA, load, save
import tts_env as engine

KIND = 'training_check'
PROBE = Path(__file__).with_name('training_probe.py').resolve()
REPORT = DATA/'training-check.json'


def selected():
    return engine.env.prefs().get('trainingVersion', 'v5')


def resolve(version=None):
    version = selected() if version is None else version
    if version not in ('v4.1', 'v5'):
        raise ValueError('请选择 V4.1 Small 或 V5 Small 标准版')
    return engine.for_version(version)


def report_file(version):
    return REPORT if version == 'v5' else REPORT.with_name('training-check-v4.json')


def recipe_path(info):
    name = 'train_v5_small_lora.yaml' if info['version']=='v5' else 'train_v4_small_lora.yaml'
    return info['script'].parent/'configs'/name


def embedding_recipe(info):
    if info['version']=='v5' and info.get('script'):
        root = info['script'].parent
        recipe = root/'configs/train_v5_small_speaker_inversion.yaml'
        if recipe.is_file() and (root/'irodori_tts/speaker_inversion.py').is_file():
            return recipe


def describe(info):
    paths = info['paths']
    v5 = info['version'] == 'v5'
    root = info['script'].parent if info['script'] else None
    recipe = recipe_path(info) if root else None
    trainer = root/'train.py' if root else None
    items = []
    signature = []

    def row(label, hint, *files):
        ok = all(p and p.is_file() for p in files)
        items.append(dict(label=label, ok=ok, path=str(files[0]) if ok else '', hint=hint))
        for p in files:
            if p and p.is_file():
                stat = p.stat()
                signature.append((str(p), stat.st_size, stat.st_mtime_ns))

    row('Python 3.12 · Irodori v5' if v5 else 'Python 3.10 · Irodori v4', '在「生成与训练」切换到对应版本，在「语音运行包」一行下载或导入。', info['python'])
    row('训练入口与 LoRA 配置', '检查对应版本运行目录中的 train.py 和训练配置。', trainer, recipe)
    layer = paths['torch']
    row('PyTorch · CUDA', '选择已有计算环境或从本地导入匹配的 WHL。',
        layer/'torch/lib/torch_cuda.dll' if layer else None,
        layer/'torchaudio/__init__.py' if layer else None)
    model = paths.get(info['version'])
    row(info['version']+' Small 标准版与分词器', '训练需要标准版和分词器，INT8 仅用于生成。', model,
        model.parent/'tokenizer/tokenizer.json' if model else None,
        model.parent/'tokenizer/tokenizer_config.json' if model else None)
    row('Semantic DACVAE', '在「生成与训练」的 Semantic DACVAE 一行下载或导入 weights.pth。', paths['codec'])
    if info['python']:
        packages = info['python'].parent/'Lib/site-packages'
        for name in ('peft', 'accelerate', 'transformers', 'yaml', 'safetensors'):
            for folder in (packages, layer):
                if folder:
                    path = folder/name/'__init__.py'
                    if path.is_file():
                        signature.append((str(path), path.stat().st_mtime_ns))
    for source in (PROBE, Path(__file__)):
        signature.append(source.stat().st_mtime_ns)
    key = hashlib.sha256(json.dumps(signature).encode()).hexdigest()
    return dict(version=info['version'], checks=items, ready=engine.env.enabled('irodori') and all(item['ok'] for item in items),
                key=key, free=shutil.disk_usage(DATA).free)


def status():
    info = resolve()
    result = describe(info)
    result['embedding'] = bool(embedding_recipe(info))
    try:
        last = load(report_file(result['version']), {})
    except (OSError, ValueError):
        last = {}
    if result['ready'] and isinstance(last, dict) and last.get('key') == result['key']:
        result['report'] = last
    return result


def reveal(index, version=None):
    items = describe(resolve(version))['checks']
    if type(index) is not int or not 0 <= index < len(items) or not items[index]['ok']:
        raise ValueError('该文件尚未就绪，请重新检测')
    os.startfile(Path(items[index]['path']).parent)


def prepare(info, trial, key=None, version=None):
    if version and version != info['version']:
        raise ValueError('训练版本不匹配')
    state = describe(info)
    if not state['ready']:
        raise ValueError('请先配置训练环境中缺失的文件')
    if key and key != state['key']:
        raise ValueError('运行环境已变化，请重新发起检查')
    if trial and state['free'] < 1024**3:
        raise ValueError('试训练前请在数据目录所在磁盘留出 1 GiB 空间')
    return dict(kind=KIND, label='训练环境', model=info['version']+' Small',
                text='LoRA 一步试训练' if trial else '验证训练环境',
                request=dict(trial=trial, key=state['key'], version=info['version']))


def runtime(info, trial):
    paths = info['paths']
    version = info['version']
    spec = dict(trial=trial, version=version, model=str(paths[version]), codec=str(paths['codec']),
                torch=str(paths['torch']), recipe=str(recipe_path(info)),
                files=[(str(file), sha) for k in (version,'codec')
                       for file, _, sha in engine.model_files(k, paths[k])])
    env = engine.process_env(info)
    env.update(HF_DATASETS_OFFLINE='1', WANDB_MODE='disabled', PYTHONIOENCODING='utf-8')
    for name in ('RANK','WORLD_SIZE','LOCAL_RANK','LOCAL_WORLD_SIZE'):
        env.pop(name, None)
    return spec, env


class Probe:
    """One queue attempt. Only this interpreter owns the CUDA context."""
    def __init__(self, task):
        request = task['request']
        info = resolve(request.get('version','v5'))
        prepare(info, **request)
        self.progress = dict(percent=1, msg='正在启动训练检查')
        self.cancelled = False
        self.report = dict(**request, taskId=task['id'], timestamp=int(time.time()))
        spec, env = runtime(info, request['trial'])
        self.temp = tempfile.TemporaryDirectory(prefix='training-check-', dir=DATA)
        try:
            save(Path(self.temp.name)/'spec.json', spec)
            self.process = subprocess.Popen(
                [str(info['python']), '-B', '-X', 'utf8', '-u', str(PROBE), self.temp.name],
                cwd=info['script'].parent, env=env, creationflags=subprocess.CREATE_NO_WINDOW,
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                encoding='utf-8', errors='replace')
        except Exception:
            self.temp.cleanup()
            raise

    def cancel(self):
        self.cancelled = True
        if self.process.poll() is None:
            self.process.terminate()

    def wait(self):
        timeout = threading.Timer(600, self.process.kill)
        timeout.start()
        line = ''
        try:
            with self.process.stdout as stream:
                for text in stream:
                    if text.startswith('TRAIN_CHECK '):
                        item = json.loads(text[len('TRAIN_CHECK '):])
                        self.report.update(item)
                        if 'percent' in item:
                            self.progress = dict(percent=item['percent'], msg=item['msg'])
                    elif text.strip():
                        line = text.strip()[-300:]
            code = self.process.wait()
            if self.cancelled:
                return dict(state='stopped', msg='训练检查已停止')
            if code or not self.report.get('passed'):
                self.report.update(passed=False, msg=self.report.get('error') or
                                   '检查进程异常退出或超时，请检查内存及驱动。' + line)
            save(report_file(self.report.get('version','v5')), self.report)
            return dict(state='done' if self.report['passed'] else 'error', msg=self.report['msg'])
        finally:
            timeout.cancel()
            if self.process.poll() is None:
                self.process.kill()
                self.process.wait()
            self.temp.cleanup()
