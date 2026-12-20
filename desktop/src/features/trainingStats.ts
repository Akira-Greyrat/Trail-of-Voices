import type { Dataset, Recording } from './TrainingProjects'
import { suspect, severity } from './TrainingQuality'

export const seconds = (clips: Recording[]) => clips.reduce((sum, c) => sum + c.length, 0)
export function duration(value: number) {
  const n = Math.round(value)
  if (value < 60) return Number(value.toFixed(2)) + ' 秒'
  return Math.floor(n / 60) + ' 分 ' + (n % 60) + ' 秒'
}
export type Group = [string, Recording[]]
function groupBy(rows: Recording[], key: (clip: Recording) => string) {
  const groups = new Map<string, Recording[]>()
  for (const row of rows) {
    const value = key(row)
    if (!value) continue
    if (!groups.has(value)) groups.set(value, [])
    groups.get(value)!.push(row)
  }
  return Array.from(groups).sort((a, b) => b[1].length - a[1].length)
}
function normalized(c: Recording) {
  return c.text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/<\/?[a-z][\w-]*>|\[[a-z][^\[\]\n]{0,100}\]/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
}
export function summarize({ clips }: Dataset) {
  const valid = clips.filter((c) => !['broken', 'excluded'].includes(c.state))
  const ready = valid.filter((c) => c.state === 'ready')
  const blocked = ready.filter((c) => c.length < 0.5 || c.length > 30)
  const total = seconds(valid)
  const usable = seconds(ready)
  const lengths = valid.map((c) => c.length).sort((a, b) => a - b)
  function percentile(p: number) {
    const i = (lengths.length - 1) * p
    const n = Math.floor(i)
    return lengths.length ? lengths[n] + (lengths[Math.ceil(i)] - lengths[n]) * (i - n) : 0
  }
  const stats = [
    percentile(0),
    percentile(0.1),
    percentile(0.5),
    total / (valid.length || 1),
    percentile(0.9),
    percentile(1),
  ]
  const bins: Recording[][] = Array.from({ length: 16 }, () => [])
  for (const c of valid) bins[Math.min(15, Math.floor(c.length))].push(c)
  const repeated = groupBy(valid, normalized).filter(([, rows]) => rows.length > 1)
  const pace = valid.filter(suspect).sort((a, b) => severity(b) - severity(a))
  const states: Group[] = [
    ['可训练', ready],
    ['待复核', valid.filter((c) => c.state === 'review')],
    ['待补台词', valid.filter((c) => c.state === 'missing')],
    ['不可用', clips.filter((c) => c.state === 'broken')],
    ['已排除', clips.filter((c) => c.state === 'excluded')],
  ]
  const issues: Group[] = [
    ['语速偏快', pace.filter((c) => c.pace?.flag === 'fast')],
    ['语速偏慢', pace.filter((c) => c.pace?.flag === 'slow')],
    ['疑似削波', valid.filter((c) => c.problems.includes('疑似削波'))],
    ['音量偏低', valid.filter((c) => c.problems.includes('音量偏低'))],
    ['低电平偏多', valid.filter((c) => c.silence! >= 40)],
    ['重复台词', repeated.flatMap(([, rows]) => rows)],
    ['不足 1 秒', valid.filter((c) => c.length < 1)],
    ['超过 15 秒', valid.filter((c) => c.length > 15)],
  ]
  const levels = (field: 'silence' | 'rms' | 'floorDb', a: number, b: number, unit: string): Group[] => [
    ['低于 ' + a + unit, valid.filter((c) => c[field]! < a)],
    ['[' + a + unit + ', ' + b + unit + ')', valid.filter((c) => c[field]! >= a && c[field]! < b)],
    [b + unit + ' 及以上', valid.filter((c) => c[field]! >= b)],
  ]
  const writing = groupBy(valid, (c) => {
    const text = normalized(c)
    if (!text) return '无有效文字'
    if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return '含假名'
    if (/\p{Script=Han}/u.test(text)) return '含汉字、无假名'
    if (/\p{Script=Latin}/u.test(text)) return '含拉丁字母'
    return '其他'
  })
  const clipping: Group[] = [
    ['未检出', valid.filter((c) => c.clipping === 0)],
    ['不足 0.1%', valid.filter((c) => c.clipping! > 0 && c.clipping! < 0.1)],
    ['0.1% 及以上', valid.filter((c) => c.clipping! >= 0.1)],
  ]
  const languages = groupBy(valid, (c) => c.language || '未标注')
  const sources = groupBy(valid, (c) => (c.kind === 'local' ? '本地录音' : '分离项目'))
  return {
    valid,
    ready,
    blocked,
    total,
    usable,
    stats,
    bins,
    states,
    issues,
    repeated,
    languages,
    sources,
    writing,
    clipping,
    volume: levels('rms', -40, -20, ''),
    quiet: levels('silence', 15, 40, '%'),
    floor: levels('floorDb', -60, -40, ''),
  }
}
