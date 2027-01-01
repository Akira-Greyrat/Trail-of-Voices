import { useMutation, useQuery } from '@tanstack/react-query'
import { Button, Choice, ErrorView, Line, Panel, Toggle } from '../components/ui'
import { api, choose, client, endpoint, invalidate, size, rvcInfo } from '../services/api'
import { go, report } from '../stores/workspace'
import './coverHome.css'
import { transfer } from './Queue'
import { songInfo } from './SongSeparation'

const stages = [
  ['lyrics', '歌词对齐', '建立逐句时间轴'],
  ['harmony', '分离主唱与和声', '先分离伴奏，再拆分人声'],
  ['compare', '音色 A/B 对比', '自动匹配同一片段的响度，切换原唱或其他换声版本'],
  ['pitch', '音高校正', 'NVIDIA 整合包换声时轻度修正长音和短促跳点'],
  ['timing', '时间校准', '对比整轨人声音量变化，估算主唱偏移'],
  ['mix', '智能混音', '根据演唱段平衡主唱、伴奏与和声，默认将成品响度调整至 −14 LUFS'],
  ['master', '母带检查', '导出后测量综合响度、响度范围和真峰值'],
] as const
type Step = (typeof stages)[number][0]
type Cover = {
  config: {
    mode: 'quality' | 'quick' | 'custom'
    engine: 'seed' | 'rvc'
    alignment: 'timeline' | 'whisper'
    voice: string
  }
  voices: Record<string, string>
  seedMissing: string[]
  missing: number
  steps: Record<Step, boolean>
  checks: {
    key: string
    group: string
    title: string
    ok: boolean
    detail: string
    location: string
    download?: { label: string; bytes: number } | null
    selected: string
    picker: string
    optional: boolean
  }[]
}
export const coverInfo = endpoint<Cover>('cover/info')

