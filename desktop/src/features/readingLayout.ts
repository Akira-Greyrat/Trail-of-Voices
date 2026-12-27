import { pageCurl } from './pageCurl'

// Multicolumn pages advance along the inline axis. Continuous text advances
// along the block axis, which runs from right to left in vertical Japanese.
export type Point = { index: number; offset: number; align: number }

export function layout(view: HTMLElement, curl = false) {
  const paged = view.dataset.paged === 'true'
  const vertical = view.dataset.vertical === 'true'
  const box = view.getBoundingClientRect()
  const rows = view.querySelector('article')!.children
  const horizontal = paged !== vertical
  const extent = horizontal ? box.width : box.height
  const gap = paged ? parseFloat(getComputedStyle(rows[0].parentElement!).columnGap) : 0
  const step = extent + gap
  const length = horizontal ? view.scrollWidth : view.scrollHeight
  const count = paged && step > 0 ? Math.max(1, Math.round((length + gap) / step)) : 1
  const position = horizontal ? (vertical ? -view.scrollLeft : view.scrollLeft) : view.scrollTop
  const page = paged ? Math.max(0, Math.min(count - 1, Math.round(position / step))) : 0

  function scroll(value: number) {
    if (horizontal) view.scrollLeft = vertical ? -value : value
    else view.scrollTop = value
  }
  function go(target: number) {
    const next = Math.max(0, Math.min(count - 1, target))
    // Both gestures and playback must capture the outgoing page before scrolling.
    if (paged && curl && Math.abs(next - page) === 1) pageCurl(view, (next > page) !== vertical)
    scroll(next * step)
  }
  function start(r: DOMRect) {
    if (paged) return vertical ? r.top - box.top : r.left - box.left
    return vertical ? box.right - r.right : r.top - box.top
  }
  function middle(r: DOMRect) {
    return start(r) + (horizontal ? r.width : r.height) / 2
  }
  function characters(index: number) {
    const span = rows[index].firstElementChild!
    const range = document.createRange()
    const nodes: { text: Text; start: number }[] = []
    let size = 0
    function add(text: Text) {
      if (!text.length) return
      nodes.push({ text, start: size })
      size += text.length
    }
    if (span.childNodes.length === 1 && span.firstChild instanceof Text) add(span.firstChild)
    else {
      const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.parentElement?.closest('rt')) add(n as Text)
      }
    }
    function rect(at: number) {
      if (!size) return span.getBoundingClientRect()
      const i = Math.max(0, Math.min(size - 1, at))
      let l = 0,
        h = nodes.length
      while (l + 1 < h) {
        const m = (l + h) >>> 1
        if (nodes[m].start <= i) l = m
        else h = m
      }
      const { text, start } = nodes[l]
      range.setStart(text, i - start)
      range.setEnd(text, i - start + 1)
      return range.getBoundingClientRect()
    }
    return { size, rect }
  }

  // Binary search paragraphs and then characters. A paragraph can span
  // several columns, so its union rectangle cannot identify its page.
  function visible(): Point {
    if (position <= 1) return { index: 0, offset: 0, align: 0 }
    let lo = 0,
      hi = rows.length - 1
    while (lo < hi) {
      const m = (lo + hi) >>> 1
      const { size, rect } = characters(m)
      if (middle(rect(size - 1)) < 0) lo = m + 1
      else hi = m
    }
    const index = lo
    const { size, rect } = characters(index)
    lo = 0
    hi = size - 1
    while (lo < hi) {
      const m = (lo + hi) >>> 1
      if (middle(rect(m)) < 0) lo = m + 1
      else hi = m
    }
    return { index, offset: lo, align: paged ? 0 : Math.min(1, Math.max(0, middle(rect(lo)) / extent)) }
  }
  function place(point: Point, onlyOutside = false) {
    if (!extent) return
    const rect = characters(point.index).rect(point.offset)
    const delta = middle(rect)
    if (paged) {
      const target = Math.floor((position + delta + gap / 2) / step)
      if (!onlyOutside || target !== page) go(target)
    } else if (
      !onlyOutside ||
      start(rect) < -1 ||
      start(rect) + (horizontal ? rect.width : rect.height) > extent + 1
    ) {
      scroll(
        point.index === 0 && point.offset === 0 ? 0 : position + delta - (point.align || 0.08) * extent,
      )
    }
  }
  return { page, count, go, place, visible, scroll, extent, position, length, paged, vertical }
}
