import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { EditorState, StateEffect, StateField, type Range } from '@codemirror/state'
import {
  EditorView,
  Decoration,
  ViewPlugin,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  placeholder,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, undo, redo } from '@codemirror/commands'
import { Button, Choice, Icon } from '../components/ui'
import { notify, report } from '../stores/workspace'
import { family } from '../services/models'
import { useQuery } from '@tanstack/react-query'
import { endpoint } from '../services/api'
import { issue, type Catalog, type Tag, TagBar } from './SpeechControls'
import {
  createLines,
  defaultGap,
  parseScript,
  pauseLine,
  rolePrefix,
  ScriptError,
  type Line,
  type Role,
} from './bookScript'
import rules from '../../../AI提示词.md?raw'
import './scriptImport.css'

const prompt = rules.replaceAll('\r', '').trim()
// Keep V5-only examples out of the plain script prompt.
const plainPrompt = prompt
  .replace(
    /^本次输出模式为.*$/m,
    '本次输出模式为通用模式，适用于 V4、V4.1 和混合配音。全篇省略行内表演标记，保留角色与精确间隔。',
  )
  .replace(
    /## 7\. [\s\S]*?(?=## 8\. )/,
    '## 7. 通用模式的表演处理\n\n逐句判断语气、声音和停顿。保留原文中的动作、拟声和标点，遇到迟疑、沉默或转场时主动按第 5 节拆句和设置间隔。纯文本不加入英文标记、表演提示或舞台说明。\n\n',
  )
  .replace(/^V5 模式下，.*\n\n/m, '')

function fullDictionary(catalog?: Catalog) {
  if (catalog?.source !== 'irodori' || !catalog.scopes?.length || !catalog.phrases?.length) return
  const { scopes, phrases } = catalog
  const names = new Map(catalog.groups?.map((g) => [g.id, g.zh]))
  const lines = [
    '# Irodori-TTS V5 表演词典',
    '本表仅供 V5 选词。请按剧本提示词和情节选用，保留英文拼写，不要朗读中文释义或输出词表。通用模式不插入这些标记。',
    '每行依次为标记、中文释义、类别、频率等级和常用标识。等级数字越小，训练中越常见。',
    '',
    '## 范围标签 · ' + scopes.length + ' 项',
    '用实际台词替换省略号，只影响包裹的文字。',
    ...scopes.map((t) => '<' + t.tag + '>…</' + t.tag + '>\t' + t.zh),
  ]
  const titles: Record<string, string> = {
    tone: '语气 · 影响后文',
    sound: '声音 · 在插入处发声',
    pause: '停顿 · 在插入处停顿，时长由模型决定',
  }
  for (const category of new Set([...Object.keys(titles), ...phrases.map((t) => t.category)])) {
    const entries = phrases.filter((t) => t.category === category)
    if (!entries.length) continue
    lines.push('', '## ' + (titles[category] ?? category) + ' · ' + entries.length + ' 项')
    for (const t of entries) {
      const group = t.group || ''
      lines.push(
        ['[' + t.en + ']', t.zh, names.get(group) || group, t.tier ?? '', t.common ? '常用' : '']
          .join('\t')
          .trimEnd(),
      )
    }
  }
  return { text: lines.join('\n'), count: scopes.length + phrases.length }
}

const example = [
  '@pause 0.4',
  '[旁白] 雨が降り始めた。',
  '[葵] 聞こえた？',
  '[pause 1.2]',
  '[蓮 pause=0.6] うん。遠くで鐘が鳴ってる。',
  '[旁白] 二人は窓の外を見つめた。',
].join('\n')

const errorLine = StateEffect.define<number>()
const diagnostics = StateField.define({
  create: () => Decoration.none,
  update(last, tr) {
    const row = tr.effects.find((e) => e.is(errorLine))?.value
    if (row === undefined) return tr.docChanged ? Decoration.none : last
    if (!row || row > tr.state.doc.lines) return Decoration.none
    return Decoration.set([Decoration.line({ class: 'badLine' }).range(tr.state.doc.line(row).from)])
  },
  provide: (f) => EditorView.decorations.from(f),
})

