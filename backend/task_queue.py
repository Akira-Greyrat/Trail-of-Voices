"""Single-consumer desktop queue. Only validated work is persisted.

All mutations use the same reentrant lock as the project API. Executors start
under that lock and return a wait function, which always runs outside it.
"""
import json
import logging
import sqlite3
import threading
import time
from uuid import uuid4

LIVE = ('running', 'queued', 'paused')
LABEL = {'queued': '等待处理', 'paused': '已暂停',
         'stopped': '已取消', 'running': '正在准备', 'done': '已完成'}


class TaskQueue:
    def __init__(self, path, mutex, executor):
        self.cv = threading.Condition(mutex)
        self.backend = executor
        self.closing = False
        self.fault = ''
        self.blocked_by = None
        self.reason = ''
        self.revision = 0
        self.last_done = None
        self.completions = {'done': 0, 'error': 0}
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=3)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS tasks(
              id TEXT PRIMARY KEY, seq INTEGER NOT NULL, state TEXT NOT NULL,
              spec TEXT NOT NULL, msg TEXT NOT NULL, updated REAL NOT NULL,
              attempt TEXT, intent TEXT
            );
            CREATE INDEX IF NOT EXISTS task_order ON tasks(state, seq);
            CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value INTEGER);
        """)
        row = self.db.execute("SELECT value FROM settings WHERE key='held'").fetchone()
        self.held = bool(row and row[0])
        with self.cv, self.db:
            for task in self._rows("state='running'"):
                if self.backend.completed(task):
                    self._set(task, 'done')
                else:
                    self._set(task, task['intent'] or 'paused', '上次运行中断，等待继续'
                              if not task['intent'] else None)
            # No surprise GPU activity when opening a restored workstation.
            if self._rows("state='queued'"):
                self._hold(True, '已恢复上次未完成的任务，请点击「继续队列」。')
        self._publish()
        self.thread = threading.Thread(target=self._loop, name='workstation', daemon=True)
        self.thread.start()

    def _rows(self, where='1', args=(), order='seq'):
        sql = 'SELECT * FROM tasks WHERE ' + where + ' ORDER BY ' + order
        return [dict(json.loads(r['spec']), **{k:r[k] for k in r.keys() if k!='spec'})
                for r in self.db.execute(sql, args)]

    def _live(self):
        pending = self._rows("state IN ('queued','running','paused')")
        return sorted(pending, key=lambda t: -t.get('priority',0))

    def _publish(self):
        self.revision += 1
        self.live = self._live()
        self.recent = self._rows("state IN ('done','error','stopped')", order='updated DESC LIMIT 50')
        self.backend.sync(self.live)

    def lookup(self, key):
        with self.cv:
            return next(iter(self._rows('id=?', (key,))), None)

    def contains(self, key):
        with self.cv:
            return bool(self.db.execute('SELECT 1 FROM tasks WHERE id=?',(key,)).fetchone())

    def project(self, uid):
        return next((t for t in self.live if t.get('project') == uid), None)

    def _set(self, task, state, msg=None, attempt=None):
        msg = msg or LABEL.get(state, state)
        if state in ('queued','paused','error','stopped') and task.get('attempt') and task.get('project'):
            checkpoint = self.backend.checkpoint(task)
            if checkpoint:
                msg += ' · ' + checkpoint
        self.db.execute('UPDATE tasks SET state=?,msg=?,updated=?,intent=NULL,attempt=? WHERE id=?',
                        (state, msg, time.time(), attempt or task.get('attempt'), task['id']))

        return msg

    def _hold(self, value, reason=''):
        self.db.execute("INSERT OR REPLACE INTO settings VALUES ('held',?)", (int(value),))
        self.held = value
        self.reason = reason
        self.blocked_by = None

    def _ready(self):
        if self.closing or self.fault:
            raise ValueError(self.fault or '程序正在关闭')

    def _check_unique(self, spec):
        if spec['kind'] in ('cover_run','lyrics') and any(
                t.get('songKey')==spec.get('songKey') and
                (t['kind']=='cover_run' or (spec['kind']=='cover_run' and t['kind']=='lyrics'))
                for t in self.live):
            raise ValueError('该歌曲已有自动翻唱或识别任务')
        if spec['kind']=='lyrics' and any(t['kind']=='lyrics' and t['songKey']==spec['songKey'] for t in self.live):
            raise ValueError('此歌曲已有歌词识别任务')
        if spec.get('trainingId') and any(t.get('trainingId')==spec['trainingId'] for t in self.live):
            raise ValueError('该项目已有训练、试听或转写任务')
        if spec['kind']=='training_check' and any(t['kind']=='training_check' for t in self.live):
            raise ValueError('队列中已有训练检查')
        if spec['kind']=='preload' and any(t['kind']=='preload' and t['model']==spec['model'] for t in self.live):
            raise ValueError('该模型已在预加载队列中')

    def submit(self, specs):
        with self.cv:
            self._ready()
            if not specs or len(specs) + len(self.live)>500:
                raise ValueError('队列最多容纳 500 项')
            seq = self.db.execute('SELECT coalesce(max(seq),0) FROM tasks').fetchone()[0]
            ids = []
            with self.db:
                seen={t.get('project') for t in self.live}
                for spec in specs:
                    self._check_unique(spec)
                    if spec.get('project') and spec['project'] in seen:
                        raise ValueError('该项目已有未结束的任务')
                    seen.add(spec.get('project'))
                    key = uuid4().hex
                    ids.append(key)
                    seq += 1
                    self.db.execute('INSERT INTO tasks VALUES (?,?,?,?,?,?,NULL,NULL)',
                                    (key,seq,'queued',json.dumps(spec,ensure_ascii=False,allow_nan=False),
                                     LABEL['queued'],time.time()))
            self._publish()
            self.cv.notify()
            return ids

    def _interrupt(self, item, target):
        if item['intent']:
            if target=='stopped':
                self.db.execute("UPDATE tasks SET intent='stopped' WHERE id=?",(item['id'],))
            return
        self.db.execute('UPDATE tasks SET intent=? WHERE id=?', (target,item['id']))
        self.backend.interrupt(item)

    def _priority(self, tasks, value):
        self.db.executemany("UPDATE tasks SET spec=json_set(spec,'$.priority',?) WHERE id=?",
                            [(value,t['id']) for t in tasks])

    def _retry(self, tasks):
        if len(self.live)+len(tasks)>500:
            raise ValueError('队列最多容纳 500 项，未添加任何重试任务')
        for task in tasks:
            self._check_unique(task)
            self.backend.validate_retry(task)
        seq = self.db.execute('SELECT max(seq) FROM tasks').fetchone()[0]
        for i,task in enumerate(tasks,1):
            self.db.execute('UPDATE tasks SET seq=? WHERE id=?',(seq+i,task['id']))
            self._set(task,'queued')

    def _interrupt_many(self, tasks, target):
        for t in tasks:
            if t['state']!='running':
                self._set(t,target)
        if any(t['id']==self.blocked_by for t in tasks):
            self._hold(bool(self.db.execute("SELECT 1 FROM tasks WHERE state='queued' LIMIT 1").fetchone()))
        for t in tasks:
            if t['state']=='running':
                self._interrupt(t,target)

    def _batch(self, op, key):
        if not isinstance(key,str) or not key:
            raise ValueError('未选择批次')
        items=self._rows("json_extract(spec,'$.batchId')=?", (key,), "json_extract(spec,'$.lineNo')")
        live=[t for t in items if t['state'] in LIVE]
        if op=='batchRetry':
            selected=[t for t in items if t['state']=='error']
            if selected:
                self._retry(selected)
                return
        elif op=='batchResume':
            selected=[t for t in live if t['state']=='paused']
            if selected:
                for t in selected:
                    self._set(t,'queued')
                return
        elif op in ('batchCancel','batchPause'):
            selected=[t for t in live if op=='batchCancel' or t['state']!='paused']
            if selected:
                self._interrupt_many(selected,'stopped' if op=='batchCancel' else 'paused')
                return
        elif op in ('batchHigh','batchNormal') and live:
            self._priority(live, int(op=='batchHigh'))
            return
        raise ValueError('该批次没有符合条件的任务，请刷新后重试')

    def control(self, op, key=None):
        with self.cv:
            self._ready()
            waiting = [t for t in self.live if t['state']!='running']
            with self.db:
                if op in ('hold','continue'):
                    self._hold(op=='hold')
                elif op.startswith('batch'):
                    self._batch(op,key)
                elif op=='cancelAll':
                    for task in self.live:
                        if task['state']=='running':
                            self._interrupt(task,'stopped')
                        else:
                            self._set(task,'stopped')
                    self._hold(False)
                else:
                    task = next(iter(self._rows('id=?',(key,))),None) if isinstance(key,str) else None
                    if not task:
                        raise ValueError('任务不存在，请刷新后重试')
                    state = task['state']
                    if op=='retry' and state in ('error','stopped'):
                        self._retry([task])
                    elif op in ('high','normal') and task in waiting:
                        self._priority([task],int(op=='high'))
                    elif op=='resume' and state=='paused':
                        self._set(task,'queued')
                    elif op in ('cancel','pause') and state in LIVE:
                        target='paused' if op=='pause' else 'stopped'
                        self._interrupt_many([task],target)
                    elif op in ('first','up','down') and task in waiting:
                        waiting=[t for t in waiting if t.get('priority',0)==task.get('priority',0)]
                        index=waiting.index(task)
                        dest={'first':0,'up':max(0,index-1),'down':min(len(waiting)-1,index+1)}[op]
                        slots=[t['seq'] for t in waiting]
                        waiting.insert(dest,waiting.pop(index))
                        self.db.executemany('UPDATE tasks SET seq=? WHERE id=?',
                                            [(seq,t['id']) for seq,t in zip(slots,waiting) if seq!=t['seq']])
                    else:
                        raise ValueError('任务状态已变化，当前操作不可用')
                self._trim()
            self._publish()
            self.cv.notify()
            return self.snapshot()

    @staticmethod
    def public(t):
        item = {k:v for k,v in t.items() if k not in ('request','seq','intent','attempt','folder')}
        if t['kind']=='tts' and t['state']=='done' and not t.get('bookId') and not t.get('readerKey'):
            item['outputId']=t.get('attempt')
        if t.get('excerpt') and t['state']=='done':
            item['excerptId']=t.get('attempt')
        return item

    def history(self, page=1, search='', state='', batch='', groups=False):
        # Only send public metadata for the visible page, never serialized requests or paths.
        with self.cv:
            size=20
            page=max(1,min(page,100000))
            pattern=search.strip().lower()[:500]
            if groups:
                sql="""SELECT json_extract(spec,'$.batchId') AS batchId,
                       json_extract(spec,'$.batchName') AS batchName,
                       json_extract(spec,'$.voiceName') AS voiceName,
                       max(updated) AS updated, count(*) AS total,
                       sum(state='running') AS running, sum(state='paused') AS paused,
                       sum(state='queued') AS queued, sum(state='done') AS done,
                       sum(state='error') AS error, sum(state='stopped') AS stopped,
                       sum(state IN ('queued','running','paused') AND
                           coalesce(json_extract(spec,'$.priority'),0)=1) AS high
                       FROM tasks WHERE json_extract(spec,'$.batchId') IS NOT NULL
                       GROUP BY batchId ORDER BY (running+paused+queued>0) DESC,updated DESC"""
                items=[dict(r) for r in self.db.execute(sql)
                       if pattern in (r['batchName']+' '+r['voiceName']).lower()]
                page=min(page,max(1,(len(items)+size-1)//size))
                return dict(items=items[(page-1)*size:page*size],page=page,total=len(items),size=size)

            where=["json_extract(spec,'$.batchId')=?" if batch else "state IN ('done','error','stopped')"]
            args=[batch] if batch else []
            if state:
                where.append('state=?')
                args.append(state)
            if pattern:
                fields=['$.request.text','$.text','$.batchName','$.voiceName','$.label','$.model']
                where.append('('+' OR '.join("instr(lower(json_extract(spec,'"+f+"')),?)>0" for f in fields)+')')
                args.extend([pattern]*len(fields))
            clause=' AND '.join(where)
            total=self.db.execute('SELECT count(*) FROM tasks WHERE '+clause,args).fetchone()[0]
            page=min(page,max(1,(total+size-1)//size))
            order="json_extract(spec,'$.lineNo')" if batch else 'updated DESC,seq DESC'
            rows=self._rows(clause,args+[size,(page-1)*size],order+' LIMIT ? OFFSET ?')
            return dict(items=[dict(self.public(t),text=t.get('request',{}).get('text',t['text']))
                               for t in rows],page=page,total=total,size=size)

    def snapshot(self):
        with self.cv:
            current=next((t for t in self.live if t['state']=='running'),None)
            waiting=[self.public(t) for t in self.live if t['state']!='running']
            state={'state':'idle','msg':self.fault}
            if current:
                state=self.public(current)
                state.update(self.backend.progress(current))
                if current['intent']:
                    state.update(cancelling=True,msg='正在暂停' if current['intent']=='paused' else '正在取消')
            return dict(state,completions=self.completions.copy(),pending=waiting,waiting=len(waiting),held=self.held,reason=self.reason,
                        recent=[self.public(t) for t in self.recent],revision=self.revision,
                        resident=self.backend.resident(),lastDone=self.last_done,fault=self.fault)

    def _loop(self):
        try:
            self._dispatch()
        except Exception:
            logging.exception('Task queue stopped')
            with self.cv:
                self.fault='队列存储异常，已停止调度。请检查磁盘和日志后重启'
                self.held=True

    def _dispatch(self):
        while True:
            with self.cv:
                self.cv.wait_for(lambda: self.closing or (not self.held and
                                  any(t['state']=='queued' for t in self.live)))
                if self.closing:
                    return
                item=next(t for t in self.live if t['state']=='queued')
                attempt=self.backend.new_attempt()
                with self.db:
                    self._set(item,'running',attempt=attempt)
                self._publish()
                item=next(t for t in self.live if t['state']=='running')
                try:
                    wait=self.backend.start(item)
                except Exception as exc:
                    self._finish(item, 'error', str(getattr(exc,'detail',exc)))
                    continue
            try:
                result=wait()
            except Exception as exc:
                logging.exception('Task worker failed')
                result={'state':'error','msg':str(exc)}
            with self.cv:
                self._finish(item,result['state'],result.get('msg'))

    def _finish(self,item,state,msg):
        current=next(t for t in self.live if t['id']==item['id'])
        if state=='done':
            if item['kind']=='tts' and not item.get('bookId') and not item.get('readerKey'):
                self.last_done=item['attempt']
        elif current['intent']:
            state,msg=current['intent'],None
        elif state=='blocked':
            state='queued'
        else:
            state='error'
            msg=msg or '处理失败，请查看任务日志'
        with self.db:
            if state=='queued' and msg:
                self._hold(True,msg)
                self.blocked_by = item['id']
                msg='等待释放显存'
            if state=='error' and any(term in str(msg).lower() for term in
                    ('out of memory','not enough memory','bad allocation','显存不足','内存不足','winerror 1455')):
                self._hold(True,'内存或显存不足，已暂停后续任务。释放资源后再继续。')
            message = self._set(current,state,msg)
            self._trim()
        if state in self.completions:
            self.completions[state] += 1
        self._publish()
        self.backend.finish(item,state,message)
        self.cv.notify_all()

    def _trim(self):
        # Retain at least the newest 1,000 results. Never split a batch or prune a live one.
        cutoff=self.db.execute("""SELECT updated FROM tasks WHERE state IN ('done','stopped','error')
                                  ORDER BY updated DESC LIMIT 1 OFFSET 999""").fetchone()
        if cutoff:
            self.db.execute("""DELETE FROM tasks WHERE coalesce(json_extract(spec,'$.batchId'),id) IN (
                SELECT coalesce(json_extract(spec,'$.batchId'),id) AS group_id FROM tasks
                GROUP BY group_id HAVING max(updated) < ? AND
                sum(state IN ('running','queued','paused'))=0)""",(cutoff[0],))

    def shutdown(self):
        with self.cv:
            if self.closing:
                return
            self.closing=True
            with self.db:
                for t in self.live:
                    if t['state']=='running':
                        self._interrupt(t,'queued')
            self._publish()
            self.cv.notify_all()
        self.thread.join(timeout=12)
