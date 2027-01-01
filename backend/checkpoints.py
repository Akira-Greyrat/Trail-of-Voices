"""Per-project checkpoints, scoped to one logical queue item across worker attempts."""
from pathlib import Path
import hashlib
import json
from common import save, load

LABELS = {'decode': '音轨解码', 'extract': '人声提取', 'cuts': '切句与特征',
          'analysis': '声纹比对', 'asr': '转写'}
FILES = ('resume.json', 'resume-rows.json')


def read(path):
    try:
        data = load(path)
        return data if isinstance(data, dict) else {}
    except (ValueError, OSError):
        return {}


def stamp(path):
    try:
        stat = path.stat()
        return [stat.st_size, stat.st_mtime_ns]
    except OSError:
        return None


def fingerprint(value):
    raw = json.dumps(value, sort_keys=True, ensure_ascii=False).encode()
    return hashlib.sha256(raw).hexdigest()


def hint(job, task_id):
    data = read(job / FILES[0])
    if data.get('task') != task_id:
        return ''
    stage = data.get('stage')
    if stage == 'asr':
        return f"转写已保存 {data.get('done', 0)} / {data.get('total', 0)} 句"
    return LABELS[stage] + '已保存' if isinstance(stage, str) and stage in LABELS else ''


class Checkpoints:
    def __init__(self, job, cfg, action, task_id):
        self.job = job
        self.enabled = bool(task_id) and action in ('process','match','fill')
        self.data = {}
        if not self.enabled:
            return
        # Names can be edited while processing. They never affect the samples.
        settings = {k:v for k,v in cfg.items() if k != 'name'}
        inputs = [Path(cfg['source'])] if action == 'process' else [job/'rows.json', job/'x.npy']
        if action == 'match':
            inputs += [job/name for name in ('f.npy','vad.npy','e.npy')]
        if action == 'process' and cfg.get('sub'):
            inputs.append(Path(cfg['sub']))
        if cfg.get('refs') and action != 'fill':
            inputs += sorted(p for p in Path(cfg['refs']).glob('*/*')
                             if p.suffix.lower() in ('.wav','.flac','.mp3','.m4a','.ogg'))
        key = fingerprint([1, task_id, action, settings, [(str(p), stamp(p)) for p in inputs]])
        self.data = read(job/FILES[0])
        if self.data.get('key') != key or not isinstance(self.data.get('steps'), dict):
            self.data = dict(task=task_id, key=key, steps={})

    def has(self, stage, files):
        if not self.enabled:
            return False
        steps = self.data['steps']
        expected = steps.get(stage)
        if (isinstance(expected, dict) and all(expected.get(f) is not None and
                                               stamp(self.job/f) == expected[f] for f in files)):
            return True
        # A missing or changed output invalidates every dependent stage.
        names = list(LABELS)
        for name in names[names.index(stage):]:
            steps.pop(name, None)
        return False

    def commit(self, stage, files, **fields):
        if not self.enabled:
            return
        self.data['steps'][stage] = {f:stamp(self.job/f) for f in files}
        self.data.update(stage=stage, **fields)
        save(self.job/FILES[0], self.data)

    def compared(self):
        if self.has('analysis', [FILES[1]]):
            rows = read(self.job/FILES[1]).get('rows')
            if isinstance(rows, list) and rows:
                return rows
        self.data.get('steps', {}).pop('asr', None)
        return None

    def save_comparison(self, rows):
        if self.enabled:
            save(self.job/FILES[1], dict(rows=rows))
            self.commit('analysis', [FILES[1]])

    def restore_batch(self, targets):
        if not self.has('asr', []):
            return 0
        values = self.data.get('values')
        if (not isinstance(values, list)
                or len(values) > len(targets)
                or any(not isinstance(v,list) or len(v)!=3 or not isinstance(v[0],str)
                       or not all(type(n) in (int,float) for n in v[1:]) for v in values)):
            return 0
        languages = self.data.get('languages', [])
        if languages and len(languages) != len(values):
            return 0
        for i, (row, result) in enumerate(zip(targets, values)):
            row.update(asr=result, text=result[0])
            if languages:
                row['language'], row['languageConfidence'] = languages[i]
        return len(values)

    def save_batch(self, targets, done):
        if self.enabled:
            self.commit('asr', [], done=done, total=len(targets),
                        values=[r['asr'] for r in targets[:done]],
                        languages=[[r.get('language'),r.get('languageConfidence')] for r in targets[:done]])

    def clear(self):
        if self.enabled:
            for name in FILES:
                try:
                    (self.job/name).unlink(missing_ok=True)
                except OSError as exc:
                    print('清理临时断点失败', exc, flush=True)
