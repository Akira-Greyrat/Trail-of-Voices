"""Opt-in real GPU check with two previously generated test utterances in an isolated folder."""
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import threading
import shutil
import uuid

ROOT=Path(__file__).resolve().parents[2]
sys.path[:0]=[str(ROOT/'backend'),str(ROOT/'vendor')]
data=Path(tempfile.mkdtemp(dir=ROOT/'work',prefix='fit-smoke-'))
print(data,flush=True)
os.environ['VOICE_STUDIO_DATA']=str(data)
prefs=json.loads((ROOT/'data-preview/preferences.json').read_text('utf8'))
(data/'preferences.json').write_text(json.dumps({k:prefs[k] for k in ('ttsFolder','ttsRuntime','ttsModel','ttsRuntimes') if k in prefs}),'utf8')
import training_projects as tp
import training_lora as fit

for i,f in enumerate(sorted(Path(sys.argv[1]).glob('*/sample.wav'))[:2]):
    shutil.copyfile(f,data/f'{i}.wav')
    (data/f'{i}.txt').write_text(tp.load(f.parent/'info.json')['text'],'utf8')
project=tp.update(dict(name='测试',role='测试',source=dict(kind='folder',folder=str(data))),None,None)['project']
key=project['id']
version=sys.argv[2] if len(sys.argv)>2 else 'v5'
task=fit.prepare(key,dict(version=version,name='训练测试',rank=16,interval=2,accumulation=1,rate=.0001,steps=5,seed=42))
task['id']=uuid.uuid4().hex
for pause in [True,False]:
    session=fit.Session(task)
    def interrupt():
        while session.process is None or session.process.poll() is None:
            if session.progress.get('step',0)>0:
                session.cancel()
                return
            time.sleep(.01)
    if pause:
        threading.Thread(target=interrupt,daemon=True).start()
    result=session.wait()
    print(result,session.report,flush=True)
    assert result['state']==('stopped' if pause else 'done'),result
    if pause:
        saved=fit.checkpoint(session.work)
        assert 0<saved<5
    else:
        assert session.report['resumedFrom']==saved
voice=fit.publish(key,task['id'])
assert voice['base']==version+'-small' and voice==fit.publish(key,task['id'])
print('PASS resume + import',voice)
