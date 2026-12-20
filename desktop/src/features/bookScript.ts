import type { Profile, Speech } from '../services/types'
import { family } from '../services/models'
import { defaults } from '../stores/profiles'
export type Role = Partial<Profile> & { voice?: string }

export function resolveSpeech(
  env: Speech,
  ...levels: (Role | undefined)[]
): Profile & { voice: string } {
  const model = levels.reduce((key, layer) => layer?.model || key, env.model)
  return Object.assign(
    {
      ...defaults(family(model)),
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

export class ScriptError extends Error {
  constructor(
    readonly row: number,
    why: string,
  ) {
    super('第 ' + row + ' 行 · ' + why)
  }
}

export const rolePrefix = /^(?:\[([^\]]+)\]|【([^】]+)】)\s*(.*)$/
export const pauseLine = /^\[(?:pause|停顿|间隔)\s+([^\]]+)\]$/i
export const defaultGap = /^@(?:pause|停顿|间隔)\s+(.+)$/i

export function parseScript(
  text: string,
  phrases: Set<string>,
  roles: string[],
  existing: number,
  validate: (body: string, role: string) => string,
) {
  const names = new Set(roles)
  const speakers = new Set<string>()
  const lines: { role: string; text: string; gap: number; seed?: number }[] = []
  let lead: number | undefined,
    gap = 0.4,
    explicit = false
  for (const [i, src] of text.split(/\r?\n/).entries()) {
    const s = src.trim()
    if (!s) continue
    function fail(why: string): never {
      throw new ScriptError(i + 1, why)
    }
    function seconds(v: string) {
      if (!/^\d+(?:\.\d+)?$/.test(v) || +v > 60) fail('间隔应为 0 到 60 秒')
      return +v
    }
    if (/^(`{3,}|~{3,})/.test(s)) fail('请移除 Markdown 代码围栏，只保留剧本')
    const global = s.match(defaultGap)
    if (global) {
      gap = seconds(global[1])
      continue
    }
    const pause = s.match(pauseLine)
    if (pause) {
      const value = seconds(pause[1])
      if (lines.length) lines[lines.length - 1].gap = value
      else lead = value
      explicit = true
      continue
    }
    let match = s.match(rolePrefix)
    if (!match && /^[【[@]/.test(s)) fail('请检查角色括号或停顿格式')
    if (match?.[1] && phrases.has(match[1])) match = null
    const [name, ...flags] = (match?.[1] || match?.[2] || '旁白').trim().split(/\s+/)
    if (!name || name.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(name))
      fail('角色名无效')
    const body = match ? match[3].trim() : s
    if (!body || body.length > 500) fail('台词应为 1 至 500 字，请按句换行')
    if (/\[(?:pause|停顿|间隔)\s+\d+(?:\.\d+)?\]/i.test(body))
      fail('精确间隔请单独写一行，或在角色后写 pause=秒数')
    let after = gap,
      seed: number | undefined
    explicit = false
    for (const flag of flags) {
      if (flag.startsWith('pause=')) {
        if (explicit) fail('请勿重复指定 pause')
        after = seconds(flag.slice(6))
        explicit = true
      } else if (/^seed=\d+$/.test(flag) && +flag.slice(5) < 2 ** 31) {
        if (seed !== undefined) fail('请勿重复指定 seed')
        seed = +flag.slice(5)
      } else fail('支持的行内设置为 pause 和 seed')
    }
    if (lines.length + existing >= 3000) fail('每章最多 3000 句，请拆分章节')
    speakers.add(name)
    names.add(name)
    if (names.size > 200) fail('每本书最多 200 个角色，请检查角色名')
    const problem = validate(body, name)
    if (problem) fail(problem)
    lines.push({ role: name, text: body, gap: after, seed })
  }
  if (!lines.length) throw new ScriptError(1, '请先输入台词')
  if (!explicit) lines[lines.length - 1].gap = 0
  return { lead, lines, speakers }
}

export function createLines(parsed: ReturnType<typeof parseScript>) {
  return parsed.lines.map(({ role, text, gap, seed }) => {
    const row = line(role, text, gap, seed)
    if (seed !== undefined) row.params.seed = seed
    return row
  })
}
