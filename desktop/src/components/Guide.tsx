import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Icon } from './ui'
import './guide.css'

const steps = {
  qwen: [
    ['qwenBinary', '下载或关联 audio.cpp', '所有多语种模型共用 audio.cpp。按设备选择运行包，点「自动下载安装」即可配齐程序和配套运行库。已有程序可直接导入 audiocpp_server.exe。'],
    ['qwenModel', '选择多语种模型', '查看语言、表演控制和文件大小，可自动下载安装所选模型，也可手动导入单文件 GGUF。可先用 Qwen 0.6B，需要情绪提示时选 IndexTTS 或 CosyVoice3。'],
    ['qwenDevice', '选择计算设备', '按运行程序支持的后端选择 Vulkan 或 NVIDIA CUDA。没有可用显卡时可选 CPU。'],
    ['qwenStart', '用参考录音试读', '点击「去生成」，选择语言和带录音的音色，或导入 3–15 秒单人干声。跨语言时建议留空参考文本，直接输入目标语言原文。当前支持合成，暂不支持训练。'],
  ],
  rvc: [
    [
      'pymss',
      '安装或关联整合包',
      '首次使用可下载 NVIDIA 整合包，包含 Python 和歌曲分离工具。已有整合包可直接关联，下方已就绪的文件无需重复下载。',
    ],
    [
      'vocals',
      '准备歌曲分离模型',
      '整首翻唱需要人声与伴奏分离模型。开启和声分离时，还需要主唱与和声模型。仅转换干声可跳过这一步。',
    ],
    [
      'rvc',
      '确认 RVC 目录',
      '已有环境时，选择解压后的项目根目录。检查换声依赖、HuBERT 和 RMVPE，按需补齐缺少的组件。',
    ],
    [
      'coverStart',
      '开始换声或翻唱',
      '进入翻唱后从音色库选择 RVC 音色。新音色可在音色库关联 .pth 和可选的 .index 文件。转换干声可直接打开离线换声。',
    ],
  ],
  seed: [
    [
      'pymss',
      '准备共享环境',
      '已有兼容的 Python 和歌曲分离工具时可以复用。缺少时可下载包含两者的整合包，无需训练或选择 RVC 角色模型。',
    ],
    ['seed', '配置 Seed-VC', '下载项目或选择包含 inference.py 的目录，检查翻唱 Python 及换声依赖。'],
    [
      'seedModel',
      '准备歌声模型',
      '选择配有 YAML 的 44.1 kHz 权重，或直接下载。继续补齐歌声辅助模型、扩展依赖和 RMVPE。',
    ],
    [
      'coverStart',
      '选择参考录音',
      '在音色库添加清晰的单人录音。进入翻唱，选择 Seed-VC 和参考音色即可试唱。',
    ],
  ],
  books: [
    [
      'runtime',
      '共用 Irodori 配音环境',
      '导入和编辑书籍可直接使用。需要合成日语配音时，复用已有 Irodori 环境，或下载一个 V5 或 V4.1 运行包。',
    ],
    ['required', '补齐合成组件', '检查 PyTorch 和 DACVAE，已有的组件无需再次安装。'],
    ['models', '选择配音模型', '按显存选择一个基础模型。使用角色 LoRA 时，底模版本应与音色匹配。'],
    ['start', '制作第一章', '打开有声书，导入书籍或剧本，为旁白和角色分配音色，试听确认后再批量合成。'],
  ],
  separation: [
    ['hardware', '检查电脑配置', '先看显卡和可用空间。如果刚换过设备，点击右上方的「重新检测」。'],
    ['resources', '选择资源目录', '把分离模型放在空间充足的磁盘上。已有资源时，直接选择原来的目录。'],
    ['engine', '选择计算环境', '有兼容的 NVIDIA 显卡可选 CUDA，其他电脑可选 CPU。只需要安装其中一种。'],
    ['separator', '选择分离模型', '初次使用可选 HTDemucs。先安装一个模型，之后可以按素材需要再换。'],
    [
      'asr',
      '按需安装多语种转写',
      'Whisper 可逐句识别语言。已有原文字幕或只提取人声时可跳过。',
    ],
    [
      'start',
      '开始分离提取',
      '缺少资源时可以从本地导入或确认下载。就绪后点击「分离提取」，选择原片和音轨，建议先试 30 秒。',
    ],
  ],
  speech: [
    [
      'runtime',
      '确认语音引擎',
      '左侧切换 V5 或 V4。在右侧运行包一行点击「导入」，选择对应版本的 ZIP 或已解压目录，也可直接下载。',
    ],
    ['resources', '查看下载位置', '在这里更改模型和计算组件的下载位置。单独关联的本地资源会留在原处。'],
    ['source', '选择下载源', '缺少组件时可以选择官方源或镜像。切换来源不会自动下载。'],
    [
      'required',
      '确认必需组件',
      'PyTorch 和 DACVAE 可分别导入或下载。点击已就绪项目的「•••」可更改位置。',
    ],
    [
      'models',
      '选择一个基础模型',
      '点击模型旁的「导入」，选择模型文件或包含分词器的目录。只需配置一个模型，训练角色需要 Small 标准版。',
    ],
    ['verify', '验证运行环境', '配置完成后，可以点击这里检查本地文件和 CUDA。验证需要一点时间。'],
    [
      'training',
      '需要训练角色时',
      '打开「查看训练环境」，在训练页单独选择版本，再验证或试训练。只生成语音可以跳过。',
    ],
    ['start', '开始生成语音', '这里会显示缺少的组件。就绪后点击「去生成」，输入台词并选择音色。'],
  ],
  settings: [
    ['appearance', '调整外观', '选择默认或蔚蓝档案风格，再选择浅色、深色或跟随系统。更改会自动保存。'],
    ['processing', '设置分离偏好', '这里选择新项目使用的计算设备和分离模型。已创建的项目保留原有设置。'],
    ['projects', '查看项目位置', '点击文件夹查看项目目录，或用「更改」指定保存位置。'],
    [
      'resources',
      '管理模型资源',
      '这里是分离模型的资源目录。生成和训练资源可在环境配置「生成与训练」中配置。',
    ],
    ['transcribe', '设置自动转写', '默认逐句检测，也可指定原文语言。审听时可单句重转写，或把单人片段存入音色库用于多语种生成。'],
    ['policy', '管理显存', '调整模型空闲多久后释放。启用显存保护可以在显存紧张时暂停加载。'],
    [
      'backup',
      '保存数据副本',
      '备份会保留项目、音色、录音和设置。迁移或恢复后重启应用，原目录不会被覆盖。',
    ],
    [
      'mcp',
      '连接本机客户端',
      '按需启用本机工具，复制配置到可信客户端。自动制作有声书时，请同时允许生成配音、制作与导入导出。',
    ],
    ['logs', '排查任务问题', '任务失败时可以查看日志。需要导出诊断包时，先确认是否包含原始日志。'],
    [
      'storage',
      '查看存储占用',
      '进入「空间管理」自动统计用量，展开分类可查看路径并打开目录。点击「重新扫描」刷新统计。',
    ],
  ],
} as const
type Page = keyof typeof steps
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(min, n), max)

