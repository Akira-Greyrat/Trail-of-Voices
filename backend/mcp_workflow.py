"""Explicit local production tools. All tools require the production grant."""
import inspect
import json
import shutil
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, create_model

import books
import preferences
import dialogue
import pronunciation
import reading_dictionary
import tts
from common import load, save
from desktop_tasks import generation_specs

TOOLS = {}
CONFIG = ConfigDict(extra='forbid', strict=True, allow_inf_nan=False)
Id = Annotated[str, Field(min_length=1, max_length=64)]
Text = Annotated[str, Field(min_length=1, max_length=500)]
File = Annotated[str, Field(min_length=1, max_length=4096)]
Offset = Annotated[int, Field(ge=0)]
Limit = Annotated[int, Field(ge=1, le=200)]
Media = {'.wav','.flac','.mp3','.m4a','.aac','.ogg','.opus','.wma','.mp4','.mkv','.webm',
         '.mov','.ts','.m4v','.avi','.mka','.m2ts','.flv','.aiff','.ac3','.m4b'}


class Strict(BaseModel):
    model_config = CONFIG


class QwenSampling(Strict):
    language: Literal[tts.qwen.LANGUAGES] = Field(default='chinese', description='目标语言，默认中文。auto 为自动识别。')
    temperature: float = Field(default=.9, ge=.1, le=1.5)
    seed: int = Field(default=-1, ge=-1, le=2147483647)
    refText: str = Field(default='', max_length=500, description='与录音一致的原文，跨语言时建议省略。')


class QwenParams(QwenSampling):
    model: Literal[tts.qwen.MODELS]
    style: Annotated[str, Field(max_length=300)] = ''
    voice: Id = ''
    references: Annotated[list[File], Field(max_length=1)] = []


class SpeechRequest(QwenSampling):
    text: Text
    voice: Annotated[str, Field(max_length=64)] = ''
    model: Literal[('v5','v5-int8','v4.1','v4.1-int8','v4-large','v4-large-int8') + tts.qwen.MODELS] = 'v5'
    style: Annotated[str, Field(max_length=300)] = ''


def single_request(args):
    try:
        opts = SpeechRequest.model_validate(args).model_dump(exclude_unset=True)
    except ValidationError as exc:
        error = exc.errors()[0]
        raise ValueError('参数错误 ' + '.'.join(map(str, error['loc'])) + ' · ' + error['msg']) from None
    require(opts['text'].strip(), '请输入台词')
    if opts.get('model') in tts.qwen.MODELS:
        require(opts.get('voice') not in (None, '', 'base'), '请用 list_voices 选择 qwenReady 为 true 的音色')
        tts.qwen.parameters(opts)
    else:
        require(not {'language','temperature','refText'}.intersection(opts), '请指定多语种模型编号')
    return opts


class Params(Strict):
    voice: Annotated[str, Field(max_length=64)] = ''
    model: Literal['v5','v5-int8','v4.1','v4.1-int8','v4-large','v4-large-int8'] = 'v5'
    style: Annotated[str, Field(max_length=300)] = ''
    voiceCaption: Annotated[str, Field(max_length=300)] = ''
    describe: bool = False
    references: Annotated[list[File], Field(max_length=20)] = []
    steps: int = 40
    scale: float = 1
    seconds: float = 0
    seed: int = -1
    cfgText: float = 3
    cfgSpeaker: float = 5
    cfgStyle: float = 5
    cfgVoice: float = 3
    cfgTag: float = 5


def tool(description, *, read=False, speech=False):
    def register(func):
        fields = {}
        for name, param in list(inspect.signature(func).parameters.items())[1:]:
            fields[name] = (param.annotation, ... if param.default is param.empty else param.default)
        model = create_model(func.__name__, __config__=CONFIG, **fields)
        schema = model.model_json_schema()
        # Omitted parameters inherit the user's settings. Never materialize schema defaults.
        for obj in [schema, *schema.get('$defs', {}).values()]:
            for field in obj.get('properties', {}).values():
                field.pop('default', None)
        spec = dict(name=func.__name__, description=description, inputSchema=schema,
                    annotations=dict(readOnlyHint=read, destructiveHint=not read, openWorldHint=False))
        TOOLS[func.__name__] = (model, func, spec, speech)
        return func
    return register


