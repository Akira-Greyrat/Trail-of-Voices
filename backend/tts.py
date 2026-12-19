"""Voice library and single-process local synthesis, isolated from the separation interpreter."""
from collections import deque
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import wave
import zipfile
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

import environment as env
import tts_env as engine
from tts_session import Session, identity
from common import DATA, FF, load, save, safe

router = APIRouter(prefix='/api/tts')
VOICES = DATA/'voices'
OUTPUTS = DATA/'generations'
task = {'state':'idle'}
session = expiry = runner = last_done = None
pending = deque()
queued_voices = set()
recent = deque(maxlen=32)
last_id = datetime.min
IDLE_SECONDS = 600
GUARD = False
IDLE_CHOICES = (2, 5, 10, 20, 30, 60)
idle_since = None
release_note = ''
lock = threading.RLock()
flags = subprocess.CREATE_NO_WINDOW


def check(ok, message):
    if not ok:
        raise HTTPException(400, message)


def uid():
    global last_id
    with lock:
        last_id = max(datetime.now(),last_id+timedelta(microseconds=1))
        return last_id.strftime('%Y%m%d_%H%M%S_%f')


def directory(base, key):
    check(isinstance(key,str) and re.fullmatch(r'\d{8}_\d{6}_\d{6}',key), '编号无效')
    path = base/key
    check((path/'info.json').is_file(),'记录不存在')
    return path


def records(base):
    return [load(p) for p in sorted(base.glob('*/info.json'), reverse=True)]


PROFILES = DATA/'speech-profiles.json'


@router.post('/profile')
def save_profile(req:dict):
    version = req.get('version')
    voice = req.get('voice','')
    check(version in ('v5','v4.1'),'版本无效')
    with lock:
        if voice:
            directory(VOICES,voice)
        check(isinstance(voice,str),'音色编号无效')
        profile = {key:req[key] for key in ('cfgText','cfgSpeaker','cfgStyle','cfgVoice','cfgTag',
                   'steps','seed','seconds','scale') if type(req.get(key)) in (int,float)}
        refs = req.get('references',[])
        check(isinstance(refs,list) and len(refs)<=20 and all(isinstance(p,str) and Path(p).is_absolute()
              for p in refs),'参考文件列表无效')
        profile.update(references=refs,style=str(req.get('style',''))[:300],
                       voiceCaption=str(req.get('voiceCaption',''))[:300],
                       describe=version=='v5' and req.get('describe') is True)
        if req.get('model') in (version,version+'-int8'):
            profile['model'] = req['model']
        data = load(PROFILES,{})
        group = data.setdefault(version,{})
        group['selected'] = voice
        group[voice or 'base'] = profile
        save(PROFILES,data)
    return {}


@router.get('/info')
def info():
    # Capture the completion cursor before reading history so a concurrent write
    # is either included here or picked up by the next queue poll.
    state = progress()
    return dict(engine.inspect(), candidates=engine.candidates(), voices=records(VOICES),
                history=records(OUTPUTS), profiles=load(PROFILES,{}), task=state, transfer=env.transfer)


@router.get('/history')
def history(after:str=''):
    return [load(p) for p in sorted(OUTPUTS.glob('*/info.json'),reverse=True)
            if p.parent.name > after]


@router.get('/tags')
def tags():
    return tag_catalog(engine.inspect())


def tag_catalog(state):
    if state.get('version')=='v5' and state.get('root'):
        source = state['root']/'backend/irodori_tts/desktop/tags/dictionary.json'
        try:
            catalog = json.loads(source.read_text('utf-8-sig'))
            return dict(scopes=catalog['scopes'], phrases=catalog['phrases'])
        except (OSError, ValueError, KeyError, TypeError):
            pass
    return {}


