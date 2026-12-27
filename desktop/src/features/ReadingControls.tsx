import { useState, type CSSProperties } from 'react'
import { Toggle } from '../components/ui'

const fonts = {
  serif: "'Yu Mincho','Noto Serif CJK JP','SimSun',serif",
  sans: "'Yu Gothic','Meiryo','Microsoft YaHei',sans-serif",
  kai: "'KaiTi','STKaiti','Yu Mincho',serif",
}
const themes = { auto: '跟随', paper: '暖纸', green: '青瓷', night: '夜间' }
type Metric = 'size' | 'leading' | 'tracking' | 'gap' | 'indent' | 'top' | 'bottom' | 'left' | 'right'
export type Limits = Record<Metric, [number, number]>
export type Preferences = Record<Metric, number> & {
  ruby: boolean
  vertical: boolean
  paged: boolean
  curl: boolean
  picturePage: boolean
  font: keyof typeof fonts
  theme: keyof typeof themes
  chapter: boolean
  status: boolean
  highlight: boolean
  progressive: boolean
  speed: number
  bold: boolean
}

export function readingStyle(p: Preferences) {
  return {
    '--read-family': fonts[p.font],
    '--read-weight': p.bold ? 700 : 400,
    '--read-size': p.size + 'px',
    '--read-lines': p.leading,
    '--read-tracking': p.tracking + 'em',
    '--read-gap': p.gap + 'em',
    '--read-indent': p.indent + 'em',
    '--read-top': p.top + '%',
    '--read-bottom': p.bottom + '%',
    '--read-left': p.left + '%',
    '--read-right': p.right + '%',
  } as CSSProperties
}

function Measure({
  label,
  unit,
  step,
  value,
  range: [low, high],
  set,
}: {
  label: string
  unit: string
  step: number
  value: number
  range: [number, number]
  set: (v: number) => void
}) {
  const [draft, edit] = useState<string>()
  const bounded = (n: number) => Math.max(low, Math.min(high, +n.toFixed(3)))
  const hint = low + ' – ' + high + ' ' + unit
  return (
    <div className="readMeasure">
      <span>
        {label} <small>{unit}</small>
      </span>
      <div>
        <button
          aria-label={'减小' + label}
          disabled={value <= low}
          onClick={() => set(bounded(value - step))}
        >
          −
        </button>
        <input
          aria-label={label}
          title={hint}
          type="number"
          min={low}
          max={high}
          step={step}
          value={draft ?? value}
          onChange={(e) => {
            edit(e.target.value)
            const n = e.target.valueAsNumber
            if (n >= low && n <= high) set(n)
          }}
          onBlur={(e) => {
            const n = e.target.valueAsNumber
            if (Number.isFinite(n) && bounded(n) !== value) set(bounded(n))
            edit(undefined)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
        <button
          aria-label={'增大' + label}
          disabled={value >= high}
          onClick={() => set(bounded(value + step))}
        >
          +
        </button>
      </div>
    </div>
  )
}

export function ReadingControls({
  prefs: p,
  limits,
  update,
  audio,
}: {
  prefs: Preferences
  limits: Limits
  update: (patch: Partial<Preferences>) => void
  audio: boolean
}) {
  const [margins, select] = useState(false)
  function measure(key: Metric, label: string, unit: string, step = 1) {
    return (
      <Measure
        key={key}
        range={limits[key]}
        value={p[key]}
        label={label}
        unit={unit}
        step={step}
        set={(value) => update({ [key]: value })}
      />
    )
  }
  return (
    <>
      <div className="readChoices readThemes" role="group" aria-label="阅读配色">
        {(Object.keys(themes) as Preferences['theme'][]).map((theme) => (
          <button
            key={theme}
            data-paper={theme}
            aria-pressed={theme === p.theme}
            onClick={() => update({ theme })}
          >
            {themes[theme]}
          </button>
        ))}
      </div>
      <div className="readModes">
        <div className="readChoices" role="group" aria-label="阅读方向">
          <button aria-pressed={!p.vertical} onClick={() => update({ vertical: false })}>
            横排
          </button>
          <button aria-pressed={p.vertical} onClick={() => update({ vertical: true })}>
            竖排
          </button>
        </div>
        <div className="readChoices" role="group" aria-label="翻阅方式">
          <button aria-pressed={!p.paged} onClick={() => update({ paged: false })}>
            连续滚动
          </button>
          <button aria-pressed={p.paged} onClick={() => update({ paged: true })}>
            分页
          </button>
        </div>
      </div>
      {p.paged && (
        <div className="readSwitches">
          <Toggle label="仿真翻页" value={p.curl} onChange={(curl) => update({ curl })} />
        </div>
      )}
      <div className="readTabs">
        <button aria-pressed={!margins} onClick={() => select(false)}>
          文字排版
        </button>
        <button aria-pressed={margins} onClick={() => select(true)}>
          页面边距
        </button>
      </div>
      {margins ? (
        <>
          <p>按阅读区域的宽度和高度计算，四边可独立设置。</p>
          {measure('top', '上边距', '%')}
          {measure('bottom', '下边距', '%')}
          {measure('left', '左边距', '%')}
          {measure('right', '右边距', '%')}
          <div className="readChoices">
            <button onClick={() => update({ top: 5, bottom: 5, left: 6, right: 6 })}>紧凑</button>
            <button onClick={() => update({ top: 9, bottom: 9, left: 18, right: 18 })}>适中</button>
            <button onClick={() => update({ top: 14, bottom: 14, left: 25, right: 25 })}>宽松</button>
          </div>
        </>
      ) : (
        <>
          <div className="readChoices" role="group" aria-label="正文字体">
            {(['serif', 'sans', 'kai'] as const).map((font, i) => (
              <button
                key={font}
                style={{ fontFamily: fonts[font] }}
                aria-pressed={font === p.font}
                onClick={() => update({ font })}
              >
                {['明朝体', '黑体', '楷体'][i]}
              </button>
            ))}
            <button aria-pressed={p.bold} onClick={() => update({ bold: !p.bold })}>
              <b>加粗</b>
            </button>
          </div>
          {measure('size', '字号', 'px')}
          {measure('leading', p.vertical ? '列距' : '行距', '倍', 0.1)}
          {measure('tracking', '字距', 'em', 0.01)}
          {measure('gap', '段距', 'em', 0.1)}
          {measure('indent', '首行缩进', '字', 0.5)}
        </>
      )}
      <div className="readSwitches">
        <Toggle label="显示章节" value={p.chapter} onChange={(chapter) => update({ chapter })} />
        <Toggle label="显示状态" value={p.status} onChange={(status) => update({ status })} />
        {audio && (
          <Toggle
            label="高亮当前句"
            value={p.highlight}
            onChange={(highlight) => update({ highlight })}
          />
        )}
        {audio && p.highlight && typeof Highlight !== 'undefined' && (
          <Toggle
            label="逐字高亮（估算）"
            value={p.progressive}
            onChange={(progressive) => update({ progressive })}
          />
        )}
      </div>
    </>
  )
}
