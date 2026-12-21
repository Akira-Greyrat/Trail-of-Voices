import { useLayoutEffect, useRef, useState } from 'react'
import type { Line } from './bookScript'

// Measure text with the editor's actual font and wrapping rules. Only the current
// page needs interactive rows, even for a chapter with thousands of sentences.
export function useScriptPages(
  lines: Line[],
  indices: number[],
  pictures: Map<string, unknown>,
  cursor: number,
) {
  const viewport = useRef<HTMLDivElement>(null)
  const [sizes, setSizes] = useState({ available: 0, strip: 0, heights: [] as number[] })
  const cache = useRef({ style: '', rows: new Map<string, number>() })
  const populated = indices.length > 0
  useLayoutEffect(() => {
    const box = viewport.current
    if (!box || !populated) return
    function measure() {
      const row = box?.querySelector<HTMLElement>('.scriptRow')
      const text = row?.querySelector<HTMLElement>('.scriptText')
      if (!box || !row || !text) return
      const width = getComputedStyle(text).width
      const font = getComputedStyle(text.firstElementChild!).font
      const style = width + font
      if (cache.current.style !== style) cache.current = { style, rows: new Map() }
      const { rows } = cache.current
      const probe = document.createElement('div')
      probe.className = 'scriptText'
      probe.style.cssText = 'position:absolute;visibility:hidden;top:0;left:0;contain:layout'
      probe.style.width = width
      const added = new Map<string, HTMLElement>()
      for (const { text } of lines) {
        if (rows.has(text) || added.has(text)) continue
        const sample = document.createElement('div')
        sample.textContent = text + '\u200b'
        probe.append(sample)
        added.set(text, sample)
      }
      if (added.size) {
        box.append(probe)
        for (const [key, sample] of added) rows.set(key, sample.offsetHeight)
        probe.remove()
        if (rows.size > lines.length + 128) {
          cache.current.rows = new Map(lines.map((x) => [x.text, rows.get(x.text)!]))
        }
      }
      // The extra height includes padding and, on narrow windows, the separate control row.
      const extra = row.offsetHeight - text.offsetHeight + 1
      const heights = lines.map((x) => rows.get(x.text)! + extra)
      const available = box.clientHeight
      const strip = parseFloat(getComputedStyle(box).getPropertyValue('--strip-height'))
      setSizes((old) =>
        old.available === available &&
        old.strip === strip &&
        old.heights.length === heights.length &&
        heights.every((h, i) => h === old.heights[i])
          ? old
          : { available, strip, heights },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    const first = box.querySelector('.scriptText')
    if (first) observer.observe(first)
    return () => observer.disconnect()
  }, [lines, populated, cursor])

  const starts = [0]
  let used = 0
  for (let n = 0; n < indices.length; n++) {
    const i = indices[n]
    const strips = Number(i === 0 && pictures.has('')) + Number(pictures.has(lines[i].id))
    const height = (sizes.heights[i] || 44) + strips * sizes.strip
    if (used && used + height > sizes.available) {
      starts.push(n)
      used = 0
    }
    used += height
  }
  let currentPage = 0
  while (currentPage + 1 < starts.length && indices[starts[currentPage + 1]] <= cursor) currentPage++
  const shown = indices.slice(starts[currentPage], starts[currentPage + 1])
  return {
    viewport,
    shown,
    currentPage,
    pages: starts.length,
    startOf: (page: number) => indices[starts[page]],
  }
}
