import os,sys,threading,subprocess,socket,shutil,secrets,time,re,json,msvcrt,math
from datetime import datetime
from fastapi import FastAPI,HTTPException,Request
from fastapi.responses import FileResponse,JSONResponse
import uvicorn
import environment as env
import preferences as pref
from common import ROOT,DATA,JOBS,MODELS,ASR,HT,FF,SR,Path,save,load,classify

app=FastAPI(openapi_url=None)
token=secrets.token_urlsafe(32)
mutex=threading.RLock()
active=None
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
def index(): return FileResponse(ROOT/'web/index.html')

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
    if job==active and proc and state.get('state')=='done':
        state.update(state='running',msg='结果已写入，正在释放计算资源')
    if state.get('state')=='running' and job!=active:
        state.update(state='error',msg='上次处理被中断，可用原参数重新创建')
    return state

def summary(job):
    files=[name for name in ['mix.wav','vox.wav','music.wav','sfx.wav','rows.json','worker.log'] if (job/name).exists()]
    return dict(uid=job.name,files=files,cfg=load(job/'request.json'),status=status(job),
                media=load(job/'media.json'),export=load(job/'export.json'))

@app.get('/api/projects')
def projects():
    with mutex:
        return [summary(job) for job in pref.find_jobs()]

@app.get('/api/info')
def info():return {**env.info(),'general':pref.general()}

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
            kind=state.get('action','process')
            if kind in ('match','export') and (job/'rows.json').is_file():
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
        if action=='panel':
            module=data.get('module')
            require(module in ('home','extract','sys') and isinstance(data.get('value'),bool),'面板设置无效')
            env.change(panels={**env.prefs().get('panels',{}),module:data['value']})
            return {}
        if action=='collapse':
            env.change(collapsed=bool(data['value']))
            return {}
        require(env.transfer['state']!='running','请先等待当前下载完成')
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
    require(kind in ['source','sub','refs','out','offline','folder','weights','projects'],'选择类型错误')
    result=subprocess.run([sys.executable,'-X','utf8',str(ROOT/'backend/picker.py'),kind],
                          capture_output=True,creationflags=flags)
    require(not result.returncode,result.stderr.decode('utf8','replace'))
    return result.stdout.decode('utf8').strip()

def source_path(value):
    path=Path(value.strip().strip('"'))
    require(path.is_absolute() and path.is_file(),'请填写存在的本地文件绝对路径')
    return path

def probe_media(path):
    result=subprocess.run(['ffprobe','-v','error','-select_streams','a','-show_streams','-show_format',
                           '-of','json',str(path)],capture_output=True,creationflags=flags,timeout=40)
    require(not result.returncode,'无法解码，请检查媒体文件和 FFprobe')
    doc=json.loads(result.stdout)
    streams=doc['streams']
    require(streams,'未找到音频流')
    tracks=[]
    for i,s in enumerate(streams):
        tags=s.get('tags',{})
        tracks.append(' · '.join(str(v) for v in (f'音轨 {i+1}',tags.get('language'),tags.get('title'),s.get('codec_name'),str(s.get('channels','?'))+' 声道',str(s.get('sample_rate','?'))+' Hz') if v))
    return dict(tracks=tracks,duration=float(doc['format'].get('duration',0)),name=path.stem)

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

def launch(job,action):
    global active,proc
    require(active is None,'已有处理任务，请先等待完成或停止')
    try:environment=env.worker_env(load(job/'request.json'),action)
    except ValueError as e:raise HTTPException(400,str(e))
    active=job
    save(job/'status.json',dict(state='running',percent=0,action=action,msg='正在启动独立进程'))
    try:
        with (job/'worker.log').open('ab') as log:
            child=proc=subprocess.Popen([sys.executable,'-u','-X','utf8',str(ROOT/'backend/worker.py'),str(job),action],
                env=environment,stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,creationflags=flags)
    except Exception:
        active=None
        raise
    def monitor():
        global active,proc
        child.wait()
        with mutex:
            if proc is child:
                if load(job/'status.json',{}).get('state')=='running':
                    save(job/'status.json',dict(state='error',msg='进程意外退出，请检查 worker.log',percent=0))
                active=proc=None
    threading.Thread(target=monitor,daemon=True).start()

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

