import { transcriptionLanguages } from '../services/dialogue'
import { SectionTitle } from '../components/SectionTitle'
import { ask } from '../components/Decision'
import { useLive } from '../services/events'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import {
  api,
  choose,
  client,
  endpoint,
  invalidate,
  projects,
  queue,
  refreshQueue,
  when,
} from '../services/api'
import type { Project, Config, Machine, Detail, Probe } from '../services/types'
import { clean, go, notify, report, workspace } from '../stores/workspace'
import { Button, Choice, ErrorView, Icon, Meter, Numeric, Toggle } from '../components/ui'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { separators } from './Home'
import { change as changeTask } from './Queue'
import { Review } from './Review'
import { SongSeparation, SongTree } from './SongSeparation'

import { tracks } from '../services/tracks'
const labels: Record<string, string> = {
  draft: '待处理',
  queued: '排队中',
  paused: '已暂停',
  stopped: '已取消',
  running: '处理中',
  error: '已中断',
  done: '已完成',
}
const drafts = create<Partial<Record<string, Config>>>(() => ({}))
function open(uid: string, track = '') {
  go('extract', { project: uid, previewTrack: track })
}
function Branch({ job, active }: { job: Project; active: boolean }) {
  const [expanded, set] = useState(active)
  useEffect(() => {
    set(active)
  }, [active])
  const path = 'projects/' + job.uid + '/'
  return (
    <section className={'branch ' + (expanded ? 'expanded' : '')}>
      <div className="branchhead">
        <button
          className="arrow"
          aria-expanded={expanded}
          aria-label="展开项目"
          onClick={() => set(!expanded)}
        >
          <Icon name="next" />
        </button>
        <button
          className="project"
          title={job.cfg.source}
          onClick={() => {
            set(true)
            open(job.uid)
          }}
        >
          <Icon name="project" />
          <span>
            <b>{job.cfg.name}</b>
            <small>
              {when(job.uid)} · {labels[job.status.state]}
            </small>
          </span>
        </button>
      </div>
      <div className="children">
        <Button icon="file" onClick={() => ask(job.cfg.source, { title: '原始媒体', info: true })}>
          原始媒体
        </Button>
        {Object.entries(tracks).map(
          ([k, name]) =>
            job.media &&
            job.files.includes(k + '.wav') && (
              <Button key={k} icon="sound" onClick={() => open(job.uid, k)}>
                {name}.wav
              </Button>
            ),
        )}
        {job.files.includes('rows.json') && (
          <Button icon="file" onClick={() => open(job.uid)}>
            角色切片与校对
          </Button>
        )}
        {job.export && (
          <Button icon="folder" onClick={() => api(path + 'result', {})}>
            导出素材
          </Button>
        )}
        {job.files.includes('worker.log') && (
          <Button icon="file" onClick={() => api(path + 'log', {})}>
            处理日志
          </Button>
        )}
        <Button icon="folder" onClick={() => api(path + 'folder', {})}>
          打开项目目录
        </Button>
      </div>
    </section>
  )
}
export function ProjectTree() {
  const songs = workspace(s => s.page === 'extract' && s.extractMode !== 'dialogue')
  return songs ? <SongTree /> : <DialogueTree />
}
function DialogueTree() {
  const live = useLive()
  const { data: list = [], error } = useQuery({
    ...projects,
    refetchInterval: live
      ? false
      : (q) =>
          q.state.data?.some((j) => ['queued', 'paused', 'running'].includes(j.status.state))
            ? 1200
            : false,
  })
  const [q, search] = useState(''),
    selected = workspace((s) => s.project)
  const filtered = list.filter((j) => j.cfg.name.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <div className="treeInside">
      <div className="line treehead">
        <b>项目目录</b>
        <Button
          id="new"
          icon="plus"
          aria-label="新建项目"
          onClick={async () => {
            if (await clean()) {
              drafts.setState({ fresh: undefined })
              workspace.setState({ page: 'extract', dirty: false, extractMode: 'dialogue', project: '', previewTrack: '' })
            }
          }}
        />
      </div>
      <div className="searchbox">
        <input type="search" aria-label="搜索项目" placeholder="搜索项目" value={q} onChange={(e) => search(e.target.value)} />
      </div>
      <nav id="history">
        {filtered.map((j) => (
          <Branch key={j.uid} active={selected === j.uid} job={j} />
        ))}
        {!filtered.length && (
          <div className="empty">
            <Icon name="project" />
            <b>{error?.message || (q ? '没有匹配的项目' : '暂无项目')}</b>
            <p>选择音频或视频后，项目会出现在这里。</p>
          </div>
        )}
      </nav>
      <div className="treefoot">共 {list.length} 个项目</div>
    </div>
  )
}
function Form({ system: v, job }: { system: Machine; job?: Detail }) {
  const { device, mode, asr, style, clean, shifts, separator, speech, batch } = v.general
  const uid = job?.uid || 'fresh'
  const previous = drafts((s) => s[uid]) || job?.cfg
  const cfg: Config = previous ? {
    ...previous,
    asrLanguage: previous.asrLanguage ?? (previous.japanese ? 'ja' : v.general.asrLanguage),
  } : {
      device,
      mode,
      asr,
      asrLanguage: v.general.asrLanguage,
      style,
      clean,
      shifts,
      separator,
      speech,
      batch,
      track: 0,
      name: '',
      sub: '',
      refs: '',
      japanese: false,
      start: 0,
      length: 0,
      offset: 0,
      source: '',
    }
  const patch = (change: Partial<Config>) => drafts.setState({ [uid]: { ...cfg, ...change } })
  const [preview, show] = useState(false)
  const probe = useQuery({
    queryKey: ['probe', cfg.source],
    queryFn: () => api<Probe>('probe', { source: cfg.source }),
    enabled: !!cfg.source,
    staleTime: Infinity,
  })
  async function pick() {
    const source = await choose('source')
    if (!source) return
    const draft = await api<Project & Probe>('drafts', { ...cfg, source, name: '', track: 0 })
    client.setQueryData(['probe', source], {
      tracks: draft.tracks,
      name: draft.name,
      duration: draft.duration,
    })
    open(draft.uid)
    await invalidate('projects')
  }
  async function run() {
    if (!cfg.source) return notify('请先选择音视频文件')
    const created = await api<Project>('projects', { ...cfg, draft: job?.uid })
    drafts.setState({ [uid]: undefined })
    await Promise.all([invalidate('projects', 'projects/' + created.uid), refreshQueue()])
    open(created.uid)
  }
  const roles = cfg.mode === 'roles'
  return (
    <>
      <header>
        <div>
          <SectionTitle english="Separation">分离提取</SectionTitle>
          <p>提取多语种对白，按角色整理参考录音与训练素材。</p>
        </div>
        <span className="chip">本地处理</span>
      </header>
      <section className="panel">
        <div className="sectionhead">
          <b>音视频来源</b>
          <small>{probe.data ? clock(probe.data.duration) : '支持视频与常见音频格式'}</small>
        </div>
        <Button id="pick" className="source" icon="sound" onClick={pick}>
          <span>
            <b>{cfg.source ? cfg.source.split(/[\\/]/).pop() : '选择视频或音频'}</b>
            <small>{cfg.source || 'MKV、MP4、WAV、FLAC、MP3 等'}</small>
          </span>
          <em>浏览文件</em>
        </Button>
        {cfg.source && (
          <>
            <div className="grid detail">
              <label>
                项目名称
                <input value={cfg.name} onChange={(e) => patch({ name: e.target.value })} />
              </label>
              <div>
                音轨
                <div className="line">
                  <Choice
                    label="音轨"
                    value={cfg.track}
                    options={(probe.data?.tracks || []).map((t, i) => [i, t])}
                    onChange={(track) => patch({ track })}
                  />
                  <Button onClick={() => show(!preview)}>{preview ? '收起' : '试听'}</Button>
                </div>
              </div>
            </div>
            {probe.error && <p>{probe.error.message}</p>}
            {preview && (
              <AudioPlayer
                key={[cfg.track, cfg.start, cfg.source].join('/')}
                path="preview"
                body={{ source: cfg.source, track: cfg.track, start: cfg.start }}
                auto
              />
            )}
          </>
        )}
      </section>
      <section className="panel">
        <div className="sectionhead">
          <b>处理方式</b>
        </div>
        <div className="grid modes">
          {[
            ['track', '仅提取人声', '保留整条单声道人声 WAV'],
            ['roles', '提取并按角色切句', '检测语音、比对声纹、校对与导出'],
          ].map(([k, title, desc]) => (
            <label key={k}>
              <input
                type="radio"
                name="mode"
                value={k}
                checked={cfg.mode === k}
                onChange={() => patch({ mode: k })}
              />
              <span>
                <b>{title}</b>
                <small>{desc}</small>
              </span>
            </label>
          ))}
        </div>
        <div className="grid detail separatorControls">
          <label htmlFor="separatorTrigger">人声分离模型</label>
          <Choice
            label="人声分离模型"
            id="separatorTrigger"
            value={cfg.separator}
            disabled={cfg.clean}
            onChange={(separator) => patch({ separator })}
            options={separators}
          />
          <Toggle
            label="已是纯对白，跳过分离"
            value={cfg.clean}
            onChange={(clean) => patch({ clean })}
          />
        </div>
        {!cfg.clean && !v.paths[cfg.separator] && <p className="warning">请先在「环境配置 → 分离提取」安装所选模型。</p>}
        {roles && (
          <div className="grid detail">
            {(['sub', 'refs'] as const).map((k, i) => (
              <label key={k}>
                {i ? '角色参考库' : '字幕文件'} <small>可选</small>
                <div className="line">
                  <input
                    value={cfg[k]}
                    onChange={(e) => patch({ [k]: e.target.value })}
                    placeholder={i ? '选择含角色子目录的文件夹' : '无字幕时使用 Silero VAD'}
                  />
                  <Button
                    onClick={async () => {
                      const value = await choose(k)
                      if (value) patch({ [k]: value })
                    }}
                  >
                    选择
                  </Button>
                </div>
              </label>
            ))}
            <Toggle
              label="Whisper 对白转写"
              disabled={cfg.japanese}
              value={cfg.asr && !cfg.japanese}
              onChange={(asr) => patch({ asr })}
            />
            <Toggle
              label="使用字幕作为原文"
              value={cfg.japanese}
              onChange={(japanese) => patch({ japanese })}
            />
            {cfg.asr && !cfg.japanese && !v.paths.asr && (
              <div className="line" style={{ gridColumn: '1 / -1' }}>
                <small>转写需要 Whisper small，已有原文字幕可跳过。</small>
                <Button onClick={() => go('setup', { setupTab: 'separation' })}>配置转写模型</Button>
              </div>
            )}
            {(cfg.asr || cfg.japanese) && (
              <>
                <label>
                  {cfg.japanese ? '字幕原文语言' : '转写语言'}
                  <Choice
                    label={cfg.japanese ? '字幕原文语言' : '转写语言'}
                    value={cfg.asrLanguage}
                    options={cfg.japanese
                      ? transcriptionLanguages.map(([id, text]) => [id, id === 'auto' ? '未标注' : text])
                      : transcriptionLanguages}
                    onChange={(asrLanguage) => patch({ asrLanguage })}
                  />
                </label>
                <small>{cfg.japanese
                  ? '直接采用字幕，不运行 Whisper。混合语种可在审听时逐句标注。'
                  : '自动检测按句识别原文，不翻译。短句或单一语种素材可指定语言。'}</small>
              </>
            )}
          </div>
        )}
        <details>
          <summary>
            音轨与时间设置　
            <small>
              {cfg.device} · {cfg.start} 秒起 · {cfg.length ? cfg.length + ' 秒' : '到结尾'}
            </small>
          </summary>
          <div className="grid three">
            <div>
              计算设备
              <Choice
                label="计算设备"
                value={cfg.device}
                onChange={(device) => patch({ device })}
                options={[
                  ['auto', '自动 · 优先 CUDA'],
                  ['cpu', 'CPU'],
                  ['cuda', 'CUDA'],
                ]}
              />
            </div>
            <Numeric
              label="原片起点（秒）"
              max={1e7}
              value={cfg.start}
              onChange={(start) => patch({ start })}
            />
            <Numeric
              label="处理时长（秒）"
              max={1e7}
              value={cfg.length}
              onChange={(length) => patch({ length })}
            />
            {roles && (
              <>
                <label>
                  ASS 样式
                  <input value={cfg.style} onChange={(e) => patch({ style: e.target.value })} />
                </label>
                <Numeric
                  label="字幕偏移（秒）"
                  min={-1e7}
                  max={1e7}
                  value={cfg.offset}
                  onChange={(offset) => patch({ offset })}
                />
              </>
            )}
          </div>
        </details>
      </section>
      <footer>
        <small>首次可先试跑 30 秒。</small>
        <Button
          className="primary"
          id="run"
          disabled={!cfg.source || ![cfg.start, cfg.length, cfg.offset].every(Number.isFinite)}
          onClick={run}
        >
          开始处理 →
        </Button>
      </footer>
    </>
  )
}
function Result({ job: j }: { job: Detail }) {
  const [name, set] = useState(j.cfg.name)
  const [focus, setFocus] = useState<number>()
  const path = 'projects/' + j.uid
  const running = ['running', 'queued', 'paused'].includes(j.status.state)
  useEffect(() => {
    if (!running) void invalidate('projects')
  }, [running])
  const taskId = j.status.taskId
  const { data: canRetry } = useQuery({
    ...queue,
    select: (q) =>
      !!taskId && !!q.recent?.some((t) => t.id === taskId && ['error', 'stopped'].includes(t.state)),
  })
  async function control(op: string) {
    if (!taskId || workspace.getState().dirty) return notify('请先保存修订')
    await changeTask(op, taskId)
    await invalidate(path, 'projects')
    if (op !== 'pause' && client.getQueryData(queue.queryKey)?.held)
      notify('任务已排队，请在标题栏继续队列')
  }
  async function rename() {
    if (name.trim() === j.cfg.name) return set(j.cfg.name)
    try {
      const r = await api<{ name: string }>(path + '/rename', { name })
      set(r.name)
      await invalidate(path, 'projects')
    } catch (e) {
      set(j.cfg.name)
      report(e)
    }
  }
  async function action(k: string, body: Record<string, unknown> = {}) {
    if (workspace.getState().dirty) return notify('请先保存修订')
    if (k === 'stop' && !(await ask('确定停止处理？'))) return
    if (
      k === 'export' &&
      !j.rows.some((x) => x.group === '训练候选') &&
      !(await ask('尚无训练候选，仍要导出待复核音频和空训练清单吗？'))
    )
      return
    if (k.startsWith('clips/')) setFocus(Number(k.split('/')[1]))
    await api(path + '/' + k, body)
    await Promise.all([invalidate(path, 'projects'), refreshQueue()])
  }
  return (
    <>
      <header className="projectHeading">
        <div>
          <h1>
            <input
              id="projectTitle"
              aria-label="项目标题"
              value={name}
              onChange={(e) => set(e.target.value)}
              onBlur={rename}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
              }}
            />
          </h1>
          <p>
            {j.cfg.mode === 'roles' ? '角色切句' : '整轨人声'} ·{' '}
            {j.cfg.clean ? '跳过分离' : separators.find(([k]) => k === j.cfg.separator)?.[1]} · 音轨{' '}
            {j.cfg.track + 1} · {clock(j.cfg.start)} 起
          </p>
        </div>
        <div className="actions">
          <Button icon="folder" onClick={() => api(path + '/folder', {})}>
            项目目录
          </Button>
          <Button
            icon="copy"
            onClick={async () => {
              if (await clean()) {
                drafts.setState({ fresh: { ...j.cfg, name } })
                workspace.setState({ project: '', dirty: false, previewTrack: '' })
              }
            }}
          >
            复用参数
          </Button>
        </div>
      </header>
      {(running || ['error', 'stopped'].includes(j.status.state)) && (
        <section className="panel">
          <div className="sectionhead">
            <b>{j.status.msg}</b>
            <div className="taskActions">
              {running &&
                taskId &&
                (j.status.state === 'paused' ? (
                  <Button className="primary" onClick={() => control('resume')}>
                    继续任务
                  </Button>
                ) : (
                  <Button onClick={() => control('pause')}>暂停任务</Button>
                ))}
              {running ? (
                <Button onClick={() => action('stop')}>取消任务</Button>
              ) : (
                <>
                  <Button
                    disabled={!j.files.includes('worker.log')}
                    onClick={() => api(path + '/log', {})}
                  >
                    查看日志
                  </Button>
                  {canRetry && (
                    <Button className="primary" onClick={() => control('retry')}>
                      重试任务
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
          {j.status.state === 'running' && <Meter label="处理进度" value={j.status.percent} />}
        </section>
      )}
      {!running && j.media && <Review job={j} action={action} focus={focus} />}
    </>
  )
}
export function Separation({ system }: { system: Machine }) {
  const mode = workspace(s => s.extractMode)
  return <>
    <div className="extractModeRow">
      <div className="extractMode" role="group" aria-label="分离流程" data-mode={mode}>
        <Button aria-pressed={mode === 'dialogue'} onClick={() => mode !== 'dialogue' && go('extract', { extractMode: 'dialogue' })}>对白提取</Button>
        <Button aria-pressed={mode === 'song'} onClick={() => mode !== 'song' && go('extract', { extractMode: 'song' })}>歌曲分离</Button>
      </div>
    </div>
    {mode === 'song' ? <SongSeparation /> : <DialogueSeparation system={system} />}
  </>
}
function DialogueSeparation({ system }: { system: Machine }) {
  const live = useLive()
  const uid = workspace((s) => s.project)
  const { data, error } = useQuery({
    ...endpoint<Detail>('projects/' + uid),
    enabled: !!uid,
    refetchInterval: live
      ? false
      : (q) =>
          ['queued', 'paused', 'running'].includes(q.state.data?.status.state || '') ? 850 : false,
  })
  if (!uid) return <Form system={system} />
  if (error) return <ErrorView error={error} />
  if (!data) return <p>正在读取项目…</p>
  return data.status.state === 'draft' ? (
    <Form key={uid} system={system} job={data} />
  ) : (
    <Result key={uid} job={data} />
  )
}
