import { useEffect, useState, useRef } from 'react'
import { Sheet } from './VoiceForm'
import { Button } from '../components/ui'
import { request, token, size } from '../services/api'
import { notify } from '../stores/workspace'

const encodings = [
  ['utf-8-sig', 'UTF-8'],
  ['gb18030', 'GBK / GB18030'],
  ['cp932', '日文 Shift-JIS'],
  ['big5', '繁体 Big5'],
  ['utf-16-le', 'UTF-16 LE'],
  ['utf-16-be', 'UTF-16 BE'],
]
function decode(bytes: Uint8Array, key: string) {
  const name = key === 'utf-8-sig' ? 'utf-8' : key === 'cp932' ? 'shift_jis' : key
  return new TextDecoder(name, { fatal: true }).decode(bytes, { stream: true })
}
function detect(bytes: Uint8Array) {
  if (bytes[0] === 255 && bytes[1] === 254) return 'utf-16-le'
  if (bytes[0] === 254 && bytes[1] === 255) return 'utf-16-be'
  let best = 'gb18030',
    score = -Infinity
  for (const [key] of encodings.slice(0, 4)) {
    try {
      const text = decode(bytes, key)
      if (key === 'utf-8-sig') return key
      const points =
        (text.match(/[ぁ-ゖァ-ヺ的了是在我不他她這这有就也人和説說]/g)?.length ?? 0) -
        (text.match(/[ｦ-ﾟ\uE000-\uF8FF]/g)?.length ?? 0)
      if (points > score) {
        score = points
        best = key
      }
    } catch {
      continue
    }
  }
  return best
}

export function EbookImage({ book, name }: { book: string; name: string }) {
  const ref = useRef<HTMLImageElement>(null)
  const [src, set] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    let url = ''
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        request(
          (book.length === 32 ? 'ebooks/' : 'books/') + book + '/image/' + name,
          undefined,
          controller.signal,
        )
          .then((r) => r.blob())
          .then((blob) => {
            if (!controller.signal.aborted) {
              url = URL.createObjectURL(blob)
              set(url)
            }
          })
          .catch(() => {})
      },
      { rootMargin: '600px' },
    )
    observer.observe(ref.current!)
    return () => {
      observer.disconnect()
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [book, name])
  return <img ref={ref} src={src} alt="" decoding="async" />
}

export function EbookImport({
  files,
  close,
  done,
}: {
  files: File[]
  close: () => void
  done: () => Promise<void>
}) {
  const [current, select] = useState(0)
  const [options, set] = useState<
    Record<number, { encoding: string; pattern: string; preview: string }>
  >({})
  const [progress, show] = useState('')
  const [errors, fail] = useState<string[]>([])
  const [finished, finish] = useState(false)
  const file = files[current],
    txt = /\.txt$/i.test(file.name)
  const option = options[current]
  useEffect(() => {
    let stopped = false
    async function preview() {
      for (const [i, f] of files.entries()) {
        if (!/\.txt$/i.test(f.name)) continue
        const bytes = new Uint8Array(await f.slice(0, 65536).arrayBuffer())
        if (stopped) return
        const encoding = detect(bytes)
        const preview = sample(bytes, encoding)
        set((old) => ({ ...old, [i]: { encoding, preview, pattern: '' } }))
      }
    }
    preview().catch(() => fail(['无法读取文件，请重新选择。']))
    return () => {
      stopped = true
    }
  }, [files])
  function sample(bytes: Uint8Array, key: string) {
    try {
      return decode(bytes, key).slice(0, 2500)
    } catch {
      return '无法解码，请更换编码。'
    }
  }
  async function changeEncoding(encoding: string) {
    const bytes = new Uint8Array(await file.slice(0, 65536).arrayBuffer())
    set((old) => ({
      ...old,
      [current]: { ...old[current], encoding, preview: sample(bytes, encoding) },
    }))
  }
  async function submit() {
    const issues: string[] = []
    let added = 0,
      skipped = 0
    for (const [i, f] of files.entries()) {
      show('正在导入 ' + (i + 1) + ' / ' + files.length + ' · ' + f.name)
      const kind = f.name.split('.').pop()!.toLowerCase()
      try {
        if (f.size > (kind === 'txt' ? 32 : 160) * 1024 ** 2)
          throw Error('文件超过 ' + (kind === 'txt' ? 32 : 160) + ' MB')
        const params = new URLSearchParams({
          kind,
          title: f.name.replace(/\.[^.]+$/, ''),
          encoding: options[i]?.encoding ?? 'utf-8-sig',
          pattern: options[i]?.pattern ?? '',
        })
        const result = await fetch('/api/ebooks/import?' + params, {
          method: 'POST',
          headers: { authorization: token, 'Content-Type': 'application/octet-stream' },
          body: f,
        })
        const data = await result.json()
        if (!result.ok) throw Error(data.detail || '导入失败')
        if (data.existing) skipped++
        else added++
      } catch (e) {
        issues.push(f.name + ' · ' + (e instanceof Error ? e.message : String(e)))
      }
    }
    await done()
    show('')
    notify('已导入 ' + added + ' 本' + (skipped ? '，跳过 ' + skipped + ' 本重复书籍' : ''))
    if (issues.length) {
      fail(issues)
      finish(true)
    } else close()
  }
  return (
    <Sheet
      title={'导入书籍 · ' + files.length + ' 本'}
      close={() => {
        if (!progress) close()
      }}
    >
      {errors.map((msg, i) => (
        <p key={i} role="alert">
          {msg}
        </p>
      ))}
      {finished ? (
        <Button onClick={close}>完成</Button>
      ) : (
        <>
          <select
            aria-label="预览文件"
            value={current}
            disabled={!!progress}
            onChange={(e) => select(Number(e.target.value))}
          >
            {files.map((f, i) => (
              <option value={i} key={i}>
                {f.name}　{size(f.size)}
              </option>
            ))}
          </select>
          {txt && option ? (
            <>
              <label>
                文本编码
                <select
                  value={option.encoding}
                  disabled={!!progress}
                  onChange={(e) => changeEncoding(e.target.value)}
                >
                  {encodings.map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                分章规则
                <input
                  maxLength={48}
                  disabled={!!progress}
                  value={option.pattern}
                  placeholder="自动识别章节标题"
                  onChange={(e) =>
                    set({ ...options, [current]: { ...option, pattern: e.target.value } })
                  }
                />
              </label>
              <small>
                可填写标题前缀，或用 {'{n}'} 匹配数字，例如「第{'{n}'}話」。留空自动分章。
              </small>
              <label>
                正文预览
                <textarea readOnly rows={8} value={option.preview} />
              </label>
              <small>文字乱码时请切换编码。批量导入可在上方逐本选择。</small>
            </>
          ) : (
            <small>
              {txt
                ? '正在读取…'
                : '将提取目录、正文、封面和插图，保留日语振假名。仅支持未加密的流式 EPUB。'}
            </small>
          )}
          {progress && <p role="status">{progress}</p>}
          <Button
            className="primary"
            disabled={!!progress || files.some((f, i) => /\.txt$/i.test(f.name) && !options[i])}
            onClick={submit}
          >
            导入书架
          </Button>
        </>
      )}
    </Sheet>
  )
}
