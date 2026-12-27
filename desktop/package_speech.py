"""Build optional speech engine ZIPs before packaging the lightweight app."""
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from bundle_speech import KITS, ROOT, stage

OUT = ROOT / '发行包-0.7.1'
CATALOG = ROOT / 'backend/speech_packs.json'


def build():
    # Input is the verified build kit, never the user's active runtime or resources.
    kits = ROOT / 'runtime/tts'
    stage(kits)
    OUT.mkdir(exist_ok=True)
    catalog = {}
    for version, (_, _, _, python, scripts, extra) in KITS.items():
        base = kits / version
        name = f'Trail-of-Voices-Runtime-{version}-Windows-x64.zip'
        target = OUT / name
        partial = target.with_suffix('.part')
        with ZipFile(partial, 'w') as archive:
            for entry in (python, scripts, *extra):
                folder = base / entry
                for file in sorted(folder.rglob('*')) if folder.is_dir() else [folder]:
                    relative = file.relative_to(base)
                    if 'Scripts' in relative.parts or '__pycache__' in relative.parts:
                        continue
                    if file.suffix in ('.pyc', '.pyo', '.whl') or file.is_dir():
                        continue
                    if (not file.resolve().is_relative_to(base.resolve()) or
                            file.suffix == '.safetensors' or '/site-packages/torch/' in relative.as_posix()):
                        raise ValueError(file)
                    archive.writestr(ZipInfo(relative.as_posix()), file.read_bytes(),
                                     compress_type=ZIP_DEFLATED, compresslevel=5)
        with ZipFile(partial) as archive:
            for required in (python+'/python.exe', scripts+'/infer.py', scripts+'/train.py',
                             scripts+'/irodori_tts/inference_runtime.py', scripts+'/LICENSE'):
                archive.getinfo(required)
            if archive.testzip():
                raise ValueError(name)
            size = sum(file.file_size for file in archive.infolist())
        sha = hashlib.sha256()
        with partial.open('rb') as stream:
            for chunk in iter(lambda: stream.read(4 * 1024 * 1024), b''):
                sha.update(chunk)
        partial.replace(target)
        catalog[version] = dict(name=name, sha256=sha.hexdigest(), bytes=target.stat().st_size, unpacked=size)
        print(version, catalog[version], flush=True)
    CATALOG.write_text(json.dumps(catalog, indent=2)+'\n', encoding='utf8')


if __name__ == '__main__':
    build()
