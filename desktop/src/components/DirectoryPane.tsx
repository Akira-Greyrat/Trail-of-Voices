import { useRef, useState, type ReactNode, type CSSProperties, type MouseEventHandler } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, invalidate, machine } from '../services/api'
import { report } from '../stores/workspace'

export function DirectoryPane({
  kind,
  children,
  onContextMenu,
}: {
  kind: 'book' | 'voice'
  children: ReactNode
  onContextMenu?: MouseEventHandler<HTMLDivElement>
}) {
  const { data } = useQuery(machine)
  const book = kind === 'book',
    action = book ? 'bookWidth' : 'voiceWidth',
    start = book ? 220 : 314,
    min = book ? 180 : 245,
    max = book ? 420 : 480
  const [custom, set] = useState<number>()
  const width = custom ?? data?.[action] ?? start
  const drag = useRef({ x: 0, w: width })
  function apply(raw: number, save = false) {
    const value = Math.min(max, Math.max(min, Math.round(raw)))
    set(value)
    if (save)
      void api('setup', { action, value })
        .then(() => invalidate('info'))
        .catch(report)
  }
  return (
    <div
      className={book ? 'bookTree' : 'voiceDirectory'}
      onContextMenu={onContextMenu}
      style={{ '--dirWidth': width + 'px' } as CSSProperties}
    >
      {children}
      <div
        className="dirGrip"
        tabIndex={0}
        role="separator"
        aria-label={book ? '调整书籍目录宽度' : '调整音色目录宽度'}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={width}
        title="拖动调整宽度，双击恢复默认"
        onPointerDown={(e) => {
          if (e.button !== 0) return
          drag.current = {
            x: e.clientX,
            w: e.currentTarget.parentElement!.getBoundingClientRect().width,
          }
          e.currentTarget.setPointerCapture(e.pointerId)
          document.getElementById('surface')?.classList.add('resizing')
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            apply(drag.current.w + e.clientX - drag.current.x)
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            apply(drag.current.w + e.clientX - drag.current.x, true)
        }}
        onLostPointerCapture={() => document.getElementById('surface')?.classList.remove('resizing')}
        onDoubleClick={() => apply(start, true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            apply(width + (e.key === 'ArrowRight' ? 10 : -10), true)
          }
        }}
      />
    </div>
  )
}
