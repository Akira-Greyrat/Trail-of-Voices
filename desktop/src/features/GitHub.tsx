import { SectionTitle } from '../components/SectionTitle'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, choose, client, endpoint, invalidate } from '../services/api'
import { Button, Icon, ErrorView, Choice } from '../components/ui'
import { ask } from '../components/Decision'
import { notify, report } from '../stores/workspace'
import { LanguageBar, languageHint, type Composition } from './LanguageBar'
import './github.css'

const Markdown = lazy(() => import('./RepositoryDocument'))

type Project = {
  tags: string[]
  added: number
  id: string
  builtin: boolean
  repo: string
  path: string
  available: boolean
  name: string
  description: string
  language: string
  composition: Composition | null
  version: string
  kind: string
  checked: number
  license: string
}
type Detail = Project & {
  bundledReadme?: boolean
  bundledLicense?: boolean
  direct: boolean
  branch: string
  readmePath: string
  readme: string
  localReadme: boolean
  licenseText: string
  localLicense: boolean
  warning?: string
}
type Tab = 'README' | '许可'
const list = endpoint<Project[]>('github')
const route = (id: string) => 'github/' + id
const open = (x: Project, kind: string) => api(route(x.id) + '/open', { kind })

function ProjectLink({ x, show }: { x: Project; show: (tab: Tab) => void }) {
  return (
    <div className="aboutLicenses ghLink">
      <span>
        <Button
          title={x.repo ? '在 GitHub 打开 ' + x.repo : '查看本地项目'}
          onClick={() => (x.repo ? open(x, 'repo') : show('README'))}
        >
          <b>{x.name}</b>
        </Button>
        <Button
          title={'查看 ' + x.name + ' 的许可原文'}
          aria-label={x.name + ' 的许可'}
          onClick={() => show('许可')}
        >
          {x.license}
        </Button>
      </span>
    </div>
  )
}

function Folder({ x }: { x: Project }) {
  if (!x.path) return null
  return (
    <Button
      className="plain"
      icon="folder"
      disabled={!x.available}
      aria-label={'打开所在文件夹 · ' + x.name}
      title={(x.available ? '打开所在文件夹' : '文件夹已失效，请重新关联') + '\n' + x.path}
      onClick={() => open(x, 'folder')}
    />
  )
}

function Version({ x }: { x: Project }) {
  if (!x.repo) return <small>仅本地</small>
  if (!x.version) return <small>{x.kind === 'none' ? '暂无发布版本' : '尚未检查版本'}</small>
  return (
    <Button
      className="plain ghVersion"
      title={x.kind === 'tag' ? '在 GitHub 查看标签' : '在 GitHub 查看最新发布'}
      onClick={() => open(x, 'release')}
    >
      {x.kind === 'tag' ? '标签' : '最新版本'} <b>{x.version}</b>
    </Button>
  )
}

const collator = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })
// Chromium's ICU exposes pinyin index boundaries. Without them keep the locale's
// ordering, so unsupported runtimes never assign an arbitrary letter to Han text.
const initials = [...'ABCDEFGHJKLMNOPQRSTWXYZ'].reverse()
const pinyinIndex = collator.compare('\uFDD0S', '声') < 0 && collator.compare('声', '\uFDD0T') < 0
function initial(name: string) {
  const first = Array.from(name.trimStart())[0] ?? ''
  if (pinyinIndex && /\p{Script=Han}/u.test(first))
    return initials.find((letter) => collator.compare(first, '\uFDD0' + letter) >= 0) ?? first
  return /\d/.test(first) ? '0' : first
}
const sorting: [string, string][] = [
  ['latest', '最近添加'],
  ['oldest', '最早添加'],
  ['az', '首字母 A–Z'],
  ['za', '首字母 Z–A'],
]
function tagsFrom(text: string) {
  const unique = new Map<string, string>()
  for (const raw of text.split(/[,，、;；\n]/)) {
    const value = raw.trim()
    if (value && !unique.has(value.toLowerCase())) unique.set(value.toLowerCase(), value)
  }
  return [...unique.values()]
}

