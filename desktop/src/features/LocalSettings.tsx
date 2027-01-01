import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ask } from '../components/Decision'
import { Button, Panel, Toggle } from '../components/ui'
import { api, choose, client, endpoint, invalidate, size } from '../services/api'
import { notify, report } from '../stores/workspace'

type Location = { current: string; pending?: string; path?: string; count?: number; bytes?: number }
const locationQuery = endpoint<Location>('profile-data')
type Service = {
  enabled: boolean
  speech: boolean
  production: boolean
  folder: string
  config: { command: string; args: string[] }
}
const serviceQuery = endpoint<Service>('mcp')

export function DataSettings({ flush }: { flush: () => Promise<void> }) {
  const { data, error } = useQuery(locationQuery)
  const [busy, setBusy] = useState('')
  const [receipt, setReceipt] = useState('')
  async function run(action: 'backup' | 'restore' | 'migrate' | 'open' | 'cancel') {
    if (busy) return
    setBusy('正在准备…')
    try {
      let dest = '',
        source = ''
      if (action === 'restore') {
        if (
          !(await ask(
            '只恢复自己信任的备份。请选择包含备份清单的文件夹，然后选择恢复位置。恢复后请核对本机资源路径。',
            { title: '从备份恢复', accept: '选择备份' },
          ))
        )
          return
        source = await choose('folder')
        if (!source) return
      }
      if (action !== 'cancel' && action !== 'open') {
        dest = await choose('out')
        if (!dest) return
        if (
          action !== 'backup' &&
          !(await ask(
            '将数据复制到「' +
              dest +
              '」下的新文件夹，下次启动后切换。当前目录完整保留。复制完成后请立即退出并重新打开应用，以免后续编辑留在旧目录。',
            { title: '确认数据位置', accept: '开始复制' },
          ))
        )
          return
        setBusy('正在复制并校验文件，请勿关闭应用…')
        await flush()
      }
      const result = await api<Location>('profile-data/' + action, { dest, source })
      client.setQueryData(locationQuery.queryKey, result)
      if (action === 'backup')
        setReceipt(
          '已备份 ' + result.count + ' 个文件 · ' + size(result.bytes || 0) + ' · ' + result.path,
        )
      if (action !== 'open') void invalidate('storage/overview')
    } catch (e) {
      report(e)
    } finally {
      setBusy('')
    }
  }
  return (
    <Panel
      guide="backup"
      title="本地数据"
      tools={
        <Button icon="folder" disabled={!data || !!busy} onClick={() => run('open')}>
          打开目录
        </Button>
      }
    >
      <div className="localSettings">
        <strong>当前数据目录</strong>
        <code>{error ? '读取失败' : data?.current || '正在读取…'}</code>
        <small>
          包括本目录中的项目、音色、书籍、录音版本、训练数据、词典和设置。外部素材、外部项目、独立模型目录、日志和阅读配音缓存需另行管理。
        </small>
        <div className="actions">
          <Button icon="copy" disabled={!data || !!busy} onClick={() => run('backup')}>
            创建备份
          </Button>
          <Button disabled={!data || !!busy || !!data.pending} onClick={() => run('restore')}>
            从备份恢复
          </Button>
          <Button disabled={!data || !!busy || !!data.pending} onClick={() => run('migrate')}>
            迁移数据
          </Button>
        </div>
        <small>备份以独立文件夹保存，可能包含原始录音和个人信息，请妥善保管。</small>
        {data?.pending && (
          <div className="pendingLocation">
            重启后切换至 {data.pending}{' '}
            <Button disabled={!!busy} onClick={() => run('cancel')}>
              取消切换
            </Button>
          </div>
        )}
        <small role="status">{busy || receipt}</small>
      </div>
    </Panel>
  )
}