function highlight(view: EditorView, phrases: Map<string, string>) {
  const doc = view.state.doc
  const ranges: Range<Decoration>[] = []
  function mark(cls: string, from: number, text: string) {
    if (text) ranges.push(Decoration.mark({ class: cls }).range(from, from + text.length))
  }
  let last = 0
  for (const { from, to } of view.visibleRanges) {
    const end = doc.lineAt(to).number
    for (let i = Math.max(last + 1, doc.lineAt(from).number); i <= end; i++) {
      last = i
      const line = doc.line(i)
      const s = line.text.trim()
      const start = line.from + line.text.length - line.text.trimStart().length
      if (pauseLine.test(s) || defaultGap.test(s)) {
        mark('gapToken', start, s)
        continue
      }
      const head = s.match(rolePrefix)
      let offset = 0
      if (head && !phrases.has(head[1])) {
        const name = head[1] || head[2]
        const flags = name.search(/\s/)
        mark('castToken', start + 1, flags < 0 ? name : name.slice(0, flags))
        if (flags >= 0) mark('flagToken', start + 1 + flags, name.slice(flags))
        offset = name.length + 2
      }
      for (const m of s.slice(offset).matchAll(/<\/?[\w-]+>|\[[^\]]+\]/g)) {
        mark(
          m[0][0] === '<' || phrases.get(m[0].slice(1, -1)) === 'tone'
            ? 'toneToken'
            : /pause|hesitation/.test(m[0])
              ? 'gapToken'
              : 'soundToken',
          start + offset + m.index,
          m[0],
        )
      }
    }
  }
  return Decoration.set(ranges)
}

function roleChange(view: EditorView, name: string, phrases: Set<string>) {
  const { doc, selection } = view.state
  const { from, to } = selection.main
  const changes = []
  for (let i = doc.lineAt(from).number; i <= doc.lineAt(Math.max(from, to - 1)).number; i++) {
    const row = doc.line(i)
    const s = row.text.trimStart()
    if (defaultGap.test(s) || pauseLine.test(s) || (!s && from !== to)) continue
    const start = row.to - s.length
    const m = s.match(rolePrefix)
    if (m && !phrases.has(m[1])) {
      const flags = (m[1] || m[2]).trim().split(/\s+/).slice(1)
      changes.push({
        from: start,
        to: row.to - m[3].length,
        insert: '[' + [name, ...flags].join(' ') + '] ',
      })
    } else changes.push({ from: start, insert: '[' + name + '] ' })
  }
  if (!changes.length) return notify('请在台词行设置角色')
  const spec = view.state.changes(changes)
  view.dispatch({
    changes: spec,
    selection: from === to ? { anchor: spec.mapPos(from, 1) } : undefined,
    scrollIntoView: true,
  })
  view.focus()
}

function insertTag(view: EditorView, tag: Tag, phrases: Set<string>) {
  const { doc, selection } = view.state
  function reject(reason: string) {
    notify(reason)
    view.focus()
    return false
  }
  const row = doc.lineAt(selection.main.from)
  if (row.number !== doc.lineAt(selection.main.to).number) return reject('请在同一句台词中插入标记')
  const s = row.text.trimStart()
  if (defaultGap.test(s) || pauseLine.test(s)) return reject('请在台词行插入标记')
  const head = s.match(rolePrefix)
  const body = head && !phrases.has(head[1]) ? row.to - head[3].length : row.from
  const from = Math.max(body, selection.main.from)
  const to = Math.max(from, selection.main.to)
  if (tag.scope && !doc.sliceString(from, to).trim())
    return reject('请先选中要控制的台词，再添加范围语气')
  const a = tag.scope ? '<' + tag.en + '>' : '[' + tag.en + ']'
  const b = tag.scope ? '</' + tag.en + '>' : ''
  view.dispatch({
    changes: {
      from,
      to: tag.scope ? to : from,
      insert: a + (tag.scope ? doc.sliceString(from, to) : '') + b,
    },
    selection: { anchor: tag.scope && from !== to ? to + a.length + b.length : from + a.length },
    scrollIntoView: true,
  })
  view.focus()
  return true
}

function insertGap(view: EditorView) {
  const { doc, selection } = view.state
  const row = doc.lineAt(selection.main.head)
  const value = '[pause 0.8]'
  const at = row.text.trim() ? row.to : row.from
  const prefix = at === row.from ? '' : '\n'
  const anchor = at + prefix.length + 7
  view.dispatch({
    changes: { from: at, insert: prefix + value },
    selection: { anchor, head: anchor + 3 },
    scrollIntoView: true,
  })
  view.focus()
}

