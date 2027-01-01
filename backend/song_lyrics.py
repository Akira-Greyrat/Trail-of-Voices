"""Per-separation lyric sheets and selection previews, timed on the original stems."""
import io
import re
import sys
import tempfile
import threading
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, Response

import cover_env
import rvc
import song
import song_mix
import training_asr
from common import SR, load, save
from rvc import check, valid_file

router = APIRouter(prefix='/api/lyrics')
lock = threading.Lock()
EMPTY = dict(lines=[], revision='', source='')
STAMP = re.compile(r'\[(\d{1,4}):([0-5]\d)(?:[.:](\d{1,3}))?\]')
SRT = r'(\d{1,3}):([0-5]\d):([0-5]\d)[,.](\d{1,3})'


def track(key, stem=None):
    import soundfile as sf
    check(isinstance(key, str), '请选择歌曲')
    folder = song.result_dir(key)
    for name in (('backing',) if stem=='backing' else ('dry', 'lead', 'vocals')):
        path = folder/(name+'.wav')
        if (not stem or name == stem) and valid_file(path):
            with sf.SoundFile(str(path)) as audio:
                return path, len(audio)/audio.samplerate
    raise HTTPException(400, '缺少可用的人声分轨')


def parse(text, duration):
    check(isinstance(text, str) and len(text) <= 500000, '歌词文件过大或格式错误')
    text = text.lstrip('\ufeff').replace('\r', '')
    rows = []
    if '-->' in text:
        def seconds(h, m, s, f):
            return int(h)*3600 + int(m)*60 + int(s) + float('0.'+f)
        for block in re.split(r'\n\s*\n', text.strip()):
            time = re.search(SRT+r'\s*-->\s*'+SRT+r'[^\n]*\n', block)
            if time:
                parts = time.groups()
                rows.append((seconds(*parts[:4]), seconds(*parts[4:]), block[time.end():].strip()))
    else:
        shift = re.search(r'\[offset:\s*([+-]?\d{1,8})\]', text, re.I)
        offset = int(shift[1])/1000 if shift else 0
        grouped = {}
        for line in text.splitlines():
            body = STAMP.sub('', line).strip()
            check(len(body) <= 1000, '每句最多 1000 字')
            for m, s, f in STAMP.findall(line):
                start = int(m)*60+int(s)+float('0.'+(f or '0'))+offset
                grouped.setdefault(start, []).append(body)
        starts = sorted(grouped)
        check(len(starts) <= 3000, '最多导入 3000 句')
        for i, start in enumerate(starts):
            # An empty timestamp still ends the previous line before a break.
            end = starts[i+1] if i+1 < len(starts) else min(start+12, duration)
            rows.append((start, end, ' / '.join(filter(None, grouped[start]))))
    check(0 < len(rows) <= 3000, '请导入带时间戳的 LRC 或 SRT 文件，最多 3000 句')
    rows.sort(key=lambda r: r[0])
    result = []
    for start, end, body in rows:
        if not body or start >= duration or end <= 0:
            continue
        if result and result[-1]['start'] == max(0, start):
            result[-1]['text'] += ' / ' + body
            continue
        if end > max(0, start):
            result.append(dict(start=max(0, start), end=min(end, duration), text=body))
    check(result, '没有落在本曲时间范围内的歌词')
    return result


def normalize(lines, duration):
    check(isinstance(lines, list) and len(lines) <= 3000, '最多保存 3000 句')
    out = []
    for line in lines:
        check(isinstance(line, dict) and isinstance(line.get('text'), str)
              and len(line['text']) <= 1000, '每句最多 1000 字')
        for field in ('start', 'end'):
            check(type(line.get(field)) in (float, int) and 0 <= line[field] <= duration+.001,
                  '时间超出本曲范围')
        start, end = round(line['start'], 3), round(line['end'], 3)
        check(end > start, '结束时间须晚于开始时间')
        out.append(dict(start=start, end=end, text=line['text'].strip()))
    return sorted(out, key=lambda row: row['start'])


def persist(path, revision, lines, duration, source, attempt=None):
    sheet = dict(lines=normalize(lines, duration), source=source, revision=uuid.uuid4().hex, attempt=attempt)
    with lock:
        check(load(path, EMPTY)['revision'] == revision, '歌词已更新，请重新载入后再编辑')
        save(path, sheet)
    return sheet


