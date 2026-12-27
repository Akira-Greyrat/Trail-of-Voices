import { memo, useMemo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Button, Icon, Toggle } from '../components/ui'
import { ContextMenu, type Point as MenuPoint } from '../components/ContextMenu'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { api, endpoint, choose as pickFile, token } from '../services/api'
import { go } from '../stores/workspace'
import { openConversion, type Catalog } from './Books'
import { ask } from '../components/Decision'
import { EbookImage, EbookImport } from './EbookImport'
import { ShelfEditor, Bookmark, Locations, type Location } from './ShelfTools'
import './ebooks.css'
import './reader.css'
import { ReaderVoiceSettings, Pronounce } from './ReaderSpeech'
import type { Point } from './readingLayout'
import { Definitions, useLookup } from './ReadingDictionary'
import { ShortcutButton, useReaderShortcut } from './ReaderShortcuts'
import { useReadingProgress } from './useReadingProgress'

import { ReadingControls, readingStyle, type Preferences, type Limits } from './ReadingControls'
type Progress = { chapter: string; index: number; seconds?: number }
export type ShelfBook = Catalog[number] & {
  toc?: string[]
  progress?: Progress
  format?: 'txt' | 'epub' | 'audio'
  duration?: number
  codec?: string
  captions?: boolean
  author?: string
  cover?: string
  added: number
  lastRead: number
  tags: string[]
  favorite: boolean
  finished: boolean
  description?: string
}
function progress(item: ShelfBook) {
  if (!item.progress) return 0
  if (item.duration)
    return Math.min(100, Math.floor((100 * (item.progress.seconds || 0)) / item.duration))
  let total = 0,
    before = 0,
    found = false
  for (const chapter of item.chapters) {
    if (chapter.id === item.progress.chapter) found = true
    if (!found) before += chapter.count
    total += chapter.count
  }
  if (!total || !found) return 0
  return Math.min(100, Math.floor(((before + item.progress.index + 1) * 100) / total))
}
function ShelfProgress({ item }: { item: ShelfBook }) {
  if (!item.progress) return null
  const value = progress(item)
  return (
    <div
      className="shelfProgress"
      title={
        item.duration
          ? '按播放时间估算的进度'
          : '按' + (item.format ? '段落' : '台词') + '估算的阅读进度'
      }
    >
      <progress aria-label="阅读进度" max={100} value={value} />
      <small>{value}%</small>
    </div>
  )
}
export type Page = {
  ebook?: boolean
  captions?: boolean
  book: string
  chapter: string
  mark?: Point & { signature?: string }
  title: string
  name: string
  lines: {
    id: string
    text: string
    voiced: boolean
    ordinal?: number
    image?: string
    parts?: [string, string, string?][]
  }[]
  autoplay?: boolean
  entry?: 'start' | 'end'
  sentenceCount?: number
  cueLines: number[]
  missing: number
  path: string
  cues: [number, number][]
  prefs: Preferences
  defaults: Preferences
  limits: Limits
  position: number
  warning?: string
}
const catalog = endpoint<ShelfBook[]>('books')

