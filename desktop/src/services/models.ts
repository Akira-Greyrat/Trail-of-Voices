import type { MultilingualModel, Speech, Version, Voice } from './types'
import { modelName } from './api'

export const multilingualNames: Record<MultilingualModel, string> = {
  'qwen3-tts-0.6b': 'Qwen3-TTS 0.6B Base',
  'qwen3-tts-1.7b': 'Qwen3-TTS 1.7B Base',
  'index-tts-2.5': 'IndexTTS 2.5',
  cosyvoice3: 'CosyVoice3',
}
export const multilingualModels = Object.keys(multilingualNames) as MultilingualModel[]
export const isMultilingual = (model?: string): model is MultilingualModel =>
  !!model && Object.hasOwn(multilingualNames, model)
export function preferredModel(v: Speech) {
  const q = v.qwen
  return (
    (q?.active && q.models[q.active] && q.active) ||
    (q && q.models[q.default] && q.default) ||
    multilingualModels.find((k) => q?.models[k]) ||
    multilingualModels[0]
  )
}

export const family = (model: string): Version => (model.startsWith('v5') ? 'v5' : 'v4.1')
export const primaryModels = (v: Speech) =>
  v.version === 'v5' ? ['v5', 'v5-int8'] : ['v4.1', 'v4.1-int8', 'v4-large-int8', 'v4-large']
export const models = (v: Speech) => [...primaryModels(v), ...Object.keys(v.linkedModels || {})]
export const available = (v: Speech, model: string) =>
  isMultilingual(model)
    ? !!(v.qwen?.ready && v.qwen.models[model])
    : !!v.paths[model] && (v.ready || !!v.linkedModels?.[model])
export const options = (v: Speech): [string, string][] =>
  models(v)
    .filter((k) => available(v, k))
    .map((k) => [k, modelName(k)])

export function matches(base: string, model: string) {
  if (model === 'v5-int8') return false
  return !base || base === (model.startsWith('v4-large') ? 'v4-large' : family(model) + '-small')
}
export function adapterModel(v: Speech, base: string, preferred?: string) {
  const choices = models(v).filter((k) => matches(base, k))
  if (preferred && choices.includes(preferred) && available(v, preferred)) return preferred
  return choices.find((k) => available(v, k))
}
export function voiceModel(v: Speech, voice?: Voice, preferred?: string) {
  if (voice?.kind === 'embedding') return 'v5'
  if (voice?.kind !== 'lora') return preferred || v.model
  return (
    adapterModel(v, voice.base, preferred) ||
    (voice.base === 'v4-large' ? 'v4-large-int8' : voice.base?.replace('-small', '') || v.version)
  )
}
