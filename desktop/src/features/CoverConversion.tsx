import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Button, Choice, Meter } from '../components/ui'
import { api, invalidate, queue, refreshQueue } from '../services/api'
import type { RvcData } from '../services/types'
import { go, notify, report, workspace } from '../stores/workspace'
import { conversionIssue, defaults, RvcControls, RvcPreset, useRvcParameters } from './RvcControls'
import type { Song } from './SongSeparation'
import { useSeedControls } from './SeedControls'
import { SingerTurns } from './SingerTurns'

export function CoverConversion({
  song,
  data,
  hasTake,
  allowBacking,
}: {
  song: Song
  data: RvcData
  hasTake: boolean
  allowBacking: boolean
}) {
  const { data: q } = useQuery({ ...queue, enabled: false })
  const selected = workspace((s) => s.mixTake)
  const [model, pickModel] = useState(() => workspace.getState().startCoverModel || '')
  const [stem, pickStem] = useState('')
  const [tune, setTune] = useState<number>()
  const [backingJob, setBackingJob] = useState('')
  const [editing, edit] = useState(false)
  const [multiple, split] = useState(false)
  const tracks = ['dry', 'lead', 'vocals', ...(allowBacking ? ['backing'] : [])].flatMap((id) =>
    song.tracks.filter((t) => t.id === id),
  )
  const track = tracks.find((t) => t.id === stem) ?? tracks[0]
  const backing = track?.id === 'backing'
  const turns = multiple && !backing && !!track
  const correction = !backing && data.engine === 'nvidia' ? (tune ?? data.correction ?? 0) : 0
  const models = data.voices.filter((v) => v.exists)
  const active = models.find((v) => v.model === model) ?? models[0]
  const { params, set: setParams } = useRvcParameters(active)
  const vc = useSeedControls(undefined, !!workspace.getState().startCoverModel)
  const issue = !track
    ? '未找到可用的人声分轨'
    : vc.seed
      ? vc.issue
      : conversionIssue(data.missing, active, params)
  const current = [q, ...(q?.pending ?? [])].find((t) => t?.kind === 'rvc' && t.songKey === song.id)
  const previous = q?.recent?.find((t) => t.kind === 'rvc' && t.songKey === song.id && t.id === selected)
  const failed = previous && (previous.state === 'error' || previous.state === 'stopped')
  const conversion = useMutation({
    mutationFn: ({ input, plan }: { input: typeof track; plan?: object }) =>
      api<{ accepted: string[] }>(
        'rvc/convert',
        plan ?? {
          source: input.path,
          ...(vc.seed
            ? vc.params
            : {
                model: active.model,
                ...params,
                correction,
                indexRate: active.index ? params.indexRate : 0,
              }),
        },
      ),
    onSuccess: async ({ accepted }, { input }) => {
      const state = workspace.getState()
      if (input.id === 'backing') {
        setBackingJob(accepted[0])
      } else if (
        (state.songId === song.id || state.songId === song.taskId) &&
        state.mixTake === selected
      ) {
        setBackingJob('')
        workspace.setState({ mixTake: accepted[0] })
      }
      edit(false)
      notify(q?.held ? '已加入换声队列，请继续队列' : '已加入换声队列，完成后可直接混音')
      await refreshQueue()
      await invalidate('rvc/info')
    },
    onError: report,
  })
  const show = !current && (editing || !hasTake)
  const backingStatus = backingJob && q?.recent?.find((t) => t.id === backingJob)
  return (
    <section className="panel mixConversion">
      <div className="sectionhead">
        <b>{turns ? '多人分段' : vc.seed ? 'Seed-VC' : 'RVC'} 换声</b>
        <div className="actions">
          {show && !backing && (
            <div className="coverViews">
              <Button aria-pressed={!multiple} onClick={() => split(false)}>
                单人
              </Button>
              <Button aria-pressed={multiple} onClick={() => split(true)}>
                多人演唱
              </Button>
            </div>
          )}
          {show && !turns && vc.engine}
          {!turns && (
            <Button
              className="plain"
              onClick={() =>
                go('library', {
                  rvc: true,
                  rvcSource: track?.path || '',
                  coverPicker: {
                    engine: vc.seed ? 'seed' : 'rvc',
                    value: (vc.seed ? vc.params.reference : active?.model) || '',
                    apply: (value) => {
                      if (vc.seed) vc.select(value)
                      else pickModel(value)
                      edit(true)
                    },
                  },
                })
              }
            >
              {vc.seed ? '管理参考音色' : '管理 RVC 音色'}
            </Button>
          )}
          {hasTake &&
            !current &&
            (editing ? (
              <Button onClick={() => edit(false)}>收起换声</Button>
            ) : (
              <>
                {allowBacking && (
                  <Button
                    onClick={() => {
                      pickStem('backing')
                      edit(true)
                    }}
                  >
                    制作新和声
                  </Button>
                )}
                <Button
                  icon="sound"
                  onClick={() => {
                    if (backing) pickStem('')
                    edit(true)
                  }}
                >
                  制作新主唱
                </Button>
              </>
            ))}
        </div>
      </div>
      {current && (
        <div role="status">
          <p>
            {current.model} · {tracks.find((t) => t.id === current.stem)?.label ?? '人声'} ·{' '}
            {current.state === 'queued' && q?.held ? '队列已暂停' : current.msg}
          </p>
          {current.state === 'running' && <Meter label="换声进度" value={current.percent} />}
        </div>
      )}
      {backingStatus && !current && allowBacking && (
        <small role="status">
          {backingStatus.state === 'done'
            ? '新和声已生成，请在下方「和声版本」中选用。'
            : backingStatus.msg}
        </small>
      )}
      {show && (
        <>
          {failed && (
            <p role="alert">
              {previous.model} · {previous.msg}
            </p>
          )}
          <div className="mixSources">
            <div>
              <b>输入人声</b>
              <Choice
                label="换声分轨"
                value={track?.id || ''}
                onChange={pickStem}
                options={tracks.map((t) => [t.id, t.label + (t.id === 'vocals' ? ' · 含原和声' : '')])}
              />
            </div>
            {!turns && (
              <div>
                <b>目标音色</b>
                {vc.seed ? (
                  vc.target
                ) : (
                  <Choice
                    label="目标音色"
                    value={active?.model || ''}
                    onChange={pickModel}
                    options={models.map((v) => [
                      v.model,
                      v.name + (v.index && !v.indexOk ? ' · 索引失效' : ''),
                    ])}
                  />
                )}
              </div>
            )}
          </div>
          {turns ? (
            <SingerTurns
              key={track.id}
              hasBacking={track.id !== 'vocals' && song.tracks.some((t) => t.id === 'backing')}
              song={song.id}
              stem={track.id}
              voices={data}
              pending={conversion.isPending}
              submit={(plan) => conversion.mutate({ input: track, plan })}
            />
          ) : (
            <>
              {vc.seed
                ? vc.controls
                : active && <RvcControls active={active} params={params} set={setParams} />}
              {!vc.seed && <RvcPreset active={active} params={params} set={setParams} />}
              {!vc.seed && active && !backing && data.engine === 'nvidia' && (
                <div className="mixTune">
                  <label>
                    音高校正
                    <input
                      type="range"
                      aria-label="音高校正"
                      min={0}
                      max={100}
                      step={5}
                      value={correction}
                      onChange={(e) => setTune(e.target.valueAsNumber)}
                    />
                    <output>{correction ? correction + '%' : '关闭'}</output>
                  </label>
                  <small>修正短促跳点、异常八度和弱气声误判，轻调稳定长音。滑音较多时可调低。</small>
                </div>
              )}
              {!vc.seed && data.engine === 'fabric' && (
                <small>Fabric 支持整体升降调，音高校正需使用 NVIDIA 整合包。</small>
              )}
              <div className="mixHint">
                <small>
                  {!vc.seed && data.missing.length
                    ? '待配置 · ' + data.missing.join('、')
                    : issue ||
                      (backing
                        ? '只转换独立和声，不更换当前主唱。多声部和声建议先试听。'
                        : track.id === 'vocals'
                          ? '整条人声一起换声，混音时不重复加入和声。'
                          : '只转换所选主唱，保留原伴奏与独立和声。')}
                </small>
                <div className="actions">
                  {!vc.seed && active && (
                    <Button
                      className="plain"
                      onClick={() => {
                        setParams(defaults)
                        setTune(undefined)
                      }}
                    >
                      重置换声参数
                    </Button>
                  )}
                  <Button
                    className="primary"
                    icon="sound"
                    disabled={!!issue || conversion.isPending}
                    onClick={() => conversion.mutate({ input: track })}
                  >
                    {conversion.isPending ? '正在提交…' : '开始换声'}
                  </Button>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}