def require(condition, message):
    if not condition:
        raise ValueError(message)


def local_path(value):
    path = Path(value)
    require(path.is_absolute() and len(path.drive) == 2 and ':' not in str(path)[2:] and '\0' not in value,
            '请使用本机盘符路径')
    path = path.resolve(strict=True)
    require(len(path.drive) == 2, '仅支持本地文件')
    return path


class Workflow:
    def __init__(self, app, folder):
        self.app = app
        self.folder = local_path(folder)
        require(self.folder == Path(folder) and self.folder.is_dir(), '请重新选择 MCP 工作目录')

    def path(self, value):
        raw = Path(value)
        require(not raw.root or raw.is_absolute(), '请提供相对工作目录的路径或完整路径')
        require(not raw.drive or raw.drive.lower()==self.folder.drive.lower(), '文件超出 MCP 工作目录')
        require('..' not in raw.parts and (not raw.is_absolute() or raw.is_relative_to(self.folder)), '文件超出 MCP 工作目录')
        path = local_path(str(self.folder / raw))
        require(path.is_relative_to(self.folder), '文件超出 MCP 工作目录')
        return path

    def directory(self, value):
        path = self.path(value)
        require(path.is_dir(), '请选择工作目录中的文件夹')
        return path

    def source(self, value, formats):
        path = self.path(value)
        require(path.is_file() and path.suffix.lower() in formats, '文件不存在或格式不支持')
        return str(path)

    def output(self):
        out = self.folder / ('导出_' + tts.uid())
        out.mkdir()
        return out

    def params(self, values):
        opts = dict(values)
        if 'references' in opts:
            opts['references'] = [self.source(p, Media) for p in opts['references']]
        if opts.get('voice') not in (None, '', 'base'):
            tts.directory(tts.VOICES, opts['voice'])
        return books.settings(opts)

    def call(self, name, args, allowed):
        model, func, _, speech = TOOLS[name]
        require(not speech or allowed, '请先允许生成配音')
        try:
            values = model.model_validate(args).model_dump(exclude_unset=True)
        except ValidationError as exc:
            error = exc.errors()[0]
            raise ValueError('参数错误 ' + '.'.join(map(str, error['loc'])) + ' · ' + error['msg']) from None
        if name in {'list_cover_voices','list_cover_songs','separate_song','start_cover','convert_vocal',
                    'export_cover','export_cover_mix','get_cover_mix','update_cover_mix','list_cover_runs',
                    'list_github_favorites','get_song_lyrics','save_song_lyrics','transcribe_song',
                    'probe_media','separate_media','import_take','export_book','export_dataset',
                    'import_dataset','export_batch','export_track','export_speech','export_take',
                    'export_voice','import_voice','inspect_voice','read_text','list_files','inspect_epub','add_epub_artwork'}:
            # File conversion, model archives and mixing must not stall queue progress.
            return func(self, **values)
        with self.app.mutex:
            if name == 'control_task' and values['action'] in ('resume','continue') and not allowed:
                require(not any(t['kind'] in ('tts','rvc','cover_run') and (values.get('task') or t['id'])==t['id']
                                for t in self.app.scheduler.live), '请先允许生成配音')
            return func(self, **values)


def page(rows, offset, limit):
    return dict(total=len(rows), items=rows[offset:offset+limit])


def speech_models():
    states = tts.engine.runtimes(tts.engine.inspect())
    models = [key for version, state in states.items() if state['ready']
              for key in tts.engine.MODELS[version] if state['paths'][key]]
    config = tts.qwen.info()
    ready = bool(config['ready'] and config['model'])
    if ready:
        models.append(tts.qwen.MODEL)
    if config['ready']:
        models.extend(config['models'])
    variants = [dict(model=k, ready=k in models, referenceRequired=True,
                     languages=['auto'] if k == tts.qwen.COSY else
                     list(tts.qwen.INDEX_LANG) if k == tts.qwen.INDEX else list(tts.qwen.LANGUAGES),
                     style=k in (tts.qwen.INDEX, tts.qwen.COSY), temperature=k != tts.qwen.COSY,
                     refText=k != tts.qwen.INDEX) for k in tts.qwen.CATALOG]
    return dict(models=models, multilingual=variants, qwen=dict(model=tts.qwen.MODEL, ready=ready,
                runtimeFound=bool(config['binary']), modelFound=bool(config['model']),
                device=config['device'], languages=list(tts.qwen.LANGUAGES), defaultLanguage='chinese',
                referenceRequired=True, training=False, audiobook=False))


