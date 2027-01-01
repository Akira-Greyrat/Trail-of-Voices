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
import tempfile
import voice_packages as packages
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, Response

import environment as env
import tts_env as engine
import qwen_tts as qwen
from tts_session import Session, identity
from common import ROOT, DATA, FF, load, save, safe

router = APIRouter(prefix='/api/tts')
VOICES = DATA/'voices'
BUILTINS = ROOT/'builtin-voices'
BUILTIN_FILES = load(BUILTINS/'manifest.json', {}) if os.getenv('VOICE_STUDIO_PREVIEW') in ('068','069','070','071') else {}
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


def builtin_voice(key):
    files = BUILTIN_FILES.get(key)
    if not files:
        return False
    folder = BUILTINS/key
    if not all((folder/name).is_file() for name in files):
        return False
    # Preserve edits to an existing personal record with the same ID.
    personal = VOICES/key/'info.json'
    return not personal.is_file() or load(personal) == load(folder/'info.json')


def directory(base, key):
    check(isinstance(key,str) and re.fullmatch(r'\d{8}_\d{6}_\d{6}',key), '编号无效')
    if base == VOICES and builtin_voice(key):
        return BUILTINS/key
    path = base/key
    check((path/'info.json').is_file(),'记录不存在')
    return path


def records(base):
    paths = sorted(base.glob('*/info.json'), reverse=True)
    if base != VOICES or not BUILTIN_FILES:
        return [row for p in paths if (row := load(p))]
    bundled = {key: dict(load(BUILTINS/key/'info.json'), builtin=True)
               for key in BUILTIN_FILES if builtin_voice(key)}
    return [load(p) for p in paths if p.parent.name not in bundled] + list(bundled.values())


PROFILES = DATA/'speech-profiles.json'


@router.post('/profile')
def save_profile(req:dict):
    version = req.get('version')
    voice = req.get('voice','')
    check(version in engine.MODELS or version in qwen.MODELS,'版本无效')
    with lock:
        if voice:
            directory(VOICES,voice)
        check(isinstance(voice,str),'音色编号无效')
        profile = {key:req[key] for key in ('cfgText','cfgSpeaker','cfgStyle','cfgVoice','cfgTag',
                   'steps','seed','seconds','scale') if type(req.get(key)) in (int,float)}
        refs = req.get('references',[])
        check(isinstance(refs,list) and len(refs)<=20 and all(isinstance(p,str) and Path(p).is_absolute()
              for p in refs),'参考文件列表无效')
        profile.update(references=refs,autoReference=req.get('autoReference') is not False,
                       style=str(req.get('style',''))[:300],
                       voiceCaption=str(req.get('voiceCaption',''))[:300],
                       describe=version=='v5' and req.get('describe') is True)
        if version in qwen.MODELS:
            check(len(refs) <= 1 and not (refs and voice), '请只选一段参考录音')
            profile = dict(model=version, references=refs, **qwen.parameters(dict(req, model=version)))
        elif req.get('model') in engine.MODELS[version]:
            profile['model'] = req['model']
        data = load(PROFILES,{})
        group = data.setdefault(version,{})
        for key in qwen.MODELS:
            if key in data:
                data[key]['active'] = version == key
        group['selected'] = voice
        group[voice or 'base'] = profile
        save(PROFILES,data)
    # Keep the prompt's vocabulary available for offline editing and subtitle cleanup.
    return dict(scopes=[dict(tag=tag, zh=zh) for tag, zh in [
        ('soft','轻柔'), ('whisper','耳语'), ('slow','放慢'), ('fast','加快'),
        ('forceful','有力'), ('emphasis','强调'), ('stress','重读')]],
        phrases=[dict(category=category, group=group, zh=zh, en=en, common=True)
                 for category, group, entries in [
            ('tone','开心', [('开心','cheerful'), ('兴奋','excited')]),
            ('tone','温柔', [('温柔','gentle'), ('安慰','reassuring')]),
            ('tone','平静', [('平静','calm'), ('平静叙述','calm narration')]),
            ('tone','紧张', [('紧张','nervous'), ('急切','urgent'), ('犹豫','hesitant')]),
            ('tone','生气', [('生气','angry'), ('严厉','stern')]),
            ('tone','低落', [('疲惫','weary'), ('悲伤','sorrowful')]),
            ('tone','惊讶', [('惊讶','surprised'), ('疑惑','puzzled')]),
            ('sound','呼吸', [('叹气','sigh'), ('轻吸气','soft inhale'), ('带气声的吸气','breathy inhale'), ('倒吸气','gasp')]),
            ('sound','笑声', [('轻笑','chuckle'), ('咯咯笑','giggle')]),
            ('sound','哭泣', [('抽泣','sob'), ('吸鼻子','sniffle')]),
            ('sound','发声', [('清嗓','clears throat'), ('咳嗽','cough')]),
            ('pause','停顿', [('短暂停顿','short pause'), ('迟疑','hesitation'), ('长停顿','long pause'), ('戏剧性停顿','dramatic pause')]),
        ] for zh, en in entries])


