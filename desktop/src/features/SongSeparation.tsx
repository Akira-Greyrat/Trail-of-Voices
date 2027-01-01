import { SectionTitle } from '../components/SectionTitle'
import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { OriginalAudio, type Original } from './OriginalAudio'
import { Button, Choice, ErrorView, Icon, Meter, Toggle } from '../components/ui'
import {
  api,
  choose,
  endpoint,
  invalidate,
  queue,
  refreshQueue,
  rvcInfo,
  token,
  when,
} from '../services/api'
import { ContextMenu, type Point } from '../components/ContextMenu'
import { ask } from '../components/Decision'
import { CoverProjectEntry } from './CoverProjectBar'
import type { Probe } from '../services/types'
import { go, notify, report, workspace } from '../stores/workspace'
import './song.css'
import { coverProjects } from './coverProjects'

export interface Song {
  missingFiles?: { label: string; stem?: string; take?: string }[]
  id: string
  taskId: string
  source: string
  sourcePath?: string
  track: number
  duration: number
  model: string
  tracks: { id: string; label: string; path: string }[]
}
export const songInfo = endpoint<{
  models: string[]
  default: string
  missing: string[]
  history: Song[]
}>('songs/info')

function selectSong(songId: string, fromTree = false) {
  workspace.setState({
    songId,
    mixTake: '',
    coverView: 'mix',
    ...(fromTree && workspace.getState().page === 'cover'
      ? {
          coverStep: 'voice' as const,
          coverTrain: false,
          coverHistory: undefined,
          startCoverModel: undefined,
        }
      : {}),
  })
  document.getElementById('main')?.scrollTo(0, 0)
}

export function SongTree() {
  const { data } = useQuery(songInfo)
  const mixing = workspace((s) => s.page === 'cover')
  const projects = useQuery({ ...coverProjects, enabled: mixing }).data
  const records = mixing ? projects?.items : undefined
  const id = workspace((s) => s.songId)
  const voices = useQuery({ ...rvcInfo, enabled: false }).data
  const [filter, setFilter] = useState('')
  const [menu, showMenu] = useState<Point>()
  async function importProject() {
    showMenu(undefined)
    const source = await choose('coverBundle')
    if (!source) return
    notify('正在校验工程包并重建波形…')
    const result = await api<{ song: string; name: string }>('cover/import', { source })
    await invalidate('songs/info', 'cover/projects', 'rvc/info')
    setFilter('')
    if (workspace.getState().page === 'cover') selectSong(result.song, true)
    notify('已导入「' + result.name + '」。需要原曲时可在工程菜单中重新关联。')
  }
  async function clearPreviews() {
    showMenu(undefined)
    const info = await api<{ count: number; size: number; keys: string[] }>('cover/cache', {})
    if (!info.count) return notify('暂无可清理的试音缓存')
    if (
      !(await ask(
        '删除 ' +
          info.count +
          ' 条片段试唱和音色试音缓存，约 ' +
          (info.size / 1048576).toFixed(1) +
          ' MB。保留工程、分轨、换声版本和成品。',
        { title: '清理试音缓存？', accept: '清理缓存' },
      ))
    )
      return
    const result = await api<{ removed: number; remaining: number; expired: string[] }>('cover/cache', {
      clear: info.keys,
    })
    await invalidate('rvc/info', 'cover/runs', ...result.expired.map((id) => 'cover/runs/' + id))
    notify(
      '已清理 ' +
        result.removed +
        ' 条试音缓存' +
        (result.remaining ? '，部分文件被占用，请稍后重试' : ''),
    )
  }
  const list = data?.history.filter((v) =>
    (v.source + ' ' + (records?.[v.id]?.name || '')).toLowerCase().includes(filter.trim().toLowerCase()),
  )
  if (records)
    list?.sort((a, b) => (records[b.id]?.updated || '').localeCompare(records[a.id]?.updated || ''))
  return (
    <div className="treeInside">
      <div className="line treehead">
        <b>{mixing ? '翻唱工程' : '歌曲分轨'}</b>
        <div className="line">
          {mixing && (
            <button
              className="plain"
              aria-label="翻唱工程管理"
              title="导入工程或清理试音缓存"
              aria-haspopup="dialog"
              aria-expanded={!!menu}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                showMenu({ x: rect.left, y: rect.bottom })
              }}
            >
              •••
            </button>
          )}
          <Button
            icon="plus"
            aria-label="新建歌曲分离"
            onClick={() => go('extract', { extractMode: 'song', songId: '', mixTake: '' })}
          />
        </div>
        {mixing && menu && (
          <ContextMenu point={menu} close={() => showMenu(undefined)}>
            <Button icon="folder" onClick={importProject}>
              导入翻唱工程
            </Button>
            <Button onClick={clearPreviews}>清理试音缓存</Button>
          </ContextMenu>
        )}
      </div>
      <div className="searchbox">
        <input
          type="search"
          aria-label={mixing ? '搜索工程或歌曲' : '搜索歌曲'}
          placeholder={mixing ? '搜索工程或歌曲' : '搜索歌曲'}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </div>
      <nav id="history">
        {list?.map((item) =>
          mixing ? (
            <CoverProjectEntry
              key={item.id}
              song={item}
              history={voices?.history ?? []}
              selected={item.taskId === id || item.id === id}
              open={() => selectSong(item.id, true)}
            />
          ) : (
            <button
              key={item.id}
              className="songEntry"
              title={item.source}
              aria-current={item.taskId === id || item.id === id}
              onClick={() => selectSong(item.id, true)}
            >
              <Icon name="sound" />
              <span>
                <b>{item.source}</b>
                <small>
                  {when(item.id)} · {clock(item.duration)} · {item.tracks.length} 轨
                </small>
              </span>
            </button>
          ),
        )}
        {!list?.length && <p>{filter ? '没有匹配的歌曲' : '分离完成后，音轨将保存在这里。'}</p>}
      </nav>
    </div>
  )
}