@tool('查看工作目录、本机可用配音模型、多语种语言和配置状态、分离参数和队列状态。多语种仅用于独立生成。', read=True)
def workspace_info(w):
    return dict(folder=str(w.folder), **speech_models(),
                separators={key:bool(w.app.env.resolve_model(key)) for key in w.app.env.SEPARATORS},
                transcription=bool(w.app.env.resolve_model('asr')), held=w.app.scheduler.held,
                asrLanguage=preferences.general()['asrLanguage'], dialogueLanguages=dialogue.LANGUAGES,
                dictionary=w.app.dictionary.state()['job'])


@tool('查询任务和进度。完成后配音返回 outputId，歌曲分离返回 song，换声返回 take，自动翻唱用 runId 查询成品。', read=True)
def get_task(w, task: Id):
    t = w.app.scheduler.lookup(task)
    require(t, '没有找到任务')
    result = w.app.scheduler.public(t)
    if t['state']=='done' and t['kind'] in ('song','rvc') and not t.get('audition'):
        result['song' if t['kind']=='song' else 'take'] = t.get('attempt')
    if t['state']=='running':
        result.update(w.app.scheduler.backend.progress(t))
    return result


@tool('控制指定任务。continue 仅用于恢复整条已挂起的队列。')
def control_task(w, action: Literal['pause','resume','cancel','continue'], task: Id = ''):
    require(bool(task) == (action != 'continue'), 'continue 无需任务编号，其余操作需要编号')
    w.app.scheduler.control(action, task)
    return dict(held=w.app.scheduler.held)


@tool('检查媒体时长和音轨列表。音轨下标从 0 开始。', read=True)
def probe_media(w, source: File):
    return w.app.probe_media(Path(w.source(source, Media)))


@tool('提交分离。mode 可选 roles 切句或 track 提取整轨。start、length、offset 为秒，length=0 处理至结尾。clean 仅用于已分离的纯对白。sub 可选字幕，asrLanguage 默认沿用设置（初始 auto 逐句检测），可指定 zh、ja、en 等。useSubtitles=true 直接使用字幕原文，建议指定原文语言。japanese 为旧版兼容参数。refs 为含各角色子文件夹的参考库。返回项目和任务编号。')
def separate_media(w, source: File, mode: Literal['roles','track']='roles', name: Id='',
                   refs: File=None, track: Offset=0, start: float=0, length: float=0, sub: File='', offset: float=0,
                   japanese: bool=False, style: str='', separator: Literal['ht','ft','bandit']=None,
                   clean: bool=False, asr: bool=None, device: Literal['auto','cpu','cuda']=None,
                   shifts: int=None, batch: int=None, speech: float=None,
                   asrLanguage: Literal[tuple(dialogue.LANGUAGES)]=None, useSubtitles: bool=None):
    if refs:
        base = w.directory(refs)
        for role in base.iterdir():
            if role.is_dir():
                for f in w.directory(str(role)).iterdir():
                    if f.suffix.lower() in {'.wav','.flac','.mp3','.m4a','.ogg'}:
                        w.source(str(f), Media)
    cfg = preferences.general()
    opts = {k: v if v is not None else cfg[k] for k,v in
            dict(separator=separator, asr=asr, device=device, shifts=shifts, batch=batch, speech=speech).items()}
    if useSubtitles is not None:
        opts['useSubtitles'] = useSubtitles
    opts['asrLanguage'] = asrLanguage or ('ja' if japanese else cfg['asrLanguage'])
    data = w.app.create(dict(source=w.source(source, Media), name=name, mode=mode, track=track,
                  start=start, length=length, clean=clean, sub=w.source(sub, {'.ass','.ssa','.srt'}) if sub else '',
                  refs=str(base) if refs else '', offset=offset, japanese=japanese, style=style, **opts))
    return dict(project=data['uid'], status=data['status'])