def primary_reference(source, item):
    for i in range(min(100, 1+len(item.get('extraSamples') or []))):
        wav = source/packages.sample_file(i)
        try:
            with wave.open(str(wav), 'rb') as stream:
                if stream.getframerate() > 0 and stream.readframes(1):
                    return i
        except (OSError, wave.Error, EOFError):
            continue
    return None


@router.get('/info')
def info():
    # Capture the completion cursor before reading history so a concurrent write
    # is either included here or picked up by the next queue poll.
    state = progress()
    voices = records(VOICES)
    for voice in voices:
        if voice['kind'] in ('lora', 'audio'):
            voice['defaultSample'] = primary_reference(directory(VOICES,voice['id']), voice)
    primary = engine.inspect().copy()
    environments = {key: dict(state) for key, state in engine.runtimes(primary).items()}
    routes = {key: state for version, state in environments.items()
              if version != primary['version'] and state['ready']
              for key in engine.MODELS[version] if state['paths'][key]}
    candidates = {key: str(state['root']) for key, state in environments.items()}
    for item in engine.candidates():
        candidates.setdefault(item['version'], item['path'])
    primary['paths'] = {**primary['paths'], **{k:v['paths'][k] for k,v in routes.items()}}
    # Show the component rows even before a runtime has been installed.
    for version in engine.MODELS:
        if version not in environments:
            environments[version] = engine.inspect_runtime(None, env.prefs(), version)
    profiles = load(PROFILES,{})
    multilingual = qwen.info()
    multilingual['active'] = next((k for k in qwen.MODELS if profiles.get(k, {}).pop('active', False)), '')
    if multilingual['active'] == qwen.MODEL:
        multilingual['active'] = multilingual['default']
    if qwen.MODEL in profiles:
        profiles.setdefault(multilingual['default'], profiles[qwen.MODEL])
    return dict(primary, qwen=multilingual, linkedModels={k:v['root'] for k,v in routes.items()},
              environments=environments, candidates=[dict(version=k,path=p) for k,p in candidates.items()],
              voices=[v for v in voices if v['kind']!='embedding'],
              embeddings=[v for v in voices if v['kind']=='embedding'], voiceGroups=groups(voices),
                history=records(OUTPUTS), profiles=profiles, task=state, transfer=env.transfer)


@router.get('/history')
def history(after:str=''):
    with lock:
        return [load(p) for p in sorted(OUTPUTS.glob('*/info.json'),reverse=True)
                if p.parent.name > after]


@router.get('/tags')
def tags():
    return tag_catalog(engine.for_version('v5'))


def tag_catalog(state):
    if state.get('version')=='v5' and state.get('root'):
        source = state['root']/'backend/irodori_tts/desktop/tags/dictionary.json'
        try:
            catalog = json.loads(source.read_text('utf-8-sig'))
            return dict(source='irodori', scopes=catalog['scopes'], phrases=catalog['phrases'],
                        groups=catalog.get('groups', []))
        except (OSError, ValueError, KeyError, TypeError):
            pass
    # Keep the prompt's vocabulary available for offline editing and subtitle cleanup.
    return dict(scopes=[dict(tag=tag, zh=zh) for tag, zh in [
        ('soft','轻柔'), ('whisper','耳语'), ('slow','放慢'), ('fast','加快'),
        ('forceful','有力'), ('emphasis','强调'), ('stress','重读')]],
        phrases=[dict(category=category, group=group, zh=zh, en=en, common=True)
                 for category, group, entries in [
            ('tone','开心', [('开心','cheerful'), ('兴奋','excited')]),
            ('tone','温柔', [('温柔','gentle'), ('安慰','reassuring')]),
            ('tone','平静', [('平静','calm'), ('平静叙述','calm narration')]),
            ('tone','紧张', [('紧张','nervous'), ('急切','urgent'), ('犹豫','hesitant')]),
            ('tone','生气', [('生气','angry'), ('严厉','stern')]),
            ('tone','低落', [('疲惫','weary'), ('悲伤','sorrowful')]),
            ('tone','惊讶', [('惊讶','surprised'), ('疑惑','puzzled')]),
            ('sound','呼吸', [('叹气','sigh'), ('轻吸气','soft inhale'), ('带气声的吸气','breathy inhale'), ('倒吸气','gasp')]),
            ('sound','笑声', [('轻笑','chuckle'), ('咯咯笑','giggle')]),
            ('sound','哭泣', [('抽泣','sob'), ('吸鼻子','sniffle')]),
            ('sound','发声', [('清嗓','clears throat'), ('咳嗽','cough')]),
            ('pause','停顿', [('短暂停顿','short pause'), ('迟疑','hesitation'), ('长停顿','long pause'), ('戏剧性停顿','dramatic pause')]),
        ] for zh, en in entries])


