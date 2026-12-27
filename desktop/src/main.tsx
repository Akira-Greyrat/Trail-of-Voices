import { ask, Decision } from './components/Decision'
import {
  Component,
  StrictMode,
  useState,
  useLayoutEffect,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { api, client, machine, speech, queue, projects } from './services/api'
import type { Page, Machine } from './services/types'
import { workspace, clean, go, collapse, togglePanel, report } from './stores/workspace'
import { useBackground } from './services/background'
import { subscribe, closeEvents } from './services/events'
import { available } from './services/models'
import { current, editor, flush } from './stores/profiles'
import { Button, Icon, Logo, ErrorView, type Glyph } from './components/ui'
import { Queue, Downloads } from './features/Queue'
import { Home } from './features/Home'
import { About } from './features/About'
import { GitHub } from './features/GitHub'
import { Settings, flushSettings } from './features/Settings'
import { Library } from './features/Library'
import { Reader } from './features/Reader'
import { Books, BookTree } from './features/Books'
import { TrainingTree } from './features/TrainingProjects'
import { Training, trainingInfo } from './features/Training'
import { Generation, GenerationPanel } from './features/Generation'
import { Separation, ProjectTree } from './features/Separation'
import '../../web/studio.css'
import '../../web/workspace.css'
import '../../web/settings.css'
import '../../web/controls.css'
import '../../web/voices.css'
import './theme.css'
import './books.css'
import './workbench.css'
import './library.css'
import './features/settingsDesk.css'
import { WorkspaceMenu } from './components/ContextMenu'

type DesktopWindow = Record<
  'destroy' | 'minimize' | 'startDragging' | 'close' | 'toggleMaximize',
  () => Promise<void>
> & { setZoom: (factor: number) => Promise<void> }
const win = (
  window as Window & { __TAURI__?: { webviewWindow: { getCurrentWebviewWindow(): DesktopWindow } } }
).__TAURI__?.webviewWindow.getCurrentWebviewWindow()
const nav: [Page, string, Glyph][] = [
  ['home', '首页', 'home'],
  ['extract', '分离提取', 'separate'],
  ['generate', '生成', 'speak'],
  ['training', '训练', 'training'],
  ['library', '音色库', 'library'],
  ['books', '有声书', 'book'],
  ['reader', '阅读', 'guide'],
  ['github', 'GitHub', 'branch'],
  ['about', '关于', 'about'],
  ['sys', '设置', 'settings'],
]
async function quit() {
  if (!(await clean())) return
  if (
    (client.getQueryData(queue.queryKey)?.state === 'running' ||
      client.getQueryData(projects.queryKey)?.some((j) => j.status.state === 'running')) &&
    !(await ask(
      '关闭将中断当前任务并保留队列。下次启动可继续，有断点的项目会从已保存的阶段继续。确定退出？',
    ))
  )
    return
  await Promise.all([flush(), flushSettings()])
  await closeEvents()
  await win?.destroy()
}
function TitleBar() {
  const { compact, page, panels } = workspace()
  return (
    <div id="titlebar">
      <Button
        icon="menu"
        id="hamburger"
        aria-label={compact ? '展开侧栏' : '收起侧栏'}
        onClick={collapse}
      />
      <div
        id="drag"
        onMouseDown={(e) => {
          if (e.button === 0) void (e.detail === 2 ? win?.toggleMaximize() : win?.startDragging())
        }}
      >
        <Logo />
        <span>声の軌跡</span>
        <em>0.7.1</em>
      </div>
      <Downloads />
      <Queue />
      {page !== 'library' && page !== 'reader' && page !== 'github' && page !== 'about' && (
        <Button
          id="toggleTree"
          title="切换右侧栏"
          aria-label="切换右侧栏"
          aria-expanded={panels[page]}
          onClick={togglePanel}
          icon="panel"
        />
      )}
      {win && (
        <>
          <Button id="min" aria-label="最小化" icon="min" onClick={win.minimize.bind(win)} />
          <Button id="max" aria-label="最大化" icon="max" onClick={win.toggleMaximize.bind(win)} />
          <Button
            id="quit"
            aria-label="关闭"
            icon="close"
            onClick={() => (client.getQueryData(machine.queryKey)?.general.tray ? win.close() : quit())}
          />
        </>
      )}
    </div>
  )
}
function StatusBar({ system }: { system: Machine }) {
  const { page, setupTab, setupVersion } = workspace()
  const selectedModel = editor((s) => current(s)?.model)
  const tts =
    page === 'books' ||
    page === 'generate' ||
    page === 'library' ||
    (page === 'home' && setupTab === 'speech')
  const { data: v } = useQuery({ ...speech, enabled: tts })
  const task = useQuery({ ...queue, enabled: false }).data
  const check = useQuery({ ...trainingInfo, enabled: page === 'training' }).data
  const viewed = page === 'home' && setupVersion ? v?.environments?.[setupVersion] : undefined
  const ready =
    page === 'github' || (page === 'home' && setupTab === 'dictionary')
      ? true
      : page === 'training'
        ? check?.ready && check.report?.passed
        : tts
          ? page === 'generate' && selectedModel && v
            ? available(v, selectedModel)
            : (viewed?.ready ?? v?.ready)
          : system.media && system.paths[system.engine] && system.paths[system.general.separator]
  return (
    <div id="statusbar" className={ready ? '' : 'pending'}>
      <div>
        <i />
        {task?.state === 'running'
          ? task.label + '中'
          : task?.held
            ? '队列已暂停'
            : page === 'training' && check?.ready && !ready
              ? '待验证'
              : ready
                ? '就绪'
                : '待配置'}
      </div>
      <span>
        {page === 'training'
          ? 'LoRA · ' + (check?.version || '…')
          : tts
            ? page === 'generate'
              ? selectedModel || v?.model
              : viewed?.model || v?.model
            : system.engine === 'cu128'
              ? 'CUDA 12.8'
              : 'CPU'}
        　·　
        {system.gpu?.replace('可用显存', '检测时可用显存') || '未检测到 NVIDIA 显卡'}
      </span>
    </div>
  )
}
function ResizePanel({ width, resize }: { width: number; resize: (value: number) => void }) {
  function apply(value: number, save: boolean) {
    const next = Math.min(520, Math.max(280, Math.round(value)))
    resize(next)
    if (save) void api('setup', { action: 'sidebarWidth', value: next }).catch(report)
  }
  return (
    <div
      className="panelGrip"
      role="separator"
      aria-label="调整参数栏宽度"
      aria-orientation="vertical"
      tabIndex={0}
      aria-valuemin={280}
      aria-valuemax={520}
      aria-valuenow={width}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        document.getElementById('surface')?.classList.add('resizing')
      }}
      onLostPointerCapture={() => document.getElementById('surface')?.classList.remove('resizing')}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) apply(window.innerWidth - e.clientX, false)
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) apply(window.innerWidth - e.clientX, true)
      }}
      onDoubleClick={() => apply(340, true)}
      onKeyDown={(e) => {
        if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
          e.preventDefault()
          apply(width + (e.key === 'ArrowLeft' ? 10 : -10), true)
        }
      }}
    />
  )
}
function App() {
  useLayoutEffect(subscribe, [])
  const { data: v, error } = useQuery(machine)
  const { page, panels, compact, toast } = workspace()
  const [preferred, resize] = useState<number>()
  const width = preferred ?? v?.sidebarWidth ?? 340
  const g = v?.general
  useBackground(g)
  useLayoutEffect(() => {
    const exit = () => void quit()
    window.addEventListener('studio-exit', exit)
    return () => window.removeEventListener('studio-exit', exit)
  }, [])
  useLayoutEffect(() => {
    if (!v) return
    document.body.classList.toggle('compact', compact)
    const root = document.documentElement,
      media = matchMedia('(prefers-color-scheme: dark)')
    const theme = () =>
      root.classList.toggle('night', g?.theme === 'dark' || (g?.theme === 'system' && media.matches))
    root.dataset.accent = g?.accent || 'ocean'
    root.classList.toggle('reduced', !!g?.reduce)
    theme()
    media.addEventListener('change', theme)
    return () => media.removeEventListener('change', theme)
  }, [g, compact, v])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.font = g?.font || 'system'
    root.style.setProperty('--text-factor', String((g?.textSize || 100) / 100))
    const zoom = (g?.zoom || 100) / 100
    if (win) void win.setZoom(zoom).catch(report)
    else root.style.zoom = String(zoom)
  }, [g?.font, g?.textSize, g?.zoom])
  const visible = panels[page]
  return (
    <>
      <Decision />
      <WorkspaceMenu />
      <TitleBar />
      <aside id="rail">
        {nav.map(([id, label, icon]) => (
          <button
            key={id}
            id={id}
            aria-label={label}
            title={label}
            className={page === id ? 'chosen' : ''}
            onClick={() => {
              if (page !== id) go(id)
            }}
          >
            <Icon name={icon} />
            <span>{label}</span>
          </button>
        ))}
      </aside>
      <div
        id="surface"
        style={{ '--preferred': width + 'px' } as CSSProperties}
        className={visible ? 'split' : ''}
      >
        <main key={page} id="main" className={page === 'sys' ? 'settings' : page}>
          {error ? (
            <ErrorView error={error} />
          ) : !v ? (
            <p>正在检查本地环境…</p>
          ) : page === 'home' ? (
            <Home v={v} />
          ) : page === 'about' ? (
            <About />
          ) : page === 'sys' ? (
            <Settings v={v} />
          ) : page === 'extract' ? (
            <Separation system={v} />
          ) : page === 'books' ? (
            <Books />
          ) : page === 'reader' ? (
            <Reader />
          ) : page === 'github' ? (
            <GitHub />
          ) : page === 'training' ? (
            <Training system={v} />
          ) : page === 'library' ? (
            <Library />
          ) : (
            <Generation />
          )}
        </main>
        <div id="tree" inert={!visible} aria-hidden={!visible}>
          {(page === 'generate' || page === 'books') && visible && (
            <ResizePanel width={width} resize={resize} />
          )}
          {page === 'books' ? (
            <BookTree />
          ) : page === 'generate' ? (
            <GenerationPanel />
          ) : page === 'training' ? (
            <TrainingTree />
          ) : (
            <ProjectTree />
          )}
        </div>
        {v && <StatusBar system={v} />}
      </div>
      {toast && (
        <div id="toast" role="status">
          {toast}
        </div>
      )}
    </>
  )
}
class Boundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    return this.state.error ? <ErrorView error={this.state.error} /> : this.props.children
  }
}
window.addEventListener('unhandledrejection', (e) => report(e.reason))
window.addEventListener('pagehide', () => void flush())
async function start() {
  try {
    const v = await client.fetchQuery(machine)
    workspace.setState((s) => ({ compact: v.collapsed, panels: { ...s.panels, ...v.panels } }))
  } catch (e) {
    report(e)
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Boundary>
        <QueryClientProvider client={client}>
          <App />
        </QueryClientProvider>
      </Boundary>
    </StrictMode>,
  )
}
void start()
