import './autoCover.css'
import './songMixer.css'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Numeric, Meter, Choice, Toggle } from '../components/ui'
import { clock } from '../components/AudioPlayer'
import { api, endpoint, queue, refreshQueue, invalidate, rvcInfo, when } from '../services/api'
import { workspace, go, notify, clean as confirmLeave } from '../stores/workspace'
import { returnToCover } from './CoverTraining'
import type { Dataset } from './TrainingProjects'
import { ClipEditor } from './TrainingReview'
import { create } from 'zustand'
import { change } from './Queue'
import { RvcAudition } from './RvcAudition'
import { durationLabel, LossPlot } from './TrainingInsights'

type TrainEnv = {
  available: boolean
  gpu?: { free: number; total: number; name: string } | null
  batch?: number
}
type Metrics = {
  epoch: number
  seconds: number | null
  points: [number, number, number, number][]
  recovery: { stage?: string; epoch?: number }
  diagnosis?: { stage?: string; hint?: string; detail?: string }
  cleaning?: { clips?: number; clicks: number; peaks: number; skipped: number }
}
function TrainingProgress({ id, live, total }: { id: string; live: boolean; total?: number }) {
  const [curve, setCurve] = useState(1)
  const { data } = useQuery({
    ...endpoint<Metrics>('rvc/train/' + id + '/metrics'),
    refetchInterval: live ? 3000 : false,
    staleTime: 0,
    refetchOnMount: 'always',
  })
  if (!data) return null
  const names = ['', '生成器损失', '判别器损失', '梅尔频谱损失']
  const left = total && data.seconds && Math.max(0, total - data.epoch) * data.seconds
  return (
    <>
      {!!data.cleaning?.clips && (
        <small>
          已清洗 {data.cleaning.clips} 段 · 修复 {data.cleaning.clicks} 个脉冲噪点、{data.cleaning.peaks}{' '}
          处短削波
          {data.cleaning.skipped > 0 &&
            ' · ' + data.cleaning.skipped + ' 处疑似削波未修复，建议复听原录音'}
        </small>
      )}
      {!live && data.diagnosis?.hint && (
        <div className="autoStats" role="alert">
          <b>{data.diagnosis.stage}</b>　{data.diagnosis.hint}
          <small>{data.diagnosis.detail}</small>
        </div>
      )}
      <div className="mixHint">
        <small>
          {data.recovery.stage || (data.epoch ? '训练记录 · 第 ' + data.epoch + ' 轮' : '等待训练日志')}
          {data.recovery.epoch ? ' · 第 ' + data.recovery.epoch + ' 轮' : ''}
          {live && !!left && ' · 训练预计剩余 ' + durationLabel(left)}
        </small>
        {data.points.length > 0 && (
          <Choice
            label="损失曲线"
            value={curve}
            options={names.slice(1).map((v, i) => [i + 1, v])}
            onChange={setCurve}
          />
        )}
      </div>
      <LossPlot title={names[curve]} unit="轮" points={data.points.map((p) => [p[0], p[curve]])} />
    </>
  )
}

type Recording = {
  name: string
  stamp: string
  seconds: number
  issue: string
  blocked: boolean
  silence?: number
  floor?: number | null
  clipRatio?: number
  duplicate?: string
  overlap?: { name: string; at: number; first: number }
}
export const rvcTrainingInfo = endpoint<TrainEnv>('rvc/train')
export function RvcEnvironment() {
  const env = useQuery({ ...rvcTrainingInfo, refetchOnMount: 'always' })
  const gpu = env.data?.gpu
  return (
    <section className="box">
      <div className="sectionhead">
        <b>RVC v2 · 40 kHz · RMVPE</b>
        <Button icon="refresh" disabled={env.isFetching} onClick={() => env.refetch()}>
          重新检测
        </Button>
      </div>
      <p>
        {env.error?.message ||
          (env.isPending
            ? '正在检测…'
            : env.data?.available
              ? '训练脚本、特征提取模型及 40 kHz 预训练权重已就绪。'
              : '需要含训练脚本和 40 kHz 预训练权重的 NVIDIA 整合包。')}
      </p>
      {gpu && (
        <p>
          {gpu.name} · 可用显存 {(gpu.free / 1024).toFixed(1)} GB · 建议每批 {env.data?.batch} 段
        </p>
      )}
    </section>
  )
}

