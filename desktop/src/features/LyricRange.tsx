import { useRef, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { clock } from '../components/AudioPlayer'
import { Button } from '../components/ui'
import { endpoint } from '../services/api'

export type Line = { start: number; end: number; text: string }

export function LyricRange({
  waves,
  duration,
  line,
  change,
}: {
  waves: { label: string; path: string; offset?: number; duration?: number }[]
  duration: number
  line: Line
  change: (line: Line) => void
}) {
  const tracks = useQueries({
    queries: waves.map((v) => ({ ...endpoint<number[]>(v.path), staleTime: Infinity })),
  })
  const [whole, showAll] = useState(false)
  const dragged = useRef(false)
  const drag = useRef<{ anchor: number; from: number; width: number } | null>(null)
  const { start, end } = line
  const span = Math.min(duration, Math.max(6, end - start + 4))
  const width = drag.current?.width ?? (whole ? duration : span)
  const from = drag.current?.from ?? Math.max(0, Math.min(duration - width, (start + end - width) / 2))
  const left = Math.min(100, Math.max(0, ((start - from) / width) * 100))
  const right = Math.min(100, Math.max(left, ((end - from) / width) * 100))
  function draw(peaks: number[], offset = 0, length = duration) {
    if (!peaks.length) return ''
    const bars = []
    const perSec = peaks.length / length
    const n = Math.max(1, Math.min(420, Math.ceil(perSec * width)))
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, Math.floor((from - offset / 1000 + (width * i) / n) * perSec))
      const b = Math.max(0, Math.ceil((from - offset / 1000 + (width * (i + 1)) / n) * perSec))
      const h = (Math.max(3, ...peaks.slice(a, b)) / 255) * 45
      const x = ((i + 0.5) * 1000) / n
      bars.push('M' + x + ' ' + (50 - h) + 'v' + 2 * h)
    }
    return bars.join('')
  }
  function pointer(el: HTMLDivElement, x: number) {
    const box = el.getBoundingClientRect()
    return (
      Math.round(1000 * (from + width * Math.min(1, Math.max(0, (x - box.left) / box.width)))) / 1000
    )
  }
  function move(time: number) {
    if (!drag.current) return
    const { anchor } = drag.current
    if (Math.abs(time - anchor) >= 0.1) {
      dragged.current = true
      change({ ...line, start: Math.min(anchor, time), end: Math.max(anchor, time) })
    }
  }
  return (
    <>
      <div className="mixListenRow">
        <small>
          {clock(from)} — {clock(from + width)} · 拖动选段或调整两端
        </small>
        <Button className="plain" disabled={duration <= span} onClick={() => showAll(!whole)}>
          {whole ? '放大本句' : '查看全曲'}
        </Button>
      </div>
      <div
        className="lyricWave"
        style={{ height: tracks.length === 1 ? 72 : tracks.length * 52 }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return
          const x = pointer(e.currentTarget, e.clientX)
          const threshold = (width * 12) / e.currentTarget.clientWidth
          const anchor =
            Math.min(Math.abs(x - start), Math.abs(x - end)) <= threshold
              ? Math.abs(x - start) < Math.abs(x - end)
                ? end
                : start
              : x
          drag.current = { anchor, from, width }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (e.isPrimary && drag.current) move(pointer(e.currentTarget, e.clientX))
        }}
        onLostPointerCapture={() => {
          drag.current = null
          if (dragged.current) change({ ...line })
          dragged.current = false
        }}
      >
        {tracks.map(({ data, error }, i) => (
          <span key={waves[i].path} className="lyricLane" style={{ height: 100 / tracks.length + '%' }}>
            <svg aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">
              <path
                d={data ? draw(data, waves[i].offset, waves[i].duration) : ''}
                stroke="currentColor"
                strokeWidth={2}
              />
            </svg>
            <small>
              {waves[i].label}
              {!data && (error ? ' · 波形读取失败' : ' · 加载中')}
            </small>
          </span>
        ))}
        <div style={{ left: left + '%', width: right - left + '%' }} />
      </div>
      <div className="lyricTimes">
        {(['start', 'end'] as const).map((field, i) => (
          <label key={field}>
            {i ? '结束' : '开始'}（秒）
            <input
              type="number"
              min={0}
              max={duration}
              step={0.001}
              value={Number.isFinite(line[field]) ? line[field] : ''}
              onChange={(e) => change({ ...line, [field]: e.target.valueAsNumber || 0 })}
            />
          </label>
        ))}
      </div>
    </>
  )
}