export function McpSettings() {
  const { data, error } = useQuery(serviceQuery)
  const [saving, setSaving] = useState(false)
  const [format, setFormat] = useState<'json' | 'toml'>('json')
  async function change(enabled: boolean, speech: boolean, production = false, folder = data?.folder) {
    if (
      production &&
      (!data?.production || folder !== data.folder) &&
      !(await ask(
        '客户端可读取交换目录中的素材，管理任务，编辑本机项目、书籍、词典、翻唱混音和歌词，导出音色与成品，查看 GitHub 收藏并编辑标签。请仅授权可信客户端。',
        { title: '允许制作与导入导出', accept: '允许' },
      ))
    )
      return
    if (
      speech &&
      !data?.speech &&
      !(await ask(
        '本机客户端可提交配音任务并使用本机计算资源。开启制作权限后还可批量配音、换声、试唱和自动翻唱。',
        { title: '允许配音调用', accept: '允许' },
      ))
    )
      return
    setSaving(true)
    try {
      client.setQueryData(
        serviceQuery.queryKey,
        await api<Service>('mcp', { enabled, speech, production, folder }),
      )
    } catch (e) {
      report(e)
    } finally {
      setSaving(false)
    }
  }
  const config = !data
    ? ''
    : format === 'json'
      ? JSON.stringify({ mcpServers: { 'trail-of-voices': data.config } }, null, 2)
      : '[mcp_servers.trail-of-voices]\ncommand = ' +
        JSON.stringify(data.config.command) +
        '\nargs = ' +
        JSON.stringify(data.config.args)
  return (
    <Panel
      guide="mcp"
      title="本机连接"
      tools={<small>{error ? '读取失败' : data?.enabled ? '已开启 · stdio' : '未开启'}</small>}
    >
      <Toggle
        label="启用 MCP 服务"
        disabled={!data || saving}
        value={!!data?.enabled}
        onChange={(v) => change(v, false)}
      />
      <div className="localSettings">
        <small>
          允许已配置的本机客户端查询书名与章节数量、音色列表、任务状态和日中词典。应用关闭后停止提供数据。
        </small>
        {data?.enabled && (
          <>
            <Toggle
              label="允许生成配音"
              disabled={saving}
              value={data.speech}
              onChange={(v) => change(true, v, data.production)}
            />
            <Toggle
              label="允许制作与导入导出"
              disabled={saving}
              value={data.production}
              onChange={(v) => change(true, data.speech, v)}
            />
            <small>
              允许生成配音后可使用 Irodori 和多语种模型单句生成。制作权限可分离音轨、管理素材、编辑书籍、校对歌词、调整混音、导出作品和管理 GitHub
              收藏标签。批量与章节配音、换声和翻唱需同时开启「允许生成配音」。
            </small>
            {data.production && (
              <>
                <strong>文件交换目录</strong>
                <code>{data.folder}</code>
                <div className="actions">
                  <Button
                    icon="folder"
                    disabled={saving}
                    onClick={() => api('mcp/open', {}).catch(report)}
                  >
                    打开目录
                  </Button>
                  <Button
                    disabled={saving}
                    onClick={async () => {
                      try {
                        const path = await choose('folder')
                        if (path) await change(true, data.speech, true, path)
                      } catch (e) {
                        report(e)
                      }
                    }}
                  >
                    更改目录
                  </Button>
                </div>
                <small>
                  把外部素材放在此目录下，导出时自动新建子目录。分离片段及整批素材保存在相应项目里。
                </small>
              </>
            )}
            <div className="actions">
              <Button aria-pressed={format === 'json'} onClick={() => setFormat('json')}>
                JSON
              </Button>
              <Button aria-pressed={format === 'toml'} onClick={() => setFormat('toml')}>
                TOML
              </Button>
              <Button
                icon="copy"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(config)
                    notify('配置已复制')
                  } catch (e) {
                    report(e)
                  }
                }}
              >
                复制配置
              </Button>
            </div>
            <pre>{config}</pre>
            <small>
              将配置合并到客户端后重新连接。权限变更后请刷新工具列表，迁移数据后需重新复制配置。
            </small>
          </>
        )}
      </div>
    </Panel>
  )
}
