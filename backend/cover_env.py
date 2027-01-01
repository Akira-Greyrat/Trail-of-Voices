"""Local cover workflow preferences. Inspect paths without importing third-party code."""
import os
import shutil
import sys
import threading
from pathlib import Path

from fastapi import APIRouter, HTTPException

import environment as env
import tts
from common import DATA, ROOT, load, save

router = APIRouter(prefix='/api/cover')
SETTINGS = DATA / 'cover-settings.json'
lock = threading.Lock()
OPTIONS = ('lyrics', 'harmony', 'compare', 'pitch', 'timing', 'mix', 'master')
PRESETS = {'quality': dict.fromkeys(OPTIONS, True),
           'quick': {key: key == 'timing' for key in OPTIONS}}
CHOICES = {'mode': ('quality', 'quick', 'custom'), 'engine': ('seed', 'rvc'),
           'alignment': ('timeline', 'whisper')}
WEIGHTS = ('.ckpt', '.pth', '.pt', '.th', '.safetensors')
FILES = {'vocals': WEIGHTS, 'harmonyModel': WEIGHTS, 'seedModel': WEIGHTS,
         'hubert': ('.pt',), 'rmvpe': ('.pt',)}
FILES['rvcPitch'] = ('.pt',)
FOLDERS = ('runtime', 'seed', 'seedAux', 'seedDeps', 'rvc', 'hubertDir', 'rvcPython', 'pymss')
SONG_MODELS = {
    '368': ('model_bs_roformer_ep_368_sdr_12.9628', None),
    '317': ('model_bs_roformer_ep_317_sdr_12.9755', None),
    'harmony': ('model_mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956', 'config_mel_band_roformer_karaoke'),
    'dry': ('dereverb_mel_band_roformer_anvuew_sdr_19.1729', 'dereverb_mel_band_roformer_anvuew'),
}


def song_models(root, paths):
    """Only pair known PyMSS weights with their matching local configurations."""
    result = {}
    for key, (stem, config) in SONG_MODELS.items():
        override = paths.get('harmonyModel' if key == 'harmony' else 'vocals') if key != 'dry' else None
        if override and Path(override).name == stem + '.ckpt':
            weight = Path(override)
        elif root:
            weight = root/'assets/pymss_weights'/(stem+'.ckpt')
        else:
            continue
        yaml = weight.with_name((config or stem)+'.yaml')
        if valid_file(weight) and valid_file(yaml):
            result[key] = dict(weight=str(weight), config=str(yaml))
    return result


def valid_file(path):
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def first(folder, names):
    return next((folder / name for name in names if valid_file(folder / name)), None)


def references():
    import rvc
    result = {}
    for item in tts.records(tts.VOICES):
        key = item['id']
        if valid_file(tts.directory(tts.VOICES, key) / 'sample.wav'):
            result[key] = item['name']
    if rvc.references_file().is_file():
        paths = settings()['paths']
        for row in rvc.catalog(rvc_files(paths),paths,load(rvc.LIBRARY,{})):
            if row.get('reference'):
                result[row['reference']['id']] = row['name'] + ' · RVC'
    return result


def reference_path(key):
    if key.startswith('rvc_'):
        import rvc
        return rvc.sample_path(key)
    return tts.directory(tts.VOICES,key)/'sample.wav'


def settings():
    saved = load(SETTINGS, {})
    if not env.enabled('rvc'):
        saved = dict(saved, engine='seed')
    return {**{k: saved.get(k, values[0]) for k, values in CHOICES.items()},
            'custom': {**PRESETS['quality'], **saved.get('custom', {})},
            'paths': saved.get('paths', {}), 'voice': saved.get('voice', '')}


def rvc_files(paths):
    root = Path(paths['rvc']) if paths.get('rvc') else next(
        (p for p in sorted((ROOT/'resources').glob('RVC*Nvidia'), reverse=True)
         if valid_file(p/'infer/vc/modules.py')), None)
    modern = bool(root and valid_file(root/'infer/vc/modules.py') and valid_file(root/'infer/hubert.py'))
    fabric = bool(root and valid_file(root/'tools/sts_worker.py') and valid_file(root/'infer/modules/vc/modules.py'))
    python = None
    for base in (paths.get('rvcPython'), root, paths.get('runtime')):
        if base:
            python = first(Path(base), ('runtime/python.exe','python.exe','Scripts/python.exe',
                                        'python/python.exe','.venv/Scripts/python.exe'))
            if python or paths.get('rvcPython'):
                break
    if modern:
        hubert = Path(paths.get('hubertDir', root/'assets/hubert_base'))
        if not (valid_file(hubert/'config.json') and first(hubert, ('pytorch_model.bin','model.safetensors'))):
            hubert = None
    else:
        hubert = Path(paths['hubert']) if 'hubert' in paths else root and first(root, (
            'assets/hubert/hubert_base.pt','hubert_base.pt'))
    pitch_key = 'rvcPitch' if modern else 'rmvpe'
    pitch = Path(paths[pitch_key]) if pitch_key in paths else root and first(root, (
        'assets/rmvpe/rmvpe.pt','rmvpe.pt'))
    if not pitch and paths.get('rmvpe'):
        pitch = Path(paths['rmvpe'])
    return dict(root=root, python=python, hubert=hubert, rmvpe=pitch,
                engine='nvidia' if modern else 'fabric' if fabric else '')