def configure(req):
    action, value = req.get('action'), req.get('value')
    if action == 'open' and value in ('qwenModel', 'qwenBinary'):
        cfg = qwen.info()
        path = (cfg['models'].get(req.get('target', cfg['default']), {}).get('path')
                if value == 'qwenModel' else cfg['binary'])
        check(path, '未找到文件，请重新关联')
        os.startfile(Path(path).parent)
        return {}
    if action == 'audioCppDownload':
        os.startfile(qwen.runtime_url(value, req.get('part')))
        return {}
    if action == 'qwenSource':
        check(value in qwen.CATALOG, '所选模型不存在')
        os.startfile('https://huggingface.co/audio-cpp/audio.cpp-gguf/tree/main/' + qwen.CATALOG[value][1])
        return {}
    if action == 'qwenInstall':
        import audio_cpp_install

        def activate(item, path, target, device):
            with lock:
                qwen.configure(item, str(path), target, installed_device=device)
                if not running() and session and session.model in qwen.MODELS:
                    discard()

        with lock:
            check(not running() and env.transfer['state'] != 'running', '请等待当前生成或下载完成')
            return audio_cpp_install.start(req.get('item'), value, activate)
    if action == 'qwen':
        with lock:
            check(not running(), '请等待当前生成完成')
            check(not (env.transfer['state'] == 'running' and env.transfer.get('multilingual')),
                  '请等待多语种资源安装完成')
            result = qwen.configure(req.get('item'), value, req.get('target'))
            if session and session.model in qwen.MODELS:
                discard()
            return result
    state = engine.for_version(req['version']) if req.get('version') else engine.inspect()
    if action == 'open':
        state = engine.for_model(state, value)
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
    if action in ('asset','resetAsset'):
        check(action=='resetAsset' or isinstance(value,str), '请选择本地文件或目录')
        engine.link_resource(state['version'], req.get('item'), value, reset=action=='resetAsset')
        unload()
    elif action == 'downloadFolder':
        check(isinstance(value,str), '请选择下载目录')
        path = Path(value)
        check(path.is_absolute() and path.is_dir(),'请选择下载目录')
        engine.change_locations(ttsDownloadFolder=str(path))
        unload()
    elif action == 'downloadRuntime':
        import speech_packs
        check(value in ('v5', 'v4.1'), '请选择支持的运行包版本')
        speech_packs.start(value, download=True)
    elif action == 'importRuntime':
        import speech_packs
        speech_packs.start(value, expected=req.get('version'))
    elif action in ('runtime','link','folder','wheels'):
        path = Path(value)
        check(path.is_absolute() and path.is_dir(),'请选择已有目录')
        if action in ('runtime','link'):
            version = engine.runtime(path)[0]
            if req.get('version'):
                check(version==req['version'], '所选运行目录与当前环境版本不符')
                state = engine.inspect()
            if action=='link' and version==state['version'] and path!=state['root']:
                unload()
            engine.select_runtime(path, activate=action=='runtime')
        elif action == 'folder':
            env.change(ttsFolder=str(path))
        else:
            engine.install('torch',path,info=state)
    elif action == 'model':
        check(state['ready'] and value in engine.MODELS[state['version']] and state['paths'][value],'模型未就绪')
        engine.select_runtime(state['root'], activate=True, model=value)
    elif action == 'download':
        engine.install(value,mirror=req.get('mirror') is True,info=state)
    else:
        raise HTTPException(400,'配置操作无效')
    return info()


@router.post('/verify')
def verify(version:str=''):
    state = engine.for_version(version) if version else engine.inspect()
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


