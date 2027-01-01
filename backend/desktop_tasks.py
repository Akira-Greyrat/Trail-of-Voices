"""Adapters from validated workstation tasks to the existing one-shot and resident workers."""
import logging
from uuid import uuid4
from pathlib import Path
from fastapi import HTTPException
import tts
import pronunciation
import training_env
import training_asr
import training_lora
import training_checkpoints as auditions
import environment as env
from common import load, save
from task_queue import TaskQueue

LABELS = {'process':'分离提取', 'match':'重新分析', 'export':'导出素材', 'fill':'补转写'}


def media_backend(kind, request=None):
    if kind == 'rvc' and request and request.get('engine')=='singers':
        import singers
        return singers
    if kind == 'rvc' and request and request.get('engine')=='seed':
        import seed_vc
        return seed_vc
    if kind == 'rvc_train':
        import rvc_training
        return rvc_training
    if kind == 'cover_run':
        import cover_run
        return cover_run
    if kind == 'song':
        import song
        return song
    if kind == 'lyrics':
        import song_lyrics
        return song_lyrics
    import rvc
    return rvc


def generation_specs(request, *, comparison=None):
    lines = request.get('lines',[request.get('text')])
    tts.check(isinstance(lines,list) and 1<=len(lines)<=200,'每批可提交 1 至 200 条台词')
    multilingual = request.get('model') in tts.qwen.MODELS
    engine = {} if multilingual else tts.engine.inspect()
    read = None if multilingual else comparison or pronunciation.snapshot()
    specs = []
    for line in lines:
        job = tts.prepare_job({'autoReference':True, **request, 'text':line},engine)
        if read and (comparison is None or specs):
            pronunciation.apply(job, read(job['record']['text']))
        # Freeze actual random seeds and effective parameters, never a live model or interpreter object.
        public = tts.public_job({'record':dict(job['record'],id='')})
        public.pop('id')
        specs.append(dict(kind='tts',label='语音生成',request=job['record'],**public))
    if len(specs)>1:
        batch=uuid4().hex
        title=request.get('batchName','')
        tts.check(isinstance(title,str) and len(title.strip())<=60,'批次名称最多 60 字')
        title=title.strip() or specs[0]['text'][:32]
        for number,spec in enumerate(specs,1):
            spec.update(batchId=batch,batchName=title,lineNo=number,batchSize=len(specs))
    return specs


def preload_spec(model, engine=None):
    engine = engine or tts.engine.inspect()
    engine = tts.engine.for_model(engine, model)
    tts.check(engine['ready'] and model in tts.engine.MODELS[engine['version']] and engine['paths'].get(model),
              '请先到「环境配置」配置生成环境和所选基础模型')
    return dict(kind='preload', label='模型预加载', text='预加载生成模型', model=model)


def project_spec(folder, action):
    cfg = load(folder/'request.json')
    model = '纯对白' if cfg['clean'] else env.SEPARATORS.get(cfg.get('separator','ht'),'')
    if action != 'process':
        model = {'match':'声纹比对','export':'WAV','fill':'Whisper'}[action]
    return dict(kind=action,label=LABELS[action],project=folder.name,folder=str(folder),
                text=cfg['name'],model=model)


