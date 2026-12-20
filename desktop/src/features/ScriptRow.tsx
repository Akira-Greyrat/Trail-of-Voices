import { create } from 'zustand'
import { useRef, useState, type CSSProperties } from 'react'
import * as Pop from '@radix-ui/react-popover'
import { Button, Icon } from '../components/ui'
import { notify } from '../stores/workspace'
import type { Line } from './bookScript'

export const tint = (i: number) =>
  ({
    '--role': ['#188777', '#5575cf', '#b66a22', '#8a65c2', '#bd5874', '#277e9d'][i % 6],
  }) as CSSProperties
export type Span = { start: number; end: number }
export type LineAction =
  | 'details'
  | 'render'
  | 'excerpt'
  | 'split'
  | 'merge'
  | 'remove'
  | 'up'
  | 'down'
  | 'add'
  | 'gap'
  | 'newRole'
  | 'insert'
export function inputOf(x: Line) {
  return document.querySelector<HTMLTextAreaElement>('#book-' + x.id + ' textarea')
}
export function range(x: Line): Span {
  const el = inputOf(x)
  return { start: el?.selectionStart ?? x.text.length, end: el?.selectionEnd ?? x.text.length }
}
export function focusLine(x: Line, pos: number, end = pos) {
  requestAnimationFrame(() => {
    const el = inputOf(x)
    if (el) {
      el.focus()
      el.setSelectionRange(pos, end)
      el.scrollIntoView({ block: 'nearest' })
    }
  })
}
function clock(t: number) {
  const n = Math.round(t * 10)
  return (
    String(Math.floor(n / 600)).padStart(2, '0') +
    ':' +
    String(Math.floor(n / 10) % 60).padStart(2, '0') +
    '.' +
    (n % 10)
  )
}
// Keep the playback clock local to its label instead of re-rendering the whole chapter.
export const useTakeTime = create(() => ({ seconds: 0 }))
function Elapsed() {
  return <span>{clock(useTakeTime((s) => s.seconds))}</span>
}
export function ScriptRow({
  x,
  i,
  stamp,
  duration,
  playing,
  onHear,
  names,
  active,
  checked,
  editing,
  canMoveUp,
  toggle,
  roleMenu,
  ready,
  current,
  last,
  pending,
  reason,
  info,
  v5,
  tones,
  select,
  run,
  patch,
  paste,
}: {
  x: Line
  i: number
  stamp: number | null
  duration?: number
  playing: boolean
  onHear: () => void
  names: string[]
  active: boolean
  editing: (focused: boolean) => void
  canMoveUp: boolean
  checked?: boolean
  toggle: (range: boolean) => void
  roleMenu: (e: React.MouseEvent) => void
  ready: boolean
  current: boolean
  last: boolean
  pending: boolean
  reason: string
  info: string
  v5: boolean
  tones: Set<string>
  select: () => void
  run: (action: LineAction, span: Span) => unknown
  patch: (patch: Partial<Line>) => void
  paste: (text: string) => void
}) {
  const [menu, setMenu] = useState<{ kind: 'role' | 'text' } & Span>()
  const anchor = useRef<DOMRect>(new DOMRect())
  const chosen = menu ? x.text.slice(menu.start, menu.end) : ''
  const where = '第 ' + (i + 1) + ' 句'
  const open = (kind: 'role' | 'text', left: number, top: number) => {
    select()
    anchor.current = new DOMRect(left, top, 1, 1)
    setMenu({ kind, ...range(x) })
  }
  function act(k: LineAction) {
    const span = menu || range(x)
    setMenu(undefined)
    return run(k, span)
  }
  function mark(kind: string) {
    if (!menu) return
    const { start, end } = menu
    setMenu(undefined)
    requestAnimationFrame(() => {
      inputOf(x)?.setSelectionRange(start, end)
      document.querySelector<HTMLButtonElement>('#tagBar [data-tag="' + kind + '"]')?.click()
    })
  }
  const point = menu?.start ?? 0
  const valid = !!x.text.slice(0, point).trim() && !!x.text.slice(point).trim()
  const length = duration != null ? duration.toFixed(1) + ' 秒' : ''
  const timeLabel = stamp != null ? clock(stamp) : length || '--:--.-'
  const timing = stamp != null ? '章内起点 ' + clock(stamp) : '前文尚未配音，章内起点待定'
  const renderLabel = current ? '重新录制' : '生成本句'
  const canRender = ready && !pending && !reason && !!x.text.trim()
  return (
    <div
      id={'book-' + x.id}
      className={'sentence scriptRow' + (active ? ' targeted' : '') + (checked ? ' picked' : '')}
      style={tint(names.indexOf(x.role))}
    >
      <Button
        className="timePlay plain"
        aria-label={(playing ? '暂停' : '试听') + where}
        title={
          current ? (playing ? '暂停试听' : '试听本句') + ' · 时长 ' + length + ' · ' + timing : info
        }
        disabled={!current}
        onClick={onHear}
      >
        <Icon name={playing ? 'pause' : 'play'} />
        {playing ? <Elapsed /> : <span>{timeLabel}</span>}
      </Button>
      <button
        className="speakerChip"
        aria-label={where + '角色'}
        aria-haspopup="dialog"
        aria-expanded={menu?.kind === 'role'}
        title={x.role + ' · 右键设置默认生成参数'}
        onContextMenu={roleMenu}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          open('role', r.left, r.bottom)
        }}
      >
        <i />
        {x.role}
      </button>
      <div className="scriptText">
        <div aria-hidden="true">
          {x.text.split(/(<\/?[\w-]+>|\[[^\]\n]+\])/g).map((s, n) =>
            n % 2 ? (
              <mark
                key={n}
                className={
                  s.startsWith('<') || tones.has(s.slice(1, -1))
                    ? 'tone'
                    : /pause|hesitation/.test(s)
                      ? 'pause'
                      : 'sound'
                }
              >
                {s}
              </mark>
            ) : (
              s
            ),
          )}
          {'\u200b'}
        </div>
        <textarea
          rows={1}
          maxLength={500}
          spellCheck={false}
          aria-label={where + '台词'}
          placeholder="输入台词"
          value={x.text}
          onFocus={() => {
            select()
            editing(true)
          }}
          onBlur={() => editing(false)}
          onCompositionStart={(e) => e.currentTarget.parentElement?.classList.add('composing')}
          onCompositionEnd={(e) => e.currentTarget.parentElement?.classList.remove('composing')}
          onClick={select}
          onContextMenu={(e) => {
            e.preventDefault()
            e.currentTarget.focus()
            open('text', e.clientX, e.clientY)
          }}
          onPaste={(e) => {
            const value = e.clipboardData.getData('text/plain')
            if (/[\r\n]/.test(value)) {
              e.preventDefault()
              paste(value)
            } else if (
              x.text.length -
                (e.currentTarget.selectionEnd - e.currentTarget.selectionStart) +
                value.length >
              500
            ) {
              e.preventDefault()
              notify('每句最多 500 字，请先分行')
            }
          }}
          onChange={(e) => patch({ text: e.currentTarget.value.replace(/[\r\n]+/g, ' ') })}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.key !== 'Enter') return
            e.preventDefault()
            if (e.ctrlKey) {
              if (canRender) void Promise.resolve(act('render')).catch((err) => notify(String(err)))
              return
            }
            const { selectionStart: a, selectionEnd: b } = e.currentTarget
            if (a !== b) return
            void Promise.resolve(act(a > 0 && a < x.text.length ? 'split' : 'add')).catch((err) =>
              notify(String(err)),
            )
          }}
        />
      </div>
      <Button
        className="plain rowGap"
        title="设置句后间隔"
        aria-label={where + '间隔'}
        onClick={() => act('gap')}
      >
        {x.gap ? x.gap + 's' : '＋'}
      </Button>
      <Button
        className={'plain lineState ' + (reason ? 'warn' : current ? 'ok' : '')}
        title={info + ' · 单句设置和录音版本'}
        aria-label={where + '设置'}
        onClick={() => act('details')}
      >
        {current ? (
          <Icon name="check" />
        ) : pending ? (
          '等待'
        ) : reason ? (
          <Icon name="warn" />
        ) : (
          <Icon name="settings" />
        )}
      </Button>
      {checked !== undefined && (
        <input
          type="checkbox"
          className="pickSentence"
          checked={checked}
          title="选择台词，按住 Shift 连选"
          aria-label={'选择' + where}
          onChange={(e) => toggle((e.nativeEvent as MouseEvent).shiftKey)}
        />
      )}
      <Pop.Root
        open={!!menu}
        onOpenChange={(b) => {
          if (!b) setMenu(undefined)
        }}
      >
        <Pop.Anchor virtualRef={{ current: { getBoundingClientRect: () => anchor.current } }} />
        <Pop.Portal>
          <Pop.Content
            className="scriptMenu"
            sideOffset={4}
            align="start"
            collisionPadding={12}
            aria-label={where + '操作'}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
              e.preventDefault()
              const buttons = Array.from(
                e.currentTarget.querySelectorAll('button:enabled'),
              ) as HTMLButtonElement[]
              buttons[
                (buttons.indexOf(document.activeElement as HTMLButtonElement) +
                  (e.key === 'ArrowDown' ? 1 : -1) +
                  buttons.length) %
                  buttons.length
              ]?.focus()
            }}
          >
            {menu?.kind === 'text' && (
              <>
                <small>{chosen ? '已选文字' : '光标位置'}</small>
                {chosen && (
                  <>
                    <Button icon="play" disabled={!ready} onClick={() => act('excerpt')}>
                      试听选中文字
                    </Button>
                    <Button
                      icon="copy"
                      onClick={async () => {
                        await navigator.clipboard.writeText(chosen)
                        setMenu(undefined)
                      }}
                    >
                      复制
                    </Button>
                  </>
                )}
                {checked === undefined && (
                  <>
                    <Button icon="tone" onClick={() => mark('tone')}>
                      {v5 ? (chosen ? '为选区添加语气' : '插入语气') : '整句语气'}
                    </Button>
                    <Button icon="sound" onClick={() => mark('sound')}>
                      {v5 ? '插入声音' : '整句声音'}
                    </Button>
                    <Button icon="pause" onClick={() => mark('pause')}>
                      {v5 ? '插入停顿' : '整句停顿'}
                    </Button>
                  </>
                )}
                {!chosen && (
                  <Button icon="plus" onClick={() => act('insert')}>
                    插入间隔…
                  </Button>
                )}
              </>
            )}
            <small>
              {where} · {info}
            </small>
            <Button icon="speak" disabled={!canRender} onClick={() => act('render')}>
              {renderLabel}
            </Button>
            <Button icon="settings" onClick={() => act('details')}>
              单句参数与录音
            </Button>
            {(!chosen || menu?.kind === 'role') && (
              <>
                <Button disabled={!valid} onClick={() => act('split')}>
                  从光标处拆分
                </Button>
                <Button disabled={last} onClick={() => act('merge')}>
                  与下一句合并
                </Button>
                <div className="moveLine">
                  <Button disabled={!canMoveUp} onClick={() => act('up')}>
                    上移
                  </Button>
                  <Button disabled={last} onClick={() => act('down')}>
                    下移
                  </Button>
                  <Button className="removeLine" onClick={() => act('remove')}>
                    删除本句
                  </Button>
                </div>
              </>
            )}
            {menu?.kind === 'text' ? (
              <Button icon="mic" onClick={() => setMenu({ ...menu, kind: 'role' })}>
                切换角色…
              </Button>
            ) : (
              <>
                <small>切换角色</small>
                {names.map((name, n) => (
                  <Button
                    key={name}
                    style={tint(n)}
                    aria-pressed={name === x.role}
                    onClick={() => {
                      setMenu(undefined)
                      if (name !== x.role) patch({ role: name })
                    }}
                  >
                    <i />
                    {name}
                  </Button>
                ))}
                <Button icon="plus" onClick={() => act('newRole')}>
                  新建角色
                </Button>
              </>
            )}
          </Pop.Content>
        </Pop.Portal>
      </Pop.Root>
    </div>
  )
}
