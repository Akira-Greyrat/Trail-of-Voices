import { SectionTitle } from '../components/SectionTitle'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Icon, type Glyph } from '../components/ui'
import { ask } from '../components/Decision'
import { api, client, invalidate, size } from '../services/api'
import type { Machine, Workflow } from '../services/types'
import { go, report, workspace } from '../stores/workspace'
import { coverInfo } from './CoverHome'
import { transfer } from './Queue'
import './workflows.css'
import { WorkflowArt, EndfieldArt } from '../components/WorkflowArt'

type Engine = keyof Machine['capabilities']
const titles = { irodori: 'Irodori', qwen: '多语种生成', rvc: 'RVC', seed: 'Seed-VC', books: '有声书制作' }
const capabilityFor = (id: Workflow) => id === 'books' ? 'irodori' : id === 'rvc' || id === 'irodori' ? id : undefined
const cards: {
  id: Workflow
  icon: Glyph
  kind: string
  body: string
  language: string
  space: string
}[] = [
  {
    id: 'irodori',
    icon: 'speak',
    kind: '文字转语音',
    body: '输入台词生成配音，可用参考录音控制音色，也可训练角色 LoRA。',
    language: '日语合成',
    space: '约 7.5–11 GB · V5 单模型',
  },
  {
    id: 'qwen',
    icon: 'globe',
    kind: '文字转语音',
    body: '用参考录音克隆音色，可选 Qwen3-TTS、IndexTTS 2.5 或 CosyVoice3。',
    language: '中、英、日等 · 语种和情绪控制因模型而异',
    space: '约 2–3.5 GB · 单个 Q8 模型',
  },
  {
    id: 'rvc',
    icon: 'sound',
    kind: '模型换声',
    body: '转换对白或歌声，保留原有节奏和旋律。可训练自己的角色音色。',
    language: '中文、日语、英语等 · 保留原语言',
    space: '约 17 GB · NVIDIA 整合包',
  },
  {
    id: 'seed',
    icon: 'mic',
    kind: '参考录音换声',
    body: '用一段清晰的参考录音转换歌声，无需训练，适合快速试唱和翻唱。',
    language: '中文、日语、英语等 · 保留原语言',
    space: '约 2.4 GB · 复用换声环境',
  },
  {
    id: 'books',
    icon: 'book',
    kind: '多角色配音',
    body: '导入 EPUB、TXT 或剧本，为旁白和角色分配音色，按章节配音并导出。',
    language: '日语合成',
    space: '约 7.5–11 GB · 与 Irodori 共用',
  },
]

export async function setCapability(key: Engine, value: boolean) {
  if (
    !value &&
    !(await ask(
      (key === 'irodori'
        ? '暂停 Irodori 日语生成、LoRA 训练和有声书合成。仍可使用多语种生成和编辑书籍。'
        : '暂停 RVC 换声和训练，Seed-VC 与歌曲分离仍可复用已有环境。') +
        '\n保留本地文件、音色和工程，重新启用后可继续使用。',
      { title: '停用 ' + titles[key] + '？', accept: '停用', cancel: '取消' },
    ))
  )
    return
  await api('setup', { action: 'capability', module: key, value })
  await invalidate('info', 'tts/info', 'training/environment', 'cover/info', 'rvc/info', 'songs/info')
}

export function Workflows({ v }: { v: Machine }) {
  const [pending, setPending] = useState<Workflow>()
  const task = useQuery(transfer).data
  async function select(id: Workflow) {
    if (pending) return
    setPending(id)
    try {
      const capability = capabilityFor(id)
      if (capability && !v.capabilities[capability]) await setCapability(capability, true)
      if (id === 'rvc' || id === 'seed') {
        const current = await client.fetchQuery(coverInfo)
        if (current.config.engine !== id) {
          if (task?.state === 'running' && task.scope === 'cover')
            throw Error('翻唱组件正在安装，请完成后切换引擎')
          const next = await api<typeof current>('cover/setup', { key: 'engine', value: id })
          client.setQueryData(coverInfo.queryKey, next)
        }
      }
      if (workspace.getState().page !== 'home') return
      await go('setup', {
        setupTab: id === 'books' ? 'books' : id === 'irodori' || id === 'qwen' ? 'speech' : 'cover',
        qwenSetup: id === 'qwen',
        setupVersion: undefined,
        workflow: id,
      })
    } catch (e) {
      report(e)
    } finally {
      setPending(undefined)
    }
  }
  return (
    <section className="workflowHome">
      <SectionTitle english="Workflows">选择工作流</SectionTitle>
      <p>选择后进入环境配置，首次使用会显示引导。下载前可先关联本地文件。</p>
      <div className="workflowGrid">
        {cards.map(({ id, icon, kind, body, language, space }) => {
          const capability = capabilityFor(id)
          const off = capability && !v.capabilities[capability]
          return (
            <button
              key={id}
              className="workflowCard"
              data-flow={id}
              disabled={!!pending}
              aria-busy={pending === id}
              onClick={() => select(id)}
            >
              {v.general.skin === 'azure' && <WorkflowArt id={id} />}
              {v.general.skin === 'endfield' && <EndfieldArt id={id} />}
              <span className="flowTitle">
                <span>
                  <Icon name={icon} />
                </span>
                <strong>{titles[id]}</strong>
                <span>{kind}</span>
              </span>
              <span className="flowBody">{body}</span>
              <span className="flowLanguage">{language}</span>
              <span className="flowFoot">
                <span>{space}</span>
                <b>
                  {pending === id ? '正在检查…' : off ? '启用并配置' : '配置环境'}
                  <Icon name="next" />
                </b>
              </span>
            </button>
          )
        })}
      </div>
      <small>
        以上为安装后估算，不含下载缓存和工程。Seed-VC 新装整合包另需约 17
        GB。选择换声工作流会切换默认引擎。
      </small>
      <small>资源盘可用 {size(v.free)}</small>
    </section>
  )
}
