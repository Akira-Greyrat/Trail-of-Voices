"""Local discovery only. Downloads are started exclusively by the explicit install action."""
import hashlib, os, shutil, subprocess, sys, tempfile, threading, uuid, zipfile
from pathlib import Path
from common import ASR, DATA, HT, MODELS, ROOT, load, save

CONFIG=DATA/'preferences.json'
CHECKS={
    'cpu':('6c6f0df770144907092a0d067048d96ed4f278a6c840376d2ff0e27e7579b925','15a7da0c9e7928e3f3c0fe442d22aee7dd8ecca67718c2ac662d1fb0d1fb6385'),
    'cu128':('14d2831b9292c3a9b0d80116451315a08ffe8db745d403d06000bc47165b1f9e','4c4a5976ae4ca70ed2e99b92c56cf42630d34c2f71f0e021a4c6b917b375cea7')
}
SEPARATORS={'ht':'HTDemucs','ft':'HTDemucs FT','bandit':'Bandit v2'}
MODEL={
    'ft':(HT.with_name('04573f0d-f3cf25b2.th'),84141271,'f3cf25b222c4eed7cd49dd8b2c9597d50c18bd154090f7b919cfa5f93cf22c49','https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/'),
    'bandit':(MODELS/'checkpoint-multi.ckpt',446680129,'abcfccf65446752a057f4a302c941479a54b7560ebf8d7bca039d2ea98e64cfc','https://zenodo.org/records/12701995/files/'),
    'ht':(HT,84141911,'8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4','https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/'),
    'asr':(ASR,483617219,'9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794','https://openaipublic.azureedge.net/main/whisper/models/9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794/')
}
SIZE={'cpu':114106081,'cu128':2869318500,**{k:v[1] for k,v in MODEL.items()}}
BUNDLED={'silero.onnx':'4cbf549b8326f60f80f2536d9eefeb450a9abe83365a098031c89719f1be17d2',
         'eres2net.onnx':'1a331345f04805badbb495c775a6ddffcdd1a732567d5ec8b3d5749e3c7a5e4b',
         'campplus.onnx':'a6ac6a63997761ae2997373e2ee1c47040854b4b759ea41ec48e4e42df0f4d73'}
transfer={'state':'idle'}
cancel=threading.Event()
verified={}
# On Windows a concurrent reader can prevent os.replace from saving the theme.
_config_lock=threading.RLock()
def prefs():
    with _config_lock:return load(CONFIG,{})
def change(**updates):
    with _config_lock:save(CONFIG,{**prefs(),**updates})
def base():
    return Path(prefs().get('folder',ROOT/'resources'))
def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as fp:
        for block in iter(lambda:fp.read(2**20),b''): h.update(block)
    return h.hexdigest()
def valid(p,sha):
    if not p.is_file(): return False
    stat=p.stat()
    key=(p,stat.st_mtime_ns,stat.st_size)
    if key not in verified: verified[key]=digest(p)
    return verified[key]==sha
def resolve_model(key):
    cache,size,sha,_=MODEL[key]
    for path in (base()/cache.name,base()/'models'/cache.name,MODELS/cache.name,cache):
        if path.is_file() and path.stat().st_size==size and valid(path,sha): return path
def engine(tag):
    cfg=prefs()
    for folder in (Path(cfg.get(tag,base()/tag)),base()/tag,ROOT/'runtime/engines'/tag):
        if (folder/'torch/__init__.py').is_file() and (folder/'torchaudio/__init__.py').is_file() and (folder/'torch/lib/torch_cpu.dll').is_file():
            return folder
def gpu_stats():
    if shutil.which('nvidia-smi'):
        try:
            r=subprocess.run(['nvidia-smi','--query-gpu=name,memory.free,memory.total','--format=csv,noheader,nounits'],
                             capture_output=True,timeout=5,creationflags=subprocess.CREATE_NO_WINDOW)
            name,free,total=r.stdout.decode().splitlines()[0].split(',')
            return dict(name=name, free=int(free), total=int(total))
        except Exception: pass
    return None

def gpu():
    return describe_gpu(gpu_stats())


def describe_gpu(stats):
    if stats:
        return f"{stats['name']} · 可用显存 {stats['free']/1024:.1f} / {stats['total']/1024:.1f} GB"
    return ''
def selected():
    return prefs().get('engine') or ('cu128' if gpu() else 'cpu')
