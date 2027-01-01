import * as Pop from '@radix-ui/react-popover'
import { useState, useRef, useEffect, useMemo, useId } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { NativeTrack, nativeAvailable, overview } from '../services/nativeAudio'
import { api, request } from '../services/api'
import { report } from '../stores/workspace'
import { Button } from './ui'

// A source and its finished mix can be visible together. Space follows the last one played.
let activeStream: HTMLAudioElement | null = null

// Pausing or replacing a clip can cancel a pending browser play() promise.
function playbackError(error: unknown) {
  if (error instanceof DOMException && error.name === 'AbortError') return
  report(error)
}

export function clock(t: number) {
  const ticks = Math.round(Math.max(0, t) * 100)
  return Math.floor(ticks / 6000) + ':' + ((ticks % 6000) / 100).toFixed(2).padStart(5, '0')
}

export function Bars({ values, fraction }: { values: number[]; fraction: number }) {
  const container = useRef<HTMLDivElement>(null)
  const gradient = useId()
  const [width, resize] = useState(400)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      resize(Math.max(1, Math.floor(entry.contentRect.width))),
    )
    observer.observe(container.current!)
    return () => observer.disconnect()
  }, [])
  const path = useMemo(() => {
    const count = Math.max(1, Math.floor(width / 5))
    const peak = Math.max(0.01, ...values)
    const lines = []
    for (let i = 0; i < count; i++) {
      const lo = Math.floor((i * values.length) / count)
      const hi = Math.ceil(((i + 1) * values.length) / count)
      let level = 0
      for (let j = lo; j < hi; j++) level = Math.max(level, values[j])
      const h = Math.max(0.2, (20 * level) / peak)
      lines.push(
        'M' +
          (((i + 0.5) * width) / count).toFixed(1) +
          ' ' +
          (24 - h).toFixed(1) +
          'v' +
          (2 * h).toFixed(1),
      )
    }
    return lines.join('')
  }, [values, width])
  const dim = 100 - fraction * 100 + '%'
  return (
    <div ref={container} className="bars" aria-hidden="true">
      <svg
        viewBox={'0 0 ' + width + ' 48'}
        preserveAspectRatio="none"
        fill="none"
        strokeWidth="2.6"
        strokeLinecap="round"
      >
        <path d={path} stroke="currentColor" opacity="0.27" />
        <path
          d={path}
          stroke={`url(#${gradient}) currentColor`}
          style={{ clipPath: 'inset(0 ' + dim + ' 0 0)' }}
        />
        <defs>
          <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x2={width * fraction}>
            <stop stopColor="var(--wave-start, currentColor)" />
            <stop offset="1" stopColor="var(--wave-end, currentColor)" />
          </linearGradient>
        </defs>
      </svg>
      <i style={{ left: fraction * 100 + '%' }} />
    </div>
  )
}

