import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Icon, Numeric, Toggle } from '../components/ui'
import { choose, endpoint } from '../services/api'
import type { GenerationProfile as Profile, Sample, Speech } from '../services/types'
import { family, options, matches } from '../services/models'
import { defaults, editor } from '../stores/profiles'
import { go, notify } from '../stores/workspace'
import { voiceType } from './Library'
import * as Pop from '@radix-ui/react-popover'
export function Parameters({
  v,
  p,
  voice,
  update,
  onVoice,
  book = false,
}: {
  v: Speech
  p: Profile
  voice: string
  book?: boolean
  update: (patch: Partial<Profile>) => void
  onVoice: (id: string) => void
}) {
  const num = (k: keyof Sample, label: string, min = 0, max = 10, step?: number) => (
    <Numeric
      label={label}
      id={'s' + k[0].toUpperCase() + k.slice(1)}
      value={p[k]}
      min={min}
      max={max}
      step={step}
      onChange={(value) => update({ [k]: value })}
    />
  )
  const v5 = family(p.model) === 'v5'
  const currentVoice = book ? undefined : v.voices.find((x) => x.id === voice)
  const embedded = currentVoice?.kind === 'embedding'
  return (
    <section className="box" id="speechParameters">
      <div className="speechPanel">
        {!book && (
          <div className="line">
            <b>参数设置</b>
            <Button className="plain" icon="library" onClick={() => go('library')}>
              音色库
            </Button>
          </div>
        )}
        {book && (
          <Choice
            label="基础模型"
            value={p.model}
            options={options(v)}
            onChange={(model) => {
              const item = v.voices.find((x) => x.id === voice)
              if (item?.kind === 'lora' && !matches(item.base, model))
                return notify('请先选择与模型匹配的音色')
              update({ model, ...(family(model) !== 'v5' ? { describe: false } : {}) })
            }}
          />
        )}
        {v5 && !embedded && (
          <div className="sourceTabs">
            <button id="useRef" aria-pressed={!p.describe} onClick={() => update({ describe: false })}>
              参考音频
            </button>
            <button id="useCaption" aria-pressed={p.describe} onClick={() => update({ describe: true })}>
              文字描述
            </button>
          </div>
        )}
        <div className="roleSelect">
          <Choice
            label="音色"
            id="sVoiceTrigger"
            value={voice}
            options={[
              ...(book ? [['', '未分配音色'] as [string, string]] : []),
              [book ? 'base' : '', '基础音色'],
              ...v.voices.map((x) => [x.id, x.name + ' · ' + voiceType(x)] as [string, string]),
            ]}
            onChange={onVoice}
          />
          {!book && <small>按音色自动保存设置</small>}
        </div>
        {embedded ? (
          <small>使用固定说话人嵌入，可单独调整表演提示。</small>
        ) : p.describe ? (
          <>
            <textarea
              id="sCaption"
              rows={3}
              maxLength={300}
              placeholder="描述音色，例如「明るい若い女性の声」"
              value={p.voiceCaption}
              onChange={(e) => update({ voiceCaption: e.target.value })}
            />
            <small>此模式仅使用文字描述，保留角色的参考文件。</small>
          </>
        ) : (
          <>
            {currentVoice?.kind === 'lora' && !p.references.length && (
              currentVoice.defaultSample != null ? (
                <Toggle
                  label={'使用自带参考音频 ' + (currentVoice.defaultSample + 1)}
                  value={p.autoReference !== false}
                  onChange={(autoReference) => update({ autoReference })}
                />
              ) : <small>未附带参考录音，将仅使用 LoRA。</small>
            )}
            <div id="refFiles">
              {p.references.map((file, i) => (
                <div key={file} className="line">
                  <span title={file}>{file.split(/[\\/]/).pop()}</span>
                  <Button
                    icon="close"
                    aria-label="移除参考文件"
                    className="plain"
                    onClick={() => update({ references: p.references.filter((_, n) => i !== n) })}
                  />
                </div>
              ))}
            </div>
            {voice && voice !== 'base' && !!p.references.length && (
              <small>
                {book
                  ? '外部参考将替代原录音，移除后恢复。LoRA 仍会生效。'
                  : currentVoice?.kind === 'lora'
                    ? '手动参考优先，LoRA 仍会生效。'
                    : '外部参考将替代原录音，移除后恢复。'}
              </small>
            )}
            <Button
              icon="plus"
              id="pickRef"
              onClick={async () => {
                const path = await choose('source')
                if (!path || (!book && editor.getState().voice !== voice) || p.references.includes(path))
                  return
                if (p.references.length >= 20) return notify('最多选择 20 段音频')
                update({ references: [...p.references, path] })
              }}
            >
              选择参考文件 <small>合计 ≤ 120 秒</small>
            </Button>
          </>
        )}
        <label className="styleField">
          表演提示 <small>可选</small>
          <textarea
            id="sStyle"
            rows={2}
            maxLength={300}
            value={p.style}
            onChange={(e) => update({ style: e.target.value })}
            placeholder="例如「少し不安そうに、ゆっくり話す」"
          />
        </label>
      </div>
      <div className="speechPanel" id="samplingPanel">
        <div className="line">
          <b>引导与采样</b>
          {!book && (
            <Button icon="refresh" className="plain" onClick={() => update(defaults(family(p.model)))}>
              恢复默认
            </Button>
          )}
        </div>
        <small id="guidanceHint">引导强度为 0～10（非百分比），支持小数，数值越大引导越强。</small>
        <div className="guidance">
          {num('cfgText', '文本引导')}
          {p.describe ? num('cfgVoice', '声音描述引导') : num('cfgSpeaker', '说话人引导')}
          {num('cfgStyle', '风格引导')}
          {v5 && num('cfgTag', '标记引导')}
        </div>
        <div className="sampling">
          {num('steps', '采样步数', 4, 100, 1)}
          {num('seed', '种子', -1, 2147483647, 1)}
        </div>
        <div className="line seedTip">
          <small>{book ? '−1 按句随机，录音后保留' : '种子设为 −1 时随机生成'}</small>
          <Button className="plain" onClick={() => update({ seed: -1 })}>
            设为随机
          </Button>
        </div>
        <details id="timing">
          <summary>时长设置 · {p.seconds ? p.seconds + ' 秒' : '自动 × ' + p.scale}</summary>
          <div className="timeFields">
            {num('seconds', '指定秒数', 0, 60)}
            {!p.seconds && num('scale', '时长倍率', 0.5, 2)}
          </div>
          <small>指定 0.5 至 60 秒，填 0 时自动估算。</small>
        </details>
      </div>
    </section>
  )
}
export type Tag = {
  category: string
  en: string
  zh: string
  scope?: boolean
  group?: string
  tier?: number
  common?: boolean
  order?: number
}
export interface Catalog {
  source?: 'irodori'
  scopes?: { tag: string; zh: string }[]
  phrases?: Tag[]
  groups?: { id: string; zh: string }[]
}
export function issue(text: string, tags: Tag[]) {
  if (text.length > 500) return '超过 500 字'
  const stack: string[] = []
  for (const [mark] of text.matchAll(/<\/?[a-z]+>/gi)) {
    if (mark.startsWith('</')) {
      if (stack.pop() !== mark.slice(2, -1)) return '请检查 ' + mark + ' 的配对顺序'
    } else {
      const k = mark.slice(1, -1)
      if (tags.length && !tags.some((t) => t.scope && t.en === k)) return '无法识别 ' + mark
      stack.push(k)
    }
  }
  if (stack.length) return '请补全语气结束标记'
  if (/<([a-z]+)>\s*<\/\1>/i.test(text)) return '请在标记中填写台词'
  return ''
}