def groups(voices=None):
    known = load(VOICES/'groups.json', [])
    if voices is None:
        voices = records(VOICES)
    return list(dict.fromkeys([*known, *(g for v in voices for g in v.get('groups', []))]))


@router.post('/voice-groups')
def add_group(req: dict):
    name = packages.labels([req.get('name')])[0]
    with lock:
        names = groups()
        check(name not in names and name != '未分组', '分组已存在')
        VOICES.mkdir(parents=True, exist_ok=True)
        save(VOICES/'groups.json', [*names, name])
    return {'name':name}


@router.post('/voice-package')
def inspect_package(req: dict):
    with packages.package(Path(str(req.get('path', '')))) as bundle:
        return bundle.inspect()


@router.post('/qwen-reference')
def qwen_reference(req: dict):
    return Response(qwen.reference_wav(req.get('path')), media_type='audio/wav')


@router.post('/voice-sample')
def voice_sample(req: dict):
    with tempfile.TemporaryDirectory() as tmp:
        source, target = Path(tmp)/'reference.wav', Path(tmp)/'preview.wav'
        with packages.package(Path(str(req.get('path','')))) as bundle:
            selected = next((c for c in bundle.inspect()['choices'] if c['folder']==req.get('folder')), None)
            ref = req.get('reference')
            check(selected and any(r['path']==ref for r in selected['references']), '请重新选择参考音频')
            bundle.copy(ref, source)
        audio_import(source,target)
        return Response(target.read_bytes(), media_type='audio/wav')


def metadata(req, original):
    result = dict(note=str(req.get('note', original.get('note',''))).strip()[:300],
                referenceText=str(req.get('referenceText', original.get('referenceText',''))).strip()[:1000],
                tags=packages.labels(req.get('tags', original.get('tags',[]))),
                groups=packages.labels(req.get('groups', original.get('groups',[]))))

    if 'referenceTexts' in req:
        texts = req['referenceTexts']
        extra = original.get('extraSamples', [])
        check(isinstance(texts,list) and len(texts)==1+len(extra) and
              all(isinstance(t,str) and len(t)<=1000 for t in texts), '参考文本与音频不匹配，请重新打开音色')
        result['referenceText'] = texts[0].strip()
        result['extraSamples'] = [dict(entry,text=text.strip()) for entry,text in zip(extra,texts[1:])]
    return result


def create_voice(req, clip=None, *, trained_base=None):
    name = str(req.get('name','')).strip()[:90]
    kind = req.get('kind','audio')
    check(kind in ('audio','lora','package','embedding'),'音色类型无效')
    source = Path(req.get('path','')) if not clip else clip[0]
    check(source.is_absolute() and source.exists(),'找不到音色来源')
    key = uid()
    folder = VOICES/key
    folder.mkdir(parents=True)
    try:
        base, length, details = '',0,{}
        if kind=='audio':
            check(source.is_file(),'请选择音频或视频文件')
            length = audio_import(source,folder/'sample.wav',*(clip[1:] if clip else ()))
        else:
            with packages.package(source) as bundle:
                details = bundle.extract(folder, req, audio_import)
            length = details.get('duration', 0)
            kind = details['kind']
            base = details.get('base','')
            if trained_base and not base:
                base = trained_base
                save(folder/'adapter'/'voice.json',dict(name=name,base=dict(id=base)))
            name = name or details['name']
            preview = folder/'reference.wav'
            if preview.is_file():
                length = audio_import(preview,folder/'sample.wav')
                preview.unlink()
        item = dict(id=key,kind=kind,name=name or source.stem[:90],base=base,duration=length,**metadata(req,details))
        if clip and req.get('referenceLanguage'):
            item['referenceLanguage'] = req['referenceLanguage']
        for key in ('sampleName','extraSamples'):
            if key in details and key not in item:
                item[key] = details[key]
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
        check(folder.parent != BUILTINS or action in ('open', 'duplicate', 'backup'),
              '内置音色只读，请先复制一份再修改')
        item = load(folder/'info.json')
        if action=='edit':
            name = str(req.get('name',item['name'])).strip()
            check(0<len(name)<=90,'请填写音色名，最多 90 字')
            item.update(name=name,**metadata(req,item))
            save(folder/'info.json',item)
        elif action=='duplicate':
            new_id = uid()
            dest = VOICES/new_id
            dest.mkdir(parents=True)
            try:
                for rel in packages.voice_files(item):
                    if (folder/rel).is_file():
                        (dest/rel).parent.mkdir(exist_ok=True)
                        shutil.copyfile(folder/rel,dest/rel)
                item.update(id=new_id, name=item['name'][:85]+' · 副本')
                save(dest/'info.json',item)
            except Exception:
                shutil.rmtree(dest,ignore_errors=True)
                raise
        elif action=='backup':
            dest = Path(req.get('path',''))
            path = packages.backup(folder,item,dest,safe(item['name'])+'_'+uid()+'.zip')
            return {'path':str(path)}
        elif action in ('reference','archive'):
            check(key not in queued_voices and not (running() and task.get('voice')==key) and
                  all(j['record']['voice']!=key for j in pending),'生成队列中正在使用此音色')
            if action=='reference':
                check(item['kind']!='embedding','说话人嵌入不使用参考音频')
                path = Path(req.get('path',''))
                check(path.is_absolute() and path.is_file(),'请选择参考音频')
                temp = folder/'replace.wav'
                try:
                    item.pop('referenceLanguage',None)
                    item.update(duration=audio_import(path,temp),referenceText='',sampleName=path.name,sampleRevision=uid())
                    temp.replace(folder/'sample.wav')
                    save(folder/'info.json', item)
                finally:
                    temp.unlink(missing_ok=True)
            else:
                archive = DATA/'archived-voices'
                archive.mkdir(exist_ok=True)
                folder.rename(archive/key)
        elif action=='open':
            os.startfile(folder)
        else:
            raise HTTPException(404)
        return item


