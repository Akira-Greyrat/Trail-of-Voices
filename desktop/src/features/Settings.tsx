import { transcriptionLanguages } from '../services/dialogue'
import { SectionTitle } from '../components/SectionTitle'
import { DataSettings, McpSettings } from './LocalSettings'
import { ShortcutButton } from './ReaderShortcuts'
import { ReaderVoiceSettings } from './ReaderSpeech'
import { Guide } from '../components/Guide'
import { useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Logo, Panel, Toggle, Line, type Glyph } from '../components/ui'
import { activeIcon } from '../services/appIcons'
import { api, choose, client, endpoint, invalidate, machine } from '../services/api'
import type { General, Machine, Project } from '../services/types'
import { go, notify, report } from '../stores/workspace'
import {
  Imports,
  Folder,
  Transfer,
  engines,
  assets,
  download,
  separators,
  pick,
  setup,
  downloadSources,
} from './Home'

import { SpaceManager } from './SpaceManager'
const styles = [['default', '默认'], ['azure', '蔚蓝档案'], ['endfield', '终末地']] as const
const sections: [string, Glyph][] = [
  ['界面外观', 'panel'],
  ['分离与转写', 'separate'],
  ['生成与阅读', 'speak'],
  ['计算与模型', 'settings'],
  ['数据管理', 'project'],
  ['MCP 服务', 'copy'],
  ['日志与诊断', 'file'],
  ['常规选项', 'menu'],
  ['空间管理', 'folder'],
]
function Category({ name, english, children }: { name: string; english: string; children: React.ReactNode }) {
  return (
    <section data-category={name} aria-label={name} className="settingsCategory">
      <SectionTitle as="h2" english={english}>{name}</SectionTitle>
      {children}
    </section>
  )
}

const reportQuery = endpoint<{ machine: Record<string, string>; failure?: string }>('system')
let prefWrites = Promise.resolve()
export const flushSettings = () => prefWrites
const policyQuery = endpoint<{ idleMinutes: number; guard: boolean }>('tasks/resources')
function ModelPolicy() {
  const { data, error } = useQuery(policyQuery)
  const [saving, setSaving] = useState(false)
  async function save(idleMinutes: number, guard: boolean) {
    setSaving(true)
    prefWrites = prefWrites
      .then(async () => {
        const updated = await api<{ idleMinutes: number; guard: boolean }>('tasks/policy', {
          idleMinutes,
          guard,
        })
        client.setQueryData(policyQuery.queryKey, updated)
      })
      .catch(report)
    await prefWrites
    setSaving(false)
  }
  return (
    <Panel guide="policy" title="生成模型" tools={<small>改动自动保存</small>}>
      {data ? (
        <>
          <div className="pref">
            空闲释放
            <Choice
              id="idleTime"
              label="空闲释放"
              disabled={saving}
              value={data.idleMinutes}
              options={[2, 5, 10, 20, 30, 60].map((m) => [m, m + ' 分钟'])}
              onChange={(m) => save(m, data.guard)}
            />
          </div>
          <Toggle
            label="显存保护"
            value={data.guard}
            disabled={saving}
            onChange={(v) => save(data.idleMinutes, v)}
          />
          <small>开启后，显存不足时暂停加载，可用显存低于 512 MB 时释放空闲模型。</small>
        </>
      ) : (
        <small>{error ? '读取设置失败' : '正在读取设置…'}</small>
      )}
    </Panel>
  )
}

