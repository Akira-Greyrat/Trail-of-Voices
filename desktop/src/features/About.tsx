import { SectionTitle } from '../components/SectionTitle'
import * as Pop from '@radix-ui/react-popover'
import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Icon, Logo } from '../components/ui'
import { api } from '../services/api'
import type { General } from '../services/types'
import { notify } from '../stores/workspace'
import group from '../assets/about/group.png'
import wechat from '../assets/about/wechat.png'
import alipay from '../assets/about/alipay.jpg'
import './about.css'

const groupNumber = '1140576723'
const shareText =
  '声の軌跡：免费、本地运行的 AI 配音与有声书制作软件，支持人声分离、音色训练和电子书阅读。下载：https://github.com/Akira-Greyrat/Trail-of-Voices/releases'
const codes = {
  group: { label: 'QQ 交流群', src: group, width: 1284, height: 2280, box: '150 693 984 984' },
  wechat: { label: '微信', src: wechat, width: 1118, height: 1524, box: '292 365 533 533' },
  alipay: { label: '支付宝', src: alipay, width: 1080, height: 1619, box: '173 569 732 732' },
}
const titles = {
  terms: '声の軌跡使用协议',
  wechat: '微信收款码',
  alipay: '支付宝收款码',
}
type Panel = keyof typeof titles

const credits = [
  ['react', 'React', 'MIT'],
  ['radix', 'Radix UI', 'MIT'],
  ['codemirror', 'CodeMirror', 'MIT'],
  ['query', 'TanStack Query', 'MIT'],
  ['zustand', 'Zustand', 'MIT'],
  ['bandit', 'Bandit v2 适配代码', 'Apache-2.0'],
  ['ba-style', 'BA Frontend Style', 'MIT'],
] as const

type Project = (typeof credits)[number][0]
function openLink(id: 'home' | 'issues' | 'license' | 'group' | Project | `${Project}-license`) {
  return api('about/' + id, {})
}

async function copy(text: string, message: string) {
  await navigator.clipboard.writeText(text)
  notify(message)
}

// Frame each original code in its own coordinate space, keeping the quiet zone.
function Code({ kind }: { kind: keyof typeof codes }) {
  const { label, src, box, width, height } = codes[kind]
  return (
    <svg className="aboutCode" role="img" aria-label={label + '二维码'} viewBox={box}>
      <image href={src} width={width} height={height} />
    </svg>
  )
}

