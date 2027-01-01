import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button, Choice, ErrorView, Meter, Toggle } from '../components/ui'
import { api, client, endpoint, invalidate, queue, refreshQueue, rvcInfo } from '../services/api'
import type { RvcResult } from '../services/types'
import { notify, report, workspace } from '../stores/workspace'
import { conversionIssue, defaults, RvcControls } from './RvcControls'
import { songInfo } from './SongSeparation'
import { useSeedControls } from './SeedControls'
import { LyricRange, type Line } from './LyricRange'
import './songLyrics.css'

type Sheet = {
  revision: string
  source: string
  lines: Line[]
  duration: number
  stem: string
  whisper: boolean
}
type Props = { song: string; takeId?: string; offset?: number; adopt?: (id: string) => void }
type Accepted = { accepted: string[] }

export function PatchControls({
  song,
  take,
  offset = 0,
  line,
  adopt,
  preview,
  locate,
  initial = take,
  candidate,
  region,
}: Props & {
  take: RvcResult
  initial?: RvcResult
  region?: { start: number; end: number; current?: RvcResult }
  candidate?: RvcResult
  line: Line
  preview: (id: string) => void
  locate?: (start: number, end: number) => void
}) {
  const { data } = useQuery({ ...rvcInfo, enabled: false })
  const { data: songs } = useQuery({ ...songInfo, enabled: false })
  const { data: q } = useQuery({ ...queue, enabled: false })
  const [model, pick] = useState(initial.model || '')
  const [params, set] = useState({
    pitch: initial.pitch,
    indexRate: initial.indexRate ?? defaults.indexRate,
    protect: initial.protect ?? defaults.protect,
    rms: initial.rms ?? defaults.rms,
  })
  const [correction, tune] = useState(initial.correction ?? 0)
  const [job, track] = useState(candidate?.taskId ?? '')
  const vc = useSeedControls(initial)
  if (!data) return null
  const source = songs?.history.find((v) => v.id === song)?.tracks.find((t) => t.id === take.stem)?.path
  const models = data.voices.filter((v) => v.exists)
  const active = models.find((v) => (model ? v.model === model : v.name === initial.name))
  const chain: RvcResult[] = []
  const parents = new Map(data.history.filter((v) => v.songKey === song).map((v) => [v.id, v]))
  let version: RvcResult | undefined = take
  while (version && parents.delete(version.id)) {
    chain.push(version)
    version = version.patch ? parents.get(version.patch.take) : undefined
  }
  function recall(v: RvcResult) {
    vc.recall(v)
    if (v.engine !== 'seed') {
      pick(v.model ?? '')
      set({
        pitch: v.pitch,
        indexRate: v.indexRate ?? defaults.indexRate,
        protect: v.protect ?? defaults.protect,
        rms: v.rms ?? defaults.rms,
      })
      tune(v.correction ?? 0)
    }
  }
  const issue = !source
    ? '缺少原始人声分轨'
    : vc.seed
      ? vc.issue
      : conversionIssue(data.missing, active, params)
  const running = [q, ...(q?.pending ?? [])].some((t) => t?.kind === 'rvc' && t.songKey === song)
  const done = data.history.find(
    (t) =>
      t.songKey === song &&
      t.stem === take.stem &&
      !t.repair &&
      t.patch?.take === take.id &&
      t.patch.start === line.start &&
      t.patch.end === line.end &&
      t.patch.offset === offset &&
      (!job || t.taskId === job) &&
      (vc.seed
        ? t.engine === 'seed' &&
          t.reference === vc.params.reference &&
          t.diffusion === vc.params.diffusion &&
          t.pitch === vc.params.pitch &&
          t.guidance === vc.params.guidance
        : !!active &&
          t.model === active.model &&
          t.pitch === params.pitch &&
          t.indexRate === (active.index ? params.indexRate : 0) &&
          t.rms === params.rms &&
          t.protect === params.protect &&
          (t.correction ?? 0) === (data.engine === 'nvidia' ? correction : 0)),
  )
  const status = job && q?.recent?.find((t) => t.id === job)
  async function submit() {
    if (!source || issue || (!vc.seed && !active)) return
    // Keep the default selection from following the newest result before adoption.
    if (!workspace.getState().mixTake) workspace.setState({ mixTake: take.id })
    const { accepted } = await api<Accepted>('rvc/convert', {
      source,
      ...(vc.seed
        ? vc.params
        : { model: active!.model, ...params, correction: data?.engine === 'nvidia' ? correction : 0 }),
      patch: { song, stem: take.stem, take: take.id, start: line.start, end: line.end, offset },
    })
    track(accepted[0])
    notify('局部换声已加入队列，原版会保留')
    await refreshQueue()
    await invalidate('rvc/info')
  }
  return (
    <details className="lyricPatch" open={region ? true : undefined}>
      <summary>
        {region ? '分段换声' : '局部换声'} · {clock((region ?? line).start)} —{' '}
        {clock((region ?? line).end)}
      </summary>
      <div className="mixHint">
        <small>
          {region
            ? (region.current
                ? '选区起点 · ' + region.current.name + ' · ' + region.current.pitch + ' 半音。'
                : '缺少原版音色信息。') + '仅替换选区，原版会保留。'
            : '可为不同歌手的段落指定音色。仅替换当前选区，采用后可继续制作下一段。'}
        </small>
        {vc.engine}
        {vc.seed ? (
          vc.target
        ) : (
          <Choice
            label="局部换声音色"
            value={active?.model || ''}
            options={models.map((v) => [v.model, v.name])}
            onChange={(value) => {
              pick(value)
              const preset = models.find((v) => v.model === value)?.preset
              if (region && preset) set(preset)
            }}
          />
        )}
      </div>
      {vc.seed ? vc.controls : active && <RvcControls active={active} params={params} set={set} />}
      {!vc.seed && active && data.engine === 'nvidia' && (
        <div className="mixTune">
          <label>
            音高校正
            <input
              aria-label="局部音高校正"
              type="range"
              min={0}
              max={100}
              step={5}
              value={correction}
              onChange={(e) => tune(e.target.valueAsNumber)}
            />
            <output>{correction}%</output>
          </label>
        </div>
      )}
      <div className="mixHint">
        <small role="status">
          {running
            ? '正在排队或换声…'
            : status && status.state !== 'done'
              ? status.msg
              : issue || '选区两端会自动交叉淡化'}
        </small>
        <div className="actions">
          {done && (
            <>
              <Button onClick={() => preview(done.id)}>试听局部版</Button>
              <Button onClick={() => adopt?.(done.id)}>采用局部版</Button>
            </>
          )}
          <Button className="primary" disabled={running || !!issue || !source} onClick={submit}>
            仅重做选区
          </Button>
        </div>
      </div>
      {!region && chain.length > 1 && (
        <details>
          <summary>已采用的分段与音色 · {chain.length - 1} 次修改</summary>
          <small>按修改时间倒序排列，重叠部分以最近一次为准。</small>
          {chain.map((v) => {
            const p = v.patch
            const delta = p ? (offset - p.offset) / 1000 : 0
            return (
              <div className="mixHint" key={v.id}>
                <small>
                  {p ? clock(p.start + delta) + ' – ' + clock(p.end + delta) : '初始主唱'} · {v.name} ·{' '}
                  {v.pitch} 半音
                </small>
                {p && locate && (
                  <Button className="plain" onClick={() => locate(p.start + delta, p.end + delta)}>
                    定位选区
                  </Button>
                )}
                <Button onClick={() => recall(v)}>复用音色与参数</Button>
              </div>
            )
          })}
        </details>
      )}
    </details>
  )
}

