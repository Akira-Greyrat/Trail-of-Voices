import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]
import rvc
import rvc_ranking as ranking
from rvc_training import loss_hint


class VersionRecommendation(unittest.TestCase):
    def test_loss_hint_respects_available_weights_and_noisy_or_incomplete_logs(self):
        def points(values):
            return [[i,0.,0.,v] for i,v in enumerate(values,1)]
        log = points([23,23,23,19,18,17,21,22,1])
        self.assertEqual(loss_hint([9,3,6],log),dict(epoch=6,mel=18))
        self.assertNotEqual(loss_hint([9,3],log)['epoch'],6)
        self.assertIsNone(loss_hint([9],log))
        self.assertIsNone(loss_hint([9,3,6],log[:6]))
        self.assertIsNone(loss_hint([4,2],points([20,20,20,19.9])))

    def run_comparison(self, rows, vectors=None, pitch=0, offsets=None):
        source = np.tile([-20.,200.,0.,.02],(80,1))
        job = dict(model='model',epochs=[100,50],pitch=pitch)
        with patch.object(ranking.quality,'frames',side_effect=[source,*rows]), \
             patch.object(ranking,'target',return_value=(np.array([1.,0.]),'ref') if vectors else (None,None)), \
             patch.object(ranking.quality,'voice_vector',side_effect=vectors):
            return ranking.evaluate(job,None,[None,None],[np.ones(4*44100)]*2,offsets or [0,0],4,lambda:None)

    def test_reference_can_prefer_intermediate_version_but_not_a_broken_one(self):
        good = np.tile([-18.,200.,0.,.02],(80,1))
        vec = [np.array([.6,.8]),np.array([.8,.6])]
        report = self.run_comparison([good,good],vec)
        self.assertEqual(report['epoch'],50)
        self.assertEqual(report['reference'],'ref')
        damaged = good.copy()
        damaged[10:40] = [-100.,0.,0.,0.]
        report = self.run_comparison([good,damaged],vec)
        self.assertEqual(report['epoch'],100)
        self.assertEqual(report['rows'][1]['seconds'],1.5)
        self.assertEqual(report['rows'][1]['issues'],1)

    def test_no_reference_ties_and_unusable_outputs(self):
        good = np.tile([-20.,200.,0.,0.],(80,1))
        self.assertEqual(self.run_comparison([good,good])['status'],'similar')
        self.assertEqual(self.run_comparison([good,good],[np.ones(2),None])['status'],'similar')
        silent = np.tile([-100.,0.,0.,0.],(80,1))
        self.assertEqual(self.run_comparison([silent,silent])['status'],'weak')
        report = self.run_comparison([silent,good])
        self.assertEqual(report['epoch'],50)
        self.assertIsNone(report['reference'])

    def test_transposition_alignment_and_truncation(self):
        good = np.tile([-20.,400.,0.,0.],(80,1))
        delayed = np.vstack([np.tile([-100.,0.,0.,0.],(6,1)),good])
        report = self.run_comparison([good[:30],delayed],pitch=12,offsets=[0,-300])
        self.assertEqual(report['epoch'],50)
        self.assertEqual(report['rows'][1]['coverage'],100)
        self.assertEqual(report['rows'][0]['seconds'],2.5)

    def test_short_input_and_cancellation(self):
        with patch.object(ranking.quality,'frames',return_value=np.zeros((80,4))):
            self.assertEqual(ranking.evaluate({},None,[],[],[],4,lambda:None)['status'],'short')
        def stop():
            raise rvc.MediaInterrupted()
        with patch.object(ranking.quality,'frames',return_value=np.tile([-20.,200.,0.,0.],(80,1))):
            self.assertRaises(rvc.MediaInterrupted,ranking.evaluate,{},None,[],[],[],4,stop)
