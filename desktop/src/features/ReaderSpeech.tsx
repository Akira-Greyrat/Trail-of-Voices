import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ask } from '../components/Decision'
import { Button } from '../components/ui'
import { api, client, endpoint, invalidate, queue, request } from '../services/api'
import './readerSpeech.css'

type Config = {
  voice: string
  voices: { id: string; name: string; kind: string; base?: string }[]
  bytes: number
  count: number
  limit: number
}
const settings = endpoint<Config>('reader-speech')

export function ReaderVoiceSettings({ compact = false }: { compact?: boolean }) {
  const { data, error } = useQuery({ ...settings, staleTime: 0 })
  const [busy, setBusy] = useState(false)
  const [message, notice] = useState('')
  async function change(action: 'voice' | 'clear' | 'open', voice?: string) {
    if (
      action === 'clear' &&
      !(await ask('仅删除阅读选词生成的缓存音频。章节录音和音色库会保留。', {
        title: '清空选词配音缓存？',
        accept: '清空缓存',
      }))
    )
      return
    setBusy(true)
    notice('')
    try {
      const result = await api<Config>('reader-speech/' + action, { voice })
      if (action !== 'open') client.setQueryData(settings.queryKey, result)
      if (action === 'clear') void invalidate('storage/overview')
      if (action === 'clear' && result.count) notice('部分文件正在使用，请稍后再试。')
    } catch (e) {
      notice((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (!data) return <small>{error?.message || '正在读取音色…'}</small>
  const usage =
    data.bytes >= 1048576
      ? (data.bytes / 1048576).toFixed(1) + ' MiB'
      : data.bytes
        ? Math.ceil(data.bytes / 1024) + ' KiB'
        : '0 B'
  return (
    <div className="readerVoice" data-compact={compact}>
      {compact && <strong>选词配音</strong>}
      <label>
        默认音色
        <select
          aria-label="选词默认音色"
          disabled={busy}
          value={data.voice}
          onChange={(e) => void change('voice', e.target.value)}
        >
          <option value="">基础音色</option>
          {data.voice && !data.voices.some((v) => v.id === data.voice) && (
            <option disabled value={data.voice}>
              音色已删除，请重新选择
            </option>
          )}
          {data.voices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
              {v.kind === 'lora' ? ' · LoRA ' + (v.base || '') : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="readerCache">
        <small>
          {data.count} 条 · {usage} / {data.limit / 1073741824} GiB
        </small>
        <Button icon="folder" disabled={busy} onClick={() => change('open')}>
          打开缓存目录
        </Button>
        {!compact && (
          <Button disabled={busy || !data.count} onClick={() => change('clear')}>
            清空缓存
          </Button>
        )}
      </div>
      {!compact && (
        <small>
          在阅读正文中选中文字，右键选择「生成配音」即可试听。缓存超出上限时自动清理最久未播放的音频。
        </small>
      )}
      {message && <small role="alert">{message}</small>}
    </div>
  )
}

type Clip = { key: string; task?: string; cached: boolean }

export function Pronounce({
  book,
  text,
  reading,
  pause,
  loading,
}: {
  book: string
  text: string
  reading?: string
  pause: () => void
  loading: boolean
}) {
  const [clip, setClip] = useState<Clip>()
  const [message, notice] = useState('')
  const [playing, play] = useState(false)
  const [played, finish] = useState(false)
  const { data: q, error } = useQuery({
    ...queue,
    enabled: !!clip?.task,
    refetchInterval: clip?.task ? 750 : false,
  })
  const result = clip?.task ? q?.recent?.find((t) => t.id === clip.task) : undefined
  const running = clip?.task && q?.id === clip.task
  const paused = q?.held || q?.pending?.some((t) => t.id === clip?.task && t.state === 'paused')
  const ready = !!clip && (clip.cached || result?.state === 'done')
  const failed =
    result && !ready
      ? result.msg || '生成已取消'
      : clip?.task && !ready
        ? error?.message || q?.fault
        : undefined
  const tooLong = Array.from(text).length > 128

  async function generate() {
    pause()
    notice('')
    finish(false)
    try {
      const response = await api<Clip>('reader-speech/generate', { book, text, reading })
      setClip(response)
      if (response.task) void invalidate('tasks')
    } catch (e) {
      notice((e as Error).message)
    }
  }
  useEffect(() => {
    if (failed) {
      notice(failed)
      setClip(undefined)
    }
  }, [failed])
  useEffect(() => {
    if (!clip || !ready) return
    const controller = new AbortController()
    const audio = new Audio()
    let url = ''
    const stop = (msg = '') => {
      if (controller.signal.aborted) return
      notice(msg)
      play(false)
      finish(!msg)
      setClip(undefined)
    }
    audio.onended = () => stop()
    audio.onerror = () => stop('无法播放选词配音，请重试。')
    void invalidate('reader-speech')
    async function listen(key: string) {
      try {
        const response = await request('reader-speech/audio/' + key, undefined, controller.signal)
        const blob = await response.blob()
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        audio.src = url
        await audio.play()
        if (!controller.signal.aborted) play(true)
      } catch (e) {
        stop((e as Error).message)
      }
    }
    void listen(clip.key)
    return () => {
      controller.abort()
      audio.pause()
      if (url) URL.revokeObjectURL(url)
    }
  }, [clip, ready])
  const label = playing
    ? '停止播放'
    : ready
      ? '加载配音…'
      : clip
        ? running
          ? '正在生成…'
          : paused
            ? '队列已暂停'
            : '排队中…'
        : played
          ? '再次播放'
          : '生成配音'
  return (
    <>
      <Button
        icon={playing ? 'pause' : 'speak'}
        disabled={tooLong || loading || (!!clip && !playing)}
        onClick={
          playing
            ? () => {
                play(false)
                finish(true)
                setClip(undefined)
              }
            : generate
        }
      >
        {label}
      </Button>
      {(tooLong || message) && (
        <small className="speechNotice" role="status">
          {tooLong ? '选词配音最多支持 128 字' : message}
        </small>
      )}
    </>
  )
}
