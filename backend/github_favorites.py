"""Local GitHub favorites. Read project files as text only, never run repository code."""
import base64
import binascii
import configparser
import json
import os
import re
import threading
import time
import uuid
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlsplit

import requests
from fastapi import APIRouter, HTTPException

from common import DATA, load, save
import github_languages as languages
import github_images

router = APIRouter(prefix='/api/github')
ROOT = DATA / 'github'
lock = threading.RLock()
LIMIT = 1024 * 1024
SLUG = re.compile(r'[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}')
KEY = re.compile(r'[0-9a-f]{32}')
APP = Path(__file__).resolve().parents[1]
BUILTIN_REPO = 'Akira-Greyrat/Trail-of-Voices'
BUILTIN_KEY = uuid.uuid5(uuid.NAMESPACE_URL, 'https://github.com/' + BUILTIN_REPO).hex


def builtin():
    return dict(id=BUILTIN_KEY, repo=BUILTIN_REPO, path='', added=0)


def is_builtin(row):
    return row['repo'].casefold() == BUILTIN_REPO.casefold()


def dismissed_default():
    # Only suppress automatic insertion. A later manual favorite works normally.
    return ROOT / 'trail-of-voices.removed'


def slug(value):
    """Extract the repository only. Never store credentials, branches or query strings."""
    value = value.strip()
    if value.startswith('git@github.com:'):
        value = value.split(':', 1)[1]
    if value.lower().startswith(('github.com/', 'www.github.com/')):
        value = 'https://' + value
    if '://' in value:
        try:
            url = urlsplit(value)
            if url.scheme not in ('https', 'http', 'ssh', 'git') or url.hostname not in ('github.com', 'www.github.com'):
                return ''
            value = '/'.join(url.path.strip('/').split('/')[:2])
        except ValueError:
            return ''
    value = value.rstrip('/').removesuffix('.git')
    return value if SLUG.fullmatch(value) and value.split('/')[1].strip('.') else ''


def directory(value):
    p = Path(value.strip().strip('"'))
    if not p.is_absolute() or str(p).startswith('\\\\') or not p.is_dir():
        raise HTTPException(400, '请选择本机已有的项目文件夹')
    p = p.resolve()
    if str(p).startswith('\\\\'):
        raise HTTPException(400, '仅支持本地目录')
    return p


def read_text(path, root):
    try:
        if not path.resolve().is_relative_to(root) or not path.is_file():
            return ''
        with path.open('rb') as f:
            data = f.read(LIMIT + 1)
        if b'\0' in data:
            return ''
        try:
            text = data[:LIMIT].decode('utf-8-sig')
        except UnicodeDecodeError:
            text = data[:LIMIT].decode('gb18030', 'replace')
        return text + ('\n\n（文件过大，仅显示前 1 MiB）' if len(data) > LIMIT else '')
    except (OSError, RuntimeError):
        return ''


def origin(folder):
    # Do not follow git includes or expand environment variables.
    config = configparser.RawConfigParser(strict=False)
    try:
        config.read_string(read_text(folder / '.git/config', folder))
        remotes = sorted((s for s in config.sections() if s.startswith('remote "')),
                         key=lambda s: s != 'remote "origin"')
        for section in remotes:
            repo = slug(config.get(section, 'url', fallback='') or '')
            if repo:
                return repo
    except configparser.Error:
        pass
    return ''


def local_docs(folder):
    docs = {}
    readme = read_text(folder / 'README.md', folder)
    if readme.strip():
        docs['readme'] = readme
    files = [p for p in folder.iterdir() if re.fullmatch(r'(?:license|licence|copying)(?:[._-].*)?', p.name, re.I)]
    for path in sorted(files, key=lambda p: (p.name.lower() != 'license.md', len(p.name), p.name)):
        text = read_text(path, folder)
        if text.strip():
            docs['license'] = text
            break
    return docs


def license_id(text):
    head = text[:5000].lower()
    for marker, name in [('permission is hereby granted, free of charge', 'MIT'),
                         ('mit license', 'MIT'), ('apache license', 'Apache-2.0'),
                         ('gnu general public license', 'GPL'), ('mozilla public license', 'MPL')]:
        if marker in head:
            return name if name != 'Apache-2.0' or 'version 2.0' in head else 'Apache'
    return ''