export function Guide({
  page,
  disabled,
  auto,
  replay,
}: {
  page: Page
  disabled?: boolean
  auto?: boolean
  replay?: boolean
}) {
  const [index, setIndex] = useState(auto ? 0 : -1)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const list = steps[page]
  const [id, title, text] = list[index] || []
  const layer = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const close = () => {
    setIndex(-1)
    const button =
      trigger.current ?? document.querySelector<HTMLButtonElement>('[data-tour-trigger="' + page + '"]')
    button?.focus({ preventScroll: true })
  }
  const next = () => (index === list.length - 1 ? close() : setIndex(index + 1))

  useLayoutEffect(() => {
    if (!id) return
    const main = document.getElementById('main')!
    const overlay = layer.current!,
      tip = card.current!
    const targets = () => Array.from(main.querySelectorAll<HTMLElement>('[data-guide="' + id + '"]'))
    const place = (): void => {
      const nodes = targets()
      if (!nodes.length) {
        close()
        return
      }
      const boxes = nodes.map((el) => el.getBoundingClientRect())
      const bounds = main.getBoundingClientRect()
      let top = Math.min(...boxes.map((r) => r.top)) - 7
      let bottom = Math.max(...boxes.map((r) => r.bottom)) + 7
      const left = Math.min(...boxes.map((r) => r.left)) - 8
      const right = Math.max(...boxes.map((r) => r.right)) + 8
      const height = bottom - top
      const w = tip.offsetWidth,
        h = tip.offsetHeight,
        gap = 16
      // On wide targets reserve vertical room for the tip before scrolling the workspace.
      const vertical = right + gap + w > innerWidth - 12 && left - gap - w < 12
      const reserve = h + gap + 12
      const minTop = bounds.top + 8
      const maxTop = bounds.bottom - height - 8
      let desired = clamp(top, minTop, maxTop)
      if (vertical && desired < reserve && innerHeight - height - desired < reserve) {
        const above = clamp(reserve, minTop, maxTop)
        const below = clamp(innerHeight - height - reserve, minTop, maxTop)
        desired =
          above >= reserve &&
          (desired - below >= above - desired || below + height + reserve > innerHeight)
            ? above
            : below
      }
      if (Math.abs(desired - top) > 1) {
        const old = main.scrollTop
        main.scrollTop += top - desired
        top -= main.scrollTop - old
        bottom = top + height
      }
      const middleX = (left + right) / 2,
        middleY = top + height / 2
      const x = clamp(middleX - w / 2, 12, innerWidth - w - 12)
      const y = clamp(middleY - h / 2, 12, innerHeight - h - 12)
      let tx = x,
        ty = y,
        side
      if (right + gap + w <= innerWidth - 12) {
        tx = right + gap
        side = 'left'
      } else if (left - gap - w >= 12) {
        tx = left - gap - w
        side = 'right'
      } else if (innerHeight - bottom >= top) {
        ty = bottom + gap
        side = 'top'
      } else {
        ty = top - gap - h
        side = 'bottom'
      }
      tip.dataset.side = side
      tip.style.left = tx + 'px'
      tip.style.top = clamp(ty, 10, innerHeight - h - 10) + 'px'
      tip.style.setProperty(
        '--pointer',
        (tx === x ? clamp(middleX - x, 22, w - 22) : clamp(middleY - y, 22, h - 22)) + 'px',
      )
      for (const [key, value] of Object.entries({ left, top, right, bottom })) {
        overlay.style.setProperty('--' + key, value + 'px')
      }
    }
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        document.querySelector('dialog[open], .rxMenu, [role="listbox"]')
      )
        return
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        return
      }
      if (e.key === 'Tab') {
        const buttons = targets()
          .concat(tip)
          .flatMap((el) => [
            el,
            ...Array.from(el.querySelectorAll<HTMLElement>('button,input,select,textarea,[tabindex]')),
          ])
          .filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length)
        const cur = buttons.indexOf(document.activeElement as HTMLElement)
        e.preventDefault()
        buttons[(cur + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus({
          preventScroll: true,
        })
      } else if (tip.contains(document.activeElement)) {
        if (e.key === 'ArrowRight') next()
        if (e.key === 'ArrowLeft' && index > 0) setIndex(index - 1)
      }
    }
    place()
    tip.querySelector<HTMLButtonElement>('.primary')?.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    for (const el of [main, tip, ...main.querySelectorAll<HTMLElement>('.box'), ...targets()])
      observer.observe(el)
    window.addEventListener('resize', place)
    main.addEventListener('scroll', place)
    document.addEventListener('keydown', key)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      main.removeEventListener('scroll', place)
      document.removeEventListener('keydown', key)
    }
  }, [id, index])
  return (
    <>
      <Button
        className="plain"
        icon="guide"
        disabled={disabled}
        aria-expanded={index >= 0}
        data-tour-trigger={page}
        onClick={() => {
          trigger.current = document.activeElement as HTMLButtonElement
          setIndex(0)
        }}
      >
        {replay ? '再次引导' : '使用引导'}
      </Button>
      {id &&
        createPortal(
          <div className="tour" ref={layer} data-step={id}>
            <div className="tourMask" aria-hidden="true" onClick={close} />
            <div className="tourFrame" aria-hidden="true" />
            <div
              className="tourTip"
              ref={card}
              role="dialog"
              aria-labelledby="tourTitle"
              aria-describedby="tourBody"
            >
              <div className="tourHead">
                <span>
                  <Icon name="guide" />
                  使用引导　{index + 1} / {list.length}
                </span>
                <Button
                  className="plain"
                  aria-label="退出引导"
                  title="退出引导 (Esc)"
                  icon="close"
                  onClick={close}
                />
              </div>
              <div aria-live="polite" aria-atomic="true">
                <h2 id="tourTitle">{title}</h2>
                <p id="tourBody">{text}</p>
              </div>
              <div className="tourActions">
                <Button className="plain" onClick={close}>
                  跳过
                </Button>
                {index > 0 && <Button onClick={() => setIndex(index - 1)}>上一步</Button>}
                <Button className="primary" onClick={next}>
                  {index === list.length - 1 ? '完成' : '下一步'}
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
