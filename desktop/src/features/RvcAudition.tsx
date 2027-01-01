import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button, Choice, Meter, Toggle } from '../components/ui'
import { api, choose, endpoint, invalidate, queue, referenceAudio, refreshQueue } from '../services/api'
import { notify } from '../stores/workspace'
import type { RvcData, RvcModel } from '../services/types'
import { ComparisonPlayer } from './MixComparison'
import { change } from './Queue'
import { conversionIssue, defaults } from './RvcControls'

type Props = {
  source: string
  setSource: (path: string) => void
  model: RvcModel
  voices: RvcData
  reviewing: boolean
  onListen: () => void
  onAdopt: (model: string) => void
}

type Take = NonNullable<RvcData['auditions']>[number]

function TrainingHint({ model }: { model: RvcModel }) {
  const key = model.model.match(/[\\/](tov_\d{8}_\d{6}_\d{6})\.pth$/)?.[1]
  const { data } = useQuery({
    ...endpoint<{ hint?: { epoch: number; mel: number } }>('rvc/train/' + key + '/metrics'),
    enabled: !!key,
    staleTime: 0,
  })
  const hint = data?.hint
  return (
    <small className="rvcDetails">
      {hint && model.epochs?.includes(hint.epoch)
        ? '训练初选 · 第 ' + hint.epoch + ' 轮的近期梅尔频谱损失较低（' + hint.mel + '）。'
        : ''}
      用同一段干声对比后，将根据实际换声结果推荐轮次。
    </small>
  )
}

