"""Session-local, seekable playback of the original cover input."""
from base64 import b64encode
from collections import OrderedDict
from pathlib import Path
import secrets
import subprocess
import threading

from fastapi import APIRouter
from fastapi.responses import FileResponse, StreamingResponse

import song
from common import FF, load
from rvc import check, valid_file

router = APIRouter(prefix='/api/cover/source')
streams = OrderedDict()
lock = threading.Lock()
DIRECT = {'.flac':'audio/flac', '.mp3':'audio/mpeg', '.wav':'audio/wav', '.ogg':'audio/ogg'}


def resolve(req):
    if 'song' in req:
        check(isinstance(req['song'],str),'请选择已有分轨')
        folder = song.result_dir(req['song'])
        meta = load(folder/'info.json')
        path = Path(meta.get('sourcePath') or '')
        if not path.is_absolute() or not valid_file(path):
            for stem in ('vocals','lead','dry','instrumental'):
                fallback = folder/(stem+'.wav')
                if valid_file(fallback):
                    return fallback,0,song.LABELS[stem]
            check(False,'原文件和分轨均已移走')
        return path,meta.get('track',0),''
    value = req.get('source')
    check(isinstance(value,str) and Path(value).is_absolute() and valid_file(Path(value)),'原文件已移走，请重新选择')
    return Path(value),req.get('track',0),''


def song_details(path, doc, stream):
    """Expose selected music tags and a small embedded cover, never a video frame."""
    container = doc['format']
    tags = {}
    for source in (container, stream):
        for key, value in source.get('tags', {}).items():
            key = key.lower()
            if key in ('title', 'artist', 'album_artist', 'album', 'date', 'genre') and value.strip():
                tags[key] = value.strip()[:256]
    result = dict(title=tags.get('title', ''), artist=tags.get('artist') or tags.get('album_artist', ''),
                  album=tags.get('album', ''), date=tags.get('date', ''), genre=tags.get('genre', ''))
    if len([s for s in doc['streams'] if s.get('codec_type') == 'audio']) == 1:
        bitrate = stream.get('bit_rate') or (container.get('bit_rate') if len(doc['streams']) == 1 else None)
        result['formatLabel'] = ' · '.join(filter(None, (
            stream.get('codec_name', '').upper(),
            f"{stream['channels']} 声道" if stream.get('channels') else '',
            f"{stream['sample_rate']} Hz" if stream.get('sample_rate') else '',
            f"{round(int(bitrate) / 1000)} kbps" if str(bitrate).isdigit() else '',
        )))
    cover = next((s for s in doc['streams'] if s.get('codec_type') == 'video'
                  and s.get('disposition', {}).get('attached_pic')), None)
    if cover:
        try:
            thumb = subprocess.run(FF + ['-i', str(path), '-map', f"0:{cover['index']}", '-frames:v', '1',
                '-vf', 'scale=160:160:force_original_aspect_ratio=decrease', '-c:v', 'mjpeg', '-f', 'image2pipe', '-'],
                capture_output=True, timeout=5, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            if not thumb.returncode and thumb.stdout:
                result['art'] = 'data:image/jpeg;base64,' + b64encode(thumb.stdout).decode('ascii')
        except (OSError, subprocess.TimeoutExpired):
            pass  # Artwork is optional and must not prevent playback.
    return result


def register(req, probe):
    path, track, fallback = resolve(req)
    details = req.get('details') is True
    meta = probe(path, song_track=track) if details else probe(path)
    check(type(track) is int and 0 <= track < len(meta['tracks']),'所选音轨已不存在')
    mime = DIRECT.get(path.suffix.lower()) if len(meta['tracks']) == 1 else None
    handle = secrets.token_hex(16)
    with lock:
        streams[handle] = (path, track, mime, path.stat().st_mtime_ns)
        if len(streams)>48:
            streams.popitem(last=False)
    result = dict(handle=handle, direct=bool(mime), fallback=fallback)
    if details:
        result.update(meta)
    return result


def lookup(handle):
    with lock:
        entry = streams.get(handle)
        check(entry,'试听已过期，请重新选择歌曲')
        streams.move_to_end(handle)
    path, track, mime, modified = entry
    check(valid_file(path) and path.stat().st_mtime_ns==modified,'原文件已变化，请重新选择歌曲')
    return path,track,mime


def chunks(path,track,output):
    args = FF+['-i',str(path),'-map',f'0:a:{track}',*output,'pipe:1']
    with subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                          creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)) as proc:
        try:
            yield from iter(lambda: proc.stdout.read(65536),b'')
        finally:
            if proc.poll() is None:
                proc.kill()


@router.get('/{handle}/peaks')
def peaks(handle:str):
    import numpy as np
    path,track,_ = lookup(handle)
    # Decode in small blocks, separately from playback. Retain only the
    # envelope, not the complete PCM of long recordings.
    parts = []
    for block in chunks(path,track,['-ac','1','-ar','8000','-f','s16le']):
        samples = np.frombuffer(block,dtype='<i2').astype(np.float32)
        parts.append(np.maximum.reduceat(np.abs(samples),np.arange(0,len(samples),128)))
    if not parts:
        return []
    values = np.concatenate(parts)
    boundaries = np.arange(min(600,len(values)))*len(values)//min(600,len(values))
    return (np.maximum.reduceat(values,boundaries)/32768).tolist()


@router.get('/{handle}/audio')
def audio(handle:str):
    path,track,mime = lookup(handle)
    if mime:
        return FileResponse(path, media_type=mime)

    # Decode only the chosen audio stream of videos and other containers.
    # The UI buffers this compressed preview for seeking, never the video.
    output = ['-ac','2','-ar','44100','-b:a','192k','-f','mp3']
    return StreamingResponse(chunks(path,track,output),media_type='audio/mpeg')