type Props = {
  draft: RefObject<string>
  roles: Record<string, Role>
  existing: number
  tags: Tag[]
  model: string
  onAppend: (lines: Line[], lead?: number) => void
}

export default function ScriptImport({ draft, roles, existing, tags, model, onAppend }: Props) {
  const file = useRef<HTMLInputElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [text, setText] = useState(draft.current)
  const [cursor, setCursor] = useState(1)
  const phrases = useMemo(() => new Set(tags.filter((t) => !t.scope).map((t) => t.en)), [tags])
  const names = Object.keys(roles)
  const version = (name: string) => family(roles[name]?.model || model)
  const { parsed, error } = useMemo(() => {
    if (!text.trim()) return {}
    try {
      const parsed = parseScript(text, phrases, Object.keys(roles), existing, (body, name) =>
        version(name) === 'v5' ? issue(body, tags) : '',
      )
      return { parsed }
    } catch (e) {
      if (e instanceof ScriptError) return { error: e }
      throw e
    }
  }, [text, phrases, roles, existing, tags, model])
  const known = [...new Set(['旁白', ...names, ...(parsed?.speakers || [])])]
  const categories = useMemo(
    () => new Map(tags.filter((t) => !t.scope).map((t) => [t.en, t.category])),
    [tags],
  )
  const catalog = useRef(categories)
  catalog.current = categories
  useLayoutEffect(() => {
    const colors = ViewPlugin.define(
      (view) => ({
        decorations: highlight(view, catalog.current),
        update(update) {
          if (
            update.docChanged ||
            update.viewportChanged ||
            update.transactions.some((t) => t.effects.some((e) => e.is(errorLine)))
          )
            this.decorations = highlight(update.view, catalog.current)
        },
      }),
      { decorations: (p) => p.decorations },
    )
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: draft.current,
        extensions: [
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          EditorView.lineWrapping,
          history(),
          keymap.of([...historyKeymap, ...defaultKeymap]),
          colors,
          diagnostics,
          EditorView.contentAttributes.of({ 'aria-label': '剧本原文', spellcheck: 'false' }),
          placeholder('粘贴剧本或直接输入台词…'),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) {
              draft.current = u.state.doc.toString()
              setText(draft.current)
            }
            if (u.docChanged || u.selectionSet)
              setCursor(u.state.doc.lineAt(u.state.selection.main.head).number)
          }),
        ],
      }),
    })
    editor.current = v
    return () => {
      editor.current = null
      v.destroy()
    }
  }, [draft])
  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: errorLine.of(error?.row ?? 0) })
  }, [text, error, phrases])
  function replace(content: string) {
    const v = editor.current
    if (!v) return
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: content },
      selection: { anchor: 0 },
      scrollIntoView: true,
    })
    v.focus()
  }
  function locate() {
    const v = editor.current!
    if (!error) return
    const row = v.state.doc.line(error.row)
    v.dispatch({
      selection: { anchor: row.from },
      effects: EditorView.scrollIntoView(row.from, { y: 'center' }),
    })
    v.focus()
  }
  const [annotate, setAnnotate] = useState(
    () => family(model) === 'v5' && names.every((n) => version(n) === 'v5'),
  )
  const instructions = annotate ? prompt : plainPrompt
  const [showPrompt, setShowPrompt] = useState(false)
  const [feedback, setFeedback] = useState('')
  const tagQuery = useQuery({ ...endpoint<Catalog>('tts/tags'), enabled: showPrompt })
  const dictionary = useMemo(
    () => (showPrompt ? fullDictionary(tagQuery.data) : undefined),
    [showPrompt, tagQuery.data],
  )
  async function copy(value: string, description: string) {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback('已复制' + description + '，请先粘贴再复制另一项。')
    } catch {
      setFeedback('复制失败，请检查剪贴板权限后重试。')
    }
  }
  return (
    <div className="bookImport">
      <div className="sourceEditor">
        <div className="sourceTools">
          <Choice
            label="插入角色"
            value=""
            options={[['', '插入角色'], ...known.map((name) => [name, name] as [string, string])]}
            onChange={(name) => {
              if (name) roleChange(editor.current!, name, phrases)
            }}
          />
          {(family(model) === 'v5' || names.some((n) => version(n) === 'v5')) && (
            <TagBar
              text={text}
              tags={tags}
              insertTag={(tag) => insertTag(editor.current!, tag, phrases)}
            />
          )}
          <Button
            icon="plus"
            className="plain"
            title="在当前行后插入精确静音，输入秒数"
            onClick={() => insertGap(editor.current!)}
          >
            间隔
          </Button>
          <Button
            className="plain ruleLink"
            icon="guide"
            onClick={() => {
              setFeedback('')
              setShowPrompt(true)
              dialog.current?.showModal()
            }}
          >
            AI 提示词
          </Button>
        </div>
        <div ref={host} className="sourceCode" />
        <div className="sourceInfo">
          <span>第 {cursor} 行</span>
          {error ? (
            <button className="plain sourceError" onClick={locate} title="定位错误行">
              {error.message}
            </button>
          ) : parsed ? (
            <>
              <span>
                {parsed.lines.length} 句 · {parsed.speakers.size} 个角色
              </span>
              <span className="sourceOK">
                <Icon name="check" />
                格式通过
              </span>
            </>
          ) : (
            <span>每行一句，未标角色时使用旁白</span>
          )}
          <Button
            className="plain"
            onClick={() => {
              undo(editor.current!)
              editor.current!.focus()
            }}
            title="撤销 (Ctrl+Z)"
          >
            撤销
          </Button>
          <Button
            className="plain"
            onClick={() => {
              redo(editor.current!)
              editor.current!.focus()
            }}
            title="重做 (Ctrl+Y)"
          >
            重做
          </Button>
        </div>
      </div>
      <div className="actions sourceActions">
        <input
          hidden
          ref={file}
          type="file"
          accept=".txt,text/plain"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            try {
              if (f.size > 5000000) throw Error('请分章导入小于 5 MB 的剧本')
              replace(new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer()))
            } catch (e) {
              report(e instanceof TypeError ? '请选择 UTF-8 文本' : e)
            }
          }}
        />
        <Button icon="folder" onClick={() => file.current?.click()}>
          选择 TXT
        </Button>
        <Button className="plain" onClick={() => replace(example)}>
          填入示例
        </Button>
        <Button
          className="primary"
          disabled={!text.trim()}
          onClick={() => {
            if (!parsed) return locate()
            onAppend(createLines(parsed), parsed.lead)
            draft.current = ''
          }}
        >
          追加到本章
        </Button>
      </div>
      <dialog
        ref={dialog}
        onClose={() => setShowPrompt(false)}
        className="decision ruleBook"
        aria-label="AI 提示词"
      >
        <header>
          <h2>AI 提示词</h2>
          <div className="promptModes" role="group" aria-label="剧本模式">
            <button
              aria-pressed={annotate}
              onClick={() => {
                setFeedback('')
                setAnnotate(true)
              }}
            >
              V5 自动标注
            </button>
            <button
              aria-pressed={!annotate}
              onClick={() => {
                setFeedback('')
                setAnnotate(false)
              }}
            >
              通用 · V4 / 混合
            </button>
          </div>
          <Button
            className="plain"
            icon="close"
            aria-label="关闭提示词"
            onClick={() => dialog.current?.close()}
          />
        </header>
        <div key={String(annotate)} className="ruleText" tabIndex={0}>
          {instructions
            .split('\n\n')
            .map((chunk, i) =>
              chunk.startsWith('### ') ? (
                <strong key={i}>{chunk.slice(4)}</strong>
              ) : chunk.startsWith('## ') ? (
                <h3 key={i}>{chunk.slice(3)}</h3>
              ) : chunk.startsWith('# ') ? null : (
                <div key={i}>{chunk}</div>
              ),
            )}
        </div>
        <div className="actions">
          <small role="status">
            {feedback ||
              (tagQuery.isPending
                ? '正在读取词典…'
                : dictionary
                  ? 'V5 完整词典 · ' + dictionary.count + ' 项'
                  : '请先配置 Irodori V5 运行目录以读取完整词典。')}
          </small>
          <Button
            icon="copy"
            disabled={!dictionary}
            onClick={() => dictionary && copy(dictionary.text, '词典（' + dictionary.count + ' 项）')}
          >
            复制词典
          </Button>
          <Button icon="copy" className="primary" onClick={() => copy(instructions, '提示词')}>
            复制提示词
          </Button>
        </div>
      </dialog>
    </div>
  )
}
