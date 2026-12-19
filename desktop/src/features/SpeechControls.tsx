import { useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Icon, Numeric } from '../components/ui'
import { choose, endpoint, modelName } from '../services/api'
import type { Profile, Sample, Speech } from '../services/types'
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
  const v5 = v.version === 'v5'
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
            options={[v.version, v.version + '-int8'].map((k) => [
              k,
              modelName(k) + (v.paths[k] ? '' : '（未配置）'),
            ])}
            onChange={(model) => update({ model })}
          />
        )}
        {v5 && (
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
        {p.describe ? (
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
              <small>外部参考将替代原录音，移除后恢复。LoRA 仍会生效。</small>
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
          提示词 <small>可选</small>
          <textarea
            id="sStyle"
            rows={2}
            maxLength={300}
            value={p.style}
            onChange={(e) => update({ style: e.target.value })}
            placeholder="例如「落ち着いた声で話す」"
          />
        </label>
      </div>
      <div className="speechPanel" id="samplingPanel">
        <div className="line">
          <b>引导与采样</b>
          {!book && (
            <Button icon="refresh" className="plain" onClick={() => update(defaults(v.version))}>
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
type Tag = { category: string; en: string; zh: string; scope?: boolean }
interface Catalog {
  scopes?: { tag: string; zh: string }[]
  phrases?: Tag[]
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
  const { data } = useQuery({ ...endpoint<Catalog>('tts/tags'), enabled: v.version === 'v5' })
  return useMemo(() => {
    const tags: Tag[] = [
      ...(
        data?.scopes || [
          { tag: 'soft', zh: '轻柔' },
          { tag: 'whisper', zh: '耳语' },
        ]
      ).map((t) => ({ en: t.tag, zh: t.zh, category: 'tone', scope: true })),
      ...(data?.phrases || [
        { en: 'sigh', zh: '叹气', category: 'sound' },
        { en: 'short pause', zh: '短暂停顿', category: 'pause' },
      ]),
    ]
    return tags
  }, [data])
}
export function TagBar({
  tags,
  preview = false,
  text,
  tool,
  setText,
  v5,
}: {
  tags: Tag[]
  preview?: boolean
  text: string
  tool: () => HTMLTextAreaElement | null
  setText: (value: string) => void
  v5: boolean
}) {
  const [picker, open] = useState(''),
    [search, filter] = useState(''),
    [recent, save] = useState<Tag[]>([]),
    [latest, setLatest] = useState(false)
  function insert(t: Tag) {
    const el = tool()
    if (!el) return
    const a = el.selectionStart,
      b = t.scope ? el.selectionEnd : a
    const prefix = t.scope ? '<' + t.en + '>' : '[' + t.en + ']',
      suffix = t.scope ? '</' + t.en + '>' : ''
    if (el.maxLength > 0 && text.length + prefix.length + suffix.length > el.maxLength)
      return notify('插入后超过字数上限')
    setText(text.slice(0, a) + prefix + text.slice(a, b) + suffix + text.slice(b))
    const pos = b + prefix.length + (b === a ? 0 : suffix.length)
    save([t, ...recent.filter((x) => x.en !== t.en)].slice(0, 40))
    open('')
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(pos, pos)
    })
  }
  return (
    <div id="tagBar">
      {v5 ? (
        (['tone', 'sound', 'pause'] as const).map((category, i) => (
          <Pop.Root
            key={category}
            open={picker === category}
            onOpenChange={(b) => {
              open(b ? category : '')
              filter('')
              setLatest(false)
            }}
          >
            <Pop.Trigger data-tag={category} disabled={preview}>
              <Icon name={category} />
              {['语气', '声音', '停顿'][i]}
            </Pop.Trigger>
            <Pop.Portal>
              <Pop.Content
                id="tagPicker"
                align="start"
                sideOffset={8}
                collisionPadding={10}
                onCloseAutoFocus={(e) => e.preventDefault()}
              >
                <div className="line">
                  <button aria-pressed={latest} onClick={() => setLatest(true)}>
                    最近
                  </button>
                  <button aria-pressed={!latest} onClick={() => setLatest(false)}>
                    全部
                  </button>
                  <input
                    type="search"
                    id="tagSearch"
                    placeholder="搜索中文或英文"
                    value={search}
                    onChange={(e) => filter(e.target.value)}
                  />
                </div>
                <div id="tagItems" data-tag={category}>
                  {(latest ? recent : tags)
                    .filter(
                      (t) =>
                        t.category === category &&
                        (t.zh + t.en).toLowerCase().includes(search.toLowerCase()),
                    )
                    .map((t, n) => (
                      <button key={n} data-en={t.en} title={t.en} onClick={() => insert(t)}>
                        <b>{t.zh}</b>
                        <code>{t.en}</code>
                      </button>
                    ))}
                </div>
                <small>标记插入光标位置，语气可以包裹选中的台词。</small>
              </Pop.Content>
            </Pop.Portal>
          </Pop.Root>
        ))
      ) : (
        <b>日语台词</b>
      )}
    </div>
  )
}
