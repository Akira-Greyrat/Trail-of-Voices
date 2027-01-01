"""Queue adapter for user-started, single-speaker training runs."""
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time

from common import load, save
from environment import digest
import training_env
from training_projects import directory, require, field
from training_review import audio_path, review
import tts

KIND = 'training_lora'
IMPORT_LOCK = threading.Lock()


def parameters(data):
    def integer(k, low, high, label):
        x = data.get(k)
        require(type(x) is int and low <= x <= high, f'{label}范围为 {low} 至 {high} 的整数')
        return x
    steps = integer('steps', 1, 30000, '训练步数')
    method = data.get('method','lora')
    require(method in ('lora','embedding'), '未知训练类型')
    if method == 'embedding':
        rate = data.get('rate')
        require(type(rate) in (float,int) and 1e-6 <= rate <= .1, '学习率范围为 0.000001 至 0.1')
        return dict(method=method, steps=steps, rate=rate, interval=integer('interval',1,steps,'保存间隔'),
                    accumulation=integer('accumulation',1,16,'梯度累积'), seed=integer('seed',0,2147483647,'种子'))
    rank = integer('rank', 8, 32, 'Rank')
    require(rank in (8,16,32), '请选择 Rank 8、16 或 32')
    rate = data.get('rate')
    require(type(rate) in (float,int) and 1e-6 <= rate <= .001, '学习率范围为 0.000001 至 0.001')
    return dict(steps=steps, rank=rank, rate=rate, interval=integer('interval',1,steps,'保存间隔'),
                accumulation=integer('accumulation',1,16,'梯度累积'), seed=integer('seed',0,2147483647,'种子'))


def check_environment(info, key=None):
    state = training_env.describe(info)
    require(state['ready'], '请先在训练环境中配置对应版本的标准模型和运行目录')
    require(not key or state['key']==key,'训练环境已变化，请恢复原环境或重新提交')
    require(state['free'] >= 3*1024**3,'请在训练数据所在磁盘预留至少 3 GiB')
    return state['key']


def prepare(key, data):
    params = parameters(data)
    name = field(data.get('name'),'音色名称')
    record = review(load(directory(key)/'project.json'))
    rows = []
    for clip in record['clips']:
        if clip['state']!='ready' or (clip.get('language') or 'ja')!='ja':
            continue
        require(.5<=clip['length']<=30, '请裁剪或排除不在 0.5 至 30 秒范围内的录音 · '+clip['label'])
        rows.append(dict(id=clip['id'], text=clip['text'].strip(), start=clip['trimStart'], end=clip['trimEnd']))
    if 'updated' in data:
        require(data['updated'] == record['updated'] and data.get('clipIds') == [r['id'] for r in rows],
                '素材已发生变化，请重新检查后提交训练')
    require(len(rows)>=2, '至少需要两条可训练录音，请先复核台词与选区')
    info = training_env.resolve(data.get('version'))
    version = info['version']
    signature = check_environment(info)
    mode = '说话人嵌入' if params.get('method')=='embedding' else f"Rank {params['rank']}"
    if params.get('method')=='embedding':
        require(training_env.embedding_recipe(info), '需要支持说话人嵌入训练的 V5 Small 运行包')
    return dict(kind=KIND, trainingId=key, label='角色训练', text=name,
                model=f"{version} Small · {mode} · {params['steps']} 步",
                request=dict(version=version, key=signature, name=name, params=params, clips=rows))


def run_path(key, run):
    require(isinstance(run,str) and re.fullmatch('[a-f0-9]{32}',run),'无效的训练任务编号')
    root = directory(key)
    path = root/'runs'/run
    require(path.resolve()==path, '训练结果目录无效')
    return path


def checkpoint(work):
    marker = load(work/'resume.json')
    if not marker:
        return 0
    step = marker['step']
    folder = work/'checkpoints'/f'checkpoint_{step:07d}'
    for file in ('trainer_state.pt','adapter_config.json','adapter_model.safetensors'):
        path = folder/file
        require(path.resolve()==path and path.is_file() and digest(path)==marker['files'][file],
                '断点文件已变化或缺失，请重新发起训练')
    return step


