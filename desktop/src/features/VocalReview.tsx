import { useRef, useState } from 'react'
import { clock } from '../components/AudioPlayer'
import { Button } from '../components/ui'
import { api, invalidate, refreshQueue } from '../services/api'
import { report, workspace, notify } from '../stores/workspace'
import type { MixDraft } from './SongMixer'

type Span = { start: number; end: number; reason: string }
type Point = { start: number; end: number; score: number; target?: number; suspect: boolean }
export type VocalCheck = {
  count: number
  flags: Span[]
  similarity?: { start: number; original: number; before?: number; after?: number }
  stability?:
    | { status: 'short' | 'missing' | 'failed' | 'uncertain'; count?: number }
    | {
        status: 'ok'
        count: number
        median: number
        threshold: number
        windows: Point[]
        regions: Span[]
      }
}
const notices = {
  short: '有效人声不足 6 个窗口，暂时无法估计整曲音色。',
  missing: '缺少声纹模型，可在分离提取环境中配置。',
  failed: '声纹分析未完成，其他人声检查结果已保留。',
  uncertain: '未能确定主唱的基准音色，请人工复听。',
}
type Props = {
  repairTake?: string
  draft?: MixDraft
  initial?: VocalCheck
  duration: number
  route?: string
  mix?: { song: string; take: string; offset: number }
  play: (start: number, end: number) => void
  disabled?: boolean
}
export function VocalReview({
  initial,
  duration,
  route,
  mix,
  play,
  disabled,
  repairTake,
  draft,
}: Props) {
  const [submitting, setSubmitting] = useState(false)
  const [updated, setUpdated] = useState<VocalCheck>()
  const [busy, setBusy] = useState(false)
  const [hover, focus] = useState<Point>()
  const panel = useRef<HTMLDetailsElement>(null)
  const check = updated ?? initial
  const stats = check?.stability
  const sim = check?.similarity
  const steady = stats?.status === 'ok' ? stats : undefined
  const drift = steady?.regions ?? []
  const other = (check?.count ?? 0) - drift.length
  async function scan() {
    setBusy(true)
    try {
      const result = await api<VocalCheck>(route ? route + '/vocal-check' : 'mix/vocal-check', mix ?? {})
      setUpdated(result)
      focus(undefined)
      if (panel.current) panel.current.open = true
      if (route) await invalidate(route)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  const inactive = disabled || !duration
  async function repair() {
    if (!check || !repairTake) return
    setSubmitting(true)
    try {
      const result = await api<{ runId: string }>('cover/repair', {
        take: repairTake,
        ...(mix
          ? {
              song: mix.song,
              draft,
              report: { count: check.count, flags: check.flags, stability: { regions: drift } },
            }
          : {}),
      })
      await refreshQueue()
      workspace.setState({ coverHistory: 'run:' + result.runId })
      notify('已加入修复队列，原主唱和成品将保留')
    } catch (e) {
      report(e)
    } finally {
      setSubmitting(false)
    }
  }
  function buttons(items: Span[]) {
    return (
      <div className="actions">
        {items.map(({ start, end, reason }) => (
          <Button key={start + reason} disabled={inactive} icon="play" onClick={() => play(start, end)}>
            {clock(start)} – {clock(end)} · {reason}
          </Button>
        ))}
      </div>
    )
  }
  return (
    <div className="vocalCheck">
      <div className="mixHint">
        <b>全曲音色检测</b>
        <small role="status">
          {busy
            ? '正在逐段分析主唱…'
            : steady
              ? steady.count +
                ' 个有效窗口 · ' +
                (drift.length ? drift.length + ' 处疑似漂移' : '未发现明显漂移')
              : stats && stats.status !== 'ok'
                ? notices[stats.status]
                : '检查主唱音色、音高和异常静音'}
        </small>
        <Button disabled={busy} onClick={scan}>
          {stats ? '重新检测' : '开始检测'}
        </Button>
      </div>
      {repairTake && !!check?.count && (
        <div className="mixHint">
          <small>按检测区间从原人声重新换声，另存修复版并复查。原版不变。</small>
          <Button disabled={busy || submitting || disabled} onClick={repair}>
            自动修复异常片段
          </Button>
        </div>
      )}
      <details ref={panel} hidden={!check}>
        <summary>人声复查 · {check?.count ? check.count + ' 处建议复听' : '查看检测结果'}</summary>
        {steady && (
          <>
            <div className="mixHint">
              <b>音色一致性</b>
              <small>
                相似度中位数 {steady.median} · 复查阈值 {steady.threshold}
              </small>
            </div>
            {duration > 0 && (
              <div
                className="stabilityMap"
                role="group"
                aria-label="逐段音色相似度"
                onMouseLeave={() => focus(undefined)}
              >
                {steady.windows.map((w) => {
                  const label =
                    clock(w.start) +
                    ' – ' +
                    clock(w.end) +
                    ' · 全曲相似度 ' +
                    w.score +
                    (w.target !== undefined ? ' · 参考录音 ' + w.target : '') +
                    (w.suspect ? ' · 疑似漂移' : '')
                  return (
                    <button
                      type="button"
                      key={w.start}
                      aria-label={label}
                      style={{
                        left: (100 * w.start) / duration + '%',
                        width: (100 * Math.min(2, duration - w.start)) / duration + '%',
                      }}
                      disabled={inactive}
                      onMouseEnter={() => focus(w)}
                      onFocus={() => focus(w)}
                      onBlur={() => focus(undefined)}
                      data-suspect={w.suspect}
                      onClick={() => play(w.start, w.end)}
                    >
                      <span style={{ height: Math.max(5, 100 * w.score) + '%' }} />
                    </button>
                  )
                })}
              </div>
            )}
            <small>
              {hover
                ? clock(hover.start) +
                  ' – ' +
                  clock(hover.end) +
                  ' · 全曲相似度 ' +
                  hover.score +
                  (hover.target !== undefined ? ' · 参考录音 ' + hover.target : '')
                : '每 2 秒检查一个 4 秒窗口，空白处有效人声不足。点击色条试听，橙色表示建议复听。'}
            </small>
            {drift.length > 0 && buttons(drift)}
          </>
        )}
        {sim && (
          <p>
            {clock(sim.start)} 起的选段 · 原唱与换声音色余弦相似度 {sim.original}
            {sim.after !== undefined && (
              <>
                　与参考录音相比，原唱 {sim.before} → 换声 {sim.after}
              </>
            )}
          </p>
        )}
        <small>相似度不代表准确率。真假声切换、和声或刻意改变唱法都可能影响判断。</small>
        {!!check?.flags.length && (
          <>
            <b>其他人声提示{other > 60 ? ' · 显示前 60 处' : ''}</b>
            {buttons(check.flags.slice(0, 60))}
          </>
        )}
      </details>
    </div>
  )
}