def normalize_tags(values):
    if not isinstance(values,list):
        raise HTTPException(400,'标签应为列表')
    tags = {}
    for value in values:
        if not isinstance(value,str) or not 1<=len(value.strip())<=32 or re.search(r'[\x00-\x1f,，、;；]',value):
            raise HTTPException(400,'每个标签限 1 至 32 个字符，不能包含分隔符')
        name = value.strip()
        tags.setdefault(name.lower(),name)
    if len(tags)>20:
        raise HTTPException(400,'每个项目最多 20 个标签')
    return list(tags.values())


def public(row, detail=False):
    local, remote = row.get('local', {}), row.get('remote', {})
    path, repo = row['path'], row['repo']
    built_in = is_builtin(row)
    direct = False
    if detail and path:
        try:
            local = local_docs(directory(path))
            direct = True
        except (OSError, HTTPException):
            pass  # Allow the last snapshot when the directory has gone offline.
    license_text = local.get('license') or remote.get('license', '')
    ident = (license_id(license_text) if local.get('license') else remote.get('spdx')) or ''
    if not ident and license_text:
        ident = license_id(license_text)
    out = dict(id=row['id'], builtin=built_in, name=repo.split('/')[-1] if repo else Path(path).name,
               repo=repo, path=path, available=bool(path and Path(path).is_dir()),
               license=ident or ('许可' if license_text else '查看许可'),
               version=remote.get('version', ''), kind=remote.get('kind', ''),
               description=remote.get('description', ''), language=remote.get('language', ''),
               composition=languages.summary(remote.get('composition'), 'github')
                           or languages.summary(row.get('scan'), 'local'),
               checked=remote.get('checked', 0), added=row['added'], tags=row.get('tags',[]))
    if built_in:
        out.update(name='声の軌跡', license=ident or 'AGPL-3.0',
                   description=out['description'] or '声之轨迹 · 本地 AI 语音工作站，支持人声分离、语音生成与有声书制作。')
    if detail:
        out.update(readme=local.get('readme', '') if path else remote.get('readme', ''),
                   direct=direct, readmePath='README.md' if path else remote.get('readmePath', 'README.md' if 'readme' in remote else ''),
                   branch=remote.get('branch') or 'HEAD',
                   licenseText=license_text, localReadme=bool(local.get('readme')),
                   localLicense=bool(local.get('license')))
        if built_in:
            if not path and not out['readme']:
                out.update(readme=read_text(APP / 'README.md', APP), readmePath='README.md', bundledReadme=True)
            if not license_text:
                out.update(licenseText=read_text(APP / 'LICENSE', APP), bundledLicense=True)
    return out


def file_for(key):
    if not KEY.fullmatch(key):
        raise HTTPException(404, '项目不存在')
    return ROOT / (key + '.json')


def find(key):
    row = load(file_for(key))
    if not row and key == BUILTIN_KEY:
        row = next((r for r in rows() if r['id'] == key), None)
    if not row:
        raise HTTPException(404, '项目已移出收藏')
    return row


def rows():
    # Fresh installations need no seed data. Reuse an existing favorite and its cache.
    found = False
    for p in ROOT.glob('*.json'):
        if KEY.fullmatch(p.stem):
            row = load(p)
            found |= is_builtin(row)
            yield row
    if not found and not dismissed_default().exists():
        yield builtin()


@router.get('')
def listing():
    with lock:
        return sorted(map(public, rows()), key=lambda r: r['added'], reverse=True)


@router.get('/{key}')
def detail(key: str):
    with lock:
        row = find(key)
    return public(row, True)


@router.post('/{key}/image')
def readme_image(key: str, req: dict):
    row = find(key)
    src = req.get('src')
    if not isinstance(src, str) or not 0 < len(src) <= 4096:
        raise HTTPException(400, '无效的图片地址')
    folder = directory(row['path']) if row['path'] else None
    if not folder and is_builtin(row) and not row.get('remote', {}).get('readme'):
        if not re.fullmatch(r'docs/images/[a-zA-Z0-9_-]+\.png', src):
            raise HTTPException(404, '没有此内置图片')
        folder = APP

    def current():
        latest = load(file_for(key))
        return latest and latest['repo'] == row['repo'] and latest['path'] == row['path']

    return github_images.serve(src, folder, slug(row['repo']), row.get('remote', {}),
                               ROOT / 'images' / key, lock, current)


