export type PanelId = Page
export type RvcParameters = { pitch: number; indexRate: number; protect: number; rms: number }
export type RvcReference = {
  id: string
  revision: string
  automatic: boolean
  name: string
  duration: number
  pitch: { low: number; median: number; high: number }
}
export type RvcModel = { name: string; model: string; index: string; exists: boolean; indexOk: boolean; groups?: string[]; preset?: RvcParameters | null; reference?: RvcReference | null; epochs?: number[]; training?: {version:string;rate:number;epoch:number;dataset?:string} }
export type EpochRanking = {
  status: 'ok' | 'short' | 'weak' | 'similar' | 'failed'
  epoch?: number | null
  reference?: string | null
  rows?: { epoch: number; coverage: number; issues: number; seconds: number; similarity: number | null }[]
}
export type RvcResult = {
  singers?: Record<string, {name:string; pitch:number; model?:string; reference?:string} & VoiceControls>
  repair?: {regions: {start:number; end:number; controls?:VoiceControls}[]}
  vocalCheck?: {count:number;flags:{start:number;end:number;reason:string}[]} | null
  ensembleTake?: string
  harmonyRegions?: {start:number;end:number;name:string}[]
  segments?: {start:number;end:number;group:number;review?:boolean;overlap?:boolean;
    chorus?:{source:'lead'|'backing'; groups:number[];gain:number;start:number;end:number}
  }[]
  diffusion?: number
  guidance?: number
  engine?: 'seed'
  reference?: string
  model?: string
  patch?: { take: string; start: number; end: number; offset: number }
  protect?: number
  rms?: number
  correction?: number
  taskId?: string
  songKey?: string
  stem?: string
  id: string
  name: string
  source: string
  duration: number
  rate: number
  pitch: number
  indexRate: number
}
type VoiceControls = {
  pitch?: number
  indexRate?: number
  rms?: number
  protect?: number
  correction?: number
  diffusion?: number
  guidance?: number
}
export type RvcData = {
  auditions?: { id: string; taskId: string; source: string; model: string; duration: number; epochs?: number[] | null; ranking?: EpochRanking | null }[]
  correction: number
  voices: RvcModel[]
  engine: string
  missing: string[]
  history: RvcResult[]
}
export type Workflow = 'irodori' | 'qwen' | 'rvc' | 'seed' | 'books'
export type Page =
  'home' | 'setup' | 'extract' | 'cover' | 'generate' | 'books' | 'reader' | 'training' | 'library' | 'github' | 'about' | 'sys'
export type MultilingualModel = 'qwen3-tts-0.6b' | 'qwen3-tts-1.7b' | 'index-tts-2.5' | 'cosyvoice3'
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
  skin: 'default' | 'azure' | 'endfield'
  appIcon: 'auto' | General['skin']
  endfieldTone: 'signal' | 'gold' | 'rhine'
  endfieldClicks: boolean
  azureClicks: boolean
  endfieldOpening: boolean
  azureOpening: boolean
  azureCursor: boolean
  azureMotion: boolean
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
  asrLanguage: string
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
  capabilities: Record<'irodori' | 'rvc', boolean>
  guidedWorkflows: Workflow[]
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
  defaultSample?: number | null
  builtin?: boolean
  tags?: string[]
  groups?: string[]
  referenceText?: string
  referenceLanguage?: string
  sampleRevision?: string
  sampleName?: string
  extraSamples?: { name: string; text: string; duration: number }[]
  id: string
  kind: 'lora' | 'audio' | 'embedding'
  name: string
  note: string
  base: string
  duration: number
}
export interface GenerationProfile extends Profile {
  autoReference?: boolean
  language?: string
  temperature?: number
  refText?: string
}
export interface Take extends GenerationProfile {
  defaultSample?: number | null
  quality?: { unavailable?: boolean; issues: string[]; level?: number; pitch?: number }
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
  audition?: boolean
  songKey?: string
  stem?: string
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
  datasetId?: string
  trainingId?: string
  totalEpochs?: number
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
  assetLinks?: Record<string, string>
  bundled?: boolean
  version: Version
  model: string
  ready: boolean
}
export interface Speech extends SpeechPaths {
  qwen?: {
    ready: boolean
    active: MultilingualModel | ''
    devices: string[]
    fallbackFrom: string
    runtimeVersion: string
    runtimeDir: string
    modelDir: string
    cudaRuntimeMissing: boolean
    default: MultilingualModel
    binary: string
    model: string
    models: Partial<Record<MultilingualModel, {path: string; bytes: number}>>
    device: string
  }
  embeddings?: Voice[]
  training: boolean
  voices: Voice[]
  voiceGroups?: string[]
  history: Take[]
  environments?: Partial<Record<Version, SpeechPaths>>
  linkedModels?: Record<string, string>
  candidates: { path: string; version: Version }[]
  profiles: Partial<Record<Version | MultilingualModel, Record<string, Partial<GenerationProfile>> & { selected?: string }>>
  task: Queue
}
export interface Config extends Pick<
  General,
  'device' | 'mode' | 'asr' | 'asrLanguage' | 'style' | 'shifts' | 'clean' | 'speech' | 'batch' | 'separator'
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
  collision?: boolean
  stale?: boolean
  group: string
  overlap: boolean
  reference: boolean
  sub: string
  asr?: string[]
  asrBlock?: string
  retryBlock?: string
  language?: string
  languageConfidence?: number | null
  asrSuggestion?: { text: string; language: string; languageConfidence?: number | null }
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
