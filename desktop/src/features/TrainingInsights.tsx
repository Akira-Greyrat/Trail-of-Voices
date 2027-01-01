import { ask } from '../components/Decision'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Numeric, Meter, ErrorView } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { api, endpoint, invalidate, queue, refreshQueue, size } from '../services/api'
import { notify } from '../stores/workspace'
import { stop, change } from './Queue'

export function durationLabel(seconds: number) {
  const n = Math.ceil(seconds)
  if (n < 60) return n + ' 秒'
  if (n < 3600) return Math.floor(n / 60) + ' 分 ' + (n % 60) + ' 秒'
  return Math.floor(n / 3600) + ' 小时 ' + Math.floor((n % 3600) / 60) + ' 分'
}

type Point = [number, number]
export function LossChart({ path, live = false }: { path: string; live?: boolean }) {
  const { data: points = [], error } = useQuery({
    ...endpoint<Point[]>(path + '/metrics'),
    refetchInterval: live ? 2000 : false,
    refetchOnMount: 'always',
  })
  if (error) return <ErrorView error={error} />
  return <LossPlot points={points} />
}

export function LossPlot({
  points,
  title = '训练损失',
  unit = '步',
}: {
  points: Point[]
  title?: string
  unit?: string
}) {
  const [cursor, select] = useState<number>()
  if (!points.length) return null
  const values = points.map((p) => p[1])
  const low = Math.min(...values),
    high = Math.max(...values)
  const first = points[0][0],
    end = points[points.length - 1][0]
  const x = (step: number) => (first === end ? 500 : (1000 * (step - first)) / (end - first))
  const y = (loss: number) => (low === high ? 50 : 94 - (88 * (loss - low)) / (high - low))
  const position = Math.min(cursor ?? points.length - 1, points.length - 1)
  const [step, loss] = points[position]
  return (
    <div className="lossChart">
      <div className="line">
        <b>{title}</b>
        <small>
          最低 {low} · 最高 {high}
        </small>
        <strong>
          第 {step} {unit} · {loss}
        </strong>
      </div>
      <div
        className="lossPlot"
        role="slider"
        tabIndex={0}
        aria-label={'查看各' + unit + '损失'}
        aria-valuemin={first}
        aria-valuemax={end}
        aria-valuenow={step}
        aria-valuetext={'第 ' + step + ' ' + unit + '，损失 ' + loss}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          const target = ((e.clientX - box.left) / box.width) * (end - first) + first
          const right = points.findIndex((p) => p[0] >= target)
          select(
            right < 0
              ? undefined
              : right && target - points[right - 1][0] < points[right][0] - target
                ? right - 1
                : right,
          )
        }}
        onPointerLeave={() => select(undefined)}
        onBlur={() => select(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') select(Math.max(0, position - 1))
          else if (e.key === 'ArrowRight') select(Math.min(points.length - 1, position + 1))
          else if (e.key === 'Home') select(0)
          else if (e.key === 'End') select(undefined)
          else return
          e.preventDefault()
        }}
      >
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">
          <path
            d="M0 6H1000M0 50H1000M0 94H1000"
            stroke="var(--line)"
            vectorEffect="non-scaling-stroke"
          />
          <polyline
            points={points.map(([s, l]) => x(s) + ',' + y(l)).join(' ')}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          <path d={'M' + x(step) + ' 0v100'} stroke="currentColor" opacity=".45" strokeDasharray="3 3" />
        </svg>
        <i style={{ left: x(step) / 10 + '%', top: y(loss) + '%' }} />
      </div>
      <div className="line">
        <small>第 {first} 步</small>
        <small>{end > first ? '第 ' + end + ' 步' : ''}</small>
      </div>
    </div>
  )
}

type Pair = { a: string; b: string; text: string; seed: number; attempt: string }
type Storage = {
  items: {
    id: string
    size: number
    step: number
    removable: boolean
    published: boolean
    publishable: boolean
  }[]
  pair?: Pair
}
function label(id: string) {
  if (id === 'base') return '基础模型'
  if (id === 'checkpoint_final') return '最终权重'
  return '第 ' + Number(id.slice(11)) + ' 步'
}
function Playback({ pair, root }: { pair: Pair; root: string }) {
  const [side, switchTo] = useState<'a' | 'b'>('a')
  const [auto, play] = useState(false)
  return (
    <div className="audition">
      <div className="line">
        <div className="actions">
          {(['a', 'b'] as const).map((key) => (
            <Button
              key={key}
              aria-pressed={side === key}
              onClick={() => {
                switchTo(key)
                play(true)
              }}
            >
              {key.toUpperCase()} · {label(pair[key])}
            </Button>
          ))}
        </div>
        <small>种子 {pair.seed} · 40 步</small>
      </div>
      <p>{pair.text}</p>
      <AudioPlayer key={side} path={root + '/' + pair.attempt + '/' + side} auto={auto} />
    </div>
  )
}