export function useTags(v: Speech) {
  const { data } = useQuery({
    ...endpoint<Catalog>('tts/tags'),
    enabled: v.version === 'v5' || !!v.linkedModels?.v5,
  })
  return useMemo(() => {
    const groups = new Map(data?.groups?.map((g, i) => [g.id, { label: g.zh, order: i }]))
    const tags: Tag[] = [
      ...(
        data?.scopes || [
          { tag: 'soft', zh: '轻柔' },
          { tag: 'whisper', zh: '耳语' },
        ]
      ).map((t) => ({
        en: t.tag,
        zh: t.zh,
        category: 'tone',
        scope: true,
        group: '选区',
        order: -1,
        common: true,
      })),
      ...(data?.phrases || [
        { en: 'sigh', zh: '叹气', category: 'sound' },
        { en: 'short pause', zh: '短暂停顿', category: 'pause' },
      ]),
    ]
    return tags.map((t) => {
      const group = groups.get(t.group || '')
      return group ? { ...t, group: group.label, order: group.order } : t
    })
  }, [data])
}
// V4 conditions the whole utterance on a caption. Keep these cues out of spoken text.
const performanceCues = {
  tone: [
    ['轻柔', '優しく穏やかに話す', '温柔'],
    ['开心', '明るく楽しそうに話す', '开心'],
    ['不安', '少し不安そうに話す', '紧张'],
    ['生气', '怒りを込めて話す', '生气'],
    ['惊讶', '驚いたように話す', '惊讶'],
    ['悲伤', '悲しげに話す', '低落'],
  ],
  sound: [
    ['耳语', 'ささやくように話す', '呼吸'],
    ['带着笑意', '笑いを含んだ声で話す', '笑声'],
    ['叹息', 'ため息交じりに話す', '呼吸'],
    ['哽咽', '声を詰まらせながら話す', '哭泣'],
    ['颤声', '震える声で話す', '发声'],
    ['气喘', '息を切らしながら話す', '呼吸'],
  ],
  pause: [
    ['稍作停顿', '短く間を取りながら話す', '短停'],
    ['长停顿', '長めの間を取って話す', '长停'],
    ['迟疑', 'ためらいながら話す', '迟疑'],
    ['断断续续', '途切れ途切れに話す', '迟疑'],
    ['从容换气', 'ゆっくり息継ぎをしながら話す', '换气'],
    ['紧凑连读', '間を空けずに続けて話す', '连读'],
  ],
}
const categoryNames = { tone: '语气', sound: '声音', pause: '停顿' }
type Category = keyof typeof categoryNames
const categories = Object.keys(categoryNames) as Category[]
const hints = {
  tone: '[语气] 影响后文，通常持续到下一处语气。选区标签只作用于选中文字。',
  sound: '声音发生在光标处。可放在开口前、句中或句末。',
  pause: '停顿发生在光标处，时长由模型决定。精确静音请在章节中使用「间隔」。',
}
const cues = categories.flatMap((category) =>
  performanceCues[category].map(([zh, en, group]) => ({
    category,
    zh,
    en,
    group,
  })),
)
function tagKey(t: Tag) {
  return (t.scope ? 'scope' : t.category) + ':' + t.en
}
function TagChoices({
  category,
  tags,
  recent,
  apply,
  whole,
}: {
  category: Category
  tags: Tag[]
  recent: Tag[]
  apply: (tag: Tag) => void
  whole: boolean
}) {
  const [query, search] = useState('')
  const [group, chooseGroup] = useState('全部')
  const options = useMemo(
    () =>
      tags
        .filter((t) => t.category === category)
        .sort(
          (a, b) => Number(!!b.scope) - Number(!!a.scope) || Number(!!b.common) - Number(!!a.common),
        ),
    [category, tags],
  )
  const groups = useMemo(() => {
    const names = new Set(
      [...options].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((t) => t.group),
    )
    return [
      '全部',
      '最近',
      ...(options.some((t) => t.common && !t.scope) ? ['常用'] : []),
      ...Array.from(names).filter((s): s is string => !!s && s !== categoryNames[category]),
    ]
  }, [options, category])
  const q = query.trim().toLowerCase()
  const items = (group === '最近' ? recent.filter((t) => t.category === category) : options).filter(
    (t) =>
      (group === '全部' || group === '最近' || (group === '常用' && t.common) || group === t.group) &&
      [t.en, t.zh, t.group].some((s) => s?.toLowerCase().includes(q)),
  )
  return (
    <>
      <div className="tagQuery">
        <Icon name="scan" />
        <input
          id="tagSearch"
          type="search"
          value={query}
          aria-label={'搜索' + categoryNames[category]}
          placeholder={whole ? '搜索中文或日文' : '搜索中文、英文或类别'}
          onChange={(e) => search(e.target.value)}
        />
        <small>{items.length} 项</small>
      </div>
      <div className="tagGroups" role="group" aria-label={categoryNames[category] + '类别'}>
        {groups.map((name) => (
          <button key={name} aria-pressed={group === name} onClick={() => chooseGroup(name)}>
            {name}
          </button>
        ))}
      </div>
      <div id="tagItems" key={group + ':' + q} data-tag={category}>
        {items.map((t) => (
          <button key={tagKey(t)} data-en={t.en} title={t.en} onClick={() => apply(t)}>
            <b>{t.zh}</b>
            <code>{whole ? t.en : t.scope ? '<' + t.en + '>…</' + t.en + '>' : '[' + t.en + ']'}</code>
          </button>
        ))}
        {!items.length && (
          <small>{group === '最近' && !q ? '还没有使用记录' : '没有匹配项，请更换关键词或类别'}</small>
        )}
      </div>
      <small>
        {whole
          ? '作用于整句，不改变台词。' + (category === 'pause' ? '停顿位置和时长由模型决定。' : '')
          : hints[category]}
      </small>
    </>
  )
}
function PickerBar({
  tags,
  apply,
  whole = false,
  disabled = false,
  importing = false,
}: {
  tags: Tag[]
  apply: (t: Tag) => boolean
  whole?: boolean
  disabled?: boolean
  importing?: boolean
}) {
  const [picker, open] = useState('')
  const [recent, save] = useState<Tag[]>([])
  return (
    <div id={importing ? 'importTags' : 'tagBar'}>
      {categories.map((category) => (
        <Pop.Root
          key={category}
          open={picker === category}
          onOpenChange={(b) => open(b ? category : '')}
        >
          <Pop.Trigger
            data-tag={category}
            disabled={disabled}
            title={whole ? 'V4 · 添加到整句表演提示' : hints[category]}
          >
            <Icon name={category} />
            {categoryNames[category]}
          </Pop.Trigger>
          <Pop.Portal>
            <Pop.Content
              id="tagPicker"
              align="start"
              sideOffset={8}
              collisionPadding={10}
              onCloseAutoFocus={(e) => e.preventDefault()}
            >
              {whole && <b>V4 · 添加到表演提示</b>}
              <TagChoices
                tags={tags}
                category={category}
                whole={whole}
                recent={recent}
                apply={(t) => {
                  if (apply(t)) save([t, ...recent.filter((x) => tagKey(x) !== tagKey(t))].slice(0, 40))
                  open('')
                }}
              />
            </Pop.Content>
          </Pop.Portal>
        </Pop.Root>
      ))}
    </div>
  )
}
export function PerformanceBar({
  style,
  onChange,
}: {
  style: string
  onChange: (value: string) => void
}) {
  return (
    <PickerBar
      whole
      tags={cues}
      apply={({ en: cue }) => {
        if (style.includes(cue)) {
          notify('表演提示已包含这一项')
          return false
        }
        const next = [style.trimEnd(), cue].filter(Boolean).join('\n')
        if (next.length > 300) {
          notify('添加后表演提示超过 300 字，请先精简')
          return false
        }
        onChange(next)
        notify('已添加到表演提示 · ' + cue)
        return true
      }}
    />
  )
}
export function TagBar({
  tags,
  preview = false,
  text,
  insertTag,
  ...editorProps
}: {
  tags: Tag[]
  preview?: boolean
  text: string
} & (
  | { insertTag: (t: Tag) => boolean; tool?: never; setText?: never }
  | { insertTag?: never; tool: () => HTMLTextAreaElement | null; setText: (value: string) => void }
)) {
  function insert(t: Tag) {
    if (insertTag) return insertTag(t)
    const { tool, setText } = editorProps
    const el = tool!()
    if (!el) return false
    const a = el.selectionStart,
      b = t.scope ? el.selectionEnd : a
    if (t.scope && (!text.slice(a, b).trim() || text.slice(a, b).includes('\n'))) {
      notify('请先选中同一行内的台词，再添加范围语气')
      el.focus()
      return false
    }
    const prefix = t.scope ? '<' + t.en + '>' : '[' + t.en + ']',
      suffix = t.scope ? '</' + t.en + '>' : ''
    if (el.maxLength > 0 && text.length + prefix.length + suffix.length > el.maxLength) {
      notify('插入后超过字数上限')
      return false
    }
    setText!(text.slice(0, a) + prefix + text.slice(a, b) + suffix + text.slice(b))
    const pos = b + prefix.length + suffix.length
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(pos, pos)
    })
    return true
  }
  return <PickerBar tags={tags} apply={insert} disabled={preview} importing={!!insertTag} />
}
