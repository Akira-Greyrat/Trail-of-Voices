import { SectionTitle } from '../components/SectionTitle'
import { Button, Icon } from '../components/ui'
import { useQuery } from '@tanstack/react-query'
import { api, endpoint, request, useCapability } from '../services/api'
import type { Probe } from '../services/types'
import { go, notify, workspace, type CoverStep } from '../stores/workspace'
import type { Song } from './SongSeparation'
import './coverFlow.css'

type Saved = {
  step: 'song' | 'voice' | 'export'
  input: NonNullable<ReturnType<typeof workspace.getState>['coverInput']>
}
const draftRoute = 'cover/runs/draft'
let saving = Promise.resolve()
let last = ''
workspace.subscribe((s, old) => {
  if (
    s.coverStep === old.coverStep &&
    s.coverInput === old.coverInput &&
    s.coverSession === old.coverSession
  )
    return
  const input = s.coverInput
  const clear = s.coverSession !== old.coverSession && !input
  if (
    !clear &&
    (s.coverView !== 'auto' ||
      s.coverHistory !== undefined ||
      !['song', 'voice', 'export'].includes(s.coverStep) ||
      !(input?.existing ? input.key : input?.source))
  )
    return
  const body = clear ? {} : { step: s.coverStep, input }
  const signature = JSON.stringify(body)
  if (last === signature) return
  last = signature
  saving = saving.then(async () => {
    if (last !== signature) return
    try {
      // Fetch caps in-flight keepalive bodies at 64 KiB. Large batches use a normal POST.
      await request(draftRoute, body, undefined, { keepalive: new Blob([signature]).size < 60000 })
    } catch {
      if (last === signature) {
        last = ''
        notify('自动翻唱草稿未保存，请检查应用数据目录和可用空间')
      }
    }
  })
})

function ResumeDraft({ songs }: { songs: Song[] }) {
  const { data } = useQuery({ ...endpoint<Partial<Saved>>(draftRoute), staleTime: 0, gcTime: 0 })
  if (!data?.input || !data.step) return null
  const { input, step } = data
  const song = songs.find((s) => s.id === input.key)
  const label = input.existing
    ? song?.source || '原分轨已移走'
    : input.source?.source.split(/[\\/]/).pop()
  async function restore() {
    const draft = { ...input }
    let missing = input.existing && !song
    if (!input.existing && input.source) {
      try {
        const source = input.source.source
        const probe = await api<Probe>('probe', { source })
        if (input.track >= probe.tracks.length) throw Error()
        draft.source = { ...probe, source }
      } catch {
        draft.source = undefined
        draft.track = 0
        missing = true
      }
    }
    if (workspace.getState().coverStep !== 'choose') return
    if (missing) notify('原曲或音轨已移走，设置已保留，请重新选择歌曲')
    workspace.setState((s) => ({
      coverInput: draft,
      coverSession: s.coverSession + 1,
      startCoverModel: undefined,
      coverStep: missing ? 'song' : step,
      coverResume: undefined,
    }))
  }
  return (
    <Button icon="play" title={label} onClick={restore}>
      恢复上次草稿 · {label?.slice(0, 32)}
    </Button>
  )
}

export function stepTo(coverStep: CoverStep) {
  workspace.setState({ coverStep, coverHistory: undefined, coverResume: undefined })
  document.getElementById('main')?.scrollTo(0, 0)
}

export function NextStep({
  step,
  disabled,
  label,
}: {
  step: CoverStep
  disabled?: boolean
  label: string
}) {
  return (
    <div className="flowNext">
      <Button className="primary" disabled={disabled} onClick={() => stepTo(step)}>
        下一步 · {label}
      </Button>
    </div>
  )
}

