"""Opt-in Windows/NVIDIA smoke test using local RVC weights and synthetic speech only."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]


def verify(root):
    # Child process runs the extracted Python, backend, bundled FFmpeg and vendor modules.
    sys.path[:0] = [str(root/'backend'),str(root/'vendor')]
    import numpy as np
    import soundfile as sf
    import cover_run as flow
    import cover_bundle as bundle
    import tts
    from common import DATA, FF, load, save
    runtime = next((ROOT/'resources').glob('RVC*Nvidia'))
    DATA.mkdir()
    save(flow.cover_env.SETTINGS,dict(paths=dict(rvc=str(runtime)),alignment='timeline'))
    library = ROOT/'data-preview/rvc-library.json'
    if library.exists():
        shutil.copyfile(library,flow.rvc.LIBRARY)
    _,_,missing,rows = flow.rvc.environment()
    assert not missing,missing
    rows = [v for v in rows if v['exists'] and v['indexOk']]
    assert len(rows)>=2,'Requires two registered RVC models'
    first,second = rows[:2]
    for row in rows:
        if row['name']=='绫小路清隆':
            first = row
        if row['name']=='千早爱音':
            second = row
    assert first!=second
    subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-Command',
        'Add-Type -AssemblyName System.Speech; '
        '$s = [System.Speech.Synthesis.SpeechSynthesizer]::new(); '
        '$s.SetOutputToWaveFile((Join-Path $env:VOICE_STUDIO_DATA "input.wav")); '
        '$s.Speak("今天的天气很好，我们一起去公园散步。沿着河边一直往前走，就能看到那座桥。"); $s.Dispose()'],
        creationflags=subprocess.CREATE_NO_WINDOW,check=True)
    def run(cmd):
        subprocess.run(FF+cmd,check=True,creationflags=subprocess.CREATE_NO_WINDOW)
    def probe(src):
        return json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format',
                          '-of','json',str(src)],creationflags=subprocess.CREATE_NO_WINDOW))
    def tracks(src):
        return dict(tracks=[s for s in probe(src)['streams'] if s['codec_type']=='audio'])
    a,b = str(DATA/'原音.flac'),str(DATA/'多轨.mkv')
    assert (DATA/'input.wav').stat().st_size>10000
    run(['-i',str(DATA/'input.wav'),'-f','lavfi','-i','color=blue:s=64x64:d=0.04','-map','0:a',
         '-map','1:v','-ac','2','-ar','44100','-c:a','flac','-c:v','png',
         '-disposition:v','attached_pic','-metadata','title=测试一','-metadata','lyrics=测试文本',a])
    run(['-i',str(DATA/'input.wav'),'-map','0:a','-map','0:a','-filter:a:0','volume=0','-ac','2','-ar','44100','-c:a','flac',
         '-metadata','title=测试二',b])
    req = dict(source=a,additional=[b],engine='rvc',mode='quick',model=first['model'],pitch=0,
               format='flac',inherit=True,overrides={b:dict(track=1,mode='quality',model=second['model'],
               format='mp3',pitch=1,loudness=-16,inherit=False)})
    tasks = flow.prepare_batch(req,tracks,tts.uid)
    for i,spec in enumerate(tasks):
        key = spec['runId']
        print('Running',i+1,spec['model'],flush=True)
        runner = flow.Session(dict(spec,id=key,attempt=key))
        result = runner.wait()
        assert result['state']=='done',result
        out = Path(runner.state['path'])
        doc = probe(out)
        assert out.suffix==('.flac','.mp3')[i]
        tags = {k.lower():v for k,v in doc['format'].get('tags',{}).items()}
        assert tags.get('title')==(None if i else '测试一')
        assert bool([s for s in doc['streams'] if s['disposition']['attached_pic']])==(not i)
        if not i:
            assert tags['lyrics']=='测试文本'
        take = flow.rvc.OUTPUTS/key
        assert load(take/'info.json')['pitch']==i
        signal,_ = sf.read(take/'sample.wav')
        assert np.isfinite(signal).all() and np.max(np.abs(signal))>.001
        record = flow.cover_projects.catalog()['items'][key]
        archive = bundle.run(bundle.pack,key,dict(path=str(DATA),revision=record['revision']))
        restored = bundle.run(bundle.unpack,Path(archive['path']),tts.uid)['song']
        item = flow.cover_projects.catalog()['items'][restored]
        assert item['take']!=key
        draft = item['drafts'][item['take']]
        files,_,_,_ = flow.song_mix.sources(dict(song=restored,take=item['take'],**draft))
        assert files['voice'].read_bytes()==(take/'sample.wav').read_bytes()
        print('PASS',runner.state['done'],out.suffix,round(float(doc['format']['duration']),2),'s, migration OK',flush=True)


if __name__=='__main__':
    if sys.argv[1]=='--child':
        verify(Path.cwd())
    else:
        (ROOT/'work').mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=ROOT/'work',prefix='rvc-package-') as tmp:
            with ZipFile(sys.argv[1]) as archive:
                archive.extractall(tmp)
            base = Path(tmp)/'声の軌跡'
            env = {**os.environ,'VOICE_STUDIO_DATA':str(Path(tmp)/'test-data'),'VOICE_STUDIO_PREVIEW':'071',
                   'PYTHONPATH':str(base/'vendor'),'PYTHONNOUSERSITE':'1','PYTHONUTF8':'1'}
            subprocess.run([str(base/'runtime/python/python.exe'),'-B','-u',str(Path(__file__).resolve()),
                            '--child'],cwd=base,env=env,check=True)
