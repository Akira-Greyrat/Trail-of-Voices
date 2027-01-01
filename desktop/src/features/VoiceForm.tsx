import { AudioPlayer } from '../components/AudioPlayer'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, Choice } from '../components/ui'
import { api, choose, invalidate, size, modelName } from '../services/api'
import { adapterModel, matches } from '../services/models'
import type { Voice, Speech } from '../services/types'

type Adapter = {
  folder: string
  name: string
  base: string
  size: number
  valid: boolean
  references: { path: string; text: string; name?: string }[]
}
type Bundle = {
  kind: string
  choices: Adapter[]
  name: string
  tags: string[]
  note: string
  referenceText: string
  groups: string[]
}
export function Sheet({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    const root = document.getElementById('root')!
    root.inert = true
    panel.current?.querySelector<HTMLElement>('input,textarea')?.focus()
    return () => {
      root.inert = false
    }
  }, [])
  return createPortal(
    <div
      className="overlay voiceShade"
      onKeyDown={(e) => {
        if (
          e.key === 'Escape' &&
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          !document.querySelector('.rxMenu')
        )
          close()
      }}
    >
      <section ref={panel} role="dialog" aria-modal="true" aria-label={title} className="box voiceForm">
        <div className="sectionhead">
          <h2>{title}</h2>
          <Button className="plain" icon="close" aria-label="关闭" onClick={close} />
        </div>
        {children}
      </section>
    </div>,
    document.body,
  )
}