export function Checkpoints({ project, run }: { project: string; run: string }) {
  const base = 'training/projects/' + project + '/runs/' + run
  const path = base + '/checkpoints'
  const { data: q } = useQuery(queue)
  const current = q?.trainingId === project ? q : q?.pending?.find((t) => t.trainingId === project)
  const task = current?.kind === 'training_compare' && current.runId === run ? current : undefined
  const last = q?.recent?.find(
    (t) => t.kind === 'training_compare' && t.trainingId === project && t.runId === run,
  )
  const { data, error } = useQuery({ ...endpoint<Storage>(path), refetchOnMount: 'always' })
  useEffect(() => {
    void invalidate(path)
  }, [path, last?.id, last?.updated, task?.state])
  const [text, edit] = useState('今日はどんな一日だった？')
  const [seed, setSeed] = useState(42)
  const [a, setA] = useState('')
  const [b, setB] = useState('checkpoint_final')
  if (error) return <ErrorView error={error} />
  if (!data) return null
  const { items, pair } = data
  const options: [string, string][] = [['base', '基础模型']]
  for (const item of items) options.push([item.id, label(item.id)])
  const left = options.some((o) => o[0] === a) ? a : items.find((i) => i.removable)?.id || 'base'
  const right = options.some((o) => o[0] === b) ? b : 'checkpoint_final'
  async function compare() {
    await api(base + '/compare', { a: left, b: right, text: text.trim(), seed })
    await refreshQueue()
    if (q?.held) notify('试听已排队，请在标题栏继续队列')
  }
  return (
    <div className="checkpointBox">
      <div className="line">
        <b>对比试听</b>
        <small>使用相同台词、种子和 40 步采样，不加入生成历史</small>
      </div>
      <div className="loraFields">
        <label>
          版本 A<Choice label="版本 A" value={left} options={options} onChange={setA} />
        </label>
        <label>
          版本 B<Choice label="版本 B" value={right} options={options} onChange={setB} />
        </label>
        <Numeric label="试听种子" value={seed} max={2147483647} step={1} onChange={setSeed} />
      </div>
      <div className="auditionText">
        <input
          aria-label="试听台词"
          placeholder="输入日语试听台词"
          maxLength={500}
          value={text}
          onChange={(e) => edit(e.target.value)}
        />
        {task ? (
          <Button disabled={q?.id === task.id && q?.cancelling} onClick={() => stop(task.id)}>
            取消试听
          </Button>
        ) : (
          <Button
            icon="speak"
            className="primary"
            disabled={
              !!current ||
              !text.trim() ||
              left === right ||
              !Number.isInteger(seed) ||
              seed < 0 ||
              seed > 2147483647
            }
            onClick={compare}
          >
            生成对比
          </Button>
        )}
      </div>
      {left === right && <small>请选择两个不同的版本</small>}
      {task && (
        <div className="line">
          <small>{task.msg}</small>
          {task.state === 'paused' ? (
            <Button onClick={() => change('resume', task.id)}>继续试听</Button>
          ) : (
            <Meter label="试听进度" value={task.percent} />
          )}
        </div>
      )}
      {!task && last?.state === 'error' && <small role="alert">{last.msg}</small>}
      {pair && (
        <Playback key={pair.attempt} root={'training/audio/' + project + '/' + run} pair={pair} />
      )}
      <details>
        <summary>
          检查点存储 · {items.length} 个 · {size(items.reduce((n, i) => n + i.size, 0))}
        </summary>
        {items.map((item) => (
          <div className="line" key={item.id}>
            <span>{label(item.id)}</span>
            <small>{size(item.size)}</small>
            {item.publishable && (
              <Button
                icon="library"
                disabled={item.published}
                onClick={async () => {
                  const voice = await api<{ name: string }>(base + '/publish-step', { id: item.id })
                  await invalidate('tts/info', path)
                  notify('已加入音色库 · ' + voice.name)
                }}
              >
                {item.published ? '已入库' : '保存音色'}
              </Button>
            )}
            {item.removable ? (
              <Button
                disabled={!!current}
                onClick={async () => {
                  if (
                    !(await ask(
                      '永久删除' +
                        label(item.id) +
                        '的中间检查点，释放 ' +
                        size(item.size) +
                        '？已生成的试听和最终权重会保留。',
                    ))
                  )
                    return
                  const response = await api<{ released: number }>(base + '/cleanup', { id: item.id })
                  await invalidate(path)
                  notify('已释放 ' + size(response.released))
                }}
              >
                清理
              </Button>
            ) : (
              <span>保留</span>
            )}
          </div>
        ))}
      </details>
    </div>
  )
}
