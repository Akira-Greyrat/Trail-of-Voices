"""Preview-only services. Project folders remain the source of truth."""
import asyncio
import json
import logging
import secrets
import sqlite3
import struct
import time
import wave
from contextlib import closing

from fastapi import HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import Response


def fingerprint(folder):
    stamps = []
    for name in ('', 'request.json', 'media.json', 'status.json', 'export.json'):
        try:
            stat = (folder / name).stat()
            stamps.extend((stat.st_mtime_ns, stat.st_size))
        except FileNotFoundError:
            stamps.extend((0, 0))
    return json.dumps(stamps)


def indexed_projects(database, folders, active, summary):
    """Refresh changed summaries only. Never write to existing project folders."""
    try:
        with closing(sqlite3.connect(database, timeout=0.25)) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS projects_v1 (path TEXT PRIMARY KEY, stamp TEXT, payload TEXT)')
            cached = {path: (stamp, payload) for path, stamp, payload in
                      db.execute('SELECT path, stamp, payload FROM projects_v1')}
            results = []
            for folder in folders:
                path = str(folder)
                previous = cached.pop(path, None)
                stamp = fingerprint(folder)
                if folder != active and previous and stamp == previous[0]:
                    record = json.loads(previous[1])
                    if not record.get('export'):
                        results.append(record)
                        continue
                record = summary(folder)
                results.append(record)
                # Exports may be moved outside the project. Check their existence on every read.
                if folder == active or (folder / 'export.json').exists():
                    if previous:
                        db.execute('DELETE FROM projects_v1 WHERE path=?', (path,))
                elif stamp == fingerprint(folder):
                    db.execute('INSERT OR REPLACE INTO projects_v1 VALUES (?,?,?)',
                               (path, stamp, json.dumps(record, ensure_ascii=False)))
            db.executemany('DELETE FROM projects_v1 WHERE path=?', ((p,) for p in cached))
            return results
    except (sqlite3.Error, OSError, ValueError):
        logging.warning('Project index unavailable, reading project files directly', exc_info=True)
        return [summary(folder) for folder in folders]


def clip_pcm(path, start, end):
    if not 0 <= start < end <= start + 60 or not path.is_file():
        raise HTTPException(400, '请选择 60 秒内的有效片段')
    with wave.open(str(path), 'rb') as track:
        rate, channels = track.getframerate(), track.getnchannels()
        if track.getsampwidth() != 2 or channels not in (1, 2) or rate != 44100:
            raise HTTPException(415, '此格式请使用内置播放器')
        begin = round(start * rate)
        limit = min(track.getnframes(), round(end * rate))
        if limit <= begin:
            raise HTTPException(400, '片段超出音轨')
        track.setpos(begin)
        pcm = track.readframes(limit - begin)
        return Response(struct.pack('<IHH', rate, channels, 16) + pcm, media_type='application/octet-stream')


def install_events(app, token, snapshot):
    @app.websocket('/api/events')
    async def events(ws: WebSocket):
        host, port = ws.scope['server']
        if ws.headers.get('origin') != f'http://{host}:{port}':
            await ws.close(code=1008)
            return
        await ws.accept()
        try:
            key = await asyncio.wait_for(ws.receive_text(), timeout=5)
            if not secrets.compare_digest(key.encode(), token.encode()):
                await ws.close(code=1008)
                return
            previous = {}
            heartbeat = 0
            while True:
                values = await asyncio.to_thread(snapshot)
                changed = {k: v for k, v in values.items() if previous.get(k) != v or k not in previous}
                now = time.monotonic()
                if changed or now >= heartbeat:
                    await ws.send_json(changed)
                    heartbeat = now + 10
                previous = values
                busy = any(item and item.get('state') == 'running' for item in values.values())
                try:
                    message = await asyncio.wait_for(ws.receive(), timeout=0.2 if busy else 0.85)
                    if message['type'] == 'websocket.disconnect':
                        return
                except asyncio.TimeoutError:
                    pass
        except (asyncio.TimeoutError, WebSocketDisconnect, OSError):
            return