def weight_path(work, name, report):
    root = work/'checkpoints'
    if report.get('params',{}).get('method')=='embedding':
        return root/(name+'.speaker.safetensors')
    return root/name/'adapter_model.safetensors'


def completed(t):
    try:
        work = run_path(t['trainingId'], t['id'])
        result = load(work/'result.json',{})
        return bool(result.get('passed') and weight_path(work,'checkpoint_final',result).is_file())
    except Exception:
        return False


class Session:
    def __init__(self, task):
        request = task['request']
        info = training_env.resolve(request.get('version','v5'))
        self.signature = check_environment(info, request['key'])
        project = directory(task['trainingId'])
        work = self.work = run_path(task['trainingId'],task['id'])
        work.mkdir(parents=True,exist_ok=True)
        self.cancelled = False
        self.kill_timer = None
        self.progress = dict(percent=1, msg='正在启动角色训练')
        (work/'stop').unlink(missing_ok=True)
        spec, env = training_env.runtime(info, True)
        if request['params'].get('method')=='embedding':
            recipe = training_env.embedding_recipe(info)
            require(recipe, '当前 V5 运行包缺少说话人嵌入训练配置')
            spec['recipe'] = str(recipe)
        rows = [dict(c,path=str(audio_path(project,c['id']))) for c in request['clips']]
        spec.update(formal=True, name=request['name'], params=request['params'], clips=rows)
        save(work/'spec.json', spec)
        self.report = dict(version=info['version'], id=task['id'], name=request['name'], params=request['params'],
                           count=len(rows), duration=round(sum(c['end']-c['start'] for c in rows),3),
                           timestamp=time.time(), state='running', step=0, savedStep=0)
        save(work/'status.json', self.report)
        self.env = env
        self.info = info
        self.process = None

    def cancel(self):
        self.cancelled = True
        (self.work/'stop').touch()
        def force():
            if self.process and self.process.poll() is None:
                self.process.terminate()
        self.kill_timer = threading.Timer(9,force)
        self.kill_timer.daemon = True
        self.kill_timer.start()

    def execute(self):
        work = self.work
        spec = load(work/'spec.json')
        embedding = spec['params'].get('method')=='embedding'
        spec['resume'] = 0 if embedding else checkpoint(work)
        self.report.update(savedStep=spec['resume'], step=spec['resume'], resumedFrom=spec['resume'])
        save(work/'spec.json',spec)
        if self.cancelled:
            return
        self.process = subprocess.Popen(
            [str(self.info['python']),'-B','-X','utf8','-u',str(training_env.PROBE),str(work)],
            cwd=self.info['script'].parent, env=self.env, creationflags=subprocess.CREATE_NO_WINDOW,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding='utf-8', errors='replace')
        last = ''
        previous_step = None
        seconds_per_step = None
        with self.process.stdout as stream, (work/'train.log').open('a',encoding='utf8') as log:
            for line in stream:
                log.write(line)
                if line.startswith('TRAIN_CHECK '):
                    event = json.loads(line[len('TRAIN_CHECK '):])
                    if 'loss' in event and event['step'] > self.report['step']:
                        now = time.monotonic()
                        if previous_step is not None:
                            elapsed = now - previous_step
                            seconds_per_step = (elapsed if seconds_per_step is None else
                                                .85*seconds_per_step + .15*elapsed)
                            left = spec['params']['steps'] - event['step']
                            self.report['etaSeconds'] = round(seconds_per_step*left)
                        previous_step = now
                    log.flush()
                    self.report.update(event)
                    self.progress = {k:self.report[k] for k in ('percent','msg','step','savedStep','loss','lr','etaSeconds')
                                     if k in self.report}
                    if 'savedStep' in event:
                        save(work/'status.json', self.report)
                elif line.strip():
                    last = line.strip()[-250:]
        code = self.process.wait()
        if code or not self.report.get('passed'):
            if self.cancelled:
                return
            raise ValueError(self.report.get('error') or last or '未得到有效的训练权重')
        self.report['state']='done'
        save(work/'result.json',self.report)
        if embedding:
            return
        # A successful job has already run the same model and environment checks.
        try:
            report_file = training_env.report_file(self.info['version'])
            previous = load(report_file,{})
            if previous.get('key')!=self.signature or not previous.get('passed'):
                keys = ('python','torch','audio','peft','accelerate','transformers','cuda','gpu','precision','peak')
                verified = {k:self.report.get(k) for k in keys}
                save(report_file, dict(verified, key=self.signature, trial=False, passed=True,
                     timestamp=time.time(), taskId=self.report['id'], msg='角色训练已验证当前环境'))
        except (OSError, ValueError):
            pass

    def wait(self):
        try:
            self.execute()
            if self.report['state']!='done':
                self.report.update(state='stopped',msg='嵌入训练已中断，重试将从头训练' if self.report['params'].get('method')=='embedding' else '训练已中断，已保存的断点仍可使用')
        except Exception as e:
            self.report.update(state='error',msg=str(getattr(e,'detail',e))[-500:])
        finally:
            if self.kill_timer:
                self.kill_timer.cancel()
            if self.process and self.process.poll() is None:
                self.process.kill()
                self.process.wait()
            save(self.work/'status.json',self.report)
        return dict(state=self.report['state'],msg=self.report['msg'])


