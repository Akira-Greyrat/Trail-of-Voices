import os,sys,threading,subprocess,socket,shutil,secrets,time,re,json,msvcrt,math
from datetime import datetime
from fastapi import FastAPI,HTTPException,Request
from fastapi.responses import FileResponse,JSONResponse
import uvicorn
import environment as env
import preferences as pref
import dialogue
import tts
from common import ROOT,DATA,JOBS,MODELS,ASR,HT,FF,SR,Path,save,load,classify,asr_block

# The compatibility UI stays the default. Only the preview launcher opts in.
preview_version = os.getenv('VOICE_STUDIO_PREVIEW')
desktop_071 = preview_version == '071'
shelf_preview = desktop_071 or preview_version == '070'
ebook_preview = shelf_preview or preview_version == '069'
next_preview = preview_version in ('068', '069', '070', '071')
if next_preview: preview_version = '067'
DESKTOP_PREVIEW = preview_version in ('1', '5', '042', '043', '044', '045', '050', '051', '052', '053', '054', '055', '060', '061','062','063','064','065','066','067')
desktop = ROOT/'desktop'/{'067':'dist-067','066':'dist-066','065':'dist-065','064':'dist-064','063':'dist-063','062':'dist-062','061':'dist-061','060':'dist-060','055':'dist-055','054':'dist-054','053':'dist-053','052':'dist-052','051':'dist-051','050':'dist-050','045':'dist-045','044':'dist-044','043':'dist-043','042':'dist-042', '5':'dist-05'}.get(preview_version, 'dist')
if next_preview: desktop = ROOT/'desktop'/('dist-071' if desktop_071 else 'dist-070' if shelf_preview else 'dist-069' if ebook_preview else 'dist-068')
app=FastAPI(openapi_url=None)
if DESKTOP_PREVIEW:
    from fastapi.staticfiles import StaticFiles
    app.mount('/desktop', StaticFiles(directory=desktop), name='desktop')
    if DATA.resolve() == (ROOT/'data').resolve():
        raise RuntimeError('请使用独立于旧版的桌面数据目录')
    if not (DATA/'preferences.json').exists():
        # Share model locations only. Never inherit project roots or voice records.
        previous = load(ROOT/'data'/'preferences.json', {})
        DATA.mkdir(parents=True, exist_ok=True)
        save(DATA/'preferences.json', {k: previous[k] for k in (
            'folder','engine','cu128','cpu','ttsRuntime','ttsRuntimes','ttsFolder','ttsModel',
            'ttsAssets','ttsAssetCache','ttsDownloadFolder'
        ) if k in previous})
app.include_router(tts.router)
token=secrets.token_urlsafe(32)
mutex=threading.RLock()
active=None
last_project=None
scheduler=None
proc=None
flags=subprocess.CREATE_NO_WINDOW
JOBS.mkdir(parents=True,exist_ok=True)

@app.middleware('http')
async def protect(request:Request,call_next):
    if request.url.path.startswith('/api/') and not secrets.compare_digest(
        request.headers.get('authorization','') or (request.query_params.get('key','') if request.url.path.endswith('/audio') else ''),token):
        return JSONResponse({'detail':'请从桌面程序重新打开'},403)
    response=await call_next(request)
    response.headers['Referrer-Policy']='no-referrer'
    response.headers['Cache-Control']='no-store'
    return response

@app.exception_handler(Exception)
async def problem(request,exc):
    return JSONResponse({'detail':str(exc)},400)

@app.get('/')
def index(): return FileResponse(desktop/'index.html' if DESKTOP_PREVIEW else ROOT/'web/index.html')

@app.get('/queue.js')
def queue_js():return FileResponse(ROOT/'web/queue.js',media_type='text/javascript')

@app.get('/voices.js')
def voices_js():return FileResponse(ROOT/'web/voices.js',media_type='text/javascript')

@app.get('/voices.css')
def voices_css():return FileResponse(ROOT/'web/voices.css')

@app.post('/api/tts/setup')
def configure_tts(req:dict):
    with mutex:
        if scheduler and req.get('action') not in ('open', 'qwenSource', 'audioCppDownload') and any(t['kind'] in ('training_check','training_lora','training_compare') for t in scheduler.live):
            raise HTTPException(409,'训练期间请勿切换环境，请先完成或取消任务')
        try:
            return tts.configure(req)
        except (OSError, ValueError) as exc:
            raise HTTPException(400,str(exc)) from exc

@app.post('/api/tts/generate')
def synthesize(req:dict):
    with mutex:
        if scheduler:
            from desktop_tasks import generation_specs
            ids=enqueue(generation_specs(req))
            return dict(scheduler.snapshot(),accepted=ids)
        require(active is None,'请先等待分离任务完成')
        return tts.generate(req)

@app.get('/controls.js')
def controls():return FileResponse(ROOT/'web/controls.js',media_type='text/javascript')

@app.get('/controls.css')
def controls_css():return FileResponse(ROOT/'web/controls.css',media_type='text/css')

@app.get('/workspace.js')
def workspace():return FileResponse(ROOT/'web/workspace.js',media_type='text/javascript')

@app.get('/workspace.css')
def workspace_css():return FileResponse(ROOT/'web/workspace.css')

@app.get('/settings.js')
def settings_js():return FileResponse(ROOT/'web/settings.js',media_type='text/javascript')

@app.get('/settings.css')
def settings_css():return FileResponse(ROOT/'web/settings.css')

@app.get('/studio.js')
def js(): return FileResponse(ROOT/'web/studio.js',media_type='text/javascript')

@app.get('/studio.css')
def css(): return FileResponse(ROOT/'web/studio.css')

def require(ok,msg):
    if not ok: raise HTTPException(400,msg)

