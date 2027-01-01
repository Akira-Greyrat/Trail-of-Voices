"""Create the Windows portable archive from a built desktop directory."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
EXE = '声の軌跡 0.7.1.exe'
OUT = ROOT / '发行包-0.7.1/Trail-of-Voices-0.7.1-Windows-x64-Portable.zip'
PREFIX = '声の軌跡/'
REQUIRED = [
    'backend/cover_repair.py', 'backend/mcp_cover.py', 'backend/mix_timeline.py',
    'backend/rvc.py', 'backend/rvc_worker.py', 'backend/rvc_training.py', 'backend/cover_quality.py', 'backend/rvc_package.py',
    'backend/song.py', 'backend/song_worker.py', 'backend/song_mix.py',
    'backend/song_lyrics.py', 'backend/song_lyrics_worker.py', 'backend/cover_projects.py','backend/singers.py',
    'backend/cover_bundle.py',
    'backend/cover_run.py', 'backend/cover_source.py', 'backend/trial_segments.py', 'backend/seed_worker.py', 'backend/seed_vc.py',
    'backend/qwen_tts.py', 'backend/audio_cpp_install.py',
    'backend/speech_packs.py', 'backend/speech_packs.json', 'backend/cover_env.py', 'backend/cover_download.py', 'backend/generation_quality.py',
    'backend/github_favorites.py', 'backend/github_images.py', 'backend/github_languages.py',
    'backend/dialogue.py', 'backend/dialogue_languages.json',
    'backend/linguist.json', 'README.md', 'LICENSE', 'docs/images/cover.png',
    'backend/book_packages.py', 'backend/illustrations.py', 'backend/listening.py', 'AGENTS.md',
    EXE, 'backend/ebooks.py', 'backend/ebook_formats.py', 'backend/mcp_bridge.py', 'backend/mcp_workflow.py', 'backend/mcp_books.py', 'backend/mcp_service.py', 'backend/data_management.py', 'AI提示词.md', 'desktop/dist-071/index.html', 'desktop/dist-071/.vite/license.md',
    'backend/training_checkpoints.py', 'backend/training_lora.py', 'backend/training_fit.py', 'backend/training_quality.py', 'backend/books.py', 'backend/pronunciation.py', 'backend/reading_dictionary.py', 'backend/reader_speech.py', 'backend/storage_overview.py', 'backend/voice_packages.py', 'backend/training_cache.py', 'backend/training_analysis.py', 'backend/training_review.py', 'backend/training_asr.py', 'backend/training_projects.py', 'backend/training_env.py', 'backend/training_probe.py', 'backend/checkpoints.py', 'backend/task_queue.py', 'backend/desktop_tasks.py', 'backend/desktop_services.py', 'vendor/wsproto/__init__.py', 'backend/server.py', 'runtime/python/python.exe', 'runtime/ffmpeg/ffmpeg.exe',
    'runtime/ffmpeg/ffprobe.exe', 'runtime/MicrosoftEdgeWebview2Setup.exe',
    'models/campplus.onnx', 'models/eres2net.onnx', 'models/silero.onnx',
]


def builtin_files():
    manifest = ROOT / 'builtin-voices/manifest.json'
    catalog = json.loads(manifest.read_text('utf-8'))
    if len(catalog) != 2:
        raise ValueError('Expected two built-in voices')
    yield manifest.relative_to(ROOT).as_posix()
    for key, files in catalog.items():
        folder = manifest.parent / key
        for name, expected in files.items():
            path = folder / name
            if not path.resolve().is_relative_to(manifest.parent) or not path.is_file():
                raise ValueError(path)
            with path.open('rb') as source:
                digest = hashlib.sha256()
                for chunk in iter(lambda: source.read(1024 * 1024), b''):
                    digest.update(chunk)
            if digest.hexdigest() != expected:
                raise ValueError(f'Invalid built-in voice file: {path}')
            yield path.relative_to(ROOT).as_posix()


def package():
    # Stable and preview builds have the same Cargo output name.
    if b'desktop/dist-071/index.html' not in (ROOT / EXE).read_bytes():
        raise RuntimeError('Wrong launcher. Build with --features preview and copy the 0.7.1 executable.')
    partial = OUT.with_suffix('.part')
    OUT.parent.mkdir(exist_ok=True)
    voices = list(builtin_files())
    entries = [
        *voices,
        EXE, 'desktop/dist-071', 'desktop/README.md', 'backend', 'vendor', 'web',
        'runtime/python', 'runtime/ffmpeg', 'runtime/MicrosoftEdgeWebview2Setup.exe',
        '使用说明.md', 'AI提示词.md', 'AGENTS.md', 'LICENSE', 'README.md', 'docs/images',
        *(s for s in REQUIRED if s.startswith('models/')),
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
        missing = set(REQUIRED + voices) - names
        if missing or archive.testzip():
            raise RuntimeError(f'Incomplete archive, missing {missing}')
        if any(s.startswith(('data/', 'data-preview/', 'work/', 'resources/', 'runtime/engines/', 'runtime/tts/')) for s in names):
            raise RuntimeError('Unexpected local data in archive')
        html = archive.read(PREFIX + 'desktop/dist-071/index.html').decode()
        for ext in ('.css', '.js'):
            if not any(name.startswith('desktop/dist-071/assets/') and name.endswith(ext)
                       and '/' + name.replace('desktop/dist-071/', 'desktop/') in html for name in names):
                raise RuntimeError(f'Missing frontend asset {ext}')
    partial.replace(OUT)
    print('Validated', len(names), 'files,', OUT.stat().st_size, 'bytes')


if __name__ == '__main__':
    package()
