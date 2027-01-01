"""Training diagnostics and isolated, paired inference on completed runs."""
from functools import lru_cache
import json
import math
import re
import threading

from fastapi.responses import FileResponse
from common import load, save
from environment import digest
from training_lora import run_path, weight_path
from training_projects import require
import tts
import tts_session
import training_env

KIND = 'training_compare'
FINAL = 'checkpoint_final'
WEIGHTS = 'adapter_model.safetensors'
REQUIRED = {WEIGHTS, 'adapter_config.json', 'trainer_state.pt'}
KNOWN = REQUIRED | {'complete.json', 'config.json', 'README.md', 'irodori_lora_metadata.json'}
LOG_LOCK = threading.Lock()


@lru_cache(maxsize=4)
def _log_cache(path, inode):
    return [0, {}]


def metrics(work):
    # The log is append-only, including across resumes. Ignore incomplete lines.
    path = work/'train.log'
    if not path.is_file() or path.resolve()!=path:
        return []
    with LOG_LOCK, path.open('rb') as stream:
        stat = path.stat()
        cursor = _log_cache(path, stat.st_ino)
        points = cursor[1]
        if stat.st_size < cursor[0]:
            cursor[0] = 0
            points.clear()
        stream.seek(cursor[0])
        for raw in stream:
            if not raw.endswith(b'\n'):
                break
            cursor[0] = stream.tell()
            if not raw.startswith(b'TRAIN_CHECK '):
                continue
            try:
                event = json.loads(raw[12:])
                step = event.get('step')
                if type(step) is not int or not 0 <= step <= 30000:
                    continue
                if 'loss' not in event:
                    # Loading a checkpoint discards any unsaved tail of the previous attempt.
                    for k in list(points):
                        if k > step:
                            del points[k]
                elif step and math.isfinite(event['loss']):
                    points[step] = event['loss']
            except (ValueError, TypeError, AttributeError, OverflowError):
                continue
        rows = sorted(points.items())
    if len(rows) <= 400:
        return rows
    # Keep local extremes and endpoints even for 30k steps.
    width = math.ceil(len(rows)/199)
    result = [rows[0]]
    for i in range(1,len(rows)-1,width):
        block = rows[i:min(i+width,len(rows)-1)]
        result.extend(sorted({min(block,key=lambda r:r[1]),max(block,key=lambda r:r[1])}))
    return result + [rows[-1]]


def expected_hash(work, name):
    if name==FINAL:
        return load(work/'result.json')['sha']
    sha = load(work/'hashes.json',{}).get(name)
    if not sha:
        # v0.5.3 kept a digest for the most recent resume point only.
        resume = load(work/'resume.json',{})
        if resume.get('step')==int(name[-7:]):
            sha = resume.get('files',{}).get(WEIGHTS)
    return sha


def details(work):
    report = load(work/'result.json',{})
    require(report.get('passed') and report.get('state')=='done','请先完成训练')
    root = work/'checkpoints'
    require(root.resolve()==root and root.is_dir(),'检查点目录不可用')
    items = []
    for folder in sorted(root.iterdir()):
        if report.get('params',{}).get('method')=='embedding':
            name = folder.name.removesuffix('.speaker.safetensors')
            if not re.fullmatch(r'checkpoint_(final|[0-9]{7})',name) or folder != weight_path(work,name,report):
                continue
            if folder.resolve()!=folder or not folder.is_file() or not expected_hash(work,name):
                continue
            imported = load(work/(name+'.voice.json'),{}).get('id')
            items.append(dict(id=name, step=report['step'] if name==FINAL else int(name[-7:]),
                              size=folder.stat().st_size, publishable=name!=FINAL,
                              published=bool(imported and (tts.VOICES/imported/'info.json').is_file()),
                              removable=False))
            continue
        final = folder.name==FINAL
        if not final and not re.fullmatch(r'checkpoint_[0-9]{7}',folder.name):
            continue
        if folder.resolve()!=folder or not folder.is_dir():
            continue
        files = list(folder.iterdir())
        if not all(f.resolve()==f and f.is_file() for f in files):
            continue
        sizes = {f.name:f.stat().st_size for f in files}
        marker = load(folder/'complete.json',{})
        step = report['step'] if final else int(folder.name[-7:])
        if marker.get('step')!=step or not all(
                sizes.get(f,0)>0 and sizes[f]==marker.get('files',{}).get(f) for f in REQUIRED):
            continue
        imported = load(work/(folder.name+'.voice.json'),{}).get('id')
        published = bool(imported and (tts.VOICES/imported/'info.json').is_file())
        items.append(dict(id=folder.name, step=step, size=sum(sizes.values()),
                          publishable=not final and bool(expected_hash(work,folder.name)),
                          published=published, removable=not final and sizes.keys()<=KNOWN))
    require(any(item['id']==FINAL for item in items),'最终检查点缺失或不完整，请检查结果目录')
    return dict(items=items, pair=load(work/'pair.json'))


def publish_step(work, name):
    item = next((row for row in details(work)['items'] if row['id']==name),None)
    require(item and item['publishable'],'没有可校验的中间权重')
    marker = work/(name+'.voice.json')
    if item['published']:
        return load(marker)
    folder = work/'checkpoints'/name
    report = load(work/'result.json')
    weight = weight_path(work,name,report)
    require(digest(weight)==expected_hash(work,name),'中间权重已变化，已阻止入库')
    embedded = report.get('params',{}).get('method')=='embedding'
    step = str(item['step'])+' 步'
    voice = tts.create_voice(dict(name=report['name']+' · '+step, kind='embedding' if embedded else 'lora',
                            path=str(weight if embedded else folder),
                            note=report.get('version','v5')+' Small · 中间检查点 · '+step),
                            trained_base=report.get('version','v5')+'-small')
    record = dict(id=voice['id'],name=voice['name'])
    save(marker,record)
    return record