@router.get('/audio/voices/{key}/{index}')
def extra_sample(key:str, index:int):
    path = directory(VOICES,key)/packages.sample_file(index)
    check(path.is_file(), '找不到参考录音')
    return FileResponse(path,media_type='audio/wav')


@router.get('/audio/{category}/{key}')
def audio(category:str,key:str):
    check(category in ('voices','outputs'),'音频类型无效')
    file = directory(VOICES if category=='voices' else OUTPUTS,key)/'sample.wav'
    check(file.is_file(),'暂无试听音频')
    return FileResponse(file,media_type='audio/wav')


@router.post('/outputs/{key}/{action}')
def output_action(key:str,action:str,req:dict):
    global last_done
    if action == 'delete':
        with lock:
            folder = directory(OUTPUTS, key)
            check(folder.resolve() == OUTPUTS.resolve()/key and not folder.is_symlink(), '生成目录无效')
            files = list(folder.iterdir())
            check(all(p.name in {'sample.wav', 'info.json', 'synthesis.log'} and p.is_file()
                      and not p.is_symlink() and p.resolve() == folder.resolve()/p.name for p in files),
                  '目录包含其他文件，请先检查生成目录')
            check(load(folder/'info.json', {}).get('id') == key, '生成记录编号不匹配')
            try:
                for name in ('sample.wav', 'synthesis.log', 'info.json'):
                    (folder/name).unlink(missing_ok=True)
                folder.rmdir()
            except OSError:
                check(False, '删除未完成，请检查文件是否被占用或只读')
            if last_done == key:
                last_done = None
            return dict(deleted=key)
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
    # Keep the prompt's vocabulary available for offline editing and subtitle cleanup.
    return dict(scopes=[dict(tag=tag, zh=zh) for tag, zh in [
        ('soft','轻柔'), ('whisper','耳语'), ('slow','放慢'), ('fast','加快'),
        ('forceful','有力'), ('emphasis','强调'), ('stress','重读')]],
        phrases=[dict(category=category, group=group, zh=zh, en=en, common=True)
                 for category, group, entries in [
            ('tone','开心', [('开心','cheerful'), ('兴奋','excited')]),
            ('tone','温柔', [('温柔','gentle'), ('安慰','reassuring')]),
            ('tone','平静', [('平静','calm'), ('平静叙述','calm narration')]),
            ('tone','紧张', [('紧张','nervous'), ('急切','urgent'), ('犹豫','hesitant')]),
            ('tone','生气', [('生气','angry'), ('严厉','stern')]),
            ('tone','低落', [('疲惫','weary'), ('悲伤','sorrowful')]),
            ('tone','惊讶', [('惊讶','surprised'), ('疑惑','puzzled')]),
            ('sound','呼吸', [('叹气','sigh'), ('轻吸气','soft inhale'), ('带气声的吸气','breathy inhale'), ('倒吸气','gasp')]),
            ('sound','笑声', [('轻笑','chuckle'), ('咯咯笑','giggle')]),
            ('sound','哭泣', [('抽泣','sob'), ('吸鼻子','sniffle')]),
            ('sound','发声', [('清嗓','clears throat'), ('咳嗽','cough')]),
            ('pause','停顿', [('短暂停顿','short pause'), ('迟疑','hesitation'), ('长停顿','long pause'), ('戏剧性停顿','dramatic pause')]),
        ] for zh, en in entries])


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


