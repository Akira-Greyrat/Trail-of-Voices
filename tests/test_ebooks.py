import base64
import io
import sys
import tempfile
import threading
import unittest
import wave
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

    def test_inline_glyphs_and_outline(self):
        blob = io.BytesIO()
        with ZipFile(blob, 'w') as z:
            z.writestr('META-INF/container.xml', '<container><rootfile full-path="book.opf"/></container>')
            z.writestr('book.opf', """<package><manifest>
                <item id="nav" href="nav.xhtml" properties="nav"/>
                <item id="a" href="cA.xhtml"/><item id="b" href="cB.xhtml"/>
                <item id="css" href="book.css" media-type="text/css"/>
                </manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>""")
            z.writestr('book.css', '.ga {height: 1em; width: 1em}')
            z.writestr('nav.xhtml', '<nav><a href="cB.xhtml">本文</a></nav>')
            z.writestr('g.png', b'\x89PNG\r\n\x1a\n')
            z.writestr('cA.xhtml', '<html><title>cA</title><body><img src="g.png"/></body></html>')
            text = '<p>前<ruby><rb><img class="ga" src="g.png" alt="櫛"/></rb><rt>くし</rt></ruby>田</p>'
            z.writestr('cB.xhtml', '<body>' + text*601 + '<p>桔<img style="width:1em" src="g.png"/></p></body>')
        ebooks.ingest(blob, 'epub', 'test', '', '', self.key)
        index = ebooks.index_for(self.key)
        self.assertEqual(index['toc'], ['1'])
        self.assertEqual(len(index['chapters']), 2)
        self.assertNotEqual(index['chapters'][0]['title'], 'cA')
        rows = ebooks.rows_for(self.key, index['chapters'][1])
        self.assertEqual(len(rows), 602)
        self.assertEqual(rows[0]['text'], '前櫛田')
        self.assertIn(['櫛', 'くし'], rows[0]['parts'])
        self.assertEqual(rows[-1]['parts'][-1][2], '0.png')

    def test_independent_artwork(self):
        blob = io.BytesIO()
        sample(blob)
        ebooks.ingest(blob, 'epub', 'test', '', '', self.key)
        self.call['manage'](self.key, 'metadata', dict(title='新书名', favorite=True, tags=['故事']))
        index = self.call['shelf']()[0]
        self.assertEqual(index['title'], '新书名')
        self.assertTrue(index['favorite'])
        at = self.call['manage'](self.key, 'convert', dict(chapter='1'))
        book = books.read(at['book'])
        chapter = book['chapters'][0]
        image = book['cover']
        self.assertEqual(chapter['pictures'], [dict(after='', image=image)])
        chapter.pop('pictures')
        book.pop('cover')
        books.write(book)
        with self.assertRaises(HTTPException):
            ebooks.supplement(book, chapter['id'], index, '0', '1')
        self.assertEqual(books.read(at['book']), book)
        ebooks.supplement(book, chapter['id'], index, '1', '1')
        self.call['manage'](self.key, 'remove', {})
        self.assertEqual(books.read(at['book'])['cover'], image)
        self.assertTrue((books.ROOT/at['book']/'images'/image).is_file())
        self.assertEqual(len(self.call['locations'](at['book'], dict(query='虹'))), 1)
        with self.assertRaises(HTTPException):
            books.illustrations.path_for(books.ROOT/at['book'], '../test.jpeg')

    def test_front_pages_before_contents(self):
        blob = io.BytesIO()
        sample(blob)
        ebooks.ingest(blob, 'epub', 'test', '', '', self.key)
        index = ebooks.index_for(self.key)
        at = self.call['manage'](self.key, 'convert', dict(chapter='1'))
        book = books.read(at['book'])
        chapter = book['chapters'][0]
        chapter.pop('pictures')
        folder = ebooks.ROOT / self.key
        first = folder/'chapters'/'0.json'
        data = (folder/'images'/index['cover']).read_bytes()
        (folder/'images'/'42.png').write_bytes(data + b'front')
        ebooks.save(first, [dict(image=index['cover'], text=''), dict(image='42.png', text=''),
                            dict(text='目次')])
        result = ebooks.supplement(book, chapter['id'], index, '1', '1', include_front=True)
        self.assertEqual(result['front'], 1)
        self.assertEqual([p['after'] for p in chapter['pictures']], ['', ''])
        self.assertNotEqual(chapter['pictures'][0]['image'], book['cover'])
        self.assertEqual(chapter['pictures'][1]['image'], book['cover'])
        self.assertEqual([row['text'] for row in chapter['lines']], ['虹が見える。'])

    def test_recording_resume_and_caption_errors(self):
        path = ebooks.ROOT.parent / '试听.wav'
        with wave.open(str(path), 'wb') as track:
            track.setparams((1, 2, 8000, 0, 'NONE', ''))
            track.writeframes(bytes(32000))
        source = dict(path=str(path.resolve()))
        key = self.call['recording'](source)['id']
        self.assertFalse(self.call['read'](key, '0')['captions'])
        self.call['bookmark'](key, '0', dict(line='0', seconds=1.25, offset=0, align=0))
        self.assertTrue(self.call['recording'](source)['existing'])
        self.assertEqual(self.call['read'](key, '0')['position'], 1.25)
        first = '1\n00:00:00,000 --> 00:00:01,000\n甲\n\n'
        srt = path.with_suffix('.srt')
        for interval in ('错误', '00:00:00,500 --> 00:00:01,500', '00:00:01,000 --> 00:00:03,000'):
            srt.write_text(first + '2\n' + interval + '\n乙', 'utf-8-sig')
            with self.assertRaises(HTTPException) as error:
                self.call['recording'](source)
            self.assertIn('第 2 条', error.exception.detail)
            self.assertEqual(len(self.call['shelf']()), 1)
        srt.write_text(first + '2\n00:00:01,000 --> 00:00:02,000\n乙', 'utf-8-sig')
        captioned = self.call['recording'](source)['id']
        self.assertNotEqual(key, captioned)
        self.assertEqual(self.call['read'](captioned, '0')['cues'], [[0, 1], [1, 2]])
        self.assertEqual(self.call['read'](key, '0')['position'], 1.25)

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

