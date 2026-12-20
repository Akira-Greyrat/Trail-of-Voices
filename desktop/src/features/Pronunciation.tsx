import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Button, Toggle } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { api, client, queue, refreshQueue } from '../services/api'
import './pronunciation.css'

type Rule = { word: string; kana: string; enabled: boolean }
type Rules = { revision: number; shared: Rule[]; local: Rule[] }
type Change = {
  chapter: string
  name: string
  number: number
  line: string
  before: string
  after: string
  pinned: boolean
}
type Preview = { spoken: string; changed: Change[] }
type Props = {
  book?: string
  chapter?: string
  source: string
  options: { voice?: string; describe?: boolean; model?: string }
  select?: (ids: string[]) => void
  draft?: boolean
}

export function Pronunciation(props: Props) {
  const [open, set] = useState(false)
  return (
    <>
      <Button className="plain" icon="guide" onClick={() => set(true)}>
        发音词典
      </Button>
      {open && createPortal(<Dictionary {...props} close={() => set(false)} />, document.body)}
    </>
  )
}

function Dictionary({
  book = '',
  chapter,
  source,
  options,
  select,
  draft,
  close,
}: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [scope, setScope] = useState<'shared' | 'local'>(book ? 'local' : 'shared')
  const [data, set] = useState<Rules>()
  const [dirty, mark] = useState(false)
  const [discard, confirm] = useState(false)
  const [search, filter] = useState('')
  const [text, type] = useState(source.trim().split('\n')[0].slice(0, 500))
  const [error, fail] = useState('')
  const [notice, tell] = useState('')
  const [busy, lock] = useState(false)
  const [ids, setIds] = useState<string[]>([])
  const [limit, more] = useState(40)
  const [changes, show] = useState(false)
  const [check, setCheck] = useState(false)
  const { data: tasks } = useQuery({ ...queue, enabled: ids.length > 0 })
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    api<Rules>('pronunciation?book=' + book)
      .then(set)
      .catch((e) => fail(e.message))
  }, [book])
  const [preview, update] = useState<Preview>()
  const [problem, warn] = useState('')
  useEffect(() => {
    if (!data) return
    const controller = new AbortController()
    const id = setTimeout(
      () =>
        api<Preview>('pronunciation/preview', { ...data, book, text }, controller.signal)
          .then((x) => {
            if (!controller.signal.aborted) update(x)
          })
          .catch((e) => {
            if (!controller.signal.aborted) warn(e.message)
          }),
      250,
    )
    return () => {
      clearTimeout(id)
      controller.abort()
    }
  }, [data, book, text])
  function reset() {
    update(undefined)
    warn('')
    fail('')
    tell('')
    setIds([])
    confirm(false)
  }
  function change(rows: Rule[]) {
    if (!data) return
    reset()
    mark(true)
    set({ ...data, [scope]: rows })
  }
  const rows = data?.[scope] || []
  const list = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => (r.word + ' ' + r.kana).includes(search.trim()))
  const other = new Set(
    data?.[scope === 'local' ? 'shared' : 'local'].filter((x) => x.enabled).map((x) => x.word),
  )
  const affected =
    preview?.changed.filter((x) => x.chapter === chapter && !x.pinned).map((x) => x.line) || []
  function edit(i: number, patch: Partial<Rule>) {
    const next = [...rows]
    next[i] = { ...next[i], ...patch }
    change(next)
  }
  function leave() {
    if (busy) return
    if (dirty) confirm(true)
    else close()
  }
  async function run(fn: () => Promise<void>) {
    lock(true)
    fail('')
    tell('')
    try {
      await fn()
    } catch (e) {
      fail(String(e instanceof Error ? e.message : e))
    } finally {
      lock(false)
    }
  }
  async function receive(file: File) {
    if (file.size > 5_000_000) throw Error('词表超过 5 MB')
    const incoming = (await file.text())
      .replace(/^\uFEFF/, '')
      .split(/\r?\n/)
      .filter((s) => s.trim())
    if (incoming[0] === '原词\t读音\t启用') incoming.shift()
    if (!incoming.length) throw Error('文件中没有词条')
    const known = new Set(rows.map((x) => x.word.trim()))
    const items = incoming.map((s, i) => {
      const [word, kana, on = '1', ...extra] = s.split('\t').map((a) => a.trim())
      if (!word || !kana || extra.length || !['0', '1'].includes(on))
        throw Error('第 ' + (i + 1) + ' 条格式错误，请用制表符分隔原词、读音和可选的 1 或 0')
      if (known.has(word)) throw Error('原词重复「' + word + '」，本次未导入')
      known.add(word)
      return { word, kana, enabled: on === '1' }
    })
    const next = [...items, ...rows]
    await api('pronunciation/preview', { ...data, book, text, [scope]: next })
    filter('')
    change(next)
    tell('已加入 ' + items.length + ' 条，保存后生效')
  }
  async function save() {
    await api('pronunciation/save', { ...data, book })
    await client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('books/') })
    if (check && affected.length && !draft) select?.(affected)
    close()
  }
  async function compare() {
    const result = await api<{ ids: string[] }>('pronunciation/audition', {
      ...data,
      book,
      text,
      options: {
        ...options,
        voice: options.describe || options.voice === 'base' ? '' : options.voice,
        ...(options.describe ? { references: [], cfgSpeaker: 5 } : { voiceCaption: '', cfgVoice: 3 }),
      },
    })
    setIds(result.ids)
    await refreshQueue()
  }
  const file = useRef<HTMLInputElement>(null)
  return (
    <dialog
      ref={dialog}
      className="decision lexicon"
      aria-label="日语发音词典"
      onCancel={(e) => {
        e.preventDefault()
        leave()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <h2>日语发音词典</h2>
        <Button icon="close" className="plain" aria-label="关闭词典" onClick={leave} />
      </header>
      <p>仅改变朗读，书稿和字幕保留原文。按字面从左到右匹配，本书优先，同范围优先长词。跳过控制标记。</p>
      {data && (
        <fieldset disabled={busy}>
          <div className="lexTools">
            {book && (
              <div className="lexTabs">
                {(['local', 'shared'] as const).map((k) => (
                  <Button
                    key={k}
                    aria-pressed={scope === k}
                    onClick={() => {
                      filter('')
                      setScope(k)
                      more(40)
                    }}
                  >
                    {k === 'local' ? '本书' : '全局'} · {data[k].length}
                  </Button>
                ))}
              </div>
            )}
            {!book && <b>全局 · {rows.length}</b>}
            <input
              type="search"
              placeholder="搜索原词或读音"
              value={search}
              onChange={(e) => {
                filter(e.target.value)
                more(40)
              }}
            />
            <input
              hidden
              ref={file}
              type="file"
              accept=".tsv,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void run(() => receive(f))
              }}
            />
            <Button
              icon="file"
              title="UTF-8，原词、假名、启用状态（1 或 0）用制表符分隔"
              onClick={() => file.current?.click()}
            >
              导入 TSV
            </Button>
            <Button
              icon="download"
              disabled={!rows.length}
              onClick={() =>
                run(async () => {
                  await api('pronunciation/export', { ...data, book, localOnly: scope === 'local' })
                  tell('已导出当前范围的词条')
                })
              }
            >
              导出
            </Button>
            <Button
              icon="plus"
              onClick={() => {
                filter('')
                change([{ word: '', kana: '', enabled: true }, ...rows])
                requestAnimationFrame(() =>
                  dialog.current?.querySelector<HTMLInputElement>('.lexList input')?.focus(),
                )
              }}
            >
              添加词条
            </Button>
          </div>
          <div className="lexList">
            {!list.length && (
              <div className="lexEmpty">
                {search
                  ? '没有匹配的词条'
                  : '添加人名、地名或特殊读法，例如「小鳥遊」读作「たかなし」。'}
              </div>
            )}
            {list.slice(0, limit).map(({ r, i }) => (
              <div key={i} className="lexRow">
                <input
                  placeholder="原词"
                  aria-label="原词"
                  maxLength={64}
                  value={r.word}
                  onChange={(e) => edit(i, { word: e.target.value })}
                />
                <span>→</span>
                <input
                  placeholder="假名读音"
                  aria-label="假名读音"
                  maxLength={128}
                  value={r.kana}
                  onChange={(e) => edit(i, { kana: e.target.value })}
                />
                <small>{other.has(r.word) && r.enabled ? '本书优先' : ''}</small>
                <Toggle label="启用" value={r.enabled} onChange={(enabled) => edit(i, { enabled })} />
                <Button
                  className="plain"
                  icon="trash"
                  aria-label="移除词条"
                  onClick={() => change(rows.filter((_, j) => i !== j))}
                />
              </div>
            ))}
            {list.length > limit && <Button onClick={() => more(limit + 40)}>更多词条</Button>}
          </div>
          <div className="lexSample">
            <b>试读</b>
            <input
              aria-label="试读文本"
              placeholder="输入一句日语，预览替换效果"
              maxLength={500}
              value={text}
              onChange={(e) => {
                reset()
                type(e.target.value)
              }}
            />
            <Button
              icon="play"
              disabled={!preview || preview.spoken === text || preview.spoken.length > 500}
              onClick={() => run(compare)}
            >
              对比试读
            </Button>
          </div>
          <p>
            {preview && text && preview.spoken !== text ? (
              <strong>{preview.spoken}</strong>
            ) : text ? (
              '当前文本未匹配到其他读音'
            ) : (
              '对比试读会以相同种子生成两条录音，保存在生成历史中。'
            )}
          </p>
          {ids.map((id, i) => {
            const item = tasks?.recent?.find((t) => t.id === id)
            return (
              <div key={id} className="lexResult">
                <b>{i ? '词典' : '原文'}</b>
                {item?.outputId ? (
                  <AudioPlayer path={'tts/audio/outputs/' + item.outputId} />
                ) : (
                  item?.msg || '等待合成…'
                )}
              </div>
            )
          })}
          {book && preview && (
            <div>
              <Button className="plain" onClick={() => show(!changes)}>
                {changes ? '收起' : '查看'}本书读音变化 · {preview.changed.length} 句
              </Button>
              {draft && <small>按已保存的书稿检查</small>}
              {changes && (
                <div className="lexDiff">
                  {preview.changed.map((x) => (
                    <p key={x.line}>
                      <b>
                        {x.name} · 第 {x.number} 句 {x.pinned ? '· 保留已选录音' : ''}
                      </b>
                      <br />
                      {x.before} → {x.after}
                      {x.after.length > 500 ? '（超出 500 字）' : ''}
                    </p>
                  ))}
                </div>
              )}
              {affected.length > 0 && !draft && (
                <Toggle
                  value={check}
                  onChange={setCheck}
                  label={'保存后选中本章受影响的 ' + affected.length + ' 句'}
                />
              )}
            </div>
          )}
        </fieldset>
      )}
      <div role="status">
        {error || problem ? (
          <span role="alert">{error || problem}</span>
        ) : (
          notice ||
          (scope === 'shared' ? '全局词条适用于生成页和所有书籍。' : '本书词条仅用于当前书籍。')
        )}
      </div>
      <footer>
        {discard ? (
          <>
            <b>放弃未保存的词典修改？</b>
            <Button onClick={() => confirm(false)}>继续编辑</Button>
            <Button onClick={close}>放弃修改</Button>
          </>
        ) : (
          <>
            <small>
              {dirty ? '保存后按新读音匹配录音，旧版本仍可试听。' : '已提交的任务沿用原读音。'}
            </small>
            <Button disabled={busy} onClick={leave}>
              关闭
            </Button>
            <Button className="primary" disabled={busy || !dirty || !preview} onClick={() => run(save)}>
              保存词典
            </Button>
          </>
        )}
      </footer>
    </dialog>
  )
}
