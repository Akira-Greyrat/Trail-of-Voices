"""One queue item per song. Stable output keys survive new queue attempts."""
import json
import os
from pathlib import Path
import shutil
import tempfile

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

import cover_env
import cover_repair
import cover_projects
import cover_source
import rvc
import seed_vc
import song
import song_lyrics
import song_mix
import training_asr
import trial_segments
from common import DATA, FF, SR, load, safe, save
from rvc import check, valid_file

router = APIRouter(prefix='/api/cover/runs')
RUNS = DATA/'cover-runs'
DRAFT = DATA/'cover-draft.json'


@router.get('/draft')
def read_draft():
    try:
        value = load(DRAFT, {})
        if value.get('version') == 1 and isinstance(value.get('input'), dict):
            return value
    except (OSError, ValueError, AttributeError):
        pass
    return {}


@router.post('/draft')
def write_draft(req:dict):
    if not req:
        DRAFT.unlink(missing_ok=True)
        return {}
    entry = req.get('input')
    check(req.get('step') in ('song','voice','export') and isinstance(entry,dict),'草稿步骤无效')
    check(len(json.dumps(entry,ensure_ascii=False).encode())<=1024*1024,'草稿内容过长')
    check(isinstance(entry.get('source'),dict) or entry.get('key'),'请先选择歌曲')
    save(DRAFT,dict(version=1,step=req['step'],input=entry))
    return {}

LABELS = dict(stems='歌曲分离', lyrics='歌词识别', voice='RVC 换声',
              align='对齐与智能混音', mix='混音导出', master='成品质检', fix='异常片段修复')
TRIAL = dict(stems='片段分离', voice='片段换声', compare='准备人声对比')


@router.post('/recommend')
def recommend_trial(req:dict):
    return trial_segments.recommend(req)


@router.post('/preview')
def preview_trial(req:dict):
    return trial_segments.preview(req)


@router.post('/pitch')
def suggest_pitch(req:dict):
    span = trial_segments.selection(req)
    engine = req.get('engine')
    check(engine in ('rvc','seed'),'请选择换声引擎')
    if engine == 'seed':
        key = req.get('reference')
        check(isinstance(key,str) and key in cover_env.references(),'请选择带主参考录音的音色')
        path = cover_env.reference_path(key)
        target = trial_segments.pitch_profile(path,length=12)
    else:
        row = rvc.registered_model(req)
        target = row.get('pitchProfile') or (row.get('reference') or {}).get('pitch')
    original = trial_segments.pitch_profile(*span)
    shift = trial_segments.octave_shift(original,target) if original and target else None
    return dict(original=original,target=target,shift=shift,
                fromReference=engine=='rvc' and bool(target) and not row.get('pitchProfile'))


def record(key):
    check(isinstance(key, str) and song.ID.fullmatch(key), '无效的自动翻唱编号')
    return RUNS/(key+'.json')


def trial_file(key):
    return RUNS/'trials'/(key+'.wav')


def trim_trials(latest):
    # Only expire cached comparisons. Never scan or prune user-selected export directories.
    try:
        older = [p for p in latest.parent.glob('*.wav') if p != latest and song.ID.fullmatch(p.stem)]
        for path in sorted(older,key=lambda p:p.stat().st_mtime_ns,reverse=True)[9:]:
            if load(record(path.stem),{}).get('trial'):
                path.unlink(missing_ok=True)
    except (OSError, ValueError):
        pass  # A player may still hold an old clip. Try again after the next trial.


@router.get('')
def archive():
    """Keep completed work discoverable after it leaves the task queue."""
    items = []
    for path in sorted(RUNS.glob('*.json'), reverse=True):
        if not song.ID.fullmatch(path.stem) or path.is_symlink():
            continue
        try:
            data = load(path)
            if not isinstance(data, dict) or not data.get('finished'):
                continue
            trial = data.get('trial') or {}
            title = data.get('title') or trial.get('source') or data.get('path') or path.stem
            model = data.get('voice') or trial.get('model') or ''
            items.append(dict(runId=path.stem, songKey=data.get('song'), text=Path(title).name,
                              model=Path(model).name if model else '',
                              label='片段试唱' if trial else '异常片段修复' if data.get('repair') else '自动翻唱'))
        except (ValueError, OSError, TypeError, AttributeError):
            continue
    return items


