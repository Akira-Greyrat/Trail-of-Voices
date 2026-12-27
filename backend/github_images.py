"""README images only. Local project files stay in place, remote images are cached."""
import hashlib
import os
import posixpath
import re
import uuid
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import requests
from fastapi import HTTPException, Response

MAX_IMAGE = 10 * 1024 * 1024
HOSTS = {'img.shields.io', 'raw.githubusercontent.com', 'user-images.githubusercontent.com',
         'avatars.githubusercontent.com', 'camo.githubusercontent.com'}


def image_response(data):
    # Return only an image to a fetch() request. SVG is used only as an img blob.
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        mime = 'png'
    elif data.startswith(b'\xff\xd8\xff'):
        mime = 'jpeg'
    elif data.startswith((b'GIF87a', b'GIF89a')):
        mime = 'gif'
    elif data.startswith(b'RIFF') and data[8:12] == b'WEBP':
        mime = 'webp'
    elif re.match(rb'(?:<\?xml[^>]*>\s*)?<svg[\s>]', data[:2048].removeprefix(b'\xef\xbb\xbf').lstrip()):
        mime = 'svg+xml'
    else:
        raise ValueError('unsupported image')
    return Response(data, media_type='image/' + mime, headers={
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox"})


def read_image(file):
    with file.open('rb') as stream:
        data = stream.read(MAX_IMAGE + 1)
    if len(data) > MAX_IMAGE:
        raise ValueError('oversized image')
    return image_response(data)


def download(url):
    with requests.get(url, timeout=(3, 6), stream=True, allow_redirects=False) as response:
        if response.status_code != 200:
            raise ValueError('image unavailable')
        data = bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            if len(data) > MAX_IMAGE:
                raise ValueError('oversized image')
    return image_response(bytes(data))


def resolve_image(src, folder, repo, remote):
    url = urlsplit(src)
    if url.scheme or url.netloc:
        if url.scheme != 'https' or url.netloc.lower() not in HOSTS or '\\' in src:
            raise ValueError('unsupported image host')
        return url._replace(fragment='').geturl()
    path = unquote(url.path)
    if not path or any(c in path for c in '\\:\x00') or path.startswith('//'):
        raise ValueError('invalid image path')
    base = '' if path.startswith('/') else posixpath.dirname(remote.get('readmePath', '')) if not folder else ''
    path = posixpath.normpath(posixpath.join(base, path.lstrip('/')))
    if path == '..' or path.startswith('../') or path.startswith('/'):
        raise ValueError('outside repository')
    if folder:
        file = (folder / path).resolve()
        if not file.is_relative_to(folder) or not file.is_file():
            raise ValueError('missing project image')
        return file
    if not repo:
        raise ValueError('no repository')
    ref = remote.get('branch') or 'HEAD'
    return f'https://raw.githubusercontent.com/{repo}/{quote(ref)}/{quote(path)}'


def serve(src, folder, repo, remote, cache, lock, still_current):
    try:
        target = resolve_image(src, folder, repo, remote)
        if isinstance(target, Path):
            return read_image(target)
        name = hashlib.sha256(target.encode()).hexdigest()
        file = cache / (name + '.img')
        cached = file.is_file()
        # Recheck only after a successful metadata update. Stay usable offline.
        if cached and file.stat().st_mtime >= remote.get('checked', 0):
            return read_image(file)
        try:
            image = download(target)
        except (ValueError, requests.RequestException):
            if cached:
                return read_image(file)
            raise
        with lock:
            if still_current():
                cache.mkdir(parents=True, exist_ok=True)
                tmp = cache / (uuid.uuid4().hex + '.tmp')
                try:
                    tmp.write_bytes(image.body)
                    os.replace(tmp, file)
                finally:
                    tmp.unlink(missing_ok=True)
        return image
    except (OSError, RuntimeError, ValueError, requests.RequestException) as exc:
        raise HTTPException(404, 'README 图片不可用') from exc
