import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { OriginalAudio, type Original } from './OriginalAudio'
import { Button, Choice, Meter, Numeric, Toggle } from '../components/ui'
import {
  api,
  choose,
  endpoint,
  invalidate,
  queue,
  referenceAudio,
  refreshQueue,
  useCapability,
  when,
} from '../services/api'
import type { Probe, RvcData, Status, Queue } from '../services/types'
import { go, notify, workspace } from '../stores/workspace'
import { coverInfo } from './CoverHome'
import { NextStep, stepTo } from './CoverFlow'
import { ResultCompare } from './WaveCompare'
import type { VocalCheck } from './VocalReview'
import { ComparisonPlayer } from './MixComparison'
import { MixLoudness } from './MixLoudness'
import { TrialPitch, type PitchTarget } from './TrialPitch'
import { change } from './Queue'
import { conversionIssue, defaults, RvcControls, RvcPreset, useRvcParameters } from './RvcControls'
import type { Song } from './SongSeparation'
import { BatchSettings, batchSong } from './BatchSettings'
import './autoCover.css'

type Source = Probe & { source: string }
type Variant = { name: string; model?: string; reference?: string; indexRate?: number }
const letter = (i: number) => 'ABCD'[i]
type Props = {
  visible: boolean
  selected?: Song
  songs: { history: Song[]; models: string[]; missing: string[] }
  voices: RvcData
}
type Report = {
  repairRun?: string
  repair?: {
    take: string
    offset: number
    before: number
    regions: { start: number; end: number; reasons: string[] }[]
  }
  vocalCheck?: VocalCheck
  trial?: {
    variants?: Variant[]
    engine?: 'seed' | 'rvc'
    reference?: string
    diffusion?: number
    guidance?: number
    start: number
    length: number
    pitch: number
    indexRate?: number
    protect?: number
    rms?: number
    mode: Mode
    model?: string
    source: string
    track: number
    dry: boolean
  }
  song?: string
  take?: string
  plan?: string[]
  done?: string[]
  notes?: string[]
  finished?: boolean
  path?: string
  available?: boolean
  quality?: { lufs: number | null; peak: number | null; range: number | null; warnings: string[] }
  stats?: { instrumental?: boolean }
}
const modes = { quick: '快速', quality: '高质量', custom: '自定义' }
type Mode = keyof typeof modes

type TrialInput = { song: string } | { source: string; track: number }

function OriginalPlayer({
  input,
  name,
  duration,
  seek,
}: {
  input: TrialInput
  name: string
  duration?: number
  seek?: (start: number) => void
}) {
  const position = useRef(0)
  const { data, error, refetch } = useQuery({
    queryKey: ['cover/source', input],
    queryFn: ({ signal }) => api<Original>('cover/source', input, signal),
    staleTime: Infinity,
    gcTime: 0,
  })
  return (
    <section className="coverOriginal" aria-label="所选歌曲">
      <div className="mixHint">
        <b title={'source' in input ? input.source : name}>{name}</b>
        <small>
          {data?.fallback ? '原文件不可用，试听' + data.fallback + '分轨' : '原曲'}
          {duration !== undefined && ' · ' + clock(duration)}
        </small>
        {error ? (
          <Button onClick={() => refetch()}>重新加载</Button>
        ) : (
          data &&
          seek &&
          duration !== undefined &&
          duration >= 1 && (
            <Button
              className="plain"
              onClick={() => {
                const time = Math.floor(Math.min(duration - 1, position.current) * 10) / 10
                seek(time)
                notify('试唱起点已设为 ' + clock(time))
              }}
            >
              设为试唱起点
            </Button>
          )
        )}
      </div>
      {error ? (
        <small role="alert">{error.message}</small>
      ) : data ? (
        <OriginalAudio
          data={data}
          onPosition={(time) => {
            position.current = time
          }}
        />
      ) : (
        <small role="status">正在读取歌曲…</small>
      )}
    </section>
  )
}
type Suggestions = { starts: number[]; stem: 'dry' | 'lead' | 'vocals' | null }

function TrialPicker({
  input,
  target,
  from,
  length,
  seek,
  disabled,
}: {
  input: TrialInput
  target?: PitchTarget
  from: number
  length: number
  seek: (start: number) => void
  disabled: boolean
}) {
  const [result, setResult] = useState<Suggestions>()
  const [pitchOpen, showPitch] = useState(false)
  const [listening, listen] = useState(false)
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    listen(false)
    showPitch(false)
    return () => pending.current?.abort()
  }, [from])

  async function recommend() {
    const ctrl = new AbortController()
    pending.current = ctrl
    setBusy(true)
    try {
      const data = await api<Suggestions>('cover/runs/recommend', { ...input, length }, ctrl.signal)
      if (ctrl.signal.aborted) return
      setResult(data)
      if (data.starts.length) seek(data.starts[0])
    } catch (error) {
      if (!ctrl.signal.aborted) throw error
    } finally {
      pending.current = null
      setBusy(false)
    }
  }
  const stem = result?.stem && { dry: '干声', lead: '主唱', vocals: '人声' }[result.stem]
  return (
    <div className="trialPicker">
      <div className="trialTools">
        <Button disabled={disabled || busy} onClick={recommend}>
          {busy ? '正在分析…' : '智能选段'}
        </Button>
        <Button disabled={disabled} aria-pressed={listening} onClick={() => listen(!listening)}>
          {listening ? '收起试听' : '试听选段'}
        </Button>
        <Button
          disabled={disabled || !target}
          aria-expanded={pitchOpen && !!target}
          onClick={() => showPitch(!pitchOpen)}
        >
          升降调建议
        </Button>
        <small role="status">
          {busy
            ? '正在查找连续的人声片段'
            : result && !result.starts.length
              ? '未找到连续人声，可缩短时长或手动选段。'
              : stem
                ? '按' + stem + '连续性和伴奏强弱推荐'
                : 'song' in input
                  ? '优先选择人声清晰、连续的片段'
                  : '根据混合音轨估算，建议先试听确认'}
        </small>
      </div>
      {!!result?.starts.length && (
        <div className="trialTools" role="group" aria-label="推荐试唱片段">
          {result.starts.map((start, i) => (
            <Button
              key={start}
              className="plain"
              aria-pressed={from === start}
              onClick={() => seek(start)}
            >
              {i === 0 ? '推荐' : '备选 ' + i} · {clock(start)}
            </Button>
          ))}
        </div>
      )}
      {listening && !disabled && (
        <AudioPlayer path="cover/runs/preview" body={{ ...input, start: from, length }} auto />
      )}
      {pitchOpen && target && !disabled && (
        <TrialPitch
          key={target.id}
          target={target}
          clip={{ ...input, start: from, length }}
          mixed={'source' in input}
        />
      )}
    </div>
  )
}

