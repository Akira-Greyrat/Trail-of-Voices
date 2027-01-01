"""Production MCP tools for local song projects and offline collection metadata."""
import hashlib
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field

import cover_env
import cover_projects
import cover_run
import github_favorites
import rvc
import seed_vc
import song as songs
import song_lyrics
import song_mix
import tts
from common import load
from mcp_workflow import File, Id, Limit, Media, Offset, Strict, Text, copy_audio, page, require, tool

Revision = Annotated[str, Field(max_length=64)]
Language = Literal['auto', 'ja', 'zh', 'en']
Format = Literal['wav', 'flac', 'mp3']
Track = Literal['voice', 'instrumental', 'backing']
Seconds = Annotated[float, Field(ge=0)]
Unit = Annotated[float, Field(ge=0, le=1)]


class Voice(Strict):
    engine: Literal['rvc', 'seed']
    id: Id
    pitch: Annotated[int, Field(ge=-24, le=24)] = 0
    indexRate: Unit = .6
    protect: Annotated[float, Field(ge=0, le=.5)] = .33
    rms: Unit = .25
    guidance: Unit = .7
    diffusion: Annotated[int, Field(ge=4, le=50)] = 25


class Trial(Strict):
    start: Seconds
    length: Annotated[float, Field(ge=1, le=song_mix.PREVIEW)]


class Patch(Strict):
    take: Id
    start: Seconds
    end: Seconds
    offset: Annotated[int, Field(ge=-1000, le=1000)] = 0


def model_id(row):
    # Never accept a client-provided .pth path or expose the local weight location.
    return hashlib.sha256(rvc.path_key(row['model']).encode()).hexdigest()


def settings(voice):
    args = dict(voice)
    key = args.pop('id')
    if args['engine'] == 'seed':
        require(not {'indexRate','protect','rms'}.intersection(args), 'Seed-VC 不使用 RVC 检索或保护参数')
        require(key in cover_env.references(), '请选择有效的 Seed-VC 参考音色')
        return dict(args, reference=key)
    require(not {'guidance','diffusion'}.intersection(args), 'RVC 不使用 Seed-VC 扩散参数')
    row = next((r for r in rvc.environment()[3] if model_id(r) == key), None)
    require(row and row['exists'], 'RVC 音色不可用，请重新查询 list_cover_voices')
    return dict(args, model=row['model'])


def submit(w, spec):
    with w.app.mutex:
        require(w.app.env.transfer['state'] != 'running', '请等待下载完成')
        task = w.app.enqueue([spec])[0]
    return dict(task=task, **{k:spec[k] for k in ('songKey','runId') if k in spec})


@tool('查询歌曲分离环境、RVC 模型和 Seed-VC 参考音色。调用换声或翻唱时用 voice={engine,id}，可另指定 pitch（半音）等参数。', read=True)
def list_cover_voices(w, engine: Literal['rvc','seed']=None, offset: Offset=0, limit: Limit=50):
    _, _, missing, rows = rvc.environment()
    status = cover_env.describe(cover_env.settings())
    _, models, split_missing, default = songs.environment()
    items = [dict(engine='rvc', id=model_id(row), name=row['name'], available=row['exists'],
                  index=bool(row['index'] and row['indexOk']), preset=row.get('preset')) for row in rows]
    items.extend(dict(engine='seed', id=k, name=v, available=True) for k,v in status['voices'].items())
    return dict(**page([i for i in items if not engine or i['engine']==engine], offset, limit),
                missing=dict(rvc=missing, seed=status['seedMissing'], separation=split_missing),
                models=list(models), defaultModel=default if default in models else None)