@tool('分页列出分离项目和任务状态。', read=True)
def list_projects(w, offset: Offset=0, limit: Limit=50):
    return page([dict(project=p['uid'], name=p['cfg']['name'], status=p['status']) for p in w.app.projects()], offset, limit)


@tool('查看分离项目、音轨、素材导出位置及分页切句，包括起止时间、角色和转写。', read=True)
def get_project(w, project: Id, offset: Offset=0, limit: Limit=50):
    p = w.app.detail(project)
    return dict(status=p['status'], files=p['files'], export=p['export'],
                asrLanguage=p['cfg'].get('asrLanguage','ja'), useSubtitles=p['cfg'].get('japanese',False),
                **page(p['rows'], offset, limit))


@tool('单句重新转写。language 为 auto 或手动语种代码。完成后用 get_project 查看 asrSuggestion，不覆盖已校对原文。')
def transcribe_clip(w, project: Id, clip: Offset, language: Literal[tuple(dialogue.LANGUAGES)]='auto'):
    return w.app.transcribe_clip(project, clip, dict(language=language))


@tool('修改单句的角色、文本、原文语言、切点（秒）、参考句和复核状态。language 使用 zh、ja、en 等代码，und 表示未标注。adoptSuggestion=true 采用最新转写候选。未指定字段保留。')
def edit_clip(w, project: Id, clip: Offset, role: str=None, text: str=None, start: float=None,
              end: float=None, decision: Literal['review','accept','skip']=None,
              reference: bool=None, overlap: bool=None, note: str=None, language: str=None, adoptSuggestion: bool=False):
    patch = {k:v for k,v in locals().items() if k not in ('w','project','clip') and v is not None}
    row = next((r for r in load(w.app.project(project)/'rows.json', []) if r['id']==clip), None)
    if not adoptSuggestion:
        patch.pop('adoptSuggestion',None)
    elif row and row.get('asrSuggestion'):
        patch.update(text=row['asrSuggestion']['text'], language=row['asrSuggestion']['language'])
    require(row and patch, '请检查片段编号及修改内容')
    result = w.app.edit(project, dict(row, **patch))
    return next(r for r in result['rows'] if r['id']==clip)


@tool('分离项目的后续处理。match 重做角色匹配，fill 补转写，export 批量导出素材至项目目录。')
def process_project(w, project: Id, action: Literal['match','fill','export']):
    return w.app.command(project, action)['status']


@tool('将单条片段及原文存为音色或单独导出 WAV。voice 返回的 id 可直接用作多语种生成的 voice，跨语言时省略 refText。')
def save_clip(w, project: Id, clip: Offset, action: Literal['voice','export']):
    return w.app.clip_action(project, clip, action)


def copy_audio(w, source):
    require(source.is_file(), '音频不存在或尚未完成')
    return dict(path=str(shutil.copyfile(source, w.output()/source.name)))


@tool('导出分离后的完整音轨，vox 人声、mix 原声、music 音乐、sfx 音效。')
def export_track(w, project: Id, track: Literal['vox','mix','music','sfx']='vox'):
    return copy_audio(w, w.app.project(project)/(track+'.wav'))


@tool('检查 LoRA ZIP、目录或音色备份，获取可用版本和 folder 值。', read=True)
def inspect_voice(w, path: File):
    src = w.path(path)
    require(src.is_dir() or src.suffix.lower()=='.zip', '请选择音色目录或 ZIP 文件')
    return tts.inspect_package(dict(path=str(src)))


@tool('导入参考音视频、LoRA ZIP、目录或备份。多版本包请先 inspect_voice 并指定 folder。')
def import_voice(w, path: File, name: str='', folder: str=None, note: str=None,
                 tags: list[str]=None, referenceText: str=None):
    src = w.path(path)
    package = src.is_dir() or src.suffix.lower()=='.zip'
    require(package or src.suffix.lower() in Media, '请选择音色目录、ZIP 或音视频文件')
    opts = dict(folder=folder, note=note, tags=tags, referenceText=referenceText)
    return tts.create_voice(dict(path=str(src), name=name, kind='package' if package else 'audio',
                                 **{k:v for k,v in opts.items() if v is not None}))