def song_files(paths):
    if paths.get('pymss'):
        return rvc_files({'rvc': paths['pymss']})
    return rvc_files(paths)


def inspect(cfg):
    paths = cfg['paths']
    steps = PRESETS.get(cfg['mode'], cfg['custom'])
    checks = []

    def add(group, key, title, found, hint, optional=False, location=None):
        from cover_download import offer
        if isinstance(found, Path):
            location = found if found.is_dir() else found.parent
        picker = 'folder' if key in FOLDERS else 'coverModel' if key in FILES else ''
        checks.append(dict(group=group, key=key, title=title, ok=bool(found),
                           detail=str(found or hint), picker=picker, optional=optional,
                           location=str(location) if found and location else '',
                           download=None if found else offer(key, files['engine']),
                           selected=paths.get(key, '')))

    def model(group, key, title, hint, detected):
        path = Path(paths[key]) if key in paths else detected
        add(group, key, title, path if path and valid_file(path) else None,
            '文件已失效，请重新选择' if key in paths else hint)

    base = Path(paths['runtime']) if 'runtime' in paths else Path(sys.executable).parent
    python = first(base, ('python.exe', 'Scripts/python.exe', 'python/python.exe',
                          '.venv/Scripts/python.exe', 'runtime/python.exe'))
    seed = cfg['engine'] == 'seed'
    files = rvc_files(paths)
    if seed:
        import seed_vc
        local = seed_vc.files(paths)
        python = local['python']
    else:
        python = files['python']
    add('基础环境', 'runtime' if seed else 'rvcPython', '翻唱 Python' if seed else 'RVC Python',
        python, '选择 Python 或虚拟环境目录')
    packages = []
    if python:
        root = python.parent.parent if python.parent.name.lower() == 'scripts' else python.parent
        packages = [root / 'Lib/site-packages', root]
        if not seed and files.get('root'):
            packages.append(files['root']/'tools')
    media = all(shutil.which(tool) for tool in ('ffmpeg', 'ffprobe'))
    add('基础环境', 'media', 'FFmpeg / FFprobe', '复用内置音频工具' if media else None,
        '请检查 runtime/ffmpeg 目录', location=Path(shutil.which('ffmpeg')).parent if media else None)
    if steps['lyrics'] and cfg['alignment'] == 'whisper':
        add('基础环境', 'asr', 'Whisper small', env.resolve_model('asr'), '请在「分离提取」中配置转写模型')

    def libraries(group, key, label, modules):
        def installed(folder, name):
            return (valid_file(folder/name/'__init__.py') or valid_file(folder/(name+'.py')) or
                    any(folder.glob(name+'.*.pyd')) or valid_file(folder/(name+'.pyd')))
        missing = [name for name in modules if not any(installed(p, name) for p in packages)]
        add(group, key, label, None if missing else ' · '.join(modules),
            '翻唱 Python 缺少 ' + '、'.join(missing),
            location=next((p for p in packages if installed(p, modules[0])), None))

    split = '音轨分离'
    engine = song_files(paths) if 'pymss' in paths else files
    models = song_models(engine['root'], paths)
    if engine['root'] and engine['python'] and valid_file(engine['root']/'tools/pymss/separator.py'):
        add(split, 'pymss', 'PyMSS', engine['root']/'tools/pymss', '')
    else:
        libraries(split, 'pymss', 'PyMSS', ['pymss', 'torch', 'torchaudio'])
        if not checks[-1]['ok']:
            checks[-1]['detail'] = '选择含 tools/pymss 和 Python 的整合包根目录'

    def separation_model(field, title, keys):
        matched = next((models[k] for k in keys if k in models and
                        (not paths.get(field) or models[k]['weight'] == paths[field])), None)
        add(split, field, title, Path(matched['weight']) if matched else None,
            '需要匹配的 PyMSS 权重和同目录 YAML 配置')

    separation_model('vocals', '人声与伴奏', ('368', '317'))
    if steps['harmony']:
        separation_model('harmonyModel', '主唱与和声', ('harmony',))

    key = cfg['engine']
    group = 'Seed-VC' if seed else 'RVC'
    root = Path(paths[key]) if key in paths else None
    if seed:
        root = local['root']
        valid = valid_file(root/'inference.py') and (root/'modules').is_dir()
    else:
        root = files['root']
        valid = root and valid_file(root/'configs/config.py') and (
            files['engine'] or valid_file(root/'infer/modules/vc/modules.py'))
    add(group, key, group + ' 项目目录', root if valid else None,
        '需包含 inference.py 和 modules' if seed else '选择解压后的 NVIDIA 整合包或 RVC-Fabric 目录')
    libraries(group, 'conversion', '换声依赖', ['torch','torchaudio','transformers','librosa','einops','yaml',
              'huggingface_hub','soundfile','numpy','scipy','safetensors','tqdm'] if seed
              else ['transformers' if files['engine']=='nvidia' else 'fairseq', 'faiss', 'librosa',
                    'torch', 'soundfile', 'scipy', 'numpy', 'av', 'ffmpeg', 'parselmouth'])
    if seed:
        add(group,'seedModel','歌声转换模型',local['model'] if valid_file(local['model']) and valid_file(local['config']) else None,
            '选择 44.1 kHz 歌声权重，需同目录配套 YAML')
        add(group,'seedAux','歌声辅助模型',local['assets'] if seed_vc.complete(local['assets'],'seedAux') else None,
            '需要 Whisper small、BigVGAN 和 CAMPPlus')
        add(group,'seedDeps','Seed-VC 扩展依赖',local['deps'] if seed_vc.complete(local['deps'],'seedDeps') else None,
            '下载独立的 Munch、DAC 依赖包')
    else:
        if files['engine']=='nvidia':
            add(group, 'hubertDir', 'HuBERT', files['hubert'], '选择包含 config.json 与模型权重的 hubert_base 目录')
        else:
            model(group, 'hubert', 'HuBERT', '选择 hubert_base.pt', files['hubert'])
    model(group, 'rvcPitch' if not seed and files.get('engine')=='nvidia' else 'rmvpe', 'RMVPE', '选择音高提取模型 rmvpe.pt',
          local['rmvpe'] if seed else files['rmvpe'])
    # Mixing/analysis use the desktop runtime, never the selected conversion Python.
    if steps['pitch'] and not seed and files['engine'] == 'fabric':
        add('精修与混音', 'pitch', '音高校正', None, 'Fabric 仅支持整体升降调，可切换 NVIDIA 整合包', optional=True)
    voices = references() if seed else {}
    if seed and cfg['voice'] and cfg['voice'] not in voices:
        add(group, 'voice', '默认参考音色', None, '参考音频已失效，请重新选择或取消默认音色')
    missing = sum(not c['ok'] and not c['optional'] for c in checks)
    return dict(config=cfg, steps=steps, checks=checks, missing=missing, voices=voices)


