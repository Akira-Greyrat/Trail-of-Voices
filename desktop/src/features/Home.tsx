import { SectionTitle } from '../components/SectionTitle'
import { QwenSetup } from './QwenSpeech'
import * as Pop from '@radix-ui/react-popover'
import { DictionaryHome, dictionaryInfo } from './ReadingDictionary'
import { CoverHome, coverInfo } from './CoverHome'
import { Guide } from '../components/Guide'
import { primaryModels, isMultilingual } from '../services/models'
import { changeModel, editor, selectVoice } from '../stores/profiles'
import { ask } from '../components/Decision'
import { useEffect, useState } from 'react'
import { setCapability } from './Workflows'
import { useQuery } from '@tanstack/react-query'
import { Button, Panel, Line, Choice, Meter, ErrorView } from '../components/ui'
import { api, choose, invalidate, machine, modelName, size, speech } from '../services/api'
import type { Machine, Speech, Version } from '../services/types'
import { go, workspace, notify, report } from '../stores/workspace'
import { TrainingLink, trainingInfo } from './Training'
import { transfer } from './Queue'

export const downloadSources: [Machine['general']['ttsSource'], string][] = [
  ['official', '官方源 · Hugging Face / PyTorch'],
  ['mirror', '镜像 · HF Mirror / 阿里云'],
]
export const engines: [string, string][] = [
  ['cu128', 'PyTorch · NVIDIA CUDA 12.8'],
  ['cpu', 'PyTorch · CPU'],
]
export const separators: [string, string][] = [
  ['ht', 'HTDemucs'],
  ['ft', 'HTDemucs FT'],
  ['bandit', 'Bandit v2'],
]
export const assets = [...engines, ...separators, ['asr', 'Whisper small']] as [string, string][]
const details: Record<string, string> = {
  cu128: '适用于驱动兼容的 NVIDIA 显卡。',
  cpu: '无需独立显卡，适合通用电脑。',
  ht: '从混音中提取人声。',
  ft: '使用人声微调权重，输出单独的人声轨。',
  bandit: '分别输出对白、音乐和音效。',
  asr: '自动检测每句对白的语言，也可手动指定。已有原文字幕可跳过。',
}
export const setup = async (action: string, value?: unknown, items?: string[]) => {
  await api('setup', { action, value, items })
  await invalidate('info', 'transfer', 'cover/info')
}
export const configure = async (action: string, value: string, mirror = false, version?: Version) => {
  await api('tts/setup', { action, value, mirror, version })
  if (action !== 'open')
    await invalidate('training/environment', 'tts/info', 'transfer', 'tts/task?details=true')
}
export async function pick(action: string, tts = false, version?: Version) {
  const path = await choose(tts ? 'folder' : action)
  if (path) await (tts ? configure(action, path, false, version) : setup(action, path))
}
export function Folder({
  item,
  tts = false,
  version,
}: {
  item: string
  tts?: boolean
  version?: Version
}) {
  return (
    <Button
      className="reveal"
      icon="folder"
      aria-label={'打开所在文件夹 ' + item}
      title="打开所在文件夹"
      onClick={() => (tts ? configure('open', item, false, version) : api('locations/' + item, {}))}
    />
  )
}
export function Transfer() {
  const { data: t } = useQuery(transfer)
  if (!t || t.state === 'idle') return null
  return (
    <section className="box" id="progressBox">
      <div className="line">
        <b>{t.msg}</b>
        {t.state === 'running' && (
          <Button onClick={() => setup('cancel')}>{t.importing ? '取消导入' : '暂停'}</Button>
        )}
      </div>
      {t.state === 'running' && (
        <>
          <Meter
            value={t.total ? (100 * t.done) / t.total : undefined}
            label={t.importing ? '导入进度' : '下载进度'}
          />
          <small>
            {size(t.done || 0)} / {t.total ? size(t.total) : '正在准备'}
          </small>
        </>
      )}
    </section>
  )
}
export async function download(v: Machine, items: string[]) {
  const msg = items
    .map((k) => assets.find(([key]) => key === k)?.[1] + ' · ' + size(v.sizes[k]))
    .join('\n')
  if (
    await ask(
      '确认下载以下组件到 ' +
        v.folder +
        '？\n' +
        msg +
        (items.includes('bandit') ? '\nBandit v2 采用 CC BY-SA 4.0 许可。' : ''),
    )
  )
    return setup('download', undefined, items)
}
export function Imports() {
  return (
    <div className="actions">
      <Button icon="file" onClick={() => pick('weights')}>
        导入权重
      </Button>
      <Button icon="folder" onClick={() => pick('offline')}>
        导入目录
      </Button>
    </div>
  )
}
export type SetupStatus = {
  state: 'ready' | 'missing' | 'partial' | 'checking' | 'error'
  label: string
  detail: string
}
const checking: SetupStatus = { state: 'checking', label: '检测中', detail: '正在检查本地配置' }
const failed: SetupStatus = { state: 'error', label: '检测失败', detail: '请打开此项查看详情' }
const usable = (detail: string): SetupStatus => ({ state: 'ready', label: '可用', detail })
const missingSetup = (detail: string): SetupStatus => ({ state: 'missing', label: '待配置', detail })
const partial = (detail: string): SetupStatus => ({ state: 'partial', label: '部分可用', detail })

