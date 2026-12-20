"""Exercise the chapter pipeline without a GPU or downloads."""
from pathlib import Path
import os
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import FastAPI, HTTPException
import books
import pronunciation as lex
from common import save
import tts


class BookTest(unittest.TestCase):
    def test_bookmark_tracks_line_across_edits_without_changing_the_script(self):
        app = FastAPI()
        books.install(app, threading.Lock(), None, None, None)
        routes = {r.name: r.endpoint for r in app.routes}
        key, cid = self.b['id'], self.c['id']
        req = dict(line=self.c['lines'][1]['id'], offset=1, align=.1)
        routes['bookmark'](key, cid, req)
        self.assertEqual(books.read(key), self.b)
        self.assertEqual(routes['catalog']()[0]['progress'], dict(chapter=cid, index=1))
        for bad in (dict(offset=-1), dict(align=1.1), dict(line='e'*32), dict(signature='../')):
            with self.assertRaises(HTTPException):
                routes['bookmark'](key, cid, {**req, **bad})
        self.c['lines'].reverse()
        self.assertEqual(books.reading_mark(self.b)['index'], 0)
        self.c['lines'].pop(0)
        self.assertEqual(books.reading_mark(self.b)['offset'], 0)
        self.assertEqual(books.reading_mark(self.b)['line'], self.c['lines'][0]['id'])
        self.c['lines'].clear()
        self.assertIsNone(books.reading_mark(self.b))

    def test_reader_preferences(self):
        app = FastAPI()
        books.install(app, threading.Lock(), None, None, None)
        update = next(r.endpoint for r in app.routes if r.name == 'preferences')
        with patch.object(books, 'DATA', self.folder):
            save(self.folder / 'reader.json', {'chapter': True, 'size': -1, 'extra': True})
            opts = books.reader_preferences()
            self.assertTrue(opts['chapter'])
            self.assertEqual(opts['size'], books.READER_DEFAULTS['size'])
            self.assertNotIn('extra', opts)
            update(dict(paged=True, vertical=True, font='kai', theme='night', leading=2.2, left=0))
            expected = update(dict(chapter=False, status=True, progressive=False, speed=1.5))
            self.assertEqual(expected['speed'], 1.5)
            self.assertFalse(expected['progressive'])
            self.assertTrue(expected['vertical'])
            self.assertTrue(expected['paged'])
            self.assertEqual(expected['left'], 0)
            for bad in [dict(speed=True), dict(speed=3), dict(speed=1.11), dict(size=True), dict(leading=4), dict(top=-1), dict(theme='bad'),
                        dict(font=[]), dict(status=1), dict(right=float('nan')), dict(other=True)]:
                with self.assertRaises(HTTPException):
                    update(bad)
            self.assertEqual(books.reader_preferences(), expected)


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
        if 'spokenText' in spec['request']:
            lex.apply(job, spec['request']['spokenText'])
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

    def test_partial_reader_preserves_indices_and_requires_complete_export(self):
        app = FastAPI()
        books.install(app, threading.Lock(), None, None, None)
        routes = {r.name: r.endpoint for r in app.routes}
        self.c['lines'].extend(dict(self.c['lines'][0], id=str(i)*32) for i in range(3,7))
        books.write(self.b)
        key, cid = self.b['id'], self.c['id']
        with patch.object(books, 'DATA', self.folder):
            result = routes['reader'](key, cid)
            self.assertEqual((result['missing'], result['path'], result['cueLines']), (6, '', []))
            jobs = books.plan(self.b,self.c,[])[1]
            self.render(jobs[1])
            one = routes['reader'](key, cid)
            self.assertEqual(one['cueLines'], [1])
            self.assertEqual(one['missing'], 5)
            self.assertEqual(one['cues'], [[0, 1]])
            self.assertEqual([x['voiced'] for x in one['lines']], [False,True,False,False,False,False])
            self.render(jobs[4])
            two = routes['reader'](key, cid)
            self.assertEqual(two['cueLines'], [1,4])
            self.assertEqual(two['cues'], [[0,1],[1.4,2.4]])
            self.assertNotEqual(two['path'], one['path'])
            self.assertEqual(routes['reader'](key, cid)['path'], two['path'])
            with self.assertRaises(HTTPException):
                books.mix(self.folder, self.c, books.plan(self.b,self.c,[])[0])

    def test_dictionary_keeps_source_and_queued_readings(self):
        from desktop_tasks import generation_specs
        a, b = self.c['lines']
        a['text'] = '<soft>小鳥遊</soft>[sigh]さん'
        book = self.b['id']
        path = self.folder / 'rules.json'
        with patch.dict(os.environ, VOICE_STUDIO_PREVIEW='067'), patch.object(lex, 'STORE', path):
            _, specs = books.plan(self.b, self.c, [])
            old = [self.render(spec) for spec in specs]
            shared = [dict(word='小鳥遊', kana='たかなし', enabled=True)]
            local = [dict(word='小鳥遊', kana='コトリ', enabled=True)]
            save(path, {'revision':1,'global':shared,'books':{book:local}})
            status, specs = books.plan(self.b, self.c, [])
            self.assertEqual(len(specs), 1)
            self.assertEqual(status[b['id']]['current'], old[1])
            self.assertEqual(specs[0]['request']['spokenText'], '<soft>コトリ</soft>[sigh]さん')
            self.assertEqual(specs[0]['request']['text'], a['text'])
            batch = generation_specs(dict(lines=[a['text'], b['text']]))
            self.assertIn('たかなし', batch[0]['request']['spokenText'])
            self.assertNotIn('spokenText', batch[1]['request'])
            pair = generation_specs(dict(lines=['小鳥遊']*2, seed=12), comparison=lex.snapshot(book))
            self.assertNotIn('spokenText', pair[0]['request'])
            self.assertEqual(pair[1]['request']['spokenText'], 'コトリ')
            save(path, {'revision':1,'global':shared,'books':{}})
            alt = self.render(specs[0])
            status, specs = books.plan(self.b, self.c, [])
            self.assertEqual(len(specs), 1)
            self.assertEqual(len(status[a['id']]['takes']), 2)
            a['pin'] = alt
            status, specs = books.plan(self.b, self.c, [])
            self.assertEqual(specs, [])
            sig = books.mix(self.folder, self.c, status)
            srt = (self.folder / 'exports' / sig / 'chapter.srt').read_text('utf8')
            self.assertIn('小鳥遊さん', srt)
            self.assertNotIn('コトリ', srt)
            a['pin'] = ''
            path.unlink()
            status, _ = books.plan(self.b, self.c, [])
            self.assertEqual(status[a['id']]['current'], old[0])

    def test_readings_priority_protection_validation(self):
        def rule(word, kana, enabled=True):
            return dict(word=word, kana=kana, enabled=enabled)
        shared = lex.validate([rule('日','ひ'), rule('日本','にほん'),rule('にほん','ホン'),
                               rule('sigh','あ'),rule('soft','い')])
        local = [rule('日', 'にち'),rule('日本','やまと', False)]
        self.assertEqual(lex.compile_rules(dict(shared=shared,local=local))('日本'), 'にち本')
        convert = lex.compile_rules(dict(shared=shared,local=[]))
        self.assertEqual(convert('<soft>日本</soft>[sigh]日'), '<soft>にほん</soft>[sigh]ひ')
        for rows in [[shared[0]]*2, [rule('日','hi')], [rule('[sigh]','あ')]]:
            with self.assertRaises(HTTPException):
                lex.validate(rows)
        with self.assertRaises(HTTPException):
            lex.apply({}, 'あ'*501)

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

    def test_import_mixed_chapter_and_restore(self):
        original, other = [self.render(spec) for spec in books.plan(self.b, self.c, [])[1]]
        src = self.folder / '葵.wav'
        with wave.open(str(src), 'wb') as out:
            out.setparams((2, 2, 16000, 0, 'NONE', ''))
            out.writeframes(bytes(4 * 16000 * 31))
        row = self.c['lines'][0]
        req = dict(revision=self.b['revision'], chapter=self.c['id'], line=row['id'], path=str(src))
        result = books.import_recording(self.b['id'], req, threading.Lock())
        chapter = books.read(self.b['id'])['chapters'][0]
        take = result['id']
        self.assertEqual(chapter['lines'][0]['pin'], take)
        src.unlink()
        statuses, tasks = books.plan(self.b, chapter, [])
        self.assertFalse(tasks)
        self.assertEqual(statuses[row['id']]['current'], take)
        self.assertEqual(len(statuses[row['id']]['takes']), 2)
        self.assertEqual(statuses[self.c['lines'][1]['id']]['current'], other)
        mixed = self.folder / 'exports' / books.mix(self.folder, chapter, statuses)
        with wave.open(str(mixed / 'chapter.wav'), 'rb') as wav:
            self.assertEqual(wav.getparams()[:4], (1, 2, 48000, round(32.92 * 48000)))
        self.assertIn('00:00:31,120', (mixed / 'chapter.srt').read_text('utf8'))
        chapter['lines'][0]['pin'] = ''
        self.assertEqual(books.plan(self.b, chapter, [])[0][row['id']]['current'], original)

        app = FastAPI()
        books.install(app, threading.Lock(), None, None, None)
        reveal = next(r.endpoint for r in app.routes if r.name == 'open_take_folder')
        with patch.object(os, 'startfile') as show:
            reveal(self.b['id'], take)
            show.assert_called_once_with(self.folder / 'audio' / take)
            with self.assertRaises(HTTPException):
                reveal(self.b['id'], '..')

    def test_version_order_uses_completion_not_task_start(self):
        spec = books.plan(self.b, self.c, [])[1][0]
        slow, fast = [self.render(spec) for _ in range(2)]
        for take, finished in ((slow, 200), (fast, 100)):
            os.utime(self.folder / 'audio' / take / 'info.json', (finished, finished))
        row = self.c['lines'][0]
        row['pin'] = fast
        status = books.plan(self.b, self.c, [])[0][row['id']]
        self.assertEqual(status['current'], fast)
        self.assertEqual([t['id'] for t in status['takes']], [slow, fast])

    def test_bad_recording_preserves_pin(self):
        row = self.c['lines'][0]
        row['pin'] = self.render(books.plan(self.b, self.c, [])[1][0])
        books.write(self.b)
        src = self.folder / 'broken.wav'
        src.write_bytes(b'bad')
        req = dict(revision=self.b['revision'], chapter=self.c['id'], line=row['id'], path=str(src))
        before = (self.folder / 'book.json').read_bytes()
        with self.assertRaisesRegex(HTTPException, '无法读取录音'):
            books.import_recording(self.b['id'], req, threading.Lock())
        self.assertEqual((self.folder / 'book.json').read_bytes(), before)
        self.assertEqual(list((self.folder / 'audio').iterdir()), [self.folder / 'audio' / row['pin']])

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

    def test_render_selection(self):
        first, second = self.c['lines']
        third = dict(second, id='3' * 32, params=dict(steps=9))
        self.c['lines'].append(third)
        self.b['roles']['葵'].update(steps=18, seed=42)
        targets = books.render_targets(dict(lines=[third['id'], first['id'], first['id']]), self.c)
        statuses, jobs = books.plan(self.b, self.c, [], targets=targets)
        self.assertEqual(list(statuses), [first['id'], third['id']])
        self.assertEqual([j['lineNo'] for j in jobs], [1, 3])
        self.assertEqual([j['request']['steps'] for j in jobs], [18, 9])
        self.assertEqual([j['request']['seed'] for j in jobs], [42, 42])
        self.render(jobs[0])
        live = [dict(jobs[1], state='queued')]
        self.assertEqual(books.plan(self.b, self.c, live, targets=targets)[1], [])
        self.assertEqual([j['lineNo'] for j in books.plan(self.b, self.c, live)[1]], [2])
        self.assertEqual(books.render_targets(dict(line=second['id']), self.c), {second['id']})
        self.assertIsNone(books.render_targets({}, self.c))
        for req in [dict(lines=[]), dict(lines=None), dict(lines='bad'), dict(lines=['f'*32]),
                    dict(lines=[first['id']], line=second['id'])]:
            with self.assertRaises(HTTPException):
                books.render_targets(req, self.c)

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

    def test_prompt_controls_are_removed_from_offline_subtitles(self):
        tags = books.control_tags(tts.engine.inspect())
        self.assertEqual(books.subtitle('[gasp][nervous]誰かいる。<whisper>静かに。</whisper>', tags, True),
                         '誰かいる。静かに。')
        self.assertEqual(books.subtitle('[sigh][hesitant]僕だよ。[short pause]ごめん。', tags, True),
                         '僕だよ。ごめん。')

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
