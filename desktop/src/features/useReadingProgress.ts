import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { request } from '../services/api'
import { layout, type Point } from './readingLayout'
import type { Page } from './Reader'

// Cues are half-open, so silence between sentences has no highlighted text.
function locate(cues: Page['cues'], t: number) {
  let lo = 0,
    hi = cues.length
  while (lo < hi) {
    const m = (lo + hi) >>> 1
    if (cues[m][0] <= t) lo = m + 1
    else hi = m
  }
  const previous = lo - 1
  return { previous, active: previous >= 0 && t < cues[previous][1] ? previous : -1 }
}
function secondsAt(page: Page, point: Point) {
  const ordinal = page.cueLines.findIndex((line) => line >= point.index)
  // Unvoiced text seeks to the next recording. After the last one, replay it.
  if (ordinal < 0) return page.cues.at(-1)?.[0] ?? 0
  const cue = page.cues[ordinal]
  if (page.cueLines[ordinal] !== point.index) return cue[0]
  const size = page.lines[point.index].text.length || 1
  return cue[0] + ((cue[1] - cue[0]) * Math.min(size - 1, point.offset)) / size
}
function audioPoint(page: Page, ordinal: number, time: number): Point {
  const index = page.cueLines[ordinal]
  const [start, end] = page.cues[ordinal]
  const count = page.lines[index].text.length
  const offset = Math.floor(((time - start + 0.000001) / Math.max(0.001, end - start)) * count)
  return { index, offset: Math.max(0, Math.min(count - 1, offset)), align: 0.35 }
}

