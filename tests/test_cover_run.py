import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
import numpy as np
import soundfile as sf
import cover_run as flow
from common import load, save, SR


class AutoCover(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for obj, field, name in [(flow, 'RUNS', 'runs'), (flow.song, 'OUTPUTS', 'songs'),
                                 (flow.rvc, 'OUTPUTS', 'takes'), (flow.cover_projects, 'INDEX', 'projects.json'),
                                 (flow.cover_env, 'SETTINGS', 'settings.json')]:
            override = patch.object(obj, field, self.root/name)
            override.start()
            self.addCleanup(override.stop)
        self.song = '20261201_070809_000001'
        self.run = '20261201_070809_000002'
        self.original = flow.song.OUTPUTS/self.song
        self.original.mkdir(parents=True)
        save(self.original/'info.json', dict(source='test.wav',duration=4,taskId='earlier'))
        noise = np.random.default_rng(1).normal(0,.03, SR*4)
        for name in ('instrumental','vocals','lead','backing'):
            sf.write(self.original/(name+'.wav'),noise,SR)
        for mocked in (patch.object(flow.rvc,'environment',return_value=({'engine':'nvidia'}, {}, [], [])),
                       patch.object(flow.rvc,'prepare',side_effect=lambda req,**kw:dict(model='test',request=req))):
            mocked.start()
            self.addCleanup(mocked.stop)
        self.request = dict(song=self.song,model='test',path=str(self.root))
        self.calls = []

    def task(self, **changes):
        return dict(flow.prepare(dict(self.request,**changes),0,self.run), id='job',attempt='first')

    def simulate(self, module, params):
        self.assertIs(module, flow.rvc)
        self.calls.append(params)
        folder = flow.rvc.OUTPUTS/self.run
        folder.mkdir(parents=True)
        (folder/'sample.wav').write_bytes(Path(params['source']).read_bytes())
        save(folder/'info.json', dict(taskId='job',songKey=self.song,id=self.run,stem='lead',name='test',
                                      source='lead.wav'))

    def run_job(self, task):
        session = flow.Session(task)
        session.execute = self.simulate
        return session.wait()

    def test_vocal_check_respects_transposition_and_delay(self):
        import cover_quality
        a = np.tile([-18.,220.,0.],(90,1))
        b = a.copy()
        b[:,1] *= 2
        self.assertFalse(cover_quality.diagnose(a,b,12,100))
        b[10:20] = [-80,0,0]
        b[30:40,1] = 330
        b[50:60,1] = 0
        b[70:75,2] = .1
        flags = cover_quality.diagnose(a,b,12,100)
        self.assertEqual([v['start'] for v in flags],[.6,1.6,2.6,3.6])

    def test_song_timbre_distinguishes_sustained_drift_from_isolated_variation(self):
        import cover_quality as cq
        vectors=np.tile([1.,0.],(16,1))
        windows=[dict(start=i*2,end=i*2+4) for i in range(16)]
        self.assertEqual(cq.consistency(windows,vectors)['regions'],[])
        self.assertEqual(cq.consistency(windows[:4],vectors[:4])['status'],'short')
        vectors[2]=[.8,.6]
        vectors[9:11]=[0.,1.]
        scan=cq.consistency(windows,vectors,np.array([1.,0.]))
        self.assertEqual(scan['regions'],[dict(start=18,end=24,reason='疑似音色漂移')])
        self.assertFalse(scan['windows'][2]['suspect'])
        self.assertEqual(scan['windows'][9]['target'],0)

    def test_window_boundaries_skip_silence_align_and_interrupt(self):
        import cover_quality as cq
        b=np.tile([-20.,240.,0.,0.],(800,1))
        b[120:320,1]=0
        def mono(path,start,seconds,rate):
            return np.ones(int(seconds*rate),dtype='float32')
        with patch.object(cq,'mono',side_effect=mono),patch.object(cq,'voice_vector',return_value=np.array([1.,0.])):
            scan=cq.scan_voice(None,b,100,lambda:None,None,None)
            times=[i['start'] for i in scan['windows']]
            self.assertIn(30.1,times)
            self.assertNotIn(8.1,times)
            self.assertEqual(times,sorted(set(times)))
            def stop():
                raise flow.rvc.MediaInterrupted()
            with self.assertRaises(flow.rvc.MediaInterrupted):
                cq.scan_voice(None,b,0,stop,None,None)

    def test_recheck_old_master_keeps_mix_and_does_not_require_voice_library(self):
        self.simulate(flow.rvc,dict(source=str(self.original/'lead.wav')))
        flow.RUNS.mkdir()
        path=flow.record(self.run)
        state=dict(song=self.song,take=self.run,finished=True,draft=dict(levels=dict(offset=30)))
        save(path,state)
        with patch('cover_quality.MODELS',self.root/'missing'):
            result=flow.recheck_vocals(self.run)
            self.assertEqual(result['stability']['status'],'missing')
            self.assertEqual(flow.load(path),dict(state,vocalCheck=result))
        save(path,dict(state,finished=False))
        with self.assertRaises(HTTPException):
            flow.recheck_vocals(self.run)

    def test_repair_regions_and_guard_against_false_jitter(self):
        from cover_repair import ranges,settings
        report=dict(flags=[dict(start=.05,end=.3,reason='异常静音'),
                           dict(start=3.7,end=4,reason='疑似削波')],
                    stability=dict(regions=[dict(start=.35,end=.5,reason='疑似音色漂移')]))
        spans=ranges(report,4,100)
        self.assertEqual(len(spans),2)
        self.assertEqual((spans[0]['start'],spans[0]['end']),(.1,.66))
        self.assertEqual(spans[-1]['end'],4)
        for bad in [dict(start=1,end=.9),dict(start=-3,end=0),dict(start=2),None]:
            with self.assertRaises(HTTPException):
                ranges(dict(flags=[bad]),4,0)
        p=dict(pitch=-4,indexRate=.95,protect=.33,correction=35)
        self.assertEqual(settings(p,'rvc','音色漂移')['indexRate'],1)
        self.assertEqual(settings(p,'rvc','音高偏移')['pitch'],-4)
        self.assertEqual(settings(p,'rvc','疑似电音感')['indexRate'],.83)
        self.assertEqual(p['indexRate'],.95)

    def test_auto_repair_keeps_original_and_rechecks_once(self):
        import cover_quality
        task=self.task(autoRepair=True)
        new=task['request']['repairId']
        self.assertIn('fix',task['request']['plan'])
        before=dict(count=2,flags=[dict(start=.5,end=.9,reason='疑似破音'),
                                   dict(start=2.2,end=2.6,reason='疑似破音')])
        renders=[]
        def convert(session,module,params,**options):
            if session.key==self.run:
                self.simulate(module,params)
                return
            renders.append(params)
            folder=options['preview_target']
            folder.mkdir()
            x,sr=sf.read(params['source'])
            sf.write(folder/'sample.wav',-x,sr)
        with patch.object(flow.Session,'execute',convert),patch.object(
                cover_quality,'inspect',side_effect=[before,dict(count=0,flags=[])]) as checks:
            result=flow.Session(task).wait()
        self.assertEqual(result['state'],'done',result)
        self.assertEqual(checks.call_count,2)
        self.assertEqual(len(renders),1)
        regions=load(flow.rvc.OUTPUTS/new/'info.json')['repair']['regions']
        self.assertEqual(len(regions),2)
        for region in regions:
            self.assertEqual(region['controls']['protect'],renders[0]['protect'])
            self.assertNotIn('source',region['controls'])
        self.assertEqual(flow.info(self.run)['repairRun'],new)
        self.assertEqual(flow.info(new)['repair']['take'],self.run)
        self.assertNotEqual(flow.output(self.run),flow.output(new))
        self.assertEqual(flow.info(self.run)['draft'],flow.info(new)['draft'])
        project=flow.cover_projects.catalog()['items'][self.song]
        self.assertEqual(project['take'],self.run)
        self.assertEqual(set(project['drafts']),{new,self.run})
        original=flow.rvc.OUTPUTS/self.run/'sample.wav'
        self.assertEqual(original.read_bytes(),Path(self.calls[0]['source']).read_bytes())
        a,b=(sf.read(f)[0] for f in (original,flow.rvc.OUTPUTS/new/'sample.wav'))
        self.assertEqual(len(a),len(b))
        self.assertGreater(abs(a-b).max(),.01)
        np.testing.assert_array_equal(a[SR*3:],b[SR*3:])
        self.assertEqual(flow.info(new)['vocalCheck']['count'],0)
        preview=flow.song_mix.compare(dict(song=self.song,take=self.run,other=new,repair=True,
                                            offset=0,start=.25,end=1.75))
        self.assertEqual(sf.info(io.BytesIO(preview.body)).frames,round(1.5*SR))

    def test_repair_skips_clean_track_and_quick_mode(self):
        import cover_quality
        self.assertNotIn('fix',self.task(mode='quick',autoRepair=True)['request']['plan'])
        self.assertNotIn('fix',self.task()['request']['plan'])
        task=self.task(autoRepair=True)
        with patch.object(cover_quality,'inspect',return_value=dict(count=0,flags=[])):
            result=self.run_job(task)
        self.assertEqual(result['state'],'done',result)
        self.assertNotIn('repairRun',flow.info(self.run))
        self.assertEqual(len(self.calls),1)

    def test_draft_and_relink(self):
        with patch.object(flow,'DRAFT',self.root/'draft.json'):
            entry = dict(key=self.song,existing=True,model='one',track=0)
            flow.write_draft(dict(step='voice',input=entry))
            self.assertEqual(flow.read_draft()['input'],entry)
            flow.write_draft({})
            self.assertEqual(flow.read_draft(),{})
        file = self.original/'info.json'
        with self.assertRaises(HTTPException):
            flow.cover_projects.relink(self.song,self.root/'other.wav',dict(duration=8,tracks=['a']))
        self.assertNotIn('sourcePath',load(file))
        flow.cover_projects.relink(self.song,self.root/'same.wav',dict(duration=4,tracks=['a']))
        self.assertEqual(load(file)['source'],'same.wav')

    def test_batch_uses_separate_ids_and_validates_before_queue(self):
        a,b = map(str,[self.original/'lead.wav',self.original/'backing.wav'])
        def probe(path):
            return dict(tracks=['a','b'])
        with patch.object(flow,'prepare',side_effect=lambda req,n,key:(req['track'],key)):
            keys = iter(['first','second'])
            jobs = flow.prepare_batch(dict(source=a,track=1,additional=[b]),probe,keys.__next__)
            self.assertEqual(jobs,[(1,'first'),(0,'second')])
            with self.assertRaises(HTTPException):
                flow.prepare_batch(dict(source=a,additional=[a]),probe,lambda:'key')

    def test_per_song_controls_and_new_model_defaults(self):
        a,b = map(str,[self.original/'lead.wav',self.original/'backing.wav'])
        req = dict(source=a,model='a',pitch=2,protect=.2,format='wav',additional=[b],
                   overrides={b:dict(model='b',pitch=-3,format='flac',path=str(self.root))})
        with patch.object(flow,'prepare',side_effect=lambda req,n,key:req):
            first,second=flow.prepare_batch(req,lambda p:dict(tracks=[0]),lambda:'id')
            self.assertEqual((first['pitch'],first['model'],first['format']),(2,'a','wav'))
            self.assertNotIn('protect',second)
            self.assertEqual((second['pitch'],second['model'],second['format']),(-3,'b','flac'))
            req['overrides'][b]['source']=a
            with self.assertRaises(HTTPException):
                flow.prepare_batch(req,lambda p:dict(tracks=[0]),lambda:'id')

    def test_batch_switch_engine_tracks_and_isolate_controls(self):
        a,b = map(str,[self.original/'lead.wav',self.original/'backing.wav'])
        change=dict(track=1,engine='seed',reference='ref',mode='quick',loudness=0,dry=True,
                    diffusion=8,guidance=.4,inherit=False,language='ja',pitch=3)
        req=dict(source=a,additional=[b],engine='rvc',model='v',protect=.2,indexRate=.5,rms=.1,
                 pitch=-1,mode='quality',loudness=-14,overrides={b:change})
        with patch.object(flow,'prepare',side_effect=lambda item,n,key:item):
            original,second=flow.prepare_batch(req,lambda p:dict(tracks=[0,1]),lambda:'id')
            self.assertEqual(second,dict(change,source=b))
            self.assertEqual(original['model'],'v')
            self.assertEqual(original['loudness'],-14)
            for field,value in [('model','a'),('protect',.1),('autoRepair',1),('inherit',None),('trial',{})]:
                with self.assertRaises(HTTPException):
                    flow.prepare_batch(dict(req,overrides={b:{**change,field:value}}),lambda p:dict(tracks=[0,1]),lambda:'id')

    def test_archive_independent_of_queue_and_skips_incomplete_runs(self):
        flow.RUNS.mkdir()
        save(flow.record(self.song),dict(finished=True, song=self.song, path=str(self.root/'final.wav')))
        save(flow.record(self.run),dict(finished=True, song=self.song, trial=dict(source=str(self.root/'demo.wav'),
                                                                           model=str(self.root/'test.pth'))))
        save(flow.record('20261201_070809_000003'),dict(finished=False))
        flow.record('20261201_070809_000004').write_text('{',encoding='utf8')
        save(flow.RUNS/'settings.json',dict(finished=True))
        rows = flow.archive()
        self.assertEqual([i['text'] for i in rows], ['demo.wav','final.wav'])
        self.assertEqual(rows[0]['model'],'test.pth')
        self.assertEqual(rows[1]['songKey'],self.song)
        self.assertNotIn(str(self.root),str(rows))

    def test_trial_reuses_partial_audio_and_isolated_from_project(self):
        save(flow.cover_env.SETTINGS, dict(alignment='whisper'))
        trial = dict(start=1.25,length=10)
        task = self.task(trial=trial,pitch=3,path=str(self.root/'absent'))
        self.assertEqual(task['request']['plan'],['stems','voice','compare'])
        runner = flow.Session(task)
        def simulate(module, params, preview_target):
            self.assertIs(module,flow.rvc)
            self.assertNotEqual(Path(params['source']), self.original/'lead.wav')
            self.assertEqual(params['pitch'],3)
            self.assertEqual(params['correction'],35)
            preview_target.mkdir()
            (preview_target/'sample.wav').write_bytes(Path(params['source']).read_bytes())
            runner.cancel()
        runner.execute = simulate
        self.assertEqual(runner.wait()['state'],'stopped')
        self.assertFalse(flow.info(self.run)['available'])
        self.assertEqual(self.run_job(task)['state'],'done')
        result = flow.info(self.run)
        self.assertTrue(result['available'])
        self.assertTrue(result['stats']['matched'])
        self.assertEqual(result['trial']['length'],2.75)
        self.assertEqual(result['trial']['pitch'],3)
        self.assertFalse(flow.rvc.OUTPUTS.exists())
        self.assertFalse(flow.cover_projects.INDEX.exists())
        self.assertFalse((flow.RUNS/('trial-'+self.run)).exists())
        samples,rate = sf.read(flow.listen(self.run).path)
        self.assertTrue(result['stats']['instrumental'])
        self.assertEqual(samples.shape,(round(2.75*rate),3))
        np.testing.assert_allclose(samples[:,0],samples[:,1],atol=1e-6)
        np.testing.assert_allclose(samples[:,1],samples[:,2],atol=1e-6)
        with self.assertRaises(HTTPException):
            flow.output(self.run)

    def test_invalid_trial_voices_are_rejected_before_conversion(self):
        for others in ('x', [None], [' '], ['test'], ['x','x'], ['a','b','c','d']):
            with self.subTest(others=others), self.assertRaises(HTTPException):
                self.task(trial=dict(start=0,length=2,others=others))
        self.assertFalse(flow.RUNS.exists())

    def test_four_trial_voices_resume_in_order_with_original_and_accompaniment(self):
        accompaniment = np.random.default_rng(8).normal(0,.02,SR*4)
        sf.write(self.original/'instrumental.wav',accompaniment,SR)
        def prepare(req, **kwargs):
            rate = 0 if req['model']=='b' else req['indexRate']
            return dict(model='voice '+req['model'],request=dict(req,indexRate=rate))

        scales = dict(test=.7, b=-.4, c=.8, d=-.5)
        def convert(module, params, preview_target):
            self.assertIs(module, flow.rvc)
            self.calls.append(params)
            if len(self.calls)==3:
                raise RuntimeError('interrupted')
            preview_target.mkdir()
            audio, rate = sf.read(params['source'])
            sf.write(preview_target/'sample.wav',audio*scales[params['model']],rate,subtype='PCM_24')

        with patch.object(flow.rvc,'prepare',side_effect=prepare):
            task = self.task(trial=dict(start=.5,length=2,others=['b','c','d']),pitch=2,indexRate=.45)
            for expected in ('error','done'):
                runner = flow.Session(task)
                runner.execute = convert
                result = runner.wait()
                self.assertEqual(result['state'],expected,result)
                if expected=='error':
                    self.assertIn('voice c',result['msg'])
                    self.assertFalse(flow.info(self.run)['available'])
        self.assertEqual([p['model'] for p in self.calls],['test','b','c','c','d'])
        self.assertEqual([p['indexRate'] for p in self.calls],[.45,0,.45,.45,.45])
        self.assertEqual({p['pitch'] for p in self.calls},{2})
        self.assertEqual(len({p['source'] for p in self.calls}),1)
        info = flow.info(self.run)
        self.assertEqual([v['model'] for v in info['trial']['variants']],list(scales))
        self.assertTrue(info['stats']['matched'])
        self.assertEqual(len(info['stats']['gains']),5)
        audio, rate = sf.read(flow.listen(self.run).path)
        self.assertEqual(audio.shape,(2*SR,6))
        self.assertEqual(rate,SR)
        original,_ = sf.read(self.original/'lead.wav',start=SR//2,frames=2*SR)
        for channel, sign in zip(audio.T,[1,-1,1,-1,1]):
            self.assertGreater(np.corrcoef(channel,original)[0,1]*sign,.99)
        np.testing.assert_allclose(audio[:,:5].std(axis=0),audio[:,4].std(),rtol=.025)
        bed,_ = sf.read(self.original/'instrumental.wav',start=SR//2,frames=2*SR)
        np.testing.assert_allclose(audio[:,5],bed*10**(info['stats']['gains'][-1]/20),atol=1e-6)
        self.assertFalse(flow.rvc.OUTPUTS.exists())
        self.assertFalse(flow.cover_projects.INDEX.exists())

    def test_seed_trial_uses_each_reference_with_same_settings(self):
        def prepare(req, **kwargs):
            return dict(model=req['reference'],request=req)

        def convert(module, params, preview_target):
            self.assertIs(module, flow.seed_vc)
            self.calls.append(params)
            preview_target.mkdir()
            (preview_target/'sample.wav').write_bytes(Path(params['source']).read_bytes())

        with patch.object(flow.seed_vc,'prepare',side_effect=prepare):
            task = self.task(engine='seed',reference='alpha',trial=dict(start=0,length=1,others=['beta']),
                             pitch=-2,guidance=.65,diffusion=12)
            runner = flow.Session(task)
            runner.execute = convert
            self.assertEqual(runner.wait()['state'],'done')
        self.assertEqual([p['reference'] for p in self.calls],['alpha','beta'])
        self.assertEqual({(p['pitch'],p['guidance'],p['diffusion']) for p in self.calls},{(-2,.65,12)})
        self.assertEqual(sf.info(flow.listen(self.run).path).channels,4)

    def test_trial_reserves_headroom_and_preserves_original_balance(self):
        source = np.full(SR,.85,dtype='<f4')
        wav,stats = flow.song_mix.compare_audio([source,-source],0,instrumental=source*.8)
        self.assertTrue(stats['instrumental'])
        self.assertEqual(len(stats['levels']),2)
        audio,_ = sf.read(io.BytesIO(wav))
        self.assertLess(np.max(np.abs(audio[:,:2])+np.abs(audio[:,2:])),.892)
        np.testing.assert_allclose(audio[:,2],audio[:,0]*.8,atol=1e-6)

    def test_silent_or_damaged_accompaniment_keeps_vocal_comparison(self):
        def simulate(module, params, preview_target):
            preview_target.mkdir()
            (preview_target/'sample.wav').write_bytes(Path(params['source']).read_bytes())
        bed = self.original/'instrumental.wav'
        for broken in (False, True):
            if broken:
                self.run = '20261201_070809_000099'
                bed.write_bytes(b'invalid wave')
            else:
                sf.write(bed,np.zeros(SR*4),SR)
            task = self.task(trial=dict(start=1,length=2))
            runner = flow.Session(task)
            runner.execute = simulate
            self.assertEqual(runner.wait()['state'],'done')
            info = flow.info(self.run)
            self.assertFalse(info['stats'].get('instrumental'))
            self.assertEqual(sf.info(flow.listen(self.run).path).channels,2)
            if broken:
                self.assertIn('伴奏读取失败',''.join(info['notes']))

    def test_silent_trial_does_not_drop_other_channels(self):
        source = np.random.default_rng(3).normal(0,.03,SR).astype('<f4')
        wav,stats = flow.song_mix.compare_audio([source,np.zeros_like(source),-source],0)
        self.assertFalse(stats['matched'])
        self.assertEqual(stats['gains'],[0,0,0])
        audio,_ = sf.read(io.BytesIO(wav))
        np.testing.assert_allclose(audio,np.column_stack([source,np.zeros_like(source),-source]),atol=1e-6)

    def test_trial_limits_and_end_of_audio(self):
        for start,length in [(-1,4),(0,0),(0,21),(False,4),(1,float('nan'))]:
            with self.assertRaises(HTTPException):
                self.task(trial=dict(start=start,length=length))
        res = self.run_job(self.task(trial=dict(start=3.5,length=1)))
        self.assertEqual(res['state'],'error')
        self.assertIn('起点',res['msg'])
        self.assertFalse(self.calls)

    def test_queued_trial_freezes_resolved_voice_defaults(self):
        initial = dict(pitch=4,protect=.45,indexRate=.8,rms=.35)
        with patch.object(flow.rvc,'prepare',return_value=dict(model='test',request=initial)):
            task = self.task(trial=dict(start=0,length=2))
        initial['pitch'] = 9
        saved = flow.Session(task).state['trial']
        self.assertEqual(saved['pitch'],4)
        self.assertEqual(saved['rms'],.35)
        self.assertEqual(task['request']['params']['indexRate'],.8)
        self.assertEqual(task['request']['params']['protect'],.45)

    def test_seed_uses_library_id_and_ignores_rvc_defaults(self):
        key = '20261201_070809_000123'
        settings = dict(flow.cover_env.settings(), engine='rvc', voice=key, paths={})
        state = dict(voices={key:'示例'},checks=[])
        with patch.object(flow.cover_env,'inspect',return_value=state), \
             patch.object(flow.cover_env,'settings',return_value=settings), \
             patch.object(flow.cover_env.tts,'directory',return_value=self.root), \
             patch.object(flow.seed_vc,'files',return_value={}):
            task = self.task(engine='seed',mode='quick',trial=dict(start=0,length=1),pitch=-2)
            self.assertEqual(task['label'],'Seed-VC 片段试唱')
            job = task['request']
            trial = flow.Session(task).state['trial']
            self.assertEqual(trial['engine'],'seed')
            self.assertEqual(trial['diffusion'],10)
            self.assertEqual(trial['reference'],key)
            self.assertEqual(trial['pitch'],-2)
            self.assertNotIn('model',job['params'])
            self.assertNotIn('correction',job['params'])
            self.assertEqual(self.task(engine='seed',mode='quality')['request']['params']['diffusion'],25)
            for invalid in [dict(reference='../outside'),dict(guidance=1.01),dict(diffusion=True),
                            dict(diffusion=51),dict(pitch=2.1)]:
                with self.assertRaises(HTTPException):
                    self.task(engine='seed',**invalid)
            state['checks'] = [dict(group='Seed-VC',ok=False,key='seedModel',title='歌声模型')]
            with self.assertRaises(HTTPException) as error:
                self.task(engine='seed')
            self.assertIn('歌声模型',error.exception.detail)
        with self.assertRaises(HTTPException):
            self.task(engine='other')

    def test_seed_full_and_trial_do_not_require_a_role_model(self):
        reference = '20261201_070809_000123'
        source = self.original/'lead.wav'
        def prepare(req,**kwargs):
            return dict(model='参考音色',request=dict(source=req['source'],pitch=1,reference=reference,
                        target=str(source),name='参考音色',guidance=.7,diffusion=12))
        def worker(session,script,request):
            req = load(request)
            self.assertEqual(script.name,'seed_worker.py')
            self.assertEqual(req['reference'],reference)
            Path(req['output']).write_bytes(Path(req['input']).read_bytes())
        with patch.object(flow.seed_vc,'prepare',side_effect=prepare), \
             patch.object(flow.seed_vc.Session,'worker',worker), \
             patch.object(flow.rvc,'prepare',side_effect=AssertionError('unexpected RVC conversion')):
            for trial in (dict(start=0,length=1.5),None):
                task = self.task(engine='seed',reference=reference,trial=trial)
                runner = flow.Session(task)
                result = runner.wait()
                self.assertEqual(result['state'],'done',result)
                if trial:
                    self.assertTrue(flow.info(self.run)['available'])
                    self.assertFalse(flow.rvc.OUTPUTS.exists())
                    self.run = '20261201_070809_000033'
            meta = load(flow.rvc.result_dir(self.run)/'info.json')
            self.assertEqual(meta['engine'],'seed')
            self.assertEqual(meta['reference'],reference)
            self.assertEqual(meta['songKey'],self.song)
            self.assertEqual(meta['rate'],44100)
            self.assertEqual(flow.info(self.run)['quality']['format'],'wav')

    def test_new_source_trial_limits_decode_and_skips_publication(self):
        split = dict(source='input.mkv',track=1)
        with patch.object(flow.song,'prepare',return_value=dict(request=split)):
            task = self.task(song='',source='input.mkv',trial=dict(start=10,length=2),mode='quick')
        runner = flow.Session(task)
        def simulate(module, params, preview_target, **options):
            preview_target.mkdir()
            if module == flow.song:
                np.testing.assert_allclose(options['preview_window'],(9.2,3.6))
                self.assertEqual(params['track'],1)
                (preview_target/'instrumental.wav').write_bytes((self.original/'instrumental.wav').read_bytes())
                target = 'vocals.wav'
            else:
                target = 'sample.wav'
            (preview_target/target).write_bytes((self.original/'vocals.wav').read_bytes())
        runner.execute = simulate
        self.assertEqual(runner.wait()['state'],'done')
        self.assertFalse((flow.song.OUTPUTS/self.run).exists())
        self.assertFalse(flow.rvc.OUTPUTS.exists())
        self.assertEqual(sf.info(flow.listen(self.run).path).frames,2*SR)
        preview,_ = sf.read(flow.listen(self.run).path)
        self.assertEqual(preview.shape,(2*SR,3))
        np.testing.assert_allclose(preview[:,1],preview[:,2],atol=1e-6)
        self.assertEqual(flow.info(self.run)['trial']['track'],1)

    def test_trial_cache_eviction_keeps_settings_and_exports(self):
        latest = flow.trial_file(self.run)
        latest.parent.mkdir(parents=True)
        latest.write_bytes(b'newest')
        exported = flow.RUNS/(self.run+'.wav')
        exported.write_bytes(b'export')
        for n in range(12):
            key = f'20261201_070809_0001{n:02d}'
            save(flow.record(key),dict(trial=dict(start=0,length=3),finished=True))
            flow.trial_file(key).write_bytes(b'preview')
        flow.trim_trials(latest)
        self.assertEqual(len(list(latest.parent.glob('*.wav'))),10)
        self.assertEqual(len(list(flow.RUNS.glob('*.json'))),12)
        self.assertEqual(exported.read_bytes(),b'export')
        self.assertTrue(latest.exists())

    def test_result_waveform_keeps_dynamics_and_opposite_channels(self):
        path = self.root/'result.wav'
        mono = np.repeat([0., .1, .4], 4 * SR)
        sf.write(path, np.column_stack([mono, -mono]), SR, subtype='PCM_24')
        flow.RUNS.mkdir()
        save(flow.record(self.run), dict(path=str(path), finished=True))
        values = flow.peaks(self.run)
        self.assertEqual(len(values), 600)
        self.assertEqual(values[0], 0)
        self.assertAlmostEqual(values[300], .1, places=3)
        self.assertAlmostEqual(values[-1], .4, places=3)
        path.unlink()
        with self.assertRaises(HTTPException):
            flow.peaks(self.run)

    def test_retry_after_voice_oom_preserves_stems(self):
        task = self.task()
        lead = self.original/'lead.wav'
        timestamp = lead.stat().st_mtime_ns
        session = flow.Session(task)
        with patch.object(session, 'execute', side_effect=ValueError('显存不足')):
            result = session.wait()
        self.assertEqual(result['state'], 'error')
        self.assertIn('RVC 换声 · 显存不足', result['msg'])
        self.assertEqual(flow.info(self.run)['done'], ['stems'])
        self.assertEqual(self.run_job(dict(task, attempt='retry'))['state'], 'done')
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(lead.stat().st_mtime_ns, timestamp)

    def test_loudness_preset_and_project_roundtrip(self):
        self.assertEqual(self.task(mode='quick')['request']['loudness'],0)
        self.assertEqual(self.task(mode='quality')['request']['loudness'],-14)
        self.assertEqual(self.task(mode='quality',loudness=0)['request']['loudness'],0)
        self.assertRaises(HTTPException,self.task,loudness=-6)
        task = self.task(mode='quality',loudness=-18)
        self.assertEqual(self.run_job(task)['state'],'done')
        project = flow.cover_projects.catalog()['items'][self.song]
        self.assertEqual(project['drafts'][self.run]['loudness'],-18)
        self.assertTrue(any('目标 -18 LUFS' in note for note in flow.info(self.run)['notes']))

    def test_retry_after_master_failure_reuses_export_and_voice(self):
        task = self.task()
        conflict = self.root/'test_test_翻唱.wav'
        conflict.write_bytes(b'old')
        with patch.object(flow.song_mix,'quality',side_effect=ValueError('meter')):
            self.assertEqual(self.run_job(task)['state'],'error')
        partial = flow.info(self.run)
        self.assertEqual(partial['done'],['stems','voice','align','mix'])
        self.assertFalse(flow.completed(task))
        self.assertEqual(conflict.read_bytes(),b'old')
        output = flow.output(self.run)
        self.assertEqual(output.name,'test_test_翻唱_2.wav')
        old = output.stat().st_mtime_ns
        result = self.run_job(dict(task,attempt='retry'))
        self.assertEqual(result['state'],'done',result)
        self.assertTrue(flow.completed(task))
        self.assertEqual(flow.output(self.run).stat().st_mtime_ns,old)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.calls[0]['correction'],35)
        self.assertIn('quality',flow.info(self.run))
        project = flow.cover_projects.catalog()['items'][self.song]
        self.assertEqual(project['take'],self.run)
        self.assertFalse(project['drafts'][self.run]['muted']['backing'])

    def test_cancel_and_resume_keeps_existing_lyrics_and_edits(self):
        save(flow.cover_env.SETTINGS, dict(alignment='whisper'))
        save(self.original/'lyrics.json',dict(revision='manual',lines=['test']))
        task = self.task(format='mp3')
        self.assertNotIn('lyrics',task['request']['plan'])
        runner = flow.Session(task)
        def cancel_after_voice(module, request):
            self.simulate(module,request)
            runner.cancel()
        runner.execute = cancel_after_voice
        self.assertEqual(runner.wait()['state'],'stopped')
        self.assertEqual(flow.info(self.run)['done'],['stems','voice'])
        flow.cover_projects.update(self.song,dict(revision='',name='manual'))
        before = flow.cover_projects.INDEX.read_bytes()
        self.assertEqual(self.run_job(task)['state'],'done')
        self.assertEqual(flow.cover_projects.INDEX.read_bytes(),before)
        self.assertEqual(load(self.original/'lyrics.json')['revision'],'manual')
        self.assertEqual(len(self.calls),1)
        self.assertEqual(flow.info(self.run)['quality']['format'],'mp3')
        self.assertTrue(any('工程' in note for note in flow.info(self.run)['notes']))

    def test_presets_validation_and_custom_settings(self):
        task = self.task(mode='quick')
        self.assertNotIn('master',task['request']['plan'])
        self.assertNotIn('correction',task['request']['params'])
        self.assertTrue(task['request']['params']['source'].endswith('lead.wav'))
        save(flow.cover_env.SETTINGS,dict(alignment='whisper',custom=dict(timing=False,master=False)))
        with patch.object(flow.training_asr,'environment',return_value={}):
            task = self.task(mode='custom')
        self.assertFalse(task['request']['steps']['timing'])
        self.assertIn('lyrics',task['request']['plan'])
        for invalid in [dict(path='elsewhere'),dict(mode='invalid'),dict(format='abc'),dict(song='../')]:
            with self.assertRaises(HTTPException):
                self.task(**invalid)
        with self.assertRaises(HTTPException):
            flow.output('../')

    def test_quick_mode_preserves_selected_take(self):
        other = '20261201_070809_000003'
        folder = flow.rvc.OUTPUTS/other
        folder.mkdir(parents=True)
        save(folder/'info.json',dict(songKey=self.song,stem='lead'))
        (folder/'sample.wav').write_bytes(b'old')
        flow.cover_projects.update(self.song,dict(revision='',name='old',take=other))
        result = self.run_job(self.task(mode='quick'))
        self.assertEqual(result['state'],'done',result)
        row = flow.cover_projects.catalog()['items'][self.song]
        self.assertEqual(row['take'],other)
        self.assertIn(self.run,row['drafts'])
        self.assertNotIn('quality',flow.info(self.run))
