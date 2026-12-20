"""Bulk training edits and persistent diagnostics in temporary projects."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
import numpy as np
import training_projects as projects
import training_review as review
import training_analysis as analysis
import training_lora


class TrainingBatch(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = patch.object(projects, 'ROOT', Path(temp.name)/'training')
        root.start()
        self.addCleanup(root.stop)
        self.record = projects.update(dict(name='Test', role='demo'), None, None)['project']
        self.key = self.record['id']
        self.folder = projects.directory(self.key)
        self.file = self.folder/'project.json'
        for i in range(6):
            key = str(i)*64
            self.record['clips'].append(dict(id=key, label=str(i), kind='local',
                text='朝です。' if i else '', seconds=1.5, machine='朝です。', trimStart=.1))
            with wave.open(str(review.audio_path(self.folder, key)), 'wb') as fp:
                fp.setparams((1, 2, projects.SR, 0, 'NONE', 'NONE'))
                fp.writeframes(np.full(projects.SR*3//2, 1000+i, dtype='<i2').tobytes())
        projects.save(self.file, self.record)

    def request(self, action):
        project = projects.load(self.file)
        return dict(action=action, updated=project['updated'],
                    clips=[dict(id=c['id'],revision=c.get('revision',0)) for c in project['clips']])

    def test_confirm_exclude_restore_preserves_draft_and_cuts(self):
        review.audio_path(self.folder, '2'*64).unlink()
        result = review.batch(self.key, self.request('confirm'))
        self.assertEqual((result['changed'],result['skipped']), (4,2))
        before = [c['state'] for c in result['project']['clips']]
        self.assertEqual(before[:3], ['missing','ready','broken'])
        self.assertEqual(review.batch(self.key, self.request('exclude'))['changed'], 6)
        self.assertEqual(review.batch(self.key, self.request('confirm'))['changed'], 0)
        restored = review.batch(self.key, self.request('restore'))['project']['clips']
        self.assertEqual([c['state'] for c in restored], before)
        self.assertTrue(all(c['trimStart']==.1 for c in restored))
        self.assertTrue(review.audio_path(self.folder, '1'*64).exists())
        self.assertNotIn('rms', projects.load(self.file)['clips'][1])

    def test_atomic_and_stale(self):
        req = self.request('exclude')
        for key, value in [('revision',1), ('id','9'*64), ('id','0'*64)]:
            bad = self.request('exclude')
            bad['clips'][-1][key]=value
            with self.assertRaises(HTTPException):
                review.batch(self.key, bad)
            self.assertEqual(projects.load(self.file), self.record)
        review.batch(self.key, self.request('confirm'))
        with self.assertRaises(HTTPException):
            review.batch(self.key, req)
        with self.assertRaisesRegex(HTTPException, '素材已发生变化'):
            training_lora.prepare(self.key, dict(updated=req['updated'],clipIds=[],name='test',
                steps=2,rank=8,rate=.0001,interval=1,accumulation=1,seed=1))

    def test_levels_survive_memory_cache_clear(self):
        review.review(self.record)
        review.measure.cache_clear()
        with patch.object(review, 'measure', wraps=review.measure) as measure:
            review.review(self.record)
            measure.assert_not_called()
            self.record['clips'][0]['trimStart']=.2
            review.review(self.record)
            self.assertEqual(measure.call_count, 1)

    def test_only_changed_features_recomputed(self):
        record = review.batch(self.key, self.request('confirm'))['project']
        def scan():
            return json.loads(list(analysis.scan(self.folder,record))[-1])['result']
        with patch.object(analysis,'local_python',return_value=self.folder/'python.exe'), patch.object(
                analysis,'speaker_model') as model, patch.object(analysis,'vector',
                return_value=np.ones(192)/np.sqrt(192)) as vector, patch.object(
                analysis,'transcribe_phones',side_effect=lambda exe,texts: [['a'] for _ in texts]) as g2p:
            self.assertEqual(scan()['hits'], {'voice':0,'phones':0})
            self.assertEqual(scan()['hits'], {'voice':6,'phones':5})
            self.assertEqual(model.call_count, 1)
            self.assertEqual(vector.call_count, 6)
            self.assertEqual(g2p.call_count, 1)
            record['clips'][1]['text']='テスト'
            self.assertEqual(scan()['hits'], {'voice':6,'phones':4})
            self.assertEqual(g2p.call_args.args[1],('テスト',))
            record['clips'][2]['trimStart']=.2
            self.assertEqual(scan()['hits'], {'voice':5,'phones':5})
            self.assertEqual(vector.call_count, 7)