@router.get('/info')
def info():
    return describe(settings())


def describe(cfg):
    import seed_vc
    result = inspect(cfg)
    seed = result if cfg['engine']=='seed' else inspect(dict(cfg,engine='seed'))
    result['seedMissing'] = seed_vc.missing(seed)
    result['voices'] = seed['voices']
    return result


@router.post('/open')
def open_location(req: dict):
    location = next((item['location'] for item in info()['checks'] if item['key'] == req.get('key')), '')
    if not location or not Path(location).is_dir():
        raise HTTPException(400, '未找到该组件，请重新检测')
    try:
        os.startfile(location)
    except OSError as exc:
        raise HTTPException(400, '无法打开组件所在目录') from exc
    return dict(folder=location)


@router.post('/setup')
def setup(req: dict):
    key, value = req.get('key'), req.get('value')
    if key == 'engine' and value == 'rvc' and not env.enabled('rvc'):
        raise HTTPException(400, 'RVC 已停用，请在环境配置中启用')
    if not isinstance(key, str):
        raise HTTPException(400, '请选择翻唱配置项')
    with lock:
        cfg = settings()
        if key in CHOICES and value in CHOICES[key]:
            cfg[key] = value
        elif key in OPTIONS and isinstance(value, bool) and cfg['mode'] == 'custom':
            cfg['custom'][key] = value
        elif key == 'voice' and isinstance(value, str) and (not value or value in references()):
            cfg[key] = value
        elif (key in FOLDERS or key in FILES) and isinstance(value, str):
            if value:
                path = Path(value)
                if not path.is_absolute() or not (path.is_dir() if key in FOLDERS else
                        path.suffix.lower() in FILES[key] and valid_file(path)):
                    raise HTTPException(400, '请选择有效的本地目录或匹配的模型文件')
                cfg['paths'][key] = str(path)
            else:
                cfg['paths'].pop(key, None)
        else:
            raise HTTPException(400, '翻唱设置无效，请检查当前模式和选项')
        result = describe(cfg)
        save(SETTINGS, cfg)
        return result
