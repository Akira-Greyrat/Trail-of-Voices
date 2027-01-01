import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { go, workspace } from '../stores/workspace'
import type { Page } from '../services/types'
import { Button, Icon, type Glyph } from './ui'

type Destination = [Page, string, Glyph, Parameters<typeof go>[1]?, string?]
const shortcuts: Destination[] = [
  ['setup', '多语种生成配置', 'globe', { setupTab: 'speech', qwenSetup: true }, 'Qwen3-TTS IndexTTS CosyVoice3 中文 英语 韩语'],
  ['cover', '翻唱记录', 'mic', { coverHistory: '' }, '成品 试听 历史'],
  ['setup', '翻唱环境', 'settings', { setupTab: 'cover' }, 'RVC Seed-VC'],
  ['extract', '歌曲分离', 'separate', { extractMode: 'song' }, '伴奏 分轨'],
  ['extract', '对白分离', 'separate', { extractMode: 'dialogue' }, '人声 提取'],
  ['setup', '生成与训练环境', 'settings', { setupTab: 'speech' }, 'TTS LoRA'],
  ['setup', '词典配置', 'guide', { setupTab: 'dictionary' }, '发音'],
]

export function QuickNav({ pages }: { pages: Destination[] }) {
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        !e.ctrlKey ||
        e.code !== 'KeyK' ||
        e.altKey ||
        e.shiftKey ||
        e.isComposing ||
        e.defaultPrevented
      )
        return
      const overlays = document.querySelectorAll(
        'dialog[open], [role="dialog"], [role="listbox"], [role="menu"]',
      )
      if (Array.from(overlays).some((el) => el.getClientRects().length)) return
      e.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  return (
    <>
      <Button
        id="quickNav"
        icon="scan"
        aria-label="快速前往"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+k"
        title="快速前往 (Ctrl+K)"
        onClick={() => setOpen(true)}
      >
        <span>快速前往</span>
        <kbd>Ctrl K</kbd>
      </Button>
      {open &&
        createPortal(
          <Destinations items={[...pages, ...shortcuts]} close={() => setOpen(false)} />,
          document.body,
        )}
    </>
  )
}

function Destinations({ items, close }: { items: Destination[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [active, select] = useState(0)
  const matches = items.filter(([, label, , , tags]) =>
    (label + ' ' + (tags || '')).toLowerCase().includes(query.trim().toLowerCase()),
  )
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    dialog.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, query])
  function visit([page, , , patch]: Destination) {
    dialog.current?.close()
    close()
    const current = workspace.getState()
    if (page === 'cover' && current.page === page && patch?.coverHistory !== undefined) {
      workspace.setState({ coverHistory: patch.coverHistory })
    } else if (patch || current.page !== page) void go(page, patch)
  }
  return (
    <dialog
      ref={dialog}
      className="quickDest"
      aria-label="快速前往"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div>
        <label>
          <Icon name="scan" />
          <input
            role="combobox"
            aria-label="搜索页面或功能"
            placeholder="搜索页面或功能"
            aria-expanded="true"
            aria-controls="destinations"
            aria-autocomplete="list"
            aria-activedescendant={matches.length ? 'dest-' + active : undefined}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              select(0)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !matches.length) return
              if (e.key === 'Enter') {
                e.preventDefault()
                visit(matches[active])
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                select((active + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length)
              }
            }}
          />
          <kbd>Esc</kbd>
        </label>
        <div id="destinations" role="listbox" aria-label="页面与功能">
          {matches.map((item, i) => (
            <div
              key={item[1]}
              id={'dest-' + i}
              role="option"
              aria-selected={i === active}
              onClick={() => visit(item)}
            >
              <Icon name={item[2]} />
              {item[1]}
              {i === active && <kbd>Enter</kbd>}
            </div>
          ))}
        </div>
        {!matches.length && <p role="status">没有匹配的页面或功能</p>}
      </div>
    </dialog>
  )
}