@router.get('/{key}')
def info(key: str):
    state = load(record(key), {})
    if state.get('trial'):
        return dict(state, available=bool(state.get('finished') and valid_file(trial_file(key))))
    return dict(state, available=bool(state.get('path') and valid_file(Path(state['path']))))


@router.post('/{key}/vocal-check')
def recheck_vocals(key:str):
    path = record(key)
    state = load(path,{})
    check(state.get('finished') and not state.get('trial') and state.get('take')==key,
          '请选择已完成的整曲翻唱')
    levels = state.get('draft',{}).get('levels',{})
    report = song_mix.vocal_check(dict(song=state['song'],take=key,offset=levels.get('offset',0)))
    check(load(path,{})==state,'翻唱记录已变动，请刷新后重试')
    save(path,dict(state,vocalCheck=report))
    return report


@router.get('/{key}/compare')
def listen(key: str):
    state = info(key)
    check(state.get('trial') and state['available'], '试唱已过期，请重新试唱')
    return FileResponse(trial_file(key), media_type='audio/wav',
                        headers={'X-Comparison':json.dumps(state['stats'])})


def output(key):
    state = info(key)
    check(state['available'] and not state.get('trial'), '成品文件不存在或已移走')
    return Path(state['path'])


@router.get('/{key}/audio')
def audio(key: str):
    return FileResponse(output(key))


@router.get('/{key}/peaks')
def peaks(key: str):
    """Use short-window RMS so limited masters still show their dynamics."""
    import numpy as np
    parts = []
    for block in cover_source.chunks(output(key), 0, ['-ac','2','-ar','8000','-f','s16le']):
        samples = np.frombuffer(block, dtype='<i2').astype(np.float32) / 32768
        # Average power across both channels without cancelling out-of-phase audio.
        starts = np.arange(0, len(samples), 256)
        power = np.add.reduceat(samples * samples, starts)
        parts.append(power / np.minimum(256, len(samples) - starts))
    check(parts, '无法读取成品波形')
    values = np.concatenate(parts)
    width = min(600, len(values))
    edges = np.arange(width + 1) * len(values) // width
    return np.sqrt(np.add.reduceat(values, edges[:-1]) / np.diff(edges)).round(5).tolist()


@router.post('/{key}/open')
def reveal(key: str):
    os.startfile(output(key).parent)
    return {}


def song_settings(item, change):
    """Merge a single song without passing another engine's controls to it."""
    check(isinstance(change,dict), '单曲设置无效')
    engine = change.get('engine', item.get('engine','rvc'))
    check(engine in ('seed','rvc'), '请选择换声引擎')
    rvc_only = {'model','indexRate','protect','rms'}
    seed_only = {'reference','diffusion','guidance'}
    common = {'engine','track','mode','pitch','format','path','loudness','language','autoRepair','dry','inherit'}
    allowed, unused = (seed_only,rvc_only) if engine=='seed' else (rvc_only,seed_only)
    check(set(change) <= common | allowed, '单曲设置无效')
    check(all(type(change[k]) is bool for k in ('dry','autoRepair','inherit') if k in change),
          '单曲开关无效')
    if engine!=item.get('engine','rvc'):
        check(bool(change.get('model' if engine=='rvc' else 'reference')), '切换引擎后请指定音色')
        item.pop('pitch',None)
    for key in unused:
        item.pop(key,None)
    if engine=='rvc' and change.get('model',item.get('model'))!=item.get('model'):
        for key in ('indexRate','rms','protect'):
            item.pop(key,None)
    if change.get('mode',item.get('mode'))!=item.get('mode'):
        item.pop('loudness',None)
        item.pop('diffusion',None)
    item.update(change)