def configure(req):
    action, value = req.get('action'), req.get('value')
    state = engine.inspect()
    if action == 'open':
        check(value in (*state['paths'],'root','folder'),'目录类型无效')
        path = state['paths'].get(value) or state.get(value)
        if value=='folder':
            path.mkdir(parents=True,exist_ok=True)
        check(path and path.exists(),'找不到该目录')
        os.startfile(path.parent if path.is_file() else path)
        return {}
    check(not running() and env.transfer['state']!='running','请先等待当前生成或下载完成')
    if action in ('runtime','folder','wheels','model','download'):
        unload()
    if action in ('runtime','folder','wheels'):
        path = Path(value)
        check(path.is_absolute() and path.is_dir(),'请选择已有目录')
        if action == 'runtime':
            engine.runtime(path)
            env.change(ttsRuntime=str(path))
        elif action == 'folder':
            env.change(ttsFolder=str(path))
        else:
            engine.install('torch',path)
    elif action == 'model':
        check(value in (state['version'],state['version']+'-int8') and state['paths'][value],'模型未就绪')
        env.change(ttsModel=value)
    elif action == 'download':
        engine.install(value,mirror=req.get('mirror') is True)
    else:
        raise HTTPException(400,'配置操作无效')
    return info()


@router.post('/verify')
def verify():
    state = engine.inspect()
    check(not running(),'生成中，请稍后检测')
    engine.verify_models(state)
    return {'report':engine.validate(state)}


def audio_import(source, target, start=0, duration=30):
    cmd = FF+['-ss',str(start),'-i',str(source),'-map','0:a:0','-t',str(min(30,duration)),
              '-ar','44100','-ac','1','-c:a','pcm_s16le',str(target)]
    result = subprocess.run(cmd, capture_output=True, timeout=90, creationflags=flags)
    check(not result.returncode and target.is_file(),'无法读取参考音频，请确认格式和音轨')
    with wave.open(str(target),'rb') as fp:
        length = fp.getnframes()/fp.getframerate()
    check(length>=.1,'音频过短，请选择清晰的单人对白')
    return round(length,2)


def import_adapter(source, folder):
    # Import only data files of one PEFT adapter, never scripts or arbitrary archive paths.
    selected = ('adapter_config.json','adapter_model.safetensors','voice.json','irodori_lora_metadata.json')
    dest = folder/'adapter'
    dest.mkdir()
    if source.is_file():
        check(zipfile.is_zipfile(source),'请选择 LoRA ZIP 包或解压后的目录')
        with zipfile.ZipFile(source) as z:
            roots = [x[:-len('adapter_model.safetensors')] for x in z.namelist()
                     if x.split('/')[-1]=='adapter_model.safetensors']
            check(len(roots)==1,'压缩包需包含一套 LoRA 权重，请解压后选择具体目录')
            for name in selected:
                key = roots[0]+name
                if key in z.namelist():
                    check(z.getinfo(key).file_size <= (2_000_000_000 if name.endswith('safetensors') else 1_000_000),'音色文件过大')
                    with z.open(key) as src, (dest/name).open('wb') as out:
                        shutil.copyfileobj(src,out)
    else:
        root = next((p for p in (source,source/'weights',source/'adapter') if (p/'adapter_model.safetensors').is_file()),None)
        check(root,'请选择含 adapter_model.safetensors 的文件夹')
        for name in selected:
            if (root/name).is_file():
                shutil.copyfile(root/name,dest/name)
    cfg = load(dest/'adapter_config.json',{})
    check(cfg.get('peft_type')=='LORA','缺少有效的 LoRA adapter_config.json')
    with (dest/'adapter_model.safetensors').open('rb') as fp:
        size = int.from_bytes(fp.read(8),'little')
        check(0<size<16_000_000 and isinstance(json.loads(fp.read(size)),dict),'权重格式不正确')
    meta = load(dest/'voice.json',{})
    base = meta.get('base',{}).get('id','')
    return str(meta.get('name') or ''),str(base)