def cleanup(work, name):
    item = next((row for row in details(work)['items'] if row['id']==name),None)
    require(item and item['removable'],'只能清理已完成训练的中间检查点')
    final = work/'checkpoints'/FINAL/WEIGHTS
    require(digest(final)==load(work/'result.json')['sha'],'最终权重已变化，已阻止清理')
    folder = work/'checkpoints'/name
    for file in KNOWN:
        (folder/file).unlink(missing_ok=True)
    folder.rmdir()
    marker = work/'resume.json'
    if load(marker,{}).get('step')==item['step']:
        marker.unlink()
    return dict(released=item['size'])


def validate(task):
    work = run_path(task['trainingId'],task['runId'])
    ids = {row['id'] for row in details(work)['items']} | {'base'}
    request = task['request']
    a,b = request['a'],request['b']
    require(isinstance(a,str) and isinstance(b,str) and a in ids and b in ids and a!=b,
            '请选择两个不同且完整的检查点')
    version = load(work/'result.json',{}).get('version','v5')
    info = training_env.resolve(version)
    job = tts.prepare_job(dict(text=request['text'],seed=request['seed'],model=version),info)
    return work, info, job['args']


def prepare(key, run, data):
    seed = data.get('seed',42)
    require(type(seed) is int and 0<=seed<=2147483647,'请填写 0 至 2147483647 的整数种子')
    request = dict(a=data.get('a'), b=data.get('b'), text=data.get('text'), seed=seed)
    spec = dict(kind=KIND,trainingId=key,runId=run,label='检查点试听',text=request['text'],
                request=request)
    _, info, _ = validate(spec)
    spec['model'] = info['version']+' Small · A/B'
    return spec


def completed(task):
    try:
        work = run_path(task['trainingId'], task['runId'])
        return load(work/'pair.json',{}).get('attempt')==task['attempt'] and bool(task['attempt'])
    except Exception:
        return False


def sample(work, attempt, side):
    require(re.fullmatch(r'[0-9]{8}_[0-9]{6}_[0-9]{6}',attempt) and side in ('a','b'),
            '试听编号无效')
    path = work/'auditions'/attempt/side/'sample.wav'
    require(path.resolve()==path and path.is_file(),'找不到试听音频')
    return path


class Session:
    def __init__(self, task):
        self.work, self.info, self.args = validate(task)
        self.request = task['request']
        self.attempt = task['attempt']
        self.progress = dict(percent=1,msg='准备试听模型')
        self.stopped = False
        self.worker = None

    def cancel(self):
        self.stopped = True
        if self.worker and self.worker.proc.poll() is None:
            self.worker.proc.terminate()

    def wait(self):
        try:
            self.worker = tts_session.Session(self.info,self.info['version'])
            for i, side in enumerate(('a','b')):
                dest = self.work/'auditions'/self.attempt/side
                require(dest.resolve()==dest,'试听路径无效')
                dest.mkdir(parents=True)
                args = self.args.copy()
                name = self.request[side]
                if name!='base':
                    folder = self.work/'checkpoints'/name
                    expected = expected_hash(self.work,name)
                    weight = weight_path(self.work,name,load(self.work/'result.json'))
                    if expected:
                        require(digest(weight)==expected,'检查点权重已变化，请重新训练')
                    if weight.name.endswith('.speaker.safetensors'):
                        args['ref_embed'] = str(weight)
                    else:
                        args['lora_adapter'] = str(folder)

                def update(event):
                    ratio = event.get('done',0)/max(1,event.get('total',1))
                    self.progress = dict(percent=1+49*(i+ratio),msg='正在合成试听 '+side.upper())

                if self.stopped:
                    return dict(state='stopped',msg='试听已取消')
                update({})
                self.worker.run(dest,args,update)
                require(sample(self.work,self.attempt,side).stat().st_size>44,'试听音频为空')
            if not self.stopped:
                save(self.work/'pair.json',dict(self.request, attempt=self.attempt))
                return dict(state='done',msg='试听已生成')
        except Exception as exc:
            if not self.stopped:
                return dict(state='error',msg=str(getattr(exc,'detail',exc))[-400:])
        finally:
            if self.worker:
                self.worker.close()
        return dict(state='stopped',msg='试听已取消')


def install(app, submit, mutex, live):
    base = '/api/training/projects/{key}/runs/{run}'

    @app.get(base+'/metrics')
    def curve(key:str, run:str):
        return metrics(run_path(key,run))

    @app.get(base+'/checkpoints')
    def list_files(key:str, run:str):
        with mutex:
            return details(run_path(key,run))

    @app.post(base+'/compare')
    def compare(key:str, run:str, data:dict):
        with mutex:
            return submit(prepare(key,run,data))

    @app.post(base+'/publish-step')
    def publish(key:str, run:str, data:dict):
        with mutex:
            return publish_step(run_path(key,run),data.get('id'))

    @app.post(base+'/cleanup')
    def remove(key:str, run:str, data:dict):
        with mutex:
            require(not any(t.get('trainingId')==key for t in live()),'请等待当前项目任务结束')
            return cleanup(run_path(key,run),data.get('id'))

    @app.get('/api/training/audio/{key}/{run}/{attempt}/{side}')
    def audio(key:str,run:str,attempt:str,side:str):
        return FileResponse(sample(run_path(key,run),attempt,side),media_type='audio/wav')