type ArchiveItem = { runId: string; songKey?: string; label: string; text: string; model: string }
function RepairComparison({
  song,
  take,
  repair,
  after,
}: {
  song: string
  take: string
  repair: NonNullable<Report['repair']>
  after?: number
}) {
  const [index, select] = useState(0)
  const sections = repair.regions.flatMap((s) => {
    const count = Math.ceil((s.end - s.start) / 18)
    return Array.from({ length: count }, (_, i) => ({
      ...s,
      start: s.start + ((s.end - s.start) * i) / count,
      end: s.start + ((s.end - s.start) * (i + 1)) / count,
    }))
  })
  const region = sections[index] ?? sections[0]
  const start = Math.max(0, region.start - 1)
  return (
    <section className="mixComparison" aria-label="修复前后对比">
      <div className="mixHint">
        <b>修复前后对比 · {repair.regions.length} 段</b>
        <small>
          复听提示 {repair.before} → {after ?? '待复查'} · 原版已保留
          {after !== undefined && after >= repair.before && ' · 提示未减少，请对比试听后选择'}
        </small>
      </div>
      <Choice
        label="修复区间"
        value={String(index)}
        options={sections.map((s, i) => [
          String(i),
          clock(s.start) + ' – ' + clock(s.end) + ' · ' + s.reasons.join('、'),
        ])}
        onChange={(i) => select(Number(i))}
      />
      <ComparisonPlayer
        key={index}
        body={{
          song,
          take: repair.take,
          other: take,
          start,
          end: region.end + 1,
          offset: repair.offset,
          repair: true,
        }}
      />
    </section>
  )
}

function Archive({
  queueData,
  scope: requested,
  songs,
  restore,
}: {
  queueData?: Queue
  scope: string
  songs: Song[]
  restore: (report: Report) => void
}) {
  const records = useQuery({ ...endpoint<ArchiveItem[]>('cover/runs'), staleTime: 0 })
  const [search, filter] = useState('')
  const [kind, show] = useState('all')
  const scope = requested.startsWith('run:') ? '' : requested
  const [selected, select] = useState(requested.startsWith('run:') ? requested.slice(4) : '')
  const rows = new Map<string, ArchiveItem & { taskId?: string }>()
  for (const t of [queueData, ...(queueData?.pending ?? []), ...(queueData?.recent ?? [])]) {
    if (t?.kind === 'cover_run' && t.runId && t.id)
      rows.set(t.runId, {
        runId: t.runId,
        taskId: t.id,
        songKey: t.songKey,
        label: t.label || '',
        text: t.text || '',
        model: t.model || '',
      })
  }
  for (const r of records.data ?? []) if (!rows.has(r.runId)) rows.set(r.runId, r)
  const names = new Map(songs.map((song) => [song.id, song.source]))
  const items = [...rows.values()].filter((t) => {
    const trial = t.label.includes('试唱')
    return (
      (!scope || t.songKey === scope) &&
      (kind === 'all' || trial === (kind === 'trial')) &&
      [t.text, t.model, names.get(t.songKey || '')]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    )
  })
  const item = items.find((t) => t.runId === selected) ?? items[0]
  return (
    <section className="panel autoCover" aria-label="翻唱记录">
      {scope && (
        <div className="mixHint archiveScope">
          <b>{names.get(scope) || '当前工程'}</b>
          <Button className="plain" onClick={() => workspace.setState({ coverHistory: '' })}>
            查看全部记录
          </Button>
        </div>
      )}
      <div className="archiveFilters">
        <input
          type="search"
          aria-label="搜索翻唱记录"
          placeholder="搜索歌曲或音色"
          value={search}
          onChange={(e) => filter(e.target.value)}
        />
        <Choice
          label="记录类型"
          value={kind}
          onChange={show}
          options={[
            ['all', '全部类型'],
            ['result', '整首翻唱'],
            ['trial', '片段试唱'],
          ]}
        />
        <small>{items.length} 条</small>
      </div>
      {item && (
        <Choice
          label="选择翻唱记录"
          value={item.runId}
          options={items.map((t) => [
            t.runId,
            [t.label, t.text, t.model, when(t.runId)].filter(Boolean).join(' · '),
          ])}
          onChange={select}
        />
      )}
      {records.isError && (
        <p role="alert">
          未能读取本地记录 <Button onClick={() => records.refetch()}>重试</Button>
        </p>
      )}
      {item ? (
        <RunStatus
          key={item.runId}
          id={item.taskId || item.runId}
          archived={item.taskId ? undefined : item}
          restore={restore}
        />
      ) : (
        <p>
          {records.isPending
            ? '正在读取记录…'
            : search || kind !== 'all'
              ? '没有匹配的记录'
              : scope
                ? '这首歌还没有自动翻唱记录。'
                : '完成试唱或自动翻唱后，可以在这里回听。'}
        </p>
      )}
    </section>
  )
}