def create_voice(req, clip=None, *, trained_base=None):
    name = str(req.get('name','')).strip()[:90]
    kind = req.get('kind','audio')
    check(kind in ('audio','lora'),'音色类型无效')
    source = Path(req.get('path','')) if not clip else clip[0]
    check(source.is_absolute() and source.exists(),'找不到音色来源')
    key = uid()
    folder = VOICES/key
    folder.mkdir(parents=True)
    try:
        base, length = '',0
        if kind=='audio':
            check(source.is_file(),'请选择音频或视频文件')
            length = audio_import(source,folder/'sample.wav',*(clip[1:] if clip else ()))
        else:
            label, base = import_adapter(source,folder)
            if trained_base and not base:
                base = trained_base
                save(folder/'adapter'/'voice.json',dict(name=name,base=dict(id=base)))
            name = name or label
            if source.is_dir():
                preview = next((f for d in ('samples','reference') for f in (source/d).glob('*.wav')),None)
                if preview:
                    length = audio_import(preview,folder/'sample.wav')
        item = dict(id=key,kind=kind,name=name or source.stem,base=base,duration=length,
                    note=str(req.get('note','')).strip()[:300])
        save(folder/'info.json',item)
        return item
    except Exception:
        shutil.rmtree(folder,ignore_errors=True)
        raise


@router.post('/voices')
def add(req:dict):
    return create_voice(req)


@router.post('/voices/{key}/{action}')
def voice_action(key:str,action:str,req:dict):
    with lock:
        folder = directory(VOICES,key)
        item = load(folder/'info.json')
        if action=='edit':
            name = str(req.get('name','')).strip()
            check(0<len(name)<=90,'请填写音色名，最多 90 字')
            item.update(name=name,note=str(req.get('note','')).strip()[:300])
            save(folder/'info.json',item)
        elif action=='archive':
            check(key not in queued_voices and not (running() and task.get('voice')==key) and
                  all(j['record']['voice']!=key for j in pending),'生成队列中正在使用此音色')
            archive = DATA/'archived-voices'
            archive.mkdir(exist_ok=True)
            folder.rename(archive/key)
        elif action=='open':
            os.startfile(folder)
        else:
            raise HTTPException(404)
        return item


@router.get('/audio/{category}/{key}')
def audio(category:str,key:str):
    check(category in ('voices','outputs'),'音频类型无效')
    file = directory(VOICES if category=='voices' else OUTPUTS,key)/'sample.wav'
    check(file.is_file(),'暂无试听音频')
    return FileResponse(file,media_type='audio/wav')


@router.post('/outputs/{key}/{action}')
def output_action(key:str,action:str,req:dict):
    folder = directory(OUTPUTS,key)
    if action=='open':
        os.startfile(folder)
        return {}
    check(action=='export','操作无效')
    dest = Path(req.get('path',''))
    check(dest.is_absolute() and dest.is_dir(),'请选择导出目录')
    meta = load(folder/'info.json')
    target = dest/(safe(meta['voiceName']+'_'+meta['text'][:20])+'_'+uid()+'.wav')
    with target.open('xb') as out, (folder/'sample.wav').open('rb') as src:
        shutil.copyfileobj(src,out)
    return dict(path=str(target))


def running():
    return task['state']=='running'


def resident():
    if session and session.proc.poll() is None and session.loaded:
        return session.model
    return None


def discard():
    """Caller holds lock. Stop a pending idle countdown before replacing a worker."""
    global session, expiry, idle_since, release_note
    idle_since = None
    release_note = ''
    if expiry:
        expiry.cancel()
        expiry = None
    if session:
        session.close()
        session = None


def model_policy():
    with lock:
        seconds = None
        if resident() and not running() and idle_since is not None:
            seconds = max(0, round(IDLE_SECONDS - (time.monotonic()-idle_since)))
        return dict(idleMinutes=IDLE_SECONDS//60, guard=GUARD, remaining=seconds,
                    releaseNote=release_note if not resident() else '')


def set_policy(minutes, guard, persist=True):
    global IDLE_SECONDS, GUARD
    check(type(minutes) is int and minutes in IDLE_CHOICES and type(guard) is bool, '无效的模型驻留设置')
    with lock:
        if persist:
            env.change(modelIdleMinutes=minutes, modelMemoryGuard=guard)
        IDLE_SECONDS, GUARD = minutes*60, guard
        if expiry and not running():
            expiry.cancel()
            schedule_expiry(reset=False)
        return model_policy()


