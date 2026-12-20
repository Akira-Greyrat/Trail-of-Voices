import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Button, Icon } from '../components/ui'
import { ContextMenu, type Point as MenuPoint } from '../components/ContextMenu'
import { AudioPlayer } from '../components/AudioPlayer'
import { api, endpoint } from '../services/api'
import { go } from '../stores/workspace'
import type { Catalog } from './Books'
import './reader.css'
import { ReaderVoiceSettings, Pronounce } from './ReaderSpeech'
import type { Point } from './readingLayout'
import { Definitions, useLookup } from './ReadingDictionary'
import { useReadingProgress } from './useReadingProgress'

import { ReadingControls, readingStyle, type Preferences, type Limits } from './ReadingControls'
type Progress = { chapter: string; index: number }
type ShelfBook = Catalog[number] & { progress?: Progress }
export type Page = {
  book: string
  chapter: string
  mark?: Point & { signature?: string }
  title: string
  name: string
  lines: { id: string; text: string; voiced: boolean }[]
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
  const { data, error, refetch } = useQuery({ ...catalog, staleTime: 0 })
  const [key, choose] = useState('')
  const [page, set] = useState<Page>()
  const [loading, wait] = useState('')
  const [query, search] = useState('')
  const [problem, fail] = useState('')
  const book = data?.find((b) => b.id === key)
  const resume = book?.chapters.find((c) => c.id === book.progress?.chapter && c.count)
  const term = query.trim().toLowerCase()
  const rows = (book ? book.chapters : data || []).filter((x) => x.title.toLowerCase().includes(term))
  function select(id: string) {
    choose(id)
    search('')
    fail('')
  }
  async function enter(id: string, bookId = key) {
    wait(id)
    fail('')
    try {
      const next = await api<Page>('reader/' + bookId + '/' + id, {})
      if (key !== bookId) select(bookId)
      set(next)
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    } finally {
      wait('')
    }
  }
  return (
    <section className="readingHub">
      <header>
        <div>
          {book && (
            <Button className="plain" disabled={!!loading} onClick={() => select('')}>
              ‹ 返回书架
            </Button>
          )}
          <h1>{book?.title || '阅读'}</h1>
        </div>
        <input
          type="search"
          aria-label={book ? '搜索章节' : '搜索书籍'}
          placeholder={book ? '搜索章节' : '搜索书籍'}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      </header>
      {resume && (
        <div className="rContinue">
          <div>
            <b>{resume.title}</b>
            <small>上次读到第 {(book?.progress?.index ?? 0) + 1} 句</small>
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
            <div key={x.id} className="shelfItem">
              <button disabled={!!loading} onClick={() => select(x.id)}>
                <span className="rCover">
                  <Icon name="guide" />
                </span>
                <b>{x.title}</b>
                <small>{x.chapters.length} 章</small>
                <Icon name="next" />
              </button>
              {x.progress && (
                <button
                  className="resumeBook"
                  disabled={!!loading}
                  onClick={() => enter(x.progress!.chapter, x.id)}
                >
                  <b>继续阅读</b>
                  <span>
                    {x.chapters.find((c) => c.id === x.progress?.chapter)?.title} · 第{' '}
                    {x.progress.index + 1} 句
                  </span>
                </button>
              )}
            </div>
          ) : (
            <button
              key={x.id}
              disabled={!!loading || ('count' in x && !x.count)}
              onClick={() => enter(x.id)}
            >
              <span>{String((book?.chapters.indexOf(x) ?? i) + 1).padStart(2, '0')}</span>
              <b>{x.title}</b>
              <small>{loading === x.id ? '正在准备…' : x.count ? x.count + ' 句' : '暂无正文'}</small>
              <Icon name="next" />
            </button>
          ),
        )}
      </div>
      {error || problem ? (
        <p role="alert">{problem || error?.message}</p>
      ) : !data ? (
        <p>正在读取书架…</p>
      ) : !data.length ? (
        <div className="rBlank">
          <Icon name="guide" />
          <h2>书架还是空的</h2>
          <p>在有声书中创建章节，保存后就可以在这里阅读。</p>
          <Button className="primary" onClick={() => go('books')}>
            前往有声书
          </Button>
        </div>
      ) : !rows.length ? (
        <p>没有匹配结果</p>
      ) : null}
      {book && <p>已完成配音的章节可同步听读。点击正文跳播，点击空白处打开阅读设置，Esc 返回。</p>}
      {page &&
        createPortal(
          <Immersive
            page={page}
            leave={async () => {
              await refetch()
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
  listen,
}: {
  lines: Page['lines']
  listen?: (i: number) => void
}) {
  return (
    <article>
      {lines.map((x, i) => (
        <p key={x.id} data-line={i}>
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
            {x.text || '♪'}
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
    ...endpoint<{ local: Rule[]; shared: Rule[] }>('pronunciation?book=' + page.book),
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
        book={page.book}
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

function Immersive({ page, leave }: { page: Page; leave: () => void }) {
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
          const text = sel.toString().trim()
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
          <Body lines={page.lines} listen={page.path ? listen : undefined} />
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
      {prefs.paged && !open && pages.count > 1 && (
        <div className="pageTurns" data-vertical={prefs.vertical}>
          <button
            aria-label={prefs.vertical ? '下一页' : '上一页'}
            disabled={prefs.vertical ? pages.page + 1 === pages.count : pages.page === 0}
            onClick={() => {
              reading.move(prefs.vertical ? 1 : -1)
              paper.current?.focus()
            }}
          >
            ‹
          </button>
          <button
            aria-label={prefs.vertical ? '上一页' : '下一页'}
            disabled={prefs.vertical ? pages.page === 0 : pages.page + 1 === pages.count}
            onClick={() => {
              reading.move(prefs.vertical ? -1 : 1)
              paper.current?.focus()
            }}
          >
            ›
          </button>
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
                  ? (page.cueLines.length === 1 ? '第 ' + (page.cueLines[0] + 1) + ' 句可播放，' : '') +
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
                {page.warning || '还有 ' + page.missing + ' 句未配音，请在「有声书」中生成或导入录音。'}
              </small>
            </div>
          )}
        </div>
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