export function CoverFlow({ songs }: { songs: Song[] }) {
  const rvc = useCapability('rvc')
  const stage = workspace((s) => s.coverStep)
  const auto = workspace((s) => s.coverView === 'auto')
  const train = workspace((s) => s.coverTrain)
  const resume = workspace((s) => s.coverResume)
  const history = workspace((s) => s.coverHistory)
  const draft = workspace((s) => (stage === 'choose' ? s.coverInput : undefined))
  const canResume = auto && !train && resume && draft && (draft.existing || draft.source)
  if (history !== undefined)
    return (
      <header className="flowHeader">
        <SectionTitle english="History">翻唱记录</SectionTitle>
        <Button icon="back" onClick={() => workspace.setState({ coverHistory: undefined })}>
          返回制作
        </Button>
      </header>
    )
  const steps: [CoverStep, string][] = [['choose', '制作方式']]
  if (train) steps.push(['train', '训练音色'])
  if (auto)
    steps.push(
      ['song', '选择歌曲'],
      ['voice', '音色与试唱'],
      ['export', '生成设置'],
      ['result', '进度与成品'],
    )
  else
    steps.push(
      ['song', '歌曲分轨'],
      ['voice', '人声换声'],
      ['mix', '混音调整'],
      ['export', '试听与导出'],
    )
  const index = steps.findIndex(([key]) => key === stage)
  const choosing = stage === 'choose'
  return (
    <>
      <header className="flowHeader">
        <SectionTitle english="Cover">翻唱</SectionTitle>
        <div className="actions">
          {index > 0 && (
            <Button icon="back" className="plain" onClick={() => stepTo(steps[index - 1][0])}>
              上一步
            </Button>
          )}
          <Button onClick={() => workspace.setState({ coverHistory: '' })}>翻唱记录</Button>
          <Button className="plain" onClick={() => go('setup', { setupTab: 'cover' })}>
            翻唱环境
          </Button>
        </div>
      </header>
      <div role="navigation" className="flowSteps" aria-label="翻唱流程">
        {steps.map(([id, name], i) => (
          <button
            key={id}
            aria-label={name}
            disabled={i >= index}
            aria-current={stage === id ? 'step' : undefined}
            data-past={i < index}
            onClick={() => stepTo(id)}
          >
            <span>{i < index ? '✓' : i + 1}</span>
            {name}
          </button>
        ))}
      </div>
      {choosing && (
        <section className="panel flowChoose">
          <h2>选择制作方式</h2>
          <div role="group" aria-label="制作方式">
            <button
              aria-label="自动翻唱"
              aria-pressed={auto}
              onClick={() => workspace.setState({ coverView: 'auto' })}
            >
              <Icon name="mic" />
              <b>自动翻唱</b>
              <small>选好歌曲和音色，自动完成分离、换声、混音和导出。</small>
            </button>
            <button
              aria-label="手动翻唱"
              aria-pressed={!auto}
              onClick={() => workspace.setState({ coverView: 'mix' })}
            >
              <Icon name="sound" />
              <b>手动翻唱</b>
              <small>逐步处理分轨，分别调整主唱、和声与混音效果。</small>
            </button>
          </div>
          <h2>需要训练音色吗？</h2>
          {rvc && <div role="group" aria-label="音色训练">
            <button
              aria-label="无需训练"
              aria-pressed={!train}
              onClick={() => workspace.setState({ coverTrain: false, startCoverModel: undefined })}
            >
              <Icon name="library" />
              <b>无需训练</b>
              <small>
                {auto
                  ? '使用已有 RVC 模型，或用 Seed-VC 参考录音直接换声。'
                  : '使用 RVC 或 Seed-VC 逐轨换声，或继续已有版本。'}
              </small>
            </button>
            <button
              aria-label="训练新音色"
              aria-pressed={train}
              onClick={() => workspace.setState({ coverTrain: true })}
            >
              <Icon name="plus" />
              <b>训练新音色</b>
              <small>用单人干声训练 RVC 模型，完成后用于本次翻唱。</small>
            </button>
          </div>}
          <div className="flowStart">
            {auto && !train && !draft && <ResumeDraft songs={songs} />}
            {canResume && resume !== 'song' && (
              <Button icon="play" onClick={() => stepTo(resume!)}>
                继续上次制作
              </Button>
            )}
            <NextStep step={train ? 'train' : 'song'} label={steps[1][1]} />
          </div>
        </section>
      )}
    </>
  )
}
