"""A cover references one separation and keeps a mix per lead, without duplicating audio."""
import threading
import uuid
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException

import rvc
import song
from common import DATA, load, save
from rvc import check

router = APIRouter(prefix='/api/cover/projects')
INDEX = DATA/'cover-projects.json'
lock = threading.Lock()
LEVELS = {
    'voice': (-36, 12), 'backing': (-36, 12), 'instrumental': (-36, 12),
    'compression': (0, 100), 'reverb': (0, 40), 'offset': (-1000, 1000),
    'body': (-9, 9), 'presence': (-9, 9), 'air': (-9, 9), 'deess': (0, 100),
    'backingOffset': (-1000, 1000), 'backingWidth': (0, 180), 'backingReverb': (0, 40),
}


@router.get('')
def catalog():
    data = load(INDEX, dict(version=1, last='', items={}))
    check(data.get('version') == 1, '无法读取此版本的翻唱工程，请升级应用')
    return data


def relink(key, path, probe):
    with lock:
        file = song.result_dir(key)/'info.json'
        item = load(file)
        track = item.get('track',0)
        check(0 <= track < len(probe['tracks']),'所选文件缺少原音轨')
        check(probe['duration']>0 and abs(item['duration']-probe['duration'])<=.5,
              '与工程时长相差超过 0.5 秒，请选择原文件')
        item.update(sourcePath=str(path),source=path.name)
        save(file,item)
        return dict(source=path.name)


