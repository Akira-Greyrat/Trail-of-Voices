import { memo, useRef, useState, useMemo, useEffect, type PointerEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button, Choice, ErrorView } from '../components/ui'
import { ContextMenu, type Point as MenuPoint } from '../components/ContextMenu'
import { api } from '../services/api'
import { notify } from '../stores/workspace'
import {
  clamp,
  ms,
  full,
  dragGroup,
  spliceLanes,
  snapShift,
  zoomOrigin,
  graduations,
  type Track,
  type Timeline,
  type Lane,
  type Handle,
} from './timelineTools'
export type { Timeline } from './timelineTools'
import type { RvcResult } from '../services/types'
import { PatchControls } from './SongLyrics'
import { alternatives, regionLabel, sourceRange, voiceRegions, visibleRegions } from './voiceRegions'
import type { MixDraft } from './SongMixer'
import './mixTimeline.css'

const names = { voice: '主唱', instrumental: '伴奏', backing: '和声' }
const emptyLane: Lane = {}
const emptyTimeline: Timeline = {}
type Wave = { peaks: number[]; step: number }
type Mode = '选区' | '移动' | '音量包络'
type Props = {
  lead?: RvcResult
  history: RvcResult[]
  adopt: (id: string) => void
  mix: MixDraft
  params: { song: string; take: string; backingTake: string }
  tracks: Track[]
  duration: number
  disabled: boolean
  matching: boolean
  toggleMute: (track: Track) => void
  gain: (track: Track, db: number) => void
  save: (timeline: Timeline, field?: string) => void
  undo?: () => void
  redo?: () => void
  stopOther: () => void
  otherPlaying: boolean
}
const y = (db: number) => 6 + ((12 - db) * 88) / 72
const Waveform = memo(function Waveform({
  lane,
  wave,
  from,
  span,
  duration,
  offset,
  showPoints,
}: {
  lane: Lane
  wave: Wave
  from: number
  span: number
  duration: number
  offset: number
  showPoints: boolean
}) {
  const clips = lane.clips ?? full(duration)
  const x = (time: number) => ((time - from) * 1200) / span
  const path = useMemo(() => {
    let d = ''
    const { step, peaks } = wave
    for (const c of lane.clips ?? full(duration)) {
      const left = Math.max(0, Math.ceil(x(c.start)))
      const right = Math.min(1200, Math.ceil(x(c.end)))
      for (let i = left; i < right; i += 2) {
        const at = (from + (i * span) / 1200 - c.start + c.source - offset) / step
        let high = 0
        for (let j = Math.floor(at); j < at + span / 600 / step; j++)
          high = Math.max(high, peaks[j] ?? 0)
        const h = Math.round(42 * Math.sqrt(high / 255))
        if (h) d += 'M' + i + ' ' + (50 - h) + 'v' + 2 * h
      }
    }
    return d
  }, [lane.clips, wave, from, span, duration, offset])
  const points = lane.points ?? []
  const line = [
    ...(points[0]?.time === 0 ? [] : [{ time: 0, db: 0 }]),
    ...points,
    ...(points.at(-1)?.time === duration ? [] : [{ time: duration, db: 0 }]),
  ]
  return (
    <>
      <svg viewBox="0 0 1200 100" preserveAspectRatio="none" aria-hidden="true">
        {clips.map((c, i) => (
          <rect key={i} x={x(c.start)} width={Math.max(0, x(c.end) - x(c.start))} y="1" height="98" />
        ))}
        <path d={path} fill="none" stroke="currentColor" strokeWidth="1.6" />
        {clips.map((c, i) => (
          <line
            key={i}
            x1={x(c.start)}
            x2={x(c.start)}
            y1="0"
            y2="100"
            stroke="var(--soft)"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {(showPoints || points.length > 0) && (
          <polyline
            fill="none"
            points={line.map((p) => x(p.time) + ',' + y(p.db)).join(' ')}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {points.map((p, i) => (
        <i className="gainPoint" key={i} style={{ left: x(p.time) / 12 + '%', top: y(p.db) + '%' }} />
      ))}
    </>
  )
})

export function MixTimeline({
  lead,
  history,
  adopt,
  mix,
  tracks,
  params,
  duration: seconds,
  save,
  gain,
  toggleMute,
  undo,
  redo,
  disabled,
  matching,
  stopOther,
  otherPlaying,
}: Props) {
  const [menu, showMenu] = useState<MenuPoint>()
  const more = useRef<HTMLSpanElement>(null)
  const close = () => showMenu(undefined)
  const duration = Math.max(0.001, ms(seconds))
  const [mode, setMode] = useState<Mode>('选区')
  const [editing, editVoice] = useState(false)
  const [candidate, selectCandidate] = useState('')
  const [active, select] = useState<Track>('voice')
  const [range, setRange] = useState([0, 0])
  const [a, b] = range
  const [zoom, scale] = useState(1)
  const [scroll, pan] = useState(0)
  const span = duration / zoom
  const from = clamp(scroll, 0, duration - span)
  const ratio = (t: number) => ((t - from) / span) * 100 + '%'
  const [draft, show] = useState<Timeline>()
  const [snap, setSnap] = useState(true)
  const [link, setLink] = useState(false)
  const [solo, setSolo] = useState<Track>()
  const [guide, mark] = useState<number>()
  const [expanded, expand] = useState(false)
  const [help, showHelp] = useState(false)
  const [width, setWidth] = useState(700)
  const surface = useRef<HTMLElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [hover, inspect] = useState<number>()
  const beforeDrag = useRef(range)
  const linked = link && mode !== '音量包络'
  const soloTrack = solo && tracks.includes(solo) && !mix.muted[solo] ? solo : undefined
  const displayed = draft ?? mix.timeline ?? {}
  const lanes = tracks.map((t) => displayed[t] ?? emptyLane)
  const tickMarks = useMemo(() => graduations(from, span, width), [from, span, width])
  const [point, focusPoint] = useState<number>()
  const [audio, play] = useState<{
    body: typeof params & { start: number; previewEnd: number }
    key: number
  }>()
  const [position, seek] = useState(0)
  useEffect(() => {
    play(undefined)
  }, [mix])
  useEffect(() => {
    if (otherPlaying) play(undefined)
  }, [otherPlaying])
  const playing = audio && audio.body.start + position
  const timeline = mix.timeline ?? emptyTimeline
  const lane = displayed[active] ?? emptyLane
  const activeOffset =
    active === 'voice' ? mix.levels.offset : active === 'backing' ? mix.levels.backingOffset : 0
  const selected = point === undefined ? undefined : lane.points?.[point]

  const maxZoom = Math.max(1, Math.min(128, Math.floor(duration / 1.5)))
  const { song, take } = params
  const voiceClips = displayed.voice?.clips
  const pieces = useMemo(() => voiceClips ?? full(duration), [voiceClips, duration])
  const regions = useMemo(
    () => (lead ? voiceRegions(history, lead, pieces, duration, mix.levels.offset) : []),
    [lead, history, pieces, duration, mix.levels.offset],
  )
  const source = sourceRange(pieces, a, b)
  const variants = useMemo(
    () => (lead && editing ? alternatives(history, lead, pieces, mix.levels.offset) : []),
    [lead, editing, history, pieces, mix.levels.offset],
  )
  const variant = variants.find((r) => r.voice.id === candidate && r.start === a && r.end === b)
  const currentVoice = regions.find((r) => r.start <= a && a < r.end)
  function chooseRegion(r: (typeof regions)[number], alternative = false) {
    selectCandidate(alternative ? r.voice.id : '')
    select('voice')
    focusPoint(undefined)
    setMode('选区')
    editVoice(true)
    setRange([r.start, r.end])
    play(undefined)
    const length = r.end - r.start
    const factor =
      length < span * 0.1 || length > span
        ? clamp(Math.floor(duration / (length * 1.5)), 1, maxZoom)
        : zoom
    scale(factor)
    const width = duration / factor
    if (factor !== zoom || r.start < from || r.end > from + span)
      pan(clamp((r.start + r.end - width) / 2, 0, duration - width))
  }
  const regionIssue =
    active !== 'voice' || b <= a
      ? '请在主唱波形上拖选一段，或点击音色条。'
      : !source
        ? '选区经过空白或不连续的片段，请分开处理。'
        : ms(b - a) < 0.1 || ms(b - a) > 60
          ? '请选取 0.1 至 60 秒的人声。'
          : mix.muted.voice
            ? '请先取消主唱静音。'
            : ''
  const backingTake = tracks.includes('backing') ? mix.backingTake : ''
  const harmony = history.find((v) => v.id === backingTake)?.harmonyRegions
  const waves = useQuery({
    queryKey: ['mix/waves', song, take, backingTake],
    queryFn: ({ signal }) =>
      api<Partial<Record<Track, Wave>>>('mix/waves', { song, take, backingTake }, signal),
    staleTime: Infinity,
    gcTime: 60000,
    retry: false,
  })
  const drag = useRef<((e: PointerEvent, done: boolean) => void) | null>(null)
  function update(track: Track, next: Lane, field?: string) {
    const data = { ...timeline }
    if (next.clips || next.points?.length) data[track] = next
    else delete data[track]
    play(undefined)
    save(data, field)
  }
  function zoomTo(next: number, anchor?: number, fraction?: number) {
    const z = clamp(next, 1, maxZoom)
    const focus = playing ?? a
    const pivot = anchor ?? (focus >= from && focus <= from + span ? focus : from + span / 2)
    pan(zoomOrigin(pivot, fraction ?? (pivot - from) / span, duration, z))
    scale(z)
    inspect(undefined)
  }
  function fitSelection() {
    if (b <= a) return
    zoomTo(duration / ((b - a) * 1.14), (a + b) / 2, 0.5)
  }
  useEffect(() => {
    const el = ruler.current
    if (!el) return
    const measure = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    measure.observe(el)
    return () => measure.disconnect()
  }, [])
  useEffect(() => {
    const el = viewport.current
    if (!el) return
    function wheel(e: WheelEvent) {
      const box = ruler.current?.getBoundingClientRect()
      if (!box || e.clientX < box.left || drag.current) return
      const fraction = clamp((e.clientX - box.left) / box.width, 0, 1)
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomTo(
          zoom * 2 ** (-clamp(e.deltaY * (e.deltaMode ? 32 : 1), -240, 240) / 240),
          from + span * fraction,
          fraction,
        )
      } else if (zoom > 1 && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
        e.preventDefault()
        inspect(undefined)
        pan(
          clamp(
            from + ((e.deltaX || e.deltaY) * (e.deltaMode ? 32 : 1) * span) / box.width,
            0,
            duration - span,
          ),
        )
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [zoom, from, duration])
  function cancelDrag() {
    if (drag.current) setRange(beforeDrag.current)
    drag.current = null
    show(undefined)
    mark(undefined)
    inspect(undefined)
  }
  function changeMode(next: Mode) {
    cancelDrag()
    setMode(next)
    if (next !== '选区') editVoice(false)
    focusPoint(undefined)
  }
  function anchors(exclude?: Track[]) {
    return [
      0,
      duration,
      ...tracks.flatMap((t) =>
        exclude?.includes(t) ? [] : (timeline[t]?.clips ?? []).flatMap((c) => [c.start, c.end]),
      ),
      ...regions.flatMap((r) => [r.start, r.end]),
      ...tickMarks.filter((t) => t.major).map((t) => t.time),
    ]
  }
  function begin(event: PointerEvent<HTMLDivElement>, track: Track, ruler = false) {
    if ((event.button !== 0 && event.button !== 1) || drag.current) return
    surface.current?.focus({ preventScroll: true })
    beforeDrag.current = range
    inspect(undefined)
    if (event.button === 1) {
      event.preventDefault()
      const x = event.clientX
      drag.current = (e) => pan(clamp(from + ((x - e.clientX) * span) / width, 0, duration - span))
      event.currentTarget.setPointerCapture(event.pointerId)
      return
    }
    const box = event.currentTarget.getBoundingClientRect()
    const time = (e: PointerEvent) =>
      clamp(ms(from + ((e.clientX - box.left) / box.width) * span), 0, duration)
    const threshold = (6 * span) / box.width
    const snapping = anchors()
    const locate = (e: PointerEvent) => {
      const at = time(e)
      if (!snap || e.altKey) {
        mark(undefined)
        return at
      }
      const { guide } = snapShift([at], snapping, threshold)
      mark(guide)
      return guide ?? at
    }
    const first = mode === '选区' || ruler ? locate(event) : time(event)
    selectCandidate('')
    const base = timeline[track] ?? {}
    const pieces = base.clips ?? full(duration)
    const points = base.points ?? []
    select(track)
    if (track !== 'voice') editVoice(false)
    focusPoint(undefined)
    play(undefined)
    if (mode === '音量包络' && !ruler) {
      const index = points.findIndex(
        (p) =>
          (Math.abs(p.time - first) * box.width) / span <= 9 &&
          Math.abs((y(p.db) / 100) * box.height - (event.clientY - box.top)) <= 10,
      )
      const insert = index < 0
      if (insert && points.length >= 512) return
      const slot = insert ? points.filter((p) => p.time < first).length : index
      const rest = points.filter((_, i) => i !== index)
      const min = slot === 0 ? 0 : ms(rest[slot - 1].time + 0.001)
      const max = slot === rest.length ? duration : ms(rest[slot].time - 0.001)
      if (max < min) return
      focusPoint(slot)
      drag.current = (e, done) => {
        const click = !insert && Math.hypot(event.clientX - e.clientX, event.clientY - e.clientY) < 3
        const t = click ? points[index].time : clamp(time(e), min, max)
        const db = click
          ? points[index].db
          : clamp(
              Math.round(2 * (12 - ((((e.clientY - box.top) / box.height) * 100 - 6) * 72) / 88)) / 2,
              -60,
              12,
            )
        const next = { ...base, points: [...rest.slice(0, slot), { time: t, db }, ...rest.slice(slot)] }
        setRange([t, t])
        if (done) {
          if (!click) update(track, next)
        } else show({ ...timeline, [track]: next })
      }
    } else if (mode === '移动' && !ruler) {
      const handle = (event.target as HTMLElement).closest<HTMLElement>('[data-trim]')
      const i = handle
        ? Number(handle.dataset.index)
        : pieces.findIndex((c) => c.start <= first && c.end > first)
      if (i < 0) return
      const c = pieces[i]
      const group = linked ? tracks : [track]
      const handleType: Handle = handle?.dataset.trim === 'left' ? 'left' : handle ? 'right' : 'move'
      const shift = dragGroup(timeline, group, duration, c, handleType)
      if (!shift) {
        notify('各轨片段边界不同，请先关闭联动或对齐分割点')
        return
      }
      const stops = [
        ...anchors(group),
        a,
        b,
        ...pieces.filter((v) => v !== c).flatMap((v) => [v.start, v.end]),
      ]
      const edges =
        handleType === 'move' ? [c.start, c.end] : [c[handleType === 'left' ? 'start' : 'end']]
      drag.current = (e, done) => {
        const raw = ((e.clientX - event.clientX) * span) / box.width
        const adjustment = snapShift(
          edges.map((t) => t + raw),
          stops,
          snap && !e.altKey && Math.abs(raw) > 0.0001 ? threshold : 0,
        )
        const result = shift(raw + adjustment.shift)
        mark(ms(raw + adjustment.shift) === result.delta ? adjustment.guide : undefined)
        setRange([result.start, result.end])
        if (done) {
          if (result.delta) save(result.next)
        } else show(result.next)
      }
    } else {
      drag.current = (e) => {
        const t = Math.abs(e.clientX - event.clientX) < 3 ? first : locate(e)
        setRange([Math.min(first, t), Math.max(first, t)])
      }
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current(event, false)
  }
  const events = {
    onPointerMove: (e: PointerEvent) => {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) drag.current?.(e, false)
    },
    onPointerUp: (e: PointerEvent) => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
      drag.current?.(e, true)
      drag.current = null
      show(undefined)
      mark(undefined)
    },
    onPointerCancel: cancelDrag,
    onLostPointerCapture: cancelDrag,
  }
  const end = Math.min(a + 20, b > a ? b : duration)
  function audition(id: string) {
    stopOther()
    seek(0)
    play({
      key: Date.now(),
      body: {
        ...params,
        backingTake: soloTrack && soloTrack !== 'backing' ? '' : params.backingTake,
        ...(soloTrack
          ? Object.fromEntries(tracks.filter((t) => t !== soloTrack).map((t) => [t, null]))
          : {}),
        take: id,
        start: a,
        previewEnd: end,
      },
    })
  }
  const { splitEdit, cutEdit } = useMemo(() => {
    const targets = linked ? tracks : [active]
    return {
      splitEdit: spliceLanes(timeline, targets, duration, a),
      cutEdit: b > a ? spliceLanes(timeline, targets, duration, a, b) : undefined,
    }
  }, [timeline, linked, tracks, active, duration, a, b])
  function apply(next?: Timeline) {
    close()
    if (!next) return
    focusPoint(undefined)
    play(undefined)
    save(next)
  }
  function deletePoint() {
    close()
    update(active, { ...lane, points: lane.points?.filter((_, i) => i !== point) })
    focusPoint(undefined)
  }
  const canPlay = !!waves.data && !disabled && end - a >= 0.05
  function togglePlay() {
    if (audio) play(undefined)
    else if (canPlay) audition(take)
  }
  function shortcut(e: React.KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || menu) return
    if (
      e.target !== surface.current &&
      (!(e.target instanceof Element) || !e.target.closest('.mtToolbar button') || e.key === ' ')
    )
      return
    const key = e.key.toLowerCase()
    if (e.repeat && !key.startsWith('arrow')) return
    if (key === 'escape') {
      if (drag.current) cancelDrag()
      else if (audio) play(undefined)
      else if (help) showHelp(false)
      else if (expanded) expand(false)
      else {
        setRange([a, a])
        focusPoint(undefined)
      }
    } else if (drag.current) return
    else if (key === '?') showHelp(!help)
    else if (key === ' ') togglePlay()
    else if (key === 's') apply(splitEdit)
    else if (key === 'delete') selected ? deletePoint() : apply(cutEdit)
    else if (key === 'v') changeMode('选区')
    else if (key === 'm') changeMode('移动')
    else if (key === 'g') changeMode('音量包络')
    else if (key === 'f') fitSelection()
    else if (key === '0') zoomTo(1)
    else if (key === '+' || key === '=') zoomTo(zoom * 2)
    else if (key === '-') zoomTo(zoom / 2)
    else if (key === 'arrowleft' || key === 'arrowright') {
      const dir = key === 'arrowleft' ? -1 : 1
      const t = clamp(ms((dir < 0 ? a : b) + dir * (e.shiftKey ? 0.1 : 0.01)), 0, duration)
      setRange([t, t])
      play(undefined)
      focusPoint(undefined)
      if (t < from || t > from + span) pan(clamp(t - span / 2, 0, duration - span))
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <section
      className="panel mixTimeline"
      aria-label="多轨时间轴"
      ref={surface}
      tabIndex={0}
      onKeyDown={shortcut}
      data-large={expanded}
    >
      <div className="mtBar mtToolbar">
        <div className="mtControls mtTools">
          {(['选区', '移动', '音量包络'] as Mode[]).map((m, i) => (
            <Button
              key={m}
              title={['拖选时间范围 · V', '拖动片段移动，两端修剪 · M', '添加或拖动增益点 · G'][i]}
              aria-pressed={mode === m}
              onClick={() => changeMode(m)}
            >
              {m}
            </Button>
          ))}
        </div>
        <div className="mtControls mtActions">
          <Button
            icon="undo"
            aria-label="撤销混音"
            title="撤销混音 · Ctrl+Z"
            disabled={!undo}
            onClick={undo}
          />
          <Button
            icon="redo"
            aria-label="重做混音"
            title="重做混音 · Ctrl+Y"
            disabled={!redo}
            onClick={redo}
          />
          <Button
            icon="cut"
            aria-label="在光标处分割"
            title="在光标处分割 · S"
            disabled={!splitEdit}
            onClick={() => apply(splitEdit)}
          />
          <Button
            icon="magnet"
            aria-label="磁性吸附"
            aria-pressed={snap}
            title="吸附片段边界与主刻度 · 按住 Alt 暂停"
            onClick={() => setSnap(!snap)}
          />
          <Button
            title="同步分割、剪掉选区或移动边界一致的片段"
            disabled={mode === '音量包络'}
            aria-pressed={linked}
            onClick={() => setLink(!link)}
          >
            联动
          </Button>
        </div>
        <div className="mtControls mtZoom">
          <Button
            aria-label="缩小时间轴"
            title="缩小 · −"
            disabled={zoom <= 1}
            onClick={() => zoomTo(zoom / 2)}
          >
            −
          </Button>
          <Button title="显示整首歌曲 · 0" onClick={() => zoomTo(1)}>
            {zoom === 1 ? '全曲' : +zoom.toFixed(1) + '×'}
          </Button>
          <Button
            aria-label="放大时间轴"
            title="放大 · + 或 Ctrl + 滚轮"
            disabled={zoom >= maxZoom}
            onClick={() => zoomTo(zoom * 2)}
          >
            ＋
          </Button>
          <Button
            icon="fit"
            aria-label="适配选区"
            title="放大到选区 · F"
            disabled={b <= a}
            onClick={fitSelection}
          />
        </div>
      </div>
      {waves.error ? (
        <ErrorView error={waves.error} />
      ) : !waves.data ? (
        <small role="status">正在读取分轨波形…</small>
      ) : null}
      <div
        className="mtTracks"
        ref={viewport}
        onPointerMove={(e) => {
          if (drag.current || !ruler.current) return
          if ((e.target as Element).closest('.mtOverview')) return inspect(undefined)
          const rect = ruler.current.getBoundingClientRect()
          const frac = (e.clientX - rect.left) / rect.width
          inspect(frac < 0 || frac > 1 ? undefined : ms(from + frac * span))
        }}
        onPointerLeave={() => inspect(undefined)}
      >
        <button
          type="button"
          className="mtTime"
          title="切换轨道高度"
          aria-pressed={expanded}
          aria-label="加高轨道"
          onClick={() => expand(!expanded)}
        >
          {clock(playing ?? a)} <span>{expanded ? '−' : '＋'}</span>
        </button>
        <div className="mtRuler" ref={ruler} onPointerDown={(e) => begin(e, active, true)} {...events}>
          {tickMarks.map(({ time, major }) => (
            <i key={time} data-major={major} style={{ left: ratio(time) }}>
              {major && ((from + span - time) * width) / span > 54 ? (
                <b>{clock(time).replace(/\.00$/, '')}</b>
              ) : null}
            </i>
          ))}
          {b > a && (
            <span className="mtRange" style={{ left: ratio(a), width: ((b - a) / span) * 100 + '%' }} />
          )}
          <span className="mtHead" style={{ left: ratio(playing ?? a) }} />
          {(guide ?? hover) !== undefined && (
            <span
              className="mtTip"
              style={{ left: 'clamp(32px,' + ratio((guide ?? hover)!) + ', calc(100% - 32px))' }}
            >
              {clock((guide ?? hover)!)}
            </span>
          )}
        </div>
        {lead && (editing || regions.length > 1 || !!lead.patch || !!lead.singers) && (
          <>
            <button
              type="button"
              className="mtLabel"
              aria-pressed={editing}
              onClick={() => {
                select('voice')
                setMode('选区')
                editVoice(!editing)
                focusPoint(undefined)
              }}
            >
              音色
            </button>
            <div className="mtRegions">
              {regions.map((r, i) => {
                const left = Math.max(from, r.start),
                  right = Math.min(from + span, r.end)
                if (right <= left) return null
                const label = regionLabel(r)
                const text = label + ' · ' + clock(r.start) + ' – ' + clock(r.end)
                return (
                  <button
                    type="button"
                    key={i}
                    title={text}
                    aria-label={'选择音色段 ' + text}
                    data-engine={
                      r.chorus
                        ? 'chorus'
                        : r.original
                          ? 'original'
                          : r.voice.engine === 'seed'
                            ? 'seed'
                            : r.voice.patch
                              ? 'patch'
                              : 'rvc'
                    }
                    aria-pressed={active === 'voice' && b > a && r.start < b && r.end > a}
                    style={{ left: ratio(left), width: ((right - left) / span) * 100 + '%' }}
                    onClick={() => chooseRegion(r)}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </>
        )}
        {tracks.map((track, index) => {
          const current = active === track
          const data = lanes[index]
          const wave = waves.data?.[track]
          const offset =
            (track === 'voice'
              ? mix.levels.offset
              : track === 'backing'
                ? mix.levels.backingOffset
                : 0) / 1000
          return (
            <div key={track} className="mtRow" data-track={track}>
              <div className="mtStrip" data-active={current}>
                <button
                  type="button"
                  className="mtName"
                  aria-pressed={current}
                  onClick={() => {
                    select(track)
                    if (track !== 'voice') editVoice(false)
                    focusPoint(undefined)
                    surface.current?.focus({ preventScroll: true })
                  }}
                >
                  <b>{names[track]}</b>
                </button>
                <label className="mtGain">
                  <input
                    type="number"
                    key={mix.levels[track]}
                    defaultValue={mix.levels[track]}
                    min={-36}
                    max={12}
                    step={0.5}
                    aria-label={names[track] + '增益数值'}
                    disabled={matching && track === 'voice'}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={(e) => {
                      const input = e.currentTarget
                      const v = input.valueAsNumber
                      const db = Number.isFinite(v)
                        ? clamp(Math.round(v * 2) / 2, -36, 12)
                        : mix.levels[track]
                      input.value = String(db)
                      if (db !== mix.levels[track]) gain(track, db)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') e.currentTarget.value = String(mix.levels[track])
                      if (e.key === 'Escape' || e.key === 'Enter') {
                        e.preventDefault()
                        e.stopPropagation()
                        e.currentTarget.blur()
                      }
                    }}
                  />{' '}
                  dB
                </label>
                <div className="mtSwitches">
                  <Button
                    aria-label={names[track] + '静音'}
                    title="静音 · 影响混音与导出"
                    aria-pressed={mix.muted[track]}
                    onClick={() => {
                      if (solo === track) setSolo(undefined)
                      toggleMute(track)
                    }}
                  >
                    M
                  </Button>
                  <Button
                    aria-label={'独听' + names[track]}
                    title="独听 · 仅影响时间轴试听"
                    disabled={mix.muted[track]}
                    aria-pressed={soloTrack === track}
                    onClick={() => {
                      play(undefined)
                      setSolo(soloTrack === track ? undefined : track)
                    }}
                  >
                    S
                  </Button>
                  <input
                    type="range"
                    min={-36}
                    max={12}
                    step={0.5}
                    value={mix.levels[track]}
                    aria-label={names[track] + '轨增益'}
                    disabled={matching && track === 'voice'}
                    aria-valuetext={mix.levels[track] + ' dB'}
                    title="双击恢复 0 dB"
                    onDoubleClick={() => gain(track, 0)}
                    onChange={(e) => gain(track, e.target.valueAsNumber)}
                  />
                </div>
              </div>
              <div
                className="mtWave"
                title="右键打开轨道操作"
                data-active={current}
                data-muted={mix.muted[track] || (!!soloTrack && soloTrack !== track)}
                data-linked={linked}
                onDoubleClick={(e) => {
                  if (mode === '音量包络') return
                  const rect = e.currentTarget.getBoundingClientRect()
                  const t = from + ((e.clientX - rect.left) / rect.width) * span
                  const clip = (data.clips ?? full(duration)).find((c) => c.start <= t && t < c.end)
                  if (clip) setRange([clip.start, clip.end])
                }}
                data-mode={mode}
                onPointerDown={(e) => begin(e, track)}
                {...events}
                onContextMenu={(e) => {
                  e.preventDefault()
                  const box = e.currentTarget.getBoundingClientRect()
                  const idx = data.points?.findIndex(
                    (p) =>
                      Math.abs(((p.time - from) / span) * box.width - (e.clientX - box.left)) < 10 &&
                      Math.abs((y(p.db) / 100) * box.height - (e.clientY - box.top)) < 10,
                  )
                  select(track)
                  const t = clamp(ms(from + ((e.clientX - box.left) / box.width) * span), 0, duration)
                  const target = mode === '音量包络' && idx !== undefined && idx >= 0 ? idx : undefined
                  focusPoint(target)
                  if (target !== undefined || t < a || t > b || a === b) {
                    selectCandidate('')
                    const at = target === undefined ? t : data.points![target].time
                    setRange([at, at])
                    play(undefined)
                  }
                  if (track !== 'voice') editVoice(false)
                  showMenu({ x: e.clientX, y: e.clientY })
                }}
              >
                <div className="mtGrid">
                  {tickMarks
                    .filter((t) => t.major)
                    .map((t) => (
                      <i key={t.time} style={{ left: ratio(t.time) }} />
                    ))}
                </div>
                {wave && (
                  <Waveform
                    lane={data}
                    wave={wave}
                    from={from}
                    span={span}
                    duration={duration}
                    offset={offset}
                    showPoints={mode === '音量包络'}
                  />
                )}
                {mode === '移动' &&
                  (data.clips ?? full(duration)).map((clip, i) => (
                    <div key={i}>
                      <i
                        data-trim="left"
                        data-index={i}
                        title="修剪起点"
                        style={{ left: ratio(clip.start) }}
                      />
                      <i
                        data-trim="right"
                        data-index={i}
                        title="修剪终点"
                        style={{ left: ratio(clip.end) }}
                      />
                    </div>
                  ))}
                {track === 'backing' &&
                  harmony &&
                  visibleRegions(
                    harmony.map((r) => ({
                      ...r,
                      start: ms(r.start + offset),
                      end: ms(r.end + offset),
                    })),
                    data.clips ?? full(duration),
                  ).map((r, i) => (
                    <span
                      key={i}
                      className="mtHarmony"
                      style={{ left: ratio(r.start), width: ((r.end - r.start) / span) * 100 + '%' }}
                    >
                      {r.name}
                    </span>
                  ))}
                {b > a && (
                  <span
                    className="mtBand"
                    style={{ left: ratio(a), width: ((b - a) / span) * 100 + '%' }}
                  />
                )}
                {(hover ?? guide) !== undefined && (
                  <span
                    className="mtGuide"
                    data-snap={guide !== undefined}
                    style={{ left: ratio((guide ?? hover)!) }}
                  />
                )}
                <span className="mtCursor" style={{ left: ratio(playing ?? a) }} />
              </div>
            </div>
          )
        })}
        {zoom > 1 && (
          <>
            <small className="mtExtent">
              {clock(from)} – {clock(from + span)}
            </small>
            <div
              className="mtOverview"
              title="拖动查看全曲其他位置 · Shift + 滚轮或按住中键平移"
              style={{ '--visible': 100 / zoom + '%' } as React.CSSProperties}
            >
              {waves.data?.[active] && (
                <Waveform
                  wave={waves.data[active]}
                  lane={lane}
                  duration={duration}
                  from={0}
                  span={duration}
                  offset={activeOffset / 1000}
                  showPoints={false}
                />
              )}
              <span className="mtCursor" style={{ left: (100 * (playing ?? a)) / duration + '%' }} />
              <input
                type="range"
                aria-label="平移时间轴"
                aria-valuetext={clock(from) + ' 到 ' + clock(from + span)}
                min={0}
                max={duration - span}
                step="any"
                value={from}
                onChange={(e) => pan(e.target.valueAsNumber)}
              />
            </div>
          </>
        )}
      </div>
      <div className="mtBar mtStatus">
        <small>
          <strong>{linked ? '全部轨道' : names[active]}</strong> · {clock(a)}
          {b > a ? ' – ' + clock(b) + ' · ' + ms(b - a) + ' 秒' : ''}
          {selected ? ' · ' + selected.db + ' dB' : ''}
          {soloTrack && ' · 独听' + names[soloTrack]}
        </small>
        {mode === '音量包络' && selected && (
          <input
            type="range"
            min="-60"
            max="12"
            step=".5"
            aria-label="包络点音量"
            value={selected.db}
            onChange={(e) =>
              update(
                active,
                {
                  ...lane,
                  points: lane.points?.map((p, i) =>
                    i === point ? { ...p, db: e.target.valueAsNumber } : p,
                  ),
                },
                'gain-' + active + '-' + point,
              )
            }
          />
        )}
        <Button
          className="plain"
          aria-label="轨道操作"
          aria-haspopup="dialog"
          title="轨道操作（也可右键波形）"
          onClick={() => {
            const rect = more.current?.getBoundingClientRect()
            if (rect) showMenu({ x: rect.left, y: rect.bottom })
          }}
        >
          <span ref={more}>•••</span>
        </Button>
        {menu && (
          <ContextMenu point={menu} close={close}>
            {lead && active === 'voice' && (
              <Button
                icon="sound"
                onClick={() => {
                  close()
                  setMode('选区')
                  editVoice(!editing)
                  focusPoint(undefined)
                }}
              >
                {editing ? '收起分段换声' : '分段换声'}
              </Button>
            )}
            {mode === '音量包络' && selected && (
              <Button icon="trash" onClick={deletePoint}>
                删除点
              </Button>
            )}
            <Button disabled={!splitEdit} onClick={() => apply(splitEdit)}>
              {linked ? '分割全部轨道' : '分割'}
            </Button>
            <Button disabled={!cutEdit} onClick={() => apply(cutEdit)}>
              {linked ? '剪掉全轨选区' : '剪掉选区'}
            </Button>
            <Button
              disabled={b <= a}
              onClick={() => {
                close()
                fitSelection()
              }}
            >
              放大选区
            </Button>
            <Button
              disabled={mode === '音量包络'}
              aria-pressed={linked}
              onClick={() => {
                setLink(!link)
                close()
              }}
            >
              {linked ? '关闭联动' : '联动全部轨道'}
            </Button>
            <Button
              disabled={!timeline[active]}
              onClick={() => {
                close()
                update(active, {})
                focusPoint(undefined)
              }}
            >
              还原本轨
            </Button>
          </ContextMenu>
        )}
        <Button
          className="plain"
          icon="keyboard"
          aria-label="时间轴快捷键"
          title="时间轴快捷键 · ?"
          aria-expanded={help}
          onClick={() => {
            showHelp(!help)
            surface.current?.focus({ preventScroll: true })
          }}
        />
        <Button
          className="mtPlay"
          title="空格开始或停止 · 最多试听 20 秒"
          icon={audio ? 'stop' : 'play'}
          disabled={!audio && !canPlay}
          onClick={togglePlay}
        >
          {audio ? '停止试听' : b > a ? '试听选区' : '从此试听'}
        </Button>
      </div>
      {help && (
        <div className="mtKeys" role="group" aria-label="时间轴快捷键">
          {[
            ['V / M / G', '选区 / 移动 / 包络'],
            ['S', '在光标处分割'],
            ['Delete', '剪掉选区或删除点'],
            ['空格', '开始或停止试听'],
            ['← / →', '移动 10 ms，按住 Shift 移动 100 ms'],
            ['Alt', '暂时关闭吸附'],
            ['Ctrl + 滚轮', '围绕指针缩放'],
            ['Shift + 滚轮', '平移，也可用中键拖动'],
            ['F / 0', '放大选区 / 显示全曲'],
            ['Ctrl + Z / Y', '撤销 / 重做'],
            ['Esc', '取消拖动或收起'],
            ['?', '查看或隐藏快捷键'],
          ].map(([key, label]) => (
            <span key={key}>
              <kbd>{key}</kbd>
              {label}
            </span>
          ))}
        </div>
      )}

      {variants.length > 0 && (
        <div className="mtBar">
          <small>对比局部版</small>
          <Choice
            label="对比局部版"
            value={variant?.voice.id ?? ''}
            options={variants.map((r, i) => [
              r.voice.id,
              '#' +
                (variants.length - i) +
                ' · ' +
                clock(r.start) +
                ' – ' +
                clock(r.end) +
                ' · ' +
                r.voice.name +
                ' · ' +
                r.voice.pitch +
                ' 半音',
            ])}
            onChange={(id) =>
              chooseRegion(
                variants.find((r) => r.voice.id === id)!,
                true,
              )
            }
          />
        </div>
      )}
      {lead && editing && regions.length > 1 && (
        <div className="mtBar">
          <small>定位音色段</small>
          <Choice
            label="定位音色段"
            value={regions.findIndex((r) => r.start === a && r.end === b && active === 'voice')}
            options={regions.map((r, i) => [
              i,
              clock(r.start) + ' – ' + clock(r.end) + ' · ' + regionLabel(r),
            ])}
            onChange={(i) => chooseRegion(regions[i])}
          />
        </div>
      )}
      {lead &&
        editing &&
        !regionIssue &&
        source &&
        regions.some((r) => r.chorus && r.start < b && r.end > a) && (
          <small>局部换声会将选区内的齐唱替换为单人演唱，原版本保留。</small>
        )}
      {lead &&
        editing &&
        (regionIssue || !source ? (
          <small role="status">{regionIssue}</small>
        ) : (
          <PatchControls
            key={[take, a, b, source.start, source.end, mix.levels.offset, variant?.voice.id].join('/')}
            song={song}
            take={lead}
            offset={mix.levels.offset}
            initial={variant?.voice ?? currentVoice?.voice ?? lead}
            candidate={variant?.voice}
            line={{ ...source, text: '' }}
            region={{ start: a, end: b, current: currentVoice?.voice }}
            adopt={adopt}
            preview={audition}
          />
        ))}
      {audio && (
        <small>
          {soloTrack ? '独听' + names[soloTrack] : audio.body.take === take ? '当前混音' : '局部版混音'}{' '}
          · {clock(audio.body.start)} – {clock(audio.body.previewEnd)}
        </small>
      )}
      {audio && (
        <AudioPlayer
          key={audio.key}
          path="mix/preview"
          body={audio.body}
          auto
          smoothPosition
          onPosition={seek}
          onEnd={() => play(undefined)}
        />
      )}
    </section>
  )
}
