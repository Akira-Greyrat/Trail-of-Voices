import { create } from 'zustand'
import { ask } from '../components/Decision'
import { api, client, machine, speech, useCapability } from '../services/api'
import type { MultilingualModel, Workflow, Page, PanelId, Probe, Version, RvcParameters } from '../services/types'

export type CoverStep = 'choose' | 'train' | 'song' | 'voice' | 'mix' | 'export' | 'result'
export type TrackSettings = Partial<RvcParameters> & {
  track?: number
  engine?: 'rvc' | 'seed'
  mode?: 'quality' | 'quick' | 'custom'
  model?: string
  reference?: string
  guidance?: number
  diffusion?: number
  dry?: boolean
  autoRepair?: boolean
  loudness?: number
  language?: string
  format?: string
  path?: string
  inherit?: boolean
}
type State = {
  coverStep: CoverStep
  coverTrain: boolean
  page: Page
  rvc: boolean
  rvcSource: string
  coverPicker?: {
    engine: 'rvc' | 'seed'
    value: string
    apply: (value: string) => void
  }
  startCoverModel?: string
  coverView: 'auto' | 'mix'
  coverHistory?: string
  coverResume?: 'song' | 'voice' | 'export'
  coverSession: number
  coverInput?: {
    additional?: string[]
    autoRepair?: boolean
    loudness?: number
    overrides?: Record<string, TrackSettings>
    inherit?: boolean
    source?: Probe & { source: string }
    track: number
    existing?: boolean
    key: string
    mode?: 'quality' | 'quick' | 'custom'
    engine?: 'seed' | 'rvc'
    reference: string
    seedPitch: number
    iterations?: number
    guidance: number
    model: string
    comparisons: string[]
    tuning?: { model: string; values: RvcParameters }
    dry: boolean
    format: string
    path: string
    language: string
    position: number
    length: number
    job?: string
  }
  extractMode: 'dialogue' | 'song'
  mixTake: string
  songId: string
  coverRestored: boolean
  trainingEngine: 'irodori' | 'rvc'
  trainingReturn?: 'auto' | 'mix'
  trainingTab: 'projects' | 'analysis' | 'environment'
  workflow?: Workflow
  setupTab: 'separation' | 'speech' | 'dictionary' | 'cover' | 'books'
  setupVersion?: Version
  qwenSetup?: boolean
  multilingualTarget?: MultilingualModel
  compact: boolean
  panels: Record<PanelId, boolean>
  toast: string
  dirty: boolean
  project: string
  previewTrack: string
}
export const workspace = create<State>(() => ({
  page: 'home',
  rvc: false,
  rvcSource: '',
  coverView: 'auto',
  coverSession: 0,
  coverStep: 'choose',
  coverTrain: false,
  extractMode: 'dialogue',
  mixTake: '',
  songId: '',
  coverRestored: false,
  trainingEngine: 'irodori',
  trainingTab: 'projects',
  setupTab: 'separation',
  compact: true,
  panels: {
    home: false,
    setup: false,
    extract: true,
    cover: true,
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
export function useRvcTraining() {
  const engine = workspace(s=>s.trainingEngine)
  const tts = useCapability('irodori')
  const rvc = useCapability('rvc')
  return rvc && (!tts || engine === 'rvc')
}

export async function go(page: Page, patch: Partial<State> = {}) {
  const capabilities = client.getQueryData(machine.queryKey)?.capabilities
  if (capabilities?.irodori === false && ((page === 'generate' && !client.getQueryData(speech.queryKey)?.qwen?.ready) || (page === 'training' && !capabilities.rvc))) {
    page = 'setup'
    patch = { setupTab: 'speech' }
  }
  const current = workspace.getState()
  if (current.dirty && !(await clean())) return
  workspace.setState({
    page,
    workflow: undefined,
    qwenSetup: false,
    multilingualTarget: undefined,
    trainingReturn: page === 'training' && current.page === 'training' ? current.trainingReturn : undefined,
    coverHistory: undefined,
    ...(current.page === 'cover' &&
    current.coverView === 'auto' &&
    (current.coverStep === 'voice' || current.coverStep === 'export' || current.coverStep === 'song')
      ? { coverResume: current.coverStep }
      : {}),
    rvc: false,
    rvcSource: '',
    coverPicker: undefined,
    startCoverModel: page === 'cover' && current.coverPicker ? current.startCoverModel : undefined,
    ...(page === 'cover' && !current.coverPicker
      ? {
          coverTrain: false,
          coverStep: patch.songId
            ? ('voice' as const)
            : patch.coverView === 'mix' || patch.startCoverModel
              ? ('song' as const)
              : ('choose' as const),
        }
      : {}),
    coverView:
      page === 'cover' && patch.startCoverModel
        ? 'auto'
        : page === 'cover' && (patch.songId !== undefined || patch.mixTake !== undefined)
          ? 'mix'
          : current.coverView,
    extractMode: patch.project !== undefined ? 'dialogue' : current.extractMode,
    dirty: false,
    setupTab:
      page !== 'setup'
        ? current.setupTab
        : current.page === 'cover' || (current.page === 'library' && current.rvc)
          ? 'cover'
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
