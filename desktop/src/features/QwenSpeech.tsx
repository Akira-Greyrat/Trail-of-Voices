import { languageLabel } from '../services/dialogue'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ask } from '../components/Decision'
import { transfer } from './Queue'
import { AudioPlayer } from '../components/AudioPlayer'
import { Button, Choice, Line, Numeric, Panel } from '../components/ui'
import { api, choose, invalidate, size } from '../services/api'
import {
  available,
  isMultilingual,
  multilingualModels,
  multilingualNames,
  preferredModel,
} from '../services/models'
import type { GenerationProfile, Speech, Take } from '../services/types'
import { changeModel, editor, selectVoice, update } from '../stores/profiles'
import { go, workspace } from '../stores/workspace'

const languages: Record<string, [string, string]> = {
  chinese: ['中文', '早上好，今天的天气真不错。'],
  english: ['英语', 'Good morning. It’s a beautiful day.'],
  korean: ['韩语', '안녕하세요. 오늘 날씨가 참 좋네요.'],
  japanese: ['日语', 'おはよう。今日はいい天気ですね。'],
  french: ['法语', 'Bonjour, il fait beau aujourd’hui.'],
  german: ['德语', 'Guten Morgen. Heute ist das Wetter schön.'],
  spanish: ['西班牙语', 'Buenos días. Hoy hace muy buen tiempo.'],
  portuguese: ['葡萄牙语', 'Bom dia. Hoje está um dia lindo.'],
  italian: ['意大利语', 'Buongiorno. Oggi è una bella giornata.'],
  russian: ['俄语', 'Доброе утро. Сегодня прекрасная погода.'],
  auto: ['自动识别', '你好，欢迎使用声之轨迹。'],
}
export const languageOptions = (model: string) =>
  Object.entries(languages)
    .filter(
      ([id]) =>
        model !== 'index-tts-2.5' || ['auto', 'chinese', 'english', 'japanese', 'spanish'].includes(id),
    )
    .map(([id, [name]]) => [id, name] as [string, string])
export const languageInfo = (p: GenerationProfile) => languages[p.language || ''] || languages.chinese
export const takeInfo = (x: Take) =>
  isMultilingual(x.model)
    ? multilingualNames[x.model] + ' · ' + languageInfo(x)[0]
    : x.model === 'qwen3-tts'
      ? 'Qwen3-TTS · ' + languageInfo(x)[0]
      : x.steps + ' 步'

