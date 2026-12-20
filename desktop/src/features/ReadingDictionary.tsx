import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, choose, endpoint, size } from '../services/api'
import { ask } from '../components/Decision'
import { Button, Line, Panel, Meter, ErrorView } from '../components/ui'
import './readingDictionary.css'

type Status = {
  active: null | { title: string; digest: string; entries: number; size: number; official: boolean }
  cached: boolean
  job: { running: boolean; message: string; error?: boolean; done: number; total: number }
}
type Entry = { word: string; reading: string; meaning: string }
type Lookup = { installed: boolean; results: Entry[] }

export function useLookup(word: string, revision = '') {
  return useQuery({
    queryKey: ['dictionary/lookup', word, revision],
    enabled: !!word && word.length <= 128,
    queryFn: ({ signal }) => api<Lookup>('dictionary/lookup', { word }, signal),
    staleTime: 0,
    gcTime: 0,
  })
}

export function Definitions({
  lookup,
  custom = false,
}: {
  lookup: ReturnType<typeof useLookup>
  custom?: boolean
}) {
  const { data, isError } = lookup
  if (isError) return <small role="alert">词库查询失败，请检查首页的词典配置。</small>
  if (!data) return <small>正在查词…</small>
  if (!data.installed) return <small>在「首页 → 词典」添加日中词库后可查中文释义。</small>
  if (!data.results.length)
    return <small>{custom ? '暂无中文释义' : '未查到词条，可缩短选词或尝试原形。'}</small>
  return (
    <div className="dictionaryResults" aria-label="日中词典">
      {data.results.map(({ word, reading, meaning }, i) => (
        <div key={i}>
          <strong lang="ja">{word}</strong>
          {reading !== word && <span lang="ja">{reading}</span>}
          <p>{meaning}</p>
        </div>
      ))}
    </div>
  )
}

function Trial({ digest }: { digest: string }) {
  const [text, setText] = useState('')
  const [word, search] = useState('')
  const lookup = useLookup(word, digest)
  return (
    <Panel title="试查词条">
      <form
        className="dictionarySearch"
        onSubmit={(e) => {
          e.preventDefault()
          search(text.trim())
        }}
      >
        <input
          type="search"
          aria-label="日语单词或假名"
          value={text}
          maxLength={128}
          placeholder="输入日语单词或假名，如 雨、あめ"
          onChange={(e) => {
            setText(e.target.value)
            if (e.target.value.trim() !== word) search('')
          }}
        />
        <button type="submit" disabled={!text.trim()}>
          查词
        </button>
      </form>
      {word && <Definitions lookup={lookup} />}
    </Panel>
  )
}

export function DictionaryHome() {
  const { data, error, refetch } = useQuery({
    ...endpoint<Status>('dictionary'),
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.job.running ? 500 : false),
  })
  if (error) return <ErrorView error={error} />
  if (!data) return <p>正在检查本地词库…</p>
  const { active, job, cached } = data
  async function start(action: 'download' | 'import' | 'cancel') {
    const path = action === 'import' ? await choose('dictionary') : ''
    if (action === 'import' && !path) return
    if (
      action !== 'cancel' &&
      active &&
      !(await ask('新词库导入成功后将替换当前查词索引。原始 ZIP 和自定义发音词典会保留。', {
        title: '更换日中词库？',
        accept: '继续',
      }))
    )
      return
    await api('dictionary/' + action, { path })
    await refetch()
  }
  return (
    <div className="dictionaryHome">
      <section className="box banner">
        <Line
          title={active ? '日中词库已就绪' : '日中词库 · 可选'}
          ok={!!active}
          info={
            active ? (
              <span className="dictionaryMeta">
                <span>{active.title}</span>
                <span>{active.entries.toLocaleString()} 条</span>
                <span>索引 {size(active.size)}</span>
              </span>
            ) : (
              '阅读时选中日文并右键，查看假名读音和中文释义。'
            )
          }
        >
          <Button icon="folder" onClick={() => api('dictionary/open', {})}>
            打开词库目录
          </Button>
          <Button icon="file" disabled={job.running} onClick={() => start('import')}>
            导入 ZIP
          </Button>
          {!active?.official && (
            <Button
              className="primary"
              icon="download"
              disabled={job.running}
              onClick={() => start('download')}
            >
              {cached ? '使用已下载词库' : '下载词库 · 35 MiB'}
            </Button>
          )}
        </Line>
        {job.running ? (
          <div className="dictionaryProgress">
            <div>
              <span>{job.message}</span>
              <Button onClick={() => start('cancel')}>取消</Button>
            </div>
            <Meter label="词库进度" value={job.total ? (job.done / job.total) * 100 : undefined} />
          </div>
        ) : (
          job.message && <p role={job.error ? 'alert' : 'status'}>{job.message}</p>
        )}
      </section>
      {active && <Trial key={active.digest} digest={active.digest} />}
      <Panel title="词库来源">
        <Line
          title="Jitendex 日中辞典 · 简体中文"
          info="非官方中文译本，由模型翻译和校订，部分释义可能有误。下载后自动建立本地索引，压缩包和索引共约 76 MiB。"
        />
        <Line
          title="本地导入"
          info="支持单本 Yomitan 日中词典 ZIP（格式 2 或 3），无需解压。每次启用一本词典，更换时保留原始文件。"
        />
      </Panel>
      <small>查词在本地完成，不会上传选文。配音时仍使用「发音词典」中的本书和全局读音。</small>
    </div>
  )
}
