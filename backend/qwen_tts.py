"""Standalone multilingual generation using audio.cpp single-file GGUF models."""
import base64
from functools import lru_cache
from http.client import HTTPConnection
import json
from pathlib import Path
import re
import secrets
import socket
import subprocess
import tempfile
import time

from fastapi import HTTPException
from common import DATA, ROOT, FF, load, save

MODEL = 'qwen3-tts'
CONFIG = DATA / 'qwen-tts.json'
LANGUAGES = ('auto', 'chinese', 'english', 'japanese', 'korean', 'german', 'french',
             'russian', 'portuguese', 'spanish', 'italian')
DEVICES = ('vulkan', 'cuda', 'cpu')
RELEASE = 'v0.9.3'
RUNTIME_DIR = ROOT / 'runtime/qwen' / RELEASE
MODEL_DIR = ROOT / 'resources/tts/qwen'
RELEASES = 'https://github.com/0xShug0/audio.cpp/releases'


def runtime_url(package, part):
    check(isinstance(package, str) and package in ('cuda13.3', 'cuda12.4', 'vulkan', 'cpu-portable'),
          '请选择支持的 Windows x64 运行包')
    check(part == 'bin' or (part == 'cudart' and package.startswith('cuda')), '运行包类型无效')
    return f'{RELEASES}/download/{RELEASE}/audio-{RELEASE}-{part}-windows-x64-{package}.zip'


def check(ok, message):
    if not ok:
        raise HTTPException(400, message)


SMALL = 'qwen3-tts-0.6b'
LARGE = 'qwen3-tts-1.7b'
INDEX = 'index-tts-2.5'
COSY = 'cosyvoice3'
CATALOG = {
    SMALL: ('qwen3_tts', 'Qwen3-TTS-12Hz-0.6B-Base-GGUF'),
    LARGE: ('qwen3_tts', 'Qwen3-TTS-12Hz-1.7B-Base-GGUF'),
    INDEX: ('index_tts2', 'IndexTTS2.5-GGUF'),
    COSY: ('cosyvoice3', 'CosyVoice3-GGUF'),
}
MODELS = (MODEL, *CATALOG)  # MODEL remains the legacy Qwen-only alias.
INDEX_LANG = {'auto':'auto', 'chinese':'zh', 'english':'en', 'japanese':'ja', 'spanish':'es'}


def identify(path):
    try:
        stat = path.stat()
        if path.suffix.lower() != '.gguf' or stat.st_size < 100_000_000:
            return None
        return _header_model(path, stat.st_mtime_ns, stat.st_size)
    except OSError:
        return None


@lru_cache(maxsize=32)
def _header_model(path, mtime_ns, size):
    # The timestamp and size invalidate cached metadata when a GGUF is replaced.
    with path.open('rb') as f:
        header = f.read(256 * 1024)
    if not header.startswith(b'GGUF'):
        return None
    # Embedded model specs also list *other* downloadable variants. Read the actual
    # family and checkpoint configuration, never a filename from that list.
    family = re.search(rb'audiocpp\.model_spec\.family\x08\x00{3}.{8}([a-z0-9_]+)', header, re.S)
    if not family:
        return None
    if family[1] == b'cosyvoice3':
        return COSY
    if family[1] == b'index_tts2' and re.search(rb'version:\s*["\x27]?2\.5\b', header):
        return INDEX
    if family[1] == b'qwen3_tts' and re.search(rb'"tts_model_type"\s*:\s*"base"', header):
        size = re.search(rb'"tts_model_size"\s*:\s*"([^"]+)"', header)
        if size:
            return {b'0b6': SMALL, b'1b7': LARGE}.get(size[1])
    return None


def info():
    cfg = load(CONFIG, {})
    binary = Path(cfg.get('binary') or ROOT / 'runtime/qwen/audiocpp_server.exe')
    engine = binary.name.lower() == 'audiocpp_server.exe' and binary.is_file()
    # Shared Windows packages ship separate backend DLLs. Allow static/custom
    # builds with no detectable plugins to retain their manual device selection.
    detected = [key for key in ('vulkan', 'cuda') if engine and
                (binary.parent / f'ggml-{key}.dll').is_file()]
    devices = [*detected, 'cpu'] if detected else list(DEVICES)
    if binary.parent == RUNTIME_DIR / 'cpu-portable':
        devices = ['cpu']
    requested = cfg.get('device')
    device = requested if requested in devices else detected[0] if detected else 'cpu'
    cuda_runtime_missing = 'cuda' in detected and not any(binary.parent.glob('cudart64_*.dll'))
    paths = {}
    roots = {MODEL_DIR}
    legacy = Path(cfg['model']) if cfg.get('model') else None
    default = identify(legacy) if legacy else None
    if default in (SMALL, LARGE):
        paths[default] = legacy
    for key, path in cfg.get('models', {}).items():
        if key in CATALOG and identify(Path(path)) == key:
            paths[key] = Path(path)
    # Only inspect known neighbouring package directories, never scan a drive.
    for key, path in paths.items():
        if path.parent.name == CATALOG[key][1]:
            roots.add(path.parent.parent)
    for path in sorted(MODEL_DIR.glob('*.gguf')):
        key = identify(path)
        if key:
            paths.setdefault(key, path)
    for key, (_, directory) in CATALOG.items():
        if key in paths or key in cfg.get('models', {}):
            continue
        for root in sorted(roots):
            candidate = next((p for p in sorted((root / directory).glob('*.gguf')) if identify(p) == key), None)
            if candidate:
                paths[key] = candidate
                break
    qwen = default if default in (SMALL, LARGE) else next((k for k in (SMALL, LARGE) if k in paths), SMALL)
    models = {}
    for key, path in paths.items():
        try:
            models[key] = dict(path=str(path), bytes=path.stat().st_size)
        except OSError:
            continue
    return dict(binary=str(binary) if engine else '', model=models.get(qwen, {}).get('path', ''), default=qwen,
                models=models, device=device, devices=devices, ready=engine and bool(models),
                runtimeVersion=RELEASE, cudaRuntimeMissing=cuda_runtime_missing,
                runtimeDir=str(RUNTIME_DIR), modelDir=str(MODEL_DIR),
                fallbackFrom=requested if requested and requested != device else '')


