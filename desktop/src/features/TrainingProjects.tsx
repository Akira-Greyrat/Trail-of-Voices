import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import { LoRATraining } from './LoRATraining'
import { TrainingAnalysis } from './TrainingAnalysis'
import { RvcTraining, RvcRecordings, useInspection } from './RvcTraining'
import { TrainingReview } from './TrainingReview'
import { clock } from '../components/AudioPlayer'
import { Button, Choice, ErrorView, Icon } from '../components/ui'
import { api, choose, client, endpoint, invalidate, projects, when } from '../services/api'
import type { Detail } from '../services/types'
import { go, notify, report, clean, workspace } from '../stores/workspace'

type Summary = {
  id: string
  name: string
  role: string
  count: number
  methods?: string[]
  missing: number
  seconds: number
}
export type Recording = {
  trimStart: number
  trimEnd: number
  length: number
  state: 'excluded' | 'ready' | 'broken' | 'review' | 'missing'
  revision: number
  verified?: boolean
  machine?: string
  suggestion?: string
  pace?: {
    chars: number
    rate: number
    ratio: number
    median: number
    flag: 'slow' | 'fast' | null
    checked: boolean
  }
  excluded?: boolean
  fault: string
  problems: string[]
  language?: string
  floorDb: number | null
  silence: number | null
  rms: number | null
  clipping: number | null
  id: string
  kind: 'local' | 'project'
  label: string
  seconds: number
  text: string
  project?: string
  start?: number
  end?: number
}
export type Dataset = Pick<Summary, 'id' | 'name' | 'role'> & {
  updated: number
  clips: Recording[]
  quality: {
    count: number
    minimum: number
    thresholds: { slow: number; fast: number }
    pending: number
    reviewed: number
    groups: { language: string; count: number; median: number }[]
    spans: number[]
  }
}
type Result = {
  project: Dataset
  added?: number
  duplicates?: number
  filled?: number
  conflicts?: number
}
type Draft = {
  name: string
  role: string
  origin: string
  mode: 'local' | 'project'
  files: string[]
  folder: string
}
const base = 'training/projects'
const catalog = endpoint<Summary[]>(base)
const dataset = (id: string) => endpoint<Dataset>(base + '/' + id)
const draft = (origin = '', role = ''): Draft => ({
  name: role,
  role,
  origin,
  mode: origin ? 'project' : 'local',
  files: [],
  folder: '',
})
const useTraining = create<{ selected: string | null; draft: Draft; busy: boolean; result?: Result }>(
  () => ({ selected: null, draft: draft(), busy: false }),
)

async function select(selected: string, origin = '', role = '') {
  if (useTraining.getState().busy) return notify('请等待录音导入完成')
  if (!(await clean())) return
  workspace.setState({ dirty: false })
  useTraining.setState({ selected, draft: draft(origin, role), result: undefined })
  go('training', {
    trainingTab: selected && workspace.getState().trainingTab === 'analysis' ? 'analysis' : 'projects',
  })
  document.getElementById('main')?.scrollTo(0, 0)
}
export function newTraining(origin = '', role = '') {
  select('', origin, role)
  document.getElementById('trainingName')?.focus()
}

export function TrainingTree() {
  const { data: list = [], error } = useQuery(catalog)
  const [filter, search] = useState('')
  const selected = useTraining((s) => s.selected) ?? list[0]?.id
  const shown = list.filter((x) =>
    (x.name + ' ' + x.role).toLowerCase().includes(filter.trim().toLowerCase()),
  )
  return (
    <div className="treeInside" id="trainingTree">
      <div className="line treehead">
        <b>训练项目</b>
        <Button
          icon="plus"
          className="plain"
          aria-label="新建训练项目"
          onClick={() => {
            search('')
            newTraining()
          }}
        />
      </div>
      <label className="takeSearch">
        <Icon name="scan" />
        <input
          type="search"
          aria-label="搜索训练项目"
          placeholder="搜索项目或角色"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
      </label>
      <nav aria-label="训练项目目录">
        {shown.map((item) => (
          <button
            key={item.id}
            className="trainingEntry"
            title={item.name + ' · ' + item.role}
            aria-current={selected === item.id}
            onClick={() => select(item.id)}
          >
            <Icon name="project" />
            <span>
              <b>{item.name}</b>
              <small>
                {item.role} · {item.count} 条{' '}
                {item.methods?.map((m) => (
                  <span className="trainTag" key={m}>
                    {m}
                  </span>
                ))}
              </small>
              <small>
                {when(item.id)} · {clock(item.seconds)}
              </small>
            </span>
          </button>
        ))}
        {!shown.length && (
          <div className="emptyTakes">
            <Icon name="training" />
            <p>{error?.message || (filter ? '没有匹配的项目' : '还没有训练项目')}</p>
          </div>
        )}
      </nav>
      <div className="treefoot">共 {shown.length} 个项目</div>
    </div>
  )
}

