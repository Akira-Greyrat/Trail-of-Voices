import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Numeric, Toggle } from '../components/ui'
import { ContextMenu, type Point } from '../components/ContextMenu'
import { api, choose } from '../services/api'
import type { Probe, RvcModel } from '../services/types'
import type { TrackSettings } from '../stores/workspace'
import { defaults, conversionIssue, RvcControls } from './RvcControls'
import { MixLoudness } from './MixLoudness'

const modes = { quality: '高质量', quick: '快速', custom: '自定义' }
type Base = Required<
  Omit<TrackSettings, 'model' | 'reference' | 'guidance' | 'diffusion' | 'indexRate' | 'rms' | 'protect'>
> &
  TrackSettings
type Options = {
  models: RvcModel[]
  refs: Record<string, string>
  rvc: boolean
  seed: boolean
  dry: boolean
  harmony: boolean
  custom?: { master: boolean; lyrics: boolean; harmony: boolean }
  whisper: boolean
}
type Song = { file: string; row: Base; name: string; error: string; independent: boolean }
const short = (path: string) => path.split(/[\\/]/).pop()

// Earlier drafts only stored the changed fields. New edits freeze the whole song.
export function batchSong(
  file: string,
  base: Base,
  patch: TrackSettings | undefined,
  options: Options,
): Song {
  const engine = patch?.engine ?? base.engine
  const { reference, model, diffusion, guidance, indexRate, rms, protect, ...common } = base
  const row: Base = { ...common, ...patch, engine }
  const steps = row.mode === 'custom' ? options.custom : undefined
  let name = '',
    error = ''
  if (engine === 'rvc') {
    row.model = patch?.model ?? model
    const voice = options.models.find((v) => v.model === row.model)
    name = voice?.name ?? '音色已移走'
    const preset = voice?.preset ?? defaults
    const same = row.model === model
    const params = {
      pitch: row.pitch,
      indexRate: voice?.index
        ? (patch?.indexRate ?? (same ? indexRate : undefined) ?? preset.indexRate)
        : 0,
      rms: patch?.rms ?? (same ? rms : undefined) ?? preset.rms,
      protect: patch?.protect ?? (same ? protect : undefined) ?? preset.protect,
    }
    delete row.reference
    delete row.diffusion
    delete row.guidance
    Object.assign(row, params)
    error = !options.rvc ? '请先启用并配置 RVC' : conversionIssue([], voice, params)
  } else {
    row.reference = patch?.reference ?? reference
    row.diffusion = patch?.diffusion ?? diffusion ?? (row.mode === 'quick' ? 10 : 25)
    row.guidance = patch?.guidance ?? guidance ?? 0.7
    delete row.model
    delete row.indexRate
    delete row.rms
    delete row.protect
    name = options.refs[row.reference ?? ''] || ''
    error = !options.seed
      ? '请先配置 Seed-VC'
      : !name
        ? '请选择参考录音'
        : !Number.isInteger(row.diffusion) || row.diffusion < 4 || row.diffusion > 50
          ? '扩散步数需为 4 到 50 的整数'
          : !(row.guidance >= 0 && row.guidance <= 1)
            ? '引导强度需在 0 到 1 之间'
            : ''
  }
  if (!Number.isInteger(row.pitch) || Math.abs(row.pitch) > 24) error = '请检查升降调'
  if (row.mode === 'custom' && !steps) error = '自定义流程已停用，请重新选择模式'
  if ((steps?.harmony ?? row.mode === 'quality') && !options.harmony) error = '缺少和声分离模型'
  if (row.dry && !options.dry) error = '缺少去混响模型'
  if (!(steps?.master ?? row.mode === 'quality')) row.autoRepair = false
  return { file, row, name, error, independent: !!patch }
}

