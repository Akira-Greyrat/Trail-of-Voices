import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]

import numpy as np
import soundfile as sf
from fastapi import HTTPException
import cover_bundle as bundle
import cover_projects as projects
import cover_run
import rvc
import song
import song_mix
from common import load,save,SR
from tts import uid


class Bundles(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = root = Path(tmp.name)
        for module,name,file in [(projects,'INDEX','index.json'),(song,'OUTPUTS','stems'),
                                 (rvc,'OUTPUTS','takes'),(cover_run,'RUNS','runs')]:
            handle = patch.object(module,name,root/file)
            handle.start()
            self.addCleanup(handle.stop)
        self.key = uid()
        folder = song.OUTPUTS/self.key
        folder.mkdir(parents=True)
        save(folder/'info.json',dict(source='测试.wav',sourcePath=str(root/'private.wav'),
                                    track=1,duration=2,model='368'))
        self.lines = [dict(start=.1,end=.5,text='测试')]
        save(folder/'lyrics.json',dict(lines=self.lines))
        noise = np.random.default_rng(2).normal(0,.05,(SR*2,2))
        for stem in ['instrumental','lead','backing']:
            sf.write(folder/(stem+'.wav'),noise,SR)
        self.a,self.h,self.b = uid(),uid(),uid()
        for take in [self.a,self.h,self.b]:
            target = rvc.OUTPUTS/take
            target.mkdir(parents=True)
            meta = dict(songKey=self.key,id=take,stem='backing' if take==self.h else 'lead',
                        name='测试音色',pitch=0,model=str(root/'private.pth'),source='lead.wav')
            if take==self.a:
                meta.update(ensembleTake=self.h,singers={'0':dict(pitch=0,name='甲',model='private.pth')},
                            segments=[dict(start=.1,end=.8,group=0)])
            if take==self.b:
                meta.update(patch=dict(take=self.a,song=self.key,start=.2,end=1,offset=0),
                            repair=dict(take=self.a,regions=[dict(start=.2,end=1)]))
            save(target/'info.json',meta)
            sf.write(target/'sample.wav',noise[:,0],SR)
        self.draft = dict(levels={name:0 for name in projects.LEVELS},backingTake=self.h,
                          muted=dict(voice=False,backing=False,instrumental=False),
                          toneEnabled=True,start=.1,format='flac',loudness=-14,
                          timeline=dict(voice=dict(clips=[dict(start=0,end=1,source=.1)])))
        rev = projects.update(self.key,dict(revision='',name='工程',take=self.a,draft=self.draft,
                              version=dict(action='save',name='混音一')))['revision']
        self.rev = projects.update(self.key,dict(revision=rev,take=self.b,draft=self.draft))['revision']

    def pack(self):
        return Path(bundle.run(bundle.pack,self.key,dict(path=str(self.root),revision=self.rev))['path'])

    def test_round_trip(self):
        original = projects.catalog()['items'][self.key]
        path = self.pack()
        self.assertNotEqual(path,self.pack())
        with zipfile.ZipFile(path) as z:
            self.assertNotIn(b'private',z.read('manifest.json'))
        for _ in range(2):
            imported = bundle.run(bundle.unpack,path,uid)
            key = imported['song']
            self.assertNotEqual(key,self.key)
            data = projects.catalog()
            self.assertEqual(data['items'][self.key],original)
            project = data['items'][key]
            self.assertEqual(data['last'],key)
            self.assertEqual(imported['takes'],3)
            self.assertNotIn('sourcePath',load(song.result_dir(key)/'info.json'))
            self.assertEqual(load(song.result_dir(key)/'lyrics.json')['lines'],self.lines)
            self.assertGreater(max(song.peaks(key,'lead')),0)
            version, = project['versions']
            lead = project['take']
            meta = projects.result(key,lead)
            base = projects.result(key,version['take'])
            self.assertEqual(meta['repair']['take'],version['take'])
            self.assertEqual(meta['patch']['song'],key)
            self.assertEqual(meta['patch']['take'],version['take'])
            self.assertNotEqual(meta['patch']['take'],self.a)
            self.assertEqual(version['draft']['timeline'],self.draft['timeline'])
            self.assertEqual(base['ensembleTake'],version['draft']['backingTake'])
            self.assertNotIn('model',base['singers']['0'])
            files,frames,_,_ = song_mix.sources(dict(song=key,take=lead,**project['drafts'][lead]))
            self.assertEqual(frames,2*SR)
            self.assertEqual(files['backing'].parent.name,base['ensembleTake'])
            for role,t in [('voice',self.b),('backing',self.h)]:
                self.assertEqual(files[role].read_bytes(),(rvc.OUTPUTS/t/'sample.wav').read_bytes())

    def test_invalid_import_and_rollback(self):
        source = self.pack()
        before = projects.INDEX.read_bytes()
        old = {p for p in self.root.rglob('*.wav')}
        for defect in ('bad_audio','missing','outside','write_error','broken_id'):
            bad = self.root/'bad.zip'
            with zipfile.ZipFile(source) as z,zipfile.ZipFile(bad,'w') as out:
                for name in z.namelist():
                    raw = z.read(name)
                    if name=='takes/'+self.b+'.wav':
                        if defect=='bad_audio':
                            raw = b'invalid'
                        if defect=='missing':
                            continue
                    if name=='manifest.json' and defect=='broken_id':
                        doc = json.loads(raw)
                        doc['project']['take'] = uid()
                        raw = json.dumps(doc)
                    out.writestr(name,raw)
                if defect=='outside':
                    out.writestr('../extra.wav',b'not an asset')
            def fail(path,value):
                if path==projects.INDEX and defect=='write_error':
                    raise OSError()
                save(path,value)
            with patch.object(bundle,'save',fail),self.assertRaises(HTTPException):
                bundle.run(bundle.unpack,bad,uid)
            self.assertEqual(projects.INDEX.read_bytes(),before)
            self.assertEqual({p for p in self.root.rglob('*.wav')},old)

    def test_cache_scope(self):
        trials = cover_run.RUNS/'trials'
        trials.mkdir(parents=True)
        for key,trial in [(self.a,True),(self.b,False)]:
            save(cover_run.record(key),dict(finished=True,trial=trial))
            cover_run.trial_file(key).write_bytes(b'trial')
        initial = bundle.cache({})
        folder = rvc.OUTPUTS/'auditions'/self.a
        folder.mkdir(parents=True)
        save(folder/'info.json',dict(id=self.a))
        (folder/'compare.wav').write_bytes(b'test')
        with self.assertRaises(HTTPException):
            bundle.cache(dict(clear=initial['keys']))
        estimate = bundle.cache({})
        self.assertEqual(estimate['count'],2)
        self.assertEqual(bundle.cache(dict(clear=estimate['keys']))['removed'],2)
        self.assertFalse(folder.exists())
        self.assertTrue(cover_run.record(self.a).exists())
        self.assertTrue(cover_run.trial_file(self.b).exists())
        self.assertTrue((rvc.OUTPUTS/self.a/'sample.wav').exists())
        self.assertTrue(self.pack().exists())
