"""Exercise training material imports without touching personal audio or running models."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'),str(ROOT/'vendor')]
import numpy as np
import training_projects as tp
from fastapi import HTTPException


class ProjectImports(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        override = patch.object(tp, 'ROOT', self.home/'training')
        override.start()
        self.addCleanup(override.stop)
        self.source = self.home/'clips'
        self.source.mkdir()
        self.wave = self.source/'春.wav'
        self.samples = np.sin(np.arange(tp.SR*4)*0.04).astype('float32')*.1
        with wave.open(str(self.wave), 'wb') as fp:
            fp.setparams((1, 2, tp.SR, 0, 'NONE', 'NONE'))
            fp.writeframes((self.samples*32767).astype('<i2').tobytes())

    def update(self, source=None, key=None):
        data = dict(name='训练项目', role='春', source=source)
        return tp.update(data, lambda _:self.source, lambda _:dict(state='done'), key)

    def test_same_pcm_fills_only_missing_text(self):
        sub = self.source/'nested'
        sub.mkdir()
        (sub/'bad.wav').write_bytes(b'broken')
        folder = dict(kind='folder', folder=str(self.source))
        result = self.update(folder)
        key = result['project']['id']
        self.assertEqual(tp.projects()[0]['missing'], 1)
        sidecar = self.wave.with_suffix('.txt')
        sidecar.write_text('おはよう', 'utf-8-sig')
        result = self.update(folder, key)
        self.assertEqual((result['duplicates'], result['filled'], result['added']), (1, 1, 0))
        sidecar.write_text('違う', 'utf8')
        result = self.update(folder, key)
        self.assertEqual(result['conflicts'], 1)
        self.assertEqual(result['project']['clips'][0]['text'], 'おはよう')
        self.assertEqual(len(list((tp.directory(key)/'clips').glob('*.wav'))), 1)

    def test_rvc_import_ignores_unreadable_transcript(self):
        self.wave.with_suffix('.txt').write_bytes(b'\xff')
        source = dict(kind='folder',folder=str(self.source))
        with self.assertRaises(HTTPException):
            self.update(source)
        clip, = self.update(dict(source,audioOnly=True))['project']['clips']
        self.assertEqual(clip['text'],'')

    def test_bad_recording_does_not_partially_append(self):
        key = self.update()['project']['id']
        bad = self.source/'broken.wav'
        bad.write_bytes(b'broken')
        with self.assertRaises(HTTPException):
            self.update(dict(kind='files', files=[str(self.wave), str(bad)]), key)
        self.assertEqual(tp.projects()[0]['count'], 0)
        self.assertEqual(list((tp.directory(key)/'clips').iterdir()), [])
        self.assertEqual(list(tp.ROOT.glob('.import-*')), [])

    def test_only_confirmed_matching_role_and_saved_offsets(self):
        tp.save(self.source/'request.json', dict(name='对白', start=23))
        np.save(self.source/'vox.npy', self.samples)
        row = dict(role='春', text='朝', overlap=False, decision='accept')
        changes = [{},dict(stale=True),dict(overlap=True),dict(role='夏'),dict(decision='review'),
                   dict(decision='skip'),dict(text=''),dict(end=3.95),{}]
        rows = [dict(row, id=i+1, start=i*.4, end=i*.4+.35) for i in range(len(changes))]
        for item, change in zip(rows, changes):
            item.update(change)
        tp.save(self.source/'rows.json', rows)
        result = self.update(dict(kind='project', uid='20260101_000000_000001'))
        self.assertEqual(result['added'], 1)
        clip, = result['project']['clips']
        self.assertEqual((clip['row'],clip['start'],clip['end']), (1,23,23.35))
        self.assertEqual(clip['seconds'], .49)
        audio = self.update(dict(kind='project', uid='20260101_000000_000001', audioOnly=True))
        self.assertEqual([c['row'] for c in audio['project']['clips']], [1,7])
        (self.source/'vox.npy').unlink()
        audio = tp.directory(result['project']['id'])/'clips'/(clip['id']+'.wav')
        self.assertEqual(tp.audio_info(audio)[0], clip['id'])

    def test_multilingual_import_respects_engine(self):
        tp.save(self.source/'request.json', dict(name='对白', start=0, asrLanguage='auto'))
        np.save(self.source/'vox.npy', self.samples)
        rows = [dict(id=i+1, role='春', text=text, language=lang, start=i, end=i+.8,
                     overlap=False, decision='accept')
                for i, (lang, text) in enumerate([('en','morning'),('ja','おはよう'),('und','未标注')])]
        tp.save(self.source/'rows.json', rows)
        source = dict(kind='project', uid='20260101_000000_000001')
        self.assertEqual([c['language'] for c in self.update(source)['project']['clips']], ['ja'])
        result = self.update(dict(source, audioOnly=True))
        self.assertEqual([c['language'] for c in result['project']['clips']], ['en','ja','und'])

    def test_invalid_paths_and_names(self):
        for key in ['..', 'a', '20260101_000000_000001']:
            with self.assertRaises(HTTPException):
                tp.directory(key)
        for value in ['', '   ', 'a'*81, None]:
            with self.assertRaises(HTTPException):
                tp.field(value, '名称')
        with self.assertRaises(HTTPException):
            self.update(dict(kind='files', files=['relative.wav']))
        self.assertFalse(tp.projects())