function RunStatus({
  id,
  archived,
  restore,
}: {
  id: string
  archived?: ArchiveItem
  restore?: (data: Report) => void
}) {
  const { data: q } = useQuery({ ...queue, enabled: false })
  const fallback: (ArchiveItem & Status) | undefined = archived && {
    ...archived,
    state: 'done',
    msg: '',
  }
  const item = fallback ?? [q, ...(q?.pending ?? []), ...(q?.recent ?? [])].find((t) => t?.id === id)
  const route = 'cover/runs/' + item?.runId
  const live = item?.state === 'running'
  const { data, refetch } = useQuery({
    ...endpoint<Report>(route),
    enabled: !!item?.runId,
    refetchInterval: live ? 2000 : false,
    staleTime: 0,
  })
  useEffect(() => {
    if (item?.runId && !live) void refetch()
  }, [item?.runId, item?.state, live, refetch])
  const [side, selectSide] = useState(0)
  if (!item || !item.runId) return null
  const paused = item.state === 'paused'
  const error = item.state === 'error' || item.state === 'stopped'
  const audio = route + '/audio'
  const stats = data?.quality
  const trial = data?.trial
  const variants = trial?.variants
  const chosen = variants?.[side]
  async function openResult() {
    if (!data?.song || !data.take) return
    await invalidate('songs/info', 'rvc/info', 'cover/projects', 'lyrics/' + data.song)
    workspace.setState({
      coverHistory: undefined,
      songId: data.song,
      mixTake: data.take,
      coverView: 'mix',
      coverStep: 'mix',
      coverTrain: false,
    })
    notify('已打开自动翻唱的主唱版本')
  }
  return (
    <div className="autoStatus">
      <div className="mixHint">
        <strong>
          {item.text} · {variants ? variants.length + ' 个音色对比' : item.model}
        </strong>
        <div className="actions">
          {live || item.state === 'queued' ? (
            <Button disabled={q?.cancelling && live} onClick={() => change('pause', id)}>
              暂停翻唱
            </Button>
          ) : null}
          {paused && <Button onClick={() => change('resume', id)}>继续翻唱</Button>}
          {error && <Button onClick={() => change('retry', id)}>从断点重试</Button>}
          {item.state === 'queued' && q?.held && (
            <Button onClick={() => change('continue')}>继续队列</Button>
          )}
          {data?.finished && !trial && <Button onClick={openResult}>打开成品工程</Button>}
          {data?.repairRun && (
            <Button
              className="primary"
              onClick={async () => {
                await invalidate('cover/runs')
                workspace.setState({ coverHistory: 'run:' + data.repairRun })
              }}
            >
              查看修复版与对比
            </Button>
          )}
          {trial && restore && !variants && <Button onClick={() => restore(data)}>复用试唱设置</Button>}
        </div>
      </div>
      {data?.plan && (
        <ol className="autoSteps">
          {data.plan.map((step, i) => (
            <li
              key={step}
              className={
                i < (data.done?.length ?? 0) ? 'complete' : i === data.done?.length ? 'current' : ''
              }
            >
              {i < (data.done?.length ?? 0) ? '✓' : i + 1} {step}
            </li>
          ))}
        </ol>
      )}
      {live && <Meter value={item.percent} label="自动翻唱进度" />}
      {!(item.state === 'done' && data?.path) && (
        <small role={error ? 'alert' : 'status'}>
          {paused ? '已暂停，继续时会复用已完成的步骤' : item.msg}
        </small>
      )}
      {data?.notes?.map((n) => (
        <small key={n}>{n}</small>
      ))}
      {trial && (
        <div className="mixComparison">
          <small>
            试唱 {clock(trial.start)} – {clock(trial.start + trial.length)} · {modes[trial.mode]} ·{' '}
            {trial.pitch > 0 ? '+' : ''}
            {trial.pitch} 半音
            {trial.engine === 'seed' &&
              ' · Seed-VC · ' + trial.diffusion + ' 步 · 引导 ' + trial.guidance}
          </small>
          {data.finished &&
            (data.available ? (
              <>
                {!variants && <b>A · 换声　 B · 原声</b>}
                <ComparisonPlayer
                  trial={route + '/compare'}
                  instrumental={data.stats?.instrumental}
                  start={trial.start}
                  labels={variants && [...variants.map((v, i) => letter(i) + ' · ' + v.name), '原声']}
                  onSelect={selectSide}
                />
              </>
            ) : (
              <small>试唱缓存已清理，可复用设置重新试唱。</small>
            ))}
          {variants && restore && data.finished && (
            <div className="mixHint trialApply">
              {data.available ? (
                <small>
                  {chosen
                    ? '采用后可继续调节参数，整首只使用所选音色。'
                    : '原声仅供对比，请选中一个换声音色。'}
                </small>
              ) : (
                <Choice
                  label="复用试唱音色"
                  value={side}
                  onChange={selectSide}
                  options={variants.map((v, i) => [i, letter(i) + ' · ' + v.name])}
                />
              )}
              <Button
                disabled={!chosen}
                onClick={() => restore({ ...data, trial: { ...trial, ...chosen } })}
              >
                {chosen ? '采用 ' + letter(side) + ' 的试唱设置' : '采用试唱设置'}
              </Button>
            </div>
          )}
        </div>
      )}
      {data?.repair && data.song && data.take && data.finished && (
        <RepairComparison
          song={data.song}
          take={data.take}
          repair={data.repair}
          after={data.vocalCheck?.count}
        />
      )}
      {data?.path &&
        (data.available ? (
          <section className="coverResult" aria-label="翻唱成品">
            <div className="mixHint">
              <span role="status">翻唱成品</span>
              <b title={data.path}>{data.path.split(/[\\/]/).pop()}</b>
              <Button icon="folder" onClick={() => api(route + '/open', {})}>
                打开成品目录
              </Button>
            </div>
            <ResultCompare
              key={audio}
              route={route}
              song={data.song}
              check={data.vocalCheck}
              repairTake={data.finished && !data.repair && !data.repairRun ? data.take : undefined}
            />
          </section>
        ) : (
          <small role="alert">文件已移动或删除 · {data.path}</small>
        ))}
      {stats && (
        <div className="autoStats">
          <b>成品质检</b>　{stats.lufs ?? '—'} LUFS　真峰值 {stats.peak ?? '—'} dBTP　响度范围{' '}
          {stats.range ?? '—'} LU
          {stats.warnings.map((w) => (
            <small key={w}>{w}</small>
          ))}
        </div>
      )}
    </div>
  )
}

