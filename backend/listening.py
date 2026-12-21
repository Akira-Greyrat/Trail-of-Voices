"""Import one local recording with an optional same-name SRT into the reading library."""
import hashlib
import math
import re
import subprocess
import tempfile
from pathlib import Path

from common import save
from tts import check, flags

STAMP = r'(\d{1,3}):([0-5]\d):([0-5]\d)[,.](\d{3})'


def subtitles(source, length):
    if not source.is_file():
        return [], []
    check(source.stat().st_size <= 8 * 1024**2, 'SRT 文件过大')
    try:
        text = source.read_text('utf-8-sig').strip()
    except UnicodeError:
        check(False, '同名 SRT 请保存为 UTF-8')
    def seconds(values):
        h, m, s, ms = map(int, values)
        return h*3600 + m*60 + s + ms / 1000
    rows, cues = [], []
    for i, block in enumerate(re.split(r'\n[ \t]*\n+', text), 1):
        lines = block.strip().splitlines()
        if lines and lines[0].strip().isdigit():
            lines.pop(0)
        error = f'SRT 第 {i} 条字幕缺少文字、时间重叠或超出音频范围'
        check(len(lines) > 1, error)
        match = re.fullmatch(STAMP+r'\s*-->\s*'+STAMP, lines[0].strip())
        check(match, f'SRT 第 {i} 条时间格式有误')
        start, end = seconds(match.groups()[:4]), seconds(match.groups()[4:])
        check((not cues or start >= cues[-1][1]) and start < min(length,end) and end <= length+.1, error)
        rows.append(dict(text=' '.join(lines[1:]).strip()))
        cues.append([start, min(end,length)])
        check(i <= 10000, '请按章节拆分超过一万条字幕的音频')
    return rows, cues


def ingest(root, lock, path):
    check(isinstance(path, str), '请选择本地音频')
    src = Path(path)
    fmt = src.suffix.lower()[1:]
    check(src.is_absolute() and src.is_file() and fmt in ('wav','mp3'), '请选择 WAV 或 MP3 文件')
    check(0 < src.stat().st_size <= 2*1024**3, '音频为空或超过 2 GB')
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        stage = Path(tmp)/'book'
        stage.mkdir()
        digest = hashlib.sha256(b'audio/'+fmt.encode())
        dest = stage/('track.'+fmt)
        with src.open('rb') as f, dest.open('xb') as out:
            while block := f.read(1024*1024):
                digest.update(block)
                out.write(block)
        try:
            result = subprocess.run(['ffprobe','-v','error','-protocol_whitelist','file','-f',fmt,
                                     '-show_entries','format=duration','-of','csv=p=0',str(dest)],
                                    capture_output=True, timeout=60, creationflags=flags)
            duration = float(result.stdout)
            check(result.returncode==0 and math.isfinite(duration) and duration>0, '无法读取音频时长')
        except (ValueError, subprocess.TimeoutExpired):
            check(False, '音频损坏或格式不支持')
        rows, cues = subtitles(src.with_suffix('.srt'), duration)
        digest.update(repr((rows,cues)).encode())
        key = digest.hexdigest()[:32]
        captions = bool(rows)
        if not rows:
            rows = [dict(text='♪')]
            cues = [[0,duration]]
        (stage/'chapters').mkdir()
        save(stage/'chapters'/'0.json',rows)
        save(stage/'timeline.json',cues)
        save(stage/'index.json',dict(id=key,title=src.stem[:160],format='audio',codec=fmt,
             captions=captions,duration=duration,chapters=[dict(id='0',title='同步字幕' if captions else '音频',count=len(rows))]))
        with lock:
            if (root/key/'index.json').exists():
                return dict(id=key,existing=True)
            stage.rename(root/key)
        return dict(id=key,existing=False)
