import { useState, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '../components/ui'
import { api, invalidate } from '../services/api'
import { Sheet } from './VoiceForm'
import { EbookImage } from './EbookImport'
import type { ShelfBook, Page } from './Reader'

export type Location = { chapter: string; line: string; offset: number; label: string; id?: string }

export function Locations({ book, enter }: { book: ShelfBook; enter: (target: Location) => void }) {
  const path = 'shelf/' + book.id + '/locations'
  const marks = useQuery({ queryKey: [path], queryFn: () => api<Location[]>(path, {}), staleTime: 0 })
  const [hits, results] = useState<Location[]>()
  const [term, input] = useState('')
  const [error, fail] = useState('')
  const seq = useRef(0)
  async function search() {
    const id = ++seq.current
    fail('')
    try {
      const rows = await api<Location[]>(path, { query: term.trim() })
      if (seq.current === id) results(rows)
    } catch (e) {
      if (seq.current === id) fail((e as Error).message)
    }
  }
  return (
    <details className="shelfLocations">
      <summary>书签 {marks.data?.length || 0}　·　搜索正文</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (term.trim()) void search()
        }}
      >
        <input
          type="search"
          aria-label="搜索正文"
          placeholder="输入关键词搜索全书"
          maxLength={128}
          value={term}
          onChange={(e) => {
            seq.current++
            input(e.target.value)
            results(undefined)
          }}
        />
        <Button type="submit" disabled={!term.trim()}>
          搜索正文
        </Button>
        {hits && (
          <Button
            type="button"
            onClick={() => {
              input('')
              results(undefined)
            }}
          >
            返回书签
          </Button>
        )}
      </form>
      {hits && <small>{hits.length === 100 ? '显示前 100 条' : hits.length + ' 条结果'}</small>}
      {error && <p role="alert">{error}</p>}
      {!hits && !marks.data?.length && <p>在阅读设置中添加书签，方便下次回到原处。</p>}
      <div>
        {(hits || marks.data || []).map((m, i) => (
          <div key={m.id || i}>
            <button onClick={() => enter(m)}>
              <small>{book.chapters.find((x) => x.id === m.chapter)?.title}</small>
              {m.label}
            </button>
            {m.id && (
              <Button
                icon="trash"
                aria-label="删除书签"
                onClick={async () => {
                  try {
                    await api(path, { remove: m.id })
                    await marks.refetch()
                  } catch (e) {
                    fail((e as Error).message)
                  }
                }}
              />
            )}
          </div>
        ))}
      </div>
    </details>
  )
}

export function Bookmark({
  page,
  point,
}: {
  page: Page
  point: () => { index: number; offset: number }
}) {
  const [note, change] = useState('')
  const [message, show] = useState('')
  async function add() {
    const { index, offset } = point()
    const row = page.lines[index]
    const label =
      note.trim() || row.text.slice(offset, offset + 40).trim() || row.text.slice(0, 40).trim() || '插图'
    const path = 'shelf/' + page.book + '/locations'
    try {
      await api(path, { add: { chapter: page.chapter, line: row.id, offset, label } })
      change('')
      show('书签已保存')
      void invalidate(path)
    } catch (e) {
      show((e as Error).message)
    }
  }
  return (
    <details className="addMark">
      <summary>添加书签</summary>
      <div className="line">
        <input
          value={note}
          placeholder="备注（可选）"
          maxLength={120}
          onChange={(e) => {
            change(e.target.value)
            show('')
          }}
        />
        <Button onClick={add}>保存书签</Button>
      </div>
      <small role="status">{message}</small>
    </details>
  )
}

export function ShelfEditor({ book, close }: { book: ShelfBook; close: () => void }) {
  const [title, setTitle] = useState(book.title)
  const [author, setAuthor] = useState(book.author || '')
  const [description, describe] = useState(book.description || '')
  const [tags, tag] = useState(book.tags?.join('，') || '')
  const [favorite, star] = useState(!!book.favorite)
  const [finished, finish] = useState(!!book.finished)
  const [cover, replace] = useState<string>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  async function save() {
    wait(true)
    try {
      await api((book.format ? 'ebooks/' : 'books/') + book.id + '/metadata', {
        revision: book.revision,
        title,
        author,
        description,
        tags: tags
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean),
        favorite,
        finished,
        coverData: cover?.split(',').pop(),
      })
      await invalidate(book.format ? 'ebooks' : 'books')
      close()
    } catch (e) {
      fail((e as Error).message)
      wait(false)
    }
  }
  return (
    <Sheet
      title="编辑书籍信息"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="line shelfCoverEdit">
        <span className="rCover">
          {cover === undefined && book.cover ? (
            <EbookImage book={book.id} name={book.cover} />
          ) : cover ? (
            <img src={cover} alt="新封面" />
          ) : (
            '封面'
          )}
        </span>
        <input
          type="file"
          hidden
          ref={picker}
          accept="image/png,image/jpeg,image/gif,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (!file) return
            e.target.value = ''
            if (file.size > 24 * 1024 * 1024) return fail('封面不能超过 24 MB')
            const reader = new FileReader()
            wait(true)
            fail('')
            reader.onload = () => replace(String(reader.result))
            reader.onerror = () => fail('无法读取封面')
            reader.onloadend = () => wait(false)
            reader.readAsDataURL(file)
          }}
        />
        <Button disabled={busy} onClick={() => picker.current?.click()}>
          更换封面
        </Button>
        {(cover ?? book.cover) && (
          <Button disabled={busy} className="plain" onClick={() => replace('')}>
            移除封面
          </Button>
        )}
      </div>
      <label>
        书名
        <input
          aria-label="书名"
          maxLength={book.format ? 160 : 80}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        作者
        <input maxLength={160} value={author} onChange={(e) => setAuthor(e.target.value)} />
      </label>
      <label>
        标签
        <input placeholder="用逗号分隔" value={tags} onChange={(e) => tag(e.target.value)} />
      </label>
      <label>
        简介
        <textarea
          maxLength={2000}
          rows={3}
          value={description}
          onChange={(e) => describe(e.target.value)}
        />
      </label>
      <div className="line">
        <Button
          aria-pressed={favorite}
          className={favorite ? 'primary' : ''}
          onClick={() => star(!favorite)}
        >
          {favorite ? '★ 已收藏' : '☆ 收藏'}
        </Button>
        <Button
          aria-pressed={finished}
          className={finished ? 'primary' : ''}
          onClick={() => finish(!finished)}
        >
          {finished ? '已读完' : '标为已读完'}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <Button disabled={busy} onClick={close}>
          取消
        </Button>
        <Button className="primary" disabled={busy || !title.trim()} onClick={save}>
          保存
        </Button>
      </div>
    </Sheet>
  )
}