@router.get('/{key}')
def read(key: str):
    path, duration = track(key)
    cfg = cover_env.settings()
    steps = cover_env.PRESETS.get(cfg['mode'], cfg['custom'])
    return dict(**load(path.parent/'lyrics.json', EMPTY), duration=round(duration, 3),
                whisper=steps['lyrics'] and cfg['alignment']=='whisper', stem=path.stem)


@router.post('/{key}/save')
def update(key: str, req: dict):
    path, duration = track(key)
    imported = 'file' in req
    lines = parse(req['file'], duration) if imported else req.get('lines')
    return persist(path.parent/'lyrics.json', req.get('revision'), lines, duration,
                   '时间轴导入' if imported else '手动校对')


@router.get('/{key}/{stem}/wave')
def wave(key: str, stem: str, take: str=''):
    import numpy as np
    if stem in ('backing','instrumental'):
        path = song.result_dir(key)/(stem+'.wav')
        check(not take and valid_file(path),'该分轨不可用')
    else:
        path, _ = track(key, stem)
        if take:
            folder = rvc.result_dir(take)
            meta = load(folder/'info.json')
            check(meta.get('songKey')==key and meta.get('stem')==stem,'换声版本与原唱不匹配')
            path = folder/'sample.wav'
    bins = song_mix.envelope(path)
    if not len(bins):
        return []
    stride = max(4, (len(bins)+35999)//36000)
    peaks = np.maximum.reduceat(bins, np.arange(0, len(bins), stride))
    return np.rint(255 * peaks / max(float(peaks.max()), .0001)).astype(int).tolist()


def selection(req):
    check(isinstance(req, dict), '请选择时间范围')
    key, take = req.get('song'), req.get('take')
    path, length = track(key, req.get('stem'))
    check('start' in req and 'end' in req, '请选择完整时间范围')
    start = song_mix.number(req, 'start', 0, length)
    end = song_mix.number(req, 'end', 0, length+.001)
    check(.0999 <= end-start <= 60.0001, '请选取 0.1 至 60 秒的人声')
    offset = song_mix.number(req, 'offset', -1000, 1000)
    if take:
        check(isinstance(take, str), '请选择本曲主唱')
        folder = rvc.result_dir(take)
        meta = load(folder/'info.json')
        check(meta.get('songKey') == key and meta.get('stem') == path.stem, '主唱与当前分轨不匹配')
        path = folder/'sample.wav'
    return path, start, end, offset if take else 0


@router.post('/clip')
def preview(req: dict):
    import soundfile as sf
    path, start, end, offset = selection(req)
    pcm = song_mix.clip(path, round(start*SR), round((end-start)*SR), offset)
    buf = io.BytesIO()
    sf.write(buf, pcm, SR, format='WAV')
    return Response(buf.getvalue(), media_type='audio/wav')


def validate(job):
    path, duration = track(job['song'])
    check(load(path.parent/'lyrics.json', EMPTY)['revision'] == job['revision'], '歌词已更新，请重新发起识别')
    check(job['language'] in ('auto', 'ja', 'zh', 'en'), '请选择识别语言')
    try:
        return training_asr.environment()
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def prepare(req):
    key = req.get('song')
    path, _ = track(key)
    job = dict(song=key, language=req.get('language', 'auto'), revision=req.get('revision'))
    validate(job)
    return dict(kind='lyrics', label='歌词识别', text=load(path.parent/'info.json')['source'],
                model='Whisper small', songKey=key, request=job)


def completed(task):
    return bool(task['attempt'] and load(song.OUTPUTS/task['songKey']/'lyrics.json', {}).get('attempt') == task['attempt'])


class Session(rvc.MediaSession):
    operation = '歌词识别'

    def process(self):
        env = validate(self.job)
        path, duration = track(self.job['song'])
        self.progress = dict(percent=5, msg='正在载入本地 Whisper small')
        with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
            output = Path(tmp)/'lines.json'
            self.run([sys.executable, '-B', '-X', 'utf8', '-u', str(Path(__file__).with_name('song_lyrics_worker.py')),
                      str(path), str(output), self.job['language']], env=env)
            lines = load(output, [])
            if not lines:
                raise ValueError('未识别到歌词，已保留原时间轴')
            if self.stopped:
                raise rvc.MediaInterrupted()
            persist(path.parent/'lyrics.json', self.job['revision'], lines, duration, 'Whisper 初稿', self.key)
        return dict(state='done', msg=f'已识别 {len(lines)} 句，请试听校对')