def restore_audio(key, path, req):
    import os
    import shutil
    import tempfile
    import numpy as np
    import soundfile as sf
    from common import SR
    stem, take = req.get('stem'),req.get('take')
    folder = song.result_dir(key)
    if take:
        check(isinstance(take,str) and song.ID.fullmatch(take),'无效的换声编号')
        root, folder = rvc.OUTPUTS, rvc.OUTPUTS/take
        meta = load(folder/'info.json',{})
        check(meta.get('songKey')==key,'换声版本不属于本工程')
        target = folder/'sample.wav'
    else:
        root = song.OUTPUTS
        check(isinstance(stem,str) and stem in song.LABELS and rvc.valid_file(folder/(stem+'.json')),
              '找不到原分轨记录')
        meta = load(folder/'info.json')
        target = folder/(stem+'.wav')
    check(folder.resolve()==root.resolve()/folder.name and not target.exists() and not target.is_symlink(),
          '原位置已存在文件或目录异常，已取消恢复')
    check(path.suffix.lower()=='.wav','请选择原始 WAV 文件')
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        copy = Path(temp)/'audio.wav'
        shutil.copyfile(path,copy)
        try:
            with sf.SoundFile(str(copy)) as audio:
                check(audio.format in ('WAV','WAVEX') and audio.samplerate==meta.get('rate',SR)
                      and abs(audio.frames/audio.samplerate-meta['duration'])<=.011,'采样率或时长与原记录不符')
                if not take:
                    check(audio.channels==2,'请选择原立体声分轨')
                    width = max(1,(audio.frames+999)//1000)
                    peaks = [float(np.max(abs(block))) for block in audio.blocks(blocksize=width)]
                    saved = load(folder/(stem+'.json'))
                    check(len(peaks)==len(saved) and np.allclose(peaks,saved,atol=.0001),'波形与原分轨不符')
        except RuntimeError as exc:
            raise HTTPException(400,'无法读取该录音') from exc
        if os.name=='nt':
            copy.rename(target)
        else:
            os.link(copy,target)
    return dict(restored=target.name)


def result(key, take, backing=False):
    check(isinstance(take, str), '无效的换声编号')
    meta = load(rvc.result_dir(take)/'info.json')
    if backing:
        check(meta.get('songKey') == key and meta.get('stem') == 'backing', '和声版本与本曲不匹配')
    else:
        check(meta.get('songKey') in (None, '', key) and meta.get('stem') != 'backing'
              and meta.get('source') != 'backing.wav', '主唱版本与本曲不匹配')
    return meta


def validate_draft(key, draft, duration):
    check(isinstance(draft, dict) and isinstance(draft.get('levels'), dict)
          and isinstance(draft.get('muted'), dict), '无效的混音设置')
    for field, (low, high) in LEVELS.items():
        value = draft['levels'].get(field)
        check(type(value) in (float, int) and low <= value <= high, '参数超出范围 · '+field)
    check(all(type(draft['muted'].get(k)) is bool for k in ('voice', 'instrumental', 'backing'))
          and type(draft.get('toneEnabled')) is bool and type(draft.get('master', True)) is bool
          and draft.get('format') in ('wav', 'flac', 'mp3'), '无效的静音或导出设置')
    check(type(draft.get('start')) in (float, int) and 0 <= draft['start'] < duration, '试听起点超出曲长')
    if draft.get('backingTake'):
        result(key, draft['backingTake'], backing=True)
    saved = dict(levels={k: draft['levels'][k] for k in LEVELS},
                 muted={k: draft['muted'][k] for k in ('voice', 'instrumental', 'backing')},
                 backingTake=draft.get('backingTake') or '', format=draft['format'],
                 start=draft['start'], toneEnabled=draft['toneEnabled'])
    if 'master' in draft:
        saved['master'] = draft['master']
    if 'loudness' in draft:
        from song_mix import loudness_target
        saved['loudness'] = loudness_target(draft)
    if 'timeline' in draft:
        import mix_timeline
        saved['timeline'] = mix_timeline.validate(draft['timeline'],duration)
    return saved


def existing(data, key, req):
    check(song.ID.fullmatch(key), '无效的工程编号')
    old = data['items'].get(key)
    if req.get('revision') != (old['revision'] if old else ''):
        raise HTTPException(409, '工程已在其他窗口更改，请重新载入')
    return old


@router.post('/{key}')
def update(key: str, req: dict):
    return write(key, req)


def edit_version(record, command, take):
    check(isinstance(command, dict), '无效的工程版本操作')
    versions = record.setdefault('versions', [])
    action = command.get('action')
    if action != 'remove':
        title = command.get('name')
        check(isinstance(title, str) and 1 <= len(title.strip()) <= 60, '版本名称应为 1 至 60 个字符')
    if action == 'save':
        check(take and take in record['drafts'], '请先打开混音调整')
        check(len(versions) < 50, '已保存 50 个版本，请先移除不再需要的版本')
        versions.insert(0, dict(id=uuid.uuid4().hex, name=title.strip(), take=take,
                                created=datetime.now().strftime('%Y%m%d_%H%M%S_%f'),
                                draft=record['drafts'][take]))
        return
    entry = next((v for v in versions if v['id'] == command.get('id')), None)
    check(entry, '工程版本不存在')
    if action == 'remove':
        versions.remove(entry)
    else:
        check(action == 'rename', '无效的工程版本操作')
        entry['name'] = title.strip()


def write(key, req, *, keep_selection=False):
    with lock:
        data = catalog()
        old = existing(data, key, req)
        if req.get('remove') is True:
            check(old, '工程不存在')
            del data['items'][key]
            if data['last'] == key:
                data['last'] = ''
            save(INDEX, data)
            return dict(revision='')
        folder = song.result_dir(key)
        meta = load(folder/'info.json')
        record = old or dict(name=Path(meta['source']).stem[:90], take='', drafts={})
        name = req.get('name', record['name'])
        check(isinstance(name, str) and 1 <= len(name.strip()) <= 90, '工程名称应为 1 至 90 个字符')
        take = req.get('take', record['take'])
        if take:
            result(key, take)
        else:
            check(take == '', '无效的主唱版本')
        if 'draft' in req:
            check(take, '请选择主唱版本')
            record['drafts'][take] = validate_draft(key, req['draft'], meta['duration'])
        if 'version' in req:
            edit_version(record, req['version'], take)
        record.update(name=name.strip(), take=record['take'] if old and keep_selection and record['take'] else take, revision=uuid.uuid4().hex,
                      updated=datetime.now().strftime('%Y%m%d_%H%M%S_%f'))
        data['items'][key] = record
        data['last'] = key
        save(INDEX, data)
        response = dict(revision=record['revision'], updated=record['updated'])
        if 'version' in req:
            response['versions'] = record['versions']
        return response


def discard(key, req, live):
    """Only a single, explicitly chosen, unreferenced generated take may be removed."""
    with lock:
        data = catalog()
        check(existing(data, key, req), '请先保存工程')
        song.result_dir(key)
        take = req.get('take')
        check(isinstance(take, str), '请选择换声版本')
        folder = rvc.result_dir(take)
        meta = load(folder/'info.json')
        check(meta.get('songKey') == key and meta.get('id') == take, '只能清理本曲生成的版本')
        check(not any(t.get('kind') in ('rvc','cover_run') and t.get('songKey') == key for t in live),
              '请等待本曲换声任务结束')
        for record in data['items'].values():
            check(not any(take in (v['take'], v['draft'].get('backingTake')) for v in record.get('versions', [])),
                  '该音频仍被工程版本引用，请保留')
            check(record['take'] != take and take not in record['drafts']
                  and not any(d['backingTake'] == take for d in record['drafts'].values()),
                  '该版本已采用或有混音记录，请保留')
        for other in rvc.OUTPUTS.glob('*/info.json'):
            item = load(other)
            check(item.get('ensembleTake') != take, '此和声仍被合唱版本引用，请保留')
            check((item.get('patch') or {}).get('take') != take, '此版本是局部换声的原版，请保留')
        files = list(folder.iterdir())
        check(folder.resolve().parent == rvc.OUTPUTS.resolve() and folder.resolve().name == take
              and {p.name for p in files} == {'sample.wav', 'info.json'}
              and all(p.is_file() and not p.is_symlink() for p in files), '目录包含其他文件，已取消清理')
        (folder/'sample.wav').unlink()
        (folder/'info.json').unlink()
        folder.rmdir()
        return dict(removed=take)
