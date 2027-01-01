import { QueryClient, queryOptions, useQuery } from '@tanstack/react-query'
import type { Machine, Speech, Project, Queue, RvcData } from './types'

export const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, staleTime: 5000 } },
})
export const token = location.hash.slice(1)
export async function request(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  options?: Pick<RequestInit, 'keepalive'>,
) {
  const response = await fetch('/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
    ...options,
  })
  if (!response.ok) throw Error((await response.json().catch(() => null))?.detail || '操作未完成')
  return response
}
export async function api<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return (await request(path, body, signal)).json()
}
export const choose = (kind: string) => api<string>('choose', { kind })
export const mediaUrl = (id: string, kind: string) =>
  '/api/projects/' + id + '/audio?kind=' + kind + '&key=' + encodeURIComponent(token)
export function endpoint<T>(path: string) {
  return queryOptions({ queryKey: [path], queryFn: ({ signal }) => api<T>(path, undefined, signal) })
}
export const machine = endpoint<Machine>('info')
export function useCapability(key: keyof Machine['capabilities']) {
  return useQuery({...machine, enabled: false}).data?.capabilities[key] !== false
}
export const speech = endpoint<Speech>('tts/info')
export const rvcInfo = endpoint<RvcData>('rvc/info')
export const referenceAudio = (id: string, revision?: string) =>
  id.startsWith('rvc_') ? 'rvc/reference/' + id + (revision ? '?v=' + revision : '') : 'tts/audio/voices/' + id
// Keep the new speaker condition confined to the library and standalone generation.
export function withEmbeddings(data: Speech): Speech {
  return data.embeddings?.length ? { ...data, voices: [...data.voices, ...data.embeddings] } : data
}
export const generationSpeech = { ...speech, select: withEmbeddings }
export const projects = endpoint<Project[]>('projects')
export const queue = endpoint<Queue>('tasks')
export const invalidate = (...paths: string[]) =>
  Promise.all(paths.map((path) => client.invalidateQueries({ queryKey: [path] })))
export const refreshQueue = () => client.invalidateQueries(queue)
export const size = (n: number) =>
  n >= 1e9
    ? (n / 1e9).toFixed(2) + ' GB'
    : n >= 1e6
      ? (n / 1e6).toFixed(1) + ' MB'
      : Math.ceil(n / 1e3) + ' KB'
export const modelName = (k: string) =>
  'Irodori-TTS ' +
  (k.startsWith('v4-large') ? 'v4 Large' : k.split('-')[0] + ' Small') +
  (k.endsWith('-int8') ? ' · 低显存' : '')
export const when = (id: string) =>
  id.slice(4, 6) + '/' + id.slice(6, 8) + ' ' + id.slice(9, 11) + ':' + id.slice(11, 13)
