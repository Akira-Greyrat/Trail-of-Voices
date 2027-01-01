"""Reference-conditioned singing voice conversion, using local 44.1 kHz weights."""
from pathlib import Path
import tempfile

import cover_env as cover
import cover_download as downloads
import rvc
from common import FF, ROOT, save
from rvc import check


def files(paths):
    base = cover.env.base()/'cover'
    runtime = cover.rvc_files(paths)
    python = (cover.first(Path(paths['runtime']),('python.exe','Scripts/python.exe','python/python.exe',
              '.venv/Scripts/python.exe','runtime/python.exe')) if paths.get('runtime') else
              runtime['python'] or cover.song_files(paths)['python'])
    root = Path(paths.get('seed',base/downloads.ROOTS['seed']))
    model = Path(paths.get('seedModel',base/'models'/downloads.FILES['seedModel'][0][0]))
    config = model.parent/downloads.FILES['seedModel'][1][0]
    rmvpe = (Path(paths['rmvpe']) if paths.get('rmvpe') else
             cover.first(root,('assets/rmvpe/rmvpe.pt','checkpoints/rmvpe.pt','rmvpe.pt'))
             or runtime['rmvpe'] or base/'models/rmvpe.pt')
    return dict(root=root,python=python,model=model,config=config,rmvpe=rmvpe,
                assets=Path(paths.get('seedAux',base/'models')),deps=Path(paths.get('seedDeps',base/'seed-python')))


def complete(folder,group):
    return all(cover.valid_file(folder/name) and (folder/name).stat().st_size == size and
               (group!='seedDeps' or cover.env.valid(folder/name,sha))
               for name,size,sha in downloads.FILES[group])


def missing(status):
    return [c['title'] for c in status['checks'] if not c['ok'] and
            (c['key'] in ('media','runtime') or c['group']=='Seed-VC' and c['key']!='voice')]


def prepare(req, *, pending_source=False):
    cfg = cover.settings()
    status = cover.inspect(dict(cfg,engine='seed'))
    problems = missing(status)
    check(not problems,'Seed-VC 待配置 · '+'、'.join(problems))
    key = req.get('reference') or cfg['voice']
    check(isinstance(key,str) and key in status['voices'],'请从音色库选择带参考录音的音色')
    sample = cover.reference_path(key)
    steps, guidance = req.get('diffusion',25), req.get('guidance',.7)
    check(type(steps) is int and 4<=steps<=50,'扩散步数需为 4 到 50 的整数')
    check(type(guidance) in (int,float) and 0<=guidance<=1,'引导强度需在 0 到 1 之间')
    pitch = rvc.parameters({'pitch':req.get('pitch',0)})['pitch']
    if not pending_source:
        rvc.file_path(req.get('source'),('.wav',))
    job = dict({k:str(v) for k,v in files(cfg['paths']).items()},reference=key,target=str(sample),
               name=status['voices'][key],pitch=pitch,diffusion=steps,guidance=guidance,source=req['source'])
    return dict(model=job['name'],request=job)


def manual(req):
    spec = prepare(req)
    job = spec['request']
    origin = rvc.song_origin(job['source'])
    check(origin and origin.get('stem') in ('lead','dry','vocals','backing'),'请选择工程的人声分轨')
    job['engine'] = 'seed'
    if 'patch' in req:
        patch = req['patch']
        check(isinstance(patch,dict),'无效的局部换声范围')
        job['patch'] = {k:patch.get(k) for k in ('song','stem','take','start','end')}
        job['patch']['offset'] = patch.get('offset',0)
        rvc.validate_patch(job)
    return dict(kind='rvc',text=Path(job['source']).name,
                label='Seed-VC 局部换声' if 'patch' in job else 'Seed-VC 换声',**origin,**spec)


def validate(job):
    current = manual(job)['request']
    check(current == job,'参考录音或 Seed-VC 环境已变更，请重新提交')


class Session(rvc.MediaSession):
    operation = 'Seed-VC 换声'

    def __init__(self,task):
        super().__init__(task)
        self.task_id = task['id']
        self.target = task.get('preview_target') or rvc.OUTPUTS/self.key

    def process(self):
        import soundfile as sf
        job = self.job
        self.target.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=self.target.parent) as tmp:
            folder = Path(tmp)
            result = folder/'result'
            result.mkdir()
            output = result/'sample.wav'
            patch = job.get('patch')
            context = max(0,patch['start']-.8) if patch else 0
            for field in ('source','target'):
                dest = folder/(field+'.wav')
                trim = ['-t','12'] if field=='target' else []
                if patch and field=='source':
                    trim = ['-ss',str(context),'-t',str(patch['end']+.8-context)]
                self.run(FF+['-i',job[field]]+trim+['-ar','44100','-ac','1','-c:a','pcm_s24le',str(dest)])
                # FFmpeg writes WAVE_FORMAT_EXTENSIBLE for 24-bit PCM.
                audio = sf.info(str(dest))
                if field=='target':
                    check(audio.frames>=44100,'参考录音不足 1 秒，请更换音色')
                else:
                    frames = audio.frames
            request = folder/'request.json'
            save(request,dict(job,input=str(folder/'source.wav'),target=str(folder/'target.wav'),output=str(output)))
            self.worker(ROOT/'backend/seed_worker.py',request)
            audio = sf.info(str(output))
            check(audio.samplerate==44100 and audio.frames==frames,'Seed-VC 输出时长异常')
            rate, seconds = 44100, frames/44100
            if patch:
                self.progress = dict(percent=95,msg='对齐选区并平滑衔接')
                merged = folder/'merged.wav'
                rate, seconds = rvc.splice(rvc.result_dir(patch['take'])/'sample.wav',output,
                                           merged,patch,context,folder/'source.wav')
                merged.replace(output)
            if self.stopped:
                raise rvc.MediaInterrupted()
            save(result/'info.json',dict(**rvc.song_origin(job['source']),id=self.key,taskId=self.task_id,
                 engine='seed',reference=job['reference'],source=Path(job['source']).name,
                 name=job['name']+' · Seed-VC',pitch=job['pitch'],diffusion=job['diffusion'],
                 guidance=job['guidance'],duration=round(seconds,3),rate=rate,patch=patch))
            result.rename(self.target)
        return dict(state='done',msg='Seed-VC 换声完成')
