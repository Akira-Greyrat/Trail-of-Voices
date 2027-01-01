import json, os, re, uuid, wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / 'models'
DATA = Path(os.getenv('VOICE_STUDIO_DATA', ROOT/'data')).resolve()
JOBS = DATA/'projects'
HT = Path.home()/'.cache/torch/hub/checkpoints/955717e8-8726e21a.th'
ASR = Path.home()/'.cache/whisper/small.pt'
HT=Path(os.environ.get('VOICE_HT',HT))
ASR=Path(os.environ.get('VOICE_ASR',ASR))
os.environ['PATH']=str(ROOT/'runtime/ffmpeg')+os.pathsep+os.environ.get('PATH','')
SR = 44100
FF = ['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-n']

def load(path, fallback=None):
    return json.loads(path.read_text('utf-8')) if path.exists() else fallback

def save(path, obj):
    tmp = path.with_suffix('.'+uuid.uuid4().hex+'.tmp')
    tmp.write_text(json.dumps(obj,ensure_ascii=False,allow_nan=False),encoding='utf-8')
    os.replace(tmp, path)

def safe(name):
    name = re.sub(r'[\x00-\x1f\\/:*?"<>|]', '_',name.strip())[:60].rstrip('. ')
    if re.match(r'^(con|prn|aux|nul|com\d|lpt\d)(\.|$)',name,re.I):
        name = '_'+name
    return name or '未命名'

def wav(path, pcm):
    with wave.open(str(path),'wb') as fp:
        fp.setparams((1,2,SR,0,'NONE',''))
        fp.writeframes(pcm.astype('<i2').tobytes())

def asr_block(r,cfg,*,retry=False):
    """Empty string means the segment is eligible for dialogue ASR."""
    if not retry:
        if cfg.get('japanese'):return '项目使用字幕原文'
        if not cfg.get('asr'):return '项目未启用转写'
        if r.get('edited'):return '保留人工修订'
    if r.get('stale'):return '切点已改，请重新分析'
    if r['decision']=='skip':return '已标记为不导出'
    if r['overlap']:return '多人重叠'
    if round(r['end']-r['start'],3)>=29.7:return '片段过长，请拆句'
    minimum=cfg.get('speech',.35)
    if r['speech']<minimum:return f'有效语音不足 {minimum:g} 秒'
    if max(r['edges'])>-25:return '切点音量过高，请调整边界'
    return ''

def reasons(r):
    bad = []
    if r['overlap']: bad.append('多人重叠')
    if r.get('collision'): bad.append('切点交叉')
    if r.get('stale'): bad.append('切点已改，需重新分析')
    if not r['role']: bad.append('未标角色')
    if not r['text']: bad.append('缺少原文')
    if r['end']-r['start'] < 1.65 or r.get('speech',0)<1.1: bad.append('有效语音偏短')
    if max(r.get('edges',[0]))>-44: bad.append('边界偏响')
    if r.get('asr') and not r.get('edited') and (r['asr'][1]<-.48 or r['asr'][2]>.75):
        bad.append('请核对转写')
    votes = r.get('votes',[])
    if len(votes)!=2: bad.append('缺少声纹参考')
    elif not r['role'] and votes[0]['role']==votes[1]['role']: bad.append('参考不足或未达到自动填名条件')
    elif any(v['role']!=r['role'] for v in votes): bad.append('声纹分歧')
    elif min(v['gap'] for v in votes)<.10 or sum(v['score'] for v in votes)<1.18:
        bad.append('声纹区分度不足')
    elif any(all(v['ends'][i]!=r['role'] for v in votes) for i in (0,1)):
        bad.append('首尾声纹分歧')
    return bad

def classify(rows):
    active = []
    for r in rows: r['collision'] = False
    for r in sorted(rows,key=lambda x:x['start']):
        if r['decision']=='skip': continue
        active = [a for a in active if a['end']>r['start']+.0001]
        for a in active: a['collision'] = r['collision'] = True
        active.append(r)
    for r in rows:
        r['why'] = reasons(r)
        locked = r['overlap'] or r['collision'] or not r['role'] or not r['text'] or r.get('stale')
        r['group'] = ('不导出' if r['decision']=='skip' else
                      '训练候选' if r['decision']=='accept' and not locked else '待复核')
    return rows