def history(key):
    results=[]
    for path in (directory(key)/'runs').glob('*/status.json'):
        if not re.fullmatch('[a-f0-9]{32}',path.parent.name):
            continue
        folder = run_path(key,path.parent.name)
        report = load(folder/'result.json') or load(path)
        voice = load(folder/'voice-id.json',{})
        if voice and (tts.VOICES/voice['id']/'info.json').is_file():
            report['voiceId'] = voice['id']
        results.append(report)
    return sorted(results,key=lambda r:r['timestamp'],reverse=True)


def publish(key, run):
    with IMPORT_LOCK:
        folder = run_path(key,run)
        report = load(folder/'result.json',{})
        require(report.get('passed') and report['state']=='done','训练尚未通过结果验证')
        weights = weight_path(folder,'checkpoint_final',report)
        require(weights.resolve()==weights and weights.is_file() and digest(weights)==report['sha'],
                '模型权重缺失或已变化，请检查任务目录')
        marker = folder/'voice-id.json'
        existing = load(marker,{})
        if existing:
            voice = load(tts.VOICES/existing['id']/'info.json')
            if voice:
                return voice
        cfg = report['params']
        embedded = cfg.get('method')=='embedding'
        mode = '说话人嵌入' if embedded else f"Rank {cfg['rank']}"
        item = tts.create_voice(dict(name=report['name'], kind='embedding' if embedded else 'lora',
            path=str(weights if embedded else weights.parent),
            note=f"{report.get('version','v5')} Small · {mode} · {cfg['steps']} 步 · {report['count']} 条录音"),
            trained_base=report.get('version','v5')+'-small')
        save(marker,dict(id=item['id']))
        return item


def install(app, submit):
    @app.post('/api/training/projects/{key}/train')
    def train(key:str, data:dict):
        return submit(prepare(key,data))

    @app.get('/api/training/projects/{key}/runs')
    def runs(key:str):
        return history(key)

    @app.post('/api/training/projects/{key}/runs/{run}/publish')
    def add(key:str, run:str):
        return publish(key,run)

    @app.post('/api/training/projects/{key}/runs/{run}/open')
    def reveal(key:str, run:str):
        folder = run_path(key,run)
        require(folder.is_dir(),'找不到训练结果目录')
        os.startfile(folder)
        return {}
