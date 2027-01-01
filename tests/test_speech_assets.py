"""Local component links should work without a GPU, downloaded weights or network."""
import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import tts_env as engine
import training_env


class SpeechAssets(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        manifests = {}
        for key in ('v5', 'v5-int8', 'v4.1', 'codec'):
            manifest = []
            for name, _, _ in engine.files(key):
                data = (key + '/' + name).encode()
                file = self.root/key/name
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_bytes(data)
                manifest.append((name, len(data), hashlib.sha256(data).hexdigest()))
            manifests[key] = manifest
        original = engine.files
        for mock in (patch.object(engine, 'ROOT', self.root),
                     patch.object(engine.env, 'CONFIG', self.root/'preferences.json'),
                     patch.object(engine, 'files', side_effect=lambda key: manifests.get(key, original(key)))):
            mock.start()
            self.addCleanup(mock.stop)
        for name in ('torch/_C.cp312-win_amd64.pyd', 'torch/lib/torch_cpu.dll',
                     'torch/lib/torch_cuda.dll', 'torchaudio/__init__.py'):
            target = self.root/'gpu'/name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.touch()

    def runtime(self):
        for name in ('python/python.exe','backend/third_party/Irodori-TTS/infer.py',
                     'backend/third_party/Irodori-TTS/train.py'):
            target = engine.bundled('v5')/name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.touch()

    def test_link_separate_files_before_runtime_and_keep_after_download_folder_changes(self):
        model = self.root/'v5/model.safetensors'
        codec = self.root/'codec/weights.pth'
        engine.link_resource('v5','v5',model)
        self.assertFalse(engine.inspect()['ready'])
        self.assertIsNone(engine.inspect()['paths']['codec'])
        engine.link_resource('v5','codec',codec.parent)
        engine.link_resource('v5','torch',self.root/'gpu')
        engine.link_resource('v4.1','v4.1',self.root/'v4.1')
        self.runtime()
        engine.env.change(ttsDownloadFolder=str(self.root/'elsewhere'))
        state = engine.inspect()
        self.assertTrue(state['ready'] and state['training'])
        self.assertEqual(state['paths']['v5'], model)
        self.assertEqual(state['paths']['codec'], codec)
        self.assertEqual(state['paths']['torch'], self.root/'gpu')
        self.assertEqual(training_env.resolve('v5')['paths'],state['paths'])
        other = engine.for_version('v4.1')
        self.assertEqual(other['paths']['v4.1'], self.root/'v4.1/model.safetensors')
        self.assertIsNone(other['paths']['codec'])
        self.assertIsNone(other['paths']['torch'])
        engine.link_resource('v5','codec','',reset=True)
        self.assertIsNone(engine.inspect()['paths']['codec'])
        self.assertEqual(engine.inspect()['paths']['v5'],model)
        self.assertTrue(codec.is_file())

    def test_invalid_replacement_does_not_discard_the_previous_model(self):
        model = self.root/'v5/model.safetensors'
        engine.link_resource('v5','v5',model)
        before = engine.env.prefs()
        damaged = model.with_name('damaged.safetensors')
        damaged.write_bytes(b'x'*model.stat().st_size)
        for version, key, source in [('v5','v5',damaged), ('v4.1','v5',model),
                                     ('v5','v5',self.root/'codec'), ('v4.1','torch',self.root/'gpu')]:
            with self.assertRaises(ValueError):
                engine.link_resource(version, key, source)
        self.assertEqual(engine.env.prefs(),before)
        self.assertEqual(engine.inspect()['paths']['v5'],model)
        (model.parent/'tokenizer/tokenizer_config.json').unlink()
        self.assertIsNone(engine.inspect()['paths']['v5'])

    def test_quantized_direct_file_and_cache_folder(self):
        quantized = self.root/'v5-int8/int8-weight-only/model.safetensors'
        engine.link_resource('v5','v5-int8',quantized)
        self.assertEqual(engine.inspect()['paths']['v5-int8'],quantized)
        self.assertIsNone(engine.inspect()['paths']['v5'])
        engine.link_resource('v5','v5-int8',quantized.parent)
        engine.verify_models(engine.inspect())
        cache = self.root/'archive/huggingface/hub/models--Aratako--Irodori-TTS-v5-Small'
        (cache/'snapshots').mkdir(parents=True)
        (self.root/'v5').rename(cache/'snapshots/revision')
        engine.link_resource('v5','v5',cache)
        self.assertEqual(engine.inspect()['paths']['v5'],cache/'snapshots/revision/model.safetensors')

    def test_retired_interpreter_still_supplies_cached_weights_only(self):
        self.runtime()
        old = self.root/'old'
        (old/'resources').mkdir(parents=True)
        for key in ('v5', 'codec'):
            (self.root/key).rename(old/'resources'/engine.repository(key))
        engine.env.change(ttsRuntimes={'v5':str(old)},ttsRuntime=str(old))
        info = engine.inspect()
        self.assertTrue(info['bundled'])
        self.assertTrue(info['paths']['codec'] and info['paths']['v5'])
        self.assertIsNone(info['paths']['torch'])
        self.assertNotIn('ttsAssets',engine.env.prefs())
        engine.select_runtime(info['root'], activate=True, model='v5')
        self.assertEqual(engine.inspect()['paths'], info['paths'])

    def test_runtime_replacement_and_new_download_target_keep_existing_components(self):
        self.runtime()
        external = self.root/'external'
        engine.bundled('v5').rename(external)
        self.runtime()
        (external/'resources').mkdir()
        (self.root/'v5').rename(external/'resources'/engine.repository('v5'))
        downloads = self.root/'downloads'
        downloads.mkdir()
        (self.root/'codec').rename(downloads/engine.repository('codec'))
        (self.root/'gpu').rename(downloads/'pytorch-v5')
        engine.env.change(ttsRuntime=str(external), ttsDownloadFolder=str(downloads))
        before = engine.inspect()
        self.assertTrue(before['ready'])
        engine.select_runtime(engine.bundled('v5'))
        engine.change_locations(ttsDownloadFolder=str(self.root/'new'))
        after = engine.inspect()
        self.assertTrue(after['bundled'] and after['ready'])
        self.assertEqual(after['paths'],before['paths'])
        self.assertFalse(after['assetLinks'])
        before['paths']['codec'].unlink()
        self.assertFalse(engine.inspect()['ready'])
