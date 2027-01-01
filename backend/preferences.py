"""UI preferences, project locations and local diagnostics."""
import json, os, platform, re, shutil, subprocess, sys, tempfile, winreg, zipfile
from datetime import datetime
from pathlib import Path
import psutil
import environment as env
from dialogue import LANGUAGES
from common import DATA, JOBS, MODELS, ROOT, load

OPTIONS={
    'separator':tuple(env.SEPARATORS), 'ttsSource':('official','mirror'),
    'theme':('system','light','dark'), 'accent':('ocean','jade','indigo','amber'),
    'skin':('default','azure','endfield'), 'endfieldTone':('signal','gold','rhine'),
    'appIcon':('auto','default','azure','endfield'),
    'endfieldClicks':(True,False), 'azureClicks':(True,False),
    'endfieldOpening':(True,False), 'azureOpening':(True,False),
    'azureCursor':(False,True), 'azureMotion':(True,False),
    'zoom':(100,90,110,120), 'font':('system','gothic','serif'), 'textSize':(100,110,120),
    'tray':(False,True), 'taskNotify':(False,True),
    'reduce':(False,True), 'mode':('roles','track'), 'device':('auto','cuda','cpu'),
    'asrLanguage':tuple(LANGUAGES), 'asr':(True,False), 'clean':(False,True), 'shifts':(1,2,4),
    'batch':(6,4,2,1,8), 'logDetail':(False,True), 'speech':(0.35,0.2,0.6,1.0)
}

def general():
    config=env.prefs().get('general',{})
    return {key:config.get(key,values[0]) for key,values in OPTIONS.items()} | {'style':config.get('style','')}

def update(key,value):
    if key=='style':
        if not isinstance(value,str) or len(value)>80:raise ValueError('请填写不超过 80 字的样式名')
        value=value.strip()
    elif key not in OPTIONS or not any(type(x)==type(value) and x==value for x in OPTIONS[key]):
        if not (key=='speech' and value==1 and not isinstance(value,bool)):raise ValueError('不支持该设置')
    cfg=general()
    cfg[key]=value
    env.change(general=cfg)
    return cfg

def root():
    return Path(env.prefs().get('projects',JOBS))

def find_jobs():
    dirs=[root(),JOBS,*map(Path,env.prefs().get('previousRoots',[]))]
    projects={}
    for folder in dict.fromkeys(dirs):
        if not folder.is_dir():continue
        for req in folder.glob('*/request.json'):
            if re.fullmatch(r'\d{8}_\d{6}_\d{6}',req.parent.name):
                projects.setdefault(req.parent.name,req.parent)
    return [projects[k] for k in sorted(projects,reverse=True)]

def set_root(value):
    dest=Path(value) if value else JOBS
    if not dest.is_absolute() or not dest.is_dir():raise ValueError('项目目录不存在')
    dest=dest.resolve()
    with tempfile.TemporaryFile(dir=dest):pass
    old=env.prefs().get('previousRoots',[])
    if root()!=JOBS and str(root()) not in old:old.append(str(root()))
    env.change(projects=str(dest),previousRoots=old)

def machine():
    build=sys.getwindowsversion().build
    system='Windows 11' if build>=22000 else 'Windows '+platform.release()
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,r'HARDWARE\DESCRIPTION\System\CentralProcessor\0') as k:
            cpu=winreg.QueryValueEx(k,'ProcessorNameString')[0].strip()
    except OSError:cpu=platform.machine()
    tag=env.selected()
    folder=env.engine(tag)
    torch,cuda='未配置','—'
    if folder and (folder/'torch/version.py').is_file():
        source=(folder/'torch/version.py').read_text('utf8')
        for line in source.splitlines():
            if line.startswith('__version__ ='):torch=line.split('=',1)[1].strip(" '\"")
            if line.startswith('cuda:') or line.startswith('cuda ='):
                cuda=line.split('=',1)[-1].strip(" '\"").replace('None','CPU')
    driver='—'
    try:
        r=subprocess.run(['nvidia-smi','--query-gpu=driver_version','--format=csv,noheader'],capture_output=True,timeout=4,creationflags=subprocess.CREATE_NO_WINDOW)
        if not r.returncode:driver=r.stdout.decode().splitlines()[0].strip()
    except (OSError,IndexError,subprocess.TimeoutExpired):pass
    return {'显卡':env.gpu() or '未检测到 NVIDIA 显卡','驱动 / CUDA':driver+' / '+cuda,
            'PyTorch':torch,'Python':platform.python_version(),
            '系统':f'{system} · {cpu} · 内存 {psutil.virtual_memory().total/2**30:.0f} GB'}