def prepare_qwen(req):
    refs, voice = req.get('references', []), req.get('voice', '')
    check(isinstance(refs, list) and len(refs) <= 1, '多语种生成需要一段参考音频')
    check(not (refs and voice), '请选择音色库录音或本地参考文件其中之一')
    if refs:
        check(isinstance(refs[0], str) and Path(refs[0]).is_absolute() and Path(refs[0]).is_file(),
              '参考文件不存在，请重新选择')
        return qwen.prepare(req, Path(refs[0]).stem, refs[0], None)
    check(voice, '请选择带录音的音色或导入一段参考音频')
    source = directory(VOICES, voice)
    item = load(source/'info.json')
    index = req.get('defaultSample')
    if index is None:
        index = primary_reference(source, item)
    check(item['kind'] in ('audio', 'lora') and type(index) is int and 0 <= index < 100,
          '此音色缺少可用的参考录音')
    wav = source/packages.sample_file(index)
    check(wav.is_file(), '参考录音已移除，请重新选择音色')
    return qwen.prepare(req, item['name'], wav, index)


def prepare_job(req, state):
    model = req.get('model') or state['model']
    if model in qwen.MODELS:
        return prepare_qwen(req)
    state = engine.for_model(state, model)
    ver, paths = state['version'], state['paths']
    check(state['ready'] and model in engine.MODELS[ver] and paths.get(model),'请先到「环境配置」配置生成环境和基础模型')
    text = req.get('text')
    style = str(req.get('style','')).strip()
    check(isinstance(text,str) and 0<len(text.strip())<=500 and len(style)<=300,'每条台词需 1 至 500 字，表演提示最多 300 字')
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
    attached = None
    if voice:
        source = directory(VOICES,voice)
        item = load(source/'info.json')
        label = item['name']
        if item['kind']=='lora':
            check(not item['base'] or item['base']==engine.base_id(model),'此 LoRA 与基础模型版本不匹配')
            check(model!='v5-int8','v5 LoRA 请使用标准版基础模型')
            args['lora_adapter'] = str(source/'adapter')
            if not refs and req.get('autoReference') is True:
                attached = primary_reference(source,item)
                if attached is not None:
                    ref = True
                    args['ref_wav'] = str(source/packages.sample_file(attached))
        elif item['kind']=='embedding':
            check(model=='v5' and not refs,'说话人嵌入仅支持 V5 Small 标准版，不能叠加参考录音')
            path = source/packages.EMBEDDING
            check(path.is_file(),'说话人嵌入权重缺失')
            args['ref_embed'] = str(path)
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
    if voice and item['kind']=='lora' and 'autoReference' in req:
        record.update(autoReference=req['autoReference'] is True, defaultSample=attached)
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
        state = {} if req.get('model') in qwen.MODELS else engine.inspect()
        # Validate the whole batch before publishing any jobs. Each line gets its own seed.
        jobs = [prepare_job({'autoReference':True, **req, 'text':line},state) for line in lines]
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
    multilingual = model in qwen.MODELS
    with lock:
        if task.get('cancelling'):
            return None
        if session and (session.proc.poll() is not None or session.key != (
                qwen.identity(state) if multilingual else identity(state,model))):
            discard()
        if session:
            return session
    if GUARD and state.get('device') != 'cpu':
        stats = env.gpu_stats()
        # Conservative estimate for a cold start, not a hardware requirement.
        keys = (model,) if multilingual else (model, 'codec')
        estimate = sum(state['paths'][key].stat().st_size for key in keys) // (1024**2) + 512
        if stats and stats['free'] < estimate:
            raise InsufficientVRAM(f"可用显存 {stats['free']/1024:.1f} GB，冷启动预估需 {estimate/1024:.1f} GB。请释放显存后继续队列。")
    with lock:
        if task.get('cancelling'):
            return None
        session = qwen.Session(state) if multilingual else Session(state, model)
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
    if record['references'] and model not in qwen.MODELS:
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
    if 'destination' not in job:
        try:
            from generation_quality import analyze
            record['quality'] = analyze(wav)
        except Exception:
            import logging
            logging.exception('生成音频质检未完成')
            record['quality'] = {'unavailable': True, 'issues': []}
