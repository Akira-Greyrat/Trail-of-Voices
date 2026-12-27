"""Approximate local language totals. GitHub totals come directly from /languages."""
import json
import os
import stat
import time
from collections import Counter
from pathlib import Path

# Extracted from Linguist's languages.yml. Keep language colors for the API and
# file associations for programming/markup languages, folded into parent groups.
DATA = json.loads(Path(__file__).with_name('linguist.json').read_text(encoding='utf8'))
FILES = DATA['files']
SKIP = frozenset("""
.git .svn .hg .idea .vscode .vs .gradle .cache .nuxt .next .turbo .venv .tox .env
.mypy_cache .pytest_cache __pycache__ node_modules bower_components vendor vendors
third_party third-party external venv virtualenv site-packages pods deriveddata
build dist out target coverage obj bin generated __generated__ .dart_tool
""".split())


def summary(sample, source):
    if not sample:
        return None
    sizes = sample['bytes']
    return dict(source=source, checked=sample['checked'], partial=sample.get('partial', False),
                languages=[dict(name=name, bytes=size, color=DATA['colors'].get(name, '#8b949e'))
                           for name, size in sorted(sizes.items(), key=lambda item: (-item[1], item[0]))])


def scan(folder):
    """Count file sizes only. Don't follow symlinks or Windows junctions."""
    if folder == folder.parent:
        raise ValueError('请选择项目目录，不能扫描整个磁盘')
    totals = Counter()
    pending = [folder]
    partial = False
    while pending:
        directory = pending.pop()
        try:
            with os.scandir(directory) as entries:
                for entry in entries:
                    name = entry.name
                    low = name.lower()
                    if low in SKIP or low.endswith(('.min.js', '.min.css', '.bundle.js', '.map')):
                        continue
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError:
                        partial = True
                        continue
                    if getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                        continue
                    if stat.S_ISDIR(info.st_mode):
                        pending.append(entry.path)
                    elif stat.S_ISREG(info.st_mode) and info.st_size:
                        suffix = os.path.splitext(name)[1]
                        language = FILES.get(name) or FILES.get(suffix) or FILES.get(suffix.lower())
                        if language:
                            totals[language] += info.st_size
        except OSError:
            if directory == folder:
                raise
            partial = True
    return dict(bytes=dict(totals), checked=time.time(), partial=partial)