def prepare_batch(req, probe, uid):
    more = req.get('additional', [])
    overrides = req.get('overrides', {})
    check(isinstance(overrides,dict), '单曲设置无效')
    check(isinstance(more,list) and len(more)<500,'一次最多选择 500 首歌曲')
    check(all(isinstance(f,str) for f in more) and set(overrides)<=set(more),'单曲设置与歌曲列表不匹配')
    if req.get('song'):
        check(not more,'复用分轨时请单独提交')
        return [prepare(req,0,uid())]
    check(not more or req.get('trial') is None,'试唱仅支持一首歌曲')
    seen, jobs = set(), []
    for i, source in enumerate([req.get('source'),*more]):
        check(isinstance(source,str) and Path(source).is_absolute(),'请选择歌曲或视频')
        path = Path(source).resolve()
        check(path not in seen,'重复选择了 '+path.name)
        check(valid_file(path),'找不到歌曲文件 '+path.name)
        seen.add(path)
        try:
            count = len(probe(path)['tracks'])
            item = dict(req,source=str(path),track=0 if i else req.get('track',0))
            item.pop('additional',None)
            item.pop('overrides',None)
            if i:
                song_settings(item, overrides.get(source, {}))
            jobs.append(prepare(item,count,uid()))
        except HTTPException as exc:
            if not more:
                raise
            raise HTTPException(exc.status_code,path.name+' · '+str(exc.detail)) from exc
    return jobs