@app.post('/api/drafts')
def draft(cfg:dict):
    path=source_path(cfg['source'])
    meta=probe_media(path)
    cfg.update(source=str(path),name=cfg.get('name') or path.stem)
    with mutex:
        return {**summary(new_folder(cfg)),**meta}

@app.post('/api/projects')
def create(cfg:dict):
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
        require(not cfg['japanese'] or cfg['sub'],'使用日文字幕时请选择字幕文件')
        if cfg['refs']: require(Path(cfg['refs']).is_dir(),'找不到角色参考库')
    with mutex:
        require(active is None,'请先等待当前任务完成')
        uid=cfg.pop('draft',None)
        if uid:
            job=project(uid)
            require(status(job)['state']=='draft' and load(job/'request.json')['source']==cfg['source'],'请重新选择原片')
        else:job=new_folder(cfg)
        save(job/'request.json',cfg)
        launch(job,'process')
        return summary(job)

@app.get('/api/projects/{uid}')
def detail(uid:str):
    with mutex:
        job=project(uid)
        return {**summary(job),'rows':classify(load(job/'rows.json',[]))}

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
    y=np.abs(x[max(0,round(start*SR)):min(len(x),round(end*SR))])
    if not len(y): return []
    size=math.ceil(len(y)/600)
    return np.maximum.reduceat(y,np.arange(0,len(y),size)).tolist()

@app.post('/api/projects/{uid}/save')
def edit(uid:str,data:dict):
    with mutex:
        job=project(uid)
        require(job!=active,'请等待当前任务完成')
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
        if changed:
            if text==r['text'] and r.get('asr') and not r.get('edited'):
                text=''
            r.update(stale=True,votes=[],asr=None,edited=bool(text),speech=0,edges=[0,0])
        if text!=r['text']: r['edited']=bool(text)
        r.update(start=start,end=end,role=role,text=text,note=data['note'].strip(),manual=bool(role),
                 reference=bool(data['reference']),decision=data['decision'],overlap=bool(data['overlap']))
        if r['reference']: require(role and not r['overlap'] and r['decision']!='skip','参考句需标注单个角色且不能排除')
        rows.sort(key=lambda x:x['start'])
        classify(rows)
        if r['decision']=='accept': require(r['group']=='训练候选','确认前请补全角色和日文，解除重叠或重新分析切点')
        save(job/'rows.json',rows)
        with (job/'edits.jsonl').open('a',encoding='utf-8') as fp:
            print(json.dumps(dict(time=time.time(),before=before,after=r),ensure_ascii=False),file=fp)
        return dict(rows=rows,id=r['id'])

@app.post('/api/projects/{uid}/{action}')
def command(uid:str,action:str):
    with mutex:
        job=project(uid)
        if action=='stop':
            require(job==active,'任务已结束')
            stop()
        elif action in ('match','export'):
            require((job/'rows.json').exists(),'尚未生成片段')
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
    sock=socket.socket()
    sock.bind(('127.0.0.1',0))
    sock.listen(128)
    server=uvicorn.Server(uvicorn.Config(app,access_log=False,log_level='warning'))
    if '--desktop' in sys.argv:
        def watch():
            # Read the parent pipe without holding the CRT stdin lock during DLL loading.
            import ctypes
            handle=ctypes.c_void_p(msvcrt.get_osfhandle(sys.stdin.fileno()))
            while ctypes.windll.kernel32.PeekNamedPipe(handle,None,0,None,None,None):
                time.sleep(.35)
            stop()
            server.should_exit=True
        threading.Thread(target=watch,daemon=True).start()
    print(f'http://127.0.0.1:{sock.getsockname()[1]}/#{token}',flush=True)
    try: server.run(sockets=[sock])
    finally: stop()