def measure(path):
    if not path.exists():return 0
    if path.is_file():return path.stat().st_size
    n=0
    for folder,_,files in os.walk(path):
        for name in files:
            try:n+=(Path(folder)/name).stat().st_size
            except OSError:pass
    return n

def storage():
    entries=[]
    def add(label,owner,n,**keys):
        if n:entries.append(dict(label=label,owner=owner,bytes=n,**keys))
    for path in find_jobs():
        cfg=load(path/'request.json',{})
        owner=cfg.get('name',path.name)
        groups={}
        for p in path.iterdir():
            category=('导出素材' if p.name=='导出' else '分析缓存' if p.suffix=='.npy' else
                      '音频' if p.suffix=='.wav' else '记录与标注')
            groups[category]=groups.get(category,0)+measure(p)
        for name,n in groups.items():add(name,owner,n,uid=path.name)
    locations=env.local_paths()
    for k,name in {**env.SEPARATORS,'asr':'Whisper small','models':'声纹与语音检测','cpu':'PyTorch CPU','cu128':'PyTorch CUDA'}.items():
        p=locations.get(k)
        if p:
            n=sum(measure(p/sub) for sub in ('torch','torchaudio','torchgen','functorch')) if k in env.CHECKS else (
              sum(measure(p/f) for f in env.BUNDLED) if k=='models' else measure(p))
            add(name,'共用',n,location=k)
    add('基础运行时','共用',sum(measure(ROOT/f) for f in ('runtime/python','runtime/ffmpeg','vendor')),location='runtime')
    add('计算安装包','共用',measure(env.base()/'wheels'),location='resources')
    return sorted(entries,key=lambda item:item['bytes'],reverse=True)

def check_models():
    env.verified.clear()
    paths=env.local_paths()
    result={}
    for k,(cache,_,_,_) in env.MODEL.items():
        found=any(p.is_file() for p in [cache,env.base()/cache.name,env.base()/'models'/cache.name,MODELS/cache.name])
        result[k]='校验通过' if k in paths else '校验失败' if found else '未安装'
    for k in env.BUNDLED:result[k]='校验通过' if k in paths else '缺失或损坏'
    return result

def export_models(dest):
    folder=Path(dest)
    if not folder.is_absolute() or not folder.is_dir():raise ValueError('导出位置不存在')
    models=[p for p in map(env.resolve_model,env.MODEL) if p]
    if not models:raise ValueError('没有可以导出的分离或转写权重')
    target=folder/('声の軌跡_模型_'+datetime.now().strftime('%Y%m%d_%H%M%S_%f'))
    target.mkdir()
    for path in models:shutil.copy2(path,target/path.name)
    if (target/'checkpoint-multi.ckpt').exists():
        shutil.copy2(ROOT/'vendor/bandit_v2/NOTICE',target/'Bandit-v2-NOTICE.txt')
    return str(target)

def log_text(path):
    if not path or not path.is_file():return ''
    with path.open('rb') as f:
        f.seek(max(0,path.stat().st_size-65536))
        text=f.read().decode('utf8','replace')
    text=re.sub(r'(?i)(token|authorization|api[_-]?key|password|secret)([=: ]+)([^\r\n]+)',r'\1\2***',text)
    return text.replace(str(Path.home()),'%USERPROFILE%')

def latest_log():
    return next((job/'worker.log' for job in find_jobs() if (job/'worker.log').is_file()),DATA/'server.log')

def diagnostics(status):
    folder=DATA/'diagnostics'
    folder.mkdir(exist_ok=True)
    path=folder/('诊断_'+datetime.now().strftime('%Y%m%d_%H%M%S_%f')+'.zip')
    summary={'environment':machine(),'models':check_models(),
             'tasks':[{k:status(p).get(k) for k in ('action','state','percent')} for p in find_jobs()[:30]]}
    with zipfile.ZipFile(path,'x',zipfile.ZIP_DEFLATED) as z:
        z.writestr('summary.json',json.dumps(summary,ensure_ascii=False,indent=2))
        if general()['logDetail']:
            for log in {DATA/'server.log',latest_log()}:
                if log.exists():z.writestr(log.name,log_text(log))
    return path
