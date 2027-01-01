"""Portable RVC inference packs. Never deserialize a checkpoint in the desktop process."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
import uuid
import wave
from zipfile import ZipFile, ZIP_STORED, BadZipFile

import rvc
from rvc import check, load, save

LIMITS = {'model.pth': 512 << 20, 'model.index': 2 << 30, 'reference.wav': 4 << 20}
KIND = 'trail-of-voices/rvc'


def transfer(src, dest, limit):
    digest = hashlib.sha256()
    count = 0
    while chunk := src.read(1024*1024):
        count += len(chunk)
        check(count <= limit,'音色包内文件过大')
        digest.update(chunk)
        dest.write(chunk)
    check(count, '音色包内含空文件')
    return digest.hexdigest()


def export_pack(req):
    row = rvc.registered_model(req)
    check(row['exists'] and row['indexOk'],'模型或索引已移走，请重新关联')
    dest = Path(req.get('path') or '')
    check(dest.is_absolute() and dest.is_dir(),'请选择导出目录')
    sources = {'model.pth':Path(row['model'])}
    if row['index']:
        sources['model.index'] = Path(row['index'])
    if row['reference'] and req.get('reference',True) is True:
        sources['reference.wav'] = rvc.reference_path(row['reference'])
    training = row.get('training',{})
    epochs = rvc.epoch_files(row['model'])
    if epochs:
        training = dict(version='v2',rate=40000,epoch=max(epochs))
    meta = dict(kind=KIND, version=1, name=row['name'], groups=row['groups'], preset=row['preset'],
                training=training, files={})
    with tempfile.TemporaryDirectory(dir=dest) as temp:
        path = Path(temp)/'pack.zip'
        with ZipFile(path,'x') as archive:
            for name, source in sources.items():
                with source.open('rb') as src, archive.open(name,'w',force_zip64=True) as out:
                    meta['files'][name] = transfer(src,out,LIMITS[name])
            archive.writestr('manifest.json',json.dumps(meta,ensure_ascii=False,allow_nan=False))
        for i in range(10000):
            target = dest/(rvc.safe(row['name'])+'.rvc'+(f'-{i}' if i else '')+'.zip')
            try:
                # Both operations refuse an existing destination.
                if os.name=='nt':
                    path.rename(target)
                else:
                    os.link(path,target)
            except FileExistsError:
                continue
            return dict(path=str(target), name=row['name'])
        check(False,'同名文件过多，请更换导出目录')


def unpack(path, folder):
    with ZipFile(path) as archive:
        names = set(archive.namelist())
        check(len(names)==len(archive.infolist()) and {'model.pth','manifest.json'} <= names
              and names <= set(LIMITS)|{'manifest.json'},'请选择本应用导出的 RVC 音色包')
        for item in archive.infolist():
            check(item.compress_type == ZIP_STORED and not item.flag_bits & 1 and
                  0 < item.file_size <= LIMITS.get(item.filename,65536),'音色包格式或大小异常')
        meta = json.loads(archive.read('manifest.json'))
        check(isinstance(meta,dict) and meta.get('kind')==KIND and meta.get('version')==1
              and isinstance(meta.get('files'),dict) and set(meta['files'])==names-{'manifest.json'},
              '音色包版本或文件清单无效')
        for name in names-{'manifest.json'}:
            with archive.open(name) as src, (folder/name).open('xb') as out:
                check(transfer(src,out,LIMITS[name])==meta['files'][name], '文件校验失败 · '+name)
    with ZipFile(folder/'model.pth') as weights:
        check(any(n.endswith('/data.pkl') for n in weights.namelist()),'权重格式无效')
    return meta


def sample_entry(path):
    from trial_segments import pitch_profile
    with wave.open(str(path),'rb') as audio:
        check((audio.getframerate(),audio.getnchannels(),audio.getsampwidth())==(44100,1,2)
              and 44100 <= audio.getnframes() <= 20*44100,'参考录音格式无效')
        frames = audio.readframes(audio.getnframes())
        check(len(frames)==audio.getnframes()*2,'参考录音不完整')
    with wave.open(str(path),'wb') as audio:
        audio.setparams((1,2,44100,0,'NONE',''))
        audio.writeframes(frames)
    pitch = pitch_profile(path)
    check(pitch,'参考录音没有稳定音高')
    return dict(id='rvc_'+uuid.uuid4().hex,revision=uuid.uuid4().hex,automatic=False,
                name='参考录音.wav',duration=round(len(frames)/88200,3),pitch=pitch)


def import_pack(req):
    from voice_packages import labels
    source = rvc.file_path(req.get('path'),('.zip',))
    root = rvc.LIBRARY.parent/'rvc-imports'
    root.mkdir(exist_ok=True)
    check(not root.is_symlink() and root.resolve().parent==rvc.LIBRARY.parent.resolve(),'音色包目录异常')
    with tempfile.TemporaryDirectory(dir=root) as temp:
        folder = Path(temp)
        meta = unpack(source,folder)
        name = meta.get('name')
        check(isinstance(name,str) and 0<len(name.strip())<=90,'无效的音色名称')
        groups = labels(meta.get('groups',[]))
        preset = meta.get('preset')
        if preset is not None:
            check(isinstance(preset,dict) and preset.keys()==rvc.CONTROLS.keys(),'换声预设无效')
            preset = rvc.parameters(preset)
        training = meta.get('training')
        if training:
            check(isinstance(training,dict) and training.get('version')=='v2' and
                  training.get('rate')==40000 and type(training.get('epoch')) is int and
                  1<=training['epoch']<=1000,'无效的训练信息')
        sample = folder/'reference.wav'
        entry = sample_entry(sample) if sample.exists() else None
        dest = root/uuid.uuid4().hex
        model = str(dest/'model.pth')
        key = rvc.path_key(model)
        with rvc.lock:
            used = {v['name'] for v in rvc.environment()[3]}
            title = name.strip()
            i = 1
            while title in used:
                i += 1
                title = name.strip()[:80]+f' ({i})'
            row = dict(name=title,model=model,index=str(dest/'model.index') if 'model.index' in meta['files'] else '')
            if training:
                row['training'] = {k:training[k] for k in ('version','rate','epoch')}
            changes = [(rvc.group_file(),groups),(rvc.preset_file(),preset),
                       (rvc.references_file(),entry),(rvc.LIBRARY,row)]
            previous = {}
            ref = None
            dest.mkdir()
            try:
                for item in ('model.pth','model.index'):
                    if item in meta['files']:
                        (folder/item).rename(dest/item)
                if entry:
                    target = rvc.reference_path(entry)
                    target.parent.mkdir(exist_ok=True)
                    check(target.parent.resolve().parent==rvc.LIBRARY.parent.resolve(),'参考录音目录异常')
                    with target.open('xb') as out:
                        ref = target
                        out.write(sample.read_bytes())
                for path, value in changes:
                    if value:
                        old = load(path,{})
                        save(path,{**old,key:value})
                        previous[path] = old
            except Exception:
                for path, old in previous.items():
                    save(path,old)
                if ref:
                    ref.unlink(missing_ok=True)
                for item in ('model.pth','model.index'):
                    (dest/item).unlink(missing_ok=True)
                dest.rmdir()
                raise
        return row


def handle(action,req):
    try:
        return action(req)
    except (BadZipFile,UnicodeError,ValueError,RecursionError,EOFError,wave.Error,RuntimeError,NotImplementedError) as exc:
        raise rvc.HTTPException(400,'音色包损坏或版本不兼容') from exc
    except OSError as exc:
        raise rvc.HTTPException(400,'读写音色包失败，请检查路径、权限和磁盘空间') from exc
