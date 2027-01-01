import { clipLanguages, languageLabel, transcriptionLanguages } from '../services/dialogue'
import { available, preferredModel, isMultilingual } from '../services/models'
import { editor, selectVoice } from '../stores/profiles'
import { useState } from 'react'
import { api, invalidate, mediaUrl, client, endpoint, speech } from '../services/api'
import type { Clip, Detail, Voice } from '../services/types'
import { clean, go, notify, workspace } from '../stores/workspace'
import { SpeakerInput } from '../components/SpeakerInput'
import { Button, Choice, Numeric, Toggle } from '../components/ui'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { newTraining } from './TrainingProjects'
import { tracks } from '../services/tracks'

export function Review({
  job: j,
  action,
  focus,
}: {
  job: Detail
  action: (key: string, body?: Record<string, unknown>) => Promise<void>
  focus?: number
}) {
  const path = 'projects/' + j.uid
  const { dirty, previewTrack } = workspace()
  const [role, setRole] = useState(''),
    [group, setGroup] = useState(''),
    [query, search] = useState('')
  const [selected, setSelected] = useState(
    focus ?? j.rows.find((r) => r.asrSuggestion)?.id ?? j.rows[0]?.id,
  )
  const [retryLanguage, setRetryLanguage] = useState('auto')
  const [savedVoice, rememberVoice] = useState<{ key: string; id: string }>()
  const [saving, setSaving] = useState(false)
  const [edited, edit] = useState<Clip>()
  const [serial, bump] = useState(0)
  const [auto, setAuto] = useState(false),
    [play, setPlay] = useState(false)
  const [exported, setExported] = useState(j.clips)
  const roles = [...new Set(j.rows.map((r) => r.role || '未标角色'))]
  const list = j.rows.filter(
    (r) =>
      (!role || role === (r.role || '未标角色')) &&
      (!group || group === r.group || (group === '无自动警告' && !r.why.length)) &&
      [r.id, r.text, r.role, r.sub, r.note].join(' ').includes(query),
  )
  const clip = edited || j.rows.find((r) => r.id === selected) || list[0]
  const index = list.findIndex((r) => r.id === clip?.id)
  const offset = j.cfg.start
  const kind = tracks[previewTrack] && j.files.includes(previewTrack + '.wav') ? previewTrack : 'vox'
  async function choose(r?: Clip, autoplay = false) {
    if (!r || !(await clean())) {
      setAuto(false)
      return
    }
    edit(undefined)
    workspace.setState({ dirty: false })
    setPlay(autoplay)
    setSelected(r.id)
    setRetryLanguage('auto')
    bump((n) => n + 1)
    document.getElementById('row-' + r.id)?.scrollIntoView({ block: 'nearest' })
  }
  function patch(values: Partial<Clip>) {
    workspace.setState({ dirty: true })
    edit({ ...clip, ...values })
    setPlay(false)
  }
  async function save(advance = false, duplicate = false, suggestion?: 'adopt' | 'dismiss') {
    if (!Number.isFinite(clip.start) || !Number.isFinite(clip.end)) return notify('请填写起止时间')
    const next = list[index + 1]
    const r = await api<{ rows: Clip[]; id: number }>(path + '/save', {
      ...clip,
      ...(suggestion === 'adopt' && clip.asrSuggestion
        ? { text: clip.asrSuggestion.text, language: clip.asrSuggestion.language, adoptSuggestion: true }
        : {}),
      dismissSuggestion: suggestion === 'dismiss',
      decision: duplicate ? 'review' : clip.decision,
      duplicate,
    })
    client.setQueryData(endpoint<Detail>(path).queryKey, { ...j, rows: r.rows })
    workspace.setState({ dirty: false })
    choose(
      r.rows.find((x) => x.id === (advance && next ? next.id : r.id)),
      advance && !!next,
    )
    notify('修订已保存')
  }
  async function storeVoice(generate = false) {
    if (dirty) return notify('请先保存修订')
    const key = JSON.stringify([clip.id, clip.start, clip.end, clip.text, clip.language, clip.role])
    setSaving(true)
    try {
      async function addVoice() {
        const voice = await api<Voice>(path + '/clips/' + clip.id + '/voice', {})
        rememberVoice({ key, id: voice.id })
        await invalidate('tts/info')
        return voice
      }
      if (!generate) return notify('已存入音色库 · ' + (await addVoice()).name)
      let v = await client.fetchQuery(speech)
      const current = editor.getState().version
      const model = isMultilingual(current) && available(v, current) ? current : preferredModel(v)
      if (!available(v, model)) {
        await go('setup', { setupTab: 'speech', qwenSetup: true })
        return notify('请先配置多语种生成环境，再从审听页选择片段')
      }
      const existing = savedVoice?.key === key ? v.voices.find((x) => x.id === savedVoice.id) : undefined
      const voice = existing ?? (await addVoice())
      if (!existing) v = await client.fetchQuery(speech)
      if (!v.voices.some((x) => x.id === voice.id && x.defaultSample != null))
        return notify('未找到可用的参考录音，请在音色库检查')
      if (workspace.getState().page !== 'extract' || workspace.getState().project !== j.uid) return
      selectVoice(v, voice.id, model)
      editor.setState({ take: '' })
      await go('generate')
      notify('已选择参考音色 · ' + voice.name + '，请核对目标语言和待生成台词')
    } finally {
      setSaving(false)
    }
  }
  async function operate(k: 'export' | 'reveal') {
    if (dirty) return notify('请先保存修订')
    const result = await api<{ path: string }>(path + '/clips/' + clip.id + '/' + k, {})
    if (k === 'export') {
      setExported({ ...exported, [clip.id]: result.path })
      notify('已导出 · ' + result.path)
    }
  }
  const duration = j.media!.duration
  const start = clip?.start ?? 0,
    end = clip?.end ?? duration
  return (
    <>
      <section className="trackBox">
        <div className="actions">
          {Object.keys(tracks)
            .filter((k) => j.files.includes(k + '.wav'))
            .map((k) => (
              <button
                key={k}
                aria-pressed={k === kind}
                onClick={() => workspace.setState({ previewTrack: k })}
              >
                {tracks[k]}
              </button>
            ))}
          {clip && (
            <>
              <Button disabled={index <= 0} onClick={() => choose(list[index - 1], true)}>
                上一句
              </Button>
              <Button disabled={!list[index + 1]} onClick={() => choose(list[index + 1], true)}>
                下一句
              </Button>
              <button aria-pressed={auto} onClick={() => setAuto(!auto)}>
                连播
              </button>
            </>
          )}
        </div>
        {start >= 0 && end > start && end <= duration + 0.01 ? (
          <AudioPlayer
            key={kind + '-' + clip?.id + '-' + serial}
            path={path + '/' + kind}
            stream={mediaUrl(j.uid, kind)}
            peaks={path + '/peaks?kind=' + kind + '&start=' + start + '&end=' + end}
            start={start}
            end={end}
            auto={play}
            onEnd={() => {
              if (auto) choose(list[index + 1], true)
            }}
          />
        ) : (
          <p>请检查切点</p>
        )}
        <small>
          原片时间　{clock(start + offset)} — {clock(end + offset)}
        </small>
      </section>
      {!clip ? (
        <section className="panel">已保存音轨，可在项目目录中查看。</section>
      ) : (
        <>
          <div className="line stats">
            <small>
              显示 {list.length} / {j.rows.length} 句　·　训练候选{' '}
              {j.rows.filter((x) => x.group === '训练候选').length}
            </small>
            <div className="actions">
              {j.rows.some((r) => !r.text && !r.asrBlock) && (
                <Button onClick={() => action('fill')}>补转写</Button>
              )}
              <Button onClick={() => action('match')}>重新分析与比对</Button>
              {j.export && (
                <Button icon="folder" onClick={() => action('result')}>
                  导出目录
                </Button>
              )}
              {j.rows.some((r) => r.group === '训练候选') && (
                <Button
                  icon="training"
                  disabled={dirty}
                  title={dirty ? '请先保存修订' : '按角色导入已确认的训练候选'}
                  onClick={() => {
                    const accepted = j.rows.filter((r) => r.group === '训练候选')
                    const target = accepted.find((r) => r.role === (role || clip.role)) || accepted[0]
                    newTraining(j.uid, target.role)
                  }}
                >
                  创建训练项目
                </Button>
              )}
              <Button className="primary" onClick={() => action('export')}>
                导出素材
              </Button>
            </div>
          </div>
          <div className="review">
            <section className="panel">
              <div className="grid">
                <Choice
                  label="筛选角色"
                  value={role}
                  onChange={setRole}
                  options={[['', '全部角色'], ...roles.map((r) => [r, r] as [string, string])]}
                />
                <Choice
                  label="筛选分组"
                  value={group}
                  onChange={setGroup}
                  options={[
                    ['', '全部分组'],
                    ['待复核', '待复核'],
                    ['训练候选', '训练候选'],
                    ['不导出', '不导出'],
                    ['无自动警告', '无自动警告'],
                  ]}
                />
              </div>
              <input
                type="search"
                placeholder="搜索字幕、原文、角色或编号"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <div id="list">
                {list.map((r) => (
                  <button
                    id={'row-' + r.id}
                    key={r.id}
                    className={'row ' + (r.id === clip.id ? 'active' : '')}
                    onClick={() => choose(r, true)}
                  >
                    <em>{r.group}</em>
                    <b>{r.role || '未标角色'}</b>
                    <small>
                      #{r.id} · {clock(r.start + offset)} · {languageLabel(r.language)}
                      {r.asrSuggestion && ' · 有候选'}
                    </small>
                    <div>{r.text || r.sub || '未转写 · ' + (r.asrBlock || '可重试')}</div>
                  </button>
                ))}
                {!list.length && <p>没有匹配的片段</p>}
              </div>
            </section>
            <section id="editor" className="panel">
              <div className="sectionhead clipHead">
                <b>片段 #{clip.id}</b>
                <div className="actions">
                  <Button
                    id="clipVoice"
                    icon="mic"
                    disabled={saving || clip.overlap || clip.group === '不导出'}
                    onClick={() => storeVoice()}
                  >
                    存入音色库
                  </Button>
                  <Button
                    id="clipExport"
                    icon="download"
                    disabled={clip.group === '不导出'}
                    onClick={() => operate('export')}
                  >
                    导出本句
                  </Button>
                  <Button icon="folder" disabled={!exported[clip.id]} onClick={() => operate('reveal')}>
                    定位文件
                  </Button>
                </div>
              </div>
              <div className="line">
                <small>
                  有效语音 {clip.speech} 秒 · 边界 {clip.edges?.join(' / ')} dB
                </small>
                <Button
                  disabled={saving || clip.overlap || clip.group === '不导出'}
                  title="将本句人声与原文存入音色库，作为多语种生成的参考录音"
                  onClick={() => storeVoice(true)}
                >
                  用于多语种生成
                </Button>
              </div>
              <div className="grid">
                <Numeric
                  label="开始（原片秒）"
                  value={Math.round((start + offset) * 100) / 100}
                  max={duration + offset}
                  onChange={(t) => patch({ start: t - offset })}
                />
                <Numeric
                  label="结束（原片秒）"
                  value={Math.round((end + offset) * 100) / 100}
                  max={duration + offset}
                  onChange={(t) => patch({ end: t - offset })}
                />
              </div>
              <small>字幕　{clip.sub || '无'}</small>
              <div className="grid">
                <label>
                  原文语言
                  <Choice
                    label="原文语言"
                    options={clipLanguages}
                    value={clip.language ?? 'und'}
                    onChange={(language) => patch({ language, languageConfidence: null })}
                  />
                </label>
                {clip.languageConfidence != null && (
                  <small>语种置信度 {Math.round(clip.languageConfidence * 100)}%</small>
                )}
              </div>
              <label>
                台词原文
                <textarea
                  id="text"
                  rows={2}
                  value={clip.text}
                  onChange={(e) => patch({ text: e.target.value })}
                />
              </label>
              <small>
                {clip.asr?.[0]
                  ? '机器初稿　' + clip.asr[0]
                  : !clip.text
                    ? '未转写 · ' + (clip.asrBlock || '可补转写')
                    : ''}
              </small>
              {clip.asrSuggestion && (
                <div className="clipSuggestion">
                  <b>
                    转写候选 ·{' '}
                    {languageLabel(clip.asrSuggestion.language, clip.asrSuggestion.languageConfidence)}
                  </b>
                  <p>{clip.asrSuggestion.text}</p>
                  <div className="actions">
                    <Button disabled={dirty} onClick={() => save(false, false, 'dismiss')}>
                      保留原文
                    </Button>
                    <Button disabled={dirty} onClick={() => save(false, false, 'adopt')}>
                      采用并保存
                    </Button>
                  </div>
                </div>
              )}
              <details key={clip.id}>
                <summary>本句重转写</summary>
                <div className="grid">
                  <Choice
                    label="本句转写语言"
                    options={transcriptionLanguages}
                    value={retryLanguage}
                    onChange={setRetryLanguage}
                  />
                  <Button
                    disabled={dirty || !!clip.retryBlock}
                    onClick={() =>
                      action('clips/' + clip.id + '/transcribe', { language: retryLanguage })
                    }
                  >
                    重新转写本句
                  </Button>
                </div>
                <small>
                  {dirty ? '请先保存修订' : clip.retryBlock || '先生成候选，采用后才替换原文。'}
                </small>
              </details>
              <div className="grid">
                <SpeakerInput
                  value={clip.role}
                  options={roles.filter((k) => k !== '未标角色')}
                  onChange={(role) => patch({ role })}
                />
                <div>
                  分组
                  <Choice
                    label="分组"
                    value={clip.decision}
                    options={[
                      ['review', '待复核'],
                      ['accept', '确认用于训练'],
                      ['skip', '不导出'],
                    ]}
                    onChange={(decision) => patch({ decision })}
                  />
                </div>
              </div>
              <div className="checks">
                <Toggle
                  label="多人重叠"
                  value={clip.overlap}
                  onChange={(overlap) => patch({ overlap })}
                />
                <Toggle
                  label="作为角色参考句"
                  value={clip.reference}
                  onChange={(reference) => patch({ reference })}
                />
              </div>
              <input
                placeholder="备注"
                value={clip.note || ''}
                onChange={(e) => patch({ note: e.target.value })}
              />
              {clip.votes?.map((x, i) => (
                <small key={i}>
                  {i ? 'CAM++' : 'ERes2Net'}　{x.role} · 相似度 {x.score} · 分差 {x.gap} · 首尾{' '}
                  {x.ends.join(' / ')}
                </small>
              ))}
              {!!clip.why.length && <p className="warning">{clip.why.join(' · ')}</p>}
              <div className="actions">
                <Button onClick={() => save(false, true)}>另存片段</Button>
                <Button id="save" onClick={() => save()}>
                  保存
                </Button>
                <Button className="primary" onClick={() => save(true)}>
                  保存并下一句
                </Button>
              </div>
            </section>
          </div>
        </>
      )}
    </>
  )
}