export function useSetupStatus(v?: Machine) {
  const version = workspace((s) => s.setupVersion)
  const enabled = !!v
  const generation = useQuery({ ...speech, enabled })
  const training = useQuery({ ...trainingInfo, enabled })
  const dictionary = useQuery({
    ...dictionaryInfo,
    enabled,
    refetchInterval: (q) => (q.state.data?.job.running ? 500 : false),
  })
  const cover = useQuery({ ...coverInfo, enabled })
  const task = useQuery({ ...transfer, enabled }).data
  if (!v) return

  function extraction(system: Machine) {
    if (!system.media) return missingSetup('缺少 FFmpeg 或 FFprobe')
    if (!system.paths[system.engine]) return missingSetup('缺少所选计算环境')
    if (!system.paths[system.general.separator]) return missingSetup('缺少所选分离模型')
    if (system.general.mode === 'roles') {
      if (!Object.values(system.bundled).every(Boolean))
        return partial('可分离人声，缺少语音检测或声纹模型')
      if (system.general.asr && !system.paths.asr)
        return partial('可分离人声，自动转写需要 Whisper small')
    }
    return usable('所选分离环境已就绪')
  }
  function voice() {
    const qwenReady = generation.data?.qwen?.ready
    if (!v?.capabilities.irodori) return qwenReady ? usable('多语种生成已配置') : missingSetup('Irodori 已停用')
    if (generation.error || training.error) return failed
    if (!generation.data || !training.data) return checking
    const engine = generation.data.environments?.[version || generation.data.version] ?? generation.data
    const train = training.data
    const verified = train.ready && train.report?.passed
    const hint =
      engine.version +
      ' 生成' +
      (engine.ready ? '可用' : '待配置') +
      '，' +
      train.version +
      ' 训练' +
      (!train.ready ? '待配置' : !train.report ? '待验证' : verified ? '可用' : '验证未通过')
    if (engine.ready && verified) return usable(hint)
    if (qwenReady) return partial('多语种生成已配置，' + hint)
    return engine.ready || verified ? partial(hint) : missingSetup(hint)
  }
  function lookup(): SetupStatus {
    if (dictionary.error) return failed
    if (!dictionary.data) return checking
    const { active, job } = dictionary.data
    if (active)
      return usable(
        active.title + ' · ' + active.entries.toLocaleString() + ' 条' + (job.running ? '，更新中' : ''),
      )
    if (job.running) return { state: 'checking', label: '配置中', detail: job.message }
    return missingSetup('尚未导入日中词库')
  }
  function singing(): SetupStatus {
    if (cover.error) return failed
    if (!cover.data) return checking
    if (cover.data.missing) return missingSetup('翻唱环境还缺 ' + cover.data.missing + ' 项')
    return {
      state: cover.data.config.engine === 'rvc' ? 'ready' : 'partial',
      label: '文件检查通过',
      detail: '已找到所选流程的本地文件，尚未验证推理',
    }
  }
  const busy: SetupStatus = { state: 'checking', label: '配置中', detail: task?.msg || '正在配置环境' }
  return {
    separation: task?.state === 'running' && !task.scope ? busy : extraction(v),
    speech: task?.state === 'running' && task.scope === 'tts' ? busy : voice(),
    books: !v.capabilities.irodori
      ? partial('可以编辑书籍，合成需启用 Irodori')
      : generation.error
        ? failed
        : !generation.data
          ? checking
          : (generation.data.environments?.[version || generation.data.version] ?? generation.data).ready
            ? usable('可制作日语有声书')
            : partial('可以编辑书籍，合成需配置 Irodori'),
    dictionary: lookup(),
    cover: task?.state === 'running' && task.scope === 'cover' ? busy : singing(),
  }
}
type SetupStates = NonNullable<ReturnType<typeof useSetupStatus>>
export function Setup({ v, states }: { v: Machine; states: SetupStates }) {
  const tab = workspace((s) => s.setupTab)
  const workflow = workspace((s) => s.workflow)
  const tts = tab === 'speech' || tab === 'books'
  const showSetup = tts || tab === 'separation'
  const info = useQuery({ ...speech, enabled: tts })
  const qwenSetup = workspace(s => s.qwenSetup) && tab === 'speech' && info.data?.qwen
  const cover = useQuery({ ...coverInfo, enabled: tab === 'cover' })
  const engine = tab === 'cover' ? cover.data?.config.engine : undefined
  const guide = qwenSetup ? 'qwen' : tts
    ? v.capabilities.irodori && info.data && !info.error
      ? tab
      : undefined
    : tab === 'separation'
      ? tab
      : cover.error
        ? undefined
        : engine
  const auto =
    !!workflow &&
    guide === (workflow === 'irodori' ? 'speech' : workflow) &&
    !v.guidedWorkflows.includes(workflow)
  const [switching, setSwitching] = useState(false)
  const [full, setFull] = useState(!workflow)
  const capability = tts
    ? 'irodori'
    : tab === 'cover' && (full || engine === 'rvc' || !v.capabilities.rvc)
      ? 'rvc'
      : undefined
  const toggle = async (key: 'irodori' | 'rvc') => {
    setSwitching(true)
    try {
      await setCapability(key, !v.capabilities[key])
    } catch (e) {
      report(e)
    } finally {
      setSwitching(false)
    }
  }
  useEffect(() => {
    if (!auto || !workflow || workspace.getState().workflow !== workflow) return
    workspace.setState({ workflow: undefined })
    void setup('guided', workflow).catch(report)
  }, [auto, workflow])
  const selected = [v.engine, v.general.separator]
  const ready = v.media && selected.every((k) => v.paths[k])
  const missing = [...selected, ...(v.general.asr && v.general.mode === 'roles' ? ['asr'] : [])].filter(
    (k) => !v.paths[k],
  )
  const total = missing.reduce((a, k) => a + v.sizes[k], 0)
  return (
    <>
      <header>
        <SectionTitle english="Environment">环境配置</SectionTitle>
        <div className="actions">
          {!qwenSetup && capability && (!tts || v.capabilities.irodori) && (
            <Button className="plain" disabled={switching} onClick={() => toggle(capability)}>
              {v.capabilities[capability] ? '停用' : '启用'}{' '}
              {capability === 'irodori' ? 'Irodori' : 'RVC'}
            </Button>
          )}
          {guide && <Guide key={guide} page={guide} auto={auto} replay={guide !== 'separation'} />}
        </div>
      </header>
      <div className="setupTabs environmentTabs">
        {(['separation', 'speech', 'dictionary', 'cover', 'books'] as const).map((key, i) => {
          const { state, label, detail } = states[key]
          const hint = label + ' · ' + detail
          return (
            <button
              key={key}
              title={hint}
              aria-description={hint}
              aria-pressed={tab === key}
              onClick={() => {
                if (key !== tab) {
                  setFull(true)
                  workspace.setState({ setupTab: key, workflow: undefined })
                }
              }}
            >
              {['分离提取', '生成与训练', '词典', '翻唱', '有声书制作'][i]}
              <span aria-hidden="true" className="setupIndicator" data-state={state} />
            </button>
          )
        })}
      </div>
      {(showSetup || tab === 'cover') && <Transfer />}
      {tab === 'speech' && info.data?.qwen && (
        <div className="trainEngine ttsVersions" role="group" aria-label="生成引擎">
          <button type="button" aria-pressed={!qwenSetup} onClick={() => workspace.setState({ qwenSetup: false })}>Irodori · 日语</button>
          <button type="button" aria-pressed={!!qwenSetup} onClick={() => workspace.setState({ qwenSetup: true, workflow: undefined })}>多语种生成</button>
        </div>
      )}
      {qwenSetup && info.data ? <QwenSetup v={info.data} vram={v.vramMB} /> : tab === 'cover' ? (
        <CoverHome full={full} setFull={setFull} rvcEnabled={v.capabilities.rvc} />
      ) : tab === 'dictionary' ? (
        <DictionaryHome />
      ) : tts ? (
        !v.capabilities.irodori ? (
          <section className="box banner">
            <Line title="Irodori 已停用" info="重新启用会复用本地环境。书籍和剧本仍可编辑。">
              {tab === 'books' && <Button onClick={() => go('books')}>打开有声书</Button>}
              <Button className="primary" disabled={switching} onClick={() => toggle('irodori')}>
                启用 Irodori
              </Button>
            </Line>
          </section>
        ) : info.error ? (
          <ErrorView error={info.error} />
        ) : info.data ? (
          <TtsHome v={info.data} gpu={v.gpu} vram={v.vramMB} books={tab === 'books'} />
        ) : (
          <p>正在读取本地模型…</p>
        )
      ) : (
        <>
          <section className="box banner" data-guide="start">
            <Line
              title={
                states.separation.state === 'partial'
                  ? '分离提取 · 部分可用'
                  : ready
                    ? '人声分离已就绪'
                    : '准备分离环境'
              }
              ok={states.separation.state === 'ready'}
              info={
                states.separation.state === 'ready'
                  ? '可以选择音频或视频，开始提取人声。'
                  : states.separation.detail
              }
            >
              <Imports />
              {total > 0 && (
                <Button icon="download" className="primary" onClick={() => download(v, missing)}>
                  下载约 {size(total)}
                </Button>
              )}
              {ready && (
                <Button className="primary" onClick={() => go('extract')}>
                  分离提取 →
                </Button>
              )}
            </Line>
          </section>
          <div className="columns">
            <Panel
              title="检查电脑"
              tools={
                <Button data-guide="hardware" icon="refresh" onClick={() => invalidate('info')}>
                  重新检测
                </Button>
              }
            >
              <Line
                guide="hardware"
                title="显卡"
                ok={!!v.gpu}
                info={v.gpu || '未检测到 NVIDIA 显卡，可使用 CPU。'}
              />
              <Line
                guide="hardware"
                title="磁盘空间"
                ok={v.free > total + 3e9}
                info={'资源目录所在磁盘可用 ' + size(v.free)}
              />
              <Line
                title="基础环境"
                ok={v.media}
                info={v.media ? 'Python、FFmpeg 和 FFprobe 已就绪。' : '请检查 runtime 目录。'}
              >
                <Folder item="runtime" />
              </Line>
              <Line
                title="语音检测与声纹"
                ok={Object.values(v.bundled).every(Boolean)}
                info="Silero VAD、ERes2Net、CAM++"
              >
                <Folder item="models" />
              </Line>
              <Line guide="resources" title="资源目录" info={v.folder}>
                {v.locations.resources && <Folder item="resources" />}
                <Button icon="folder" onClick={() => pick('folder')}>
                  选择目录
                </Button>
              </Line>
            </Panel>
            <Panel title="计算环境与模型">
              {assets.map(([k, label], i) => (
                <div key={k} data-guide={i < 2 ? 'engine' : i < 5 ? 'separator' : 'asr'}>
                  {[0, 2, 5].includes(i) && (
                    <p className="category">
                      {i === 0
                        ? '计算环境 · 选择一项'
                        : i === 2
                          ? '人声分离 · 默认模型'
                          : '可选 · 多语种转写'}
                    </p>
                  )}
                  <Line title={label} info={details[k]} ok={!!v.paths[k]}>
                    {i !== 5 && (
                      <Button
                        disabled={selected.includes(k)}
                        className={selected.includes(k) ? 'selectEngine using' : ''}
                        onClick={() => setup(i < 2 ? 'engine' : 'separator', k)}
                      >
                        {selected.includes(k) ? '已选择' : '选择'}
                      </Button>
                    )}
                    {v.paths[k] ? (
                      <>
                        <small>已就绪</small>
                        <Folder item={k} />
                      </>
                    ) : (
                      <>
                        <small>{size(v.sizes[k])}</small>
                        <Button onClick={() => download(v, [k])}>下载</Button>
                      </>
                    )}
                  </Line>
                </div>
              ))}
              <small>仅在确认下载后联网。导入和下载的权重会校验 SHA-256。</small>
            </Panel>
          </div>
        </>
      )}
    </>
  )
}
// Rounded board capacities, not instantaneous free VRAM. A running job should not
// change the recommendation. Prefer an installed model within the budget.
const guidance: Record<string, { vram: number; training: boolean; generation: string }> = {
  v5: { vram: 8, training: true, generation: '支持文字描述和 v5 Small LoRA' },
  'v5-int8': { vram: 5, training: false, generation: '支持参考录音，不加载 LoRA，可单独安装' },
  'v4.1': { vram: 5, training: true, generation: '可加载 v4.1 Small LoRA' },
  'v4.1-int8': { vram: 4, training: false, generation: '可加载 v4.1 Small LoRA，可单独安装' },
  'v4-large': { vram: 15, training: false, generation: '可加载 v4 Large LoRA' },
  'v4-large-int8': { vram: 8, training: false, generation: '可加载 v4 Large LoRA，可单独安装' },
}
function ResourceImport({
  item,
  name,
  v,
  busy,
}: {
  item: string
  name: string
  v: Speech
  busy: boolean
}) {
  const [open, show] = useState(false)
  const [checking, setChecking] = useState(false)
  const runtime = item === 'runtime'
  const torch = item === 'torch'
  const codec = item === 'codec'
  const ready = runtime ? !!v.python : !!v.paths[item]
  const path = runtime ? v.root : v.paths[item]
  const manual = v.assetLinks?.[item]
  async function select(kind: 'file' | 'folder' | 'wheels' | 'reset') {
    show(false)
    setChecking(true)
    try {
      const value =
        kind === 'reset'
          ? ''
          : await choose(
              kind !== 'file'
                ? 'folder'
                : runtime
                  ? 'speechPack'
                  : codec
                    ? 'speechCodec'
                    : 'speechModel',
            )
      if (kind !== 'reset' && !value) return
      const action = runtime
        ? kind === 'file'
          ? 'importRuntime'
          : 'link'
        : kind === 'reset'
          ? 'resetAsset'
          : kind === 'wheels'
            ? 'wheels'
            : 'asset'
      await api('tts/setup', { action, item, value, version: v.version })
      await invalidate('tts/info', 'training/environment', 'transfer', 'tts/task?details=true')
      if (action === 'asset' || action === 'link') notify('已关联 ' + name)
      if (action === 'resetAsset') notify('已恢复自动查找 ' + name)
    } finally {
      setChecking(false)
    }
  }
  return (
    <Pop.Root open={open} onOpenChange={show}>
      <Pop.Trigger
        disabled={busy || checking}
        className={ready ? 'plain ttsManage' : ''}
        aria-label={(ready ? '管理' : '导入') + name}
        title={ready ? '更改位置 · ' + path : '导入本地资源'}
      >
        {checking ? '检查中…' : ready ? '•••' : '导入'}
      </Pop.Trigger>
      <Pop.Portal>
        <Pop.Content
          className="appMenu ttsImportMenu"
          align="end"
          sideOffset={6}
          collisionPadding={10}
          aria-label={name + ' 本地资源'}
        >
          <b>{name}</b>
          {ready && path && <small>{path}</small>}
          {manual && manual !== path && <small>上次指定的位置不可用 · {manual}</small>}
          {!torch && (
            <Button icon="file" onClick={() => select('file')}>
              {runtime
                ? '导入运行包 ZIP'
                : codec
                  ? '选择解码器文件（.pth）'
                  : '选择模型文件（.safetensors）'}
            </Button>
          )}
          <Button icon="folder" onClick={() => select('folder')}>
            {runtime ? '选择已解压的运行目录' : torch ? '选择 PyTorch 目录' : '选择资源文件夹'}
          </Button>
          {torch && !ready && (
            <Button icon="file" onClick={() => select('wheels')}>
              导入 WHL 安装包目录
            </Button>
          )}
          {manual && <Button onClick={() => select('reset')}>恢复自动查找</Button>}
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}

function TtsHome({
  v: primary,
  gpu,
  vram,
  books,
}: {
  v: Speech
  gpu: string
  vram?: number
  books: boolean
}) {
  const view = workspace((s) => s.setupVersion)
  const v = { ...primary, ...primary.environments?.[view || primary.version] }
  const [savingSource, setSavingSource] = useState(false)
  const mirror = useQuery(machine).data?.general.ttsSource ?? 'official'
  const ver = v.version
  const versionName = ver === 'v5' ? 'V5' : 'V4.1'
  const runtimeLabel = ver === 'v5' ? 'V5 · Python 3.12' : 'V4 · Python 3.10'
  const busy = useQuery(transfer).data?.state === 'running'
  const ram = vram ? Math.round((vram / 1024) * 10) / 10 : 0
  const models = primaryModels(v)
  const fitting = models
    .filter((k) => guidance[k].vram <= ram)
    .sort((a, b) => guidance[b].vram - guidance[a].vram)
  const recommended = fitting.find((k) => v.paths[k]) || fitting[0]
  const missing = ['torch', 'codec'].filter((k) => !v.paths[k])
  if (!models.some((k) => v.paths[k])) missing.push(recommended || models[0])
  const total = missing.reduce((sum, k) => sum + v.sizes[k], 0)
  const enough = v.free >= total + (missing.includes('torch') ? 6500000000 : 0)
  const suggestion = !ram
    ? '未检测到 NVIDIA 显卡，请先检查驱动和 CUDA。'
    : !recommended
      ? '当前显存低于本组建议配置。' +
        (ver === 'v5' && ram >= 4 ? '可试用 V4 环境下的 Small 低显存版。' : '')
      : ram +
        ' GB 显存，推荐 ' +
        modelName(recommended) +
        (v.paths[recommended] ? '，已在本机找到。' : '。')
  const summary = !v.python
    ? '在右侧下载运行包或导入本地 ZIP。已有组件可以逐项关联。'
    : v.ready
      ? '当前环境已满足生成要求，无需再下载其他模型。'
      : !recommended && !models.some((k) => v.paths[k])
        ? '先确认显卡配置。运行组件必需，基础模型任选一个。'
        : '按推荐方案还需约 ' +
          size(total) +
          '，磁盘可用 ' +
          size(v.free) +
          (enough ? '。' : '，空间不足。')
  const pickMissing = () =>
    document
      .getElementById('tts-' + (!v.python ? 'runtime' : missing[0]))
      ?.scrollIntoView({ block: 'center' })
  return (
    <>
      <section className="box banner" data-guide="start">
        <Line
          title={
            books
              ? v.ready
                ? '有声书配音已就绪'
                : '有声书制作 · 配置 Irodori 配音'
              : !v.python
                ? '配置语音生成环境'
                : v.ready
                  ? '语音生成已就绪'
                  : '生成还缺 ' + missing.length + ' 项'
          }
          ok={v.ready}
          info={summary}
        >
          {books && (
            <Button className={v.ready ? 'primary' : ''} onClick={() => go('books')}>
              打开有声书
            </Button>
          )}
          {(!books || !v.ready) && (
            <Button className="primary" onClick={() => {
              if (!v.ready) return pickMissing()
              const state = editor.getState()
              if (isMultilingual(state.version)) changeModel(primary, v.model)
              else if (state.version !== ver) selectVoice(primary, primary.profiles[ver]?.selected || '', v.model)
              return go('generate')
            }}>
              {v.ready ? '去生成' : '查看缺少项'}
            </Button>
          )}
        </Line>
      </section>
      <div className="columns ttsColumns">
        <Panel
          title="运行环境"
          tools={
            <Button
              icon="refresh"
              onClick={() => invalidate('training/environment', 'tts/info', 'info')}
            >
              重新检测
            </Button>
          }
        >
          <div className="trainEngine ttsVersions" role="group" aria-label="语音环境版本">
            {(['v5', 'v4.1'] as const).map((version) => (
              <button
                key={version}
                type="button"
                aria-pressed={ver === version}
                onClick={() => workspace.setState({ setupVersion: version })}
              >
                {version === 'v5' ? 'V5 环境' : 'V4 环境'}
              </button>
            ))}
          </div>
          <Line title="显卡" info={gpu || '需要兼容 CUDA 的显卡'} ok={!!gpu} />
          <Line title="磁盘空间" info={'可用 ' + size(v.free)} ok={enough} />
        </Panel>
        <Panel
          title="计算环境与模型"
          tools={
            <Button
              data-guide="verify"
              disabled={!v.python || !v.paths.torch}
              onClick={async () =>
                notify((await api<{ report: string }>('tts/verify?version=' + ver, {})).report)
              }
            >
              验证运行环境
            </Button>
          }
        >
          <div className="ttsSource" data-guide="source">
            <b>下载源</b>
            <Choice
              label="下载源"
              value={mirror}
              disabled={savingSource}
              options={downloadSources}
              onChange={async (value) => {
                setSavingSource(true)
                try {
                  await api('preferences', { key: 'ttsSource', value })
                  await invalidate('info')
                } catch (e) {
                  report(e)
                } finally {
                  setSavingSource(false)
                }
              }}
            />
            <Pop.Root>
              <Pop.Trigger data-guide="resources" className="plain" title={v.folder}>
                下载位置
              </Pop.Trigger>
              <Pop.Portal>
                <Pop.Content
                  className="appMenu ttsImportMenu"
                  align="end"
                  sideOffset={6}
                  collisionPadding={10}
                  aria-label="下载位置"
                >
                  <b>模型和计算组件下载位置</b>
                  <small>{v.folder}</small>
                  <Button icon="folder" onClick={() => configure('open', 'folder', false, ver)}>
                    打开下载目录
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={async () => {
                      const path = await choose('folder')
                      if (path) await configure('downloadFolder', path, false, ver)
                    }}
                  >
                    更改下载目录
                  </Button>
                  <small>运行包单独安装到软件目录下的 runtime/tts。</small>
                </Pop.Content>
              </Pop.Portal>
            </Pop.Root>
          </div>
          <div className="ttsAdvice">{suggestion}</div>
          <div className="ttsSection" id="requiredTts">
            <b>必需组件</b>
          </div>
          <div className="ttsAsset" id="tts-runtime" data-guide="runtime">
            <Line
              title={'语音运行包 · ' + versionName}
              ok={!!v.python}
              info={<span title={v.python || '支持 ZIP 文件或已解压的运行目录'}>{runtimeLabel}</span>}
            >
              {v.python && (
                <>
                  <small>已就绪</small>
                  <Folder tts item="root" version={ver} />
                </>
              )}
              <ResourceImport
                key={ver}
                item="runtime"
                name={'运行包 · ' + versionName}
                v={v}
                busy={busy}
              />
              {!v.python && (
                <Button
                  disabled={busy}
                  onClick={async () => {
                    if (await ask('下载并安装 ' + versionName + ' 运行包到软件目录下的 runtime/tts？'))
                      await configure('downloadRuntime', ver)
                  }}
                >
                  下载
                </Button>
              )}
            </Line>
          </div>
          {['torch', 'codec', ...models].map((k, i) => {
            const name =
              i === 0
                ? 'PyTorch ' + (ver === 'v5' ? '2.11' : '2.10') + ' · CUDA 12.8'
                : i === 1
                  ? 'Semantic DACVAE · 日语'
                  : modelName(k)
            return (
              <div
                key={ver + k}
                id={'tts-' + k}
                className="ttsAsset"
                data-guide={i < 2 ? 'required' : k === (recommended || models[0]) ? 'models' : undefined}
              >
                {i === 2 && (
                  <div className="ttsSection">
                    <b>基础模型</b>
                    <small>至少选一个，其余可选</small>
                  </div>
                )}
                <Line
                  title={name}
                  info={
                    i < 2 ? (
                      i === 0 ? (
                        '运行语音模型'
                      ) : (
                        '将模型输出解码为音频'
                      )
                    ) : (
                      <>
                        <span className="ttsTrainingSupport" data-trainable={guidance[k].training}>
                          {guidance[k].training ? '支持 LoRA 训练' : '不支持训练'}
                        </span>
                        {' · '}建议 {guidance[k].vram} GB 显存 · {guidance[k].generation}
                        {k === recommended && <span className="ttsPick">推荐</span>}
                      </>
                    )
                  }
                  ok={!!v.paths[k]}
                >
                  {v.paths[k] ? (
                    <>
                      <small>{i > 1 && primary.model === k ? '已选择' : '已就绪'}</small>
                      {i > 1 && v.ready && primary.model !== k && (
                        <Button onClick={() => configure('model', k, false, ver)}>设为生成默认</Button>
                      )}
                      <Folder tts item={k} version={ver} />
                      <ResourceImport item={k} name={name} v={v} busy={busy} />
                    </>
                  ) : (
                    <>
                      <small>{size(v.sizes[k])}</small>
                      <ResourceImport item={k} name={name} v={v} busy={busy} />
                      <Button
                        disabled={busy}
                        onClick={async () =>
                          (await ask('确认下载 ' + name + ' 到 ' + v.folder + '？')) &&
                          configure('download', k, mirror === 'mirror', ver)
                        }
                      >
                        下载
                      </Button>
                    </>
                  )}
                </Line>
              </div>
            )
          })}
          {!books && (
            <>
              <div className="ttsSection" data-guide="training">
                <b>可选 · 角色训练</b>
                <small>训练版本在训练页单独选择，需对应的 Small 标准版</small>
              </div>
              <TrainingLink />
            </>
          )}
        </Panel>
      </div>
    </>
  )
}