export function BatchSettings({
  songs,
  options,
  save,
}: {
  songs: Song[]
  options: Options
  save: (file: string, value?: TrackSettings) => void
}) {
  const [opened, open] = useState('')
  const [menu, show] = useState<Point & { file: string }>()
  const [copied, copy] = useState<TrackSettings>()
  const active = songs.find((s) => s.file === menu?.file)
  const close = () => show(undefined)
  const count = songs.filter((s) => s.independent).length
  return (
    <section className="batchSettings">
      <div className="mixHint">
        <b>追加曲目 · {songs.length} 首</b>
        <small>{count} 首单独设置 · 其他跟随首曲</small>
      </div>
      <div className="batchList">
        {songs.map(({ file, row, error, name, independent }, i) => {
          const label = '曲目 ' + (i + 2)
          const expanded = opened === file
          return (
            <div key={file} className="batchItem">
              <div
                className="batchRow"
                onContextMenu={(e) => {
                  e.preventDefault()
                  show({ x: e.clientX, y: e.clientY, file })
                }}
              >
                <button
                  className="plain"
                  aria-label={label + ' 设置'}
                  aria-expanded={expanded}
                  onClick={() => open(expanded ? '' : file)}
                >
                  <b title={file}>
                    {i + 2} · {short(file)}
                  </b>
                  <small className={error ? 'warning' : ''}>
                    {error ||
                      (independent
                        ? [
                            row.engine === 'rvc' ? 'RVC' : 'Seed-VC',
                            name,
                            row.pitch + ' 半音',
                            modes[row.mode],
                            row.format.toUpperCase(),
                          ].join(' · ')
                        : '跟随首曲')}
                  </small>
                </button>
                <button
                  type="button"
                  className="plain"
                  aria-label={label + ' 操作'}
                  aria-haspopup="dialog"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    show({ x: r.left, y: r.bottom, file })
                  }}
                >
                  •••
                </button>
              </div>
              {expanded && (
                <Editor
                  file={file}
                  row={row}
                  label={label}
                  options={options}
                  save={(v) => save(file, v)}
                />
              )}
            </div>
          )
        })}
      </div>
      {menu && active && (
        <ContextMenu point={menu} close={close}>
          <Button
            onClick={() => {
              open(active.file)
              close()
            }}
          >
            编辑单曲设置
          </Button>
          <Button
            icon="copy"
            disabled={!!active.error}
            onClick={() => {
              copy(active.row)
              close()
            }}
          >
            复制设置
          </Button>
          <Button
            disabled={!copied}
            onClick={() => {
              save(active.file, { ...copied, track: active.row.track })
              close()
            }}
          >
            粘贴设置（保留音轨）
          </Button>
          <Button
            disabled={!active.independent}
            onClick={() => {
              save(active.file)
              close()
            }}
          >
            跟随首曲
          </Button>
        </ContextMenu>
      )}
    </section>
  )
}

