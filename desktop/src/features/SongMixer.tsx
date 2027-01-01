import { Activity, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button, Choice, ErrorView, Toggle } from '../components/ui'
import { api, choose, rvcInfo, when } from '../services/api'
import { go, notify, report, workspace } from '../stores/workspace'
import { CoverFlow, NextStep } from './CoverFlow'
import { CoverTraining } from './CoverTraining'
import { songInfo, SongSeparation, type Song } from './SongSeparation'
import { CoverProjectBar, NewCover } from './CoverProjectBar'
import { coverProjects, saveProject, savedProject } from './coverProjects'
import { remember, replaceMix, useMixHistory } from './mixHistory'
import { CoverConversion } from './CoverConversion'
import { AutoCover } from './AutoCover'
import { SongLyrics } from './SongLyrics'
import { MixComparison } from './MixComparison'
import { MixLoudness } from './MixLoudness'
import { MixTimeline, type Timeline } from './MixTimeline'
import { VocalReview } from './VocalReview'
import './songMixer.css'

type Pair = { song: string; take: string }
type Alignment = {
  mix: boolean
  timing: boolean
  original: boolean
  compare: boolean
  master: boolean
  offset: number | null
  linked: boolean
  backing: boolean
  duration: number
  preview: number
}
type Quality = {
  normalization?: { target: number; gain: number } | null
  lufs: number | null
  peak: number | null
  range: number | null
  format: string
  duration: number
  warnings: string[]
}
type VoiceMatch = { gain: number; original: number; converted: number; limited: boolean }