def worker_env(cfg,action):
    env=os.environ.copy()
    if action=='export': return env
    required=cfg['mode']=='roles' or not cfg['clean']
    tag=selected()
    if cfg['device']=='cuda': tag='cu128'
    if cfg['device']=='cpu' and engine('cpu'): tag='cpu'
    package=engine(tag)
    if required and not package: raise ValueError('请到「环境配置」选择并配置计算环境')
    if package:env['PYTHONPATH']=str(package)+os.pathsep+str(ROOT/'vendor')
    separator=cfg.get('separator','ht')
    if separator not in SEPARATORS:raise ValueError('请选择可用的分离模型')
    for key,required in [(separator,action=='process' and not cfg['clean']),('asr',cfg['mode']=='roles' and cfg['asr'] and not cfg['japanese'])]:
        if not required:continue
        path=resolve_model(key)
        if not path: raise ValueError('请到「环境配置」下载或导入 '+SEPARATORS.get(key,'Whisper small')+'（'+MODEL[key][0].name+'）')
        if path:env['VOICE_'+key.upper()]=str(path)
    return env
def local_paths():
    entries={'projects':Path(prefs().get('projects',DATA/'projects')),'diagnostics':DATA/'diagnostics','resources':base(),'runtime':ROOT/'runtime',
             'python':Path(sys.executable),'models':MODELS}
    for key in ('ffmpeg','ffprobe'):
        tool=shutil.which(key)
        if tool:entries[key]=Path(tool)
    entries.update({key:engine(key) for key in CHECKS})
    entries.update({key:resolve_model(key) for key in MODEL})
    entries.update({key:MODELS/key for key,sha in BUNDLED.items() if valid(MODELS/key,sha)})
    return {key:p for key,p in entries.items() if p and p.exists()}

WORKFLOWS = ('irodori', 'qwen', 'rvc', 'seed', 'books')
ENGINES = ('irodori', 'rvc')


def enabled(name, cfg=None):
    flags = (prefs() if cfg is None else cfg).get('capabilities', {})
    return not isinstance(flags, dict) or flags.get(name) is not False


def workflow_state(cfg):
    seen = cfg.get('guidedWorkflows', [])
    return dict(capabilities={k: enabled(k, cfg) for k in ENGINES},
                guidedWorkflows=[k for k in WORKFLOWS if isinstance(seen, list) and k in seen])


def info():
    cfg=prefs()
    folder=base()
    stats=gpu_stats()
    gpu_info=describe_gpu(stats)
    tag=cfg.get('engine') or ('cu128' if gpu_info else 'cpu')
    paths=local_paths()
    locations={k:str(paths.get(k,'')) for k in SIZE}
    existing=next((p for p in [folder,*folder.parents] if p.is_dir()),None)
    free=shutil.disk_usage(existing).free if existing else 0
    return dict(gpu=gpu_info,vramMB=stats['total'] if stats else None,engine=tag,folder=str(folder),free=free,root=str(cfg.get('projects',DATA/'projects')),sizes=SIZE,paths=locations,
                python=sys.executable,media=all(shutil.which(tool) for tool in ('ffmpeg','ffprobe')),
                bundled={k:valid(MODELS/k,v) for k,v in BUNDLED.items()},
                collapsed=cfg.get('collapsed',True),panels=cfg.get('panels',{}),sidebarWidth=cfg.get('sidebarWidth',340),
                bookWidth=cfg.get('bookWidth',220),voiceWidth=cfg.get('voiceWidth',314),
                locations={key:str(p) for key,p in paths.items()},transfer=transfer,**workflow_state(cfg))
def report(**kw):
    global transfer
    transfer={**transfer,**kw}
def fetch(urls,target,sha,source=None):
    if valid(target,sha): return target
    part=target.with_suffix(target.suffix+'.part')
    target.parent.mkdir(exist_ok=True,parents=True)
    if source:
        if not valid(source,sha): raise ValueError('校验未通过，请选择匹配的原文件 '+source.name)
        shutil.copyfile(source,part)
    elif not valid(part,sha):
        import requests
        for url in urls:
            try:
                offset=part.stat().st_size if part.exists() else 0
                with requests.get(url,stream=True,timeout=(12,45),headers={'Range':f'bytes={offset}-'} if offset else {}) as resp:
                    if resp.status_code==416:
                        part.unlink(missing_ok=True)
                    resp.raise_for_status()
                    if resp.status_code!=206: offset=0
                    total=int(resp.headers.get('Content-Length',0))+offset
                    with part.open('ab' if offset else 'wb') as fp:
                        for block in resp.iter_content(512*1024):
                            if cancel.is_set(): raise InterruptedError()
                            fp.write(block)
                            report(done=fp.tell(),total=total)
                if not valid(part,sha):
                    part.unlink(missing_ok=True)
                    raise ValueError('下载校验失败，请重试')
                break
            except (requests.RequestException,ValueError):
                if url==urls[-1]:raise
    if cancel.is_set(): raise InterruptedError()
    if target.exists(): raise ValueError('目标已有不同版本的同名文件，请更换资源目录以保留原文件')
    os.replace(part,target)
    return target
