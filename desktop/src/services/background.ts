import { useLayoutEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { client, queue } from './api'
import type { General } from './types'
import { notify, report } from '../stores/workspace'
import { activeIcon, appIcons } from './appIcons'

const invoke = (
  window as Window & {
    __TAURI__?: { core: { invoke: (name: string, body: unknown) => Promise<void> } }
  }
).__TAURI__?.core.invoke

export function useBackground(g: General | undefined) {
  const q = useQuery({ ...queue, enabled: false }).data
  const icon = activeIcon(g)
  useLayoutEffect(() => {
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (favicon) favicon.href = appIcons[icon]
    if (g && invoke) void invoke('tray_mode', { enabled: g.tray, icon }).catch(report)
  }, [g?.tray, icon])
  useLayoutEffect(() => {
    if (!g?.taskNotify || !q) return
    let previous = q.completions
    let timer: number | undefined
    let done = 0,
      failed = 0
    function send() {
      const message = [done && '已完成 ' + done + ' 项任务', failed && failed + ' 项任务失败']
        .filter(Boolean)
        .join('，')
      notify(message)
      if (invoke)
        void invoke('queue_notice', { done, failed }).catch(() => notify(message + ' · 系统通知不可用'))
      done = failed = 0
      timer = undefined
    }
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.query.queryKey[0] !== 'tasks') return
      const next = client.getQueryData(queue.queryKey)?.completions
      if (!next || !previous) return
      done += Math.max(0, next.done - previous.done)
      failed += Math.max(0, next.error - previous.error)
      previous = next
      if ((done || failed) && timer === undefined) timer = window.setTimeout(send, 2000)
    })
    return () => {
      unsubscribe()
      clearTimeout(timer)
    }
  }, [g?.taskNotify, !!q])
}