def project(uid):
    require(re.fullmatch(r'\d{8}_\d{6}_\d{6}',uid),'项目编号无效')
    for folder in (pref.root(),JOBS,*map(Path,env.prefs().get('previousRoots',[]))):
        if (folder/uid/'request.json').is_file():return folder/uid
    raise HTTPException(404,'找不到项目')

def status(job):
    state=load(job/'status.json',{})
    if scheduler:
        item=scheduler.project(job.name)
        if item:
            if item['state']=='running' and state.get('state')=='running':
                return dict(state,taskId=item['id'])
            return dict(state=item['state'],msg=item['msg'],action=item['kind'],taskId=item['id'],percent=0)

    if job==active and proc and state.get('state')=='done':
        state.update(state='running',msg='结果已写入，正在释放计算资源')
    if state.get('state')=='running' and job!=active:
        state.update(state='error',msg='上次处理被中断，可用原参数重新创建')
    return state

def summary(job):
    files=[name for name in ['mix.wav','vox.wav','music.wav','sfx.wav','rows.json','worker.log'] if (job/name).exists()]
    batch=load(job/'export.json')
    if batch and not Path(batch['folder']).is_dir():batch=None
    return dict(uid=job.name,files=files,cfg=load(job/'request.json'),status=status(job),
                media=load(job/'media.json'),export=batch)

@app.get('/api/projects')
def projects():
    with mutex:
        jobs = pref.find_jobs()
        if DESKTOP_PREVIEW:
            return indexed_projects(DATA/'projects.sqlite3', jobs, active, summary)
        return [summary(job) for job in jobs]


if DESKTOP_PREVIEW:
    from desktop_services import indexed_projects, install_events, clip_pcm

    def desktop_snapshot():
        with mutex:
            job = last_project
            current = dict(uid=job.name, **status(job)) if job else None
        return {'queue': scheduler.snapshot() if scheduler else tts.progress(True), 'transfer': dict(env.transfer), 'project': current,
                **({'mcp': {'revision': mcp.revision}} if next_preview else {})}

    install_events(app, token, desktop_snapshot)

    @app.get('/api/projects/{uid}/pcm')
    def pcm(uid:str,kind:str,start:float,end:float):
        require(kind in ('vox','mix','music','sfx'), '音轨错误')
        return clip_pcm(project(uid)/(kind+'.wav'), start, end)


@app.get('/api/info')
def info():return {**env.info(),'general':pref.general(),'dialogueLanguages':dialogue.LANGUAGES}

@app.post('/api/preferences')
def preferences(data:dict):
    try:
        with mutex:
            if data.get('key')=='projects':
                pref.set_root(data.get('value'))
                return info()
            return pref.update(data.get('key'),data.get('value'))
    except (OSError,ValueError) as e:raise HTTPException(400,str(e))

@app.get('/api/system')
def system_report():
    jobs=pref.find_jobs()
    last=next((j for j in jobs if status(j).get('state')=='error'),None)
    return {'machine':pref.machine(),'failure':last.name if last else None,'log':pref.latest_log().name}

@app.get('/api/storage')
def storage_report():return pref.storage()

@app.post('/api/maintenance/{action}')
def maintenance(action:str,data:dict):
    try:
        if action=='verify':return pref.check_models()
        if action=='export':return {'path':pref.export_models(data['folder'])}
        if action=='logs':
            path=pref.latest_log()
            return {'name':str(path),'text':pref.log_text(path)}
        if action=='diagnostics':
            path=pref.diagnostics(status)
            return {'path':str(path)}
        if action=='retry':
            job=project(data['uid'])
            state=status(job)
            require(state.get('state')=='error','该项目不再处于失败状态')
            if scheduler and state.get('taskId'):
                with mutex:
                    if scheduler.contains(state['taskId']):
                        try:
                            scheduler.control('retry',state['taskId'])
                        except ValueError as exc:
                            raise HTTPException(400,str(exc))
                        return summary(job)
            kind=state.get('action','process')
            if kind in ('match','export','fill') and (job/'rows.json').is_file():
                with mutex:launch(job,kind)
                return summary(job)
            cfg=load(job/'request.json')
            cfg.pop('draft',None)
            return create(cfg)
        raise HTTPException(404)
    except (OSError,ValueError) as e:raise HTTPException(400,str(e))

@app.post('/api/locations/{item}')
def open_location(item:str):
    path=env.local_paths().get(item)
    require(path is not None,'未找到该组件，请重新检测')
    folder=path if path.is_dir() else path.parent
    require(folder.is_dir(),'文件夹已移动或不存在')
    try:
        os.startfile(str(folder))
    except OSError as e:
        raise HTTPException(400,'无法打开文件夹，请检查访问权限') from e
    return {'folder':str(folder)}

@app.get('/api/transfer')
def check_transfer():return env.transfer

