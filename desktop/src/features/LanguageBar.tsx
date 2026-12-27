import { useState } from 'react'

type Language = { name: string; color: string; bytes: number }
export type Composition = {
  source: 'github' | 'local'
  checked: number
  partial: boolean
  languages: Language[]
}

function percent(bytes: number, total: number) {
  const value = (bytes / total) * 100
  return value < 0.05 ? '<0.1%' : value.toFixed(1) + '%'
}

function sum(items: Language[]) {
  return items.reduce((n, item) => n + item.bytes, 0)
}

function source(stats: Composition) {
  return [
    stats.source === 'github' ? 'GitHub' : '本地估算',
    stats.partial && '部分文件不可读',
    new Date(stats.checked * 1000).toLocaleString(),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function languageHint(stats: Composition | null) {
  if (!stats) return undefined
  const total = sum(stats.languages)
  return [source(stats), ...stats.languages.map((l) => l.name + ' ' + percent(l.bytes, total))].join(
    '\n',
  )
}

export function LanguageBar({ stats, view }: { stats: Composition; view: 'detail' | 'card' | 'list' }) {
  const [expanded, setExpanded] = useState(false)
  const { languages } = stats
  const total = sum(languages)
  const detail = view === 'detail'
  const rest = languages.slice(6)
  const segments =
    rest.length && !expanded
      ? [...languages.slice(0, 6), { name: '其他', color: '#8b949e', bytes: sum(rest) }]
      : languages
  const legend = detail ? segments : segments.slice(0, view === 'card' ? 3 : 1)
  return (
    <div className="ghLanguages">
      {detail && (
        <div className="ghRow ghLangHead">
          <strong>代码构成</strong>
          <small>{source(stats)}</small>
          {rest.length > 0 && (
            <button className="plain" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? '收起' : '全部 ' + languages.length + ' 种语言'}
            </button>
          )}
        </div>
      )}
      {total ? (
        <>
          <div className="ghBar" aria-hidden="true">
            {segments.map((lang) => (
              <span
                key={lang.name}
                style={{ flexGrow: lang.bytes, backgroundColor: lang.color }}
                title={
                  lang.name +
                  ' ' +
                  percent(lang.bytes, total) +
                  ' · ' +
                  lang.bytes.toLocaleString() +
                  ' B'
                }
              />
            ))}
          </div>
          <div className="ghLegend">
            {legend.map((lang) => (
              <span key={lang.name}>
                <i style={{ backgroundColor: lang.color }} />
                <b>{lang.name}</b>
                {percent(lang.bytes, total)}
              </span>
            ))}
          </div>
        </>
      ) : (
        <small>未识别到代码语言</small>
      )}
    </div>
  )
}
