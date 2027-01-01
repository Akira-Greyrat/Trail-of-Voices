import { useState } from 'react'
import { Button, Toggle } from '../components/ui'
import { api, choose, invalidate } from '../services/api'
import type { RvcModel } from '../services/types'
import { Sheet } from './VoiceForm'
import { fileName } from './RvcProfile'

type Item = { source: string; path?: string }
type Result = { item: Item; error?: string; label: string }

export function RvcPackages({
  models,
  initial,
  close,
  select,
}: {
  models: RvcModel[]
  initial?: string
  close: () => void
  select: (model: string) => void
}) {
  const [selected, setSelected] = useState(initial ? [initial] : [])
  const [sample, include] = useState(true)
  const [progress, setProgress] = useState('')
  const [results, setResults] = useState<Result[]>([])
  const [importing, setImporting] = useState(false)
  const available = models.filter((m) => m.exists && m.indexOk)
  const failed = results.filter((x) => x.error)
  async function run(items: Item[], reading: boolean, retry = false) {
    if (!items.length) return
    setImporting(reading)
    const rows = retry ? results.filter((x) => !x.error) : []
    setResults(rows)
    const added: string[] = []
    try {
      for (const item of items) {
        setProgress(
          (reading ? '导入' : '导出') +
            '中 · ' +
            (rows.length + 1) +
            ' / ' +
            (items.length + (retry ? results.length - failed.length : 0)),
        )
        try {
          const out = await api<{ name: string; path?: string; model?: string }>(
            'rvc/packages/' + (reading ? 'import' : 'export'),
            reading ? { path: item.source } : { model: item.source, path: item.path, reference: sample },
          )
          if (out.model) added.push(out.model)
          rows.push({ item, label: out.path || out.name })
        } catch (e) {
          rows.push({
            item,
            label: models.find((m) => m.model === item.source)?.name || fileName(item.source),
            error: e instanceof Error ? e.message : String(e),
          })
        }
        setResults([...rows])
      }
      if (added.length) {
        await invalidate('rvc/info', 'cover/info')
        select(added[0])
      }
    } finally {
      setProgress('')
    }
  }
  return (
    <Sheet
      title="RVC 音色包"
      close={() => {
        if (!progress) close()
      }}
    >
      <div className="rvcPacks">
        <div className="sectionhead">
          <b>从本地导入</b>
          <Button
            disabled={!!progress}
            icon="folder"
            onClick={async () => {
              const files = await api<string[]>('choose', { kind: 'rvcPacks' })
              if (files?.length)
                await run(
                  files.map((source) => ({ source })),
                  true,
                )
            }}
          >
            选择音色包
          </Button>
        </div>
        <small>仅导入可信来源的音色包。文件会复制到应用数据目录，同名音色将自动编号。</small>
        {!!models.length && (
          <>
            <div className="sectionhead">
              <b>导出音色 · 已选 {selected.length}</b>
              <Button
                className="plain"
                disabled={!!progress || !available.length}
                onClick={() =>
                  setSelected(selected.length === available.length ? [] : available.map((m) => m.model))
                }
              >
                {selected.length === available.length ? '取消全选' : '全选'}
              </Button>
            </div>
            <small>每个音色单独保存为 ZIP，包含当前权重、关联索引、分组和预设。</small>
            <div className="rvcPackList">
              {models.map((m) => (
                <label key={m.model} className="adapterOption" title={m.model}>
                  <input
                    type="checkbox"
                    checked={selected.includes(m.model)}
                    disabled={!!progress || !m.exists || !m.indexOk}
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? [...selected, m.model]
                          : selected.filter((v) => v !== m.model),
                      )
                    }
                  />
                  <span>{m.name}</span>
                  <small>
                    {!m.exists
                      ? '缺少模型'
                      : !m.indexOk
                        ? '缺少索引'
                        : [m.index ? '有索引' : '无索引', m.reference ? '有录音' : '']
                            .filter(Boolean)
                            .join(' · ')}
                  </small>
                </label>
              ))}
            </div>
            <Toggle
              label="包含已附参考录音"
              value={sample}
              onChange={(v) => {
                if (!progress) include(v)
              }}
            />
          </>
        )}
        <div aria-live="polite">
          {progress ||
            (!!results.length && (
              <b>
                {importing ? '导入' : '导出'}成功 {results.length - failed.length} 项 · 失败{' '}
                {failed.length} 项
              </b>
            ))}
          {results.map(({ label, error, item }) => (
            <small key={item.source} role={error ? 'alert' : undefined}>
              {label}
              {error && ' · ' + error}
            </small>
          ))}
        </div>
      </div>
      <div className="actions">
        {!!failed.length && (
          <Button
            disabled={!!progress}
            onClick={() =>
              run(
                failed.map((r) => r.item),
                importing,
                true,
              )
            }
          >
            重试失败项
          </Button>
        )}
        <Button disabled={!!progress} onClick={close}>
          关闭
        </Button>
        {!!models.length && (
          <Button
            className="primary"
            disabled={!!progress || !selected.length}
            onClick={async () => {
              const path = await choose('out')
              if (path)
                await run(
                  selected.map((source) => ({ source, path })),
                  false,
                )
            }}
          >
            导出所选音色
          </Button>
        )}
      </div>
    </Sheet>
  )
}
