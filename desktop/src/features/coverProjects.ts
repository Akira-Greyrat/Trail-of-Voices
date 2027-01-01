import { create } from 'zustand'
import { client, endpoint, request } from '../services/api'
import { notify, report } from '../stores/workspace'
import type { Song } from './SongSeparation'
import type { MixDraft } from './SongMixer'

export type MixState = { take: string; draft: MixDraft }
export type MixVersion = MixState & { id: string; name: string; created: string }
export type CoverProject = {
  name: string
  take: string
  drafts: Record<string, MixDraft>
  versions?: MixVersion[]
  revision: string
  updated: string
}
type Index = { last: string; items: Record<string, CoverProject> }
type Change = {
  name?: string
  take?: string
  draft?: MixDraft
  remove?: boolean
  version?:
    | { action: 'save'; name: string }
    | { action: 'rename'; id: string; name: string }
    | { action: 'remove'; id: string }
}
export const coverProjects = {
  ...endpoint<Index>('cover/projects'),
  staleTime: Infinity,
  gcTime: Infinity,
}
export const coverStatus = create<Record<string, 'saving' | 'error' | 'saved'>>(() => ({}))
const pending = new Map<string, Change[]>()
const writing = new Set<string>()
const key = coverProjects.queryKey
export function savedProject(id: string) {
  return client.getQueryData<Index>(key)?.items[id]
}
export function projectName(song: Song) {
  return (song.source.replace(/\.[^.]+$/, '').trim() || song.source).slice(0, 90)
}

// Serialize revision checks and collapse intermediate slider positions while the disk is busy.
export async function flushProject(id: string) {
  if (writing.has(id)) return
  const queue = pending.get(id)
  if (!queue?.length) return
  writing.add(id)
  coverStatus.setState({ [id]: 'saving' })
  try {
    while (queue.length) {
      const change = queue[0]
      const revision = savedProject(id)?.revision ?? ''
      const body = { ...change, revision }
      const response = await request('cover/projects/' + id, body, undefined, {
        keepalive: !change.draft?.timeline || new Blob([JSON.stringify(body)]).size < 60000,
      })
      const result = await response.json()
      queue.shift()
      client.setQueryData<Index>(key, (prev) => {
        if (!prev) return prev
        const items = { ...prev.items }
        if (change.remove) delete items[id]
        else
          items[id] = {
            ...items[id],
            revision: result.revision,
            updated: result.updated,
            ...(result.versions ? { versions: result.versions } : {}),
          }
        return { ...prev, items, last: change.remove && prev.last === id ? '' : prev.last }
      })
      if (change.version?.action === 'save') notify('已保存工程版本「' + change.version.name + '」')
    }
    pending.delete(id)
    coverStatus.setState({ [id]: 'saved' })
  } catch (e) {
    coverStatus.setState({ [id]: 'error' })
    report(e)
  } finally {
    writing.delete(id)
  }
}

export function saveProject(song: Song, change: Change) {
  const id = song.id
  if (!client.getQueryData(key)) return
  const old = savedProject(id)
  if (!old && !change.remove) change = { name: projectName(song), ...change }
  if (!change.remove) {
    client.setQueryData<Index>(key, (prev) => {
      if (!prev) return prev
      const drafts = { ...old?.drafts }
      if (change.take && change.draft) drafts[change.take] = change.draft
      const project = {
        ...old,
        name: change.name ?? old?.name ?? projectName(song),
        take: change.take ?? old?.take ?? '',
        drafts,
        revision: old?.revision ?? '',
        updated: old?.updated ?? song.id,
      }
      return { ...prev, last: id, items: { ...prev.items, [id]: project } }
    })
  }
  const queue = pending.get(id) ?? []
  const last = queue[queue.length - 1]
  if (
    queue.length > 1 &&
    !change.version &&
    !last?.version &&
    change.draft &&
    last?.draft &&
    last.take === change.take
  )
    queue[queue.length - 1] = { ...last, ...change }
  else queue.push(change)
  pending.set(id, queue)
  return flushProject(id)
}
