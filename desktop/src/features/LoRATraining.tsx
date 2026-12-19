import { ask } from '../components/Decision'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Numeric, Choice, Meter, ErrorView } from '../components/ui'
import { clock } from '../components/AudioPlayer'
import { api, endpoint, invalidate, queue, refreshQueue } from '../services/api'
import { go, notify, workspace } from '../stores/workspace'
import { selectVoice } from '../stores/profiles'
import type { Speech } from '../services/types'
import { LossChart, Checkpoints, durationLabel } from './TrainingInsights'
import { change, stop } from './Queue'
import type { Dataset } from './TrainingProjects'

type Params = {
  rank: number
  steps: number
  rate: number
  interval: number
  accumulation: number
  seed: number
}
type Run = {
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
const env = endpoint<{ ready: boolean; free: number }>('training/environment')
export function LoRATraining({ project, busy }: { project: Dataset; busy: boolean }) {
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
  const { data: info } = useQuery({ ...env, enabled: open })
  const [name, rename] = useState(project.role)
  const [params, set] = useState(defaults)
  const patch = (values: Partial<Params>) => set((p) => ({ ...p, ...values }))
  const ready = project.clips.filter((c) => c.state === 'ready')
  const flagged = ready.filter((c) => c.pace?.flag && !c.pace.checked).length
  const length = ready.reduce((n, c) => n + c.length, 0)
  const short = ready.find((c) => c.length < 0.5 || c.length > 30)
  const { steps, rank, accumulation, interval, rate, seed } = params
  function disabledReason() {
    if (dirty) return '请先保存素材修改'
    if (busy) return '请等待素材导入完成'
    if (active) return '请等待当前任务完成'
    if (ready.length < 2) return '至少需要两条可训练录音'
    if (short) return '请裁剪或排除范围外的录音（0.5 至 30 秒） · ' + short.label
    if (!info?.ready) return '请先配置 v5 标准模型和训练环境'
    if (info.free < 3 * 1024 ** 3) return '请预留至少 3 GiB 磁盘空间'
    if (!name.trim()) return '请填写音色名称'
    if (![steps, interval, accumulation, seed].every(Number.isInteger))
      return '步数、保存间隔、梯度累积和种子需为整数'
    if (steps < 1 || steps > 30000) return '训练步数为 1 至 30000'
    if (interval < 1 || interval > steps) return '保存间隔需在 1 至总步数之间'
    if (accumulation < 1 || accumulation > 16) return '梯度累积为 1 至 16'
    if (!(rate >= 0.000001 && rate <= 0.001)) return '学习率为 0.000001 至 0.001'
    if (seed < 0 || seed > 2147483647) return '种子为 0 至 2147483647'
    return ''
  }
  const reason = disabledReason()
  async function start() {
    if (reason) return
    if (
      !(await ask(
        '开始训练「' +
          name.trim() +
          '」？\n将使用已保存的 ' +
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
    await api(base + '/train', { name: name.trim(), ...params })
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
    const speech = await api<Speech>('tts/info')
    if (speech.version !== 'v5' || !speech.paths.v5) return notify('请先在首页选择 v5 标准模型')
    if (!speech.voices.some((v) => v.id === run.voiceId)) return invalidate(base + '/runs')
    selectVoice(speech, run.voiceId)
    go('generate')
  }
  const results = runs.filter((r) => r.state === 'done' && r.passed)
  const recent = runs.find((r) => r.id === (task?.id || last?.id))
  const [chosen, choose] = useState('')
  const result = results.find((r) => r.id === chosen) || results[0]
  useEffect(() => choose(''), [results[0]?.id])
  const reveal = (run: Run) => api(base + '/runs/' + run.id + '/open', {})
  const paused = task?.state === 'paused'
  return (
    <section className="box loraPanel">
      <div className="line">
        <div className="loraHeading">
          <b>LoRA 角色训练</b>
          <small>v5 Small · 标准版</small>
        </div>
        {!task && (
          <Button icon="training" aria-expanded={open} onClick={() => toggle(!open)}>
            {open ? '收起设置' : '训练设置'}
          </Button>
        )}
        {task && (
          <div className="actions">
            <Button
              disabled={q?.id === task.id && q?.cancelling}
              onClick={() => change(paused ? 'resume' : 'pause', task.id)}
            >
              {paused ? '继续训练' : '暂停训练'}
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
            <small>{q?.held ? '队列已暂停，请在标题栏继续队列' : '暂停后从最近的完整检查点继续'}</small>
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
              {recent?.savedStep ? '从断点继续' : '重试训练'}
            </Button>
          </div>
        </div>
      )}
      {open && !task && (
        <div className="loraSettings">
          <div className="loraFields">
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
            <label>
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
            </label>
            <Numeric
              label="学习率"
              value={rate}
              min={0.000001}
              max={0.001}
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
                set(defaults)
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
              每批 1 条，启用梯度检查点，优先 BF16。长片段会增加显存占用。保留最近的训练断点和最终权重。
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
                r.name + ' · ' + new Date(r.timestamp * 1000).toLocaleString(),
              ])}
              onChange={choose}
            />
          </div>
          <div className="line">
            <small>
              {result.count} 条 · {clock(result.duration)} · Rank {result.params.rank} · {result.step} 步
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
