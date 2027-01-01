"""Pinned, resumable downloads for the cover environment. Never execute project setup scripts."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import zipfile

from fastapi import HTTPException

import environment as env
import cover_env as cover

RVC = 'https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/e6d0c1a17da07c33557852f9dfa2bd44cc75737d/'
SEED = 'https://huggingface.co/Plachta/Seed-VC/resolve/257283f9f41585055e8f858fba4fd044e5caed6e/'
REV = '51383efd921027683c89e5348211d93ff12ac2a8'
ROOTS = {'rvc': 'RVC20260718Nvidia', 'seed': 'seed-vc-' + REV}
WHEELS = {
    'munch-4.0.0-py2.py3-none-any.whl': ('56/b3/7c69b37f03260a061883bec0e7b05be7117c1b1c85f5212c72c8c2bc3c8c',9950,'71033c45db9fb677a0b7eb517a4ce70ae09258490e419b0e7f00d1e386ecb1b4'),
    'descript_audio_codec-1.0.0-py3-none-any.whl': ('6e/c4/93f7309eb40a9299c59a6637f13c21b08e585c569fee85901ccd55ce00f5',26933,'7ecd1883040613d143494f27f199c11c7053a8a7f9fd2120568c5a98db926e61'),
}
SEED_AUX = {
    'campplus_cn_common.bin':'funasr/campplus/resolve/4fabf087b172c8d3c2e461a824025321bfab0240',
    'whisper-small':'openai/whisper-small/resolve/973afd24965f72e36ca33b3055d56a652f456b4d',
    'bigvgan':'nvidia/bigvgan_v2_44khz_128band_512x/resolve/95a9d1dcb12906c03edd938d77b9333d6ded7dfb',
}
# Relative file name, bytes, SHA-256. Keep weight/config pairs in the same folder.
FILES = {
    'seedDeps': [(name,n,h) for name,(_,n,h) in WHEELS.items()],
    'seedAux': [
        ('campplus_cn_common.bin',28036335,'3388cf5fd3493c9ac9c69851d8e7a8badcfb4f3dc631020c4961371646d5ada8'),
        ('whisper-small/config.json',1967,'e6a2b489da1b5aed65a8eb8d1e7466fa867ad5643a8bc138ba708bd56b2875c4'),
        ('whisper-small/preprocessor_config.json',184990,'9b5cd03a36fbb8a627c64d98a5b5b126ead95a77720723944487311f0110b666'),
        ('whisper-small/model.safetensors',966995080,'1d7734884874f1a1513ed9aa760a4f8e97aaa02fd6d93a3a85d27b2ae9ca596b'),
        ('bigvgan/config.json',1403,'65b7f487bfaf15256056a75f6667ef5f640214c981922a111927873705ea4ddb'),
        ('bigvgan/bigvgan_generator.pt',489041291,'d9fe7ec6bd0b44ed9d66973d5012d8181c1570b01e5c72df51973e241dccd357'),
    ],
    'rvc': [('RVC20260718Nvidia.7z', 7799405386, '278cd7db9c9e86e45b506d70959297b0c56802d6d79d6d6481b2b6b0f925be86')],
    'seed': [(ROOTS['seed']+'.zip', 49003480, '72a27a1d20efec1489041eac2854e3e1c9c23d650ac15900821ad3ab367f0290')],
    'vocals': [
        ('pymss_weights/model_bs_roformer_ep_368_sdr_12.9628.ckpt', 319821424, '97c9e1011924ff647d147b474638c161b80586fd5b9e83fab59cbbb70014bf62'),
        ('pymss_weights/model_bs_roformer_ep_368_sdr_12.9628.yaml', 2273, '105fd8e6a1ef1b038db2aa657a9f9696283d506dbc815bd7134a57aa80ec9f10')],
    'harmonyModel': [
        ('pymss_weights/model_mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt', 456715871, '6603c56e16e85f0eab78d471e43341b789ddc654230b9bcc81a25a8d1457a8c1'),
        ('pymss_weights/config_mel_band_roformer_karaoke.yaml', 1625, '1ad4ebd15653108e9c7d9dc3b989a1a42929a240b78447dffe384067b11de10a')],
    'rmvpe': [('rmvpe.pt', 181184272, '6d62215f4306e3ca278246188607209f09af3dc77ed4232efdd069798c4ec193')],
    'hubert': [('hubert_base.pt', 189507909, 'f54b40fd2802423a5643779c4861af1e9ee9c1564dc9d32f54f20b5ffba7db96')],
    'hubertDir': [
        ('hubert_base/config.json', 1492, '0346950779dfb7f9316fa74ed846e2b8a22a08eedfdc5387b73f327cb1a4a7cf'),
        ('hubert_base/preprocessor_config.json', 225, '7c1976a680fb7acc757cd36fb08eef878fa36c70b4c9d2d595df9c608bbbbf0e'),
        ('hubert_base/pytorch_model.bin', 189206711, 'cc8c20f4b90a520757260197a3ff2505705a7adbd20ad9eeaa4e1a9b38442ef5')],
    'seedModel': [
        ('DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema_v2.pth', 820865494, '42aef93ffe65857c840d270252fa040f7ba04514945ec460f3ac1ac2a96de684'),
        ('config_dit_mel_seed_uvit_whisper_base_f0_44k.yml', 2408, 'ff86f343b08c2def405f075022eeb10dafba23c4eda36d151010f4ca6d7a1a0a')],
}


def package(key):
    return {'pymss': 'rvc', 'rvcPython': 'rvc', 'rvcPitch': 'rmvpe'}.get(key, key)


def offer(key, engine):
    if key == 'rvcPython' and engine == 'fabric':
        return None
    name = package(key)
    if name == 'asr':
        return dict(label='Whisper small', bytes=env.SIZE['asr'])
    if name in FILES:
        label = {'rvc': 'RVC NVIDIA 整合包（含 PyMSS 和 Python）', 'seed': 'Seed-VC 项目源码',
                 'seedAux':'Whisper small、BigVGAN 与 CAMPPlus','seedDeps':'Seed-VC 推理依赖（Munch、DAC）',
                 'seedModel': '44.1 kHz 权重与配置', 'vocals': '人声分离权重与配置',
                 'harmonyModel': '和声分离权重与配置'}.get(name, '模型文件')
        return dict(label=label, bytes=sum(item[1] for item in FILES[name]))


def unpack(archive, stage, name):
    if name == 'seed':
        with zipfile.ZipFile(archive) as z:
            for item in z.infolist():
                if env.cancel.is_set():
                    raise InterruptedError()
                path = Path(item.filename)
                if path.anchor or '..' in path.parts or ':' in item.filename or path.parts[0] != ROOTS[name]:
                    raise ValueError('项目压缩包路径无效')
                z.extract(item, stage)
        return
    tar = Path(os.environ['SystemRoot'])/'System32/tar.exe'
    if not tar.is_file():
        raise ValueError('未找到系统 tar.exe，请手动解压 RVC 整合包后选择目录')
    with subprocess.Popen([str(tar), '-xf', str(archive), '-C', str(stage)],
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                          creationflags=subprocess.CREATE_NO_WINDOW) as proc:
        while proc.poll() is None:
            if env.cancel.wait(.25):
                proc.terminate()
                raise InterruptedError()
        if proc.returncode:
            raise ValueError('RVC 解压失败，请检查磁盘空间，或手动解压已下载的整合包')


def check_project(root, name):
    required = ('inference.py', 'modules') if name == 'seed' else (
        'runtime/python.exe', 'tools/pymss/separator.py', 'infer/vc/modules.py', 'infer/hubert.py', 'configs/config.py')
    if not all((root/p).exists() for p in required):
        raise ValueError('项目目录不完整，未覆盖原有文件，请检查 '+str(root))


def install(name, folder, model_dir=None):
    folder.mkdir(parents=True, exist_ok=True)
    if name in ROOTS:
        target = folder/ROOTS[name]
        if target.exists():
            check_project(target, name)
            return target
    files = []
    for filename, size, sha in FILES[name]:
        if env.cancel.is_set():
            raise InterruptedError()
        dest = (model_dir or folder/('downloads' if name in ROOTS else 'models'))/filename
        if name == 'seedDeps':
            dest = folder/'seed-python'/filename
        if name == 'rvc':
            env.report(msg='正在检查本地 RVC 整合包')
            for parent in dict.fromkeys((cover.ROOT, folder.parent, dest.parent)):
                candidate = next((p for p in parent.glob('RVC*Nvidia.7z')
                                  if p.is_file() and p.stat().st_size == size and env.valid(p, sha)), None)
                if candidate:
                    files.append(candidate)
                    break
            if files:
                break
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.exists() and shutil.disk_usage(dest.parent).free < size + (20 * 1024**3 if name == 'rvc' else 0):
            raise ValueError('资源目录磁盘空间不足，请更换目录或释放空间')
        url = (SEED if name == 'seedModel' else RVC) + filename
        if name == 'seed':
            url = 'https://codeload.github.com/Plachtaa/seed-vc/zip/'+REV
        elif name == 'seedAux':
            url = 'https://huggingface.co/'+SEED_AUX[filename.split('/')[0]]+'/'+Path(filename).name
        elif name == 'seedDeps':
            url = 'https://files.pythonhosted.org/packages/'+WHEELS[filename][0]+'/'+filename
        env.report(msg='下载 '+Path(filename).name, done=0, total=size)
        files.append(env.fetch([url], dest, sha))
    if name in ('seedDeps','seedAux'):
        return files[0].parent
    if name not in ROOTS:
        return files[0].parent if name == 'hubertDir' else files[0]
    if name == 'rvc' and shutil.disk_usage(folder).free < 20 * 1024**3:
        raise ValueError('解压 RVC 整合包请预留 20 GB 可用空间')
    env.report(msg='正在解压 '+ROOTS[name], importing=True, done=0, total=0)
    with tempfile.TemporaryDirectory(dir=folder, prefix='install-') as temp:
        unpack(files[0], Path(temp), name)
        staged = Path(temp)/ROOTS[name]
        check_project(staged, name)
        if env.cancel.is_set():
            raise InterruptedError()
        staged.rename(target)
    return target


def start(key):
    info = cover.info()
    item = next((row for row in info['checks'] if row['key'] == key and row['download']), None)
    if not item:
        raise HTTPException(400, '该组件已存在或没有可用下载，请重新检测')
    if key == 'asr':
        try:
            env.start(['asr'])
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        env.report(scope='cover')
        return env.transfer
    name = package(key)
    folder = env.base()/'cover'
    original = info['config']['paths']
    files = cover.rvc_files(original)
    model_dir = None
    if files['engine'] == 'fabric' and info['config']['engine'] == 'rvc' and key in ('hubert', 'rmvpe'):
        model_dir = files['root']/'assets'/key
    env.cancel.clear()
    env.transfer = dict(state='running', scope='cover', msg='正在准备 '+item['title'], done=0, total=0)

    def run():
        try:
            result = install(name, folder, model_dir)
            if env.cancel.is_set():
                raise InterruptedError()
            target = 'rvc' if name == 'rvc' else key
            if key == 'pymss' and (files['engine'] or original.get('pymss') or original.get('rvc')):
                target = 'pymss'
            elif key == 'rvcPython' and files['engine']:
                target = 'rvcPython'
                result = result/'runtime'
            with cover.lock:
                cfg = cover.settings()
                paths = cfg['paths']
                for field in {target, 'rvcPython', 'rvc', 'pymss'}:
                    if paths.get(field) != original.get(field):
                        raise ValueError('配置已更改，下载结果已保留在 '+str(result))
                paths[target] = str(result)
                if target == 'rvc' and not cover.rvc_files(paths)['python']:
                    paths['rvcPython'] = str(result/'runtime')
                cover.save(cover.SETTINGS, cfg)
            env.report(state='done', msg=item['download']['label']+'已就绪 · '+str(result))
        except InterruptedError:
            env.report(state='error', msg='已停止配置，已下载的文件可在下次复用')
        except ValueError as exc:
            env.report(state='error', msg=str(exc))
        except Exception:
            env.report(state='error', msg='下载或解压失败，请检查网络、资源目录和磁盘空间后重试')

    threading.Thread(target=run, daemon=True).start()
    return env.transfer
