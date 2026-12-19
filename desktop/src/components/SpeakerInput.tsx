import { useState } from 'react'
import * as Pop from '@radix-ui/react-popover'
import { Icon } from './ui'

export function SpeakerInput({
  value,
  options,
  onChange,
}: {
  value: string
  options: string[]
  onChange: (s: string) => void
}) {
  const [open, set] = useState(false),
    [index, focus] = useState(0),
    [filter, search] = useState('')
  const rows = options.filter((s) => s.toLowerCase().includes(filter.toLowerCase()))
  function choose(name: string) {
    onChange(name)
    set(false)
    search('')
    focus(0)
  }
  return (
    <div className="speakerField">
      <label htmlFor="speaker">角色</label>
      <Pop.Root open={open && !!rows.length} onOpenChange={set} modal={false}>
        <Pop.Anchor asChild>
          <div className="rxSpeaker">
            <input
              id="speaker"
              placeholder="输入角色名"
              role="combobox"
              aria-autocomplete="list"
              aria-controls="knownSpeakers"
              aria-expanded={open && !!rows.length}
              aria-activedescendant={open && rows[index] ? 'speaker-' + index : undefined}
              value={value}
              onChange={(e) => {
                onChange(e.target.value)
                search(e.target.value)
                focus(0)
                set(true)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') set(false)
                if (e.key === 'Tab') set(false)
                if (e.key === 'Enter' && open && rows[index]) {
                  e.preventDefault()
                  choose(rows[index])
                }
                if (e.key.startsWith('Arrow') && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                  e.preventDefault()
                  if (!open || !rows.length) {
                    search('')
                    set(true)
                    focus(0)
                    return
                  }
                  const i = (index + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length
                  focus(i)
                  document.getElementById('speaker-' + i)?.scrollIntoView({ block: 'nearest' })
                }
              }}
            />
            <button
              className="plain"
              aria-label="已有角色"
              disabled={!options.length}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                search('')
                focus(0)
                set(!open || !rows.length)
                document.getElementById('speaker')?.focus()
              }}
            >
              <Icon name="next" />
            </button>
          </div>
        </Pop.Anchor>
        <Pop.Portal>
          <Pop.Content
            className="rxMenu rxNames"
            sideOffset={4}
            onOpenAutoFocus={(e) => e.preventDefault()}
            onCloseAutoFocus={(e) => e.preventDefault()}
            onInteractOutside={(e) => {
              if ((e.target as Element).closest('.rxSpeaker')) e.preventDefault()
            }}
          >
            <div role="listbox" id="knownSpeakers" className="rxViewport">
              {rows.map((name, i) => (
                <div
                  role="option"
                  id={'speaker-' + i}
                  className="rxOption"
                  key={name}
                  aria-selected={index === i}
                  onMouseEnter={() => focus(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(name)}
                >
                  {name}
                </div>
              ))}
            </div>
          </Pop.Content>
        </Pop.Portal>
      </Pop.Root>
    </div>
  )
}
