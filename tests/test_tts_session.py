"""Run on Windows with runtime/python/python.exe -B tests/test_tts_session.py.
Exercise the real pipes and FFprobe using a small CPU fixture in place of Irodori.
"""
from pathlib import Path
import os
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import tts

FAKE_ENGINE = """
import os, time, wave
from types import SimpleNamespace as Record
RuntimeKey = SamplingRequest = Record
class InferenceRuntime:
    @classmethod
    def from_key(cls, key):
        return cls()
    def synthesize(self, request, log_fn, step_callback):
        print('fixture log', end='')
        step_callback(1, 2)
        if request.text=='crash':
            os._exit(9)
        if request.text=='error':
            raise ValueError('failed sample')
        if request.text=='wait':
            time.sleep(30)
        step_callback(2, 2)
        return Record(audio=bytes(16000), sample_rate=16000, used_seed=request.seed,
                      stage_timings=[], total_to_decode=.1)
def save_wav(path, audio, rate):
    with wave.open(path,'wb') as f:
        f.setparams((1,2,rate,0,'NONE','NONE'))
        f.writeframes(audio)
"""


class ResidentTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        package = root/'irodori_tts'
        package.mkdir()
        (package/'__init__.py').touch()
        (package/'inference_runtime.py').write_text(FAKE_ENGINE, encoding='utf8')
        paths = {'torch':root}
        for key in ('v5','v5-int8','codec'):
            paths[key] = root/key
            paths[key].touch()
        state = dict(root=root, script=root/'infer.py', python=sys.executable,
                     version='v5', model='v5', paths=paths, ready=True)
        for p in (patch.object(tts.engine,'inspect',return_value=state),
                  patch.object(tts,'OUTPUTS',root/'result'),
                  patch.object(tts,'VOICES',root/'voices'),
                  patch.object(tts,'PROFILES',root/'profiles.json'),
                  patch.object(tts,'recent',tts.deque(maxlen=32)),
                  patch.object(tts,'last_done',None),
                  patch.object(tts,'task',{'state':'idle'})):
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(tts.shutdown)

    def test_linked_v4_models(self):
        from desktop_tasks import preload_spec
        from fastapi import HTTPException
        primary = tts.engine.inspect()
        root = primary['root']
        # A second runtime has its own torch, codec, and interpreter.
        other = root/'Irodori-TTS-Desktop-2'/'Irodori-TTS-Desktop'
        for f in ['runtime/python/python.exe', 'app/infer.py',
                  'resources/pytorch/torch/_C.cp310-win_amd64.pyd',
                  'resources/pytorch/torch/lib/torch_cpu.dll',
                  'resources/pytorch/torch/lib/torch_cuda.dll',
                  'resources/pytorch/torchaudio/__init__.py']:
            (other/f).parent.mkdir(exist_ok=True,parents=True)
            (other/f).touch()
        def local(key, folders):
            return None if key=='v4-large' else other/'resources'/key
        with patch.object(tts.engine, 'resolve_model',side_effect=local), patch.object(tts.env,'prefs',return_value={}):
            # Only installs beside the chosen runtime are auto-linked.
            primary['root'] = root/'Irodori TTS Desktop'
            info = tts.info()
            self.assertEqual(set(info['linkedModels']),{'v4.1','v4.1-int8','v4-large-int8'})
            self.assertEqual(info['model'],'v5')
            self.assertNotIn('v4-large-int8', primary['paths'])
            self.assertEqual(preload_spec('v4-large-int8')['model'],'v4-large-int8')
            with self.assertRaises(HTTPException):
                preload_spec('v4-large')
            key = tts.uid()
            voice = tts.VOICES/key
            voice.mkdir(parents=True)
            for base, model in [('v4.1-small','v4.1'), ('v4.1-small','v4.1-int8'), ('v4-large','v4-large-int8')]:
                tts.save(voice/'info.json',dict(kind='lora',base=base,name='test'))
                job = tts.prepare_job(dict(text='テスト',style='明るく',voice=key,model=model), primary)
                self.assertEqual(job['engine']['root'],other)
                self.assertEqual(job['engine']['paths']['codec'],other/'resources/codec')
                self.assertEqual(job['args']['caption'],'明るく')
                self.assertIn('lora_adapter',job['args'])
                self.assertNotIn('cfg_scale_tag',job['args'])
                self.assertTrue(job['args']['no_ref'])
                with self.assertRaises(HTTPException):
                    tts.prepare_job(dict(text='x',voice=key,model='v5'),primary)
            with self.assertRaises(HTTPException):
                tts.prepare_job(dict(text='x',voice=key,model='v4.1'),primary)
            self.assertEqual(tts.prepare_job(dict(text='x'),primary)['engine']['version'],'v5')

    def test_large_layout_and_profile(self):
        engine = tts.engine
        self.assertEqual(engine.repository('v4-large'), 'Irodori-TTS-v4-Large')
        self.assertEqual(engine.repository('v4-large-int8'), 'Irodori-TTS-v4-Large-Quantized')
        self.assertEqual(engine.files('v4-large')[0][0], 'model.safetensors')
        self.assertEqual(engine.files('v4-large-int8')[0][0], 'int8-weight-only/model.safetensors')
        self.assertEqual(engine.files('v4-large')[1:],engine.files('v4-large-int8')[1:])
        tts.save_profile(dict(version='v4.1',model='v4-large-int8',style='清晰'))
        self.assertEqual(tts.load(tts.PROFILES)['v4.1']['base']['model'],'v4-large-int8')

    def wait_for(self, condition):
        end = time.monotonic()+10
        while not condition():
            self.assertLess(time.monotonic(),end,tts.progress())
            time.sleep(.02)

    def synth(self, text='台詞\n二行目', expected='done', **opts):
        job = tts.generate(dict(text=text,**opts))
        self.wait_for(lambda: not tts.running())
        state = tts.progress()
        self.assertEqual(state['state'],expected,state)
        if expected=='done':
            return tts.load(tts.OUTPUTS/job['id']/'info.json')
        self.assertFalse((tts.OUTPUTS/job['id']/'info.json').exists())

    def test_reuse_switch_and_release(self):
        self.assertFalse(self.synth()['reused'])
        first = tts.session.proc
        self.assertTrue(self.synth('次の台詞',steps=20)['reused'])
        self.assertIs(tts.session.proc,first)
        self.assertFalse(self.synth(model='v5-int8')['reused'])
        self.assertIsNotNone(first.poll())
        second = tts.session.proc
        tts.unload()
        self.assertIsNone(tts.progress()['resident'])
        self.assertIsNotNone(second.poll())

    def test_failure_and_restart(self):
        for text in ('crash','error'):
            self.synth(text,expected='error')
            self.assertIsNone(tts.session)
            self.assertFalse(self.synth()['reused'])
        tts.session.proc.kill()
        tts.session.proc.wait()
        self.assertFalse(self.synth()['reused'])

    def test_cancel_busy_and_idle(self):
        tts.generate(dict(text='wait'))
        self.wait_for(lambda: tts.progress().get('percent')==50)
        with self.assertRaises(tts.HTTPException):
            tts.unload()
        queued = tts.generate(dict(text='busy'))
        self.assertEqual(queued['waiting'],1)
        tts.stop({'id':queued['accepted'][0]})
        self.assertTrue(tts.running())
        tts.stop()
        self.wait_for(lambda: not tts.running())
        self.assertEqual(tts.task['state'],'stopped')
        with patch.object(tts,'IDLE_SECONDS',.3):
            self.synth()
            self.wait_for(lambda: tts.session is None)

    def test_batch_cancel_and_continue(self):
        job = tts.generate(dict(lines=['wait','skip','wait','success'],style='first'))
        first,skip,second,third = job['accepted']
        self.wait_for(lambda: tts.progress().get('percent')==50)
        fourth = tts.generate(dict(text='append',steps=24,style='next'))['accepted'][0]
        self.assertEqual([j['id'] for j in tts.progress(True)['pending']],[skip,second,third,fourth])
        tts.stop(dict(id=skip))
        tts.stop(dict(id=first))
        self.wait_for(lambda: tts.task.get('id')==second)
        tts.stop(dict(id=first))
        self.assertFalse(tts.task.get('cancelling'))
        tts.stop(dict(id=second))
        self.wait_for(lambda: not tts.running())
        self.assertEqual(tts.progress()['lastDone'],fourth)
        self.assertEqual(tts.load(tts.OUTPUTS/third/'info.json')['style'],'first')
        last = tts.load(tts.OUTPUTS/fourth/'info.json')
        self.assertEqual((last['steps'],last['style'],last['reused']),(24,'next',True))
        self.assertFalse((tts.OUTPUTS/skip).exists())

    def test_batch_validation_failure_and_cancel_all(self):
        with self.assertRaises(tts.HTTPException):
            tts.generate(dict(lines=['ok',' ']))
        self.assertFalse(tts.running())
        ids = tts.generate(dict(lines=['error','ok','wait','skip']))['accepted']
        self.wait_for(lambda: tts.task.get('id')==ids[2])
        self.assertEqual([j['state'] for j in tts.recent],['done','error'])
        tts.stop(dict(all=True))
        self.wait_for(lambda: not tts.running())
        self.assertFalse(tts.pending)
        self.assertFalse((tts.OUTPUTS/ids[3]).exists())

    def test_profile_isolation_and_archive(self):
        voices = [tts.uid(),tts.uid()]
        for i,key in enumerate(voices):
            (tts.VOICES/key).mkdir(parents=True)
            tts.save(tts.VOICES/key/'info.json',dict(kind='audio',name='A'))
            tts.save_profile(dict(voice=key,version='v5',style=str(i),text='private',steps=12+i))
        profiles = tts.load(tts.PROFILES)['v5']
        self.assertEqual(profiles['selected'],voices[1])
        self.assertEqual(profiles[voices[0]]['steps'],12)
        self.assertNotIn('text',profiles[voices[0]])
        tts.generate(dict(text='wait'))
        tts.generate(dict(voice=voices[0],text='test'))
        with self.assertRaises(tts.HTTPException):
            tts.voice_action(voices[0],'archive',{})

    def test_reference_reuse_and_cleanup(self):
        base = self.synth()
        source = tts.OUTPUTS/base['id']/'sample.wav'
        with patch.object(tts,'convert_references',wraps=tts.convert_references) as convert:
            self.synth(references=[str(source)])
            cached = Path(tts.session.references_cache[(str(source),)][1][0])
            self.synth(references=[str(source)])
            self.assertEqual(convert.call_count,1)
            other = source.with_name('other.wav')
            other.write_bytes(source.read_bytes())
            self.synth(references=[str(other)])
            self.synth(references=[str(source)])
            self.assertEqual(convert.call_count,2)
            self.assertTrue(cached.exists())
            os.utime(source,(1000000000,1000000000))
            self.synth(references=[str(source)])
            self.assertEqual(convert.call_count,3)
            self.assertFalse(cached.exists())
            latest = Path(tts.session.references_cache[(str(source),)][1][0])
            tts.shutdown()
            self.assertFalse(latest.exists())


if __name__=='__main__':
    unittest.main()