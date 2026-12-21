"""MCP audiobook authoring with optimistic revisions and immutable recordings."""
import re
import secrets
import shutil
from pathlib import Path
from typing import Annotated
from uuid import uuid4

from pydantic import Field
import books
import tts
from mcp_workflow import File, Id, Limit, Media, Offset, Params, Strict, Text, copy_audio, require, tool


class Line(Strict):
    text: Text
    role: Id = '旁白'
    gap: float = .4
    params: Params = Params()


class Patch(Strict):
    id: Id
    text: Text = ''
    role: Id = ''
    gap: float = 0
    params: Params = Params()
    reset: bool = False
    take: str = ''


def receipt(b, c):
    return dict(book=b['id'], chapter=c['id'], revision=b['revision'], count=len(c['lines']))


def commit(b, c, roles=None):
    books.update(b, dict(title=b['title'], name=c['title'], chapter=c['id'], lines=c['lines'],
                         roles=roles if roles is not None else books.editable_roles(b),
                         defaults=b.get('defaults', {}), lead=c['lead']))
    return receipt(b,c)


@tool('创建书籍和第一章。返回 book、chapter 和 revision，每次修改后使用返回的新 revision。')
def create_book(w, title: Id, chapterName: Id='第一章'):
    c = books.chapter(chapterName)
    b = dict(id=tts.uid(), revision=0, title=books.string(title), roles={}, defaults={}, chapters=[c])
    (books.ROOT/b['id']).mkdir(parents=True)
    books.write(b)
    return receipt(b,c)


@tool('读取书籍、章节编号、角色参数、全书默认值和最新 revision。', read=True)
def get_book(w, book: Id):
    b = books.read(book)
    return dict(book=book, title=b['title'], revision=b['revision'], roles=books.editable_roles(b),
                defaults=b.get('defaults', {}), chapters=[dict(chapter=c['id'], name=c['title'],
                count=len(c['lines'])) for c in b['chapters']])


@tool('为书籍新增空章节。已有第一章可直接 import_script。')
def add_chapter(w, book: Id, revision: Offset, name: Id):
    b, c = books.read(book,revision), books.chapter(name)
    b['chapters'].append(c)
    books.write(b)
    return receipt(b,c)


@tool('分页读取台词和行 ID、当前录音、生成阻塞原因和队列状态。', read=True)
def get_chapter(w, book: Id, chapter: Id, offset: Offset=0, limit: Limit=50):
    b = books.read(book)
    c = books.find(b,chapter)
    lines = c['lines'][offset:offset+limit]
    statuses,_ = books.plan(b,c,w.app.scheduler.live,targets={r['id'] for r in lines}, recent=w.app.scheduler.recent)
    items = []
    for row in lines:
        status = statuses[row['id']]
        status['versions'] = len(status.pop('takes'))
        items.append(dict(row, status=status))
    return dict(receipt(b,c), name=c['title'], lead=c['lead'], items=items)


def script_rows(script):
    _, phrases = books.control_tags(tts.engine.inspect())
    gap, lead, rows, explicit = .4, None, [], False
    for i, raw in enumerate(script.splitlines(), 1):
        s = raw.strip()
        if not s:
            continue
        error = f'第 {i} 行格式错误'
        def seconds(value):
            require(re.fullmatch(r'[0-9]+(?:\.[0-9]+)?',value) and float(value)<=60, error+'，间隔应为 0 到 60 秒')
            return float(value)
        if match := re.fullmatch(r'@(?:pause|停顿|间隔)\s+(.+)',s,re.I):
            gap = seconds(match[1])
            continue
        if match := re.fullmatch(r'\[(?:pause|停顿|间隔)\s+([^\]]+)\]',s,re.I):
            if rows:
                rows[-1]['gap'] = seconds(match[1])
            else:
                lead = seconds(match[1])
            explicit = True
            continue
        match = re.fullmatch(r'(?:\[([^\]]+)\]|【([^】]+)】)\s*(.*)',s)
        require(match or not s.startswith(('[','【','@','~~~',chr(96)*3)),error)
        role, params, after, explicit = '旁白', {}, gap, False
        if match and match[1] not in phrases:
            tokens = (match[1] or match[2]).split()
            require(tokens,error)
            role, *flags = tokens
            s = match[3].strip()
            for flag in flags:
                if flag.startswith('pause=') and not explicit:
                    after, explicit = seconds(flag[6:]), True
                elif re.fullmatch(r'seed=[0-9]{1,10}',flag) and not params and int(flag[5:])<2**31:
                    params['seed'] = int(flag[5:])
                else:
                    raise ValueError(error+'，请检查 pause 或 seed')
        require(0<len(s)<=500 and not re.search(r'\[(?:pause|间隔|停顿)\s+[\d.]+\]',s,re.I),error)
        rows.append(dict(text=s,role=role,gap=after,params=params))
        require(len(rows)<=3000, '每章最多 3000 句')
    require(rows, '请提供台词')
    if not explicit:
        rows[-1]['gap'] = 0
    return lead, rows


