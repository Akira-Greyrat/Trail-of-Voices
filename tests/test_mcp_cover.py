"""Exercise the actual 071 desktop server and stdio bridge against disposable data."""
import json
import sys
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from test_mcp_workflow import MCPClient


class CoverQueue(unittest.TestCase):
    def test_permissions_and_voice_selection(self):
        root = Path(__file__).resolve().parents[1]
        with patch.object(sys,'path',[str(root/'backend'),str(root/'vendor'),*sys.path]):
            import mcp_cover
            from mcp_workflow import Workflow
        tasks = []
        app = SimpleNamespace(mutex=threading.RLock(), env=SimpleNamespace(transfer=dict(state='idle')),
                              scheduler=SimpleNamespace(live=[dict(kind='cover_run', id='active')]),
                              probe_media=lambda path:dict(tracks=['mono']),
                              enqueue=lambda specs:tasks.extend(specs) or ['id'])
        with tempfile.TemporaryDirectory() as tmp:
            w = Workflow(app,tmp)
            source = Path(tmp)/'input.wav'
            source.touch()
            row = dict(name='Test',model='test.pth',exists=True)
            config = dict(source=source.name,voice=dict(engine='rvc',id=mcp_cover.model_id(row)),
                          trial=dict(start=1,length=5))
            with self.assertRaises(ValueError):
                w.call('start_cover',config,False)
            with self.assertRaises(ValueError):
                w.call('control_task',dict(action='resume',task='active'),False)
            with patch.object(mcp_cover.rvc,'environment',return_value=({}, {}, [], [row])), \
                 patch.object(mcp_cover.cover_run,'prepare_batch',return_value=[dict(runId='run')]) as prepare:
                result = w.call('start_cover',config,True)
                self.assertEqual(result,dict(task='id',runId='run'))
                req = prepare.call_args.args[0]
                self.assertEqual(req['model'],row['model'])
                self.assertEqual(req['source'],str(source))
                self.assertEqual(req['trial'],config['trial'])
                self.assertNotIn('pitch',req)
                self.assertNotIn('indexRate',req)
                app.env.transfer['state']='running'
                with self.assertRaises(ValueError):
                    w.call('start_cover',config,True)
                self.assertEqual(len(tasks),1)


class CoverClient(MCPClient):
    preview = '071'

    def tools(self):
        self.client.stdin.write(b'{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n')
        self.client.stdin.flush()
        return {t['name'] for t in json.loads(self.client.stdout.readline())['result']['tools']}

    def test_access_and_favorites(self):
        self.assertIn('get_cover_mix', self.tools())
        self.assertNotIn('start_cover', self.tools())
        self.call('start_cover', source='sample.wav', voice=dict(engine='rvc',id='test'), fail=True)
        self.assertIn('missing', self.call('list_cover_voices'))
        entry = self.call('list_github_favorites')['items'][0]
        self.assertNotIn('path',entry)
        self.call('set_github_tags',id=entry['id'],tags=['Voice','voice','配音'])
        tags = self.call('list_github_favorites',tag='voice')['items'][0]['tags']
        self.assertEqual(tags,['Voice','配音'])
        self.assertEqual(self.call('list_github_favorites',untagged=True)['total'],0)
        self.change(True,True)
        self.assertIn('start_cover',self.tools())
        self.call('separate_song',source='../other.wav',fail=True)
        self.call('start_cover',source='sample.wav',voice=dict(engine='rvc',id='test'),path='.',fail=True)
        self.call('convert_vocal',source='sample.wav',voice=dict(engine='rvc',model='test.pth'),fail=True)
        self.change(False,True)
        self.assertNotIn('list_cover_voices',self.tools())
        self.call('set_github_tags',id=entry['id'],tags=[],fail=True)

    def test_lyrics_and_mix(self):
        call = self.call
        song, take = '20260401_130000_000001', '20260401_130000_000002'
        stems = self.data/'song-outputs'/song
        vocal = self.data/'rvc-outputs'/take
        for folder in (stems,vocal):
            folder.mkdir(parents=True)
        for path in (stems/'instrumental.wav',stems/'lead.wav',vocal/'sample.wav'):
            with wave.open(str(path),'wb') as f:
                f.setparams((2,2,44100,0,'NONE',''))
                f.writeframes(b'\x00\x01\x00\x01'*44100)
        (stems/'info.json').write_text(json.dumps(dict(source='test.wav',duration=1)),'utf8')
        (vocal/'info.json').write_text(json.dumps(dict(id=take,name='Test',source='lead.wav',
                                                      songKey=song,stem='lead',duration=1)),'utf8')
        self.assertEqual(call('list_cover_songs')['items'][0]['song'],song)
        self.assertEqual(call('list_cover_songs',song=song)['items'][0]['take'],take)
        original = (vocal/'sample.wav').read_bytes()
        (self.folder/'test.lrc').write_text('[00:00.00]校对示例','utf8')
        self.assertEqual(call('get_song_lyrics',song=song)['revision'],'')
        change = call('save_song_lyrics',song=song,revision='',file='test.lrc')
        self.assertFalse(change['audioChanged'])
        call('save_song_lyrics',song=song,revision='',file='test.lrc',fail=True)
        rows = call('get_song_lyrics',song=song)['items']
        self.assertEqual(rows[0]['text'],'校对示例')
        rows[0]['text']='修订文字'
        call('save_song_lyrics',song=song,revision=change['revision'],lines=rows)
        self.assertEqual(original,(vocal/'sample.wav').read_bytes())
        pair=dict(song=song,take=take)
        clip = dict(start=.2,end=.9,source=.1)
        draft = call('get_cover_mix',**pair)
        saved = call('update_cover_mix',**pair,revision=draft['revision'],levels=dict(voice=-4),
                     timeline=dict(voice=dict(clips=[clip])),versionName='剪辑',master=False)
        call('update_cover_mix',**pair,revision='',muted={'voice':True},fail=True)
        call('update_cover_mix',**pair,revision=saved['revision'],
             timeline=dict(voice=dict(clips=[clip,clip])),fail=True)
        change = call('update_cover_mix',**pair,revision=saved['revision'],
                      timeline=dict(voice=dict(points=[dict(time=.5,db=-6)])))
        current = call('get_cover_mix',song=song)
        self.assertEqual(current['draft']['timeline']['voice']['clips'],[clip])
        self.assertEqual(current['draft']['levels']['voice'],-4)
        self.assertEqual(current['versions'][0]['name'],'剪辑')
        out = call('export_cover_mix',**pair,revision=change['revision'],format='flac',
                   inherit=False,embedLyrics=True)
        path = Path(out['path'])
        self.assertTrue(path.is_relative_to(self.folder))
        self.assertIn('修订文字'.encode(),path.read_bytes())
        archive=self.data/'cover-runs'
        archive.mkdir(exist_ok=True)
        (archive/(take+'.json')).write_text(json.dumps(dict(song=song,take=take,finished=True,path=str(path))),'utf8')
        self.assertTrue(call('list_cover_runs',runId=take)['available'])
        copied=Path(call('export_cover',runId=take)['path'])
        self.assertNotEqual(path,copied)
        self.assertEqual(copied.read_bytes(),path.read_bytes())
