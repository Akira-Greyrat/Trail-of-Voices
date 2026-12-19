import { ask } from '../components/Decision'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Panel, Line, Choice, Meter, ErrorView } from '../components/ui'
import { api, choose, invalidate, modelName, size, speech } from '../services/api'
import type { Machine, Speech } from '../services/types'
import { go, workspace, notify } from '../stores/workspace'
import { TrainingLink } from './Training'
import { transfer } from './Queue'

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
export const configure = async (action: string, value: string, mirror = false) => {
  await api('tts/setup', { action, value, mirror })
  if (action !== 'open')
    await invalidate('training/environment', 'tts/info', 'transfer', 'tts/task?details=true')
}
export async function pick(action: string, tts = false) {
  const path = await choose(tts ? 'folder' : action)
  if (path) await (tts ? configure(action, path) : setup(action, path))
}
export function Folder({ item, tts = false }: { item: string; tts?: boolean }) {
  return (
    <Button
      className="reveal"
      icon="folder"
      aria-label={'打开所在文件夹 ' + item}
      title="打开所在文件夹"
      onClick={() => (tts ? configure('open', item) : api('locations/' + item, {}))}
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
        {t.state === 'running' && <Button onClick={() => setup('cancel')}>暂停</Button>}
      </div>
      {t.state === 'running' && (
        <>
          <Meter value={t.total ? (100 * t.done) / t.total : undefined} label="下载进度" />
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
export function Guide({ tts = false }: { tts?: boolean }) {
  return (
    <Button
      className="plain"
      icon="guide"
      onClick={() =>
        ask(
          tts
            ? '1. 选择可信的 Irodori TTS Desktop 运行目录。\n2. 指定生成资源目录，确认计算环境与日语编解码器。\n3. 选择基础模型。LoRA 需要匹配的标准版。\n4. 进入「训练」验证 v5 环境，可用合成测试音执行一步试训练。'
            : '1. 根据电脑选择 CUDA 或 CPU，指定资源目录。\n2. 选择分离模型，手动下载或从本地导入。已有日文字幕时可跳过 Whisper。\n3. 进入分离提取，选择原片和音轨。建议先试跑 30 秒。',
          { title: '使用引导', info: true, accept: '知道了' },
        )
      }
    >
      使用引导
    </Button>
  )
}
export function Home({ v }: { v: Machine }) {
  const tts = workspace((s) => s.ttsTab)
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
        <Guide tts={tts} />
      </header>
      <div className="setupTabs">
        {['分离提取', '生成与训练'].map((s, i) => (
          <button key={s} aria-pressed={tts === !!i} onClick={() => workspace.setState({ ttsTab: !!i })}>
            {s}
          </button>
        ))}
      </div>
      <Transfer />
      {tts ? (
        info.error ? (
          <ErrorView error={info.error} />
        ) : info.data ? (
          <TtsHome v={info.data} gpu={v.gpu} />
        ) : (
          <p>正在读取本地模型…</p>
        )
      ) : (
        <>
          <section className="box banner">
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
                <Button icon="refresh" onClick={() => invalidate('info')}>
                  重新检测
                </Button>
              }
            >
              <Line title="显卡" ok={!!v.gpu} info={v.gpu || '未检测到 NVIDIA 显卡，可使用 CPU。'} />
              <Line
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
              <Line title="资源目录" info={v.folder}>
                <Button icon="folder" onClick={() => pick('folder')}>
                  选择目录
                </Button>
              </Line>
            </Panel>
            <Panel title="计算环境与模型">
              {assets.map(([k, label], i) => (
                <div key={k}>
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
function TtsHome({ v, gpu }: { v: Speech; gpu: string }) {
  const [mirror, set] = useState('official'),
    ver = v.version
  return (
    <>
      <section className="box banner">
        <Line
          title={v.ready ? '语音生成已就绪' : '配置语音生成环境'}
          ok={v.ready}
          info={
            v.ready
              ? '可在生成页输入台词或使用音色库。'
              : '选择已有运行目录，检查计算环境、编解码器和基础模型。'
          }
        >
          <Button className="primary" onClick={() => (v.ready ? go('generate') : pick('runtime', true))}>
            {v.ready ? '去生成' : '选择运行目录'}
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
          <Line title="磁盘空间" info={'可用 ' + size(v.free)} ok={v.free > 3e9} />
          <Line title="Irodori 运行目录" ok={!!v.python} info={v.root || '尚未选择'}>
            {v.root && <Folder tts item="root" />}
          </Line>
          <div className="actions">
            {v.candidates.map((c) => (
              <Button
                key={c.path}
                disabled={v.root === c.path}
                title={c.path}
                onClick={() => configure('runtime', c.path)}
              >
                {c.version} 环境
              </Button>
            ))}
            <Button onClick={() => pick('runtime', true)}>浏览目录</Button>
          </div>
          <Line title="Python" info={v.python || '由 Irodori Desktop 提供'} ok={!!v.python} />
          <Line title="生成资源目录" info={v.folder}>
            <Folder tts item="folder" />
            <Button onClick={() => pick('folder', true)}>选择目录</Button>
          </Line>
        </Panel>
        <Panel
          title="计算环境与模型"
          tools={
            <Button
              disabled={!v.python || !v.paths.torch}
              onClick={async () => notify((await api<{ report: string }>('tts/verify', {})).report)}
            >
              验证运行环境
            </Button>
          }
        >
          <label className="pref">
            下载源
            <Choice
              label="下载源"
              value={mirror}
              onChange={set}
              options={[
                ['official', '官方源 · Hugging Face / PyTorch'],
                ['mirror', '镜像 · HF Mirror / 阿里云'],
              ]}
            />
          </label>
          {['torch', 'codec', ver, ver + '-int8'].map((k, i) => {
            const name =
              i === 0
                ? 'PyTorch ' + (ver === 'v5' ? '2.11' : '2.10') + ' · CUDA 12.8'
                : i === 1
                  ? 'Semantic DACVAE · 日语'
                  : modelName(k)
            return (
              <Line
                key={k}
                title={name}
                info={
                  ['生成与训练共用', '音频编解码器', '标准版，支持匹配的 LoRA', '低显存，仅用于生成'][i]
                }
                ok={!!v.paths[k]}
              >
                {v.paths[k] ? (
                  <>
                    {i > 1 && (
                      <Button disabled={v.model === k} onClick={() => configure('model', k)}>
                        {v.model === k ? '已选择' : '选择'}
                      </Button>
                    )}
                    <Folder tts item={k} />
                  </>
                ) : (
                  <>
                    <small>{size(v.sizes[k])}</small>
                    {i === 0 && <Button onClick={() => pick('wheels', true)}>导入 WHL</Button>}
                    <Button
                      onClick={async () =>
                        (await ask('确认下载 ' + name + ' 到 ' + v.folder + '？')) &&
                        configure('download', k, mirror === 'mirror')
                      }
                    >
                      下载
                    </Button>
                  </>
                )}
              </Line>
            )
          })}
          <TrainingLink />
        </Panel>
      </div>
    </>
  )
}
