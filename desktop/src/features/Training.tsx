import { SectionTitle } from '../components/SectionTitle'
import { ask } from '../components/Decision'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button, Choice, ErrorView, Line, Meter, Panel } from '../components/ui'
import { api, endpoint, invalidate, queue, refreshQueue, size } from '../services/api'
import type { Machine, Version } from '../services/types'
import { TrainingProjects, newTraining } from './TrainingProjects'
import { go, notify, workspace, useRvcTraining } from '../stores/workspace'
import { RvcEnvironment } from './RvcTraining'
import { returnToCover } from './CoverTraining'
import { stop } from './Queue'

type Report = {
  taskId: string
  trial: boolean
  passed: boolean
  timestamp: number
  msg: string
  python?: string
  torch?: string
  audio?: string
  peft?: string
  accelerate?: string
  transformers?: string
  precision?: string
  cuda?: string
  gpu?: string
  peak?: number
  reserved?: number
  seconds?: number
  loss?: number
}
type Environment = {
  embedding?: boolean
  version: Version
  checks: { label: string; path: string; ok: boolean; hint: string }[]
  ready: boolean
  free: number
  report?: Report
}
export const trainingInfo = endpoint<Environment>('training/environment')
const configure = (version?: Version) => go('setup', { setupTab: 'speech', setupVersion: version })
const gib = (n: number) => (n / 1024 ** 3).toFixed(2) + ' GiB'
function summary(info: Environment) {
  if (!info.ready) return '还需配置 ' + info.checks.filter((x) => !x.ok).length + ' 项'
  if (!info.report) return '本地文件齐全，待验证'
  if (!info.report.passed) return info.report.trial ? '试训练未通过' : '环境验证未通过'
  return info.report.trial ? '一步试训练通过' : '环境验证通过'
}
export function TrainingLink() {
  const { data } = useQuery(trainingInfo)
  const trainer = data?.checks.findIndex((item) => item.ok && item.label.includes('训练入口')) ?? -1
  return (
    <div className="trainingLink" data-guide="training">
      <Line
        title={'音色训练环境' + (data ? ' · ' + data.version + ' Small' : '')}
        ok={data?.report?.passed}
        info={
          data
            ? summary(data) +
              (data.version === 'v5'
                ? data.embedding
                  ? ' · 支持说话人嵌入'
                  : ' · 未找到嵌入训练配置'
                : '')
            : '检查训练依赖及显存'
        }
      >
        {data && trainer >= 0 && (
          <Button
            className="reveal"
            icon="folder"
            title="打开训练脚本所在文件夹"
            aria-label="打开训练脚本所在文件夹"
            onClick={() => api('training/open', { index: trainer, version: data.version })}
          />
        )}
        <Button
          icon="training"
          onClick={() => go('training', { trainingTab: 'environment', trainingEngine: 'irodori' })}
        >
          查看训练环境
        </Button>
      </Line>
    </div>
  )
}

function Results({ result }: { result: Report }) {
  return (
    <div className="trainingReport">
      <div className="line">
        <b>{result.trial ? '一步试训练' : '环境验证'}</b>
        <small>{new Date(result.timestamp * 1000).toLocaleString()}</small>
      </div>
      <p role="status" className={result.passed ? 'passed' : 'failed'}>
        {result.msg}
      </p>
      <dl>
        {result.torch && (
          <>
            <dt>Python</dt>
            <dd>{result.python}</dd>
            <dt>PyTorch / TorchAudio</dt>
            <dd>
              {result.torch} / {result.audio}
            </dd>
            <dt>CUDA / 精度</dt>
            <dd>
              {result.cuda} · {result.precision?.toUpperCase()}
            </dd>
            <dt>PEFT / Accelerate</dt>
            <dd>
              {result.peft} / {result.accelerate}
            </dd>
            <dt>Transformers</dt>
            <dd>{result.transformers}</dd>
          </>
        )}
        {result.peak && result.reserved && (
          <>
            <dt>显存峰值</dt>
            <dd>
              {gib(result.peak)} 分配 · {gib(result.reserved)} 预留
            </dd>
            <dt>损失值</dt>
            <dd>{result.loss?.toFixed(5)}</dd>
          </>
        )}
        {result.seconds != null && (
          <>
            <dt>检查耗时</dt>
            <dd>{result.seconds} 秒</dd>
          </>
        )}
      </dl>
    </div>
  )
}

