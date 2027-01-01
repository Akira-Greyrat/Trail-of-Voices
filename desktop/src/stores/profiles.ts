import { generationLanguage } from '../services/dialogue'
import { create } from 'zustand'
import type {
  MultilingualModel,
  GenerationProfile as Profile,
  Sample,
  Speech,
  Take,
  Version,
} from '../services/types'
import { api } from '../services/api'
import {
  family,
  matches,
  primaryModels,
  voiceModel,
  isMultilingual,
  preferredModel,
  available,
} from '../services/models'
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
  primary?: string
  version?: Version | MultilingualModel
  lastVoice?: Partial<Record<Version | MultilingualModel, string>>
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
export function selectVoice(v: Speech, id?: string, model?: string) {
  void flush()
  const s = editor.getState()
  const keep = s.primary === v.model
  const preferQwen =
    v.qwen?.active || (!v.ready && v.qwen?.ready && !Object.keys(v.linkedModels || {}).length)
  const variant =
    model ??
    (isMultilingual(s.version) ? s.version : !s.version && preferQwen ? preferredModel(v) : undefined)
  if (isMultilingual(variant)) {
    const stored = v.profiles[variant]
    const sources = v.voices.filter((x) => x.defaultSample != null)
    const target = id ?? s.lastVoice?.[variant] ?? stored?.selected ?? sources[0]?.id
    const source = sources.find((x) => x.id === target)
    const voice = source?.id || ''
    const key = variant + '/' + voice
    const profile: Profile = {
      ...defaults('v5'),
      references: [],
      voiceCaption: '',
      style: '',
      describe: false,
      language: generationLanguage(variant, source?.referenceLanguage),
      temperature: variant === 'cosyvoice3' ? undefined : 0.9,
      refText: '',
      ...(s.profiles[key] ?? stored?.[voice || 'base']),
      model: variant,
    }
    editor.setState({
      primary: v.model,
      version: variant,
      voice,
      lastVoice: { ...s.lastVoice, [variant]: voice },
      profiles: { ...s.profiles, [key]: profile },
    })
    if (id !== undefined || model) persist()
    return
  }
  const target = id ?? (keep ? s.voice : v.profiles[v.version]?.selected)
  const found = v.voices.find((x) => x.id === target),
    voice = found?.id || ''
  const preferred = model || (keep ? current(s)?.model : v.model)
  const selected = voiceModel(v, found, preferred)
  const ver = family(selected)
  const stored = v.profiles[ver]
  const key = ver + '/' + voice
  const profile: Profile = {
    ...defaults(ver),
    model: selected,
    references: [],
    voiceCaption: '',
    style: '',
    describe: false,
    ...(s.profiles[key] ?? stored?.[voice || 'base']),
  }
  if (model || (s.primary && !keep) || !v.paths[profile.model] || family(profile.model) !== ver)
    profile.model = selected
  profile.model = voiceModel(v, found, profile.model)
  if (ver !== 'v5' || found?.kind === 'lora') profile.describe = false
  if (found?.kind === 'embedding') {
    profile.describe = false
    profile.references = []
  }
  editor.setState({
    primary: v.model,
    version: ver,
    voice,
    lastVoice: { ...s.lastVoice, [ver]: voice },
    profiles: { ...s.profiles, [key]: profile },
  })
  if (id !== undefined) persist()
}
export function changeModel(v: Speech, model: string) {
  const s = editor.getState()
  if (isMultilingual(model)) {
    const source = v.voices.find((x) => x.id === s.voice && x.defaultSample != null)
    selectVoice(v, s.lastVoice?.[model] ?? v.profiles[model]?.selected ?? source?.id, model)
    return
  }
  if (isMultilingual(s.version)) {
    const ver = family(model)
    const previous = s.lastVoice?.[ver] ?? v.profiles[ver]?.selected
    const voice = v.voices.find(
      (x) => x.id === previous && (x.kind === 'audio' || matches(x.base, model)),
    )
    selectVoice(v, voice?.id || '', model)
    return
  }
  const voice = v.voices.find((x) => x.id === s.voice)
  if (voice && voice.kind !== 'audio' && !matches(voice.base, model)) {
    selectVoice(v, '', model)
    return
  }
  if (s.version !== family(model)) selectVoice(v, s.voice, model)
  else update({ model })
}
export function reuse(v: Speech, t: Take) {
  const model = t.model === 'qwen3-tts' ? (v.qwen?.default ?? 'qwen3-tts-0.6b') : t.model
  if (
    isMultilingual(model)
      ? !available(v, model)
      : !v.paths[t.model] && !primaryModels(v).includes(t.model)
  )
    throw Error('请先配置生成此记录时使用的模型')
  const id = t.voice || t.profileVoice || ''
  if (id && !v.voices.some((x) => x.id === id)) throw Error('该记录的音色已移出音色库')
  if (isMultilingual(model) && id && v.voices.find((x) => x.id === id)?.defaultSample == null)
    throw Error('该音色的参考录音已移除')
  selectVoice(v, id, model)
  if (isMultilingual(model)) {
    update({
      style: t.style || '',
      language: t.language,
      temperature: t.temperature,
      seed: t.seed,
      refText: t.refText,
      references: t.references,
    })
    editor.setState({ text: t.text, batch: false })
    return
  }
  const sample = defaults(family(t.model))
  for (const k of Object.keys(sample) as (keyof Sample)[]) sample[k] = t[k] ?? sample[k]
  update({
    ...sample,
    style: t.style || '',
    voiceCaption: t.voiceCaption || '',
    model: t.model,
    references: t.references || [],
    autoReference: t.autoReference ?? true,
    describe: !!t.voiceCaption,
  })
  editor.setState({ text: t.text, batch: false })
}
