import { useLayoutEffect } from 'react'
import type { General } from '../services/types'
import azureTitle from '../assets/azure-title.png'
import endfieldTitle from '../assets/endfield-title.svg'
import './opening.css'

type Skin = Exclude<General['skin'], 'default'>

function play(skin: Skin, controller: AbortController) {
  const motion = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
  if (document.hidden || motion.matches || document.querySelector('html.reduced, dialog[open], [aria-modal=true]')) return

  const endfield = skin === 'endfield'
  const panel = document.createElement('dialog')
  const canvas = document.createElement('canvas')
  if (!panel.showModal || !canvas.getContext('2d')) return
  panel.id = 'studioOpening'
  panel.dataset.skin = skin
  panel.setAttribute('aria-label', (endfield ? '终末地' : '蔚蓝档案') + '开屏动画')
  canvas.setAttribute('aria-hidden', 'true')
  const skip = document.createElement('button')
  skip.type = 'button'
  skip.textContent = endfield ? '跳过  ↗' : '跳过  »'
  skip.setAttribute('aria-label', '跳过开屏动画')
  panel.append(canvas, skip)
  document.body.append(panel)

  const { signal } = controller
  let frame = 0
  let timeout = 0
  let limit = 2100
  const stop = () => controller.abort()
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame)
    window.clearTimeout(timeout)
    if (panel.open) panel.close()
    panel.remove()
    canvas.width = canvas.height = 0
  }, { once: true })
  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 2, limit / Math.max(1, panel.clientWidth, panel.clientHeight))
    canvas.width = Math.max(1, Math.round(panel.clientWidth * ratio))
    canvas.height = Math.max(1, Math.round(panel.clientHeight * ratio))
  }
  function failed(error: unknown) {
    if (signal.aborted) return
    stop()
    console.warn('开屏动画已跳过', error)
  }
  async function start() {
    panel.showModal()
    resize()
    const logo = new Image()
    logo.src = endfield ? endfieldTitle : azureTitle
    timeout = window.setTimeout(stop, 2500)
    const [{ draw, duration }] = await Promise.all([
      endfield ? import('./endfield.opening.js') : import('./azure.opening.js'),
      logo.decode(),
    ])
    if (signal.aborted) return
    const accent = getComputedStyle(panel).getPropertyValue('--ef-key').trim()
    draw(canvas, 0, logo, accent)
    panel.dataset.ready = ''
    window.clearTimeout(timeout)
    timeout = window.setTimeout(stop, duration + 650)
    const begin = performance.now()
    let previous = begin
    let slow = 0
    function tick(now: number) {
      const progress = Math.max(0, (now - begin) / duration)
      if (progress >= 1 || !panel.isConnected || !panel.open) return stop()
      // Reduce pixel cost on slower devices without stretching the timeline.
      slow = now - previous > 32 && progress < 0.72 ? slow + 1 : 0
      previous = now
      const size = Math.max(canvas.width, canvas.height)
      if (slow >= 5 && size > 1080) {
        limit = Math.max(1080, size * 0.72)
        resize()
        slow = 0
      }
      try {
        draw(canvas, progress, logo, accent)
        skip.style.opacity = String(Math.max(0, Math.min(1, ((endfield ? 0.83 : 0.94) - progress) * 18)))
        frame = requestAnimationFrame(tick)
      } catch (error) {
        failed(error)
      }
    }
    frame = requestAnimationFrame(tick)
  }
  panel.addEventListener('cancel', stop, { signal })
  panel.addEventListener('close', stop, { signal })
  skip.addEventListener('click', stop, { signal })
  motion.addEventListener('change', stop, { signal })
  window.addEventListener('resize', resize, { signal })
  window.addEventListener('pagehide', stop, { signal })
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop() }, { signal })
  void start().catch(failed)
}

export function useOpening(settings: General | undefined) {
  const skin = settings?.skin
  // Read the preference on theme entry only. Turning it back on should not interrupt settings.
  useLayoutEffect(() => {
    if (!skin || skin === 'default') return
    if (settings?.[skin === 'azure' ? 'azureOpening' : 'endfieldOpening'] === false) return
    // Start before paint, after the skin classes and StrictMode's trial mount.
    const controller = new AbortController()
    queueMicrotask(() => {
      if (!controller.signal.aborted) play(skin, controller)
    })
    return () => controller.abort()
  }, [skin])
}