type Selection = Record<string, { stamp: string; included: boolean }>
const useSelection = create<Record<string, Selection>>(() => ({}))
export function useInspection(project?: Dataset) {
  const id = project?.id || ''
  const overrides = useSelection((s) => s[id])
  const scan = useQuery({
    queryKey: ['rvc/train/inspect', id, project?.updated],
    queryFn: ({ signal }) =>
      api<Recording[]>('rvc/train/inspect', { dataset: id, updated: project!.updated }, signal),
    enabled: !!project?.clips.length,
    staleTime: 60000,
    retry: false,
  })
  const clips = scan.data || []
  const chosen = clips.filter((c) => {
    const edit = overrides?.[c.name]
    return !c.blocked && (edit?.stamp === c.stamp ? edit.included : !c.issue)
  })
  function include(rows: Recording[], included: boolean) {
    useSelection.setState((s) => ({
      [id]: { ...s[id], ...Object.fromEntries(rows.map((c) => [c.name, { stamp: c.stamp, included }])) },
    }))
  }
  return { scan, clips, chosen, include, reset: () => useSelection.setState({ [id]: {} }) }
}
type Draft = {
  name: string
  epochs: number
  manualBatch?: number
  reference: boolean
  clean: boolean
  checkpoints: boolean
  selected: string
  dryVoice: string
}
const useDrafts = create<Record<string, Draft>>(() => ({}))
function useRvcDraft(project: Dataset) {
  const key = project.id
  const current = useDrafts((s) => s[key]) ?? {
    name: project.role,
    epochs: 100,
    reference: true,
    clean: true,
    checkpoints: true,
    selected: '',
    dryVoice: '',
  }
  function set<K extends keyof Draft>(field: K) {
    return (value: Draft[K]) =>
      useDrafts.setState((s) => ({ [key]: { ...(s[key] || current), [field]: value } }))
  }
  return {
    ...current,
    edit: set('name'),
    rounds: set('epochs'),
    size: set('manualBatch'),
    setReference: set('reference'),
    setClean: set('clean'),
    setCheckpoints: set('checkpoints'),
    select: set('selected'),
    setDryVoice: set('dryVoice'),
  }
}
type Props = {
  project: Dataset
  busy: boolean
  store: (p: Dataset) => Promise<void>
  inspection: ReturnType<typeof useInspection>
}
export function RvcTraining({ project, busy: importing, inspection }: Props) {
  const { scan, chosen } = inspection
  const dirty = workspace((s) => s.dirty)
  const { data: voices } = useQuery(rvcInfo)
  const { data: q } = useQuery(queue)
  const [settings, configure] = useState(false)
  const {
    name,
    edit,
    epochs,
    rounds,
    manualBatch,
    size,
    reference,
    setReference,
    clean,
    setClean,
    checkpoints,
    setCheckpoints,
    dryVoice,
    setDryVoice,
    selected,
    select,
  } = useRvcDraft(project)
  const [sending, send] = useState(false)
  const [id, watch] = useState('')
  const tasks = [q, ...(q?.pending ?? []), ...(q?.recent ?? [])].filter(
    (t) => t?.kind === 'rvc_train' && t.datasetId === project.id,
  )
  const job = tasks.find((t) => t?.id === id) || tasks[0]
  const busy = job?.state === 'running' || job?.state === 'queued' || job?.state === 'paused'
  const env = useQuery({
    ...rvcTrainingInfo,
    refetchInterval: job?.state === 'running' ? 4000 : false,
  })
  const gpu = env.data?.gpu
  const batch = manualBatch ?? env.data?.batch ?? 2
  const models = (voices?.voices || [])
    .filter((v) => v.exists && v.training?.dataset === project.id)
    .reverse()
  useEffect(() => {
    if (!job?.trainingId || job.state !== 'done') return
    const key = job.trainingId
    if (!selected) select(key + '.pth')
    void invalidate('rvc/info', 'cover/info', 'training/projects')
  }, [job?.id, job?.state])
  const model =
    models.find((v) => v.model === selected || v.model.split(/[\\/]/).pop() === selected) || models[0]
  const selectedRun = model?.model.match(/[\\/](tov_\d{8}_\d{6}_\d{6})\.pth$/)?.[1]
  async function start() {
    send(true)
    try {
      const res = await api<{ accepted: string[] }>('rvc/train', {
        dataset: project.id,
        updated: project.updated,
        selection: chosen.map(({ name, stamp }) => ({ name, stamp })),
        name: name.trim(),
        batch,
        epochs,
        checkpoints,
        clean,
        reference,
      })
      watch(res.accepted[0])
      select('')
      await refreshQueue()
      notify('RVC 训练已加入队列')
    } finally {
      send(false)
    }
  }
  return (
    <section className="box autoCover rvcTrain">
      <div className="sectionhead">
        <b>训练 RVC 音色</b>
        <div className="actions">
          <Button
            icon="file"
            disabled={scan.isFetching || dirty}
            onClick={() => go('training', { trainingTab: 'analysis' })}
          >
            训练前检查
          </Button>
          {!busy && env.data?.available && (
            <Button icon="settings" aria-expanded={settings} onClick={() => configure(!settings)}>
              {settings ? '收起设置' : '训练设置'}
            </Button>
          )}
        </div>
      </div>
      {gpu && (
        <div className="rvcMemory">
          <span title={gpu.name}>
            GPU 0 显存 · 已用 {((gpu.total - gpu.free) / 1024).toFixed(1)} /{' '}
            {(gpu.total / 1024).toFixed(1)} GB
          </span>
          <meter aria-label="显存占用" max={gpu.total} value={gpu.total - gpu.free} />
          {!busy && <span>建议每批 {env.data?.batch} 段</span>}
          {!busy && manualBatch !== undefined && (
            <Button className="plain" onClick={() => size(undefined)}>
              恢复自动
            </Button>
          )}
          {!busy && (
            <Button className="plain" onClick={() => env.refetch()}>
              刷新显存
            </Button>
          )}
        </div>
      )}
      {env.isPending ? (
        <p>正在检查训练环境…</p>
      ) : !env.data?.available ? (
        <div className="mixHint">
          <small>需要含训练脚本和 40k 预训练权重的 NVIDIA 整合包。</small>
          <Button onClick={() => go('setup', { setupTab: 'cover' })}>配置环境</Button>
        </div>
      ) : (
        !busy && (
          <>
            {settings && (
              <div className="rvcSettings">
                <div className="autoFields">
                  <label>
                    <b>音色名称</b>
                    <input
                      aria-label="音色名称"
                      maxLength={80}
                      value={name}
                      onChange={(e) => edit(e.target.value)}
                    />
                  </label>
                  <Numeric
                    label="训练轮数"
                    min={1}
                    max={1000}
                    step={1}
                    value={epochs}
                    onChange={rounds}
                  />
                  <Numeric label="每批样本数" min={1} max={16} step={1} value={batch} onChange={size} />
                </div>
                <Toggle label="自动清洗训练录音" value={clean} onChange={setClean} />
                {clean && (
                  <small>
                    只处理副本，轻度降噪、修剪首尾静音、调整峰值，尝试修复孤立噪点和轻微削波。严重失真建议更换素材。
                  </small>
                )}
                <Toggle label="从训练素材中自动选取参考录音" value={reference} onChange={setReference} />
                <Toggle
                  label="保留中间版本供试音对比（最多 3 个）"
                  value={checkpoints}
                  onChange={setCheckpoints}
                />
              </div>
            )}
            <div className="mixHint">
              <small>
                {scan.isFetching
                  ? '正在检查录音…'
                  : scan.error?.message ||
                    (!chosen.length
                      ? '没有已选录音，请检查下方素材。'
                      : name +
                        ' · ' +
                        epochs +
                        ' 轮 · 每批 ' +
                        batch +
                        ' 段' +
                        (clean ? ' · 自动清洗' : '') +
                        ' · 完成后加入音色库')}
              </small>
              <Button
                className="primary"
                disabled={
                  !name.trim() ||
                  !chosen.length ||
                  scan.isFetching ||
                  !!scan.error ||
                  sending ||
                  importing ||
                  dirty
                }
                onClick={start}
              >
                开始训练
              </Button>
            </div>
          </>
        )
      )}
      {job && job.state !== 'done' && (
        <div className="autoStatus">
          <div className="mixHint">
            <b>{job.text}</b>
            <small role="status">{job.msg}</small>
            {job.state === 'running' && (
              <Button onClick={() => change('pause', job.id)}>暂停训练</Button>
            )}
            {job.state === 'paused' && (
              <Button onClick={() => change('resume', job.id)}>继续训练</Button>
            )}
            {(job.state === 'error' || job.state === 'stopped') && (
              <Button onClick={() => change('retry', job.id)}>重试训练</Button>
            )}
            {job.state === 'queued' && q?.held && (
              <Button onClick={() => change('continue')}>继续队列</Button>
            )}
          </div>
          {job.state === 'running' && <Meter label="训练进度" value={job.percent} />}
          {job.trainingId && (
            <TrainingProgress
              key={job.trainingId + job.state}
              id={job.trainingId}
              live={job.state === 'running'}
              total={job.totalEpochs}
            />
          )}
        </div>
      )}
      {model && !busy && (
        <div className="mixDivider">
          <b>训练结果</b>
          <Choice
            label="训练结果"
            value={model.model}
            options={models.map((v) => {
              const run = v.model.match(/tov_(\d{8}_\d{6}_\d{6})/)
              return [
                v.model,
                v.name + ' · ' + v.training?.epoch + ' 轮' + (run ? ' · ' + when(run[1]) : ''),
              ]
            })}
            onChange={select}
          />
          <Button className="primary" icon="mic" onClick={() => returnToCover(model.model)}>
            用于翻唱
          </Button>
        </div>
      )}
      {selectedRun && !busy && <TrainingProgress key={selectedRun} id={selectedRun} live={false} />}
      {voices && model && !busy && (
        <RvcAudition
          key={model.model}
          source={dryVoice}
          setSource={setDryVoice}
          model={model}
          voices={voices}
          onListen={() => {}}
          reviewing={false}
          onAdopt={select}
        />
      )}
    </section>
  )
}

