import { Pronunciation } from './Pronunciation'
import { ask } from '../components/Decision'
import { create } from 'zustand'
import { useCallback, useRef, useState, useLayoutEffect } from 'react'
import { Parameters, PerformanceBar, useTags, TagBar, issue } from './SpeechControls'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, Icon, Meter, ErrorView } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { api, choose, client, queue, refreshQueue, speech, when } from '../services/api'
import type { Profile, Speech, Take } from '../services/types'
import { available, family, options } from '../services/models'
import { changeModel, current, editor, flush, reuse, selectVoice, update } from '../stores/profiles'
import { go, notify, togglePanel } from '../stores/workspace'
import { change, stop } from './Queue'

const settings = () => go('home', { setupTab: 'speech' })
const usePreview = create(() => ({ pending: '', playing: '' }))
const clearRequest = () => usePreview.setState({ pending: '' })
const openOutput = (id: string) => api('tts/outputs/' + id + '/open', {})

export function GenerationPanel() {
  const { data: v } = useQuery(speech)
  const state = editor(),
    p = current(state)
  return (
    <div className="treeInside parameterSide">
      {v && p && (
        <Parameters
          v={v}
          p={p}
          voice={state.voice}
          update={update}
          onVoice={(id) => selectVoice(v, id)}
        />
      )}
    </div>
  )
}