@app.post('/api/setup')
def setup(data:dict):
    with mutex:
        action=data.get('action')
        if action=='cancel':
            env.cancel.set()
            return {}
        if action in ('bookWidth','voiceWidth'):
            width=data.get('value')
            require(type(width) is int and 180<=width<=480,'目录宽度无效')
            env.change(**{action:width})
            return {}
        if action=='sidebarWidth':
            width=data.get('value')
            require(type(width) is int and 280<=width<=520,'侧栏宽度无效')
            env.change(sidebarWidth=width)
            return {}
        if action=='panel':
            module=data.get('module')
            require(module in ('home','setup','extract','cover','sys','generate','training','books','sampling') and isinstance(data.get('value'),bool),'面板设置无效')
            env.change(panels={**env.prefs().get('panels',{}),module:data['value']})
            return {}
        if action=='collapse':
            env.change(collapsed=bool(data['value']))
            return {}
        if action=='guided':
            key=data.get('value')
            require(key in env.WORKFLOWS,'工作流无效')
            seen=env.workflow_state(env.prefs())['guidedWorkflows']
            if key not in seen:
                env.change(guidedWorkflows=[*seen,key])
            return {}
        require(env.transfer['state']!='running','请先等待当前下载完成')
        if action=='capability':
            key,value=data.get('module'),data.get('value')
            require(key in env.ENGINES and type(value) is bool,'能力设置无效')
            if not value:
                def depends(task):
                    kind = task['kind']
                    if key=='irodori':
                        return kind in ('tts','preload','training_check','training_lora','training_compare')
                    return kind in ('rvc','rvc_train','cover_run') and task.get('request',{}).get('engine')!='seed'
                require(not scheduler or not any(depends(t) for t in scheduler.live),'请先结束该能力的运行、排队或暂停中任务')
                if key=='irodori':
                    tts.unload()
            flags=env.workflow_state(env.prefs())['capabilities']
            env.change(capabilities={**flags,key:value})
            return {}
        try:
            if action=='engine':
                require(data['value'] in env.CHECKS,'请选择 CPU 或 NVIDIA')
                env.change(engine=data['value'])
            elif action=='separator':pref.update('separator',data['value'])
            elif action=='folder':
                path=Path(data['value'])
                require(path.is_absolute() and path.is_dir(),'请选择现有目录')
                with env.tempfile.TemporaryFile(dir=path):pass
                env.change(folder=str(path))
            elif action=='download':env.start(data.get('items'))
            elif action=='offline':
                path=Path(data['value'])
                require(path.is_dir() and path.is_absolute(),'目录不可用')
                env.import_folder(path,env.selected())
            elif action=='weights':
                path=source_path(data['value'])
                candidates=[k for k,(p,size,_,_) in env.MODEL.items()
                            if p.suffix==path.suffix.lower() and path.stat().st_size==size]
                require(len(candidates)==1,'文件不匹配，请选择支持的 .th、.ckpt 或 .pt 原始权重')
                env.start(candidates,path)
            else:raise HTTPException(400,'未知操作')
        except (ValueError,OSError) as e:raise HTTPException(400,str(e))
        return info()

@app.post('/api/choose')
def choose(req:dict):
    kind=req.get('kind')
    require(kind in ['source','songs','art','sub','refs','out','offline','folder','weights','projects','adapter','recordings','recording','pitchSample','voice','dictionary','book','listen','speechPack','speechModel','speechCodec','qwenModel','qwenBinary','coverModel','coverIndex','rvcWeight','rvcPacks','coverBundle'],'选择类型错误')
    result=subprocess.run([sys.executable,'-X','utf8',str(ROOT/'backend/picker.py'),kind],
                          capture_output=True,creationflags=flags)
    require(not result.returncode,result.stderr.decode('utf8','replace'))
    value = result.stdout.decode('utf8').strip()
    return json.loads(value) if kind in ('recordings','songs','rvcPacks') else value

def source_path(value):
    path=Path(value.strip().strip('"'))
    require(path.is_absolute() and path.is_file(),'请填写存在的本地文件绝对路径')
    return path

def probe_media(path, *, song_track=None):
    selection = ['-select_streams','a'] if song_track is None else []
    result=subprocess.run(['ffprobe','-v','error',*selection,'-show_streams','-show_format',
                           '-of','json',str(path)],capture_output=True,creationflags=flags,timeout=40)
    require(not result.returncode,'无法解码，请检查媒体文件和 FFprobe')
    doc=json.loads(result.stdout)
    streams=[s for s in doc['streams'] if s.get('codec_type')=='audio']
    require(streams,'未找到音频流')
    tracks=[]
    for i,s in enumerate(streams):
        tags=s.get('tags',{})
        tracks.append(' · '.join(str(v) for v in (f'音轨 {i+1}',tags.get('language'),tags.get('title'),s.get('codec_name'),str(s.get('channels','?'))+' 声道',str(s.get('sample_rate','?'))+' Hz') if v))
    result = dict(tracks=tracks,duration=float(doc['format'].get('duration',0)),name=path.stem)
    if song_track is not None:
        require(type(song_track) is int and 0 <= song_track < len(streams),'所选音轨已不存在')
        result.update(cover_source.song_details(path, doc, streams[song_track]))
    return result

@app.post('/api/probe')
def probe(req:dict): return probe_media(source_path(req['source']))

@app.post('/api/preview')
def preview(req:dict):
    from fastapi.responses import Response
    path=source_path(req['source'])
    result=subprocess.run(FF+['-ss',str(float(req['start'])),'-i',str(path),'-map',f"0:a:{int(req['track'])}",
                          '-t','12','-ac','2','-ar','44100','-f','wav','-'],creationflags=flags,capture_output=True)
    require(not result.returncode and len(result.stdout)>1000,'该位置没有可播放的音频')
    return Response(result.stdout,media_type='audio/wav')

def enqueue(specs):
    try:
        return scheduler.submit(specs)
    except ValueError as exc:
        raise HTTPException(400,str(exc))

