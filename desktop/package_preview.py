"""Create the offline Windows preview archive from a built desktop directory."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
EXE = '声の軌跡 0.6.7 预览.exe'
OUT = ROOT / '声の軌跡-0.6.7-preview.1-Windows-x64.zip'
PREFIX = '声の軌跡/'
REQUIRED = [
    EXE, 'AI提示词.md', 'desktop/dist-067/index.html', 'desktop/dist-067/.vite/license.md',
    'backend/training_checkpoints.py', 'backend/training_lora.py', 'backend/training_fit.py', 'backend/training_quality.py', 'backend/books.py', 'backend/pronunciation.py', 'backend/reading_dictionary.py', 'backend/reader_speech.py', 'backend/storage_overview.py', 'backend/voice_packages.py', 'backend/training_cache.py', 'backend/training_analysis.py', 'backend/training_review.py', 'backend/training_asr.py', 'backend/training_projects.py', 'backend/training_env.py', 'backend/training_probe.py', 'backend/checkpoints.py', 'backend/task_queue.py', 'backend/desktop_tasks.py', 'backend/desktop_services.py', 'vendor/wsproto/__init__.py', 'backend/server.py', 'runtime/python/python.exe', 'runtime/ffmpeg/ffmpeg.exe',
    'runtime/ffmpeg/ffprobe.exe', 'runtime/MicrosoftEdgeWebview2Setup.exe',
    'models/campplus.onnx', 'models/eres2net.onnx', 'models/silero.onnx',
]


def package():
    # Stable and preview builds have the same Cargo output name.
    if b'desktop/dist-067/index.html' not in (ROOT / EXE).read_bytes():
        raise RuntimeError('Wrong launcher. Build with --features preview and copy the 0.6.7 executable.')
    partial = OUT.with_suffix('.part')
    entries = [
        EXE, 'desktop/dist-067', 'desktop/README.md', 'backend', 'vendor', 'web',
        'runtime/python', 'runtime/ffmpeg', 'runtime/MicrosoftEdgeWebview2Setup.exe',
        '使用说明.md', 'AI提示词.md', 'LICENSE', *(s for s in REQUIRED if s.startswith('models/')),
        *(p.name for p in ROOT.glob('*.dll') if p.name.startswith(('msvcp', 'vcruntime'))),
    ]
    with ZipFile(partial, 'w', compression=ZIP_DEFLATED, compresslevel=3) as archive:
        for entry in entries:
            base = ROOT / entry
            for file in sorted(base.rglob('*')) if base.is_dir() else [base]:
                name = file.relative_to(ROOT)
                if file.is_dir() or '__pycache__' in name.parts or file.suffix in ('.pyc', '.pyo'):
                    continue
                if name.parts[:2] == ('vendor', 'bin'):
                    continue
                archive.write(file, PREFIX + name.as_posix())
    with ZipFile(partial) as archive:
        names = {s.removeprefix(PREFIX) for s in archive.namelist()}
        missing = set(REQUIRED) - names
        if missing or archive.testzip():
            raise RuntimeError(f'Incomplete archive, missing {missing}')
        if any(s.startswith(('data/', 'data-preview/', 'work/', 'resources/', 'runtime/engines/')) for s in names):
            raise RuntimeError('Unexpected local data in archive')
        html = archive.read(PREFIX + 'desktop/dist-067/index.html').decode()
        for ext in ('.css', '.js'):
            if not any(name.startswith('desktop/dist-067/assets/') and name.endswith(ext)
                       and '/' + name.replace('desktop/dist-067/', 'desktop/') in html for name in names):
                raise RuntimeError(f'Missing frontend asset {ext}')
    partial.replace(OUT)
    print('Validated', len(names), 'files,', OUT.stat().st_size, 'bytes')


if __name__ == '__main__':
    package()
