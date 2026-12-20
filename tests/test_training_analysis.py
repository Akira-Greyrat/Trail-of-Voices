"""Local dataset diagnostics. No installed speech runtime or GPU required."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import numpy as np
import training_analysis as analysis
import training_review as review


class TrainingAnalysis(unittest.TestCase):
    def test_trim_and_low_energy(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder/'clips').mkdir()
            item = dict(id='a'*64, text='テスト', seconds=2)
            path = review.audio_path(folder, item['id'])
            with wave.open(str(path), 'wb') as fp:
                fp.setparams((1, 2, review.SR, 0, 'NONE', 'NONE'))
                fp.writeframes(bytes(2*review.SR)+np.full(review.SR, 16384, dtype='<i2').tobytes())
            complete = review.describe(folder, item)
            self.assertEqual(complete['silence'], 50)
            self.assertEqual(complete['floorDb'], -120)
            self.assertEqual(complete['state'], 'ready')
            trimmed = review.describe(folder, dict(item, trimStart=1, trimEnd=1.91))
            self.assertEqual(trimmed['silence'], 0)
            self.assertEqual(trimmed['floorDb'], -6)
            self.assertEqual(review.describe(folder, dict(item, trimEnd=.99))['state'], 'broken')
            path.unlink()
            self.assertIsNone(review.describe(folder, item)['floorDb'])

    def test_speaker_reference_excludes_self(self):
        vectors = {str(i): np.array([1., 0.]) for i in range(4)}
        self.assertIsNone(analysis.similarity(vectors))
        vectors['other'] = np.array([0., 1.])
        report = analysis.similarity(vectors)
        self.assertEqual(report['rows'][0], dict(id='other', score=0, flag=True))
        self.assertEqual(sum(row['flag'] for row in report['rows']), 1)
        vectors['other'] = np.array([1., 0.])
        self.assertFalse(any(row['flag'] for row in analysis.similarity(vectors)['rows']))

    def test_features(self):
        features = analysis.features(np.zeros(review.SR, dtype='<i2'))
        self.assertEqual(features.shape, (98, 80))
        self.assertTrue(np.isfinite(features).all())
        self.assertEqual(features.dtype, np.float32)

    def test_phone_count_once_per_clip(self):
        rows = [dict(id='a', text='<soft>こんにちは</soft>[pause]')]
        with patch.object(analysis, 'local_python', return_value='local'), patch.object(
                analysis, 'transcribe_phones', return_value=[['i','i','I','N','n','pau']]) as g2p:
            phones, error = analysis.phone_coverage(rows)
            self.assertFalse(error)
            g2p.assert_called_once_with('local', ('こんにちは',))
            self.assertEqual(phones['i'], ['a'])
            self.assertEqual(phones['N'], ['a'])
            self.assertNotIn('pau', phones)
        with patch.object(analysis, 'local_python', return_value=None):
            self.assertIsNone(analysis.phone_coverage(rows)[0])

    def test_skip_invalid_and_stale(self):
        project = dict(updated=12, clips=[
            dict(id=str(i), length=2, state=s) for i,s in
            enumerate(['ready', 'excluded', 'broken', 'review', 'missing'])])
        with patch.object(analysis, 'load', return_value=dict(updated=13)), patch.object(
                analysis, 'phone_coverage', return_value=(None,'')) as coverage, patch.object(
                analysis, 'speaker_model') as model:
            events = list(map(json.loads, analysis.scan(Path('.'), project)))
            self.assertEqual(events[0]['total'], 3)
            self.assertIn('error', events[-1])
            self.assertEqual(coverage.call_args.args[0], [project['clips'][0]])
            model.assert_not_called()