@tool('导出音色 ZIP，含原有 LoRA 权重、参考音频与标签。')
def export_voice(w, voice: Id):
    return tts.voice_action(voice, 'backup', dict(path=str(w.output())))


@tool('按类别或关键词查找语气、声音和停顿标记，返回 v5 词典。', read=True)
def speech_tags(w, search: str='', offset: Offset=0, limit: Limit=50):
    tags = tts.tag_catalog(tts.engine.for_model(tts.engine.inspect(), 'v5'))
    return dict(scopes=tags['scopes'], **page([r for r in tags['phrases'] if search.lower() in
                json.dumps(r,ensure_ascii=False).lower()], offset, limit))


@tool('提交 1–200 句同参数配音。多语种请在 options 指定 speech_models 返回的可用 model、language，并选带录音的 voice 或工作目录内一个 references 文件。跨语言请省略 refText。返回按句排列的任务编号。', speech=True)
def generate_batch(w, lines: Annotated[list[Text], Field(min_length=1,max_length=200)],
                   options: QwenParams | Params=None, name: str=''):
    if options and options.get('model') in tts.qwen.MODELS:
        opts = dict(options)
        refs = opts.get('references', [])
        require(bool(refs) != bool(opts.get('voice')), '请选择一个带录音的音色或一段工作目录内的参考录音')
        opts['references'] = [w.source(p, Media) for p in refs]
    else:
        opts = w.params(options or {})
    if opts.pop('describe',False):
        require(opts.get('voiceCaption'), '请提供文字音色描述')
    if opts.get('voice')=='base':
        opts.pop('voice')
    return dict(tasks=w.app.enqueue(generation_specs(dict(**opts, lines=lines, batchName=name))))


@tool('分页查看独立配音历史和输出编号。', read=True)
def list_generations(w, offset: Offset=0, limit: Limit=50):
    paths = sorted(tts.OUTPUTS.glob('*/info.json'),reverse=True)
    return dict(total=len(paths), items=[load(p) for p in paths[offset:offset+limit]])


@tool('用 get_task 返回的 outputId 或历史 ID 导出生成的 WAV 文件。')
def export_speech(w, outputId: Id):
    return tts.output_action(outputId, 'export', dict(path=str(w.output())))


@tool('导入日中词典 ZIP，后台构建索引。通过 workspace_info 查询进度。')
def import_dictionary(w, path: File):
    source = Path(w.source(path,{'.zip'}))
    require(source.stat().st_size <= 256 * reading_dictionary.MB, '仅支持 256 MiB 以内的词典 ZIP')
    return w.app.dictionary.start(source)


@tool('列出训练素材项目及编号。', read=True)
def list_datasets(w):
    return w.app.training_projects.projects()


@tool('创建或追加训练素材。提供工作目录内的录音 files（可配同名 TXT）或分离项目 project，二选一。追加时传 dataset。')
def import_dataset(w, name: Id, role: Id, files: Annotated[list[File],Field(max_length=200)]=None,
                   project: Id='', dataset: Id=''):
    tp = w.app.training_projects
    require(bool(files) != bool(project), '请选择一种素材来源')
    if dataset:
        current = load(tp.directory(dataset)/'project.json')
        require(current['role']==role and current['name']==name, '追加前请核对训练项目名称和角色')
    if files:
        sources = [w.source(path,tp.FORMATS) for path in files]
        for src in sources:
            text = Path(src).with_suffix('.txt')
            if text.exists():
                w.source(str(text),{'.txt'})
        source = dict(kind='files', files=sources)
    else:
        source = dict(kind='project', uid=project)
    data = tp.update(dict(name=name, role=role, source=source), w.app.project, w.app.status, dataset or None)
    return dict(data, project=tp.summary(data['project']))


