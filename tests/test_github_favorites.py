import base64
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
import github_favorites as gh
from fastapi import HTTPException


class GitHubTests(unittest.TestCase):
    def test_tags_stay_local_and_survive_relink_and_duplicate_add(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(gh,'ROOT',Path(tmp)/'stars'):
            builtin = gh.listing()[0]
            gh.update_tags(builtin['id'],dict(tags=['内置']))
            self.assertEqual(gh.listing()[0]['tags'],['内置'])
            row = gh.favorite(dict(url='org/demo',tags=[' RVC ', 'rvc','声音']))
            key = row['id']
            self.assertEqual(row['tags'],['RVC','声音'])
            extra = gh.favorite(dict(url='org/demo',tags=['本地']))
            self.assertEqual(extra['tags'],['RVC','声音','本地'])
            self.assertEqual(gh.favorite(dict(id=key,url='org/new'))['tags'],extra['tags'])
            for invalid in ('text',[1],['a,b'],['x'*33],list(map(str,range(21)))):
                with self.assertRaises(HTTPException):
                    gh.update_tags(key,dict(tags=invalid))
            self.assertEqual(gh.detail(key)['added'],row['added'])
            gh.update_tags(key,dict(tags=[]))
            self.assertEqual(gh.detail(key)['tags'],[])

    @staticmethod
    def response(status, body=b'', **headers):
        response = MagicMock(status_code=status, headers=headers)
        response.__enter__.return_value = response
        response.iter_content.side_effect = lambda _: iter([body])
        return response

    @patch.object(gh, '_retry_at', 0)
    def test_quota_stops_followups_and_keeps_cache(self):
        reset = int(gh.time.time()) + 900
        last = self.response(200, b'{"language":"Rust"}',
                             **{'x-ratelimit-remaining':'0', 'x-ratelimit-reset':str(reset)})
        old = dict(readme='cached', license='terms', version='v1')
        with patch.object(gh.requests.Session, 'get', return_value=last) as request:
            remote, message = gh.refresh_remote('a/b', old)
            self.assertEqual(remote['language'], 'Rust')
            self.assertEqual(remote['version'], 'v1')
            self.assertEqual(remote['readme'], 'cached')
            self.assertEqual(message.count('限流'), 1)
            self.assertIn(gh.time.strftime('%H:%M:%S', gh.time.localtime(reset)), message)
            gh.refresh_remote('c/d', old)
            self.assertEqual(request.call_count, 1)
            with patch.object(gh.time, 'time', return_value=reset + 1):
                gh.check_quota()

    @patch.object(gh, '_retry_at', 0)
    def test_quota_fallback_and_permissions(self):
        with patch.object(gh.requests.Session, 'get', return_value=self.response(403, b'Forbidden')):
            self.assertIn('权限', gh.refresh_remote('a/b', {})[1])
            self.assertEqual(gh._retry_at, 0)
        limited = self.response(429, **{'retry-after':'120'})
        with patch.object(gh.requests.Session, 'get', return_value=limited), \
             patch.object(gh.requests, 'get', side_effect=[self.response(200, b'# Title'),
                          self.response(404), self.response(200, b'terms')]) as raw:
            remote, message = gh.refresh_remote('a/b', dict(spdx='Apache-2.0'))
            self.assertIn('限流', message)
            self.assertEqual(remote['readme'], '# Title')
            self.assertEqual(remote['license'], 'terms')
            self.assertGreater(gh._retry_at, gh.time.time()+118)
            gh.refresh_remote('a/b', remote)
            gh.refresh_remote('c/d', dict(license='ok'), local=True)
            self.assertEqual(raw.call_count, 3)

    def test_unchanged_push_still_checks_release(self):
        info = dict(default_branch='main', pushed_at='2026-12-28T12:00:00Z')
        responses = {'':info, '/languages':{'Rust':10}, '/releases/latest':{'tag_name':'v1'}}
        with patch.object(gh, 'fetch', side_effect=lambda c,r,p: responses.get(p)) as get:
            remote, _ = gh.refresh_remote('a/b', {})
            get.reset_mock()
            responses['/releases/latest'] = {'tag_name':'v2'}
            remote, _ = gh.refresh_remote('a/b', remote)
            self.assertEqual(remote['version'], 'v2')
            self.assertEqual([c.args[2] for c in get.call_args_list], ['', '/releases/latest'])

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root/'本地项目'
        self.folder.mkdir()
        storage = patch.object(gh, 'ROOT', self.root/'store')
        storage.start()
        self.addCleanup(storage.stop)

    def test_builtin_clean_install(self):
        with patch.object(gh, 'fetch', side_effect=AssertionError('unexpected network')):
            row, = gh.listing()
            self.assertTrue(row['builtin'])
            self.assertEqual(row['repo'], 'Akira-Greyrat/Trail-of-Voices')
            self.assertEqual(row['path'], '')
            self.assertFalse(row['available'])
            key = row['id']
            data = gh.detail(key)
            self.assertIn('声の軌跡', data['readme'])
            self.assertIn('GNU AFFERO', data['licenseText'])
            self.assertFalse(data['direct'])
            self.assertEqual(gh.readme_image(key, dict(src='docs/images/cover.png')).media_type, 'image/png')
            self.assertFalse(gh.ROOT.exists())
            self.assertEqual(gh.favorite(dict(url=row['repo'].lower()))['id'], key)
            with self.assertRaises(HTTPException):
                gh.open_item(key, {'kind':'folder'})
        with patch.object(gh,'fetch',side_effect=gh.FetchError('offline')):
            self.assertTrue(gh.refresh(key)['bundledReadme'])
        self.assertEqual(gh.listing(), [row])

    def test_builtin_existing_cache(self):
        gh.ROOT.mkdir()
        (self.folder/'README.md').write_text('live')
        old = dict(id='f'*32, repo=gh.BUILTIN_REPO.lower(), added=1,
                   path=str(self.folder), remote={'readme':'remote'}, local={'readme':'old'})
        gh.save(gh.file_for(old['id']), old)
        row, = gh.listing()
        self.assertTrue(row['builtin'])
        self.assertEqual(row['path'], str(self.folder))
        self.assertEqual(gh.detail(row['id'])['readme'], 'live')
        self.assertEqual(gh.find(old['id']),old)
        gh.remove(row['id'])
        self.assertEqual(gh.listing(), [])

    def test_remove_before_first_refresh_then_readd(self):
        key = gh.listing()[0]['id']
        gh.remove(key)
        self.assertEqual(gh.listing(), [])
        with self.assertRaises(HTTPException):
            gh.detail(key)
        restored = gh.favorite(dict(url=gh.BUILTIN_REPO))
        self.assertTrue(restored['bundledReadme'])
        self.assertEqual(len(gh.listing()), 1)
        gh.remove(restored['id'])
        self.assertEqual(gh.listing(), [])

    def test_builtin_association_and_change_repo(self):
        key = gh.listing()[0]['id']
        (self.folder/'README.md').write_text('linked')
        (self.folder/'logo.svg').write_bytes(b'<svg></svg>')
        linked = gh.favorite(dict(url=gh.BUILTIN_REPO, path=str(self.folder)))
        self.assertEqual(linked['id'], key)
        self.assertEqual(linked['readme'], 'linked')
        self.assertEqual(gh.readme_image(key, dict(src='logo.svg')).body, b'<svg></svg>')
        with patch.object(gh.os, 'startfile', create=True) as start:
            gh.open_item(key, {'kind':'folder'})
            start.assert_called_once_with(str(self.folder.resolve()))
        unlinked = gh.favorite(dict(id=key, url=gh.BUILTIN_REPO))
        self.assertTrue(unlinked['bundledReadme'])
        self.assertEqual(unlinked['path'], '')
        changed = gh.favorite(dict(id=key, url='owner/change'))
        self.assertFalse(changed['builtin'])
        self.assertEqual([item['repo'] for item in gh.listing()], ['owner/change'])
        gh.remove(key)
        self.assertEqual(gh.listing(), [])
        self.assertTrue((self.folder/'README.md').exists())

    def test_addresses(self):
        for s in ('owner/project', 'git@github.com:owner/project.git',
                  'https://github.com/owner/project/tree/dev?tab=x',
                  'https://user:secret@github.com/owner/project.git'):
            self.assertEqual(gh.slug(s), 'owner/project')
        for s in ('file:///owner/project', 'https://github.com.evil.test/a/b',
                  'https://github.com@evil.org/a/b', 'https://github.com/u/..', 'a/../b'):
            self.assertFalse(gh.slug(s))
        with self.assertRaises(HTTPException):
            gh.remove('../other')

    def test_import_merge_and_remove(self):
        (self.folder/'.git').mkdir()
        (self.folder/'.git/config').write_text('[remote "origin"]\n url = git@github.com:Owner/Project.git\n')
        (self.folder/'README.md').write_text('# 说明', encoding='utf8')
        (self.folder/'LICENSE').write_text('MIT License')
        row = gh.favorite(dict(url='https://github.com/owner/project.git'))
        merged = gh.favorite(dict(path=str(self.folder)))
        self.assertEqual(row['id'], merged['id'])
        self.assertEqual(len(gh.listing()), 2)
        self.assertEqual(merged['license'], 'MIT')
        with patch.object(gh.os, 'startfile', create=True) as call:
            gh.open_item(row['id'], {'kind':'folder'})
            call.assert_called_with(str(self.folder.resolve()))
            gh.open_item(row['id'], {'kind':'repo'})
            call.assert_called_with('https://github.com/' + merged['repo'])
        with self.assertRaises(HTTPException):
            gh.favorite(dict(path=str(self.folder), url='other/repo'))
        dest = self.root/'moved'
        self.folder.rename(dest)
        self.assertFalse(gh.listing()[0]['available'])
        self.assertEqual(gh.detail(row['id'])['readme'], '# 说明')
        gh.remove(row['id'])
        self.assertTrue((dest/'README.md').exists())
        self.assertEqual(gh.listing(), [gh.public(gh.builtin())])

    def test_release_tag_and_offline_cache(self):
        key = gh.favorite(dict(url='a/b'))['id']
        doc = {'content': base64.b64encode(b'cached').decode(), 'encoding': 'base64'}
        for release, kind in (({'tag_name':'v2'}, 'release'), (None,'tag')):
            responses = {'':{'license':{'spdx_id':'MIT'}}, '/readme':doc,
                         '/languages':{'HTML':10, 'TypeScript':90},
                         '/license':doc, '/releases/latest':release, '/tags?per_page=1':[{'name':'test'}]}
            with patch.object(gh,'fetch',side_effect=lambda client, repo, path: responses[path]):
                result = gh.refresh(key)
            self.assertEqual(result['kind'],kind)
            self.assertEqual(result['version'],'v2' if release else 'test')
            self.assertEqual(result['composition']['source'], 'github')
            self.assertEqual(result['composition']['languages'][0],
                             dict(name='TypeScript', bytes=90, color='#3178c6'))
        cached = result['composition']
        responses['/languages'] = None
        with patch.object(gh, 'fetch', side_effect=lambda client, repo, path: responses[path]):
            result = gh.refresh(key)
            self.assertIn('代码构成', result['warning'])
            self.assertEqual(result['composition'], cached)
        with patch.object(gh,'fetch',side_effect=gh.FetchError('offline')):
            result = gh.refresh(key)
            self.assertEqual(result['warning'],'offline')
            self.assertEqual(result['readme'],'cached')
            self.assertEqual(result['licenseText'],'cached')
            self.assertEqual(result['version'],'test')
            self.assertEqual(gh.listing()[0]['composition'], cached)
        self.assertNotIn('readme', gh.listing()[0])

    def test_local_languages(self):
        for name in ('node_modules', '.venv', 'build', 'dist', '.git', 'vendor', '__pycache__'):
            (self.folder/name).mkdir()
            (self.folder/name/'noise.py').write_bytes(b'xxxx')
        (self.folder/'src').mkdir()
        (self.folder/'src/main.tsx').write_bytes(b'abcdefgh')
        (self.folder/'lib.ts').write_bytes(b'ab')
        (self.folder/'test.py').write_bytes(b'x')
        (self.folder/'x.min.js').write_bytes(b'x')
        (self.folder/'README.md').write_bytes(b'x')
        key = gh.favorite(dict(path=str(self.folder)))['id']
        with patch.object(gh, 'fetch', side_effect=AssertionError('local only')):
            stats = gh.refresh(key)['composition']
        self.assertEqual(stats['source'], 'local')
        self.assertEqual([(item['name'], item['bytes']) for item in stats['languages']],
                         [('TypeScript', 10), ('Python', 1)])
        other = self.root/'empty'
        other.mkdir()
        self.assertIsNone(gh.favorite(dict(id=key, path=str(other)))['composition'])
        self.assertEqual(gh.refresh(key)['composition']['languages'], [])

    def test_local_fallback_then_remote(self):
        (self.folder/'src.py').write_bytes(b'x')
        key = gh.favorite(dict(path=str(self.folder), url='owner/name'))['id']
        with patch.object(gh, 'fetch', side_effect=gh.FetchError('offline')):
            self.assertEqual(gh.refresh(key)['composition']['source'], 'local')
        responses = {'':{'full_name':'owner/name'}, '/languages':{}}
        with patch.object(gh, 'fetch', side_effect=lambda client, repo, path: responses.get(path)), \
             patch.object(gh.languages, 'scan', side_effect=AssertionError('remote only')):
            stats = gh.refresh(key)['composition']
            self.assertEqual(stats['source'], 'github')
            self.assertEqual(stats['languages'], [])

    def test_remote_cache_and_linked_readme(self):
        key = gh.favorite(dict(url='owner/name'))['id']
        remote = {'': {'default_branch': 'dev'}, '/languages': {},
                  '/readme': {'path': 'README.md', 'encoding': 'base64',
                              'content': base64.b64encode(b'# Remote\n![icon](icon.svg)').decode()}}
        def image():
            return gh.readme_image(key, dict(src='icon.svg')).body
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"/>'
        with patch.object(gh, 'fetch', side_effect=lambda c, r, p: remote.get(p)):
            result = gh.refresh(key)
            self.assertTrue(result['readme'].startswith('# Remote'))
        with patch.object(gh.github_images, 'download', return_value=gh.github_images.image_response(svg)) as fetch:
            self.assertEqual(image(), svg)
            self.assertEqual(image(), svg)
            fetch.assert_called_once_with('https://raw.githubusercontent.com/owner/name/dev/icon.svg')
        cache = gh.ROOT/'images'/key
        self.assertEqual(len(list(cache.glob('*.img'))), 1)
        readme = self.folder/'README.md'
        readme.write_text('# Local')
        (self.folder/'icon.svg').write_bytes(b'<svg>local</svg>')
        with patch.object(gh.github_images, 'download', side_effect=AssertionError('no network')):
            linked = gh.favorite(dict(id=key, url='owner/name', path=str(self.folder)))
            self.assertTrue(linked['direct'])
            self.assertEqual(linked['readme'], '# Local')
            self.assertEqual(image(), b'<svg>local</svg>')
            readme.write_text('# Changed')
            (self.folder/'icon.svg').write_bytes(b'<svg>changed</svg>')
            self.assertEqual(gh.detail(key)['readme'], '# Changed')
            self.assertEqual(image(), b'<svg>changed</svg>')
            (self.folder/'icon.svg').unlink()
            with self.assertRaises(HTTPException):
                image()
            with patch.object(gh, 'fetch', side_effect=lambda c,r,p: remote.get(p)) as fetch:
                gh.refresh(key)
                self.assertNotIn('/readme', [call.args[2] for call in fetch.call_args_list])
            self.assertFalse(gh.favorite(dict(id=key, url='owner/name'))['localReadme'])
            self.assertTrue(gh.detail(key)['readme'].startswith('# Remote'))
        gh.remove(key)
        self.assertFalse(cache.exists())
        self.assertTrue(readme.is_file())

    def test_readme_scope_and_links(self):
        (self.folder/'CONTRIBUTING.md').write_text('ignore')
        (self.folder/'README.en.md').write_text('ignore')
        key = gh.favorite(dict(path=str(self.folder)))['id']
        self.assertEqual(gh.detail(key)['readme'], '')
        (self.root/'outside.svg').write_text('<svg/>')
        with patch.object(gh.github_images, 'download', side_effect=AssertionError('no network')):
            for src in ('../outside.svg', '%2e%2e/outside.svg', 'file:///test', 'https://localhost/a',
                        'https://img.shields.io@localhost/x', '//server/image', 'CONTRIBUTING.md'):
                with self.assertRaises(HTTPException):
                    gh.readme_image(key, dict(src=src))
        with patch.object(gh.os, 'startfile', create=True) as call:
            with self.assertRaises(HTTPException):
                gh.open_item(key, dict(kind='link', url='file:///bad'))
            gh.open_item(key, dict(kind='link', url='https://github.com/owner/name/releases'))
            call.assert_called_once_with('https://github.com/owner/name/releases')

    def test_removed_while_fetching(self):
        key = gh.favorite(dict(url='owner/name'))['id']
        def remove(repo, old, **kwargs):
            gh.remove(key)
            return {}, ''
        with patch.object(gh,'refresh_remote',side_effect=remove):
            with self.assertRaises(HTTPException):
                gh.refresh(key)
        self.assertEqual(gh.listing(), [gh.public(gh.builtin())])


if __name__ == '__main__':
    unittest.main()
