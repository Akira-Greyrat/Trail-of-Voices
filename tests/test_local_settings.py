import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import data_management as data
import mcp_service
import mcp_bridge


class SnapshotTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.source = self.base / '原始数据'
        self.source.mkdir()
        data.save(self.source / 'preferences.json', {'mcp': {'enabled': True}, 'book': str(self.source / 'books')})
        (self.source / 'books').mkdir()
        (self.source / 'books' / 'take.wav').write_bytes(b'take')
        (self.source / 'reader-speech').mkdir()
        (self.source / 'reader-speech' / 'cache.wav').write_bytes(b'cache')
        (self.source / '.mcp-session.json').write_text('session')

    def test_restore_verifies_and_rebases(self):
        with closing(sqlite3.connect(self.source/'tasks.sqlite3')) as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('CREATE TABLE tasks(id TEXT, state TEXT,spec TEXT)')
            db.execute("INSERT INTO tasks VALUES('1','done','{}')")
            db.commit()
            backup = Path(data.snapshot('backup', self.base, self.source)['path'])
        self.assertFalse((backup/'reader-speech').exists())
        self.assertFalse((backup/'.mcp-session.json').exists())
        restored = Path(data.snapshot('restore', self.base, backup)['path'])
        cfg = data.load(restored/'preferences.json')
        self.assertNotIn('mcp', cfg)
        self.assertEqual(cfg['book'], str(restored/'books'))
        self.assertEqual((restored/'books/take.wav').read_bytes(), b'take')
        (backup/'books/take.wav').write_bytes(b'bad')
        with self.assertRaisesRegex(ValueError, '校验'):
            data.snapshot('restore', self.base, backup)
        self.assertEqual((self.source/'books/take.wav').read_bytes(), b'take')

    def test_migrate_and_recursion(self):
        with self.assertRaises(ValueError):
            data.snapshot('backup', self.source/'books', self.source)
        clone = Path(data.snapshot('migrate', self.base, self.source)['path'])
        self.assertNotEqual(clone, self.source)
        self.assertEqual(data.load(clone/'preferences.json')['book'], str(clone/'books'))


class McpTest(unittest.TestCase):
    def test_stdio(self):
        req = {'jsonrpc':'2.0','id':1,'method':'initialize','params':{'protocolVersion':'2025-03-26'}}
        reply = mcp_bridge.dispatch(req, ROOT)
        self.assertEqual(reply['result']['protocolVersion'], '2025-03-26')
        for term in ('speech_tags', 'params.style', 'gap', 'review_performance'):
            self.assertIn(term, reply['result']['instructions'])
        self.assertIsNone(mcp_bridge.dispatch({'jsonrpc':'2.0','method':'notifications/initialized'}, ROOT))

    def test_restrict_calls(self):
        self.assertNotIn('generate_speech', [t['name'] for t in mcp_service.tools(False)])
        for name, args, authorized in [('generate_speech', {'text':'ok'}, False),
                                       ('generate_speech', {'text':'hi','references':['file']}, True),
                                       ('generate_speech', {'text':'a'*501}, True),
                                       ('list_books', {'path':'user'}, True)]:
            with self.assertRaises(ValueError):
                mcp_service.execute({'name':name, 'arguments':args}, authorized, None, None, None)

    def test_allowed_request_uses_queue(self):
        from types import SimpleNamespace
        with patch('desktop_tasks.generation_specs', return_value=[{'kind':'tts'}]) as prepare:
            result = mcp_service.execute({'name':'generate_speech','arguments':{'text':'朝です。'}}, True,
                                         SimpleNamespace(live=[]), None, lambda specs: ['test-id'])
            self.assertEqual(result, {'task':'test-id'})
            prepare.assert_called_once_with({'text':'朝です。'})

    def test_live_client(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict('os.environ', {
                'VOICE_STUDIO_DATA': tmp, 'VOICE_STUDIO_PREVIEW': '069', 'PYTHONPATH': str(ROOT/'vendor')}):
            import urllib.request
            server = subprocess.Popen([sys.executable, '-B', '-X', 'utf8', str(ROOT/'backend/server.py'), '--desktop'],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            try:
                address, token = server.stdout.readline().decode().strip().split('#')
                def change(enabled):
                    req = urllib.request.Request(address+'api/mcp', data=json.dumps({'enabled':enabled}).encode(),
                                                 headers={'authorization':token,'content-type':'application/json'})
                    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=10) as resp:
                        return json.load(resp)
                state = change(True)
                config = state['config']
                def call():
                    reply = subprocess.check_output([config['command'], *config['args']],
                        input=b'{"jsonrpc":"2.0","method":"tools/list","id":1}\n', timeout=10)
                    return json.loads(reply)
                self.assertEqual(len(call()['result']['tools']), 4)
                disabled = change(False)
                self.assertFalse(disabled['enabled'])
                self.assertIn('error', call())
            finally:
                server.stdin.close()
                server.stdout.close()
                server.wait(timeout=15)