@tool('追加剧本，自动建立角色。三选一传 lines、script 或工作目录 UTF-8 TXT 的 path。每行 [角色] 台词，未指定为旁白，支持 @pause 0.4、[pause 1.2] 和 [角色 pause=1 seed=42]。')
def import_script(w, book: Id, chapter: Id, revision: Offset, script: Annotated[str,Field(max_length=2000000)]=None,
                  path: File=None, lines: Annotated[list[Line],Field(min_length=1,max_length=3000)]=None):
    b = books.read(book,revision)
    c = books.find(b,chapter)
    require(sum(v is not None for v in [path,script,lines])==1, '请仅指定一种剧本来源')
    if path:
        source = Path(w.source(path,{'.txt'}))
        require(source.stat().st_size<=8_000_000, '剧本文件过大')
        script = source.read_text('utf-8-sig')
    if script is not None:
        lead, lines = script_rows(script)
        if lead is not None:
            c['lead'] = lead
    roles = books.editable_roles(b)
    for i, item in enumerate(lines):
        role = item.get('role','旁白').strip()
        roles.setdefault(role,{})
        opts = w.params(item.get('params',{}))
        seed = opts.get('seed',-1)
        c['lines'].append(dict(id=uuid4().hex, role=role, text=books.string(item['text'],500),
                               gap=item.get('gap',.4 if i<len(lines)-1 else 0),
                               params=opts, seed=seed if seed>=0 else secrets.randbits(31)))
    return commit(b,c,roles)


@tool('修改书名、章名、章首静音 lead（秒）、全书 defaults 或角色参数 roles。roles 为角色名到参数对象的映射，voice 用音色 ID 或 base。按字段合并，传空参数对象重置该角色或全书。')
def configure_book(w, book: Id, chapter: Id, revision: Offset, roles: dict[str,Params]=None,
                   defaults: Params=None, title: Id=None, chapterName: Id=None, lead: float=None):
    b = books.read(book,revision)
    c = books.find(b,chapter)
    cast = books.editable_roles(b)
    if defaults is not None:
        b['defaults'] = {**b.get('defaults',{}), **w.params(defaults)} if defaults else {}
    for name, opts in (roles or {}).items():
        cast[name] = {**cast.get(name,{}), **w.params(opts)} if opts else {}
    if title:
        b['title'] = title
    if chapterName:
        c['title'] = chapterName
    if lead is not None:
        c['lead'] = lead
    return commit(b,c,cast)


@tool('批量修改台词、角色、句后间隔 gap 和单句参数。修改台词或参数时解除录音锁定。reset 清空单句参数。take 指定历史录音 ID，空串恢复参数匹配。')
def edit_lines(w, book: Id, chapter: Id, revision: Offset, edits: Annotated[list[Patch],Field(min_length=1,max_length=3000)]):
    b = books.read(book,revision)
    c = books.find(b,chapter)
    rows = {row['id']:row for row in c['lines']}
    roles = books.editable_roles(b)
    require(len({e['id'] for e in edits})==len(edits), '请合并同一句的修改')
    takes = books.inventory(book,chapter) if any(e.get('take') for e in edits) else {}
    for patch in edits:
        key = patch.pop('id')
        require(key in rows and patch,'请检查台词编号和修改项')
        row = rows[key]
        if set(patch) - {'gap'}:
            row['pin'] = ''
        opts = {} if patch.get('reset') else books.line_settings(row)
        row['params'] = {**opts, **w.params(patch.get('params',{}))}
        for field in ('role','text','gap'):
            if field in patch:
                row[field] = patch[field]
        roles.setdefault(row['role'],{})
        if patch.get('take'):
            require(any(t['id']==patch['take'] and t['text']==row['text'] and t['role']==row['role']
                        for t in takes.get(key,[])), '录音与本句不匹配')
            row['pin'] = patch['take']
    return commit(b,c,roles)