function Stems({ item }: { item: Song }) {
  const [picked, setPicked] = useState<string[]>(() => item.tracks.slice(0, 1).map((t) => t.id))
  const cursor = useRef({ time: 0, play: false })
  const [jumpTo, setJump] = useState<{ time: number; play: boolean }>()
  const tracks = item.tracks.filter((t) => picked.includes(t.id))
  const names = tracks.map((t) => t.id)
  const single = tracks.length === 1 ? tracks[0] : undefined
  const base = 'songs/' + item.id + '/'
  const audio = base + (single ? single.id : 'listen/' + names.join(',')) + '/audio'
  function toggle(id: string) {
    const next = names.includes(id) ? names.filter((k) => k !== id) : [...names, id]
    if (!next.length) cursor.current.play = false
    setJump({ ...cursor.current })
    setPicked(next)
  }
  async function save(stems?: string[]) {
    const path = await choose('out')
    if (!path) return
    const result = await api<{ count: number }>(base + 'result', { path, stems })
    notify('已导出 ' + result.count + ' 条音轨到 ' + path)
  }
  return (
    <section className="panel songPanel">
      <div className="sectionhead">
        <b>{item.source}</b>
        <Button icon="folder" onClick={() => api(base + 'result', { open: true })}>
          打开目录
        </Button>
      </div>
      <small>
        音轨 {item.track + 1} · {clock(item.duration)} · BS-RoFormer {item.model} · 44.1 kHz / 24 bit ·
        立体声 WAV
      </small>
      <div className="actions songStems" role="group" aria-label="分轨试听">
        {item.tracks.map((t) => (
          <Button
            key={t.id}
            aria-pressed={names.includes(t.id)}
            onClick={() => toggle(t.id)}
          >
            {t.label}
          </Button>
        ))}
      </div>
      {tracks.length ? (
        <AudioPlayer
          path={audio}
          lanes={tracks.map((t) => ({ label: t.label, peaks: base + t.id + '/peaks' }))}
          smoothPosition
          stream={'/api/' + audio + '?key=' + encodeURIComponent(token)}
          jumpTo={jumpTo}
          onPosition={(time) => {
            cursor.current.time = time
          }}
          onPlayingChange={(play) => {
            cursor.current.play = play
          }}
        />
      ) : (
        <p>{item.tracks.length ? '选择一条或多条分轨试听。' : '分轨文件已移走，请在翻唱工程中重新关联。'}</p>
      )}
      <div className="actions songActions">
        {tracks.length > 0 && (single || tracks.length < item.tracks.length) && (
          <Button onClick={() => save(names)}>{single ? '导出' + single.label : '导出所选分轨'}</Button>
        )}
        <Button onClick={() => save()}>导出全部</Button>
        <Button onClick={() => go('cover', { songId: item.id, mixTake: '' })}>打开混音台</Button>
        {single && ['vocals', 'lead', 'dry', 'backing'].includes(single.id) && (
          <Button
            className="primary"
            icon="sound"
            onClick={() => go('library', { rvc: true, rvcSource: single.path })}
          >
            用于 RVC 换声
          </Button>
        )}
      </div>
    </section>
  )
}