function ProjectForm({
  item,
  initial,
  tagsOnly,
  known,
  close,
  saved,
}: {
  item?: Project
  tagsOnly?: boolean
  known: string[]
  initial: string
  close: () => void
  saved: (data: Detail) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [path, setPath] = useState(item?.path || initial)
  const [url, setUrl] = useState(item?.repo ? 'https://github.com/' + item.repo : '')
  const [text, setText] = useState((item?.tags ?? []).join('，'))
  const tags = tagsFrom(text)
  const options = known.filter((t) => !tags.some((tag) => tag.toLowerCase() === t.toLowerCase()))
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="ghDialog" aria-labelledby="ghTitle" onCancel={close}>
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          try {
            if (tagsOnly && item) {
              const updated = await api<{ tags: string[] }>(route(item.id) + '/tags', { tags })
              client.setQueryData<Detail>([route(item.id)], (old) => old && { ...old, ...updated })
              await invalidate('github')
              close()
              return
            }
            const data = await api<Detail>('github/save', { id: item?.id, url, path, tags })
            saved(data)
          } catch (e) {
            fail((e as Error).message)
            setBusy(false)
          }
        }}
      >
        <div className="ghRow">
          <h2 id="ghTitle">
            {tagsOnly ? '编辑标签 · ' + item?.name : item ? '编辑项目关联' : '收藏 GitHub 项目'}
          </h2>
          <Button className="plain" icon="close" aria-label="关闭" onClick={close} />
        </div>
        {!tagsOnly && (
          <>
            <label>
              GitHub 网址
              <input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://github.com/owner/repo"
              />
            </label>
            <label htmlFor="ghPath">本地项目目录</label>
            <div className="ghRow">
              <input
                id="ghPath"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="选择或粘贴文件夹路径"
              />
              <Button
                icon="folder"
                onClick={async () => {
                  const folder = await choose('folder')
                  if (folder) setPath(folder)
                }}
              >
                浏览
              </Button>
            </div>
            <p>至少填写一项。导入 Git 仓库时会识别远程地址，只向 GitHub 查询仓库公开信息。</p>
          </>
        )}
        <label htmlFor="ghTags">项目标签</label>
        <input
          id="ghTags"
          autoFocus={tagsOnly}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="用逗号分隔，例如 音频，开发工具"
        />
        {!!tags.length && (
          <div className="ghTags">
            {tags.map((tag) => (
              <button
                type="button"
                key={tag}
                aria-label={'移除标签 ' + tag}
                onClick={() => setText(tags.filter((t) => t !== tag).join('，'))}
              >
                {tag} ×
              </button>
            ))}
          </div>
        )}
        {!!options.length && (
          <div className="ghTags ghSuggestions" aria-label="已有标签">
            {options.map((t) => (
              <button type="button" key={t} onClick={() => setText([...tags, t].join('，'))}>
                ＋ {t}
              </button>
            ))}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="ghRow ghEnd">
          <Button onClick={close}>取消</Button>
          <button className="primary" disabled={busy || (!tagsOnly && !(path.trim() || url.trim()))}>
            {item ? '保存' : '添加收藏'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function ProjectView({
  id,
  tab,
  show,
  back,
  edit,
}: {
  id: string
  tab: Tab
  show: (tab: Tab) => void
  back: () => void
  edit: (x: Project) => void
}) {
  const path = route(id)
  const {
    data: x,
    error,
    dataUpdatedAt,
    isFetching,
  } = useQuery({
    ...endpoint<Detail>(path),
    refetchOnMount: 'always',
    gcTime: 0,
  })
  const [raw, showRaw] = useState(false)
  const start = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(false)
  const checked = useRef(false)
  useEffect(() => {
    const main = start.current?.closest('main')
    if (!main) return
    const top = main.scrollTop
    main.scrollTop = 0
    return () => {
      main.scrollTop = top
    }
  }, [])
  async function refresh() {
    setBusy(true)
    try {
      const data = await client.fetchQuery({
        queryKey: ['github-refresh', id],
        staleTime: 0,
        gcTime: 0,
        queryFn: () => api<Detail>(path + '/refresh', {}),
      })
      client.setQueryData([path], data)
      await invalidate('github')
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!x || isFetching || checked.current) return
    checked.current = true
    if (
      (!x.composition && (x.repo || x.available)) ||
      (x.repo && ((!x.path && !x.readmePath) || Date.now() / 1000 - x.checked > 6 * 3600))
    )
      void refresh()
  }, [x, isFetching])
  const text = tab === 'README' ? x?.readme : x?.licenseText
  const local = tab === 'README' ? x?.localReadme : x?.localLicense
  const bundled = tab === 'README' ? x?.bundledReadme : x?.bundledLicense
  return (
    <section ref={start} className="ghDetail">
      <div className="ghRow ghToolbar">
        <Button icon="back" className="plain" onClick={back}>
          返回收藏
        </Button>
        <div className="ghFlex" />
        {x && (
          <>
            <Folder x={x} />
            <Button disabled={busy} onClick={() => edit(x)}>
              编辑关联
            </Button>
            <Button className="primary" icon="refresh" disabled={busy} onClick={refresh}>
              {busy ? '正在更新…' : x.repo ? '检查更新' : '刷新本地文件'}
            </Button>
          </>
        )}
      </div>
      {error ? (
        <ErrorView error={error} />
      ) : !x || isFetching ? (
        <p>正在读取项目…</p>
      ) : (
        <>
          <div className="ghRow ghTitle">
            <ProjectLink x={x} show={show} />
            {x.builtin && <small className="ghBuiltin">内置</small>}
            {!!x.tags.length && (
              <div className="ghTags">
                {x.tags.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            )}
            <Version x={x} />
            {!x.composition && x.language && <small>{x.language}</small>}
            {x.checked > 0 && <small>上次检查 {new Date(x.checked * 1000).toLocaleString()}</small>}
          </div>
          {x.repo && <p className="ghOwner">{x.repo}</p>}
          {x.description && <p>{x.description}</p>}
          {x.path && (
            <p className="ghOwner">
              {x.available ? '' : '目录失效 · '}
              {x.path}
            </p>
          )}
          {x.warning && (
            <p className="ghAlert" role="status">
              {x.warning}
            </p>
          )}
          {x.composition ? (
            <LanguageBar stats={x.composition} view="detail" />
          ) : (
            <small>{busy ? '正在统计代码构成…' : '暂无代码构成数据'}</small>
          )}
          <div className="ghDoc">
            <div className="ghRow ghTabs">
              {(['README', '许可'] as const).map((t) => (
                <Button key={t} aria-pressed={tab === t} onClick={() => show(t)}>
                  {t}
                </Button>
              ))}
              <div className="ghFlex" />
              {text && (
                <small>
                  {bundled
                    ? '随附文档'
                    : local
                      ? x.direct
                        ? '本地文件'
                        : '本地文件缓存'
                      : 'GitHub 缓存'}
                </small>
              )}
              {text && tab === 'README' && (
                <Button aria-pressed={raw} onClick={() => showRaw(!raw)}>
                  原文
                </Button>
              )}
            </div>
            <section className="ghText" key={tab}>
              {!text ? (
                <p>{busy ? '正在读取…' : tab === 'README' ? '未找到 README 文件' : '未找到许可原文'}</p>
              ) : tab === '许可' || raw ? (
                <pre>{text}</pre>
              ) : (
                <Suspense fallback="正在排版…">
                  <Markdown key={dataUpdatedAt} project={x} license={() => show('许可')} />
                </Suspense>
              )}
            </section>
          </div>
        </>
      )}
    </section>
  )
}

export function GitHub() {
  const { data: items = [], isPending, error } = useQuery({ ...list, staleTime: 0 })
  const [filter, setFilter] = useState('')
  const [local, onlyLocal] = useState(false)
  const [cards, setCards] = useState(() => localStorage.getItem('github.mode') !== 'list')
  const [form, openForm] = useState<{ item?: Project; initial: string; tagsOnly?: boolean }>()
  const [sort, setSort] = useState(
    () => sorting.find(([id]) => id === localStorage.getItem('github.sort'))?.[0] ?? 'latest',
  )
  const [tag, setTag] = useState('')
  const labels = new Map<string, string>()
  for (const item of items) for (const value of item.tags) labels.set(value.toLowerCase(), value)
  const known = [...labels.values()].sort(collator.compare)
  useEffect(() => {
    if (!isPending && tag.startsWith('t:') && !labels.has(tag.slice(2))) setTag('')
  }, [items, tag, isPending])
  const [selected, select] = useState<{ id: string; tab: Tab; revision?: number }>()
  const byLetter = sort === 'az' || sort === 'za'
  const letters = new Map(byLetter ? items.map((x) => [x.id, initial(x.name)] as const) : [])
  const visible = items
    .filter(
      (x) =>
        (!local || x.available) &&
        (!tag ||
          (tag === 'none' ? !x.tags.length : x.tags.some((t) => 't:' + t.toLowerCase() === tag))) &&
        [
          x.name,
          ...x.tags,
          x.builtin ? '声之轨迹 内置' : '',
          x.repo,
          x.path,
          x.description,
          x.language,
          x.license,
          ...(x.composition?.languages.map((l) => l.name) ?? []),
        ].some((s) => s.toLowerCase().includes(filter.trim().toLowerCase())),
    )
    .sort((a, b) => {
      if (!byLetter && a.added !== b.added)
        return sort === 'latest' ? b.added - a.added : a.added - b.added
      const alpha =
        (byLetter && collator.compare(letters.get(a.id)!, letters.get(b.id)!)) ||
        collator.compare(a.name, b.name) ||
        collator.compare(a.repo || a.path, b.repo || b.path)
      return sort === 'za' ? -alpha : alpha
    })
  function saved(data: Detail) {
    openForm(undefined)
    client.setQueryData([route(data.id)], data)
    void invalidate('github')
    setFilter('')
    onlyLocal(false)
    setTag('')
    select({ id: data.id, tab: 'README', revision: Date.now() })
  }
  async function remove(x: Project) {
    if (
      !(await ask('仅移除收藏和文档缓存，保留本地项目文件。', {
        title: '移除「' + x.name + '」？',
        accept: '移除收藏',
      }))
    )
      return
    await api(route(x.id) + '/remove', {})
    client.removeQueries({ queryKey: [route(x.id)] })
    await invalidate('github')
    notify('已移除收藏')
  }
  return (
    <div className="ghDesk">
      {form && <ProjectForm {...form} known={known} close={() => openForm(undefined)} saved={saved} />}
      {selected ? (
        <ProjectView
          key={selected.id + selected.revision}
          {...selected}
          show={(tab) => select({ ...selected, tab })}
          back={() => select(undefined)}
          edit={(item) => openForm({ item, initial: '' })}
        />
      ) : (
        <>
          <div className="ghRow ghToolbar">
            <SectionTitle english="Repositories">GitHub 收藏</SectionTitle>
            <small>
              {visible.length === items.length ? '' : visible.length + ' / '}
              {items.length} 个项目
            </small>
            <div className="ghFlex" />
            <Button
              icon="folder"
              onClick={async () => {
                const initial = await choose('folder')
                if (initial) openForm({ initial })
              }}
            >
              导入本地项目
            </Button>
            <Button icon="plus" className="primary" onClick={() => openForm({ initial: '' })}>
              添加网址
            </Button>
          </div>
          <div className="ghRow ghFilters">
            <label>
              <Icon name="scan" />
              <input
                type="search"
                aria-label="搜索收藏"
                placeholder="搜索项目或标签"
                title="搜索项目、作者、标签、语言或许可"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </label>
            <Choice
              label="按标签筛选"
              value={tag}
              onChange={setTag}
              options={[
                ['', '全部标签'],
                ['none', '未标记'],
                ...known.map((t) => ['t:' + t.toLowerCase(), t] as [string, string]),
              ]}
            />
            <Button aria-pressed={local} onClick={() => onlyLocal(!local)}>
              仅看本地
            </Button>
            <div className="ghFlex" />
            <Choice
              label="收藏排序"
              value={sort}
              options={sorting}
              onChange={(v) => {
                setSort(v)
                localStorage.setItem('github.sort', v)
              }}
            />
            <div className="ghMode" role="group" aria-label="显示方式">
              {[true, false].map((card) => (
                <Button
                  key={String(card)}
                  icon={card ? 'cards' : 'rows'}
                  title={card ? '卡片视图' : '列表视图'}
                  aria-label={card ? '卡片视图' : '列表视图'}
                  aria-pressed={cards === card}
                  onClick={() => {
                    setCards(card)
                    localStorage.setItem('github.mode', card ? 'cards' : 'list')
                  }}
                />
              ))}
            </div>
          </div>
          {error ? (
            <ErrorView error={error} />
          ) : !visible.length ? (
            <div className="ghEmpty">
              <Icon name={items.length ? 'scan' : 'branch'} />
              <h2>{isPending ? '正在读取收藏…' : items.length ? '没有匹配的项目' : '收藏第一个项目'}</h2>
              {items.length ? (
                <Button
                  onClick={() => {
                    setFilter('')
                    onlyLocal(false)
                    setTag('')
                  }}
                >
                  清除筛选
                </Button>
              ) : (
                !isPending && <p>添加 GitHub 网址或导入本地目录，随时查阅 README、版本与许可。</p>
              )}
            </div>
          ) : (
            <div className={'ghItems ' + (cards ? 'ghCards' : 'ghList')}>
              {visible.map((x) => {
                const show = (tab: Tab) => select({ id: x.id, tab })
                return (
                  <article className="ghItem" key={x.id}>
                    <button
                      className="ghHit"
                      title={languageHint(x.composition)}
                      aria-label={'查看项目 ' + (x.repo || x.name)}
                      onClick={() => show('README')}
                    />
                    <div className="ghInfo">
                      <ProjectLink x={x} show={show} />
                      <div className="ghOwner" title={x.repo || x.path}>
                        {x.repo || x.path}
                      </div>
                      {!!x.tags.length && (
                        <div className="ghTags">
                          {x.tags.slice(0, 3).map((t) => {
                            const id = 't:' + t.toLowerCase()
                            return (
                              <button
                                type="button"
                                key={t}
                                title={t}
                                aria-pressed={tag === id}
                                aria-label={'筛选标签 ' + t}
                                onClick={() => setTag(tag === id ? '' : id)}
                              >
                                {t}
                              </button>
                            )
                          })}
                          {x.tags.length > 3 && (
                            <button
                              type="button"
                              title={x.tags.slice(3).join('、')}
                              onClick={() => openForm({ item: x, initial: '', tagsOnly: true })}
                            >
                              +{x.tags.length - 3}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    <p>{x.description || (x.repo && x.path) || '查看 README'}</p>
                    {x.composition ? (
                      <LanguageBar stats={x.composition} view={cards ? 'card' : 'list'} />
                    ) : (
                      <small>{x.language || '暂无代码构成数据'}</small>
                    )}
                    <div className="ghRow ghActions">
                      <Version x={x} />
                      <div className="ghFlex" />
                      <Folder x={x} />
                      {x.builtin && <small className="ghBuiltin">内置</small>}
                      <Button
                        icon="tag"
                        className="plain"
                        title="编辑标签"
                        aria-label={'编辑标签 · ' + x.name}
                        onClick={() => openForm({ item: x, initial: '', tagsOnly: true })}
                      />
                      <Button
                        className="plain"
                        title="移除收藏"
                        aria-label={'移除收藏 · ' + x.name}
                        icon="trash"
                        onClick={() => remove(x)}
                      />
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