export function useReadingProgress(
  page: Page,
  flow: RefObject<HTMLDivElement | null>,
  paper: RefObject<HTMLDivElement | null>,
  prefs: Page['prefs'],
  open: boolean,
  crossChapter: (direction: number) => void,
) {
  const signature = page.path.split('/').pop() || undefined
  const initial =
    page.mark && signature !== page.mark.signature ? secondsAt(page, page.mark) : page.position
  const first = locate(page.cues, initial)
  const point = useRef<Point>(
    page.mark ??
      (initial > 0 && first.previous >= 0
        ? audioPoint(page, first.previous, initial)
        : { index: 0, offset: 0, align: 0 }),
  )
  const seconds = useRef(initial)
  const active = useRef(-1)
  const [cursorLine, setCursorLine] = useState(point.current.index)
  const readRange = useRef<Range | null>(null)
  const sweep = useRef<HTMLDivElement>(null)
  const glyph = useRef<{ start: number; end: number; vertical: boolean } | null>(null)
  const [index, setIndex] = useState(-1)
  const [seek, jump] = useState(initial ? { time: initial, play: false } : undefined)
  const [pages, setPages] = useState({ page: 0, count: 1 })
  const [error, fail] = useState('')
  const expected = useRef(0)
  const pending = useRef<number | undefined>(undefined)
  const delayed = useRef<number | undefined>(undefined)
  const writing = useRef(Promise.resolve())
  const saved = useRef('')
  const syncing = useRef<number | null>(initial > 0 ? initial : null)
  const swipe = useRef<{ x: number; y: number } | null>(null)

  function payload() {
    const { index, offset, align } = point.current
    return { line: page.lines[index].id, offset, align, signature, seconds: seconds.current }
  }
  const route = (page.ebook ? 'ebooks/' : 'reader/') + page.book + '/bookmark/' + page.chapter
  function persist() {
    clearTimeout(delayed.current)
    const data = payload()
    const key = JSON.stringify(data)
    if (saved.current !== key) {
      saved.current = key
      writing.current = writing.current.then(async () => {
        try {
          await request(route, data, undefined, { keepalive: true })
          fail('')
        } catch {
          saved.current = ''
          fail('阅读进度保存失败，请重新打开章节后重试')
        }
      })
    }
    return writing.current
  }
  function queueSave() {
    clearTimeout(delayed.current)
    delayed.current = window.setTimeout(persist, 350)
  }
  function measure() {
    const view = flow.current!
    const { page, count, position } = layout(view)
    expected.current = position
    setPages((old) => (old.page === page && old.count === count ? old : { page, count }))
  }
  function restore() {
    clearSweep()
    if (!flow.current || pending.current !== undefined) return
    layout(flow.current).place(point.current)
    measure()
  }
  function clearSweep() {
    if (glyph.current && sweep.current) sweep.current.style.transform = 'scale(0)'
    glyph.current = null
  }
  function paintSweep(bar: HTMLDivElement, at: number) {
    const { start, end, vertical } = glyph.current!
    const part = Math.max(0, Math.min(1, (at - start) / (end - start)))
    bar.style.transform = (vertical ? 'scaleY(' : 'scaleX(') + part + ')'
  }
  function highlight(i: number, offset: number, fraction = 0) {
    const bar = sweep.current
    const cached = glyph.current
    if (bar && cached && i === active.current && offset >= cached.start && offset < cached.end) {
      return paintSweep(bar, offset + fraction)
    }
    if (i === -1 && active.current === -1) return
    clearSweep()
    const rows = flow.current?.querySelector('article')?.children
    if (i !== active.current) {
      rows?.[active.current]?.classList.remove('readingNow')
      rows?.[i]?.classList.add('readingNow')
      active.current = i
      setIndex(i)
    }
    // Keep completed characters in one native highlight. Measure just the
    // leading glyph once, then animate its background without changing text.
    const range = readRange.current
    const node = rows?.[i]?.firstElementChild?.firstChild
    if (!range || !bar || !paper.current || !flow.current) return
    if (!(node instanceof Text)) {
      range.collapse()
      return
    }
    const start = offset > 0 && /[\uDC00-\uDFFF]/.test(node.data[offset]) ? offset - 1 : offset
    const end = Math.min(node.length, start + (node.data.codePointAt(start)! > 0xffff ? 2 : 1))
    range.setStart(node, 0)
    range.setEnd(node, start)
    if (bar.hidden || end <= start) return
    const char = document.createRange()
    char.setStart(node, start)
    char.setEnd(node, end)
    const rect = char.getBoundingClientRect()
    const box = paper.current.getBoundingClientRect()
    const vertical = flow.current.dataset.vertical === 'true'
    glyph.current = { start, end, vertical }
    bar.style.left = rect.left - box.left + 'px'
    bar.style.top = rect.top - box.top + 'px'
    bar.style.width = rect.width + 'px'
    bar.style.height = rect.height + 'px'
    paintSweep(bar, offset + fraction)
  }
  function select(next: Point, play: boolean) {
    clearTimeout(pending.current)
    pending.current = undefined
    point.current = next
    setCursorLine(next.index)
    if (page.path) {
      const time = secondsAt(page, next)
      if (Math.abs(seconds.current - time) > 0.00001) syncing.current = time
      seconds.current = time
      highlight(page.lines[next.index].voiced ? next.index : -1, next.offset)
      jump({ time, play })
    }
    queueSave()
  }
  function finishScroll() {
    if (pending.current === undefined || !flow.current) return
    const view = layout(flow.current)
    if (view.paged) view.go(view.page)
    select(layout(flow.current).visible(), false)
    measure()
  }
  function scrolled() {
    const view = flow.current!
    const pos =
      view.dataset.paged === 'true'
        ? view.dataset.vertical === 'true'
          ? view.scrollTop
          : view.scrollLeft
        : view.dataset.vertical === 'true'
          ? -view.scrollLeft
          : view.scrollTop
    if (Math.abs(pos - expected.current) < 0.1) return
    clearSweep()
    expected.current = pos
    clearTimeout(pending.current)
    pending.current = window.setTimeout(finishScroll, 140)
  }
  function move(delta: number, allowCrossing = true) {
    if (!delta || !flow.current) return
    const view = layout(flow.current, prefs.curl)
    // Arrive at the edge first. Only a further gesture may turn the chapter.
    const atStart = view.paged ? view.page === 0 : view.position <= 1
    const atEnd = view.paged
      ? view.page + 1 === view.count
      : view.position + view.extent >= view.length - 1
    if (allowCrossing && (delta > 0 ? atEnd : atStart)) {
      crossChapter(Math.sign(delta))
      return
    }
    if (view.paged) {
      const target = Math.max(0, Math.min(view.count - 1, view.page + delta))
      if (target === view.page) return
      view.go(target)
      select(layout(flow.current!).visible(), false)
      measure()
    } else {
      view.scroll(view.position + delta)
      scrolled()
    }
  }
  function keypress(key: string, repeat: boolean) {
    const view = layout(flow.current!)
    const backwards =
      key === 'PageUp' || key === 'ArrowUp' || key === (view.vertical ? 'ArrowRight' : 'ArrowLeft')
    const step = view.paged
      ? 1
      : key.startsWith('Page')
        ? view.extent * 0.9
        : prefs.size * prefs.leading * 2
    const full = view.paged ? view.count : view.length
    if (key === 'Home' || key === 'End') move(key === 'Home' ? -full : full, false)
    else move(backwards ? -step : step, !repeat)
  }
  const position = useCallback(
    (time: number) => {
      if (pending.current !== undefined || !flow.current) return
      // Ignore pre-seek ticks from the previous part of the audio.
      if (syncing.current !== null) {
        if (Math.abs(time - syncing.current) > 0.08) return
        syncing.current = null
      }
      // HTML media time is rounded to microseconds. An echoed seek must
      // not select the last character of the previous page.
      if (Math.abs(time - seconds.current) < 0.00001) return
      seconds.current = time
      const { active: current, previous } = locate(page.cues, time)
      // Seeking to silence keeps the preceding sentence visible, without
      // highlighting it. Leading silence belongs to the chapter start.
      const next = audioPoint(page, Math.max(0, previous), time)
      if (next.index !== point.current.index || next.offset !== point.current.offset) {
        if (next.index !== point.current.index) setCursorLine(next.index)
        point.current = next
        const view = layout(flow.current, prefs.curl)
        view.place(next, true)
        if (view.position !== layout(flow.current).position) measure()
      }
      if (current < 0) return highlight(-1, 0)
      const [start, end] = page.cues[current]
      const progress = ((time - start) / (end - start)) * page.lines[next.index].text.length
      highlight(next.index, next.offset, Math.max(0, progress - next.offset))
    },
    [page, prefs.curl],
  )
  const listen = useCallback(
    (i: number) => {
      select({ index: i, offset: 0, align: 0.35 }, true)
      restore()
    },
    [page],
  )

  useLayoutEffect(() => {
    if (page.path && typeof Highlight !== 'undefined' && CSS.highlights) {
      readRange.current = new Range()
      CSS.highlights.set('read-prefix', new Highlight(readRange.current))
    }
    if (page.lines[point.current.index].voiced)
      highlight(page.cueLines[first.active] ?? -1, point.current.offset)
    // Only the mounted layout knows where the previous chapter's final screen begins.
    if (page.entry === 'end') {
      const view = layout(flow.current!)
      if (view.paged) view.go(view.count - 1)
      else view.scroll(view.length)
      select(layout(flow.current!).visible(), false)
      measure()
    }
    const observer = new ResizeObserver(restore)
    observer.observe(flow.current!)
    const timer = window.setInterval(persist, 5000)
    function saveNow() {
      finishScroll()
      void persist()
    }
    function onHide() {
      if (document.hidden) saveNow()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', saveNow)
    return () => {
      if (readRange.current) {
        CSS.highlights.delete('read-prefix')
        readRange.current = null
      }
      observer.disconnect()
      window.removeEventListener('pagehide', saveNow)
      document.removeEventListener('visibilitychange', onHide)
      clearInterval(timer)
      saveNow()
    }
  }, [])
  useLayoutEffect(() => {
    paper.current?.querySelector('.pageCurl')?.remove()
    restore()
  }, [prefs, open])
  const wheelMove = useEffectEvent(move)
  useLayoutEffect(() => {
    const el = paper.current!
    let last = -Infinity
    // Ignore the tail of the same wheel gesture across a chapter remount.
    let carry = page.entry === 'start' ? 1 : page.entry === 'end' ? -1 : 0
    const mounted = performance.now()
    function wheel(e: WheelEvent) {
      if (e.ctrlKey) return
      e.preventDefault()
      const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY)
      const delta = horizontal ? (prefs.vertical ? -e.deltaX : e.deltaX) : e.deltaY
      if (!delta) return
      if (carry === Math.sign(delta) && e.timeStamp - mounted < 180) return
      carry = 0
      if (prefs.paged) {
        if (Math.abs(delta) < 1 || e.timeStamp - last < 180) return
        last = e.timeStamp
        wheelMove(Math.sign(delta))
      } else {
        const factor =
          e.deltaMode === 1 ? prefs.size : e.deltaMode === 2 ? layout(flow.current!).extent : 1
        wheelMove(delta * factor, Math.abs(delta * factor) >= 1)
      }
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [prefs, page.entry])
  function touchStart(t: React.TouchEvent) {
    const { clientX: x, clientY: y } = t.touches[0]
    swipe.current = t.touches.length === 1 ? { x, y } : null
  }
  function touchEnd(t: React.TouchEvent) {
    if (!prefs.paged || !swipe.current) return
    const finger = t.changedTouches[0]
    const dx = swipe.current.x - finger.clientX,
      dy = swipe.current.y - finger.clientY
    swipe.current = null
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 40 || !window.getSelection()?.isCollapsed) return
    move(Math.sign(Math.abs(dx) > Math.abs(dy) ? (prefs.vertical ? -dx : dx) : dy))
  }
  const after = page.cueLines.findIndex((line) => line > cursorLine)
  const before = page.cueLines.findIndex((line) => line >= cursorLine)
  return {
    sweep,
    point: () => point.current,
    previousLine: page.cueLines[(before < 0 ? page.cueLines.length : before) - 1],
    nextLine: page.cueLines[after],
    pages,
    index,
    seek,
    error,
    position,
    listen,
    persist,
    finishScroll,
    scrolled,
    move,
    keypress,
    restore,
    touchStart,
    touchEnd,
  }
}