@router.post('/save')
def favorite(req: dict):
    tags = normalize_tags(req['tags']) if 'tags' in req else None
    url, path, key = (str(req.get(k, '')).strip() for k in ('url', 'path', 'id'))
    repo = slug(url)
    if url and not repo:
        raise HTTPException(400, '请输入有效的 GitHub 项目网址或 owner/repo')
    folder = directory(path) if path else None
    if folder:
        path = str(folder)
        detected = origin(folder)
        if repo and detected and repo.lower() != detected.lower():
            raise HTTPException(400, '该目录的 Git 仓库是 ' + detected + '，与填写的网址不符')
        repo = repo or detected
    if not repo and not path:
        raise HTTPException(400, '请填写 GitHub 网址或选择本地文件夹')
    with lock:
        ROOT.mkdir(parents=True, exist_ok=True)
        row = find(key) if key else None
        matches = [r for r in rows() if r['id'] != key and
                   ((repo and repo.lower() == r['repo'].lower()) or
                    (path and r['path'] and Path(path) == Path(r['path'])))]
        if matches:
            if key or len(matches) > 1:
                raise HTTPException(409, '该网址或目录已在其他收藏中，请检查关联')
            row = matches[0]
            if path and row['path'] and Path(path) != Path(row['path']):
                raise HTTPException(409, '该仓库已关联其他目录，请在项目详情中修改')
            if repo and row['repo'] and repo.lower() != row['repo'].lower():
                raise HTTPException(409, '该目录已关联其他仓库，请在项目详情中修改')
            repo, path = row['repo'] or repo, path or row['path']
        row = row or dict(id=uuid.uuid4().hex, added=time.time(), repo='', path='')
        if tags is not None:
            row['tags'] = tags if key else normalize_tags([*row.get('tags',[]), *tags])
        if row['repo'].lower() != repo.lower():
            if is_builtin(row):
                dismissed_default().touch()
            row.pop('remote', None)
        if row['path'] != path:
            row.pop('scan', None)
            row.get('remote', {}).pop('syncedPush', None)
        if folder:
            row['local'] = local_docs(folder)
        elif not path:
            row.pop('local', None)
        row.update(repo=repo, path=path)
        save(file_for(row['id']), row)
        return public(row, True)


@router.post('/{key}/tags')
def update_tags(key: str, req: dict):
    tags = normalize_tags(req.get('tags'))
    with lock:
        row = find(key)
        row['tags'] = tags
        ROOT.mkdir(parents=True,exist_ok=True)
        save(file_for(key),row)
        return dict(tags=tags)


@router.post('/{key}/remove')
def remove(key: str):
    with lock:
        row = find(key)
        if is_builtin(row):
            ROOT.mkdir(parents=True, exist_ok=True)
            dismissed_default().touch()
        cache = ROOT / 'images' / key
        if cache.is_dir() and cache.resolve() == cache:
            for file in cache.glob('*.img'):
                if re.fullmatch(r'[0-9a-f]{64}\.img', file.name):
                    file.unlink(missing_ok=True)
            if not any(cache.iterdir()):
                cache.rmdir()
        file_for(key).unlink(missing_ok=True)
    return {'ok': True}


@router.post('/{key}/open')
def open_item(key: str, req: dict):
    row = find(key)
    repo = slug(row['repo'])
    kind = req.get('kind')
    if kind == 'folder':
        target = str(directory(row['path']))
    elif kind == 'link':
        target = str(req.get('url', ''))
        if not re.fullmatch(r'https?://[a-zA-Z0-9.-]+(?::\d+)?(?:/[^\s"\\\x00-\x1f]*)?', target):
            raise HTTPException(400, '不支持此链接')
    elif repo and kind in ('repo', 'release'):
        target = 'https://github.com/' + repo
        if kind == 'release':
            target += '/tags' if row.get('remote', {}).get('kind') == 'tag' else '/releases/latest'
    else:
        raise HTTPException(400, '请先关联 GitHub 项目')
    os.startfile(target)
    return {'ok': True}


