"""One isolated Irodori worker per desktop instance. The caller serializes lifecycle changes."""
from collections import OrderedDict
import json
import subprocess
import tempfile
from pathlib import Path

import tts_env as engine


def identity(state, model):
    paths = state['paths']
    checkpoint = paths[model]
    return (state['python'], state['script'], paths['torch'], paths['codec'],
            checkpoint, checkpoint.stat().st_mtime_ns, paths['codec'].stat().st_mtime_ns)


class Session:
    def __init__(self, state, model):
        self.key = identity(state, model)
        self.model = model
        self.loaded = False
        self.checkpoint = str(state['paths'][model])
        self.codec = str(state['paths']['codec'])
        self.references_cache = OrderedDict()
        self.proc = subprocess.Popen(
            [str(state['python']), '-B', '-X', 'utf8', '-u', str(Path(__file__).with_name('tts_worker.py'))],
            cwd=state['script'].parent, env=engine.process_env(state),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW)

    def references(self, paths, convert):
        # Reuse the same converted files so Irodori's path-based encoder cache can hit.
        signature = []
        for path in paths:
            stat = Path(path).stat()
            signature.append((path, stat.st_size, stat.st_mtime_ns))
        key = tuple(paths)
        cached = self.references_cache.get(key)
        if cached and cached[0] == signature:
            self.references_cache.move_to_end(key)
            return cached[1]
        scratch = tempfile.TemporaryDirectory(prefix='voice-ref-',ignore_cleanup_errors=True)
        try:
            files = convert(paths, scratch.name)
        except Exception:
            scratch.cleanup()
            raise
        if cached:
            cached[2].cleanup()
        self.references_cache[key] = signature, files, scratch
        self.references_cache.move_to_end(key)
        if len(self.references_cache) > 32:
            _, (_, _, old) = self.references_cache.popitem(last=False)
            old.cleanup()
        return files

    def close(self):
        # terminate() also interrupts a blocked GPU call. No requests share this process.
        if self.proc.poll() is None:
            self.proc.terminate()
        self.proc.wait()
        try:
            self.proc.stdin.close()
        except OSError:  # Windows can also return EINVAL when a terminated pipe is flushed.
            pass
        self.proc.stdout.close()
        for _, _, temp in self.references_cache.values():
            temp.cleanup()
        self.references_cache.clear()

    def preload(self):
        if self.loaded:
            return 0
        with tempfile.TemporaryDirectory(prefix='voice-load-', ignore_cleanup_errors=True) as folder:
            return self.run(Path(folder), None, lambda event: None)

    def run(self, folder, request, update):
        marker = '@voice-event '+folder.name+' '
        data = dict(model=self.model, checkpoint=self.checkpoint, codec=self.codec, marker=marker,
                    output=str(folder/'sample.wav'), request=request, preload=request is None)
        with (folder/'synthesis.log').open('w', encoding='utf-8') as log:
            print(f'[worker] pid={self.proc.pid} reused={self.loaded}', file=log, flush=True)
            self.proc.stdin.write((json.dumps(data)+'\n').encode('ascii'))
            self.proc.stdin.flush()
            for raw in self.proc.stdout:
                line = raw.decode('utf-8', errors='replace').rstrip()
                if not line.startswith(marker):
                    if line:
                        print(line, file=log, flush=True)
                    continue
                msg = json.loads(line[len(marker):])
                if msg['event']=='done':
                    self.loaded = True
                    return msg['elapsed']
                if msg['event']=='error':
                    raise RuntimeError(msg['message'])
                update(msg)
            raise RuntimeError('推理进程已退出，请查看合成日志后重试')