export function QwenParameters({ v, p, voice }: { v: Speech; p: GenerationProfile; voice: string }) {
  const sources = v.voices.filter((x) => x.defaultSample != null)
  const source = sources.find((x) => x.id === voice)
  const file = p.references[0]
  const cosy = p.model === 'cosyvoice3'
  const index = p.model === 'index-tts-2.5'
  return (
    <section className="box" id="speechParameters">
      <div className="speechPanel">
        <div className="line">
          <b>参考音色</b>
          <Button className="plain" icon="library" onClick={() => go('library')}>
            音色库
          </Button>
        </div>
        <div className="roleSelect">
          <Choice
            label="参考音色"
            value={voice}
            options={[['', '本地参考文件'], ...sources.map((x) => [x.id, x.name] as [string, string])]}
            onChange={(id) => selectVoice(v, id, p.model)}
          />
          <small>仅使用参考录音，不加载 Irodori 权重。</small>
        </div>
        {source && (
          <AudioPlayer
            key={source.id}
            path={
              'tts/audio/voices/' + source.id + (source.defaultSample ? '/' + source.defaultSample : '')
            }
          />
        )}
        {file && (
          <small style={{ overflowWrap: 'anywhere' }} title={file}>
            {file.split(/[\\/]/).pop()}
          </small>
        )}
        {file && <AudioPlayer key={file} path="tts/qwen-reference" body={{ path: file }} />}
        <Button
          id="pickRef"
          icon="folder"
          onClick={async () => {
            const path = await choose('recording')
            if (!path || editor.getState().version !== p.model) return
            selectVoice(v, '', p.model)
            update({ references: [path], refText: '' })
          }}
        >
          {file ? '更换参考录音' : '选择本地录音'}
        </Button>
        <small>建议使用 3–15 秒清晰的单人录音，最长取前 30 秒。</small>
        {(index || cosy) && (
          <label className="styleField">
            {index ? '情绪描述' : '表演提示'} <small>可选</small>
            <textarea
              rows={2}
              maxLength={300}
              value={p.style}
              disabled={cosy && !!p.refText?.trim()}
              placeholder={index ? '例如，重逢时既惊喜又激动' : '例如，用轻快、温柔的语气说话'}
              onChange={(e) => update({ style: e.target.value })}
            />
          </label>
        )}
        {cosy && <small>表演提示与参考文本二选一。留空时按目标文本自动跨语种朗读。</small>}
        {!index && source?.referenceText && !source.defaultSample && !file && (
          <div className="line">
            <small>{source.referenceLanguage ? '录音原文 · ' + languageLabel(source.referenceLanguage) : '录音原文'}</small>
            <Button
              disabled={!!(cosy && p.style.trim()) || source.referenceText.length > 500}
              title={source.referenceText}
              onClick={() => update({ refText: source.referenceText })}
            >
              填入参考文本
            </Button>
          </div>
        )}
        {!index && (
          <label className="styleField">
            参考文本 <small>可选</small>
            <textarea
              rows={3}
              maxLength={500}
              disabled={cosy && !!p.style.trim()}
              value={p.refText || ''}
              placeholder="跨语言建议留空。同语种可填录音原文。"
              onChange={(e) => update({ refText: e.target.value })}
            />
          </label>
        )}
      </div>
      <div className="speechPanel">
        <div className="line">
          <b>采样设置</b>
          <Button
            className="plain"
            icon="refresh"
            onClick={() => update({ temperature: cosy ? undefined : 0.9, seed: -1 })}
          >
            恢复默认
          </Button>
        </div>
        <div className="guidance">
          {!cosy && (
            <Numeric
              label="温度"
              min={0.1}
              max={1.5}
              value={p.temperature ?? 0.9}
              onChange={(temperature) => update({ temperature })}
            />
          )}
          <Numeric
            label="种子"
            min={-1}
            max={2147483647}
            step={1}
            value={p.seed}
            onChange={(seed) => update({ seed })}
          />
        </div>
        <small>种子设为 −1 时随机生成</small>
      </div>
    </section>
  )
}

const base = {
  languages: '中文、英语、日语、韩语、法语、德语、西班牙语、葡萄牙语、意大利语、俄语',
  prompt: '用录音克隆音色，可补充录音原文。支持指定语言、温度和种子，无法输入情绪指令。',
}
const details = {
  'qwen3-tts-0.6b': {
    ...base,
    purpose: '轻量配音，适合显存有限的设备',
    bytes: 1991217728,
    file: 'qwen3-tts-12hz-0.6b-base-q8_0.gguf',
  },
  'qwen3-tts-1.7b': {
    ...base,
    purpose: '较大的语音克隆模型，内存需求更高',
    bytes: 2695186240,
    file: 'qwen3-tts-12hz-1.7b-base-q8_0_v2.gguf',
  },
  'index-tts-2.5': {
    purpose: '角色对白，用文字单独描述情绪',
    bytes: 3502960096,
    file: 'index-tts2_5-q8_0.gguf',
    languages: '中文、英语、日语、西班牙语',
    prompt: '用录音克隆音色，支持情绪描述、指定语言、温度和种子。无需录音原文，情绪分析会额外占用内存。',
  },
  cosyvoice3: {
    purpose: '跨语种配音，用文字指导表演',
    bytes: 2257658336,
    file: 'cosyvoice3-q8_0.gguf',
    languages: '中文、粤语、英语、日语、韩语、德语、西班牙语、法语、意大利语、俄语',
    prompt: '用录音克隆音色，支持表演提示或录音原文，二选一。自动判断语言，可固定种子，不支持调温度。',
  },
}

const runtimePackages = {
  'cuda13.3': ['NVIDIA CUDA 13.3', 'RTX 20 系及以上，建议使用新驱动。', '277 MB', '575 MB'],
  'cuda12.4': ['NVIDIA CUDA 12.4', '适用于支持 CUDA 12.4 的 NVIDIA 显卡。', '466 MB', '607 MB'],
  vulkan: ['Vulkan', '适用于支持 Vulkan 1.1 的 NVIDIA、AMD 或 Intel 显卡。', '82 MB'],
  'cpu-portable': ['CPU 通用版', '无需独立显卡，适合兼容性优先的设备。', '30 MB'],
}
type Package = keyof typeof runtimePackages

