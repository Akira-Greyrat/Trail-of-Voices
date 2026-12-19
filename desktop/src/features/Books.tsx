import * as Pop from '@radix-ui/react-popover'
import { ScriptRow, range, inputOf, focusLine, tint, type LineAction, type Span } from './ScriptRow'
import { createPortal } from 'react-dom'
import { issue, Parameters, TagBar, useTags } from './SpeechControls'
import { ask } from '../components/Decision'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Icon, Numeric, ErrorView } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { api, endpoint, invalidate, queue, refreshQueue, speech, when } from '../services/api'
import { registerDraftSave, clean, go, notify, report, workspace, setPanel } from '../stores/workspace'
import type { Speech, Take } from '../services/types'
import { resolveSpeech, line, parseScript, randomSeed, type Line, type Role } from './bookScript'

type Selection = { book: string; chapter: string }
type Catalog = { id: string; title: string; chapters: { id: string; title: string; count: number }[] }[]
type Status = { failure?: string; current: string; pending: string; reason: string; takes: Take[] }
type Script = {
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
function Directory() {
  const { data, at } = useSelection()
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const matches = data
    .map((b) =>
      b.title.toLowerCase().includes(term)
        ? b
        : { ...b, chapters: b.chapters.filter((c) => c.title.toLowerCase().includes(term)) },
    )
    .filter((b) => b.chapters.length)
  return (
    <div className="bookTree">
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
      <nav aria-label="书籍目录">
        {term && !matches.length && <small>没有匹配的书籍或章节</small>}
        {data.length === 0 && <small>新建的书籍和章节会显示在这里</small>}
        {matches.map((b) => (
          <details key={b.id} open={!!term || at?.book === b.id}>
            <summary title={b.title}>
              <Icon name="book" />
              {b.title}
            </summary>
            {b.chapters.map((c) => (
              <button
                key={c.id}
                title={c.title}
                aria-current={at?.chapter === c.id}
                onClick={() => {
                  if (at?.chapter !== c.id) open({ book: b.id, chapter: c.id })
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
    </div>
  )
}
const demo =
  '@pause 0.4\n[旁白] 雨が降り始めた。\n[葵] 聞こえた？\n[pause 1.2]\n[蓮] うん。\n[蓮] うん。'
export function Books() {
  const dir = select((s) => s.directory)
  return (
    <div className={'readingDesk ' + (dir === false ? 'closed' : dir ? 'opened' : 'auto')}>
      <Directory />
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
        <h1>有声书</h1>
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

type Player = { path: string; label: string; id: number; cues?: [number, number][] }
function BookAudio({
  source,
  lines,
  onLocate,
}: {
  source: Player
  lines: Line[]
  onLocate: (i: number) => void
}) {
  const [index, setIndex] = useState(-1)
  const cues = source.cues
  function position(time: number) {
    if (!cues) return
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
      <AudioPlayer path={source.path} auto onPosition={position} />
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
  style: '提示词',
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
const pageSize = 25
function Editor({ at, path, saved, env }: { at: Selection; path: string; saved: View; env: Speech }) {
  const [draft, setDraft] = useState<Script>()
  const [busy, setBusy] = useState(false)
  const [input, setInput] = useState('')
  const [importing, setImporting] = useState(saved.lines.length === 0)
  const [adding, add] = useState(false)
  const [chapterTitle, setChapterTitle] = useState('')
  const [newName, setNewName] = useState<string | null>(null)
  const [active, setActive] = useState('')
  const [assign, setAssign] = useState('')
  const [castOpen, showCast] = useState(false)
  const [role, setRole] = useState('')
  const [excerpt, setExcerpt] = useState('')
  const [spacing, setSpacing] = useState<{ id: string; pos?: number; value: number }>()
  const { dock } = select()
  const tags = useTags(env)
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
  useLayoutEffect(() => {
    if (player) document.querySelector('.bookPlayer')?.scrollIntoView({ block: 'nearest' })
  }, [player])
  const [page, setPage] = useState(0)
  const [filter, setFilter] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const doc = draft || saved
  const { lines, roles } = doc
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
    return env.version === 'v5' ? issue(x.text, tags) : ''
  }
  const base = 'books/' + at.book + '/'
  const byId = new Map(saved.lines.map((x) => [x.id, x]))
  function status(x: Line): Status {
    const prev = byId.get(x.id)
    const old = saved.statuses[x.id]
    const hit = (x.pin && old?.takes.find((t) => t.id === x.pin)) || null
    if (hit && hit.text === x.text.trim())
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
  const available = states.some((s) => !s.pending && !s.current && !s.reason)
  useLayoutEffect(() => {
    if (!draft) return
    return registerDraftSave(async () => {
      if (busy) throw Error('正在保存，请稍后再试')
      await action('save')
    })
  })
  const ready = done > 0 && done === lines.length
  const indices = lines.map((_, i) => i).filter((i) => !filter || !states[i].current)
  const pages = Math.max(1, Math.ceil(indices.length / pageSize))
  const currentPage = Math.min(pages - 1, page)
  const shown = indices.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const index = shown.find((i) => lines[i].id === active) ?? shown[0]
  const selected = lines[index]
  useLayoutEffect(() => {
    if (dock) dock.scrollTop = 0
  }, [dock, selected?.id])
  const layer = selected?.params
  const p = resolveSpeech(
    env,
    selected?.role === '旁白' ? { voice: 'base' } : undefined,
    doc.defaults,
    roles[selected?.role],
    layer,
  )
  function change(patch: Partial<Script>) {
    setExcerpt('')
    play(undefined)
    setDraft({ ...doc, ...patch })
    workspace.setState({ dirty: true })
  }
  function writeLayer(next: Role) {
    replace(index, { params: next })
  }
  function bind(name: string, voice: string) {
    const prev = roles[name] || {}
    const r: Role = { ...prev, voice }
    if (prev.references || doc.defaults.references) r.references = []
    if (prev.describe || doc.defaults.describe) r.describe = false
    if (env.voices.some((v) => v.kind === 'lora' && v.id === voice)) r.model = env.version
    change({ roles: { ...roles, [name]: r } })
  }
  function update(patch: Role) {
    writeLayer({ ...layer, ...patch })
  }
  function chooseVoice(voice: string) {
    const profile = voice && voice !== 'base' ? env.profiles[env.version]?.[voice] : undefined
    const patch: Role = { voice }
    if (p.references.length || profile?.references?.length) patch.references = profile?.references || []
    if (profile) {
      if (profile.style) patch.style = profile.style
      if (profile.steps !== undefined) patch.steps = profile.steps
      if (profile.scale !== undefined) patch.scale = profile.scale
    }
    if (env.voices.find((x) => x.id === voice)?.kind === 'lora') patch.model = env.version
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
  function addLines(newRows: Line[], lead = 0) {
    if (lines.length + newRows.length > 3000) throw Error('每章最多 3000 句，请拆分章节')
    const next = { ...roles }
    for (const row of newRows) if (!Object.hasOwn(next, row.role)) next[row.role] = {}
    const old = lines.slice()
    if (old.length && lead) old[old.length - 1] = { ...old[old.length - 1], gap: lead }
    change({ roles: next, lines: old.concat(newRows), lead: lines.length ? doc.lead : lead })
    setActive(newRows[0].id)
    focusLine(newRows[0], newRows[0].text.length)
    setPage(Math.floor(lines.length / pageSize))
    setFilter(false)
    setImporting(false)
  }
  async function action(kind: string, updated?: Script, target?: string) {
    if (busy) return
    setBusy(true)
    try {
      let revision = doc.revision
      const changes = updated || draft
      if (changes) {
        const { title, name, chapter, lead, lines, roles, defaults } = changes
        const result = await api<{ revision: number }>(base + 'save', {
          revision,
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
      if (kind === 'append') {
        const next = await api<Selection>(base + kind, { ...req, name: chapterTitle })
        await invalidate('books')
        open(next)
      } else if (kind === 'render') {
        const r = await api<{ count: number; blocked: number; remaining: number }>(base + kind, {
          ...req,
          line: target,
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
    play({ path: 'books/audio/' + at.book + '/' + id, label, id: Date.now() })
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
  function setRows(rows: Line[], at: number, pos = 0) {
    if (rows.length > 3000) throw Error('每章最多 3000 句')
    change({ lines: rows })
    setFilter(false)
    setPage(Math.floor(at / pageSize))
    if (rows[at]) {
      setActive(rows[at].id)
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
    setRows(rows, i + items.length - 1, items[items.length - 1].length)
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
    setRows(rows, i + 1)
  }
  async function operate(i: number, k: LineAction, span: Span) {
    const x = lines[i],
      s = states[i]
    setActive(x.id)
    if (k === 'details') return setPanel('books', true)
    if (k === 'hear') return hear(s.current, '第 ' + (i + 1) + ' 句 · ' + x.role)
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
  const toolbar = (
    <div className="scriptTools">
      {selected && env.version === 'v5' && (
        <TagBar
          v5
          tags={tags}
          text={selected.text}
          tool={() => inputOf(selected)}
          setText={(text) => replace(index, { text })}
        />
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
            title="在光标处插入精确静音"
            disabled={!selected}
            onClick={() => operate(index, 'insert', range(selected))}
          >
            <Icon name="plus" />
            间隔
          </Button>
        </Pop.Anchor>
        <Pop.Portal>
          <Pop.Content className="gapEditor" align="start" collisionPadding={10} sideOffset={6}>
            {spacing && (
              <>
                <Numeric
                  label={
                    spacing.pos != null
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
                    if (spacing.pos != null) await split(gapIndex, spacing.pos, spacing.value)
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
      <Button className="plain leadButton" onClick={() => setSpacing({ id: '', value: doc.lead })}>
        章首 {doc.lead}s
      </Button>
      {selected && (
        <Button
          aria-label="单句设置"
          title="单句参数和录音版本"
          className="plain detailsButton"
          aria-pressed={visible}
          icon="settings"
          onClick={() => setPanel('books', !visible)}
        >
          单句
        </Button>
      )}
      {selected && (
        <Button
          className="plain"
          disabled={!!states[index].pending || !env.ready || !!problem(selected)}
          icon="speak"
          onClick={() => render(index)}
        >
          {states[index].current ? '重新录制' : '生成本句'}
        </Button>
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
            title={name}
            style={tint(n)}
            aria-pressed={castOpen && currentRole === name}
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
          <b>{selected ? '第 ' + (index + 1) + ' 句 · ' + selected.role : '单句设置'}</b>
          <Button
            icon="close"
            className="plain"
            aria-label="收起单句设置"
            onClick={() => setPanel('books', false)}
          />
        </div>
        {!selected ? (
          <small>选择一句台词以查看参数和录音。</small>
        ) : (
          <>
            {(states[index].reason || states[index].failure || selected.pin) && (
              <p className="sideHint">
                {states[index].reason || states[index].failure || '已固定录音，修改单句参数会取消固定。'}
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
                <Button className="plain resetLine" onClick={() => writeLayer({})}>
                  全部重置
                </Button>
              </div>
            )}
            {!!states[index].takes.length && (
              <details key={'versions' + selected.id} className="lineVersions">
                <summary>录音版本 · {states[index].takes.length}</summary>
                {selected.pin && (
                  <Button onClick={() => replace(index, { pin: '' })}>恢复跟随角色</Button>
                )}
                {states[index].takes.map((t) => (
                  <div key={t.id}>
                    <Button
                      icon="play"
                      className="plain"
                      aria-label={'试听版本 ' + t.id}
                      onClick={() => hear(t.id, '录音版本 · ' + when(t.id))}
                    />
                    <small title={t.text + ' · ' + t.style}>
                      {when(t.id)} · {t.voiceName} · {t.duration} 秒<br />
                      种子 {t.seed}
                    </small>
                    <Button
                      disabled={
                        t.text !== selected.text.trim() ||
                        (t as Take & { role: string }).role !== selected.role ||
                        t.id === selected.pin
                      }
                      onClick={() => replace(index, { pin: t.id })}
                    >
                      {states[index].current === t.id ? '当前版本' : '选用此版'}
                    </Button>
                  </div>
                ))}
              </details>
            )}
            <Parameters
              key={selected.id}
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
      <header className="line chapterHead">
        <h1>有声书</h1>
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
              {!env.ready && (
                <Button className="plain" onClick={() => go('home', { ttsTab: true })}>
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
                disabled={!env.ready || !available}
                onClick={() => action('render')}
              >
                补齐配音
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
            onLocate={(i) => {
              setFilter(false)
              setPage(Math.floor(i / pageSize))
              setActive(lines[i].id)
              requestAnimationFrame(() =>
                document.getElementById('book-' + lines[i].id)?.scrollIntoView({ block: 'center' }),
              )
            }}
          />
        </section>
      )}
      {side}
      <section className="box script">
        <div className="line scriptHeading">
          <h2>章节剧本</h2>
          <div className="actions">
            {lines.length > 0 && (
              <Button
                className="plain"
                onClick={() => {
                  setFilter(!filter)
                  setPage(0)
                }}
              >
                {filter ? '显示全部' : '仅看未完成'}
              </Button>
            )}
            <Button icon="file" onClick={() => setImporting(!importing)}>
              {importing ? '收起导入' : '导入剧本'}
            </Button>
            <Button icon="plus" onClick={() => addLines([line(selected?.role || currentRole)])}>
              添加一句
            </Button>
          </div>
        </div>
        {importing && (
          <div className="bookImport">
            <p>
              每行一句，未标角色时使用旁白。用 [角色] 分配台词，用 [pause 1.2] 设置上一句后的静音间隔。
            </p>
            <textarea
              rows={6}
              aria-label="剧本原文"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={demo}
            />
            <div className="actions">
              <input
                hidden
                ref={file}
                type="file"
                accept=".txt,text/plain"
                onChange={async (e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (!f) return
                  try {
                    if (f.size > 5000000) throw Error('请分章导入小于 5 MB 的剧本')
                    setInput(new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()))
                  } catch (e) {
                    report(e instanceof TypeError ? '请选择 UTF-8 文本' : e)
                  }
                }}
              />
              <Button icon="folder" onClick={() => file.current?.click()}>
                选择 TXT
              </Button>
              <Button className="plain" onClick={() => setInput(demo)}>
                填入示例
              </Button>
              <Button
                className="primary"
                disabled={!input.trim()}
                onClick={() => {
                  const parsed = parseScript(
                    input,
                    new Set(tags.filter((t) => !t.scope).map((t) => t.en)),
                  )
                  addLines(parsed.lines, parsed.lead)
                  setInput('')
                }}
              >
                追加到本章
              </Button>
            </div>
          </div>
        )}

        {!!lines.length && (
          <>
            {toolbar}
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
                <ScriptRow
                  key={x.id}
                  i={i}
                  x={x}
                  stamp={starts[i]}
                  names={roleNames}
                  active={selected === x}
                  ready={env.ready}
                  current={!!s.current}
                  last={i === lines.length - 1}
                  pending={!!s.pending}
                  reason={s.reason}
                  info={info}
                  v5={env.version === 'v5'}
                  select={() => setActive(x.id)}
                  run={(k, span) => operate(i, k, span)}
                  patch={(patch) => replace(i, patch)}
                  paste={(text) => paste(i, text)}
                />
              )
            })}
            {!indices.length && <p>本章已全部配音</p>}
            {pages > 1 && (
              <div className="actions bookPages">
                <Button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>
                  上一页
                </Button>
                <span>
                  {currentPage + 1} / {pages}
                </span>
                <Button disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)}>
                  下一页
                </Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}
