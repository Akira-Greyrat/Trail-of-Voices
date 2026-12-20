"""Local voice bundles, independent of any real voice or GPU."""
from pathlib import Path
from unittest.mock import patch
import json
import sys
import tempfile
import unittest
import wave
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
import tts


class VoicePackageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for field, value in [('VOICES', self.root/'voices'), ('DATA', self.root)]:
            replace = patch.object(tts, field, value)
            replace.start()
            self.addCleanup(replace.stop)
        self.wav = self.root/'test.wav'
        with wave.open(str(self.wav), 'wb') as out:
            out.setparams((1, 2, 44100, 0, 'NONE', ''))
            out.writeframes(bytes(44100))
        self.zip = self.root/'demo.zip'
        with zipfile.ZipFile(self.zip, 'w') as z:
            z.writestr('demo/project.json', json.dumps({'character':'春'}))
            z.writestr('demo/reference/manifest.json', json.dumps(
                {'references':[{'audio_path':'02.wav','text':'二'}]}))
            z.write(self.wav,'demo/reference/01.wav')
            z.write(self.wav,'demo/reference/02.wav')
            z.writestr('demo/reference/02.pt', 'ignored')
            for key, version in [('small','v4.1-Small'),('large','v4-Large')]:
                prefix = 'demo/'+key+'/'
                z.writestr(prefix+'adapter_config.json', '{"peft_type":"LORA"}')
                z.writestr(prefix+'adapter_model.safetensors', (2).to_bytes(8,'little')+b'{}'+key.encode())
                z.writestr(prefix+'base_model.json',json.dumps({'repo_id':'Aratako/Irodori-TTS-'+version}))
        self.req = dict(path=str(self.zip),kind='package',folder='demo/small/',reference='demo/reference/02.wav')

    def test_legacy_irodori_metadata(self):
        with zipfile.ZipFile(self.zip, 'w') as z:
            for key in ('large', 'small'):
                z.writestr(key+'/adapter_config.json', '{"peft_type":"LORA"}')
                z.writestr(key+'/adapter_model.safetensors', b'header')
            z.writestr('large/base_model.json', '{"repo":"Aratako/Irodori-TTS-v4-Large"}')
            z.writestr('small/irodori_lora_metadata.json', json.dumps({
                'base_init': {'checkpoint_path': r'models\irodori-v4.1-small\model.safetensors'}}))
        choices = tts.inspect_package(self.req)['choices']
        self.assertEqual([c['base'] for c in choices], ['v4-large', 'v4.1-small'])
        self.assertFalse(any(c['references'] for c in choices))

    def test_preview_preserves_reference_order(self):
        options = tts.inspect_package(self.req)['choices']
        self.assertEqual({c['base'] for c in options}, {'v4.1-small','v4-large'})
        self.assertEqual(len(options[0]['references']), 2)
        self.assertEqual(tts.voice_sample(self.req).body[:4], b'RIFF')
        v = tts.create_voice(self.req)
        self.assertEqual((v['base'],v['name'],v['referenceText'],v['duration']),('v4.1-small','春','',.5))
        folder = tts.VOICES/v['id']
        self.assertEqual(v['sampleName'],'01.wav')
        self.assertEqual(v['extraSamples'],[dict(name='02.wav',text='二',duration=.5)])
        updated = tts.voice_action(v['id'],'edit',dict(referenceTexts=['一','新台词']))
        self.assertEqual(updated['referenceText'],'一')
        self.assertEqual(updated['extraSamples'][0]['text'],'新台词')
        with self.assertRaises(HTTPException):
            tts.voice_action(v['id'],'edit',dict(referenceTexts=['一']))
        self.assertEqual(tts.extra_sample(v['id'],1).path,folder/'sample-1.wav')
        with self.assertRaises(HTTPException):
            tts.extra_sample(v['id'],-1)
        self.assertEqual(len(list(folder.rglob('*.safetensors'))),1)
        self.assertFalse(list(folder.rglob('*.pt')))
        self.assertTrue((folder/'adapter/adapter_model.safetensors').read_bytes().endswith(b'small'))

    def test_backup_restore_and_independent_copy(self):
        for request in (self.req,dict(path=str(self.wav),kind='audio')):
            v = tts.create_voice(dict(request,tags=['旁白','旁白'],groups=['自然']))
            copied = tts.voice_action(v['id'],'duplicate',{})
            tts.voice_action(copied['id'],'edit',dict(tags=['副本']))
            self.assertEqual(tts.load(tts.VOICES/v['id']/'info.json')['tags'],['旁白'])
            archive = tts.voice_action(v['id'],'backup',dict(path=str(self.root)))
            restored = tts.create_voice(dict(path=archive['path'],kind='package'))
            for key in ('kind','name','base','tags','groups','referenceText','duration'):
                self.assertEqual(restored[key],v[key])
            if v['kind']=='lora':
                for other in (copied,restored):
                    self.assertEqual(other['extraSamples'],v['extraSamples'])
                    self.assertEqual(other['sampleName'],v['sampleName'])
                    self.assertTrue((tts.VOICES/other['id']/'sample-1.wav').is_file())
            tts.voice_action(copied['id'],'archive',{})
            self.assertTrue((self.root/'archived-voices'/copied['id']/'sample.wav').is_file())

    def test_reject_stale_selections_and_invalid_archives(self):
        for params in [dict(reference='demo/reference/02.pt'),dict(folder='../bad/')]:
            with self.assertRaises(HTTPException):
                tts.create_voice(dict(self.req,**params))
        with zipfile.ZipFile(self.zip,'a') as z:
            z.writestr('../outside','bad')
        with self.assertRaises(HTTPException):
            tts.create_voice(self.req)
        self.assertFalse(list(tts.VOICES.iterdir()))
        self.assertFalse((self.root/'outside').exists())

    def test_empty_groups_and_bad_labels(self):
        tts.add_group({'name':'剧本'})
        self.assertEqual(tts.groups(),['剧本'])
        for name in ('','剧本','未分组','x'*33):
            with self.assertRaises(HTTPException):
                tts.add_group({'name':name})
