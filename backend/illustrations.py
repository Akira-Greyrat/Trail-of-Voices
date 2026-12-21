"""Book-owned raster artwork. A picture follows a stable line ID or precedes the chapter."""
import hashlib
import re
import tempfile
from pathlib import Path
from collections import defaultdict

from fastapi.responses import FileResponse

import ebook_formats
from tts import check

MAX_IMAGE = 24 * 1024**2


def filename(name):
    check(isinstance(name, str) and re.fullmatch(r'(?:[0-9]{1,6}|[a-f0-9]{64})\.(jpeg|png|gif|webp)', name),
          '图片编号无效')
    return name


def path_for(folder, name):
    path = folder / 'images' / filename(name)
    check(path.resolve() == folder.resolve() / 'images' / name, '图片路径无效')
    return path


def response(folder, name):
    path = path_for(folder, name)
    check(path.is_file(), '找不到插图')
    return FileResponse(path, media_type='image/' + path.suffix[1:],
                        headers={'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=86400'})


def store(folder, data):
    ext = ebook_formats.raster(data)
    check(ext and len(data) <= MAX_IMAGE, '请选择 24 MB 以内的 JPEG、PNG、GIF 或 WebP 图片')
    name = hashlib.sha256(data).hexdigest() + '.' + ext
    target = path_for(folder, name)
    target.parent.mkdir(exist_ok=True)
    if not target.exists() or target.stat().st_size != len(data):
        # Publish only complete images, even if a previous write was interrupted.
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            temp = Path(tmp) / name
            temp.write_bytes(data)
            temp.replace(target)
    return name


def copy_from(source, dest, name):
    src = path_for(source, name)
    check(src.is_file() and src.stat().st_size <= MAX_IMAGE, '源插图不存在或过大')
    return store(dest, src.read_bytes())


def validate(chapter, pictures):
    check(isinstance(pictures, list) and len(pictures) <= 10000, '章节插图清单无效')
    ids = {row['id'] for row in chapter['lines']}
    clean = []
    for pic in pictures:
        check(isinstance(pic, dict) and isinstance(pic.get('after'), str)
              and (pic['after'] == '' or pic['after'] in ids), '插图位置无效')
        clean.append(dict(after=pic['after'], image=filename(pic.get('image'))))
    if clean:
        chapter['pictures'] = clean


def assets(book):
    result = {filename(book['cover'])} if book.get('cover') else set()
    for chapter in book['chapters']:
        validate(chapter, chapter.get('pictures', []))
        result.update(pic['image'] for pic in chapter.get('pictures', []))
    return result


def reanchor(chapter, lines):
    # When an anchor is deleted, keep its picture at the preceding surviving boundary.
    if not chapter.get('pictures'):
        return
    kept = {row['id'] for row in lines}
    previous = ''
    mapping = {}
    for row in chapter['lines']:
        if row['id'] in kept:
            previous = row['id']
        mapping[row['id']] = previous
    for pic in chapter['pictures']:
        pic['after'] = mapping.get(pic['after'], '')


def interleave(result, chapter):
    if not chapter.get('pictures'):
        return result
    pictures = defaultdict(list)
    for i, pic in enumerate(chapter['pictures']):
        pictures[pic['after']].append(dict(image=pic['image'], id=f"pic-{i}-{pic['image']}", text='', voiced=False))
    lines = result['lines']
    mixed = pictures[''][:]
    indices = []
    for i, line in enumerate(lines):
        indices.append(len(mixed))
        mixed.append(dict(line, ordinal=i))
        mixed.extend(pictures[line['id']])
    mark = result.get('mark')
    if mark:
        mark['index'] = next((i for i, x in enumerate(mixed) if x['id'] == mark.get('picture')), indices[mark['index']])
    result.update(lines=mixed, sentenceCount=len(lines), cueLines=[indices[i] for i in result['cueLines']])
    return result


def edit(folder, book, chapter, changes):
    import base64
    import binascii
    check(isinstance(changes, dict) and isinstance(changes.get('pictures'), list)
          and len(changes['pictures']) <= 10000, '图片清单无效')
    size = 0
    files = {}

    def resolve(image):
        nonlocal size
        check(isinstance(image, str), '请选择图片')
        if not image.startswith('data:'):
            check(path_for(folder, image).is_file(), '原图不存在，请重新添加')
            return image
        head, _, encoded = image.partition(',')
        size += len(encoded)
        check(head.endswith(';base64') and len(encoded) <= MAX_IMAGE * 4 // 3 and size <= 128 * 1024**2,
              '每张图片不超过 24 MB，单次添加不超过 96 MB')
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            check(False, '图片数据无效')
        ext = ebook_formats.raster(raw)
        check(ext, '请选择 JPEG、PNG、GIF 或 WebP 图片')
        name = hashlib.sha256(raw).hexdigest() + '.' + ext
        files[name] = raw
        return name

    items = []
    for pic in changes['pictures']:
        check(isinstance(pic, dict) and isinstance(pic.get('after'), str), '插图位置无效')
        items.append(dict(image=resolve(pic.get('image')), after=pic['after']))
    validate(chapter, items)
    chapter['pictures'] = items
    if 'cover' in changes:
        book['cover'] = resolve(changes['cover']) if changes['cover'] else ''
    for data in files.values():
        store(folder, data)
