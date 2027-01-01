"""Install only the executable speech kits pinned by this build."""
import hashlib
import json
import shutil
import tempfile
import threading
import zipfile
from pathlib import Path

import environment as env
import tts_env

CATALOG = Path(__file__).with_name('speech_packs.json')


def checked_pack(stream):
    catalog = json.loads(CATALOG.read_text('utf8'))
    size = stream.seek(0, 2)
    stream.seek(0)
    if not any(pack['bytes'] == size for pack in catalog.values()):
        raise ValueError('文件大小不匹配，请选择完整的 V5 或 V4.1 运行包 ZIP。')
    digest = hashlib.sha256()
    for block in iter(lambda: stream.read(4 * 1024 * 1024), b''):
        if env.cancel.is_set():
            raise InterruptedError()
        digest.update(block)
        env.report(done=stream.tell(), total=size)
    for version, pack in catalog.items():
        if pack['bytes'] == size and pack['sha256'] == digest.hexdigest():
            return version, pack
    raise ValueError('运行包 SHA-256 校验失败，请重新获取与当前版本匹配的 ZIP。')


def install(source, expected=None):
    # Keep the same file handle from checksum verification through extraction.
    with source.open('rb') as stream:
        version, pack = checked_pack(stream)
        if expected and version != expected:
            raise ValueError('所选 ZIP 属于 '+version.upper()+'，请切换到对应的环境后导入。')
        target = tts_env.bundled(version)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            if tts_env.runtime(target)[0] == version:
                return version, False
            raise ValueError('目标目录已存在，未覆盖已有文件。')
        total = pack['unpacked']
        if shutil.disk_usage(target.parent).free < total + 256 * 1024**2:
            raise ValueError('软件所在磁盘空间不足，请预留至少 1.6 GB。')
        env.report(msg='正在解压语音运行包 · '+version.upper(), done=0, total=total)
        with tempfile.TemporaryDirectory(dir=target.parent, prefix='import-') as temp:
            stage = Path(temp)/'engine'
            stage.mkdir()
            done = 0
            with zipfile.ZipFile(stream) as archive:
                for item in archive.infolist():
                    if env.cancel.is_set():
                        raise InterruptedError()
                    path = Path(item.filename)
                    if path.anchor or '..' in path.parts or ':' in item.filename:
                        raise ValueError('运行包中包含无效路径。')
                    archive.extract(item, stage)
                    done += item.file_size
                    env.report(done=done)
            actual, _, script = tts_env.runtime(stage)
            recipe = 'train_v5_small_lora.yaml' if version == 'v5' else 'train_v4_small_lora.yaml'
            if (done != total or actual != version or not (script.parent/'train.py').is_file()
                    or not (script.parent/'configs'/recipe).is_file()):
                raise ValueError('运行包中的推理或训练文件不完整。')
            # Windows antivirus may temporarily hold newly written executable files.
            for attempt in range(41):
                if env.cancel.is_set():
                    raise InterruptedError()
                try:
                    stage.rename(target)
                    break
                except PermissionError:
                    if attempt == 40 or target.exists():
                        raise
                    env.cancel.wait(.25)
    return version, True


def start(value, download=False, expected=None):
    if download:
        pack = json.loads(CATALOG.read_text('utf8'))[value]
        path = env.base()/'downloads'/pack['name']
    else:
        path = Path(value)
        if not path.is_absolute() or path.suffix.lower() != '.zip' or not path.is_file():
            raise ValueError('请选择语音运行包 ZIP 文件。')
    env.cancel.clear()
    env.transfer = dict(state='running', scope='tts', importing=not download,
                        msg='下载 '+value.upper()+' 运行包' if download else '正在校验运行包 SHA-256',
                        done=0, total=pack['bytes'] if download else 0)

    def run():
        try:
            if download:
                url = 'https://github.com/Akira-Greyrat/Trail-of-Voices/releases/download/v0.7.1/'+pack['name']
                env.fetch([url], path, pack['sha256'])
                env.report(msg='正在校验运行包 SHA-256', importing=True, done=0)
            version, added = install(path, expected)
            if expected and tts_env.for_version(version)['root'] != tts_env.bundled(version):
                tts_env.select_runtime(tts_env.bundled(version))
            msg = ' 运行包已导入' if added else ' 运行包已安装，无需重复导入'
            env.report(state='done', msg=version.upper()+msg, installedVersion=version)
        except InterruptedError:
            env.report(state='error', msg='已停止运行包配置。')
        except Exception as exc:
            env.report(state='error', msg='导入失败 · '+str(exc)[:400] if env.transfer.get('importing')
                       else '运行包下载失败，请检查网络和资源目录或手动导入。')

    threading.Thread(target=run, daemon=True).start()
