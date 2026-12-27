import { create } from 'zustand'
import { ask } from '../components/Decision'
import { api } from '../services/api'
import type { Page, PanelId, Version } from '../services/types'

type State = {
  page: Page
  trainingTab: 'projects' | 'analysis' | 'environment'
  setupTab: 'separation' | 'speech' | 'dictionary'
  setupVersion?: Version
  compact: boolean
  panels: Record<PanelId, boolean>
  toast: string
  dirty: boolean
  project: string
  previewTrack: string
}
export const workspace = create<State>(() => ({
  page: 'home',
  trainingTab: 'projects',
  setupTab: 'separation',
  compact: true,
  panels: {
    home: false,
    extract: true,
    generate: true,
    training: true,
    books: false,
    reader: false,
    github: false,
    library: false,
    about: false,
    sys: false,
  },
  toast: '',
  dirty: false,
  project: '',
  previewTrack: '',
}))
let timer: number
export function notify(message: string) {
  workspace.setState({ toast: message })
  clearTimeout(timer)
  timer = window.setTimeout(() => workspace.setState({ toast: '' }), 4500)
}
export function report(e: unknown) {
  notify(e instanceof Error ? e.message : String(e))
}
let saveDraft: (() => Promise<void>) | undefined
export function registerDraftSave(save: () => Promise<void>) {
  saveDraft = save
  return () => {
    if (saveDraft === save) saveDraft = undefined
  }
}
export async function clean() {
  if (!workspace.getState().dirty) return true
  return saveDraft
    ? ask('离开前要保存这次修改吗？', {
        title: '章节有未保存的修改',
        save: saveDraft,
        accept: '保存并离开',
        cancel: '继续编辑',
      })
    : ask('离开后，本次未保存的修改将丢失。', {
        title: '要放弃修改吗？',
        accept: '放弃修改',
        cancel: '继续编辑',
      })
}
export async function go(page: Page, patch: Partial<State> = {}) {
  const current = workspace.getState()
  if (current.dirty && !(await clean())) return
  workspace.setState({
    page,
    dirty: false,
    setupTab:
      page !== 'home'
        ? current.setupTab
        : ['library', 'generate', 'training', 'books'].includes(current.page)
          ? 'speech'
          : current.page === 'extract'
            ? 'separation'
            : current.setupTab,
    ...patch,
  })
}
export function togglePanel() {
  const { page, panels } = workspace.getState(),
    value = !panels[page]
  return setPanel(page, value)
}
export async function setPanel(id: PanelId, value: boolean) {
  const { panels } = workspace.getState()
  if (panels[id] === value) return
  workspace.setState({ panels: { ...panels, [id]: value } })
  await api('setup', { action: 'panel', module: id, value })
}
export function collapse() {
  const value = !workspace.getState().compact
  workspace.setState({ compact: value })
  return api('setup', { action: 'collapse', value })
}