@tool('分页列出本地歌曲、分轨和混音工程。指定 song 时分页返回该曲的换声版本，take 为主唱或和声编号。', read=True)
def list_cover_songs(w, song: Id=None, offset: Offset=0, limit: Limit=50):
    projects = cover_projects.catalog()['items']
    if song:
        songs.result_dir(song)
        takes = []
        for f in sorted(rvc.OUTPUTS.glob('*/info.json'), reverse=True):
            if not songs.ID.fullmatch(f.parent.name) or not rvc.valid_file(f.parent/'sample.wav'):
                continue
            row = load(f)
            if row.get('songKey') == song:
                takes.append(dict(take=f.parent.name, name=row.get('name'), stem=row.get('stem'),
                                  pitch=row.get('pitch'), duration=row.get('duration')))
        return page(takes, offset, limit)
    items = []
    for row in songs.info()['history']:
        project = projects.get(row['id'], {})
        items.append(dict(song=row['id'], name=project.get('name') or row.get('source'),
                          duration=row['duration'], stems=[t['id'] for t in row['tracks']],
                          take=project.get('take',''), revision=project.get('revision','')))
    return page(items, offset, limit)


@tool('分离交换目录内的歌曲或视频。track 从 0 开始，harmony 提取和声，dry 去混响。完成后用 get_task 取得 song。')
def separate_song(w, source: File, track: Offset=0, harmony: bool=False, dry: bool=False,
                  model: Literal['368','317']=None):
    path = Path(w.source(source, Media))
    args = dict(source=str(path), track=track, harmony=harmony, dry=dry)
    if model:
        args['model'] = model
    return submit(w, songs.prepare(args, len(w.app.probe_media(path)['tracks'])))


@tool('整轨换声或局部重做。用 song 与 stem 选择分轨，patch 可指定原 take、起止秒数和偏移毫秒。也可仅传交换目录内的独立人声 source（限 RVC）。保留原发音。', speech=True)
def convert_vocal(w, voice: Voice, song: Id=None, stem: Literal['dry','lead','vocals','backing']=None,
                  source: File=None, patch: Patch=None):
    require(bool(song) != bool(source), '请选择已有歌曲或独立人声，二选一')
    if source:
        require(voice['engine']=='rvc' and not stem and not patch, '独立人声仅支持 RVC 整轨换声')
        path = w.source(source, Media)
    else:
        require(stem, '请选择人声分轨')
        path = str(songs.result_dir(song)/(stem+'.wav'))
    args = dict(settings(voice), source=path)
    if patch:
        args['patch'] = dict(patch, song=song, stem=stem)
    return submit(w, (seed_vc.manual if voice['engine']=='seed' else rvc.prepare)(args))


@tool('提交自动翻唱。source 为交换目录内的歌曲或视频，或用 song 复用已有分轨。可传 trial={start,length} 试唱 1–20 秒。返回 task 和 runId。仅替换音色，不按文字重唱。', speech=True)
def start_cover(w, voice: Voice, source: File=None, song: Id=None, track: Offset=0,
                mode: Literal['quick','quality','custom']=None, format: Format='wav',
                language: Language='auto', dry: bool=False, autoRepair: bool=False,
                loudness: Literal[0,-14,-16,-18]=None, inherit: bool=True, trial: Trial=None):
    require(bool(song) != bool(source), '请选择新歌曲或已有分轨，二选一')
    require(not song or not (track or dry), '复用已有分轨时不用指定音轨或去混响')
    args = dict(track=track, dry=dry, autoRepair=autoRepair, format=format, language=language, inherit=inherit)
    if source:
        args['source'] = w.source(source, Media)
    else:
        args['song'] = song
    args.update(settings(voice))
    args.update({k:v for k,v in dict(trial=trial, mode=mode, loudness=loudness).items() if v is not None})
    return submit(w, cover_run.prepare_batch(args, w.app.probe_media, tts.uid)[0])


@tool('分页列出已完成的翻唱与试唱记录。指定 runId 查看执行阶段、可用性、主唱版本和成品质检。', read=True)
def list_cover_runs(w, runId: Id=None, offset: Offset=0, limit: Limit=50):
    if not runId:
        return page(cover_run.archive(), offset, limit)
    state = cover_run.info(runId)
    require(state.get('song'), '任务尚未开始或没有此记录')
    fields = ('song','take','title','voice','finished','available','quality','notes','plan','done','repairRun')
    result = dict(runId=runId, trial=bool(state.get('trial')), **{k:state[k] for k in fields if k in state})
    report = state.get('vocalCheck')
    if report:
        stability = report.get('stability') or {}
        result['vocalCheck'] = dict(count=report['count'], flags=page(report.get('flags', []), offset, limit),
                                    stability=stability.get('status'),
                                    regions=page(stability.get('regions', []), offset, limit))
    return result


