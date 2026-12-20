import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Icon } from '../components/ui'
import { api, endpoint } from '../services/api'

type Item = {
  id: string
  path: string
  group: string
  label: string
  bytes: number
  files: number
  shared: boolean
  parts: Record<string, number>
}
const overview = endpoint<{ rows: Item[]; skipped: number }>('storage/overview')
const colors = [
  'var(--brand)',
  '#5688c4',
  '#c18b44',
  '#8973c2',
  '#549ca0',
  '#ba7585',
  '#87a74c',
  '#9995b2',
  '#617d92',
  '#b98268',
]
function size(n: number) {
  const i = Math.max(0, Math.min(4, Math.floor(Math.log2(n || 1) / 10)))
  return Number((n / 1024 ** i).toFixed(2)) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i]
}
const sum = (rows: Item[]) => rows.reduce((a, r) => a + r.bytes, 0)

function StorageRow({ row: r }: { row: Item }) {
  return (
    <div className="spaceRow">
      <div>
        <b>{r.label}</b> {r.shared && <span className="spaceExternal">外部复用</span>}
        <small className="spacePath">{r.path}</small>
        {Object.keys(r.parts).length > 0 && (
          <small>
            {Object.entries(r.parts)
              .map(([label, n]) => label + ' ' + size(n))
              .join('　')}
          </small>
        )}
      </div>
      <span title={r.files + ' 个文件'}>{size(r.bytes)}</span>
      <Button
        icon="folder"
        className="plain"
        aria-label={'打开所在目录 ' + r.label}
        title="打开所在目录"
        onClick={() => api('storage/open', { id: r.id })}
      />
    </div>
  )
}

function Group({
  name,
  rows,
  color,
  filtering,
}: {
  name: string
  rows: Item[]
  color: string
  filtering: boolean
}) {
  const [expanded, toggle] = useState(false)
  const [limit, show] = useState(40)
  const [collapsedFilter, setCollapsedFilter] = useState(false)
  const open = filtering ? !collapsedFilter : expanded
  return (
    <div className="spaceGroup">
      <button
        className="spaceGroupHead"
        aria-expanded={open}
        onClick={() => (filtering ? setCollapsedFilter(!collapsedFilter) : toggle(!expanded))}
      >
        <i style={{ background: color }} />
        <b>{name}</b>
        <small>{rows.length} 项</small>
        <span>{size(sum(rows))}</span>
        <Icon name="next" />
      </button>
      {open && (
        <>
          {rows.slice(0, limit).map((r) => (
            <StorageRow row={r} key={r.id} />
          ))}
          {rows.length > limit && (
            <Button className="plain" onClick={() => show(limit + 40)}>
              显示更多 · 剩余 {rows.length - limit} 项
            </Button>
          )}
        </>
      )}
    </div>
  )
}

export function SpaceManager({ active }: { active: boolean }) {
  const { data, error, refetch, isFetching, dataUpdatedAt } = useQuery({
    ...overview,
    enabled: active,
    staleTime: 60000,
  })
  const [query, search] = useState('')
  const [scope, choose] = useState('全部')
  const rows = data?.rows ?? []
  const total = sum(rows)
  const shared = sum(rows.filter((r) => r.shared))
  const needle = query.trim().toLowerCase()
  const groups = Array.from(new Set(rows.map((r) => r.group)))
    .map((name, i) => {
      const items = rows.filter((r) => r.group === name)
      return { name, bytes: sum(items), color: colors[i % colors.length], items }
    })
    .sort((a, b) => b.bytes - a.bytes)
  const matches = groups
    .map((g) => ({
      ...g,
      items: g.items.filter(
        (r) =>
          (scope === '全部' || r.shared === (scope === '外部复用')) &&
          [r.label, r.group, r.path, ...Object.keys(r.parts)].some((s) =>
            s.toLowerCase().includes(needle),
          ),
      ),
    }))
    .filter((g) => g.items.length)
  return (
    <div className="spaceManager box">
      <div className="spaceHeading">
        <b>存储概览</b>
        <small role="status">
          {isFetching
            ? '正在统计…'
            : data
              ? '更新于 ' + new Date(dataUpdatedAt).toLocaleTimeString()
              : ''}
        </small>
        <Button icon="refresh" data-guide="storage" disabled={isFetching} onClick={() => refetch()}>
          {data ? '重新扫描' : '扫描'}
        </Button>
      </div>
      {error && <p role="alert">扫描未完成，请重新扫描。{error.message}</p>}
      {!data && (
        <p>{isFetching ? '正在读取本机文件大小和位置…' : '进入空间管理后自动扫描，也可以手动扫描。'}</p>
      )}
      {data && (
        <>
          <div className="spaceTotals">
            {(
              [
                ['合计', total],
                ['本应用', total - shared],
                ['外部复用', shared],
              ] as const
            ).map(([label, n]) => (
              <div key={label}>
                <small>{label}</small>
                <strong>{size(n)}</strong>
              </div>
            ))}
          </div>
          <div className="spaceBar" aria-hidden="true">
            {groups.map((g) => (
              <i
                key={g.name}
                title={g.name + ' · ' + size(g.bytes)}
                style={{ background: g.color, flexGrow: g.bytes }}
              />
            ))}
          </div>
          <small>
            按文件大小统计。外部复用包括其他软件提供的模型和环境，可能仍在使用。展开分类可查看路径。
          </small>
          {data.skipped > 0 && <p>已跳过 {data.skipped} 个链接或无法读取的位置。</p>}
          <div className="spaceTools">
            <input
              type="search"
              aria-label="搜索存储位置"
              placeholder="搜索名称或路径"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <div>
              {['全部', '本应用', '外部复用'].map((s) => (
                <button key={s} aria-pressed={scope === s} onClick={() => choose(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          {matches.length === 0 && <p>没有符合条件的项目</p>}
          {matches.map((g) => (
            <Group key={g.name} name={g.name} rows={g.items} color={g.color} filtering={!!needle} />
          ))}
        </>
      )}
    </div>
  )
}
