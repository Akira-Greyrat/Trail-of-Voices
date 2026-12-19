"""Offline checks of non-destructive transcript diagnostics."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]
from fastapi import HTTPException
import training_quality as quality
import training_review as review
import training_projects as projects
import training_asr as asr


def row(text='テストです', length=1, state='ready', **values):
    return dict(text=text,length=length,state=state,**values)


class QualityTests(unittest.TestCase):
    def test_spoken_characters(self):
        self.assertEqual(quality.character_count('<soft>あの、</soft> え？[short pause]'),3)
        self.assertEqual(quality.character_count('［laughs］ ！？\n …'),0)
        self.assertEqual(quality.character_count('今日は２０２６年'),8)

    def test_group_sizes_and_exclusions(self):
        rows = [row() for _ in range(18)]+[row('あ'),row('hello',language='en')]
        rows += [row(' '),row('[pause]'),row(length=.999),row(length=30.01),
                 row(state='excluded'),row(state='broken')]
        summary = quality.analyze(rows,quality.DEFAULT_RULES)
        self.assertEqual(summary['count'],20)
        self.assertEqual(summary['pending'],0)
        self.assertEqual(sum(summary['spans']),24)
        self.assertTrue(all('pace' not in c for c in rows[20:]))

    def test_median_and_flags(self):
        clips = [row() for _ in range(17)]+[row('あ'),row('い'*10),row('ん',rateReviewed=True)]
        stats = quality.analyze(clips,quality.DEFAULT_RULES)
        self.assertEqual(stats['groups'][0]['median'],5)
        self.assertEqual([stats['pending'],stats['reviewed']],[2,1])
        self.assertEqual([c['pace']['flag'] for c in clips[-3:]],['slow','fast','slow'])
        self.assertTrue(all(c['state']=='ready' for c in clips))
        self.assertEqual(quality.analyze(clips,dict(slow=.1,fast=3))['pending'],0)

    def test_rule_validation(self):
        for value in [None,True,0,1,float('inf'),float('nan'),'1.5']:
            with self.assertRaises(HTTPException):
                quality.rules(dict(slow=.2, fast=value))
            with self.assertRaises(HTTPException):
                quality.rules(dict(slow=value, fast=2))


class ProjectQualityTests(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        override = patch.object(projects,'ROOT',Path(sandbox.name).resolve())
        override.start()
        self.addCleanup(override.stop)
        record = projects.update(dict(name='test',role='role'),None,None)['project']
        self.key = record['id']
        self.folder = projects.directory(self.key)
        self.clip = 'a'*64
        with wave.open(str(self.folder/'clips'/(self.clip+'.wav')),'wb') as fp:
            fp.setparams((1,2,projects.SR,0,'NONE','NONE'))
            fp.writeframes(b'\x00\x12'*projects.SR*3)
        record['clips']=[dict(id=self.clip,text='手動',seconds=3,verified=True)]
        projects.save(self.folder/'project.json',record)

    def read(self):
        return projects.load(self.folder/'project.json')

    def edit(self,**options):
        change = dict(text='手動',trimStart=0,trimEnd=3,verified=True,excluded=False,revision=0)
        return review.edit(self.key,self.clip,{**change,**options})['clips'][0]

    def test_rules_and_confirmation(self):
        review.set_rules(self.key,dict(fast=2.5,slow=.4))
        self.assertEqual(self.read()['paceRules'],dict(fast=2.5,slow=.4))
        self.assertNotIn('quality',self.read())
        self.assertTrue(self.edit(reviewPace=True)['rateReviewed'])
        self.assertNotIn('rateReviewed',self.edit(revision=1,trimEnd=2))
        self.assertTrue(self.edit(revision=2,reviewPace=True)['rateReviewed'])
        self.assertNotIn('rateReviewed',self.edit(revision=3,text='修正'))

    @patch.object(asr,'environment',return_value={})
    def test_comparison_never_changes_training_text(self,env):
        with self.assertRaises(ValueError):
            asr.prepare(self.key,compare=True)
        targets = asr.prepare(self.key,self.clip,compare=True)['request']['targets']
        self.assertEqual(asr.merge(self.key,targets,{self.clip:'機械'},compare=True),1)
        clip = review.review(self.read())['clips'][0]
        self.assertEqual((clip['text'],clip['suggestion'],clip['state']),('手動','機械','ready'))
        self.assertNotIn('suggestion',self.edit(revision=0,dismissSuggestion=True))
        self.assertEqual(self.read()['clips'][0]['text'],'手動')
        self.assertEqual(asr.merge(self.key,targets,{self.clip:'上書き'},compare=True),0)

    @patch.object(asr,'environment',return_value={})
    def test_suggestion_needs_confirmation(self,env):
        targets = asr.prepare(self.key,self.clip,compare=True)['request']['targets']
        asr.merge(self.key,targets,{self.clip:'初稿'},compare=True)
        saved = self.edit(text='初稿',verified=False,dismissSuggestion=True)
        self.assertEqual(saved['state'],'review')
        self.assertEqual(saved['machine'],'初稿')
        self.assertNotIn('suggestion',saved)
        self.assertEqual(self.edit(revision=1,text='初稿')['state'],'ready')

    @patch.object(asr,'environment',return_value={})
    def test_manual_edit_while_comparing(self,env):
        targets = asr.prepare(self.key,self.clip,compare=True)['request']['targets']
        self.edit(text='新的手动台词')
        self.assertEqual(asr.merge(self.key,targets,{self.clip:'旧结果'},compare=True),0)
        self.assertNotIn('suggestion',self.read()['clips'][0])
