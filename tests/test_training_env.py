"""No GPU or external model directory is needed to verify discovery and invalidation."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import training_env as training


class TrainingChecks(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = root = Path(temp.name)
        for name in ('python/python.exe','backend/third_party/Irodori-TTS/infer.py',
                     'backend/third_party/Irodori-TTS/train.py',
                     'backend/third_party/Irodori-TTS/configs/train_v5_small_lora.yaml',
                     'layer/torch/_C.cp312-win_amd64.pyd','layer/torch/lib/torch_cpu.dll',
                     'layer/torch/lib/torch_cuda.dll','layer/torchaudio/__init__.py',
                     'model.safetensors','tokenizer/tokenizer.json','tokenizer/tokenizer_config.json',
                     'weights.pth'):
            path = root/name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        self.info = dict(version='v5', script=root/'backend/third_party/Irodori-TTS/infer.py',
                         python=root/'python/python.exe',
                         paths={'v5':root/'model.safetensors','torch':root/'layer','codec':root/'weights.pth'})
        for target, value in [('DATA',root), ('REPORT',root/'report.json')]:
            change = patch.object(training, target, value)
            change.start()
            self.addCleanup(change.stop)

    def test_reuse_layer_directly_and_skip_incomplete_cuda(self):
        prefs = dict(ttsRuntime=str(self.home), ttsFolder=str(self.home/'layer'))
        with patch.object(training.engine.env,'prefs',return_value=prefs):
            self.assertEqual(training.engine.inspect()['paths']['torch'], self.home/'layer')
            (self.home/'layer/torch/lib/torch_cuda.dll').unlink()
            self.assertIsNone(training.engine.inspect()['paths']['torch'])

    def test_bundled_engines_and_separate_download_folder(self):
        engine = training.engine
        prefs = {}
        with patch.object(engine, 'ROOT', self.home), patch.object(engine.env, 'prefs', return_value=prefs):
            for version, exe, script in [('v5', 'python', 'backend/third_party/Irodori-TTS'),
                                         ('v4.1', 'runtime/python', 'app')]:
                for name in (exe+'/python.exe', script+'/infer.py', script+'/train.py'):
                    path = engine.bundled(version)/name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.touch()
            initial = engine.inspect()
            self.assertTrue(initial['bundled'])
            self.assertEqual(initial['version'], 'v5')
            self.assertFalse(initial['ready'])
            self.assertEqual(set(engine.runtimes(initial)), {'v5', 'v4.1'})
            self.assertEqual(prefs, {})
            downloads = self.home/'downloads'
            prefs.update(ttsFolder=str(downloads), ttsRuntime=str(self.home/'missing'))
            for name in ('torch/_C.cp310-win_amd64.pyd', 'torch/lib/torch_cpu.dll',
                         'torch/lib/torch_cuda.dll', 'torchaudio/__init__.py'):
                path = downloads/'pytorch-v4.1'/name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
            for key in ('v4.1', 'codec'):
                folder = downloads/engine.repository(key)
                folder.mkdir()
                (folder/'weights').touch()
            with patch.object(engine, 'files', return_value=[('weights', 0, '')]):
                state = engine.inspect()
                self.assertEqual(state['version'], 'v4.1')
                self.assertTrue(state['ready'] and state['training'] and state['bundled'])
                self.assertEqual(state['folder'], downloads)
                self.assertEqual(engine.for_version('v5')['root'], engine.bundled('v5'))
                prefs['ttsRuntime'] = str(self.home)
                self.assertEqual(engine.inspect()['root'], self.home)
                self.assertFalse(engine.inspect()['bundled'])

    def test_int8_is_not_a_training_base(self):
        self.info['paths']['v5-int8'] = self.info['paths'].pop('v5')
        self.assertFalse(training.describe(self.info)['ready'])
        with self.assertRaises(ValueError):
            training.prepare(self.info, True)

    def test_legacy_runtime_has_no_v5_training(self):
        self.info['version'] = 'v4.1'
        self.assertFalse(training.describe(self.info)['ready'])

    def test_independent_version_reports_and_frozen_check(self):
        recipe = self.info['script'].parent/'configs/train_v4_small_lora.yaml'
        recipe.touch()
        v4 = dict(self.info, version='v4.1', paths={**self.info['paths'],'v4.1':self.home/'model.safetensors'})
        prefs = {'trainingVersion':'v4.1'}
        with patch.object(training.engine.env,'prefs',return_value=prefs), \
             patch.object(training.engine,'inspect',return_value=self.info), \
             patch.object(training.engine,'runtimes',return_value={'v4.1':v4,'v5':self.info}):
            request = training.prepare(training.resolve(), True)['request']
            self.assertEqual(request['version'],'v4.1')
            training.report_file('v4.1').write_text(json.dumps(dict(**request, passed=True)), 'utf8')
            self.assertTrue(training.status()['report']['passed'])
            prefs['trainingVersion'] = 'v5'
            self.assertNotIn('report',training.status())
            self.assertEqual(training.resolve()['version'],'v5')
            self.assertEqual(training.prepare(training.resolve(request['version']),**request)['request'],request)
            with self.assertRaisesRegex(ValueError,'训练版本不匹配'):
                training.prepare(training.resolve(),**request)
            with self.assertRaises(ValueError):
                training.resolve('v4-large-int8')

    def test_no_fallback_to_another_training_base(self):
        with patch.object(training.engine,'inspect',return_value=self.info), \
             patch.object(training.engine,'runtimes',return_value={'v5':self.info}):
            missing = training.resolve('v4.1')
            self.assertEqual(missing['version'],'v4.1')
            self.assertFalse(training.describe(missing)['ready'])
            self.assertIsNone(missing['python'])

    def test_report_and_queued_task_are_bound_to_files(self):
        with patch.object(training.engine, 'inspect', return_value=self.info):
            request = training.prepare(self.info, True)['request']
            training.REPORT.write_text(json.dumps(dict(**request, passed=True)), 'utf8')
            self.assertTrue(training.status()['report']['passed'])
            (self.home/'tokenizer/tokenizer.json').write_text('changed', 'utf8')
            self.assertNotIn('report', training.status())
            with self.assertRaisesRegex(ValueError, '运行环境已变化'):
                training.prepare(self.info, **request)

    def test_open_only_verified_locations(self):
        with patch.object(training.engine, 'inspect', return_value=self.info), patch.object(training.os,'startfile') as launch:
            for index in ('../','0',-1,True,100):
                with self.assertRaises(ValueError):
                    training.reveal(index)
            launch.assert_not_called()
            training.reveal(1)
            launch.assert_called_once_with(self.info['script'].parent)
