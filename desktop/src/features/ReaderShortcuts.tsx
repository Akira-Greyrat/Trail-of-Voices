import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Button } from '../components/ui'
import { api, client, endpoint } from '../services/api'
import './readerShortcuts.css'

const groups = [
  [
    '阅读与章节',
    [
      ['settings', '打开或收起阅读设置', 'Enter'],
      ['previousChapter', '上一章', 'BracketLeft'],
      ['nextChapter', '下一章', 'BracketRight'],
      ['Home', '章首', 'Home'],
      ['End', '章末', 'End'],
    ],
  ],
  [
    '翻页与滚动',
    [
      ['PageUp', '上一页 · 到章首后切换上一章', 'PageUp'],
      ['PageDown', '下一页 · 到章末后切换下一章', 'PageDown'],
      ['ArrowUp', '向上翻动', 'ArrowUp'],
      ['ArrowDown', '向下翻动', 'ArrowDown'],
      ['ArrowLeft', '横排向前 / 竖排向后', 'ArrowLeft'],
      ['ArrowRight', '横排向后 / 竖排向前', 'ArrowRight'],
    ],
  ],
  [
    '听读',
    [
      ['play', '播放或暂停', 'Space'],
      ['previousLine', '上一句', 'Comma'],
      ['nextLine', '下一句', 'Period'],
    ],
  ],
] as const
const actions = groups.flatMap(([, rows]) => [...rows])
type Action = (typeof actions)[number][0]
type Keys = Record<Action, string>
const defaults = Object.fromEntries(actions.map(([action, , key]) => [action, key])) as Keys
const query = endpoint<Keys>('reader/shortcuts')
const labels: Record<string, string> = {
  Space: '空格',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Minus: '−',
  Equal: '=',
  Backquote: '`',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
}
function label(value: string) {
  return value
    .split('+')
    .map((k) => labels[k] || k.replace(/^(Key|Digit)/, ''))
    .join(' + ')
}
function combo(e: React.KeyboardEvent) {
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code]
    .filter(Boolean)
    .join('+')
}
function supported(code: string) {
  return (
    Object.hasOwn(labels, code) ||
    /^(Key[A-Z]|Digit[0-9]|Enter|Home|End|F[1-9]|F1[0-2]|Numpad[0-9])$/.test(code)
  )
}
function bindings(saved?: Keys) {
  const keys = { ...defaults }
  for (const [id] of actions) {
    const key = saved?.[id]
    if (typeof key === 'string' && (key === '' || supported(key.split('+').at(-1)!))) keys[id] = key
  }
  return keys
}
export function useReaderShortcut() {
  const { data } = useQuery(query)
  const keys = bindings(data)
  return (e: React.KeyboardEvent) => {
    if (e.metaKey || e.nativeEvent.isComposing || !e.code) return
    const key = combo(e)
    return actions.find(([id]) => keys[id] === key)?.[0]
  }
}

export function ShortcutButton() {
  const [visible, show] = useState(false)
  return (
    <>
      <Button
        icon="keyboard"
        title="查看和修改阅读快捷键"
        aria-haspopup="dialog"
        onClick={() => show(true)}
      >
        快捷键
      </Button>
      {visible && createPortal(<Shortcuts close={() => show(false)} />, document.body)}
    </>
  )
}
function Shortcuts({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { data, isError, refetch } = useQuery(query)
  const [draft, edit] = useState<Keys>()
  const keys = draft ?? bindings(data)
  const [record, setRecord] = useState<Action>()
  const [error, fail] = useState('')
  const [saving, wait] = useState(false)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  function assign(id: Action, key: string) {
    const conflict = key && actions.find(([other]) => other !== id && keys[other] === key)
    if (conflict) {
      fail(label(key) + ' 已用于「' + conflict[1] + '」，请换一个按键或先清除原绑定。')
      return
    }
    fail('')
    setRecord(undefined)
    edit({ ...keys, [id]: key })
  }
  function capture(e: React.KeyboardEvent) {
    e.stopPropagation()
    if (!record || e.nativeEvent.isComposing) return
    if (e.key === 'Tab') return
    e.preventDefault()
    if (e.repeat || ['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
    if (e.key === 'Escape') {
      setRecord(undefined)
      fail('')
      return
    }
    const key = combo(e)
    if (
      e.metaKey ||
      !supported(e.code) ||
      [
        'Alt+F4',
        'Ctrl+KeyR',
        'Ctrl+KeyW',
        'Ctrl+KeyC',
        'Ctrl+KeyV',
        'Ctrl+KeyX',
        'Ctrl+KeyA',
        'F5',
        'F12',
      ].includes(key)
    ) {
      fail('该按键不可用，请换一个按键。')
      return
    }
    assign(record, key)
  }
  async function save() {
    wait(true)
    try {
      const result = await api<Keys>('reader/shortcuts', keys)
      client.setQueryData(query.queryKey, result)
      close()
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="decision readerKeys"
      aria-label="阅读快捷键"
      onCancel={(e) => {
        e.stopPropagation()
        e.preventDefault()
        if (!saving) close()
      }}
      onKeyDown={capture}
    >
      <div className="keysTitle">
        <h2>阅读快捷键</h2>
        <Button
          icon="close"
          className="plain"
          aria-label="关闭快捷键"
          disabled={saving}
          onClick={close}
        />
      </div>
      <small>点击按键后按下新组合，可使用 Ctrl、Alt、Shift。Esc 取消录入或退出当前界面。</small>
      <div className="keysList">
        {isError ? (
          <Button onClick={() => refetch()}>读取失败，重试</Button>
        ) : !data ? (
          '正在读取…'
        ) : (
          groups.map(([name, rows]) => (
            <section key={name}>
              <h3>{name}</h3>
              {rows.map(([id, title]) => (
                <div key={id}>
                  <span>{title}</span>
                  <button
                    type="button"
                    aria-label={'修改快捷键 · ' + title}
                    aria-pressed={record === id}
                    disabled={saving}
                    onBlur={() => {
                      if (record === id) {
                        setRecord(undefined)
                        fail('')
                      }
                    }}
                    onClick={() => {
                      fail('')
                      setRecord(record === id ? undefined : id)
                    }}
                  >
                    {record === id ? '请按下新按键…' : keys[id] ? label(keys[id]) : '未设置'}
                  </button>
                  <Button
                    className="plain"
                    icon="close"
                    title="清除快捷键"
                    aria-label={'清除快捷键 · ' + title}
                    disabled={saving || !keys[id]}
                    onClick={() => assign(id, '')}
                  />
                </div>
              ))}
            </section>
          ))
        )}
      </div>
      {error && (
        <div className="keyError" role="alert">
          {error}
        </div>
      )}
      <div className="keysFooter">
        <Button
          className="plain"
          disabled={saving || !data}
          onClick={() => {
            edit(defaults)
            fail('')
            setRecord(undefined)
          }}
        >
          恢复默认
        </Button>
        <Button disabled={saving} onClick={close}>
          取消
        </Button>
        <Button className="primary" disabled={saving || !draft || !!record} onClick={save}>
          保存快捷键
        </Button>
      </div>
    </dialog>
  )
}
