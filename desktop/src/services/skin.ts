import { useLayoutEffect, useRef } from 'react'
import type { General } from './types'

// A short-lived DOM overlay keeps hit testing and canvas editing untouched.
function clickFeedback(skin: 'azure' | 'endfield') {
  const industrial = skin === 'endfield'
  const active = new Map<HTMLElement, number>()
  function remove(node: HTMLElement) {
    window.clearTimeout(active.get(node))
    node.remove()
    active.delete(node)
  }
  function clear() {
    for (const node of active.keys()) remove(node)
  }
  function pointer(event: PointerEvent) {
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return
    const control = event.target.closest('button, [role="option"], [role="menuitem"], [role="tab"]')
    if (
      !control ||
      control.closest(
        ':disabled,[aria-disabled="true"],.mixTimeline,.cm-editor,main.reader,#min,#max,#quit',
      )
    )
      return
    if (active.size >= 6) remove(active.keys().next().value!)
    const burst = document.createElement('span')
    burst.className = industrial ? 'efBurst' : 'azureBurst'
    burst.setAttribute('aria-hidden', 'true')
    const zoom = Number(document.documentElement.style.zoom) || 1
    burst.style.left = event.clientX / zoom + 'px'
    burst.style.top = event.clientY / zoom + 'px'
    for (let i = 0; i < (industrial ? 6 : 5); i++) burst.append(document.createElement('i'))
    const host = control.closest('dialog[open]') ?? document.body
    host.append(burst)
    active.set(burst, window.setTimeout(() => remove(burst), industrial ? 440 : 600))
  }
  document.addEventListener('pointerdown', pointer, true)
  document.addEventListener('visibilitychange', clear)
  window.addEventListener('resize', clear)
  return () => {
    document.removeEventListener('pointerdown', pointer, true)
    document.removeEventListener('visibilitychange', clear)
    window.removeEventListener('resize', clear)
    clear()
  }
}

function useColorMode(theme: string | undefined, reduce: boolean) {
  const initialized = useRef(false)
  useLayoutEffect(() => {
    if (!theme) return
    const root = document.documentElement
    const system = matchMedia('(prefers-color-scheme: dark)')
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let cancel: (() => void) | undefined

    function sync() {
      cancel?.()
      const dark = theme === 'dark' || (theme === 'system' && system.matches)
      if (root.classList.contains('night') === dark) return
      if (!initialized.current || reduce || motion.matches || document.hidden || !document.startViewTransition) {
        root.classList.toggle('night', dark)
        return
      }
      const listeners = new AbortController()
      const { signal } = listeners
      const sweep = document.startViewTransition(() => {
        // A skipped transition can still invoke the update after another click.
        if (signal.aborted) return
        root.classList.add('themeSweep')
        root.classList.toggle('night', dark)
      })
      function finish() {
        if (signal.aborted) return
        window.clearTimeout(timeout)
        listeners.abort()
        cancel = undefined
        root.classList.remove('themeSweep')
        root.classList.toggle('night', dark)
      }
      cancel = () => {
        finish()
        sweep.skipTransition()
      }
      // Some WebViews can discard the capture on resize without settling
      // finished. Never leave the temporary style on the document.
      const timeout = window.setTimeout(cancel, 900)
      // A resize invalidates the snapshot. New input should reach live controls.
      for (const type of ['pointerdown', 'keydown', 'resize']) {
        window.addEventListener(type, cancel, { capture: true, signal })
      }
      void sweep.ready.catch(finish)
      void sweep.finished.then(finish, finish)
    }
    sync()
    initialized.current = true
    if (theme === 'system') system.addEventListener('change', sync)
    motion.addEventListener('change', sync)
    return () => {
      cancel?.()
      system.removeEventListener('change', sync)
      motion.removeEventListener('change', sync)
    }
  }, [theme, reduce])
}

export function useSkin(g?: General) {
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.accent = g?.accent || 'ocean'
    root.classList.toggle('reduced', !!g?.reduce)
  }, [g?.accent, g?.reduce])
  useColorMode(g?.theme, !!g?.reduce)
  const tone = g?.skin === 'endfield' ? g.endfieldTone ?? 'signal' : undefined
  useLayoutEffect(() => {
    if (!tone) return
    const root = document.documentElement
    root.classList.add('ef')
    root.dataset.tone = tone
    return () => {
      root.classList.remove('ef')
      delete root.dataset.tone
    }
  }, [tone])
  const azure = g?.skin === 'azure'
  const clicks = !g || g.reduce ? undefined
    : azure && g.azureClicks ? 'azure'
    : tone && g.endfieldClicks ? 'endfield' : undefined
  const motion = azure && g.azureMotion && !g.reduce
  const cursor = azure && g.azureCursor
  useLayoutEffect(() => {
    const root = document.documentElement
    root.classList.toggle('azure', azure)
    root.classList.toggle('azureCursor', cursor)
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    let clear: (() => void) | undefined
    function sync() {
      clear?.()
      root.classList.toggle('azureMotion', motion && !media.matches)
      clear = clicks && !media.matches ? clickFeedback(clicks) : undefined
    }
    sync()
    media.addEventListener('change', sync)
    return () => {
      clear?.()
      media.removeEventListener('change', sync)
      root.classList.remove('azure', 'azureCursor', 'azureMotion')
    }
  }, [azure, cursor, motion, clicks])
}
