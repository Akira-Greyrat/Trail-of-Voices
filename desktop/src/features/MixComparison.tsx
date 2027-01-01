import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { WaveRows } from './WaveCompare'
import { clock } from '../components/AudioPlayer'
import { Button, Choice } from '../components/ui'
import { request, rvcInfo, when } from '../services/api'
import { report, workspace } from '../stores/workspace'

type Comparison = {
  repair?: boolean
  end?: number
  song: string
  take: string
  other: string
  start: number
  offset: number
}
type Stats = { levels: (number | null)[]; gains: number[]; matched: boolean; offset: number | null; offsets?: (number | null)[] }

// One channel per voice keeps all versions on a single playback clock.
function connect(node: HTMLAudioElement, side: number, count: number, backing?: number) {
  const context = new AudioContext()
  const splitter = context.createChannelSplitter(count + (backing === undefined ? 0 : 1))
  context.createMediaElementSource(node).connect(splitter)
  function channel(i: number, level: number) {
    const gain = context.createGain()
    splitter.connect(gain, i)
    gain.gain.value = level
    gain.connect(context.destination)
    return gain
  }
  const gains = Array.from({ length: count }, (_, i) => channel(i, i === side ? 1 : 0))
  const instrumental = backing === undefined ? undefined : channel(count, backing)
  return { context, gains, instrumental }
}

function fade(node: GainNode, level: number) {
  const now = node.context.currentTime
  node.gain.cancelAndHoldAtTime(now)
  node.gain.linearRampToValueAtTime(level, now + 0.015)
}

export function ComparisonPlayer(
  props:
    | { body: Comparison }
    | {
        trial: string
        start: number
        instrumental?: boolean
        labels?: string[]
        initialSide?: number
        onSelect?: (index: number) => void
      },
) {
  const multi = 'trial' in props && props.labels
  const labels = multi || ['A', 'B']
  const hasBacking = 'trial' in props && props.instrumental
  const [backingOn, setBackingOn] = useState(false)
  const [volume, setVolume] = useState(70)
  const audio = useRef<HTMLAudioElement>(null)
  const [streamId, renew] = useState(0)
  const routing = useRef<ReturnType<typeof connect> | null>(null)
  const [side, setSide] = useState('trial' in props ? (props.initialSide ?? 0) : 0)
  const preview = useQuery({
    queryKey: ['compare-waves', 'trial' in props ? props.trial : props.body],
    queryFn: async ({ signal }) => {
      if ('body' in props) {
        await new Promise((resolve) => setTimeout(resolve, 180))
        signal.throwIfAborted()
      }
      const response =
        'trial' in props
          ? await request(props.trial, undefined, signal)
          : await request('mix/compare', props.body, signal)
      const stats: Stats = JSON.parse(response.headers.get('X-Comparison')!)
      const blob = await response.blob()
      const decoded = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(
        await blob.arrayBuffer(),
      )
      const waves = labels.map((_, i) => {
        const samples = decoded.getChannelData(i)
        const bins = []
        const stride = Math.ceil(samples.length / 600)
        for (let j = 0; j < samples.length; j += stride) {
          let energy = 0
          const end = Math.min(j + stride, samples.length)
          for (let k = j; k < end; k++) energy += samples[k] * samples[k]
          bins.push(Math.sqrt(energy / (end - j)))
        }
        return bins
      })
      return { blob, stats, waves }
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  })
  const stats = preview.data?.stats
  const [waiting, setWaiting] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [loop, setLoop] = useState(false)
  const [position, seek] = useState(0)
  const [duration, setDuration] = useState(0)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const node = audio.current!
    if (!preview.data) return
    node.src = URL.createObjectURL(preview.data.blob)
    return () => {
      controller.current?.abort()
      node.pause()
      if (node.src) {
        URL.revokeObjectURL(node.src)
        node.removeAttribute('src')
        node.load()
      }
      // A media element cannot be attached to a second AudioContext when
      // React restores the hidden mixer after an excursion to the library.
      if (routing.current) {
        renew((id) => id + 1)
        setWaiting(false)
        setPlaying(false)
        seek(0)
        setDuration(0)
      }
      void routing.current?.context.close()
      routing.current = null
    }
  }, [streamId, preview.data])

  function switchSide(index: number) {
    setSide(index)
    if ('trial' in props) props.onSelect?.(index)
    const graph = routing.current
    if (!graph) return
    graph.gains.forEach((node, i) => fade(node, index === i ? 1 : 0))
  }

  function changeBacking(level: number) {
    setBackingOn(level > 0)
    if (level > 0) setVolume(level)
    const node = routing.current?.instrumental
    if (node) fade(node, level / 100)
  }

  async function play() {
    const node = audio.current!
    if (!node.paused) return node.pause()
    const ctrl = new AbortController()
    controller.current = ctrl
    setWaiting(true)
    try {
      routing.current ??= connect(
        node,
        side,
        labels.length,
        hasBacking ? (backingOn ? volume / 100 : 0) : undefined,
      )
      await routing.current.context.resume()
      if (ctrl.signal.aborted) return
      document.querySelectorAll('audio').forEach((other) => {
        if (other !== node) other.pause()
      })
      await node.play()
    } catch (err) {
      if (!ctrl.signal.aborted && !(err instanceof DOMException && err.name === 'AbortError'))
        report(err)
    } finally {
      if (!ctrl.signal.aborted) setWaiting(false)
    }
  }

  return (
    <>
      <audio
        key={streamId}
        ref={audio}
        loop={loop}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
      />
      {preview.isError ? (
        <div role="alert">
          {preview.error.message} <Button onClick={() => preview.refetch()}>重新加载</Button>
        </div>
      ) : (
        <WaveRows
          playing={playing}
          order={!multi && ('trial' in props || props.body.other === 'original') ? [1, 0] : undefined}
          labels={
            multi ||
            ('trial' in props
              ? ['A · 换声', 'B · 原声']
              : props.body.repair ? ['A · 修复前', 'B · 修复后'] : ['A · 主唱', props.body.other === 'original' ? 'B · 原唱' : 'B · 对比版'])
          }
          side={side}
          values={preview.data?.waves ?? []}
          position={position}
          duration={duration}
          select={switchSide}
          seek={(time, i) => {
            switchSide(i)
            audio.current!.currentTime = time
            seek(time)
          }}
        />
      )}
      <div className="mixListenRow">
        <Button onClick={play} disabled={waiting || !preview.data}>
          {waiting ? '正在匹配…' : playing ? '暂停对比' : '播放对比'}
        </Button>
        {('trial' in props || props.body.repair) && (
          <Button className="plain" aria-pressed={loop} onClick={() => setLoop(!loop)}>
            循环试听
          </Button>
        )}
        <input
          type="range"
          aria-label="对比进度"
          min={0}
          max={duration}
          step={0.01}
          value={position}
          disabled={!duration}
          onChange={(e) => {
            audio.current!.currentTime = e.target.valueAsNumber
            seek(e.target.valueAsNumber)
          }}
        />
        <small>{clock(('trial' in props ? props.start : props.body.start) + position)}</small>
      </div>
      {hasBacking && (
        <div className="mixListenRow trialBacking">
          <Button
            className="plain"
            aria-pressed={backingOn}
            onClick={() => changeBacking(backingOn ? 0 : volume)}
          >
            加入伴奏
          </Button>
          <input
            type="range"
            aria-label="试唱伴奏音量"
            min={0}
            max={100}
            value={backingOn ? volume : 0}
            aria-valuetext={(backingOn ? volume : 0) + '%'}
            onChange={(e) => changeBacking(e.currentTarget.valueAsNumber)}
          />
          <span>{backingOn ? volume + '%' : '关闭'}</span>
          <small>仅影响试听</small>
        </div>
      )}
      {stats && (
        <small role="status">
          {stats.matched && multi
            ? '已匹配响度 · ' +
              labels[side] +
              ' · ' +
              stats.levels[side] +
              ' LUFS（' +
              stats.gains[side] +
              ' dB）'
            : stats.matched
              ? '已匹配响度 · ' +
                stats.gains
                  .map((g, i) => (i ? 'B ' : 'A ') + stats.levels[i] + ' LUFS（' + g + ' dB）')
                  .join(' · ')
              : '片段中有人声过轻或静音，无法匹配响度，请换一段试听。'}
          {stats.offsets
            ? stats.offsets[side] === null && ' · 未检测到可靠偏移，使用原时间起点'
            : stats.offset == null && ' · B 未检测到可靠偏移，使用原时间起点'}
        </small>
      )}
    </>
  )
}

