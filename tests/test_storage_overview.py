"""Storage scan tests never read a user's installed models or open Explorer."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import FastAPI, HTTPException
import storage_overview as storage
import reader_speech


class StorageTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.data = self.base/'data-preview'
        self.data.mkdir()

    def file(self, path, content=b'abc'):
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_bytes(content)
        return path

    def test_profile_and_previous_project(self):
        self.assertEqual(reader_speech.LIMIT, 1024**3)
        book = self.data/'books/example'
        self.file(book/'book.json', b'{"title":"Example"}')
        self.file(book/'audio/line.wav')
        self.file(book/'exports/chapter.wav')
        self.file(self.data/'archived-books/old/book.json', b'{"title":"Archived"}')
        self.file(self.data/'archived-books/old/audio/line.wav')
        self.file(self.data/'training/actor/project.json', b'{"name":"Actor"}')
        self.file(self.data/'training/actor/runs/final.bin')
        self.file(self.data/'reader-speech/a.wav')
        self.file(self.data/'reading-dictionary/index.db')
        self.file(self.data/'voices/ref/sample.wav')
        self.file(self.data/'generations/clip/sample.wav')
        self.file(self.data/'server.log')
        other = self.base/'previous'/'old'
        self.file(other/'request.json', b'{"name":"Old"}')
        self.file(other/'main.wav')
        self.file(other/'cache.npy')
        self.file(other/'导出'/'out.wav')
        with patch.object(storage, 'DATA', self.data), patch.object(storage.preferences, 'find_jobs', return_value=[other]), \
             patch.object(storage.Inventory, 'resources'), patch.object(storage.Inventory, 'program'):
            result = storage.Inventory().report()
        rows = {r['label']: r for r in result['rows']}
        self.assertEqual(rows['Example']['parts']['录音版本'], 3)
        self.assertEqual(rows['Archived']['group'], '已删除的有声书项目')
        self.assertEqual(rows['Archived']['parts']['录音版本'], 3)
        self.assertEqual(rows['Actor']['parts']['训练结果'], 3)
        self.assertEqual(rows['Old']['parts']['分析缓存'], 3)
        self.assertEqual(rows['Old']['parts']['导出素材'], 3)
        for key in ('选词配音缓存', '音色库与 LoRA', '生成历史', '日中词库与下载包', '服务日志'):
            self.assertEqual(rows[key]['bytes'], 3)
        self.assertEqual(sum(r['bytes'] for r in result['rows']),
                         sum(p.stat().st_size for p in self.base.rglob('*') if p.is_file()))

    def test_nested_and_shared(self):
        model = self.file(self.base/'env/torch/model.bin', bytes(1024**2))
        self.file(self.base/'env/other')
        sibling = self.file(self.base/'other')
        os.link(model, self.base/'env/linked.bin')
        inv = storage.Inventory()
        inv.add(self.base, 'app', 'all')
        inv.add(self.base/'env', 'env', 'environment')
        inv.add(sibling, 'shared', 'shared', True)
        inv.add(sibling, 'duplicate', 'duplicate')
        with patch.object(storage.Inventory, 'resources'), patch.object(storage.Inventory, 'program'), \
             patch.object(storage.Inventory, 'profile'):
            result = inv.report()
        self.assertEqual(sum(r['bytes'] for r in result['rows']), 1024**2+6)
        self.assertEqual(sum(r['bytes'] for r in result['rows'] if r['shared']), 3)

    def test_open_only_reported_location(self):
        app = FastAPI()
        storage.install(app)
        routes = {r.name:r.endpoint for r in app.routes}
        file = self.file(self.data/'cache/sample.wav')
        with patch.object(os, 'startfile', create=True) as start, \
             patch.object(storage.Inventory, 'report', return_value={'rows':[dict(id='known', path=str(file))]}):
            routes['overview']()
            with self.assertRaises(HTTPException):
                routes['open_item']({'id':str(self.base)})
            routes['open_item']({'id':'known'})
            start.assert_called_once_with(str(file.parent))
