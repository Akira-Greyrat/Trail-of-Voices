"""Bundled voices stay separate from editable profile data."""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
from common import save
import mcp_service
import tts


class BuiltinVoices(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.key = '20261221_124248_402308'
        self.folder = self.root/'bundled'/self.key
        (self.folder/'adapter').mkdir(parents=True)
        self.item = dict(id=self.key, name='测试', kind='lora', base='v5-small',
                         extraSamples=[dict(name=str(i)) for i in range(4)])
        save(self.folder/'info.json', self.item)
        files = ['info.json', 'adapter/adapter_model.safetensors']
        files.extend(tts.packages.sample_file(i) for i in range(5))
        for name in files[1:]:
            (self.folder/name).write_bytes(b'sample')
        mock = patch.multiple(tts, VOICES=self.root/'personal', BUILTINS=self.folder.parent,
                              BUILTIN_FILES={self.key: files})
        mock.start()
        self.addCleanup(mock.stop)

    def test_fresh_profile(self):
        self.assertEqual(tts.records(tts.VOICES), [dict(self.item, builtin=True)])
        self.assertEqual(tts.records(self.root/'empty'), [])
        self.assertEqual(tts.directory(tts.VOICES, self.key), self.folder)
        self.assertEqual(tts.extra_sample(self.key, 4).path, self.folder/'sample-4.wav')
        voices = mcp_service.execute(dict(name='list_voices'), False, None, None, None)
        self.assertEqual(voices[0]['id'], self.key)
        self.assertTrue(voices[0]['builtin'])
        self.assertFalse(tts.VOICES.exists())

    def test_protection_copy_and_backup(self):
        for op in ('edit', 'archive', 'reference'):
            with self.assertRaisesRegex(HTTPException, '内置音色'):
                tts.voice_action(self.key, op, {})
        copy = tts.voice_action(self.key, 'duplicate', {})
        self.assertNotIn('builtin', copy)
        self.assertEqual(tts.voice_action(copy['id'], 'edit', dict(name='个人'))['name'], '个人')
        self.assertEqual(len(tts.records(tts.VOICES)), 2)
        backup = tts.voice_action(self.key, 'backup', dict(path=str(self.root)))
        with ZipFile(backup['path']) as archive:
            self.assertIn('adapter/adapter_model.safetensors', archive.namelist())
            self.assertEqual(len([n for n in archive.namelist() if n.endswith('.wav')]), 5)

    def test_preserve_existing_data(self):
        personal = tts.VOICES/self.key
        personal.mkdir(parents=True)
        save(personal/'info.json', self.item)
        self.assertEqual(tts.records(tts.VOICES), [dict(self.item, builtin=True)])
        self.assertTrue((personal/'info.json').exists())
        save(personal/'info.json', dict(self.item, name='已改名'))
        self.assertEqual(tts.records(tts.VOICES), [dict(self.item, name='已改名')])
        self.assertEqual(tts.directory(tts.VOICES, self.key), personal)

    def test_incomplete_bundle(self):
        (self.folder/'sample-1.wav').unlink()
        self.assertEqual(tts.records(tts.VOICES), [])
        with self.assertRaises(HTTPException):
            tts.directory(tts.VOICES, self.key)

