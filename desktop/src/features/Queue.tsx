import { isMultilingual, multilingualNames } from '../services/models'
import { ask } from '../components/Decision'
import { useLive } from '../services/events'
import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import * as Pop from '@radix-ui/react-popover'
import {
  api,
  client,
  queue,
  refreshQueue,
  speech,
  endpoint,
  invalidate,
  modelName,
} from '../services/api'
import type { Item, Status, Transfer, Take, Queue as Snapshot } from '../services/types'
import { go, notify, workspace } from '../stores/workspace'
import { Button, Icon, Meter } from '../components/ui'

export async function change(action: string, id?: string) {
  const previous = client.getQueryData(queue.queryKey)
  const result = await api<Snapshot>('tasks/' + action, { id })
  if ((client.getQueryData(queue.queryKey)?.revision ?? -1) <= result.revision)
    client.setQueryData(queue.queryKey, result)
  const related = [previous, ...(previous?.pending || []), ...(previous?.recent || [])].filter(
    (x) => x?.project && (!id || id === x.id),
  )
  if (related.length) await invalidate('projects', ...related.map((x) => 'projects/' + x?.project))
  if (result.held && ['retry', 'resume'].includes(action)) notify('任务已排队，请点击「继续队列」')
  await refreshQueue()
}
export async function stop(id?: string) {
  if (!id && !(await ask('取消当前、等待和已暂停的所有任务？已完成的结果会保留。'))) return
  await change(id ? 'cancel' : 'cancelAll', id)
}
function Row({
  item,
  active = false,
  index = 0,
  total = 0,
}: {
  item: Item & Status & { cancelling?: boolean }
  active?: boolean
  index?: number
  total?: number
}) {
  const paused = item.state === 'paused',
    queued = item.state === 'queued',
    waiting = paused || queued
  const label = active
    ? item.cancelling
      ? '停止中'
      : '运行中'
    : paused
      ? '已暂停'
      : item.msg === '等待释放显存'
        ? '等待显存'
        : '等待中'
  return (
    <div className={'queueRow ' + (waiting ? 'waiting' : item.state)}>
      <div>
        <b title={item.text}>
          {!!item.priority && <span className="priorityFlag">优先 </span>}
          {item.text}
        </b>
        <small>
          {item.bookId ? '有声书 · ' + item.batchName + ' · ' : ''}
          {item.lineNo ? '第 ' + item.lineNo + ' / ' + item.batchSize + ' 句' : item.label} ·{' '}
          {item.kind === 'tts'
            ? item.voiceName + ' · ' + (isMultilingual(item.model) ? multilingualNames[item.model] : item.model === 'qwen3-tts' ? 'Qwen3-TTS' : item.model + ' · ' + item.steps + ' 步')
            : item.kind === 'preload'
              ? modelName(item.model)
              : item.model}
        </small>
      </div>
      <span>{label}</span>
      {waiting && (
        <div className="taskOrder">
          <Button
            className="plain"
            aria-pressed={!!item.priority}
            title={item.priority ? '恢复普通优先级' : '高优先级任务先执行，不中断当前任务'}
            onClick={() => change(item.priority ? 'normal' : 'high', item.id)}
          >
            {item.priority ? '普通' : '优先'}
          </Button>
          <Button
            className="plain"
            disabled={!index}
            title="在同优先级中置顶"
            aria-label={'置顶 ' + item.text}
            onClick={() => change('first', item.id)}
          >
            置顶
          </Button>
          <Button
            className="plain"
            disabled={!index}
            title="上移"
            aria-label={'上移 ' + item.text}
            onClick={() => change('up', item.id)}
          >
            ↑
          </Button>
          <Button
            className="plain"
            disabled={index === total - 1}
            title="下移"
            aria-label={'下移 ' + item.text}
            onClick={() => change('down', item.id)}
          >
            ↓
          </Button>
        </div>
      )}
      {(active || waiting) && (
        <>
          <Button
            className="plain"
            disabled={item.cancelling}
            title={
              active
                ? item.kind === 'training_lora' && item.model?.includes('说话人嵌入')
                  ? '中断后保留嵌入权重，继续时会从头训练'
                : item.kind === 'rvc_train'
                  ? '保留已提取的特征和训练检查点'
                : item.kind === 'song'
                  ? '继续时从头分离当前歌曲'
                : item.kind === 'cover_run'
                  ? '保留已完成步骤，继续时重新执行中断的步骤'
                : item.kind === 'lyrics'
                  ? '继续时重新识别本曲歌词'
                : item.kind === 'rvc'
                  ? '继续时重新转换当前音频'
                : item.kind === 'tts'
                  ? '继续时重新生成当前句'
                  : item.kind === 'preload'
                    ? '继续时重新加载模型'
                    : item.kind === 'training_check'
                      ? '继续时重新执行训练检查'
                      : item.kind === 'training_asr'
                        ? '继续时重新转写本次录音'
                        : item.kind === 'training_compare'
                          ? '继续时重新生成两段试听'
                          : '暂停计算，继续时优先使用已保存的断点'
                : undefined
            }
            onClick={() => change(paused ? 'resume' : 'pause', item.id)}
          >
            {paused ? '继续' : '暂停'}
          </Button>
          <Button
            className="plain"
            disabled={item.cancelling}
            aria-label={'取消任务 ' + item.text}
            onClick={() => stop(item.id)}
          >
            取消
          </Button>
        </>
      )}
      {(active || item.msg?.includes('已保存')) && (
        <div className="queueDetail">
          <small title={item.msg}>{item.msg}</small>
          {active && <Meter label="当前任务" value={item.percent} />}
        </div>
      )}
    </div>
  )
}
export function Queue() {
  const live = useLive()
  const { data: q } = useQuery({
    ...queue,
    refetchInterval: live
      ? false
      : (query) =>
          query.state.error
            ? 1800
            : query.state.data?.state === 'running' || query.state.data?.waiting
              ? 400
              : query.state.data?.resident
                ? 5000
                : false,
    refetchIntervalInBackground: true,
  })
  const lastCheck = q?.recent?.find((t) => t.kind === 'training_check')
  const finished = q?.completions?.done
  const countBadge = useRef<HTMLElement>(null)
  const previousCount = useRef(finished)
  useEffect(() => {
    const previous = previousCount.current
    previousCount.current = finished
    const badge = countBadge.current
    if (badge && previous !== undefined && finished !== undefined && finished > previous &&
        document.documentElement.matches('.azureMotion, .ef:not(.reduced)')) {
      badge.classList.add('taskComplete')
      const timer = window.setTimeout(() => badge.classList.remove('taskComplete'), 700)
      return () => {
        window.clearTimeout(timer)
        badge.classList.remove('taskComplete')
      }
    }
  }, [finished])
  const lastRvc = q?.recent?.find((t) => t.kind === 'rvc' || t.kind === 'rvc_train')
  const lastSong = q?.recent?.find((t) => t.kind === 'song')
  const lastLyrics = q?.recent?.find((t) => t.kind === 'lyrics')
  const lastCover = q?.recent?.find((t) => t.kind === 'cover_run')
  useEffect(() => {
    if (lastCover?.runId) void invalidate('cover/projects','songs/info','rvc/info','cover/runs',
      'lyrics/'+lastCover.songKey,'cover/runs/'+lastCover.runId)
  },[lastCover?.id,lastCover?.updated])
  useEffect(() => {
    if (lastLyrics?.songKey) void invalidate('lyrics/' + lastLyrics.songKey)
  }, [lastLyrics?.id, lastLyrics?.updated])
  useEffect(() => {
    if (lastSong) void invalidate('songs/info')
  }, [lastSong?.id, lastSong?.updated])
  useEffect(() => {
    if (lastRvc) void invalidate('rvc/info', ...(lastRvc.kind === 'rvc_train' ? ['training/projects'] : []))
  }, [lastRvc?.id, lastRvc?.updated])
  useEffect(() => {
    if (lastCheck) void invalidate('training/environment')
  }, [lastCheck?.id, lastCheck?.state, lastCheck?.updated])
  const lastTraining = q?.recent?.find((t) => t.kind === 'training_lora')
  useEffect(() => {
    if (lastTraining?.trainingId)
      void invalidate('training/environment', 'training/projects', 'training/projects/' + lastTraining.trainingId + '/runs')
  }, [lastTraining?.id, lastTraining?.updated])
  const lastDraft = q?.recent?.find((t) => t.kind === 'training_asr')
  useEffect(() => {
    if (lastDraft?.trainingId)
      void invalidate('training/projects', 'training/projects/' + lastDraft.trainingId)
  }, [lastDraft?.id, lastDraft?.updated])
  const done = q?.lastDone
  useEffect(() => {
    const previous = client.getQueryData(speech.queryKey)
    if (!done || !previous || previous.history[0]?.id === done) return
    const controller = new AbortController()
    const cursor = previous.history[0]?.id || ''
    api<Take[]>('tts/history?after=' + encodeURIComponent(cursor), undefined, controller.signal)
      .then((added) => {
        if (controller.signal.aborted || !added.length) return
        client.setQueryData(speech.queryKey, (old) => {
          if (!old) return old
          const ids = new Set(old.history.map((x) => x.id))
          return { ...old, history: [...added.filter((x) => !ids.has(x.id)), ...old.history] }
        })
      })
      .catch(() => {
        if (!controller.signal.aborted) void client.invalidateQueries(speech)
      })
    return () => controller.abort()
  }, [done])
  const highCount = q?.pending?.filter((t) => t.priority).length || 0
  const busy = q?.state === 'running',
    count = (q?.waiting ?? 0) + Number(busy),
    paused = q?.pending?.filter((x) => x.state === 'paused').length || 0
  return (
    <Pop.Root>
      <Pop.Trigger id="queueChip" className={busy ? 'busy' : ''}>
        <Icon name="menu" />
        {q?.fault ? '队列异常' : q?.held ? '队列已暂停' : '任务队列'}
        <b id="queueCount" ref={countBadge}>{count}</b>
        {busy && (
          <span id="queueMeter" className={q.percent == null ? 'loading' : ''}>
            <i style={{ width: (q.percent ?? 0) + '%' }} />
          </span>
        )}
      </Pop.Trigger>
      <Pop.Portal>
        <Pop.Content id="queuePanel" align="end" sideOffset={6} collisionPadding={12}>
          <div className="line">
            <b>任务中心</b>
            <small id="queueSummary">
              {q?.held
                ? '已暂停调度'
                : count
                  ? [
                      busy && '运行中 1',
                      (q?.waiting || 0) > paused && '等待 ' + ((q?.waiting || 0) - paused),
                      paused > 0 && '暂停 ' + paused,
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : ''}
            </small>
            <Button
              className="plain"
              id="queueHold"
              onClick={() => change(q?.held ? 'continue' : 'hold')}
            >
              {q?.held ? '继续队列' : '暂停队列'}
            </Button>
            {count > 0 && (
              <Button id="queueCancelAll" className="plain" onClick={() => stop()}>
                全部取消
              </Button>
            )}
            <Pop.Close className="plain" aria-label="关闭队列">
              <Icon name="close" />
            </Pop.Close>
          </div>
          {q?.fault && (
            <div role="alert" className="taskHint">
              {q.fault}
            </div>
          )}
          {q?.held && !q.fault && (
            <div className="taskHint">
              {q.reason ||
                (busy
                  ? '当前任务将继续执行，后续任务已暂停。'
                  : '点击「继续队列」开始调度。单独暂停的任务需分别继续。')}
            </div>
          )}
          {busy && q.id && (
            <div id="queueNow">
              <Row item={q as Item & Status} active />
            </div>
          )}
          <div id="queueList">
            {q?.pending?.map((j, index) => (
              <Row
                key={j.id}
                item={j}
                index={j.priority ? index : index - highCount}
                total={j.priority ? highCount : q.waiting - highCount}
              />
            ))}
            {!count && !q?.fault && (
              <div className="queueEmpty">
                <Icon name="speak" />
                队列为空
              </div>
            )}
          </div>
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}
export const transfer = endpoint<Transfer>('transfer')
export function Downloads() {
  const live = useLive()
  const { data } = useQuery({
    ...transfer,
    refetchInterval: live ? false : (q) => (q.state.data?.state === 'running' ? 850 : false),
    refetchIntervalInBackground: true,
  })
  const running = data?.state === 'running'
  const active = useRef(false)
  useEffect(() => {
    if (active.current && !running) {
      if (data?.installedVersion) workspace.setState({ setupVersion: data.installedVersion })
      invalidate('info', 'tts/info', 'training/environment', 'tts/tags', 'cover/info', 'rvc/info', 'songs/info')
    }
    active.current = running
  }, [running, data?.installedVersion])
  if (!running) return null
  return (
    <Button id="downloadState" onClick={() => go('setup', { setupTab: data.scope === 'tts' ? 'speech' : data.scope === 'cover' ? 'cover' : 'separation' })}>
      {data.importing ? '导入中' : '下载中'} · {data.total ? Math.round((100 * data.done) / data.total) + '%' : '配置中'}
    </Button>
  )
}
