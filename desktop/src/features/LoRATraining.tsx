import { ask } from '../components/Decision'
import { summarize } from './trainingStats'
import { useEffect, useState, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Numeric, Choice, Meter, ErrorView } from '../components/ui'
import { clock } from '../components/AudioPlayer'
import { api, endpoint, invalidate, queue, refreshQueue, withEmbeddings } from '../services/api'
import { go, notify, workspace } from '../stores/workspace'
import { selectVoice } from '../stores/profiles'
import { adapterModel } from '../services/models'
import type { Speech, Version } from '../services/types'
import { LossChart, Checkpoints, durationLabel } from './TrainingInsights'
import { change, stop } from './Queue'
import type { Dataset } from './TrainingProjects'

type Params = {
  method?: 'lora' | 'embedding'
  rank: number
  steps: number
  rate: number
  interval: number
  accumulation: number
  seed: number
}
type Run = {
  version?: Version
  id: string
  state: string
  msg: string
  name: string
  count: number
  duration: number
  timestamp: number
  params: Params
  step: number
  savedStep: number
  seconds?: number
  loss?: number
  peak?: number
  voiceId?: string
  passed?: boolean
  resumedFrom?: number
}
const defaults: Params = { rank: 16, steps: 500, rate: 0.0001, interval: 100, accumulation: 1, seed: 42 }
const embeddingDefaults: Params = { ...defaults, method: 'embedding', rate: 0.01, accumulation: 4 }
const env = endpoint<{ ready: boolean; free: number; version: Version; embedding?: boolean }>('training/environment')
export function LoRATraining({
  project,
  busy,
  inspect,
}: {
  project: Dataset
  busy: boolean
  inspect: (row: { label: string; ids: string[] }) => void
}) {
  const id = project.id,
    base = 'training/projects/' + id
  const dirty = workspace((s) => s.dirty)
  const { data: q } = useQuery(queue)
  const active = q?.trainingId === id ? q : q?.pending?.find((t) => t.trainingId === id)
  const task = active?.kind === 'training_lora' ? active : undefined
  const last = q?.recent?.find((t) => t.kind === 'training_lora' && t.trainingId === id)
  const { data: runs = [], error } = useQuery({
    ...endpoint<Run[]>(base + '/runs'),
    refetchOnMount: 'always',
  })
  useEffect(() => {
    void invalidate(base + '/runs')
  }, [base, last?.id, last?.updated, task?.state])
  const [open, toggle] = useState(false)
  const { data: info } = useQuery(env)
  const [name, rename] = useState(project.role)
  const [params, set] = useState(defaults)
  const patch = (values: Partial<Params>) => set((p) => ({ ...p, ...values }))
  const analysis = useMemo(() => summarize({
    ...project,
    clips: project.clips.filter((c) => !c.language || c.language === 'ja'),
  }), [project])
  const { ready, blocked, states } = analysis
  const [reportOpen, showReport] = useState(false)
  const checks: [string, typeof ready][] = [
    ['超出训练时长', blocked],
    ...states.slice(1),
    ['语速待核对', ready.filter((c) => c.pace?.flag && !c.pace.checked)],
    ['音频需留意', ready.filter((c) => c.problems.length || c.silence! >= 40)],
    [
      '同句多录',
      analysis.repeated
        .map(([, rows]) => rows.filter((c) => c.state === 'ready'))
        .filter((rows) => rows.length > 1)
        .flat(),
    ],
  ]
  const flagged = ready.filter((c) => c.pace?.flag && !c.pace.checked).length
  const length = ready.reduce((n, c) => n + c.length, 0)
  const short = ready.find((c) => c.length < 0.5 || c.length > 30)
  const { steps, rank, accumulation, interval, rate, seed } = params
  const embedding = params.method === 'embedding'
  const maxRate = embedding ? 0.1 : 0.001
  function disabledReason() {
    if (dirty) return '请先保存素材修改'
    if (busy) return '请等待素材导入完成'
    if (active) return '请等待当前任务完成'
    if (ready.length < 2) return '至少需要两条可训练的日语录音'
    if (short) return '请裁剪或排除范围外的录音（0.5 至 30 秒） · ' + short.label
    if (!info?.ready) return '请先配置所选版本的标准模型和训练环境'
    if (embedding && !info.embedding) return '请先在训练环境选择支持说话人嵌入的 V5 Small 运行包'
    if (info.free < 3 * 1024 ** 3) return '请预留至少 3 GiB 磁盘空间'
    if (!name.trim()) return '请填写音色名称'
    if (![steps, interval, accumulation, seed].every(Number.isInteger))
      return '步数、保存间隔、梯度累积和种子需为整数'
    if (steps < 1 || steps > 30000) return '训练步数为 1 至 30000'
    if (interval < 1 || interval > steps) return '保存间隔需在 1 至总步数之间'
    if (accumulation < 1 || accumulation > 16) return '梯度累积为 1 至 16'
    if (!(rate >= 0.000001 && rate <= maxRate)) return '学习率为 0.000001 至 ' + maxRate
    if (seed < 0 || seed > 2147483647) return '种子为 0 至 2147483647'
    return ''
  }
  const reason = disabledReason()
  async function start() {
    if (reason || !info) return
    if (
      !(await ask(
        '开始训练「' +
          name.trim() +
          '」？\n使用 ' +
          info.version +
          ' Small 标准版 · ' + (embedding ? '说话人嵌入' : 'LoRA') + ' · 已保存的 ' +
          ready.length +
          ' 条录音，共 ' +
          clock(length) +
          '，训练 ' +
          steps +
          ' 步。' +
          (flagged ? '\n其中 ' + flagged + ' 条疑似错配，仍将纳入训练。可取消后先复听。' : '') +
          '\n将释放常驻生成模型并占用显卡。训练期间修改素材不会影响本次任务。',
      ))
    )
      return
    await api(base + '/train', {
      updated: project.updated,
      clipIds: ready.map((c) => c.id),
      name: name.trim(),
      version: info.version,
      ...params,
    })
    await refreshQueue()
    toggle(false)
    notify(q?.held ? '已排队，请在标题栏继续队列' : '已提交角色训练')
  }
  async function publish(run: Run) {
    await api(base + '/runs/' + run.id + '/publish', {})
    await invalidate('tts/info', base + '/runs')
    notify('已加入音色库 · ' + run.name)
  }
  async function useVoice(run: Run) {
    if (dirty) return notify('请先保存素材修改')
    const speech = withEmbeddings(await api<Speech>('tts/info'))
    const voice = speech.voices.find((v) => v.id === run.voiceId)
    if (!voice) return invalidate(base + '/runs')
    const model = adapterModel(speech, voice.base, run.version || 'v5')
    if (!model) return notify('请先在「环境配置 → 生成与训练」安装 ' + (run.version || 'v5') + ' Small')
    selectVoice(speech, run.voiceId, model)
    go('generate')
  }
  const results = runs.filter((r) => r.state === 'done' && r.passed)
  const recent = runs.find((r) => r.id === (task?.id || last?.id))
  const [chosen, choose] = useState('')
  const result = results.find((r) => r.id === chosen) || results[0]
  useEffect(() => choose(''), [results[0]?.id])
  const reveal = (run: Run) => api(base + '/runs/' + run.id + '/open', {})
  const paused = task?.state === 'paused'
  const embeddingTask = task?.model?.includes('说话人嵌入')
  return (
    <section className="box loraPanel">
      <div className="line">
        <div className="loraHeading">
          <b>{(task ? embeddingTask : embedding) ? '说话人嵌入训练' : 'LoRA 角色训练'}</b>
          <small>{task?.model || (info ? info.version + ' Small · 标准版' : '')}</small>
        </div>
        {!task && (
          <div className="actions">
            <Button aria-expanded={reportOpen} onClick={() => showReport(!reportOpen)} icon="file">
              {reportOpen ? '收起报告' : '训练前检查'}
            </Button>
            <Button icon="training" aria-expanded={open} onClick={() => toggle(!open)}>
              {open ? '收起设置' : '训练设置'}
            </Button>
          </div>
        )}
        {task && (
          <div className="actions">
            <Button
              disabled={q?.id === task.id && q?.cancelling}
              onClick={() => change(paused ? 'resume' : 'pause', task.id)}
            >
              {paused ? (embeddingTask ? '重新开始' : '继续训练') : '暂停训练'}
            </Button>
            <Button
              disabled={q?.id === task.id && q?.cancelling}
              onClick={async () => {
                if (await ask('取消本次训练？已保存的检查点会保留。')) return stop(task.id)
              }}
            >
              取消训练
            </Button>
          </div>
        )}
      </div>
      {reportOpen && !task && (
        <div className="trainReport">
          <div className="line">
            <b>{reason ? '暂不能开始训练' : '可以开始训练'}</b>
            <small>
              {ready.length} 条纳入 · {clock(length)} · {project.clips.length - ready.length} 条未纳入
            </small>
          </div>
          <p>{reason || '素材、训练环境及参数通过基础检查。'}</p>
          <div className="reportFacts">
            <span>录音 ≥ 2 条 · {ready.length >= 2 ? '通过' : '不足'}</span>
            <span>时长 0.5–30 秒 · {blocked.length ? '超限 ' + blocked.length + ' 条' : '无超限'}</span>
            <span>
              {info?.version} Small · {info?.ready ? '已就绪' : '待配置'}
            </span>
            <span>
              磁盘 ≥ 3 GiB · {info ? (info.free / 1024 ** 3).toFixed(1) + ' GiB 可用' : '待检测'}
            </span>
          </div>
          <div className="issueTags">
            {checks.map(([label, rows]) => (
              <button
                key={label}
                disabled={!rows.length || busy || dirty}
                onClick={() => inspect({ label, ids: rows.map((c) => c.id) })}
              >
                {label} <b>{rows.length}</b>
              </button>
            ))}
          </div>
          <small>
            点击数量查看对应录音。语速、音频及同句多录仅供复听，不会自动排除。
            {ready.length > 0 && (steps * accumulation) / ready.length > 50
              ? '预计超过 50 轮，建议减少步数或补充素材。'
              : ''}
          </small>
        </div>
      )}
      {task && (
        <div className="loraTask" role="status">
          <div className="line">
            <b>
              {task.text} · {task.msg}
            </b>
            <small>{task.model}</small>
          </div>
          <Meter
            label="角色训练进度"
            value={task.percent ?? (recent ? (recent.step / recent.params.steps) * 100 : 0)}
          />
          <div className="line">
            <small>
              已保存 {task.savedStep ?? recent?.savedStep ?? 0} 步
              {(task.loss ?? recent?.loss) != null ? ' · 损失 ' + (task.loss ?? recent?.loss) : ''}
            </small>
            {task.state === 'running' && (
              <small>
                {task.etaSeconds == null
                  ? '正在估算训练耗时'
                  : task.etaSeconds > 0
                    ? '预计剩余 ' + durationLabel(task.etaSeconds)
                    : '即将完成'}
              </small>
            )}
            <small>{embeddingTask ? '仅保存嵌入权重，暂停后会从头训练' : q?.held ? '队列已暂停，请在标题栏继续队列' : '暂停后从最近的完整检查点继续'}</small>
          </div>
          {task.id && (
            <LossChart
              key={task.id + task.state}
              path={base + '/runs/' + task.id}
              live={task.state === 'running'}
            />
          )}
        </div>
      )}
      {!task && last && (last.state === 'error' || last.state === 'stopped') && (
        <div className="line loraNotice">
          <small>
            {last.state === 'error' ? last.msg : '训练已取消'}
            {recent?.savedStep ? ' · 已保存 ' + recent.savedStep + ' 步' : ''}
          </small>
          <div className="actions">
            {recent && (
              <Button icon="folder" onClick={() => reveal(recent)}>
                查看日志
              </Button>
            )}
            <Button disabled={!!active} onClick={() => change('retry', last.id)}>
              {recent?.params.method === 'embedding' ? '重新训练' : recent?.savedStep ? '从断点继续' : '重试训练'}
            </Button>
          </div>
        </div>
      )}
      {open && !task && (
        <div className="loraSettings">
          <div className="loraFields">
            <label>
              训练方式
              <Choice
                label="训练方式"
                value={params.method || 'lora'}
                options={[['lora', 'LoRA'], ['embedding', '说话人嵌入 · V5']]}
                onChange={(method) => set(method === 'embedding' ? embeddingDefaults : defaults)}
              />
            </label>
            <label>
              音色名称
              <input
                aria-label="音色名称"
                maxLength={80}
                value={name}
                onChange={(e) => rename(e.target.value)}
              />
            </label>
            <Numeric
              label="训练步数"
              value={steps}
              min={1}
              max={30000}
              step={1}
              onChange={(steps) =>
                patch({ steps, interval: steps > 0 ? Math.min(steps, interval) : interval })
              }
            />
            <Numeric
              label="每隔几步保存"
              value={interval}
              min={1}
              max={steps}
              step={1}
              onChange={(interval) => patch({ interval })}
            />
            {!embedding && <label>
              LoRA Rank
              <Choice
                label="LoRA Rank"
                value={rank}
                options={[
                  [8, '8'],
                  [16, '16'],
                  [32, '32'],
                ]}
                onChange={(rank) => patch({ rank })}
              />
            </label>}
            <Numeric
              label="学习率"
              value={rate}
              min={0.000001}
              max={maxRate}
              onChange={(rate) => patch({ rate })}
            />
            <Numeric
              label="梯度累积"
              value={accumulation}
              min={1}
              max={16}
              step={1}
              onChange={(accumulation) => patch({ accumulation })}
            />
            <Numeric
              label="随机种子"
              value={seed}
              min={0}
              max={2147483647}
              step={1}
              onChange={(seed) => patch({ seed })}
            />
            <Button
              className="plain"
              icon="refresh"
              onClick={() => {
                set(embedding ? embeddingDefaults : defaults)
                rename(project.role)
              }}
            >
              恢复默认
            </Button>
          </div>
          <div className="loraSummary">
            <div className="line">
              <b>
                {ready.length} 条可训练 · {clock(length)}
              </b>
              <small>
                {project.clips.length - ready.length} 条未纳入
                {ready.length && steps > 0 && accumulation > 0
                  ? ' · 约 ' + ((steps * accumulation) / ready.length).toFixed(1) + ' 轮'
                  : ''}
              </small>
            </div>
            <p>
              每批 1 条，启用梯度检查点，优先 BF16。{embedding
                ? '固定 V5 Small 底模，只训练说话人嵌入。检查点可试听和入库，中断后需从头训练。'
                : '长片段会增加显存占用。保留最近的训练断点和最终权重。'}
            </p>
            {flagged > 0 && (
              <small>可训练素材中有 {flagged} 条疑似错配，建议先在「训练素材」里复听。</small>
            )}
            {ready.length > 0 && (steps * accumulation) / ready.length > 50 && (
              <small>同一录音将重复训练较多次，建议减少步数或增加素材，降低过拟合风险。</small>
            )}
          </div>
          <div className="line">
            <small>{reason || '仅使用当前保存的台词与选区，训练结束后可手动加入音色库。'}</small>
            <div className="actions">
              <Button
                className="plain"
                disabled={dirty}
                onClick={() => go('training', { trainingTab: 'environment' })}
              >
                查看训练环境
              </Button>
              <Button className="primary" icon="training" disabled={!!reason} onClick={start}>
                开始训练
              </Button>
            </div>
          </div>
        </div>
      )}
      {error && <ErrorView error={error} />}
      {result && (
        <div className="loraResult">
          <div className="line">
            <b>训练结果</b>
            <Choice
              label="选择训练结果"
              value={result.id}
              options={results.map((r) => [
                r.id,
                r.name +
                  ' · ' +
                  (r.version || 'v5') +
                  (r.params.method === 'embedding' ? ' · 说话人嵌入' : ' · LoRA') +
                  ' · ' +
                  new Date(r.timestamp * 1000).toLocaleString(),
              ])}
              onChange={choose}
            />
          </div>
          <div className="line">
            <small>
              {result.count} 条 · {clock(result.duration)} · {result.params.method === 'embedding' ? '说话人嵌入' : 'Rank ' + result.params.rank} · {result.step} 步
              · 损失 {result.loss}
              {result.seconds ? ' · 本次用时 ' + durationLabel(result.seconds) : ''}
              {result.peak ? ' · 显存峰值 ' + (result.peak / 1024 ** 3).toFixed(2) + ' GiB' : ''}
            </small>
            <div className="actions">
              {!task && (
                <Button
                  icon="copy"
                  onClick={() => {
                    set(result.params)
                    rename(result.name)
                    toggle(true)
                  }}
                >
                  复用参数
                </Button>
              )}
              <Button icon="folder" onClick={() => reveal(result)}>
                结果目录
              </Button>
              {result.voiceId ? (
                <Button className="primary" icon="speak" onClick={() => useVoice(result)}>
                  用于生成
                </Button>
              ) : (
                <Button className="primary" icon="library" onClick={() => publish(result)}>
                  加入音色库
                </Button>
              )}
            </div>
          </div>
          {!task && (
            <>
              <LossChart key={result.id} path={base + '/runs/' + result.id} />
              <Checkpoints key={result.id} project={id} run={result.id} />
            </>
          )}
        </div>
      )}
    </section>
  )
}
