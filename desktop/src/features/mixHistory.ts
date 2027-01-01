import { useLayoutEffect, useState } from 'react'
import { create } from 'zustand'
import { workspace, notify } from '../stores/workspace'
import type { Song } from './SongSeparation'
import type { MixDraft } from './SongMixer'
import { saveProject, savedProject, type MixState } from './coverProjects'
import type { RvcResult } from '../services/types'

type History = { take: string; undo: MixState[]; redo: MixState[]; field: string; last: number }
const histories = create<Record<string, History | undefined>>(() => ({}))
export const activeMix = create<{ song: string; mix?: MixState }>(() => ({ song: '' }))

export function forgetHistory(id: string) {
  histories.setState({ [id]: undefined })
}

export function protectedTakes() {
  const ids = new Set<string>()
  for (const h of Object.values(histories.getState())) {
    if (!h) continue
    for (const state of [...h.undo, ...h.redo]) {
      ids.add(state.take)
      if (state.draft.backingTake) ids.add(state.draft.backingTake)
    }
  }
  return ids
}

export function available(state: MixState, voices: RvcResult[]) {
  return (
    voices.some((t) => t.id === state.take) &&
    (!state.draft.backingTake || voices.some((t) => t.id === state.draft.backingTake))
  )
}

export function remember(id: string, current: MixState, nextTake: string, field = '') {
  const h = histories.getState()[id]
  const now = performance.now()
  const same = h?.take === current.take
  const grouped = same && field && h.field === field && now - h.last <= 450
  const undo = same ? h.undo : []
  histories.setState({
    [id]: {
      take: nextTake,
      undo: grouped ? undo : [...undo.slice(-39), current],
      redo: [],
      field,
      last: now,
    },
  })
}

function apply(song: Song, next: MixState) {
  void saveProject(song, { take: next.take, draft: next.draft })
  workspace.setState({ mixTake: next.take })
}

export function replaceMix(song: Song, previous: MixState | undefined, next: MixState) {
  if (previous) remember(song.id, previous, next.take)
  else forgetHistory(song.id)
  apply(song, next)
}

export function useMixHistory(song: Song, take: string, initial: MixDraft, voices: RvcResult[]) {
  const [fallback] = useState(initial)
  const mix = savedProject(song.id)?.drafts[take] ?? fallback
  const history = histories((s) => s[song.id])
  const h = history?.take === take ? history : undefined
  useLayoutEffect(() => {
    activeMix.setState({ song: song.id, mix: { take, draft: mix } })
    return () => activeMix.setState({ song: '', mix: undefined })
  }, [song.id, take, mix])
  function edit(change: Partial<MixDraft>, field = '') {
    const draft = savedProject(song.id)?.drafts[take] ?? mix
    remember(song.id, { take, draft }, take, field)
    void saveProject(song, { take, draft: { ...draft, ...change } })
  }
  function move(back: boolean) {
    const from = back ? 'undo' : 'redo'
    const to = back ? 'redo' : 'undo'
    const next = h?.[from].at(-1)
    if (!h || !next) return
    if (!available(next, voices)) {
      notify('所需音频缺失，请先在工程管理中恢复素材')
      return
    }
    histories.setState({
      [song.id]: {
        ...h,
        take: next.take,
        field: '',
        [from]: h[from].slice(0, -1),
        [to]: [...h[to], { take, draft: mix }],
      },
    })
    apply(song, next)
  }
  return { mix, edit, move, canUndo: !!h?.undo.length, canRedo: !!h?.redo.length }
}
