import { createElement, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { marked } from 'marked'
import { api, request } from '../services/api'
import { report } from '../stores/workspace'

type Project = { id: string; repo: string; branch: string; readmePath: string; readme: string }
const tags = new Set(
  'div span p br hr h1 h2 h3 h4 h5 h6 strong em b i del s sub sup kbd blockquote ul ol li table thead tbody tfoot tr th td pre code details summary'.split(
    ' ',
  ),
)

function Picture({ id, image }: { id: string; image: Element }) {
  const alt = image.getAttribute('alt') || '图片'
  const width = Number(image.getAttribute('width'))
  const picture = image.closest('picture')
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('night'))
  const themed = picture?.querySelector(dark ? 'source[media*="dark"]' : 'source[media*="light"]')
  const src = themed?.getAttribute('srcset')?.split(/[\s,]/)[0] || image.getAttribute('src')
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!picture) return
    const root = document.documentElement
    const observer = new MutationObserver(() => setDark(root.classList.contains('night')))
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [picture])
  useEffect(() => {
    if (!src) return
    const ctrl = new AbortController()
    let blobUrl = ''
    setUrl('')
    request('github/' + id + '/image', { src }, ctrl.signal)
      .then((response) => response.blob())
      .then((blob) => {
        if (!ctrl.signal.aborted) {
          blobUrl = URL.createObjectURL(blob)
          setUrl(blobUrl)
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setUrl('')
      })
    return () => {
      ctrl.abort()
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [id, src])
  return url ? (
    <img alt={alt} src={url} width={width > 0 ? width : undefined} />
  ) : (
    <span className="ghAlt">{alt}</span>
  )
}

function anchor(text: string) {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

function outside(href: string, project: Project) {
  try {
    if (/^[a-z][\w+.-]*:/i.test(href)) {
      const parsed = new URL(href)
      if (/^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password) return parsed.href
    } else if (project.repo && !href.startsWith('//') && !href.includes('\\')) {
      const path = new URL(href, 'https://repo.invalid/' + project.readmePath)
      return (
        'https://github.com/' +
        project.repo +
        '/blob/' +
        (project.branch || 'HEAD') +
        path.pathname +
        path.search +
        path.hash
      )
    }
  } catch {
    /* Invalid URLs stay plain text. */
  }
  return ''
}

export default function RepositoryDocument({
  project,
  license,
}: {
  project: Project
  license: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const tree = useMemo(() => {
    if (project.readme.length > 200000) return null
    try {
      // Parse in an inert template only. Its nodes and raw HTML are never mounted.
      const template = document.createElement('template')
      template.innerHTML = marked.parse(project.readme, { async: false, gfm: true })
      return template.content
    } catch {
      return null
    }
  }, [project.readme])

  function link(el: Element, key: number, children: ReactNode[]) {
    const href = el.getAttribute('href')?.trim() || ''
    const id = el.getAttribute('id')
    if (!href && id)
      return (
        <span key={key} data-heading={id.toLowerCase()}>
          {children}
        </span>
      )
    if (!href) return children
    const file = href.replace(/^\.\//, '')
    let follow: () => void
    if (/^licen[cs]e(?:\.md|\.txt)?$/i.test(file)) follow = license
    else if (/^(?:readme\.md)?(?:#.*)?$/i.test(file)) {
      follow = () => {
        const fragment = file.split('#')[1]
        if (!fragment) return root.current?.scrollIntoView()
        let target = fragment
        try {
          target = decodeURIComponent(fragment)
        } catch {
          return
        }
        const headings = root.current?.querySelectorAll<HTMLElement>('[data-heading]') || []
        Array.from(headings)
          .find((h) => h.dataset.heading === target.toLowerCase())
          ?.scrollIntoView()
      }
    } else {
      const url = outside(file, project)
      if (!url) return children
      follow = () => void api('github/' + project.id + '/open', { kind: 'link', url }).catch(report)
    }
    return (
      <a
        key={key}
        title={href}
        role="link"
        tabIndex={0}
        onClick={follow}
        onKeyDown={(e) => {
          if (e.key === 'Enter') follow()
        }}
      >
        {children}
      </a>
    )
  }

  // Rebuild only supported elements and explicitly validated attributes in React.
  function render(parent: Node, depth = 0): ReactNode[] {
    if (depth > 48) return []
    return Array.from(parent.childNodes, (node, key): ReactNode => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent
      if (!(node instanceof Element) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return null
      const tag = node.localName
      if (tag === 'img') return <Picture key={key} id={project.id} image={node} />
      if (tag === 'picture') return render(node, depth + 1)
      if (tag === 'a') return link(node, key, render(node, depth + 1))
      if (!tags.has(tag)) return null
      if (tag === 'hr' || tag === 'br') return createElement(tag, { key })
      const align = node.getAttribute('align') || ''
      const width = node.getAttribute('width') || ''
      return createElement(
        tag,
        {
          key,
          'data-heading': /^h[1-6]$/.test(tag) ? anchor(node.textContent || '') : undefined,
          align: /^(left|center|right)$/i.test(align) ? align : undefined,
          width: /^(td|th)$/.test(tag) && /^\d{1,3}%$/.test(width) ? width : undefined,
        },
        render(node, depth + 1),
      )
    })
  }
  return tree ? (
    <div className="ghMarkdown" ref={root}>
      {render(tree)}
    </div>
  ) : (
    <pre>{project.readme}</pre>
  )
}