export function RvcRecordings({
  project,
  busy,
  store,
  inspection,
  analysis = false,
}: Props & { analysis?: boolean }) {
  const { scan, clips, chosen, include, reset } = inspection
  const [preview, listen] = useState('')
  const [filter, setFilter] = useState<'all' | 'issues' | 'selected' | 'excluded'>('all')
  const [search, query] = useState('')
  const [page, move] = useState(0)
  const data = new Map(clips.map((c) => [c.name, c]))
  const labels = new Map(project.clips.map((c) => [c.id + '.wav', c.label]))
  const playing = project.clips.find((c) => c.id === preview)
  const selected = new Set(chosen.map((c) => c.name))
  const issues = clips.filter((c) => c.issue)
  const excluded = project.clips.filter((c) => c.excluded)
  const rows = project.clips.filter((c) => {
    if (!c.label.toLowerCase().includes(search.trim().toLowerCase())) return false
    const name = c.id + '.wav'
    return (
      filter === 'all' ||
      (filter === 'selected'
        ? selected.has(name)
        : filter === 'excluded'
          ? c.excluded
          : data.get(name)?.issue)
    )
  })
  const count = 25
  const pages = Math.max(1, Math.ceil(rows.length / count))
  const current = Math.min(page, pages - 1)
  const index = rows.findIndex((c) => c.id === preview)
  async function open(id: string) {
    if (!(await confirmLeave())) return
    listen(id)
    const at = rows.findIndex((c) => c.id === id)
    if (at >= 0) move(Math.floor(at / count))
  }
  return (
    <section className="box rvcReview">
      <div className="sectionhead">
        <b>{analysis ? project.name + ' · 录音分析' : '训练录音'}</b>
        <div className="actions">
          <Button icon="refresh" disabled={busy || scan.isFetching} onClick={() => scan.refetch()}>
            重新检查
          </Button>
          {analysis && (
            <Button onClick={() => go('training', { trainingTab: 'projects' })}>返回训练项目</Button>
          )}
        </div>
      </div>
      {analysis && (
        <div className="trainFacts">
          <strong>
            已选 {clock(chosen.reduce((n, c) => n + c.seconds, 0))} · {chosen.length} 条
          </strong>
          <span>重复或重叠 {clips.filter((c) => c.duplicate || c.overlap).length}</span>
          <span>疑似削波 {clips.filter((c) => (c.clipRatio || 0) > 0.001).length}</span>
          <span>底噪偏高 {clips.filter((c) => c.floor != null && c.floor > -40).length}</span>
          <span>静音过多 {clips.filter((c) => (c.silence || 0) >= 0.5).length}</span>
          <span>不可用 {clips.filter((c) => c.blocked).length}</span>
        </div>
      )}
      <p role="status">
        {scan.error?.message ||
          (scan.isFetching
            ? '正在检查录音…'
            : '默认跳过有提示的录音。勾选仅用于 RVC，裁剪和排除会同步到整个项目。')}
      </p>
      <div className="line rvcFilter">
        <input
          type="search"
          aria-label="搜索录音"
          placeholder="搜索录音"
          value={search}
          onChange={(e) => {
            query(e.target.value)
            move(0)
          }}
        />
        <Choice
          label="筛选录音"
          value={filter}
          options={[
            ['all', '全部 ' + project.clips.length],
            ['issues', '有提示 ' + issues.length],
            ['selected', '已选 ' + chosen.length],
            ['excluded', '已排除 ' + excluded.length],
          ]}
          onChange={(v) => {
            setFilter(v)
            move(0)
          }}
        />
        <div className="actions">
          <Button className="plain" disabled={!clips.length} onClick={reset}>
            仅选无提示
          </Button>
          <Button
            className="plain"
            disabled={!clips.length}
            onClick={() =>
              include(
                clips.filter((c) => !c.blocked),
                true,
              )
            }
          >
            全选可用
          </Button>
        </div>
      </div>
      {playing && (
        <ClipEditor
          key={playing.id}
          id={project.id}
          clip={playing}
          audioOnly
          canCompare={false}
          store={store}
          busy={busy}
          close={() => open('')}
          previous={index > 0 ? () => open(rows[index - 1].id) : undefined}
          next={index >= 0 && index + 1 < rows.length ? () => open(rows[index + 1].id) : undefined}
        />
      )}
      <div className="rvcRecordings">
        {rows.slice(current * count, (current + 1) * count).map((c) => {
          const name = c.id + '.wav'
          const item = data.get(name)
          return (
            <div key={name} className={preview === c.id ? 'rvcPlaying' : ''}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.has(name)}
                  disabled={!item || item.blocked || busy}
                  onChange={(e) => item && include([item], e.target.checked)}
                />
                <span title={c.label}>{c.label}</span>
              </label>
              <small title={item?.duplicate ? '与 ' + labels.get(item.duplicate) + ' 重复' : undefined}>
                {c.excluded ? '已排除' : item?.issue || c.fault || (item ? '正常' : '—')}
                {item?.overlap && (
                  <span className="rvcDetails">
                    {clock(item.overlap.at)} 起与 {labels.get(item.overlap.name)} 的{' '}
                    {clock(item.overlap.first)} 重复
                  </span>
                )}
                {analysis && item?.silence !== undefined && (
                  <span className="rvcDetails">
                    静音 {Math.round(item.silence * 100)}% · 底噪{' '}
                    {item.floor == null ? '未判定' : item.floor + ' dBFS'} · 削波{' '}
                    {((item.clipRatio || 0) * 100).toFixed(1)}%
                  </span>
                )}
              </small>
              <small>{clock(c.length)}</small>
              <Button
                className="plain"
                icon={preview === c.id ? 'close' : 'play'}
                aria-label={(preview === c.id ? '收起试听 ' : '试听 ') + c.label}
                disabled={c.fault === '文件缺失或损坏'}
                onClick={() => open(preview === c.id ? '' : c.id)}
              />
            </div>
          )
        })}
      </div>
      {!rows.length && <p>没有匹配的录音</p>}
      {pages > 1 && (
        <div className="actions">
          <Button disabled={!current} onClick={() => move(current - 1)}>
            上一页
          </Button>
          <small>
            {current + 1} / {pages}
          </small>
          <Button disabled={current + 1 === pages} onClick={() => move(current + 1)}>
            下一页
          </Button>
        </div>
      )}
    </section>
  )
}
