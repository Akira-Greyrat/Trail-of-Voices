import asyncio
import io
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
import song


class SongSeparation(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.root = self.base/'resources/RVCtestNvidia'
        self.key = '20260101_000001_000002'
        self.source = str(self.base/'录音.mp4')
        Path(self.source).write_bytes(b'fixture')
        for module, name, value in [(song.cover, 'ROOT', self.base),
                                    (song.cover, 'SETTINGS', self.base/'config.json'),
                                    (song, 'OUTPUTS', self.base/'results')]:
            p = patch.object(module, name, value)
            p.start()
            self.addCleanup(p.stop)
        for item in ('runtime/python.exe','tools/pymss/separator.py','infer/vc/modules.py'):
            self.file(item)
        for name, yaml in song.cover.SONG_MODELS.values():
            self.file('assets/pymss_weights/'+name+'.ckpt')
            self.file('assets/pymss_weights/'+(yaml or name)+'.yaml')

    def file(self, name):
        path = self.root/name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b'fixture')

    def test_detection_and_track_validation(self):
        self.assertEqual(song.info()['missing'], [])
        self.assertEqual(song.info()['default'], '368')
        req = dict(source=self.source, track=1)
        self.assertRaises(HTTPException, song.prepare, req, 1)
        self.assertRaises(HTTPException, song.prepare, dict(req, model='../evil'), 2)
        self.assertEqual(len(song.prepare(req, 2)['request']['stages']), 1)
        (self.root/'assets/pymss_weights/config_mel_band_roformer_karaoke.yaml').unlink()
        self.assertNotIn('harmony', song.info()['models'])
        self.assertRaises(HTTPException, song.prepare, dict(req,harmony=True), 2)
        job = song.prepare(dict(req,dry=True),2)['request']
        self.assertEqual([s['primary'] for s in job['stages']], ['vocals','dry'])
        Path(job['stages'][0]['weight']).unlink()
        self.assertRaises(HTTPException, song.validate, job)
        self.assertEqual(song.info()['default'], '317')

    def render(self, bad=False):
        spec = song.prepare(dict(source=self.source, track=1, harmony=True, dry=True),2)
        session = song.Session(dict(spec, attempt=self.key, id='task'))
        def decode(cmd):
            self.assertIn('0:a:1', cmd)
            Path(cmd[-1]).write_bytes(bytes(44100*8))
        def worker(script, request):
            for name in song.LABELS:
                with wave.open(str(request.parent/'result'/(name+'.wav')), 'wb') as f:
                    f.setparams((2,3,44100,0,'NONE',''))
                    f.writeframes(bytes(6*(1 if bad and name=='dry' else 44100)))
        with patch.object(session,'run', decode), patch.object(session,'worker',worker):
            return session.wait()

    def test_stems_and_non_overwriting_export(self):
        self.assertEqual(self.render()['state'],'done')
        item, = song.info()['history']
        self.assertEqual(item['track'],1)
        self.assertEqual(len(item['tracks']),6)
        self.assertRaises(HTTPException, song.audio, self.key, '../source')
        self.assertRaises(HTTPException, song.result, '..', {})
        dest = dict(path=str(self.base))
        self.assertEqual(song.result(self.key, dict(dest,stem='dry'))['count'], 1)
        self.assertRaises(HTTPException, song.result, self.key, dest)
        self.assertEqual(len(list(self.base.glob('*.wav'))),1)
        self.assertEqual(Path(self.source).read_bytes(),b'fixture')

    def test_partial_results_are_discarded(self):
        self.assertRaises(HTTPException, self.render, True)
        self.assertEqual(list(song.OUTPUTS.iterdir()), [])

    def test_synced_stem_listening_and_seeking(self):
        import numpy as np
        import soundfile as sf
        self.assertEqual(self.render()['state'], 'done')
        folder = song.result_dir(self.key)
        dry = np.zeros((44100, 2))
        reverb = dry.copy()
        dry[16384] = [.25, .5]
        reverb[16384] = [.125, -.5]
        reverb[-1] = [.25, -.25]
        for stem, data in [('dry', dry), ('reverb', reverb)]:
            sf.write(folder/(stem+'.wav'), data, 44100, subtype='PCM_24')

        async def read(response):
            return b''.join([part async for part in response.body_iterator])
        def fetch(byte_range=''):
            response = song.listen(self.key, 'dry,reverb', byte_range)
            self.assertEqual(response.status_code, 206 if byte_range else 200)
            body = asyncio.run(read(response))
            self.assertEqual(len(body), int(response.headers['content-length']))
            return body

        payload = fetch()
        samples, rate = sf.read(io.BytesIO(payload))
        self.assertEqual(rate, 44100)
        np.testing.assert_array_equal(samples, dry + reverb)
        for start, stop in [(0,2), (41,49), (47, 140000), (98349,98353)]:
            self.assertEqual(fetch(f'bytes={start}-{stop-1}'), payload[start:stop])
        self.assertEqual(fetch('bytes=-12'), payload[-12:])
        self.assertEqual(fetch('bytes=110003-'), payload[110003:])
        self.assertEqual(song.listen(self.key, 'dry,reverb', 'bytes=300000-').status_code, 416)
        for invalid in ('dry,dry', 'dry,../test', 'dry,unknown'):
            self.assertRaises(HTTPException, song.listen, self.key, invalid, '')
        self.assertEqual(song.result(self.key, dict(path=str(self.base),stems=['dry','reverb']))['count'], 2)
        self.assertEqual(len(list(self.base.glob('*.wav'))), 2)
        np.testing.assert_array_equal(sf.read(folder/'dry.wav')[0], dry)

    def test_cancel_does_not_publish_a_result_or_raise(self):
        spec = song.prepare(dict(source=self.source), 1)
        session = song.Session(dict(spec, attempt=self.key, id='task'))
        session.cancel()
        self.assertEqual(session.wait()['state'], 'stopped')
        self.assertEqual(list(song.OUTPUTS.iterdir()), [])
