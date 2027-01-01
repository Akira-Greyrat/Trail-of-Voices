import { SectionTitle } from '../components/SectionTitle'
import { useScriptPages } from './useScriptPages'
import { BookImages, ArtStrip, type Artwork, type Picture } from './BookImages'
import { Pronunciation } from './Pronunciation'
import { available as modelReady, family, voiceModel, matches } from '../services/models'
import { ContextMenu, type Point } from '../components/ContextMenu'
import { DirectoryPane } from '../components/DirectoryPane'
import * as Pop from '@radix-ui/react-popover'
import {
  ScriptRow,
  useTakeTime,
  range,
  inputOf,
  focusLine,
  tint,
  type LineAction,
  type Span,
} from './ScriptRow'
import { createPortal } from 'react-dom'
import { issue, Parameters, PerformanceBar, TagBar, useTags } from './SpeechControls'
import { ask } from '../components/Decision'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Icon, Numeric, ErrorView, Toggle } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { api, choose, endpoint, invalidate, queue, refreshQueue, speech, when } from '../services/api'
import { registerDraftSave, clean, go, notify, workspace, setPanel } from '../stores/workspace'
import type { Speech, Take } from '../services/types'
import { lazy, Suspense } from 'react'
import { resolveSpeech, line, randomSeed, type Line, type Role } from './bookScript'

type Selection = { book: string; chapter: string }
export type Catalog = {
  id: string
  title: string
  revision: number
  chapters: { id: string; title: string; count: number }[]
}[]
type Recording = Pick<Take, 'id' | 'text' | 'duration' | 'frames' | 'rate'> & { role: string } & (
    { importedFile: string } | Pick<Take, 'style' | 'voiceName' | 'seed'>
  )