if preview_version in ('060','061','062','063','064','065','066','067'):
    import books
    if preview_version == '067':
        import pronunciation
        import reading_dictionary
        dictionary = reading_dictionary.install(app)
        if next_preview:
            import data_management
            if shelf_preview:
                import github_favorites
                app.include_router(github_favorites.router)
            if desktop_071:
                import cover_env
                app.include_router(cover_env.router)
                import cover_download

                @app.post('/api/cover/download')
                def download_cover(req:dict):
                    with mutex:
                        require(env.transfer['state'] != 'running', '请等待当前下载完成')
                        return cover_download.start(req.get('key'))

                import rvc
                app.include_router(rvc.router)
                import song
                app.include_router(song.router)
                import song_mix
                app.include_router(song_mix.router)
                import song_lyrics
                app.include_router(song_lyrics.router)
                import cover_projects
                import cover_bundle
                app.include_router(cover_projects.router)

                @app.post('/api/cover/projects/{key}/pack')
                def pack_cover(key:str,req:dict):
                    with mutex:
                        require(not any(t.get('songKey')==key for t in scheduler.live),'请先结束该歌曲的任务')
                    return cover_bundle.run(cover_bundle.pack,key,req)

                @app.post('/api/cover/import')
                def import_cover(req:dict):
                    require(isinstance(req.get('source'),str),'请选择翻唱工程包')
                    return cover_bundle.run(cover_bundle.unpack,source_path(req['source']),tts.uid)

                @app.post('/api/cover/cache')
                def cover_cache(req:dict):
                    with mutex:
                        if 'clear' in req:
                            require(not any(t.get('kind') in ('rvc','cover_run') for t in scheduler.live),
                                    '请等待换声或试唱任务结束后清理')
                        return cover_bundle.run(cover_bundle.cache,req)
                import cover_run
                app.include_router(cover_run.router)
                import cover_source
                app.include_router(cover_source.router)

                @app.post('/api/cover/source')
                def listen_cover_source(req:dict):
                    return cover_source.register(req,probe_media)

                @app.post('/api/cover/task-source')
                def cover_task_source(req:dict):
                    key = req.get('id')
                    require(isinstance(key,str),'请选择翻唱任务')
                    task = scheduler.lookup(key)
                    require(task and task['kind']=='cover_run','翻唱任务不存在')
                    job = task['request']
                    split = job.get('split')
                    if not split:
                        return dict(song=job['song'])
                    path = source_path(split['source'])
                    return dict(source=str(path), track=split['track'], **probe_media(path))

                @app.post('/api/cover/repair')
                def start_cover_repair(req:dict):
                    import cover_repair
                    key = req.get('take')
                    if req.get('draft') is not None:
                        song_key,draft,report = req.get('song'),req['draft'],req.get('report')
                    else:
                        state = cover_run.info(key)
                        require(state.get('finished') and state.get('take')==key and not state.get('trial'),
                                '请选择已完成的整曲翻唱')
                        song_key,draft,report = state['song'],state['draft'],state.get('vocalCheck')
                    spec = cover_repair.prepare(song_key,key,draft,report,tts.uid())
                    with mutex:
                        require(env.transfer['state']!='running','请等待下载完成')
                        return dict(accepted=enqueue([spec]),runId=spec['runId'])

                @app.post('/api/cover/run')
                def start_cover_run(req:dict):
                    specs = cover_run.prepare_batch(req,probe_media,tts.uid)
                    with mutex:
                        require(env.transfer['state']!='running', '请等待下载完成')
                        return dict(accepted=enqueue(specs), runId=specs[0]['runId'])

                @app.post('/api/cover/projects/{key}/relink')
                def relink_cover(key:str,req:dict):
                    require(isinstance(req.get('source'),str),'请选择原曲')
                    path = source_path(req['source'])
                    asset = req.get('stem') or req.get('take')
                    probe = None if asset else probe_media(path)
                    with mutex:
                        require(not any(t.get('songKey')==key for t in scheduler.live),'请先结束该歌曲的任务')
                    if asset:
                        return cover_projects.restore_audio(key,path,req)
                    return cover_projects.relink(key,path,probe)

                @app.post('/api/cover/projects/{key}/discard')
                def discard_cover_take(key:str, req:dict):
                    with mutex:
                        return cover_projects.discard(key, req, scheduler.live)

                @app.post('/api/lyrics/recognize')
                def recognize_lyrics(req:dict):
                    with mutex:
                        require(env.transfer['state']!='running', '请等待下载完成')
                        return dict(accepted=enqueue([song_lyrics.prepare(req)]))

                @app.post('/api/songs/separate')
                def song_separate(req:dict):
                    require(isinstance(req.get('source'),str),'请选择音视频文件')
                    path = source_path(req['source'])
                    probe = probe_media(path)
                    with mutex:
                        require(env.transfer['state']!='running', '请等待下载完成')
                        return dict(accepted=enqueue([song.prepare(dict(req,source=str(path)),len(probe['tracks']))]))

                import rvc_training

                @app.get('/api/rvc/train')
                def rvc_train_info():
                    files = cover_env.rvc_files(cover_env.settings()['paths'])
                    stats = env.gpu_stats()
                    return dict(available=rvc_training.available(files),gpu=stats,
                                batch=rvc_training.recommended_batch(stats))

                @app.get('/api/rvc/train/{key}/metrics')
                def rvc_train_metrics(key:str):
                    return rvc_training.training_metrics(key)

                @app.post('/api/rvc/train/inspect')
                def rvc_train_inspect(req:dict):
                    return rvc_training.inspect_dataset(req)

                @app.post('/api/rvc/train')
                def rvc_train(req:dict):
                    with mutex:
                        require(env.transfer['state']!='running', '请等待下载完成')
                        return dict(accepted=enqueue([rvc_training.prepare(req,tts.uid())]))

                @app.post('/api/cover/projects/{key}/singers')
                def detect_singers(key:str,req:dict):
                    import singers
                    return singers.detect(key,req)

                @app.post('/api/rvc/convert')
                def rvc_convert(req:dict):
                    if req.get('engine')=='singers':
                        import singers
                        spec = singers.prepare(req)
                        with mutex:
                            require(env.transfer['state']!='running', '请等待下载完成')
                            return dict(accepted=enqueue([spec]))
                    with mutex:
                        require(env.transfer['state']!='running', '请等待下载完成')
                        if req.get('engine')=='seed':
                            import seed_vc
                            return dict(accepted=enqueue([seed_vc.manual(req)]))
                        return dict(accepted=enqueue([rvc.prepare(req)]))
            from mcp_service import Service
            @app.post('/api/about/{item}')
            def about_link(item:str):
                repo = 'https://github.com/Akira-Greyrat/Trail-of-Voices'
                projects = {
                    'react': 'https://github.com/react/react',
                    'radix': 'https://github.com/radix-ui/primitives',
                    'codemirror': 'https://github.com/codemirror/dev',
                    'query': 'https://github.com/TanStack/query',
                    'zustand': 'https://github.com/pmndrs/zustand',
                    'bandit': 'https://github.com/kwatcharasupat/bandit-v2',
                    'ba-style': 'https://github.com/Tommhy0/ba-frontend-style',
                }
                links = {
                    'home': repo, 'issues': repo+'/issues', 'license': repo+'/blob/HEAD/LICENSE',
                    'group': 'https://qm.qq.com/q/dT3BRzkmD6',
                    'pymss': 'https://github.com/pymss-project/pymss',
                    'seed': 'https://github.com/Plachtaa/seed-vc',
                    'rvc': 'https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI',
                    **projects,
                    **{key+'-license': url+'/blob/main/LICENSE' for key, url in projects.items()},
                }
                require(item in links, '地址无效')
                os.startfile(links[item])
                return {'ok':True}

            mcp = Service()
            mcp.install(app, mutex, lambda: scheduler, dictionary, enqueue, sys.modules[__name__])
            data_management.install(app, mutex, lambda: (scheduler and scheduler.live) or
                                    dictionary.state()['job']['running'] or env.transfer['state'] == 'running')
        import storage_overview
        storage_overview.install(app)
        import reader_speech
        reader_speech.install(app, mutex, enqueue, lambda: scheduler.live)
        pronunciation.install(app, mutex, enqueue)
    if ebook_preview:
        import ebooks
        ebooks.install(app, mutex)
    books.install(app, mutex, lambda: scheduler.live, enqueue, lambda: scheduler.recent)