def schedule_expiry(reset=True):
    global expiry, idle_since
    if reset or idle_since is None:
        idle_since = time.monotonic()
    remaining = IDLE_SECONDS - (time.monotonic()-idle_since)
    def expire():
        global release_note
        with lock:
            if expiry is not timer or running():
                return
            if time.monotonic()-idle_since >= IDLE_SECONDS:
                discard()
                release_note = '已按空闲时间释放模型'
                return
        # Query outside the lock. The next request may have reused the model in between.
        stats = env.gpu_stats() if GUARD else None
        with lock:
            if expiry is not timer or running():
                return
            if stats and stats['free'] < 512:
                discard()
                release_note = '可用显存不足 512 MB，已释放空闲模型'
            else:
                schedule_expiry(reset=False)
    delay = min(remaining, 30) if GUARD else remaining
    timer = expiry = threading.Timer(max(.01,delay), expire)
    timer.daemon = True
    timer.start()


def public_job(job):
    record = job['record']
    return dict(id=record['id'], text=record['text'][:90], voice=record['voice'],
                voiceName=record['voiceName'], model=record['model'], steps=record['steps'])


@router.get('/task')
def progress(details:bool=False):
    with lock:
        state = dict(task, resident=resident(), waiting=len(pending), lastDone=last_done)
        if details:
            state.update(pending=[public_job(j) for j in pending], recent=list(recent))
        return state


@router.post('/unload')
def unload():
    with lock:
        check(not running(),'请先停止生成，再释放模型')
        discard()
    return {}


def cancel_current():
    if running() and not task.get('cancelling'):
        task.update(cancelling=True, msg='正在停止生成')
        # Only the queue thread closes pipes and temporary files, after run() exits.
        if session and session.proc.poll() is None:
            session.proc.terminate()


@router.post('/stop')
def stop(req:dict=None):
    req = req or {}
    with lock:
        key = req.get('id')
        if req.get('all') is True:
            for job in list(pending)[-recent.maxlen:]:
                recent.appendleft(dict(public_job(job),state='stopped',msg='已取消'))
            pending.clear()
            cancel_current()
        elif not req or (key and key == task.get('id')):
            cancel_current()
        elif key:
            # A stale click must never stop the following line.
            for job in pending:
                if job['record']['id'] == key:
                    pending.remove(job)
                    recent.appendleft(dict(public_job(job),state='stopped',msg='已取消'))
                    break
        return progress(True)


def shutdown():
    with lock:
        pending.clear()
        cancel_current()
        if not running():
            discard()
        thread = runner
    if thread and thread.is_alive():
        thread.join(timeout=3)


def sampling(req, ver):
    def number(key, default, low, high, name, integer=False):
        value = req.get(key, default)
        check(type(value) in (float,int) and low<=value<=high and (not integer or int(value)==value),
              f'{name}应在 {low} 至 {high} 之间'+('，且为整数' if integer else ''))
        return int(value) if integer else value

    seed = number('seed',-1,-1,2147483647,'种子',True)
    params = dict(seed=secrets.randbelow(2147483648) if seed==-1 else seed,
                  steps=number('steps',40,4,100,'采样步数',True),
                  scale=number('scale',1,.5,2,'时长倍率'),
                  seconds=number('seconds',0,0,60,'指定时长'))
    check(not params['seconds'] or params['seconds']>=.5,'指定时长最短为 0.5 秒')
    args = dict(seed=params['seed'],num_steps=params['steps'])
    if params['seconds']:
        args['seconds'] = params['seconds']
    else:
        args['duration_scale'] = params['scale']
    fields = [('Text','text',3,'文本'),('Speaker','speaker',5,'说话人')]
    if ver=='v5':
        fields += [('Voice','voice',3,'声音描述'),('Style','style',5,'风格'),('Tag','tag',5,'标记')]
    else:
        fields.append(('Style','caption',3,'风格'))
    for key, flag, default, label in fields:
        strength = number('cfg'+key,default,0,10,label+'引导强度')
        params['cfg'+key] = strength
        args['cfg_scale_'+flag] = strength
    return params, args


