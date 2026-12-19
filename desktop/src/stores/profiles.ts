import { create } from 'zustand'
import type { Profile, Sample, Speech, Take, Version } from '../services/types'
import { api } from '../services/api'
import { report } from './workspace'

export function defaults(ver: Version): Sample {
  return {
    cfgText: 3,
    cfgSpeaker: 5,
    cfgStyle: ver === 'v5' ? 5 : 3,
    cfgVoice: 3,
    cfgTag: 5,
    steps: 40,
    seed: -1,
    scale: 1,
    seconds: 0,
  }
}
type State = {
  version?: Version
  voice: string
  profiles: Partial<Record<string, Profile>>
  text: string
  batch: boolean
  take: string
}
export const editor = create<State>(() => ({
  voice: '',
  profiles: {},
  text: '',
  batch: false,
  take: '',
}))
let writes = Promise.resolve(),
  timer: number | undefined
function persist() {
  const { version, voice, profiles } = editor.getState()
  const profile = profiles[version + '/' + voice]
  if (!version || !profile) return
  writes = writes
    .then(async () => {
      await api('tts/profile', { version, voice, ...profile })
    })
    .catch(report)
}
export function flush() {
  if (timer !== undefined) {
    clearTimeout(timer)
    timer = undefined
    persist()
  }
  return writes
}
export function current(s: State) {
  return s.profiles[s.version + '/' + s.voice]
}
export function update(patch: Partial<Profile>) {
  editor.setState((s) => ({
    profiles: { ...s.profiles, [s.version + '/' + s.voice]: { ...current(s)!, ...patch } },
  }))
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = undefined
    persist()
  }, 160)
}
export function selectVoice(v: Speech, id?: string) {
  void flush()
  const s = editor.getState(),
    ver = v.version
  const stored = v.profiles[ver]
  const target = id ?? (s.version === ver ? s.voice : stored?.selected)
  const found = v.voices.find((x) => x.id === target),
    voice = found?.id || ''
  const key = ver + '/' + voice
  const profile: Profile = {
    ...defaults(ver),
    model: v.model,
    references: [],
    voiceCaption: '',
    style: '',
    describe: false,
    ...(s.profiles[key] ?? stored?.[voice || 'base']),
  }
  if (!v.paths[profile.model]) profile.model = v.model
  if (found?.kind === 'lora') profile.model = ver
  editor.setState({ version: ver, voice, profiles: { ...s.profiles, [key]: profile } })
  if (id !== undefined) persist()
}
export function reuse(v: Speech, t: Take) {
  if (!t.model.startsWith(v.version)) throw Error('请切换到生成此记录时使用的模型版本')
  const id = t.voice || t.profileVoice || ''
  if (id && !v.voices.some((x) => x.id === id)) throw Error('该记录的音色已移出音色库')
  selectVoice(v, id)
  const sample = defaults(v.version)
  for (const k of Object.keys(sample) as (keyof Sample)[]) sample[k] = t[k] ?? sample[k]
  update({
    ...sample,
    style: t.style || '',
    voiceCaption: t.voiceCaption || '',
    model: t.model,
    references: t.references || [],
    describe: !!t.voiceCaption,
  })
  editor.setState({ text: t.text, batch: false })
}