if preview_version in ('042','043','044','045','050','051','052','053','054','055','060','061','062','063','064','065','066','067'):
    if preview_version in ('051','052','053','054','055','060','061','062','063','064','065','066','067'):
        import training_projects
        if preview_version in ('052','053','054','055','060','061','062','063','064','065','066','067'):
            import training_review
            import training_asr
            training_projects.install(app, project, status, training_review.review)
            if preview_version in ('065','066','067'):
                import training_analysis
                training_analysis.install(app)
                if preview_version in ('066','067'):
                    @app.post('/api/training/projects/{key}/batch')
                    def edit_training_batch(key: str, req: dict):
                        return training_review.batch(key, req)
            if preview_version in ('053','054','055','060','061','062','063','064','065','066','067'):
                import training_lora
                def submit_training(spec):
                    with mutex:
                        require(env.transfer['state']!='running', '请等待下载完成')
                        return dict(accepted=enqueue([spec]))
                training_lora.install(app, submit_training)
                if preview_version in ('055','060','061','062','063','064','065','066','067'):
                    @app.post('/api/training/projects/{key}/quality')
                    def set_quality(key:str, req:dict):
                        return training_review.set_rules(key,req)

                if preview_version in ('054','055','060','061','062','063','064','065','066','067'):
                    import training_checkpoints
                    training_checkpoints.install(app, submit_training, mutex, lambda: scheduler.live)

            @app.post('/api/training/projects/{key}/clips/{clip}')
            def edit_training_clip(key:str, clip:str, req:dict):
                return training_review.edit(key, clip, req)

            @app.post('/api/training/projects/{key}/transcribe')
            def transcribe_training(key:str, req:dict):
                try:
                    compare = preview_version in ('055','060','061','062','063','064','065','066','067') and req.get('compare') is True
                    spec = training_asr.prepare(key, req.get('clip'),compare=compare)
                except ValueError as exc:
                    raise HTTPException(400, str(exc))
                with mutex:
                    require(env.transfer['state']!='running', '请等待下载完成')
                    return dict(accepted=enqueue([spec]))
        else:
            training_projects.install(app, project, status)

    if preview_version in ('050','051','052','053','054','055','060','061','062','063','064','065','066','067'):
        import training_env

        @app.get('/api/training/environment')
        def training_environment():
            return training_env.status()

        @app.post('/api/training/version')
        def training_version(req:dict):
            version = req.get('version')
            require(version in ('v4.1','v5'), '无效的训练版本')
            with mutex:
                env.change(trainingVersion=version)
                return training_env.status()

        @app.post('/api/training/open')
        def training_open(req:dict):
            try:
                training_env.reveal(req.get('index'),req.get('version'))
            except (OSError, ValueError) as exc:
                raise HTTPException(400, str(exc))
            return {}

        @app.post('/api/training/check')
        def training_check(req:dict):
            with mutex:
                require(type(req.get('trial')) is bool, '请选择检查方式')
                require(env.transfer['state'] != 'running','请等待下载完成')
                try:
                    spec = training_env.prepare(training_env.resolve(req.get('version')), req['trial'])
                except ValueError as exc:
                    raise HTTPException(400, str(exc))
                return dict(accepted=enqueue([spec]))

    @app.get('/api/tasks')
    def tasks():
        return scheduler.snapshot()

    @app.get('/api/tasks/history')
    def task_history(page:int=1, search:str='', state:str='', batch:str='', groups:bool=False):
        return scheduler.history(page,search,state,batch,groups)

    @app.get('/api/tasks/resources')
    def resources():
        import psutil
        memory=psutil.virtual_memory()
        return dict(gpu=env.gpu(), available=memory.available,total=memory.total, **tts.model_policy())

    @app.post('/api/tasks/preload')
    def preload(req:dict):
        from desktop_tasks import preload_spec
        with mutex:
            spec=preload_spec(req.get('model'))
            ids=enqueue([spec])
            return dict(accepted=ids)

    @app.post('/api/tasks/policy')
    def model_policy(req:dict):
        with mutex:
            return tts.set_policy(req.get('idleMinutes'), req.get('guard'))

    @app.post('/api/tasks/{action}')
    def change_tasks(action:str,req:dict):
        try:
            return scheduler.control(action,req.get('id'))
        except ValueError as exc:
            raise HTTPException(400,str(exc))