export function VoiceForm({
  item,
  initial,
  sampleIndex = 0,
  speech,
  done,
  close,
}: {
  item?: Voice
  initial?: string
  sampleIndex?: number
  speech: Speech
  done: (id: string) => void
  close: () => void
}) {
  const [name, setName] = useState(item?.name || ''),
    [note, setNote] = useState(item?.note || ''),
    [tags, setTags] = useState(item?.tags?.join('，') || ''),
    [texts, setTexts] = useState([
      item?.referenceText || '',
      ...(item?.extraSamples || []).map((s) => s.text),
    ]),
    [index, setIndex] = useState(item ? sampleIndex : 0)
  const [path, setPath] = useState(initial || ''),
    [pack, setPack] = useState<Bundle>(),
    [folder, setFolder] = useState('')
  const [error, fail] = useState(''),
    [busy, setBusy] = useState(false),
    [loading, load] = useState(false)
  const zip = /\.(zip|speaker\.safetensors)$/i.test(path),
    [dir, setDir] = useState(false)
  const candidate = pack?.choices.find((c) => c.folder === folder)
  const ref = candidate?.references[index]?.path
  function compatibility(c: Adapter) {
    if (!c.valid) return '缺少有效配置'
    if (!c.base) return '需核对版本'
    const matched = adapterModel(speech, c.base, speech.model)
    return matched ? '可用 · ' + modelName(matched) : '需配置基础模型'
  }
  function select(c: Adapter) {
    setFolder(c.folder)
    setName(c.name)
    setIndex(0)
    setTexts(c.references.length ? c.references.map((r) => r.text) : [''])
  }
  useEffect(() => {
    setPack(undefined)
    fail('')
    load(false)
    if (!path || item) return
    if (!zip && !dir) {
      setIndex(0)
      setTexts([''])
      setName(
        path
          .split(/[\\/]/)
          .pop()!
          .replace(/\.[^.]+$/, '')
          .slice(0, 90),
      )
      return
    }
    const ctl = new AbortController()
    load(true)
    const timer = setTimeout(async () => {
      try {
        const bundle = await api<Bundle>('tts/voice-package', { path }, ctl.signal)
        if (ctl.signal.aborted) return
        setPack(bundle)
        setNote(bundle.note)
        setTags(bundle.tags.join('，'))
        setIndex(0)
        setTexts([bundle.referenceText])
        setName(bundle.name)
        const valid = bundle.choices.filter((c) => c.valid)
        const c =
          valid.find((c) => c.base && matches(c.base, speech.model)) ||
          valid.find((c) => c.base && adapterModel(speech, c.base)) ||
          valid.find((c) => c.base.endsWith('-small')) ||
          valid[0]
        if (c) select(c)
        else if (bundle.kind === 'lora') fail('未找到有效的 LoRA 配置')
      } catch (e) {
        if (!ctl.signal.aborted) fail((e as Error).message)
      } finally {
        if (!ctl.signal.aborted) load(false)
      }
    }, 160)
    return () => {
      ctl.abort()
      clearTimeout(timer)
    }
  }, [path, dir, zip, speech.model, item])
  async function browse(isDir: boolean) {
    try {
      const value = await choose(isDir ? 'folder' : 'voice')
      if (value) {
        setDir(isDir)
        setPath(value)
      }
    } catch (e) {
      fail((e as Error).message)
    }
  }
  async function save() {
    setBusy(true)
    fail('')
    try {
      const result = await api<Voice>(item ? 'tts/voices/' + item.id + '/edit' : 'tts/voices', {
        name,
        note,
        tags: tags
          .split(/[,，、\n]/)
          .map((t) => t.trim())
          .filter(Boolean),
        referenceText: texts[0],
        referenceTexts: texts.length > 1 ? texts : undefined,
        path,
        kind: pack ? 'package' : 'audio',
        folder: candidate?.folder,
      })
      await invalidate('tts/info')
      done(result.id)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet
      title={item ? '编辑音色' : initial ? '从文件导入' : '新建音色'}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="importFields">
        {!item && (
          <>
            <div>
              <div className="sourceRow">
                <input
                  aria-label="本地文件路径"
                  placeholder="选择音视频、说话人嵌入或 ZIP 音色包"
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value.trim().replace(/^"|"$/g, ''))
                    setDir(false)
                  }}
                />
                <Button icon="file" onClick={() => browse(false)}>
                  浏览
                </Button>
                <Button icon="folder" onClick={() => browse(true)}>
                  LoRA 目录
                </Button>
              </div>
              <small>
                {loading
                  ? '正在识别音色包…'
                  : pack?.kind === 'embedding'
                    ? 'V5 Small · 说话人嵌入'
                  : pack?.kind === 'audio'
                    ? '音色备份 · 含参考音频'
                    : pack
                      ? '导入所选权重和全部参考音频。可逐段试听、校对台词。'
                      : '支持音视频、LoRA ZIP、.speaker.safetensors 和音色备份。'}
              </small>
            </div>
            {pack?.kind === 'lora' && (
              <>
                <div className="adapterList">
                  <b>选择 LoRA 权重</b>
                  {pack.choices.map((c) => (
                    <label key={c.folder} className="adapterOption">
                      <input
                        type="radio"
                        name="adapter"
                        disabled={!c.valid}
                        checked={candidate === c}
                        onChange={() => select(c)}
                      />
                      <span>
                        <b>{c.base || '版本未知'}</b> · {size(c.size)}
                        <small>{c.folder || '根目录'}</small>
                      </span>
                      <small>{compatibility(c)}</small>
                    </label>
                  ))}
                </div>
                {candidate && candidate.references.length > 0 && (
                  <div>
                    <b>参考音频 · {candidate.references.length} 段</b>
                    <Choice
                      label="参考音频"
                      value={index}
                      options={candidate.references.map((r, i) => [
                        i,
                        r.name || r.path.split('/').pop()!,
                      ])}
                      onChange={setIndex}
                    />
                    {ref && (
                      <AudioPlayer
                        key={path + folder + ref}
                        path="tts/voice-sample"
                        body={{ path, folder, reference: ref }}
                      />
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
        <div className="nameAndTags">
          <label>
            音色名称
            <input maxLength={90} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            标签
            <input
              value={tags}
              placeholder="用逗号分隔，如 日语，旁白"
              onChange={(e) => setTags(e.target.value)}
            />
          </label>
        </div>
        {item && texts.length > 1 && (
          <div className="referenceList">
            {texts.map((_, i) => (
              <button type="button" key={i} aria-pressed={index === i} onClick={() => setIndex(i)}>
                参考 {i + 1}
              </button>
            ))}
          </div>
        )}
        {(item || pack)?.kind !== 'embedding' && (
          <label>
            参考文本
            <textarea
              rows={2}
              maxLength={1000}
              value={texts[index] || ''}
              placeholder="与录音对应的台词，可选"
              onChange={(e) => setTexts(texts.map((s, i) => (i === index ? e.target.value : s)))}
            />
          </label>
        )}
        <label>
          备注
          <input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      <div className="importFooter">
        {error && <div role="alert">{error}</div>}
        <Button
          className="primary"
          disabled={
            busy ||
            loading ||
            (!item && (!path || ((zip || dir) && !pack) || (pack?.kind === 'lora' && !candidate))) ||
            !name.trim()
          }
          onClick={save}
        >
          {busy ? '正在保存…' : item ? '保存修改' : '导入音色'}
        </Button>
      </div>
    </Sheet>
  )
}
