import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
from common import save
import cover_projects as projects
import rvc
import song


class CoverProjects(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for module, field, path in [(song,'OUTPUTS','stems'), (rvc,'OUTPUTS','takes'),
                                    (projects,'INDEX','projects.json')]:
            override = patch.object(module, field, root/path)
            override.start()
            self.addCleanup(override.stop)
        self.key = '20260102_000000_123450'
        self.song = song.OUTPUTS/self.key
        self.song.mkdir(parents=True)
        save(self.song/'info.json', dict(source='原曲.wav',duration=8))
        save(self.song/'lyrics.json', dict(lines=['test']))
        self.a = self.make(1)
        self.b = self.make(2)
        self.h = self.make(3, stem='backing')
        self.draft = dict(levels={name:0 for name in projects.LEVELS},
                          muted=dict(voice=False, instrumental=False, backing=False),
                          backingTake=self.h, toneEnabled=True, format='mp3', start=3, master=False)
        self.rev = ''

    def make(self, n, stem='lead', key=None, parent=None):
        take = self.key[:-1]+str(n)
        folder = rvc.OUTPUTS/take
        folder.mkdir(parents=True)
        save(folder/'info.json', dict(id=take, songKey=key or self.key, stem=stem,
                                      patch=dict(take=parent) if parent else None))
        (folder/'sample.wav').write_bytes(b'fixture')
        return take

    def write(self, **change):
        self.rev = projects.update(self.key, dict(revision=self.rev, **change))['revision']

    def test_named_versions_preserve_timeline_and_protect_harmony(self):
        timeline = dict(voice=dict(clips=[dict(start=1,end=3,source=2)]))
        original = dict(self.draft, timeline=timeline)
        self.write(take=self.a, draft=original, version=dict(action='save',name=' 初版 '))
        self.write(take=self.a, draft=dict(self.draft, backingTake=''))
        record = projects.catalog()['items'][self.key]
        version, = record['versions']
        self.assertEqual(version['name'], '初版')
        self.assertEqual(version['draft'], original)
        self.assertNotIn('timeline',record['drafts'][self.a])
        with self.assertRaises(HTTPException):
            projects.discard(self.key, dict(revision=self.rev,take=self.h), [])
        self.write(version=dict(action='rename',id=version['id'],name='保留'))
        self.assertEqual(projects.catalog()['items'][self.key]['versions'][0]['name'],'保留')
        for command in [dict(action='remove',id='missing'),dict(action='save',name=' '),
                        dict(action='rename',id=version['id'],name='x'*61)]:
            with self.assertRaises(HTTPException):
                self.write(version=command)
        self.write(version=dict(action='remove',id=version['id']))
        self.assertFalse(projects.catalog()['items'][self.key]['versions'])
        self.assertTrue((rvc.OUTPUTS/self.h/'sample.wav').exists())

    def test_independent_takes_and_safe_removal(self):
        self.write(name='first', take=self.a, draft=self.draft)
        self.write(take=self.b, draft=dict(self.draft, backingTake='', start=0))
        self.write(name=' renamed ')
        data = projects.catalog()
        self.assertEqual(data['last'], self.key)
        record = data['items'][self.key]
        self.assertEqual(record['name'], 'renamed')
        self.assertEqual(record['take'], self.b)
        self.assertEqual(record['drafts'][self.a], self.draft)
        self.assertEqual(record['drafts'][self.b]['backingTake'], '')
        self.write(remove=True)
        self.assertFalse(projects.catalog()['items'])
        self.assertTrue((self.song/'lyrics.json').exists())
        self.assertTrue((rvc.OUTPUTS/self.h/'sample.wav').exists())
        with self.assertRaises(HTTPException):
            projects.update(self.key, dict(revision=record['revision'], name='late save'))

    def test_stale_write_and_mismatched_sources(self):
        self.write(name='test')
        before = projects.INDEX.read_bytes()
        foreign = self.make(4,key=self.b)
        for change in [dict(take=self.h), dict(take=foreign), dict(take='../'), dict(name=' '),
                       dict(take=self.a,draft=dict(self.draft,backingTake=self.b)),
                       dict(take=self.a,draft=dict(self.draft,start=9)),
                       dict(take=self.a,draft=dict(self.draft,levels=dict(self.draft['levels'],offset=3000)))]:
            with self.assertRaises(HTTPException):
                self.write(**change)
        with self.assertRaises(HTTPException):
            projects.update(self.key,dict(revision='',name='conflict'))
        self.assertEqual(before, projects.INDEX.read_bytes())

    def test_clean_only_unreferenced_outputs(self):
        self.write(take=self.a,draft=self.draft)
        self.write(take=self.b)
        parent = self.make(4)
        child = self.make(5,parent=parent)
        foreign = self.make(6,key=self.b)
        extra = self.make(7)
        (rvc.OUTPUTS/extra/'extra.txt').write_text('user')
        def discard(take, live=()):
            return projects.discard(self.key,dict(revision=self.rev,take=take),live)
        for take in (self.a,self.b,self.h,parent,foreign,extra):
            with self.assertRaises(HTTPException):
                discard(take)
            self.assertTrue((rvc.OUTPUTS/take/'sample.wav').is_file())
        with self.assertRaises(HTTPException):
            discard(child,[dict(kind='rvc',songKey=self.key)])
        discard(child)
        self.assertFalse((rvc.OUTPUTS/child).exists())
        self.assertTrue((rvc.OUTPUTS/parent/'sample.wav').exists())
