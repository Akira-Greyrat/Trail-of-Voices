import { useBatch, BatchBar, CompareTakes } from './TrainingBatch'
import { summarize } from './trainingStats'
import { useMemo, useEffect, useState, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, queue, refreshQueue } from '../services/api'
import { workspace, notify, clean } from '../stores/workspace'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button, Icon, Meter, Numeric } from '../components/ui'
import { TrainingQuality, PaceNote, suspect, severity } from './TrainingQuality'
import type { Dataset, Recording } from './TrainingProjects'

const labels = {
  ready: '可训练',
  missing: '待补台词',
  review: '待复核',
  broken: '不可用',
  excluded: '已排除',
}
type Filter = 'mismatch' | 'suggestion' | 'checked' | 'all' | 'issue' | keyof typeof labels
type Save = (record: Dataset) => Promise<void>
const status = (c: Recording) =>
  c.fault || (c.state === 'review' && c.machine ? '机器稿待确认' : labels[c.state])
function initial(c: Recording) {
  return {
    text: c.text,
    trimStart: c.trimStart,
    trimEnd: c.trimEnd,
    excluded: !!c.excluded,
    verified: !!c.verified,
    revision: c.revision,
    dismissSuggestion: false,
  }
}
export function ClipEditor({
  audioOnly = false,
  clip: c,
  advance,
  canCompare,
  id,
  previous,
  next,
  store,
  close,
  busy,
}: {
  audioOnly?: boolean
  clip: Recording
  advance?: (updated: Dataset) => void
  canCompare: boolean
  id: string
  previous?: () => void
  next?: () => void
  store: Save
  close: () => void
  busy: boolean
}) {
  const [draft, setDraft] = useState(() => initial(c))
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState({ start: c.trimStart, end: c.trimEnd, seq: 0, auto: true })
  const cursor = useRef(c.trimStart)
  const section = useRef<HTMLDivElement>(null)
  const comparison = useRef<HTMLDivElement>(null)
  const prior = useRef(c.suggestion)
  useEffect(() => {
    if (c.suggestion && c.suggestion !== prior.current && !workspace.getState().dirty) {
      const rect = section.current?.getBoundingClientRect()
      if (rect && rect.top < window.innerHeight && rect.bottom > 0)
        comparison.current?.scrollIntoView({ block: 'nearest' })
    }
    prior.current = c.suggestion
  }, [c.suggestion])
  const changed = JSON.stringify(draft) !== JSON.stringify(initial(c))
  const stale = c.revision !== draft.revision
  useEffect(() => {
    if (stale && !workspace.getState().dirty) setDraft(initial(c))
  }, [c.revision])
  useEffect(() => {
    section.current?.scrollIntoView({ block: 'center' })
    return () => workspace.setState({ dirty: false })
  }, [])
  useEffect(() => {
    workspace.setState({ dirty: changed })
  }, [changed])
  function patch(values: Partial<typeof draft>) {
    setDraft((d) => ({ ...d, ...values }))
  }
  function trim(values: Partial<typeof draft>) {
    if (!saving) patch({ ...values, verified: false })
  }
  const start = draft.trimStart,
    end = draft.trimEnd
  const valid =
    start >= 0 && end <= c.seconds && end > start && end - start >= Math.min(0.1, c.seconds) - 0.00001
  const locked = busy || saving
  function listen(start: number, end: number) {
    setPreview((p) => ({ start, end, seq: p.seq + 1, auto: true }))
  }
  async function compare() {
    await api('training/projects/' + id + '/transcribe', { clip: c.id, compare: true })
    await refreshQueue()
    notify('已提交本条日语转写，结果将单独显示')
  }
  async function submit(verify: boolean, confirmPace = false) {
    setSaving(true)
    try {
      const next = await api<Dataset>('training/projects/' + id + '/clips/' + c.id, {
        ...draft,
        verified: verify,
        reviewPace: confirmPace && suspect(c),
      })
      const saved = next.clips.find((x) => x.id === c.id)!
      await store(next)
      setDraft(initial(saved))
      if (preview.start !== saved.trimStart || preview.end !== saved.trimEnd)
        setPreview((p) => ({ start: saved.trimStart, end: saved.trimEnd, seq: p.seq + 1, auto: false }))
      workspace.setState({ dirty: false })
      notify(audioOnly ? '已保存录音修改' : '已保存 · ' + labels[saved.state])
      if (advance && !suspect(saved)) advance(next)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div ref={section} className="trainingListen">
      <div className="line">
        <b className="clipName" title={c.label}>
          {c.label}
        </b>
        <div className="actions clipNav">
          <small>原长 {clock(c.seconds)}</small>
          {(previous || next) && (
            <>
              <Button disabled={!previous || locked} onClick={previous}>
                上一条
              </Button>
              <Button disabled={!next || locked} onClick={next}>
                下一条
              </Button>
            </>
          )}
          <Button
            className="plain"
            aria-label="收起编辑"
            icon="close"
            disabled={saving}
            onClick={close}
          />
        </div>
      </div>
      <AudioPlayer
        path={'training/audio/' + id + '/' + c.id}
        key={preview.seq}
        auto={preview.auto}
        start={preview.start}
        end={preview.end}
        onPosition={(time) => {
          cursor.current = time
        }}
      />
      <div className="editCuts">
        <Numeric
          label="起点（秒）"
          value={start}
          max={c.seconds}
          onChange={(trimStart) => trim({ trimStart })}
        />
        <Numeric
          label="终点（秒）"
          value={end}
          max={c.seconds}
          onChange={(trimEnd) => trim({ trimEnd })}
        />
        <div className="actions">
          <Button disabled={!valid} icon="play" onClick={() => listen(start, end)}>
            试听选区
          </Button>
          <Button
            className="plain"
            onClick={() => {
              trim({ trimStart: 0, trimEnd: c.seconds })
              listen(0, c.seconds)
            }}
          >
            恢复全长
          </Button>
        </div>
      </div>
      <div className="line markCuts">
        <div className="actions">
          <Button className="plain" onClick={() => trim({ trimStart: +cursor.current.toFixed(4) })}>
            当前位置设为起点
          </Button>
          <Button
            className="plain"
            onClick={() => trim({ trimEnd: Math.min(c.seconds, +cursor.current.toFixed(4)) })}
          >
            设为终点
          </Button>
        </div>
        <small>
          {valid ? '选区 ' + clock(end - start) + ' · 保留原录音' : '请检查切点，选区至少 0.1 秒'}
        </small>
      </div>
      {!audioOnly && (
        <>
          <PaceNote clip={c} />
          <div className="line scriptHeading">
            <b>日文台词</b>
            {c.text && !c.fault && !c.excluded && c.length <= 30 && (
              <Button
                icon="mic"
                className="plain"
                disabled={!canCompare || locked || changed}
                title="使用本地 Whisper small 重新转写已保存选区，保留原台词"
                onClick={compare}
              >
                重新转写对照
              </Button>
            )}
          </div>
          <label className="editScript">
            <textarea
              aria-label="日文台词"
              rows={2}
              value={draft.text}
              disabled={saving}
              placeholder="填写录音对应的台词"
              onChange={(e) => patch({ text: e.target.value })}
            />
          </label>
          {c.suggestion && !draft.dismissSuggestion && (
            <div ref={comparison} className="suggestion">
              <small>
                Whisper 对照稿{c.suggestion === draft.text.trim() ? ' · 与当前台词一致' : ''}
              </small>
              <span>{c.suggestion}</span>
              <div className="actions">
                <Button disabled={locked || stale} onClick={() => patch({ dismissSuggestion: true })}>
                  保留原文
                </Button>
                <Button
                  disabled={locked || stale || c.suggestion === draft.text.trim()}
                  onClick={() =>
                    patch({ text: c.suggestion!, verified: false, dismissSuggestion: true })
                  }
                >
                  填入对照稿
                </Button>
              </div>
            </div>
          )}
          {draft.dismissSuggestion && <small>保存后移除对照稿，撤销可恢复。</small>}
          {c.machine && <small>机器初稿　{c.machine}</small>}
        </>
      )}
      <p className="clipMetrics">
        {c.fault ||
          [
            '已保存选区',
            'RMS ' + c.rms + ' dBFS',
            '近满幅 ' + c.clipping + '%',
            '低电平 ' + c.silence + '%',
            'P10 ' + c.floorDb + ' dBFS',
            ...c.problems,
          ].join(' · ')}
      </p>
      {stale && <p role="alert">录音已更新。请先载入最新内容。</p>}
      <div className="line">
        <label className="skipTraining">
          <input
            type="checkbox"
            checked={draft.excluded}
            disabled={locked}
            onChange={(e) => patch({ excluded: e.target.checked })}
          />
          {audioOnly ? '从项目中排除此条（两种训练共用）' : '排除此条'}
        </label>
        <div className="actions">
          {changed && (
            <Button className="plain" disabled={locked} onClick={() => setDraft(initial(c))}>
              {stale ? (audioOnly ? '载入最新内容' : '载入最新台词') : '撤销修改'}
            </Button>
          )}
          <Button
            disabled={locked || !valid || stale || !changed}
            onClick={() => submit(draft.verified)}
          >
            保存修改
          </Button>
          {!audioOnly && (
            <Button
              className="primary"
              icon="check"
              disabled={
                locked ||
                !valid ||
                stale ||
                draft.excluded ||
                !draft.text.trim() ||
                (!changed && !!c.verified && !suspect(c))
              }
              onClick={() => submit(true, true)}
            >
              {advance && next ? '确认并下一条' : '确认可用'}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

export function TrainingReview({
  subset,
  reportRows,
  clearReport,
  scores,
  project,
  store,
  busy,
}: {
  reportRows?: { label: string; ids: string[] }
  clearReport?: () => void
  scores?: Map<string, number>
  subset?: string[]
  project: Dataset
  store: Save
  busy: boolean
}) {
  const { id } = project
  const batch = useBatch(project, store)
  const dirty = workspace((s) => s.dirty)
  const stats = useMemo(() => summarize(project), [project])
  const issues = useMemo(
    () =>
      new Map(
        [
          ...stats.issues,
          ['超出训练时长', stats.blocked] as [string, Recording[]],
          ['静音或损坏', stats.states[3][1]] as [string, Recording[]],
        ].map(([k, rows]) => [k, new Set(rows.map((c) => c.id))]),
      ),
    [stats],
  )
  const [filters, choose] = useState<string[]>([])
  const [every, requireAll] = useState(false)
  const [expanded, expand] = useState(false)
  const [comparing, compare] = useState(false)
  const locked = dirty || busy || batch.pending
  function reset() {
    batch.clear()
    compare(false)
    play('')
  }
  function changeFilters(next: string[], all = every) {
    if (dirty) return notify('请先保存或撤销当前修改')
    reset()
    choose(next)
    requireAll(all)
  }
  function selected(rows: Recording[]) {
    if (!subset) return rows
    const byId = new Map(rows.map((c) => [c.id, c]))
    return subset.flatMap((key) => byId.get(key) || [])
  }
  const clips = selected(project.clips)
  const reportIds = useMemo(() => reportRows && new Set(reportRows.ids), [reportRows])
  useEffect(() => {
    if (!reportRows) return
    reset()
    search('')
    show('all')
    choose([])
    document.querySelector('.trainingClips')?.scrollIntoView({ block: 'start' })
  }, [reportRows])
  const base = 'training/projects/' + id
  const [active, play] = useState(subset?.[0] || '')
  const [filter, search] = useState('')
  const [view, show] = useState<Filter>('all')
  const { data: q } = useQuery(queue)
  const activeJob = q?.trainingId === id ? q : q?.pending?.find((x) => x.trainingId === id)
  const task = activeJob?.kind === 'training_asr' ? activeJob : undefined
  const last = q?.recent?.find((x) => x.kind === 'training_asr' && x.trainingId === id)
  const current = clips.find((c) => c.id === active)
  const options: [Filter, string][] = [
    ['all', '全部'],
    ['missing', '待补台词'],
    ['review', '待复核'],
    ['mismatch', '疑似错配'],
    ...(project.quality.reviewed || view === 'checked'
      ? [['checked', '错配已核对'] as [Filter, string]]
      : []),
    ...(clips.some((c) => c.suggestion) || view === 'suggestion'
      ? [['suggestion', '有对照稿'] as [Filter, string]]
      : []),
    ['issue', '异常录音'],
    ['ready', '可训练'],
    ['excluded', '已排除'],
  ]
  const match = (c: Recording, k: Filter) =>
    k === 'all' ||
    (k === 'suggestion'
      ? !!c.suggestion
      : k === 'mismatch'
        ? suspect(c)
        : k === 'checked'
          ? !!c.pace?.checked
          : k === 'issue'
            ? !!c.fault || c.problems.length > 0
            : c.state === k)
  function visible(rows: Recording[]) {
    const list = rows.filter(
      (c) =>
        (!reportIds || reportIds.has(c.id)) &&
        match(c, view) &&
        (!filters.length ||
          (every
            ? filters.every((k) => issues.get(k)?.has(c.id))
            : filters.some((k) => issues.get(k)?.has(c.id)))) &&
        (c.label + ' ' + c.text).toLowerCase().includes(filter.trim().toLowerCase()),
    )
    return view === 'mismatch' ? list.sort((a, b) => severity(b) - severity(a)) : list
  }
  const shown = visible(clips)
  const visibleIds = new Set(shown.map((c) => c.id))
  const groups = stats.repeated
    .map(([, rows]) => rows.filter((c) => visibleIds.has(c.id)))
    .filter((rows) => rows.length > 1)
  useEffect(() => {
    batch.clear()
    compare(false)
  }, [project.updated])
  function advance(updated: Dataset) {
    const remaining = visible(selected(updated.clips))
    const order = shown.slice(index + 1).concat(shown.slice(0, index))
    const candidates = new Set(remaining.map((c) => c.id))
    play(order.find((c) => candidates.has(c.id))?.id || remaining[0]?.id || '')
  }
  const index = shown.findIndex((c) => c.id === active)
  const pending = clips.filter((c) => c.state === 'missing')
  const targets = pending.filter((c) => c.length <= 30)
  async function select(key: string) {
    if (!(await clean())) return
    compare(false)
    play(key)
  }
  async function transcribe() {
    if (workspace.getState().dirty) return notify('请先保存台词与切点')
    await api(base + '/transcribe', {})
    await refreshQueue()
    notify(q?.held ? '已排队，请在标题栏继续队列' : '已加入任务队列 · 日语转写')
  }
  return (
    <section className="box trainingClips">
      <div className="sectionhead">
        <b>训练素材</b>
        <div className="actions">
          <input
            type="search"
            aria-label="搜索训练素材"
            placeholder="搜索台词或来源"
            value={filter}
            disabled={dirty || batch.pending}
            onChange={(e) => {
              reset()
              search(e.target.value)
            }}
          />
          {!subset && (
            <Button icon="mic" disabled={busy || !!activeJob || !targets.length} onClick={transcribe}>
              补转写{targets.length ? ' · ' + targets.length : ''}
            </Button>
          )}
        </div>
      </div>
      {task ? (
        <div role="status">
          <small>{task.msg}</small>
          <Meter value={task.percent} label="训练录音转写" />
        </div>
      ) : last &&
        last.state !== 'stopped' &&
        (last.label !== '台词对照转写' ||
          last.state === 'error' ||
          !last.msg.includes('已生成') ||
          clips.some((c) => c.suggestion)) ? (
        <p role="status">
          {last.label !== '台词对照转写' &&
          last.state === 'done' &&
          !pending.length &&
          !clips.some((c) => c.machine && c.state === 'review')
            ? '转写已完成'
            : last.msg}
        </p>
      ) : null}
      {!subset && !!pending.length && (
        <small>
          Whisper small 仅补全本项目的空白台词，机器稿需复核。
          {pending.length > targets.length ? '超过 30 秒的录音请先裁剪。' : ''}
        </small>
      )}
      {!subset && (
        <>
          <TrainingQuality project={project} store={store} busy={busy} />
          <div className="reviewTabs">
            {options.map(([k, title]) => (
              <button
                key={k}
                id={k === 'mismatch' ? 'paceFilter' : undefined}
                aria-pressed={view === k}
                onClick={async () => {
                  if (await clean()) {
                    reset()
                    clearReport?.()
                    show(k)
                    if (k === 'mismatch') {
                      search('')
                      choose([])
                      clearReport?.()
                      document.getElementById('paceFilter')?.scrollIntoView({ block: 'center' })
                    }
                  }
                }}
              >
                {title} <span>{clips.filter((c) => match(c, k)).length}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {reportRows && (
        <div className="batchStrip">
          <b>
            检查报告 · {reportRows.label} · {reportRows.ids.length} 条
          </b>
          <Button
            disabled={locked}
            onClick={() => {
              reset()
              clearReport?.()
            }}
          >
            退出报告筛选
          </Button>
        </div>
      )}
      <div className="batchTools">
        <Button aria-expanded={expanded} onClick={() => expand(!expanded)} icon="settings">
          异常筛选{filters.length ? ' · ' + filters.length : ''}
        </Button>
        {filters.length > 0 && (
          <Button className="plain" disabled={locked} onClick={() => changeFilters([])}>
            清除筛选
          </Button>
        )}
        <small>{shown.length} 条</small>
        <div className="batchRight">
          {!!groups.length && (
            <Button
              disabled={locked}
              aria-pressed={comparing}
              onClick={() => {
                play('')
                compare(!comparing)
              }}
            >
              {comparing ? '收起对比' : '同句对比 · ' + groups.length + ' 组'}
            </Button>
          )}
          <Button aria-pressed={batch.mode} disabled={batch.pending} onClick={batch.toggle}>
            {batch.mode ? '退出多选' : '多选'}
          </Button>
        </div>
      </div>
      {expanded && (
        <div className="issueChoices">
          <div className="line">
            <b>匹配条件</b>
            <div>
              <button
                disabled={locked}
                aria-pressed={!every}
                onClick={() => changeFilters(filters, false)}
              >
                任一满足
              </button>
              <button
                disabled={locked}
                aria-pressed={every}
                onClick={() => changeFilters(filters, true)}
              >
                全部满足
              </button>
            </div>
          </div>
          <div className="issueTags">
            {Array.from(issues, ([k, set]) => {
              const count = clips.filter(
                (c) =>
                  (!reportIds || reportIds.has(c.id)) &&
                  match(c, view) &&
                  set.has(c.id) &&
                  (c.label + ' ' + c.text).toLowerCase().includes(filter.trim().toLowerCase()),
              ).length
              const on = filters.includes(k)
              return (
                <button
                  key={k}
                  aria-pressed={on}
                  disabled={locked || (!on && !count)}
                  onClick={() => changeFilters(on ? filters.filter((x) => x !== k) : [...filters, k])}
                >
                  {k} <b>{count}</b>
                </button>
              )
            })}
          </div>
        </div>
      )}
      {comparing && !!groups.length && (
        <CompareTakes
          id={id}
          groups={groups}
          batch={batch}
          locked={locked}
          close={() => compare(false)}
        />
      )}
      {batch.mode && <BatchBar batch={batch} rows={shown} after={reset} locked={locked} />}
      {view === 'mismatch' && (
        <div className="line rateIntro">
          <small>
            {project.quality.groups.some((g) => g.count >= project.quality.minimum)
              ? '按偏离程度排序。确认后移出此列表，未确认不会自动排除。'
              : '同组可比录音不足 ' + project.quality.minimum + ' 条，暂不判定语速异常。'}
          </small>
          {shown.length > 0 && !current && (
            <Button icon="play" onClick={() => select(shown[0].id)}>
              开始复听
            </Button>
          )}
        </div>
      )}
      {view === 'issue' && (
        <p>
          选区短于 1 秒、长于 15 秒、RMS 低于 −40 dBFS、近满幅采样占比达到 0.1%
          或文件异常时提示。可试听后确认，静音或损坏的录音无法计入有效时长。
        </p>
      )}
      {current && (
        <ClipEditor
          key={current.id}
          clip={current}
          advance={view === 'mismatch' ? advance : undefined}
          canCompare={!activeJob}
          id={id}
          previous={index > 0 ? () => select(shown[index - 1].id) : undefined}
          next={index >= 0 && index + 1 < shown.length ? () => select(shown[index + 1].id) : undefined}
          close={() => select('')}
          store={store}
          busy={busy || batch.pending}
        />
      )}
      <div className="datasetRows">
        {shown.map((c, i) => (
          <div
            key={c.id}
            className={batch.mode ? 'batchRow' : 'clipRow'}
            data-chosen={batch.mode && batch.chosen.has(c.id)}
          >
            <button
              disabled={batch.pending}
              aria-pressed={c.id === active}
              className="recordingRow"
              title={c.id === active ? '收起编辑' : '试听并编辑 ' + c.label}
              onClick={() => select(c.id === active ? '' : c.id)}
            >
              <Icon name={c.id === active ? 'close' : 'play'} />
              <span>
                <b className={c.text ? '' : 'missingTranscript'}>{c.text || '待补台词'}</b>
                <small>
                  {suspect(c) && (
                    <strong className="paceCount">
                      {c.pace?.flag === 'fast' ? '偏快' : '偏慢'} · {Number(c.pace!.rate.toFixed(2))}{' '}
                      字/秒　
                    </strong>
                  )}
                  {c.suggestion && <strong>有对照稿　</strong>}
                  {scores?.has(c.id) && <strong>相似度 {scores.get(c.id)}　</strong>}
                  {c.label}
                  {c.start != null && c.end != null ? ' · ' + clock(c.start) + ' – ' + clock(c.end) : ''}
                  {c.problems.length ? ' · ' + c.problems.join('、') : ''}
                </small>
              </span>
              <span className={'qualityTag ' + c.state}>{status(c)}</span>
              <small>{clock(c.length)}</small>
            </button>
            {batch.mode && (
              <input
                type="checkbox"
                aria-label={'选择 ' + c.label}
                title="按住 Shift 连选"
                checked={batch.chosen.has(c.id)}
                disabled={batch.pending}
                onChange={(e) => batch.mark(shown, i, (e.nativeEvent as MouseEvent).shiftKey)}
              />
            )}
          </div>
        ))}
        {!shown.length && (
          <p>{view === 'mismatch' && !filter ? '暂无待核对的错配提示' : '没有匹配的素材'}</p>
        )}
      </div>
    </section>
  )
}
