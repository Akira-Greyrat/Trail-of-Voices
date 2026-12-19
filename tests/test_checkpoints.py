"""Exercise interrupted projects without loading separation or Whisper weights."""
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import importlib.util
import sys
import os
import tempfile
import unittest
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import numpy as np
from common import load, save
from checkpoints import Checkpoints, hint


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.job = Path(folder.name)
        self.source = self.job/'source.wav'
        with wave.open(str(self.source), 'wb') as fp:
            fp.setparams((1, 2, 16000, 0, 'NONE', ''))
            fp.writeframes(np.full(32000, 2000, dtype='<i2').tobytes())
        self.cfg = dict(source=str(self.source), start=0, length=0, clean=True, track=0,
                        name='片段', mode='roles', asr=True, japanese=False)
        save(self.job/'request.json', self.cfg)

    def checkpoint(self, action='process', key='task1'):
        return Checkpoints(self.job, self.cfg, action, key)

    def worker(self):
        spec = importlib.util.spec_from_file_location('project_worker', ROOT/'backend/worker.py')
        w = importlib.util.module_from_spec(spec)
        with patch.object(sys, 'argv', ['worker.py', str(self.job), 'process']):
            spec.loader.exec_module(w)
        w.checkpoint = self.checkpoint()
        return w

    def test_recover_ffmpeg_and_extraction(self):
        with patch.dict(os.environ, VOICE_ATTEMPT='first'):
            w = self.worker()
            w.extract()
            self.assertIn('人声提取', hint(self.job, 'task1'))
            self.assertFalse(hint(self.job, 'another'))
            # A rename should keep the original audio.
            self.cfg['name'] = '新名称'
            w = self.worker()
            with patch.object(w, 'decode_track', side_effect=AssertionError('decoded twice')), \
                 patch.object(w, 'wav', side_effect=AssertionError('extracted twice')):
                w.extract()
            (self.job/'vox.wav').unlink()
            w = self.worker()
            with patch.object(w, 'decode_track', side_effect=AssertionError('decoded twice')):
                w.extract()
            self.assertTrue((self.job/'vox.wav').exists())
            self.assertFalse(self.checkpoint(key='other').has('decode', ['mix.wav']))
            self.source.write_bytes(b'changed')
            self.assertFalse(self.checkpoint().has('decode', ['mix.wav']))

    def test_bad_checkpoint_and_invalidated_dependencies(self):
        (self.job/'resume.json').write_bytes(b'{')
        cp = self.checkpoint()
        self.assertFalse(cp.has('decode', ['mix.wav']))
        cp.commit('decode', ['source.wav'])
        cp.save_comparison([{'text':'original'}])
        cp = self.checkpoint()
        self.assertTrue(cp.compared())
        self.assertFalse(cp.has('decode', ['missing.wav']))
        self.assertIsNone(cp.compared())
        cp.clear()
        self.assertFalse((self.job/'resume.json').exists())
        self.assertFalse((self.job/'resume-rows.json').exists())

    def test_fill_keeps_manual_edits(self):
        save(self.job/'rows.json', [{'text':''}])
        cp = self.checkpoint('fill')
        cp.save_batch([{'asr':['first', -.1, 0.0]}], 1)
        self.assertEqual(self.checkpoint('fill').restore_batch([{}]), 1)
        save(self.job/'rows.json', [{'text':'人工修订'}])
        targets = [{'text':'人工修订'}]
        self.assertEqual(self.checkpoint('fill').restore_batch(targets), 0)
        self.assertEqual(targets[0]['text'], '人工修订')

    def test_whisper_resumes_after_completed_batch(self):
        from contextlib import nullcontext
        w = self.worker()
        w.ASR = self.source
        w.device = lambda: 'cpu'
        w.cfg['batch'] = 2
        w.progress = lambda *args: None
        results = ['a','b','c']
        def decode(mel, opts):
            if not results:
                raise AssertionError('too many inputs')
            if len(results)==1 and interrupt:
                raise RuntimeError('interrupted')
            return [SimpleNamespace(text=results.pop(0), avg_logprob=-.1, no_speech_prob=.1)
                    for _ in mel]
        whisper = SimpleNamespace(_MODELS={'small':'url/'+w.hashlib.sha256(self.source.read_bytes()).hexdigest()+'/small.pt'},
                                  load_model=lambda *a,**kw:SimpleNamespace(decode=decode),
                                  DecodingOptions=lambda **kw:kw, pad_or_trim=lambda x:x,
                                  log_mel_spectrogram=lambda x:x)
        torch = SimpleNamespace(inference_mode=nullcontext, from_numpy=lambda x:SimpleNamespace(to=lambda _:x),
                                cuda=SimpleNamespace(OutOfMemoryError=MemoryError))
        def rows():
            return [dict(id=i, start=0, end=1, text='', decision='review', overlap=False,
                         edges=[-50,-50], speech=1) for i in range(3)]
        x = np.zeros(16000)
        with patch.dict(sys.modules, torch=torch, whisper=whisper):
            interrupt = True
            with self.assertRaisesRegex(RuntimeError, 'interrupted'):
                w.transcribe(rows(),x)
            self.assertIn('2 / 3', hint(self.job,'task1'))
            w.checkpoint = self.checkpoint()
            interrupt = False
            restored = rows()
            self.assertEqual(w.transcribe(restored,x), 3)
            self.assertEqual([r['text'] for r in restored], ['a','b','c'])
            w.checkpoint = self.checkpoint()
            self.assertEqual(w.transcribe(rows(),x), 3)
            self.assertFalse(results)


if __name__ == '__main__':
    unittest.main()
