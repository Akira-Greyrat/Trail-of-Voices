"""Offline quality, clipping and queue result isolation."""
import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]
import numpy as np
from fastapi import HTTPException
import training_asr as asr
import training_projects as tp
import training_review as review


class TestReview(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        override = patch.object(tp, 'ROOT', self.home/'training')
        override.start()
        self.addCleanup(override.stop)
        self.key = tp.update(dict(name='Test',role='demo'), None, None)['project']['id']
        self.folder = tp.directory(self.key)
        self.clip = 'a'*64
        self.audio = self.folder/'clips'/(self.clip+'.wav')
        # Five seconds with normal, quiet, full scale and silent portions.
        with wave.open(str(self.audio), 'wb') as fp:
            fp.setparams((1,2,tp.SR,0,'NONE','NONE'))
            for level in [3000,3000,50,32767,0]:
                fp.writeframes(np.full(tp.SR,level,dtype='<i2').tobytes())
        self.record = tp.load(self.folder/'project.json')
        self.record['clips']=[dict(id=self.clip,label='demo.wav',kind='local',text='',seconds=5)]
        tp.save(self.folder/'project.json',self.record)
        self.edit = dict(text='こんにちは',trimStart=0,trimEnd=2,revision=0,verified=False,excluded=False)

    def change(self, **patch):
        return review.edit(self.key, self.clip, {**self.edit,**patch})['clips'][0]

    def read(self):
        return review.review(tp.load(self.folder/'project.json'))['clips'][0]

    def test_non_destructive_cuts_and_exclusion(self):
        original = self.audio.read_bytes()
        self.assertEqual(self.read()['state'],'missing')
        self.assertEqual(self.change()['state'],'ready')
        with self.assertRaises(HTTPException):
            self.change(text='stale')
        self.assertEqual(self.change(revision=1,excluded=True)['state'],'excluded')
        full = self.change(revision=2,trimEnd=5)
        self.assertEqual(full['length'],5)
        self.assertEqual(full['state'],'review')
        self.assertIn('疑似削波',full['problems'])
        self.assertEqual(original,self.audio.read_bytes())

    def test_flags_and_missing_file(self):
        self.assertIn('音量偏低',self.change(trimStart=2,trimEnd=3)['problems'])
        self.assertIn('过短',self.change(revision=1,trimEnd=.5)['problems'])
        ok = self.change(revision=2,trimEnd=.5,verified=True)
        self.assertEqual(ok['state'],'ready')
        self.audio.unlink()
        self.assertEqual(self.read()['state'],'broken')
        self.assertEqual(self.change(revision=3,excluded=True)['state'],'excluded')

    def test_invalid_ranges_and_silence_rejected(self):
        for start,end in [(-1,2),(3,2),(1,6),(2,2.01),(float('nan'),4),(4,5)]:
            with self.assertRaises(HTTPException):
                self.change(trimStart=start,trimEnd=end,verified=True)
        self.assertEqual(self.read()['revision'],0)

    @patch.object(asr,'environment',return_value={})
    def test_automatic_text_needs_confirmation(self, _):
        targets = asr.prepare(self.key)['request']['targets']
        self.assertEqual(asr.merge(self.key,targets,{self.clip:'機械'}),1)
        draft = self.read()
        self.assertEqual(draft['state'],'review')
        self.assertEqual(draft['machine'],'機械')
        self.assertEqual(self.change(revision=1,verified=True)['state'],'ready')
        with self.assertRaises(ValueError):
            asr.prepare(self.key)

    @patch.object(asr,'environment',return_value={})
    def test_stale_tasks_skip_manual_edits_even_if_empty(self, _):
        original = asr.prepare(self.key)['request']['targets']
        self.change(text='',trimStart=.5)
        self.assertEqual(asr.merge(self.key,original,{self.clip:'old draft'}),0)
        selected = asr.prepare(self.key)['request']['targets']
        self.assertEqual(selected[0]['start'],.5)
        self.change(revision=1,text='手動')
        self.assertEqual(asr.merge(self.key,selected,{self.clip:'old draft'}),0)
        self.assertEqual(self.read()['text'],'手動')