async function decode(blob: Blob) {
  const buffer = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(await blob.arrayBuffer())
  const data = buffer.getChannelData(0),
    step = Math.max(1, Math.ceil(data.length / 450)),
    peaks = []
  for (let i = 0; i < data.length; i += step) {
    let max = 0
    for (let j = i; j < Math.min(data.length, i + step); j++) max = Math.max(max, Math.abs(data[j]))
    peaks.push(max)
  }
  return peaks
}
type Props = {
  path: string
  body?: unknown
  stream?: string
  peaks?: string
  lanes?: { label: string; peaks: string }[]
  start?: number
  end?: number
  onEnd?: () => void
  auto?: boolean
  jumpTo?: { time: number; play: boolean }
  speed?: number
  showPlayLabel?: boolean
  toggleRequested?: boolean
  onToggleHandled?: () => void
  onPosition?: (time: number) => void
  smoothPosition?: boolean
  onPlayingChange?: (playing: boolean) => void
}
export function AudioPlayer({
  path,
  body,
  stream,
  peaks,
  lanes,
  start = 0,
  end,
  onEnd,
  auto,
  jumpTo,
  speed = 1,
  showPlayLabel,
  toggleRequested,
  onToggleHandled,
  onPlayingChange,
  onPosition,
  smoothPosition,
}: Props) {
  const ref = useRef<HTMLAudioElement>(null),
    [position, seek] = useState(start),
    [duration, setDuration] = useState(0),
    [playing, set] = useState(false),
    [volume, setVolume] = useState(1)
  const previousVolume = useRef(1)
  const envelopes = useQueries({
    queries: (lanes ?? []).map((lane) => ({
      queryKey: ['stem-peaks', lane.peaks],
      queryFn: ({ signal }: { signal: AbortSignal }) => api<number[]>(lane.peaks, undefined, signal),
      staleTime: Infinity,
      gcTime: 15000,
    })),
  })
  function adjust(v: number) {
    if (v > 0) previousVolume.current = v
    native.current?.volume(v)
    if (ref.current) ref.current.volume = v
    setVolume(v)
  }
  const audio = useQuery({
    queryKey: ['audio', path, body, peaks],
    queryFn: async ({ signal }) => {
      if (stream && !peaks) return { values: [], blob: null }
      if (peaks)
        return {
          values: (await (await request(peaks, undefined, signal)).json()) as number[],
          blob: null,
        }
      if (
        nativeAvailable &&
        (path.startsWith('tts/audio/') ||
          path.startsWith('training/audio/') ||
          path.startsWith('books/audio/'))
      ) {
        try {
          const [length, values] = await overview(path)
          return { values, length, blob: null }
        } catch {
          // A missing output device or unsupported file can still use WebView playback.
        }
      }
      const blob = await (await request(path, body, signal)).blob()
      return { values: await decode(blob).catch(() => [0]), blob }
    },
    staleTime: Infinity,
    gcTime: 15000,
  })
  // Loading waveform metadata must not reload a stream or reset a pending seek.
  const blob = audio.data?.blob ?? null
  const nativeDuration = audio.data?.length
  const total = nativeDuration ?? duration
  const stop = !stream && end != null && total > 0 ? Math.min(end, total) : (end ?? total)
  const ended = useRef(false)
  const native = useRef<NativeTrack | null>(null)
  useEffect(() => {
    const node = ref.current!
    node.preservesPitch = true
    node.defaultPlaybackRate = speed
    node.playbackRate = speed
    native.current?.speed(speed)
  }, [speed])
  const [engine, setEngine] = useState(false)
  const finish = useRef(onEnd)
  finish.current = onEnd
  const playButton = useRef<() => unknown>(() => {})
  const cursor = useRef(start)
  cursor.current = position
  const wantsPlay = useRef(false)
  useEffect(() => {
    if (!stream) return
    const node = ref.current
    function shortcut(e: KeyboardEvent) {
      if (
        e.code !== 'Space' ||
        e.repeat ||
        (activeStream && activeStream !== node) ||
        e.defaultPrevented ||
        (e.target as Element).closest('input,select,button,textarea,dialog,[role=dialog],[role=listbox]')
      )
        return
      e.preventDefault()
      Promise.resolve(playButton.current()).catch(report)
    }
    window.addEventListener('keydown', shortcut)
    return () => {
      window.removeEventListener('keydown', shortcut)
      if (activeStream === node) activeStream = null
    }
  }, [stream, start, end])
  useEffect(() => {
    const node = ref.current!
    if (!playing || end == null || native.current) return
    const timer = window.setInterval(() => {
      if (!node.paused && node.currentTime >= end && !ended.current) {
        ended.current = true
        node.pause()
        node.currentTime = end
        seek(end)
        onEnd?.()
      }
    }, 16)
    return () => clearInterval(timer)
  }, [playing, onEnd, end, engine])
  useEffect(() => {
    const node = ref.current!
    if (!stream && !blob && !nativeDuration) return
    const controller = new AbortController()
    let url = stream || (blob ? URL.createObjectURL(blob) : '')
    seek(start)
    cursor.current = start
    ended.current = false
    set(false)
    wantsPlay.current = !!auto
    async function browser() {
      setEngine(false)
      native.current = null
      if (!url) {
        try {
          const fallback = await (await request(path, body, controller.signal)).blob()
          if (controller.signal.aborted) return
          url = URL.createObjectURL(fallback)
        } catch (error) {
          if (!controller.signal.aborted) {
            set(false)
            report(error)
          }
          return
        }
      }
      node.src = url
      node.currentTime = cursor.current
      if (wantsPlay.current)
        node.play().catch((e) => {
          if (e.name !== 'AbortError') {
            set(false)
            report(e)
          }
        })
    }
    if (nativeAvailable && ((stream && peaks && end != null) || nativeDuration)) {
      const clip = new NativeTrack(
        path,
        start,
        end == null ? undefined : stop,
        seek,
        () => {
          set(false)
          seek(stop)
          wantsPlay.current = false
          finish.current?.()
        },
        browser,
      )
      native.current = clip
      setEngine(true)
      clip.volume(node.volume)
      clip.speed(node.defaultPlaybackRate)
      if (auto) {
        set(true)
        void clip.play(start)
      }
    } else browser()
    return () => {
      controller.abort()
      native.current?.dispose()
      native.current = null
      node.pause()
      node.removeAttribute('src')
      node.load()
      if (!stream && url) URL.revokeObjectURL(url)
    }
  }, [stream, blob, peaks, start, end, auto, nativeDuration, path])
  const span = Math.max(0.01, stop - start),
    frac = Math.max(0, Math.min(1, (position - start) / span))
  const animate = smoothPosition && playing
  useEffect(() => {
    if (!animate || document.hidden) onPosition?.(position)
  }, [position, onPosition, animate])
  useEffect(() => {
    if (!animate || !onPosition) return
    const node = ref.current!
    let frame: number
    function tick() {
      const time = native.current ? native.current.displayTime() : node.currentTime
      if (time !== undefined) onPosition!(time)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [animate, onPosition])
  const allPeaks = audio.data?.values ?? []
  const peaksData = useMemo(
    () =>
      !peaks && end != null && total > 0
        ? allPeaks.slice(
            Math.floor((start / total) * allPeaks.length),
            Math.ceil((end / total) * allPeaks.length),
          )
        : allPeaks,
    [allPeaks, start, end, total, peaks],
  )
  function play() {
    const node = ref.current!
    const clip = native.current
    if (clip) {
      wantsPlay.current = !playing
      set(!playing)
      if (playing) return clip.pause()
      const t = position < start || position >= stop - 0.02 ? start : position
      seek(t)
      return clip.play(t)
    }
    if (playing) return node.pause()
    if (node.currentTime < start || node.currentTime >= stop - 0.02) node.currentTime = start
    return node.play().catch(playbackError)
  }
  function jump(t: number) {
    if (native.current) {
      if (playing) void native.current.play(t)
    } else if (ref.current) ref.current.currentTime = t
    cursor.current = t
    seek(t)
    if (smoothPosition) onPosition?.(t)
  }
  playButton.current = play
  const ready = !!(stream || blob || nativeDuration)
  const handled = useRef<Props['jumpTo']>(undefined)
  useEffect(() => {
    if (!jumpTo || !ready || handled.current === jumpTo) return
    handled.current = jumpTo
    const t = Math.max(start, Math.min(stop || jumpTo.time, jumpTo.time))
    jump(t)
    // Replacing the stream pauses the element before React receives the pause event.
    if (!jumpTo.play || (playing && (native.current || !ref.current?.paused))) return
    wantsPlay.current = true
    ended.current = false
    if (native.current) {
      set(true)
      void native.current.play(t)
    } else void ref.current?.play().catch(playbackError)
  }, [jumpTo, ready])
  useEffect(() => {
    onPlayingChange?.(playing)
  }, [playing, onPlayingChange])
  useEffect(() => {
    if (!toggleRequested || (!ready && !audio.error)) return
    onToggleHandled?.()
    if (!ready) return report(audio.error)
    Promise.resolve(playButton.current()).catch(report)
  }, [toggleRequested, ready, audio.error, onToggleHandled])
  function waveform(values: number[] | undefined, pending: boolean, label = '') {
    return (
      <div className="wave">
        {pending ? (
          <small>正在读取波形…</small>
        ) : !values || (label && !values.length) ? (
          <small>无法载入波形</small>
        ) : (
          <Bars values={values} fraction={frac} />
        )}
        <input
          type="range"
          aria-label={label + '播放位置'}
          min="0"
          max="1"
          step="any"
          aria-valuetext={clock(position) + ' / ' + clock(stop)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
            event.preventDefault()
            const delta = event.shiftKey ? 5 : span > 60 ? 1 : 0.1
            jump(
              Math.max(start, Math.min(stop, position + (event.key === 'ArrowLeft' ? -delta : delta))),
            )
          }}
          value={frac}
          onChange={(e) => jump(start + Number(e.target.value) * span)}
        />
      </div>
    )
  }
  return (
    <div className="player" data-engine={engine ? 'native' : 'web'}>
      <audio
        ref={ref}
        onPlay={(e) => {
          ended.current = false
          if (stream) activeStream = e.currentTarget
          document.querySelectorAll('audio').forEach((n) => {
            if (n !== e.currentTarget) n.pause()
          })
          set(true)
        }}
        onPause={() => set(false)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onTimeUpdate={(e) => {
          const n = e.currentTarget
          seek(n.currentTime)
        }}
        onEnded={() => {
          if (!ended.current) onEnd?.()
          ended.current = true
        }}
      />
      <Button
        aria-label={playing ? '暂停' : '播放'}
        className="plain playbackToggle"
        disabled={!ready}
        title={engine ? '原生音频' : '浏览器音频'}
        onClick={play}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
          <path d={playing ? 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z' : 'M4 1.5L15 8 4 14.5Z'} />
        </svg>
        {showPlayLabel && (playing ? '暂停' : '播放')}
      </Button>
      <small>{clock(Math.max(start, position))}</small>
      {lanes ? (
        <div className="stemWaves">
          {lanes.map(({ label, peaks: key }, i) => (
            <div className="stemLane" key={key}>
              <b>{label}</b>
              {waveform(envelopes[i].data, envelopes[i].isPending, label)}
            </div>
          ))}
        </div>
      ) : waveform(audio.error ? undefined : peaksData, !!peaks && audio.isPending)}
      <small>{clock(stop)}</small>
      <Pop.Root>
        <Pop.Trigger
          className="plain volumeToggle"
          aria-label="调节音量"
          title={'音量 ' + Math.round(volume * 100) + '%'}
        >
          <svg
            viewBox="0 0 24 24"
            className="ico"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M3 9h4l5-4v14l-5-4H3z" />
            {volume === 0 ? (
              <path d="m16 9 6 6m0-6-6 6" />
            ) : (
              <>
                <path d="M16 8a6 6 0 0 1 0 8" />
                {volume > 0.45 && <path d="M19 5a10 10 0 0 1 0 14" />}
              </>
            )}
          </svg>
        </Pop.Trigger>
        <Pop.Portal container={ref.current?.closest('dialog')}>
          <Pop.Content
            className="volumeMenu"
            side="top"
            align="end"
            sideOffset={7}
            collisionPadding={12}
            aria-label="播放音量"
            onOpenAutoFocus={(e) => {
              e.preventDefault()
              document
                .querySelector<HTMLInputElement>('.volumeMenu input')
                ?.focus({ preventScroll: true })
            }}
          >
            <Button
              className="plain"
              aria-label={volume ? '静音' : '恢复音量'}
              onClick={() => adjust(volume ? 0 : previousVolume.current)}
            >
              {volume ? '静音' : '恢复'}
            </Button>
            <input
              type="range"
              min="0"
              max="1"
              step=".01"
              aria-label="音量"
              value={volume}
              aria-valuetext={Math.round(volume * 100) + '%'}
              onChange={(e) => adjust(e.target.valueAsNumber)}
            />
            <output>{Math.round(volume * 100)}%</output>
            <Pop.Arrow />
          </Pop.Content>
        </Pop.Portal>
      </Pop.Root>
    </div>
  )
}