def convert_references(paths, folder):
    files, remaining = [], 120*44100
    for i, path in enumerate(paths):
        dest = Path(folder)/f'ref-{i}.wav'
        cmd = FF+['-i',path,'-map','0:a:0','-t',str(remaining/44100+1),'-ar','44100','-ac','1','-c:a','pcm_s16le',str(dest)]
        with subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                              creationflags=flags) as converter:
            deadline = time.monotonic()+90
            while converter.poll() is None:
                if task.get('cancelling') or time.monotonic()>=deadline:
                    converter.kill()
                    raise TimeoutError('参考音频转换已停止或超时')
                try:
                    converter.wait(timeout=.2)
                except subprocess.TimeoutExpired:
                    continue
            check(not converter.returncode,'无法读取参考音频，请检查文件格式')
        with wave.open(str(dest),'rb') as fp:
            frames = fp.getnframes()
        check(frames>=.3*44100,'每段参考音频至少需要 0.3 秒')
        remaining -= frames
        check(remaining>=0,'参考音频合计不能超过 120 秒')
        files.append(str(dest))
    return files


def prepare_job(req, state):
    ver, paths = state['version'], state['paths']
    model = req.get('model') or state['model']
    check(state['ready'] and model in (ver,ver+'-int8') and paths[model],'请先到首页配置生成环境和基础模型')
    text = req.get('text')
    style = str(req.get('style','')).strip()
    check(isinstance(text,str) and 0<len(text.strip())<=500 and len(style)<=300,'每条台词需 1 至 500 字，提示词最多 300 字')
    text = text.strip()
    params, args = sampling(req,ver)
    voice = req.get('voice','')
    caption = str(req.get('voiceCaption','')).strip()
    refs = req.get('references',[])
    check(isinstance(refs,list) and len(refs)<=20,'最多选择 20 段参考音频')
    check(not caption or not (voice or refs),'请只选择一种声音来源')
    check(not caption or (ver=='v5' and len(caption)<=300),'声音描述仅适用于 v5，最多 300 字')
    label = '基础音色'
    if caption:
        label = '文字描述'
        args['voice_caption'] = caption
    ref = bool(refs)
    if voice:
        source = directory(VOICES,voice)
        item = load(source/'info.json')
        label = item['name']
        if item['kind']=='lora':
            check(not item['base'] or item['base']==ver+'-small','此 LoRA 与基础模型版本不匹配')
            check(model==ver,'LoRA 请使用标准版基础模型')
            args['lora_adapter'] = str(source/'adapter')
        elif not refs:
            ref = True
            args['ref_wav'] = str(source/'sample.wav')
    elif refs:
        label = Path(str(refs[0])).stem + (f' 等 {len(refs)} 段' if len(refs)>1 else '')
    if ver=='v4.1' and not ref:
        args['no_ref'] = True
    if style:
        args['style_caption' if ver=='v5' else 'caption'] = style
    args['text'] = text
    for path in refs:
        check(isinstance(path,str) and Path(path).is_absolute() and Path(path).is_file(),'参考文件不存在，请重新选择')
    record = dict(voice=voice,voiceName=label,text=text,style=style,model=model,
                  voiceCaption=caption,references=list(refs),**params)
    if caption and req.get('profileVoice'):
        directory(VOICES,req['profileVoice'])
        record['profileVoice'] = req['profileVoice']
    return dict(record=record, args=args, engine=state)


def activate(job):
    global task
    model = job['record']['model']
    task = dict(public_job(job),state='running',started=time.time(),
                msg='正在准备参考音频' if job['record']['references'] else
                    '正在复用模型合成语音' if resident()==model else '正在加载生成模型')


def generate(req):
    global task, runner, expiry
    with lock:
        lines = req.get('lines',[req.get('text')])
        check(isinstance(lines,list) and 1<=len(lines)<=200,'每批可提交 1 至 200 条台词')
        check(len(pending)+len(lines)+int(running())<=500,'队列最多容纳 500 条，请稍后再试')
        state = engine.inspect()
        # Validate the whole batch before publishing any jobs. Each line gets its own seed.
        jobs = [prepare_job(dict(req,text=line),state) for line in lines]
        for job in jobs:
            job['record']['id'] = uid()
        if running():
            pending.extend(jobs)
        else:
            if expiry:
                expiry.cancel()
                expiry = None
            activate(jobs[0])
            pending.extend(jobs[1:])
            try:
                runner = threading.Thread(target=run_queue,args=(jobs[0],),daemon=True)
                runner.start()
            except Exception:
                pending.clear()
                task = dict(state='idle')
                discard()
                raise
        return dict(progress(),accepted=[j['record']['id'] for j in jobs])