async function install(item: 'binary' | 'model', value: string, message: string) {
  if (!(await ask(message, { title: '自动下载安装', accept: '开始下载' }))) return
  await api('tts/setup', { action: 'qwenInstall', item, value })
  await invalidate('transfer', 'tts/info')
}

function RuntimeDownloads({
  config,
  pack,
  setPack,
  busy,
}: {
  busy: boolean
  config: NonNullable<Speech['qwen']>
  pack: Package
  setPack: (value: Package) => void
}) {
  const [name, hint, bin, runtime] = runtimePackages[pack]
  const downloadSize = runtime ? '程序包 ' + bin + ' 和运行库 ' + runtime : '程序包 ' + bin
  const message = [
    '从 GitHub 下载 audio.cpp ' + config.runtimeVersion + ' · ' + name + '，含' + downloadSize + '。',
    '安装位置 ' + config.runtimeDir + '\\' + pack,
    '校验并解压后，所有多语种模型将切换到此运行包。已有的其他运行包会保留。',
  ].join('\n')
  const download = (part: 'bin' | 'cudart') =>
    api('tts/setup', { action: 'audioCppDownload', value: pack, part })
  return (
    <details
      className="audioCppDownload"
      open={!config.binary || !!config.fallbackFrom || config.cudaRuntimeMissing}
    >
      <summary>{config.binary ? '下载其他运行包' : '下载运行包'} · Windows x64</summary>
      <div>
        <div className="runtimeInstall">
          <Choice
            label="运行包版本"
            disabled={busy}
            value={pack}
            onChange={setPack}
            options={(Object.keys(runtimePackages) as Package[]).map((k) => [k, runtimePackages[k][0]])}
          />
          <Button
            className="primary"
            disabled={busy}
            onClick={() => install('binary', pack, message)}
          >
            自动下载安装
          </Button>
        </div>
        <small>{hint}</small>
        <div className="actions">
          <small>手动下载</small>
          <Button onClick={() => download('bin')}>下载程序包 · {bin}</Button>
          {runtime && <Button onClick={() => download('cudart')}>下载运行库 · {runtime}</Button>}
        </div>
        <small>
          手动安装时，
          {runtime
            ? '两个 ZIP 都要下载，解压到同一目录，让 DLL 与 audiocpp_server.exe 同级。'
            : '完整解压 ZIP，保留配套文件。'}
          再选择其中的 audiocpp_server.exe。
        </small>
      </div>
    </details>
  )
}

