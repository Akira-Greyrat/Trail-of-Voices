import { DictionaryHome } from './ReadingDictionary'
import { Guide } from '../components/Guide'
import { primaryModels } from '../services/models'
import { ask } from '../components/Decision'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Panel, Line, Choice, Meter, ErrorView } from '../components/ui'
import { api, choose, invalidate, machine, modelName, size, speech } from '../services/api'
import type { Machine, Speech, Version } from '../services/types'
import { go, workspace, notify, report } from '../stores/workspace'
import { TrainingLink } from './Training'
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
  asr: '将对白转写为日文，已有日文字幕可跳过。',
}
export const setup = async (action: string, value?: unknown, items?: string[]) => {
  await api('setup', { action, value, items })
  await invalidate('info', 'transfer')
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
        {t.state === 'running' && <Button onClick={() => setup('cancel')}>{t.importing ? '取消导入' : '暂停'}</Button>}
      </div>
      {t.state === 'running' && (
        <>
          <Meter value={t.total ? (100 * t.done) / t.total : undefined} label={t.importing ? '导入进度' : '下载进度'} />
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
export function Home({ v }: { v: Machine }) {
  const tab = workspace((s) => s.setupTab)
  const tts = tab === 'speech'
  const info = useQuery({ ...speech, enabled: tts })
  const selected = [v.engine, v.general.separator]
  const ready = v.media && selected.every((k) => v.paths[k])
  const missing = [...selected, ...(v.general.asr && v.general.mode === 'roles' ? ['asr'] : [])].filter(
    (k) => !v.paths[k],
  )
  const total = missing.reduce((a, k) => a + v.sizes[k], 0)
  return (
    <>
      <header>
        <h1>开始使用</h1>
        {tab !== 'dictionary' && <Guide key={tab} page={tab} disabled={tts && !info.data} />}
      </header>
      <div className="setupTabs">
        {(['separation', 'speech', 'dictionary'] as const).map((key, i) => (
          <button
            key={key}
            aria-pressed={tab === key}
            onClick={() => workspace.setState({ setupTab: key })}
          >
            {['分离提取', '生成与训练', '词典'][i]}
          </button>
        ))}
      </div>
      {tab !== 'dictionary' && <Transfer />}
      {tab === 'dictionary' ? (
        <DictionaryHome />
      ) : tts ? (
        info.error ? (
          <ErrorView error={info.error} />
        ) : info.data ? (
          <TtsHome v={info.data} gpu={v.gpu} vram={v.vramMB} />
        ) : (
          <p>正在读取本地模型…</p>
        )
      ) : (
        <>
          <section className="box banner" data-guide="start">
            <Line
              title={ready ? '人声分离已就绪' : '准备分离环境'}
              ok={!!ready}
              info={
                ready
                  ? '可以选择音频或视频，开始提取人声。'
                  : '先选择计算环境和模型，再下载或导入本地资源。'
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
                          : '可选 · 日语转写'}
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
const guidance: Record<string, [number, string]> = {
  v5: [8, '生成、文字描述和 LoRA 训练'],
  'v5-int8': [5, '仅生成，支持参考录音，可单独安装'],
  'v4.1': [5, '支持 v4.1 Small LoRA 生成与训练'],
  'v4.1-int8': [4, '支持 v4.1 Small LoRA，可单独安装'],
  'v4-large': [15, '支持 v4 Large LoRA'],
  'v4-large-int8': [8, '支持 v4 Large LoRA，可单独安装'],
}
function TtsHome({ v: primary, gpu, vram }: { v: Speech; gpu: string; vram?: number }) {
  const view = workspace((s) => s.setupVersion)
  const v = { ...primary, ...primary.environments?.[view || primary.version] }
  async function link(path: string) {
    const result = await api<Speech>('tts/setup', { action: 'link', value: path })
    const version = result.candidates.find((c) => c.path === path)?.version
    workspace.setState({ setupVersion: version })
    await invalidate('training/environment', 'tts/info', 'tts/task?details=true')
  }
  const [savingSource, setSavingSource] = useState(false)
  const mirror = useQuery(machine).data?.general.ttsSource ?? 'official'
  const ver = v.version
  const runtimeLabel = ver === 'v5' ? 'V5 · Python 3.12' : 'V4 · Python 3.10'
  const busy = useQuery(transfer).data?.state === 'running'
  async function importRuntime() {
    const path = await choose('speechPack')
    if (path) await configure('importRuntime', path)
  }
  const ram = vram ? Math.round((vram / 1024) * 10) / 10 : 0
  const models = primaryModels(v)
  const fitting = models
    .filter((k) => guidance[k][0] <= ram)
    .sort((a, b) => guidance[b][0] - guidance[a][0])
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
    ? '选择 V5 或 V4.1 运行包 ZIP，无需解压。导入后再配置右侧的计算环境与模型。'
    : v.ready
      ? '当前环境已满足生成要求，无需再下载其他模型。'
      : !recommended && !models.some((k) => v.paths[k])
        ? '先确认显卡配置。运行组件必需，基础模型任选一个。'
        : '按推荐方案还需约 ' +
          size(total) +
          '，磁盘可用 ' +
          size(v.free) +
          (enough ? '。' : '，空间不足。')
  const pickMissing = () => document.getElementById('requiredTts')?.scrollIntoView({ block: 'start' })
  return (
    <>
      <section className="box banner" data-guide="start">
        <Line
          title={
            !v.python
              ? '配置语音生成环境'
              : v.ready
                ? '语音生成已就绪'
                : '生成还缺 ' + missing.length + ' 项'
          }
          ok={v.ready}
          info={summary}
        >
          <Button
            className="primary"
            disabled={!v.python && busy}
            onClick={() =>
              v.ready ? go('generate') : !v.python ? importRuntime() : pickMissing()
            }
          >
            {v.ready ? '去生成' : !v.python ? '导入运行包' : '查看缺少项'}
          </Button>
        </Line>
      </section>
      <div className="columns">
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
          <Line title="显卡" info={gpu || '需要兼容 CUDA 的显卡'} ok={!!gpu} />
          <Line title="磁盘空间" info={'可用 ' + size(v.free)} ok={enough} />
          <Line
            guide="runtime"
            title="语音引擎"
            ok={!!v.python}
            info={v.python ? (
              <span title={v.python}>
                <span>{runtimeLabel}</span>
                <br />
                {v.root}
              </span>
            ) : '尚未配置，可导入运行包或使用已有环境'}
          >
            {v.python && <Folder tts item="root" version={ver} />}
          </Line>
          <div className="actions" data-guide="runtime">
            {v.candidates.map((c) => (
              <Button
                key={c.path}
                disabled={v.root === c.path}
                title={c.path}
                onClick={() =>
                  primary.environments?.[c.version]
                    ? workspace.setState({ setupVersion: c.version })
                    : link(c.path)
                }
              >
                {c.version === 'v4.1' ? 'V4' : 'V5'} 环境
              </Button>
            ))}
            {v.python && <Button disabled={busy} onClick={importRuntime}>导入运行包</Button>}
            <Button
              onClick={async () => {
                const path = await choose('folder')
                if (path) await link(path)
              }}
            >
              使用已有环境
            </Button>
          </div>
          <Line guide="resources" title="生成资源目录" info={v.folder}>
            <Folder tts item="folder" />
            <Button onClick={() => pick('folder', true)}>选择目录</Button>
          </Line>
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
          </div>
          <div className="ttsAdvice">{suggestion}</div>
          {['torch', 'codec', ...models].map((k, i) => {
            const name =
              i === 0
                ? 'PyTorch ' + (ver === 'v5' ? '2.11' : '2.10') + ' · CUDA 12.8'
                : i === 1
                  ? 'Semantic DACVAE · 日语'
                  : modelName(k)
            return (
              <div
                key={k}
                className="ttsAsset"
                data-guide={i < 2 ? 'required' : k === (recommended || models[0]) ? 'models' : undefined}
              >
                {i === 0 && (
                  <div className="ttsSection" id="requiredTts">
                    <b>必需组件</b>
                    <small>两项都需要</small>
                  </div>
                )}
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
                        建议 {guidance[k][0]} GB 显存 · {guidance[k][1]}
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
                    </>
                  ) : (
                    <>
                      <small>{size(v.sizes[k])}</small>
                      {i === 0 && <Button onClick={() => pick('wheels', true, ver)}>导入 WHL</Button>}
                      <Button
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
          <div className="ttsSection" data-guide="training">
            <b>可选 · 角色训练</b>
            <small>训练版本在训练页单独选择，需对应的 Small 标准版</small>
          </div>
          <TrainingLink />
        </Panel>
      </div>
    </>
  )
}