export function MixComparison({
  song,
  take,
  start,
  offset,
  original,
  expanded,
}: Omit<Comparison, 'other'> & {
  original: boolean
  expanded: boolean
}) {
  const { data } = useQuery({ ...rvcInfo, enabled: false })
  const [open, setOpen] = useState(expanded)
  const [selection, select] = useState('')
  const versions =
    data?.history.filter(
      (t) => t.songKey === song && t.stem !== 'backing' && t.source !== 'backing.wav',
    ) ?? []
  const options: [string, string][] = versions
    .filter((t) => t.id !== take)
    .map((t) => [t.id, t.name + ' · ' + t.pitch + ' 半音 · ' + when(t.id) + ':' + t.id.slice(13, 15)])
  if (original) options.push(['original', '原唱 · 换声前的分轨'])
  const other = options.find(([id]) => id === selection)?.[0] ?? options[0]?.[0]
  if (!other) return null
  const body = { song, take, start, offset, other }
  return (
    <div className="mixComparison">
      <div className="mixDivider">
        <b>音色 A/B 对比</b>
        <Button className="plain" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '收起对比' : '展开对比'}
        </Button>
      </div>
      {open && (
        <>
          <div className="abVersions">
            <b>A · {versions.find((t) => t.id === take)?.name}</b>
            <span>B</span>
            <Choice label="对比版本 B" options={options} value={other} onChange={select} />
            {other !== 'original' && (
              <Button onClick={() => workspace.setState({ mixTake: other })}>采用 B 主唱</Button>
            )}
          </div>
          <small>使用上方试听起点，只听人声。响度补偿仅用于对比，不影响导出。</small>
          <ComparisonPlayer key={JSON.stringify(body)} body={body} />
        </>
      )}
    </div>
  )
}
