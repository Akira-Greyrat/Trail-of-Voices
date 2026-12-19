import { useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'

type Options = {
  title?: string
  accept?: string
  cancel?: string
  save?: () => Promise<void>
  info?: boolean
}
type Dialog = Options & { message: string; finish: (answer: boolean) => void }
const useDialog = create<{ current?: Dialog }>(() => ({}))

export function ask(message: string, options: Options = {}) {
  // Do not allow a second navigation or a playback event to replace a pending choice.
  if (useDialog.getState().current) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    useDialog.setState({
      current: {
        ...options,
        message,
        finish(answer) {
          useDialog.setState({ current: undefined })
          resolve(answer)
        },
      },
    })
  })
}

function Prompt({ request: r }: { request: Dialog }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [saving, save] = useState(false)
  const [error, fail] = useState('')
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    el.querySelector<HTMLButtonElement>('[data-default]')?.focus()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="decision"
      aria-labelledby="decisionTitle"
      aria-describedby="decisionMessage"
      onCancel={(e) => {
        e.preventDefault()
        if (!saving) r.finish(false)
      }}
    >
      <h2 id="decisionTitle">{r.title ?? '确认操作'}</h2>
      <p id="decisionMessage">{r.message}</p>
      {error && <div role="alert">{error}</div>}
      <div className="actions">
        {r.save && (
          <button className="plain discard" disabled={saving} onClick={() => r.finish(true)}>
            放弃修改
          </button>
        )}
        {!r.info && (
          <button data-default disabled={saving} onClick={() => r.finish(false)}>
            {r.cancel ?? '取消'}
          </button>
        )}
        <button
          className="primary"
          disabled={saving}
          data-default={r.info || undefined}
          onClick={async () => {
            if (r.save) {
              save(true)
              try {
                await r.save()
              } catch (e) {
                fail(e instanceof Error ? e.message : String(e))
                save(false)
                return
              }
            }
            r.finish(true)
          }}
        >
          {saving ? '正在保存…' : (r.accept ?? '确定')}
        </button>
      </div>
    </dialog>
  )
}
export function Decision() {
  const request = useDialog((s) => s.current)
  return request ? <Prompt key={request.message} request={request} /> : null
}
