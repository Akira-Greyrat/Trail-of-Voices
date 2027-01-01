import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button, Meter } from '../components/ui'
import { RvcControls, RvcPreset, useRvcParameters, defaults, conversionIssue } from './RvcControls'
import {
  api,
  choose,
  client,
  invalidate,
  queue,
  referenceAudio,
  refreshQueue,
  rvcInfo,
  when,
} from '../services/api'
import { ask } from '../components/Decision'
import { go, notify } from '../stores/workspace'
import { Sheet } from './VoiceForm'
import type { RvcData, RvcModel } from '../services/types'

export const fileName = (path: string) => path.split(/[\\/]/).pop() || ''

function ReferenceAudio({ voice }: { voice: RvcModel }) {
  const ref = voice.reference
  const [busy, setBusy] = useState(false)
  async function change(remove = false) {
    if (
      remove &&
      !(await ask('移除音色库中的参考录音副本？原文件、模型和索引都会保留。', { accept: '移除录音' }))
    )
      return
    const sample = remove ? undefined : await choose('pitchSample')
    if (!remove && !sample) return
    setBusy(true)
    try {
      const result = await api<RvcData>('rvc/reference', { model: voice.model, sample, remove })
      client.setQueryData(rvcInfo.queryKey, result)
      await invalidate('cover/info', 'cover/runs/pitch')
      notify(remove ? '参考录音已移除' : '参考录音已保存到音色库')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="box rvcReference" aria-label="RVC 参考录音">
      <div className="line">
        <h2>参考录音</h2>
        <div className="actions">
          {ref && (
            <Button className="plain" disabled={busy} onClick={() => change(true)}>
              移除录音
            </Button>
          )}
          <Button icon={ref ? 'file' : 'plus'} disabled={busy || !voice.exists} onClick={() => change()}>
            {busy ? '处理中…' : ref ? '更换录音' : '添加参考录音'}
          </Button>
        </div>
      </div>
      {ref ? (
        <>
          <p>
            {ref.automatic ? '训练自动选取' : ref.name} · {ref.duration.toFixed(2)} 秒 · 中位音高{' '}
            {ref.pitch.median} Hz
          </p>
          <AudioPlayer key={ref.revision} path={referenceAudio(ref.id, ref.revision)} />
        </>
      ) : (
        <small>
          可选。保存单人干声的前 20 秒，供试听、升降调建议和 Seed-VC 使用。RVC 换声无需参考录音。
        </small>
      )}
    </section>
  )
}

export function RvcProfile({
  data,
  active,
  source,
  select,
}: {
  data: RvcData
  active?: RvcModel
  source: string
  select: (path: string) => void
}) {
  const { data: q } = useQuery({ ...queue, enabled: false })
  const [result, show] = useState('')
  const { params, set } = useRvcParameters(active)
  const { missing } = data
  const history = data.history.filter((item) => item.engine !== 'seed')
  const take = history.find((t) => t.id === result) || history[0]
  const current = q?.kind === 'rvc' ? q : q?.pending?.find((item) => item.kind === 'rvc')
  const latest = q?.recent?.find((t) => t.kind === 'rvc')
  const reason =
    conversionIssue(missing, active, params) || (!source ? '请选择单人对白或已分离的干声' : '')
  async function convert() {
    if (reason || !active) return
    await api('rvc/convert', { ...params, source, model: active.model })
    show('')
    await refreshQueue()
    notify(q?.held ? '已加入队列，请继续队列' : '已加入换声队列')
  }

  return (
    <div className="rvcFlow">
      <div className="line">
        <div className="rvcStatus">
          <span className={!missing.length ? 'ready' : ''} />
          {missing.length
            ? '待配置 · ' + missing.join('、')
            : 'RVC 文件检查通过 · ' +
              (data.engine === 'fabric' ? 'Fabric' : 'NVIDIA 整合包') +
              ' · HuBERT + RMVPE'}
        </div>
        <Button onClick={() => go('setup', { setupTab: 'cover' })}>翻唱环境</Button>
      </div>
      {active && <ReferenceAudio key={active.model} voice={active} />}
      <section className="box">
        <div className="line">
          <h2>离线换声</h2>
          <Button
            icon="file"
            onClick={async () => {
              const path = await choose('source')
              if (path) select(path)
            }}
          >
            {source ? '更换音频' : '选择音频'}
          </Button>
        </div>
        <p title={source}>
          {fileName(source) || '使用单人对白或清唱录音。这里只转换人声，不分离伴奏。'}
        </p>
        <RvcControls active={active} params={params} set={set} />
        <RvcPreset active={active} params={params} set={set} />
        <div className="line">
          <small>{reason || '输出 WAV · 保留角色模型采样率'}</small>
          <div className="actions">
            <Button className="plain" onClick={() => set(defaults)}>
              恢复默认
            </Button>
            <Button className="primary" icon="sound" disabled={!!reason} onClick={convert}>
              开始换声
            </Button>
          </div>
        </div>
        {current ? (
          <div role="status">
            <p>
              {current.model} · {current.msg}
            </p>
            <Meter label="换声进度" value={current.percent} />
          </div>
        ) : (
          latest?.state === 'error' && <p role="alert">{latest.msg}</p>
        )}
      </section>
      {take && (
        <section className="box">
          <div className="line">
            <h2>换声结果</h2>
            <div className="actions">
              {take.stem !== 'backing' && (
                <Button
                  icon="sound"
                  onClick={() =>
                    go('cover', {
                      songId: take.songKey || '',
                      mixTake: take.id,
                    })
                  }
                >
                  用于翻唱混音
                </Button>
              )}
              <Button
                icon="folder"
                aria-label="打开换声结果目录"
                onClick={() => api('rvc/result/' + take.id, { open: true })}
              />
              <Button
                onClick={async () => {
                  const path = await choose('out')
                  if (path)
                    notify(
                      '已导出到 ' +
                        (await api<{ path: string }>('rvc/result/' + take.id, { path })).path,
                    )
                }}
              >
                导出 WAV
              </Button>
            </div>
          </div>
          <p>
            {take.source} · {take.name} · {take.pitch} 半音
            {take.correction ? ' · 校正 ' + take.correction + '%' : ''} · {take.rate / 1000} kHz ·{' '}
            {clock(take.duration)}
          </p>
          <AudioPlayer key={take.id} path={'rvc/audio/' + take.id} />
          {history.length > 1 && (
            <details>
              <summary>换声历史 · {history.length}</summary>
              {history.map((t) => (
                <Button
                  className="plain"
                  key={t.id}
                  aria-pressed={take.id === t.id}
                  onClick={() => show(t.id)}
                >
                  {when(t.id)} · {t.name} · {t.source} · {t.pitch} 半音
                </Button>
              ))}
            </details>
          )}
        </section>
      )}
    </div>
  )
}

export function RvcEditor({
  voice,
  close,
  save,
}: {
  voice: RvcModel
  close: () => void
  save: (value: RvcModel) => Promise<void>
}) {
  const [edit, setEdit] = useState(voice)
  return (
    <Sheet title="编辑 RVC 音色" close={close}>
      <div className="importFields">
        <label>
          音色名称
          <input
            value={edit.name}
            maxLength={90}
            onChange={(e) => setEdit({ ...edit, name: e.target.value })}
          />
        </label>
        <small style={{ overflowWrap: 'anywhere' }}>{edit.model}</small>
        <div className="actions">
          <Button
            icon="file"
            onClick={async () => {
              const index = await choose('coverIndex')
              if (index) setEdit({ ...edit, index })
            }}
          >
            选择检索索引
          </Button>
          {edit.index && <Button onClick={() => setEdit({ ...edit, index: '' })}>取消关联索引</Button>}
        </div>
        <small style={{ overflowWrap: 'anywhere' }}>
          {edit.index || '可选，仅使用与该模型匹配的 .index 文件。'}
        </small>
      </div>
      <div className="importFooter">
        <Button className="primary" disabled={!edit.name.trim()} onClick={() => save(edit)}>
          保存修改
        </Button>
      </div>
    </Sheet>
  )
}
