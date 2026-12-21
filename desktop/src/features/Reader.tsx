import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Button, Icon, Toggle } from '../components/ui'
import { ContextMenu, type Point as MenuPoint } from '../components/ContextMenu'
import { AudioPlayer } from '../components/AudioPlayer'
import { api, endpoint } from '../services/api'
import { go } from '../stores/workspace'
import { openConversion, type Catalog } from './Books'
import { ask } from '../components/Decision'
import { EbookImage, EbookImport } from './EbookImport'
import './ebooks.css'
import './reader.css'
import { ReaderVoiceSettings, Pronounce } from './ReaderSpeech'
import { layout, type Point } from './readingLayout'
import { Definitions, useLookup } from './ReadingDictionary'
import { useReadingProgress } from './useReadingProgress'

import { ReadingControls, readingStyle, type Preferences, type Limits } from './ReadingControls'
type Progress = { chapter: string; index: number }
type ShelfBook = Catalog[number] & {
  progress?: Progress
  format?: 'txt' | 'epub'
  author?: string
  cover?: string
}
function ShelfProgress({ item }: { item: ShelfBook }) {
  if (!item.progress) return null
  let total = 0,
    before = 0,
    found = false
  for (const chapter of item.chapters) {
    if (chapter.id === item.progress.chapter) found = true
    if (!found) before += chapter.count
    total += chapter.count
  }
  if (!total || !found) return null
  const value = Math.min(100, Math.floor(((before + item.progress.index + 1) * 100) / total))
  return (
    <div className="shelfProgress" title={'按' + (item.format ? '段落' : '台词') + '估算的阅读进度'}>
      <progress aria-label="阅读进度" max={100} value={value} />
      <small>{value}%</small>
    </div>
  )
}
export type Page = {
  ebook?: boolean
  book: string
  chapter: string
  mark?: Point & { signature?: string }
  title: string
  name: string
  lines: { id: string; text: string; voiced: boolean; image?: string; parts?: [string, string][] }[]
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
  const [filter, filterBy] = useState('')
  const [context, menu] = useState<MenuPoint & { item: ShelfBook; chapter?: string }>()
  const [drag, dragging] = useState(false)
  const [key, choose] = useState('')
  const [page, set] = useState<Page>()
  const [loading, wait] = useState('')
  const [query, search] = useState('')
  const [problem, fail] = useState('')
  const book = data?.find((b) => b.id === key)
  const resume = book?.chapters.find((c) => c.id === book.progress?.chapter && c.count)
  const term = query.trim().toLowerCase()
  const ordinals = new Map(book?.chapters.map((c, i) => [c.id, i + 1]))
  const rows = (
    book ? book.chapters : data.filter((x) => !filter || (x.format || 'audio') === filter)
  ).filter((x) => (x.title + ('author' in x ? ' ' + (x.author || '') : '')).toLowerCase().includes(term))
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
          '正文按句拆分为旁白，创建独立的有声书项目。插图和注音不会写进台词。',
        { title: '转为有声书？', accept: '创建项目' },
      ))
    )
      return
    fail('')
    wait('manage')
    try {
      const result = await api<{ book: string; chapter: string }>('ebooks/' + item.id + '/' + action, {
        chapter,
      })
      if (action === 'convert') await openConversion(result)
      if (action === 'remove') await ebooks.refetch()
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      wait('')
    }
  }
  function actions(e: React.MouseEvent, item: ShelfBook, chapter?: string) {
    if (!item.format || loading) return
    e.preventDefault()
    menu({ item, chapter, x: e.clientX, y: e.clientY })
  }
  function select(id: string) {
    choose(id)
    search('')
    fail('')
  }
  async function enter(id: string, bookId = key) {
    wait(id)
    fail('')
    try {
      const route = data.find((x) => x.id === bookId)?.format
        ? 'ebooks/' + bookId + '/chapter/'
        : 'reader/' + bookId + '/'
      const next = await api<Page>(route + id, {})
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
            await ebooks.refetch()
          }}
        />
      )}
      {context && (
        <ContextMenu point={context} close={() => menu(undefined)}>
          <Button icon="book" onClick={() => manage('convert')}>
            {context.chapter ? '本章转为有声书' : '全书转为有声书'}
          </Button>
          {!context.chapter && (
            <>
              <Button icon="folder" onClick={() => manage('open')}>
                打开书籍目录
              </Button>
              <Button icon="trash" className="destructive" onClick={() => manage('remove')}>
                从书架移除
              </Button>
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
          {!book ? (
            <Button icon="plus" className="primary" onClick={() => picker.current?.click()}>
              导入书籍
            </Button>
          ) : book.format ? (
            <button type="button" onClick={(e) => actions(e, book)}>
              <Icon name="book" />
              管理书籍
            </button>
          ) : null}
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
      {resume && (
        <div className="rContinue">
          <div>
            <b>{resume.title}</b>
            <small>
              上次读到第 {(book?.progress?.index ?? 0) + 1} {book?.format ? '段' : '句'}
            </small>
          </div>
          <Button disabled={!!loading} className="primary" onClick={() => enter(resume.id)}>
            继续阅读
          </Button>
        </div>
      )}
      <h2>
        {book ? '选择章节' : '选择书籍'} <small>{rows.length}</small>
      </h2>
      <div className={book ? 'rChapters' : 'rShelf'}>
        {rows.map((x, i) =>
          'chapters' in x ? (
            <div key={x.id} className="shelfItem" onContextMenu={(e) => actions(e, x)}>
              <button disabled={!!loading} onClick={() => select(x.id)}>
                <span className="rCover">
                  {x.cover ? <EbookImage book={x.id} name={x.cover} /> : <Icon name="guide" />}
                </span>
                <b title={x.title}>{x.title}</b>
                <small>
                  {x.format?.toUpperCase() || '有声书'} · {x.chapters.length} 章
                  {x.author ? ' · ' + x.author : ''}
                </small>
                <Icon name="next" />
              </button>
              <ShelfProgress item={x} />
              {x.progress && (
                <button
                  className="resumeBook"
                  disabled={!!loading}
                  onClick={() => enter(x.progress!.chapter, x.id)}
                >
                  <b>继续阅读</b>
                  <span>
                    {x.chapters.find((c) => c.id === x.progress?.chapter)?.title} · 第{' '}
                    {x.progress.index + 1} {x.format ? '段' : '句'}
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
              <span>{String(ordinals.get(x.id) ?? i + 1).padStart(2, '0')}</span>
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
      {book?.format ? (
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
              page.ebook && book
                ? async (delta) => {
                    const target = book.chapters[Number(page.chapter) + delta]
                    if (target) await enter(target.id)
                  }
                : undefined
            }
            total={book?.chapters.length || 0}
            leave={async () => {
              await (page.ebook ? ebooks : audio).refetch()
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
            ) : x.parts && ruby ? (
              x.parts.map(([base, rt], j) =>
                rt ? (
                  <ruby key={j}>
                    {base}
                    <rt>{rt}</rt>
                  </ruby>
                ) : (
                  base
                ),
              )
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
  total,
}: {
  page: Page
  leave: () => void
  turn?: (delta: number) => Promise<void>
  total: number
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selection, menu] = useState<SelectionInfo>()
  const [prefs, change] = useState(page.prefs)
  const [open, show] = useState(false)
  const [playing, play] = useState(false)
  const [toggle, trigger] = useState(false)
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
  const reading = useReadingProgress(page, flow, paper, prefs, open)
  const { index, pages, position, seek, error } = reading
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
  const navigate = async (delta: number) => {
    if (navigating.current || !turn) return
    navigating.current = true
    try {
      flush()
      reading.finishScroll()
      await Promise.all([writes.current, reading.persist()])
      await turn(delta)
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
        if (selection) menu(undefined)
        else if (open) settings(false)
        else void back()
      }}
      onKeyDown={(e) => {
        if (
          selection ||
          e.defaultPrevented ||
          (e.target instanceof HTMLElement && e.target.closest('button,input,select'))
        )
          return
        if (e.key === ' ' && page.path) {
          e.preventDefault()
          trigger(true)
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          settings(!open)
        }
        if (
          [
            'PageUp',
            'PageDown',
            'ArrowUp',
            'ArrowDown',
            'ArrowLeft',
            'ArrowRight',
            'Home',
            'End',
          ].includes(e.key)
        ) {
          e.preventDefault()
          if (turn && !open && flow.current && (e.key === 'PageDown' || e.key === 'PageUp')) {
            const view = layout(flow.current)
            const forward = e.key === 'PageDown'
            const atEdge = view.paged
              ? forward
                ? view.page + 1 === view.count
                : view.page === 0
              : forward
                ? view.position + view.extent >= view.length - 1
                : view.position <= 1
            if (atEdge) {
              if (!e.repeat) void navigate(forward ? 1 : -1)
              return
            }
          }
          reading.keypress(e.key)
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
        <div
          ref={flow}
          className="readingFlow"
          data-paged={prefs.paged}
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
      </div>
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
            const canTurn =
              turn && Number(page.chapter) + delta >= 0 && Number(page.chapter) + delta < total
            const label = (delta > 0 ? '下一' : '上一') + (edge && canTurn ? '章' : '页')
            return (
              <button
                key={side}
                aria-label={label}
                title={label}
                disabled={edge && !canTurn}
                onClick={() => {
                  if (edge) void navigate(delta)
                  else {
                    reading.move(delta)
                    paper.current?.focus()
                  }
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
              (index >= 0 ? '　' + (index + 1) + ' / ' + page.lines.length + ' 句' : '')
            : '纯文字阅读'}
        </div>
      )}
      <div className="readingSettings" hidden={!open}>
        <header>
          <h2>阅读设置</h2>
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
        {turn ? (
          <div className="readAudio ebookNav">
            <div>
              <Button disabled={Number(page.chapter) === 0} onClick={() => navigate(-1)}>
                上一章
              </Button>
              <small>
                第 {Number(page.chapter) + 1} / {total} 章
              </small>
              <Button disabled={Number(page.chapter) + 1 >= total} onClick={() => navigate(1)}>
                下一章
              </Button>
            </div>
          </div>
        ) : (
          <div className="readAudio">
            <div>
              <b>配音播放</b>
              <small>
                已配音 {page.lines.length - page.missing} / {page.lines.length} 句
              </small>
            </div>
            {page.path ? (
              <>
                <AudioPlayer
                  showPlayLabel
                  speed={prefs.speed}
                  path={page.path}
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
                  {page.missing
                    ? (page.cueLines.length === 1
                        ? '第 ' + (page.cueLines[0] + 1) + ' 句可播放，'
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
              <Button disabled={pages.page === 0} onClick={() => reading.move(-1)}>
                上一页
              </Button>
              <span>
                {pages.page + 1} / {pages.count} 页
              </span>
              <Button disabled={pages.page + 1 >= pages.count} onClick={() => reading.move(1)}>
                下一页
              </Button>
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