export function Training({ system }: { system: Machine }) {
  const rvc = useRvcTraining()
  const back = workspace((s) => s.trainingReturn)
  const { data: info } = useQuery({ ...trainingInfo, enabled: !rvc })
  const change = useMutation({
    mutationFn: (version: Version) => api('training/version', { version }),
    onSuccess: async () => {
      await invalidate('training/environment')
    },
    onError: (error) => notify(error.message),
  })
  const tab = workspace((s) => s.trainingTab)
  const environment = tab === 'environment'
  return (
    <>
      <header>
        <SectionTitle english="Training">训练</SectionTitle>
        {system.capabilities.irodori && system.capabilities.rvc && (
          <div className="trainEngine" role="group" aria-label="训练引擎">
            {(['irodori', 'rvc'] as const).map((engine) => (
              <button
                key={engine}
                aria-pressed={rvc === (engine === 'rvc')}
                onClick={() => {
                  if (rvc !== (engine === 'rvc')) void go('training', { trainingEngine: engine })
                }}
              >
                {engine === 'rvc' ? 'RVC' : 'Irodori-TTS'}
              </button>
            ))}
          </div>
        )}
        {rvc ? (
          <small className="rvcVersion">RVC v2 · 40 kHz</small>
        ) : (
          <div className="trainingVersion">
            <span>训练版本</span>
            <Choice<Version>
              label="训练版本"
              value={info?.version || 'v5'}
              disabled={!info || change.isPending}
              options={[
                ['v5', 'V5 Small'],
                ['v4.1', 'V4.1 Small'],
              ]}
              onChange={(version) => change.mutate(version)}
            />
          </div>
        )}
        <div className="actions">
          {back && (
            <Button className="plain" onClick={() => returnToCover()}>
              返回翻唱
            </Button>
          )}
          {environment && rvc ? (
            <Button icon="settings" onClick={() => go('setup', { setupTab: 'cover' })}>
              配置环境
            </Button>
          ) : environment ? (
            <>
              <Button
                className="plain"
                icon="refresh"
                onClick={() => invalidate('training/environment', 'tts/info', 'info')}
              >
                重新检测
              </Button>
              <Button icon="settings" onClick={() => configure(info?.version)}>
                配置环境
              </Button>
            </>
          ) : (
            <Button icon="plus" onClick={() => newTraining()}>
              新建项目
            </Button>
          )}
        </div>
      </header>
      <div className="setupTabs">
        <button
          aria-pressed={tab === 'projects'}
          onClick={() => tab !== 'projects' && go('training', { trainingTab: 'projects' })}
        >
          训练项目
        </button>
        <button
          id="trainingAnalysis"
          aria-pressed={tab === 'analysis'}
          onClick={() => tab !== 'analysis' && go('training', { trainingTab: 'analysis' })}
        >
          数据分析
        </button>
        <button
          aria-pressed={environment}
          id="trainingEnvironment"
          onClick={() => go('training', { trainingTab: 'environment' })}
        >
          训练环境
        </button>
      </div>
      {environment ? (
        rvc ? (
          <RvcEnvironment />
        ) : (
          <EnvironmentCheck system={system} />
        )
      ) : (
        <TrainingProjects rvc={rvc} />
      )}
    </>
  )
}

