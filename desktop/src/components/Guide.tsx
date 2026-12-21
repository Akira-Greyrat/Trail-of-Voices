import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Icon } from './ui'
import './guide.css'

const steps = {
  separation: [
    ['hardware', '检查电脑配置', '先看显卡和可用空间。如果刚换过设备，点击右上方的「重新检测」。'],
    ['resources', '选择资源目录', '把分离模型放在空间充足的磁盘上。已有资源时，直接选择原来的目录。'],
    ['engine', '选择计算环境', '有兼容的 NVIDIA 显卡可选 CUDA，其他电脑可选 CPU。只需要安装其中一种。'],
    ['separator', '选择分离模型', '初次使用可选 HTDemucs。先安装一个模型，之后可以按素材需要再换。'],
    [
      'asr',
      '按需安装日语转写',
      '需要自动转写日语台词时再安装 Whisper。已有日文字幕或只提取人声，可以跳过。',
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
      '选择 Irodori 运行目录',
      '用「浏览目录」关联已有的 Irodori Desktop。切换 V4、V5 可以查看对应配置，不会更改训练版本。',
    ],
    [
      'resources',
      '检查生成资源目录',
      '这里存放新下载的组件。程序也会查找 Irodori 自带的资源，已就绪的文件无需重复下载。',
    ],
    ['source', '选择下载源', '缺少组件时可以选择官方源或镜像。切换来源不会自动下载。'],
    ['required', '确认必需组件', 'PyTorch 负责运行模型，DACVAE 把输出转换为声音。两项都要就绪。'],
    [
      'models',
      '选择一个基础模型',
      '根据显存建议选一个模型即可。低显存版用于生成，训练角色需要对应的 Small 标准版。',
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
    ['appearance', '调整外观', '选择浅色、深色或跟随系统，再挑选主题色。更改会自动保存。'],
    ['processing', '设置分离偏好', '这里选择新项目使用的计算设备和分离模型。已创建的项目保留原有设置。'],
    ['projects', '查看项目位置', '点击文件夹查看项目目录，或用「更改」指定保存位置。'],
    [
      'resources',
      '管理模型资源',
      '这里是分离模型的资源目录。生成和训练资源可在首页「生成与训练」中配置。',
    ],
    ['transcribe', '设置自动转写', '按需开启日语转写。已有字幕时，可以直接使用字幕中的台词。'],
    ['policy', '管理显存', '调整模型空闲多久后释放。启用显存保护可以在显存紧张时暂停加载。'],
    ['backup', '保存数据副本', '备份会保留项目、音色、录音和设置。迁移或恢复后重启应用，原目录不会被覆盖。'],
    ['mcp', '连接本机客户端', '按需启用本机工具，复制配置到可信客户端。自动制作有声书时，请同时允许生成配音、制作与导入导出。'],
    ['logs', '排查任务问题', '任务失败时可以查看日志。需要导出诊断包时，先确认是否包含原始日志。'],
    ['storage', '查看存储占用', '进入「空间管理」自动统计用量，展开分类可查看路径并打开目录。点击「重新扫描」刷新统计。'],
  ],
} as const
type Page = keyof typeof steps
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(min, n), max)

export function Guide({ page, disabled }: { page: Page; disabled?: boolean }) {
  const [index, setIndex] = useState(-1)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const list = steps[page]
  const [id, title, text] = list[index] || []
  const layer = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const close = () => {
    setIndex(-1)
    trigger.current?.focus()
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
        onClick={() => {
          trigger.current = document.activeElement as HTMLButtonElement
          setIndex(0)
        }}
      >
        使用引导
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
