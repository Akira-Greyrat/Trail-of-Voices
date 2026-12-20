from pathlib import Path
import io
import json
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]
from fastapi import HTTPException
import training_checkpoints as cp
import training_projects as projects
import training_lora as fit
from common import save


class Checkpoints(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        override = patch.object(projects,'ROOT',Path(sandbox.name).resolve())
        override.start()
        self.addCleanup(override.stop)
        self.key = projects.update(dict(name='test',role='A'),None,None)['project']['id']
        self.run = 'a'*32
        self.work = cp.run_path(self.key,self.run)
        self.mid = 'checkpoint_0000002'
        for step, entry in ((2,self.mid),(3,cp.FINAL)):
            folder = self.work/'checkpoints'/entry
            folder.mkdir(parents=True)
            for name in cp.REQUIRED:
                (folder/name).write_bytes(b'abc')
            save(folder/'complete.json',dict(step=step,files={name:3 for name in cp.REQUIRED}))
        save(self.work/'result.json',dict(step=3,state='done',passed=True,
                                         sha=cp.digest(folder/cp.WEIGHTS)))

    def test_curve_resume_partial_line_and_outlier(self):
        path = self.work/'train.log'
        path.write_bytes(b'noise\nTRAIN_CHECK {"step":1,"loss":0.3}\nTRAIN_CHECK {"step":2,"loss":0.4}')
        self.assertEqual(cp.metrics(self.work),[(1,.3)])
        with path.open('ab') as f:
            f.write(b'\nTRAIN_CHECK {"step":1}\nTRAIN_CHECK {"step":2,"loss":0.25}\n')
        self.assertEqual(cp.metrics(self.work),[(1,.3),(2,.25)])
        with path.open('a') as f:
            for i in range(3,30001):
                print('TRAIN_CHECK',json.dumps(dict(step=i,loss=7 if i==4502 else .5)),file=f)
        points = cp.metrics(self.work)
        self.assertLessEqual(len(points),400)
        self.assertIn((4502,7),points)
        self.assertEqual(points[-1],(30000,.5))

    def test_cleanup(self):
        folder = self.work/'checkpoints'/self.mid
        for name in ('..',cp.FINAL,'../checkpoint_final','invalid'):
            with self.assertRaises(HTTPException):
                cp.cleanup(self.work,name)
        extra = folder/'extra.txt'
        extra.touch()
        with self.assertRaises(HTTPException):
            cp.cleanup(self.work,self.mid)
        self.assertTrue(extra.exists())
        extra.unlink()
        save(self.work/'resume.json',dict(step=2))
        released = cp.cleanup(self.work,self.mid)
        self.assertGreater(released['released'],9)
        self.assertFalse(folder.exists())
        self.assertFalse((self.work/'resume.json').exists())
        self.assertEqual(len(cp.details(self.work)['items']),1)

    def test_protect_unfinished_and_modified_final(self):
        (self.work/'checkpoints'/cp.FINAL/cp.WEIGHTS).write_bytes(b'xyz')
        with self.assertRaises(HTTPException):
            cp.cleanup(self.work,self.mid)
        (self.work/'result.json').unlink()
        with self.assertRaises(HTTPException):
            cp.cleanup(self.work,self.mid)
        self.assertTrue((self.work/'checkpoints'/self.mid).exists())

    def test_comparison_validates_paths_and_seed(self):
        for a,b,seed in [(self.mid,self.mid,0),('../x',cp.FINAL,1),('base',cp.FINAL,-1)]:
            with self.assertRaises(HTTPException):
                cp.prepare(self.key,self.run,dict(a=a,b=b,seed=seed,text='text'))
        with self.assertRaises(HTTPException):
            cp.sample(self.work,'../x','a')

    def test_eta_uses_only_measured_steps(self):
        session = object.__new__(fit.Session)
        session.work = self.work
        session.info = dict(python='python',script=self.work/'infer.py')
        session.env = {}
        session.report = {}
        session.cancelled = False
        save(self.work/'spec.json',dict(params=dict(steps=10)))
        with patch.object(fit.subprocess,'Popen') as start, patch.object(fit.time,'monotonic',side_effect=[300,302]):
            worker = start.return_value
            worker.stdout = io.StringIO('TRAIN_CHECK {"step":1,"loss":0.8}\n'
                                        'TRAIN_CHECK {"step":2,"loss":0.5}\n')
            worker.wait.return_value = 1
            with self.assertRaises(ValueError):
                session.execute()
        self.assertEqual(session.progress['etaSeconds'],16)
        self.assertEqual(session.progress['loss'],.5)

    def test_publish_rejects_changed_weights(self):
        save(self.work/'hashes.json',{self.mid:'wrong'})
        with self.assertRaises(HTTPException):
            cp.publish_step(self.work,self.mid)
        with self.assertRaises(HTTPException):
            cp.publish_step(self.work,'../x')

    def test_cancel_does_not_replace_previous_pair(self):
        save(self.work/'pair.json',dict(attempt='prior'))
        task = dict(request=dict(a='base',b=cp.FINAL),attempt='20260101_000000_000001')
        with patch.object(cp,'validate',return_value=(self.work,{'version':'v4.1'},{})),patch.object(cp.tts_session,'Session') as worker:
            session = cp.Session(task)
            session.cancel()
            self.assertEqual(session.wait()['state'],'stopped')
            worker.assert_called_once_with({'version':'v4.1'},'v4.1')
            worker.return_value.run.assert_not_called()
            worker.return_value.close.assert_called_once()
        self.assertEqual(cp.details(self.work)['pair']['attempt'],'prior')