export function CoverHome({
  full,
  setFull,
  rvcEnabled,
}: {
  full: boolean
  setFull: (value: boolean) => void
  rvcEnabled: boolean
}) {
  const rvc = useQuery({ ...rvcInfo, staleTime: 0 })
  const songs = useQuery({ ...songInfo, staleTime: 0 })
  const query = useQuery({ ...coverInfo, staleTime: 0 })
  const task = useQuery(transfer)
  const download = useMutation({
    mutationFn: (key: string) => api('cover/download', { key }),
    onSuccess: () => invalidate('transfer', 'cover/info', 'rvc/info', 'songs/info'),
    onError: report,
  })
  const save = useMutation({
    mutationFn: (change: { key: string; value: string | boolean }) => api<Cover>('cover/setup', change),
    onSuccess: (data) => {
      client.setQueryData(coverInfo.queryKey, data)
      void rvc.refetch()
      void songs.refetch()
    },
    onError: report,
  })
  const { data } = query
  if (query.error) return <ErrorView error={query.error} />
  if (!data) return <p>正在检查翻唱环境…</p>
  const { config, checks, steps, voices, missing } = data
  const engine = config.engine === 'seed' ? 'Seed-VC' : 'RVC'
  const custom = config.mode === 'custom'
  const running = task.data?.state === 'running'
  const busy =
    save.isPending || query.isFetching || download.isPending || (running && task.data?.scope === 'cover')
  const change = (key: string) => (value: string | boolean) => save.mutate({ key, value })
  const voiceOptions: [string, string][] = [['', '制作时选择'], ...Object.entries(voices)]
  if (config.voice && !voices[config.voice]) voiceOptions.push([config.voice, '参考音频已失效'])

  return (
    <div className="coverHome">
      <section className="box banner" data-guide="coverStart">
        <Line
          title={engine + (missing ? ' · ' + missing + ' 项待配置' : ' · 文件检查通过')}
          ok={!missing}
          info={
            checks.some((c) => c.key === 'pymss' && !c.ok)
              ? '首次下载 NVIDIA 整合包请预留约 30 GB，已包含 Python 和歌曲分离工具。'
              : '设置自动保存。这里只检查本地文件和依赖，尚未运行模型。'
          }
        >
          <Button className="plain" onClick={() => setFull(!full)}>
            {full ? '仅看安装项' : '全部翻唱设置'}
          </Button>
          {!full &&
            (config.engine === 'seed' ? (
              <Button onClick={() => go('library')}>打开音色库</Button>
            ) : (
              <Button onClick={() => go('library', { rvc: true })}>打开离线换声</Button>
            ))}
          {!full && (
            <Button className="primary" onClick={() => go('cover')}>
              去翻唱
            </Button>
          )}
          <Button
            icon="refresh"
            disabled={busy}
            onClick={() => Promise.all([query.refetch(), rvc.refetch(), songs.refetch()])}
          >
            重新检测
          </Button>
        </Line>
      </section>
      {full && (
        <section className="box" style={{ marginTop: 12 }}>
          <Line
            title="歌曲分离"
            ok={songs.data && !songs.data.missing.length}
            info={
              !songs.data
                ? songs.error
                  ? '检测失败'
                  : '正在检测'
                : songs.data.missing.length
                  ? '待配置 · ' + songs.data.missing.join('、')
                  : [
                      '人声与伴奏',
                      songs.data.models.includes('harmony') && '主唱与和声',
                      songs.data.models.includes('dry') && '去混响',
                    ]
                      .filter(Boolean)
                      .join(' · ')
            }
          >
            <Button
              icon="separate"
              onClick={() => go('extract', { extractMode: 'song', songId: '', mixTake: '' })}
            >
              打开歌曲分离
            </Button>
          </Line>
          {rvcEnabled && (
            <Line
              title="RVC 离线换声"
              ok={rvc.data && !rvc.data.missing.length}
              info={
                !rvc.data
                  ? rvc.error
                    ? '检测失败'
                    : '正在检测'
                  : rvc.data.missing.length
                    ? '待配置 · ' + rvc.data.missing.join('、')
                    : '环境文件齐全 · 音色库中有 ' +
                      rvc.data.voices.filter((v) => v.exists).length +
                      ' 个可用的 RVC 音色'
              }
            >
              <Button icon="sound" onClick={() => go('library', { rvc: true })}>
                打开离线换声
              </Button>
            </Line>
          )}
          <Line
            title="Seed-VC 参考音频换声"
            ok={!data.seedMissing.length && !!Object.keys(voices).length}
            info={
              data.seedMissing.length
                ? '待配置 · ' + data.seedMissing.join('、')
                : Object.keys(voices).length
                  ? '可用参考音色 ' + Object.keys(voices).length + ' 个 · 可在自动翻唱中试唱或制作整首'
                  : '请先在音色库中添加参考录音'
            }
          >
            {config.engine !== 'seed' && (
              <Button disabled={busy} onClick={() => change('engine')('seed')}>
                设为默认引擎
              </Button>
            )}
          </Line>
          <Line
            title="翻唱混音"
            ok={checks.find((c) => c.key === 'media')?.ok}
            info="选用已分离的伴奏与换声主唱，调节音量、试听并导出。"
          >
            <Button icon="mic" onClick={() => go('cover', { coverView: 'mix' })}>
              打开混音台
            </Button>
          </Line>
        </section>
      )}
      <div className={full ? 'coverColumns' : 'coverInstall'}>
        {full && (
          <Panel title="翻唱工作流">
            <div className="coverModes">
              {(['quality', 'quick', 'custom'] as const).map((key, i) => (
                <Button
                  key={key}
                  aria-pressed={config.mode === key}
                  disabled={busy}
                  onClick={() => change('mode')(key)}
                >
                  {['高质量', '快速', '自定义'][i]}
                </Button>
              ))}
            </div>
            {stages.map(([key, title, hint]) => (
              <div key={key} className="coverStage">
                <div className="coverStageHead">
                  {custom ? (
                    <Toggle label={title} value={steps[key]} disabled={busy} onChange={change(key)} />
                  ) : (
                    <>
                      <b>{title}</b>
                      <small className={steps[key] ? 'activeStep' : ''}>
                        {steps[key]
                          ? '开启'
                          : key === 'mix'
                            ? '基础混音'
                            : key === 'harmony'
                              ? '仅分离伴奏'
                              : '跳过'}
                      </small>
                    </>
                  )}
                </div>
                {steps[key] && (
                  <small>
                    {hint}
                    {key === 'mix' && steps.harmony && '，独立处理和声空间'}
                  </small>
                )}
                {key === 'lyrics' && steps.lyrics && (
                  <Choice
                    label="歌词对齐方式"
                    value={config.alignment}
                    disabled={busy}
                    options={[
                      ['timeline', '使用已有歌词时间轴'],
                      ['whisper', 'Whisper 辅助对齐'],
                    ]}
                    onChange={change('alignment')}
                  />
                )}
                {key === 'harmony' && (
                  <div className="coverEngine">
                    <b>歌声转换</b>
                    <Choice
                      label="歌声转换引擎"
                      value={config.engine}
                      disabled={busy || !rvcEnabled}
                      options={[
                        ['seed', 'Seed-VC · 参考音频'],
                        ['rvc', 'RVC · 角色模型'],
                      ]}
                      onChange={change('engine')}
                    />
                    {config.engine === 'seed' ? (
                      <>
                        <small>
                          自动翻唱使用音色库的主参考录音，最多取前 12
                          秒。建议使用清晰、无伴奏的单人录音。
                        </small>
                        <Choice
                          label="默认参考音色"
                          value={config.voice}
                          disabled={busy}
                          options={voiceOptions}
                          onChange={change('voice')}
                        />
                        {!Object.keys(voices).length && (
                          <Button onClick={() => go('library')}>打开音色库</Button>
                        )}
                      </>
                    ) : (
                      <small>在翻唱时选择音色库中的 RVC 音色。角色模型和配套索引在音色库中管理。</small>
                    )}
                  </div>
                )}
              </div>
            ))}
          </Panel>
        )}
        <Panel title={full ? '本地环境与模型' : engine + ' 安装清单'}>
          {[...new Set(checks.map((c) => c.group))].map((group) => (
            <div key={group}>
              <p className="category">{group}</p>
              {checks
                .filter((c) => c.group === group)
                .map((c) => (
                  <Line
                    key={c.key}
                    guide={c.key}
                    title={c.title}
                    ok={c.optional && !c.selected ? undefined : c.ok}
                    info={
                      <span title={c.selected || c.detail}>
                        {c.detail}
                        {c.download && (
                          <small className="coverDownload">
                            {c.download.label} · {size(c.download.bytes)}
                          </small>
                        )}
                      </span>
                    }
                  >
                    {['pymss', 'seed', 'rvc'].includes(c.key) && (
                      <Button
                        className="plain"
                        title={'在 GitHub 查看 ' + c.group + ' 安装说明'}
                        onClick={() => api('about/' + c.key, {})}
                      >
                        项目主页
                      </Button>
                    )}
                    {c.download && (
                      <Button
                        icon="download"
                        disabled={busy || running}
                        aria-label={'下载' + c.title}
                        title={'下载并关联' + c.download.label + ' · ' + size(c.download.bytes)}
                        onClick={() => download.mutate(c.key)}
                      >
                        下载
                      </Button>
                    )}
                    {c.location && (
                      <Button
                        icon="folder"
                        className="reveal"
                        aria-label={'打开所在文件夹 ' + c.title}
                        title={'打开所在文件夹 · ' + c.location}
                        onClick={() => api('cover/open', { key: c.key }).catch(report)}
                      />
                    )}
                    {c.picker && (
                      <Button
                        icon={c.picker === 'folder' ? 'folder' : 'file'}
                        title={'选择' + c.title}
                        aria-label={'选择' + c.title}
                        disabled={busy}
                        onClick={async () => {
                          const path = await choose(c.picker)
                          if (path) change(c.key)(path)
                        }}
                      >
                        {c.selected ? '更换' : '选择'}
                      </Button>
                    )}
                    {c.selected && (
                      <Button
                        icon="close"
                        disabled={busy}
                        aria-label={'取消关联' + c.title}
                        title="取消关联，保留本地文件"
                        onClick={() => change(c.key)('')}
                      />
                    )}
                  </Line>
                ))}
            </div>
          ))}
        </Panel>
      </div>
    </div>
  )
}