export function Reader() {
  const audio = useQuery({ ...catalog, staleTime: 0 })
  const ebooks = useQuery({ ...endpoint<ShelfBook[]>('ebooks'), staleTime: 0 })
  const data = [...(ebooks.data ?? []), ...(audio.data ?? [])]
  const error = ebooks.error ?? audio.error
  const picker = useRef<HTMLInputElement>(null)
  const [files, importFiles] = useState<File[]>([])
  const [edit, editor] = useState<ShelfBook>()
  const [sort, order] = useState(() => localStorage.getItem('shelf.order') || 'recent')
  const [mode, modeTo] = useState(() => localStorage.getItem('shelf.mode') || 'cards')
  const [group, groupBy] = useState('')
  const [status, statusBy] = useState('')
  const tags = [...new Set(data.flatMap((x) => x.tags || []))]
  const [filter, filterBy] = useState('')
  const [context, menu] = useState<MenuPoint & { item: ShelfBook; chapter?: string }>()
  const [drag, dragging] = useState(false)
  const [key, choose] = useState('')
  const [page, set] = useState<Page>()
  const [until, timer] = useState(0)
  const [loading, wait] = useState('')
  const [query, search] = useState('')
  const [problem, fail] = useState('')
  const book = data?.find((b) => b.id === key)
  const resume = book?.chapters.find((c) => c.id === book.progress?.chapter && c.count)
  const [showAll, setShowAll] = useState(false)
  const toc = book?.toc?.length && book.toc.length < book.chapters.length ? new Set(book.toc) : null
  const term = query.trim().toLowerCase()
  const ordinals = new Map(book?.chapters.map((c, i) => [c.id, i + 1]))
  const rows = book
    ? book.chapters.filter((x) => (showAll || !toc || toc.has(x.id)) && x.title.toLowerCase().includes(term))
    : data
        .filter(
          (x) =>
            (!filter || (x.format || 'audio') === filter) &&
            (!group || x.tags?.includes(group)) &&
            (!status ||
              (status === 'favorite'
                ? x.favorite
                : status === 'finished'
                  ? x.finished
                  : status === 'new'
                    ? !x.progress && !x.finished
                    : x.progress && !x.finished)) &&
            [x.title, x.author, ...(x.tags || [])].join(' ').toLowerCase().includes(term),
        )
        .sort((a, b) =>
          sort === 'title'
            ? a.title.localeCompare(b.title, 'zh-CN', { numeric: true })
            : sort === 'progress'
              ? progress(b) - progress(a)
              : sort === 'added'
                ? b.added - a.added
                : b.lastRead - a.lastRead || b.added - a.added,
        )
  async function addRecording() {
    fail('')
    try {
      const path = await pickFile('listen')
      if (!path) return
      wait('recording')
      const { id } = await api<{ id: string }>('shelf/recording', { path })
      await ebooks.refetch()
      select(id)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait('')
    }
  }
  function accept(input: FileList) {
    const chosen = Array.from(input).filter((f) => /\.(epub|txt)$/i.test(f.name))
    fail(chosen.length === input.length ? '' : '只支持 EPUB 和 TXT 文件')
    if (chosen.length) importFiles(chosen)
  }
  async function manage(action: string) {
    if (!context) return
    const { item, chapter } = context
    menu(undefined)
    if (
      action === 'remove' &&
      !(await ask('将从书架移除《' + item.title + '》及其阅读进度。保留原文件和已转换的有声书。', {
        title: '移除电子书？',
        accept: '移除',
      }))
    )
      return
    if (
      action === 'convert' &&
      !(await ask(
        '将' +
          (chapter ? '本章' : '全书') +
          '正文按句拆分为旁白，创建独立的有声书项目。封面和插图独立保存，不参与朗读。',
        { title: '转为有声书？', accept: '创建项目' },
      ))
    )
      return
    fail('')
    wait('manage')
    try {
      const result = await api<{ book: string; chapter: string }>(
        (item.format ? 'ebooks/' : 'books/') + item.id + '/' + action,
        {
          chapter,
        },
      )
      if (action === 'convert') await openConversion(result)
      if (action === 'remove') await ebooks.refetch()
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      wait('')
    }
  }
  function actions(e: React.MouseEvent, item: ShelfBook, chapter?: string) {
    if (loading || ((!item.format || item.format === 'audio') && chapter)) return
    e.preventDefault()
    menu({ item, chapter, x: e.clientX, y: e.clientY })
  }
  function select(id: string) {
    choose(id)
    setShowAll(false)
    search('')
    fail('')
  }
  async function enter(
    id: string,
    bookId = key,
    target?: Location,
    autoplay = false,
    entry?: Page['entry'],
  ) {
    wait(id)
    fail('')
    try {
      const route = data.find((x) => x.id === bookId)?.format
        ? 'ebooks/' + bookId + '/chapter/'
        : 'reader/' + bookId + '/'
      const next = await api<Page>(route + id, {})
      if (target) {
        const index = next.lines.findIndex((x) => x.id === target.line)
        if (index < 0) throw Error('原文位置已变更，请重新选择')
        next.mark = { index, offset: target.offset, align: 0.2 }
        next.position = 0
      }
      if (entry || (autoplay && next.path)) {
        next.entry = entry
        next.autoplay = autoplay && !!next.path
        next.mark = undefined
        next.position = 0
      }
      if (key !== bookId) select(bookId)
      set(next)
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      wait('')
    }
  }
  return (
    <section
      className={'readingHub' + (drag ? ' dropping' : '')}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          dragging(true)
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
          dragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        dragging(false)
        if (!page) accept(e.dataTransfer.files)
      }}
    >
      {files.length > 0 && (
        <EbookImport
          files={files}
          close={() => importFiles([])}
          done={async () => {
            select('')
            filterBy('')
            groupBy('')
            statusBy('')
            await ebooks.refetch()
          }}
        />
      )}
      {edit && <ShelfEditor book={edit} close={() => editor(undefined)} />}
      {context && (
        <ContextMenu point={context} close={() => menu(undefined)}>
          {!context.chapter && (
            <Button
              icon="settings"
              onClick={() => {
                editor(context.item)
                menu(undefined)
              }}
            >
              编辑书籍信息
            </Button>
          )}
          {context.item.format && context.item.format !== 'audio' && (
            <Button icon="book" onClick={() => manage('convert')}>
              {context.chapter ? '本章转为有声书' : '全书转为有声书'}
            </Button>
          )}
          {!context.chapter && (
            <>
              <Button icon="folder" onClick={() => manage(context.item.format ? 'open' : 'folder')}>
                打开书籍目录
              </Button>
              {context.item.format && (
                <Button icon="trash" className="destructive" onClick={() => manage('remove')}>
                  从书架移除
                </Button>
              )}
            </>
          )}
        </ContextMenu>
      )}
      <header>
        <div>
          {book && (
            <Button className="plain" disabled={!!loading} onClick={() => select('')}>
              ‹ 返回书架
            </Button>
          )}
          <h1>{book?.title || '阅读'}</h1>
        </div>
        <div className="shelfTools">
          <input
            type="search"
            aria-label={book ? '搜索章节' : '搜索书籍'}
            placeholder={book ? '搜索章节' : '搜索书籍'}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            accept=".epub,.txt"
            onChange={(e) => {
              if (e.target.files?.length) accept(e.target.files)
              e.target.value = ''
            }}
          />
          {!book && (
            <Button
              disabled={!!loading}
              icon="sound"
              title="导入 WAV 或 MP3，自动读取同目录下同名的 SRT 字幕"
              onClick={addRecording}
            >
              {loading === 'recording' ? '正在导入…' : '导入音频'}
            </Button>
          )}
          {!book ? (
            <Button icon="plus" className="primary" onClick={() => picker.current?.click()}>
              导入书籍
            </Button>
          ) : (
            <button type="button" onClick={(e) => actions(e, book)}>
              <Icon name="book" />
              管理书籍
            </button>
          )}
        </div>
      </header>
      {!book && (
        <div className="shelfFilters">
          {[
            ['', '全部'],
            ['audio', '有声书'],
            ['epub', 'EPUB'],
            ['txt', 'TXT'],
          ].map(([key, label]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => filterBy(key)}>
              {label}
              <small>{data.filter((x) => !key || (x.format || 'audio') === key).length}</small>
            </button>
          ))}
        </div>
      )}
      {book?.description && <p className="shelfSynopsis">{book.description}</p>}
      {book && book.captions !== false && (
        <Locations book={book} enter={(m) => enter(m.chapter, book.id, m)} />
      )}
      {resume && (
        <div className="rContinue">
          <div>
            <b>{resume.title}</b>
            <small>
              {book?.duration ? (
                '上次听到 ' + clock(book.progress?.seconds || 0)
              ) : (
                <>
                  上次读到第 {(book?.progress?.index ?? 0) + 1} {book?.format ? '段' : '句'}
                </>
              )}
            </small>
          </div>
          <Button disabled={!!loading} className="primary" onClick={() => enter(resume.id)}>
            继续阅读
          </Button>
        </div>
      )}
      <div className="shelfBar">
        <h2>
          {book ? (toc && !showAll ? '原书目录' : '选择章节') : '选择书籍'} <small>{rows.length}</small>
        </h2>
        {toc && (
          <Button className="plain" onClick={() => setShowAll(!showAll)}>
            {showAll ? '返回原书目录' : '全部页面（含封面和插图）'}
          </Button>
        )}
        {!book && (
          <div>
            <select aria-label="阅读状态" value={status} onChange={(e) => statusBy(e.target.value)}>
              <option value="">全部状态</option>
              <option value="favorite">我的收藏</option>
              <option value="new">未读</option>
              <option value="reading">在读</option>
              <option value="finished">已读完</option>
            </select>
            {(tags.length > 0 || group) && (
              <select aria-label="标签筛选" value={group} onChange={(e) => groupBy(e.target.value)}>
                <option value="">全部标签</option>
                {tags.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            )}
            <select
              aria-label="书架排序"
              value={sort}
              onChange={(e) => {
                order(e.target.value)
                localStorage.setItem('shelf.order', e.target.value)
              }}
            >
              <option value="recent">最近阅读</option>
              <option value="added">最近添加</option>
              <option value="title">按书名</option>
              <option value="progress">按进度</option>
            </select>
            <select
              aria-label="书架布局"
              value={mode}
              onChange={(e) => {
                modeTo(e.target.value)
                localStorage.setItem('shelf.mode', e.target.value)
              }}
            >
              <option value="cards">卡片</option>
              <option value="covers">大封面</option>
              <option value="list">列表</option>
            </select>
          </div>
        )}
      </div>
      <div className={book ? 'rChapters' : 'rShelf'} data-mode={mode}>
        {rows.map((x, i) =>
          'chapters' in x ? (
            <div key={x.id} className="shelfItem" onContextMenu={(e) => actions(e, x)}>
              <button disabled={!!loading} onClick={() => select(x.id)}>
                <span className="rCover">
                  {x.cover ? <EbookImage book={x.id} name={x.cover} /> : <Icon name="guide" />}
                </span>
                <b title={x.title}>
                  {x.favorite && <em>★ </em>}
                  {x.title}
                </b>
                <small>
                  {x.codec?.toUpperCase() || x.format?.toUpperCase() || '有声书'} · {x.chapters.length}{' '}
                  章{x.author ? ' · ' + x.author : ''}
                  {x.finished ? ' · 已读完' : ''}
                  {x.tags?.length > 0 && <span className="shelfTags">{x.tags.join(' · ')}</span>}
                </small>
                <Icon name="next" />
              </button>
              <button
                className="shelfMore"
                aria-label={'管理 ' + x.title}
                onClick={(e) => actions(e, x)}
              >
                •••
              </button>
              <ShelfProgress item={x} />
              {x.progress && (
                <button
                  className="resumeBook"
                  disabled={!!loading}
                  onClick={() => enter(x.progress!.chapter, x.id)}
                >
                  <b>{x.duration ? '继续听读' : '继续阅读'}</b>
                  <span>
                    {x.duration ? (
                      clock(x.progress.seconds || 0) + ' / ' + clock(x.duration)
                    ) : (
                      <>
                        {x.chapters.find((c) => c.id === x.progress?.chapter)?.title} · 第{' '}
                        {x.progress.index + 1} {x.format ? '段' : '句'}
                      </>
                    )}
                  </span>
                </button>
              )}
            </div>
          ) : (
            <button
              key={x.id}
              disabled={!!loading || ('count' in x && !x.count)}
              onContextMenu={(e) => book && actions(e, book, x.id)}
              onClick={() => enter(x.id)}
            >
              <span>{String(toc && !showAll ? (book?.toc?.indexOf(x.id) ?? i) + 1 : (ordinals.get(x.id) ?? i + 1)).padStart(2, '0')}</span>
              <b>{x.title}</b>
              <small>
                {loading === x.id
                  ? '正在准备…'
                  : x.count
                    ? x.count + (book?.format ? ' 段' : ' 句')
                    : '暂无正文'}
              </small>
              <Icon name="next" />
            </button>
          ),
        )}
      </div>
      {error || problem ? (
        <p role="alert">{problem || error?.message}</p>
      ) : audio.isPending || ebooks.isPending ? (
        <p>正在读取书架…</p>
      ) : !data.length ? (
        <div className="rBlank">
          <Icon name="guide" />
          <h2>书架还是空的</h2>
          <p>拖入 EPUB、TXT，或在「有声书」中创建章节。</p>
          <Button className="primary" onClick={() => go('books')}>
            前往有声书
          </Button>
        </div>
      ) : !rows.length ? (
        <p>没有匹配结果</p>
      ) : null}
      {book?.format === 'audio' ? (
        <p>导入音频时自动读取同名 SRT 字幕。点击空白处可打开播放器。</p>
      ) : book?.format ? (
        <p>右键章节可转为有声书。点击阅读空白处打开设置。</p>
      ) : (
        book && <p>已完成配音的章节可同步听读。点击正文跳播，点击空白处打开阅读设置，Esc 返回。</p>
      )}
      {page &&
        createPortal(
          <Immersive
            key={page.chapter}
            page={page}
            turn={
              book
                ? async (delta, auto, entry) => {
                    const chapters = book.chapters.filter((c) => c.count)
                    const target = chapters[chapters.findIndex((c) => c.id === page.chapter) + delta]
                    if (target) await enter(target.id, key, undefined, auto, entry)
                  }
                : undefined
            }
            until={until}
            timer={timer}
            current={book?.chapters.filter((c) => c.count).findIndex((c) => c.id === page.chapter) ?? 0}
            total={book?.chapters.filter((c) => c.count).length || 0}
            leave={async () => {
              await (page.ebook ? ebooks : audio).refetch()
              timer(0)
              set(undefined)
            }}
          />,
          document.body,
        )}
    </section>
  )
}

