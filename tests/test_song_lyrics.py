import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
import song_lyrics as lyrics
import rvc
import song
from common import SR, save


class SongLyrics(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        for mod, name in ((song, 'stems'), (rvc, 'takes')):
            override = patch.object(mod, 'OUTPUTS', self.tmp/name)
            override.start()
            self.addCleanup(override.stop)
        self.key = '20261201_100000_000001'
        self.take = '20261201_100000_000002'
        self.folder = song.OUTPUTS/self.key
        self.parent = rvc.OUTPUTS/self.take
        self.folder.mkdir(parents=True)
        self.parent.mkdir(parents=True)
        save(self.folder/'info.json', dict(source='test.wav'))
        save(self.parent/'info.json', dict(songKey=self.key, stem='lead'))
        self.base = self.parent/'sample.wav'
        self.ref = self.folder/'lead.wav'
        noise = np.random.default_rng(47)
        sf.write(self.ref, noise.normal(0, .02, SR*5), SR)
        sf.write(self.base, noise.normal(0, .02, 40000*5), 40000, subtype='PCM_24')
        self.bounds = dict(song=self.key, stem='lead', take=self.take, start=1.5, end=3, offset=100)

    def test_recover_missing_wav_without_overwriting_existing_files(self):
        import cover_projects
        save(self.folder/'info.json',dict(source='test.wav',duration=5))
        saved = self.tmp/'instrumental.wav'
        sf.write(saved,np.zeros((SR*5,2)),SR)
        bins = range(0,5*SR,(5*SR+999)//1000)
        save(self.folder/'instrumental.json',[0]*len(bins))
        req = dict(stem='instrumental')
        with self.assertRaises(HTTPException):
            cover_projects.restore_audio(self.key,self.base,req)
        cover_projects.restore_audio(self.key,saved,req)
        self.assertEqual((self.folder/'instrumental.wav').read_bytes(),saved.read_bytes())
        with self.assertRaises(HTTPException):
            cover_projects.restore_audio(self.key,saved,req)
        save(self.parent/'info.json',dict(songKey=self.key,stem='lead',rate=40000,duration=5))
        moved = self.tmp/'elsewhere.wav'
        self.base.rename(moved)
        cover_projects.restore_audio(self.key,moved,dict(take=self.take))
        self.assertEqual(self.base.read_bytes(),moved.read_bytes())

    def test_import_timestamps(self):
        rows = lyrics.parse('[offset:+100]\n[00:00.10][00:02.300]test\n[00:01.00]\n[00:07.00]skip', 5)
        self.assertEqual(lyrics.normalize(rows, 5), [
            dict(text='test', start=.2, end=1.1), dict(text='test', start=2.4, end=5)])
        sub = '1\r\n00:00:01,000 --> 00:00:04,500\r\ntest\r\ntest2'
        self.assertEqual(lyrics.parse(sub, 5), [dict(text='test\ntest2', start=1, end=4.5)])
        dual = lyrics.parse('[00:00.00]first\n[00:00.00]second\n[00:15.00]third', 20)
        self.assertEqual(dual[0], dict(start=0, end=15, text='first / second'))
        with self.assertRaises(HTTPException):
            lyrics.parse('no timestamps', 5)

    def test_concurrent_edit_preserved(self):
        record = lyrics.update(self.key, dict(revision='', file='[00:00.10]one'))
        self.assertEqual(lyrics.read(self.key)['lines'], record['lines'])
        with self.assertRaises(HTTPException):
            lyrics.persist(self.folder/'lyrics.json', '', [], 5, 'stale')
        self.assertEqual(lyrics.read(self.key)['revision'], record['revision'])
        with self.assertRaises(HTTPException):
            lyrics.normalize([dict(text='test', start=1, end=float('nan'))], 5)

    def test_selection_and_preview(self):
        result = lyrics.preview(self.bounds)
        audio, rate = sf.read(io.BytesIO(result.body))
        self.assertEqual((len(audio), rate), (round(1.5*SR), SR))
        self.assertGreater(len(lyrics.wave(self.key, 'lead')), 50)
        self.assertGreater(len(lyrics.wave(self.key, 'lead',self.take)),50)
        with self.assertRaises(HTTPException):
            lyrics.wave(self.key,'instrumental',self.take)
        for invalid in [dict(stem='backing'), dict(start=-1), dict(end=6), dict(offset=1200),
                        dict(start=3), dict(take='../'), dict(song='../')]:
            with self.assertRaises(HTTPException):
                lyrics.selection(dict(self.bounds, **invalid))
        save(self.parent/'info.json', dict(songKey=self.take, stem='lead'))
        with self.assertRaises(HTTPException):
            lyrics.selection(self.bounds)

    def test_splice_preserves_surrounding_samples_and_parent(self):
        target = self.tmp/'new.wav'
        before = self.base.read_bytes()
        sr, duration = rvc.splice(self.base, self.ref, target, self.bounds, 0, self.ref)
        self.assertEqual((sr, duration), (40000, 5))
        self.assertEqual(before, self.base.read_bytes())
        original = sf.read(self.base, dtype='int32')[0]
        edited = sf.read(target, dtype='int32')[0]
        np.testing.assert_array_equal(original[:56001], edited[:56001])
        np.testing.assert_array_equal(original[115999:], edited[115999:])
        self.assertFalse(np.array_equal(original, edited))

    def test_recognition_publishes_only_complete_job(self):
        with patch('training_asr.environment', return_value={}):
            spec = lyrics.prepare(dict(song=self.key, language='ja', revision=''))
            task = dict(spec, attempt='test')
            runner = lyrics.Session(task)
            with patch.object(runner, 'run', return_value=None):
                with self.assertRaises(ValueError):
                    runner.wait()
            self.assertFalse(lyrics.completed(task))
            def fake(command, **kwargs):
                save(Path(command[-2]), [dict(start=.25, end=1, text='test')])
            with patch.object(runner, 'run', side_effect=fake):
                self.assertEqual(runner.wait()['state'], 'done')
            self.assertTrue(lyrics.completed(task))
            with self.assertRaises(HTTPException):
                lyrics.validate(task['request'])
