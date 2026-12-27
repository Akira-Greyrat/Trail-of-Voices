"""Local Japanese readings. The source script and the audio request are distinct."""
import os
import re
import secrets
import unicodedata
from functools import lru_cache
from fastapi import HTTPException
from common import DATA, load, save
from tts import check

STORE = DATA / 'pronunciation.json'
MARK = re.compile(r'(</?[A-Za-z][\w-]*>|\[[^\]\r\n]+\])')


def validate(rows):
    check(isinstance(rows, list) and len(rows) <= 10000, '每个范围最多 10000 条读音')
    seen, result = set(), []
    for i, row in enumerate(rows, 1):
        check(isinstance(row, dict) and isinstance(row.get('word'), str)
              and isinstance(row.get('kana'), str) and type(row.get('enabled')) is bool, f'第 {i} 条格式错误')
        word = row['word'].strip()
        kana = unicodedata.normalize('NFKC', row['kana'].strip())
        check(0 < len(word) <= 64 and not re.search(r'[\x00-\x1f<>\[\]]', word), f'第 {i} 条原词须为 1–64 字，不能含控制标记')
        check(re.fullmatch(r'[ぁ-ゖァ-ヺー]{1,128}', kana) and kana.strip('ー'), f'第 {i} 条读音请填写平假名或片假名，最多 128 字')
        check(word not in seen, '同一范围内原词重复，请合并或修改「' + word + '」')
        seen.add(word)
        result.append(dict(word=word, kana=kana, enabled=row['enabled']))
    return result


def state():
    return load(STORE, {'revision': 0, 'global': [], 'books': {}})


def view(data, key):
    return dict(revision=data['revision'], shared=data['global'], local=data['books'].get(key, []))


@lru_cache(maxsize=8)
def trie(entries):
    root = {}
    for word, kana in entries:
        node = root
        for ch in word:
            node = node.setdefault(ch, {})
        node[''] = kana
    return root


def compile_rules(rows):
    trees = [trie(tuple((r['word'], r['kana']) for r in rows[k] if r['enabled']))
             for k in ('local', 'shared')]
    if not any(trees):
        return lambda s: s

    def replace(source):
        out = []
        for n, text in enumerate(MARK.split(source)):
            if n % 2:
                out.append(text)
                continue
            i = 0
            while i < len(text):
                end, value = i + 1, text[i]
                for node in trees:
                    found = False
                    j = i
                    while j < len(text) and text[j] in node:
                        node = node[text[j]]
                        j += 1
                        if '' in node:
                            end, value, found = j, node[''], True
                    if found:
                        break
                out.append(value)
                i = end
        return ''.join(out)
    return replace


def snapshot(key=''):
    if os.getenv('VOICE_STUDIO_PREVIEW') not in ('067','068','069','070','071'):
        return lambda s: s
    return compile_rules(view(state(), key))


def apply(job, spoken):
    check(0 < len(spoken) <= 500, '替换读音后超过 500 字，请拆分台词或调整词条')
    if spoken != job['record']['text']:
        job['args']['text'] = spoken
        job['record']['spokenText'] = spoken
    return job


def install(app, mutex, enqueue):
    import books
    from desktop_tasks import generation_specs

    @app.get('/api/pronunciation')
    def get_rules(book: str = ''):
        if book:
            books.read(book)
        return view(state(), book)

    @app.post('/api/pronunciation/{action}')
    def command(action: str, req: dict):
        key = req.get('book', '')
        check(isinstance(key, str), '书籍编号错误')
        with mutex:
            book = books.read(key) if key else None
            data = state()
            if req.get('revision') != data['revision']:
                raise HTTPException(409, '词典已更新，请关闭后重新打开')
            old = view(data, key)
            rows = dict(shared=validate(req.get('shared')), local=validate(req.get('local')))
            check(key or not rows['local'], '请选择书籍')
            if action == 'save':
                data['revision'] += 1
                data['global'] = rows['shared']
                if key:
                    data['books'][key] = rows['local']
                save(STORE, data)
                return view(data, key)
            if action == 'export':
                folder = DATA / '词典导出'
                folder.mkdir(exist_ok=True)
                import tts
                target = folder / (tts.uid() + '.tsv')
                group = rows['local' if req.get('localOnly') else 'shared']
                check(group, '当前范围没有词条')
                target.write_text('原词\t读音\t启用\n' + ''.join(
                    f"{r['word']}\t{r['kana']}\t{int(r['enabled'])}\n" for r in group), encoding='utf-8-sig')
                os.startfile(folder)
                return dict(path=str(target))
            read = compile_rules(rows)
            text = req.get('text', '')
            check(isinstance(text, str) and len(text) <= 500, '试读最多 500 字')
            if action == 'audition':
                options = req.get('options', {})
                check(isinstance(options, dict), '试读参数无效')
                source = text.strip()
                check(source and read(source) != source, '请输入能匹配词条的试读文本')
                options = dict(options, lines=[source, source], seed=secrets.randbelow(2147483648),
                               batchName='词典试读 · 原文 / 读音')
                specs = generation_specs(options, comparison=read)
                return dict(ids=enqueue(specs))
            check(action == 'preview', '未知词典操作')
        before = compile_rules(old)
        changed = []
        for c in book['chapters'] if book else []:
            for i, row in enumerate(c['lines'], 1):
                a, b = before(row['text']), read(row['text'])
                if a != b:
                    changed.append(dict(chapter=c['id'], name=c['title'], line=row['id'], number=i,
                                        before=a, after=b, pinned=bool(row.get('pin'))))
        return dict(spoken=read(text), changed=changed)
