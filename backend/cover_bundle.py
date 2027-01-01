"""Portable local mixes. Archive member names are identifiers, never output paths."""
import json
import math
from pathlib import Path
import shutil
import tempfile
import threading
import uuid
import zipfile
import zlib

from fastapi import HTTPException
import numpy as np
import soundfile as sf

import cover_projects as projects
import cover_run
import rvc
import song
import song_lyrics
from common import SR, load, safe, save
from rvc import check

transfer = threading.Lock()
MAX_BYTES = 32 * 1024**3
MAX_JSON = 16 * 1024**2
SCHEMA = 'voice-cover/1'


def label(value, limit=90):
    check(isinstance(value,str) and 0 < len(value.strip()) <= limit and '\0' not in value,
          '工程包中的名称无效')
    return value.strip()


def ident(value):
    check(isinstance(value,str) and song.ID.fullmatch(value),'工程包中的编号无效')
    return value


def media(root, folder, name):
    file = root/ident(folder)/name
    check(file.resolve()==root.resolve()/folder/name and not file.is_symlink() and rvc.valid_file(file),
          '工程音频缺失或路径异常，请先重新关联 · '+name)
    return file


def portable(meta):
    # Inference models, machine-local references and task paths are not portable.
    keys = ('name','stem','patch','pitch','correction','indexRate','protect','rms','engine',
            'diffusion','guidance','singers','segments','ensembleTake','harmonyRegions','repair')
    def clean(obj):
        if isinstance(obj,dict):
            return {k:clean(v) for k,v in obj.items() if k not in
                    ('model','reference','path','song','songKey','taskId') and (k!='source' or v in ('lead','backing'))}
        if isinstance(obj,list):
            return [clean(v) for v in obj]
        return obj
    return clean({k:meta[k] for k in keys if k in meta})


def snapshot(key, req):
    folder = song.result_dir(ident(key))
    record = projects.existing(projects.catalog(),key,req)
    check(record,'请先保存工程')
    info = load(media(song.OUTPUTS,key,'info.json'))
    files = {}
    stems = []
    for stem in song.LABELS:
        if (folder/(stem+'.wav')).exists() or (folder/(stem+'.json')).exists():
            stems.append(stem)
            files['stems/'+stem+'.wav'] = media(song.OUTPUTS,key,stem+'.wav')
    check('instrumental' in stems and set(stems)&{'lead','vocals','dry'},'工程缺少伴奏或人声')
    takes = {}
    for path in rvc.OUTPUTS.glob('*/info.json'):
        if song.ID.fullmatch(path.parent.name) and not path.is_symlink():
            row = load(path)
            if row.get('songKey')==key:
                takes[path.parent.name] = row
    # An offline lead may also have been chosen explicitly.
    for take in [record['take'], *record['drafts'], *(v['take'] for v in record.get('versions',[]))]:
        if take and take not in takes:
            takes[take] = projects.result(key,take)
    for take in takes:
        files['takes/'+take+'.wav'] = media(rvc.OUTPUTS,take,'sample.wav')
    doc = dict(schema=SCHEMA,source=Path(info['source']).name,track=info.get('track',0),
               model=info.get('model') if info.get('model') in ('368','317') else '',stems=stems,project=record,
               takes={k:portable(v) for k,v in takes.items()},
               lyrics=load(folder/'lyrics.json',{}).get('lines',[]))
    # Fail here instead of producing an archive with dangling version references.
    ids = {t:t for t in takes}
    restore_record(doc,key,ids,info['duration'])
    song_lyrics.normalize(doc['lyrics'],info['duration'])
    for t in takes:
        restore_take(doc,t,ids,key,info['duration'],SR)
    return doc, files


