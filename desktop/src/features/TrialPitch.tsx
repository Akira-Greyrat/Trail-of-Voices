import { useQuery } from '@tanstack/react-query'
import { Button } from '../components/ui'
import { api, choose, client, rvcInfo } from '../services/api'
import type { RvcData } from '../services/types'

type Range = { low: number; median: number; high: number }
type Advice = {
  original: Range | null
  target: Range | null
  shift: number | null
  fromReference?: boolean
}
export type PitchTarget = {
  seed: boolean
  id: string
  name: string
  pitch: number
  apply: (value: number) => void
}

function describe(range: Range) {
  return range.low + '–' + range.high + ' Hz · 中位 ' + range.median + ' Hz'
}

export function TrialPitch({
  target,
  clip,
  mixed,
}: {
  target: PitchTarget
  clip: { start: number; length: number }
  mixed: boolean
}) {
  const { seed, id, name, pitch, apply } = target
  const body = seed ? { ...clip, engine: 'seed', reference: id } : { ...clip, engine: 'rvc', model: id }
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ['cover/runs/pitch', body],
    queryFn: ({ signal }) => api<Advice>('cover/runs/pitch', body, signal),
    staleTime: 0,
    gcTime: 0,
  })
  async function profile(remove: boolean) {
    const sample = remove ? undefined : await choose('pitchSample')
    if (!remove && !sample) return
    const next = await api<RvcData>('rvc/pitch-profile', { model: id, sample, remove })
    client.setQueryData(rvcInfo.queryKey, next)
    await refetch()
  }
  const shift = data?.shift
  const label =
    shift === 0 ? '原调（0 半音）' : shift === 12 ? '升八度（+12 半音）' : '降八度（−12 半音）'
  return (
    <section className="trialPitch" aria-label="选段音高分析">
      {isFetching ? (
        <small role="status">正在分析选段和目标音色…</small>
      ) : error ? (
        <div className="trialTools">
          <small role="alert">{error.message}</small>
          <Button onClick={() => refetch()}>重试分析</Button>
        </div>
      ) : (
        data && (
          <>
            <div className="trialTools">
              <b>当前选段</b>
              <small>
                {data.original ? describe(data.original) : '有效人声不足，请换一段清晰、连续的人声。'}
              </small>
            </div>
            <div className="trialTools">
              <b title={name}>{name}</b>
              <small>
                {data.target
                  ? describe(data.target)
                  : seed
                    ? '参考录音中没有检测到稳定音高。'
                    : '请选择该音色的单人干声。'}
              </small>
              {!seed && (
                <>
                  <Button onClick={() => profile(false)}>
                    {data.target ? '更换样音' : '选择目标样音'}
                  </Button>
                  {data.target && !data.fromReference && (
                    <Button className="plain" onClick={() => profile(true)}>
                      清除音高档案
                    </Button>
                  )}
                </>
              )}
            </div>
            {shift != null && (
              <div className="trialTools pitchDecision">
                <strong>建议{label}</strong>
                <Button disabled={pitch === shift} onClick={() => apply(shift)}>
                  {pitch === shift ? '当前已使用' : '采用建议'}
                </Button>
              </div>
            )}
            <small>
              {seed
                ? '参考主录音前 12 秒。'
                : data.fromReference
                  ? '已采用音色库的参考录音。更换样音仅覆盖音高统计。'
                  : '分析样音前 20 秒，仅保存音高统计。'}
              {mixed && '混合音轨可能受乐器干扰。'}
              {shift != null && '伴奏保持原调，建议仅按八度调整。多音色试唱共用此设置。'}
            </small>
          </>
        )
      )}
    </section>
  )
}