def prepare(req, track_count, run):
    cfg = cover_env.settings()
    mode = req.get('mode', cfg['mode'])
    check(mode in ('quality', 'quick', 'custom'), '请选择工作流预设')
    steps = dict(cover_env.PRESETS.get(mode, cfg['custom']))
    fmt = req.get('format', 'wav')
    check(fmt in ('wav', 'flac', 'mp3'), '请选择 WAV、FLAC 或 MP3')
    trial = req.get('trial')
    others = []
    if trial is not None:
        check(isinstance(trial, dict), '请指定试唱范围')
        others = trial.get('others', [])
        check(isinstance(others, list) and len(others) <= 3 and
              all(isinstance(v, str) and v.strip() for v in others), '每次最多添加 3 个对比音色')
        start, length = trial.get('start'), trial.get('length')
        check(type(start) in (float,int) and 0 <= start <= 86400 and
              type(length) in (float,int) and 1 <= length <= song_mix.PREVIEW, '试唱范围无效')
        trial = dict(start=start, length=length)
    dest = '' if trial else req.get('path') or ''
    check(isinstance(dest,str) and (not dest or (Path(dest).is_absolute() and Path(dest).is_dir())),
          '请选择已有的导出目录')
    key = req.get('song') or run
    check(isinstance(key,str) and song.ID.fullmatch(key), '请选择已有歌曲分轨')
    folder = song.OUTPUTS/key
    split = None
    if req.get('song'):
        song.result_dir(key)
        check(valid_file(folder/'instrumental.wav'), '该分轨缺少伴奏')
        path, _ = song_lyrics.track(key)
        stem = path.stem
        source = load(folder/'info.json')['source']
    else:
        dry = req.get('dry') is True
        split = song.prepare(dict(source=req['source'], track=req.get('track',0),
                                  harmony=steps['harmony'], dry=dry), track_count)['request']
        stem = 'dry' if dry else 'lead' if steps['harmony'] else 'vocals'
        source = Path(req['source']).name
    asr = not trial and steps['lyrics'] and cfg['alignment']=='whisper' and not (folder/'lyrics.json').exists()
    language = req.get('language','auto')
    check(language in ('auto','ja','zh','en'), '识别语言无效')
    if asr:
        try:
            training_asr.environment()
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
    engine = req.get('engine','rvc')
    check(engine in ('rvc','seed'),'请选择换声引擎')
    params = dict(source=str(folder/(stem+'.wav')))
    if engine=='seed':
        params.update({k:req[k] for k in ('reference','pitch','guidance','diffusion') if k in req})
        params.setdefault('diffusion',10 if mode=='quick' else 25)
        voice = seed_vc.prepare(params,pending_source=bool(split))
        for k in ('reference','pitch','guidance','diffusion'):
            params[k] = voice['request'][k]
    else:
        params.update({k:req[k] for k in ('model','pitch','indexRate','rms','protect') if k in req})
        if steps['pitch'] and rvc.environment()[0]['engine']=='nvidia':
            params['correction'] = 35
        voice = rvc.prepare(params, pending_source=bool(split))
        # Later changes to a model's defaults must not alter queued jobs or resumed trials.
        params.update({k:voice['request'][k] for k in rvc.CONTROLS if k in voice['request']})
    fix = steps['master'] and req.get('autoRepair') is True and not trial
    plan = [k for k in LABELS if (k!='lyrics' or asr) and (k!='master' or steps['master'])
            and (k!='fix' or fix)]
    project = cover_projects.catalog()['items'].get(key, {})
    job = dict(run=run, engine=engine, song=key, split=split, params=params, steps=steps, plan=list(TRIAL) if trial else plan, mode=mode,
               language=language, dest=dest, format=fmt, inherit=req.get('inherit',True) is True,
               revision=project.get('revision',''))
    if not trial:
        job['loudness'] = song_mix.loudness_target(req, -14 if steps['mix'] else 0)
    if fix:
        from tts import uid
        job['repairId'] = uid()
    if trial:
        job['trial'] = trial
        if others:
            field = 'reference' if engine == 'seed' else 'model'
            ids = [params[field], *others]
            check(len(set(ids)) == len(ids), '请勿重复选择同一音色')
            # Resolve all models before starting separation. Keep one set of trial
            # controls, with retrieval disabled only for models without an index.
            variants = [dict(name=voice['model'], **{field: params[field]})]
            for value in others:
                candidate = {**params, field: value}
                if engine == 'rvc':
                    candidate['indexRate'] = req.get('indexRate', params.get('indexRate', .6))
                spec = (seed_vc if engine == 'seed' else rvc).prepare(candidate, pending_source=bool(split))
                option = dict(name=spec['model'], **{field: value})
                if engine == 'rvc':
                    option['indexRate'] = spec['request']['indexRate']
                variants.append(option)
            job['variants'] = variants
    label = ('Seed-VC' if engine=='seed' else 'RVC') + (' 片段试唱' if trial else ' 自动翻唱')
    if others:
        label += f' · {len(others)+1} 个音色'
    return dict(kind='cover_run',label=label, model=voice['model'], text=source,
                songKey=key, runId=run, request=job)


def completed(task):
    return bool(load(record(task['runId']), {}).get('finished'))


def validate(job):
    record(job['run'])
    if job['dest']:
        check(Path(job['dest']).is_dir(), '导出目录已移走，请恢复目录后重试')