const Body = memo(function Body({
  lines,
  book,
  ruby,
  listen,
}: {
  book: string
  ruby: boolean
  lines: Page['lines']
  listen?: (i: number) => void
}) {
  return (
    <article>
      {lines.map((x, i) => (
        <p key={x.id} data-line={i} className={x.image ? 'bookPicture' : undefined}>
          <span
            onClick={
              listen && x.voiced
                ? () => {
                    if (window.getSelection()?.isCollapsed) listen(i)
                  }
                : undefined
            }
            data-voiced={!!listen && x.voiced}
            title={listen && x.voiced ? '从这句播放' : undefined}
          >
            {x.image ? (
              <EbookImage book={book} name={x.image} />
            ) : x.parts && (ruby || x.parts.some((p) => p[2])) ? (
              x.parts.map(([base, rt, glyph], j) => {
                const content = glyph ? (
                  <span key={j} className="inlineGlyph">
                    {base}
                    <EbookImage book={book} name={glyph} />
                  </span>
                ) : base
                return ruby && rt ? (
                  <ruby key={j}>
                    {content}
                    <rt>{rt}</rt>
                  </ruby>
                ) : content
              })
            ) : (
              x.text || '♪'
            )}
          </span>
        </p>
      ))}
    </article>
  )
})
type SelectionInfo = MenuPoint & { text: string; line: number }
type Rule = { word: string; kana: string; enabled: boolean }
function SelectionMenu({
  selection,
  page,
  close,
  listen,
  pause,
  container,
}: {
  selection: SelectionInfo
  page: Page
  close: () => void
  listen: (i: number) => void
  pause: () => void
  container: HTMLDialogElement | null
}) {
  const { line, text } = selection
  const row = page.lines[line]
  const [failed, fail] = useState(false)
  const { data, isError, isFetching } = useQuery({
    ...endpoint<{ local: Rule[]; shared: Rule[] }>(
      'pronunciation?book=' + (page.ebook ? '' : page.book),
    ),
    enabled: text.length <= 128,
    staleTime: 0,
  })
  const match = (r: Rule) => r.enabled && r.word === text
  const local = data?.local.find(match)
  const rule = local ?? data?.shared.find(match)
  const lookup = useLookup(text)
  const reading = rule?.kana ?? lookup.data?.results[0]?.reading
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      close()
    } catch {
      fail(true)
    }
  }
  return (
    <ContextMenu point={selection} container={container} close={close}>
      <div className="readSelection">
        {lookup.data?.results[0]?.word !== text && <b>{text}</b>}
        {isError && <small>自定义读音查询失败</small>}
        {rule && (
          <small>
            {local ? '本书读音 · ' : '全局读音 · '}
            {rule.kana}
          </small>
        )}
        {text.length <= 128 && <Definitions lookup={lookup} custom={!!rule} />}
        {failed && <small role="alert">复制失败，请用 Ctrl+C 复制选区</small>}
      </div>
      <Pronounce
        book={page.ebook ? '' : page.book}
        text={text}
        pause={pause}
        loading={isFetching || lookup.isFetching}
        reading={lookup.data?.results[0]?.word === text ? lookup.data.results[0].reading : undefined}
      />
      <Button icon="copy" onClick={() => copy(text)}>
        复制选文
      </Button>
      {reading && (
        <Button icon="copy" onClick={() => copy(reading)}>
          复制假名
        </Button>
      )}
      {row.text !== text && (
        <Button icon="copy" onClick={() => copy(row.text)}>
          复制所在句
        </Button>
      )}
      {page.path && (
        <Button
          icon="play"
          disabled={!row.voiced}
          onClick={() => {
            window.getSelection()?.removeAllRanges()
            close()
            listen(line)
          }}
        >
          {row.voiced ? '从这句播放' : '本句未配音'}
        </Button>
      )}
    </ContextMenu>
  )
}