def configure(item, value, target=None, *, installed_device=None):
    check(isinstance(value, str) and item in ('model', 'binary', 'device'), '配置项无效')
    cfg = load(CONFIG, {})
    if item == 'device':
        check(value in DEVICES, '请选择 Vulkan、CUDA 或 CPU')
    elif value:
        path = Path(value)
        check(path.is_absolute() and path.is_file(), '请选择已有文件')
        if item == 'binary':
            check(path.name.lower() == 'audiocpp_server.exe', '请选择 audio.cpp 的 audiocpp_server.exe')
            if installed_device is not None:
                check(installed_device in DEVICES, '运行包设备无效')
                cfg['device'] = installed_device
        else:
            key = identify(path)
            check(key and (target == key or (target is None and key in (SMALL, LARGE))),
                  '文件与所选模型不匹配，请检查模型版本并使用 audio.cpp 单文件 GGUF')
            slots = cfg.setdefault('models', {})
            original = identify(Path(cfg['model'])) if cfg.get('model') else None
            if original in (SMALL, LARGE):
                slots.setdefault(original, cfg['model'])
            slots[key] = value
            if key in (SMALL, LARGE) and (target is None or not original or original == key):
                cfg['model'] = value
    if item != 'model':
        if value:
            cfg[item] = value
        else:
            cfg.pop(item, None)
    save(CONFIG, cfg)
    return info()


def parameters(req, randomize=False):
    model = req.get('model', MODEL)
    language = req.get('language', 'auto' if model == COSY else 'chinese')
    allowed = ('auto',) if model == COSY else tuple(INDEX_LANG) if model == INDEX else LANGUAGES
    check(language in allowed, '所选模型不支持此语言设置')
    transcript = req.get('refText', '')
    check(isinstance(transcript, str) and len(transcript) <= 500, '参考文本最多 500 字')
    seed = req.get('seed', -1)
    check(type(seed) is int and -1 <= seed <= 2147483647, '种子应为 -1 至 2147483647 的整数')
    args = dict(language=language, refText=transcript.strip(),
                seed=secrets.randbelow(2147483648) if randomize and seed == -1 else seed)
    style = req.get('style', '')
    check(isinstance(style, str) and len(style) <= 300, '表演提示最多 300 字')
    if model in (INDEX, COSY):
        args['style'] = style.strip()
    else:
        check(not style, 'Qwen3-TTS Base 不支持文字表演提示')
    if model == INDEX:
        check(not args['refText'], 'IndexTTS 2.5 无需参考文本')
    if model == COSY:
        check(not (args['style'] and args['refText']), 'CosyVoice3 的表演提示和参考文本请二选一')
        check(req.get('temperature') is None, 'CosyVoice3 不支持温度设置')
    else:
        temperature = req.get('temperature', .9)
        check(type(temperature) in (int, float) and .1 <= temperature <= 1.5, '采样温度范围为 0.1 至 1.5')
        args['temperature'] = temperature
    return args


def reference_wav(source):
    check(isinstance(source, str) and Path(source).is_absolute() and Path(source).is_file(),
          '参考文件不存在，请重新选择')
    with tempfile.TemporaryDirectory(prefix='trail-reference-') as temp:
        ref = Path(temp) / 'ref.wav'
        result = subprocess.run(FF + ['-i', source, '-map', '0:a:0', '-t', '30', '-ac', '1',
                                '-ar', '24000', '-c:a', 'pcm_s16le', str(ref)],
                                creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True, timeout=40)
        check(not result.returncode and ref.stat().st_size >= 24000, '请使用至少半秒的有效参考音频')
        return ref.read_bytes()