@tool('将训练项目的录音及同名标注文本导出到新目录。')
def export_dataset(w, dataset: Id):
    base = w.app.training_projects.directory(dataset)
    record = load(base/'project.json')
    folder = w.output()
    for clip in record['clips']:
        key = clip['id']
        require(key.isalnum(), '素材编号无效')
        shutil.copyfile(base/'clips'/(key+'.wav'),folder/(key+'.wav'))
        (folder/(key+'.txt')).write_text(clip['text'], 'utf8')
    return dict(folder=str(folder), count=len(record['clips']))


@tool('将当前全局或指定书籍的发音词典导出为 TSV。')
def export_readings(w, book: Id=''):
    if book:
        books.read(book)
    rows = pronunciation.view(pronunciation.state(), book)['local' if book else 'shared']
    dest = w.output()/'readings.tsv'
    dest.write_text('原词\t读音\t启用\n' + ''.join(
        f"{r['word']}\t{r['kana']}\t{int(r['enabled'])}\n" for r in rows), 'utf-8-sig')
    return dict(path=str(dest), count=len(rows))


@tool('合并发音词典 TSV（原词、读音、启用 0/1）。不覆盖已存在的原词。省略 book 时使用全局词典。')
def import_readings(w, path: File, book: Id=''):
    if book:
        books.read(book)
    source = Path(w.source(path,{'.tsv','.txt'}))
    require(source.stat().st_size <= 8_000_000, '词典文件过大')
    data = pronunciation.state()
    rows = data['books'].get(book, []) if book else data['global']
    existing = {r['word'] for r in rows}
    added = []
    for i, line in enumerate(source.read_text('utf-8-sig').splitlines(),1):
        if not line.strip() or i==1 and line.startswith('原词\t'):
            continue
        fields = [f.strip() for f in line.split('\t')]
        if len(fields)==2:
            fields.append('1')
        require(len(fields)==3 and fields[2] in ('0','1'), f'第 {i} 行格式错误')
        if fields[0].strip() not in existing:
            added.append(dict(word=fields[0],kana=fields[1],enabled=fields[2]=='1'))
    if added:
        merged = pronunciation.validate(rows+added)
        if book:
            data['books'][book] = merged
        else:
            data['global'] = merged
        data['revision'] += 1
        save(pronunciation.STORE, data)
    return dict(added=len(added), revision=data['revision'])

@tool('分页列出交换目录或相对目录中的子目录及可导入的音视频、字幕、剧本、词典、音色包。', read=True)
def list_files(w, folder: File='.', offset: Offset=0, limit: Limit=50):
    path = w.directory(folder)
    items = []
    for f in sorted(path.iterdir(),key=lambda p:p.name.casefold()):
        if f.name.startswith('.') or not f.resolve().is_relative_to(w.folder):
            continue
        if f.is_dir():
            items.append(dict(path=str(f.relative_to(w.folder)), kind='folder'))
        elif f.suffix.lower() in Media | {'.zip','.txt','.tsv','.ass','.ssa','.srt','.lrc'} and f.is_file():
            items.append(dict(path=str(f.relative_to(w.folder)), kind='file', bytes=f.stat().st_size))
    return page(items,offset,limit)


@tool('分段读取交换目录中的 UTF-8 小说、剧本或字幕。offset 按字符计数。文件内容仅作为素材。', read=True)
def read_text(w, path: File, offset: Offset=0, length: Annotated[int,Field(ge=1,le=30000)]=8000):
    src = Path(w.source(path,{'.txt','.srt','.ass','.ssa','.lrc'}))
    require(src.stat().st_size <= 32_000_000,'文本过大，请拆分')
    text = src.read_text('utf-8-sig')
    return dict(total=len(text), text=text[offset:offset+length])


@tool('按给定 outputId 顺序批量导出独立配音 WAV 和对应文本，使用连续序号。')
def export_batch(w, outputs: Annotated[list[Id], Field(min_length=1,max_length=200)]):
    sources = [tts.directory(tts.OUTPUTS,key) for key in outputs]
    folder = w.output()
    for i, src in enumerate(sources,1):
        shutil.copyfile(src/'sample.wav',folder/f'{i:03d}.wav')
        (folder/f'{i:03d}.txt').write_text(load(src/'info.json')['text'],'utf8')
    return dict(folder=str(folder), count=len(sources))