def balance(job, pair, notes):
    files, _, original, _ = song_mix.sources(pair)
    steps = job['steps']
    offset = 0
    if steps['timing'] and original:
        delay = song_mix.alignment(song_mix.envelope(original), song_mix.envelope(files['voice']))
        if delay is None:
            notes.append('未检测到可靠的时间偏移，按原时间起点混音')
        offset = delay or 0
    gains = dict(voice=0, instrumental=0, backing=-3)
    if steps['mix']:
        try:
            suggestion = song_mix.smart_balance(dict(pair,offset=offset))
            gains.update(suggestion['levels'])
            text = f"智能混音 · 主唱 {gains['voice']:+g} dB · 伴奏 0 dB"
            if 'backing' in files:
                text += f" · 和声 {gains['backing']:+g} dB"
            notes.append(text)
        except HTTPException:
            try:
                gains['voice'] = song_mix.match_voice(pair)['gain']
                notes.append('有效合奏片段不足，仅匹配原唱响度')
            except HTTPException:
                notes.append('无法可靠匹配响度，保留主唱原音量')
    levels = dict(**gains, offset=offset, compression=30,
                  reverb=8, body=0, presence=0, air=0, deess=20 if steps['mix'] else 0,
                  backingOffset=0, backingReverb=0, backingWidth=100)
    return dict(levels=levels, backingTake='', toneEnabled=True, start=0, format=job['format'],
                muted=dict(voice=False, instrumental=False, backing='backing' not in files),
                master=steps['master'], loudness=job.get('loudness',0))


def register(job, draft):
    # Never switch a project away from a mix edited while the job ran.
    key, take = job['song'], job['run']
    with cover_projects.lock:
        data = cover_projects.catalog()
        project = data['items'].get(key)
        if project and take in project['drafts']:
            return True
        if (project or {}).get('revision','') != job['revision']:
            return False
    try:
        cover_projects.write(key, dict(revision=job['revision'],take=take,draft=draft), keep_selection=True)
        return True
    except HTTPException as exc:
        if exc.status_code == 409:
            return False
        raise


