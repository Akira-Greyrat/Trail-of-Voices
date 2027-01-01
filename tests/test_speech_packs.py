import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import speech_packs as packs


class PackTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root/'renamed.zip'
        self.catalog = self.root/'catalog.json'
        for mock in (patch.object(packs, 'CATALOG', self.catalog),
                     patch.object(packs.tts_env, 'ROOT', self.root),
                     patch.object(packs.env, 'prefs', return_value={}),
                     patch.object(packs.env, 'transfer', {'state': 'running'})):
            mock.start()
            self.addCleanup(mock.stop)
        packs.env.cancel.clear()
        self.addCleanup(packs.env.cancel.clear)

    def kit(self, extra=None):
        script = 'backend/third_party/Irodori-TTS/'
        names = ['python/python.exe', script+'infer.py', script+'train.py',
                 script+'configs/train_v5_small_lora.yaml']
        if extra:
            names.append(extra)
        with ZipFile(self.source, 'w') as archive:
            for name in names:
                archive.writestr(name, b'x')
        data = self.source.read_bytes()
        self.catalog.write_text(json.dumps({'v5': {
            'name': 'v5.zip', 'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data), 'unpacked': len(names)
        }}))

    def test_download_then_import(self):
        self.kit()
        def fetch(urls, target, sha):
            self.assertTrue(urls[0].endswith('/v0.7.1/v5.zip'))
            target.parent.mkdir(parents=True)
            target.write_bytes(self.source.read_bytes())
        with patch.object(packs.env, 'base', return_value=self.root), patch.object(packs.env, 'fetch', fetch), \
                patch.object(packs.threading, 'Thread') as factory:
            factory.return_value.start.side_effect = lambda: factory.call_args.kwargs['target']()
            packs.start('v5', download=True)
        self.assertEqual(packs.env.transfer['installedVersion'], 'v5')
        self.assertTrue(packs.tts_env.inspect()['python'].is_file())

    def test_wrong_runtime_version_rejected_before_install(self):
        self.kit()
        with self.assertRaisesRegex(ValueError, '版本|切换'):
            packs.install(self.source,expected='v4.1')
        self.assertFalse(packs.tts_env.bundled('v5').exists())

    def test_auto_detect_and_reimport(self):
        self.kit()
        self.assertFalse(packs.tts_env.inspect()['python'])
        self.assertEqual(packs.install(self.source), ('v5', True))
        self.assertTrue(packs.tts_env.inspect()['python'].is_file())
        self.assertEqual(packs.install(self.source), ('v5', False))

    def test_reject_changed_zip_before_extract(self):
        self.kit()
        self.source.write_bytes(b'X'+self.source.read_bytes()[1:])
        with self.assertRaisesRegex(ValueError, 'SHA-256'):
            packs.install(self.source)
        self.assertFalse((self.root/'runtime').exists())

    def test_reject_unsafe_member(self):
        self.kit('../outside')
        with self.assertRaisesRegex(ValueError, '无效路径'):
            packs.install(self.source)
        self.assertEqual(list((self.root/'runtime/tts').iterdir()), [])

    def test_cancel_leaves_no_runtime(self):
        self.kit()
        packs.env.cancel.set()
        with self.assertRaises(InterruptedError):
            packs.install(self.source)
        self.assertFalse(packs.tts_env.inspect()['python'])
