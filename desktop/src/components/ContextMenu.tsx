import * as Pop from '@radix-ui/react-popover'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from './ui'
import { go, togglePanel, workspace } from '../stores/workspace'

export type Point = { x: number; y: number }
export function ContextMenu({
  point,
  container,
  close,
  children,
}: {
  point: Point
  container?: HTMLElement | null
  close: () => void
  children: ReactNode
}) {
  return (
    <Pop.Root
      open
      onOpenChange={(b) => {
        if (!b) close()
      }}
    >
      <Pop.Anchor
        virtualRef={{ current: { getBoundingClientRect: () => new DOMRect(point.x, point.y, 1, 1) } }}
      />
      <Pop.Portal container={container}>
        <Pop.Content
          className="appMenu"
          align="start"
          collisionPadding={8}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            const bs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
            const i = bs.indexOf(document.activeElement as HTMLButtonElement)
            bs[
              e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? bs.length - 1
                  : (i + (e.key === 'ArrowUp' ? -1 : 1) + bs.length) % bs.length
            ]?.focus()
          }}
        >
          {children}
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}

export function WorkspaceMenu() {
  const { page, panels } = workspace()
  const [point, set] = useState<Point & { text: string }>()
  useEffect(() => {
    function open(e: MouseEvent) {
      if (
        e.defaultPrevented ||
        !(e.target instanceof Element) ||
        e.target.closest('textarea,input,[contenteditable=true]')
      )
        return
      e.preventDefault()
      if (e.target.closest('dialog,.overlay,[data-radix-popper-content-wrapper]')) return
      set({ x: e.clientX, y: e.clientY, text: window.getSelection()?.toString() || '' })
    }
    document.addEventListener('contextmenu', open)
    return () => document.removeEventListener('contextmenu', open)
  }, [])
  useEffect(() => set(undefined), [page])
  if (!point) return null
  const close = () => set(undefined)
  return (
    <ContextMenu point={point} close={close}>
      {point.text && (
        <Button
          icon="copy"
          onClick={() => {
            close()
            return navigator.clipboard.writeText(point.text)
          }}
        >
          复制选中文字
        </Button>
      )}
      {page !== 'library' && (
        <Button
          icon="panel"
          onClick={() => {
            close()
            return togglePanel()
          }}
        >
          {panels[page] ? '收起右侧栏' : '展开右侧栏'}
        </Button>
      )}
      <Button
        icon="menu"
        onClick={() => {
          close()
          document.querySelector<HTMLButtonElement>('#queueChip')?.click()
        }}
      >
        任务队列
      </Button>
      {page !== 'sys' && (
        <Button
          icon="settings"
          onClick={() => {
            close()
            return go('sys')
          }}
        >
          设置
        </Button>
      )}
    </ContextMenu>
  )
}
