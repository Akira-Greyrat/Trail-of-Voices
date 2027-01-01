import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import numpy as np
from fastapi import HTTPException
from common import save
from desktop_tasks import generation_specs
from generation_quality import analyze
import training_lora
import tts
import voice_packages as packages


def audio(path, values):
    with wave.open(str(path), 'wb') as out:
        out.setparams((1, 2, 16000, 0, 'NONE', ''))
        out.writeframes(np.asarray(values, dtype='<i2').tobytes())
    return path


class GenerationDefaults(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.key = '20260101_000000_000001'
        self.folder = Path(tmp.name)/self.key
        self.folder.mkdir()
        self.voice = dict(id=self.key, name='A', kind='lora', base='v5-small')
        save(self.folder/'info.json', self.voice)
        root = patch.object(tts, 'VOICES', self.folder.parent)
        root.start()
        self.addCleanup(root.stop)
        self.state = dict(version='v5', model='v5', ready=True, paths={'v5':'ok'})
        self.request = dict(voice=self.key, text='今日は。')

    def queued(self, **options):
        with patch.object(tts.engine, 'inspect', return_value=self.state):
            spec, = generation_specs(dict(self.request, **options), comparison=lambda text: text)
        return tts.prepare_job(spec['request'], self.state)

    def test_reference_priority_and_other_callers(self):
        sample = audio(self.folder/'sample.wav', [200]*16000)
        manual = audio(self.folder/'other.wav', [500]*16000)
        job = self.queued()
        self.assertEqual(job['args']['lora_adapter'], str(self.folder/'adapter'))
        self.assertEqual(job['args']['ref_wav'], str(sample))
        self.assertEqual(job['record']['defaultSample'], 0)
        self.assertFalse(job['record']['references'])
        self.assertNotIn('ref_wav', self.queued(autoReference=False)['args'])
        job = self.queued(references=[str(manual)])
        self.assertNotIn('ref_wav', job['args'])
        self.assertEqual(job['record']['references'], [str(manual)])
        self.assertIn('lora_adapter', job['args'])
        self.assertNotIn('ref_wav', tts.prepare_job(self.request, self.state)['args'])

    def test_fallback_sample_or_lora_alone(self):
        (self.folder/'sample.wav').write_bytes(b'x'*100)
        self.assertNotIn('ref_wav', self.queued()['args'])
        save(self.folder/'info.json', dict(self.voice, extraSamples=[{}]))
        sample = audio(self.folder/'sample-1.wav', [200]*16000)
        self.assertEqual(self.queued()['args']['ref_wav'], str(sample))

    def test_embedding_validation_and_exclusive_source(self):
        save(self.folder/'info.json', dict(self.voice, kind='embedding'))
        path = self.folder/packages.EMBEDDING
        header = json.dumps({'speaker_embedding': dict(shape=[1,768], dtype='F32',
                                                      data_offsets=[0,3072])}).encode()
        path.write_bytes(len(header).to_bytes(8,'little') + header + np.ones(768, '<f4').tobytes())
        packages.validate_embedding(path)
        args = self.queued()['args']
        self.assertEqual(args['ref_embed'], str(path))
        self.assertTrue({'ref_wav', 'lora_adapter'}.isdisjoint(args))
        with self.assertRaises(HTTPException):
            self.queued(references=[str(path)])
        path.write_bytes(path.read_bytes()[:-1])
        with self.assertRaises(HTTPException):
            packages.validate_embedding(path)

    def test_training_methods(self):
        params = dict(steps=500, interval=100, accumulation=4, seed=42)
        old = dict(params, rate=.0001, rank=16)
        self.assertEqual(training_lora.parameters(old), old)
        si = dict(params, rate=.01, method='embedding')
        self.assertEqual(training_lora.parameters(si), si)
        with self.assertRaises(HTTPException):
            training_lora.parameters(dict(old, rate=.01))

    def test_signal_checks(self):
        path = self.folder/'test.wav'
        quiet = np.zeros(32000)
        tone = np.sin(np.arange(16000)*2*np.pi*220/16000)*9000
        self.assertIn('未检测到有效声音', analyze(audio(path, quiet))['issues'])
        result = analyze(audio(path, np.r_[tone, quiet, tone, quiet]))
        self.assertAlmostEqual(result['pitch'], 220, delta=5)
        self.assertIn('句中停顿较长', result['issues'])
        self.assertIn('结尾静音较长', result['issues'])
        self.assertIn('疑似削波', analyze(audio(path, [32767]*16000))['issues'])
