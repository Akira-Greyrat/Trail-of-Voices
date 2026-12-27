export type PanelId = Page
export type Page =
  'home' | 'extract' | 'generate' | 'books' | 'reader' | 'training' | 'library' | 'github' | 'about' | 'sys'
export type Version = 'v4.1' | 'v5'
export interface Status {
  taskId?: string
  state: 'running' | 'done' | 'error' | 'stopped' | 'idle' | 'draft' | 'queued' | 'paused'
  msg: string
  percent?: number
}
export interface Transfer extends Status {
  scope?: string
  importing?: boolean
  installedVersion?: Version
  done: number
  total: number
}
export interface General {
  ttsSource: 'official' | 'mirror'
  theme: string
  accent: string
  zoom: number
  font: string
  textSize: number
  tray: boolean
  taskNotify: boolean
  reduce: boolean
  mode: string
  device: string
  separator: string
  shifts: number
  batch: number
  speech: number
  asr: boolean
  clean: boolean
  logDetail: boolean
  style: string
}
interface Paths {
  folder: string
  free: number
  paths: Record<string, string | null>
  sizes: Record<string, number>
  root: string
  python: string
  transfer: Transfer
}
export interface Machine extends Paths {
  sidebarWidth?: number
  bookWidth?: number
  voiceWidth?: number
  general: General
  engine: string
  gpu: string
  vramMB?: number
  media: boolean
  bundled: Record<string, boolean>
  locations: Record<string, string>
  collapsed: boolean
  panels: Partial<Record<PanelId, boolean>>
}
export interface Sample {
  cfgText: number
  cfgVoice: number
  cfgSpeaker: number
  cfgTag: number
  cfgStyle: number
  steps: number
  seed: number
  scale: number
  seconds: number
}
export interface Profile extends Sample {
  model: string
  references: string[]
  style: string
  describe: boolean
  voiceCaption: string
}
export interface Voice {
  builtin?: boolean
  tags?: string[]
  groups?: string[]
  referenceText?: string
  sampleRevision?: string
  sampleName?: string
  extraSamples?: { name: string; text: string; duration: number }[]
  id: string
  kind: 'lora' | 'audio'
  name: string
  note: string
  base: string
  duration: number
}
export interface Take extends Profile {
  spokenText?: string
  frames?: number
  rate?: number
  id: string
  voice: string
  voiceName: string
  profileVoice?: string
  text: string
  duration: number
  reused?: boolean
  synthesisSeconds?: number
}
export interface Item {
  updated: number
  priority?: number
  batchSize?: number
  bookId?: string
  outputId?: string
  excerptId?: string
  batchName?: string
  lineNo?: number
  kind: string
  label: string
  project?: string
  trainingId?: string
  step?: number
  savedStep?: number
  etaSeconds?: number
  runId?: string
  loss?: number
  id: string
  voice: string
  voiceName: string
  text: string
  model: string
  steps: number
}
export interface Queue extends Status, Partial<Item> {
  revision: number
  held: boolean
  reason?: string
  fault?: string
  pending?: (Item & Status)[]
  recent?: (Item & Status)[]
  waiting: number
  started: number
  cancelling?: boolean
  resident: string | null
  completions: { done: number; error: number }
  lastDone: string | null
}
interface SpeechPaths extends Paths {
  bundled?: boolean
  version: Version
  model: string
  ready: boolean
}
export interface Speech extends SpeechPaths {
  training: boolean
  voices: Voice[]
  voiceGroups?: string[]
  history: Take[]
  environments?: Partial<Record<Version, SpeechPaths>>
  linkedModels?: Record<string, string>
  candidates: { path: string; version: Version }[]
  profiles: Partial<Record<Version, Record<string, Partial<Profile>> & { selected?: string }>>
  task: Queue
}
export interface Config extends Pick<
  General,
  'device' | 'mode' | 'asr' | 'style' | 'shifts' | 'clean' | 'speech' | 'batch' | 'separator'
> {
  source: string
  name: string
  draft?: string
  sub: string
  refs: string
  track: number
  offset: number
  start: number
  length: number
  japanese: boolean
}
export interface Clip {
  id: number
  start: number
  end: number
  role: string
  text: string
  note: string
  decision: string
  group: string
  overlap: boolean
  reference: boolean
  sub: string
  asr?: string[]
  asrBlock?: string
  votes?: { role: string; score: number; gap: number; ends: string[] }[]
  why: string[]
  speech?: number
  edges?: number[]
}
export interface Project {
  uid: string
  cfg: Config
  status: Status
  files: string[]
  media?: { duration: number }
  export?: { folder: string }
}
export interface Detail extends Project {
  rows: Clip[]
  clips: Record<string, string>
}
export interface Probe {
  name: string
  duration: number
  tracks: string[]
}