def pack(key, req):
    dest = Path(req.get('path',''))
    check(dest.is_absolute() and dest.is_dir(),'请选择导出目录')
    with projects.lock:
        doc,files = snapshot(key,req)
    manifest = json.dumps(doc,ensure_ascii=False,allow_nan=False).encode()
    size = len(manifest)+sum(p.stat().st_size for p in files.values())
    check(len(manifest)<=MAX_JSON and len(files)<=1006 and size<=MAX_BYTES,'工程包超出大小限制')
    check(shutil.disk_usage(dest).free>size+1024**2,'导出目录空间不足')
    prefix = safe(doc['project']['name'])+'_翻唱工程'
    for i in range(1000):
        path = dest/(prefix+('_'+str(i+1) if i else '')+'.zip')
        try:
            out = path.open('xb')
        except FileExistsError:
            continue
        try:
            with out, zipfile.ZipFile(out,'w',allowZip64=True) as z:
                z.writestr('manifest.json',manifest)
                for name,file in files.items():
                    z.write(file,name)
            return dict(path=str(path),takes=len(doc['takes']))
        except Exception:
            path.unlink(missing_ok=True)
            raise
    raise HTTPException(400,'同名工程包过多，请更换目录')


def unpack_wave(z, name, path, stem=False):
    # Only the fixed destination chosen by this program is ever written.
    with z.open(name) as src, path.open('xb') as dest:
        shutil.copyfileobj(src,dest,1024**2)
    with sf.SoundFile(str(path)) as audio:
        check(audio.format in ('WAV','WAVEX') and audio.subtype in ('PCM_16','PCM_24','PCM_32','FLOAT','DOUBLE')
              and 8000<=audio.samplerate<=192000 and
              audio.channels in (1,2) and 0<audio.frames<=86400*audio.samplerate,'工程包音频格式无效')
        if stem:
            check(audio.channels==2 and audio.samplerate==SR,'分轨格式不匹配')
        peaks = []
        frames = 0
        for block in audio.blocks(blocksize=max(1,(audio.frames+999)//1000) if stem else 65536,
                                  dtype='float32'):
            frames += len(block)
            peak = float(np.max(np.abs(block)))
            check(math.isfinite(peak),'工程音频包含无效采样')
            if stem:
                peaks.append(peak)
        check(frames==audio.frames,'工程音频不完整')
        if stem:
            save(path.with_suffix('.json'),peaks)
        return frames/audio.samplerate,audio.samplerate


def read_manifest(z, root):
    entries = z.infolist()
    names = set(z.namelist())
    check(len(names)==len(entries)<=1007 and 'manifest.json' in names and
          z.getinfo('manifest.json').file_size<=MAX_JSON and
          all(e.compress_type in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED) and not e.flag_bits&1
              for e in entries),'工程包目录无效')
    total = sum(e.file_size for e in entries)
    check(total<=MAX_BYTES and shutil.disk_usage(root).free>total+32*1024**2,'工程包过大或可用空间不足')
    doc = json.loads(z.read('manifest.json'))
    check(doc['schema']==SCHEMA,'不支持此翻唱工程包版本')
    stems,takes = doc['stems'],doc['takes']
    check(isinstance(stems,list) and len(stems)==len(set(stems)) and set(stems)<=song.LABELS.keys()
          and 'instrumental' in stems and set(stems)&{'lead','vocals','dry'} and
          isinstance(takes,dict) and len(takes)<=1000,'工程包分轨或版本无效')
    expected = {'manifest.json',*('stems/'+s+'.wav' for s in stems),
                *('takes/'+ident(k)+'.wav' for k in takes)}
    check(names==expected,'工程包存在多余或缺失文件')
    return doc


