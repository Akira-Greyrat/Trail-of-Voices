import { ask } from '../components/Decision'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, ErrorView, Icon } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { go, notify } from '../stores/workspace'
import { selectVoice } from '../stores/profiles'
import { api, choose, invalidate, speech } from '../services/api'
import type { Voice } from '../services/types'
import { configure } from './Home'

export const voiceType = (x: Voice) => (x.kind === 'audio' ? '参考音频' : 'LoRA ' + x.base)
function Edit({ item, close }: { item: Partial<Voice>; close: () => void }) {
  const [name, setName] = useState(item.name || ''),
    [note, setNote] = useState(item.note || ''),
    [kind, setKind] = useState<string>(item.kind || 'audio'),
    [path, setPath] = useState('')
  async function save() {
    await api(item.id ? 'tts/voices/' + item.id + '/edit' : 'tts/voices', {
      name,
      note,
      kind: kind === 'zip' ? 'lora' : kind,
      path,
    })
    await invalidate('tts/info')
    close()
  }
  return (
    <div
      className="overlay"
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
    >
      <section className="box voiceForm" role="dialog" aria-modal="true">
        <div className="sectionhead">
          <b>{item.id ? '编辑音色' : '新建音色'}</b>
          <Button className="plain" icon="close" aria-label="关闭" onClick={close} />
        </div>
        {!item.id && (
          <>
            <Choice
              label="来源"
              options={[
                ['audio', '参考音频或视频'],
                ['lora', 'LoRA 文件夹'],
                ['zip', 'LoRA ZIP 包'],
              ]}
              value={kind}
              onChange={(v) => {
                setKind(v)
                setPath('')
              }}
            />
            <div className="line">
              <input
                value={path}
                aria-label="本地文件路径"
                placeholder="选择文件或填写本地路径"
                onChange={(e) => setPath(e.target.value)}
              />
              <Button
                icon="folder"
                onClick={async () => {
                  const p = await choose(
                    kind === 'audio' ? 'source' : kind === 'zip' ? 'adapter' : 'folder',
                  )
                  if (p) setPath(p)
                }}
              >
                浏览
              </Button>
            </div>
            <small>
              {kind === 'audio'
                ? '选择有权使用的清晰单人对白，取前 30 秒。'
                : '选择与基础模型版本匹配的 LoRA。'}
            </small>
          </>
        )}
        <label>
          音色名称
          <input autoFocus maxLength={90} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          备注
          <textarea value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </label>
        <Button className="primary" onClick={save}>
          {item.id ? '保存修改' : '导入音色'}
        </Button>
      </section>
    </div>
  )
}
export function Library() {
  const { data: v, error } = useQuery(speech)
  const [item, edit] = useState<Partial<Voice> | null>(null),
    [query, search] = useState(''),
    [filter, set] = useState(''),
    [audio, play] = useState('')
  if (!v) return error ? <ErrorView error={error} /> : <p>正在加载音色…</p>
  const list = v.voices.filter(
    (x) =>
      (!filter || filter === x.kind) &&
      (x.name + x.note).toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <>
      <header>
        <h1>音色库</h1>
        <Button className="primary" icon="plus" onClick={() => edit({})}>
          新建音色
        </Button>
      </header>
      <div className="voiceTools">
        <input
          type="search"
          placeholder="搜索音色名称或备注"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <Choice
          label="音色类型"
          options={[
            ['', '全部音色'],
            ['audio', '参考音频'],
            ['lora', 'LoRA'],
          ]}
          value={filter}
          onChange={set}
        />
        <small>共 {list.length} 个音色</small>
      </div>
      {audio && <AudioPlayer key={audio} path={'tts/audio/voices/' + audio} auto />}
      <div id="voiceGrid">
        {list.map((x) => {
          const action = (name: string) => api('tts/voices/' + x.id + '/' + name, {})
          return (
            <section className="box voiceCard" key={x.id}>
              <div className="voiceTop">
                <span className="voiceIcon">
                  <Icon name="mic" />
                </span>
                <div>
                  <b>{x.name}</b>
                  <small>
                    {voiceType(x)} · {x.duration} 秒
                  </small>
                </div>
                <Button
                  className="plain"
                  icon="folder"
                  aria-label="打开音色目录"
                  onClick={() => action('open')}
                />
              </div>
              <p>{x.note}</p>
              <div className="actions">
                <Button onClick={() => edit(x)}>编辑</Button>
                <Button
                  onClick={async () => {
                    if (await ask('移出「' + x.name + '」？原文件和生成历史会保留。')) {
                      await action('archive')
                      play('')
                      await invalidate('tts/info')
                    }
                  }}
                >
                  移出
                </Button>
                <Button disabled={!x.duration} onClick={() => play(audio === x.id ? '' : x.id)}>
                  {audio === x.id ? '收起' : '试听'}
                </Button>
                <Button
                  className="primary"
                  onClick={async () => {
                    let next = v
                    if (x.kind === 'lora' && x.base && x.base !== v.version + '-small') {
                      const alt = v.candidates.find((c) => c.version + '-small' === x.base)
                      if (!alt) return notify('请配置 ' + x.base + ' 环境')
                      if (!(await ask('切换至 ' + alt.path + '？'))) return
                      await configure('runtime', alt.path)
                      next = await api<typeof v>('tts/info')
                    }
                    selectVoice(next, x.id)
                    go('generate')
                  }}
                >
                  用于生成
                </Button>
              </div>
            </section>
          )
        })}
        {!list.length && (
          <section className="box emptyVoices">
            <Icon name="mic" />
            <h2>{query || filter ? '没有匹配的音色' : '添加第一个音色'}</h2>
            <p>导入参考音频、LoRA，或在分离提取中将单句存入音色库。</p>
          </section>
        )}
      </div>
      {item && <Edit item={item} close={() => edit(null)} />}
    </>
  )
}
