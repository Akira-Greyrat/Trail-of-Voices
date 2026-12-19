import type { Profile, Speech } from '../services/types'
import { defaults } from '../stores/profiles'
export type Role = Partial<Profile> & { voice?: string }

export function resolveSpeech(
  env: Speech,
  ...levels: (Role | undefined)[]
): Profile & { voice: string } {
  return Object.assign(
    {
      ...defaults(env.version),
      model: env.model,
      voice: '',
      references: [],
      style: '',
      voiceCaption: '',
      describe: false,
    },
    ...levels,
  )
}

export type Line = {
  id: string
  role: string
  text: string
  gap: number
  seed: number
  params: Role
  pin: string
}
export const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0] & 0x7fffffff
export const line = (role = '旁白', text = '', gap = 0.4, seed = randomSeed()): Line => ({
  id: crypto.randomUUID().replaceAll('-', ''),
  role,
  text,
  gap,
  seed,
  params: {},
  pin: '',
})

export function parseScript(text: string, phrases = new Set<string>()) {
  const lines: Line[] = []
  let lead = 0,
    gap = 0.4,
    explicit = false
  for (const [i, src] of text.split(/\r?\n/).entries()) {
    const s = src.trim()
    if (!s) continue
    function fail(why: string): never {
      throw Error('第 ' + (i + 1) + ' 行 · ' + why)
    }
    function seconds(v: string) {
      if (!/^\d+(?:\.\d+)?$/.test(v) || +v > 60) fail('间隔应为 0 到 60 秒')
      return +v
    }
    const global = s.match(/^@(?:pause|停顿|间隔)\s+(.+)$/i)
    if (global) {
      gap = seconds(global[1])
      continue
    }
    const pause = s.match(/^\[(?:pause|停顿|间隔)\s+([^\]]+)\]$/i)
    if (pause) {
      const value = seconds(pause[1])
      if (lines.length) lines[lines.length - 1].gap = value
      else lead = value
      explicit = true
      continue
    }
    let match = s.match(/^(?:\[([^\]]+)\]|【([^】]+)】)\s*(.*)$/)
    if (!match && /^[【[@]/.test(s)) fail('请检查角色括号或停顿格式')
    if (match?.[1] && phrases.has(match[1])) match = null
    const [name, ...flags] = (match?.[1] || match?.[2] || '旁白').trim().split(/\s+/)
    if (!name || name.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(name))
      fail('角色名无效')
    const body = match ? match[3].trim() : s
    if (!body || body.length > 500) fail('台词应为 1 至 500 字，请按句换行')
    let after = gap,
      seed = randomSeed()
    explicit = false
    for (const flag of flags) {
      if (flag.startsWith('pause=')) {
        after = seconds(flag.slice(6))
        explicit = true
      } else if (/^seed=\d+$/.test(flag) && +flag.slice(5) < 2 ** 31) seed = +flag.slice(5)
      else fail('支持的行内设置为 pause 和 seed')
    }
    const row = line(name, body, after, seed)
    if (flags.some((f) => f.startsWith('seed='))) row.params.seed = seed
    lines.push(row)
  }
  if (!lines.length) throw Error('请先输入台词')
  if (!explicit) lines[lines.length - 1].gap = 0
  return { lead, lines }
}