class FetchError(Exception):
    pass


class RateLimited(Exception):
    """Stop the whole API refresh, including the remaining optional fields."""


_retry_at = 0


def check_quota(response=None):
    global _retry_at
    now = time.time()
    with lock:
        if response is not None:
            headers = response.headers
            exhausted = headers.get('x-ratelimit-remaining') == '0'
            retry = headers.get('retry-after', '')
            limited = response.status_code == 429 or (response.status_code == 403 and
                (exhausted or retry or b'rate limit' in next(response.iter_content(4096), b'').lower()))
            if not exhausted and not limited:
                return
            try:
                delay = int(retry) if retry.isdigit() else (
                    parsedate_to_datetime(retry).timestamp() - now if retry else 0)
            except (TypeError, ValueError, OverflowError):
                delay = 0
            reset = headers.get('x-ratelimit-reset', '')
            if exhausted and reset.isdigit() and len(reset) <= 10:
                delay = max(delay, int(reset) - now)
            _retry_at = max(_retry_at, now + (delay if delay > 0 else 60))
            if response.status_code not in (403, 429):
                return  # The final allowed response still contains usable data.
        if now < _retry_at:
            when = time.strftime('%m月%d日 %H:%M:%S', time.localtime(_retry_at))
            raise RateLimited(f'GitHub API 请求已限流，请在 {when} 后重试。已有缓存和本地文件仍可查看')


def fetch(session, repo, suffix, redirect=''):
    check_quota()
    try:
        with session.get(redirect or 'https://api.github.com/repos/' + repo + suffix,
                         timeout=(4, 8), stream=True, allow_redirects=False) as res:
            check_quota(res)
            if not redirect and res.status_code in (301, 302, 307, 308):
                dest = res.headers.get('location', '')
                if re.fullmatch(r'https://api\.github\.com/repositories/\d+' + re.escape(suffix), dest):
                    return fetch(session, repo, suffix, dest)
            if res.status_code == 404:
                return None
            if res.status_code == 403:
                raise FetchError('GitHub 拒绝访问（HTTP 403），请检查仓库访问权限')
            if res.status_code != 200:
                raise FetchError(f'GitHub 请求失败（HTTP {res.status_code}）')
            data = bytearray()
            for chunk in res.iter_content(65536):
                data.extend(chunk)
                if len(data) > 2 * LIMIT:
                    raise FetchError('GitHub 返回的文件过大')
            return json.loads(data)
    except (requests.RequestException, ValueError) as exc:
        raise FetchError('无法读取 GitHub 数据，请检查网络后重试') from exc


def document(data):
    if not data:
        return ''
    try:
        if data.get('encoding') != 'base64':
            raise FetchError('该文件过大或格式不受支持')
        return base64.b64decode(data['content']).decode('utf-8-sig', 'replace')
    except (KeyError, binascii.Error) as exc:
        raise FetchError('无法解析 GitHub 文件') from exc


def language_stats(client, repo):
    sizes = fetch(client, repo, '/languages')
    if not isinstance(sizes, dict) or any(type(n) is not int or n <= 0 for n in sizes.values()):
        raise FetchError('未能获取 GitHub 语言统计')
    return dict(bytes=sizes, checked=time.time())


def missing_documents(repo, remote, local):
    # Public raw files are independent of the REST API. Never replace a cached copy
    # or look up a linked project's README over the network.
    if remote.get('rawRetryAt', 0) > time.time():
        return
    files = [('readme', 'README.md'), ('license', 'LICENSE')]
    alternate = {'Apache-2.0': 'LICENSE-APACHE', 'MIT': 'LICENSE-MIT'}.get(remote.get('spdx'))
    if alternate:
        files.append(('license', alternate))
    for field, name in files:
        if field in remote or (local and field == 'readme'):
            continue
        try:
            url = f'https://raw.githubusercontent.com/{repo}/HEAD/{name}'
            with requests.get(url, timeout=(3, 5), stream=True, allow_redirects=False) as res:
                if res.status_code in (403, 429):
                    break
                if res.status_code != 200:
                    continue
                data = bytearray()
                for chunk in res.iter_content(65536):
                    data.extend(chunk)
                    if len(data) > LIMIT:
                        break
                if data and len(data) <= LIMIT and b'\0' not in data:
                    remote[field] = data.decode('utf-8-sig', 'replace')
                    if field == 'readme':
                        remote['readmePath'] = name
        except requests.RequestException:
            break
    remote['rawRetryAt'] = _retry_at