@tool('将指定 runId 的成品或试唱，或指定 take 的换声人声，复制到交换目录下的新文件夹。')
def export_cover(w, runId: Id=None, take: Id=None):
    require(bool(runId) != bool(take), '请提供 runId 或 take，二选一')
    if take:
        return copy_audio(w, rvc.result_dir(take)/'sample.wav')
    state = cover_run.info(runId)
    require(state.get('finished') and state['available'], '结果未完成、已移走或试唱缓存已清理')
    source = cover_run.trial_file(runId) if state.get('trial') else cover_run.output(runId)
    require(source.suffix.lower() in {'.wav','.flac','.mp3'}, '无效的成品格式')
    return copy_audio(w, source)

class LyricLine(Strict):
    start: Seconds
    end: Seconds
    text: Annotated[str, Field(max_length=1000)]


@tool('分页读取分轨歌词、时间轴和 revision。时间以原始分轨的秒数计。', read=True)
def get_song_lyrics(w, song: Id, offset: Offset=0, limit: Limit=50):
    sheet = song_lyrics.read(song)
    lines = sheet.pop('lines')
    return dict(**sheet, **page(lines, offset, limit))


@tool('用本地 Whisper 识别歌词并更新工程时间轴。revision 取自 get_song_lyrics，首次为空字符串。')
def transcribe_song(w, song: Id, revision: Revision, language: Language='auto'):
    return submit(w, song_lyrics.prepare(dict(song=song, revision=revision, language=language)))


@tool('校对歌词或导入交换目录中的 UTF-8 LRC/SRT。传 lines 时必须提供完整时间轴，替换全部行，需先读取 revision。只更新文字时间轴，不改变歌声。')
def save_song_lyrics(w, song: Id, revision: Revision, file: File=None,
                     lines: Annotated[list[LyricLine], Field(min_length=1, max_length=3000)]=None):
    require(bool(file) != bool(lines), '请提供歌词文件或完整时间轴，二选一')
    if file:
        path = Path(w.source(file, {'.lrc','.srt'}))
        require(path.stat().st_size <= 2000000, '歌词文件过大')
        data = dict(file=path.read_text('utf-8-sig'))
    else:
        data = dict(lines=lines)
    sheet = song_lyrics.update(song, dict(revision=revision, **data))
    return dict(revision=sheet['revision'], count=len(sheet['lines']), audioChanged=False)


class Clip(Strict):
    start: Seconds
    end: Seconds
    source: Seconds


class GainPoint(Strict):
    time: Seconds
    db: Annotated[float, Field(ge=-60, le=12)]


class Lane(Strict):
    clips: Annotated[list[Clip], Field(max_length=512)] = Field(default_factory=list)
    points: Annotated[list[GainPoint], Field(max_length=512)] = Field(default_factory=list)


def mix_state(song, take):
    meta = load(songs.result_dir(song)/'info.json')
    record = cover_projects.catalog()['items'].get(song, {})
    take = take or record.get('take','')
    require(take, '请先选择主唱 take')
    cover_projects.result(song, take)
    draft = record.get('drafts',{}).get(take)
    if draft is None:
        draft = dict(levels={k:100 if k=='backingWidth' else 0 for k in cover_projects.LEVELS},
                     muted=dict(voice=False, instrumental=False, backing=False),
                     toneEnabled=True, start=0, format='wav')
    versions = [{k:v[k] for k in ('id','name','take')} for v in record.get('versions',[])]
    return dict(song=song, take=take, name=record.get('name') or Path(meta['source']).stem,
                duration=meta['duration'], revision=record.get('revision',''), draft=draft, versions=versions)


@tool('读取所选主唱的混音草稿、分轨时间轴、命名版本摘要和工程 revision。新工程请指定 take，未保存的主唱以原始音量和无效果作为初值。', read=True)
def get_cover_mix(w, song: Id, take: Id=None):
    return mix_state(song, take)