def restore_record(doc, key, ids, duration):
    old = doc['project']
    def take_id(t,backing=False):
        check(t in ids and (doc['takes'][t].get('stem')=='backing')==backing,'主唱或和声引用无效')
        return ids[t]
    def draft(d):
        backing = d.get('backingTake')
        clean = projects.validate_draft(key,dict(d,backingTake=''),duration)
        if backing:
            clean['backingTake'] = take_id(backing,True)
        return clean
    record = dict(name=label(old['name']),updated=key,revision=uuid.uuid4().hex,
                  take=take_id(old['take']) if old['take'] else '',
                  drafts={take_id(t):draft(d) for t,d in old['drafts'].items()},versions=[])
    check(len(old.get('versions',[]))<=50,'工程版本过多')
    for v in old.get('versions',[]):
        record['versions'].append(dict(name=label(v['name'],60),id=uuid.uuid4().hex,
             created=ident(v['created']),take=take_id(v['take']),draft=draft(v['draft'])))
    return record


def restore_take(doc, t, ids, key, seconds, rate):
    meta = portable(doc['takes'][t])
    stem = meta.get('stem') or next(s for s in ('dry','lead','vocals') if s in doc['stems'])
    check(stem in ('dry','lead','backing','vocals') and stem in doc['stems'],'换声分轨缺失')
    check(meta.get('engine','rvc') in ('rvc','seed'),'换声引擎无效')
    meta.update(id=ids[t],songKey=key,taskId=ids[t],stem=stem,source=stem+'.wav',
                name=label(meta['name'],1024),duration=round(seconds,3),rate=rate)
    for field in ('pitch','indexRate','protect','rms','correction','diffusion','guidance'):
        check(type(meta.get(field,0)) in (int,float) and abs(meta.get(field,0))<=100,'换声参数无效')
    meta.setdefault('pitch',0)
    if meta.get('ensembleTake'):
        other = meta['ensembleTake']
        check(other!=t and doc['takes'][other].get('stem')=='backing','和声关联无效')
        meta['ensembleTake'] = ids[other]
    if meta.get('patch') is not None:
        patch = meta['patch']
        parent = patch['take']
        check(parent!=t and parent in ids and doc['takes'][parent].get('stem')==stem,'局部换声原版缺失')
        check(0<=patch['start']<patch['end']<=86400 and abs(patch['offset'])<=1000,'局部换声区间无效')
        patch.update(song=key,stem=stem,take=ids[parent])
    if 'repair' in meta:
        regions = meta['repair']['regions']
        check(meta.get('patch') and isinstance(regions,list) and len(regions)<=800 and
              all(0<=r['start']<r['end']<=86400 and isinstance(r.get('controls',{}),dict)
                  for r in regions),'修复区间无效')
        meta['repair']['take'] = meta['patch']['take']
    for prop in ('segments','harmonyRegions'):
        if prop in meta:
            check(isinstance(meta[prop],list) and len(meta[prop])<=800,'分段记录异常')
            for row in meta[prop]:
                check(0<=row['start']<row['end']<=86400 and type(row.get('group',0)) is int
                      and -1<=row.get('group',0)<=3,'分段时间或歌手无效')
                if prop=='harmonyRegions':
                    label(row['name'],1024)
                if 'chorus' in row:
                    layer = row['chorus']
                    check(layer['source'] in ('lead','backing') and isinstance(layer['groups'],list)
                          and row['start']<=layer['start']<layer['end']<=row['end']
                          and 1<=len(layer['groups'])<=3 and all(type(i) is int and 0<=i<=3 for i in layer['groups']),
                          '合唱分组无效')
    for group,voice in meta.get('singers',{}).items():
        label(voice['name'],1024)
        check(group in ('0','1','2','3') and type(voice['pitch']) is int,'歌手编号或音调无效')
    return meta


