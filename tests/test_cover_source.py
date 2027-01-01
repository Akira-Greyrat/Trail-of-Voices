import asyncio
import io
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import numpy as np
import soundfile as sf
from fastapi import HTTPException

import cover_source as playback
import song
from common import FF, save


class OriginalPlayback(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.original = self.root/'完整原声.flac'
        sf.write(self.original, np.zeros(8000*15), 8000)
        self.id = '20261201_070809_123456'
        self.folder = self.root/self.id
        self.folder.mkdir()
        save(self.folder/'info.json',dict(sourcePath=str(self.original),track=0))
        self.lead = self.folder/'lead.wav'
        sf.write(self.lead,np.zeros(8000),8000)
        patcher = patch.object(song,'OUTPUTS',self.root)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(playback.streams.clear)

    def register(self,req,count=1):
        return playback.register(req,lambda path:dict(tracks=list(range(count))))

    def test_use_original_file_then_label_fallback(self):
        data = self.register(dict(song=self.id))
        self.assertTrue(data['direct'])
        self.assertEqual(data['fallback'],'')
        response = playback.audio(data['handle'])
        self.assertEqual(response.path,self.original)
        self.assertEqual(response.media_type,'audio/flac')
        self.assertEqual(response.headers['accept-ranges'],'bytes')
        self.assertEqual(playback.peaks(data['handle']),[0]*600)
        self.original.unlink()
        with self.assertRaises(HTTPException):
            playback.audio(data['handle'])
        data = self.register(dict(song=self.id))
        self.assertEqual(data['fallback'],'主唱')
        self.assertEqual(playback.audio(data['handle']).path,self.lead)

    def test_only_selected_track_is_decoded_in_full(self):
        second = self.root/'second.wav'
        sf.write(second,np.random.default_rng(2).normal(0,.08,15*8000),8000)
        video = self.root/'media.mkv'
        subprocess.run(FF+['-i',str(self.original),'-i',str(second),'-map','0:a','-map','1:a',
                           '-c:a','pcm_s16le',str(video)],check=True,
                       creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        data = self.register(dict(source=str(video),track=1),2)
        self.assertFalse(data['direct'])
        peaks = playback.peaks(data['handle'])
        self.assertEqual(len(peaks),600)
        self.assertGreater(max(peaks),.01)
        async def consume():
            res = playback.audio(data['handle'])
            return b''.join([part async for part in res.body_iterator])
        audio,rate = sf.read(io.BytesIO(asyncio.run(consume())))
        self.assertAlmostEqual(len(audio)/rate,15,delta=.15)
        self.assertGreater(audio.std(),.01)

    def test_bad_handle_missing_file_and_invalid_track(self):
        with self.assertRaises(HTTPException):
            playback.audio('unknown')
        for req in [dict(song='../'),dict(source='relative.wav'),dict(source=str(self.original),track=1),
                    dict(source=str(self.original),track=True)]:
            with self.subTest(req=req),self.assertRaises(HTTPException):
                self.register(req)
