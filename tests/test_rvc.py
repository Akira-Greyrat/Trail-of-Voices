import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
import rvc
import rvc_training


class OfflineRvc(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.root = root/'resources/RVCtestNvidia'
        for target, attr, value in [
            (rvc.cover,'ROOT',root), (rvc.cover,'SETTINGS',root/'setup.json'),
            (rvc,'LIBRARY',root/'models.json'), (rvc,'OUTPUTS',root/'results')
        ]:
            override = patch.object(target,attr,value)
            override.start()
            self.addCleanup(override.stop)
        for path in ['runtime/python.exe', 'infer/vc/modules.py', 'infer/hubert.py','configs/config.py',
                     'assets/hubert_base/config.json','assets/hubert_base/pytorch_model.bin',
                     'assets/rmvpe/rmvpe.pt','assets/indices/test.index','assets/weights/test.pth','录音.wav']:
            self.file(path)
        for module in 'transformers faiss librosa torch scipy numpy av ffmpeg'.split():
            self.file('runtime/Lib/site-packages/'+module+'/__init__.py')
        self.file('runtime/Lib/site-packages/soundfile.py')
        self.file('runtime/Lib/site-packages/parselmouth.cp312-win_amd64.pyd')
        self.model = str(self.root/'assets/weights/test.pth')
        self.audio = str(self.root/'录音.wav')

    def file(self,name):
        p = self.root/name
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_bytes(b'PK\x03\x04')
        return str(p)

    def test_packs_are_isolated_and_fail_closed(self):
        from zipfile import ZipFile
        import json
        with ZipFile(self.model,'w') as z:
            z.writestr('test/data.pkl',b'opaque')
        rvc.voice(dict(model=self.model,name='训练音色',index=str(self.root/'assets/indices/test.index')))
        rvc.preset(dict(model=self.model,params=rvc.parameters(dict(pitch=-3))))
        rvc.set_groups(dict(model=self.model,groups=['演示']))
        pack = rvc.export_package(dict(model=self.model,path=str(self.root)))
        out = rvc.registered_model(rvc.import_package(pack))
        self.assertEqual(out['name'],'训练音色 (2)')
        self.assertEqual(out['preset']['pitch'],-3)
        self.assertEqual(out['groups'],['演示'])
        self.assertEqual(Path(out['model']).read_bytes(),Path(self.model).read_bytes())
        self.assertTrue(out['indexOk'])
        old=rvc.LIBRARY.read_bytes()
        for extra in (False,True):
            bad = self.root/'bad.zip'
            with ZipFile(pack['path']) as src, ZipFile(bad,'w') as z:
                for name in src.namelist():
                    data=src.read(name)
                    if name=='manifest.json':
                        self.assertNotIn(str(self.root),str(json.loads(data)))
                    z.writestr(name,data if extra or name!='model.pth' else b'bad')
                if extra:
                    z.writestr('../escape','bad')
            with self.assertRaises(HTTPException):
                rvc.import_package({'path':str(bad)})
            self.assertEqual(old,rvc.LIBRARY.read_bytes())

    def test_pitch_octave_gaps_and_expression(self):
        import numpy as np
        from rvc_worker import tune_f0
        f = np.full(100,220.)
        f[15:25] *= 2
        f[45:50] = 0
        f[50:53] = 112
        f[53:60] = 0
        f[60:] = np.linspace(220,440,40)
        audio = np.ones(16000)*.1
        audio[45*160:60*160] = .0001
        fixed=tune_f0(f,35,audio)
        np.testing.assert_allclose(fixed[:45],220,atol=.01)
        np.testing.assert_allclose(fixed[45:60],0)
        np.testing.assert_allclose(fixed[60:],f[60:])
        self.assertIs(tune_f0(f,0,audio),f)

    def test_clean_copy_and_training_failure(self):
        import numpy as np
        import soundfile as sf
        import subprocess
        clip = Path(self.audio)
        rng = np.random.default_rng(5)
        speech = rng.normal(0,.06,48000)
        sf.write(str(clip),np.r_[np.zeros(16000),speech,np.zeros(32000),speech,np.zeros(16000)],16000)
        before = clip.read_bytes()
        out = self.root/'out.wav'
        rvc_training.clean_clip(clip,out,lambda cmd:subprocess.run(cmd,check=True))
        self.assertEqual(clip.read_bytes(),before)
        self.assertTrue(8.2<sf.info(str(out)).duration<8.6)
        self.assertLess(abs(sf.read(str(out),start=4*40000,frames=4000)[0]).max(),.001)
        for name in rvc_training.SCRIPTS + rvc_training.BASE:
            self.file(name)
        uid='20260101_123456_000009'
        job=rvc_training.prepare(dict(name='test',source=str(self.root),clean=True),uid)
        session=rvc_training.Session(dict(job,attempt=uid))
        with patch.object(session,'run',side_effect=ValueError('CUDA out of memory')):
            with self.assertRaisesRegex(ValueError,'清洗录音'):
                session.wait()
        data=rvc_training.training_metrics(job['trainingId'])
        self.assertIn('显存',data['diagnosis']['hint'])

    def test_truncated_array_quarantined_outside_index_input(self):
        import numpy as np
        self.file('0_gt_wavs/clip.wav')
        broken=Path(self.file('3_feature768/clip.npy'))
        self.assertEqual(rvc_training.missing_features(self.root,False,repair=True),['clip.wav'])
        self.assertEqual(list(broken.parent.iterdir()),[])
        self.assertEqual(len(list((self.root/'invalid-arrays').iterdir())),1)
        np.save(broken,np.zeros((120,768)))
        self.assertFalse(rvc_training.missing_features(self.root,False))

    def test_repair_isolated_click_clipped_peaks_and_preserve_tail(self):
        import numpy as np
        import soundfile as sf
        import subprocess
        rate=40000
        time=np.arange(rate*6)/rate
        original=1.1*np.sin(time*2*np.pi*245)
        damaged=original.clip(-1,1)
        error=np.std(original-damaged)
        stats=rvc_training.repair_samples(damaged,rate)
        self.assertGreater(stats['peaks'],0)
        self.assertLess(np.std(original-damaged),error*.5)
        original[:1000]=0
        original[850]=1
        original[4000:4400]=1
        src=self.root/'record.wav'
        dest=self.root/'clean.wav'
        sf.write(src,original,rate)
        before=src.read_bytes()
        stats=rvc_training.clean_clip(src,dest,lambda cmd:subprocess.run(cmd,check=True))
        clean,_=sf.read(dest)
        self.assertEqual(src.read_bytes(),before)
        self.assertEqual(len(clean),len(original))
        self.assertGreater(abs(clean[-200:]).max(),.2)
        self.assertEqual(stats['clicks'],1)
        self.assertGreater(stats['skipped'],0)
        self.assertLess(abs(clean[850]),.05)
        self.assertFalse(list(self.root.glob('clean.*.wav')))

    def test_recording_diagnostics(self):
        import numpy as np
        import soundfile as sf
        data = self.root/'voice'
        data.mkdir()
        rng = np.random.default_rng(7)
        noisy = np.r_[rng.normal(0,.022,16000),rng.normal(0,.14,32000)]
        for n in ['a','b']:
            sf.write(data/(n+'.wav'),noisy,16000)
        sf.write(data/'c.wav',np.r_[np.zeros(32000),np.ones(16000)],16000)
        rows = rvc_training.inspect_dataset(dict(source=str(data)))
        self.assertEqual(sum(x['seconds'] for x in rows),9)
        self.assertIn('底噪',rows[0]['issue'])
        self.assertEqual(rows[1]['duplicate'],'a.wav')
        self.assertIn('静音',rows[2]['issue'])
        self.assertIn('削波',rows[2]['issue'])
        sf.write(data/'d.wav',noisy[803:],16000)
        clipped = rvc_training.inspect_dataset(dict(source=str(data)))[3]
        self.assertIn('重复片段',clipped['issue'])
        self.assertEqual(clipped['overlap']['name'],'a.wav')
        self.assertNotIn('segments',clipped)

    def test_training_curves_and_paired_recovery(self):
        from zipfile import ZipFile
        self.assertEqual([rvc_training.recommended_batch({'free':v}) for v in
                          [3072,4096,6550,12000]],[1,2,4,8])
        key = 'tov_20261229_120000_000001'
        folder = self.root/'logs'/key
        folder.mkdir(parents=True)
        (folder/'train.log').write_text('Epoch: 2\nloss_disc=1.2 loss_gen=3.1 loss_mel=5.6\n'
            '====> Epoch: 2 (00:00:13.7)\n',encoding='utf8')
        metrics = rvc_training.training_metrics(key)
        self.assertEqual(metrics['points'],[[2,3.1,1.2,5.6]])
        self.assertEqual(metrics['seconds'],13.7)
        for step in [10,20,30]:
            for kind in ['G','D']:
                with ZipFile(folder/f'{kind}_{step}.pth','w') as fp:
                    fp.writestr('data',b'payload')
        bad = folder/'D_30.pth'
        bad.write_bytes(bad.read_bytes().replace(b'payload',b'changed'))
        (folder/'G_40.pth').write_bytes(b'partial')
        self.assertEqual(rvc_training.checkpoints(folder,recover=True),20)
        self.assertEqual(set(rvc_training.pairs(folder)),{10,20})
        self.assertEqual(len(list(folder.glob('*.incomplete-*'))),3)

    def test_training_requires_weights_audio_and_valid_options(self):
        req = dict(name='测试', source=str(self.root))
        uid = '20260101_123456_000001'
        with self.assertRaises(HTTPException):
            rvc_training.prepare(req, uid)
        for name in rvc_training.SCRIPTS + rvc_training.BASE:
            self.file(name)
        for change in (dict(name=' '), dict(source=str(self.root/'configs')),
                       dict(batch=True), dict(epochs=0), dict(batch=17)):
            with self.assertRaises(HTTPException):
                rvc_training.prepare({**req, **change}, uid)
        task = rvc_training.prepare(req, uid)
        self.assertEqual(task['kind'], 'rvc_train')
        self.assertEqual(task['trainingId'], 'tov_'+uid)
        self.assertFalse(rvc_training.completed(task))
        session = rvc_training.Session(dict(task, attempt='test'))
        session.progress = dict(percent=38)
        session.on_log('INFO:====> 轮次：50 [00:00:01]')
        self.assertEqual(session.progress['percent'], 64)
        session.cancel()
        self.assertEqual(session.wait()['state'], 'stopped')

    def test_training_inspection_reports_bad_clips_without_editing(self):
        import numpy as np
        import soundfile as sf
        folder = self.root/'samples'
        folder.mkdir()
        tone = np.sin(2*np.pi*170*np.arange(16000)/8000)
        for name, samples in [('正常',tone*.1),('短句',tone[:4000]*.1),('静音',tone*0),
                              ('削波',tone*1.5),('轻声',tone*.005)]:
            sf.write(str(folder/(name+'.wav')),samples,8000)
        self.file('samples/broken.flac')
        self.file('samples/ignore.txt')
        self.file('samples/sub/skip.wav')
        (folder/'empty.wav').touch()
        before = {p:p.read_bytes() for p in folder.iterdir() if p.is_file()}
        result = rvc_training.inspect_dataset(dict(source=str(folder)))
        rows = {r['name']:r for r in result}
        self.assertEqual(len(rows),7)
        self.assertEqual(rows['正常.wav']['seconds'],2)
        self.assertEqual(rows['正常.wav']['issue'],'')
        for name in ['短句.wav','削波.wav','轻声.wav']:
            self.assertTrue(rows[name]['issue'])
            self.assertFalse(rows[name]['blocked'])
        for name in ['静音.wav','broken.flac','empty.wav']:
            self.assertTrue(rows[name]['blocked'])
        self.assertEqual(before,{p:p.read_bytes() for p in folder.iterdir() if p.is_file()})

    def test_shared_project_respects_audio_only_edits_and_queue_snapshot(self):
        import numpy as np
        import soundfile as sf
        import training_projects as projects
        from common import SR, save
        for name in rvc_training.SCRIPTS + rvc_training.BASE:
            self.file(name)
        key = '20261201_000000_000001'
        uid = '20261201_000000_000002'
        root = self.root/'training'/key
        clips = root/'clips'
        clips.mkdir(parents=True)
        a, b = 'a'*64, 'b'*64
        record = dict(id=key,updated=1, name='shared',role='voice', clips=[
            dict(id=a,text='',seconds=3,trimStart=.5,trimEnd=2.5),
            dict(id=b,text='ignored',seconds=3,excluded=True)])
        save(root/'project.json',record)
        samples = np.arange(3*SR,dtype='int16')
        for name in (a,b):
            sf.write(clips/(name+'.wav'),samples,SR)
        req = dict(name='test',dataset=key,updated=1,source=str(self.root))
        with patch.object(projects,'ROOT',root.parent), patch.object(projects,'DATA',self.root):
            rows = rvc_training.inspect_dataset(req)
            self.assertEqual([(c['name'],c['seconds']) for c in rows], [(a+'.wav',2.)])
            with self.assertRaises(HTTPException):
                rvc_training.prepare(dict(req,selection=[dict(name=b+'.wav',stamp=rvc_training.stamp(clips/(b+'.wav')))]),uid)
            task = rvc_training.prepare(dict(req,selection=rows),uid)
            self.assertEqual(task['datasetId'],key)
            session = rvc_training.Session(dict(task,attempt=uid))
            def verify(command, **kwargs):
                stage = Path(command[command.index('train/preprocess.py')+1])
                self.assertEqual([p.name for p in stage.iterdir()],['0.wav'])
                data, rate = sf.read(stage/'0.wav',dtype='int16')
                self.assertEqual(rate,SR)
                np.testing.assert_array_equal(data,samples[SR//2:SR*5//2])
                raise rvc.MediaInterrupted()
            with patch.object(session,'run',side_effect=verify) as run:
                self.assertEqual(session.wait()['state'],'stopped')
                run.assert_called_once()
            self.assertEqual(sf.info(clips/(a+'.wav')).frames,3*SR)
            save(root/'project.json',dict(record,updated=2))
            with self.assertRaises(HTTPException):
                rvc_training.validate(task['request'])
            with self.assertRaises(HTTPException):
                rvc_training.inspect_dataset(req)
            with patch.object(rvc,'LIBRARY',self.root/'rvc-library.json'):
                result=rvc.register_voice(dict(model=self.model,dataset=key,name='test'),epoch=10)
                self.assertTrue(any(v.get('training',{}).get('dataset')==key for v in result['voices']))
                self.assertEqual(projects.projects()[0]['methods'],['RVC'])

    def test_training_selection_is_fixed_before_queueing(self):
        for name in rvc_training.SCRIPTS + rvc_training.BASE:
            self.file(name)
        clip = Path(self.audio)
        row = dict(name=clip.name, stamp=rvc_training.stamp(clip))
        req = dict(name='测试',source=str(self.root),selection=[row])
        uid = '20260101_123456_000001'
        task = rvc_training.prepare(req,uid)
        self.file('extra.wav')
        self.assertEqual(rvc_training.validate(task['request']),[clip])
        session = rvc_training.Session(dict(task,attempt=uid))
        def verify_staging(command, **kwargs):
            folder = Path(command[command.index('train/preprocess.py')+1])
            self.assertEqual([p.name for p in folder.iterdir()],['0.wav'])
            self.assertEqual((folder/'0.wav').read_bytes(),clip.read_bytes())
            raise rvc.MediaInterrupted()
        with patch.object(session, 'run', side_effect=verify_staging) as run:
            self.assertEqual(session.wait()['state'],'stopped')
            run.assert_called_once()
        for selection in [[],[row,row],[dict(row,name='../other.wav')],[dict(row,stamp='old')]]:
            with self.assertRaises(HTTPException):
                rvc_training.prepare(dict(req,selection=selection),uid)
        clip.write_bytes(b'changed')
        with self.assertRaises(HTTPException):
            rvc_training.validate(task['request'])

    def test_epoch_selection_preserves_final_and_adopts_only_requested_snapshot(self):
        from zipfile import ZipFile
        key = 'tov_20260101_010203_000001'
        job = dict(key=key,root=str(self.root),epochs=100,checkpoints=True)
        folder, final = rvc_training.paths(job)
        folder.mkdir(parents=True)
        self.file(final)
        index = self.file(folder/'added_test.index')
        rvc.voice(dict(name='训练音色',model=str(final),index=index))
        rvc.set_groups(dict(model=str(final),groups=['训练组']))
        for epoch in range(10,101,10):
            with ZipFile(final.with_name(f'{key}_e{epoch}_s200.pth'),'w') as zipfile:
                zipfile.writestr('data',str(epoch))
        unrelated = self.file(final.with_name('unrelated_e20_s200.pth'))
        self.assertEqual(len(rvc.info()['voices']),3)
        self.assertEqual(rvc_training.archive_epochs(job),3)
        self.assertEqual(rvc_training.archive_epochs(job),3)
        versions = rvc.epoch_files(final)
        self.assertEqual(list(versions),[100,20,50,80])
        self.assertTrue(Path(unrelated).exists())
        req = dict(model=str(final),source=self.audio,audition=True,compareEpochs=True)
        task = rvc.prepare(req)
        self.assertEqual(task['request']['epochs'],[100,20,50,80])
        for bad in (100,999,True,'../50'):
            with self.assertRaises(HTTPException):
                rvc.adopt_epoch(dict(model=str(final),epoch=bad))
        choice = dict(model=str(final),epoch=50)
        picked = rvc.adopt_epoch(choice)
        self.assertEqual(picked['model'],str(versions[50]))
        self.assertEqual(rvc.registered_model(picked)['groups'],['训练组'])
        self.assertEqual(rvc.registered_model(picked)['index'],index)
        rvc.voice(dict(**picked,name='改名',index=index))
        self.assertEqual(rvc.adopt_epoch(choice),picked)
        self.assertEqual(rvc.registered_model(picked)['name'],'改名')
        self.assertEqual(rvc.registered_model(picked)['training']['epoch'],50)
        self.assertEqual(rvc.registered_model(req)['name'],'训练音色')
        self.assertEqual(len(rvc.info()['voices']),4)
        versions[20].unlink()
        with self.assertRaises(HTTPException):
            rvc.validate(task['request'])
        self.assertTrue(final.exists())

    def test_no_synthetic_epochs_for_legacy_weights(self):
        self.assertEqual(rvc.epoch_files(self.model),{})
        with self.assertRaises(HTTPException):
            rvc.prepare(dict(model=self.model,source=self.audio,audition=True,compareEpochs=True))
        self.assertEqual(rvc_training.save_interval(dict(epochs=4,checkpoints=False)),4)
        self.assertEqual(rvc_training.save_interval(dict(epochs=4,checkpoints=True)),1)

    def test_training_manifest_excludes_incomplete_features(self):
        self.file('0_gt_wavs/missing.wav')
        with self.assertRaises(HTTPException):
            rvc_training.manifest(self.root)
        for name in ('0_gt_wavs/test.wav','3_feature768/test.npy',
                     '2a_f0/test.wav.npy','2b-f0nsf/test.wav.npy'):
            self.file(name)
        rvc_training.manifest(self.root)
        rows = (self.root/'filelist.txt').read_text(encoding='utf8').splitlines()
        self.assertEqual(len(rows), 1)
        self.assertNotIn('missing', rows[0])
        self.assertTrue(rows[0].endswith('|0'))

    def test_open_only_registered_model_folder(self):
        with patch.object(rvc.os, 'startfile', create=True) as open_dir:
            rvc.open_model(dict(model=self.model))
            open_dir.assert_called_once_with(str(Path(self.model).parent))
            with self.assertRaises(HTTPException):
                rvc.open_model(dict(model=self.file('unlisted.pth')))
            rvc.voice(dict(model=self.model, remove=True))
            with self.assertRaises(HTTPException):
                rvc.open_model(dict(model=self.model))
            self.assertEqual(open_dir.call_count, 1)

    def test_pitch_statistics_are_per_model_and_independent_of_presets(self):
        import numpy as np
        import soundfile as sf
        import cover_run
        t = np.arange(16000)/8000
        sf.write(self.audio,.1*np.sin(2*np.pi*120*t),8000)
        src = self.root/'input.wav'
        sf.write(src,.1*np.sin(2*np.pi*240*t),8000)
        req = dict(model=self.model,engine='rvc',source=str(src),start=0,length=2)
        self.assertIsNone(cover_run.suggest_pitch(req)['shift'])
        rvc.set_pitch_profile(dict(model=self.model,sample=self.audio))
        stats = rvc.load(rvc.pitch_file())[rvc.path_key(self.model)]
        self.assertEqual(stats,dict(low=120,median=120,high=120))
        self.assertEqual(cover_run.suggest_pitch(req)['shift'],-12)
        self.assertFalse(rvc.preset_file().exists())
        sf.write(self.audio,np.zeros(16000),8000)
        with self.assertRaises(HTTPException):
            rvc.set_pitch_profile(dict(model=self.model,sample=self.audio))
        self.assertEqual(rvc.info()['voices'][0]['pitchProfile'],stats)
        rvc.voice(dict(model=self.model,remove=True))
        self.assertFalse(rvc.load(rvc.pitch_file()))
        self.assertTrue(Path(self.audio).exists())

    def test_reference_copies_audio_keeps_source_and_resolves_for_seed(self):
        import numpy as np
        import soundfile as sf
        import cover_run
        t = np.arange(8000*23)/8000
        sf.write(self.audio,.1*np.sin(2*np.pi*130*t),8000)
        req = dict(model=self.model,sample=self.audio)
        entry = rvc.reference(req)['voices'][0]['reference']
        sample_id = entry['id']
        clip = rvc.sample_path(sample_id)
        self.assertEqual(sf.info(str(clip)).duration,20)
        self.assertEqual(entry['pitch']['median'],130)
        self.assertEqual(rvc.cover.references()[sample_id],'test · RVC')
        self.assertEqual(rvc.cover.reference_path(sample_id),clip)
        self.assertEqual(rvc.listen_reference(sample_id).path,clip)
        for invalid in ('../test', 'rvc_'+('a'*32)):
            with self.assertRaises(HTTPException):
                rvc.sample_path(invalid)
        sf.write(self.audio,np.zeros(16000),8000)
        with self.assertRaises(HTTPException):
            rvc.reference(req)
        self.assertEqual(list(clip.parent.glob('*.wav')),[clip])
        sf.write(self.audio,.1*np.sin(2*np.pi*260*t[:16000]),8000)
        advice = cover_run.suggest_pitch(dict(engine='rvc',source=self.audio,model=self.model,start=0,length=2))
        self.assertTrue(advice['fromReference'])
        self.assertEqual(advice['shift'],-12)
        with patch.object(rvc, 'queued_references', {sample_id}):
            for op in [lambda: rvc.reference(req),lambda: rvc.voice(dict(model=self.model,remove=True))]:
                with self.assertRaises(HTTPException):
                    op()
        replaced = rvc.reference(req)['voices'][0]['reference']
        self.assertEqual(replaced['id'],sample_id)
        self.assertNotEqual(replaced['revision'],entry['revision'])
        self.assertFalse(clip.exists())
        new = rvc.sample_path(sample_id)
        rvc.voice(dict(model=self.model,remove=True))
        self.assertFalse(new.exists())
        self.assertTrue(Path(self.audio).exists())
        self.assertTrue(Path(self.model).exists())

    def test_training_selects_reference_but_never_overwrites_manual_sample(self):
        import numpy as np
        import soundfile as sf
        folder = self.root/'0_gt_wavs'
        folder.mkdir()
        sf.write(str(folder/'silence.wav'),np.zeros(24000),8000)
        self.assertFalse(rvc_training.training_reference(self.model, self.root))
        clip = folder/'voiced.wav'
        sf.write(str(clip),.1*np.sin(2*np.pi*120*np.arange(16000)/8000),8000)
        self.assertTrue(rvc_training.training_reference(self.model, self.root))
        self.assertTrue(rvc.info()['voices'][0]['reference']['automatic'])
        saved = rvc.reference(dict(model=self.model,sample=str(clip)))['voices'][0]['reference']
        self.assertTrue(rvc_training.training_reference(self.model, self.root))
        self.assertEqual(rvc.info()['voices'][0]['reference'],saved)
        self.assertIsNone(rvc.reference(dict(model=self.model,remove=True))['voices'][0]['reference'])
        self.assertTrue(clip.is_file())

    def test_training_reference_prefers_natural_clip_boundaries(self):
        import numpy as np
        import soundfile as sf
        folder = self.root/'0_gt_wavs'
        folder.mkdir()
        tone = .1*np.sin(2*np.pi*140*np.arange(24000)/8000)
        sf.write(str(folder/'cut.wav'),tone,8000)
        self.assertTrue(rvc_training.training_reference(self.model,self.root))
        first = rvc.info()['voices'][0]['reference']
        sf.write(str(folder/'clean.wav'),np.pad(tone[1600:-1600],1600),8000)
        self.assertTrue(rvc_training.training_reference(self.model,self.root))
        updated = rvc.info()['voices'][0]['reference']
        self.assertEqual(updated['name'],'clean.wav')
        self.assertEqual(updated['id'],first['id'])

    def test_groups_keep_index_discovery_and_clear_on_removal(self):
        result = rvc.set_groups(dict(model=self.model, groups=['翻唱', '翻唱']))
        self.assertEqual(result['voices'][0]['groups'], ['翻唱'])
        self.assertFalse(rvc.LIBRARY.exists())
        Path(result['voices'][0]['index']).unlink()
        self.assertEqual(rvc.info()['voices'][0]['index'], '')
        rvc.voice(dict(model=self.model, name='爱音'))
        self.assertEqual(rvc.info()['voices'][0]['groups'], ['翻唱'])
        rvc.voice(dict(model=self.model, remove=True))
        self.assertFalse(rvc.load(rvc.group_file()))

    def test_independent_detection(self):
        data = rvc.info()
        self.assertFalse(data['missing'])
        self.assertEqual(data['voices'][0]['index'], str(self.root/'assets/indices/test.index'))
        self.assertEqual(rvc.cover.settings()['engine'],'seed')
        (self.root/'assets/hubert_base/config.json').unlink()
        self.assertIn('HuBERT',rvc.info()['missing'])

    def test_preset_is_per_model_and_keeps_scanned_voice_dynamic(self):
        other = self.file('assets/weights/other.pth')
        preset = dict(pitch=-3,indexRate=.75,protect=.2,rms=.55)
        rvc.preset(dict(model=self.model,params=preset))
        self.assertFalse(rvc.LIBRARY.exists())
        self.assertEqual(rvc.load(rvc.preset_file())[rvc.path_key(self.model)],preset)
        job = rvc.prepare(dict(model=self.model,source=self.audio))['request']
        self.assertEqual({key:job[key] for key in preset},preset)
        self.assertEqual(job['correction'],0)
        self.assertEqual(rvc.prepare(dict(model=other,source=self.audio))['request']['pitch'],0)
        override = rvc.prepare(dict(model=self.model,source=self.audio,pitch=0,protect=0))['request']
        self.assertEqual((override['pitch'],override['protect'],override['rms']),(0,0,.55))
        Path(job['index']).unlink()
        self.assertEqual(rvc.prepare(dict(model=self.model,source=self.audio))['request']['indexRate'],0)
        rvc.voice(dict(model=self.model,name='改名',index=''))
        changed = rvc.prepare(dict(model=self.model,source=self.audio))['request']
        self.assertEqual((changed['name'],changed['pitch']),('改名',-3))
        rvc.preset(dict(model=self.model,params=dict(preset,pitch=1)))
        self.assertEqual(job['pitch'],-3)
        rvc.preset(dict(model=self.model,remove=True))
        self.assertEqual(rvc.prepare(dict(model=self.model,source=self.audio))['request']['pitch'],0)
        rvc.preset(dict(model=self.model,params=preset))
        rvc.voice(dict(model=self.model,remove=True))
        self.assertNotIn(rvc.path_key(self.model),rvc.load(rvc.preset_file()))
        self.assertTrue(Path(self.model).exists())

    def test_preset_input_validation_and_missing_index(self):
        values = rvc.parameters({})
        for params in [{},dict(values,pitch=True),dict(values,pitch=2.1),dict(values,protect=.6),
                       dict(values,rms=None),dict(values,indexRate=float('nan')),dict(values,source='x')]:
            with self.assertRaises(HTTPException):
                rvc.preset(dict(model=self.model,params=params))
        with self.assertRaises(HTTPException):
            rvc.preset(dict(model=self.file('other.pth'),params=values))
        rvc.voice(dict(model=self.model,index=str(self.root/'assets/indices/test.index')))
        (self.root/'assets/indices/test.index').unlink()
        with self.assertRaises(HTTPException):
            rvc.preset(dict(model=self.model,params=values))
        rvc.preset(dict(model=self.model,params=dict(values,indexRate=0)))
        self.assertEqual(rvc.prepare(dict(model=self.model,source=self.audio))['request']['indexRate'],0)

    def test_external_voice_persistence_and_removal(self):
        path = self.file('角色/外部音色.pth')
        index = self.file('角色/外部音色.index')
        row = rvc.voice(dict(model=path,name='音色'))['voices'][-1]
        self.assertEqual(row['index'],index)
        rvc.voice(dict(model=path,name='改名',index=''))
        self.assertEqual(rvc.info()['voices'][-1]['name'],'改名')
        self.assertEqual(rvc.prepare(dict(model=path,source=self.audio))['request']['indexRate'],0)
        rvc.voice(dict(model=path,remove=True))
        self.assertTrue(Path(path).exists() and Path(index).exists())
        with self.assertRaises(HTTPException):
            rvc.prepare(dict(model=path,source=self.audio))

    def test_queued_settings_do_not_follow_subsequent_changes(self):
        job = rvc.prepare(dict(model=self.model,source=self.audio,pitch=-2))['request']
        rvc.voice(dict(model=self.model,name='New',index=''))
        self.assertTrue(job['index'])
        self.assertEqual(job['pitch'],-2)
        self.assertEqual(job['name'],'test')
        Path(job['index']).unlink()
        with self.assertRaises(HTTPException):
            rvc.validate(job)

    def test_audition_limits_input_and_keeps_comparison_out_of_full_results(self):
        import numpy as np
        import soundfile as sf
        import json
        from shutil import copyfile
        key = '20260101_010203_000001'
        tone = .1*np.sin(2*np.pi*140*np.arange(13*16000)/16000)
        sf.write(self.audio,tone,16000)
        task = rvc.prepare(dict(model=self.model, source=self.audio, audition=True))
        self.assertTrue(task['audition'])
        self.assertNotIn('songKey',task)
        def fake_worker(script,request):
            job = rvc.load(request)
            self.assertEqual(sf.info(job['input']).duration,12)
            copyfile(job['input'],job['output'])
        session = rvc.Session(dict(task,attempt=key,id='queue-test'))
        with patch.object(session,'worker',side_effect=fake_worker):
            self.assertEqual(session.wait()['state'],'done')
        response = rvc.audition_audio(key)
        self.assertTrue(json.loads(response.headers['X-Comparison'])['matched'])
        self.assertEqual(sf.info(response.path).channels,2)
        self.assertEqual(sf.info(response.path).duration,12)
        self.assertEqual(sf.info(self.audio).duration,13)
        data = rvc.info()
        self.assertEqual(data['history'],[])
        self.assertEqual(data['auditions'][0]['model'], self.model)
        with self.assertRaises(HTTPException):
            rvc.audition_audio('../'+key)
        with self.assertRaises(HTTPException):
            rvc.result_dir(key)
        sf.write(self.audio,tone[:8000],16000)
        with self.assertRaises(HTTPException), patch.object(session,'worker') as worker:
            session.wait()
        worker.assert_not_called()

    def test_audition_retention_leaves_other_outputs_alone(self):
        for i in range(7):
            key = f'20260101_010203_{i:06d}'
            folder = rvc.OUTPUTS/'auditions'/key
            folder.mkdir(parents=True)
            rvc.save(folder/'info.json',dict(id=key))
            (folder/'compare.wav').write_bytes(b'test')
        other = rvc.OUTPUTS/'20260101_010203_000000'/'sample.wav'
        other.parent.mkdir()
        other.write_bytes(b'full')
        rvc.trim_auditions()
        self.assertEqual([v['id'][-1] for v in rvc.audition_history()],list('65432'))
        self.assertEqual(other.read_bytes(),b'full')

    def test_queued_origin_is_derived_from_song_output(self):
        import song
        song_key = '20260101_010203_000001'
        folder = self.root/'song-outputs'
        with patch.object(song, 'OUTPUTS', folder):
            self.file(folder/song_key/'info.json')
            for stem in ('lead', 'vocals', 'dry'):
                source = self.file(folder/song_key/(stem+'.wav'))
                task = rvc.prepare(dict(model=self.model, source=source, songKey='other', stem='backing'))
                self.assertEqual((task['songKey'], task['stem']), (song_key, stem))
            external = self.file('external/lead.wav')
            task = rvc.prepare(dict(model=self.model, source=external, songKey=song_key, stem='lead'))
            self.assertNotIn('songKey', task)
            self.assertNotIn('stem', task)

    def test_invalid_parameters_and_bad_reference(self):
        for data in [dict(indexRate=1.1),dict(protect=.6),dict(rms=-1),dict(pitch=1.5),dict(pitch=True),
                     dict(correction=101), dict(correction=True), dict(correction=float('nan'))]:
            with self.assertRaises(HTTPException):
                rvc.prepare(dict(data,model=self.model,source=self.audio))
        with self.assertRaises(HTTPException):
            rvc.voice(dict(model=self.audio))
        with self.assertRaises(HTTPException):
            rvc.result_dir('../other')

    @patch('rvc_worker.report')
    def test_pitch_windows_keep_grid_and_last_frame(self, report):
        import numpy as np
        from rvc_worker import track_pitch
        for count in (4000, 1600*160, 3200*160-1, 3200*160+57, 3627728):
            audio = np.arange(count, dtype=np.int32)
            def infer(samples, thred):
                self.assertLessEqual(len(samples), (1600+256)*160)
                self.assertEqual(samples[0] % (32*160), 0)
                self.assertEqual(thred, .03)
                return np.arange(len(samples)//160 + 1) + samples[0]//160
            pitch = track_pitch(audio, infer, 1600, thred=.03)
            np.testing.assert_array_equal(pitch, np.arange(count//160+1))

    @patch('rvc_worker.report')
    def test_only_cuda_oom_retries_once_with_smaller_windows(self, report):
        from types import SimpleNamespace
        from unittest.mock import Mock, call
        from rvc_worker import run_with_retry
        pipeline = SimpleNamespace(sr=16000)
        cuda = Mock()
        oom = RuntimeError('CUDA out of memory. Tried to allocate 56.00 MiB.')
        run = Mock(side_effect=[oom, 'ok'])
        self.assertEqual(run_with_retry(pipeline, run, cuda), 'ok')
        self.assertEqual(run.call_args_list, [call(1600), call(640)])
        cuda.empty_cache.assert_called_once()
        self.assertEqual(pipeline.t_center, 8*16000)
        for error, device, expected in [(oom, cuda, 2), (oom, None, 1), (RuntimeError('invalid'), cuda, 1)]:
            run = Mock(side_effect=error)
            with self.assertRaises(RuntimeError):
                run_with_retry(pipeline, run, device)
            self.assertEqual(run.call_count, expected)

    def test_pitch_correction_defaults(self):
        self.assertEqual(rvc.info()['correction'],35)
        rvc.cover.setup(dict(key='mode',value='quick'))
        self.assertEqual(rvc.info()['correction'],0)
        task = rvc.prepare(dict(model=self.model,source=self.audio,correction=70))
        self.assertEqual(task['request']['correction'],70)
        self.assertEqual(rvc.prepare(dict(model=self.model,source=self.audio))['request']['correction'],0)

    def test_pitch_correction_preserves_slides_rests_and_vibrato(self):
        import numpy as np
        from rvc_worker import tune_f0
        # Test numeric pitch contours only. No waveform synthesis.
        cents = 24 + 7*np.sin(np.arange(160)*2*np.pi/25)
        steady = 440*np.exp2(cents/1200)
        slide = np.geomspace(200,500,90)
        signal = np.r_[slide, np.zeros(6), steady, 0, 300, 300, 300, 600, 300, 300, 300]
        self.assertIs(tune_f0(signal,0), signal)
        tuned = tune_f0(signal,100)
        np.testing.assert_allclose(tuned[:96],signal[:96],atol=1e-6)
        np.testing.assert_allclose(1200*np.log2(tuned[120:226]/440),cents[24:130]-24,atol=.05)
        self.assertAlmostEqual(tuned[-4],300)
        self.assertEqual(tuned[-8],0)
        self.assertEqual(signal[-4],600)
