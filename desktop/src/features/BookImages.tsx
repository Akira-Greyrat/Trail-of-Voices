import { useRef, useState } from 'react'
import type { Line } from './bookScript'
import { EbookImage } from './EbookImport'
import { Sheet } from './VoiceForm'
import { Button, Icon } from '../components/ui'
import { api } from '../services/api'

export type Picture = { after: string; image: string }
export type Artwork = { pictures: Picture[]; cover: string }

function Preview({ book, name }: { book: string; name: string }) {
  return name.startsWith('data:') ? (
    <img src={name} alt="待保存图片" />
  ) : (
    <EbookImage book={book} name={name} />
  )
}

export function ArtStrip({ book, items, edit }: { book: string; items?: Picture[]; edit: () => void }) {
  if (!items?.length) return null
  return (
    <button className="artStrip" onClick={edit} title="编辑图片和位置">
      {items.slice(0, 4).map((x, i) => (
        <Preview key={i} name={x.image} book={book} />
      ))}
      <span>
        {items[0].after ? '句后插图' : '章首插图'} · {items.length} 张
      </span>
    </button>
  )
}

function read(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(Error('读取失败，请重新选择图片'))
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(file)
  })
}

export function BookImages({
  book,
  lines,
  images,
  initial,
  dirty,
  close,
  save,
}: {
  book: string
  lines: Line[]
  images: Artwork
  initial: string
  dirty: boolean
  close: () => void
  save: (art: Artwork) => Promise<void>
}) {
  const [pictures, set] = useState(images.pictures)
  const [cover, change] = useState(images.cover)
  const [after, anchor] = useState(initial)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const front = useRef<HTMLInputElement>(null)
  const [target, index] = useState<number | undefined>(() => {
    const found = images.pictures.findIndex((x) => x.after === initial)
    return found < 0 ? undefined : found
  })
  const ord = new Map(lines.map((x, i) => [x.id, i + 1]))
  const number = (id: string) => ord.get(id) || 0
  const ordered = pictures.map((p, i) => ({ ...p, i })).sort((a, b) => number(a.after) - number(b.after))
  const options = [{ id: '', text: '章首' }, ...lines].map((x, i) => (
    <option key={x.id} value={x.id}>
      {i ? '第 ' + i + ' 句后 · ' + x.text.slice(0, 25) : '章首'}
    </option>
  ))
  async function pick(files: File[], isCover = false) {
    if (!files.length || busy) return
    wait(true)
    fail('')
    try {
      if (files.some((f) => !/^image\/(jpeg|png|gif|webp)$/.test(f.type) || f.size > 24 * 1024 ** 2))
        throw Error('请选择不超过 24 MB 的 JPEG、PNG、GIF 或 WebP 图片')
      if (files.reduce((n, x) => n + x.size, 0) > 96 * 1024 ** 2)
        throw Error('每批图片不能超过 96 MB，请分批保存')
      if (isCover) change(await read(files[0]))
      else {
        const added = await Promise.all(files.map(read))
        set((old) => [...old, ...added.map((image) => ({ image, after }))])
        index(pictures.length)
      }
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  function move(i: number, j: number) {
    const next = pictures.slice()
    ;[next[i], next[j]] = [next[j], next[i]]
    set(next)
    index(j)
  }
  const current = target === undefined ? undefined : pictures[target]
  const same = ordered.filter((x) => x.after === current?.after)
  const pos = same.findIndex((x) => x.i === target)
  return (
    <Sheet
      title="封面与插图"
      close={() => {
        if (!busy) close()
      }}
    >
      <div
        className="artEditor"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          void pick(Array.from(e.dataTransfer.files))
        }}
      >
        <div className="artFront">
          <div>{cover ? <Preview book={book} name={cover} /> : <Icon name="book" />}</div>
          <div>
            <b>书籍封面</b>
            <small>全书共用，显示在阅读书架上</small>
          </div>
          <input
            type="file"
            hidden
            ref={front}
            accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={(e) => {
              void pick(Array.from(e.target.files || []), true)
              e.target.value = ''
            }}
          />
          <Button
            icon="folder"
            title="打开图片所在目录"
            aria-label="打开图片所在目录"
            disabled={busy}
            onClick={async () => {
              fail('')
              try {
                await api('books/' + book + '/folder', { images: true })
              } catch (e) {
                fail((e as Error).message)
              }
            }}
          />
          <Button disabled={busy} onClick={() => front.current?.click()}>
            {cover ? '更换封面' : '添加封面'}
          </Button>
          {cover && (
            <Button disabled={busy} icon="trash" aria-label="移除封面" onClick={() => change('')} />
          )}
        </div>
        <b>本章插图 · {pictures.length} 张</b>
        <div className="artInsert">
          <select
            aria-label="插入位置"
            disabled={busy}
            value={after}
            onChange={(e) => anchor(e.target.value)}
          >
            {options}
          </select>
          <input
            type="file"
            hidden
            multiple
            ref={input}
            accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={(e) => {
              void pick(Array.from(e.target.files || []))
              e.target.value = ''
            }}
          />
          <Button icon="plus" disabled={busy} onClick={() => input.current?.click()}>
            添加图片
          </Button>
        </div>
        <small>可多选或拖入图片，按顺序插入所选位置。插图不参与配音。</small>
        {!!ordered.length && (
          <div className="artThumbs">
            {ordered.map(({ i, image, after }) => (
              <button key={i} disabled={busy} aria-pressed={target === i} onClick={() => index(i)}>
                <Preview name={image} book={book} />
                <small>{after ? '第 ' + number(after) + ' 句后' : '章首'}</small>
              </button>
            ))}
          </div>
        )}
        {current && target !== undefined && (
          <div className="artEdit">
            <Preview book={book} name={current.image} />
            <div>
              <label>
                图片位置
                <select
                  aria-label="图片位置"
                  value={current.after}
                  disabled={busy}
                  onChange={(e) =>
                    set(
                      pictures.map((pic, i) => (i === target ? { ...pic, after: e.target.value } : pic)),
                    )
                  }
                >
                  {options}
                </select>
              </label>
              <div className="actions">
                {same.length > 1 && (
                  <>
                    <Button disabled={busy || pos < 1} onClick={() => move(target, same[pos - 1].i)}>
                      前移
                    </Button>
                    <Button
                      disabled={busy || pos + 1 === same.length}
                      onClick={() => move(target, same[pos + 1].i)}
                    >
                      后移
                    </Button>
                  </>
                )}
                <Button disabled={busy} onClick={() => change(current.image)}>
                  设为封面
                </Button>
                <Button
                  disabled={busy}
                  icon="trash"
                  onClick={() => {
                    set(pictures.filter((_, i) => i !== target))
                    index(undefined)
                  }}
                >
                  移除插图
                </Button>
              </div>
            </div>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            className="primary"
            disabled={busy}
            onClick={async () => {
              wait(true)
              try {
                await save({ pictures, cover })
                close()
              } catch (e) {
                fail((e as Error).message)
                wait(false)
              }
            }}
          >
            {dirty ? '保存图片与剧本修改' : '保存图片'}
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
