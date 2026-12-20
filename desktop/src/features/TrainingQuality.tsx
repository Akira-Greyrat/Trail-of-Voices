import { useState } from 'react'
import { Button, Numeric } from '../components/ui'
import { api } from '../services/api'
import { notify, workspace } from '../stores/workspace'
import type { Dataset, Recording } from './TrainingProjects'

export const suspect = (clip: Recording) => !!clip.pace?.flag && !clip.pace.checked
export const severity = (clip: Recording) => Math.abs(Math.log(clip.pace?.ratio || 1))
const bins = ['不足 1 秒', '1 至不足 3 秒', '3 至不足 6 秒', '6 至不足 10 秒', '10 秒及以上']
function compact(n: number) {
  return Number(n.toFixed(2))
}

export function PaceNote({ clip }: { clip: Recording }) {
  const pace = clip.pace
  if (!pace) return null
  const fast = pace.flag === 'fast'
  return (
    <div className={pace.flag && !pace.checked ? 'paceNote warnPace' : 'paceNote'}>
      <span>
        {pace.flag && (
          <b>
            {pace.checked ? '已核对 · ' : ''}
            {fast ? '语速偏快' : '语速偏慢'}　
          </b>
        )}
        已保存选区 {pace.chars} 字 · {compact(pace.rate)} 字/秒 · 同组中位数 {compact(pace.median)} 字/秒
      </span>
      {pace.flag && !pace.checked && (
        <span>
          约为中位数的 {compact(pace.ratio)} 倍。
          {fast ? '请听听台词是否多字，或切点截断了发音。' : '请检查漏字、长留白或台词错位。'}{' '}
          自然停顿或特殊演绎可直接确认。
        </span>
      )}
    </div>
  )
}

export function TrainingQuality({
  rulesOnly,
  project,
  store,
  busy,
}: {
  rulesOnly?: boolean
  project: Dataset
  store: (record: Dataset) => Promise<void>
  busy: boolean
}) {
  const { minimum, groups, count, thresholds, spans, pending, reviewed } = project.quality
  const [slow, setSlow] = useState(thresholds.slow)
  const [fast, setFast] = useState(thresholds.fast)
  const dirty = workspace((s) => s.dirty)
  const enough = groups.some((g) => g.count >= minimum)
  const changed = slow !== thresholds.slow || fast !== thresholds.fast
  const valid = slow >= 0.05 && slow <= 0.95 && fast >= 1.05 && fast <= 10
  const max = Math.max(1, ...spans)
  async function apply() {
    const updated = await api<Dataset>('training/projects/' + project.id + '/quality', { slow, fast })
    await store(updated)
    notify('已更新本项目质检规则')
  }
  return (
    <details className="qualityStats">
      <summary>
        <b>{rulesOnly ? '语速筛查规则' : '素材质检'}</b>
        <span>
          {count} 条可比{groups.length === 1 ? ' · 中位数 ' + compact(groups[0].median) + ' 字/秒' : ''}
        </span>
        <span className={pending ? 'paceCount' : ''}>
          {enough ? '疑似错配 ' + pending + ' 条' : '同组满 ' + minimum + ' 条后筛查'}
          {reviewed ? ' · 已核对 ' + reviewed + ' 条' : ''}
        </span>
        {!rulesOnly && <span className="qualityMore">分布与规则</span>}
      </summary>
      <div className="qualityBody">
        {!rulesOnly && (
          <div className="qualityBins">
            <b>选区时长分布</b>
            {spans.map((n, i) => (
              <div key={i}>
                <span>{bins[i]}</span>
                <i>
                  <span style={{ width: (100 * n) / max + '%' }} />
                </i>
                <strong>{n} 条</strong>
              </div>
            ))}
            <small>不含已排除、静音或损坏的录音</small>
          </div>
        )}
        <div className="qualityRules">
          <b>语速筛查</b>
          <p>
            统计 1 至 30 秒的有台词选区，忽略语气标签、空格和标点。按角色项目和语言计算中位数，每组至少{' '}
            {minimum} 条。提示不改变训练资格。
          </p>
          {groups.length > 1 &&
            groups.map((g) => (
              <small key={g.language}>
                {g.language} · {g.count} 条 · {compact(g.median)} 字/秒　
              </small>
            ))}
          <div className="ruleInputs">
            <Numeric label="慢速上限（倍）" value={slow} min={0.05} max={0.95} onChange={setSlow} />
            <Numeric label="快速下限（倍）" value={fast} min={1.05} max={10} onChange={setFast} />
          </div>
          <div className="actions">
            <Button
              className="plain"
              onClick={() => {
                setSlow(0.2)
                setFast(2)
              }}
            >
              填入默认值
            </Button>
            <Button disabled={!changed || !valid || busy || dirty} onClick={apply}>
              应用到本项目
            </Button>
          </div>
          {!valid ? (
            <small role="alert">慢速范围 0.05 至 0.95，快速范围 1.05 至 10</small>
          ) : (
            changed && <small>{dirty ? '请先保存台词与切点' : '规则尚未应用'}</small>
          )}
        </div>
      </div>
    </details>
  )
}
