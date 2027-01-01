import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import HTTPException
from common import save, SR
import song_mix as mix


class CoverMix(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        for module, folder in ((mix.song, 'stems'), (mix.rvc, 'converted')):
            change = patch.object(module, 'OUTPUTS', base/folder)
            change.start()
            self.addCleanup(change.stop)
        self.s = mix.song.OUTPUTS/'20260301_110022_000001'
        self.r = mix.rvc.OUTPUTS/'20260301_110022_000002'
        self.s.mkdir(parents=True)
        self.r.mkdir(parents=True)
        self.req = dict(song=self.s.name, take=self.r.name, voice=0, instrumental=0, backing=-3,
                        path=str(base))
        save(self.s/'info.json', dict(source='原曲.wav'))
        self.meta = dict(name='换声', source='dry.wav', stem='dry', songKey=self.s.name)
        save(self.r/'info.json', self.meta)
        rng = np.random.default_rng(42)
        # Irregular noise bursts at 40 kHz and 44.1 kHz have matching energy envelopes.
        levels = np.zeros(2000)
        levels[rng.integers(120, 1870, 120)] = .12
        for sr, folder, name, shift in [(40000,self.r,'sample',28), (SR,self.s,'dry',0)]:
            data = np.roll(levels,shift)[np.arange(sr*10)*200//sr] * rng.standard_normal(sr*10)
            sf.write(str(folder/(name+'.wav')),data,sr)
        for track in ('instrumental','backing'):
            sf.write(str(self.s/(track+'.wav')),rng.standard_normal((SR*10,2))*.06,SR,subtype='PCM_24')

    def test_mp3_tags_with_cover_and_timed_lyrics(self):
        import subprocess
        cover = self.s/'cover.png'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=blue:s=32x32',
                        '-frames:v','1',str(cover)],check=True)
        save(self.s/'lyrics.json',dict(lines=[dict(start=.5,end=1.5,text='テスト歌词')]))
        tags = dict(title='测试曲',artist='声の軌跡',album='验证',lyrics=True,art=str(cover))
        out = mix.export(dict(self.req,format='mp3',tags=tags,master=False))['path']
        doc = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams',
                         '-show_format','-of','json',out]))
        self.assertEqual(doc['format']['tags']['artist'],tags['artist'])
        self.assertEqual(doc['format']['tags']['title'],tags['title'])
        self.assertEqual(doc['format']['tags']['album'],tags['album'])
        self.assertIn('テスト歌词',doc['format']['tags'].values())
        self.assertIn(b'SYLT',Path(out).read_bytes())
        self.assertTrue(any(s['disposition']['attached_pic'] for s in doc['streams']))
        self.assertAlmostEqual(float(doc['format']['duration']),10,delta=.1)

    def test_inherit_metadata_art_and_audio_unchanged(self):
        import subprocess
        cover = self.s/'cover.png'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=blue:s=32x32',
                        '-frames:v','1',str(cover)],check=True)
        save(self.s/'lyrics.json',dict(lines=[dict(start=.5,end=1.5,text='声=音#;'),dict(start=2,end=3,text='第二句')]))
        fields = dict(title='测试',artist='原歌手',album='专辑',lyrics=True,art=str(cover))
        src = Path(mix.export(dict(self.req,format='flac',inherit=False,tags=fields,master=False))['path'])
        save(self.s/'info.json',dict(source=src.name,sourcePath=str(src)))
        (self.s/'lyrics.json').unlink()
        for fmt in ('flac','mp3'):
            target = mix.export(dict(self.req,format=fmt,tags=dict(artist='新歌手'),master=False))['path']
            data = json.loads(subprocess.check_output(['ffprobe','-v','error','-show_format','-show_streams','-of','json',target]))
            tags = {k.lower():v for k,v in data['format']['tags'].items()}
            self.assertEqual((tags['title'],tags['artist'],tags['album']),('测试','新歌手','专辑'))
            self.assertTrue(any('声=音#;' in t and '第二句' in t for t in tags.values()),tags)
            self.assertTrue(any(s['disposition']['attached_pic'] for s in data['streams']))
            raw = mix.export(dict(self.req,format=fmt,inherit=False,master=False))['path']
            np.testing.assert_array_equal(sf.read(raw)[0],sf.read(target)[0])

    def test_align_and_origin(self):
        self.assertEqual(mix.rvc.song_origin(str(self.s/'dry.wav')),
                         dict(songKey=self.s.name,stem='dry'))
        self.assertEqual(mix.rvc.song_origin(str(self.r/'dry.wav')), {})
        self.assertEqual(mix.align(self.req)['offset'], -140)
        self.assertEqual(mix.alignment(np.zeros(1000),np.zeros(1000)), None)
        save(self.r/'info.json',dict(self.meta, songKey='other'))
        self.assertRaises(HTTPException, mix.align, self.req)
        save(self.r/'info.json',dict(name='旧录音',source='vocals.wav'))
        aligned = mix.align(self.req)
        self.assertFalse(aligned['linked'])
        self.assertFalse(aligned['backing'])

    def test_preview_matches_master_and_export_never_overwrites(self):
        req = dict(self.req, compression=50, reverb=14, offset=-140, instrumental=8)
        path = Path(mix.export(req)['path'])
        full, sr = sf.read(str(path))
        self.assertEqual((sr, full.shape), (SR, (10*SR,2)))
        self.assertEqual(sf.info(str(path)).subtype, 'PCM_24')
        self.assertGreater(abs(full).max(), .3)
        self.assertLessEqual(abs(full).max(), .8913)
        preview = mix.preview(dict(req, start=5))
        part, _ = sf.read(io.BytesIO(preview.body))
        np.testing.assert_allclose(part, full[5*SR:], atol=2e-6)
        other = Path(mix.export(dict(req,voice=None))['path'])
        self.assertNotEqual(path,other)
        self.assertTrue(path.exists())
        mp3 = Path(mix.export(dict(req,format='mp3'))['path'])
        self.assertEqual(mp3.suffix, '.mp3')
        self.assertGreater(mp3.stat().st_size, 300000)

    def test_smart_mix_uses_overlapping_windows_and_respects_mutes(self):
        # A much louder intro must not influence balance during singing.
        lead = np.zeros(10*SR)
        lead[6*SR:] = .12
        music = np.full_like(lead,.8)
        music[6*SR:] = .12
        carrier = np.random.default_rng(33).choice([-1.,1.],size=len(lead))
        for path,x in [(self.s/'dry.wav',lead),(self.r/'sample.wav',lead),
                       (self.s/'instrumental.wav',music),(self.s/'backing.wav',lead)]:
            sf.write(path,x*carrier,SR)
        result = mix.smart_balance(self.req)
        self.assertEqual(result['seconds'],4)
        self.assertEqual(result['levels'],dict(voice=-2,instrumental=0,backing=-10))
        self.assertNotIn('backing',mix.smart_balance(dict(self.req,backing=None))['levels'])
        self.assertRaises(HTTPException,mix.smart_balance,dict(self.req,voice=None))
        sf.write(self.r/'sample.wav',np.zeros_like(lead),SR)
        self.assertRaises(HTTPException,mix.smart_balance,self.req)

    def test_normalized_output_and_preview_share_full_song_gain(self):
        wave = np.random.default_rng(98).normal(0,.12,(SR*10,2))
        wave[SR*5:] *= .25
        sf.write(self.s/'instrumental.wav',wave,SR)
        req = dict(self.req,voice=None,backing=None,instrumental=9,loudness=-16)
        preview = mix.preview(dict(req,start=6))
        sample = sf.read(io.BytesIO(preview.body))[0]
        with patch.object(mix,'measure',side_effect=AssertionError('unexpected rescan')):
            mix.preview(dict(req,start=7))
        for fmt in ('wav','flac','mp3'):
            result = mix.export(dict(req,format=fmt))
            report = result['quality']
            self.assertLessEqual(report['peak'],-1)
            self.assertAlmostEqual(report['lufs'],-16,delta=.5)
            self.assertEqual(report['normalization']['target'],-16)
            if fmt != 'mp3':
                full = sf.read(result['path'])[0]
                self.assertEqual(len(full),10*SR)
                np.testing.assert_allclose(full[6*SR:],sample,atol=2e-6)
        for bad in (-99,True,'-14',None):
            self.assertRaises(HTTPException,mix.preview,dict(req,loudness=bad))

    def test_encoded_peak_is_checked_and_corrected_from_float_master(self):
        req = dict(self.req,format='mp3',loudness=-14)
        readings = [dict(lufs=-12,peak=0),dict(lufs=-14,peak=-.4),dict(lufs=-14.9,peak=-1.3)]
        with tempfile.TemporaryDirectory() as folder, patch.object(mix,'measure',side_effect=readings), \
                patch.object(mix,'_encode',wraps=mix._encode) as encoder:
            path,meta = mix.render(req,Path(folder),False)
            self.assertTrue(path.exists())
            self.assertEqual(meta['normalization']['gain'],-2.9)
            self.assertEqual(encoder.call_count,3)
            for call in encoder.call_args_list[1:]:
                self.assertIn(str(Path(folder)/'premix.wav'),call.args[0])

    def test_normalization_limits_boost_and_does_not_raise_silence(self):
        req = dict(self.req,voice=None,backing=None,loudness=-14)
        sf.write(self.s/'instrumental.wav',np.zeros(SR*10),SR)
        silent = mix.inspect_mix(req)
        self.assertIsNone(silent['lufs'])
        self.assertEqual(silent['normalization']['gain'],0)
        sf.write(self.s/'instrumental.wav',np.random.default_rng(9).normal(0,.0004,SR*10),SR)
        quiet = mix.inspect_mix(req)
        self.assertEqual(quiet['normalization']['gain'],12)
        self.assertIn('未达到目标',mix.normalization_note(quiet['normalization']))

    def test_clip_move_cuts_ramps_and_preview(self):
        x = np.zeros(10*SR)
        x[SR:3*SR] = .2
        path = self.s/'instrumental.wav'
        sf.write(path,x,SR,subtype='PCM_24')
        original = path.read_bytes()
        lane = dict(clips=[dict(start=4,end=6,source=1)],
                    points=[dict(time=4,db=0),dict(time=6,db=-12)])
        req = dict(self.req,voice=None,backing=None,timeline=dict(instrumental=lane))
        full = sf.read(mix.export(req)['path'])[0]
        self.assertEqual(len(full),10*SR)
        self.assertLess(abs(full[:4*SR]).max(),1e-6)
        self.assertLess(abs(full[6*SR:]).max(),1e-6)
        self.assertLess(abs(full[4*SR,0]),1e-6)
        self.assertAlmostEqual(full[5*SR,0],.2*10**(-6/20),delta=2e-6)
        audio = mix.preview(dict(req,start=4.5,previewEnd=5.5))
        sample = sf.read(io.BytesIO(audio.body))[0]
        np.testing.assert_allclose(sample,full[SR*9//2:SR*11//2],atol=2e-6)
        self.assertEqual(original,path.read_bytes())
        self.assertRaises(HTTPException,mix.preview,dict(req,start=4,previewEnd=3))
        self.assertEqual(set(mix.waves(self.req)),{'voice','backing','instrumental'})

    def test_edit_resampling_offset_and_loudness_invalidation(self):
        lane = dict(clips=[dict(start=0,end=5,source=0),dict(start=5,end=10,source=5)])
        req = dict(self.req,voice=0,backing=None,instrumental=None,offset=100)
        initial = sf.read(mix.export(req)['path'])[0]
        req.update(timeline=dict(voice=lane))
        split = sf.read(mix.export(req)['path'])[0]
        np.testing.assert_allclose(split,initial,atol=5e-5)
        req.update(loudness=-16)
        mix.preview(req)
        lane['clips'] = []
        sample = sf.read(io.BytesIO(mix.preview(req).body))[0]
        self.assertEqual(abs(sample).max(),0)

    def test_timeline_validates_drafts_and_render_consistently(self):
        import cover_projects
        draft = dict(levels={k:0 for k in cover_projects.LEVELS},
                     muted=dict(voice=False,instrumental=False,backing=False),
                     format='wav',start=0,toneEnabled=True)
        valid = dict(voice=dict(points=[dict(time=2,db=-6)]))
        self.assertEqual(cover_projects.validate_draft(self.s.name,dict(draft,timeline=valid),10)['timeline'],valid)
        for bad in [None,dict(other={}),dict(voice=dict(points=[dict(time=1,db=13)])),
                    dict(voice=dict(clips=[dict(start=0,end=3,source=9)])),
                    dict(backing=dict(points=[dict(time=1,db=0)]*2)),
                    dict(voice=dict(clips=[dict(start=0,end=3,source=0)]*2))]:
            self.assertRaises(HTTPException,cover_projects.validate_draft,self.s.name,dict(draft,timeline=bad),10)
            self.assertRaises(HTTPException,mix.preview,dict(self.req,timeline=bad))

    def test_flac_and_limiter_timing(self):
        audio = np.zeros((SR*10,2))
        positions = [0, 200, SR, SR*10-2]
        audio[positions,:] = .96
        sf.write(str(self.s/'instrumental.wav'),audio,SR,subtype='PCM_24')
        req = dict(self.req,voice=None,backing=None,master=False)
        wav = mix.export(req)['path']
        flac = mix.export(dict(req,format='flac'))['path']
        self.assertEqual(sf.info(flac).subtype,'PCM_24')
        pcm = sf.read(flac)[0]
        np.testing.assert_allclose(pcm,sf.read(wav)[0],atol=2**-22)
        self.assertEqual(np.flatnonzero(pcm[:,0]>.2).tolist(),positions)
        import subprocess
        with patch.object(mix,'measure',return_value={'peak':-.4}):
            path, gain = mix.reserve_headroom(Path(flac),lambda cmd:subprocess.run(cmd,check=True))
        self.assertEqual(path.suffix,'.flac')
        self.assertLess(gain,0)
        self.assertEqual(sf.info(str(path)).frames,len(pcm))

    def test_matched_compare_and_origin(self):
        second = self.r.with_name('20260301_110022_000003')
        second.mkdir()
        save(second/'info.json', self.meta)
        data, sr = sf.read(str(self.r/'sample.wav'))
        sf.write(str(second/'sample.wav'),data*.25,sr,subtype='PCM_24')
        req = dict(self.req, other=second.name, offset=-140, start=2)
        response = mix.compare(req)
        stats = json.loads(response.headers['x-comparison'])
        self.assertTrue(stats['matched'])
        self.assertEqual(stats['offset'], -140)
        self.assertAlmostEqual(stats['gains'][0],-12.04,delta=.2)
        channels, rate = sf.read(io.BytesIO(response.body))
        self.assertEqual((rate,channels.shape),(SR,(SR*8,2)))
        self.assertLess(np.linalg.norm(channels[:,0]-channels[:,1])/np.linalg.norm(channels[:,1]),.025)
        self.assertEqual(mix.match_voice(dict(self.req,take=second.name))['gain'],12)
        self.assertEqual(mix.compare(dict(req,other='original')).media_type,'audio/wav')
        for value in ('../broken', self.r.name, None):
            self.assertRaises(HTTPException,mix.compare,dict(req,other=value))
        save(second/'info.json',dict(self.meta,songKey='another'))
        self.assertRaises(HTTPException,mix.compare,req)
        save(second/'info.json',dict(self.meta,songKey=''))
        self.assertRaises(HTTPException,mix.compare,req)

    def test_master_and_silence(self):
        result = mix.export(dict(self.req,format='mp3'))
        self.assertEqual(result['quality'],mix.quality(Path(result['path'])))
        self.assertEqual(result['quality']['format'],'mp3')
        report = mix.inspect_mix(self.req)
        self.assertTrue(-50 < report['lufs'] < 0)
        self.assertGreaterEqual(report['range'],0)
        self.assertIsNotNone(report['peak'])
        sf.write(str(self.r/'sample.wav'),np.zeros(400000),40000)
        silent = dict(self.req,instrumental=None,backing=None)
        info = mix.inspect_mix(silent)
        self.assertIsNone(info['lufs'])
        self.assertIsNone(info['peak'])
        self.assertTrue(info['warnings'])
        self.assertRaises(HTTPException,mix.match_voice,silent)
        ab = mix.compare(dict(silent,other='original'))
        self.assertFalse(json.loads(ab.headers['x-comparison'])['matched'])
        with patch.object(mix, 'quality', side_effect=HTTPException(400, 'no meter')):
            self.assertIn('qualityError',mix.export(silent))
            self.assertEqual(set(mix.export(dict(silent,master=False))),{'path'})

    def test_timing_and_mute(self):
        req = dict(self.req, backing=None, instrumental=None)
        def preview(offset):
            return sf.read(io.BytesIO(mix.preview(dict(req,offset=offset)).body))[0]
        before, after = preview(0), preview(100)
        self.assertEqual(len(after), SR*10)
        self.assertTrue((after[:4410] == 0).all())
        np.testing.assert_allclose(after[4410:],before[:-4410],atol=2e-6)
        self.assertRaises(HTTPException,mix.preview,dict(req,voice=None))
        self.assertRaises(HTTPException,mix.export,dict(req,offset=float('nan')))
        self.assertRaises(HTTPException,mix.export,dict(req,take='../escape'))
        self.assertRaises(HTTPException,mix.export,dict(req,format='bin'))
        sf.write(str(self.r/'sample.wav'),np.zeros(40000),40000)
        self.assertRaises(HTTPException,mix.align,self.req)

    def test_eq_and_dynamic_sibilance(self):
        def power(**settings):
            req = dict(self.req, start=8, backing=None, instrumental=None, **settings)
            data, _ = sf.read(io.BytesIO(mix.preview(req).body))
            return 10*np.log10(np.mean(data[4410:]**2))
        for freq, control in ((220,'body'),(3200,'presence'),(10000,'air'),(6800,'deess')):
            test_signal = .15*np.sin(np.arange(400000)*2*np.pi*freq/40000)
            sf.write(str(self.r/'sample.wav'),test_signal,40000)
            before = power()
            if control == 'deess':
                self.assertLess(power(deess=80),before-3)
            else:
                self.assertAlmostEqual(power(**{control:6})-before,6,delta=.1)
                if freq == 220:
                    self.assertAlmostEqual(power(deess=80),before,delta=.1)
        for values in [dict(body=12),dict(deess=-1),dict(backingWidth=200),dict(backingOffset=1001)]:
            self.assertRaises(HTTPException,mix.preview,dict(self.req,**values))

    def test_harmony_processing_and_version_validation(self):
        solo = dict(self.req,voice=None,instrumental=None,backingWidth=0,backingOffset=80)
        audio, _ = sf.read(io.BytesIO(mix.preview(solo).body))
        np.testing.assert_allclose(audio[:,0],audio[:,1],atol=1e-6)
        self.assertFalse(audio[:round(.08*SR)].any())
        req = dict(self.req, reverb=20, backingReverb=30, backingWidth=135, backingOffset=-30,
                   body=1, presence=2, deess=40, air=-1)
        full, _ = sf.read(mix.export(dict(req,master=False))['path'])
        part, _ = sf.read(io.BytesIO(mix.preview(dict(req,start=6)).body))
        np.testing.assert_allclose(full[6*SR:],part,atol=2e-5)
        converted = self.r.with_name('20260301_110022_000004')
        converted.mkdir()
        sf.write(str(converted/'sample.wav'),np.zeros(400000),40000)
        req = dict(solo, backingTake=converted.name)
        for key,stem in [(self.s.name,'lead'),('different','backing')]:
            save(converted/'info.json',dict(self.meta,stem=stem,songKey=key))
            self.assertRaises(HTTPException,mix.preview,req)
        save(converted/'info.json',dict(self.meta,stem='backing'))
        self.assertFalse(sf.read(io.BytesIO(mix.preview(req).body))[0].any())
        save(self.r/'info.json',dict(self.meta,stem='vocals'))
        self.assertRaises(HTTPException,mix.preview,req)
