"""Offline RVC library and queued conversion. Model associations never copy or delete originals."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
import wave

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from common import DATA, ROOT, FF, load, save, safe
import cover_env as cover
from cover_env import valid_file

router = APIRouter(prefix='/api/rvc')
LIBRARY = DATA/'rvc-library.json'
OUTPUTS = DATA/'rvc-outputs'
lock = threading.Lock()
queued_references = set()
CONTROLS = dict(pitch=(0,-24,24), indexRate=(.6,0,1), protect=(.33,0,.5), rms=(.25,0,1))


def preset_file():
    # Keep overrides separate so a scanned voice still follows its detected index and path.
    return LIBRARY.with_name('rvc-presets.json')


def group_file():
    # Grouping a scanned model must not pin its current name or detected index.
    return LIBRARY.with_name('rvc-groups.json')


def pitch_file():
    return LIBRARY.with_name('rvc-pitch.json')


def references_file():
    return LIBRARY.with_name('rvc-references.json')


def reference_path(entry):
    key = entry.get('revision', '')
    check(isinstance(key, str) and re.fullmatch('[0-9a-f]{32}', key), '无效的参考录音')
    return LIBRARY.parent/'rvc-references'/(key+'.wav')


def reference_record(entry):
    if not entry:
        return None
    path = reference_path(entry)
    return entry if not path.is_symlink() and valid_file(path) else None


def parameters(values):
    result = {}
    for name, (default,low,high) in CONTROLS.items():
        value = values.get(name,default)
        check(type(value) in (float,int) and low<=value<=high and (name!='pitch' or int(value)==value),
              '换声参数超出范围')
        result[name] = int(value) if name=='pitch' else value
    return result


def check(condition, message):
    if not condition:
        raise HTTPException(400, message)


def path_key(path):
    return os.path.normcase(os.path.normpath(str(path)))


def song_origin(source):
    """Keep provenance for equal-named stems from different separation runs."""
    import song
    path = Path(source)
    if (path.parent.parent == song.OUTPUTS and song.ID.fullmatch(path.parent.name)
            and path.name in ('vocals.wav','lead.wav','dry.wav','backing.wav')
            and valid_file(path.parent/'info.json')):
        return dict(songKey=path.parent.name, stem=path.stem)
    return {}


def matching_index(path):
    candidates = (path.with_suffix('.index'), path.parent.parent/'indices'/(path.stem+'.index'))
    return next((str(p) for p in candidates if valid_file(p)), '')


def catalog(files, paths, edits):
    models = {}
    root = files['root']
    if root:
        for path in sorted((root/'assets/weights').glob('*.pth')):
            if re.fullmatch(r'tov_\d{8}_\d{6}_\d{6}_e\d+_s\d+\.pth',path.name):
                continue
            if valid_file(path) and not path.name.startswith(('G_', 'D_')):
                models[path_key(path)] = dict(model=str(path), index=matching_index(path), name=path.stem)
    # Keep legacy environment links as library entries only. Each cover chooses its own voice.
    if paths.get('rvcModel'):
        path = Path(paths['rvcModel'])
        models[path_key(path)] = dict(model=str(path), index=paths.get('index', matching_index(path)), name=path.stem)
    for key, record in edits.items():
        if record is None:
            models.pop(key, None)
        else:
            models[key] = record
    presets = load(preset_file(), {})
    groups = load(group_file(), {})
    profiles = load(pitch_file(), {})
    samples = load(references_file(), {})
    return [dict(row, groups=groups.get(key, []), preset=presets.get(key), pitchProfile=profiles.get(key),
                 reference=reference_record(samples.get(key)),
                 exists=valid_file(Path(row['model'])),
                 indexOk=not row['index'] or valid_file(Path(row['index']))) for key,row in models.items()]


def environment():
    cfg = cover.settings()
    paths = cfg['paths']
    files = cover.rvc_files(paths)
    rows = cover.inspect(dict(cfg, engine='rvc'))['checks']
    keys = {'rvcPython','media','rvc','conversion','hubertDir','hubert','rvcPitch','rmvpe'}
    missing = [r['title'] for r in rows if r['key'] in keys and not r['ok']]
    if not cover.env.enabled('rvc'):
        missing = ['RVC 已停用，请在环境配置中启用']
    if files['root'] and not files['engine']:
        missing.append('需使用新版 NVIDIA 整合包或 RVC-Fabric')
    if files['engine']=='fabric' and (files['hubert']!=files['root']/'assets/hubert/hubert_base.pt'
                                     or files['rmvpe']!=files['root']/'assets/rmvpe/rmvpe.pt'):
        missing.append('Fabric 需要项目 assets 下的 HuBERT 和 RMVPE')
    return files, paths, missing, catalog(files,paths,load(LIBRARY,{}))


def epoch_files(model):
    final = Path(model)
    if (not re.fullmatch(r'tov_\d{8}_\d{6}_\d{6}',final.stem) or
            final.parent.name != 'weights' or final.parent.parent.name != 'assets'):
        return {}
    folder = final.parents[2]/'logs'/final.stem/'epochs'
    meta = load(folder/'versions.json',{})
    total = meta.get('total')
    if type(total) is not int or not 1 <= total <= 1000 or not isinstance(meta.get('saved'),list):
        return {}
    versions = {total:final}
    for n in meta['saved'][:3]:
        if type(n) is int and 0 < n < total:
            path = folder/f'{n}.pth'
            if valid_file(path) and not path.is_symlink():
                versions[n] = path
    return versions


@router.get('/info')
def info():
    files, _, missing, voices = environment()
    for row in voices:
        epochs = epoch_files(row['model'])
        if len(epochs)>1:
            row['epochs'] = list(epochs)
    cfg = cover.settings()
    pitch_enabled = cover.PRESETS.get(cfg['mode'], cfg['custom'])['pitch']
    history = [load(p) for p in sorted(OUTPUTS.glob('*/info.json'), reverse=True) if valid_file(p.parent/'sample.wav')]
    return dict(engine=files['engine'], root=str(files['root'] or ''), voices=voices, missing=missing,
                history=history, auditions=audition_history(),
                correction=35 if pitch_enabled and files['engine']=='nvidia' else 0)


def file_path(value, ext):
    check(isinstance(value,str) and value, '请选择文件')
    path = Path(value)
    check(path.is_absolute() and path.suffix.lower() in ext and valid_file(path), '文件类型不符、为空或已移走')
    return path


@router.post('/packages/import')
def import_package(req:dict):
    import rvc_package
    return rvc_package.handle(rvc_package.import_pack,req)


@router.post('/packages/export')
def export_package(req:dict):
    import rvc_package
    return rvc_package.handle(rvc_package.export_pack,req)


@router.post('/voice')
def voice(req:dict):
    return register_voice(req)


def register_voice(req, *, epoch=None):
    with lock:
        edits = load(LIBRARY,{})
        value = req.get('model')
        check(isinstance(value,str) and value, '请选择角色模型')
        key = path_key(value)
        if req.get('remove') is True:
            check(any(path_key(v['model'])==key for v in environment()[3]), '音色已移除')
            edits[key] = None
            unlink_reference(key)
            for path in (preset_file(), group_file(), pitch_file()):
                records = load(path, {})
                if records.pop(key, None) is not None:
                    save(path, records)
        else:
            model = file_path(value, ('.pth',))
            check(not re.fullmatch(r'[GD]_\d+\.pth',model.name), '请选择导出的推理权重')
            with model.open('rb') as stream:
                check(stream.read(4)==b'PK\x03\x04', '请选择以 PyTorch ZIP 格式保存的 RVC 推理模型')
            index = req.get('index', matching_index(model))
            if index:
                file_path(index, ('.index',))
            name = str(req.get('name') or model.stem).strip()[:90]
            check(name, '请填写音色名称')
            training = (edits.get(key) or {}).get('training')
            if epoch:
                training = dict(version='v2',rate=40000,epoch=epoch)
                if req.get('dataset'):
                    training['dataset'] = req['dataset']
            edits[key] = dict(name=name, model=str(model), index=index or '')
            if training:
                edits[key]['training'] = training
        save(LIBRARY, edits)
    return info()


def registered_model(req):
    model = req.get('model')
    check(isinstance(model,str) and model, '请选择角色模型')
    key = path_key(model)
    row = next((v for v in environment()[3] if path_key(v['model']) == key), None)
    check(row, '音色已移除')
    return row


@router.post('/epoch')
def adopt_epoch(req:dict):
    row = registered_model(req)
    epoch = req.get('epoch')
    versions = epoch_files(row['model'])
    check(type(epoch) is int and epoch in versions and epoch != max(versions), '请选择可用的中间版本')
    path = str(versions[epoch])
    key = path_key(path)
    # Reusing a version must preserve edits to its name, preset and reference.
    if not any(path_key(v['model']) == key for v in environment()[3]):
        name = row['name'][:76] + f' · 第 {epoch} 轮'
        register_voice(dict(model=path, index=row['index'], name=name,
                            dataset=row.get('training',{}).get('dataset')),epoch=epoch)
        with lock:
            for file in (preset_file(), group_file(), pitch_file()):
                records = load(file,{})
                src = path_key(row['model'])
                if src in records and key not in records:
                    records[key] = records[src]
                    save(file, records)
            ref = row.get('reference')
            if ref and valid_file(reference_path(ref)):
                entry = dict(ref, id='rvc_'+uuid.uuid4().hex, revision=uuid.uuid4().hex)
                shutil.copyfile(reference_path(ref), reference_path(entry))
                refs = load(references_file(),{})
                refs[key] = entry
                save(references_file(),refs)
    return dict(model=path)


def unlink_reference(key):
    entries = load(references_file(), {})
    old = entries.pop(key, None)
    if old:
        check(old['id'] not in queued_references, '翻唱队列正在使用该参考录音，请等任务结束再移除')
        save(references_file(), entries)
        reference_path(old).unlink(missing_ok=True)


def sample_path(sample_id):
    check(isinstance(sample_id, str) and re.fullmatch(r'rvc_[0-9a-f]{32}',sample_id), '参考录音编号无效')
    entry = next((item for item in load(references_file(), {}).values()
                  if item['id'] == sample_id), None)
    check(reference_record(entry), '参考录音已移除或丢失')
    return reference_path(entry)


@router.get('/reference/{sample_id}')
def listen_reference(sample_id: str):
    return FileResponse(sample_path(sample_id),media_type='audio/wav',
                        headers={'Cache-Control':'no-store'})


def attach_reference(model, sample, *, automatic=False):
    """Keep a bounded WAV copy, independent of the source and of the model weights."""
    from trial_segments import pitch_profile
    import soundfile as sf
    key = path_key(model)
    entry = dict(revision=uuid.uuid4().hex, name=sample.name, automatic=automatic)
    dest = reference_path(entry)
    dest.parent.mkdir(parents=True, exist_ok=True)
    check(not dest.parent.is_symlink(), '参考录音目录无效')
    try:
        result = subprocess.run(FF+['-i',str(sample),'-map','0:a:0','-t','20','-ac','1','-ar','44100',
                                    '-c:a','pcm_s16le',str(dest)],capture_output=True,timeout=45,
                                creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        check(not result.returncode and valid_file(dest), '无法解码参考录音，请更换文件')
        info = sf.info(str(dest))
        check(info.duration >= 1, '参考录音至少需要 1 秒')
        entry.update(duration=round(info.duration,3), pitch=pitch_profile(dest))
        check(entry['pitch'], '没有检测到稳定音高，请选择清晰的单人干声')
        with lock:
            check(registered_model(dict(model=model))['exists'], '模型已移走')
            entries = load(references_file(), {})
            old = entries.get(key)
            if automatic and reference_record(old) and not old.get('automatic'):
                dest.unlink(missing_ok=True)
                return
            check(not old or old['id'] not in queued_references, '翻唱队列正在使用该参考录音，请等任务结束再更换')
            entry['id'] = old['id'] if old else 'rvc_'+uuid.uuid4().hex
            entries[key] = entry
            save(references_file(), entries)
    except Exception:
        dest.unlink(missing_ok=True)
        raise
    if old:
        reference_path(old).unlink(missing_ok=True)


@router.post('/reference')
def reference(req:dict):
    row = registered_model(req)
    if req.get('remove') is True:
        with lock:
            unlink_reference(path_key(row['model']))
    else:
        sample = file_path(req.get('sample'),('.wav','.flac','.mp3','.aac','.m4a','.ogg','.opus','.wma'))
        attach_reference(row['model'],sample)
    return info()


@router.post('/open')
def open_model(req:dict):
    row = registered_model(req)
    model = file_path(row['model'], ('.pth',))
    os.startfile(str(model.parent))
    return {'ok': True}


@router.post('/groups')
def set_groups(req:dict):
    from voice_packages import labels
    names = labels(req.get('groups'))
    with lock:
        key = path_key(registered_model(req)['model'])
        groups = load(group_file(), {})
        if names:
            groups[key] = names
        else:
            groups.pop(key, None)
        save(group_file(), groups)
    return info()


@router.post('/pitch-profile')
def set_pitch_profile(req:dict):
    from trial_segments import pitch_profile
    profile = None
    if req.get('remove') is not True:
        check(registered_model(req)['exists'], '模型已移走')
        path = file_path(req.get('sample'),('.wav','.flac','.mp3','.aac','.m4a','.ogg','.opus','.wma'))
        profile = pitch_profile(path)
        check(profile, '目标样音缺少稳定音高，请选择一段清晰的单人干声')
    with lock:
        key = path_key(registered_model(req)['model'])
        profiles = load(pitch_file(),{})
        if profile:
            profiles[key] = profile
        else:
            profiles.pop(key,None)
        save(pitch_file(),profiles)
    return info()


@router.post('/preset')
def preset(req:dict):
    with lock:
        row = registered_model(req)
        key = path_key(row['model'])
        presets = load(preset_file(),{})
        if req.get('remove') is True:
            presets.pop(key,None)
        else:
            values = req.get('params')
            check(row['exists'], '模型已移走')
            check(isinstance(values,dict) and values.keys()==CONTROLS.keys(), '请提供完整的换声参数')
            settings = parameters(values)
            check(not settings['indexRate'] or row['indexOk'], '索引已失效，请重新关联或将检索强度设为 0')
            presets[key] = settings
        save(preset_file(),presets)
    return info()


def validate(job, *, pending_source=False):
    check(cover.env.enabled('rvc'), 'RVC 已停用，请在环境配置中启用')
    if not pending_source:
        file_path(job['source'], ('.wav','.mp3','.flac','.ogg','.m4a','.aac','.mp4','.mkv','.mov','.flv',
                                  '.webm','.ts','.avi','.mka'))
    file_path(job['model'], ('.pth',))
    if job.get('epochs'):
        check(job.get('audition') and list(epoch_files(job['model'])) == job['epochs'],
              '训练版本已变动，请刷新后重新试音')
    if job['index'] and job['indexRate']:
        file_path(job['index'], ('.index',))
    check(all(Path(job[k]).exists() for k in ('root','python','hubert','rmvpe')), '运行环境已变更，请重新配置')
    validate_patch(job)


def validate_patch(job):
    if 'patch' in job:
        from song_lyrics import selection
        base, *_ = selection(job['patch'])
        origin = song_origin(job['source'])
        check(job['patch'].get('take') and base.name == 'sample.wav' and origin and
              origin['songKey'] == job['patch']['song'] and origin['stem'] == job['patch'].get('stem'),
              '局部换声需要同曲同分轨的主唱版本')


def prepare(req, *, pending_source=False):
    files, _, missing, voices = environment()
    check(not missing, '请先配置 ' + '、'.join(missing))
    row = next((v for v in voices if v['model']==req.get('model')), None)
    check(row, '请先关联 RVC 音色')
    job = dict({k:str(v) for k,v in files.items()}, name=row['name'], model=row['model'],
               index=row['index'], source=req.get('source'))
    job.update(parameters({**(row.get('preset') or {}), **req}))
    correction = req.get('correction',0)
    check(type(correction) in (float,int) and 0<=correction<=100,'换声参数超出范围')
    job['correction'] = correction
    if not row['index']:
        job['indexRate'] = 0
    check(not job['correction'] or files['engine']=='nvidia', '音高校正仅支持 NVIDIA 整合包')
    if 'patch' in req:
        patch = req['patch']
        check(isinstance(patch, dict), '无效的局部换声范围')
        job['patch'] = {k: patch.get(k) for k in ('song','stem','take','start','end','offset')}
        job['patch']['offset'] = patch.get('offset', 0)
    validate(job, pending_source=pending_source)
    if req.get('audition') is True:
        check(not pending_source and 'patch' not in job, '试音需要独立的人声录音')
        job['audition'] = True
        if req.get('compareEpochs') is True:
            job['epochs'] = list(epoch_files(job['model']))
            check(len(job['epochs'])>1, '没有可对比的中间版本')
        return dict(kind='rvc', audition=True, text=Path(job['source']).name,
                    label='训练轮次对比' if job.get('epochs') else 'RVC 音色试音', model=row['name'], request=job)
    origin = song_origin(job['source'])
    return dict(kind='rvc', text=Path(job['source']).name, label='局部换声' if 'patch' in job else '离线换声', model=row['name'],
                request=job, **origin)


def audition_history():
    items = []
    for p in sorted((OUTPUTS/'auditions').glob('*/info.json'), reverse=True):
        if not re.fullmatch(r'\d{8}_\d{6}_\d{6}', p.parent.name) or p.parent.is_symlink():
            continue
        meta = load(p,{})
        if meta.get('id') == p.parent.name and valid_file(p.parent/'compare.wav'):
            items.append(meta)
    return items


@router.get('/audition/{key}')
def audition_audio(key:str):
    check(re.fullmatch(r'\d{8}_\d{6}_\d{6}',key), '无效的试音编号')
    folder = OUTPUTS/'auditions'/key
    meta = load(folder/'info.json',{})
    check(meta.get('id') == key and valid_file(folder/'compare.wav'), '试音缓存已清理，请重新试音')
    return FileResponse(folder/'compare.wav', media_type='audio/wav',
                        headers={'X-Comparison':json.dumps(meta['stats'])})


def trim_auditions():
    for item in audition_history()[5:]:
        folder = OUTPUTS/'auditions'/item['id']
        try:
            (folder/'compare.wav').unlink(missing_ok=True)
            (folder/'info.json').unlink(missing_ok=True)
            folder.rmdir()
        except OSError:
            pass  # A player may still have the file open.


def result_dir(key):
    check(re.fullmatch(r'\d{8}_\d{6}_\d{6}',key), '无效的换声编号')
    folder = OUTPUTS/key
    check(valid_file(folder/'info.json') and valid_file(folder/'sample.wav'), '换声结果不存在')
    return folder


@router.get('/audio/{key}')
def audio(key:str):
    return FileResponse(result_dir(key)/'sample.wav',media_type='audio/wav')


@router.post('/result/{key}')
def result(key:str, req:dict):
    folder = result_dir(key)
    if req.get('open'):
        os.startfile(folder)
        return {}
    dest = Path(req.get('path',''))
    check(dest.is_absolute() and dest.is_dir(), '请选择导出目录')
    meta = load(folder/'info.json')
    path = dest/(safe(meta['name']+'_'+Path(meta['source']).stem)+'_'+key+'.wav')
    check(not path.exists(), '此结果已导出到该目录')
    with (folder/'sample.wav').open('rb') as src, path.open('xb') as out:
        shutil.copyfileobj(src,out)
    return dict(path=str(path))

class MediaInterrupted(Exception):
    """The queue explicitly paused or cancelled this process."""


class MediaSession:
    operation = '换声'

    def __init__(self, task):
        self.key = task['attempt']
        self.job = task['request']
        self.progress = dict(percent=2, msg='准备输入人声')
        self.stopped = False
        self.proc = None

    def cancel(self):
        self.stopped = True
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()

    def wait(self):
        try:
            return self.process()
        except MediaInterrupted:
            return dict(state='stopped')

    def on_log(self, line):
        """Optional progress for workers without structured output."""

    def run(self, command, **kwargs):
        if self.stopped:
            raise MediaInterrupted()
        with subprocess.Popen(command, creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              encoding='utf8',errors='replace', **kwargs) as proc:
            self.proc = proc
            if self.stopped:
                self.cancel()
            detail = ''
            result = None
            for line in proc.stdout:
                line = line.strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    self.on_log(line)
                    detail = line[-350:]
                    continue
                if not isinstance(msg,dict):
                    continue
                if 'percent' in msg:
                    self.progress = self.worker_progress(msg)
                elif msg.get('phase')=='done':
                    result = msg.get('files')
                elif msg.get('phase')=='error':
                    detail = msg.get('message') or '转换失败'
                elif msg.get('phase')=='run':
                    self.progress = self.worker_progress(dict(percent=msg.get('pct',30), msg='正在转换音色'))
            code = proc.wait()
            if self.stopped:
                raise MediaInterrupted()
            if code:
                raise ValueError(detail or self.operation+'进程异常退出')
            return result

    def worker_progress(self, msg):
        return msg

    def worker(self, script, request):
        env = os.environ.copy()
        env['PATH'] = str(Path(self.job['python']).parent)+os.pathsep+env['PATH']
        env.pop('PYTHONPATH',None)
        return self.run([self.job['python'],'-I','-B','-u','-X','utf8',str(script),str(request)],
                        cwd=self.job['root'],env=env)


def splice(base, converted, target, patch, context, source):
    """Keep the base WAV intact outside the selection, including its sample rate."""
    import numpy as np
    import soundfile as sf
    from song_mix import alignment, envelope, analysis

    lag = (alignment(envelope(source), envelope(converted)) or 0)/1000
    offset = patch['offset']/1000
    if base != target:
        shutil.copyfile(base, target)
    with sf.SoundFile(str(target), mode='r+') as audio:
        sr, frames = audio.samplerate, len(audio)
        first = max(0, round((patch['start']-offset)*sr))
        stop = min(frames, round((patch['end']-offset)*sr))
        check(stop-first >= .08*sr, '当前偏移使选区超出主唱范围')
        raw = analysis(['-i',str(converted),'-ac','1','-ar',str(sr),'-f','f32le','pipe:1'])
        samples = np.frombuffer(raw.stdout, dtype='<f4')
        local = first + round((offset-context-lag)*sr)
        if local < 0:
            first -= local
            local = 0
        count = min(stop-first, len(samples)-local)
        check(count >= .08*sr, '换声结果没有覆盖所选范围')
        audio.seek(first)
        old = audio.read(count, dtype='float32', always_2d=True)
        new = samples[local:local+count, None]
        old_rms, new_rms = np.sqrt(np.mean(old**2)), np.sqrt(np.mean(new**2))
        if min(old_rms, new_rms) > .001:
            new = new * np.clip(old_rms/new_rms, .71, 1.41)
        fade = min(round(.025*sr), count//3)
        blend = np.ones((count, 1), dtype='float32')
        blend[:fade,0] = .5-.5*np.cos(np.linspace(0,np.pi,fade))
        blend[-fade:] = blend[:fade][::-1]
        audio.seek(first)
        audio.write(np.clip(old*(1-blend) + new*blend, -1, 1))
    return sr, frames/sr


class Session(MediaSession):

    def __init__(self, task):
        super().__init__(task)
        self.task_id = task.get('id')
        self.target = task.get('preview_target') or OUTPUTS/self.key
        if self.job.get('audition'):
            self.target = OUTPUTS/'auditions'/self.key

    def worker_progress(self, msg):
        epochs = self.job.get('epochs')
        if not epochs:
            return msg
        i = self.version_index
        return dict(percent=int(94*(i+msg['percent']/100)/len(epochs)),
                    msg=f'{i+1}/{len(epochs)} · 第 {epochs[i]} 轮 · '+msg.get('msg','正在转换音色'))

    def compare(self, original, converted, final, duration):
        import song_mix
        self.progress = dict(percent=95, msg='对齐原声与换声，匹配响度')
        reference = song_mix.envelope(original)
        offsets = [song_mix.alignment(reference, song_mix.envelope(path)) for path in converted]
        count = round(duration * song_mix.SR)
        tracks = [song_mix.clip(path,0,count,offset or 0) for path,offset in zip(converted,offsets)]
        tracks.append(song_mix.clip(original,0,count,0))
        wav, stats = song_mix.compare_audio(tracks,offsets[0])
        stats['offsets'] = offsets
        ranking = None
        if self.job.get('epochs'):
            import logging
            self.progress = dict(percent=98, msg='比较各轮音色、音高和异常片段')
            def guard():
                if self.stopped:
                    raise MediaInterrupted()
            try:
                import rvc_ranking
                ranking = rvc_ranking.evaluate(self.job,original,converted,tracks,offsets,duration,guard)
            except MediaInterrupted:
                raise
            except Exception:
                logging.exception('RVC checkpoint comparison unavailable')
                ranking = dict(status='failed')
        if self.stopped:
            raise MediaInterrupted()
        (final/'compare.wav').write_bytes(wav)
        save(final/'info.json',dict(id=self.key, taskId=self.task_id, source=Path(self.job['source']).name,
                                     model=self.job['model'], epochs=self.job.get('epochs'), duration=duration, stats=stats,
                                     ranking=ranking))
        final.rename(self.target)
        trim_auditions()
        message = '试音完成，可切换原声与换声'
        if ranking and ranking.get('epoch'):
            message = f"试音完成，推荐先听第 {ranking['epoch']} 轮"
        return dict(state='done',msg=message)

    def convert(self, job, folder, source, target, duration):
        root = Path(job['root'])
        request = folder/'request.json'
        fabric = job['engine']=='fabric'
        if fabric:
            script = root/'tools/sts_worker.py'
            save(request,dict(input=str(source), output=str(folder/'result'), model=job['model'],
                index=job['index'] if job['indexRate'] else '', index_rate=job['indexRate'],
                f0method='rmvpe', pitch=job['pitch'], rms_mix_rate=job['rms'], protect=job['protect'],format='wav'))
        else:
            script = ROOT/'backend/rvc_worker.py'
            save(request,dict(job,input=str(source),output=str(target)))
        self.progress = self.worker_progress(dict(percent=8,msg='加载换声模型'))
        files = self.worker(script, request)
        if fabric:
            check(files and len(files)==1, 'Fabric 未返回单条换声结果')
            produced = Path(files[0]).resolve()
            check(produced.is_relative_to(folder.resolve()), '换声输出路径异常')
            produced.replace(target)
        with wave.open(str(target),'rb') as stream:
            rate = stream.getframerate()
            seconds = stream.getnframes()/rate
            check(seconds>0 and abs(seconds-duration)<max(.5,duration*.05),'输出时长异常，请检查音频')
        return rate,seconds

    def process(self):
        job = self.job
        validate(job)
        self.target.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=self.target.parent) as tmp:
            folder = Path(tmp)
            source, target = folder/'input.wav', folder/'sample.wav'
            patch = job.get('patch')
            trim = []
            if patch:
                context = max(0, patch['start']-.8)
                trim = ['-ss',str(context),'-t',str(patch['end']+.8-context)]
            original = Path(job['source'])
            if job.get('audition'):
                # Preserve the original bandwidth for listening. RVC itself takes 16 kHz mono.
                original = folder/'original.wav'
                self.run(FF+['-i',job['source'],'-map','0:a:0','-t','12','-ar','44100','-ac','1',
                             '-c:a','pcm_s16le',str(original)])
            self.run(FF+trim+['-i',str(original),'-map','0:a:0','-ar','16000','-ac','1','-c:a','pcm_s16le',str(source)])
            with wave.open(str(source),'rb') as stream:
                duration = stream.getnframes()/16000
                if job.get('audition'):
                    check(duration>=1,'请选择至少 1 秒的单人干声进行试音')
                check(duration>=.25,'请使用至少 0.25 秒的人声音频')
            versions = epoch_files(job['model']) if job.get('epochs') else {0:Path(job['model'])}
            takes = []
            for i,weight in enumerate(versions.values()):
                if self.stopped:
                    raise MediaInterrupted()
                self.version_index = i
                output = folder/f'version{i}.wav' if i else target
                rate,seconds = self.convert(dict(job,model=str(weight)),folder,source,output,duration)
                takes.append(output)
            if patch:
                self.progress = dict(percent=95, msg='对齐选区并平滑衔接')
                merged = folder/'merged.wav'
                rate, seconds = splice(result_dir(patch['take'])/'sample.wav', target, merged, patch, context, source)
                target = merged
            if self.stopped:
                return dict(state='stopped')
            final = folder/'published'
            final.mkdir()
            if job.get('audition'):
                return self.compare(original, takes, final, duration)
            target.replace(final/'sample.wav')
            save(final/'info.json', dict(**song_origin(job['source']),id=self.key,taskId=self.task_id,
                 source=Path(job['source']).name, name=job['name'], model=job['model'], patch=patch,
                 pitch=job['pitch'], correction=job.get('correction',0),
                 indexRate=job['indexRate'], protect=job['protect'], rms=job['rms'],
                 duration=round(seconds,2), rate=rate))
            final.rename(self.target)
        return dict(state='done',msg='换声完成')
