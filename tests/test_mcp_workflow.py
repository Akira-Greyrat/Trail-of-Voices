"""Isolated stdio tests against the desktop server. No downloads or GPU needed."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
import wave

ROOT = Path(__file__).resolve().parents[1]


class MCPClient(unittest.TestCase):
    preview = '069'

    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.data = Path(scratch.name)
        env = dict(os.environ, VOICE_STUDIO_DATA=str(self.data), VOICE_STUDIO_PREVIEW=self.preview,
                   PYTHONPATH=str(ROOT/'vendor'))
        self.server = subprocess.Popen([sys.executable,'-B','-X','utf8',str(ROOT/'backend/server.py'),'--desktop'],
                                       env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                                       creationflags=subprocess.CREATE_NO_WINDOW)
        self.addCleanup(self.stop, self.server)
        self.url, self.token = self.server.stdout.readline().decode().strip().split('#')
        config = self.change(True,False)['config']
        self.client = subprocess.Popen([config['command'],*config['args']],stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW)
        self.addCleanup(self.stop, self.client)
        self.folder = Path(self.call('workspace_info')['folder'])
        with wave.open(str(self.folder/'sample.wav'),'wb') as f:
            f.setparams((1,2,48000,0,'NONE',''))
            f.writeframes(b'\x00\x10'*24000+b'\x00\xf0'*24000)

    def stop(self, proc):
        proc.stdin.close()
        proc.wait(timeout=30)
        proc.stdout.close()

    def change(self, production, speech):
        body = dict(enabled=True, production=production, speech=speech)
        req = urllib.request.Request(self.url+'api/mcp',data=json.dumps(body).encode(),
            headers={'authorization':self.token,'content-type':'application/json'})
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req,timeout=10) as resp:
            return json.load(resp)

    def call(self, tool, fail=False, **args):
        req = dict(jsonrpc='2.0',id=1,method='tools/call',params=dict(name=tool,arguments=args))
        self.client.stdin.write((json.dumps(req)+'\n').encode())
        self.client.stdin.flush()
        reply = json.loads(self.client.stdout.readline())['result']
        text = reply['content'][0]['text']
        self.assertEqual(bool(reply.get('isError')),fail,text)
        return text if fail else json.loads(text)

    def wait(self, task):
        for _ in range(600):
            t = self.call('get_task',task=task)
            if t['state'] in ('done','error','stopped'):
                self.assertEqual(t['state'],'done',t)
                return t
            time.sleep(.25)
        self.fail('timeout')


class Production(MCPClient):
    def test_performance_review(self):
        b = self.call('create_book', title='表演检查')
        target = dict(book=b['book'], chapter=b['chapter'])
        r = self.call('import_script', **target, revision=b['revision'], lines=[
            dict(text='[gentle]そう。[sigh][short pause]大丈夫。', params=dict(model='v5')),
            dict(text='<soft>待って。</soft>', params=dict(model='v5-int8')),
            dict(text='待って。', params=dict(model='v4.1', style='小さな声で。'), gap=.6),
            dict(text='[sigh]ええ。', params=dict(model='v4.1')),
        ])
        self.assertIn('review_performance', r['next'])
        review = self.call('review_performance', **target)
        self.assertEqual(review['revision'], r['revision'])
        self.assertEqual(review['incompatibleLines'], [4])
        self.assertEqual(review['counts'], dict(tone=2, sound=2, pause=1, style=1, lineStyle=1,
                                                gap=3, v5=2, v5Marked=2))
        self.assertEqual(self.call('get_book', book=b['book'])['revision'], r['revision'])
        self.change(False, False)
        self.call('review_performance', **target, fail=True)

    def test_production(self):
        call = self.call
        self.assertIn('sample.wav',[f['path'] for f in call('list_files')['items']])
        (self.folder/'test.txt').write_text('第二章','utf8')
        self.assertEqual(call('read_text',path='test.txt',offset=1)['text'],'二章')
        (self.data/'outside.txt').write_text('private','utf8')
        call('read_text',path='../outside.txt',fail=True)
        call('read_text',path=str(self.data/'outside.txt'),fail=True)
        call('read_text',path='sample.wav',fail=True)
        (self.folder/'words.tsv').write_text('青空\tあおぞら\t1\n','utf8')
        self.assertEqual(call('import_readings',path='words.tsv')['added'],1)
        self.assertEqual(call('import_readings',path=call('export_readings')['path'])['added'],0)
        dataset = call('import_dataset',name='音声',role='test',files=['sample.wav'])['project']
        self.assertEqual(call('export_dataset',dataset=dataset['id'])['count'],1)
        call('generate_batch',fail=True,lines=['一'])
        call('probe_media',fail=True,source='../outside.wav')
        call('probe_media',fail=True,source=str(self.folder/'sample.wav'),unknown=True)
        call('separate_media',fail=True,source='sample.wav',track=True)
        call('separate_media',fail=True,source='sample.wav',asrLanguage='unknown')
        self.assertEqual(call('probe_media',source='sample.wav')['duration'],1)
        p = call('separate_media',source='sample.wav',mode='track',clean=True,asrLanguage='en')
        self.wait(p['status']['taskId'])
        project = call('get_project',project=p['project'])
        self.assertIn('vox.wav',project['files'])
        self.assertEqual(project['asrLanguage'],'en')
        self.assertTrue(Path(call('export_track',project=p['project'])['path']).is_file())
        voice = call('import_voice',path='sample.wav',name='test')
        backup = call('export_voice',voice=voice['id'])
        self.assertEqual(call('inspect_voice',path=backup['path'])['kind'],'audio')
        self.assertEqual(call('import_voice',path=backup['path'])['kind'],'audio')
        b = call('create_book',title='测试书')
        target = dict(book=b['book'], chapter=b['chapter'])
        r = call('import_script',**target,revision=b['revision'],script='[pause 0.1]\n[葵 seed=42] おはよう。\n[pause 0.5]\n空は青い。')
        call('configure_book',**target,revision=b['revision'],roles={'葵':{}},fail=True)
        r = call('configure_book',**target,revision=r['revision'],roles={'葵':{'voice':voice['id']}})
        lines = call('get_chapter',**target)['items']
        import base64
        (self.folder/'image.png').write_bytes(base64.b64decode(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='))
        r = call('add_book_image',**target,revision=r['revision'],path='image.png',after=lines[0]['id'])
        r = call('add_book_image',**target,revision=r['revision'],path='image.png',cover=True)
        view = call('get_chapter', **target)
        self.assertEqual(view['pictures'], [dict(after=lines[0]['id'], image=view['cover'])])
        self.assertEqual(lines[0]['params']['seed'],42)
        self.assertEqual(lines[0]['gap'],.5)
        self.assertEqual(lines[1]['role'],'旁白')
        call('render_chapter',fail=True,**target,revision=r['revision'])
        self.change(True,True)
        for line in lines:
            r = call('import_take',**target,line=line['id'],revision=r['revision'],path='sample.wav')
        self.assertEqual(call('render_chapter',**target,revision=r['revision'])['completed'],2)
        takes = call('list_takes',**target,line=lines[0]['id'])
        self.assertEqual(len(takes),1)
        r = call('edit_lines',**target,revision=r['revision'],edits=[dict(id=lines[0]['id'],take=takes[0]['id'])])
        out = Path(call('export_book',**target,revision=r['revision'])['folder'])/'001'
        self.assertIn('おはよう。',(out/'chapter.srt').read_text('utf8'))
        with wave.open(str(out/'chapter.wav')) as wav:
            self.assertEqual(wav.getnframes(),124800)
        path = call('export_script',**target)['path']
        r = call('add_chapter',book=b['book'],revision=r['revision'],name='二')
        r = call('import_script',book=b['book'],chapter=r['chapter'],revision=r['revision'],path=path)
        self.assertEqual(r['count'],2)
        self.change(False,False)
        call('get_book',book=b['book'],fail=True)
        self.assertEqual(call('list_books')[0]['lines'],4)