function History() {
  const { pending, playing } = usePreview()
  const { data: v } = useQuery(speech),
    [query, search] = useState(''),
    [speaker, filter] = useState('')
  const [deleting, setDeleting] = useState('')
  async function removeTake(x: Take) {
    if (deleting || !(await ask(
      '将永久删除这条历史记录、生成音频及日志。已导出的副本不受影响。\n\n' +
        x.voiceName + ' · ' + when(x.id) + '\n' + x.text.slice(0, 100),
      { title: '删除生成结果？', accept: '删除文件' },
    ))) return
    setDeleting(x.id)
    try {
      await api('tts/outputs/' + x.id + '/delete', {})
      await client.cancelQueries(speech)
      client.setQueryData(speech.queryKey, (old) =>
        old ? { ...old, history: old.history.filter((item) => item.id !== x.id) } : old,
      )
      if (editor.getState().take === x.id) editor.setState({ take: '' })
      if (speaker && !client.getQueryData(speech.queryKey)?.history.some((t) => t.voiceName === speaker)) filter('')
      notify('已删除生成记录和文件')
    } catch (error) {
      notify(error instanceof Error ? error.message : '删除生成结果失败')
    } finally {
      setDeleting('')
    }
  }
  const selected = editor((s) => s.take)
  const take = v?.history.find((x) => x.id === selected)?.id || v?.history[0]?.id
  const rows =
    v?.history.filter(
      (x) =>
        (!speaker || x.voiceName === speaker) &&
        (x.text + x.voiceName).toLowerCase().includes(query.toLowerCase()),
    ) || []
  return (
    <div className="box" id="takes">
      <div className="line historyHead">
        <b>
          生成历史 <small>{rows.length} 条</small>
        </b>
        <Button
          icon="plus"
          aria-label="新建生成"
          className="plain"
          onClick={() => {
            editor.setState({ text: '', take: '' })
            document.getElementById('sText')?.focus()
          }}
        />
        <Choice
          label="筛选音色"
          value={speaker}
          onChange={filter}
          options={['', ...new Set(v?.history.map((x) => x.voiceName))].map((x) => [x, x || '全部音色'])}
        />
        <label className="takeSearch">
          <Icon name="scan" />
          <input
            id="takeSearch"
            aria-label="搜索生成历史"
            type="search"
            placeholder="搜索台词或音色"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
      </div>
      <nav id="takeList">
        {v &&
          rows.map((x) => {
            const active = x.id === playing
            const previewLabel = active ? '暂停试听' : pending === x.id ? '取消试听' : '快捷试听'
            return (
              <div key={x.id} className={take === x.id ? 'takeItem chosen' : 'takeItem'}>
                <button
                  className="takeDetails"
                  aria-current={take === x.id}
                  onClick={() => {
                    editor.setState({ take: x.id })
                    document.getElementById('ttsOutput')?.scrollIntoView({ block: 'nearest' })
                  }}
                >
                  <small className="line">
                    {when(x.id)} · {x.steps} 步 · 种子 {x.seed}
                    <span>{x.duration} 秒</span>
                  </small>
                  <b>{x.text}</b>
                </button>
                <div className="takeActions">
                  <small title={x.voiceName}>
                    <Icon name="sound" />
                    <span>{x.voiceName}</span>
                  </small>
                  <Button
                    icon={active || pending === x.id ? 'pause' : 'play'}
                    title={previewLabel}
                    aria-label={previewLabel}
                    aria-pressed={active}
                    onClick={() => {
                      editor.setState({ take: x.id })
                      usePreview.setState({ pending: pending === x.id ? '' : x.id })
                    }}
                  />
                  <Button
                    icon="copy"
                    aria-label="参数回填"
                    title="回填台词和参数"
                    onClick={() => {
                      reuse(v, x)
                      document.getElementById('sText')?.focus()
                      notify('已回填台词和参数')
                    }}
                  />
                  <Button
                    icon="folder"
                    aria-label="打开所在文件夹"
                    title="打开所在文件夹"
                    onClick={() => openOutput(x.id)}
                  />
                  <Button
                    icon="trash"
                    className="deleteTake"
                    title="删除生成结果和文件"
                    aria-label="删除生成结果和文件"
                    disabled={!!deleting}
                    onClick={() => void removeTake(x)}
                  />
                </div>
              </div>
            )
          })}
        {!rows.length && (
          <div className="emptyTakes">
            <Icon name="speak" />
            <p>{query || speaker ? '没有匹配的记录' : '还没有生成记录'}</p>
          </div>
        )}
      </nav>
    </div>
  )
}
function Output({ v, x }: { v: Speech; x: Take }) {
  const path = 'tts/outputs/' + x.id
  const toggleRequested = usePreview((s) => s.pending === x.id)
  const syncPlayback = useCallback(
    (playing: boolean) => usePreview.setState({ playing: playing ? x.id : '' }),
    [x.id],
  )
  useLayoutEffect(
    () => () => {
      usePreview.setState((s) => ({ playing: '', pending: s.pending === x.id ? '' : s.pending }))
    },
    [x.id],
  )
  return (
    <section className="box" id="ttsOutput">
      <div className="sectionhead">
        <div>
          输出{' '}
          <small>
            {x.voiceName} · 种子 {x.seed} · {x.steps} 步 · {x.duration} 秒{' '}
            {x.synthesisSeconds != null &&
              ' · ' +
                (x.reused ? '复用模型' : '首次加载') +
                ' · 合成 ' +
                x.synthesisSeconds.toFixed(2) +
                ' 秒'}
          </small>
        </div>
        <div className="actions">
          <Button
            icon="copy"
            onClick={() => {
              reuse(v, x)
              document.getElementById('sText')?.focus()
            }}
          >
            复用参数
          </Button>
          <Button icon="folder" aria-label="打开所在目录" onClick={() => openOutput(x.id)} />
          <Button
            icon="download"
            onClick={async () => {
              const folder = await choose('out')
              if (folder) notify((await api<{ path: string }>(path + '/export', { path: folder })).path)
            }}
          >
            导出音频
          </Button>
        </div>
      </div>
      <p>{x.text}</p>
      {x.spokenText && (
        <p>
          <small>实际读音 · {x.spokenText}</small>
        </p>
      )}
      <AudioPlayer
        key={x.id}
        path={'tts/audio/outputs/' + x.id}
        toggleRequested={toggleRequested}
        onToggleHandled={clearRequest}
        onPlayingChange={syncPlayback}
      />
    </section>
  )
}
function Editor({ v, p, voice }: { v: Speech; p: Profile; voice: string }) {
  const { text, batch } = editor()
  const tool = useRef<HTMLTextAreaElement>(null)
  const { data: q } = useQuery({ ...queue, enabled: false })
  const tags = useTags(v)
  const [preview, setPreview] = useState(false)
  useLayoutEffect(() => setPreview(false), [p.model])
  const latestTask = q?.recent?.[0]
  const failure =
    latestTask?.state === 'error' && ['preload', 'tts'].includes(latestTask.kind) ? latestTask : null
  const v5 = family(p.model) === 'v5',
    busy = q?.state === 'running',
    lines = batch
      ? text
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [text.trim()]
  const problem =
    lines.length > 200
      ? '每批最多 200 条'
      : lines
          .map((s, i) => {
            const hint = issue(s, v5 ? tags : [])
            return hint && (batch ? '第 ' + (i + 1) + ' 条 · ' : '') + hint
          })
          .find(Boolean)
  const setText = (value: string) => {
    setPreview(false)
    editor.setState({ text: value })
  }
  async function submit() {
    if (problem || !text.trim()) return notify(problem || '请输入台词')
    if (!v.paths[p.model]) return notify('请先配置所选模型')
    if (p.describe && !p.voiceCaption.trim()) return notify('请填写声音描述')
    if (p.seconds > 0 && p.seconds < 0.5) return notify('指定时长最短为 0.5 秒，填 0 时自动估算')
    const invalid = document.querySelector<HTMLInputElement>('#speechParameters input:invalid')
    if (invalid) {
      for (const panel of document.querySelectorAll<HTMLDetailsElement>('#speechParameters details'))
        if (panel.contains(invalid)) panel.open = true
      invalid.reportValidity()
      return
    }
    await flush()
    await api('tts/generate', {
      ...p,
      ...(batch ? { lines } : { text }),
      scale: p.seconds ? 1 : p.scale,
      ...(p.describe
        ? { profileVoice: voice, voice: '', references: [], cfgSpeaker: 5 }
        : { voice, voiceCaption: '', cfgVoice: 3 }),
    })
    editor.setState({ take: '' })
    await refreshQueue()
    if (batch || busy || q?.held || q?.waiting)
      notify('已加入 ' + lines.length + ' 条台词，可在标题栏查看队列')
  }
  return (
    <section className="box speechEditor">
      <div className="line editorTop">
        {v5 ? (
          <TagBar
            tags={tags}
            preview={preview}
            text={text}
            tool={() => tool.current}
            setText={setText}
          />
        ) : (
          <PerformanceBar style={p.style} onChange={(style) => update({ style })} />
        )}
        <div className="editorStatus">
          <button
            id="batchSpeech"
            aria-pressed={batch}
            onClick={() => editor.setState({ batch: !batch })}
          >
            逐行生成
          </button>
          <small id="sCount" className={problem ? 'tagWarning' : ''}>
            {problem || (batch ? lines.length + ' 条 · 每行最多 500 字' : text.length + ' / 500 字')}
          </small>
          {v5 && (
            <Button className="plain" id="previewTags" onClick={() => setPreview(!preview)}>
              {preview ? '编辑原文' : '标签预览'}
            </Button>
          )}
        </div>
      </div>
      {batch && <small>每个非空行单独生成，每批最多 200 条。所有台词沿用提交时的音色和参数。</small>}
      <textarea
        ref={tool}
        id="sText"
        aria-label="日语台词"
        hidden={preview}
        placeholder="输入日语台词，例如「今日はどんな一日だった？」"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {preview && (
        <div id="tagPreview" onClick={() => setPreview(false)}>
          {text.split(/(\[[^\]\n]+\]|<\/?[a-z]+>)/gi).map((s, i) => {
            if (!(i % 2)) return s
            const t = tags.find(
              (x) => !!x.scope === s.startsWith('<') && x.en === s.replace(/^<\/?|^\[|[>\]]$/g, ''),
            )
            return (
              <mark data-tag={t?.category} key={i}>
                {s.startsWith('</') ? '结束' : ''}
                {t?.zh || s}
              </mark>
            )
          })}
        </div>
      )}
      <div className="line synthActions">
        <Button
          id="exampleSpeech"
          onClick={async () => {
            if (!text || (await ask('用示例替换当前台词？')))
              setText(
                v5
                  ? '<soft>おはよう。</soft>[brief pause]今日はいい天気ですね。'
                  : 'おはよう。今日はいい天気ですね。',
              )
          }}
        >
          填入示例
        </Button>
        <Button className="plain" onClick={() => setText('')}>
          清空
        </Button>
        <small id="synthMessage" role="status">
          {busy
            ? q.msg + ' · 等待 ' + q.waiting + ' 条'
            : q?.held
              ? q.reason || '队列已暂停，请在标题栏继续队列'
              : failure?.msg || ''}
        </small>
        {!busy && !q?.held && failure && (
          <Button onClick={() => change('retry', failure.id)}>重试</Button>
        )}
        {busy && q.kind === 'tts' ? (
          <Button id="stopTts" disabled={q.cancelling} onClick={() => stop(q.id)}>
            停止生成
          </Button>
        ) : (
          !busy &&
          q?.resident && (
            <Button
              id="unloadTts"
              onClick={async () => {
                await api('tts/unload', {})
                await refreshQueue()
                notify('模型已释放')
              }}
            >
              释放模型
            </Button>
          )
        )}
        <small className="synthShortcut">Ctrl + Enter</small>
        <Button
          id="synthesize"
          className="primary"
          icon="speak"
          disabled={!available(v, p.model)}
          onClick={submit}
        >
          {batch ? '批量' : ''}
          {busy || q?.held || q?.waiting ? '加入队列' : batch ? '生成' : '生成语音'}
        </Button>
      </div>
      {busy && <Meter value={q.percent} label={q.msg} />}
    </section>
  )
}
function Preload({ model, ready }: { model: string; ready: boolean }) {
  const { data: q } = useQuery(queue)
  const loaded = q?.resident === model
  const active = q?.kind === 'preload' && q.model === model
  const pending = q?.pending?.find((item) => item.kind === 'preload' && item.model === model)
  return (
    <Button
      id="preloadModel"
      className={loaded ? 'loadedModel' : ''}
      title="提前加载基础模型，不生成音频。任务中心可查看进度或取消。"
      disabled={!ready || !!pending || active || loaded}
      onClick={async () => {
        await api('tasks/preload', { model })
        await refreshQueue()
        notify('已提交预加载，可在任务中心查看或取消')
      }}
    >
      {loaded
        ? '模型已驻留'
        : active
          ? '预加载中…'
          : pending?.state === 'paused'
            ? '预加载已暂停'
            : pending
              ? '预加载已排队'
              : '预加载模型'}
    </Button>
  )
}
export function Generation() {
  const { data: v, error } = useQuery(speech)
  const state = editor(),
    p = current(state)
  useLayoutEffect(() => {
    if (
      v &&
      (!p || state.primary !== v.model || (state.voice && !v.voices.some((x) => x.id === state.voice)))
    )
      selectVoice(v)
  }, [v, p, state.primary, state.voice])
  if (error) return <ErrorView error={error} />
  if (!v || !p) return <p>正在读取本地音色与模型…</p>
  const output = v.history.find((x) => x.id === state.take) || v.history[0]
  return (
    <div
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter' && !e.repeat && !e.nativeEvent.isComposing) {
          e.preventDefault()
          document.getElementById('synthesize')?.click()
        }
      }}
    >
      <header className="speechHead">
        <h1>生成</h1>
        <Choice
          label="基础模型"
          value={p.model}
          options={options(v)}
          onChange={(model) => changeModel(v, model)}
        />
        <Preload model={p.model} ready={available(v, p.model)} />
        <div className="actions">
          <Pronunciation source={state.text} options={{ ...p, voice: state.voice }} />
          <Button icon="panel" className="plain" onClick={togglePanel}>
            参数设置
          </Button>
          <Button icon="settings" className="plain" onClick={settings}>
            生成环境
          </Button>
        </div>
      </header>
      {!available(v, p.model) && (
        <section className="box banner">
          所选模型或运行环境待配置<Button onClick={settings}>去配置</Button>
        </section>
      )}
      <Editor v={v} p={p} voice={state.voice} />
      {output && <Output v={v} x={output} />}
      <History />
    </div>
  )
}