export function QwenSetup({ v, vram }: { v: Speech; vram?: number }) {
  const config = v.qwen!
  const busy = useQuery(transfer).data?.state === 'running'
  const [pack, setPack] = useState<Package>(vram || config.cudaRuntimeMissing ? 'cuda13.3' : 'vulkan')
  const cpu = config.binary ? config.device === 'cpu' : pack === 'cpu-portable'
  const current = editor.getState().version
  const target =
    workspace((s) => s.multilingualTarget) ?? (isMultilingual(current) ? current : preferredModel(v))
  const meta = details[target]
  const file = config.models[target]
  const estimate = (file?.bytes ?? meta.bytes) / 2 ** 30 + 0.5
  const lowMemory = vram && vram < estimate * 1024
  const ready = available(v, target)
  async function link(item: string, value: string) {
    await api('tts/setup', { action: 'qwen', item, value, target })
    await invalidate('tts/info')
  }
  return (
    <>
      <section className="box banner" data-guide="qwenStart">
        <Line
          title={
            ready
              ? '多语种生成已就绪'
              : !config.binary && !file
                ? '请关联运行程序和模型'
                : !file
                  ? '请导入所选模型'
                  : '请关联运行程序'
          }
          ok={ready}
          info={multilingualNames[target] + ' · ' + meta.purpose}
        >
          <Button
            className="primary"
            disabled={!ready}
            onClick={() => {
              changeModel(v, target)
              return go('generate')
            }}
          >
            去生成
          </Button>
        </Line>
      </section>
      <div className="columns ttsColumns multilingualSetup">
        <Panel
          title="运行环境"
          tools={
            <Button icon="refresh" onClick={() => invalidate('tts/info')}>
              重新检测
            </Button>
          }
        >
          <div data-guide="qwenBinary">
            <small>所有多语种模型共用 audio.cpp，只需配置一次。无需安装 Irodori 或其他配音软件。</small>
            <Line
              title="audio.cpp 运行程序"
              ok={!!config.binary}
              info={config.binary || '已有运行包可直接选择 audiocpp_server.exe。'}
            >
              {config.binary && (
                <Button
                  icon="folder"
                  aria-label="打开运行程序目录"
                  onClick={() => api('tts/setup', { action: 'open', value: 'qwenBinary' })}
                />
              )}
              <Button
                icon="file"
                disabled={busy}
                onClick={async () => {
                  const path = await choose('qwenBinary')
                  if (path) await link('binary', path)
                }}
              >
                {config.binary ? '更换程序' : '导入程序'}
              </Button>
            </Line>
            {config.cudaRuntimeMissing && (
              <p role="status">
                程序目录中未找到 CUDA 运行库。如系统未安装配套 DLL，请补充同版本的运行库或切换 CPU。
              </p>
            )}
            <RuntimeDownloads
              key={config.binary}
              config={config}
              pack={pack}
              setPack={setPack}
              busy={busy}
            />
          </div>
          {config.binary && (
            <Line guide="qwenDevice" title="计算设备">
              <Choice
                label="多语种计算设备"
                disabled={busy}
                value={config.device}
                options={[
                  ['vulkan', 'Vulkan', !config.devices.includes('vulkan')],
                  ['cuda', 'NVIDIA CUDA', !config.devices.includes('cuda')],
                  ['cpu', 'CPU'],
                ]}
                onChange={(value) => link('device', value)}
              />
            </Line>
          )}
          {!config.binary && <small data-guide="qwenDevice">导入运行程序后可选择计算设备。</small>}
          {config.fallbackFrom && (
            <p role="status" className="banner">
              未检测到 {config.fallbackFrom.toUpperCase()} 动态库，当前使用 {config.device.toUpperCase()}
              。
            </p>
          )}
        </Panel>
        <Panel
          guide="qwenModel"
          title="多语种模型"
          tools={
            <Button
              className="plain"
              onClick={() => api('tts/setup', { action: 'qwenSource', value: target })}
            >
              模型下载页 ↗
            </Button>
          }
        >
          <Choice
            label="多语种模型"
            value={target}
            onChange={(multilingualTarget) => workspace.setState({ multilingualTarget })}
            options={multilingualModels.map((k) => [
              k,
              multilingualNames[k] + (config.models[k] ? ' · 已关联' : ' · 待导入'),
            ])}
          />
          <dl className="modelFacts">
            <dt>支持语言</dt>
            <dd>{meta.languages}</dd>
            <dt>生成能力</dt>
            <dd>{meta.prompt}</dd>
            <dt>所需素材</dt>
            <dd>建议使用 3–15 秒单人录音。</dd>
            <dt>训练支持</dt>
            <dd>本应用暂不支持训练或加载 LoRA。仅用于独立生成，无法用于有声书合成。</dd>
          </dl>
          <Line
            title={'单文件 GGUF · ' + (file ? size(file.bytes) : 'Q8 约 ' + size(meta.bytes))}
            ok={!!file}
            info={file?.path || '建议下载 ' + meta.file}
          >
            {file && (
              <Button
                icon="folder"
                aria-label="打开模型目录"
                onClick={() => api('tts/setup', { action: 'open', value: 'qwenModel', target })}
              />
            )}
            {!file && (
              <Button
                className="primary"
                disabled={busy}
                onClick={() =>
                  install(
                    'model',
                    target,
                    [
                      '从 Hugging Face 下载 ' + multilingualNames[target] + ' · Q8，约 ' + size(meta.bytes) + '。',
                      meta.file,
                      '安装位置 ' + config.modelDir,
                      '校验后自动关联此模型，其他模型保持不变。',
                    ].join('\n'),
                  )
                }
              >
                自动下载安装
              </Button>
            )}
            <Button
              icon="file"
              disabled={busy}
              onClick={async () => {
                const path = await choose('qwenModel')
                if (path) await link('model', path)
              }}
            >
              {file ? '更换模型' : '导入模型'}
            </Button>
          </Line>
          <small>
            {cpu
              ? 'CPU 合成不占用独立显存，速度取决于处理器和可用内存。'
              : (file ? '' : '按 Q8 估算，') +
                '冷启动预计需要 ' +
                estimate.toFixed(1) +
                ' GiB 显存。' +
                (lowMemory ? '超过检测到的显存容量，建议改用 CPU。' : '实际占用随文本和运行程序变化。')}
          </small>
        </Panel>
      </div>
    </>
  )
}