def prepare(req, voice_name, reference, sample):
    cfg = info()
    model = req.get('model', MODEL)
    if model == MODEL:
        model = cfg.get('default', MODEL)
    path = cfg['model'] if model == MODEL else cfg['models'].get(model, {}).get('path')
    check(cfg['ready'] and path, '请在多语种生成环境中关联运行程序和所选模型')
    check(not req.get('checkpoint') or req['checkpoint'] == Path(path).name,
          '排队期间模型文件已更换，请重新提交')
    text = req.get('text')
    check(isinstance(text, str) and 0 < len(text.strip()) <= 500, '每条台词需 1 至 500 字')
    check(not req.get('voiceCaption'), '请选择参考录音，当前模型不支持文字创建音色')
    params = parameters(req, True)
    record = dict(model=model, text=text.strip(), voice=req.get('voice', ''), voiceName=voice_name,
                  references=req.get('references', []), defaultSample=sample, steps=0,
                  checkpoint=Path(path).name, **params)
    return dict(record=record, args=dict(text=text.strip(), reference=str(reference), **params),
                engine=dict(paths={model: Path(path)}, binary=Path(cfg['binary']), device=cfg['device']))


def identity(state):
    model, path = next(iter(state['paths'].items()))
    exe = state['binary']
    return (model, exe, exe.stat().st_mtime_ns, path, path.stat().st_mtime_ns, state['device'])


def speech_payload(model, req, encoded):
    opts = dict(text_chunk_size=120)
    if model == COSY:
        if req.get('style'):
            opts.update(template_name='instruct', instruct=req['style'])
        else:
            opts['template_name'] = 'zero_shot' if req['refText'] else 'cross_lingual'
    elif model == INDEX:
        opts.update(language=INDEX_LANG[req['language']], temperature=req['temperature'])
        if req.get('style'):
            opts.update(use_emotion_text=True, emotion_text=req['style'])
    else:
        opts.update(language=req['language'], temperature=req['temperature'],
                    x_vector_only_mode=not req['refText'])
    payload = dict(model=model, input=req['text'], seed=req['seed'], options=opts,
                   voice_ref=dict(type='base64', data=encoded))
    if req['refText']:
        payload['reference_text'] = req['refText']
    return payload


class Session:
    """Managed by the same serial queue, stop button and idle expiry as Irodori."""
    def __init__(self, state):
        self.model = next(iter(state['paths']))
        self.key = identity(state)
        self.loaded = False
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            self.port = s.getsockname()[1]
        self.temp = tempfile.TemporaryDirectory(prefix='trail-qwen-', ignore_cleanup_errors=True)
        config = Path(self.temp.name) / 'server.json'
        exe = state['binary']
        try:
            save(config, dict(models=[dict(id=self.model, family=CATALOG[self.model][0], task='tts', mode='offline',
                                            path=state['paths'][self.model].as_posix())]))
            self.proc = subprocess.Popen(
                [str(exe), '--config', str(config), '--host', '127.0.0.1', '--port', str(self.port),
                 '--no-ui', '--backend', state['device'], '--voice-dir', self.temp.name],
                cwd=exe.parent, creationflags=subprocess.CREATE_NO_WINDOW,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
        except Exception:
            self.temp.cleanup()
            raise

    def close(self):
        if self.proc.poll() is None:
            self.proc.terminate()
        self.proc.wait()
        self.temp.cleanup()

    def request(self, path, payload=None):
        conn = HTTPConnection('127.0.0.1', self.port, timeout=600 if payload else 1)
        try:
            conn.request('POST' if payload else 'GET', path,
                         json.dumps(payload, ensure_ascii=False).encode() if payload else None,
                         {'Content-Type': 'application/json'})
            response = conn.getresponse()
            data = response.read()
            if response.status != 200:
                raise RuntimeError('audio.cpp 合成失败，' + data.decode('utf-8', 'replace')[:400])
            return data
        finally:
            conn.close()

    def run(self, folder, req, update):
        begin = time.monotonic()
        # Pass only a 24 kHz mono WAV. Never pass local file paths in speech requests.
        encoded = base64.b64encode(reference_wav(req['reference'])).decode('ascii')
        if not self.loaded:
            deadline = time.monotonic() + 30
            while self.proc.poll() is None and time.monotonic() < deadline:
                try:
                    if json.loads(self.request('/health')).get('status') == 'ok':
                        break
                except OSError:
                    time.sleep(.1)
            else:
                raise RuntimeError('audio.cpp 启动失败，请检查运行目录中的依赖库或切换到 CPU')
        payload = speech_payload(self.model, req, encoded)
        update(dict(event='synth'))
        try:
            audio = self.request('/v1/audio/speech', payload)
        except OSError as exc:
            raise RuntimeError('audio.cpp 引擎连接中断，请检查显存或切换到 CPU') from exc
        check(audio[:4] == b'RIFF' and audio[8:12] == b'WAVE', 'audio.cpp 未返回 WAV 音频')
        (folder/'sample.wav').write_bytes(audio)
        self.loaded = True
        return round(time.monotonic() - begin, 2)
