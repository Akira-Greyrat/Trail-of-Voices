import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'backend'), str(ROOT / 'vendor')]
import cover_env as cover
import rvc
import cover_download as downloads
from zipfile import ZipFile


class CoverEnvironmentTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for obj, key, value in [(cover, 'SETTINGS', self.root / 'settings.json'),
                                (cover, 'ROOT', self.root),
                                (cover.env, 'base', lambda: self.root / 'resources'),
                                (cover.env, 'transfer', {'state': 'idle'}),
                                (cover.tts, 'VOICES', self.root / 'voices'),
                                (cover.tts, 'BUILTIN_FILES', {})]:
            mock = patch.object(obj, key, value)
            mock.start()
            self.addCleanup(mock.stop)
        cover.env.cancel.clear()
        self.addCleanup(cover.env.cancel.clear)

    def download(self, key):
        with patch.object(downloads.threading, 'Thread') as factory:
            factory.return_value.start.side_effect = lambda: factory.call_args.kwargs['target']()
            return downloads.start(key)

    def test_locations_and_allowed_downloads(self):
        self.update('engine', 'rvc')
        self.assertGreater(self.checks()['pymss']['download']['bytes'], 7_000_000_000)
        self.update('hubert', self.file('shared/hubert.pt'))
        with patch.object(cover.os, 'startfile', create=True) as reveal:
            cover.open_location({'key': 'hubert', 'path': 'ignored'})
            reveal.assert_called_once_with(str(self.root/'shared'))
            with self.assertRaises(cover.HTTPException):
                cover.open_location({'key': 'not-a-path'})
        for key in ('index', 'rvcModel', 'seed', '../unknown'):
            with self.assertRaises(cover.HTTPException):
                self.download(key)

    def test_download_pair_and_retry(self):
        def fetch(urls, target, sha):
            self.assertTrue(urls[0].startswith(downloads.RVC))
            self.assertEqual(len(sha), 64)
            target.write_bytes(b'fixture')
            return target
        with patch.object(cover.env, 'fetch', side_effect=fetch) as network:
            self.assertEqual(self.download('vocals')['state'], 'done')
            self.assertEqual(network.call_count, 2)
        row = self.checks()['vocals']
        self.assertTrue(row['ok'])
        self.assertIsNone(row['download'])
        self.assertEqual(row['location'], str(Path(row['selected']).parent))
        Path(row['selected']).with_suffix('.yaml').unlink()
        self.assertIsNotNone(self.checks()['vocals']['download'])

    def test_install_and_cancel(self):
        archive = self.root/'seed.zip'
        prefix = downloads.ROOTS['seed']
        with ZipFile(archive, 'w') as z:
            z.writestr(prefix+'/modules/test.py', 'test')
            z.writestr(prefix+'/inference.py', 'test')
        def cancel(*args):
            cover.env.cancel.set()
            return archive
        with patch.object(cover.env, 'fetch', side_effect=cancel):
            self.assertEqual(self.download('seed')['state'], 'error')
        self.assertNotIn('seed', cover.settings()['paths'])
        self.assertFalse((cover.env.base()/'cover'/prefix).exists())
        with patch.object(cover.env, 'fetch', return_value=archive):
            self.assertEqual(self.download('seed')['state'], 'done')
        self.assertTrue(self.checks()['seed']['ok'])

    def test_local_bundle_reuse_preserves_fabric(self):
        for name in ('infer/modules/vc/modules.py', 'tools/sts_worker.py', 'configs/config.py'):
            self.file('fabric/'+name)
        self.update('rvc', str(self.root/'fabric'))
        archive = Path(self.file('RVC20260723Nvidia.7z'))
        def unpack(source, stage, name):
            self.assertEqual(source, archive)
            for path in ('tools/pymss/separator.py', 'runtime/python.exe', 'infer/vc/modules.py',
                         'infer/hubert.py', 'configs/config.py'):
                self.file(stage/downloads.ROOTS[name]/path)
        import hashlib
        fixture = [('RVC.7z', 7, hashlib.sha256(b'fixture').hexdigest())]
        with patch.dict(downloads.FILES, rvc=fixture), patch.object(downloads, 'unpack', unpack), \
                patch.object(cover.env, 'fetch') as network, patch.object(downloads.shutil, 'disk_usage') as space:
            space.return_value.free = 50 * 1024**3
            self.assertEqual(self.download('pymss')['state'], 'done')
            network.assert_not_called()
        paths = cover.settings()['paths']
        self.assertEqual(cover.rvc_files(paths)['engine'], 'fabric')
        self.assertEqual(cover.song_files(paths)['engine'], 'nvidia')
        self.assertTrue(self.checks()['pymss']['ok'])

    def file(self, name):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'fixture')
        return str(path)

    def update(self, key, value):
        return cover.setup({'key': key, 'value': value})

    def checks(self):
        return {item['key']: item for item in cover.info()['checks']}

    def test_flow_and_reopen(self):
        self.assertTrue(all(cover.info()['steps'].values()))
        self.assertIn('harmonyModel', self.checks())
        self.update('mode', 'custom')
        self.update('harmony', False)
        self.update('alignment', 'whisper')
        with patch.object(cover.env, 'resolve_model', return_value=None):
            self.assertFalse(self.checks()['asr']['ok'])
            self.update('mode', 'quick')
            self.assertNotIn('asr', self.checks())
            self.assertNotIn('harmonyModel', self.checks())
            self.update('mode', 'quality')
            self.update('mode', 'custom')
            self.assertFalse(cover.info()['steps']['harmony'])
        self.assertEqual(cover.settings()['alignment'], 'whisper')

    def test_seed_pinned_dependencies_and_matching_config(self):
        checks = self.checks()
        for name in ('seedAux','seedDeps'):
            self.assertGreater(checks[name]['download']['bytes'],0)
            self.assertFalse(checks[name]['ok'])
        def fetch(urls,target,sha):
            self.assertTrue(urls[0].startswith(('https://files.pythonhosted.org/','https://huggingface.co/')))
            self.assertEqual(len(sha),64)
            target.write_bytes(b'test')
            return target
        with patch.object(cover.env,'fetch',side_effect=fetch) as network:
            self.assertEqual(self.download('seedAux')['state'],'done')
            self.assertEqual(self.download('seedDeps')['state'],'done')
            self.assertEqual(network.call_count,8)
            self.assertFalse(self.checks()['seedAux']['ok'])
            self.assertFalse(self.checks()['seedDeps']['ok'])
        path = self.file('model/voice.pth')
        self.update('seedModel',path)
        self.assertFalse(self.checks()['seedModel']['ok'])
        self.file('model/'+downloads.FILES['seedModel'][1][0])
        self.assertTrue(self.checks()['seedModel']['ok'])

    def test_rvc_detection_and_missing_files(self):
        self.update('engine', 'rvc')
        for f in ['infer/modules/vc/modules.py', 'configs/config.py',
                  'assets/hubert/hubert_base.pt', 'assets/rmvpe/rmvpe.pt']:
            self.file(f)
        self.update('rvc', str(self.root))
        self.assertTrue(all(self.checks()[key]['ok'] for key in ['rvc', 'hubert', 'rmvpe']))
        self.assertNotIn('seedModel', self.checks())
        self.assertNotIn('rvcModel', self.checks())
        self.assertNotIn('index', self.checks())
        missing = cover.info()['missing']
        (self.root/'assets/rmvpe/rmvpe.pt').unlink()
        self.assertEqual(cover.info()['missing'], missing + 1)

    def test_legacy_voice_is_only_used_by_library(self):
        missing = self.update('engine', 'rvc')['missing']
        model = self.file('角色.pth')
        index = self.file('角色.index')
        for key, path in [('rvcModel', model), ('index', index)]:
            with self.assertRaises(cover.HTTPException):
                self.update(key, path)
        cfg = cover.settings()
        cfg['paths'].update(rvcModel=model, index=index)
        cover.save(cover.SETTINGS, cfg)
        self.update('engine', 'seed')
        self.assertEqual(self.update('engine', 'rvc')['missing'], missing)
        paths = cover.settings()['paths']
        voice, = rvc.catalog(cover.rvc_files(paths), paths, {})
        self.assertEqual((voice['model'], voice['index']), (model, index))
        self.assertTrue(voice['exists'] and voice['indexOk'])
        for path in (index, model):
            Path(path).unlink()
            self.assertEqual(cover.info()['missing'], missing)
            self.assertTrue({'rvcModel', 'index'}.isdisjoint(self.checks()))

    def test_references(self):
        key = '20260101_000001_000001'
        folder = cover.tts.VOICES / key
        folder.mkdir(parents=True)
        cover.save(folder / 'info.json', {'id': key, 'name': '角色', 'kind': 'lora'})
        self.assertFalse(cover.info()['voices'])
        self.file('voices/' + key + '/sample.wav')
        self.assertEqual(self.update('voice', key)['voices'], {key: '角色'})
        (folder / 'sample.wav').unlink()
        self.assertFalse(self.checks()['voice']['ok'])
        self.update('voice', '')
        self.assertNotIn('voice', self.checks())

    def test_invalid_changes_and_runtime(self):
        self.file('Scripts/python.exe')
        for package in ('torch', 'torchaudio', 'pymss'):
            self.file('Lib/site-packages/' + package + '/__init__.py')
        self.update('runtime', str(self.root))
        self.assertTrue(self.checks()['pymss']['ok'])
        saved = cover.SETTINGS.read_bytes()
        for key, value in [('index', self.file('bad.pt')), ('seed', '.'), ('mode', 'bad'),
                           ('pitch', False), ('unknown', 'x'), ('engine', 'lora')]:
            with self.assertRaises(cover.HTTPException):
                self.update(key, value)
        self.assertEqual(cover.SETTINGS.read_bytes(), saved)


if __name__ == '__main__':
    unittest.main()
