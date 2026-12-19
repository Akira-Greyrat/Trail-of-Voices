"""Exercise the chapter pipeline without a GPU or downloads."""
from pathlib import Path
import os
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
import books
from common import save
import tts


class BookTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        engine = dict(ready=True, version='v5', model='v5', paths=dict(v5=root/'model', codec=root/'codec'))
        for f in engine['paths'].values():
            f.touch()
        for obj in (patch.object(books, 'ROOT', root), patch.object(tts.engine, 'inspect', return_value=engine)):
            obj.start()
            self.addCleanup(obj.stop)
        self.c = books.chapter('第 1 章')
        self.c['lead'] = .12
        self.c['lines'] = [dict(id=str(i)*32, text='はい。', role='葵', gap=.4, seed=24, style='', pin='')
                           for i in (1, 2)]
        self.b = dict(id=tts.uid(), revision=1, title='test', chapters=[self.c],
                      roles={'葵':dict(voice='base', style='', steps=40, scale=1)})
        self.folder = root/self.b['id']
        self.folder.mkdir()
        books.write(self.b)

    def render(self, spec):
        job = tts.prepare_job(spec['request'], tts.engine.inspect())
        task = dict(spec, attempt=tts.uid())
        books.attach(task, job)
        folder = job['destination']
        folder.mkdir(parents=True)
        with wave.open(str(folder/'sample.wav'), 'wb') as out:
            out.setparams((1, 2, 48000, 0, 'NONE', ''))
            out.writeframes(bytes(96000))
        save(folder/'info.json', dict(job['record'], id=task['attempt']))
        self.assertTrue(books.completed(task))
        return task['attempt']

    def test_excerpt_is_not_a_take_and_expires_separately(self):
        req = dict(chapter=self.c['id'], text='はい', role='葵',
                   params=dict(voice='base', seed=17, steps=8))
        attempt = self.render(books.excerpt_spec(self.b, req))
        temp = self.folder/'excerpts'/attempt
        books.prune_excerpts(self.b['id'])
        self.assertTrue((temp/'sample.wav').exists())
        self.assertEqual(books.inventory(self.b['id'], self.c['id']), {})
        _, planned = books.plan(self.b, self.c, [])
        self.assertEqual(len(planned), 2)
        self.render(planned[0])
        os.utime(temp, (1000000000, 1000000000))
        books.prune_excerpts(self.b['id'])
        self.assertFalse(temp.exists())
        takes = books.inventory(self.b['id'], self.c['id'])
        clip = takes[self.c['lines'][0]['id']][0]
        self.assertEqual((clip['frames'], clip['rate']), (48000, 48000))
        req['params']['seed'] = -1
        with self.assertRaises(HTTPException):
            books.excerpt_spec(self.b, req)

    def test_duplicate_lines_edit_during_queue_and_restore(self):
        status, specs = books.plan(self.b, self.c, [])
        self.assertNotEqual(specs[0]['audioKey'], specs[1]['audioKey'])
        live = [dict(spec, state='queued') for spec in specs]
        self.assertEqual(books.plan(self.b, self.c, live)[1], [])
        first, second = self.c['lines']
        first['text'] = 'こんにちは。'
        self.render(specs[0])
        statuses, todo = books.plan(self.b, self.c, live)
        self.assertEqual(len(todo), 1)
        self.assertEqual(statuses[first['id']]['current'], '')
        self.assertEqual(statuses[second['id']]['pending'], 'queued')
        self.assertEqual(len(statuses[first['id']]['takes']), 1)
        with self.assertRaises(HTTPException):
            books.mix(self.folder, self.c, statuses)
        first['text'] = 'はい。'
        self.assertEqual(books.plan(self.b, self.c, live)[1], [])

    def test_mix_and_pause_only(self):
        for spec in books.plan(self.b, self.c, [])[1]:
            self.render(spec)
        def mix():
            statuses, todo = books.plan(self.b, self.c, [])
            self.assertEqual(todo, [])
            return self.folder/'exports'/books.mix(self.folder, self.c, statuses)
        old = mix()
        self.c['lines'][0]['gap'] = .12
        new = mix()
        self.assertNotEqual(old, new)
        self.assertEqual(mix(), new)
        with wave.open(str(new/'chapter.wav')) as wav:
            self.assertEqual(wav.getnframes(), 126720)
        srt = (new/'chapter.srt').read_text('utf8')
        self.assertIn('00:00:01,240 --> 00:00:02,240', srt)

    def test_changed_asset_cannot_write_to_old_cache(self):
        spec = books.plan(self.b, self.c, [])[1][0]
        tts.engine.inspect()['paths']['codec'].write_bytes(b'changed')
        with self.assertRaises(HTTPException):
            self.render(spec)

    def test_bound_roles_only_and_pin_checks(self):
        first, second = self.c['lines']
        second['role'] = '蓮'
        status, specs = books.plan(self.b, self.c, [])
        self.assertEqual(len(specs), 1)
        self.assertEqual(status[second['id']]['reason'], '未分配音色')
        first['pin'] = self.render(specs[0])
        self.b['roles']['葵']['style'] = 'new'
        self.assertEqual(books.plan(self.b, self.c, [])[0][first['id']]['current'], first['pin'])
        first['text'] = '別の言葉'
        self.assertFalse(books.plan(self.b, self.c, [])[0][first['id']]['current'])

    def test_reject_invalid_paths_revisions_and_duplicate_ids(self):
        for key in ('../', 'bad'):
            with self.assertRaises(HTTPException):
                books.read(key)
        with self.assertRaises(HTTPException) as stale:
            books.read(self.b['id'], 0)
        self.assertEqual(stale.exception.status_code, 409)
        req = dict(self.b, chapter=self.c['id'], name='章', lead=0, lines=self.c['lines'])
        req['lines'][1]['id'] = req['lines'][0]['id']
        with self.assertRaises(HTTPException):
            books.update(self.b, req)

    def test_legacy_take_and_inheritance(self):
        specs = books.plan(self.b, self.c, [])[1]
        legacy = self.render(specs[0])
        book = books.read(self.b['id'])
        chapter = book['chapters'][0]
        first, second = chapter['lines']
        states, jobs = books.plan(book, chapter, [])
        self.assertEqual(states[first['id']]['current'], legacy)
        first['params'] = dict(cfgText=3, seed=24)
        book['roles'] = books.editable_roles(book)
        book.update(defaults=dict(cfgText=7, steps=12, seed=17))
        book['roles']['葵']['steps'] = 40
        states, jobs = books.plan(book, chapter, [])
        self.assertEqual(states[first['id']]['current'], legacy)
        self.assertEqual(len(jobs), 1)
        req = jobs[0]['request']
        self.assertEqual((req['cfgText'], req['steps'], req['seed']), (7, 40, 17))
        second['params'] = dict(describe=True, voiceCaption='低い声', seconds=2.5, cfgVoice=4)
        req = books.plan(book, chapter, [])[1][0]['request']
        self.assertEqual((req['voiceCaption'],req['seconds'],req['cfgVoice']), ('低い声',2.5,4))
        self.assertFalse(req['voice'])

    def test_markers_and_effect_only_subtitles(self):
        first, second = self.c['lines']
        first['text'] = '[sigh]'
        second['text'] = '<soft>はい。</soft>[short pause][注]'
        jobs = books.plan(self.b, self.c, [])[1]
        self.assertEqual(jobs[1]['request']['text'], second['text'])
        for job in jobs:
            self.render(job)
        states, _ = books.plan(self.b, self.c, [])
        folder = self.folder/'exports'/books.mix(self.folder, self.c, states)
        srt = (folder/'chapter.srt').read_text('utf8')
        self.assertEqual(srt,'1\n00:00:01,520 --> 00:00:02,520\nはい。[注]\n')
        second['text'] = '<soft>はい。'
        states,jobs = books.plan(self.b,self.c,[])
        self.assertIn('标记',states[second['id']]['reason'])
        self.assertEqual(jobs,[])

    def test_reference_replacement_and_scope_limits(self):
        wav = self.folder/'ref.wav'
        wav.write_bytes(b'test')
        first, second = self.c['lines']
        second['params'] = dict(references=[str(wav)])
        jobs = books.plan(self.b,self.c,[])[1]
        self.render(jobs[0])
        self.render(jobs[1])
        wav.write_bytes(b'changed')
        self.assertEqual([job['lineId'] for job in books.plan(self.b,self.c,[])[1]], [second['id']])
        for bad in [dict(cfgTag=14),dict(seconds=.2),dict(seed=1.1),dict(references=['../ref.wav'])]:
            with self.assertRaises(HTTPException):
                books.settings(bad)

    def test_upgrade_book_once_with_original_preserved(self):
        original = (self.folder/'book.json').read_bytes()
        take = self.render(books.plan(self.b, self.c, [])[1][0])
        b = books.read(self.b['id'])
        req = dict(b, chapter=self.c['id'], name='章', lead=0, lines=self.c['lines'], defaults={})
        req['roles'] = books.editable_roles(b)
        books.update(b, req)
        self.assertEqual((self.folder/'book.before-061.json').read_bytes(), original)
        self.assertEqual(books.plan(b, b['chapters'][0], [])[0]['1'*32]['current'], take)
        req['defaults']['scale'] = 1.2
        books.update(b, req)
        self.assertEqual((self.folder/'book.before-061.json').read_bytes(), original)
        req.pop('defaults')
        with self.assertRaises(HTTPException):
            books.update(b, req)
