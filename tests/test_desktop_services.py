import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from desktop_services import indexed_projects


class ProjectIndexTests(unittest.TestCase):
    def test_refresh_and_remove(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            db = root / 'projects.sqlite3'
            job = root / 'job'
            job.mkdir()
            req = job / 'request.json'
            req.write_text('{"name":"one"}')
            reads = []

            def summary(path):
                reads.append(path)
                return json.loads((path / 'request.json').read_text())

            def scan(active=None):
                return indexed_projects(db, [job], active, summary)[0]['name']

            self.assertEqual(scan(), 'one')
            self.assertEqual(scan(), 'one')
            self.assertEqual(len(reads), 1)
            req.write_text('{"name":"renamed"}')
            self.assertEqual(scan(), 'renamed')
            self.assertEqual(scan(job), 'renamed')
            self.assertEqual(scan(), 'renamed')
            self.assertEqual(len(reads), 4)
            self.assertEqual(indexed_projects(db, [], None, summary), [])
            self.assertEqual(scan(), 'renamed')
            self.assertEqual(len(reads), 5)

    def test_fallback_on_invalid_database(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            db = root / 'projects.sqlite3'
            db.write_bytes(b'bad index' * 100)
            with self.assertLogs(level='WARNING'):
                self.assertEqual(indexed_projects(db, [root], None, lambda _: {'name':'test'}), [{'name':'test'}])


if __name__ == '__main__':
    unittest.main()