function EnvironmentCheck({ system }: { system: Machine }) {
  const { data: info, error } = useQuery({ ...trainingInfo, refetchOnMount: 'always' })
  const { data: q } = useQuery(queue)
  if (error) return <ErrorView error={error} />
  if (!info) return <p>正在检查本地训练文件…</p>
  const task = q?.kind === 'training_check' ? q : q?.pending?.find((t) => t.kind === 'training_check')
  const last = q?.recent?.find((t) => t.kind === 'training_check' && t.model === info.version + ' Small')
  const issue = last?.state === 'error' && last.id !== info.report?.taskId ? last.msg : ''
  const running = task?.state === 'running'
  const disabled = !!task || !info.ready
  async function check(trial: boolean) {
    if (
      trial &&
      !(await ask(
        '使用两段合成测试音执行一步 LoRA 训练？将释放常驻生成模型并使用 GPU。检查后自动清理测试音和权重。',
      ))
    )
      return
    await api('training/check', { trial, version: info?.version })
    await refreshQueue()
    if (q?.held) notify('已排队，请在标题栏继续队列')
  }
  return (
    <>
      <section className="box trainingBanner">
        <div className="line">
          <div>
            <b>{task ? task.model + ' · ' + task.text : 'LoRA · ' + summary(info)}</b>
            <p>
              {task
                ? running
                  ? task.msg
                  : task.state === 'paused'
                    ? '已暂停，可在任务队列继续'
                    : q?.held
                      ? '队列已暂停，请在标题栏继续'
                      : '等待前面的任务完成'
                : !info.ready
                  ? '点击「配置环境」查看缺少的组件。训练需要对应版本的 Small 标准模型。'
                  : '复用本地标准版模型。切换训练版本只影响新训练任务，已提交的任务按原版本运行。'}
            </p>
          </div>
          <div className="actions">
            {task ? (
              <Button disabled={q?.cancelling} onClick={() => stop(task.id)}>
                取消检查
              </Button>
            ) : (
              <>
                <Button disabled={disabled} onClick={() => check(false)}>
                  验证训练环境
                </Button>
                <Button
                  icon="play"
                  className="primary"
                  disabled={disabled || info.free < 1024 ** 3}
                  onClick={() => check(true)}
                >
                  一步试训练
                </Button>
              </>
            )}
          </div>
        </div>
        {running && <Meter label="训练检查进度" value={task.percent} />}
        {issue && !task && (
          <p className="failed" role="alert">
            {issue}
          </p>
        )}
      </section>
      <div className="columns trainingGrid">
        <Panel
          title="本地环境"
          tools={
            <small>
              {info.checks.filter((x) => x.ok).length} / {info.checks.length} 项文件就绪
            </small>
          }
        >
          {info.checks.map((item, i) => {
            return (
              <Line
                key={item.label}
                title={item.label}
                ok={item.ok}
                info={item.ok ? <span title={item.path}>{item.path}</span> : item.hint}
              >
                {item.ok && (
                  <Button
                    className="reveal"
                    icon="folder"
                    title="打开所在文件夹"
                    aria-label={'打开 ' + item.label}
                    onClick={() => api('training/open', { index: i, version: info.version })}
                  />
                )}
              </Line>
            )
          })}
          <div className="trainingStorage">
            <small>数据盘可用 {size(info.free)} · 试训练需预留 1 GiB，角色训练至少 3 GiB</small>
          </div>
        </Panel>
        <Panel title="运行检查">
          <p>{system.gpu || '未检测到 NVIDIA 显卡，请确认 CUDA 驱动。'}</p>
          {info.report && <Results result={info.report} />}
          <div className="trainingSteps">
            <b>验证训练环境</b>
            <p>核验 SHA-256，加载本地分词器、训练依赖和 CUDA。检查前会释放常驻生成模型。</p>
            <b>一步试训练</b>
            <p>包含环境验证。用两段 2 秒测试音完成编码、反向传播和权重检查，结束后清理测试文件。</p>
            <small>批大小 1 · Rank 16 · 梯度检查点 · 优先 BF16</small>
          </div>
          <p>此测试只确认训练流程可运行。长录音可能需要更多显存，测试结果不会存入音色库。</p>
        </Panel>
      </div>
    </>
  )
}
