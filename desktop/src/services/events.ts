import { create } from 'zustand'
import { client, invalidate, projects, queue, token } from './api'
import type { Detail, Queue, Status, Transfer } from './types'

export const useLive = create<boolean>(() => false)
type Update = {
  mcp?: { revision: number }
  queue?: Queue
  transfer?: Transfer
  project?: (Status & { uid: string }) | null
}

function apply(message: Update) {
  if (message.queue) {
    const old = client.getQueryData(queue.queryKey)
    if (!old || message.queue.revision >= old.revision) {
      client.setQueryData(queue.queryKey, message.queue)
      if (old?.revision !== message.queue.revision) {
        const touched = new Set<string>()
        for (const q of [old, message.queue]) {
          if (q?.project) touched.add(q.project)
          for (const task of q?.pending || []) if (task.project) touched.add(task.project)
        }
        if (touched.size) void invalidate('projects', ...Array.from(touched, (uid) => 'projects/' + uid))
      }
    }
  }
  if (message.mcp?.revision) {
    void client.invalidateQueries({
      predicate: ({ queryKey }) =>
        /^(books|projects|tts\/info|training\/projects|dictionary|pronunciation|cover\/projects|lyrics|github|songs\/info|rvc\/info)(\/|$)/.test(
          String(queryKey[0]),
        ),
    })
  }
  if (message.transfer) client.setQueryData(['transfer'], message.transfer)
  if (!message.project) return
  const { uid, ...status } = message.project
  const path = 'projects/' + uid
  if (status.state !== 'running') {
    void invalidate('projects', path, 'system')
    return
  }
  client.setQueryData(projects.queryKey, (rows) =>
    rows?.map((row) => (row.uid === uid ? { ...row, status } : row)),
  )
  client.setQueryData<Detail>([path], (old) => old && { ...old, status })
}

// Give the local server a chance to complete the WebSocket close handshake before
// WebView2 tears down the process. Existing reconnect logic covers a failed quit.
let currentSocket: WebSocket | undefined
export async function closeEvents() {
  const ws = currentSocket
  if (!ws || ws.readyState === WebSocket.CLOSED) return
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, 600)
    ws.addEventListener(
      'close',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
    ws.close(1000)
  })
}

// One socket per window, with authenticated HTTP polling while disconnected.
export function subscribe() {
  let socket: WebSocket | undefined
  let retry: number | undefined
  let deadline: number | undefined
  let stopped = false
  let delay = 1000
  function connect() {
    if (stopped) return
    const ws = new WebSocket('ws://' + location.host + '/api/events')
    socket = currentSocket = ws
    function arm() {
      clearTimeout(deadline)
      deadline = window.setTimeout(() => ws.close(), 22000)
    }
    arm()
    ws.onopen = () => ws.send(token)
    ws.onmessage = (event) => {
      if (stopped) return
      arm()
      try {
        apply(JSON.parse(event.data))
        useLive.setState(true)
        delay = 1000
      } catch {
        ws.close()
      }
    }
    ws.onclose = () => {
      if (currentSocket === ws) currentSocket = undefined
      clearTimeout(deadline)
      if (stopped) return
      useLive.setState(false)
      retry = window.setTimeout(connect, delay)
      delay = Math.min(15000, delay * 2)
    }
  }
  retry = window.setTimeout(connect, 0)
  return () => {
    stopped = true
    clearTimeout(retry)
    clearTimeout(deadline)
    socket?.close()
    useLive.setState(false)
  }
}
