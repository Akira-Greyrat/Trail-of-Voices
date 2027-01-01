"""Serial Whisper jobs. Child loads local weights once. The parent owns all edits."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from common import ASR, DATA, SR, load, save

KIND = 'training_asr'


def environment():
    from environment import worker_env
    return worker_env(dict(mode='roles', clean=True, device='auto', asr=True, japanese=False), 'fill')


def prepare(key, only=None, *, compare=False):
    from training_projects import directory
    from training_review import review
    record = review(load(directory(key)/'project.json'))
    if compare and not only:
        raise ValueError('请选择一条已有台词的录音')
    states = ('ready','review') if compare else ('missing',)
    targets = [dict(id=c['id'], revision=c['revision'], start=c['trimStart'], end=c['trimEnd'])
               for c in record['clips'] if c['state'] in states and c['length'] <= 30
               and (c.get('language') or 'ja') == 'ja'
               and (only is None or only == c['id'])]
    if not targets:
        if compare:
            raise ValueError('请选择一条有台词、未排除且不超过 30 秒的有效录音')
        raise ValueError('没有可补转写的录音，超过 30 秒请先裁剪')
    environment()
    return dict(kind=KIND, label='台词对照转写' if compare else '训练素材转写', text=record['name'], trainingId=key,
                model=f"Whisper small · 日语 · {len(targets)} 条", request=dict(targets=targets,compare=compare))


def merge(key, targets, results, *, compare=False):
    from training_projects import directory, mutation
    from training_review import publish
    with mutation:
        folder = directory(key)
        record = load(folder/'project.json')
        versions = {t['id']:t['revision'] for t in targets}
        count = 0
        for c in record['clips']:
            draft = results.get(c['id'], '').strip()
            if not draft or c.get('excluded') or versions.get(c['id']) != c.get('revision', 0):
                continue
            if compare and c['text']:
                # A suggestion is auxiliary. It must not invalidate an open edit of the same text.
                c['suggestion'] = draft
            elif not compare and not c['text']:
                c.update(text=draft, machine=draft, verified=False, revision=versions[c['id']]+1)
            else:
                continue
            count += 1
        if count:
            publish(folder, record)
        return count


class Transcription:
    def __init__(self, task):
        from training_projects import directory
        from training_review import audio_path
        self.key = task['trainingId']
        self.compare = task['request'].get('compare',False)
        self.targets = task['request']['targets']
        folder = directory(self.key)
        spec = [dict(t, path=str(audio_path(folder, t['id']))) for t in self.targets]
        env = environment()
        self.cancelled = False
        self.progress = dict(percent=1, msg='正在载入本地 Whisper small')
        self.temp = tempfile.TemporaryDirectory(dir=DATA, prefix='transcribe-')
        try:
            path = Path(self.temp.name)/'spec.json'
            save(path, spec)
            self.process = subprocess.Popen(
                [sys.executable, '-B', '-X', 'utf8', '-u', str(Path(__file__).resolve()), str(path)],
                env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                encoding='utf-8', errors='replace', creationflags=subprocess.CREATE_NO_WINDOW)
        except Exception:
            self.temp.cleanup()
            raise

    def cancel(self):
        self.cancelled = True
        if self.process.poll() is None:
            self.process.terminate()

    def wait(self):
        results = {}
        error = ''
        total = len(self.targets)
        try:
            with self.process.stdout as stream:
                for line in stream:
                    if line.startswith('DRAFT '):
                        key, text = json.loads(line[6:])
                        results[key] = text
                        self.progress = dict(percent=round(99*len(results)/total),
                                             msg=f'日语转写 · {len(results)} / {total}')
                    elif line.strip():
                        error = line.strip()[-250:]
            code = self.process.wait()
            if self.cancelled:
                return dict(state='stopped', msg='已停止转写')
            if code or len(results)!=total:
                return dict(state='error', msg='转写失败 · '+(error or '请检查本地环境'))
            count = merge(self.key, self.targets, results, compare=self.compare)
            if self.compare:
                return dict(state='done',msg='对照稿已生成，原台词已保留' if count else
                            '未生成对照稿，未识别出语音或录音已修改')
            return dict(state='done', msg=f'已补转写 {count} / {total} 条，请复核机器稿' if count else
                        '未补入台词，未识别出语音或录音已修改')
        finally:
            if self.process.poll() is None:
                self.process.kill()
                self.process.wait()
            self.temp.cleanup()


def transcribe(spec):
    import wave
    import numpy as np
    from scipy.signal import resample_poly
    import torch
    import whisper
    from environment import valid, MODEL
    if not valid(ASR, MODEL['asr'][2]):
        raise ValueError('请检查 Whisper small 权重')
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    model = whisper.load_model(str(ASR), device=device)
    with torch.inference_mode():
        for t in spec:
            with wave.open(t['path']) as fp:
                first = round(t['start']*SR)
                fp.setpos(first)
                raw = fp.readframes(round(t['end']*SR)-first)
            samples = np.frombuffer(raw, '<i2').astype(np.float32)/32768
            x = resample_poly(samples, 160, 441)
            result = model.transcribe(x, language='ja', fp16=device=='cuda', temperature=0,
                                      condition_on_previous_text=False, verbose=None)
            print('DRAFT '+json.dumps([t['id'],result['text'].strip()]), flush=True)


if __name__ == '__main__':
    transcribe(load(Path(sys.argv[1])))
