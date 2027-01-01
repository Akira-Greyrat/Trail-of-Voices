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

import song
import cover_run
import trial_segments as segments
from common import FF


class TrialSegments(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.key = '20261201_070809_000901'
        self.folder = self.root/self.key
        self.folder.mkdir()
        (self.folder/'info.json').write_text('{}')
        paths = patch.object(song,'OUTPUTS',self.root)
        paths.start()
        self.addCleanup(paths.stop)
        self.rate = segments.RATE
        t = np.arange(self.rate*4)/self.rate
        self.phrase = (.09+.055*np.sin(2*np.pi*3*t))*np.sin(2*np.pi*220*t)
        self.noise = np.random.default_rng(2).normal(0,.16,len(t))
        self.silence = np.zeros_like(t)

    def write(self, name, audio):
        path = self.folder/name
        sf.write(path,audio,self.rate)
        return str(path)

    def test_loud_noise_and_silence_are_skipped_and_choices_do_not_overlap(self):
        path = self.write('input.wav',np.tile(np.r_[self.noise,self.phrase,self.silence],4))
        req = dict(source=path,track=0,length=3.5)
        result = segments.recommend(req)
        self.assertIsNone(result['stem'])
        starts = sorted(result['starts'])
        self.assertEqual(len(starts),3)
        self.assertTrue(all(3.9 <= s%12 <= 4.6 for s in starts),starts)
        self.assertTrue(all(s2-s1 >= 3.5 for s1,s2 in zip(starts,starts[1:])))
        preview = segments.preview(dict(req,start=starts[0]))
        audio,rate = sf.read(io.BytesIO(preview.body))
        self.assertEqual(len(audio),rate*3.5)
        self.assertGreater(audio.std(),.03)

    def test_priority_matches_conversion_and_favors_quieter_accompaniment(self):
        self.write('lead.wav',self.noise)
        self.write('dry.wav',np.r_[self.phrase,self.silence,self.phrase])
        self.write('instrumental.wav',np.r_[self.noise,self.silence,self.silence])
        req = dict(song=self.key,length=4)
        result = segments.recommend(req)
        self.assertEqual(result['stem'],'dry')
        self.assertEqual(result['starts'][0],8)
        sound,rate = sf.read(io.BytesIO(segments.preview(dict(req,start=4)).body))
        # Resampling can leave a short transient at either cut.
        self.assertEqual(np.abs(sound[rate//100:-rate//100]).max(),0)

    def test_media_track_is_shared_by_suggestion_and_preview(self):
        a = self.write('a.wav',self.silence)
        b = self.write('b.wav',self.phrase)
        video = str(self.root/'tracks.mkv')
        subprocess.run(FF+['-i',a,'-i',b,'-map','0:a','-map','1:a','-c:a','pcm_s16le',video],
                       check=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        req = dict(source=video,track=1,length=10)
        self.assertEqual(segments.recommend(dict(req,track=0))['starts'],[])
        self.assertEqual(segments.recommend(req)['starts'],[0])
        audio,rate = sf.read(io.BytesIO(segments.preview(dict(req,start=0)).body))
        self.assertEqual(len(audio),4*rate)
        self.assertGreater(audio.std(),.03)

    def test_steady_noise_silence_and_out_of_range_inputs(self):
        for audio in (self.silence,self.noise,np.sin(np.arange(4*self.rate)*2*np.pi*200/self.rate)*.1):
            source = self.write('raw.wav',audio)
            self.assertEqual(segments.recommend(dict(source=source,length=2))['starts'],[])
        for req in [dict(song='../x'),dict(length=True),dict(length=21),dict(length=float('nan')),
                    dict(track=-1),dict(track=True),dict(source=42),dict(source='relative.wav')]:
            with self.subTest(req=req),self.assertRaises(HTTPException):
                segments.recommend({**dict(source=source,length=2),**req})
        with self.assertRaises(HTTPException):
            segments.preview(dict(source=source,length=2,start=-.1))

    def test_window_can_span_decode_blocks(self):
        path = self.write('long.wav',np.r_[np.zeros(self.rate*118),self.phrase,self.silence])
        result = segments.recommend(dict(source=path,length=4))
        self.assertEqual(result['starts'],[118])

    def test_pitch_detects_voiced_frames_and_rejects_noise(self):
        t = np.arange(self.rate*2)/self.rate
        for hz in (72,110,193,280,440,732):
            x = .1*np.sin(2*np.pi*hz*t)+.15*np.sin(4*np.pi*hz*t)
            path = self.write('tone.wav',np.r_[self.silence,x,self.noise])
            profile = segments.pitch_profile(path,start=4,length=2)
            self.assertAlmostEqual(profile['median'],hz,delta=3)
            self.assertLessEqual(profile['low'],profile['high'])
        for clip in (self.silence,self.noise,self.phrase[:100]):
            self.assertIsNone(segments.pitch_profile(self.write('empty.wav',clip)))

    def test_octave_suggestions_keep_key_and_prefer_unison(self):
        def profile(f):
            return dict(low=f*.8,median=f,high=f*1.25)
        for hz,expected in [(90,-12),(125,-12),(130,0),(150,0),(200,0),(275,0),(350,12),(600,12)]:
            self.assertEqual(segments.octave_shift(profile(200),profile(hz)),expected)

    def test_seed_estimates_selected_audio_and_first_twelve_seconds_of_reference(self):
        t = np.arange(self.rate*12)/self.rate
        self.write('sample.wav',np.r_[.2*np.sin(2*np.pi*110*t),.2*np.sin(2*np.pi*440*t)])
        self.write('lead.wav',np.r_[self.silence,self.phrase])
        env = cover_run.cover_env
        req = dict(engine='seed',reference='voice',song=self.key,start=4,length=4)
        with patch.object(env,'references',return_value={'voice':'示例'}), \
             patch.object(env.tts,'directory',return_value=self.folder):
            advice = cover_run.suggest_pitch(req)
            self.assertEqual(advice['shift'],-12)
            self.assertEqual(advice['target']['median'],110)
            self.assertEqual(advice['original']['median'],220)
            self.assertIsNone(cover_run.suggest_pitch(dict(req,start=0))['shift'])
            with self.assertRaises(HTTPException):
                cover_run.suggest_pitch(dict(req,reference='other'))