async function storeProject(project: Dataset) {
  client.setQueryData(dataset(project.id).queryKey, project)
  await invalidate(base)
}

function ImportForm({ existing, rvc }: { existing?: Dataset; rvc: boolean }) {
  const { draft: d, busy } = useTraining()
  const patch = (values: Partial<Draft>) =>
    useTraining.setState({ draft: { ...useTraining.getState().draft, ...values } })
  const fromProject = d.mode === 'project'
  const { data: list = [], error } = useQuery({
    ...projects,
    enabled: fromProject,
    staleTime: 0,
  })
  const available = list.filter((j) => j.files.includes('rows.json') && j.status.state === 'done')
  const valid = available.some((j) => j.uid === d.origin)
  const details = useQuery({
    ...endpoint<Detail>('projects/' + d.origin),
    enabled: fromProject && valid,
    staleTime: 0,
  })
  const rows = valid
    ? details.data?.rows.filter(
        (r) =>
          (r.group === '训练候选' && (rvc || (r.language ?? 'ja') === 'ja')) ||
          (rvc && r.role.trim() && r.decision === 'accept' && !r.overlap && !r.collision && !r.stale),
      ) || []
    : []
  const roles = [...new Set(rows.map((r) => r.role.trim()))]
  const role = existing?.role || d.role.trim()
  const selected = rows.filter((r) => r.role.trim() === role)
  const local = !!(d.files.length || d.folder)
  const canSubmit =
    (existing || d.name.trim()) &&
    role &&
    (fromProject ? selected.length > 0 && !details.isFetching && !details.error : !existing || local)
  async function pick(folder: boolean) {
    if (folder) {
      const value = await choose('folder')
      if (value) patch({ folder: value, files: [] })
    } else {
      const files = await api<string[]>('choose', { kind: 'recordings' })
      if (files.length) patch({ files, folder: '' })
    }
  }
  async function submit() {
    if (!canSubmit || useTraining.getState().busy) return
    if (workspace.getState().dirty) return notify('请先保存素材修改')
    useTraining.setState({ busy: true })
    try {
      const source = fromProject
        ? { kind: 'project', uid: d.origin }
        : d.folder
          ? { kind: 'folder', folder: d.folder }
          : d.files.length
            ? { kind: 'files', files: d.files }
            : undefined
      const result = await api<Result>(existing ? base + '/' + existing.id + '/import' : base, {
        name: d.name.trim(),
        role,
        source: rvc && source ? { ...source, audioOnly: true } : source,
      })
      await storeProject(result.project)
      useTraining.setState({ selected: result.project.id, draft: draft(), result })
      notify(existing ? '素材导入完成' : '已创建训练项目 · ' + result.project.name)
    } finally {
      useTraining.setState({ busy: false })
    }
  }
  return (
    <section className="box importTraining">
      <div className="sectionhead">
        <b>{existing ? '追加录音' : '新建训练项目'}</b>
        <small>{existing ? '仅导入「' + role + '」的录音' : '每个项目对应一个角色'}</small>
      </div>
      {!existing && (
        <div className="grid trainNames">
          <label>
            项目名称
            <input
              id="trainingName"
              maxLength={80}
              value={d.name}
              disabled={busy}
              placeholder="例如 星野 · 日常对白"
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>
          {!fromProject && (
            <label>
              角色名称
              <input
                id="trainingRole"
                maxLength={80}
                value={d.role}
                disabled={busy}
                placeholder="例如 星野"
                onChange={(e) => patch({ role: e.target.value })}
              />
            </label>
          )}
        </div>
      )}
      <div className="sourceTabs">
        <button disabled={busy} aria-pressed={!fromProject} onClick={() => patch({ mode: 'local' })}>
          <Icon name="mic" />
          本地录音
        </button>
        <button disabled={busy} aria-pressed={fromProject} onClick={() => patch({ mode: 'project' })}>
          <Icon name="separate" />
          分离项目
        </button>
      </div>
      {fromProject ? (
        <div className="trainingSource">
          <div className="grid">
            <label>
              分离项目
              <Choice
                id="originProject"
                label="选择分离项目"
                value={d.origin}
                disabled={busy}
                options={available.map((j) => [j.uid, j.cfg.name + ' · ' + when(j.uid)])}
                onChange={(origin) => patch({ origin, role: '', name: d.name === d.role ? '' : d.name })}
              />
            </label>
            <label>
              已确认角色
              <Choice
                id="originRole"
                label="选择已确认角色"
                value={role}
                disabled={busy || !!existing}
                options={roles.map((r) => [
                  r,
                  r + ' · ' + rows.filter((row) => row.role.trim() === r).length + ' 条',
                ])}
                onChange={(role) => patch({ role, name: !d.name || d.name === d.role ? role : d.name })}
              />
            </label>
          </div>
          <p>
            {!rvc && valid && <small>仅导入日语训练候选。其他语言的录音可在审听页用于多语种生成。</small>}
            {(error || details.error)?.message ||
              (!available.length
                ? '暂无已完成的切句项目。请先在分离提取中确认并保存训练候选。'
                : !valid
                  ? '请选择已完成的分离项目。'
                  : details.isFetching
                    ? '正在读取校对记录…'
                    : selected.length
                      ? '将导入 ' +
                        selected.length +
                        (rvc ? ' 条已确认录音 · ' : ' 条已确认台词 · ') +
                        clock(selected.reduce((sum, x) => sum + x.end - x.start, 0)) +
                        '，使用已保存的人声切点。'
                      : existing
                        ? '该项目没有「' + role + '」的训练候选。'
                        : roles.length
                          ? '请选择已确认的角色。'
                          : '请先在校对页标记「确认用于训练」并保存。')}
          </p>
        </div>
      ) : (
        <>
          <div className="recordingPicker">
            <Icon name="sound" />
            <div>
              <b>
                {d.folder || (d.files.length ? '已选 ' + d.files.length + ' 个文件' : '选择单人录音')}
              </b>
              <p>
                {d.files.length
                  ? d.files.map((f) => f.split(/[\\/]/).pop()).join('、')
                  : '支持 WAV、FLAC、MP3、M4A 等。文件夹仅导入当前层。'}
              </p>
            </div>
            <div className="actions">
              {local && (
                <Button
                  disabled={busy}
                  icon="close"
                  className="plain"
                  aria-label="清除选择"
                  onClick={() => patch({ files: [], folder: '' })}
                />
              )}
              <Button disabled={busy} icon="file" onClick={() => pick(false)}>
                选择文件
              </Button>
              <Button disabled={busy} icon="folder" onClick={() => pick(true)}>
                选择文件夹
              </Button>
            </div>
          </div>
          <p>
            {rvc
              ? '仅需目标角色的单人干声，无需台词。已有项目可直接从右侧选择。'
              : '自动读取同名 UTF-8 文本（.txt），没有文本的录音标为待补台词。'}
          </p>
        </>
      )}
      <div className="line trainingSubmit">
        <small>
          {busy
            ? '正在处理素材，请保持窗口开启。'
            : !existing && !local && !fromProject
              ? '可先创建空项目，稍后添加录音。'
              : '独立保存音频副本，相同内容自动去重。'}
        </small>
        <Button id="saveTraining" className="primary" disabled={!canSubmit || busy} onClick={submit}>
          {busy ? '正在导入…' : existing ? '导入录音' : fromProject || local ? '创建并导入' : '创建项目'}
        </Button>
      </div>
    </section>
  )
}