class Session(rvc.MediaSession):
    operation = '自动翻唱'

    def __init__(self, task):
        self.task = task
        self.child = None
        self.stage = None
        super().__init__(task)
        self.key = self.job['run']
        self.file = record(self.key)
        self.trial = self.job.get('trial')
        self.variants = self.job.get('variants') or [{}]
        self.voice_index = 0
        self.converter = seed_vc if self.job.get('engine')=='seed' else rvc
        labels = dict(TRIAL if self.trial else LABELS)
        if self.converter is seed_vc:
            labels['voice'] = 'Seed-VC 换声'
        if not self.job['split']:
            labels['stems'] = '复用分轨'
        if not self.job['steps']['timing']:
            labels['align'] = '智能混音' if self.job['steps']['mix'] else '准备混音'
        elif not self.job['steps']['mix']:
            labels['align'] = '时间校准'
        self.repair_group = (0,1)
        if self.job.get('repair'):
            labels.update(voice='异常片段换声',align='复用原混音',master='修复后复查')
        self.state = load(self.file, dict(song=self.job['song'], take=self.key, notes=[], done=[],
                                          plan=[labels[k] for k in self.job['plan']]))
        self.state.update(title=task.get('text',''), voice=task.get('model',''))
        if self.job.get('repair'):
            self.state['repair'] = self.job['repair']
        if self.trial:
            params, split = self.job['params'], self.job['split']
            controls = ({k:params[k] for k in ('reference','pitch','guidance','diffusion')}
                        if self.converter is seed_vc else rvc.parameters(params))
            self.state['trial'] = dict(self.trial, **controls,engine=self.job.get('engine','rvc'),mode=self.job['mode'],
                                       model=params.get('model'), source=split['source'] if split else '',
                                       track=split['track'] if split else 0, dry=Path(params['source']).stem=='dry')
            if self.job.get('variants'):
                self.state['trial']['variants'] = self.variants

    @property
    def progress(self):
        stage, child = self.stage, self.child
        if not stage:
            return dict(percent=1,msg='检查翻唱工程')
        plan = self.job['plan']
        i = plan.index(stage)
        current = child.progress if child else self._progress
        inner = current.get('percent') or 0
        msg = current.get('msg') or self.state['plan'][i]
        if stage=='voice' and self.job.get('repair'):
            j,count = self.repair_group
            inner = (100*j+inner)/count
            msg = f'修复第 {j+1}/{count} 组 · {msg}'
        if stage == 'voice' and len(self.variants) > 1:
            inner = (100*self.voice_index + inner)/len(self.variants)
            msg = f"{self.voice_index+1}/{len(self.variants)} · {self.variants[self.voice_index]['name']} · {msg}"
        return dict(percent=min(99, round((i+inner/100)*100/len(plan))),
                    msg=f'{i+1}/{len(plan)} · {msg}')

    @progress.setter
    def progress(self, value):
        self._progress = value

    def cancel(self):
        super().cancel()
        child = self.child
        if child:
            child.cancel()

    def checkpoint(self):
        save(self.file,self.state)

    def guard(self):
        if self.stopped:
            raise rvc.MediaInterrupted()

    def execute(self, module, request, **options):
        self.child = module.Session(dict(id=self.task['id'],attempt=self.key, request=request, **options))
        try:
            self.guard()
            status = self.child.wait()
            if status['state']=='stopped':
                raise rvc.MediaInterrupted()
            check(status['state']=='done', status.get('msg') or '处理失败')
        finally:
            self.child = None

    def export(self, pair):
        job = self.job
        draft = self.state['draft']
        dest = Path(job['dest']) if job['dest'] else RUNS/self.key
        if not job['dest']:
            dest.mkdir(exist_ok=True)
        params = dict(**pair, **draft['levels'], format=job['format'],backingTake=draft.get('backingTake',''),
                      loudness=draft.get('loudness',0),timeline=draft.get('timeline',{}))
        for track in ('voice','instrumental','backing'):
            if draft['muted'][track]:
                params[track] = None
        if not draft.get('toneEnabled',True):
            params.update(body=0,presence=0,air=0,deess=0)
        with tempfile.TemporaryDirectory(dir=dest, prefix='.cover-') as tmp:
            path, meta = song_mix.render(params, Path(tmp), False, runner=self.run)
            if meta.get('normalization'):
                self.state['notes'].append(song_mix.normalization_note(meta['normalization']))
            elif job['steps']['master'] and path.suffix.lower() in ('.wav','.flac'):
                self.guard()
                path, gain = song_mix.reserve_headroom(path, self.run)
                if gain:
                    self.state['notes'].append(f'为真峰值预留余量，成品整体降低 {abs(gain):.1f} dB')
            if job.get('inherit',True) and path.suffix in ('.flac','.mp3'):
                self.guard()
                path = song_mix.tag_output(path, job['song'], {}, True, self.state['notes'])
            prefix = safe(Path(self.task['text']).stem)+'_'+safe(meta['name'])+'_翻唱'
            self.guard()
            for i in range(1000):
                target = dest/(prefix+(f'_{i+1}' if i else '')+path.suffix)
                try:
                    # Rename on Windows never replaces an existing file.
                    if os.name=='nt':
                        path.rename(target)
                    else:
                        os.link(path, target)
                except FileExistsError:
                    continue
                self.state['path'] = str(target)
                return
            raise ValueError('同名文件过多，请整理导出目录')

    def step(self, stage):
        job, state = self.job, self.state
        key = job['song']
        pair = dict(song=key,take=self.key)
        folder = song.OUTPUTS/key
        if stage=='stems':
            if job['split'] and not folder.exists():
                self.execute(song, job['split'])
            song.result_dir(key)
            if job['split']:
                check(load(folder/'info.json')['taskId']==self.task['id'], '分轨编号冲突')
            check(valid_file(Path(job['params']['source'])) and valid_file(folder/'instrumental.wav'),
                  '选定的人声或伴奏不存在')
        elif stage=='lyrics':
            if not (folder/'lyrics.json').exists():
                self.execute(song_lyrics,dict(song=key,revision='',language=job['language']))
        elif stage=='voice':
            if not (rvc.OUTPUTS/self.key).exists():
                if job.get('repair'):
                    cover_repair.render(self)
                else:
                    self.execute(self.converter, self.converter.prepare(job['params'])['request'])
            meta = load(rvc.result_dir(self.key)/'info.json')
            check(meta.get('taskId')==self.task['id'] and meta.get('songKey')==key, '换声版本编号冲突')
        elif stage=='align':
            state['draft'] = job.get('mixDraft') or balance(job, pair, state['notes'])
        elif stage=='mix':
            self.export(pair)
        elif stage=='master':
            state['quality'] = song_mix.quality(Path(state['path']))
            try:
                import cover_quality
                def scan_progress(fraction):
                    self.progress = dict(percent=20+int(fraction*79),msg=f'全曲音色检测 · {fraction:.0%}')
                state['vocalCheck'] = cover_quality.inspect(job,rvc.result_dir(self.key)/'sample.wav',
                    state['quality']['duration'],state['draft']['levels']['offset'],self.guard,scan_progress)
            except rvc.MediaInterrupted:
                raise
            except Exception:
                import logging
                logging.exception('Vocal checks unavailable')
                state['notes'].append('人声复查未完成，已保留成品和响度报告')
        elif stage=='fix':
            report = state.get('vocalCheck')
            if not report or not report['count']:
                state['notes'].append('未发现需修复的片段' if report else '复查未完成，已跳过自动修复')
                return
            # Publish the original first. The child has its own take, mix, report
            # and durable phase checkpoints, and cannot schedule another repair.
            register(job,state['draft'])
            spec = cover_repair.prepare(key,self.key,state['draft'],report,job['repairId'])
            spec['request']['inherit'] = job.get('inherit',True)
            spec['request']['dest'] = job['dest']
            self.child = Session(dict(spec,id=self.task['id'],attempt=job['repairId']))
            try:
                self.guard()
                status = self.child.wait()
                if status['state']=='stopped':
                    raise rvc.MediaInterrupted()
                check(status['state']=='done',status.get('msg') or '修复失败')
                state['repairRun'] = job['repairId']
            finally:
                self.child = None

    def audition(self):
        """Keep short clips out of both libraries. Retain scratch tracks only until comparison is ready."""
        import soundfile as sf
        job, state = self.job, self.state
        start, length = self.trial['start'], self.trial['length']
        # Leave context at each cut for separation and F0 estimation. Trim it before playback.
        head = min(.8, start)
        window = (start-head, length+head+.8)
        root = RUNS/('trial-'+self.key)
        root.mkdir(exist_ok=True)
        check(root.resolve().parent == RUNS.resolve() and not root.is_symlink(), '试唱目录无效')
        source = Path(job['params']['source'])
        original = root/'stems'/source.name
        takes = [root/('voice' if i == 0 else f'voice-{i}')/'sample.wav' for i in range(len(self.variants))]
        output = trial_file(self.key)
        output.parent.mkdir(exist_ok=True)
        state['done'] = []
        for k, stage in enumerate(job['plan']):
            self.guard()
            self.stage = stage
            self.progress = dict(percent=2, msg=state['plan'][k])
            self.checkpoint()
            if stage == 'stems':
                if not valid_file(original):
                    if job['split']:
                        self.execute(song, job['split'], preview_window=window, preview_target=original.parent)
                    else:
                        check(valid_file(source), '原始分轨已移走')
                        original.parent.mkdir(exist_ok=True)
                        with tempfile.TemporaryDirectory(dir=root) as tmp:
                            clip = Path(tmp)/'input.wav'
                            self.run(FF+['-ss',str(window[0]),'-t',str(window[1]),'-i',str(source),
                                         '-ar',str(SR),'-c:a','pcm_s24le',str(clip)])
                            clip.replace(original)
                audio = sf.info(str(original))
                count = min(round(length*SR),audio.frames-round(head*SR))
                check(audio.samplerate == SR and count >= SR, '试唱至少需要 1 秒，请将起点提前')
                state['trial']['length'] = round(count/SR,3)
            elif stage == 'voice':
                for i, converted in enumerate(takes):
                    self.guard()
                    self.voice_index = i
                    if not valid_file(converted):
                        params = {**job['params'], **self.variants[i], 'source':str(original)}
                        self.execute(self.converter,self.converter.prepare(params)['request'],preview_target=converted.parent)
            elif stage == 'compare':
                first = round(head*SR)
                timing = job['steps']['timing']
                reference = song_mix.envelope(original) if timing else None
                versions = []
                unaligned = []
                for i, converted in enumerate(takes):
                    self.guard()
                    offset = song_mix.alignment(reference, song_mix.envelope(converted)) if timing else 0
                    if offset is None:
                        unaligned.append('ABCD'[i] if len(takes)>1 else '换声')
                    versions.append(song_mix.clip(converted,first,count,offset or 0))
                state['notes'] = ['、'.join(unaligned)+' 未检测到可靠的时间偏移，使用原时间起点'] if unaligned else []
                versions.append(song_mix.clip(original,first,count,0))
                # A new separation is already windowed. Reused stems start at
                # the beginning of the song, even when the trial starts later.
                backing = (original if job['split'] else source).with_name('instrumental.wav')
                instrumental = None
                if valid_file(backing):
                    try:
                        position = first if job['split'] else round(start*SR)
                        track = song_mix.clip(backing,position,count,0)
                        if abs(track).max() > 1e-6:
                            instrumental = track
                    except HTTPException:
                        state['notes'].append('伴奏读取失败，本次仅对比人声')
                wav, state['stats'] = song_mix.compare_audio(versions,0,instrumental=instrumental)
                self.guard()
                temp = root/'compare.wav'
                temp.write_bytes(wav)
                temp.replace(output)
            state['done'].append(stage)
            self.checkpoint()
        state['finished'] = True
        self.checkpoint()
        shutil.rmtree(root, ignore_errors=True)
        trim_trials(output)
        return dict(state='done',msg='试唱完成，可切换原声与换声')

    def process(self):
        state = self.state
        try:
            validate(self.job)
            RUNS.mkdir(parents=True, exist_ok=True)
            if self.trial:
                return self.audition()
            # A cancelled job may have been cleaned up before the user chose retry.
            if 'stems' in state['done']:
                self.stage = 'stems'
                folder = song.OUTPUTS/self.job['song']
                if self.job['split'] and not folder.exists():
                    state['done'] = []
                else:
                    self.step('stems')
            if 'voice' in state['done'] and not (rvc.OUTPUTS/self.key).exists():
                state['done'] = [k for k in state['done'] if k in ('stems','lyrics')]
            if 'mix' not in state['done'] or not valid_file(Path(state['path'])):
                state['done'] = [k for k in state['done'] if k not in ('mix','master','fix')]
                state.pop('quality',None)
                state.pop('vocalCheck',None)
                state.pop('path',None)
            if 'align' not in state['done']:
                state['notes'] = []
                state.pop('draft',None)
            for stage in self.job['plan']:
                if stage in state['done']:
                    continue
                self.guard()
                self.stage = stage
                self.progress = dict(percent=2,msg=state['plan'][len(state['done'])])
                self.checkpoint()
                self.step(stage)
                state['done'].append(stage)
                self.checkpoint()
            self.guard()
            self.stage = None
            if not register(self.job,state['draft']):
                state['notes'].append('工程已更改，保留现有选择。新主唱可从版本列表中打开。')
            state['finished'] = True
            self.checkpoint()
            return dict(state='done',msg='自动翻唱完成 · '+Path(state['path']).name)
        except (HTTPException, ValueError, OSError, RuntimeError) as exc:
            labels = TRIAL if self.trial else LABELS
            name = 'Seed-VC 换声' if self.stage=='voice' and self.converter is seed_vc else labels.get(self.stage,'翻唱工程')
            if self.stage == 'voice' and len(self.variants) > 1:
                name += ' · '+self.variants[self.voice_index]['name']
            return dict(state='error',msg=name+' · '+str(getattr(exc,'detail',exc)))
