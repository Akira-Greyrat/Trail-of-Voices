"""Derived local data. A cache miss must never block editing or training."""
import json
import sqlite3
from contextlib import contextmanager


class Cache:
    def __init__(self, db):
        self.db = db
        self.pending = []

    def read(self, kind, key, stamp):
        if self.db is None:
            return None
        try:
            row = self.db.execute("SELECT stamp, value FROM features WHERE kind=? AND id=?",
                                  (kind, key)).fetchone()
            if row and json.loads(row[0]) == stamp:
                return json.loads(row[1])
        except (ValueError, TypeError, sqlite3.Error):
            return None

    def write(self, kind, key, stamp, value):
        if self.db is not None:
            try:
                self.pending.append((kind, key, json.dumps(stamp), json.dumps(value, allow_nan=False)))
                if len(self.pending) >= 64:
                    self.flush()
            except ValueError:
                pass

    def flush(self):
        if not self.pending:
            return
        try:
            with self.db:
                self.db.executemany("INSERT OR REPLACE INTO features VALUES (?,?,?,?)", self.pending)
        except sqlite3.Error:
            pass
        finally:
            self.pending.clear()


@contextmanager
def features(folder):
    db = None
    try:
        try:
            path = folder/'analysis.sqlite3'
            if (folder/'project.json').is_file() and path.resolve() == path.absolute():
                db = sqlite3.connect(path, timeout=.2, check_same_thread=False)
                db.execute("CREATE TABLE IF NOT EXISTS features (kind TEXT, id TEXT, stamp TEXT, "
                           "value TEXT, PRIMARY KEY(kind,id)) WITHOUT ROWID")
        except sqlite3.Error:
            if db is not None:
                db.close()
            db = None
        cache = Cache(db)
        try:
            yield cache
        finally:
            cache.flush()
    finally:
        if db is not None:
            db.close()