function ProjectDetail({
  project,
  rvc,
  inspection,
}: {
  project: Dataset
  rvc: boolean
  inspection: ReturnType<typeof useInspection>
}) {
  const { busy, result } = useTraining()
  const [name, setName] = useState(project.name)
  const dirty = workspace((s) => s.dirty)
  const [adding, setAdding] = useState(false)
  const [reportRows, inspect] = useState<{ label: string; ids: string[] }>()
  const { clips } = project
  const japanese = clips.filter((c) => !c.language || c.language === 'ja')
  const ready = japanese.filter((c) => c.state === 'ready')
  const missing = japanese.filter((c) => c.state === 'missing').length
  async function rename() {
    const value = name.trim()
    if (!value || value === project.name) return setName(project.name)
    try {
      const updated = await api<Dataset>(base + '/' + project.id + '/rename', { name: value })
      await storeProject(updated)
      setName(updated.name)
    } catch (e) {
      setName(project.name)
      report(e)
    }
  }
  return (
    <>
      <section className="box datasetHeader">
        <div className="line">
          <input
            aria-label="训练项目名称"
            title="点击修改项目名称，失焦保存"
            value={name}
            maxLength={80}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            onBlur={rename}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
            }}
          />
          <div className="actions">
            <Button icon="folder" onClick={() => api(base + '/' + project.id + '/open', {})}>
              项目目录
            </Button>
            {!!clips.length && (
              <Button
                icon="plus"
                className={adding ? '' : 'primary'}
                disabled={busy || dirty}
                onClick={() => setAdding(!adding)}
              >
                {adding ? '收起导入' : '添加录音'}
              </Button>
            )}
          </div>
        </div>
        <div className="trainFacts">
          <span>
            <Icon name="mic" />
            {project.role}
          </span>
          <span>{clips.length} 条录音</span>
          <span>总时长 {clock(clips.reduce((n, c) => n + c.seconds, 0))}</span>
          {rvc ? (
            <strong title="按 RVC 勾选和裁剪后的录音统计">
              {inspection.scan.isFetching ? (
                '正在检查录音…'
              ) : (
                <>
                  有效时长 {clock(inspection.chosen.reduce((n, c) => n + c.seconds, 0))} ·{' '}
                  {inspection.chosen.length} 条
                </>
              )}
            </strong>
          ) : (
            <>
              <span>待补台词 {missing}</span>
              {japanese.length < clips.length && <small>已跳过 {clips.length - japanese.length} 条非日语或未标注录音</small>}
              {project.quality.pending > 0 && (
                <button
                  className="qualityJump"
                  onClick={() => document.getElementById('paceFilter')?.click()}
                >
                  疑似错配 {project.quality.pending} 条 ›
                </button>
              )}
              <strong title="只统计已配台词且通过检查或已复核的选区">
                有效时长 {clock(ready.reduce((n, c) => n + c.length, 0))} · {ready.length} 条
              </strong>
            </>
          )}
        </div>
        {result?.added != null && (
          <p className="importResult" role="status">
            新增 {result.added} 条 · 重复 {result.duplicates} 条
            {!rvc && result.filled ? ' · 补齐台词 ' + result.filled + ' 条' : ''}
            {!rvc && result.conflicts ? ' · ' + result.conflicts + ' 条台词不同，已保留原文' : ''}
          </p>
        )}
      </section>
      {(!clips.length || adding) && <ImportForm existing={project} rvc={rvc} />}
      {!!clips.length && rvc && (
        <>
          <RvcTraining project={project} inspection={inspection} store={storeProject} busy={busy} />
          <RvcRecordings project={project} inspection={inspection} store={storeProject} busy={busy} />
        </>
      )}
      {!!clips.length && !rvc && <LoRATraining project={project} busy={busy} inspect={inspect} />}
      {!!clips.length && !rvc && (
        <TrainingReview
          project={project}
          busy={busy}
          store={storeProject}
          reportRows={reportRows}
          clearReport={() => inspect(undefined)}
        />
      )}
    </>
  )
}
export function TrainingProjects({ rvc }: { rvc: boolean }) {
  const analytics = workspace((s) => s.trainingTab === 'analysis')
  const busy = useTraining((s) => s.busy)
  const { data: list, error } = useQuery(catalog)
  const id = useTraining((s) => s.selected) ?? list?.[0]?.id ?? ''
  const detail = useQuery({ ...dataset(id), enabled: !!id })
  const inspection = useInspection(rvc && id ? detail.data : undefined)
  if (error || detail.error) return <ErrorView error={error || detail.error!} />
  if (!list || (id && !detail.data)) return <p>正在读取训练项目…</p>
  if (analytics) {
    const selected = detail.data
    return (
      <div className="trainingProjects">
        {selected?.clips.length ? (
          rvc ? (
            <RvcRecordings
              analysis
              key={id}
              inspection={inspection}
              project={selected}
              busy={busy}
              store={storeProject}
            />
          ) : (
            <TrainingAnalysis key={id} project={selected} busy={busy} store={storeProject} />
          )
        ) : (
          <section className="box sectionhead">
            <b>
              {list.length
                ? '选择有录音的训练项目，或先导入素材'
                : '创建训练项目并导入录音后，即可分析素材'}
            </b>
            <Button onClick={() => go('training', { trainingTab: 'projects' })}>前往训练项目</Button>
          </section>
        )}
      </div>
    )
  }
  return (
    <div className="trainingProjects">
      {id && detail.data ? (
        <ProjectDetail key={id} rvc={rvc} inspection={inspection} project={detail.data} />
      ) : (
        <ImportForm rvc={rvc} />
      )}
    </div>
  )
}
