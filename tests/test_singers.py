import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]
from fastapi import HTTPException
import singers
import cover_quality
from common import SR


class SingerTurns(unittest.TestCase):
    def test_solo_and_alternating(self):
        vectors = np.eye(2)[[0,1,0,1,0,1]]
        self.assertEqual(singers.cluster(vectors,0),[(n%2,False) for n in range(6)])
        self.assertEqual(singers.cluster(vectors[::2],0),[(0,False)]*3)
        with self.assertRaises(HTTPException):
            singers.cluster(vectors[:1],2)

    def test_phrases_and_silence(self):
        levels = np.r_[np.ones(400),np.zeros(200),np.ones(400)]
        self.assertEqual(len(singers.boundaries(levels,5,[])),2)
        self.assertEqual(len(singers.boundaries(np.ones(1000),5,[dict(start=2)])),2)
        with self.assertRaises(HTTPException):
            singers.boundaries(np.zeros(1000),5,[])

    def test_bad_assignments(self):
        with patch.object(singers.song_lyrics,'track',return_value=(Path('lead.wav'),5)):
            for rows in [[(0,1,2)],[(0,1,-1)],[(0,3,0),(2,4,0)],[(0,8,0)]]:
                with self.assertRaises(HTTPException):
                    singers.prepare(dict(song='test',stem='lead',groups=[{}],
                        segments=[dict(start=a,end=b,group=g) for a,b,g in rows]))

    def test_stitch_and_pitch(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = [Path(tmp)/f'{i}.wav' for i in range(4)]
            for i,value in enumerate([.1,.3,-.3]):
                sf.write(paths[i],np.full(3*SR,value),SR)
            segments = [dict(start=i,end=i+1,group=g) for i,g in enumerate([0,-1,1])]
            with patch.object(singers.song_mix,'alignment',return_value=0):
                singers.stitch(paths[0],{0:paths[1],1:paths[2]},segments,paths[3],lambda:None)
            out,s = sf.read(paths[3])
            self.assertEqual((len(out),s),(3*SR,SR))
            np.testing.assert_allclose(out[SR//2::SR],[.3,.1,-.3],atol=.0001)
            self.assertLess(np.max(abs(np.diff(out))),.001)
            job = dict(segments=segments,parts={'0':dict(pitch=-4),'1':dict(pitch=2)})
            np.testing.assert_equal(singers.pitch_track(job,3)[:60],np.repeat([-4,0,2],20))

    def test_different_chorus_pitches_only_accepted_in_their_range(self):
        layer = dict(source='lead', start=1, end=2, groups=[1,2])
        job = dict(segments=[dict(start=0, end=3, group=0, chorus=layer)],
                   parts={str(i):dict(pitch=p) for i,p in enumerate([0,7,-5])})
        targets = singers.pitch_track(job,3)
        original = np.tile([-15.,220.,0.,.01],(60,1))
        result = original.copy()
        result[20:40,1] *= 2**(np.tile([7.,-5.],10)/12)
        self.assertEqual(cover_quality.diagnose(original,result,targets,0),[])
        for start in (0,20,40):
            wrong = result.copy()
            wrong[start:start+20,1] = 440.
            flags = cover_quality.diagnose(original,wrong,targets,0)
            self.assertTrue(any(v['reason']=='音高偏移' for v in flags))

    def test_distortion_and_jitter_flags(self):
        a = np.tile([-15.,220.,0.,.01],(80,1))
        b = a.copy()
        b[6:12] = [-15.,0.,0.,.42]
        b[32:44:2,1] = 245
        flags = cover_quality.diagnose(a,b,0,0)
        self.assertTrue(any('破音' in v['reason'] for v in flags))
        self.assertTrue(any('电音感' in v['reason'] for v in flags))
        self.assertFalse(any('电音感' in v['reason'] for v in cover_quality.diagnose(b,a,0,0)))
        self.assertEqual(cover_quality.diagnose(b,b,0,0),[])
        b[:,1] = 220*2**(np.repeat([0,2,-3,4],20)/12)
        b[:,3] = .01
        self.assertEqual(cover_quality.diagnose(a,b,np.repeat([0,2,-3,4],20),0),[])

    def test_overlap_hints_and_invalid_layer(self):
        rows=[dict(start=i,end=i+1,group=0) for i in range(2)]
        self.assertEqual(singers.overlap_hints(rows,np.ones(400),np.r_[np.zeros(200),np.ones(200)]),[False,True])
        with patch.object(singers.song_lyrics,'track',return_value=(Path('vocals.wav'),2)):
            for bad in [dict(groups=g) for g in [[],[0],[1,1],[True],[-1],[2]]]+[
                    dict(start=-1),dict(start=.99),dict(end=1.2),dict(gain=6),dict(source='backing')]:
                layer=dict(dict(source='lead',groups=[1]),**bad)
                with self.assertRaises(HTTPException):
                    singers.prepare(dict(song='test',stem='vocals',groups=[{},{}],
                                         segments=[dict(rows[0],chorus=layer)]))

    def test_chorus_limits_gain_and_preserves_original_outside_and_across_blocks(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = [Path(tmp)/f'{i}.wav' for i in range(5)]
            for path,values in zip(paths,[[.1,.3],[.4],[.6]]):
                sf.write(path,np.tile(values,(6*SR,1)),SR,subtype='PCM_24')
            layer = dict(groups=[1,2],start=4.7,end=5.3,gain=0,source='lead')
            rows=[dict(start=0,end=6,group=-1,chorus=layer)]
            with patch.object(singers.song_mix,'alignment',return_value=0):
                singers.stitch(paths[0],{1:paths[1],2:paths[2]},rows,paths[3],lambda:None)
                layer.update(source='backing',gain=-6)
                singers.stitch(paths[0],{1:paths[1],2:paths[2]},rows,paths[4],lambda:None,harmony=True)
            lead=sf.read(paths[3])[0]
            harmony=sf.read(paths[4])[0]
            original=sf.read(paths[0])[0]
            np.testing.assert_allclose(lead[5*SR-5:5*SR+5],.4,atol=1e-6)
            np.testing.assert_allclose(lead[:4*SR],.2,atol=1e-6)
            np.testing.assert_allclose(harmony[5*SR],.5*10**(-6/20),atol=1e-6)
            np.testing.assert_array_equal(harmony[:round(4.7*SR)],original[:round(4.7*SR)])
            np.testing.assert_array_equal(harmony[round(5.3*SR):],original[round(5.3*SR):])
            self.assertLess(np.max(abs(np.diff(lead))),.001)
