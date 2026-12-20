import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Meter } from '../components/ui'
import { request } from '../services/api'
import { clean, go, report, workspace } from '../stores/workspace'
import type { Dataset, Recording } from './TrainingProjects'
import { TrainingReview } from './TrainingReview'
import { TrainingQuality } from './TrainingQuality'
import { duration, seconds, summarize, type Group } from './trainingStats'
import './trainingAnalysis.css'

type Open = (title: string, clips: Recording[]) => void
type Props = { project: Dataset; busy: boolean; store: (p: Dataset) => Promise<void> }
type Scan = {
  hits: { voice: number; phones: number }
  total: number
  measured: number
  warning: string
  voice: {
    median: number
    threshold: number
    rows: { id: string; score: number; flag: boolean }[]
  } | null
  phones: Record<string, string[]> | null
  message: string
}
type Progress = { stage: string; done: number; total: number }

function useScan(project: Dataset) {
  const [progress, update] = useState<Progress>()
  const [result, save] = useState<Scan>()
  const running = useRef<AbortController | null>(null)
  function stop() {
    running.current?.abort()
    running.current = null
    update(undefined)
  }
  useEffect(() => {
    save(undefined)
    return stop
  }, [project.updated])
  async function start() {
    const controller = new AbortController()
    running.current = controller
    update({ stage: '准备分析', done: 0, total: 0 })
    try {
      const response = await request(
        'training/projects/' + project.id + '/analysis',
        { updated: project.updated },
        controller.signal,
      )
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      let pending = ''
      while (!controller.signal.aborted) {
        const { value, done } = await reader.read()
        if (done) throw Error('分析已中断，请重试')
        pending += value
        const lines = pending.split('\n')
        pending = lines.pop()!
        for (const line of lines) {
          if (controller.signal.aborted) return
          const message = JSON.parse(line)
          if (message.error) throw Error(message.error)
          if (message.result) {
            save(message.result)
            return
          }
          update(message)
        }
      }
    } catch (e) {
      if (!controller.signal.aborted) report(e)
    } finally {
      if (running.current === controller) stop()
    }
  }
  return { progress, result, start, stop }
}