@tool('修改工程所选主唱和混音。先 get_cover_mix 读取 revision。levels 和 muted 按字段合并，timeline 每轨可单独替换 clips 或 points 数组（秒，source 是音源起点）。clips=[] 表示全轨留白。versionName 可另存修改后的版本。')
def update_cover_mix(w, song: Id, take: Id, revision: Revision,
                     levels: dict[str,float]=None, muted: dict[Track,bool]=None,
                     timeline: dict[Track,Lane]=None, backingTake: Revision=None,
                     loudness: Literal[0,-14,-16,-18]=None, format: Format=None,
                     toneEnabled: bool=None, master: bool=None, versionName: Id=None):
    state = mix_state(song, take)
    draft = state['draft']
    require(not levels or set(levels) <= set(cover_projects.LEVELS), '存在未知的混音参数')
    draft['levels'].update(levels or {})
    draft['muted'].update(muted or {})
    for track, changes in (timeline or {}).items():
        require(changes, '请指定 clips 或 points')
        draft.setdefault('timeline',{}).setdefault(track,{}).update(changes)
    draft.update({k:v for k,v in dict(backingTake=backingTake, loudness=loudness, format=format,
                                     toneEnabled=toneEnabled, master=master).items() if v is not None})
    args = dict(revision=revision, take=take, draft=draft)
    if versionName:
        args['version'] = dict(action='save', name=versionName)
    saved = cover_projects.write(song, args)
    return dict(song=song, take=take, revision=saved['revision'], updated=saved['updated'])


@tool('按当前主唱草稿的混音、静音和时间轴导出新文件到交换目录。embedLyrics=true 将校对歌词写入 FLAC 或 MP3 标签，不会改变演唱内容。')
def export_cover_mix(w, song: Id, take: Id, revision: Revision, format: Format=None,
                     inherit: bool=True, embedLyrics: bool=False):
    state = mix_state(song, take)
    require(state['revision']==revision, '工程已更新，请重新读取混音')
    draft = cover_projects.validate_draft(song, state['draft'], state['duration'])
    fmt = format or draft['format']
    require(not embedLyrics or fmt in ('flac','mp3'), '只有 FLAC 或 MP3 支持嵌入歌词')
    args = dict(song=song, take=take, format=fmt, inherit=inherit,
                timeline=draft.get('timeline',{}), loudness=draft.get('loudness',0),
                backingTake='' if draft['muted']['backing'] else draft['backingTake'],
                tags={'lyrics':True} if embedLyrics else {}, master=draft.get('master',True),
                **draft['levels'])
    for track in song_mix.GAINS:
        if draft['muted'][track]:
            args[track] = None
    if not draft['toneEnabled']:
        args.update(body=0, presence=0, air=0, deess=0)
    return song_mix.export(dict(args, path=str(w.output())))


@tool('离线查询 GitHub 收藏。按 tag 筛选或 untagged=true 仅看未标记，可按添加时间或名称排序。不请求网络，不返回本地目录。', read=True)
def list_github_favorites(w, search: Text=None, tag: Id=None, untagged: bool=False,
                          order: Literal['latest','oldest','az','za']='latest',
                          offset: Offset=0, limit: Limit=50):
    require(not (tag and untagged), '请选择标签或未标记，二选一')
    rows = []
    for item in github_favorites.listing():
        tags = item['tags']
        if untagged and tags or tag and tag.strip().lower() not in [v.lower() for v in tags]:
            continue
        if search and not any(search.strip().casefold() in v.casefold()
                              for v in [item['name'], item['repo'], item['description'], *tags]):
            continue
        rows.append({k:item[k] for k in ('id','name','repo','available','tags','added','version','license')})
    if order in ('az','za'):
        rows.sort(key=lambda x:x['name'].casefold(), reverse=order=='za')
    elif order=='oldest':
        rows.reverse()
    return page(rows, offset, limit)


@tool('离线替换一项 GitHub 收藏的标签。id 来自 list_github_favorites。最多 20 个，每个 1–32 字，空列表清除标签。')
def set_github_tags(w, id: Id, tags: Annotated[list[Id], Field(max_length=20)]):
    return github_favorites.update_tags(id, dict(tags=tags))