export function SongLyrics(props: Props & { embedded?: boolean }) {
  const { song, takeId, offset = 0 } = props
  const path = 'lyrics/' + song
  const stems = useQuery({ ...songInfo, enabled: false }).data?.history.find(
    (v) => v.id === song,
  )?.tracks
  const { data: sheet, error, refetch } = useQuery({ ...endpoint<Sheet>(path), staleTime: 0 })
  const { data: q } = useQuery({ ...queue, enabled: false })
  const { data } = useQuery({ ...rvcInfo, enabled: false })
  const take = data?.history.find((v) => v.id === takeId && v.songKey === song)
  const current = [q, ...(q?.pending ?? [])].find((v) => v?.kind === 'lyrics' && v.songKey === song)
  const recent = q?.recent?.find((v) => v.kind === 'lyrics' && v.songKey === song)
  const [open, toggle] = useState(false)
  const [index, select] = useState(0)
  const [draft, edit] = useState<Line>()
  const [inspection, inspect] = useState<Line>()
  const [language, lang] = useState('auto')
  const [pending, confirm] = useState<{ file?: string; remove?: boolean }>()
  const [listen, play] = useState<{ take?: string; seq: number }>()
  const [loop, repeat] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (props.embedded === false) play(undefined)
  }, [props.embedded])
  if (props.embedded === false) return null
  if (error) return <ErrorView error={error} />
  if (!sheet) return null
  const { lines, duration, revision } = sheet
  const stem = take?.stem || sheet.stem
  const selected = Math.min(index, Math.max(0, lines.length - 1))
  const line = draft ??
    inspection ??
    lines[selected] ?? { text: '', start: 0, end: Math.min(5, duration) }
  const valid =
    line.start >= 0 &&
    line.end <= duration &&
    line.end - line.start >= 0.0999 &&
    line.end - line.start <= 60.0001
  const locked = !!current || busy
  function change(next: Line) {
    inspect(undefined)
    play(undefined)
    edit(next)
    confirm(undefined)
  }
  function jump(i: number) {
    inspect(undefined)
    select(i)
    edit(undefined)
    confirm(undefined)
    play(undefined)
  }
  async function save(body: { lines: Line[] } | { file: string }, next = 0) {
    setBusy(true)
    try {
      const result = await api<Sheet>(path + '/save', { ...body, revision })
      client.setQueryData([path], { ...sheet, ...result })
      jump(next)
    } catch (e) {
      await refetch()
      throw e
    } finally {
      setBusy(false)
    }
  }
  async function apply(action: { file?: string; remove?: boolean }) {
    confirm(undefined)
    if (action.remove)
      return save({ lines: lines.filter((_, i) => i !== selected) }, Math.max(0, selected - 1))
    if (action.file !== undefined) return save({ file: action.file })
    await api<Accepted>('lyrics/recognize', { song, language, revision })
    jump(0)
    await refreshQueue()
    notify('已加入本地歌词识别队列')
  }
  function replace(action: { file?: string }) {
    if (lines.length || draft) confirm(action)
    else return apply(action)
  }
  async function readFile(input: File) {
    if (input.size > 1024 * 1024) throw Error('请选择不超过 1 MB 的 LRC 或 SRT 文件')
    const buf = await input.arrayBuffer()
    const bytes = new Uint8Array(buf)
    const encoding =
      bytes[0] === 255 && bytes[1] === 254
        ? 'utf-16le'
        : bytes[0] === 254 && bytes[1] === 255
          ? 'utf-16be'
          : 'utf-8'
    const text = new TextDecoder(encoding).decode(buf)
    if (text.includes('\uFFFD')) throw Error('请先将歌词转为 UTF-8 编码')
    await replace({ file: text })
  }
  function store(add: boolean) {
    const rows = add ? [...lines, line] : lines.map((v, i) => (i === selected ? line : v))
    rows.sort((a, b) => a.start - b.start)
    return save({ lines: rows }, rows.indexOf(line))
  }
  return (
    <section className={props.embedded ? 'lyricPanel' : 'panel lyricPanel'}>
      <div className="sectionhead">
        {!props.embedded && <b>歌词与选区</b>}
        <small>
          {current
            ? current.msg
            : lines.length
              ? sheet.source + ' · ' + lines.length + ' 句'
              : '导入时间轴或手动选段'}
        </small>
        {!props.embedded && (
          <Button
            aria-expanded={open}
            onClick={() => {
              toggle(!open)
              play(undefined)
            }}
          >
            {open ? '收起歌词' : '展开歌词'}
          </Button>
        )}
      </div>
      {current?.state === 'running' && <Meter label="歌词识别进度" value={current.percent} />}
      {(open || props.embedded) && (
        <>
          <div className="mixHint">
            <input
              type="file"
              hidden
              accept=".lrc,.srt"
              ref={file}
              onChange={(e) => {
                const selectedFile = e.target.files?.[0]
                e.target.value = ''
                if (selectedFile) void readFile(selectedFile).catch(report)
              }}
            />
            <Button disabled={locked} onClick={() => file.current?.click()}>
              导入 LRC / SRT
            </Button>
            <div className="actions">
              <Choice
                disabled={locked}
                label="歌词语言"
                value={language}
                onChange={lang}
                options={[
                  ['auto', '自动检测'],
                  ['ja', '日语'],
                  ['zh', '中文'],
                  ['en', '英语'],
                ]}
              />
              <Button
                disabled={locked}
                className={sheet.whisper ? 'primary' : ''}
                onClick={() => replace({})}
              >
                识别歌词
              </Button>
            </div>
          </div>
          {!current && recent?.state === 'error' && <p role="alert">{recent.msg}</p>}
          {pending && (
            <div className="mixHint lyricConfirm">
              <span>{pending.remove ? '删除当前句？' : '新时间轴将替换当前歌词，是否继续？'}</span>
              <div className="actions">
                <Button onClick={() => confirm(undefined)}>取消</Button>
                <Button disabled={locked} onClick={() => apply(pending)}>
                  确认{pending.remove ? '删除' : '替换'}
                </Button>
              </div>
            </div>
          )}
          <div className={'lyricGrid' + (lines.length ? '' : ' noLines')}>
            {!!lines.length && (
              <div className="lyricList" aria-label="逐句时间轴">
                {lines.map((v, i) => (
                  <button
                    key={i}
                    disabled={busy || !!draft}
                    aria-pressed={i === selected}
                    onClick={() => jump(i)}
                  >
                    <time>{clock(v.start)}</time>
                    <span>{v.text || '选段 ' + (i + 1)}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="lyricEditor">
              <input
                type="text"
                aria-label="本句歌词"
                placeholder="输入歌词或选段备注（可选）"
                value={line.text}
                maxLength={1000}
                disabled={locked}
                onChange={(e) => change({ ...line, text: e.target.value })}
              />
              <LyricRange
                waves={[
                  { label: '原唱', path: path + '/' + stem + '/wave' },
                  ...(take
                    ? [
                        {
                          label: '换声',
                          path: path + '/' + stem + '/wave?take=' + take.id,
                          offset,
                          duration: take.duration,
                        },
                      ]
                    : []),
                  ...(stems ?? [])
                    .filter((t) => t.id === 'instrumental' || t.id === 'backing')
                    .map((t) => ({
                      label: t.id === 'instrumental' ? '伴奏' : '原和声',
                      path: path + '/' + t.id + '/wave',
                    })),
                ]}
                line={line}
                duration={duration}
                change={change}
              />
              <div className="mixHint">
                <div className="actions">
                  <Button disabled={!valid} onClick={() => play({ seq: (listen?.seq ?? 0) + 1 })}>
                    试听原唱
                  </Button>
                  {take && (
                    <Button
                      disabled={!valid}
                      onClick={() => play({ take: take.id, seq: (listen?.seq ?? 0) + 1 })}
                    >
                      试听换声
                    </Button>
                  )}
                </div>
                <Toggle label="循环本句" value={loop} onChange={repeat} />
              </div>
              {!valid && <small>请选择曲内 0.1 至 60 秒的片段。</small>}
              {valid && listen && (
                <div className="lyricPlayer">
                  <small>
                    {listen.take ? (listen.take === takeId ? '换声主唱' : '局部版') : '原唱'} ·{' '}
                    {clock(line.start)} — {clock(line.end)}
                  </small>
                  <AudioPlayer
                    key={listen.seq}
                    auto
                    path="lyrics/clip"
                    body={{ song, stem, take: listen.take, start: line.start, end: line.end, offset }}
                    onEnd={() => {
                      if (loop) play({ ...listen, seq: listen.seq + 1 })
                    }}
                  />
                </div>
              )}
              <div className="mixHint">
                <div className="actions">
                  {!!lines.length && (
                    <Button
                      disabled={locked}
                      className="plain"
                      onClick={() => confirm({ remove: true })}
                    >
                      删除本句
                    </Button>
                  )}
                  {draft && (
                    <Button disabled={busy} onClick={() => jump(selected)}>
                      撤销编辑
                    </Button>
                  )}
                </div>
                <div className="actions">
                  <Button disabled={locked || !valid} onClick={() => store(true)}>
                    新增为一句
                  </Button>
                  {!!lines.length && (
                    <Button
                      className="primary"
                      disabled={locked || !draft || !valid}
                      onClick={() => store(false)}
                    >
                      保存本句
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </div>
          {take?.singers && (
            <details className="lyricPatch">
              <summary>
                多人分段 · {take.segments?.length} 段 ·{' '}
                {take.vocalCheck ? take.vocalCheck.count + ' 处建议复听' : '人声复查未完成'}
              </summary>
              {Object.entries(take.singers).map(([id, singer]) => (
                <p key={id}>
                  歌手 {'ABCD'[Number(id)]} · {singer.name} · {singer.pitch} 半音
                </p>
              ))}
              <div className="actions">
                {take.vocalCheck?.flags.map((f) => (
                  <Button
                    key={f.start + f.reason}
                    icon="play"
                    disabled={!!draft || locked}
                    onClick={() => {
                      const start = Math.max(0, f.start + offset / 1000 - 1)
                      const end = Math.min(duration, f.end + offset / 1000 + 1, start + 60)
                      if (end - start < 0.1) return
                      inspect({ start, end, text: '' })
                      play({ take: take.id, seq: (listen?.seq ?? 0) + 1 })
                    }}
                  >
                    {clock(f.start)} · {f.reason}
                  </Button>
                ))}
              </div>
            </details>
          )}
          {take && valid && (
            <PatchControls
              {...props}
              key={take.id}
              take={take}
              line={line}
              locate={(start, end) =>
                change({ ...line, start: Math.max(0, start), end: Math.min(duration, end) })
              }
              preview={(id) => play({ take: id, seq: (listen?.seq ?? 0) + 1 })}
            />
          )}
          {!take && <small>完成主唱换声后，可对选区单独重新换声。</small>}
        </>
      )}
    </section>
  )
}