class DesktopExecutor:
    def __init__(self, server):
        self.server = server
        self.previous = {}
        self.probe = None

    @staticmethod
    def new_attempt():
        return tts.uid()

    def folder(self,t):
        path=self.server.project(t['project'])
        if str(path)!=t['folder']:
            raise ValueError('项目目录发生变化，请重新创建任务')
        return path

    def checkpoint(self, t):
        from checkpoints import hint
        try:
            return hint(self.folder(t), t['id'])
        except (OSError,ValueError,HTTPException):
            return ''

    def completed(self,t):
        if t['kind'] in ('lyrics','cover_run','rvc_train'):
            return media_backend(t['kind']).completed(t)
        if t['kind'] in ('rvc','song'):
            module = media_backend(t['kind'])
            if t.get('audition'):
                return bool(t['attempt'] and (module.OUTPUTS/'auditions'/t['attempt']/'info.json').is_file())
            return bool(t['attempt'] and (module.OUTPUTS/t['attempt']/'info.json').is_file())
        if t['kind']==auditions.KIND:
            return auditions.completed(t)
        if t['kind']==training_lora.KIND:
            return training_lora.completed(t)
        if t['kind'] in (training_env.KIND, training_asr.KIND):
            return False
        if t['kind']=='preload':
            return False
        if t['kind']=='tts':
            if t.get('readerKey'):
                import reader_speech
                return reader_speech.cached(t['readerKey'])
            if t.get('bookId'):
                import books
                return books.completed(t)
            return bool(t['attempt'] and (tts.OUTPUTS/t['attempt']/'info.json').is_file())
        try:
            state=load(self.folder(t)/'status.json',{})
            return state.get('state')=='done' and state.get('attempt')==t['attempt']
        except (OSError,ValueError,HTTPException):
            return False

    def validate_retry(self,t):
        if t['kind'] in ('rvc','song','lyrics','cover_run','rvc_train'):
            media_backend(t['kind'],t['request']).validate(t['request'])
            return
        if t['kind']==auditions.KIND:
            auditions.validate(t)
            return
        if t['kind']==training_lora.KIND:
            training_lora.check_environment(training_env.resolve(t['request'].get('version','v5')),t['request']['key'])
            return
        if t['kind']==training_asr.KIND:
            training_asr.environment()
            return
        if t['kind']==training_env.KIND:
            training_env.prepare(training_env.resolve(t['request'].get('version','v5')), **t['request'])
            return
        if t['kind']=='preload':
            preload_spec(t['model'])
            return
        if t['kind']=='tts':
            if t.get('bookId'):
                import books
                if not (books.ROOT / books.uid(t['bookId']) / 'book.json').is_file():
                    raise ValueError('有声书项目已删除，无法重试配音任务')
            return
        state=load(self.folder(t)/'status.json',{})
        if state.get('taskId')!=t['id'] or state.get('state') not in ('error','stopped'):
            raise ValueError('项目已更新，请从项目页发起新任务')

    def _write(self,t,state,msg):
        try:
            save(self.folder(t)/'status.json',dict(action=t['kind'],state=state,msg=msg,taskId=t['id'],
                 attempt=t.get('attempt'),percent=100 if state=='done' else 0))
        except (ValueError, OSError, HTTPException):
            logging.warning('Project status unavailable for %s',t['id'],exc_info=True)

    def sync(self,live):
        import rvc
        rvc.queued_references = {
            option['reference'] for task in live if task['kind']=='cover_run'
            for option in [task['request']['params'], *task['request'].get('variants',[])]
            if option.get('reference')
        }
        rvc.queued_references.update(t['request']['reference'] for t in live
            if t['kind']=='rvc' and t['request'].get('engine')=='seed')
        rvc.queued_references.update(p['reference'] for t in live if t['kind']=='rvc'
            for p in t['request'].get('parts',{}).values() if p.get('reference'))
        with tts.lock:
            tts.queued_voices={v for t in live if t['kind']=='tts'
                               for v in (t['voice'],t['request'].get('profileVoice')) if v}
        new={t['id']:t for t in live if t.get('project')}
        for key,t in self.previous.items():
            if key not in new and t['state']!='running':
                self._write(t,'stopped','已取消')
        for key,t in new.items():
            if t['state']!='running' and self.previous.get(key,{}).get('state')!=t['state']:
                self._write(t,t['state'],t['msg'])
        self.previous=new

    def start(self,t):
        if t['kind'] in ('rvc','song','lyrics','cover_run','rvc_train'):
            tts.unload()
            self.probe = media_backend(t['kind'],t['request']).Session(t)
            return self.probe.wait
        if t['kind'] in (training_lora.KIND, auditions.KIND):
            tts.unload()
            self.probe=(auditions if t['kind']==auditions.KIND else training_lora).Session(t)
            return self.probe.wait
        if t['kind'] in (training_env.KIND, training_asr.KIND):
            tts.unload()
            self.probe = (training_asr.Transcription if t['kind']==training_asr.KIND else training_env.Probe)(t)
            return self.probe.wait
        if t['kind'] in ('tts','preload'):
            state={} if t.get('model') in tts.qwen.MODELS else tts.engine.inspect()
            if t['kind']=='preload':
                spec=preload_spec(t['model'],state)
                job=dict(engine=tts.engine.for_model(state, t['model']),preload=True,record=dict(spec,voice='',voiceName='',steps=0,references=[]))
            else:
                job=tts.prepare_job(t['request'],state)
                if 'spokenText' in t['request']:
                    pronunciation.apply(job, t['request']['spokenText'])
                if t.get('bookId'):
                    import books
                    books.attach(t, job)
            job['record']['id']=t['attempt']
            with tts.lock:
                if tts.expiry:
                    tts.expiry.cancel()
                    tts.expiry=None
                tts.activate(job)
                if t['kind']=='preload':
                    tts.task['msg']='正在预加载生成模型'
            def wait():
                if t.get('readerKey'):
                    import reader_speech
                    return reader_speech.render(job, t['readerKey'])
                tts.run_queue(job)
                return tts.progress()
            return wait
        folder=self.folder(t)
        args = (folder,t['kind'],t['attempt'])
        child = (self.server.start_worker(*args, retry=t['request']) if t['kind']=='fill' and t.get('request')
                 else self.server.start_worker(*args))
        def wait():
            child.wait()
            return load(folder/'status.json',{})
        return wait

    def interrupt(self,t):
        if t['kind'] in ('rvc', 'song', 'lyrics', 'cover_run', 'rvc_train', training_env.KIND, training_asr.KIND, training_lora.KIND, auditions.KIND):
            self.probe.cancel()
            return
        if t['kind'] in ('tts','preload'):
            with tts.lock:
                tts.cancel_current()
        else:
            self.server.stop()

    def progress(self,t):
        if t['kind'] in ('rvc', 'song', 'lyrics', 'cover_run', 'rvc_train', training_env.KIND, training_asr.KIND, training_lora.KIND, auditions.KIND):
            return self.probe.progress if self.probe else {}
        if t['kind'] in ('tts','preload'):
            info=tts.progress()
        else:
            info=load(Path(t['folder'])/'status.json',{})
        return {k:info[k] for k in ('percent','msg') if k in info}

    def finish(self,t,state,msg):
        if t['kind'] in ('rvc', 'song', 'lyrics', 'cover_run', 'rvc_train', training_env.KIND, training_asr.KIND, training_lora.KIND, auditions.KIND):
            self.probe = None
        if t.get('project'):
            self.server.active=self.server.proc=None
            self._write(t,state,msg)

    @staticmethod
    def resident():
        with tts.lock:
            return tts.resident()
