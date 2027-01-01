export type Clip = { start: number; end: number; source: number }
export type Track = 'voice' | 'instrumental' | 'backing'
export type Lane = { clips?: Clip[]; points?: { time: number; db: number }[] }
export type Timeline = Partial<Record<Track, Lane>>
export const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
export const ms = (v: number) => Math.round(v * 1000) / 1000
export const full = (duration: number) => [{ start: 0, end: duration, source: 0 }]

// The same project time must stay under the pointer after zooming.
export function zoomOrigin(anchor: number, ratio: number, duration: number, zoom: number) {
  const span = duration / zoom
  return clamp(anchor - span * ratio, 0, duration - span)
}

export function graduations(start: number, span: number, width: number) {
  const interval = (span * 76) / Math.max(76, width)
  const unit = 10 ** Math.floor(Math.log10(interval))
  const major = unit * ([1, 2, 5, 10].find((n) => n * unit >= interval) ?? 10)
  const step = major / 5
  const ticks = []
  for (let n = Math.ceil(start / step - 1e-7); n * step < start + span + 1e-7; n++) {
    ticks.push({ time: ms(n * step), major: n % 5 === 0 })
  }
  return ticks
}

// A single record for linked edits lets undo restore every lane together.
export function spliceLanes(base: Timeline, tracks: Track[], duration: number, a: number, b?: number) {
  const next = { ...base }
  let changed = false
  for (const track of tracks) {
    const lane = base[track] ?? {}
    const clips: Clip[] = []
    for (const c of lane.clips ?? full(duration)) {
      const end = b ?? a
      if (
        c.end <= a ||
        c.start >= end ||
        (b === undefined && (ms(a - c.start) < 0.005 || ms(c.end - a) < 0.005))
      ) {
        clips.push(c)
        continue
      }
      changed = true
      if (ms(a - c.start) >= 0.005) clips.push({ ...c, end: a })
      if (ms(c.end - end) >= 0.005)
        clips.push({ ...c, start: end, source: ms(c.source + end - c.start) })
    }
    if (clips.length > 512) return
    if (clips.length !== lane.clips?.length || clips.some((c, i) => lane.clips?.[i] !== c))
      next[track] = { ...lane, clips }
  }
  return changed ? next : undefined
}

export type Handle = 'left' | 'right' | 'move'
export function dragGroup(
  base: Timeline,
  tracks: Track[],
  duration: number,
  clip: Clip,
  handle: Handle,
) {
  let low = -duration,
    high = duration
  const lanes = tracks.map((track) => {
    const clips = base[track]?.clips ?? full(duration)
    const index = clips.findIndex((c) => c.start === clip.start && c.end === clip.end)
    const c = clips[index]
    if (c) {
      const left = ms((clips[index - 1]?.end ?? 0) - c.start)
      const right = ms((clips[index + 1]?.start ?? duration) - c.end)
      low = Math.max(
        low,
        handle === 'right'
          ? ms(c.start + 0.005 - c.end)
          : handle === 'left'
            ? Math.max(left, -c.source)
            : left,
      )
      high = Math.min(
        high,
        handle === 'left'
          ? ms(c.end - 0.005 - c.start)
          : handle === 'right'
            ? Math.min(right, ms(duration - c.source - (c.end - c.start)))
            : right,
      )
    }
    return { track, clips, index }
  })
  if (lanes.some((l) => l.index < 0) || low > high) return
  return (input: number) => {
    const delta = clamp(ms(input), low, high)
    const start = ms(clip.start + (handle === 'right' ? 0 : delta))
    const end = ms(clip.end + (handle === 'left' ? 0 : delta))
    const next = { ...base }
    for (const { track, clips, index } of lanes) {
      const updated = clips.slice()
      updated[index] = { start, end, source: ms(clips[index].source + (handle === 'left' ? delta : 0)) }
      next[track] = { ...base[track], clips: updated }
    }
    return { next, start, end, delta }
  }
}

export function snapShift(edges: number[], anchors: number[], threshold: number) {
  let shift = 0,
    guide: number | undefined
  for (const edge of edges)
    for (const anchor of anchors) {
      const distance = Math.abs(edge - anchor)
      if (distance < threshold) {
        shift = anchor - edge
        guide = anchor
        threshold = distance
      }
    }
  return { shift, guide }
}
