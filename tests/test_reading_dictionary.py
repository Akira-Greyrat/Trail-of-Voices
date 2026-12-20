"""Exercise the reader dictionary without a network, GPU, or user profile."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import reading_dictionary as rd


class DictionaryTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.lib = rd.Dictionary(self.root/'词库')
        self.path = self.root/'本地词典.zip'
        self.pack(self.path)

    def pack(self, path, target='zh', entries=None):
        with ZipFile(path, 'w') as z:
            z.writestr('dir/index.json', json.dumps(dict(title='试用', format=3, targetLanguage=target)))
            content = [
                dict(tag='span', data=dict(content='part-of-speech-info'), content='verb'),
                dict(tag='ul', data=dict(content='glossary'), content=[dict(tag='li', content='吃')]),
                dict(tag='div', data=dict(content='example-sentence'), content='寿司を食べる。')]
            rows = [
                ['食べる', 'たべる', '', 'v1', 0, [dict(type='structured-content', content=content)], 1, ''],
                ['雨', 'あめ', '', '', 5, ['雨天'], 2, ''],
                ['飴', 'あめ', '', '', 1, ['糖果'], 3, ''],
                ['読む', 'よむ', '', 'v5', 0, ['读'], 4, ''],
                ['高い', 'たかい', '', 'adj-i', 0, ['高'], 5, '']]
            z.writestr('dir/term_bank_1.json', json.dumps(rows if entries is None else entries))
            z.writestr('../escape.txt', 'never extract files')

    def test_open_directory_only_uses_app_dictionary_folder(self):
        from fastapi import FastAPI
        app = FastAPI()
        with patch.object(rd, 'DATA', self.root):
            rd.install(app)
        action = next(r.endpoint for r in app.routes if r.name == 'dictionary_action')
        folder = self.root / 'reading-dictionary'
        with patch.object(rd.os, 'startfile', create=True) as launch:
            action('open', {'path': str(self.root)})
            self.assertTrue(folder.is_dir())
            launch.assert_called_once_with(str(folder))
            launch.side_effect = PermissionError()
            with self.assertRaises(rd.HTTPException):
                action('open', {})

    def test_lookup_and_reopen(self):
        self.assertFalse(self.lib.query('雨')['installed'])
        self.lib.run(self.path)
        reopened = rd.Dictionary(self.lib.folder)
        self.assertEqual(reopened.active['entries'], 5)
        self.assertFalse((self.root/'escape.txt').exists())
        self.assertEqual(reopened.query('食べました')['results'],
                         [dict(word='食べる', reading='たべる', meaning='吃')])
        self.assertEqual(reopened.query('読んだ')['results'][0]['word'], '読む')
        self.assertEqual(reopened.query('高かった')['results'][0]['word'], '高い')
        self.assertEqual([r['word'] for r in reopened.query('ｱﾒ')['results']], ['雨', '飴'])
        self.assertEqual(reopened.query('未知')['results'], [])
        with patch.object(rd, 'build_index') as build:
            reopened.run(self.path)
            build.assert_not_called()

    def test_replacement_is_atomic(self):
        self.lib.run(self.path)
        for kwargs in (dict(target='en'), dict(entries=[]), dict(entries=[[]])):
            self.pack(self.path, **kwargs)
            self.lib.run(self.path)
            self.assertTrue(self.lib.job['error'])
            self.assertFalse((self.lib.folder/'terms.tmp').exists())
            self.assertEqual(self.lib.query('雨')['results'][0]['reading'], 'あめ')
        self.path.write_bytes(b'not a zip')
        self.lib.run(self.path)
        self.assertTrue(self.lib.job['error'])
        self.lib.cancel.set()
        self.lib.run(self.path)
        self.assertEqual(self.lib.job['message'], '已取消。')
        self.assertEqual(self.lib.query('雨')['results'][0]['meaning'], '雨天')

    def test_download_validation_and_cache(self):
        payload = self.path.read_bytes()
        with patch.object(rd, 'SHA', hashlib.sha256(payload).hexdigest()), patch.object(rd, 'SIZE', len(payload)):
            with patch.object(rd.urllib.request, 'urlopen', return_value=io.BytesIO(b'bad')):
                self.lib.run(None)
                self.assertTrue(self.lib.job['error'])
                self.assertFalse(self.lib.state()['cached'])
                self.assertFalse(list(self.lib.folder.glob('*.part')))
            with patch.object(rd.urllib.request, 'urlopen', return_value=io.BytesIO(payload)):
                self.lib.run(None)
                self.assertTrue(self.lib.active['official'])
                self.assertTrue(self.lib.state()['cached'])
            with patch.object(rd.urllib.request, 'urlopen') as request:
                self.lib.run(None)
                request.assert_not_called()
            self.assertTrue(self.lib.query('雨')['results'])