function Diagnostics({
  project,
  scan,
  open,
}: {
  project: Dataset
  scan: ReturnType<typeof useScan>
  open: Open
}) {
  const { result: r, progress, start, stop } = scan
  const voice = r?.voice
  const byId = new Map(project.clips.map((c) => [c.id, c]))
  const rows = (ids: string[]) => ids.flatMap((id) => byId.get(id) || [])
  const flags = voice?.rows.filter((row) => row.flag) || []
  const phones = Object.entries(r?.phones || {}).sort((a, b) => a[1].length - b[1].length)
  return (
    <section className="box taDeep">
      <div className="sectionhead">
        <b>音色一致性与日语音素</b>
        {r && !progress && (
          <small>
            复用缓存 · 声纹 {r.hits.voice} 条 · 音素 {r.hits.phones} 条
          </small>
        )}
        {progress ? (
          <Button key="cancel" onClick={stop}>
            取消分析
          </Button>
        ) : (
          <Button icon="play" onClick={start}>
            {r ? '重新分析' : '开始分析'}
          </Button>
        )}
      </div>
      {progress ? (
        <div role="status">
          {progress.stage} · {progress.done} / {progress.total}
          <Meter label="分析进度" value={(100 * progress.done) / (progress.total || 1)} />
        </div>
      ) : !r ? (
        <small>
          按需使用本机 CAMPPlus 和日语词典，无需下载。结果仅供复听参考，再次分析时只处理发生变化的素材。
        </small>
      ) : (
        <div className="taColumns">
          <div>
            <h3>音色一致性</h3>
            {voice ? (
              <>
                <p>
                  已测 {r.measured} / {r.total} 条 · 相似度中位数 {voice.median}
                </p>
                <div className="taLinks">
                  <button
                    disabled={!flags.length}
                    onClick={() => open('音色偏离', rows(flags.map((x) => x.id)))}
                  >
                    音色偏离 <b>{flags.length}</b>
                  </button>
                  <button onClick={() => open('音色相似度从低到高', rows(voice.rows.map((x) => x.id)))}>
                    从最低分复听 · {voice.rows[0].score}
                  </button>
                </div>
                <small>
                  与其余录音的平均声纹比对，低于 {voice.threshold}{' '}
                  时提示。噪声、语气和录音设备也会影响分值，需听辨是否混入其他人声。
                </small>
              </>
            ) : (
              <p>
                {r.warning ||
                  (r.total < 5
                    ? '至少需要 5 条时长在 1 至 30 秒的有效录音。'
                    : '仅成功提取 ' + r.measured + ' 条声纹，请检查录音与模型。')}
              </p>
            )}
          </div>
          <div>
            <h3>
              常用日语音素{' '}
              {r.phones && phones.filter(([, ids]) => ids.length).length + ' / ' + phones.length}
            </h3>
            {r.phones ? (
              <>
                <small>
                  根据可训练台词推算，未标注语言按日语处理。数字为包含该音素的录音数，灰色表示未覆盖。
                </small>
                <div className="taPhones">
                  {phones.map(([phone, ids]) => (
                    <button
                      key={phone}
                      disabled={!ids.length}
                      onClick={() => open('音素 ' + phone, rows(ids))}
                    >
                      {phone} <b>{ids.length}</b>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p>{r.message}</p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

function Distribution({ title, groups, open }: { title: string; groups: Group[]; open: Open }) {
  const total = groups.reduce((n, [, rows]) => n + rows.length, 0)
  return (
    <div className="taDist">
      <h3>{title}</h3>
      {groups.map(([label, rows]) => (
        <button
          key={label}
          disabled={!rows.length}
          title={label + ' · ' + rows.length + ' 条 · ' + duration(seconds(rows))}
          onClick={() => open(title + ' · ' + label, rows)}
        >
          <span>{label}</span>
          <i>
            <i style={{ width: (100 * rows.length) / (total || 1) + '%' }} />
          </i>
          <b>{rows.length}</b>
        </button>
      ))}
    </div>
  )
}

export function TrainingAnalysis(props: Props) {
  const { project } = props
  const { name, role, clips, quality } = project
  const data = useMemo(() => summarize(project), [project])
  const { valid, ready, blocked, total, usable, stats, bins, states, issues, repeated } = data
  const [time, setTime] = useState(false)
  const [subset, select] = useState<{ title: string; ids: string[]; scroll: number }>()
  const scan = useScan(project)
  const scores = useMemo(
    () => new Map(scan.result?.voice?.rows.map((row) => [row.id, row.score])),
    [scan.result],
  )
  const main = () => document.getElementById('main')
  useEffect(() => {
    main()?.scrollTo(0, 0)
  }, [project.id])
  const open: Open = (title, items) => {
    select({ title, ids: items.map((c) => c.id), scroll: main()?.scrollTop || 0 })
    main()?.scrollTo(0, 0)
  }
  if (subset)
    return (
      <>
        <div className="sectionhead taReturn">
          <Button
            onClick={async () => {
              if (!(await clean())) return
              workspace.setState({ dirty: false })
              select(undefined)
              requestAnimationFrame(() => main()?.scrollTo(0, subset.scroll))
            }}
          >
            返回分析
          </Button>
          <b>
            {subset.title} · {subset.ids.length} 条
          </b>
          <small>{name}</small>
        </div>
        <TrainingReview {...props} subset={subset.ids} scores={scores} />
      </>
    )
  const values = bins.map((rows) => (time ? seconds(rows) : rows.length))
  const maximum = Math.max(...values, 1)
  const ratio = total ? (100 * usable) / total : 0
  const canStart = ready.length >= 2 && !blocked.length
  const advice = blocked.length
    ? '已确认的录音中有 ' + blocked.length + ' 条超出 0.5–30 秒，请先调整切点或排除。'
    : ready.length < 2
      ? '至少需要 2 条可训练录音。先补齐台词并复核录音。'
      : usable < 60
        ? '可先短训试听。有效素材不足 1 分钟，建议补充不同语气和句式的录音。'
        : quality.pending
          ? '建议先复听语速偏离的台词，核对漏字、多字和切点。'
          : ready.length < valid.length
            ? '其余录音需补齐台词或复核后才能加入训练。'
            : '建议抽听不同长度的录音，确认音色与标注一致。'
  return (
    <div className="ta">
      <section className="box taOverview">
        <div className="sectionhead">
          <div className="line">
            <b>{name}</b>
            <small>角色 · {role}</small>
          </div>
          <Button className="plain" onClick={() => go('training', { trainingTab: 'projects' })}>
            查看训练项目
          </Button>
        </div>
        <div className="taKpis">
          <div>
            <small>可训练时长</small>
            <strong>{duration(usable)}</strong>
          </div>
          <div>
            <small>可训练 / 总条数</small>
            <strong>
              {ready.length} / {clips.length}
            </strong>
          </div>
          <div title="可训练时长占有效选区总时长的比例">
            <small>有效时长利用率</small>
            <strong>{total ? Number(ratio.toFixed(1)) + '%' : '—'}</strong>
          </div>
          <div>
            <small>有效选区总时长</small>
            <strong>{duration(total)}</strong>
          </div>
        </div>
        <div className="taStates">
          {states.map(([label, items]) => (
            <button key={label} disabled={!items.length} onClick={() => open(label, items)}>
              {label} <b>{items.length}</b>
            </button>
          ))}
        </div>
        <div className={'taAdvice' + (canStart ? '' : ' attention')}>
          <b>{canStart ? '素材可训练' : '素材待处理'}</b>
          <span>{advice}</span>
          {!!blocked.length && (
            <button onClick={() => open('超出训练时长范围', blocked)}>查看录音</button>
          )}
        </div>
      </section>
      <div className="taColumns">
        <section className="box">
          <div className="sectionhead">
            <b>选区时长分布</b>
            <div className="taSwitch">
              {['条数', '时长'].map((label, i) => (
                <button key={label} aria-pressed={time === !!i} onClick={() => setTime(!!i)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="taPlot">
            {values.map((n, i) => {
              const label = i === 15 ? '15 秒及以上' : i + ' 至不足 ' + (i + 1) + ' 秒'
              const hint = label + ' · ' + bins[i].length + ' 条 · ' + duration(seconds(bins[i]))
              return (
                <button
                  key={i}
                  title={hint}
                  aria-label={hint}
                  disabled={!n}
                  onClick={() => open(label, bins[i])}
                >
                  <div>
                    <i style={{ height: (100 * n) / maximum + '%' }}>
                      {!!n && <small>{time ? Number(n.toFixed(1)) : n}</small>}
                    </i>
                  </div>
                  <span>{i === 15 ? '15+' : i}</span>
                </button>
              )
            })}
          </div>
          <small>横轴为秒数，点击柱形复听{time ? ' · 纵轴为累计秒数' : ''}</small>
          <div className="taQuantiles">
            {['最短', 'P10', '中位数', '平均', 'P90', '最长'].map((label, i) => (
              <div key={label}>
                <small>{label}</small>
                <b>{valid.length ? Number(stats[i].toFixed(2)) + 's' : '—'}</b>
              </div>
            ))}
          </div>
        </section>
        <section className="box taCheck">
          <div className="sectionhead">
            <b>建议复听</b>
            <small>同一条可有多项提示</small>
          </div>
          <div className="taLinks">
            {issues.map(([label, rows]) => (
              <button key={label} disabled={!rows.length} onClick={() => open(label, rows)}>
                {label}
                <b>{rows.length}</b>
              </button>
            ))}
          </div>
          <small>
            {quality.groups.some((g) => g.count >= quality.minimum)
              ? '按同语言语速中位数的 ≤ ' +
                quality.thresholds.slow +
                ' 倍和 ≥ ' +
                quality.thresholds.fast +
                ' 倍筛查，已核对的略过。'
              : '同语言可比录音满 ' +
                quality.minimum +
                ' 条后筛查语速，当前共 ' +
                quality.count +
                ' 条。'}
          </small>
        </section>
      </div>
      <section className="box">
        <div className="sectionhead">
          <b>音频质量</b>
          <small>按有效选区统计 · 不含已排除、静音或损坏的录音</small>
        </div>
        <div className="taFour">
          <Distribution title="平均电平 · dBFS" groups={data.volume} open={open} />
          <Distribution title="低电平占比" groups={data.quiet} open={open} />
          <Distribution title="低电平 P10 · dBFS" groups={data.floor} open={open} />
          <Distribution title="近满幅采样占比" groups={data.clipping} open={open} />
        </div>
        <small>
          每 20 毫秒测一次音量。低于 −50 dBFS 的片段占比达到 40% 时建议复听，可能有留白或轻声。P10
          可辅助排查底噪，连续讲话也会使它偏高。
        </small>
      </section>
      <section className="box">
        <div className="sectionhead">
          <b>台词与来源</b>
          <small>每个项目对应一个角色，未标注语言时按日语筛查语速</small>
        </div>
        <div className="taFour">
          <Distribution title="录音来源" groups={data.sources} open={open} />
          <Distribution title="语言标注" groups={data.languages} open={open} />
          <Distribution title="台词文字特征" groups={data.writing} open={open} />
          <div className="taRepeat">
            <h3>重复台词 · {repeated.length} 组</h3>
            <small>忽略标记、标点、空格及大小写，保留所有版本。</small>
            <div>
              {repeated.map(([key, rows]) => (
                <button key={key} title={rows[0].text} onClick={() => open('相同台词', rows)}>
                  <span>{rows[0].text}</span>
                  <b>× {rows.length}</b>
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
      <Diagnostics open={open} project={project} scan={scan} />
      <TrainingQuality rulesOnly {...props} />
    </div>
  )
}
