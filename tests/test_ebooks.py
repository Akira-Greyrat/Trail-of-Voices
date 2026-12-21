import base64
import io
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'backend'), str(ROOT/'vendor')]
from fastapi import FastAPI, HTTPException
import books
import ebooks
import ebook_formats as fmt


def sample(target, old=False):
    with ZipFile(target, 'w') as z:
        z.writestr('mimetype', 'application/epub+zip')
        z.writestr('META-INF/container.xml', '<container><rootfile full-path="OEBPS/book.opf"/></container>')
        toc = ('<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' if old else
               '<item id="toc" href="nav.xhtml" properties="nav"/>')
        z.writestr('OEBPS/book.opf', f'''<package><metadata><title>雨上がり</title><creator>春</creator>
            <meta name="cover" content="art"/></metadata><manifest>{toc}
            <item id="art" href="cover.png"/><item id="end" href="end.xhtml"/>
            <item id="start" href="Text/one%20two.xhtml"/></manifest>
            <spine><itemref idref="start"/><itemref idref="end"/></spine></package>''')
        z.writestr('OEBPS/cover.png', base64.b64decode(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='))
        z.writestr('OEBPS/nav.xhtml', '''<html><nav><a href="Text/one%20two.xhtml#one">出会い</a>
            <a href="Text/one%20two.xhtml#two">午後</a></nav></html>''')
        z.writestr('OEBPS/toc.ncx','<ncx><navPoint><navLabel><text>出会い</text></navLabel>'
                   '<content src="Text/one%20two.xhtml"/></navPoint></ncx>')
        z.writestr('OEBPS/Text/one two.xhtml', '<html><body><div id="one"><script>bad()</script>'
                   '<img src="https://invalid.example/never.png"/>' +
                   '<p><ruby>雨<rp>(</rp><rt>あめ</rt><rp>)</rp></ruby>が上がった。窓辺で空を見上げた。</p>'*190 +
                   '</div><section id="two"><img src="../cover.png"/><p>虹が見える。</p></section></body></html>')
        z.writestr('OEBPS/end.xhtml','<html><body><h2>あとがき</h2><p>ありがとう。</p></body></html>')


class Ebooks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for module, name in [(ebooks, 'ebooks'), (books, 'books')]:
            mock = patch.object(module, 'ROOT', Path(tmp.name)/name)
            mock.start()
            self.addCleanup(mock.stop)
        app = FastAPI()
        ebooks.install(app, threading.Lock())
        self.call = {r.name:r.endpoint for r in app.routes}
        self.key = 'a'*32

    def test_epub(self):
        for old in (False, True):
            blob = io.BytesIO()
            sample(blob, old)
            value = ebooks.ingest(blob, 'epub', 'test', '', '', self.key)
            self.assertFalse(value['existing'])
            index = self.call['shelf']()[0]
            self.assertEqual(index['cover'], '0.png')
            self.assertEqual(len(index['chapters']), 2 if old else 3)
            chapter = self.call['read'](self.key, '0')
            self.assertEqual(chapter['name'], '出会い')
            self.assertEqual(chapter['lines'][0]['text'], '雨が上がった。窓辺で空を見上げた。')
            self.assertEqual(chapter['lines'][0]['parts'][0], ['雨','あめ'])
            self.call['bookmark'](self.key, '0', dict(line='15', offset=3, align=.3))
            self.assertEqual(self.call['read'](self.key, '0')['mark']['index'], 15)
            self.assertIsNone(self.call['read'](self.key, '1')['mark'])
            self.assertTrue(ebooks.ingest(blob, 'epub', 'test', '', '', self.key)['existing'])
            at = self.call['manage'](self.key, 'convert', dict(chapter='0'))
            b = books.read(at['book'])
            self.assertEqual(len(b['chapters']), 1)
            self.assertEqual(b['chapters'][0]['lines'][0]['text'], '雨が上がった。')
            self.call['manage'](self.key, 'remove', {})
            self.assertTrue(books.read(at['book']))
            self.assertEqual(self.call['shelf'](), [])

    def test_txt(self):
        for enc in ('utf-8-sig','gb18030','cp932','utf-16'):
            raw='第一章 雨\n日本語\n第二章\n本'.encode(enc)
            self.assertEqual(len(list(fmt.plain(fmt.decode(raw, enc),''))), 2)
        src='Scene 12\n'+('あ'*25000)+'\nScene 13\nend'
        ebooks.ingest(io.BytesIO(src.encode()),'txt','Book','utf-8-sig','Scene {n}',self.key)
        self.assertEqual(len(self.call['shelf']()[0]['chapters']), 3)
        result=self.call['manage'](self.key, 'convert', {})
        self.assertEqual(len(books.read(result['book'])['chapters']),3)

    def test_invalid(self):
        for key in ('..','C:',self.key):
            with self.assertRaises(HTTPException):
                self.call['manage'](key,'remove',{})
        for raw,kind in [(b'bad','epub'),(b'  ','txt')]:
            with self.assertRaises(HTTPException):
                ebooks.ingest(io.BytesIO(raw),kind,'test','utf-8-sig','',self.key)
        self.assertFalse(self.call['shelf']())

