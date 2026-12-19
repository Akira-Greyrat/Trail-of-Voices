"""Exercise the production coordinator, using a small resident inference fixture."""
import threading
import time
import unittest
from types import SimpleNamespace

import test_tts_session as fixtures
from desktop_tasks import DesktopExecutor, generation_specs, project_spec, preload_spec
from unittest.mock import patch
from task_queue import TaskQueue
import tts


class QueueTests(unittest.TestCase):
    def setUp(self):
        fixtures.ResidentTests.setUp(self)
        self.root = tts.OUTPUTS.parent
        self.path = self.root/'tasks.sqlite3'
        self.lock = threading.RLock()
        self.server = SimpleNamespace(project=lambda uid: self.root/uid)
        self.open()

    def open(self):
        self.queue = TaskQueue(self.path, self.lock, DesktopExecutor(self.server))
        self.addCleanup(self.queue.db.close)
        self.addCleanup(self.queue.shutdown)

    def restart(self):
        self.queue.shutdown()
        self.queue.db.close()
        self.open()

    def wait_for(self, condition):
        until = time.monotonic()+15
        while not condition(self.queue.snapshot()):
            self.assertLess(time.monotonic(), until, self.queue.snapshot())
            time.sleep(.025)
        return self.queue.snapshot()

    def add(self, *lines):
        return self.queue.submit(generation_specs(dict(lines=list(lines), style='soft', seed=17)))

    def test_preload_reuse_without_history(self):
        q=self.queue
        q.control('hold')
        key,=q.submit([preload_spec('v5')])
        with self.assertRaises(ValueError):
            q.submit([preload_spec('v5')])
        self.restart()
        q=self.queue
        q.control('continue')
        snap=self.wait_for(lambda s:len(s['recent'])==1)
        self.assertEqual(snap['resident'],'v5')
        self.assertEqual(snap['recent'][0]['id'],key)
        self.assertIsNone(snap['lastDone'])
        self.assertFalse(tts.OUTPUTS.exists())
        first=tts.session.proc
        self.add('first')
        self.wait_for(lambda s:len(s['recent'])==2)
        self.assertTrue(tts.records(tts.OUTPUTS)[0]['reused'])
        self.assertIs(tts.session.proc,first)
        q.submit([preload_spec('v5-int8')])
        snap=self.wait_for(lambda s:len(s['recent'])==3)
        self.assertEqual(snap['resident'],'v5-int8')
        self.assertIsNotNone(first.poll())
        self.assertEqual(len(tts.records(tts.OUTPUTS)),1)
        self.assertEqual(snap['lastDone'],tts.records(tts.OUTPUTS)[0]['id'])

    def test_batch_and_priority_persist_without_moving_other_items(self):
        q=self.queue
        q.control('hold')
        a,=self.add('alone')
        b,c=self.add('second','third')
        key=q.snapshot()['pending'][1]['batchId']
        q.control('batchHigh',key)
        q.control('first',a)
        q.control('batchPause',key)
        self.restart()
        q=self.queue
        items=q.snapshot()['pending']
        self.assertEqual([t['id'] for t in items],[b,c,a])
        self.assertEqual([t['state'] for t in items],['paused','paused','queued'])
        group=q.history(groups=True)['items'][0]
        self.assertEqual((group['paused'],group['high']),(2,2))
        q.control('batchResume',key)
        q.control('batchNormal',key)
        q.control('high',c)
        self.assertEqual([t['id'] for t in q.snapshot()['pending']],[c,a,b])
        q.control('batchCancel',key)
        self.assertEqual([t['id'] for t in q.snapshot()['pending']],[a])
        self.assertEqual([t['id'] for t in q.history(batch=key)['items']],[b,c])

    def test_batch_retry_skips_done_and_cancelled(self):
        q=self.queue
        q.control('hold')
        a,b,c=q.submit(generation_specs(dict(lines=['hello','error','stop'],batchName='序章')))
        key=q.snapshot()['pending'][0]['batchId']
        q.control('cancel',c)
        q.control('continue')
        self.wait_for(lambda s:len(s['recent'])==3)
        q.control('hold')
        self.assertEqual(q.history(search='序章',state='error')['items'][0]['id'],b)
        self.assertEqual(q.history(groups=True,search='序章')['items'][0]['done'],1)
        self.assertIn('outputId',q.history(state='done')['items'][0])
        q.control('batchRetry',key)
        self.assertEqual([t['id'] for t in q.snapshot()['pending']],[b])
        self.assertEqual(q.history()['total'],2)
        self.assertEqual(len(tts.records(tts.OUTPUTS)),1)
        with self.assertRaises(ValueError):
            q.control('batchRetry',key)

    def test_batch_interrupt_respects_other_work(self):
        q=self.queue
        a,b=self.add('wait','tail')
        state=self.wait_for(lambda s:s.get('percent')==50)
        key=state['batchId']
        x,=self.add('other')
        q.control('batchPause',key)
        self.wait_for(lambda s:s['recent'] and s['state']=='idle')
        self.assertEqual(q.snapshot()['recent'][0]['id'],x)
        self.assertEqual(q.history(groups=True)['items'][0]['paused'],2)
        q.control('batchCancel',key)
        self.assertEqual(q.history(batch=key,state='stopped')['total'],2)

    def test_paged_history_can_retry_beyond_recent(self):
        q=self.queue
        q.control('hold')
        ids=self.add(*['old '+str(i) for i in range(65)])
        q.control('batchCancel',q.snapshot()['pending'][0]['batchId'])
        self.assertEqual(len(q.snapshot()['recent']),50)
        self.assertEqual(len(q.history(page=4)['items']),5)
        self.assertEqual(q.history(search='OLD 64')['total'],1)
        self.assertNotIn('request',q.history()['items'][0])
        old=next(i for i in ids if i not in [r['id'] for r in q.snapshot()['recent']])
        q.control('retry',old)
        self.assertEqual(q.snapshot()['pending'][0]['id'],old)

    def test_pruning_keeps_whole_batches_and_live_members(self):
        q=self.queue
        q.control('hold')
        a,b=self.add('early','late')
        batch=q.snapshot()['pending'][0]['batchId']
        q.control('cancel',a)
        for i in range(6):
            group=self.add(*[str(i)]*200)
            q.control('batchCancel',q.snapshot()['pending'][-1]['batchId'])
        self.assertEqual(q.history(batch=batch)['total'],2)
        self.assertEqual(q.history()['total'],1001)
        self.assertFalse(q.history(search='early')['items'][0].get('request'))
        self.assertTrue(q.contains(b))
        q.control('cancel',b)
        self.assertEqual(q.history(batch=batch)['total'],2)

    def test_legacy_jobs_are_not_artificially_grouped(self):
        q=self.queue
        q.control('hold')
        keys=q.submit([generation_specs(dict(text=t))[0] for t in ('one','two')])
        self.restart()
        self.assertEqual(self.queue.history(groups=True)['total'],0)
        self.queue.control('high',keys[1])
        self.assertEqual(self.queue.snapshot()['pending'][0]['id'],keys[1])

    def test_guard_preserves_order_and_only_checks_cold_load(self):
        with patch.object(tts,'GUARD',True), patch.object(tts.env,'gpu_stats',return_value={'free':100}) as stats:
            a,b=self.add('first','second')
            snap=self.wait_for(lambda s:s['held'])
            self.assertEqual([x['id'] for x in snap['pending']],[a,b])
            self.assertIn('可用显存',snap['reason'])
            self.assertIsNone(tts.session)
            self.assertFalse(snap['recent'])
            stats.return_value={'free':4096}
            self.queue.control('continue')
            snap=self.wait_for(lambda s:len(s['recent'])==2)
            self.assertEqual(stats.call_count,2)
            self.assertEqual(snap['recent'][0]['id'],b)
            self.assertEqual(snap['resident'],'v5')

    def test_cancel_only_blocked_preload_releases_hold(self):
        with patch.object(tts,'GUARD',True),patch.object(tts.env,'gpu_stats',return_value={'free':1}):
            key,=self.queue.submit([preload_spec('v5')])
            self.wait_for(lambda s:s['held'])
            snap=self.queue.control('cancel',key)
            self.assertFalse(snap['held'])
            self.assertFalse(snap['reason'])
            self.assertEqual(snap['waiting'],0)

    def test_cancel_during_preload(self):
        ready=threading.Event()
        resume=threading.Event()
        original=tts.Session.preload
        def slow(worker):
            ready.set()
            resume.wait(5)
            return original(worker)
        with patch.object(tts.Session,'preload',slow):
            key,=self.queue.submit([preload_spec('v5')])
            self.assertTrue(ready.wait(5))
            self.queue.control('cancel',key)
            resume.set()
            snap=self.wait_for(lambda s:len(s['recent'])==1)
        self.assertEqual(snap['recent'][0]['state'],'stopped')
        self.assertIsNone(tts.session)
        self.assertFalse(tts.OUTPUTS.exists())

    def test_idle_pressure_release_and_settings(self):
        with patch.object(tts,'GUARD',False),patch.object(tts,'IDLE_SECONDS',600),patch.object(tts.env,'change') as change:
            with self.assertRaises(tts.HTTPException):
                tts.set_policy(0,True)
            self.queue.submit([preload_spec('v5')])
            self.wait_for(lambda s:s['resident'] and s['state']=='idle')
            old=tts.expiry
            tts.set_policy(5,True)
            change.assert_called_once_with(modelIdleMinutes=5,modelMemoryGuard=True)
            self.assertLessEqual(tts.model_policy()['remaining'],300)
            old.function()
            self.assertEqual(tts.resident(),'v5')
            with patch.object(tts.env,'gpu_stats',return_value={'free':200}):
                tts.expiry.function()
            self.assertIsNone(tts.session)
            self.assertIn('512',tts.model_policy()['releaseNote'])

    def test_persist_order_hold_reuse(self):
        q=self.queue
        q.control('hold')
        a,b,c=self.add('first','second','third')
        q.control('first',c)
        q.control('down',a)
        q.control('pause',b)
        self.restart()
        q=self.queue
        self.assertTrue(q.snapshot()['held'])
        self.assertEqual([x['id'] for x in q.snapshot()['pending']],[c,b,a])
        self.assertNotIn('request',q.snapshot()['pending'][0])
        q.control('continue')
        snap=self.wait_for(lambda s:len(s['recent'])==2)
        self.assertEqual([t['id'] for t in snap['recent']],[a,c])
        self.assertEqual(snap['pending'][0]['state'],'paused')
        q.control('resume',b)
        self.wait_for(lambda s:len(s['recent'])==3)
        info=tts.records(tts.OUTPUTS)
        self.assertEqual([r['text'] for r in info],['second','first','third'])
        self.assertTrue(info[0]['reused'])
        self.assertEqual(info[0]['style'],'soft')
        self.assertEqual(info[0]['seed'],17)
        self.restart()
        self.assertFalse(self.queue.snapshot()['waiting'])
        self.assertEqual(len(self.queue.snapshot()['recent']),3)

    def test_pause_cancel_shutdown(self):
        q=self.queue
        a,b=self.add('wait','tail')
        self.wait_for(lambda s:s.get('percent')==50)
        q.control('hold')
        q.control('pause',a)
        self.wait_for(lambda s:s['state']=='idle' and s['waiting']==2)
        q.control('cancel',b)
        q.control('resume',a)
        q.control('continue')
        self.wait_for(lambda s:s.get('percent')==50)
        self.add('queued')
        self.restart()
        q=self.queue
        self.assertTrue(q.snapshot()['held'])
        self.assertEqual(q.snapshot()['waiting'],2)
        q.control('cancelAll')
        self.assertEqual(q.snapshot()['waiting'],0)
        self.assertEqual([t['state'] for t in q.snapshot()['recent']],['stopped']*3)
        self.assertFalse(tts.records(tts.OUTPUTS))

    def test_failed_retry_and_cancel_isolation(self):
        a,b=self.add('error','wait')
        self.wait_for(lambda s:s['recent'] and s.get('percent')==50)
        q=self.queue
        with self.assertRaises(ValueError):
            q.control('cancel',a)
        self.assertEqual(q.snapshot()['id'],b)
        q.control('cancel',b)
        self.wait_for(lambda s:len(s['recent'])==2)
        q.control('retry',a)
        snap=self.wait_for(lambda s:len(s['recent'])==2)
        self.assertEqual(snap['recent'][0]['state'],'error')
        self.assertEqual(snap['recent'][0]['id'],a)

    def test_out_of_memory_pauses_remaining_work(self):
        from unittest.mock import patch
        with patch.object(tts,'synthesize',side_effect=RuntimeError('CUDA out of memory')):
            self.add('large','next')
            snap=self.wait_for(lambda s:s['held'])
        self.assertIn('显存',snap['reason'])
        self.assertEqual(snap['waiting'],1)
        self.assertEqual(snap['recent'][0]['state'],'error')
        self.queue.control('continue')
        self.assertEqual(self.wait_for(lambda s:len(s['recent'])==2)['recent'][0]['state'],'done')

    def test_cancel_and_retry_only_current_project_revision(self):
        job=self.root/'20260101_010101_111111'
        job.mkdir()
        tts.save(job/'request.json',dict(clean=True,name='片段'))
        self.queue.control('hold')
        spec=project_spec(job,'process')
        with self.assertRaises(ValueError):
            self.queue.submit([spec,spec])
        self.assertFalse(self.queue.snapshot()['waiting'])
        key,=self.queue.submit([spec])
        self.queue.control('cancel',key)
        self.queue.control('retry',key)
        self.queue.control('cancelAll')
        tts.save(job/'status.json',dict(taskId='newer',state='done'))
        with self.assertRaises(ValueError):
            self.queue.control('retry',key)

    def test_queue_capacity_and_history_retention(self):
        q = self.queue
        q.control('hold')
        batch = generation_specs(dict(lines=['a'] * 200))
        q.submit(batch)
        q.submit(batch)
        with self.assertRaises(ValueError):
            q.submit(batch[:101])
        self.assertEqual(q.snapshot()['waiting'], 400)
        q.submit(batch[:100])
        self.restart()
        self.assertEqual(self.queue.snapshot()['waiting'], 500)
        self.queue.control('cancelAll')
        self.restart()
        state = self.queue.snapshot()
        self.assertEqual(state['waiting'], 0)
        self.assertEqual(len(state['recent']), 50)
        self.assertTrue(all(t['state'] == 'stopped' for t in state['recent']))

    def test_crash_reconciliation(self):
        q=self.queue
        q.control('hold')
        a,b=self.add('complete','lost')
        q.shutdown()
        with q.db:
            for key in [a,b]:
                q.db.execute("UPDATE tasks SET state='running',attempt=? WHERE id=?",(key,key))
        output=tts.OUTPUTS/a
        output.mkdir(parents=True)
        (output/'info.json').write_text('{}')
        self.restart()
        snap=self.queue.snapshot()
        self.assertEqual(snap['recent'][0]['state'],'done')
        self.assertEqual(snap['pending'][0]['state'],'paused')
        self.assertEqual(snap['pending'][0]['id'],b)

    def test_crashed_project_keeps_checkpoint_hint_on_restart_and_retry(self):
        job = self.root/'20260101_010101_111111'
        job.mkdir()
        tts.save(job/'request.json',dict(clean=True,name='片段'))
        q = self.queue
        q.control('hold')
        key, = q.submit([project_spec(job,'process')])
        q.shutdown()
        with q.db:
            q.db.execute("UPDATE tasks SET state='running',attempt='worker1' WHERE id=?", (key,))
        tts.save(job/'resume.json',dict(task=key,stage='asr',done=2,total=4))
        self.restart()
        q = self.queue
        item = q.snapshot()['pending'][0]
        self.assertEqual(item['state'], 'paused')
        self.assertIn('2 / 4', item['msg'])
        self.assertEqual(tts.load(job/'status.json')['msg'], item['msg'])
        q.control('cancel',key)
        q.control('retry',key)
        self.assertIn('2 / 4', q.snapshot()['pending'][0]['msg'])
        self.assertEqual(q.snapshot()['pending'][0]['id'], key)

    def test_project_and_speech_share_one_worker(self):
        job=self.root/'20260101_010101_111111'
        job.mkdir()
        tts.save(job/'request.json',dict(clean=True,name='片段'))
        def start_worker(folder,kind,attempt):
            self.assertEqual(len(tts.records(tts.OUTPUTS)),1)
            self.assertFalse(tts.running())
            tts.unload()
            tts.save(folder/'status.json',dict(state='done',msg='导出完成',attempt=attempt))
            return SimpleNamespace(wait=lambda:0)
        self.server.start_worker=start_worker
        q=self.queue
        q.control('hold')
        a,=self.add('before')
        b,=q.submit([project_spec(job,'process')])
        with self.assertRaises(ValueError):
            q.submit([project_spec(job,'process')])
        c,=self.add('after')
        q.control('continue')
        items=self.wait_for(lambda s:len(s['recent'])==3)['recent']
        self.assertEqual([x['id'] for x in items],[c,b,a])
        self.assertEqual([x['state'] for x in items],['done']*3)
        self.assertFalse(tts.records(tts.OUTPUTS)[0]['reused'])

if __name__=='__main__':
    unittest.main()