def launch(job,action,retry=None):
    if scheduler:
        from desktop_tasks import project_spec
        spec = project_spec(job,action)
        if retry:
            spec.update(request=retry, label='本句转写', text=spec['text']+' · #'+str(retry['clip']))
        enqueue([spec])
        return
    child=start_worker(job,action,retry=retry)
    def monitor():
        global active,proc
        child.wait()
        with mutex:
            if proc is child:
                if load(job/'status.json',{}).get('state')=='running':
                    save(job/'status.json',dict(state='error',msg='进程意外退出，请检查 worker.log',percent=0))
                active=proc=None
    threading.Thread(target=monitor,daemon=True).start()


def start_worker(job,action,attempt=None,retry=None):
    global active,proc,last_project
    require(not tts.running(),'请先等待语音生成完成')
    require(active is None,'已有处理任务，请先等待完成或停止')
    config=load(job/'request.json')
    extra = []
    if retry:
        require(action == 'fill' and retry['language'] in dialogue.LANGUAGES, '无效的转写参数')
        config.update(asr=True,japanese=False)
        extra = [str(retry['clip']), retry['language']]
    try:environment=env.worker_env(config,action)
    except ValueError as e:raise HTTPException(400,str(e))
    if attempt:
        environment['VOICE_ATTEMPT']=attempt
        if preview_version in ('043','044','045','050','051','052','053','054','055','060','061','062','063','064','065','066','067'):
            environment['VOICE_TASK_ID']=scheduler.project(job.name)['id']
    simple_track=action=='process' and config['clean'] and config['mode']=='track'
    if action!='export' and not (preview_version in ('044','045','050','051','052','053','054','055','060','061','062','063','064','065','066','067') and simple_track):
        tts.unload()
    active=last_project=job
    save(job/'status.json',dict(state='running',percent=0,action=action,msg='正在启动独立进程'))
    try:
        with (job/'worker.log').open('ab') as log:
            child=proc=subprocess.Popen([sys.executable,'-u','-X','utf8',str(ROOT/'backend/worker.py'),str(job),action,*extra],
                env=environment,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,creationflags=flags)
    except Exception:
        active=None
        raise
    return child

def stop():
    global active,proc
    with mutex:
        if proc and proc.poll() is None:
            subprocess.run(['taskkill','/PID',str(proc.pid),'/T','/F'],creationflags=flags,capture_output=True)
            if proc.poll() is None: proc.kill()
            proc.wait()
            save(active/'status.json',dict(state='error',msg='已停止，保留已完成的数据',percent=0))
        active=proc=None

def new_folder(cfg):
    require(pref.root().is_dir(),'项目目录不可用，请在设置中选择可用目录')
    job=pref.root()/datetime.now().strftime('%Y%m%d_%H%M%S_%f')
    job.mkdir()
    save(job/'request.json',cfg)
    save(job/'status.json',dict(state='draft',msg='等待处理',percent=0))
    return job

def dialogue_options(cfg):
    cfg.pop('_retryClip', None)
    # 'japanese' is the original switch for using the subtitle text verbatim.
    legacy = cfg.get('japanese', False)
    cfg['japanese'] = cfg.pop('useSubtitles', legacy)
    require(type(cfg['japanese']) is bool, '字幕选项无效')
    code = cfg.setdefault('asrLanguage', 'ja' if legacy else pref.general()['asrLanguage'])
    require(isinstance(code, str) and code in dialogue.LANGUAGES, '请选择有效的转写语言')


@app.post('/api/drafts')
def draft(cfg:dict):
    dialogue_options(cfg)
    path=source_path(cfg['source'])
    meta=probe_media(path)
    cfg.update(source=str(path),name=cfg.get('name') or path.stem)
    with mutex:
        return {**summary(new_folder(cfg)),**meta}

@app.post('/api/projects')
def create(cfg:dict):
    dialogue_options(cfg)
    path=source_path(cfg['source'])
    meta=probe_media(path)
    cfg['source']=str(path)
    cfg['name']=cfg['name'].strip() or path.stem
    require(cfg['mode'] in ['roles','track'] and cfg['device'] in ['auto','cuda','cpu'],'参数错误')
    require(isinstance(cfg['track'],int) and 0<=cfg['track']<len(meta['tracks']),'请选择正确的音轨')
    require(0<=cfg['start'] and 0<=cfg['length'] and (not meta['duration'] or cfg['start']<meta['duration']),'请检查起点和时长')
    cfg['start']=round(cfg['start'],2)
    for option in ('separator','shifts','batch','speech'):
        require(cfg.get(option,pref.OPTIONS[option][0]) in pref.OPTIONS[option],'处理参数无效')
    if cfg['mode']=='roles':
        if cfg['sub']:
            sub=source_path(cfg['sub'])
            require(sub.suffix.lower() in ['.ass','.srt','.ssa'],'仅支持 ASS、SSA 或 SRT 字幕')
            from analysis import read_subs
            require(read_subs(sub,cfg['style']),'字幕中没有匹配的台词，请清空样式筛选或检查字幕')
        require(not cfg['japanese'] or cfg['sub'],'使用字幕原文时请选择字幕文件')
        if cfg['refs']: require(Path(cfg['refs']).is_dir(),'找不到角色参考库')
    with mutex:
        if not scheduler:
            require(active is None,'请先等待当前任务完成')
            require(not tts.running(),'请先等待语音生成完成')
        uid=cfg.pop('draft',None)
        if uid:
            job=project(uid)
            require(status(job)['state']=='draft' and load(job/'request.json')['source']==cfg['source'],'请重新选择原片')
        else:job=new_folder(cfg)
        save(job/'request.json',cfg)
        launch(job,'process')
        return summary(job)

