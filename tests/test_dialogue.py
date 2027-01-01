"""Offline checks for mixed-language review and portable exports."""
import csv
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import numpy as np
import dialogue
from checkpoints import Checkpoints
from common import SR, asr_block, classify
from package import export


class DialogueTests(unittest.TestCase):
    def test_decode_mixed_batch_in_source_order(self):
        calls = []
        class Model:
            def encoder(self, mel):
                return mel + 10

            def detect_language(self, features):
                return None, [{'en': .1, 'zh': .9}, {'en': .8}, {'zh': .7}]

            def decode(self, audio, options):
                calls.append((options.task, options.language, list(audio)))
                return audio
        whisper = SimpleNamespace(DecodingOptions=SimpleNamespace)
        data = np.arange(3)
        auto = dialogue.decode(Model(), data, 'auto', whisper, False)
        self.assertEqual(auto, [(10, 'zh', .9), (11, 'en', .8), (12, 'zh', .7)])
        self.assertEqual(calls, [('transcribe', 'zh', [10, 12]), ('transcribe', 'en', [11])])
        self.assertEqual(dialogue.decode(Model(), data, 'ja', whisper, False),
                         [(i, 'ja', None) for i in range(3)])

    def test_legacy_and_manual(self):
        self.assertEqual(dialogue.language({}, {}), 'ja')
        self.assertEqual(dialogue.language({}, {'asrLanguage':'auto'}), 'und')
        self.assertEqual(dialogue.language({'language':'ko'}, {'asrLanguage':'en'}), 'ko')
        r = dict(decision='review', edited=True, start=0, end=3, speech=2, edges=[-45,-45], overlap=False)
        cfg = dict(japanese=True, asr=False)
        self.assertTrue(asr_block(r, cfg))
        self.assertFalse(asr_block(r, cfg, retry=True))
        self.assertTrue(asr_block(dict(r, overlap=True), cfg, retry=True))

    def test_checkpoint_and_export(self):
        with tempfile.TemporaryDirectory() as folder:
            job = Path(folder)
            cfg = dict(name='对白', source='test.wav', start=0, asrLanguage='auto')
            row = dict(asr=['hello', -.2, .01], language='en', languageConfidence=.97)
            Checkpoints(job, cfg, 'fill', 'task').save_batch([row], 1)
            restored = [{}]
            self.assertEqual(Checkpoints(job, cfg, 'fill', 'task').restore_batch(restored), 1)
            self.assertEqual(restored, [dict(row, text='hello')])
            restored[0].update(id=1, start=0, end=1, speech=.9, edges=[-55,-55], sub='', role='A',
                               overlap=False, note='', decision='accept')
            np.save(job/'vox.npy', np.sin(np.arange(SR)*.025).astype('float32'))
            folder = export(job, cfg, classify(restored), lambda *_: None)
            self.assertIn('|EN|hello', (folder/'训练候选.list').read_text('utf-8'))
            self.assertEqual(json.loads((folder/'训练候选.jsonl').read_text('utf-8'))['language'], 'en')
            with (folder/'全部片段.csv').open(encoding='utf-8-sig') as file:
                record = next(csv.DictReader(file))
                self.assertEqual((record['语言'], record['语言置信度'], record['原文']), ('en','0.97','hello'))