function Ranking({ take, model }: { take: Take; model: RvcModel }) {
  const report = take.ranking
  if (!report) return null
  const stale = report.reference && report.reference !== model.reference?.revision
  const title = {
    ok: '推荐试听 · 第 ' + report.epoch + ' 轮',
    short: '有效人声太短，请换一段清晰的干声再对比',
    similar: '各轮表现接近，建议切换试听后选择',
    weak: '各轮都有较多异常，建议检查干声和升降调',
    failed: '自动评估未完成，仍可切换试听',
  }[report.status]
  return (
    <div className="epochRanking">
      <b>
        {stale
          ? '参考录音已更换，请重新对比'
          : report.epoch && !model.epochs?.includes(report.epoch)
            ? '推荐版本已移走，仍可试听缓存'
            : title}
      </b>
      {!!report.rows?.length && (
        <>
          <small>
            {report.reference
              ? '综合参考音色相似度、音高和异常时长。相似度为声纹余弦值。'
              : '未获得可比的参考声纹，仅比较音高和异常时长。'}
            结论仅针对本段试音。
          </small>
          <details>
            <summary>查看各轮检测结果</summary>
            <table>
              <thead>
                <tr>
                  <th>轮次</th>
                  {report.reference && <th>相似度</th>}
                  <th>音高保持</th>
                  <th>疑似异常</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={row.epoch} data-best={!stale && report.epoch === row.epoch}>
                    <td>第 {row.epoch} 轮</td>
                    {report.reference && <td>{row.similarity?.toFixed(3) ?? '—'}</td>}
                    <td>{row.coverage}%</td>
                    <td>{row.issues ? row.issues + ' 处 · ' + row.seconds + ' 秒' : '未检出'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <small>音高保持表示扣除设定升降调后，偏差在 2.5 个半音内的原声有声帧占比。</small>
          </details>
        </>
      )}
    </div>
  )
}

function AuditionPlayer({ take, model, onAdopt }: Pick<Props, 'model' | 'onAdopt'> & { take: Take }) {
  const epochs = take.epochs
  const ranking = take.ranking
  const recommended =
    ranking?.epoch &&
    model.epochs?.includes(ranking.epoch) &&
    (!ranking.reference || ranking.reference === model.reference?.revision)
      ? ranking.epoch
      : undefined
  const initial = Math.max(0, recommended && epochs ? epochs.indexOf(recommended) : 0)
  const [side, setSide] = useState(initial)
  const selected = epochs?.[side]
  const labels = epochs && [
    ...epochs.map(
      (n, i) => (n === recommended ? '推荐 · ' : i === 0 ? '最终 · ' : '') + '第 ' + n + ' 轮',
    ),
    '原声',
  ]
  async function adopt() {
    const { model: path } = await api<{ model: string }>('rvc/epoch', {
      model: model.model,
      epoch: selected,
    })
    await invalidate('rvc/info', 'cover/info')
    onAdopt(path)
    notify('已选用第 ' + selected + ' 轮，最终版仍在音色库中')
  }
  return (
    <div className="mixComparison">
      {epochs && <Ranking take={take} model={model} />}
      <ComparisonPlayer
        initialSide={initial}
        trial={'rvc/audition/' + take.id}
        start={0}
        labels={labels || undefined}
        onSelect={setSide}
      />
      {epochs && (
        <div className="mixHint">
          <small>
            {side === 0
              ? '最终版已入库。切换到中间版本可单独保存。'
              : !selected
                ? '原声仅用于对比。'
                : !model.epochs?.includes(selected)
                  ? '该轮权重已移走，仍可试听缓存。'
                  : '选用后将保留最终版，并沿用同一份索引和音色设置。'}
          </small>
          {side > 0 && selected && model.epochs?.includes(selected) && (
            <Button className="primary" onClick={adopt}>
              选用第 {selected} 轮并入库
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

export function RvcAudition({ source, setSource, model, voices, reviewing, onListen, onAdopt }: Props) {
  const { data: q } = useQuery({ ...queue, enabled: false })
  const [watch, setWatch] = useState('')
  const [pick, setPick] = useState('')
  const [compare, setCompare] = useState(true)
  const [listen, setListen] = useState<'source' | 'reference' | 'result'>('result')
  const live = [q, ...(q?.pending ?? [])].find((item) => item?.audition)
  const failed = q?.recent?.find((item) => item.id === watch && item.state === 'error')
  const results = (voices.auditions ?? []).filter((r) => r.model === model.model)
  const result = results.find((r) => r.id === pick) ?? results[0]
  const issue = conversionIssue(voices.missing, model, model.preset ?? defaults)
  const ref = model.reference
  const show = (target: typeof listen) => {
    onListen()
    setListen(target)
  }

  async function audition() {
    const task = await api<{ accepted: string[] }>('rvc/convert', {
      model: model.model,
      source,
      audition: true,
      compareEpochs: !!model.epochs && compare,
    })
    setWatch(task.accepted[0])
    setPick('')
    show('result')
    await refreshQueue()
  }

  return (
    <section aria-label="音色试音" className="rvcAudition">
      <div className="mixHint">
        <b>音色试音</b>
        <small>用另一位说话人的单人干声对比换声效果，取前 12 秒。可跳过。</small>
        {ref && (
          <Button
            className="plain"
            onClick={() => show(listen === 'reference' && !reviewing ? 'result' : 'reference')}
          >
            {listen === 'reference' && !reviewing ? '收起参考录音' : '试听参考录音'}
          </Button>
        )}
      </div>
      {model.epochs && (
        <Toggle
          label={'同段对比第 ' + [...model.epochs].sort((a, b) => a - b).join('、') + ' 轮（依次换声）'}
          value={compare}
          onChange={setCompare}
        />
      )}
      {model.epochs && compare && !result?.ranking && <TrainingHint model={model} />}
      <div className="mixHint">
        <Button
          icon="folder"
          onClick={async () => {
            const path = await choose('source')
            if (path) {
              setSource(path)
              show('source')
            }
          }}
        >
          {source ? '更换干声' : '选择试音干声'}
        </Button>
        <small title={source}>
          {source ? source.split(/[\\/]/).pop() : '至少 1 秒，使用当前音色的换声参数'}
        </small>
        {source && (
          <Button
            className="plain"
            onClick={() => show(listen === 'source' && !reviewing ? 'result' : 'source')}
          >
            {listen === 'source' && !reviewing ? '收起原声' : '试听原声'}
          </Button>
        )}
        <Button disabled={!source || !!issue || !!live} onClick={audition}>
          {model.epochs && compare ? '开始轮次对比' : '开始试音'}
        </Button>
      </div>
      {issue && <small role="alert">{issue}</small>}
      {live && (
        <div className="mixHint">
          <small role="status">
            {live.model} · {live.text} · {live.msg}
          </small>
          {live.state === 'running' && <Meter label="试音进度" value={live.percent} />}
          {live.state === 'paused' && (
            <Button onClick={() => change('resume', live.id)}>继续试音</Button>
          )}
          {live.state === 'queued' && q?.held && (
            <Button onClick={() => change('continue')}>继续队列</Button>
          )}
        </div>
      )}
      {!live && failed && (
        <small role="alert">
          {failed.model} · {failed.msg}
        </small>
      )}
      {!reviewing && listen === 'source' && source && (
        <AudioPlayer key={source} path="preview" body={{ source, track: 0, start: 0 }} auto />
      )}
      {!reviewing && listen === 'reference' && ref && (
        <AudioPlayer key={ref.revision} path={referenceAudio(ref.id, ref.revision)} auto />
      )}
      {result && (
        <div className="mixHint">
          <small>试音记录 · 全部音色共保留最近 5 次</small>
          <Choice
            label="试音记录"
            value={result.id}
            options={results.map((r) => [
              r.id,
              (r.epochs ? '轮次对比 · ' : '') +
                r.source +
                ' · ' +
                clock(r.duration) +
                ' · ' +
                r.id.slice(9, 15).replace(/(..)(..)(..)/, '$1:$2:$3'),
            ])}
            onChange={(id) => {
              setPick(id)
              show('result')
            }}
          />
          {(reviewing || listen !== 'result') && (
            <Button onClick={() => show('result')}>查看对比</Button>
          )}
        </div>
      )}
      {!reviewing && listen === 'result' && result && (
        <AuditionPlayer key={result.id} take={result} model={model} onAdopt={onAdopt} />
      )}
    </section>
  )
}