type Status = { failure?: string; current: string; pending: string; reason: string; takes: Recording[] }
type Script = Artwork & {
  title: string
  revision: number
  chapter: string
  name: string
  lead: number
  defaults: Role
  roles: Record<string, Role>
  lines: Line[]
}
type View = Script & { statuses: Record<string, Status> }
const catalog = endpoint<Catalog>('books')
const select = create<{ at?: Selection | null; directory?: boolean; dock?: HTMLDivElement | null }>(
  () => ({}),
)
function toggleDirectory() {
  const shown = document.querySelector('.bookTree')?.getClientRects().length
  select.setState({ directory: !shown })
}
async function open(at: Selection | null) {
  if (!(await clean())) return
  workspace.setState({ dirty: false })
  select.setState({ at, directory: undefined })
}
export async function openConversion(at: Selection) {
  await invalidate('books')
  await open(at)
  await go('books')
}
function useSelection() {
  const { data = [], error, isPending } = useQuery(catalog)
  const at = select((s) => s.at)
  const first = data[0]
  return {
    data,
    error,
    isPending,
    at: at === undefined && first ? { book: first.id, chapter: first.chapters[0].id } : at,
  }
}
const mountDock = (dock: HTMLDivElement | null) => {
  select.setState({ dock })
}
export function BookTree() {
  return (
    <div className="treeInside bookSide">
      <div id="bookDock" ref={mountDock} />
    </div>
  )
}
type Transfer = { book: Catalog[number] } | { path: string }
type ImportResult = Selection & {
  title: string
  missing: number
  omitted: number
  voices: number
  takes: number
}
function ProjectDialog({
  transfer,
  close,
}: {
  transfer: Transfer
  close: (result?: ImportResult) => Promise<void>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [includeVoices, include] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const exporting = 'book' in transfer
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  async function run() {
    setBusy(true)
    setError('')
    try {
      if (exporting) {
        const path = await choose('out')
        if (!path) return
        const { id, revision } = transfer.book
        const result = await api<{ path: string }>('books/' + id + '/package', {
          revision,
          path,
          includeVoices,
        })
        await close()
        await ask(result.path, { title: '项目已导出', info: true, accept: '完成' })
      } else {
        const result = await api<ImportResult>('books/import', { path: transfer.path })
        await close(result)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="decision bookTransfer"
      aria-labelledby="bookTransferTitle"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <h2 id="bookTransferTitle">{exporting ? '导出有声书项目' : '导入有声书项目'}</h2>
      {exporting ? (
        <>
          <p>
            《{transfer.book.title}》共 {transfer.book.chapters.length}{' '}
            章。项目包包含封面、插图、剧本、角色配置、本书读音词典和各句的录音版本。
          </p>
          <Toggle label="包含音色资源" value={includeVoices} onChange={include} disabled={busy} />
          <p>
            {includeVoices
              ? '随包保存本书引用的音色、LoRA 和参考音频。请确认有权分享这些素材。基础模型需单独配置。'
              : '仅保存音色关联。换电脑后可能需要重新分配音色和参考音频，已有录音仍可播放。'}
          </p>
        </>
      ) : (
        <>
          <p>{transfer.path}</p>
          <p>
            将创建独立副本，保留原项目。包内音色会加入音色库，当前录音会固定到对应台词。请仅导入可信来源的项目包。
          </p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <Button disabled={busy} onClick={() => close()}>
          取消
        </Button>
        <Button className="primary" disabled={busy} onClick={run}>
          {exporting ? (busy ? '正在导出…' : '选择导出目录') : busy ? '正在导入…' : '确认导入'}
        </Button>
      </div>
    </dialog>,
    document.body,
  )
}

function Directory({ setDeleting }: { setDeleting: (value: boolean) => void }) {
  const { data, at } = useSelection()
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState<Point & { id: string }>()
  const [transfer, setTransfer] = useState<Transfer>()
  async function finishTransfer(result?: ImportResult) {
    setTransfer(undefined)
    if (!result) return
    // The newest book becomes the implicit first row on refresh. Keep the
    // original editor mounted until the normal draft check has completed.
    if (at) select.setState({ at })
    setQuery('')
    await invalidate('books', 'tts/info', 'storage/overview')
    await open({ book: result.book, chapter: result.chapter })
    const message = `已导入《${result.title}》，共 ${result.takes} 个录音版本，新增 ${result.voices} 个音色。`
    if (result.missing || result.omitted) {
      await ask(
        message + `\n缺少 ${result.missing} 个音色、${result.omitted} 段参考音频，请在重新生成前补充。`,
        {
          title: '项目已导入',
          info: true,
        },
      )
    } else notify(message)
  }
  const project = data.find((b) => b.id === menu?.id)
  async function remove(book: Catalog[number]) {
    setMenu(undefined)
    const current = at?.book === book.id
    if (current && workspace.getState().dirty) {
      notify('当前章节有未保存的修改，请先保存再删除项目')
      return
    }
    const confirmed = await ask(
      `《${book.title}》共 ${book.chapters.length} 章。删除后将从有声书和阅读书架移除。已保存的文件仍占用磁盘空间，可在「设置 → 空间管理 → 已删除的有声书项目」查看。`,
      { title: '删除有声书项目？', accept: '删除项目' },
    )
    if (!confirmed) return
    setDeleting(true)
    try {
      await api('books/' + book.id + '/delete', { revision: book.revision })
      if (current) select.setState({ at: null })
      void invalidate('storage/overview')
      notify('已删除《' + book.title + '》，项目文件已归档')
    } finally {
      await invalidate('books')
      setDeleting(false)
    }
  }
  const term = query.trim().toLowerCase()
  const matches = data
    .map((b) =>
      b.title.toLowerCase().includes(term)
        ? b
        : { ...b, chapters: b.chapters.filter((c) => c.title.toLowerCase().includes(term)) },
    )
    .filter((b) => b.chapters.length)
  return (
    <DirectoryPane kind="book">
      <div className="line treehead">
        <b>书籍目录</b>
        <Button icon="panel" aria-label="收起书籍目录" className="plain" onClick={toggleDirectory} />
        <Button icon="plus" className="plain" aria-label="新建书籍" onClick={() => open(null)} />
      </div>
      <label className="bookSearch">
        <Icon name="scan" />
        <input
          type="search"
          placeholder="搜索书名或章节"
          aria-label="搜索书名或章节"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <Button
        className="bookImport"
        icon="folder"
        onClick={async () => {
          const path = await choose('book')
          if (path) setTransfer({ path })
        }}
      >
        导入项目
      </Button>
      {transfer && <ProjectDialog transfer={transfer} close={finishTransfer} />}
      <nav aria-label="书籍目录">
        {term && !matches.length && <small>没有匹配的书籍或章节</small>}
        {data.length === 0 && <small>新建的书籍和章节会显示在这里</small>}
        {matches.map((b) => (
          <details key={b.id} open={!!term || at?.book === b.id}>
            <summary
              title={b.title}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setMenu({ id: b.id, x: e.clientX, y: e.clientY })
              }}
            >
              <Icon name="book" />
              {b.title}
            </summary>
            {b.chapters.map((c) => (
              <button
                key={c.id}
                title={c.title}
                aria-current={at?.book === b.id && at.chapter === c.id}
                onClick={() => {
                  if (at?.book !== b.id || at.chapter !== c.id) open({ book: b.id, chapter: c.id })
                }}
              >
                <span>{c.title}</span>
                <small>{c.count} 句</small>
              </button>
            ))}
          </details>
        ))}
      </nav>
      <small>{data.length} 本书 · 本地保存</small>
      {menu && project && (
        <ContextMenu point={menu} close={() => setMenu(undefined)}>
          <small style={{ overflowWrap: 'anywhere' }}>{project.title}</small>
          <Button
            icon="download"
            onClick={() => {
              setMenu(undefined)
              if (at?.book === project.id && workspace.getState().dirty)
                return notify('请先保存当前章节的修改，再导出项目')
              setTransfer({ book: project })
            }}
          >
            导出项目
          </Button>
          <Button
            icon="folder"
            onClick={async () => {
              setMenu(undefined)
              await api('books/' + project.id + '/folder', {})
            }}
          >
            打开所在文件夹
          </Button>
          <Button className="destructive" icon="trash" onClick={() => remove(project)}>
            删除项目
          </Button>
        </ContextMenu>
      )}
    </DirectoryPane>
  )
}
const ScriptImport = lazy(() => import('./ScriptImport'))
export function Books() {
  const dir = select((s) => s.directory)
  const [deleting, setDeleting] = useState(false)
  return (
    <div
      inert={deleting}
      className={'readingDesk ' + (dir === false ? 'closed' : dir ? 'opened' : 'auto')}
    >
      <Directory setDeleting={setDeleting} />
      <div className="manuscript">
        <BookContent />
      </div>
    </div>
  )
}
function BookContent() {
  const { error, isPending, at } = useSelection()
  const [title, setTitle] = useState('')
  if (error) return <ErrorView error={error} />
  if (isPending) return <p>正在读取书籍…</p>
  if (at) return <Chapter key={at.book + at.chapter} at={at} />
  return (
    <>
      <header className="line">
        <SectionTitle english="Audiobooks">有声书</SectionTitle>
        <Button icon="panel" className="plain" onClick={toggleDirectory}>
          书籍目录
        </Button>
      </header>
      <section className="box firstBook">
        <div className="bookMark">
          <Icon name="book" />
        </div>
        <h2>创建第一章</h2>
        <p>输入书名后，粘贴台词或导入 TXT 剧本。角色音色在全书通用。</p>
        <div className="actions">
          <input
            aria-label="书名"
            maxLength={80}
            value={title}
            placeholder="输入书名"
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button
            className="primary"
            icon="plus"
            disabled={!title.trim()}
            onClick={async () => {
              const next = await api<Selection>('books', { title })
              await invalidate('books')
              setTitle('')
              open(next)
            }}
          >
            创建书籍
          </Button>
        </div>
      </section>
    </>
  )
}
function Chapter({ at }: { at: Selection }) {
  const path = 'books/' + at.book + '/' + at.chapter
  const { data, error } = useQuery({ ...endpoint<View>(path), staleTime: 0 })
  const env = useQuery(speech)
  const revision = useQuery({ ...queue, enabled: false, select: (q) => q.revision }).data
  useEffect(() => {
    void invalidate(path)
  }, [revision, path])
  if (!data || !env.data)
    return error || env.error ? <ErrorView error={error || env.error!} /> : <p>正在读取剧本…</p>
  return <Editor at={at} path={path} saved={data} env={env.data} />
}

type Player = {
  take?: string
  toggle?: boolean
  path: string
  label: string
  id: number
  cues?: [number, number][]
}
function BookAudio({
  source,
  lines,
  onToggleHandled,
  onPlayingChange,
  onLocate,
}: {
  source: Player
  lines: Line[]
  onToggleHandled: () => void
  onPlayingChange: (playing: boolean) => void
  onLocate: (i: number) => void
}) {
  const [index, setIndex] = useState(-1)
  const cues = source.cues
  function position(time: number) {
    if (!cues) {
      useTakeTime.setState({ seconds: Math.floor(time * 10) / 10 })
      return
    }
    let lo = 0,
      hi = cues.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (cues[mid][0] <= time) lo = mid + 1
      else hi = mid
    }
    setIndex(lo - 1)
  }
  return (
    <>
      <AudioPlayer
        path={source.path}
        auto={!!source.cues}
        toggleRequested={source.toggle}
        onToggleHandled={onToggleHandled}
        onPlayingChange={onPlayingChange}
        onPosition={position}
      />
      {cues && lines[index] && (
        <button className="plain currentCue" title="定位台词" onClick={() => onLocate(index)}>
          <b>
            第 {index + 1} 句 · {lines[index].role}
          </b>
          <span>{lines[index].text}</span>
          <Icon name="next" />
        </button>
      )}
    </>
  )
}
const labels: Record<keyof Role, string> = {
  voice: '音色',
  model: '基础模型',
  references: '参考音频',
  describe: '来源模式',
  voiceCaption: '声音描述',
  style: '表演提示',
  steps: '采样步数',
  seed: '种子',
  scale: '时长倍率',
  seconds: '指定秒数',
  cfgVoice: '声音描述引导',
  cfgSpeaker: '说话人引导',
  cfgTag: '标记引导',
  cfgStyle: '风格引导',
  cfgText: '文本引导',
}
function Editor({ at, path, saved, env }: { at: Selection; path: string; saved: View; env: Speech }) {
  const [draft, setDraft] = useState<Script>()
  const [busy, setBusy] = useState(false)
  const importDraft = useRef('')
  const [importing, setImporting] = useState(saved.lines.length === 0)
  const [adding, add] = useState(false)
  const [artAt, manageArt] = useState<string>()
  const [chapterTitle, setChapterTitle] = useState('')
  const [newName, setNewName] = useState<string | null>(null)
  const [active, setActive] = useState('')
  const [roleTarget, setRoleTarget] = useState('')
  const [menu, setMenu] = useState<Point & { name: string }>()
  const [picked, setPicked] = useState(new Set<string>())
  const anchor = useRef('')
  const [assign, setAssign] = useState('')
  const [castOpen, showCast] = useState(false)
  const [role, setRole] = useState('')
  const [excerpt, setExcerpt] = useState('')
  const [spacing, setSpacing] = useState<{ id: string; pos?: number; value: number; batch?: boolean }>()
  const { dock } = select()
  const tags = useTags(env)
  const tones = useMemo(
    () => new Set(tags.filter((t) => !t.scope && t.category === 'tone').map((t) => t.en)),
    [tags],
  )
  const visible = workspace((s) => s.panels.books)
  const result = useQuery({
    ...queue,
    enabled: false,
    select: (q) => q.recent?.find((t) => t.id === excerpt),
  }).data
  useEffect(() => {
    if (!result || !excerpt) return
    setExcerpt('')
    if (result.excerptId) hear('excerpt/' + result.excerptId, '选区试听 · ' + result.text)
    else notify(result.msg || '选区试听已取消')
  }, [result, excerpt])
  const [player, play] = useState<Player>()
  const [playing, setPlaying] = useState(false)
  const clearToggle = useCallback(() => play((p) => (p?.toggle ? { ...p, toggle: false } : p)), [])
  const playingTake = playing ? player?.take : undefined
  useLayoutEffect(() => {
    if (player) document.querySelector('.bookPlayer')?.scrollIntoView({ block: 'nearest' })
  }, [player?.id])
  const [cursor, setCursor] = useState(0)
  const [filter, setFilter] = useState(false)
  const [speaker, setSpeaker] = useState('')
  const [query, setQuery] = useState('')
  const versions = useRef<HTMLDetailsElement>(null)
  const [multi, setMulti] = useState(false)
  const [editingText, setEditingText] = useState('')
  const term = query.trim().normalize('NFKC').toLowerCase()
  const filtered = !!(filter || speaker || term)
  const doc = draft || saved
  const { lines, roles } = doc
  const byAnchor = useMemo(() => {
    const map = new Map<string, Picture[]>()
    for (const pic of doc.pictures || []) {
      if (!map.has(pic.after)) map.set(pic.after, [])
      map.get(pic.after)!.push(pic)
    }
    return map
  }, [doc.pictures])
  const roleNames = Object.keys(roles)
  const currentRole = roleNames.includes(role) ? role : roleNames[0] || '旁白'

  function resolved(script: Script, x: Line) {
    const r = resolveSpeech(
      env,
      x.role === '旁白' ? { voice: 'base' } : undefined,
      script.defaults,
      script.roles[x.role],
      x.params,
    )
    if (r.seed === -1) r.seed = x.seed
    if (r.seconds) r.scale = 1
    if (r.describe) Object.assign(r, { voice: '', references: [], cfgSpeaker: 5 })
    else Object.assign(r, { voiceCaption: '', cfgVoice: 3 })
    return r
  }
  function problem(x: Line) {
    if (!x.text.trim()) return '缺台词'
    const r = resolved(doc, x)
    if (r.describe && !r.voiceCaption.trim()) return '请填写声音描述'
    if (!r.describe && !r.voice && !r.references.length) return '未分配音色'
    const voice = env.voices.find((v) => v.id === r.voice)
    if (voice?.kind === 'lora' && !matches(voice.base, r.model)) return '模型不匹配'
    if (!modelReady(env, r.model)) return '模型未配置'
    return family(r.model) === 'v5' ? issue(x.text, tags) : ''
  }
  const base = 'books/' + at.book + '/'
  const byId = new Map(saved.lines.map((x) => [x.id, x]))
  function status(x: Line): Status {
    const prev = byId.get(x.id)
    const old = saved.statuses[x.id]
    const hit = (x.pin && old?.takes.find((t) => t.id === x.pin)) || null
    if (hit && hit.text === x.text.trim() && hit.role === x.role)
      return { current: hit.id, takes: old.takes, pending: '', reason: '' }
    if (
      prev &&
      prev.text === x.text &&
      prev.role === x.role &&
      prev.pin === x.pin &&
      ((prev === x && doc.defaults === saved.defaults && roles[x.role] === saved.roles[x.role]) ||
        JSON.stringify(resolved(doc, x)) === JSON.stringify(resolved(saved, prev)))
    )
      return old
    return {
      current: '',
      pending: '',
      takes: old?.takes || [],
      reason: problem(x),
    }
  }
  const states = lines.map(status)
  const done = states.filter((x) => x.current).length
  const unbound = Array.from(
    new Set(lines.filter((_, i) => states[i].reason === '未分配音色').map((x) => x.role)),
  )
  const waiting = states.filter((s) => s.pending).length
  const canGenerate = env.ready || !!Object.keys(env.linkedModels || {}).length

  useLayoutEffect(() => {
    if (!draft) return
    return registerDraftSave(async () => {
      if (busy) throw Error('正在保存，请稍后再试')
      await action('save')
    })
  })
  const ready = done > 0 && done === lines.length
  const indices = lines
    .map((_, i) => i)
    .filter((i) => {
      const x = lines[i]
      if ((filter && states[i].current) || (speaker && x.role !== speaker)) return false
      if (!term || x.id === editingText) return true
      const text = x.text.normalize('NFKC').toLowerCase()
      return text.includes(term) || text.replace(/<\/?[\w-]+>|\[[^\]]+\]/g, '').includes(term)
    })
  const available = indices.some((i) => !states[i].pending && !states[i].current && !states[i].reason)
  const { viewport, shown, currentPage, pages, startOf } = useScriptPages(
    lines,
    indices,
    byAnchor,
    cursor,
  )
  function turnPage(page: number) {
    const i = startOf(page)
    setCursor(i)
    setActive(lines[i].id)
    viewport.current?.scrollTo(0, 0)
  }
  const index = shown.find((i) => lines[i].id === active) ?? shown[0]
  const selected = lines[index]
  const batch = indices.filter((i) => picked.has(lines[i].id))
  const count = batch.length
  const todo = batch.filter((i) => !states[i].pending && !states[i].current && !states[i].reason)
  useEffect(() => {
    if (picked.size !== count) setPicked(new Set(batch.map((i) => lines[i].id)))
  }, [count, picked])
  function clearPicked() {
    anchor.current = ''
    setPicked(new Set())
  }
  function resetResults() {
    clearPicked()
    setCursor(0)
    setSpacing(undefined)
    setEditingText('')
  }
  function resetFilters() {
    resetResults()
    setQuery('')
    setSpeaker('')
    setFilter(false)
  }
  function exitMulti() {
    clearPicked()
    setMulti(false)
    setSpacing(undefined)
  }
  function pickAll(rows: number[]) {
    setMulti(true)
    anchor.current = ''
    setPicked(new Set(rows.map((i) => lines[i].id)))
  }
  function togglePicked(i: number, range: boolean) {
    const key = lines[i].id
    const from = range ? indices.findIndex((n) => lines[n].id === anchor.current) : -1
    const to = indices.indexOf(i)
    const rows = from < 0 ? [i] : indices.slice(Math.min(from, to), Math.max(from, to) + 1)
    const next = new Set(picked)
    for (const n of rows) {
      if (picked.has(key)) next.delete(lines[n].id)
      else next.add(lines[n].id)
    }
    anchor.current = key
    setPicked(next)
  }
  function changePicked(map: (x: Line) => Line) {
    const next = lines.slice()
    for (const i of batch) next[i] = map(lines[i])
    change({ lines: next })
  }
  async function removePicked() {
    if (
      !(await ask('将从本章移除选中的台词及其间隔，保存后无法撤销。', {
        title: '移除选中的 ' + count + ' 句？',
        accept: '确认移除',
      }))
    )
      return
    const next = lines.filter((x) => !picked.has(x.id))
    exitMulti()
    if (!next.length) resetFilters()
    change({ lines: next })
    if (!next.length) setImporting(true)
  }
  const editingRole = visible ? roleTarget : ''
  const targetName = editingRole || selected?.role
  function selectLine(id: string) {
    setRoleTarget('')
    setActive(id)
    const i = lines.findIndex((x) => x.id === id)
    if (i >= 0) setCursor(i)
  }
  function openDefaults(name: string) {
    setMenu(undefined)
    showCast(false)
    setRoleTarget(name)
    return setPanel('books', true)
  }
  function roleMenu(e: React.MouseEvent, name: string) {
    e.preventDefault()
    setMenu({ name, x: e.clientX, y: e.clientY })
  }
  useEffect(() => {
    if (!visible) setRoleTarget('')
  }, [visible])
  useLayoutEffect(() => {
    if (dock) dock.scrollTop = 0
  }, [dock, selected?.id, editingRole])
  const layer = editingRole ? roles[editingRole] : selected?.params
  const p = resolveSpeech(
    env,
    targetName === '旁白' ? { voice: 'base' } : undefined,
    doc.defaults,
    editingRole ? undefined : roles[targetName],
    layer,
  )
  function change(patch: Partial<Script>) {
    setExcerpt('')
    play(undefined)
    if (patch.lines && doc.pictures?.length && !patch.pictures) {
      const ids = new Set(patch.lines.map((x) => x.id))
      if (doc.pictures.some((p) => p.after && !ids.has(p.after))) {
        const previous = new Map<string, string>()
        let last = ''
        for (const x of lines) {
          if (ids.has(x.id)) last = x.id
          previous.set(x.id, last)
        }
        patch.pictures = doc.pictures.map((p) => ({ ...p, after: previous.get(p.after) || '' }))
      }
    }
    setDraft({ ...doc, ...patch })
    workspace.setState({ dirty: true })
  }
  function writeLayer(next: Role) {
    if (editingRole) change({ roles: { ...roles, [editingRole]: next } })
    else replace(index, { params: next })
  }
  function bind(name: string, voice: string) {
    const prev = roles[name] || {}
    const r: Role = { ...prev, voice }
    if (prev.references || doc.defaults.references) r.references = []
    if (prev.describe || doc.defaults.describe) r.describe = false
    const item = env.voices.find((v) => v.id === voice)
    if (item?.kind === 'lora') r.model = voiceModel(env, item, r.model || env.model)
    change({ roles: { ...roles, [name]: r } })
  }
  function update(patch: Role) {
    writeLayer({ ...layer, ...patch })
  }
  function chooseVoice(voice: string) {
    if (editingRole) return bind(editingRole, voice)
    const item = env.voices.find((x) => x.id === voice)
    const model = voiceModel(env, item, p.model)
    const profile = voice && voice !== 'base' ? env.profiles[family(model)]?.[voice] : undefined
    const patch: Role = { voice }
    if (p.references.length || profile?.references?.length) patch.references = profile?.references || []
    if (profile) {
      if (profile.style) patch.style = profile.style
      if (profile.steps !== undefined) patch.steps = profile.steps
      if (profile.scale !== undefined) patch.scale = profile.scale
    }
    if (item?.kind === 'lora') Object.assign(patch, { model, describe: false })
    update(patch)
  }
  function withRole(x: Line, role: string): Line {
    const params = { ...x.params }
    for (const key of ['voice', 'references', 'describe', 'voiceCaption'] as const) delete params[key]
    return { ...x, role, params, pin: '' }
  }
  function replace(i: number, patch: Partial<Line>) {
    const next = lines.slice()
    const current = lines[i]
    const baseLine = patch.role && patch.role !== current.role ? withRole(current, patch.role) : current
    next[i] = { ...baseLine, pin: '', ...patch }
    change({ lines: next })
  }
  function addLines(newRows: Line[], lead?: number) {
    if (lines.length + newRows.length > 3000) throw Error('每章最多 3000 句，请拆分章节')
    const next = { ...roles }
    for (const row of newRows) if (!Object.hasOwn(next, row.role)) next[row.role] = {}
    const old = lines.slice()
    if (old.length && lead !== undefined) old[old.length - 1] = { ...old[old.length - 1], gap: lead }
    change({ roles: next, lines: old.concat(newRows), lead: lines.length ? doc.lead : (lead ?? 0) })
    resetFilters()
    setMulti(false)
    selectLine(newRows[0].id)
    focusLine(newRows[0], newRows[0].text.length)
    setCursor(lines.length)
    setImporting(false)
  }
  async function action(kind: string, updated?: Script, target?: string | string[], artwork?: Artwork) {
    if (busy) return
    setBusy(true)
    try {
      const recording = kind === 'import' ? await choose('recording') : ''
      if (kind === 'import' && !recording) return
      let revision = doc.revision
      const changes = updated || draft
      if (changes) {
        const { title, name, chapter, lead, lines, roles, defaults } = changes
        const result = await api<{ revision: number }>(base + 'save', {
          revision,
          artwork:
            artwork ??
            (changes.pictures !== saved.pictures
              ? { cover: changes.cover, pictures: changes.pictures }
              : undefined),
          title,
          name,
          chapter,
          lead,
          lines,
          defaults,
          roles,
        })
        revision = result.revision
        await invalidate('books', path)
        setDraft(undefined)
        workspace.setState({ dirty: false })
      }
      const req = { revision, chapter: at.chapter }
      if (kind === 'import') {
        await api(base + kind, { ...req, line: target, path: recording })
        await invalidate('books', path)
        if (versions.current && versions.current.dataset.line === target) versions.current.open = true
        notify('已导入并选用本句录音')
      } else if (kind === 'append') {
        const next = await api<Selection>(base + kind, { ...req, name: chapterTitle })
        await invalidate('books')
        open(next)
      } else if (kind === 'render') {
        const r = await api<{ count: number; blocked: number; remaining: number }>(base + kind, {
          ...req,
          ...(Array.isArray(target) ? { lines: target } : { line: target }),
        })
        notify(
          '新增 ' +
            r.count +
            ' 个任务' +
            (r.blocked ? ' · 跳过 ' + r.blocked + ' 句，请检查音色和台词' : '') +
            (r.remaining ? ' · 队列已满，稍后再补 ' + r.remaining + ' 句' : ''),
        )
        await Promise.all([refreshQueue(), invalidate(path)])
      } else if (kind === 'preview' || kind === 'export') {
        const r = await api<{ path: string; folder: string; cues: [number, number][] }>(base + kind, {
          ...req,
          open: kind === 'export',
        })
        if (kind === 'preview')
          play({ path: r.path, cues: r.cues, label: doc.name + ' · 整章试听', id: Date.now() })
        else notify('已导出 WAV 和 SRT · ' + r.folder)
      } else notify('已保存')
    } finally {
      setBusy(false)
    }
  }
  function hear(id: string, label: string) {
    setExcerpt('')
    if (player?.take === id) {
      play({ ...player, toggle: true })
      return
    }
    setPlaying(false)
    play({ take: id, toggle: true, path: 'books/audio/' + at.book + '/' + id, label, id: Date.now() })
  }
  function render(i: number) {
    const next = lines.slice()
    if (states[i].current)
      next[i] = { ...next[i], seed: randomSeed(), params: { ...next[i].params, seed: -1 }, pin: '' }
    return action('render', { ...doc, lines: next }, next[i].id)
  }

  const starts: (number | null)[] = []
  let time: number | null = doc.lead
  lines.forEach((x, i) => {
    starts.push(time)
    const t = states[i].takes.find((t) => t.id === states[i].current)
    if (!t || time == null) time = null
    else if (t.frames && t.rate) {
      const rate = t.rate
      time = (Math.round(time * rate) + t.frames + Math.round(x.gap * rate)) / rate
    } else time += t.duration + x.gap
  })
  function setRows(rows: Line[], at: number, pos = 0, splitId?: string) {
    if (rows.length > 3000) throw Error('每章最多 3000 句')
    resetFilters()
    setMulti(false)
    if (splitId && doc.pictures?.some((p) => p.after === splitId)) {
      change({
        lines: rows,
        pictures: doc.pictures.map((p) => (p.after === splitId ? { ...p, after: rows[at].id } : p)),
      })
    } else change({ lines: rows })
    if (rows[at]) {
      selectLine(rows[at].id)
      setCursor(at)
      focusLine(rows[at], pos)
    }
  }
  function paste(i: number, text: string) {
    const x = lines[i],
      { start, end } = range(x)
    const items = (x.text.slice(0, start) + text + x.text.slice(end))
      .split(/\r?\n/)
      .filter((t) => t.trim())
    if (!items.length) return
    if (items.some((t) => t.length > 500) || items.length + lines.length - 1 > 3000)
      return notify('请检查单句 500 字和每章 3000 句的限制')
    const rows = lines.slice()
    rows.splice(
      i,
      1,
      ...items.map((t, n) => ({
        ...x,
        ...(n ? line(x.role) : {}),
        params: x.params,
        text: t,
        pin: '',
        gap: n === items.length - 1 ? x.gap : 0.4,
      })),
    )
    setRows(rows, i + items.length - 1, items[items.length - 1].length, x.id)
  }
  async function split(i: number, pos: number, seconds: number) {
    const x = lines[i],
      left = x.text.slice(0, pos).trim(),
      right = x.text.slice(pos).trim()
    if (!left || !right) return notify('请把光标放在台词中间')
    if (
      issue(left, tags) ||
      issue(right, tags) ||
      left.lastIndexOf('[') > left.lastIndexOf(']') ||
      left.lastIndexOf('<') > left.lastIndexOf('>')
    )
      return notify('请在完整的语气或声音标记之外拆分')
    if (
      (states[i].current || states[i].pending) &&
      !(await ask('拆分后需要重新生成两句，原录音保留在前半句的版本中。', {
        title: '拆分第 ' + (i + 1) + ' 句？',
        accept: '拆分',
      }))
    )
      return
    const rows = lines.slice()
    rows.splice(
      i,
      1,
      { ...x, text: left, gap: seconds, pin: '' },
      { ...line(x.role, right, x.gap), params: { ...x.params } },
    )
    setRows(rows, i + 1, 0, x.id)
  }
  async function operate(i: number, k: LineAction, span: Span) {
    const x = lines[i]
    selectLine(x.id)
    if (k === 'details') return setPanel('books', true)
    if (k === 'render') return render(i)
    if (k === 'newRole') {
      requestAnimationFrame(() =>
        document.querySelector('.castEdit')?.scrollIntoView({ block: 'nearest' }),
      )
      showCast(true)
      setNewName('')
      setAssign(x.id)
      return
    }
    if (k === 'gap' || k === 'insert') {
      const pos = k === 'insert' ? span.start : x.text.length
      if (pos === 0 && x.text.length) {
        const prev = lines[i - 1]
        setSpacing({ id: prev?.id || '', value: prev ? prev.gap : doc.lead })
      } else if (pos > 0 && pos < x.text.length) setSpacing({ id: x.id, pos, value: 0.4 })
      else setSpacing({ id: x.id, value: x.gap })
      return
    }
    if (k === 'excerpt') {
      const text = x.text.slice(span.start, span.end).trim()
      if (!text || excerpt) return notify(excerpt ? '上一段试听仍在队列中' : '请先选中文字')
      const j = await api<{ id: string }>(base + 'excerpt', {
        chapter: doc.chapter,
        revision: doc.revision,
        text,
        role: x.role,
        params: resolved(doc, x),
      })
      setExcerpt(j.id)
      notify('正在合成选区')
      await refreshQueue()
      return
    }
    if (k === 'split') return split(i, span.start, 0.4)
    const rows = lines.slice()
    if (k === 'add') {
      const next = line(x.role)
      const dest = x.text && span.start === 0 ? i : i + 1
      rows.splice(dest, 0, next)
      setRows(rows, dest)
    } else if (k === 'merge') {
      const b = lines[i + 1]
      if (!b) return
      const text = x.text + b.text
      if (text.length > 500) return notify('合并后超过 500 字')
      if (
        !(await ask(
          '沿用本句的角色和参数，去掉中间间隔，保留下一句末尾间隔。合并后需重新生成，下一句的版本将不再显示。',
          { title: '合并第 ' + (i + 1) + '、' + (i + 2) + ' 句？', accept: '合并' },
        ))
      )
        return
      rows.splice(i, 2, { ...x, text, pin: '', gap: b.gap })
      setRows(rows, i, x.text.length)
    } else if (k === 'remove') {
      if (!(await ask(x.text || '空台词', { title: '移除第 ' + (i + 1) + ' 句？', accept: '移除本句' })))
        return
      rows.splice(i, 1)
      setRows(rows, Math.max(0, Math.min(i, rows.length - 1)))
    } else {
      const dest = i + (k === 'up' ? -1 : 1)
      rows.splice(i, 1)
      rows.splice(dest, 0, x)
      setRows(rows, dest, span.start)
    }
  }
  const gapIndex = lines.findIndex((x) => x.id === spacing?.id)
  const selectedSpeech = selected && resolved(doc, selected)
  const toolbar = (
    <div className="scriptTools">
      {multi && (
        <span className="pickCount" role="status">
          已选 {count} 句
        </span>
      )}
      {multi && (
        <>
          {pages > 1 && (
            <Button className="plain" onClick={() => pickAll(shown)}>
              仅选本页
            </Button>
          )}
          <Choice
            label="批量换角色"
            disabled={!count}
            value=""
            options={[['', '换角色'], ...roleNames.map((n) => [n, n] as [string, string])]}
            onChange={(name) => {
              if (name) changePicked((x) => (x.role === name ? x : withRole(x, name)))
            }}
          />
        </>
      )}
      {!multi &&
        selectedSpeech &&
        (family(selectedSpeech.model) === 'v5' ? (
          <TagBar
            tags={tags}
            text={selected.text}
            tool={() => inputOf(selected)}
            setText={(text) => replace(index, { text })}
          />
        ) : (
          <PerformanceBar
            key={selected.id}
            style={selectedSpeech.style}
            onChange={(style) => {
              selectLine(selected.id)
              replace(index, { params: { ...selected.params, style } })
            }}
          />
        ))}
      {!multi && selected && (
        <Button
          className="gapButton"
          icon="image"
          title="在选中台词后添加图片"
          onClick={() => manageArt(selected.id)}
        >
          插图
        </Button>
      )}
      <Pop.Root
        open={!!spacing}
        onOpenChange={(b) => {
          if (!b) setSpacing(undefined)
        }}
      >
        <Pop.Anchor asChild>
          <Button
            className="gapButton"
            title={multi ? '批量设置句后间隔' : '在光标处插入精确静音'}
            disabled={multi ? !count : !selected}
            onClick={() =>
              multi
                ? setSpacing({ batch: true, id: '', value: lines[batch[0]].gap })
                : operate(index, 'insert', range(selected))
            }
          >
            {!multi && <Icon name="plus" />}
            {multi ? '句后间隔' : '间隔'}
          </Button>
        </Pop.Anchor>
        <Pop.Portal>
          <Pop.Content className="gapEditor" align="start" collisionPadding={10} sideOffset={6}>
            {spacing && (
              <>
                <Numeric
                  label={
                    spacing.batch
                      ? '已选 ' + count + ' 句的句后间隔（秒）'
                      : spacing.pos != null
                        ? '句中间隔（秒）'
                        : gapIndex < 0
                          ? '章首间隔（秒）'
                          : '第 ' + (gapIndex + 1) + ' 句后间隔（秒）'
                  }
                  min={0}
                  max={60}
                  value={spacing.value}
                  onChange={(value) => setSpacing({ ...spacing, value })}
                />
                <small>
                  {spacing.pos != null
                    ? '此处将拆成两句，分别生成后插入精确静音。'
                    : '仅改变拼接静音，0 表示无间隔。'}
                </small>
                <div className="actions">
                  {[0, 0.4, 0.8, 1.2].map((n) => (
                    <Button key={n} onClick={() => setSpacing({ ...spacing, value: n })}>
                      {n}s
                    </Button>
                  ))}
                </div>
                <Button
                  className="primary"
                  disabled={!(spacing.value >= 0 && spacing.value <= 60)}
                  onClick={async () => {
                    setSpacing(undefined)
                    if (spacing.batch) changePicked((x) => ({ ...x, gap: spacing.value }))
                    else if (spacing.pos != null) await split(gapIndex, spacing.pos, spacing.value)
                    else if (gapIndex < 0) change({ lead: spacing.value })
                    else replace(gapIndex, { gap: spacing.value, pin: lines[gapIndex].pin })
                  }}
                >
                  {spacing.pos != null ? '拆句并插入' : '应用间隔'}
                </Button>
              </>
            )}
          </Pop.Content>
        </Pop.Portal>
      </Pop.Root>
      {multi ? (
        <>
          <Button
            className="plain"
            icon="trash"
            aria-label="移除选中"
            title="移除选中"
            disabled={!count}
            onClick={removePicked}
          />

          <Button
            className="primary detailsButton"
            icon="speak"
            disabled={!canGenerate || !todo.length}
            title="只生成选中且未完成的台词，跳过排队中和配置不完整的句子"
            onClick={() =>
              action(
                'render',
                undefined,
                batch.map((i) => lines[i].id),
              )
            }
          >
            生成选中{todo.length !== count ? ' · ' + todo.length + ' 句' : ''}
          </Button>
        </>
      ) : (
        <>
          <Button className="plain leadButton" onClick={() => setSpacing({ id: '', value: doc.lead })}>
            章首 {doc.lead}s
          </Button>
          {selected && (
            <Button
              aria-label="单句设置"
              title="单句参数和录音版本"
              className="plain detailsButton"
              aria-pressed={visible && !editingRole}
              icon="settings"
              onClick={() => {
                setRoleTarget('')
                return setPanel('books', !!editingRole || !visible)
              }}
            >
              单句
            </Button>
          )}
          {selected && (
            <Button
              className="plain"
              disabled={!!states[index].pending || !canGenerate || !!problem(selected)}
              icon="speak"
              onClick={() => render(index)}
            >
              {states[index].current ? '重新录制' : '生成本句'}
            </Button>
          )}
        </>
      )}
      <Button
        className="plain multiToggle"
        aria-pressed={multi}
        onClick={() => {
          if (multi) exitMulti()
          else {
            setSpacing(undefined)
            setMulti(true)
          }
        }}
      >
        {multi ? '退出多选' : '多选'}
      </Button>
      {multi && (
        <label
          className="pickAll"
          title={filtered ? '全选所有筛选结果（含其他页）' : '全选本章台词（含其他页）'}
        >
          全选
          <input
            type="checkbox"
            className="pickSentence"
            aria-label={filtered ? '全选筛选结果' : '全选本章'}
            disabled={!indices.length}
            checked={count > 0 && count === indices.length}
            ref={(el) => {
              if (el) el.indeterminate = count > 0 && count < indices.length
            }}
            onChange={(e) => (e.target.checked ? pickAll(indices) : clearPicked())}
          />
        </label>
      )}
    </div>
  )

  const cast = (
    <div className="castStrip">
      <Button
        className="plain"
        icon="mic"
        aria-expanded={castOpen}
        onClick={() => {
          showCast(!castOpen)
          setNewName(null)
          setAssign('')
          if (unbound.length) setRole(unbound[0])
        }}
      >
        角色配音
      </Button>
      <div className="castNames">
        {roleNames.map((name, n) => (
          <button
            className="speakerChip"
            key={name}
            title={name + ' · 右键设置默认生成参数'}
            onContextMenu={(e) => roleMenu(e, name)}
            style={tint(n)}
            aria-pressed={editingRole === name || (castOpen && currentRole === name)}
            onClick={() => {
              setRole(name)
              showCast(true)
              setNewName(null)
              setAssign('')
            }}
          >
            <i />
            {name}
          </button>
        ))}
      </div>
      {!!unbound.length && <small>{unbound.length} 未分配</small>}
      <Button
        className="plain"
        icon="plus"
        aria-label="添加角色"
        onClick={() => {
          setNewName('')
          setAssign('')
          showCast(true)
        }}
      />
      {castOpen && (
        <div className="castEdit">
          {newName != null ? (
            <>
              <input
                autoFocus
                aria-label="新增角色名"
                maxLength={40}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="输入角色名"
              />
              <Button
                disabled={!newName.trim()}
                onClick={() => {
                  const name = newName.trim()
                  if (
                    /\s/.test(name) ||
                    Object.hasOwn(roles, name) ||
                    name in Object.prototype ||
                    roleNames.length >= 200
                  )
                    throw Error('请使用未重复且不含空格的角色名，每本书最多 200 个角色')
                  change({
                    roles: { ...roles, [name]: {} },
                    lines: assign ? lines.map((x) => (x.id === assign ? withRole(x, name) : x)) : lines,
                  })
                  setNewName(null)
                  setRole(name)
                  setAssign('')
                }}
              >
                确认添加
              </Button>
            </>
          ) : (
            <>
              <b>{currentRole}</b>
              <Choice
                label="角色音色"
                value={
                  roles[currentRole]?.voice ??
                  doc.defaults.voice ??
                  (currentRole === '旁白' ? 'base' : '')
                }
                options={[
                  ['', '未分配音色'],
                  ['base', '基础音色'],
                  ...env.voices.map(
                    (v) =>
                      [v.id, v.name + ' · ' + (v.kind === 'audio' ? '参考音频' : 'LoRA')] as [
                        string,
                        string,
                      ],
                  ),
                ]}
                onChange={(id) => bind(currentRole, id)}
              />
              <Button
                icon="settings"
                className="plain"
                title="默认生成参数"
                aria-label="默认生成参数"
                onClick={() => openDefaults(currentRole)}
              />
              <Button icon="library" className="plain" onClick={() => go('library')}>
                音色库
              </Button>
            </>
          )}
          <Button
            className="plain"
            icon="close"
            aria-label="关闭角色管理"
            onClick={() => showCast(false)}
          />
        </div>
      )}
    </div>
  )
  const side =
    dock &&
    createPortal(
      <div inert={busy} className="bookParams">
        <div className="lineTarget">
          <b>
            {editingRole
              ? editingRole + ' · 默认生成参数'
              : selected
                ? '第 ' + (index + 1) + ' 句 · ' + selected.role
                : '单句设置'}
          </b>
          <Button
            icon="close"
            className="plain"
            aria-label={editingRole ? '收起角色设置' : '收起单句设置'}
            onClick={() => setPanel('books', false)}
          />
        </div>
        {!editingRole && !selected ? (
          <small>选择一句台词以查看参数和录音。</small>
        ) : (
          <>
            {editingRole && (
              <small>
                适用于本书中该角色的所有章节。单句自定项和已固定的录音会保留。修改后点「保存修改」。
              </small>
            )}
            {!editingRole && (states[index].reason || states[index].failure || selected.pin) && (
              <p className="sideHint">
                {states[index].reason ||
                  states[index].failure ||
                  '已固定此版。取消固定或修改单句参数后，保存时将按当前参数匹配录音，旧版会保留。'}
              </p>
            )}
            {layer && Object.keys(layer).length > 0 && (
              <div className="customFields">
                {(Object.keys(layer) as (keyof Role)[]).map((key) => (
                  <Button
                    key={key}
                    className="plain"
                    title={'重置' + labels[key]}
                    aria-label={'重置' + labels[key]}
                    onClick={() => {
                      const next = { ...layer }
                      delete next[key]
                      writeLayer(next)
                    }}
                  >
                    {labels[key]}
                    <Icon name="close" />
                  </Button>
                ))}
                <Button
                  className="plain resetLine"
                  title={
                    editingRole
                      ? '重置该角色的音色和所有自定参数'
                      : '清除单句参数和固定版本，使用角色默认参数'
                  }
                  onClick={() => writeLayer({})}
                >
                  全部重置
                </Button>
              </div>
            )}
            {!editingRole && (
              <section className="recordings">
                <details
                  key={'versions' + selected.id}
                  className="lineVersions"
                  ref={versions}
                  data-line={selected.id}
                >
                  <summary>录音版本 · {states[index].takes.length}</summary>
                  {!states[index].takes.length && <small>暂无录音，可直接导入本句的配音。</small>}
                  {selected.pin && (
                    <Button
                      title="保留单句设置和历史录音，若无匹配版本则需重新生成"
                      onClick={() => replace(index, { pin: '' })}
                    >
                      取消固定
                    </Button>
                  )}
                  {states[index].takes.map((t, offset, history) => {
                    const number = history.length - offset
                    const current = states[index].current === t.id
                    const mismatch = t.text !== selected.text.trim() || t.role !== selected.role
                    const label = '版本 #' + number
                    return (
                      <div key={t.id} className="takeVersion" data-current={current}>
                        <span className="versionNumber">#{number}</span>
                        <Button
                          icon={playingTake === t.id ? 'pause' : 'play'}
                          className="plain"
                          title={(playingTake === t.id ? '暂停' : '试听') + label}
                          aria-label={(playingTake === t.id ? '暂停' : '试听') + label}
                          onClick={() =>
                            hear(t.id, '第 ' + (index + 1) + ' 句 · ' + label + ' · ' + when(t.id))
                          }
                        />
                        <small
                          title={
                            'importedFile' in t
                              ? t.importedFile + ' · ' + t.text
                              : t.text + ' · ' + t.style
                          }
                        >
                          {when(t.id)} · {t.duration} 秒
                          <span>
                            {'importedFile' in t
                              ? '导入 · ' + t.importedFile
                              : t.voiceName + ' · 种子 ' + t.seed}
                          </span>
                        </small>
                        <Button
                          className="plain"
                          icon="folder"
                          title="打开所在文件夹"
                          aria-label={'打开所在文件夹 · ' + label}
                          onClick={() => api('books/audio/' + at.book + '/' + t.id + '/folder', {})}
                        />
                        <Button
                          className="plain versionChoice"
                          aria-label={(current ? '当前版本' : '选用版本') + ' #' + number}
                          aria-pressed={current}
                          title={
                            mismatch
                              ? '台词或角色已变更，仅可试听'
                              : current
                                ? t.id === selected.pin
                                  ? '当前版本已固定'
                                  : '当前版本，点击固定'
                                : '选用并固定' + label
                          }
                          disabled={mismatch || t.id === selected.pin}
                          onClick={() => replace(index, { pin: t.id })}
                        >
                          <span aria-hidden="true">{current && <Icon name="check" />}</span>
                        </Button>
                      </div>
                    )
                  })}
                </details>
                <Button
                  className="plain importRecording"
                  icon="plus"
                  disabled={!selected.text.trim()}
                  title={
                    selected.text.trim() ? '保存剧本并导入本地录音，自动选用新版本' : '请先填写本句台词'
                  }
                  onClick={() => action('import', undefined, selected.id)}
                >
                  导入录音
                </Button>
              </section>
            )}
            <Parameters
              key={editingRole ? 'role:' + editingRole : selected.id}
              v={env}
              p={p}
              voice={p.voice}
              book
              update={update}
              onVoice={chooseVoice}
            />
          </>
        )}
      </div>,
      dock,
    )

  return (
    <div className="bookStudio" inert={busy}>
      {artAt !== undefined && (
        <BookImages
          book={at.book}
          lines={lines}
          initial={artAt}
          dirty={!!draft}
          images={doc}
          close={() => manageArt(undefined)}
          save={async (artwork) => {
            if (draft) await action('save', draft, undefined, artwork)
            else {
              await api(base + 'artwork', { revision: doc.revision, chapter: at.chapter, artwork })
              await invalidate('books', path)
              notify('已保存封面与插图')
            }
          }}
        />
      )}
      <header className="line chapterHead">
        <SectionTitle english="Audiobooks">有声书</SectionTitle>
        <div className="bookTitle">
          <Icon name="book" />
          <input
            aria-label="书名"
            maxLength={80}
            value={doc.title}
            onChange={(e) => change({ title: e.target.value })}
          />
          <Icon name="next" />
          <input
            aria-label="章节名称"
            maxLength={80}
            value={doc.name}
            onChange={(e) => change({ name: e.target.value })}
          />
        </div>

        <div className="actions">
          <Pronunciation
            book={at.book}
            chapter={at.chapter}
            draft={!!draft}
            source={selected?.text || ''}
            options={selected ? resolved(doc, selected) : { model: env.model }}
            select={(ids) => {
              resetFilters()
              setMulti(true)
              setPicked(new Set(ids))
              setCursor(lines.findIndex((x) => x.id === ids[0]))
              setImporting(false)
            }}
          />
          <Button icon="panel" className="plain" aria-label="切换书籍目录" onClick={toggleDirectory}>
            <span>书籍目录</span>
          </Button>
          <Button icon="plus" onClick={() => add(!adding)}>
            新建章节
          </Button>
          <Button icon="check" disabled={!draft} onClick={() => action('save')}>
            {draft ? '保存修改' : '已保存'}
          </Button>
        </div>
      </header>
      {adding && (
        <section className="box actions">
          <input
            aria-label="新章节名称"
            maxLength={80}
            placeholder="新章节名称"
            value={chapterTitle}
            onChange={(e) => setChapterTitle(e.target.value)}
          />
          <Button disabled={!chapterTitle.trim()} className="primary" onClick={() => action('append')}>
            添加章节
          </Button>
        </section>
      )}
      <div className="chapterTools">
        {cast}
        <section className="bookOverview">
          <div className="line bookActions">
            <div className="actions">
              {!canGenerate && (
                <Button className="plain" onClick={() => go('setup', { setupTab: 'books' })}>
                  配置环境 ›
                </Button>
              )}
              <div className="bookCount">
                <small>{ready ? '已完成' : '已配音'}</small>
                <b>
                  {done} / {lines.length} 句
                </b>
                {waiting > 0 && <small>{waiting} 句在队列</small>}
              </div>
            </div>
            <div className="actions">
              <Button icon="play" disabled={!ready} onClick={() => action('preview')}>
                整章试听
              </Button>
              <Button icon="download" disabled={!ready} onClick={() => action('export')}>
                导出 WAV + SRT
              </Button>
              <Button
                icon="speak"
                className="primary"
                disabled={multi || !canGenerate || !available}
                title={
                  multi
                    ? '多选模式请用生成选中'
                    : filtered
                      ? '只补齐筛选结果中缺少的配音'
                      : '补齐本章缺少的配音'
                }
                onClick={() =>
                  action('render', undefined, filtered ? indices.map((i) => lines[i].id) : undefined)
                }
              >
                {filtered ? '补齐筛选结果' : '补齐配音'}
              </Button>
            </div>
          </div>
        </section>
      </div>
      {player && (
        <section className="box bookPlayer">
          <div className="line">
            <b>{player.label}</b>
            <Button
              icon="close"
              className="plain"
              aria-label="停止试听"
              onClick={() => play(undefined)}
            />
          </div>
          <BookAudio
            key={player.id}
            source={player}
            lines={lines}
            onPlayingChange={setPlaying}
            onToggleHandled={clearToggle}
            onLocate={(i) => {
              resetFilters()
              setMulti(false)
              selectLine(lines[i].id)
              requestAnimationFrame(() =>
                document.getElementById('book-' + lines[i].id)?.scrollIntoView({ block: 'center' }),
              )
            }}
          />
        </section>
      )}
      {side}
      {menu && (
        <ContextMenu point={menu} close={() => setMenu(undefined)}>
          <small>{menu.name}</small>
          <Button icon="settings" onClick={() => openDefaults(menu.name)}>
            默认生成参数
          </Button>
          <Button
            icon="check"
            disabled={!indices.some((i) => lines[i].role === menu.name)}
            onClick={() => {
              setMenu(undefined)
              pickAll(indices.filter((i) => lines[i].role === menu.name))
            }}
          >
            {filtered ? '选中结果中该角色的台词' : '选中该角色本章台词'}
          </Button>
        </ContextMenu>
      )}
      <section className="box script">
        <div className="line scriptHeading">
          <h2>章节剧本</h2>
          {lines.length > 0 && (
            <div className="scriptFilters">
              <Choice
                label="按角色筛选"
                value={speaker}
                options={[['', '全部角色'], ...roleNames.map((n) => [n, n] as [string, string])]}
                onChange={(name) => {
                  resetResults()
                  setSpeaker(name)
                }}
              />
              <label className="bookSearch">
                <Icon name="scan" />
                <input
                  type="search"
                  aria-label="搜索台词"
                  placeholder="搜索台词"
                  value={query}
                  onChange={(e) => {
                    resetResults()
                    setQuery(e.target.value)
                  }}
                />
              </label>
              <Button
                className="plain showMissing"
                aria-pressed={filter}
                onClick={() => {
                  resetResults()
                  setFilter(!filter)
                }}
              >
                仅看未完成
              </Button>
              {filtered && (
                <Button
                  className="plain resetScript"
                  icon="close"
                  title="清除筛选"
                  aria-label="清除全部筛选"
                  onClick={resetFilters}
                >
                  {indices.length} 句
                </Button>
              )}
            </div>
          )}
          <div className="actions">
            <Button icon="image" onClick={() => manageArt(selected?.id || '')}>
              封面与插图
            </Button>
            <Button icon="file" onClick={() => setImporting(!importing)}>
              {importing ? '收起导入' : '导入剧本'}
            </Button>
            <Button icon="plus" onClick={() => addLines([line(selected?.role || currentRole)])}>
              添加一句
            </Button>
          </div>
        </div>
        {importing && (
          <Suspense fallback={<small>正在打开剧本编辑器…</small>}>
            <ScriptImport
              draft={importDraft}
              roles={roles}
              existing={lines.length}
              tags={tags}
              model={doc.defaults.model || env.model}
              onAppend={addLines}
            />
          </Suspense>
        )}

        {!!lines.length && (
          <>
            {(indices.length > 0 || multi) && toolbar}
            <div ref={viewport} className="scriptViewport">
              {shown.map((i) => {
                const x = lines[i],
                  s = states[i]
                const info = s.current
                  ? x.pin
                    ? '已选用'
                    : '已完成'
                  : s.pending
                    ? '排队或生成中'
                    : s.reason || s.failure || (s.takes.length ? '待更新' : '待生成')
                return (
                  <Fragment key={x.id}>
                    {i === 0 && (
                      <ArtStrip book={at.book} items={byAnchor.get('')} edit={() => manageArt('')} />
                    )}
                    <ScriptRow
                      i={i}
                      x={x}
                      stamp={starts[i]}
                      duration={s.takes.find((t) => t.id === s.current)?.duration}
                      playing={playingTake === s.current}
                      onHear={() => {
                        selectLine(x.id)
                        hear(s.current, '第 ' + (i + 1) + ' 句 · ' + x.role)
                      }}
                      names={roleNames}
                      active={!multi && !editingRole && selected === x}
                      checked={multi ? picked.has(x.id) : undefined}
                      editing={(focused) => setEditingText(focused ? x.id : '')}
                      canMoveUp={i > 0 && indices.includes(i - 1)}
                      toggle={(range) => togglePicked(i, range)}
                      roleMenu={(e) => roleMenu(e, x.role)}
                      ready={canGenerate}
                      current={!!s.current}
                      last={!indices.includes(i + 1)}
                      pending={!!s.pending}
                      reason={s.reason}
                      info={info}
                      tones={tones}
                      v5={family(resolved(doc, x).model) === 'v5'}
                      select={() => selectLine(x.id)}
                      run={(k, span) => operate(i, k, span)}
                      patch={(patch) => replace(i, patch)}
                      paste={(text) => paste(i, text)}
                    />
                    <ArtStrip book={at.book} items={byAnchor.get(x.id)} edit={() => manageArt(x.id)} />
                  </Fragment>
                )
              })}
              {!indices.length && (
                <div className="emptyScript">
                  <span>{filter && !term && !speaker ? '本章已全部配音' : '没有匹配的台词'}</span>
                  <Button className="plain" onClick={resetFilters}>
                    清除筛选
                  </Button>
                </div>
              )}
            </div>
            <div className="actions bookPages" style={{ visibility: pages > 1 ? 'visible' : 'hidden' }}>
              <Button disabled={!currentPage} onClick={() => turnPage(currentPage - 1)}>
                上一页
              </Button>
              <span>
                {currentPage + 1} / {pages}
              </span>
              <Button disabled={currentPage + 1 === pages} onClick={() => turnPage(currentPage + 1)}>
                下一页
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
