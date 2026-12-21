"""Versioned, offline data snapshots. Never replace the live profile."""
import stat
import json
import os
import shutil
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path

from fastapi import HTTPException
from environment import digest
from common import DATA, ROOT, load, save

MANIFEST = 'TrailOfVoices.backup.json'
POINTER = ROOT / 'data-preview-location.json'
EXCLUDE = {'app.lock', 'server.log', 'reader-speech', 'diagnostics', '.mcp-session.json', MANIFEST}


def inventory(root):
    def fail(error):
        raise error
    for folder, dirs, files in os.walk(root, onerror=fail):
        base = Path(folder)
        if base == root:
            dirs[:] = [name for name in dirs if name not in EXCLUDE]
        for name in dirs + files:
            path = base / name
            if path.is_symlink() or getattr(path.lstat(), 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                raise ValueError('数据中存在目录链接，请先移除链接再备份。')
        for name in files:
            path = base / name
            if (base == root and name in EXCLUDE) or name.endswith(('.tmp', '.part', '-wal', '-shm', '-journal')):
                continue
            yield path.relative_to(root)


def copy_database(source, target):
    with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as db, \
            closing(sqlite3.connect(target)) as dest:
        db.backup(dest)


def relocate(value, old, new):
    if isinstance(value, str) and (value == old or value.startswith(old + os.sep)):
        return new + value[len(old):]
    if isinstance(value, list):
        return [relocate(v, old, new) for v in value]
    if isinstance(value, dict):
        return {k: relocate(v, old, new) for k, v in value.items()}
    return value


def snapshot(action, dest, source=DATA):
    if action not in ('backup', 'restore', 'migrate'):
        raise ValueError('不支持此操作。')
    if not dest.is_absolute() or not dest.is_dir() or not source.is_absolute() or not source.is_dir():
        raise ValueError('请选择现有目录。')
    dest, source = dest.resolve(), source.resolve()
    if dest.is_relative_to(source) or dest.is_relative_to(DATA):
        raise ValueError('目标位置必须在当前数据和备份目录之外。')
    restore = action == 'restore'
    manifest = load(source / MANIFEST, {}) if restore else {}
    if not isinstance(manifest, dict):
        raise ValueError('无效的备份清单。')
    if restore and (manifest.get('format') != 'TrailOfVoices/1' or not isinstance(manifest.get('files'), dict)
                    or not Path(manifest.get('root', '')).is_absolute()):
        raise ValueError('请选择包含完整清单的声の軌跡备份文件夹。')
    if restore and not (source / 'preferences.json').is_file():
        raise ValueError('备份缺少应用设置。')
    old = manifest.get('root', str(source))
    files = list(inventory(source))
    if restore and set(manifest['files']) != {p.as_posix() for p in files}:
        raise ValueError('备份文件与清单不一致。')
    size = sum((source / rel).stat().st_size for rel in files)
    if shutil.disk_usage(dest).free < size + 1024**2:
        raise ValueError('目标磁盘可用空间不足。')
    name = '声の軌跡-' + ('备份' if action == 'backup' else '数据') + datetime.now().strftime('-%Y%m%d-%H%M%S-%f')
    target = dest / name
    checks = {}
    with tempfile.TemporaryDirectory(dir=dest, prefix='.trail-') as tmp:
        stage = Path(tmp) / 'profile'
        stage.mkdir()
        for rel in files:
            src, dst = source / rel, stage / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            if not restore and src.suffix in ('.sqlite', '.sqlite3', '.db') and src.stat().st_size:
                copy_database(src, dst)
            else:
                shutil.copyfile(src, dst)
            key = rel.as_posix()
            checks[key] = digest(dst)
            if not restore and src.suffix not in ('.sqlite', '.sqlite3', '.db') and checks[key] != digest(src):
                raise ValueError('文件在复制时发生变化，请暂停编辑后重试。')
            if restore and checks[key] != manifest['files'][key]:
                raise ValueError('备份校验失败，请重新选择完整备份。')
            if action != 'backup' and rel.suffix == '.json':
                doc = load(dst)
                updated = relocate(doc, old, str(target))
                if updated != doc:
                    save(dst, updated)
        if not restore and set(inventory(source)) != set(files):
            raise ValueError('文件列表已发生变化，请暂停编辑后重试。')
        if action == 'backup':
            save(stage / MANIFEST, dict(format='TrailOfVoices/1', root=old, files=checks))
        else:
            # Do not enable external clients or resume submitted work from a backup.
            if restore:
                cfg = load(stage / 'preferences.json', {})
                cfg.pop('mcp', None)
                save(stage / 'preferences.json', cfg)
            db = stage / 'tasks.sqlite3'
            if db.exists():
                with closing(sqlite3.connect(db)) as conn, conn:
                    if conn.execute("SELECT 1 FROM tasks WHERE state NOT IN ('done','stopped','error') LIMIT 1").fetchone():
                        raise ValueError('备份中有未完成的任务，无法切换。')
                    for uid, spec in conn.execute('SELECT id,spec FROM tasks').fetchall():
                        doc = relocate(json.loads(spec), old, str(target))
                        conn.execute('UPDATE tasks SET spec=? WHERE id=?', (json.dumps(doc, ensure_ascii=False), uid))
        stage.rename(target)
    return dict(path=str(target), count=len(files), bytes=size)


def install(app, mutex, busy):
    def state():
        pending = load(POINTER, {}).get('path')
        return dict(current=str(DATA), pending=pending if pending != str(DATA) else None)

    @app.get('/api/profile-data')
    def current():
        return state()

    @app.post('/api/profile-data/{action}')
    def operate(action: str, req: dict):
        try:
            with mutex:
                if action == 'open':
                    os.startfile(str(DATA))
                    return state()
                if action == 'cancel':
                    save(POINTER, dict(path=str(DATA)))
                    return state()
                if busy():
                    raise ValueError('请先完成或取消队列任务和下载，再操作数据。')
                if action != 'backup' and state()['pending']:
                    raise ValueError('已有待生效的位置，请重启或取消切换。')
                result = snapshot(action, Path(req.get('dest', '')),
                                  Path(req.get('source', '')) if action == 'restore' else DATA)
                if action != 'backup':
                    save(POINTER, dict(path=result['path']))
                return {**state(), **result}
        except (OSError, ValueError, TypeError, sqlite3.Error) as exc:
            raise HTTPException(400, '数据操作未完成。' + str(exc)) from exc