function Editor({
  file,
  row,
  label,
  options,
  save,
}: {
  file: string
  row: Base
  label: string
  options: Options
  save: (v: TrackSettings) => void
}) {
  const probe = useQuery({
    queryKey: ['probe', file],
    queryFn: ({ signal }) => api<Probe>('probe', { source: file }, signal),
  })
  const put = (v: TrackSettings) => save({ ...row, ...v })
  const seed = row.engine === 'seed'
  const voice = options.models.find((v) => v.model === row.model)
  const steps = row.mode === 'custom' ? options.custom : undefined
  const target = (id: string) => {
    if (seed) put({ reference: id })
    else
      put({
        model: id,
        ...(options.models.find((v) => v.model === id)?.preset ?? defaults),
        pitch: row.pitch,
      })
  }
  return (
    <div className="batchEditor" role="group" aria-label={label + ' 独立设置'}>
      <div className="autoFields">
        <div>
          <b>输入音轨</b>
          <Choice
            label={label + ' 音轨'}
            value={row.track}
            disabled={!probe.data}
            onChange={(track) => put({ track })}
            options={probe.data?.tracks.map((t, i) => [i, t]) ?? []}
          />
          {probe.error && <small role="alert">{probe.error.message}</small>}
          {probe.data && row.track >= probe.data.tracks.length && (
            <small role="alert">原音轨已移走，请重新选择</small>
          )}
        </div>
        <div>
          <b>换声引擎</b>
          <Choice
            label={label + ' 引擎'}
            value={row.engine}
            options={[
              ['rvc', 'RVC'],
              ['seed', 'Seed-VC'],
            ]}
            onChange={(engine) => {
              if (engine === 'seed')
                put({
                  engine,
                  reference: Object.keys(options.refs)[0] ?? '',
                  diffusion: row.mode === 'quick' ? 10 : 25,
                  guidance: 0.7,
                })
              else
                put({
                  engine,
                  model: options.models[0]?.model ?? '',
                  ...(options.models[0]?.preset ?? defaults),
                  pitch: row.pitch,
                })
            }}
          />
        </div>
        <div>
          <b>目标音色</b>
          <Choice
            label={label + ' 音色'}
            value={(seed ? row.reference : row.model) ?? ''}
            options={seed ? Object.entries(options.refs) : options.models.map((v) => [v.model, v.name])}
            onChange={target}
          />
        </div>
        <Numeric
          label="升降调（半音）"
          value={row.pitch}
          min={-24}
          max={24}
          step={1}
          onChange={(pitch) => put({ pitch })}
        />
        <div>
          <b>处理模式</b>
          <Choice
            label={label + ' 模式'}
            value={row.mode}
            onChange={(mode) => put({ mode })}
            options={
              options.custom
                ? [
                    ['quality', '高质量'],
                    ['quick', '快速'],
                    ['custom', '自定义'],
                  ]
                : [
                    ['quality', '高质量'],
                    ['quick', '快速'],
                  ]
            }
          />
        </div>
        <div>
          <b>输出格式</b>
          <Choice
            label={label + ' 格式'}
            value={row.format}
            options={[
              ['wav', 'WAV · 24 bit'],
              ['flac', 'FLAC · 24 bit'],
              ['mp3', 'MP3 · 320 kbps'],
            ]}
            onChange={(format) => put({ format })}
          />
        </div>
        <div>
          <b>目标响度</b>
          <MixLoudness value={row.loudness} onChange={(loudness) => put({ loudness })} />
        </div>
        {options.whisper && (steps?.lyrics ?? row.mode === 'quality') && (
          <div>
            <b>歌词识别</b>
            <Choice
              label={label + ' 识别语言'}
              value={row.language}
              options={[
                ['auto', '自动检测'],
                ['ja', '日语'],
                ['zh', '中文'],
                ['en', '英语'],
              ]}
              onChange={(language) => put({ language })}
            />
          </div>
        )}
      </div>
      <details>
        <summary>换声与导出选项</summary>
        {seed ? (
          <div className="rvcControls">
            <Numeric
              label="扩散步数"
              value={row.diffusion!}
              min={4}
              max={50}
              step={1}
              onChange={(diffusion) => put({ diffusion })}
            />
            <Numeric
              label="引导强度"
              value={row.guidance!}
              min={0}
              max={1}
              step={0.05}
              onChange={(guidance) => put({ guidance })}
            />
          </div>
        ) : (
          <RvcControls hidePitch active={voice} params={{ ...defaults, ...row }} set={put} />
        )}
        {(options.dry || row.dry) && (
          <Toggle label="换声前去混响" value={row.dry} onChange={(dry) => put({ dry })} />
        )}
        {(steps?.master ?? row.mode === 'quality') && (
          <Toggle
            label="质检后自动修复异常片段"
            value={row.autoRepair}
            onChange={(autoRepair) => put({ autoRepair })}
          />
        )}
        {row.format !== 'wav' && (
          <Toggle
            label="继承原曲信息、封面和歌词"
            value={row.inherit}
            onChange={(inherit) => put({ inherit })}
          />
        )}
        <div className="mixHint">
          <small>{row.path || '应用数据目录'}</small>
          {row.path && (
            <Button className="plain" onClick={() => put({ path: '' })}>
              恢复默认目录
            </Button>
          )}
          <Button
            onClick={async () => {
              const path = await choose('out')
              if (path) put({ path })
            }}
          >
            选择成品目录
          </Button>
        </div>
      </details>
    </div>
  )
}
