"""LoRA option validation, dataset snapshots and result integrity, CPU only."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]
from fastapi import HTTPException
import training_lora as fit
import training_projects as projects
from common import save

PARAMS = dict(steps=10, rank=16, accumulation=1, seed=0, rate=.0001, interval=2)


class RoleTraining(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.root = Path(sandbox.name)
        for obj,key,folder in [(projects,'ROOT','training'),(fit.tts,'VOICES','voices')]:
            override = patch.object(obj,key,self.root/folder)
            override.start()
            self.addCleanup(override.stop)
        self.uid=projects.update(dict(name='测试',role='春'),None,None)['project']['id']
        self.task='b'*32
        self.run=fit.run_path(self.uid,self.task)

    def test_options(self):
        self.assertEqual(fit.parameters(PARAMS),PARAMS)
        for change in [dict(steps=1),dict(rank=10),dict(rank=True),dict(accumulation=0),
                       dict(rate=float('nan')),dict(seed=-1),dict(interval=-2),dict(steps=40000)]:
            with self.assertRaises(HTTPException):
                fit.parameters({**PARAMS,**change})

    def test_snapshot(self):
        clips=[dict(state=state,label='demo',text='テスト',id=str(i)*64,length=2,trimStart=1,trimEnd=3)
               for i,state in enumerate(['ready','missing','broken','ready','excluded','review'])]
        with patch.object(fit,'review',return_value=dict(clips=clips)),patch.object(fit.training_env,'resolve',return_value={'version':'v4.1'}),patch.object(fit,'check_environment',return_value='key'):
            job=fit.prepare(self.uid,dict(PARAMS,name=' 春 '))
            self.assertEqual(job['trainingId'],self.uid)
            self.assertEqual(job['request']['version'],'v4.1')
            clips[0]['text']='changed'
            rows=job['request']['clips']
            self.assertEqual(len(rows),2)
            self.assertEqual(rows[0],dict(text='テスト',id='0'*64,start=1,end=3))
            clips[0]['state']='excluded'
            with self.assertRaises(HTTPException):
                fit.prepare(self.uid,dict(PARAMS,name='春'))

    def test_resume_rejects_modified_state(self):
        self.assertEqual(fit.checkpoint(self.run),0)
        path=self.run/'checkpoints'/'checkpoint_0000002'
        path.mkdir(parents=True)
        files={}
        for name in ['trainer_state.pt','adapter_config.json','adapter_model.safetensors']:
            (path/name).write_bytes(b'test')
            files[name]=fit.digest(path/name)
        save(self.run/'resume.json',dict(step=2,files=files))
        self.assertEqual(fit.checkpoint(self.run),2)
        (path/'trainer_state.pt').write_bytes(b'changed')
        with self.assertRaises(HTTPException):
            fit.checkpoint(self.run)

    def test_publish_requires_verified_final_and_is_idempotent(self):
        with self.assertRaises(HTTPException):
            fit.publish(self.uid,self.task)
        with self.assertRaises(HTTPException):
            fit.run_path(self.uid,'../data')
        dest=self.run/'checkpoints'/'checkpoint_final'
        dest.mkdir(parents=True)
        file=dest/'adapter_model.safetensors'
        file.write_bytes((2).to_bytes(8,'little')+b'{}')
        save(dest/'adapter_config.json',dict(peft_type='LORA'))
        save(dest/'voice.json',dict(base=dict(id='v5-small')))
        save(self.run/'result.json',dict(name='春',params=PARAMS,count=2,sha=fit.digest(file),state='done',passed=True))
        voice=fit.publish(self.uid,self.task)
        self.assertEqual(voice,fit.publish(self.uid,self.task))
        self.assertEqual(voice['base'],'v5-small')
        published = [v for v in fit.tts.records(fit.tts.VOICES) if not v.get('builtin')]
        self.assertEqual([v['id'] for v in published], [voice['id']])
        file.write_bytes(b'bad')
        with self.assertRaises(HTTPException):
            fit.publish(self.uid,self.task)
