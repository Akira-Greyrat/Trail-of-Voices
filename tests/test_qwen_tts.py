"""No GPU or downloaded engine is needed for request and profile regression tests."""
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
from common import load, save
import desktop_tasks
import tts
import qwen_tts as qwen


class MultilingualTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.voice = '20260101_101010_000001'
        source = self.root/self.voice
        source.mkdir()
        save(source/'info.json', dict(name='Test', kind='lora', base='v5-small', extraSamples=[{}]))
        self.wav = source/'sample-1.wav'
        with wave.open(str(self.wav), 'wb') as f:
            f.setparams((1, 2, 24000, 0, 'NONE', ''))
            f.writeframes(bytes(48000))
        for mock in (patch.object(tts, 'VOICES', self.root), patch.object(tts,'PROFILES', self.root/'profiles.json'),
                     patch.object(qwen, 'CONFIG', self.root/'config.json')):
            mock.start()
            self.addCleanup(mock.stop)
        self.req = dict(model=qwen.MODEL, language='english', voice=self.voice, text='Hello', seed=72)
        self.ready = dict(binary='audiocpp_server.exe', model='base.gguf', ready=True, device='cpu')

    def test_batch_uses_recording_only_and_preserves_seeds(self):
        with (patch.object(qwen, 'info', return_value=self.ready),
              patch.object(tts.engine, 'inspect', side_effect=AssertionError),
              patch.object(desktop_tasks.pronunciation, 'snapshot', side_effect=AssertionError)):
            rows = desktop_tasks.generation_specs(dict(self.req, lines=['Hello', 'Good morning']))
            self.assertEqual(len(rows), 2)
            for row in rows:
                record = row['request']
                self.assertEqual(record['defaultSample'], 1)
                self.assertEqual(record['language'], 'english')
                self.assertNotIn('spokenText', record)
                job = tts.prepare_job(record, {})
                self.assertEqual(job['args']['reference'], str(self.wav))
                self.assertNotIn('lora_adapter', job['args'])
                self.assertEqual(job['args']['seed'], 72)

    def test_profiles_do_not_change_irodori_group(self):
        tts.save_profile(dict(version='v5', model='v5', seed=55))
        before = load(tts.PROFILES)
        self.assertEqual(list(before), ['v5'])
        tts.save_profile(dict(self.req, version=qwen.MODEL, temperature=.7))
        data = load(tts.PROFILES)
        self.assertEqual(data['v5'], before['v5'])
        self.assertTrue(data[qwen.MODEL]['active'])
        self.assertEqual(data[qwen.MODEL][self.voice]['temperature'], .7)
        tts.save_profile(dict(version='v5', model='v5', seed=28))
        self.assertFalse(load(tts.PROFILES)[qwen.MODEL]['active'])

    def test_requires_one_reference_and_supported_parameters(self):
        with patch.object(qwen, 'info', return_value=self.ready):
            for change in [dict(voice=''), dict(references=[str(self.wav)]), dict(language='unknown'),
                           dict(seed=1.5), dict(temperature=0), dict(text='x'*501), dict(defaultSample=9)]:
                with self.subTest(change=change), self.assertRaises(HTTPException):
                    tts.prepare_job({**self.req, **change}, {})
            job = tts.prepare_job(dict(self.req, voice='', references=[str(self.wav)], refText='Original'), {})
            self.assertEqual(job['args']['refText'], 'Original')

    def test_catalog_isolates_models_and_preserves_legacy_file(self):
        exe = self.root/'audiocpp_server.exe'
        exe.touch()
        (self.root/'ggml-vulkan.dll').touch()
        small = self.root/'user-named.gguf'
        large = self.root/'second.gguf'
        small.touch()
        large.touch()
        save(qwen.CONFIG, dict(binary=str(exe), device='cuda', model=str(small)))
        with patch.object(qwen, 'identify', side_effect={small:qwen.SMALL, large:qwen.LARGE}.get):
            with self.assertRaises(HTTPException):
                qwen.configure('model', str(large), qwen.INDEX)
            cfg = qwen.configure('model', str(large), qwen.LARGE)
            self.assertEqual(cfg['device'], 'vulkan')
            self.assertEqual(cfg['fallbackFrom'], 'cuda')
            self.assertEqual(load(qwen.CONFIG)['device'], 'cuda')
            self.assertEqual(cfg['models'][qwen.SMALL]['path'], str(small))
            self.assertEqual(cfg['models'][qwen.LARGE]['path'], str(large))
            self.assertEqual(tts.prepare_job(self.req, {})['record']['model'], qwen.SMALL)
            req = dict(self.req, model=qwen.LARGE)
            job = tts.prepare_job(req, {})
            self.assertEqual(job['engine']['paths'], {qwen.LARGE:large})
            with self.assertRaises(HTTPException):
                tts.prepare_job(dict(req, checkpoint='missing.gguf'), {})

    def test_model_specific_parameters(self):
        def opts(model, **params):
            req = dict(text='Hello', **qwen.parameters(dict(model=model, **params)))
            return qwen.speech_payload(model, req, 'sample')['options']

        self.assertEqual(opts(qwen.COSY)['template_name'], 'cross_lingual')
        self.assertEqual(opts(qwen.COSY, refText='Hello')['template_name'], 'zero_shot')
        self.assertEqual(opts(qwen.COSY, style='轻声')['instruct'], '轻声')
        index = opts(qwen.INDEX, style='高兴', language='spanish')
        self.assertEqual(index['language'], 'es')
        self.assertEqual(index['emotion_text'], '高兴')
        self.assertTrue(index['use_emotion_text'])
        self.assertTrue(opts(qwen.LARGE)['x_vector_only_mode'])
        for model, params in [(qwen.SMALL, dict(style='soft')), (qwen.INDEX, dict(refText='Hi')),
                              (qwen.INDEX, dict(language='french')), (qwen.COSY, dict(temperature=.7)),
                              (qwen.COSY, dict(refText='Hello', style='slow'))]:
            with self.subTest(model=model, params=params), self.assertRaises(HTTPException):
                opts(model, **params)

    def test_profiles_per_variant(self):
        tts.save_profile(dict(self.req, version=qwen.INDEX, model=qwen.INDEX, style='生气'))
        tts.save_profile(dict(version=qwen.COSY, model=qwen.COSY, voice=self.voice, style='温柔'))
        data = load(tts.PROFILES)
        self.assertFalse(data[qwen.INDEX]['active'])
        self.assertTrue(data[qwen.COSY]['active'])
        self.assertEqual(data[qwen.INDEX][self.voice]['style'], '生气')
        self.assertEqual(data[qwen.COSY][self.voice]['style'], '温柔')

    def test_runtime_package_links(self):
        for package in ('cuda13.3', 'cuda12.4', 'vulkan', 'cpu-portable'):
            for part in ('bin', 'cudart') if package.startswith('cuda') else ('bin',):
                self.assertEqual(qwen.runtime_url(package, part),
                    f'https://github.com/0xShug0/audio.cpp/releases/download/v0.9.3/audio-v0.9.3-{part}-windows-x64-{package}.zip')
        for package, part in [('vulkan','cudart'),('cuda13.3','lib'),('https://example.org','bin')]:
            with self.assertRaises(HTTPException):
                qwen.runtime_url(package, part)

    def test_invalid_import_does_not_replace_config(self):
        save(qwen.CONFIG, dict(device='cpu'))
        for item, value in [('model', str(self.wav)), ('binary', str(self.wav)), ('device','invalid')]:
            with self.assertRaises(HTTPException):
                qwen.configure(item, value)
        self.assertEqual(load(qwen.CONFIG), {'device':'cpu'})


if __name__ == '__main__':
    unittest.main()