def refresh_remote(repo, old, *, local=False):
    remote = old.copy()
    try:
        return refresh_api(repo, remote, local)
    except RateLimited as exc:
        missing_documents(repo, remote, local)
        return remote, str(exc)


def refresh_api(repo, remote, local):
    warnings = []
    with requests.Session() as client:
        client.headers.update({'Accept': 'application/vnd.github+json',
                               'User-Agent': 'Trail-of-Voices'})
        def get(suffix):
            return fetch(client, repo, suffix)
        try:
            info = get('')
            if not info:
                raise FetchError('仓库不存在或需要登录，当前仅支持公开仓库')
            repo = slug(info.get('full_name', '')) or repo
            spdx = (info.get('license') or {}).get('spdx_id')
            pushed = info.get('pushed_at')
            unchanged = (pushed and pushed == remote.get('syncedPush') and
                         remote.get('branch') == info.get('default_branch'))
            remote.update(description=info.get('description') or '', language=info.get('language') or '',
                          branch=info.get('default_branch') or 'HEAD',
                          spdx='' if spdx in (None, 'NOASSERTION') else spdx)
        except FetchError as exc:
            return remote, str(exc)
        if not unchanged or not remote.get('composition'):
            try:
                remote['composition'] = language_stats(client, repo)
            except FetchError as exc:
                warnings.append('代码构成：' + str(exc))
        try:
            release = get('/releases/latest')
            if release:
                remote.update(version=release['tag_name'], kind='release')
            else:
                tags = get('/tags?per_page=1')
                remote.update(version=tags[0]['name'] if tags else '', kind='tag' if tags else 'none')
            remote['checked'] = time.time()
        except FetchError as exc:
            warnings.append('版本：' + str(exc))
        for field, title in [('readme', 'README'), ('license', '许可')]:
            if (local and field == 'readme') or (unchanged and field in remote):
                continue
            try:
                data = get('/' + field)
                remote[field] = document(data)
                if field == 'readme':
                    remote['readmePath'] = (data or {}).get('path') or 'README.md'
            except FetchError as exc:
                warnings.append(title + '：' + str(exc))
        if not warnings:
            remote['syncedPush'] = pushed
            remote.pop('rawRetryAt', None)
    return remote, '。'.join(warnings)


@router.post('/{key}/refresh')
def refresh(key: str):
    snapshot = find(key)
    repo, path = slug(snapshot['repo']), snapshot['path']
    warnings = []
    local = remote = scan = None
    if path:
        try:
            local = local_docs(directory(path))
        except (OSError, HTTPException):
            warnings.append('本地目录不可用，已保留原缓存')
    if repo:
        remote, error = refresh_remote(repo, snapshot.get('remote', {}), local=bool(path))
        if error:
            warnings.append(error)
    if local is not None and not (remote or {}).get('composition'):
        try:
            scan = languages.scan(directory(path))
        except (ValueError, OSError, HTTPException):
            warnings.append('无法统计本地代码，请检查项目目录和读取权限')
    # Keep the network request outside the lock. An edit or removal wins.
    with lock:
        row = find(key)
        if (row['repo'], row['path']) != (snapshot['repo'], path):
            raise HTTPException(409, '项目已修改，请重新刷新')
        if local is not None:
            row['local'] = local
        if remote is not None:
            row['remote'] = remote
        if scan is not None:
            row['scan'] = scan
        ROOT.mkdir(parents=True, exist_ok=True)
        save(file_for(key), row)
        return dict(public(row, True), warning='。'.join(warnings))