export function AutoCover({ visible, selected, songs, voices }: Props) {
  const { data: q } = useQuery({ ...queue, enabled: false })
  const { data: config } = useQuery({ ...coverInfo, enabled: visible, staleTime: 0 })
  const rvcEnabled = useCapability('rvc')
  const step = workspace((s) => s.coverStep)
  const trained = workspace((s) => s.startCoverModel)
  const history = workspace((s) => s.coverHistory)
  const [draft] = useState(() => workspace.getState().coverInput)
  const [engine, selectEngine] = useState<'seed' | 'rvc' | undefined>(() =>
    workspace.getState().startCoverModel ? 'rvc' : draft?.engine,
  )
  const [reference, selectReference] = useState(draft?.reference ?? '')
  const [listenRef, auditionRef] = useState(false)
  const [seedPitch, transpose] = useState(draft?.seedPitch ?? 0)
  const [iterations, setIterations] = useState<number | undefined>(draft?.iterations)
  const [guidance, guide] = useState(draft?.guidance ?? 0.7)
  const [job, selectJob] = useState<string | undefined>(draft?.job)
  const [existing, setExisting] = useState(draft?.existing)
  const [key, pickSong] = useState(draft?.key || '')
  const [source, setSource] = useState<Source | undefined>(draft?.source)
  const [inherit, setInherit] = useState(draft?.inherit ?? true)
  const [additional, setAdditional] = useState<string[]>(draft?.additional ?? [])
  const [overrides, customize] = useState(draft?.overrides ?? {})
  function updateSong(file: string, patch?: (typeof overrides)[string]) {
    customize((current) => {
      const next = { ...current }
      if (patch) next[file] = patch
      else delete next[file]
      return next
    })
  }
  const [listen, listenTo] = useState('')
  const [track, pickTrack] = useState(draft?.track || 0)
  const [model, pickVoice] = useState(() => workspace.getState().startCoverModel || draft?.model || '')
  const [comparisons, compare] = useState<string[]>(draft?.comparisons ?? [])
  const models = voices.voices.filter((v) => v.exists)
  const voice = model ? models.find((v) => v.model === model) : models[0]
  const { params, set: setParams, draft: tuning } = useRvcParameters(voice, draft?.tuning)
  const [mode, setMode] = useState<Mode | undefined>(draft?.mode)
  const [dry, clean] = useState(draft?.dry ?? false)
  const [autoRepair, setAutoRepair] = useState(draft?.autoRepair ?? false)
  const [loudness, setLoudness] = useState(draft?.loudness)
  const [format, setFormat] = useState(draft?.format ?? 'wav')
  const [path, setPath] = useState(draft?.path ?? '')
  const [language, lang] = useState(draft?.language ?? 'auto')
  const [submitting, submit] = useState(false)
  const [position, seek] = useState(draft?.position ?? 0)
  const [length, setLength] = useState(draft?.length ?? 10)
  useEffect(() => {
    if (source || key || existing !== undefined)
      workspace.setState({
        coverInput: {
          additional,
          inherit,
          overrides,
          source,
          track,
          existing,
          key,
          mode: mode ?? config?.config.mode,
          engine: rvcEnabled ? (engine ?? config?.config.engine) : 'seed',
          reference: reference || config?.config.voice || '',
          seedPitch,
          iterations,
          guidance,
          model: model || voice?.model || '',
          comparisons,
          tuning: tuning ?? (voice && { model: voice.model, values: params }),
          dry,
          autoRepair,
          loudness,
          format,
          path,
          language,
          position,
          length,
          job,
        },
      })
  }, [
    voice?.model,
    voice?.preset,
    config?.config,
    rvcEnabled,
    additional,
    inherit,
    overrides,
    source,
    track,
    existing,
    key,
    mode,
    engine,
    reference,
    seedPitch,
    iterations,
    guidance,
    model,
    comparisons,
    tuning,
    dry,
    autoRepair,
    loudness,
    format,
    path,
    language,
    position,
    length,
    job,
  ])
  const running = [q, ...(q?.pending ?? [])].filter((t) => t?.kind === 'cover_run')
  const tasks = [...running, ...(q?.recent ?? []).filter((t) => t.kind === 'cover_run')].filter(
    (t) => !!t?.id,
  )
  const active = tasks.find((t) => t?.id === job) ?? running[0] ?? tasks[0]
  useEffect(() => {
    if (trained) {
      selectEngine('rvc')
      pickVoice(trained)
      compare([])
    }
  }, [trained])
  const sourceStep = step === 'song'
  const voiceStep = step === 'voice'
  const resultStep = step === 'result'
  useEffect(() => {
    if (running[0]?.id && job === undefined) selectJob(running[0].id)
  }, [running[0]?.id, job])
  const pendingId = running[0]?.id
  useEffect(() => {
    if (!visible || !pendingId || source || key || existing !== undefined) return
    const ctrl = new AbortController()
    api<(Source & { track: number }) | { song: string }>(
      'cover/task-source',
      { id: pendingId },
      ctrl.signal,
    )
      .then((data) => {
        if (ctrl.signal.aborted) return
        if ('song' in data) {
          pickSong(data.song)
          setExisting(true)
        } else {
          setSource(data)
          pickTrack(data.track)
          setExisting(false)
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) notify('任务原曲无法恢复，请重新选择歌曲')
      })
    return () => ctrl.abort()
  }, [visible, pendingId, source, key, existing])
  if (!visible) return null
  const reuse = (existing ?? false) && !!songs.history.length
  const song = key ? songs.history.find((t) => t.id === key) : (selected ?? songs.history[0])
  const trialInput = reuse ? song && { song: song.id } : source && { source: source.source, track }
  const filename = reuse ? song?.source : source?.source.split(/[\\/]/).pop()
  const duration = (reuse ? song : source)?.duration || 0
  const latest = Math.max(0, Math.floor((duration - 1) * 10) / 10)
  const from = Math.min(position, latest)
  const until = Math.min(duration, from + length)
  const invalidRange = !(length >= 1 && length <= 20 && from >= 0 && from <= 86400)
  const profile = mode ?? config?.config.mode ?? 'quality'
  const seed = !rvcEnabled || (engine ?? config?.config.engine) === 'seed'
  const diffusion = iterations ?? (profile === 'quick' ? 10 : 25)
  const refId = reference || config?.config.voice || ''
  const sample = seed
    ? voices.voices.find((v) => v.reference?.id === refId)?.reference
    : voice?.reference
  const references = Object.entries(config?.voices ?? {})
  const choices: [string, string][] = seed ? references : models.map((v) => [v.model, v.name])
  const primary = seed ? refId : voice?.model
  const names = new Map(choices)
  const others = comparisons.filter((key) => key !== primary && names.has(key))
  const remaining = choices.filter(([key]) => key !== primary && !others.includes(key))
  const needsRef = seed && !config?.voices[refId]
  function adjustPitch(pitch: number) {
    if (seed) transpose(pitch)
    else setParams({ ...params, pitch })
  }
  function choosePrimary(next: string) {
    compare((items) => items.filter((key) => key !== next))
    auditionRef(false)
    if (seed) selectReference(next)
    else pickVoice(next)
  }
  function openLibrary() {
    auditionRef(false)
    return go('library', {
      rvc: !seed,
      coverPicker: seed
        ? { engine: 'seed', value: refId, apply: choosePrimary }
        : { engine: 'rvc', value: voice?.model || '', apply: choosePrimary },
    })
  }
  const missing = seed ? (config?.seedMissing ?? []) : voices.missing
  const seedIssue = missing.length
    ? 'Seed-VC 待配置 · ' + missing.join('、')
    : needsRef
      ? '请选择带主参考录音的音色'
      : !Number.isInteger(seedPitch) || Math.abs(seedPitch) > 24
        ? '升降调需为 −24 至 24 的整数半音'
        : !Number.isInteger(diffusion) || diffusion < 4 || diffusion > 50
          ? '扩散步数需为 4 到 50 的整数'
          : !(guidance >= 0 && guidance <= 1)
            ? '引导强度需在 0 到 1 之间'
            : ''
  const steps = config && (profile === 'custom' ? config.steps : null)
  const harmony = steps?.harmony ?? profile === 'quality'
  const master = steps?.master ?? profile === 'quality'
  const smart = steps?.mix ?? profile === 'quality'
  const target = loudness ?? (smart ? -14 : 0)
  const timing = steps?.timing ?? true
  const whisper = (steps?.lyrics ?? profile === 'quality') && config?.config.alignment === 'whisper'
  const batchOptions = {
    models,
    refs: config?.voices ?? {},
    rvc: rvcEnabled && !voices.missing.length,
    seed: !!config && !config.seedMissing.length,
    dry: songs.models.includes('dry'),
    harmony: songs.models.includes('harmony'),
    custom: config?.config.mode === 'custom' ? config.steps : undefined,
    whisper: config?.config.alignment === 'whisper',
  }
  const batch =
    !reuse && step === 'export'
      ? additional.map((file) =>
          batchSong(
            file,
            {
              track: 0,
              mode: profile,
              format,
              path,
              dry,
              language,
              loudness: target,
              autoRepair,
              inherit,
              ...(seed
                ? { engine: 'seed', reference: refId, pitch: seedPitch, diffusion, guidance }
                : { engine: 'rvc', model: voice?.model, ...params }),
            },
            overrides[file],
            batchOptions,
          ),
        )
      : []
  const bad = batch.findIndex((s) => s.error)
  const issue =
    (bad >= 0 ? '曲目 ' + (bad + 2) + ' · ' + batch[bad].error : '') ||
    (existing && !song ? '原分轨已移走，请返回选择歌曲' : '') ||
    (!seed && model && !voice ? '原音色已移走，请重新选择音色' : '') ||
    (seed ? seedIssue : conversionIssue(voices.missing, voice, params)) ||
    (!config
      ? '正在读取翻唱环境…'
      : !reuse && songs.missing.length
        ? '待配置 · ' + songs.missing.join('、')
        : !reuse && harmony && !songs.models.includes('harmony')
          ? '缺少和声分离模型，请先配置或选择快速模式'
          : reuse && song && running.some((t) => t?.songKey === song.id)
            ? '该分轨已有自动翻唱任务'
            : '')
  function resetTrial() {
    selectJob('')
    seek(0)
  }
  async function browse() {
    const file = await choose('source')
    if (!file) return
    const probe = await api<Probe>('probe', { source: file })
    setSource({ ...probe, source: file })
    customize((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([k]) => k.toLowerCase() !== file.toLowerCase())),
    )
    setAdditional((items) => items.filter((v) => v.toLowerCase() !== file.toLowerCase()))
    setExisting(false)
    pickTrack(0)
    resetTrial()
  }
  async function restore(data: Report) {
    const trial = data.trial
    if (!trial) return
    const target = models.find((v) => v.model === trial.model)
    if (trial.engine === 'seed') {
      if (!trial.reference || !config?.voices[trial.reference])
        return notify('原参考录音已移走，请重新选择')
    } else if (!target) return notify('试唱音色已移走，请重新关联')
    if (trial.mode === 'custom' && config?.config.mode !== 'custom')
      return notify('请先在环境配置启用自定义翻唱流程')
    if (trial.source) {
      const probe = await api<Probe>('probe', { source: trial.source })
      if (trial.track >= probe.tracks.length) return notify('原音轨已不存在')
      setSource({ ...probe, source: trial.source })
      pickTrack(trial.track)
      clean(trial.dry)
    } else {
      if (!songs.history.some((v) => v.id === data.song)) return notify('原分轨已移走')
      pickSong(data.song!)
    }
    setAdditional([])
    customize({})
    setExisting(!trial.source)
    auditionRef(false)
    setMode(trial.mode)
    compare([])
    selectEngine(trial.engine ?? 'rvc')
    if (trial.engine === 'seed') {
      selectReference(trial.reference!)
      setIterations(trial.diffusion)
      transpose(trial.pitch)
      guide(trial.guidance ?? 0.7)
    } else if (target) {
      pickVoice(target.model)
      setParams(
        {
          pitch: trial.pitch,
          indexRate: target.index
            ? (trial.indexRate ?? defaults.indexRate)
            : (target.preset?.indexRate ?? defaults.indexRate),
          protect: trial.protect ?? defaults.protect,
          rms: trial.rms ?? defaults.rms,
        },
        target.model,
      )
    }
    seek(trial.start)
    setLength(trial.length)
    workspace.setState({ coverView: 'auto' })
    stepTo('voice')
    notify('已复用试唱设置，可继续生成整首')
  }
  async function start(trial = false) {
    if (issue || (!seed && !voice)) return
    auditionRef(false)
    submit(true)
    try {
      const res = await api<{ accepted: string[] }>('cover/run', {
        additional: !trial && !reuse ? additional : undefined,
        inherit,
        overrides:
          !trial && batch.length
            ? Object.fromEntries(batch.filter((s) => s.independent).map((s) => [s.file, s.row]))
            : undefined,
        ...(reuse ? { song: song?.id } : { source: source?.source, track, dry }),
        mode: profile,
        autoRepair: !trial && master && autoRepair,
        loudness: target,
        ...(seed
          ? { engine: 'seed', reference: refId, pitch: seedPitch, diffusion, guidance }
          : { engine: 'rvc', model: voice!.model, ...params }),
        path,
        format,
        language,
        trial: trial ? { start: from, length, ...(others.length ? { others } : {}) } : undefined,
      })
      selectJob(res.accepted[0])
      await refreshQueue()
      if (!trial) stepTo('result')
      notify(
        q?.held
          ? '已加入翻唱队列，请继续队列'
          : trial
            ? '已加入片段试唱队列'
            : res.accepted.length > 1
              ? res.accepted.length + ' 首歌曲已加入队列'
              : '已加入自动翻唱队列',
      )
    } finally {
      submit(false)
    }
  }
  if (history !== undefined)
    return (
      <Archive key={history} scope={history} songs={songs.history} queueData={q} restore={restore} />
    )
  return (
    <section className="panel autoCover">
      <div className="sectionhead">
        <b>
          {sourceStep ? '选择歌曲' : voiceStep ? '音色与试唱' : resultStep ? '进度与成品' : '生成设置'}
        </b>
        <div className="actions">
          {resultStep && tasks.length > 0 && (
            <Choice
              label="翻唱任务"
              value={active?.id || ''}
              options={tasks.map((t) => [t!.id!, t!.label + ' · ' + t!.text + ' · ' + when(t!.runId!)])}
              onChange={selectJob}
            />
          )}
          {voiceStep && (
            <Button icon="library" className="plain" onClick={openLibrary}>
              打开音色库
            </Button>
          )}
          {resultStep && (
            <Button
              icon="plus"
              onClick={() => {
                workspace.setState((s) => ({
                  coverInput: undefined,
                  coverSession: s.coverSession + 1,
                  coverTrain: false,
                  startCoverModel: undefined,
                }))
                stepTo('choose')
              }}
            >
              新建翻唱
            </Button>
          )}
        </div>
      </div>
      {sourceStep && (
        <>
          <div className="mixHint">
            {' '}
            <div className="actions">
              <Button
                aria-pressed={!reuse}
                onClick={() => {
                  if (existing) resetTrial()
                  setExisting(false)
                }}
              >
                导入新歌曲
              </Button>
              <Button
                aria-pressed={reuse}
                disabled={!songs.history.length}
                onClick={() => {
                  if (!reuse) resetTrial()
                  if (!key && song) pickSong(song.id)
                  setExisting(true)
                }}
              >
                复用已有分轨
              </Button>
            </div>
            <Choice
              label="自动翻唱模式"
              value={profile}
              onChange={setMode}
              options={(['quick', 'quality', 'custom'] as Mode[])
                .filter((m) => m !== 'custom' || config?.config.mode === 'custom')
                .map((m) => [m, modes[m]])}
            />
          </div>
          <div className="autoFields">
            {' '}
            <div>
              <b>{reuse ? '歌曲分轨' : '歌曲或视频'}</b>
              {reuse ? (
                <Choice
                  label="复用分轨"
                  value={song?.id || ''}
                  options={songs.history.map((t) => [t.id, t.source + ' · ' + when(t.id)])}
                  onChange={(value) => {
                    pickSong(value)
                    resetTrial()
                  }}
                />
              ) : (
                <Button icon="sound" className="autoFile" title={source?.source} onClick={browse}>
                  <span>{source ? '更换歌曲' : '选择本地歌曲'}</span>
                </Button>
              )}
            </div>
            {!reuse && source && source.tracks.length > 1 && (
              <div>
                <b>输入音轨</b>
                <Choice
                  label="输入音轨"
                  value={track}
                  onChange={(value) => {
                    pickTrack(value)
                    resetTrial()
                  }}
                  options={source.tracks.map((t, i) => [i, t])}
                />
              </div>
            )}
          </div>
          {!reuse && songs.models.includes('dry') && (
            <Toggle label="换声前去混响" value={dry} onChange={clean} />
          )}
        </>
      )}
      {(sourceStep || voiceStep) && (
        <>
          {' '}
          {trialInput && filename && (
            <OriginalPlayer
              key={JSON.stringify(trialInput)}
              input={trialInput}
              name={filename}
              duration={duration}
              seek={(time) => {
                seek(time)
                if (sourceStep) stepTo('voice')
              }}
            />
          )}
        </>
      )}
      {sourceStep && !reuse && source && (
        <div className="coverBatch">
          <div className="mixHint">
            <Button
              icon="plus"
              onClick={async () => {
                const files = await api<string[]>('choose', { kind: 'songs' })
                const seen = new Set([source.source, ...additional].map((s) => s.toLowerCase()))
                const added = files.filter(
                  (f) => !seen.has(f.toLowerCase()) && seen.add(f.toLowerCase()),
                )
                if (added.length) setAdditional([...additional, ...added])
                else if (files.length) notify('所选歌曲都已添加')
              }}
            >
              批量添加歌曲
            </Button>
            {!!additional.length && (
              <small>
                共 {additional.length + 1} 首 ·
                试唱使用首曲。可在生成设置中逐首选择音轨、音色与输出方式。
              </small>
            )}
          </div>
          {additional.map((file) => (
            <div className="mixHint" key={file}>
              <small title={file}>{file.split(/[\\/]/).pop()}</small>
              <Button className="plain" onClick={() => listenTo(file === listen ? '' : file)}>
                {file === listen ? '收起' : '试听'}
              </Button>
              <Button
                className="plain"
                onClick={() => {
                  updateSong(file)
                  setAdditional(additional.filter((v) => v !== file))
                }}
              >
                移除
              </Button>
            </div>
          ))}
          {additional.includes(listen) && (
            <OriginalPlayer
              key={listen}
              name={listen.split(/[\\/]/).pop()!}
              input={{ source: listen, track: overrides[listen]?.track ?? 0 }}
            />
          )}
        </div>
      )}
      {sourceStep && <NextStep label="音色与试唱" step="voice" disabled={!trialInput} />}
      {voiceStep && (
        <>
          <div className="autoFields">
            {' '}
            <div>
              <b>换声引擎</b>
              <Choice
                label="自动翻唱引擎"
                disabled={!rvcEnabled}
                value={seed ? 'seed' : 'rvc'}
                onChange={(next) => {
                  selectEngine(next)
                  compare([])
                  auditionRef(false)
                }}
                options={[
                  ['seed', 'Seed-VC · 参考音频'],
                  ['rvc', 'RVC · 角色模型'],
                ]}
              />
            </div>
            <div>
              <b>{seed ? '参考音色' : '目标音色'}</b>
              {seed ? (
                <Choice
                  label="试唱和翻唱参考音色"
                  value={refId}
                  onChange={choosePrimary}
                  options={references}
                />
              ) : (
                <Choice
                  label="自动翻唱音色"
                  value={voice?.model || ''}
                  onChange={choosePrimary}
                  options={models.map((v) => [v.model, v.name])}
                />
              )}
            </div>
            <Numeric
              label="升降调（半音）"
              value={seed ? seedPitch : params.pitch}
              min={-24}
              max={24}
              step={1}
              onChange={adjustPitch}
            />
          </div>
          {seed ? (
            <>
              <div className="mixHint">
                <small>使用主参考录音的前 12 秒，保留原唱音高走势。可单独调整升降调。</small>
                {!needsRef && (
                  <Button onClick={() => auditionRef(!listenRef)}>
                    {listenRef ? '收起参考录音' : '试听参考录音'}
                  </Button>
                )}
              </div>
              {listenRef && !needsRef && (
                <AudioPlayer
                  key={sample?.revision || refId}
                  path={referenceAudio(refId, sample?.revision)}
                  end={12}
                  auto
                />
              )}
              <details className="autoParams">
                <summary>
                  Seed-VC 参数 · {diffusion} 步 · 引导 {guidance}
                </summary>
                <div className="rvcControls">
                  <Numeric
                    label="扩散步数"
                    min={4}
                    max={50}
                    step={1}
                    value={diffusion}
                    onChange={setIterations}
                  />
                  <Numeric
                    label="引导强度"
                    min={0}
                    max={1}
                    step={0.05}
                    value={guidance}
                    onChange={guide}
                  />
                  <Button
                    className="plain"
                    onClick={() => {
                      setIterations(undefined)
                      guide(0.7)
                    }}
                  >
                    跟随模式
                  </Button>
                </div>
              </details>
            </>
          ) : (
            voice && (
              <>
                {sample && (
                  <>
                    <div className="mixHint">
                      <small>
                        参考录音 · {sample.duration.toFixed(2)} 秒 · 中位音高 {sample.pitch.median} Hz
                      </small>
                      <Button onClick={() => auditionRef(!listenRef)}>
                        {listenRef ? '收起参考录音' : '试听参考录音'}
                      </Button>
                    </div>
                    {listenRef && (
                      <AudioPlayer
                        key={sample.revision}
                        path={referenceAudio(sample.id, sample.revision)}
                        auto
                      />
                    )}
                  </>
                )}
                <details className="autoParams">
                  <summary>
                    换声参数 ·{' '}
                    {params === voice.preset
                      ? '已使用音色预设'
                      : params === defaults
                        ? '系统默认'
                        : '本次调整'}
                  </summary>
                  <RvcControls active={voice} params={params} set={setParams} hidePitch />
                  <RvcPreset active={voice} params={params} set={setParams} />
                </details>
              </>
            )
          )}

          {duration > 0 && (
            <div className="autoTrial">
              <div className="mixHint">
                <b>片段试唱</b>
                <small>
                  {duration < 1
                    ? '音频不足 1 秒'
                    : invalidRange
                      ? '请填写有效起点和 1 至 20 秒的时长'
                      : clock(from) + ' – ' + clock(until) + ' · 可带伴奏试听，保留最近 10 次'}
                </small>
                <Button
                  disabled={!!issue || submitting || duration < 1 || invalidRange}
                  onClick={() => start(true)}
                >
                  {others.length ? '生成 ' + (1 + others.length) + ' 个试唱' : '生成试唱'}
                </Button>
              </div>
              <div className="mixListenRow">
                <Numeric
                  label="起点（秒）"
                  min={0}
                  max={latest}
                  step={0.1}
                  value={from}
                  onChange={seek}
                />
                <input
                  type="range"
                  aria-label="试唱起点"
                  min={0}
                  max={latest}
                  step={0.1}
                  value={Number.isFinite(from) ? from : 0}
                  onChange={(e) => seek(e.target.valueAsNumber)}
                />
                <Numeric
                  label="时长（秒）"
                  min={1}
                  max={20}
                  step={0.1}
                  value={length}
                  onChange={setLength}
                />
              </div>
              {trialInput && duration >= 1 && (
                <TrialPicker
                  key={JSON.stringify([trialInput, length])}
                  input={trialInput}
                  target={
                    primary && names.has(primary)
                      ? {
                          id: primary,
                          name: names.get(primary)!,
                          seed,
                          pitch: seed ? seedPitch : params.pitch,
                          apply: adjustPitch,
                        }
                      : undefined
                  }
                  from={from}
                  length={length}
                  seek={seek}
                  disabled={invalidRange || submitting}
                />
              )}
              {primary && names.has(primary) && choices.length > 1 && (
                <div className="trialVoices">
                  <b>对比音色</b>
                  {others.length > 0 && <span>A · {names.get(primary)}</span>}
                  {others.map((key, i) => (
                    <Button
                      key={key}
                      className="plain"
                      icon="close"
                      aria-label={'移除对比音色 ' + names.get(key)}
                      onClick={() => compare(others.filter((v) => v !== key))}
                    >
                      {letter(i + 1)} · {names.get(key)}
                    </Button>
                  ))}
                  {others.length < 3 && remaining.length > 0 && (
                    <Choice
                      label="添加对比音色"
                      value=""
                      options={[['', '添加对比音色'], ...remaining]}
                      onChange={(value) => {
                        if (value) compare([...others, value])
                      }}
                    />
                  )}
                  <small>
                    {others.length
                      ? '各音色共用本次参数，依次换声。整首只使用上方选中的音色。'
                      : '最多对比 4 个音色，播放时可随时切换。'}
                  </small>
                </div>
              )}
            </div>
          )}

          {issue && <small role="status">{issue}</small>}
        </>
      )}
      {step === 'export' && (
        <>
          <div className="flowSummary">
            <b>{filename || '尚未选择歌曲'}</b>
            <small>
              {seed ? 'Seed-VC' : 'RVC'} · {primary && names.get(primary)} ·{' '}
              {seed ? seedPitch : params.pitch} 半音 · {modes[profile]}
            </small>
          </div>
          <div className="autoFields">
            {' '}
            <div>
              <b>输出格式</b>
              <Choice
                label="自动导出格式"
                value={format}
                options={[
                  ['wav', 'WAV · 24 bit'],
                  ['flac', 'FLAC · 24 bit'],
                  ['mp3', 'MP3 · 320 kbps'],
                ]}
                onChange={setFormat}
              />
            </div>
            <div>
              <b>目标响度</b>
              <MixLoudness value={target} onChange={setLoudness} />
            </div>
            {whisper && (
              <div>
                <b>歌词识别</b>
                <Choice
                  label="自动识别语言"
                  value={language}
                  options={[
                    ['auto', '自动检测'],
                    ['ja', '日语'],
                    ['zh', '中文'],
                    ['en', '英语'],
                  ]}
                  onChange={lang}
                />
              </div>
            )}
          </div>
          <div className="mixHint">
            <small>{path || '成品保存在应用数据目录，可在完成后打开。'}</small>
            <div className="actions">
              {path && (
                <Button className="plain" onClick={() => setPath('')}>
                  恢复默认目录
                </Button>
              )}
              <Button
                onClick={async () => {
                  const p = await choose('out')
                  if (p) setPath(p)
                }}
              >
                选择成品目录
              </Button>
            </div>
          </div>
          {format !== 'wav' && (
            <Toggle label="继承原曲信息、封面和歌词" value={inherit} onChange={setInherit} />
          )}
          {!!batch.length && <BatchSettings songs={batch} options={batchOptions} save={updateSong} />}
          {(smart || target !== 0) && (
            <small>
              {smart && '按演唱段自动平衡主唱、伴奏和和声。'}
              {target !== 0 && '按整曲统一响度，优先将真峰值控制在 −1 dBTP 以内。'}
            </small>
          )}
          {master && (
            <div className="mixHint">
              <Toggle label="质检后自动修复异常片段" value={autoRepair} onChange={setAutoRepair} />
              <small>发现异常时额外换声一次，保留原版和修复版供对比。</small>
            </div>
          )}
          <ol className="autoSteps">
            {[
              reuse ? '复用分轨' : harmony ? '分离主唱与和声' : '分离人声与伴奏',
              whisper ? '补缺失歌词' : '',
              seed ? 'Seed-VC 换声' : 'RVC 换声',
              smart ? (timing ? '对齐与智能混音' : '智能混音') : timing ? '时间校准' : '准备混音',
              '混音导出',
              master ? '成品质检' : '',
              master && autoRepair ? '异常片段修复' : '',
            ]
              .filter(Boolean)
              .map((v, i) => (
                <li key={v}>
                  {i + 1} {v}
                </li>
              ))}
          </ol>
          <div className="mixHint">
            <small>{issue || '保留原和声和已有歌词，每次生成独立的主唱版本。'}</small>
            {issue &&
              (missing.length > 0 ||
                (!seed && !voice) ||
                (!reuse &&
                  (songs.missing.length > 0 || (harmony && !songs.models.includes('harmony'))))) && (
                <Button onClick={() => go('setup', { setupTab: 'cover' })}>配置翻唱环境</Button>
              )}
            <Button
              className="primary"
              disabled={!!issue || !config || submitting || !(reuse ? song : source)}
              onClick={() => start()}
            >
              {!reuse && additional.length
                ? '开始批量翻唱 · ' + (additional.length + 1) + ' 首'
                : '开始自动翻唱'}
            </Button>
          </div>
        </>
      )}
      {active?.id &&
        (resultStep || (voiceStep && job === active.id && active.label?.includes('试唱'))) && (
          <RunStatus key={active.id} id={active.id} restore={!submitting ? restore : undefined} />
        )}
      {resultStep && !active && <p>暂无翻唱记录</p>}
      {voiceStep && (
        <NextStep label="生成设置" step="export" disabled={!!issue || !trialInput || submitting} />
      )}
    </section>
  )
}
