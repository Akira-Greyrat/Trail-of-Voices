import type { RvcResult } from '../services/types'

type Clip = { start: number; end: number; source: number }
type Region = { start: number; end: number; voice: RvcResult; original?: boolean; chorus?: string }
const ms = (x: number) => Math.round(x * 1000) / 1000
const shift = (pitch: number) => (pitch > 0 ? '+' : '') + pitch + ' 半音'

export function regionLabel(r: Region) {
  if (r.chorus && !r.voice.pitch) return r.voice.name + ' + ' + r.chorus
  return (
    r.voice.name + (r.original ? '' : ' · ' + shift(r.voice.pitch)) + (r.chorus ? ' + ' + r.chorus : '')
  )
}

// Source times are measured on the aligned original stem. A clip's position
// can change independently, and an older take can have a different offset.
export function sourceRange(clips: Clip[], a: number, b: number) {
  const first = clips.findIndex((c) => c.start <= a && c.end > a)
  if (first < 0 || b <= a) return
  const delta = ms(clips[first].source - clips[first].start)
  let end = clips[first].end
  for (let i = first + 1; i < clips.length && end < b; i++) {
    const c = clips[i]
    if (c.start !== end || ms(c.source - c.start) !== delta) return
    end = c.end
  }
  if (end >= b) return { start: ms(a + delta), end: ms(b + delta) }
}

// A generated alternative is only comparable if its whole source range is
// still present at the same alignment, including across non-destructive splits.
export function alternatives(history: RvcResult[], take: RvcResult, clips: Clip[], offset: number) {
  const options: Region[] = []
  for (const voice of history) {
    const p = voice.patch
    if (
      !p ||
      voice.repair ||
      p.take !== take.id ||
      p.offset !== offset ||
      voice.songKey !== take.songKey ||
      voice.stem !== take.stem
    )
      continue
    const clip = clips.find((c) => c.source <= p.start && p.start < ms(c.source + c.end - c.start))
    if (!clip) continue
    const start = ms(clip.start + p.start - clip.source)
    const end = ms(start + p.end - p.start)
    const source = sourceRange(clips, start, end)
    if (source?.start === p.start && source.end === p.end) options.push({ start, end, voice })
  }
  return options
}

export function voiceRegions(
  history: RvcResult[],
  take: RvcResult,
  clips: Clip[],
  duration: number,
  offset: number,
) {
  const versions = new Map(
    history.filter((r) => r.songKey === take.songKey && r.stem === take.stem).map((r) => [r.id, r]),
  )
  const patches: RvcResult[] = []
  let base: RvcResult | undefined = take
  while (base?.patch && versions.delete(base.id)) {
    // An automatic repair can change several non-adjacent sections. Its
    // legacy patch field only identifies the first one.
    if (base.repair?.regions?.length) {
      for (const span of base.repair.regions) {
        patches.push({
          ...base,
          ...span.controls,
          patch: { ...base.patch, start: span.start, end: span.end },
        })
      }
    } else patches.push(base)
    base = versions.get(base.patch.take)
  }
  let regions: Region[] = []
  if (base && !base.patch) {
    const root = base
    const parts = root.segments
    if (parts?.length && root.singers) {
      // Match the midpoint transitions that the multi-singer mixer uses.
      parts.forEach((part, i) => {
        const singer = root.singers?.[part.group]
        const start = i ? ms((parts[i - 1].end + part.start) / 2 + offset / 1000) : 0
        const end =
          i + 1 < parts.length ? ms((part.end + parts[i + 1].start) / 2 + offset / 1000) : duration
        const voice: RvcResult = singer
          ? {
              ...root,
              ...singer,
              id: root.id + '-' + part.group,
              engine: singer.reference ? 'seed' : undefined,
            }
          : { ...root, id: root.id + '-original', name: '原唱', pitch: 0 }
        const layer = part.chorus
        const region = { start, end, voice, original: !singer }
        if (layer?.source === 'lead') {
          const a = ms(layer.start + offset / 1000),
            b = ms(layer.end + offset / 1000)
          if (start < a) regions.push({ ...region, end: a })
          regions.push({
            ...region,
            start: a,
            end: b,
            chorus: layer.groups
              .map((g) => {
                const other = root.singers?.[g]
                return other
                  ? other.name + (other.pitch ? '（' + shift(other.pitch) + '）' : '')
                  : '歌手 ' + 'ABCD'[g]
              })
              .join(' + '),
          })
          if (b < end) regions.push({ ...region, start: b })
        } else regions.push(region)
      })
    } else regions = [{ start: 0, end: duration, voice: root }]
  }
  for (const voice of patches.reverse()) {
    const p = voice.patch!
    const delta = (offset - p.offset) / 1000
    const start = ms(p.start + delta),
      end = ms(p.end + delta)
    const kept: Region[] = []
    for (const region of regions) {
      if (region.end <= start || region.start >= end) kept.push(region)
      else {
        if (region.start < start) kept.push({ ...region, end: start })
        if (region.end > end) kept.push({ ...region, start: end })
      }
    }
    regions = [...kept, { start, end, voice }]
  }
  return visibleRegions(regions, clips)
}

export function visibleRegions<T extends { start: number; end: number }>(regions: T[], clips: Clip[]) {
  const visible: T[] = []
  for (const c of clips) {
    for (const r of regions) {
      const start = Math.max(c.start, ms(c.start + r.start - c.source))
      const end = Math.min(c.end, ms(c.start + r.end - c.source))
      if (start < end) visible.push({ ...r, start, end })
    }
  }
  return visible.sort((a, b) => a.start - b.start)
}
