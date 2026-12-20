"""Exercise selection playback with no installed models or user data."""
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import reader_speech as speech
from fastapi import FastAPI, HTTPException
from task_queue import TaskQueue
import tts


class ReaderSpeechTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        env = dict(model='v5', version='v5', ready=True, paths={'v5': True}, _alternatives={})
        self.env = env
        for change in (
            patch.multiple(speech, DATA=self.root, CACHE=self.root/'cache', PREFS=self.root/'prefs.json'),
            patch.object(tts, 'VOICES', self.root/'voices'),
            patch.object(tts.engine, 'inspect', return_value=env),
            patch.object(speech.pronunciation, 'snapshot', return_value=lambda s: s.replace('雨', 'あめ')),
        ):
            change.start()
            self.addCleanup(change.stop)
        app = FastAPI()
        self.tasks = []

        def enqueue(specs):
            self.tasks.append(dict(specs[0], id='unique'))
            return ['unique']

        speech.install(app, threading.Lock(), enqueue, lambda: self.tasks)
        self.routes = {r.name: r.endpoint for r in app.routes}

    def test_priority_dedupe_and_playback(self):
        submit = self.routes['speech_generate']
        first = submit(dict(text='雨', reading='う'))
        self.assertEqual(self.tasks[0]['request']['spokenText'], 'あめ')
        self.assertEqual(submit(dict(text='雨')), first)
        self.assertEqual(len(self.tasks), 1)
        self.assertEqual(speech.prepare(dict(text='空', reading='そら'))['request']['spokenText'], 'そら')
        self.assertNotIn('spokenText', speech.prepare(dict(text='空', reading='空'))['request'])
        key = first['key']

        def synthesize(job):
            job['destination'].mkdir()
            (job['destination']/'sample.wav').write_bytes(b'W'*45)

        with patch.object(tts, 'run_queue', synthesize), patch.object(tts, 'progress', return_value={'state':'done'}):
            speech.render({}, key)
        self.assertEqual(submit(dict(text='雨')), dict(key=key, cached=True))
        self.assertEqual(self.routes['speech_audio'](key).body, b'W'*45)
        self.assertNotIn('outputId', TaskQueue.public(dict(self.tasks[0], state='done')))
        self.assertEqual(list(self.root.iterdir()), [speech.CACHE])

    def test_voice_and_version(self):
        req = dict(text='雨')
        default = speech.prepare(req)
        key = tts.uid()
        folder = tts.VOICES/key
        folder.mkdir(parents=True)
        speech.save(folder/'info.json', dict(id=key, name='测试', kind='audio'))
        sample = folder/'sample.wav'
        sample.write_bytes(b'test')
        self.assertEqual(self.routes['speech_voice']({'voice':key})['voice'], key)
        custom = speech.prepare(req)
        self.assertNotEqual(custom['readerKey'], default['readerKey'])
        self.assertEqual(custom['request']['voice'], key)
        sample.write_bytes(b'changed')
        self.assertNotEqual(speech.prepare(req)['readerKey'], custom['readerKey'])
        speech.save(folder/'info.json', dict(id=key, name='测试', kind='lora', base='v4.1-small'))
        with self.assertRaises(HTTPException):
            speech.prepare(req)
        self.env['_alternatives']['v4.1'] = dict(version='v4.1', ready=True, paths={'v4.1': True})
        self.assertEqual(speech.prepare(req)['model'], 'v4.1')
        (folder/'info.json').unlink()
        with self.assertRaises(HTTPException):
            speech.prepare(req)

    def test_cache_limit_and_clear_only_managed_files(self):
        with patch.object(os, 'startfile', create=True) as start:
            self.routes['speech_open']()
            start.assert_called_once_with(str(speech.CACHE))
        other = speech.CACHE/'user.wav'
        other.write_bytes(b'other')
        for i in '123':
            path = speech.audio_path(i*64)
            path.write_bytes(b'a'*100)
            os.utime(path, (int(i), int(i)))
        self.routes['speech_audio']('1'*64)
        self.assertEqual(speech.cache_info(200)['count'], 2)
        self.assertFalse(speech.cached('2'*64))
        self.assertTrue(speech.cached('1'*64))
        self.assertEqual(self.routes['speech_clear']()['bytes'], 0)
        self.assertTrue(other.exists())
        with self.assertRaises(HTTPException):
            self.routes['speech_audio']('../user')
        with self.assertRaises(HTTPException):
            self.routes['speech_audio']('1'*64)
        for text in ('', ' ', '長'*129):
            with self.assertRaises(HTTPException):
                speech.prepare(dict(text=text))