function Immersive({
  page,
  leave,
  turn,
  current,
  until,
  timer,
  total,
}: {
  page: Page
  leave: () => void
  current: number
  until: number
  timer: (time: number) => void
  turn?: (delta: number, auto?: boolean, entry?: Page['entry']) => Promise<void>
  total: number
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const shortcut = useReaderShortcut()
  const [selection, menu] = useState<SelectionInfo>()
  const [prefs, change] = useState(page.prefs)
  const [open, show] = useState(page.captions === false)
  const [playing, play] = useState(false)
  const [toggle, trigger] = useState(false)
  const [zoom, enlarge] = useState('')
  const [continuous, chain] = useState(() => localStorage.getItem('reader.chain') === 'yes')
  const [showArt, display] = useState(() => localStorage.getItem('reader.art') !== 'no')
  const [art, preview] = useState('')
  const count = page.sentenceCount ?? page.lines.length
  const pictures = useMemo(
    () => page.lines.flatMap((row, i) => (row.image ? [{ name: row.image, i }] : [])),
    [page],
  )
  const isPlaying = useRef(false)
  isPlaying.current = playing
  useEffect(() => {
    if (!until) return
    const id = window.setTimeout(
      () => {
        if (isPlaying.current) trigger(true)
        timer(0)
      },
      Math.max(0, until - Date.now()),
    )
    return () => window.clearTimeout(id)
  }, [until, timer])
  const writes = useRef(Promise.resolve())
  const paper = useRef<HTMLDivElement>(null)
  const flow = useRef<HTMLDivElement>(null)
  const pending = useRef<Preferences | undefined>(undefined)
  const debounce = useRef<number | undefined>(undefined)
  const [saveFailed, setFailed] = useState(false)
  function flush() {
    clearTimeout(debounce.current)
    const next = pending.current
    if (!next) return
    pending.current = undefined
    writes.current = writes.current.then(async () => {
      try {
        await api('reader/preferences', next)
        setFailed(false)
      } catch {
        setFailed(true)
      }
    })
  }
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      flush()
      el.close()
    }
  }, [])
  const reading = useReadingProgress(page, flow, paper, prefs, open, (delta) => {
    void navigate(delta, false, delta > 0 ? 'start' : 'end')
  })
  const { index, pages, position, seek, error } = reading
  const activePicture = useMemo(() => {
    if (!playing || !showArt || !pictures.length) return ''
    const at = page.cueLines.indexOf(index)
    if (at < 0) return ''
    const previous = page.cueLines[at - 1] ?? -1
    return pictures.find((p) => p.i > previous && p.i < index)?.name || ''
  }, [playing, showArt, pictures, index, page])
  useEffect(() => {
    // A full page should never cover the next sentence. Thumbnails can linger.
    if (activePicture || !playing || !showArt || prefs.picturePage) preview(activePicture)
  }, [activePicture, playing, showArt, prefs.picturePage])
  useEffect(() => {
    if (!art) return
    const timeout = window.setTimeout(() => preview(''), 6500)
    return () => window.clearTimeout(timeout)
  }, [art])
  useEffect(() => {
    if (!playing) void reading.persist()
  }, [playing])
  function settings(visible: boolean) {
    if (visible === open) return
    reading.finishScroll()
    show(visible)
    if (!visible) {
      flush()
      paper.current?.focus({ preventScroll: true })
    }
  }
  const listen = useCallback(
    (i: number) => {
      reading.listen(i)
      flush()
      show(false)
      paper.current?.focus({ preventScroll: true })
    },
    [reading.listen],
  )
  function update(patch: Partial<Preferences>) {
    reading.finishScroll()
    const next = { ...prefs, ...patch }
    pending.current = next
    change(next)
    clearTimeout(debounce.current)
    debounce.current = window.setTimeout(flush, 250)
  }
  const navigating = useRef(false)
  async function navigate(delta: number, auto = false, entry?: Page['entry']): Promise<void> {
    if (navigating.current || !turn || current + delta < 0 || current + delta >= total) return
    navigating.current = true
    try {
      flush()
      reading.finishScroll()
      await Promise.all([writes.current, reading.persist()])
      await turn(delta, auto, entry)
    } finally {
      navigating.current = false
    }
  }
  const back = async () => {
    flush()
    reading.finishScroll()
    await Promise.all([writes.current, reading.persist()])
    leave()
  }
  return (
    <dialog
      ref={dialog}
      aria-label="沉浸阅读"
      className={'immersive' + (open ? ' configuring' : '')}
      data-paper={prefs.theme}
      style={readingStyle(prefs)}
      onCancel={(e) => {
        e.preventDefault()
        if (zoom) enlarge('')
        else if (art && prefs.picturePage && !open) preview('')
        else if (selection) menu(undefined)
        else if (open) settings(false)
        else void back()
      }}
      onKeyDown={(e) => {
        if (
          zoom ||
          selection ||
          e.nativeEvent.isComposing ||
          e.defaultPrevented ||
          (e.target instanceof HTMLElement &&
            e.target.closest('button,input,select,textarea,summary,[contenteditable],[role=slider]'))
        )
          return
        const action = shortcut(e)
        if (!action) {
          // Do not let an unbound navigation key scroll the reader natively.
          if (
            !e.altKey &&
            !e.ctrlKey &&
            !e.shiftKey &&
            !e.metaKey &&
            [
              'Space',
              'PageUp',
              'PageDown',
              'ArrowUp',
              'ArrowDown',
              'ArrowLeft',
              'ArrowRight',
              'Home',
              'End',
            ].includes(e.code)
          )
            e.preventDefault()
          return
        }
        e.preventDefault()
        if (action === 'settings') {
          if (!e.repeat) settings(!open)
        } else if (action === 'play') {
          if (page.path && !e.repeat) trigger(true)
        } else if (action === 'nextLine' || action === 'previousLine') {
          const line = action === 'nextLine' ? reading.nextLine : reading.previousLine
          if (page.path && line != null && !e.repeat) reading.listen(line)
        } else if (action === 'nextChapter' || action === 'previousChapter') {
          const delta = action === 'nextChapter' ? 1 : -1
          if (!e.repeat && current + delta >= 0 && current + delta < total) void navigate(delta)
        } else if (flow.current) {
          reading.keypress(action, e.repeat)
        }
      }}
    >
      {open && (
        <Button
          className="plain readerBack"
          icon="back"
          title="返回章节列表"
          aria-label="返回章节列表"
          onClick={back}
        />
      )}
      <div
        ref={paper}
        className="readingPaper"
        tabIndex={0}
        onContextMenu={(e) => {
          const sel = window.getSelection()
          if (!sel?.rangeCount || sel.isCollapsed) return
          const range = sel.getRangeAt(0)
          const article = flow.current?.querySelector('article')
          const row = range.startContainer.parentElement?.closest<HTMLElement>('[data-line]')
          const text = page.ebook
            ? (() => {
                const frag = range.cloneContents()
                frag.querySelectorAll('rt').forEach((n) => n.remove())
                return frag.textContent?.trim() || ''
              })()
            : sel.toString().trim()
          if (!text || !row || !article?.contains(range.commonAncestorContainer)) return
          e.preventDefault()
          menu({ text, line: Number(row.dataset.line), x: e.clientX, y: e.clientY })
        }}
        onTouchStart={reading.touchStart}
        onTouchEnd={reading.touchEnd}
        onClick={(e) => {
          const image = (e.target as HTMLElement).closest<HTMLElement>('.bookPicture')
          if (image) {
            enlarge(page.lines[Number(image.dataset.line)].image || '')
            return
          }
          if (
            window.getSelection()?.isCollapsed &&
            !(page.path && (e.target as Element).closest('article span[data-voiced=true]'))
          )
            settings(!open)
        }}
      >
        {prefs.chapter && (
          <header>
            {page.title}　·　{page.name}
          </header>
        )}
        {page.path && (
          <div
            ref={reading.sweep}
            aria-hidden="true"
            className="readingSweep"
            hidden={!playing || !prefs.highlight || !prefs.progressive}
          />
        )}
        <div
          ref={flow}
          className="readingFlow"
          data-paged={prefs.paged}
          data-picture-page={prefs.picturePage}
          onScroll={reading.scrolled}
          data-vertical={prefs.vertical}
          data-highlight={playing && prefs.highlight}
          data-progressive={prefs.progressive && typeof Highlight !== 'undefined' && !!CSS.highlights}
          style={{
            top: prefs.chapter ? 'max(44px, var(--read-top))' : undefined,
            bottom: prefs.status ? 'max(44px, var(--read-bottom))' : undefined,
          }}
        >
          <Body
            book={page.book}
            ruby={prefs.ruby}
            lines={page.lines}
            listen={page.path ? listen : undefined}
          />
        </div>
        {art && !open && !zoom && (
          <button
            key={art}
            className="listeningArt"
            data-picture-page={prefs.picturePage}
            aria-label={prefs.picturePage ? '收起插图，继续看正文' : '查看当前插图'}
            onClick={(e) => {
              e.stopPropagation()
              if (prefs.picturePage) {
                preview('')
                paper.current?.focus({ preventScroll: true })
              } else enlarge(art)
            }}
          >
            <EbookImage book={page.book} name={art} />
          </button>
        )}
      </div>
      {zoom && (
        <button
          className="artZoom"
          aria-label="关闭大图"
          onClick={() => {
            enlarge('')
            paper.current?.focus()
          }}
        >
          <EbookImage book={page.book} name={zoom} />
          <span>×</span>
        </button>
      )}
      {selection && (
        <SelectionMenu
          key={[selection.line, selection.x, selection.y, selection.text].join(':')}
          pause={() => {
            if (playing) trigger(true)
          }}
          page={page}
          selection={selection}
          close={() => menu(undefined)}
          listen={listen}
          container={dialog.current}
        />
      )}
      {prefs.paged && !open && (pages.count > 1 || (turn && total > 1)) && (
        <div className="pageTurns" data-vertical={prefs.vertical}>
          {[-1, 1].map((side) => {
            const delta = prefs.vertical ? -side : side
            const edge = delta > 0 ? pages.page + 1 === pages.count : pages.page === 0
            const canTurn = turn && current + delta >= 0 && current + delta < total
            const label = (delta > 0 ? '下一' : '上一') + (edge && canTurn ? '章' : '页')
            return (
              <button
                key={side}
                aria-label={label}
                title={label}
                disabled={edge && !canTurn}
                onClick={() => {
                  reading.move(delta)
                  paper.current?.focus()
                }}
              >
                {side === -1 ? '‹' : '›'}
              </button>
            )
          })}
        </div>
      )}
      {prefs.status && (
        <div className="readingStatus">
          {prefs.paged && (
            <span>
              第 {pages.page + 1} / {pages.count} 页　·　
            </span>
          )}
          {page.path
            ? (playing ? '播放中' : '暂停') +
              (index >= 0
                ? '　' + ((page.lines[index].ordinal ?? index) + 1) + ' / ' + count + ' 句'
                : '')
            : '纯文字阅读'}
        </div>
      )}
      <div className="readingSettings" hidden={!open}>
        <header>
          <h2>阅读设置</h2>
          <ShortcutButton />
          <Button className="plain" onClick={() => update(page.defaults)}>
            恢复默认
          </Button>
          <Button
            icon="close"
            aria-label="关闭阅读设置"
            className="plain"
            onClick={() => settings(false)}
          />
        </header>
        {page.ebook && !page.path ? (
          <div className="readAudio ebookNav">
            <div>
              <Button disabled={current === 0} onClick={() => navigate(-1)}>
                上一章
              </Button>
              <small>
                第 {current + 1} / {total} 章
              </small>
              <Button disabled={current + 1 >= total} onClick={() => navigate(1)}>
                下一章
              </Button>
            </div>
          </div>
        ) : (
          <div className="readAudio">
            <div>
              <b>{page.ebook ? '音频播放' : '配音播放'}</b>
              <small>
                {page.ebook ? (
                  page.captions ? (
                    count + ' 条字幕'
                  ) : (
                    '无字幕'
                  )
                ) : (
                  <>
                    已配音 {count - page.missing} / {count} 句
                  </>
                )}
              </small>
            </div>
            {page.path ? (
              <>
                <AudioPlayer
                  showPlayLabel
                  auto={page.autoplay}
                  onEnd={() => {
                    if (continuous && current + 1 < total && (!until || Date.now() < until))
                      void navigate(1, true)
                  }}
                  smoothPosition={prefs.highlight && prefs.progressive}
                  speed={prefs.speed}
                  path={page.path}
                  stream={
                    page.ebook ? '/api/' + page.path + '?key=' + encodeURIComponent(token) : undefined
                  }
                  jumpTo={seek}
                  onPosition={position}
                  onPlayingChange={play}
                  toggleRequested={toggle}
                  onToggleHandled={() => trigger(false)}
                />
                <div className="readTransport">
                  <Button
                    disabled={reading.previousLine == null}
                    onClick={() => reading.listen(reading.previousLine)}
                  >
                    上一句
                  </Button>
                  <Button
                    disabled={reading.nextLine == null}
                    onClick={() => reading.listen(reading.nextLine)}
                  >
                    下一句
                  </Button>
                  <select
                    aria-label="播放倍速"
                    title="播放倍速"
                    value={prefs.speed}
                    onChange={(e) => update({ speed: Number(e.target.value) })}
                  >
                    {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((n) => (
                      <option key={n} value={n}>
                        {n}×
                      </option>
                    ))}
                  </select>
                </div>
                <small>
                  {page.captions === false
                    ? '空格播放或暂停，按时间保存进度。'
                    : page.missing
                      ? (page.cueLines.length === 1
                          ? '第 ' +
                            ((page.lines[page.cueLines[0]].ordinal ?? page.cueLines[0]) + 1) +
                            ' 句可播放，'
                          : '') +
                        '自动跳过 ' +
                        page.missing +
                        ' 句未配音台词。'
                      : '空格播放或暂停，点击正文从该句开始听。'}
                </small>
              </>
            ) : (
              <div className="readUnavailable">
                <Button icon="play" disabled>
                  播放
                </Button>
                <small>
                  {page.warning ||
                    '还有 ' + page.missing + ' 句未配音，请在「有声书」中生成或导入录音。'}
                </small>
              </div>
            )}
          </div>
        )}
        <div className="readingOptions">
          <small>
            {page.title}　·　{page.name}
          </small>
          {prefs.paged && (
            <div className="readPager">
              <Button disabled={pages.page === 0 && !current} onClick={() => reading.move(-1)}>
                上一页
              </Button>
              <span>
                {pages.page + 1} / {pages.count} 页
              </span>
              <Button
                disabled={pages.page + 1 >= pages.count && current + 1 >= total}
                onClick={() => reading.move(1)}
              >
                下一页
              </Button>
            </div>
          )}
          {!page.ebook && total > 1 && (
            <div className="readPager">
              <Button disabled={!current} onClick={() => navigate(-1)}>
                上一章
              </Button>
              <span>
                {current + 1} / {total} 章
              </span>
              <Button disabled={current + 1 >= total} onClick={() => navigate(1)}>
                下一章
              </Button>
            </div>
          )}
          {pictures.length > 0 && (
            <Toggle
              label="插图独立成页"
              value={prefs.picturePage}
              onChange={(picturePage) => update({ picturePage })}
            />
          )}
          {pictures.length > 0 && (
            <details className="artList">
              <summary>本章插图 · {pictures.length}</summary>
              <div>
                {pictures.map(({ name, i }, n) => (
                  <button key={i} aria-label={'放大插图 ' + (n + 1)} onClick={() => enlarge(name)}>
                    <EbookImage book={page.book} name={name} />
                  </button>
                ))}
              </div>
              {page.path && (
                <Toggle
                  label={prefs.picturePage ? '播放时显示插图页' : '播放时浮窗显示插图'}
                  value={showArt}
                  onChange={(v) => {
                    display(v)
                    localStorage.setItem('reader.art', v ? 'yes' : 'no')
                  }}
                />
              )}
            </details>
          )}
          {page.captions !== false && <Bookmark page={page} point={reading.point} />}
          {page.path && (
            <div className="readExtras">
              {total > 1 && (
                <Toggle
                  label="自动播放下一章"
                  value={continuous}
                  onChange={(v) => {
                    chain(v)
                    localStorage.setItem('reader.chain', v ? 'yes' : 'no')
                  }}
                />
              )}
              <label>
                定时停止
                <select
                  value={until ? 'set' : ''}
                  onChange={(e) => {
                    const min = Number(e.target.value)
                    timer(min ? Date.now() + min * 60000 : 0)
                  }}
                >
                  <option value="">关闭</option>
                  {!!until && (
                    <option disabled value="set">
                      {new Date(until).toLocaleTimeString()} 停止
                    </option>
                  )}
                  {[10, 20, 30, 45, 60, 90].map((m) => (
                    <option key={m} value={m}>
                      {m} 分钟
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {page.ebook && page.lines.some((l) => l.parts) && (
            <Toggle label="显示振假名" value={prefs.ruby} onChange={(ruby) => update({ ruby })} />
          )}
          <ReadingControls prefs={prefs} limits={page.limits} audio={!!page.path} update={update} />
          {open && <ReaderVoiceSettings compact />}
          {error && <p role="alert">{error}</p>}
          {saveFailed && (
            <p role="alert">
              阅读设置保存失败 <Button onClick={() => update(prefs)}>重试</Button>
            </p>
          )}
        </div>
        <footer>
          <Button onClick={back}>返回章节</Button>
          <Button
            className="primary"
            onClick={() => {
              settings(false)
              reading.restore()
            }}
          >
            {index >= 0 ? '回到当前句' : '继续阅读'}
          </Button>
        </footer>
      </div>
    </dialog>
  )
}