@tool('补齐本章未完成配音，可限定 lines 为行 ID 数组。跳过已有录音及正在生成的句子。检查 blocked 和 remaining，队列有空位后可重复提交。', speech=True)
def render_chapter(w, book: Id, chapter: Id, revision: Offset, lines: list[Id]=None):
    b = books.read(book,revision)
    c = books.find(b,chapter)
    targets = books.render_targets(dict(lines=lines),c) if lines is not None else None
    status, specs = books.plan(b,c,w.app.scheduler.live,targets=targets)
    require(status, '本章没有台词')
    slots = max(0,500-len(w.app.scheduler.live))
    ids = w.app.enqueue(specs[:slots]) if specs and slots else []
    blocked = {k:r['reason'] for k,r in status.items() if r['reason']}
    return dict(tasks=ids, remaining=len(specs)-len(ids), blocked=len(blocked), reasons=dict(list(blocked.items())[:20]),
                completed=sum(bool(r['current']) for r in status.values()), pending=sum(bool(r['pending']) for r in status.values()))


@tool('把本地录音导入指定台词并选用，保留旧版本。')
def import_take(w, book: Id, chapter: Id, line: Id, revision: Offset, path: File):
    return books.import_recording(book, dict(chapter=chapter, line=line, revision=revision,
                                   path=w.source(path,Media)),w.app.mutex)


@tool('列出本句录音版本，最新在前。', read=True)
def list_takes(w, book: Id, chapter: Id, line: Id):
    books.find(books.read(book),chapter)
    return books.inventory(book,chapter).get(line,[])


@tool('导出录音版本 WAV。take 为 list_takes 返回的录音 ID。')
def export_take(w, book: Id, take: Id):
    return copy_audio(w, tts.directory(books.ROOT/books.uid(book)/'audio', take)/'sample.wav')


@tool('导出本章可再次导入的 TXT 剧本，包含角色名、台词、间隔与种子，不含音色及录音。')
def export_script(w, book: Id, chapter: Id):
    c = books.find(books.read(book),chapter)
    rows = [f"[pause {c['lead']}]"]
    for r in c['lines']:
        require(not re.search(r'[\s\]】]',r['role']) and r['text'] and '\n' not in r['text'],'请检查角色名或空台词')
        seed = books.line_settings(r).get('seed',r['seed'])
        rows.append(f"[{r['role']} pause={r['gap']} seed={seed if seed>=0 else r['seed']}] {r['text']}")
    dest = w.output()/'script.txt'
    dest.write_text('\n'.join(rows), 'utf-8-sig')
    return dict(path=str(dest))


@tool('混音并导出 WAV、SRT 和时间轴。必须全部配音完成。省略 chapter 导出整本书，按章建立目录。')
def export_book(w, book: Id, revision: Offset, chapter: Id=None):
    b = books.read(book, revision)
    chapters = [books.find(b,chapter)] if chapter else b['chapters']
    sources = []
    for c in chapters:
        statuses,_ = books.plan(b,c,w.app.scheduler.live)
        signature = books.mix(books.ROOT/book,c,statuses)
        sources.append(books.ROOT/book/'exports'/signature)
    out = w.output()
    for i,src in enumerate(sources,1):
        dest = out/f'{i:03d}'
        dest.mkdir()
        for name in ('chapter.wav','chapter.srt','timeline.json'):
            shutil.copyfile(src/name,dest/name)
    return dict(folder=str(out), chapters=[c['title'] for c in chapters])