class InsufficientVRAM(Exception):
    pass


def acquire_worker(state, model):
    global session
    with lock:
        if task.get('cancelling'):
            return None
        if session and (session.proc.poll() is not None or session.key!=identity(state,model)):
            discard()
        if session:
            return session
    if GUARD:
        stats = env.gpu_stats()
        # Conservative estimate for a cold start, not a hardware requirement.
        estimate = sum(state['paths'][key].stat().st_size for key in (model, 'codec')) // (1024**2) + 512
        if stats and stats['free'] < estimate:
            raise InsufficientVRAM(f"可用显存 {stats['free']/1024:.1f} GB，冷启动预估需 {estimate/1024:.1f} GB。请释放显存后继续队列。")
    with lock:
        if task.get('cancelling'):
            return None
        session = Session(state, model)
        return session


def run_queue(job):
    global task, last_done
    while True:
        record = job['record']
        folder = job.get('destination', OUTPUTS/record['id'])
        error = None
        preload = job.get('preload', False)
        try:
            if preload:
                worker = acquire_worker(job['engine'], record['model'])
                if worker:
                    worker.preload()
            else:
                synthesize(job,folder)
        except Exception as exc:
            error = exc
        with lock:
            if not preload and not error and not task.get('cancelling'):
                try:
                    save(folder/'info.json',record)
                except Exception as exc:
                    error = exc
            if task.get('cancelling'):
                discard()
                result = dict(public_job(job),state='stopped',msg='预加载已停止' if preload else '生成已停止')
                if job.get('created'):
                    shutil.rmtree(folder,ignore_errors=True)
            elif isinstance(error, InsufficientVRAM):
                discard()
                result = dict(public_job(job),state='blocked',msg=str(error))
            elif error:
                discard()
                detail = str(getattr(error, 'detail', error))
                result = dict(public_job(job),state='error',msg=('预加载失败，' if preload else '生成失败，')+detail)
                if not preload:
                    result['log']=str(folder/'synthesis.log')
            elif preload:
                result = dict(public_job(job),state='done',msg='模型已加载')
            else:
                if 'destination' not in job:
                    last_done = record['id']
                result = dict(public_job(job),state='done',msg='已生成')
            recent.appendleft(result)
            if pending:
                job = pending.popleft()
                activate(job)
            else:
                task = result
                if session:
                    schedule_expiry()
                return


def synthesize(job,folder):
    record, request, state = job['record'], job['args'], job['engine']
    model = record['model']
    def update(msg):
        with lock:
            if task.get('cancelling'):
                return
            task['msg'] = '正在合成语音'
            if msg['event']=='step' and msg['total']:
                task['msg'] += f" · {msg['done']} / {msg['total']} 步"
                task['percent'] = round(100*msg['done']/msg['total'])
    worker = acquire_worker(state, model)
    if not worker:
        return
    if record['references']:
        request['ref_wavs'] = worker.references(record['references'],convert_references)
    with lock:
        if task.get('cancelling'):
            return
        task['msg'] = '正在复用模型合成语音' if worker.loaded else '正在加载生成模型'
    folder.mkdir(parents=True)
    job['created'] = True
    reused = worker.loaded
    elapsed = worker.run(folder, request, update)
    wav = folder/'sample.wav'
    check(wav.stat().st_size>44,'生成文件为空')
    result = subprocess.run(['ffprobe','-v','error','-show_entries','format=duration','-of','csv=p=0',str(wav)],
                            capture_output=True,timeout=12,creationflags=flags,check=True)
    record.update(duration=round(float(result.stdout),2),reused=reused,synthesisSeconds=elapsed)