type SongInput = Probe &
  Original & {
    source: string
    track: number
    title: string
    artist: string
    album: string
    date: string
    genre: string
    formatLabel?: string
    art?: string
  }

export function SongSeparation({ embedded = false }: { embedded?: boolean } = {}) {
  const { data, error, refetch } = useQuery({ ...songInfo, staleTime: 0 })
  const { data: q } = useQuery({ ...queue, enabled: false })
  const selected = workspace((s) => s.songId)
  const sidebar = workspace((s) => s.panels.extract)
  const [media, setMedia] = useState<SongInput>()
  const [loading, setLoading] = useState(false)
  const [model, setModel] = useState('')
  const [split, setSplit] = useState(false)
  const [clean, setClean] = useState(false)
  if (!data) return error ? <ErrorView error={error} /> : <p>正在检查分离环境…</p>
  const { models, missing, history } = data
  const item = history.find((v) => v.taskId === selected || v.id === selected)
  const active = q?.kind === 'song' ? q : q?.pending?.find((t) => t.kind === 'song')
  const failed = q?.recent?.find((t) => t.kind === 'song' && t.id === selected && t.state === 'error')
  const engine = models.includes(model) ? model : data.default
  const harmony = split && models.includes('harmony')
  const dry = clean && models.includes('dry')
  const credits =
    media &&
    [media.artist, media.album && '《' + media.album + '》', media.date, media.genre]
      .filter(Boolean)
      .join(' · ')
  async function loadSong(source: string, track: number) {
    setLoading(true)
    try {
      const info = await api<SongInput>('cover/source', { source, track, details: true })
      setMedia({ ...info, source, track })
    } catch (e) {
      report(e)
    } finally {
      setLoading(false)
    }
  }
  async function pick() {
    const source = await choose('source')
    if (!source) return
    selectSong('')
    await loadSong(source, 0)
  }
  async function start() {
    const { accepted } = await api<{ accepted: string[] }>('songs/separate', {
      source: media?.source,
      track: media?.track,
      model: engine,
      harmony,
      dry,
    })
    selectSong(accepted[0])
    await refreshQueue()
    notify(q?.held ? '已加入队列，请继续队列' : '歌曲已加入分离队列')
  }
  return (
    <>
      {!embedded && (
        <header>
          <div>
            <SectionTitle english="Stems">歌曲分离</SectionTitle>
            <p>{item ? '可多选分轨同步播放，拖动任一波形调整播放位置。' : '分离人声和伴奏，保留原曲时长与立体声。'}</p>
          </div>
          <div className="actions">
            {item ? (
              <Button
                icon="plus"
                onClick={() => {
                  setMedia(undefined)
                  selectSong('')
                }}
              >
                分离新歌曲
              </Button>
            ) : (
              <Button onClick={() => go('setup', { setupTab: 'cover' })}>翻唱环境</Button>
            )}
          </div>
        </header>
      )}
      {active && (
        <section className="panel songPanel" role="status">
          <div className="sectionhead">
            <b>{active.text}</b>
            <small>{active.msg}</small>
          </div>
          {active.state === 'running' && <Meter label="歌曲分离进度" value={active.percent} />}
        </section>
      )}
      {failed && <p role="alert">分离失败 · {failed.msg}</p>}
      {item ? (
        <Stems key={item.id} item={item} />
      ) : (
        <>
          {!!missing.length && (
            <section className="panel">
              <div className="sectionhead">
                <b>需配置 · {missing.join('、')}</b>
                <Button icon="refresh" onClick={() => refetch()}>
                  重新检测
                </Button>
              </div>
              <p>
                在翻唱环境中选择 RVC，关联含 tools/pymss 和 assets/pymss_weights
                的整合包目录。分离无需角色音色。
              </p>
            </section>
          )}
          <section className="panel songPanel">
            <div className="sectionhead">
              <b>歌曲来源</b>
              <small>
                {!media
                  ? '支持音频或视频'
                  : media.tracks.length > 1
                    ? media.tracks.length + ' 条音轨'
                    : clock(media.duration)}
              </small>
            </div>
            <Button
              className="source"
              icon={media?.art ? undefined : 'sound'}
              onClick={pick}
              title={media?.source}
              disabled={loading}
            >
              {media?.art && <img className="songArt" src={media.art} alt="" />}
              <span>
                <b>{media?.title || media?.name || '选择歌曲或视频'}</b>
                <small>{credits || media?.source || 'WAV、FLAC、MP3、M4A、MP4、MKV 等'}</small>
                {media?.formatLabel && <small>{media.formatLabel}</small>}
              </span>
              <em>浏览文件</em>
            </Button>
            {media && media.tracks.length > 1 && (
              <div className="line songTrack">
                <Choice
                  label="歌曲音轨"
                  value={media.track}
                  disabled={loading}
                  options={media.tracks.map((name, i) => [i, name])}
                  onChange={(v) => loadSong(media.source, v)}
                />
              </div>
            )}
            {loading ? (
              <small role="status">正在读取歌曲…</small>
            ) : (
              media && <OriginalAudio data={media} />
            )}
          </section>
          <section className="panel songPanel">
            <div className="sectionhead">
              <b>人声与伴奏</b>
              <Choice
                label="分离模型"
                value={engine}
                onChange={setModel}
                options={['368', '317']
                  .filter((k) => models.includes(k))
                  .map((k) => [k, 'BS-RoFormer ' + k + (k === '368' ? ' · 标准' : ' · 加强')])}
              />
            </div>
            <div className="songOption">
              <div>
                <Toggle
                  label="拆分主唱与和声"
                  value={harmony}
                  disabled={!models.includes('harmony')}
                  onChange={setSplit}
                />
                <small>
                  {models.includes('harmony')
                    ? '保留完整人声，另存主唱和和声。'
                    : '缺少 Karaoke 模型或配置'}
                </small>
              </div>
              <div>
                <Toggle
                  label="去混响"
                  value={dry}
                  disabled={!models.includes('dry')}
                  onChange={setClean}
                />
                <small>
                  {models.includes('dry')
                    ? '从' + (harmony ? '主唱' : '人声') + '中提取干声，另存混响。'
                    : '缺少去混响模型或配置'}
                </small>
              </div>
            </div>
            <div className="sectionhead songStart">
              <small>输出 {2 + (harmony ? 2 : 0) + (dry ? 2 : 0)} 轨 · 44.1 kHz / 24 bit WAV</small>
              <Button
                className="primary"
                icon="separate"
                disabled={loading || !media || !!missing.length}
                onClick={start}
              >
                开始分离
              </Button>
            </div>
          </section>
        </>
      )}
      {history.length > 0 && !sidebar && !embedded && (
        <div className="line">
          历史分轨
          <Choice
            label="历史分轨"
            value={item?.taskId || ''}
            onChange={selectSong}
            options={history.map((v) => [v.taskId, when(v.id) + ' · ' + v.source])}
          />
        </div>
      )}
    </>
  )
}
