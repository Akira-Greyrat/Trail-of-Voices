import labels from '../../../backend/dialogue_languages.json'

export const transcriptionLanguages = Object.entries(labels)
export const clipLanguages: [string, string][] = [
  ['und', '未标注'],
  ...transcriptionLanguages.filter(([code]) => code !== 'auto'),
]
export function languageLabel(code?: string, confidence?: number | null) {
  const name = labels[code as keyof typeof labels] || '未标注'
  return confidence == null ? name : name + ' · 语种置信度 ' + Math.round(confidence * 100) + '%'
}

const targets: Record<string, string> = {
  zh: 'chinese',
  ja: 'japanese',
  en: 'english',
  ko: 'korean',
  fr: 'french',
  de: 'german',
  es: 'spanish',
  pt: 'portuguese',
  it: 'italian',
  ru: 'russian',
}
export function generationLanguage(model: string, code?: string) {
  if (model === 'cosyvoice3') return 'auto'
  if (!code) return 'chinese'
  if (model === 'index-tts-2.5' && !['zh', 'ja', 'en', 'es'].includes(code)) return 'auto'
  return targets[code] || 'auto'
}