def review_rows(job,rows):
    cfg=load(job/'request.json')
    return [dict(r, language=dialogue.language(r,cfg), retryBlock=asr_block(r,cfg,retry=True),
                 asrBlock=asr_block(r,cfg) if not r['text'] else '') for r in classify(rows)]

@app.get('/api/projects/{uid}')
def detail(uid:str):
    with mutex:
        job=project(uid)
        rows=review_rows(job,load(job/'rows.json',[]))
        clips={}
        if rows:
            from package import clip_paths
            clips={k:str(p) for k,p in clip_paths(job).items() if p.is_file()}
        return {**summary(job),'rows':rows,'clips':clips}

@app.get('/api/projects/{uid}/audio')
def audio(uid:str,kind:str):
    require(kind in ['vox','mix','music','sfx'],'音轨错误')
    path=project(uid)/(kind+'.wav')
    require(path.is_file(),'项目未生成该音轨')
    return FileResponse(path,media_type='audio/wav')

@app.get('/api/projects/{uid}/peaks')
def peaks(uid:str,start:float,end:float,kind:str='vox'):
    import numpy as np
    import wave
    job=project(uid)
    if kind!='vox':
        require(kind in ('mix','music','sfx') and (job/(kind+'.wav')).is_file(),'音轨不存在')
        with wave.open(str(job/(kind+'.wav')),'rb') as fp:
            first=max(0,round(start*SR))
            last=min(fp.getnframes(),round(end*SR))
            if first>=last:return []
            fp.setpos(first)
            # Bound memory when previewing an entire episode.
            step=math.ceil((last-first)/600)
            result=[]
            for pos in range(first,last,step):
                data=np.frombuffer(fp.readframes(min(last-pos,step)),dtype='<i2')
                result.append(max(abs(int(data.min())),abs(int(data.max())))/32768)
            return result
    x=np.load(job/'vox.npy',mmap_mode='r')
    y=x[max(0,round(start*SR)):min(len(x),round(end*SR))]
    if not len(y): return []
    size=math.ceil(len(y)/600)
    # Keep the memory-mapped track as a view, reducing one waveform bar at a time.
    return [float(np.abs(y[i:i+size]).max()) for i in range(0,len(y),size)]

@app.post('/api/projects/{uid}/rename')
def rename_project(uid:str,data:dict):
    name=data.get('name')
    require(isinstance(name,str) and name.strip(),'项目名称不能为空')
    name=name.strip()
    require(not re.search(r'[\x00-\x1f]',name),'项目名称不能包含换行或控制字符')
    with mutex:
        path=project(uid)/'request.json'
        cfg=load(path)
        require(len(name)<=max(90,len(cfg['name'])),'项目名称过长')
        cfg['name']=name
        save(path,cfg)
    return dict(name=name)

@app.post('/api/projects/{uid}/save')
def edit(uid:str,data:dict):
    with mutex:
        job=project(uid)
        require(job!=active and not (scheduler and scheduler.project(uid)),'请等待当前任务完成')
        rows=load(job/'rows.json')
        r=next((a for a in rows if a['id']==data['id']),None)
        require(r is not None,'未找到片段')
        before=r.copy()
        start,end=round(float(data['start']),2),round(float(data['end']),2)
        require(0<=start<end<=load(job/'media.json')['duration']+.0001 and end-start>=.099,'请检查切点，最短 0.1 秒')
        if data.get('duplicate'):
            r=r.copy()
            r.update(id=max(a['id'] for a in rows)+1,decision='review',reference=False)
            rows.append(r)
        changed=(start,end)!=(r['start'],r['end'])
        role,text=data['role'].strip(),data['text'].strip()
        require(not re.search(r'[\r\n|]',role+text),'角色和台词不能含竖线或换行')
        require(data['decision'] in ['accept','review','skip'],'分组错误')
        code = data.get('language', dialogue.language(r,load(job/'request.json')))
        require(isinstance(code,str) and (code=='und' or code in dialogue.LANGUAGES and code!='auto'), '片段语言无效')
        if code != r.get('language') or changed:
            r.pop('languageConfidence', None)
        r['language'] = code
        if data.get('adoptSuggestion'):
            suggestion = r.get('asrSuggestion')
            require(suggestion and not changed and suggestion['text']==text and suggestion['language']==code,
                    '候选结果已变更，请重新打开片段')
            r.update(asr=suggestion['asr'], languageConfidence=suggestion['languageConfidence'])
            r.pop('asrSuggestion')
        if data.get('dismissSuggestion'):
            r.pop('asrSuggestion', None)
        if changed:
            r.pop('asrSuggestion', None)
            if text==r['text'] and r.get('asr') and not r.get('edited'):
                text=''
                r['language'] = 'und'
            r.update(stale=True,votes=[],asr=None,edited=bool(text),speech=0,edges=[0,0])
        if text!=r['text']: r['edited']=bool(text)
        r.update(start=start,end=end,role=role,text=text,note=data['note'].strip(),manual=bool(role),
                 reference=bool(data['reference']),decision=data['decision'],overlap=bool(data['overlap']))
        if r['reference']: require(role and not r['overlap'] and r['decision']!='skip','参考句需标注单个角色且不能排除')
        rows.sort(key=lambda x:x['start'])
        classify(rows)
        if r['decision']=='accept': require(r['group']=='训练候选','确认前请补全角色和原文，解除重叠或重新分析切点')
        save(job/'rows.json',rows)
        with (job/'edits.jsonl').open('a',encoding='utf-8') as fp:
            print(json.dumps(dict(time=time.time(),before=before,after=r),ensure_ascii=False),file=fp)
        return dict(rows=review_rows(job,rows),id=r['id'])