function GroupButton() {
  const [open, setOpen] = useState(false)
  const hover = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const cancelClose = () => window.clearTimeout(timer.current)
  useLayoutEffect(() => cancelClose, [])
  function leave() {
    cancelClose()
    if (hover.current) timer.current = window.setTimeout(() => setOpen(false), 220)
  }
  return (
    <Pop.Root
      open={open}
      onOpenChange={(next) => {
        cancelClose()
        if (next) hover.current = false
        setOpen(next)
      }}
    >
      <Pop.Trigger
        onPointerEnter={(event) => {
          if (event.pointerType !== 'mouse') return
          cancelClose()
          if (!open) {
            hover.current = true
            setOpen(true)
          }
        }}
        onPointerLeave={leave}
        onClick={(event) => {
          if (open && hover.current && event.detail) event.preventDefault()
        }}
      >
        <Icon name="group" />
        加入交流群
      </Pop.Trigger>
      <Pop.Portal>
        <Pop.Content
          className="aboutGroup"
          side="top"
          sideOffset={10}
          align="start"
          collisionPadding={12}
          aria-label="声の軌跡交流群"
          onPointerEnter={cancelClose}
          onPointerLeave={leave}
          onOpenAutoFocus={(event) => {
            if (hover.current) event.preventDefault()
          }}
          onCloseAutoFocus={(event) => {
            if (hover.current) event.preventDefault()
          }}
        >
          <Code kind="group" />
          <div>
            <strong>声の軌跡交流群</strong>
            <p>用 QQ 扫码，聊聊配音和阅读。</p>
            <Button
              className="aboutNumber"
              aria-label="复制群号"
              title="复制群号"
              onClick={() => copy(groupNumber, '已复制 QQ 群号')}
            >
              群号 <b>{groupNumber}</b>
              <Icon name="copy" />
            </Button>
            <Button className="primary" onClick={() => openLink('group')}>
              加入 QQ 群 <Icon name="next" />
            </Button>
          </div>
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}

function Credits() {
  return (
    <section className="aboutCredits" aria-labelledby="creditsTitle">
      <h3 id="creditsTitle">致谢与许可</h3>
      <div className="aboutLicenses">
        {credits.map(([id, name, license]) => (
          <span key={id}>
            <Button title={'在 GitHub 打开 ' + name} onClick={() => openLink(id)}>
              {name}
            </Button>
            <Button
              title={`查看 ${name} 的 ${license} 许可原文`}
              aria-label={`${name} 的 ${license} 许可`}
              onClick={() => openLink(`${id}-license`)}
            >
              {license}
            </Button>
          </span>
        ))}
      </div>
      <p>模型、音色和词库请遵循各自的许可条款。</p>
    </section>
  )
}

function Terms() {
  return (
    <>
      <p>声の軌跡提供本地人声分离、音色训练、语音合成、有声书制作和阅读功能。使用前，请阅读以下约定。</p>
      <ol>
        <li>
          <b>尊重他人权益。</b>请勿利用合成语音冒充他人、实施诈骗，或制作、传播侵犯他人权益的内容。
        </li>
        <li>
          <b>取得声音和素材授权。</b>
          克隆或训练他人的声音前，请先取得本人同意。使用录音、文字、音色包或模型时，请确认授权覆盖你的用途，尤其是公开发布和商业使用。
        </li>
        <li>
          <b>说明 AI 的参与。</b>发布合成配音时，请主动说明哪些声音由 AI
          生成，并按发布平台的要求添加标识。
        </li>
        <li>
          <b>保护本地资料。</b>启用 MCP
          服务前，请确认客户端可信，检查文件交换目录和授予的权限。交给外部服务处理的内容由相应服务管理。
        </li>
        <li>
          <b>遵守许可。</b>
          软件源码、模型、音色与词库的许可范围各自独立。打赏不会改变许可范围或授予额外使用权。
        </li>
      </ol>
      <p className="aboutCaution">
        <b>发布前请复核。</b>
        软件按现状提供，分离、识别和合成结果可能有误。请核对作品内容和授权，并对自己的使用及发布行为负责。
      </p>
    </>
  )
}

export function About({ icon }: { icon: General['skin'] }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [panel, show] = useState<Panel>()
  useLayoutEffect(() => {
    if (panel) dialog.current?.showModal()
  }, [panel])
  return (
    <article className="aboutDesk">
      <header className="aboutBrand">
        <Logo icon={icon} />
        <SectionTitle english="About" chinese="声之轨迹">声の軌跡</SectionTitle>
        <span>0.7.1</span>
        <Button className="aboutLicense" onClick={() => openLink('license')}>
          AGPL-3.0
        </Button>
        <Credits />
        <div className="aboutLinks">
          <Button icon="file" onClick={() => show('terms')}>
            使用协议
          </Button>
        </div>
      </header>
      <div className="aboutStory">
        <section className="aboutLetter" aria-label="制作者的话">
          <h2>你好，</h2>
          <p>
            声之轨迹是一个免费开源的生成配音、训练语音、有声书制作的软件，一开始只是自己用来做二创，现在免费分享给大家希望能节省大家的时间，做出更多优秀的作品，千万不要付费购买哦。
          </p>
          <p>如果喜欢，欢迎打赏留言，这些资金会用来买token更新更多的功能。</p>
          <p className="aboutSign">软件作者-Kiri</p>
        </section>
        <section className="aboutSupport" aria-label="支持作者">
          <div className="aboutPayments">
            {(['wechat', 'alipay'] as const).map((kind) => (
              <button
                type="button"
                key={kind}
                onClick={() => show(kind)}
                aria-label={'放大' + titles[kind]}
                title="点击放大"
              >
                <Code kind={kind} />
                <span className={kind}>{codes[kind].label}</span>
              </button>
            ))}
          </div>
          <div className="aboutThanks">
            <h3>
              <Icon name="heart" />
              支持作者
            </h3>
            <p>
              金额随意，几块钱也是心意，记得标注<strong>声之轨迹</strong>，留言都会看的。
            </p>
          </div>
        </section>
        <div className="aboutActions">
          <GroupButton />
          <Button icon="share" onClick={() => copy(shareText, '已复制分享信息和下载地址')}>
            分享给朋友
          </Button>
          <Button icon="feedback" onClick={() => openLink('issues')}>
            反馈问题
          </Button>
          <Button icon="star" onClick={() => openLink('home')}>
            点个星
          </Button>
        </div>
      </div>
      <dialog
        className="aboutDialog"
        ref={dialog}
        aria-labelledby="aboutTitle"
        onClose={() => show(undefined)}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close()
        }}
      >
        <div>
          <div className="aboutDialogHead">
            <h2 id="aboutTitle">{panel && titles[panel]}</h2>
            <Button icon="close" aria-label="关闭窗口" onClick={() => dialog.current?.close()} />
          </div>
          <div className="aboutDialogBody" key={panel}>
            {panel === 'terms' && <Terms />}
            {(panel === 'wechat' || panel === 'alipay') && <Code kind={panel} />}
          </div>
          <div className="aboutDialogFoot">
            <Button className="primary" onClick={() => dialog.current?.close()}>
              关闭
            </Button>
          </div>
        </div>
      </dialog>
    </article>
  )
}