def unpack(source, uid):
    check(source.is_absolute() and source.suffix.lower()=='.zip' and rvc.valid_file(source),'请选择翻唱工程 ZIP')
    song.OUTPUTS.mkdir(parents=True,exist_ok=True)
    rvc.OUTPUTS.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=song.OUTPUTS) as tmp, zipfile.ZipFile(source) as z:
        root = Path(tmp)
        doc = read_manifest(z,root)
        key = uid()
        ids = {t:uid() for t in doc['takes']}
        folder = root/key
        folder.mkdir()
        duration = 0
        for stem in doc['stems']:
            seconds,_ = unpack_wave(z,'stems/'+stem+'.wav',folder/(stem+'.wav'),True)
            check(not duration or duration==seconds,'分轨时长不一致')
            duration = seconds
        check(type(doc['track']) is int and 0<=doc['track']<10000,'输入音轨编号无效')
        save(folder/'info.json',dict(source=Path(label(doc['source'],512)).name,taskId=key,
            model=doc['model'] if doc['model'] in ('368','317') else '',track=doc['track'],
            duration=round(duration,3)))
        if doc['lyrics']:
            song_lyrics.persist(folder/'lyrics.json','',doc['lyrics'],duration,'工程包')
        record = restore_record(doc,key,ids,duration)
        targets = []
        for t,new in ids.items():
            output = root/new
            output.mkdir()
            seconds,rate = unpack_wave(z,'takes/'+t+'.wav',output/'sample.wav')
            save(output/'info.json',restore_take(doc,t,ids,key,seconds,rate))
            targets.append((output,rvc.OUTPUTS/new))
        targets.append((folder,song.OUTPUTS/key))
        # Publish complete directories only after all files and references have passed validation.
        with projects.lock:
            data = projects.catalog()
            check(key not in data['items'] and all(not target.exists() for _,target in targets),'工程编号重复')
            published = []
            try:
                for item,target in targets:
                    item.rename(target)
                    published.append((item,target))
                data['items'][key] = record
                data['last'] = key
                save(projects.INDEX,data)
            except Exception:
                for item,target in reversed(published):
                    target.rename(item)
                raise
    return dict(song=key,name=record['name'],takes=len(ids))


def run(action,*args):
    check(transfer.acquire(False),'已有工程正在导入或打包')
    try:
        return action(*args)
    except HTTPException:
        raise
    except (OSError,ValueError,RuntimeError,TypeError,KeyError,AttributeError,IndexError,
            OverflowError,zipfile.BadZipFile,zlib.error,EOFError) as exc:
        raise HTTPException(400,'工程包或音频无效，请检查文件完整性、目录权限和可用空间') from exc
    finally:
        transfer.release()


def cache_items():
    trials = cover_run.RUNS/'trials'
    if trials.resolve()==cover_run.RUNS.resolve()/'trials':
        for file in trials.glob('*.wav'):
            if not song.ID.fullmatch(file.stem) or file.is_symlink() or not file.is_file():
                continue
            report = load(cover_run.record(file.stem),{})
            if report.get('trial') and report.get('finished'):
                yield [file]
    base = rvc.OUTPUTS/'auditions'
    if base.resolve()==rvc.OUTPUTS.resolve()/'auditions':
        for row in rvc.audition_history():
            folder = base/row['id']
            files = [folder/'compare.wav',folder/'info.json']
            if (folder.resolve()==base.resolve()/row['id'] and set(folder.iterdir())==set(files)
                    and all(p.is_file() and not p.is_symlink() for p in files)):
                yield files


def cache(req):
    items = list(cache_items())
    count = len(items)
    size = sum(p.stat().st_size for files in items for p in files)
    # A confirmation covers only the clips present at the time of the estimate.
    keys = [str(files[0].relative_to(files[0].parents[1])) for files in items]
    if 'clear' not in req:
        return dict(count=count,size=size,keys=keys)
    check(sorted(keys)==sorted(req['clear']),'试音缓存已变化，请重新确认')
    removed = 0
    for files in items:
        try:
            for file in files:
                file.unlink()
            removed += 1
            if len(files)>1:
                files[0].parent.rmdir()
        except OSError:
            continue
    return dict(removed=removed,remaining=count-removed,
                expired=[files[0].stem for files in items if len(files)==1 and not files[0].exists()])