@app.post('/api/projects/{uid}/clips/{clip_id}/transcribe')
def transcribe_clip(uid:str, clip_id:int, data:dict):
    code = data.get('language', 'auto')
    require(isinstance(code,str) and code in dialogue.LANGUAGES, '请选择有效的转写语言')
    with mutex:
        job = project(uid)
        require((job/'x.npy').is_file(), '缺少分析音轨，请重新提取')
        row = next((r for r in load(job/'rows.json',[]) if r['id']==clip_id), None)
        require(row is not None, '未找到片段')
        reason = asr_block(row,load(job/'request.json'),retry=True)
        require(not reason, reason)
        require(env.resolve_model('asr') is not None, '请先在环境配置中安装 Whisper small')
        launch(job,'fill',dict(clip=clip_id,language=code))
        return status(job)


@app.post('/api/projects/{uid}/clips/{clip_id}/{operation}')
def clip_action(uid:str,clip_id:int,operation:str):
    from package import export_clip,clip_paths
    with mutex:
        job=project(uid)
        require(job!=active and not (scheduler and scheduler.project(uid)),'请等待当前任务完成')
        row=next((r for r in classify(load(job/'rows.json',[])) if r['id']==clip_id),None)
        require(row is not None,'找不到该片段')
        try:
            if operation=='voice':
                require(not row.get('overlap') and row['group']!='不导出','请选择可导出的单人片段')
                return tts.create_voice(dict(name=row.get('role') or '片段 '+str(clip_id),
                                             referenceText=row['text'], referenceLanguage=dialogue.language(row,load(job/'request.json'))),
                                        (job/'vox.wav',row['start'],row['end']-row['start']))
            if operation=='export':
                path=export_clip(job,load(job/'request.json'),row)
            elif operation=='reveal':
                path=clip_paths(job).get(str(clip_id))
                require(path and path.is_file(),'找不到已导出的文件，请重新导出本句')
                subprocess.Popen(['explorer.exe','/select,',str(path)],creationflags=flags)
            else:raise HTTPException(404)
            return dict(path=str(path),name=path.name)
        except (ValueError,OSError) as exc:raise HTTPException(400,str(exc))

@app.post('/api/projects/{uid}/{action}')
def command(uid:str,action:str):
    with mutex:
        job=project(uid)
        if action=='stop':
            if scheduler:
                item=scheduler.project(uid)
                require(item,'任务已结束')
                scheduler.control('cancel',item['id'])
            else:
                require(job==active,'任务已结束')
                stop()
        elif action in ('match','export','fill'):
            require((job/'rows.json').exists(),'尚未生成片段')
            if action=='fill':
                cfg=load(job/'request.json')
                require((job/'x.npy').is_file(),'缺少分析音轨，请重新提取')
                require(any(not r['text'] and not asr_block(r,cfg) for r in load(job/'rows.json')),'当前没有可补转写的片段')
            launch(job,action)
        elif action=='log':
            os.startfile(job/'worker.log')
        elif action in ('folder','result'):
            path=job if action=='folder' else Path(load(job/'export.json')['folder'])
            require(path.is_dir(),'目录不存在')
            os.startfile(path)
        else: raise HTTPException(404)
        return summary(job)

if __name__=='__main__':
    import numpy
    from analysis import read_subs
    lock=(DATA/'app.lock').open('a+b')
    try: msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
    except OSError: sys.exit('当前数据目录已有实例运行')
    if preview_version in ('042','043','044','045','050','051','052','053','054','055','060','061','062','063','064','065','066','067'):
        from desktop_tasks import DesktopExecutor, TaskQueue
        if preview_version in ('044','045','050','051','052','053','054','055','060','061','062','063','064','065','066','067'):
            policy=env.prefs()
            minutes=policy.get('modelIdleMinutes',10)
            tts.set_policy(minutes if type(minutes) is int and minutes in tts.IDLE_CHOICES else 10,
                           policy.get('modelMemoryGuard') is not False, persist=False)
        scheduler=TaskQueue(DATA/'tasks.sqlite3',mutex,DesktopExecutor(sys.modules[__name__]))
    sock=socket.socket()
    sock.bind(('127.0.0.1',0))
    sock.listen(128)
    if next_preview: mcp.start(sock.getsockname()[1])
    server=uvicorn.Server(uvicorn.Config(app,access_log=False,log_level='warning'))
    if '--desktop' in sys.argv:
        def watch():
            # Read the parent pipe without holding the CRT stdin lock during DLL loading.
            import ctypes
            handle=ctypes.c_void_p(msvcrt.get_osfhandle(sys.stdin.fileno()))
            while ctypes.windll.kernel32.PeekNamedPipe(handle,None,0,None,None,None):
                time.sleep(.35)
            if scheduler:scheduler.shutdown()
            tts.shutdown()
            stop()
            server.should_exit=True
        threading.Thread(target=watch,daemon=True).start()
    print(f'http://127.0.0.1:{sock.getsockname()[1]}/#{token}',flush=True)
    try: server.run(sockets=[sock])
    finally:
        if next_preview: mcp.stop()
        if scheduler:scheduler.shutdown()
        tts.shutdown()
        stop()