def wheel(tag,name):
    return f'{name}-2.10.0+{tag}-cp310-cp310-win_amd64.whl'
def install_engine(tag,offline):
    folder=base()
    path=None
    if offline:
        for p in [offline,offline/tag,offline/'Lib/site-packages',offline/'python/Lib/site-packages',offline/'runtime/engines'/tag]:
            if (p/'torch/lib/torch_cpu.dll').is_file() and (p/'torchaudio/__init__.py').is_file():
                path=p
                break
    if path is None:
        files=[]
        for name,sha in zip(('torch','torchaudio'),CHECKS[tag]):
            filename=wheel(tag,name)
            report(msg=('导入 ' if offline else '下载 ')+filename,done=0,total=0)
            urls=[f'https://{host}/whl/{tag}/'+filename.replace('+','%2B') for host in ('download.pytorch.org','download-r2.pytorch.org')]
            files.append(fetch(urls,folder/'wheels'/filename,sha,offline/filename if offline else None))
        report(msg='正在解压计算环境',done=0,total=0)
        path=Path(tempfile.mkdtemp(prefix=tag+'-',dir=folder))
        for p in files:
            with zipfile.ZipFile(p) as archive:
                for member in archive.infolist():
                    if cancel.is_set(): raise InterruptedError()
                    archive.extract(member,path)
    report(msg='验证 PyTorch 与音频组件',done=0,total=0)
    code="import torch,torchaudio;from demucs.htdemucs import HTDemucs;import whisper;assert torch.__version__.startswith('2.10.') and torchaudio.__version__.startswith('2.10.');"
    if tag=='cu128': code+='assert torch.cuda.is_available(),"CUDA 不可用，请检查显卡驱动或选用 CPU"'
    r=subprocess.run([sys.executable,'-X','utf8','-c',code],env={**os.environ,'PYTHONPATH':str(path)+os.pathsep+str(ROOT/'vendor')},
                     capture_output=True,timeout=130,creationflags=subprocess.CREATE_NO_WINDOW)
    if r.returncode:raise ValueError('计算环境验证失败。'+r.stderr.decode('utf8','replace')[-300:])
    if cancel.is_set():raise InterruptedError()
    change(**{tag:str(path),'engine':tag})
def start(items,source=None):
    global transfer
    if not items or any(k not in SIZE for k in items):raise ValueError('请选择需要的组件')
    if transfer['state']=='running':raise ValueError('请等待当前任务结束')
    if not source:
        free=shutil.disk_usage(next(p for p in [base(),*base().parents] if p.is_dir())).free
        needed=sum(SIZE[k]+{'cu128':6200000000,'cpu':700000000}.get(k,0) for k in items)
        if needed>free:raise ValueError('下载和解压空间不足，请选择其他资源目录')
    cancel.clear()
    transfer=dict(state='running',msg='准备本地目录',done=0,total=0)
    def task():
        try:
            base().mkdir(parents=True,exist_ok=True)
            for k in dict.fromkeys(items):
                if cancel.is_set(): raise InterruptedError()
                if k in CHECKS:
                    install_engine(k,source)
                else:
                    cache,_,sha,url=MODEL[k]
                    report(msg=('导入 ' if source else '下载 ')+cache.name,done=0,total=0)
                    src=(source/cache.name if source.is_dir() else source) if source else None
                    urls=[url+cache.name]
                    if k=='bandit':
                        urls.append('https://huggingface.co/jsoncx/bandit-v2/resolve/main/'+cache.name)
                    fetch(urls,base()/cache.name,sha,src)
            report(state='done',msg='组件已通过校验')
        except InterruptedError:report(state='error',msg='已取消，可重新选择下载')
        except Exception as e:report(state='error',msg=str(e)[:450])
    threading.Thread(target=task,daemon=True).start()
def import_folder(path,tag):
    items=[k for k,(cache,_,_,_) in MODEL.items() if (path/cache.name).is_file()]
    if any((p/'torch/lib/torch_cpu.dll').is_file() or (p/wheel(tag,'torch')).is_file()
           for p in [path,path/tag,path/'Lib/site-packages',path/'python/Lib/site-packages',path/'runtime/engines'/tag]):
        items.insert(0,tag)
    if not items:raise ValueError('没有找到兼容文件。请选择含有模型、匹配的两个 WHL 包或已解压 PyTorch 的目录。')
    start(items,path)
