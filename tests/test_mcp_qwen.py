"""Check speech-only and production permissions through an isolated desktop and stdio client."""
import json
import os
from pathlib import Path
import shutil
import unittest

from test_mcp_workflow import MCPClient, ROOT


class MultilingualClient(MCPClient):
    preview = '071'

    def tools(self):
        self.client.stdin.write(b'{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n')
        self.client.stdin.flush()
        return {t['name']: t['inputSchema'] for t in json.loads(self.client.stdout.readline())['result']['tools']}

    def test_access_and_schema(self):
        self.assertNotIn('generate_batch', self.tools())
        status = self.call('workspace_info')['qwen']
        self.assertFalse(status['training'])
        self.assertEqual(status, self.call('speech_models')['qwen'])
        voice = next(v['id'] for v in self.call('list_voices') if v['qwenReady'])
        req = dict(model='qwen3-tts', voice=voice, language='english', text='Hello')
        self.call('generate_speech', fail=True, **req)
        self.change(False, True)
        tools = self.tools()
        self.assertNotIn('generate_batch', tools)
        fields = tools['generate_speech']['properties']
        self.assertIn('qwen3-tts', fields['model']['enum'])
        catalog = {row['model']: row for row in self.call('speech_models')['multilingual']}
        self.assertTrue(set(catalog).issubset(fields['model']['enum']))
        self.assertTrue(catalog['index-tts-2.5']['style'])
        self.assertFalse(catalog['qwen3-tts-1.7b']['style'])
        self.assertEqual(catalog['cosyvoice3']['languages'], ['auto'])
        self.assertEqual(status['languages'], fields['language']['enum'])
        self.assertNotIn('references', fields)
        for patch in [dict(model='v5'), dict(temperature=3), dict(voice=''), dict(language='unknown'),
                      dict(seed=True), dict(style='soft'), dict(references=['sample.wav'])]:
            self.call('generate_speech', fail=True, **{**req, **patch})
        self.change(True, True)
        tools = self.tools()
        self.assertIn('QwenParams', tools['generate_batch']['$defs'])
        languages = tools['separate_media']['properties']['asrLanguage']['enum']
        self.assertIn('auto', languages)
        self.assertIn('zh', languages)
        self.assertEqual(tools['transcribe_clip']['properties']['language']['enum'], languages)
        self.assertIn('adoptSuggestion', tools['edit_clip']['properties'])
        for options in [dict(references=['../sample.wav']), dict(references=['sample.wav']*2),
                        dict(voice=voice, references=['sample.wav']), dict(steps=40,voice=voice)]:
            self.call('generate_batch', fail=True, lines=['Hello'], options=dict(model='qwen3-tts', **options))
        self.assertEqual(self.call('task_status'), [])

    @unittest.skipUnless(os.getenv('VOICE_TEST_QWEN'), 'set VOICE_TEST_QWEN to an audio.cpp config')
    def test_real_generation(self):
        shutil.copyfile(os.environ['VOICE_TEST_QWEN'], self.data/'qwen-tts.json')
        self.change(False, True)
        self.assertIn('qwen3-tts', self.call('speech_models')['models'])
        voice = next(v['id'] for v in self.call('list_voices') if v['qwenReady'])
        single = self.call('generate_speech', text='欢迎使用声之轨迹。', voice=voice, model='qwen3-tts',
                           language='chinese', temperature=.8, seed=42)
        self.change(True, True)
        result = self.wait(single['task'])
        wav = self.call('export_speech', outputId=result['outputId'])['path']
        self.assertGreater(Path(wav).stat().st_size, 44)
        shutil.copyfile(ROOT/'builtin-voices'/voice/'sample.wav', self.folder/'ref.wav')
        batch = self.call('generate_batch', lines=['Good morning.', 'Nice to meet you.'],
                          options=dict(model='qwen3-tts', language='english', references=['ref.wav'], seed=7))
        self.assertEqual(len(batch['tasks']), 2)
        for task in batch['tasks']:
            self.wait(task)
        history = self.call('list_generations')['items']
        self.assertEqual([t['language'] for t in history], ['english','english','chinese'])
        self.assertEqual([t['seed'] for t in history], [7,7,42])
        self.assertEqual(history[-1]['temperature'], .8)
        self.assertEqual(history[-1]['voice'], voice)