export function Settings({ v }: { v: Machine }) {
  const [details, show] = useState(''),
    [status, note] = useState('改动自动保存')
  const { data: system, refetch } = useQuery(reportQuery)
  const desk = useRef<HTMLDivElement>(null)
  const [active, activate] = useState(sections[0][0])
  useLayoutEffect(() => {
    const root = desk.current!
    const scroller = root.closest('main')!
    const list = Array.from(root.querySelectorAll<HTMLElement>('[data-category]'))
    function track() {
      const threshold = scroller.getBoundingClientRect().top + 52
      const current = list.filter((el) => el.getBoundingClientRect().top <= threshold).at(-1)
      activate(current?.dataset.category ?? sections[0][0])
    }
    const observer = new ResizeObserver(track)
    observer.observe(root)
    scroller.addEventListener('scroll', track)
    track()
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', track)
    }
  }, [])
  function navigate(name: string) {
    desk.current?.querySelector('[data-category="' + name + '"]')?.scrollIntoView({ block: 'start' })
  }
  const g = v.general
  function change<K extends keyof General>(key: K, value: General[K]) {
    note('正在保存…')
    client.setQueryData(machine.queryKey, { ...v, general: { ...g, [key]: value } })
    prefWrites = prefWrites
      .then(async () => {
        await api('preferences', { key, value })
        note('已保存')
      })
      .catch((e) => {
        report(e)
        note('保存失败')
        invalidate('info')
      })
  }
  function select<K extends keyof General>(
    k: K,
    label: string,
    options: [General[K] & (string | number), string][],
  ) {
    return (
      <div
        className="pref"
        data-guide={
          k === 'accent' ? 'appearance' : k === 'device' || k === 'separator' ? 'processing' : undefined
        }
      >
        {label}
        <Choice
          value={g[k] as General[K] & (string | number)}
          label={label}
          onChange={(value) => change(k, value)}
          options={options}
        />
      </div>
    )
  }
  function path(k: string, label: string) {
    return (
      <Line guide={k} title={label} info={k === 'projects' ? v.root : v.folder}>
        <Folder item={k} />
        <Button
          onClick={async () => {
            if (k === 'resources') return pick('folder')
            const value = await choose('projects')
            if (value) {
              await api('preferences', { key: k, value })
              await invalidate('info', 'projects')
            }
          }}
        >
          更改
        </Button>
      </Line>
    )
  }
  return (
    <>
      <div className="settingsDesk" ref={desk}>
        <div className="settingsRail" role="navigation" aria-label="设置分类">
          <header>
            <SectionTitle english="Settings">设置</SectionTitle>
            <Guide page="settings" />
          </header>
          {sections.map(([name, icon]) => (
            <Button
              key={name}
              icon={icon}
              aria-current={active === name ? 'location' : undefined}
              onClick={() => navigate(name)}
            >
              {name}
            </Button>
          ))}
          <small role="status">{status}</small>
        </div>
        <div className="settingsGrid">
          <Transfer />
          <Category name="界面外观" english="Appearance">
            <Panel title="界面风格">
              <div className="themeSamples skinSamples" data-guide="appearance">
                {styles.map(([key, label]) => (
                  <button key={key} aria-pressed={(g.skin ?? 'default') === key}
                    onClick={() => change('skin', key)}>
                    <span className={'skinPreview ' + key} aria-hidden="true">
                      <i /><i /><i /><i /><i />
                    </span>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              {g.skin === 'azure' ? (
                <>
                  <Toggle label="点击光效" value={g.azureClicks} disabled={g.reduce}
                    onChange={(n) => change('azureClicks', n)} />
                  <Toggle label="开屏动画" value={g.azureOpening} disabled={g.reduce}
                    onChange={(n) => change('azureOpening', n)} />
                  <Toggle label="自定义鼠标指针" value={g.azureCursor}
                    onChange={(n) => change('azureCursor', n)} />
                  <Toggle label="页面过渡与任务完成动效" value={g.azureMotion} disabled={g.reduce}
                    onChange={(n) => change('azureMotion', n)} />
                  {g.reduce && <small>已启用「减少动画」，开屏、点击光效和过渡动效已暂停。</small>}
                </>
              ) : g.skin === 'endfield' ? (
                <>
                  {select('endfieldTone', '终末地配色', [
                    ['signal', '信号黄'],
                    ['gold', '工业金'],
                    ['rhine', '莱茵橙'],
                  ])}
                  <Toggle label="点击光效" value={g.endfieldClicks} disabled={g.reduce}
                    onChange={(n) => change('endfieldClicks', n)} />
                  <Toggle label="开屏动画" value={g.endfieldOpening} disabled={g.reduce}
                    onChange={(n) => change('endfieldOpening', n)} />
                  {g.reduce && <small>已启用「减少动画」，开屏和点击光效已暂停。</small>}
                </>
              ) : select('accent', '主题色', [
                ['jade', '松石绿'],
                ['ocean', '海蓝'],
                ['indigo', '靛紫'],
                ['amber', '琥珀'],
              ])}
            </Panel>
            <Panel title="软件图标" tools={
              <Toggle label="跟随主题" value={(g.appIcon ?? 'auto') === 'auto'}
                onChange={on => change('appIcon', on ? 'auto' : activeIcon(g))} />
            }>
              <div className="themeSamples iconSamples" role="group" aria-label="软件图标">
                {styles.map(([key, label]) => (
                  <button key={key} aria-label={label + '图标'} aria-pressed={activeIcon(g) === key}
                    onClick={() => change('appIcon', key)}>
                    <Logo icon={key} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <small>用于运行窗口、任务栏和系统托盘。点选图标即可固定使用。</small>
            </Panel>
            <Panel title="颜色模式">
              <div className="themeSamples">
                {(
                  [
                    ['system', '跟随系统'],
                    ['light', '浅色'],
                    ['dark', '深色'],
                  ] as const
                ).map(([key, label]) => (
                  <button key={key} aria-pressed={g.theme === key} onClick={() => change('theme', key)}>
                    <span className={'themePreview ' + key} aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </Panel>
            <Panel title="显示与动效">
              {select('zoom', '界面缩放', [
                [90, '90%'],
                [100, '100% · 标准'],
                [110, '110%'],
                [120, '120%'],
              ])}
              {select('font', '界面字体', [
                ['system', '系统默认'],
                ['gothic', '黑体'],
                ['serif', '宋体'],
              ])}
              {select('textSize', '文字大小', [
                [100, '标准'],
                [110, '大'],
                [120, '更大'],
              ])}
              <Toggle label="减少动画" value={g.reduce} onChange={(n) => change('reduce', n)} />
            </Panel>
          </Category>
          <Category name="分离与转写" english="Separation & ASR">
            <Panel title="新项目默认值">
              {select('mode', '默认处理方式', [
                ['roles', '提取并按角色切句'],
                ['track', '仅提取人声'],
              ])}
              {select('device', '计算设备', [
                ['auto', '自动 · 优先 CUDA'],
                ['cuda', 'CUDA'],
                ['cpu', 'CPU'],
              ])}
              {select('separator', '分离模型', separators)}
              {select('shifts', '分离强度', [
                [1, '标准 · 1 次偏移'],
                [2, '2 次偏移'],
                [4, '4 次偏移'],
              ])}
              <Toggle label="默认跳过人声分离" value={g.clean} onChange={(n) => change('clean', n)} />
              {path('projects', '项目默认位置')}
            </Panel>
            <Panel guide="transcribe" title="自动转写">
              <Toggle
                label="默认启用 Whisper 对白转写"
                value={g.asr}
                onChange={(n) => change('asr', n)}
              />
              {select('asrLanguage', '默认转写语言', transcriptionLanguages)}
              {select(
                'batch',
                '转写批量',
                [1, 2, 4, 6, 8].map((n) => [n, String(n)]),
              )}
              {select(
                'speech',
                '最短有效语音',
                [0.2, 0.35, 0.6, 1].map((n) => [n, n + ' 秒']),
              )}
              <label className="pref">
                ASS 样式
                <input
                  defaultValue={g.style}
                  maxLength={80}
                  onBlur={(e) => change('style', e.target.value)}
                />
              </label>
            </Panel>
          </Category>
          <Category name="生成与阅读" english="Speech & Reading">
            <ModelPolicy />
            <Panel
              title="生成与训练资源"
              tools={<Button onClick={() => go('setup', { setupTab: 'speech' })}>配置环境</Button>}
            >
              {select('ttsSource', '下载源', downloadSources)}
            </Panel>
            <Panel title="阅读快捷键" tools={<ShortcutButton />}>
              <small>自定义翻页、切换章节和听读按键，所有书籍共用。</small>
            </Panel>
            <Panel
              title="阅读选词配音"
              tools={<Button onClick={() => go('setup', { setupTab: 'dictionary' })}>管理词典</Button>}
            >
              <ReaderVoiceSettings />
            </Panel>
          </Category>
          <Category name="计算与模型" english="Compute & Models">
            <Panel
              title="运行环境"
              tools={
                <div className="actions">
                  <Button icon="refresh" onClick={() => Promise.all([refetch(), invalidate('info')])}>
                    重新检测
                  </Button>
                  <Button
                    icon="copy"
                    aria-label="复制设备信息"
                    onClick={() =>
                      navigator.clipboard.writeText(JSON.stringify(system?.machine, null, 2))
                    }
                  />
                </div>
              }
            >
              <div id="machine">
                {system
                  ? Object.entries(system.machine).map(([k, t]) => (
                      <div key={k}>
                        <span>{k}</span>
                        <span>{t}</span>
                      </div>
                    ))
                  : '正在读取设备信息…'}
              </div>
            </Panel>
            <Panel title="计算环境与模型">
              <div className="pref">
                计算环境
                <Choice
                  label="计算环境"
                  value={v.engine}
                  options={engines}
                  onChange={(n) => setup('engine', n)}
                />
              </div>
              {[
                ...assets.filter(([k], i) => i > 1 || v.engine === k),
                ...Object.keys(v.bundled).map((k) => [k, k]),
              ].map(([k, label]) => (
                <Line key={k} title={label}>
                  <small>{v.locations[k] ? '已就绪' : '未安装'}</small>
                  {v.locations[k] ? (
                    <Folder item={k} />
                  ) : v.sizes[k] ? (
                    <Button onClick={() => download(v, [k])}>下载</Button>
                  ) : null}
                </Line>
              ))}
              {path('resources', '资源目录')}
              <Imports />
              <div className="actions">
                <Button
                  onClick={async () =>
                    show(
                      Object.entries(await api<Record<string, string>>('maintenance/verify', {}))
                        .map(([k, t]) => k + '　' + t)
                        .join('\n'),
                    )
                  }
                >
                  校验模型
                </Button>
                <Button
                  onClick={async () => {
                    const folder = await choose('out')
                    if (folder)
                      notify((await api<{ path: string }>('maintenance/export', { folder })).path)
                  }}
                >
                  导出权重
                </Button>
              </div>
            </Panel>
          </Category>
          <Category name="数据管理" english="Data">
            <DataSettings flush={flushSettings} />
          </Category>
          <Category name="MCP 服务" english="MCP Server">
            <McpSettings />
          </Category>
          <Category name="日志与诊断" english="Diagnostics">
            <Panel guide="logs" title="任务与故障排查">
              <div className="actions">
                <Button
                  icon="file"
                  onClick={async () =>
                    show((await api<{ text: string }>('maintenance/logs', {})).text || '暂无日志')
                  }
                >
                  查看任务日志
                </Button>
                <Button
                  onClick={async () => {
                    const result = await api<{ path: string }>('maintenance/diagnostics', {})
                    notify(result.path)
                    await api('locations/diagnostics', {})
                  }}
                >
                  导出诊断包
                </Button>
                <Button
                  disabled={!system?.failure}
                  onClick={async () => {
                    const result = await api<Project>('maintenance/retry', { uid: system?.failure })
                    go('extract', { project: result.uid })
                  }}
                >
                  重试失败任务
                </Button>
              </div>
              <Toggle
                label="诊断包附带日志（可能含路径和文本）"
                value={g.logDetail}
                onChange={(value) => change('logDetail', value)}
              />
            </Panel>
          </Category>
          <Category name="常规选项" english="General">
            <Panel title="窗口与通知">
              <Toggle
                label="最小化或关闭时收起到托盘"
                value={g.tray}
                onChange={(v) => change('tray', v)}
              />
              <small>任务会在后台继续。左键点击托盘图标恢复窗口，右键菜单可退出应用。</small>
              <Toggle
                label="任务完成通知"
                value={g.taskNotify}
                onChange={(v) => change('taskNotify', v)}
              />
              <small>任务结束时显示成功和失败数量。两秒内的结果合并为一条通知。</small>
            </Panel>
          </Category>
          <Category name="空间管理" english="Storage">
            <SpaceManager active={active === '空间管理'} />
          </Category>
        </div>
      </div>
      {details && (
        <div className="overlay">
          <section className="box" role="dialog">
            <div className="sectionhead">
              <b>检测与日志</b>
              <Button icon="close" aria-label="关闭" onClick={() => show('')} />
            </div>
            <pre>{details}</pre>
          </section>
        </div>
      )}
    </>
  )
}