function MasterReport({ data, stale, exported }: { data: Quality; stale: boolean; exported: boolean }) {
  return (
    <div className="masterReport" role="status">
      <div className="sectionhead">
        <b>
          {exported ? '成品检测' : '整曲预检'} · {data.format.toUpperCase()} · {clock(data.duration)}
        </b>
        <small>{stale ? '参数已更改，请重新检测' : data.warnings.length ? '建议复查' : '已完成'}</small>
      </div>
      <div className="masterReadings">
        <span>
          综合响度<b>{data.lufs ?? '—'} LUFS</b>
        </span>
        <span>
          真峰值<b>{data.peak ?? '—'} dBTP</b>
        </span>
        <span>
          响度范围<b>{data.range ?? '—'} LU</b>
        </span>
      </div>
      {data.normalization && (
        <small>
          目标 {data.normalization.target} LUFS · 整体 {signed(data.normalization.gain)} dB
          {data.lufs !== null && Math.abs(data.normalization.target - data.lufs) > 0.5
            ? ' · 受峰值或增益限制，未达到目标'
            : ''}
        </small>
      )}
      {data.warnings.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </div>
  )
}
type Channel = 'voice' | 'instrumental' | 'backing'
const toneDefaults = { body: 0, presence: 0, air: 0, deess: 0 }
const harmonyDefaults = { backingOffset: 0, backingReverb: 0, backingWidth: 100 }
const toneSettings = [
  ['body', '厚度', '220 Hz'],
  ['presence', '清晰度', '3.2 kHz'],
  ['air', '空气感', '10 kHz'],
] as const
export type MixDraft = {
  timeline?: Timeline
  levels: Record<Channel | 'compression' | 'reverb' | 'offset', number> &
    typeof toneDefaults &
    typeof harmonyDefaults
  backingTake: string
  toneEnabled: boolean
  muted: Record<Channel, boolean>
  format: string
  start: number
  master?: boolean
  loudness?: number
}
const signed = (n: number) => (n > 0 ? '+' : '') + n

function Fader({
  title,
  unit,
  value,
  change,
  min,
  max,
  step = 1,
  disabled,
}: {
  title: string
  unit: string
  value: number
  change: (n: number) => void
  min: number
  max: number
  step?: number
  disabled?: boolean
}) {
  const text = (min < 0 ? signed(value) : value) + ' ' + unit
  return (
    <div className="mixFader">
      <span>{title}</span>
      <input
        type="range"
        aria-label={title}
        aria-valuetext={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        value={value}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <output>{text}</output>
    </div>
  )
}

function Console({ pair, alignment, song }: { pair: Pair; alignment: Alignment; song: Song }) {
  const [tags, tag] = useState({
    title: '',
    artist: '',
    album: '',
    art: '',
    lyrics: false,
  })
  const [embed, setEmbed] = useState(false)
  const [inherit, setInherit] = useState(true)
  const exporting = workspace((s) => s.coverStep === 'export')
  const voices = useQuery({ ...rvcInfo, enabled: false }).data
  const harmony = voices?.history.filter((t) => t.songKey === pair.song && t.stem === 'backing') ?? []
  const lead = voices?.history.find((v) => v.id === pair.take)
  const paired = alignment.backing ? (lead?.ensembleTake ?? '') : ''
  const defaults = {
    ...toneDefaults,
    ...harmonyDefaults,
    voice: 0,
    instrumental: 0,
    backing: -3,
    compression: 30,
    reverb: 8,
    offset: alignment.offset ?? 0,
  }
  const silence = { voice: false, instrumental: false, backing: !alignment.linked }
  const draft = savedProject(pair.song)?.drafts[pair.take]
  const { mix, edit, move, canUndo, canRedo } = useMixHistory(
    song,
    pair.take,
    draft ?? {
      levels: defaults,
      muted: silence,
      format: 'wav',
      start: 0,
      backingTake: paired,
      toneEnabled: true,
    },
    voices?.history ?? [],
  )
  const { levels, muted, format, start, backingTake, toneEnabled } = mix
  const master = mix.master ?? alignment.master
  const lostBacking = !!backingTake && !harmony.some((t) => t.id === backingTake)
  function setLevels(next: MixDraft['levels']) {
    edit(
      { levels: next },
      (Object.keys(next) as (keyof typeof levels)[]).find((k) => next[k] !== levels[k]),
    )
  }
  const [tab, setTab] = useState('音量')
  const [fine, setFine] = useState(
    alignment.mix ||
      (!!draft && (draft.levels.deess !== 0 || toneSettings.some(([k]) => draft.levels[k] !== 0))),
  )
  const [saving, busy] = useState(false)
  const [saved, setSaved] = useState('')
  const [checking, setChecking] = useState(false)
  const [measurement, setMeasurement] = useState<{
    data: Quality
    settings: string
    exported: boolean
  }>()
  const [matching, setMatching] = useState(false)
  const [balancing, setBalancing] = useState(false)
  const mounted = useRef(false)
  const latest = useRef({ mix, edit })
  latest.current = { mix, edit }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [matched, setMatched] = useState<VoiceMatch>()
  const keys: Channel[] = ['voice', 'instrumental']
  if (alignment.backing) keys.push('backing')
  const off = keys.every((k) => muted[k]) || (lostBacking && !muted.backing)
  const params = {
    ...pair,
    timeline: mix.timeline,
    loudness: mix.loudness ?? 0,
    format,
    ...levels,
    ...(!toneEnabled || muted.voice ? toneDefaults : {}),
    ...(!alignment.backing || muted.backing ? harmonyDefaults : {}),
    backingTake: alignment.backing && !muted.backing ? backingTake : '',
    voice: muted.voice ? null : levels.voice,
    instrumental: muted.instrumental ? null : levels.instrumental,
    backing: !alignment.backing || muted.backing ? null : levels.backing,
  }
  const [preview, listen] = useState<typeof params & { start: number }>()
  const [replay, setReplay] = useState<{ time: number; play: boolean }>()
  const request = { ...params, start }
  const settings = JSON.stringify({ ...params, format })
  const changed = preview && JSON.stringify(preview) !== JSON.stringify(request)
  const last = Math.max(0, Math.floor(alignment.duration - 1))
  const span = Math.min(alignment.preview, alignment.duration - start)
  async function balance() {
    setBalancing(true)
    try {
      const result = await api<{
        levels: Partial<Record<Channel, number>>
        seconds: number
        anchored: boolean
      }>('mix/balance', params)
      if (!mounted.current) return
      if (latest.current.mix !== mix) {
        notify('混音设置已更改，请重新平衡音量')
        return
      }
      latest.current.edit({ levels: { ...mix.levels, ...result.levels } })
      setMatched(undefined)
      notify(
        '已按 ' +
          result.seconds +
          ' 秒演唱段平衡分轨' +
          (result.anchored ? '，已参考原唱响度' : '') +
          '。可撤销。',
      )
    } catch (e) {
      report(e)
    } finally {
      setBalancing(false)
    }
  }
  async function match() {
    setMatching(true)
    try {
      const result = await api<VoiceMatch>('mix/match', pair)
      if (!mounted.current) return
      latest.current.edit({ levels: { ...latest.current.mix.levels, voice: result.gain } })
      setMatched(result)
    } catch (e) {
      report(e)
    } finally {
      setMatching(false)
    }
  }
  async function checkMaster() {
    setChecking(true)
    try {
      const data = await api<Quality>('mix/check', { ...params, format })
      setMeasurement({ data, settings, exported: false })
    } catch (e) {
      report(e)
    } finally {
      setChecking(false)
    }
  }
  async function save() {
    busy(true)
    try {
      const path = await choose('out')
      if (!path) return
      const result = await api<{
        path: string
        quality?: Quality
        qualityError?: string
        tagWarning?: string
        normalization?: string
      }>('mix/export', {
        ...params,
        format,
        path,
        master,
        inherit,
        tags: embed && format !== 'wav' ? tags : undefined,
      })
      setSaved(result.path)
      setMeasurement(result.quality ? { data: result.quality, settings, exported: true } : undefined)
      notify(
        result.qualityError ||
          result.tagWarning ||
          (result.normalization ? '已导出 · ' + result.normalization : '混音已导出'),
      )
    } catch (e) {
      report(e)
    } finally {
      busy(false)
    }
  }
  function adopt(id: string) {
    replaceMix(song, { take: pair.take, draft: mix }, { take: id, draft: mix })
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        matching ||
        balancing
      )
        return
      const state = workspace.getState()
      if (
        state.page !== 'cover' ||
        state.coverHistory !== undefined ||
        state.coverView !== 'mix' ||
        state.coverStep !== 'mix'
      )
        return
      if (document.querySelector('dialog[open],[role="dialog"],[role="listbox"],[role="alertdialog"]'))
        return
      if (
        event.target instanceof Element &&
        event.target.closest('textarea,input:not([type=range]),select,[contenteditable=true]')
      )
        return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      const back = key === 'z' && !event.shiftKey
      event.preventDefault()
      if (!event.repeat && (back ? canUndo : canRedo)) {
        move(back)
        setMatched(undefined)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  return (
    <>
      {!exporting && (
        <MixTimeline
          lead={alignment.original ? lead : undefined}
          history={voices?.history ?? []}
          adopt={adopt}
          mix={mix}
          params={params}
          duration={alignment.duration}
          disabled={off}
          tracks={keys}
          toggleMute={(track) => edit({ muted: { ...muted, [track]: !muted[track] } })}
          matching={matching}
          gain={(track, db) => {
            if (track === 'voice') setMatched(undefined)
            setLevels({ ...levels, [track]: db })
          }}
          save={(timeline, field) => edit({ timeline }, field)}
          undo={
            canUndo && !matching && !balancing
              ? () => {
                  move(true)
                  setMatched(undefined)
                }
              : undefined
          }
          redo={
            canRedo && !matching && !balancing
              ? () => {
                  move(false)
                  setMatched(undefined)
                }
              : undefined
          }
          stopOther={() => listen(undefined)}
          otherPlaying={!!preview}
        />
      )}
      {!exporting && (
        <section className="panel mixControls">
          <div className="sectionhead">
            <div className="mixTabs" role="group" aria-label="混音工具">
              {[
                '音量',
                '主唱处理',
                ...(alignment.backing ? ['和声处理'] : []),
                ...(alignment.original ? ['歌词'] : []),
              ].map((t) => (
                <Button key={t} className="plain" aria-pressed={tab === t} onClick={() => setTab(t)}>
                  {t}
                </Button>
              ))}
            </div>
            {tab === '音量' && (
              <div className="actions">
                <Button
                  disabled={matching || balancing || muted.voice || muted.instrumental || off}
                  onClick={balance}
                  title="以伴奏为 0 dB，按同时有声的片段调整主唱和和声，不改变静音、音效或目标响度"
                >
                  {balancing ? '分析分轨中…' : '智能混音'}
                </Button>
                {alignment.original && (
                  <Button
                    disabled={matching || balancing || muted.voice}
                    onClick={match}
                    title="按整曲处理前的人声响度差设置主唱音量，最多调整 12 dB"
                  >
                    {matching ? '测量中…' : '匹配原唱响度'}
                  </Button>
                )}
                <Button
                  className="plain"
                  disabled={matching}
                  onClick={() => {
                    edit({ levels: defaults, muted: silence, toneEnabled: true, backingTake: paired })
                    setMatched(undefined)
                  }}
                >
                  恢复默认
                </Button>
              </div>
            )}
          </div>
          {alignment.original && (
            <SongLyrics
              embedded={tab === '歌词'}
              song={pair.song}
              takeId={pair.take}
              offset={levels.offset}
              adopt={adopt}
            />
          )}
          {tab === '音量' && matched && (
            <small role="status">
              处理前 · 原唱 {matched.original} LUFS · 换声 {matched.converted} LUFS · 主唱{' '}
              {signed(matched.gain)} dB{matched.limited && '（已限制到 ±12 dB）'}
            </small>
          )}
          {tab === '主唱处理' && (
            <>
              <div className="mixHint">
                <small>
                  {!alignment.timing
                    ? '自动对齐已关闭'
                    : alignment.offset == null
                      ? '未检测到可靠偏移，按原时间起点对齐'
                      : '自动对齐 ' + signed(alignment.offset) + ' ms'}{' '}
                  · 负值提前，正值延后
                </small>
              </div>
              <Fader
                title="时间偏移"
                unit="ms"
                min={-1000}
                max={1000}
                value={levels.offset}
                change={(offset) => setLevels({ ...levels, offset })}
              />
              <div className="mixEffects">
                <Fader
                  title="压缩"
                  unit="%"
                  min={0}
                  max={100}
                  value={levels.compression}
                  change={(compression) => setLevels({ ...levels, compression })}
                />
                <Fader
                  title="混响"
                  unit="%"
                  min={0}
                  max={40}
                  value={levels.reverb}
                  change={(reverb) => setLevels({ ...levels, reverb })}
                />
              </div>
              <div className="mixDivider">
                <b>主唱均衡与去齿音</b>
                <div className="actions">
                  <Button
                    aria-pressed={!toneEnabled}
                    onClick={() => edit({ toneEnabled: !toneEnabled })}
                  >
                    {toneEnabled ? '暂时关闭' : '恢复处理'}
                  </Button>
                  <Button className="plain" aria-expanded={fine} onClick={() => setFine(!fine)}>
                    {fine ? '收起均衡' : '展开均衡'}
                  </Button>
                </div>
              </div>
              {fine && (
                <div className="mixEffects mixTone">
                  {toneSettings.map(([name, label, frequency]) => (
                    <div key={name}>
                      <Fader
                        title={label}
                        unit="dB"
                        value={levels[name]}
                        min={-9}
                        max={9}
                        step={0.5}
                        disabled={!toneEnabled || muted.voice}
                        change={(value) => setLevels({ ...levels, [name]: value })}
                      />
                      <small>{frequency}</small>
                    </div>
                  ))}
                  <div>
                    <Fader
                      title="去齿音"
                      unit="%"
                      min={0}
                      max={100}
                      value={levels.deess}
                      disabled={!toneEnabled || muted.voice}
                      change={(deess) => setLevels({ ...levels, deess })}
                    />
                    <small>动态衰减 6.8 kHz 附近的齿音</small>
                  </div>
                </div>
              )}
            </>
          )}
          {alignment.backing && tab === '和声处理' && (
            <>
              <div className="mixHint mixHarmony">
                <b>和声版本</b>
                <Choice
                  label="和声版本"
                  value={backingTake}
                  disabled={muted.backing && !lostBacking}
                  options={[
                    ['', '原和声'],
                    ...harmony.map((t): [string, string] => [
                      t.id,
                      t.name + ' · ' + t.pitch + ' 半音 · ' + when(t.id) + ':' + t.id.slice(13, 15),
                    ]),
                  ]}
                  onChange={(backingTake) => edit({ backingTake })}
                />
              </div>
              {lostBacking && <p role="alert">已保存的和声文件缺失，请重新选择和声版本。</p>}
              <Fader
                title="和声偏移"
                unit="ms"
                min={-1000}
                max={1000}
                disabled={muted.backing}
                value={levels.backingOffset}
                change={(backingOffset) => setLevels({ ...levels, backingOffset })}
              />
              <div className="mixEffects">
                <Fader
                  title="和声宽度"
                  unit="%"
                  min={0}
                  max={180}
                  disabled={muted.backing}
                  value={levels.backingWidth}
                  change={(backingWidth) => setLevels({ ...levels, backingWidth })}
                />
                <Fader
                  title="和声混响"
                  unit="%"
                  min={0}
                  max={40}
                  disabled={muted.backing}
                  value={levels.backingReverb}
                  change={(backingReverb) => setLevels({ ...levels, backingReverb })}
                />
              </div>
            </>
          )}
        </section>
      )}
      <section className="panel mixListen">
        <div className="mixHint mixTarget">
          <div>
            <b>目标响度</b>
            {params.loudness !== 0 && (
              <small>首次试听会先测量整曲。为保护真峰值，实际响度可能低于目标。</small>
            )}
          </div>
          <MixLoudness value={params.loudness} onChange={(loudness) => edit({ loudness })} />
        </div>
        <div className="sectionhead">
          <b>片段试听</b>
          <small>
            {clock(start)} – {clock(start + span)} / {clock(alignment.duration)}
          </small>
        </div>
        <div className="mixListenRow">
          <input
            aria-label="试听起点"
            type="range"
            min={0}
            max={last}
            disabled={!last}
            step={1}
            value={start}
            aria-valuetext={clock(start)}
            onChange={(e) => edit({ start: e.target.valueAsNumber }, 'start')}
          />
          <Button
            icon="sound"
            disabled={off}
            onClick={() => {
              setReplay(preview && !changed ? { time: 0, play: true } : undefined)
              listen(request)
            }}
          >
            {preview ? '重新试听' : '试听混音'}
          </Button>
        </div>
        {off && <small>请至少开启一条音轨。</small>}
        {changed && <small>参数已变更，请重新试听。导出使用当前参数。</small>}
        {preview && <AudioPlayer path="mix/preview" body={preview} jumpTo={replay} auto />}
        {alignment.linked && !voices?.history.find((v) => v.id === pair.take)?.singers && (
          <VocalReview
            key={pair.take + ':' + levels.offset}
            duration={alignment.duration}
            mix={{ ...pair, offset: levels.offset }}
            repairTake={!voices?.history.find((v) => v.id === pair.take)?.patch ? pair.take : undefined}
            draft={mix}
            disabled={muted.voice}
            play={(at) => {
              const pos = Math.min(last, Math.max(0, Math.floor(at) - 1))
              edit({ start: pos }, 'start')
              setReplay({ time: 0, play: true })
              listen({ ...params, start: pos })
            }}
          />
        )}
        {exporting && alignment.linked && (
          <MixComparison
            {...pair}
            original={alignment.original}
            start={start}
            offset={levels.offset}
            expanded={alignment.compare}
          />
        )}
        {exporting ? (
          <>
            {format !== 'wav' && (
              <>
                <Toggle label="继承原曲信息、封面和歌词" value={inherit} onChange={setInherit} />
                <Toggle label="自定义歌曲信息、封面和歌词" value={embed} onChange={setEmbed} />
                {embed && (
                  <div className="autoFields">
                    {(['title', 'artist', 'album'] as const).map((key, i) => (
                      <label key={key}>
                        <b>{['曲名', '歌手', '专辑'][i]}</b>
                        <input
                          type="text"
                          maxLength={256}
                          placeholder={inherit ? '留空沿用原曲' : ''}
                          value={tags[key]}
                          onChange={(e) => tag({ ...tags, [key]: e.target.value })}
                        />
                      </label>
                    ))}
                    <div>
                      <b>封面 · PNG / JPG</b>
                      <Button
                        title={tags.art}
                        onClick={async () => {
                          const art = await choose('art')
                          if (art) tag((prev) => ({ ...prev, art }))
                        }}
                      >
                        {tags.art ? '更换封面' : '选择封面'}
                      </Button>
                      {tags.art && (
                        <Button className="plain" onClick={() => tag({ ...tags, art: '' })}>
                          移除
                        </Button>
                      )}
                      {tags.art && (
                        <small style={{ overflowWrap: 'anywhere' }}>
                          {tags.art.split(/[\\/]/).pop()}
                        </small>
                      )}
                    </div>
                    <Toggle
                      label="嵌入已保存歌词及时间戳"
                      value={tags.lyrics}
                      onChange={(lyrics) => tag({ ...tags, lyrics })}
                    />
                  </div>
                )}
              </>
            )}
            <div className="mixDivider">
              <div>
                <b>完整成品</b>
                <small>
                  44.1 kHz · 立体声 · {params.loudness ? '真峰值上限 −1 dBTP' : '采样峰值限制 −1 dB'}
                </small>
              </div>
              <div className="actions">
                <Choice
                  label="成品格式"
                  value={format}
                  onChange={(format) => edit({ format })}
                  options={[
                    ['wav', 'WAV · 24 bit'],
                    ['flac', 'FLAC · 24 bit'],
                    ['mp3', 'MP3 · 320 kbps'],
                  ]}
                />
                <Button
                  className="primary"
                  disabled={off || saving || checking || matching}
                  onClick={save}
                >
                  {saving ? '正在导出…' : '导出混音'}
                </Button>
              </div>
            </div>
            <div className="mixHint">
              <Toggle
                label="导出后自动质检"
                value={master}
                disabled={saving}
                onChange={(master) => edit({ master })}
              />
              <Button disabled={off || saving || checking || matching} onClick={checkMaster}>
                {checking ? '正在检测整曲…' : '检查母带'}
              </Button>
            </div>
            {measurement && (
              <MasterReport
                data={measurement.data}
                stale={measurement.settings !== settings}
                exported={measurement.exported}
              />
            )}
            {saved && <small className="mixSaved">上次导出 · {saved}</small>}
          </>
        ) : (
          <NextStep step="export" label="试听与导出" disabled={off || matching} />
        )}
      </section>
    </>
  )
}

function Aligned({ pair, song }: { pair: Pair; song: Song }) {
  const { data, error } = useQuery({
    queryKey: ['mix/align', pair],
    gcTime: 0,
    queryFn: ({ signal }) => api<Alignment>('mix/align', pair, signal),
    staleTime: 0,
  })
  if (error) return <ErrorView error={error} />
  if (!data) return <p role="status">正在比对换声前后的人声，检测时间偏移…</p>
  return <Console alignment={data} pair={pair} song={song} />
}

export default function SongMixer() {
  const [creating, create] = useState(false)
  const automatic = workspace((s) => s.coverView === 'auto')
  const history = workspace((s) => s.coverHistory !== undefined)
  const session = workspace((s) => s.coverSession)
  const step = workspace((s) => s.coverStep)
  const [fresh, newSong] = useState(false)
  useEffect(() => {
    create(false)
  }, [step])
  const projects = useQuery(coverProjects)
  const songs = useQuery({ ...songInfo, staleTime: 0 })
  const voices = useQuery({ ...rvcInfo, staleTime: 0 })
  const songId = workspace((s) => s.songId)
  const mixTake = workspace((s) => s.mixTake)
  const restored = workspace((s) => s.coverRestored)
  useEffect(() => {
    if (restored || !projects.data || !songs.data) return
    const last = projects.data.last
    workspace.setState({
      coverRestored: true,
      ...(!songId && !mixTake && songs.data.history.some((s) => s.id === last) ? { songId: last } : {}),
    })
  }, [restored, projects.data, songs.data, songId, mixTake])
  const error = songs.error || voices.error || projects.error
  if (error) return <ErrorView error={error} />
  if (!songs.data || !voices.data || !projects.data || !restored) return <p>正在读取分轨和换声结果…</p>
  const list = songs.data.history
  const item = list.find((v) => v.id === songId || v.taskId === songId)
  const results = voices.data.history.filter((v) => v.stem !== 'backing' && v.source !== 'backing.wav')
  const matching = item ? results.filter((v) => v.songKey === item.id) : []
  const possible = [...matching, ...results.filter((v) => !v.songKey)]
  const project = item && projects.data.items[item.id]
  const chosen = mixTake || project?.take
  const take = chosen ? possible.find((v) => v.id === chosen || v.taskId === chosen) : matching[0]
  return (
    <div className="songMixer">
      <CoverFlow songs={list} />
      <AutoCover
        key={session}
        visible={history || (automatic && step !== 'choose' && step !== 'train')}
        selected={item}
        songs={songs.data}
        voices={voices.data}
      />
      <Activity mode={history ? 'hidden' : 'visible'}>
        {step === 'train' && <CoverTraining voices={voices.data} />}
        {!automatic && step === 'song' && (
          <>
            <section className="panel">
              <div className="sectionhead">
                <b>歌曲分轨</b>
                <div className="actions">
                  <Button
                    icon="plus"
                    onClick={() => {
                      newSong(true)
                      workspace.setState({ songId: '', mixTake: '' })
                    }}
                  >
                    分离新歌曲
                  </Button>
                  {!!list.length && (
                    <Button
                      onClick={() => {
                        newSong(false)
                        workspace.setState({ songId: list[0].id, mixTake: '' })
                      }}
                    >
                      使用已有分轨
                    </Button>
                  )}
                </div>
              </div>
              {!!list.length && (!fresh || item) && (
                <div className="mixSources">
                  {' '}
                  <div>
                    <b>歌曲分轨</b>
                    <Choice
                      label="歌曲分轨"
                      value={item?.id || ''}
                      options={list.map((s) => [s.id, s.source + ' · ' + when(s.id)])}
                      onChange={(songId) =>
                        workspace.setState({ songId, mixTake: take && !take.songKey ? take.id : '' })
                      }
                    />
                  </div>
                  {item && (
                    <small>
                      {clock(item.duration)} · {item.tracks.length} 条分轨
                    </small>
                  )}
                </div>
              )}
              {item && <NextStep step="voice" label="人声换声" />}
            </section>
            {!item && <SongSeparation embedded />}
          </>
        )}
        {!automatic && step === 'voice' && (
          <>
            {creating && <NewCover songs={list} selected={item} close={() => create(false)} />}
            <section className="panel">
              {item && <CoverProjectBar key={item.id} song={item} take={take} />}
              <div className="actions">
                <Button icon="plus" onClick={() => create(true)}>
                  新建工程
                </Button>
                <Button icon="separate" onClick={() => go('extract', { extractMode: 'song' })}>
                  查看分轨
                </Button>
              </div>
              <div className="mixSources">
                {' '}
                <div>
                  <b>歌曲分轨</b>
                  <Choice
                    label="歌曲分轨"
                    value={item?.id || ''}
                    options={list.map((s) => [s.id, s.source + ' · ' + when(s.id)])}
                    onChange={(songId) =>
                      workspace.setState({ songId, mixTake: take && !take.songKey ? take.id : '' })
                    }
                  />
                </div>
                <div>
                  <b>换声主唱</b>
                  <Choice
                    label="换声主唱"
                    value={take?.id || ''}
                    onChange={(mixTake) => {
                      if (item) {
                        const prior = take && project?.drafts[take.id]
                        if (take && prior && mixTake !== take.id)
                          remember(item.id, { take: take.id, draft: prior }, mixTake)
                        void saveProject(item, { take: mixTake })
                      }
                      workspace.setState({ mixTake })
                    }}
                    options={possible.map((v) => [
                      v.id,
                      (v.patch ? '局部 ' + clock(v.patch.start) : v.songKey ? '本曲' : '未关联') +
                        ' · ' +
                        v.name +
                        ' · ' +
                        v.source +
                        ' · ' +
                        when(v.id),
                    ])}
                  />
                </div>
              </div>
              <div className="mixHint">
                <small>
                  {!list.length
                    ? '请先在「歌曲分离」中提取伴奏。'
                    : !item
                      ? '请选择要混音的歌曲分轨。'
                      : !take && project?.take && !mixTake
                        ? '上次使用的主唱文件缺失，请选择其他版本或重新制作。'
                        : !take
                          ? '可在下方制作主唱，或选择已有换声结果。'
                          : take.songKey
                            ? '已匹配本曲分轨 · ' +
                              clock(item.duration) +
                              ' · 主唱 ' +
                              take.pitch +
                              ' 半音' +
                              (take.correction ? ' · 校正 ' + take.correction + '%' : '')
                            : '该换声记录未关联原曲，请确认选曲正确。独立和声默认静音。'}
                </small>
              </div>
            </section>
            {item && (
              <CoverConversion
                key={item.id}
                song={item}
                data={voices.data}
                hasTake={!!take}
                allowBacking={
                  !!take?.songKey &&
                  (take.stem === 'lead' || take.stem === 'dry') &&
                  item.tracks.some((t) => t.id === 'backing')
                }
              />
            )}
            {item && !take?.songKey && <SongLyrics key={item.id} song={item.id} />}
            <NextStep step="mix" label="混音调整" disabled={!item || !take} />
          </>
        )}
        {!automatic &&
          (step === 'mix' || step === 'export') &&
          (item && take ? (
            <>
              <CoverProjectBar key={item.id} song={item} take={take} />
              <Aligned key={item.id + take.id} pair={{ song: item.id, take: take.id }} song={item} />
            </>
          ) : (
            <p>未找到对应的分轨或主唱，请返回人声换声重新选择。</p>
          ))}
      </Activity>
    </div>
  )
}
