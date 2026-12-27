import * as Select from '@radix-ui/react-select'
import * as Switch from '@radix-ui/react-switch'
import * as Progress from '@radix-ui/react-progress'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { useState } from 'react'
import { report } from '../stores/workspace'
const drawings = {
  branch: 'M6 8v8m0 0c0-6 12-2 12-8M9 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm12 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM9 19a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
  cards: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  rows: 'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',
  about: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 11v6m0-10v.5',
  heart: 'M12 21 3 12C-2 5 7 0 12 6c5-6 14-1 9 6Z',
  group:
    'M12 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 21v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M16 4a4 4 0 0 1 0 8m1 2q5 1 5 5v2',
  share:
    'M8 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM22 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm0 14a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 10.5 16 6.5M8 13.5l8 4',
  feedback: 'M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H8l-5 4V6a2 2 0 0 1 2-2ZM7 9h10M7 13h6',
  star: 'm12 2 3.1 6.4 7 1-5.1 5 1.2 7-6.2-3.3-6.2 3.3 1.2-7-5.1-5 7-1Z',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15m-9 4v7m4-7v7',
  book: 'M3 17V7a3 3 0 0 1 3-3h13v16H6a3 3 0 0 1 0-6h13M8 8v2m3-3v4m3-3v2M7 17h9',
  tone: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM8 9v1m8-1v1m-8 4q4 5 8 0',
  play: 'M6 4v16l13-8Z',
  pause: 'M7 5v14M17 5v14',
  speak: 'M3 10v4m4-8v12m4-15v18m4-12v6m3-8 5 5-5 5Z',
  library: 'M3 4h4v16H3zM10 4h3v16h-3zM16 5l3-1 4 15-3 1Z',
  training: 'M2 8.5 12 4l10 4.5L12 13 2 8.5Zm4 2v5q6 5 12 0v-5M22 9v7',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v4m-3 0h6',
  scan: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  copy: 'M9 3h10q2 0 2 2v11M5 7h9q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V9q0-2 2-2Z',
  panel: 'M4 3.5h16q2 0 2 2v13q0 2-2 2H4q-2 0-2-2v-13q0-2 2-2ZM15.5 4v16',
  keyboard: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15.5h8',
  menu: 'M3 5.5h18M3 12h11M3 18.5h18',
  min: 'M4 12h16',
  max: 'M4 4h16v16H4Z',
  close: 'M5 5l14 14M19 5 5 19',
  home: 'M3 10.5Q3 9 4 8.2L10.5 3q1.5-1.2 3 0L20 8.2q1 .8 1 2.3V19q0 2-2 2H5q-2 0-2-2ZM9 14v2m3-5v7m3-5v3',
  separate: 'M2 10v4M5.6 6v12M9.2 9v6M12.5 12h1.2c3.2 0 1.8-6 5-6H22m-9.5 6h1.2c3.2 0 1.8 6 5 6H22',
  guide: 'M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1ZM12 6v14M6 9h3m6 0h3',
  settings:
    'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0m5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  project: 'M2 6q0-2 2-2h5l2.5 3H20q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM8 13v2m4-5v7m4-5v3',
  image:
    'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 17l5-5 4 4 4-6 5 7M10 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0',
  plus: 'M12 5v14M5 12h14',
  folder: 'M3 10V6q0-2 2-2h5l2.5 3H19q2 0 2 2v1M2 10h20l-1.4 8q-.3 2-2 2H5.4q-1.7 0-2-2Z',
  check: 'M5 12.5l4.5 4.3L19 7',
  warn: 'M12 5v8m0 5v.3',
  refresh: 'M21 9a9 9 0 0 0-15-3L3.5 9m0-5v5h5m-5 6a9 9 0 0 0 15 3l2.5-3m0 5v-5h-5',
  download: 'M3 16v2q0 2 2 2h14q2 0 2-2v-2M12 3v12m-5-5 5 5 5-5',
  next: 'M9 5l7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  file: 'M5 2h9l5 5v15H5zm8 0v6h6M9 13h6m-6 4h5',
  sound: 'M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4',
}
export type Glyph = keyof typeof drawings
export function Logo() {
  return (
    <svg width="24" height="24" viewBox="0 0 256 256" aria-hidden="true">
      <rect width="256" height="256" rx="58" fill="#142e2b" />
      <g strokeWidth="16" strokeLinecap="round">
        <path stroke="#83e8bd" d="M50 115v26M76 92v72M102 59v138M128 87v82M154 106v44M206 109v38" />
        <path stroke="#ffc579" d="M180 78v100" />
      </g>
    </svg>
  )
}
export function Icon({ name }: { name: Glyph }) {
  return (
    <svg
      className="ico"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={drawings[name]} />
    </svg>
  )
}
export function Button({
  icon,
  children,
  onClick,
  disabled,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> & {
  icon?: Glyph
  onClick?: () => unknown
}) {
  const [pending, set] = useState(false)
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || pending}
      onClick={async () => {
        try {
          const result = onClick?.()
          if (result instanceof Promise) {
            set(true)
            await result
          }
        } catch (e) {
          report(e)
        } finally {
          set(false)
        }
      }}
    >
      {icon && <Icon name={icon} />}
      {children}
    </button>
  )
}
type Primitive = string | number
export function Choice<T extends Primitive>({
  value,
  label,
  options,
  onChange,
  disabled,
  id,
}: {
  value: T
  label: string
  options: [T, string][]
  onChange: (v: T) => void
  disabled?: boolean
  id?: string
}) {
  const current = options.findIndex((o) => o[0] === value)
  return (
    <span className="choice">
      <Select.Root
        value={current < 0 ? '' : String(current)}
        onValueChange={(i) => onChange(options[+i][0])}
        disabled={disabled || !options.length}
      >
        <Select.Trigger id={id} aria-label={label} className="rxTrigger" title={options[current]?.[1]}>
          <span className="rxText">
            <Select.Value placeholder="请选择" />
          </span>
          <Select.Icon>
            <Icon name="next" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content position="popper" collisionPadding={8} sideOffset={4} className="rxMenu">
            <Select.Viewport className="rxViewport">
              {options.map(([, text], i) => (
                <Select.Item className="rxOption" key={i} value={String(i)}>
                  <Select.ItemText>{text}</Select.ItemText>
                  <Select.ItemIndicator className="rxTick">
                    <Icon name="check" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </span>
  )
}
export function Toggle({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string
  value: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="pref toggle">
      {label}
      <Switch.Root
        aria-label={label}
        className="sliderSwitch"
        checked={value}
        disabled={disabled}
        onCheckedChange={onChange}
      >
        <Switch.Thumb className="rxKnob" />
      </Switch.Root>
    </label>
  )
}
export function Numeric({
  label,
  value,
  onChange,
  min = 0,
  max = 10,
  step = 'any',
  id,
}: {
  label: string
  value: number
  onChange: (n: number) => void
  min?: number
  max?: number
  step?: number | string
  id?: string
}) {
  return (
    <label className="numberRow">
      <span>{label}</span>
      <input
        id={id}
        type="number"
        required
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => onChange(e.currentTarget.valueAsNumber)}
      />
    </label>
  )
}
export function Meter({ value, label }: { value?: number; label: string }) {
  const pct = value == null ? undefined : Math.max(0, Math.min(100, value))
  return (
    <div className="meterLine">
      <Progress.Root aria-label={label} value={pct ?? null} className="meter">
        <Progress.Indicator style={{ width: pct == null ? '25%' : pct + '%' }} />
      </Progress.Root>
      {pct != null && <small>{Math.round(pct)}%</small>}
    </div>
  )
}
export function Panel({
  guide,
  title,
  tools,
  children,
}: {
  guide?: string
  title: string
  tools?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="box" data-guide={guide}>
      <div className="sectionhead">
        <b>{title}</b>
        {tools}
      </div>
      {children}
    </section>
  )
}
export function Line({
  guide,
  title,
  info,
  ok,
  children,
}: {
  guide?: string
  title: string
  info?: ReactNode
  ok?: boolean
  children?: ReactNode
}) {
  return (
    <div className="checkrow" data-guide={guide}>
      {ok != null && (
        <span className={'badge ' + (ok ? 'ok' : 'off')}>{ok && <Icon name="check" />}</span>
      )}
      <div className="description">
        <b>{title}</b>
        {info && <p>{info}</p>}
      </div>
      <div className="assetActions">{children}</div>
    </div>
  )
}
export function ErrorView({ error }: { error: Error }) {
  return (
    <section role="alert" className="box">
      <p>{error.message}</p>
      <Button icon="refresh" onClick={() => location.reload()}>
        重新载入
      </Button>
    </section>
  )
}
