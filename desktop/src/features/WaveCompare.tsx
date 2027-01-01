import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, token, request } from '../services/api'
import { report } from '../stores/workspace'
import { Bars, clock } from '../components/AudioPlayer'
import { Button } from '../components/ui'
import { VocalReview, type VocalCheck } from './VocalReview'

export function WaveRows({
  labels,
  playing,
  values,
  side,
  position,
  duration,
  select,
  seek,
  order,
  region,
}: {
  playing: boolean
  labels: string[]
  values: (number[] | undefined)[]
  side: number
  position: number
  duration: number
  select: (id: number) => void
  seek: (time: number, id: number) => void
  order?: number[]
  region?: [number, number]
}) {
  return (
    <div className="voiceWaves" role="group" aria-label="同步波形对比">
      {(order ?? labels.map((_, i) => i)).map((i) => (
        <div className="voiceLane" key={i} data-active={i === side}>
          <button
            type="button"
            title={labels[i]}
            aria-pressed={i === side}
            aria-label={'切换到' + labels[i]}
            onClick={() => select(i)}
          >
            <span>{labels[i]}</span>
            <small>{i === side ? (playing ? '播放中' : '已选中') : '切换试听'}</small>
          </button>
          <div className="wave">
            {region && duration > 0 && (
              <div
                aria-hidden="true"
                className="loopBand"
                style={{
                  left: (100 * region[0]) / duration + '%',
                  width: (100 * (region[1] - region[0])) / duration + '%',
                }}
              />
            )}
            {values[i]?.length ? (
              <Bars values={values[i]!} fraction={duration ? Math.min(1, position / duration) : 0} />
            ) : (
              <small>{values[i] ? '波形不可用' : '正在读取波形…'}</small>
            )}
            <input
              type="range"
              aria-label={labels[i] + '播放位置'}
              min="0"
              max={duration || 1}
              step="0.01"
              disabled={!duration}
              value={Math.min(duration, position)}
              aria-valuetext={clock(position) + ' / ' + clock(duration)}
              onChange={(e) => seek(e.target.valueAsNumber, i)}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

type Source = { handle: string; direct: boolean; fallback: string }
function useEnvelope(path?: string) {
  const query = useQuery({
    queryKey: ['cover-wave', path],
    enabled: !!path,
    queryFn: ({ signal }) => api<number[]>(path + '/peaks', undefined, signal),
    staleTime: Infinity,
    retry: false,
  })
  return query.isError ? [] : query.data
}
const stream = (base: string) => '/api/' + base + '/audio?key=' + encodeURIComponent(token)

export function ResultCompare({
  route,
  repairTake,
  song,
  check,
}: {
  route: string
  repairTake?: string
  song?: string
  check?: VocalCheck
}) {
  const source = useQuery({
    queryKey: ['cover-original', song],
    enabled: !!song,
    queryFn: ({ signal }) => api<Source>('cover/source', { song }, signal),
    gcTime: 0,
    retry: false,
    staleTime: Infinity,
  })
  const base = source.data && 'cover/source/' + source.data.handle
  const original = useEnvelope(base)
  const result = useEnvelope(route)
  const [blob, setBlob] = useState('')
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!base || source.data?.direct) return
    const ctrl = new AbortController()
    let url = ''
    request(base + '/audio', undefined, ctrl.signal)
      .then((r) => r.blob())
      .then((file) => {
        if (ctrl.signal.aborted) return
        url = URL.createObjectURL(file)
        setBlob(url)
      })
      .catch(() => {
        if (!ctrl.signal.aborted) fail(true)
      })
    return () => {
      ctrl.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [base, source.data?.direct])
  const originalUrl = base && (source.data?.direct ? stream(base) : blob)
  const nodes = useRef<(HTMLAudioElement | null)[]>([])
  const current = useRef(1)
  const [side, setSide] = useState(1)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [level, setLevel] = useState(1)
  const [loop, setLoop] = useState(false)
  const [region, setRegion] = useState<[number, number]>()
  const [alternate, setAlternate] = useState(false)
  const [startAt, endAt] = region ?? [0, duration]
  const [unavailable, setUnavailable] = useState(false)
  const ready = !!originalUrl && !failed
  const labels = [source.data?.fallback || '原曲', '翻唱']
  function start(node: HTMLAudioElement) {
    document.querySelectorAll('audio').forEach((a) => {
      if (a !== node) a.pause()
    })
    node.play().catch((e) => {
      if (e.name !== 'AbortError') report(e)
    })
  }
  function toggle() {
    const node = nodes.current[current.current]
    if (!node) return
    if (!node.paused) return node.pause()
    if (loop && (node.currentTime < startAt || node.currentTime >= endAt)) node.currentTime = startAt
    start(node)
  }
  function change(i: number, time?: number, replay = false) {
    const prev = nodes.current[current.current]
    const next = nodes.current[i]
    if (!next || !prev) return
    const t = time ?? prev.currentTime
    const resume = replay || (!prev.paused && prev !== next)
    current.current = i
    if (prev !== next) prev.pause()
    setSide(i)
    next.volume = level
    next.currentTime = Math.min(t, next.duration || duration)
    setPosition(next.currentTime)
    if (resume) start(next)
  }
  function repeat(i: number) {
    if (!loop || current.current !== i) return
    change(alternate && ready ? 1 - i : i, startAt, true)
  }
  useEffect(() => {
    if (!loop || !playing || !region) return
    let frame = 0
    const watch = () => {
      const node = nodes.current[current.current]
      if (node && !node.paused && node.currentTime >= endAt) repeat(current.current)
      frame = requestAnimationFrame(watch)
    }
    frame = requestAnimationFrame(watch)
    return () => cancelAnimationFrame(frame)
  }, [playing, loop, region, alternate, ready, level])
  const toggleRef = useRef(toggle)
  useLayoutEffect(() => {
    toggleRef.current = toggle
  })
  useLayoutEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.code !== 'Space' ||
        e.defaultPrevented ||
        e.repeat ||
        (e.target as Element).closest('input,button,textarea,select,dialog,[role=dialog],[role=listbox]')
      )
        return
      e.preventDefault()
      toggleRef.current()
    }
    window.addEventListener('keydown', key)
    const tracks = nodes.current
    return () => {
      window.removeEventListener('keydown', key)
      tracks.forEach((n) => n?.pause())
    }
  }, [])
  return (
    <div className="fullCompare">
      {[originalUrl, stream(route)].map(
        (url, i) =>
          url && (
            <audio
              key={url}
              ref={(el) => {
                nodes.current[i] = el
              }}
              src={url}
              preload="metadata"
              onEnded={() => repeat(i)}
              onLoadedMetadata={(e) => {
                if (i === 1) setDuration(e.currentTarget.duration)
              }}
              onTimeUpdate={(e) => {
                if (i === current.current) setPosition(e.currentTarget.currentTime)
              }}
              onPlay={() => {
                if (i === current.current) setPlaying(true)
              }}
              onPause={() => {
                if (i === current.current) setPlaying(false)
              }}
              onError={() => {
                if (i === 1) setUnavailable(true)
                else {
                  if (current.current === 0) change(1)
                  fail(true)
                }
              }}
            />
          ),
      )}
      <WaveRows
        playing={playing}
        labels={labels}
        values={[original, result]}
        side={side}
        position={position}
        duration={duration}
        order={ready ? [0, 1] : [1]}
        region={loop ? region : undefined}
        select={change}
        seek={(time, i) => change(i, time)}
      />
      <div className="mixListenRow">
        <Button className="primary" disabled={unavailable} onClick={toggle}>
          {playing ? '暂停' : '播放'}
          {labels[side]}
        </Button>
        <small>
          {clock(position)} / {clock(duration)}
        </small>
        <Button
          disabled={!duration}
          aria-pressed={loop}
          onClick={() => {
            if (!loop && region && (position < startAt || position >= endAt)) change(side, startAt)
            setLoop(!loop)
          }}
        >
          循环试听
        </Button>
        <input
          type="range"
          aria-label="对比音量"
          min="0"
          max="1"
          step=".01"
          value={level}
          onChange={(e) => {
            const v = e.target.valueAsNumber
            setLevel(v)
            nodes.current.forEach((n) => {
              if (n) n.volume = v
            })
          }}
        />
      </div>
      {loop && (
        <div className="loopTools" role="group" aria-label="循环区间">
          <div>
            <Button
              title="以当前播放位置为起点"
              disabled={position > duration - 0.25}
              onClick={() => {
                const t = nodes.current[side]?.currentTime ?? position
                if (t <= duration - 0.25) setRegion([t, t + 0.25 <= endAt ? endAt : duration])
              }}
            >
              设起点
            </Button>
            <Button
              title="以当前播放位置为终点"
              disabled={position < startAt + 0.25}
              onClick={() => {
                const t = nodes.current[side]?.currentTime ?? position
                if (t < startAt + 0.25) return
                setRegion([startAt, t])
                change(side, startAt)
              }}
            >
              设终点
            </Button>
            <small>{region ? clock(startAt) + ' – ' + clock(endAt) : '整首循环'}</small>
            {region && (
              <Button className="plain" onClick={() => setRegion(undefined)}>
                清除选段
              </Button>
            )}
          </div>
          {ready && (
            <Button aria-pressed={alternate} onClick={() => setAlternate(!alternate)}>
              交替播放
            </Button>
          )}
        </div>
      )}
      <VocalReview
        repairTake={repairTake}
        route={route}
        initial={check}
        duration={duration}
        disabled={unavailable}
        play={(start, end) => {
          const at = Math.max(0, start - 1)
          setRegion([at, Math.min(duration, end + 1)])
          setLoop(true)
          setAlternate(false)
          change(1, at, true)
        }}
      />
      {unavailable && <small role="alert">成品无法播放，请检查文件。</small>}
      {(failed || source.isError || !song) && <small>原曲不可用，仅播放翻唱成品。</small>}
      {source.data?.fallback && <small>原曲已移走，使用{source.data.fallback}分轨对比。</small>}
    </div>
  )
}
