import { SectionTitle } from '../components/SectionTitle'
import { ask } from '../components/Decision'
import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, ErrorView, Icon } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { DirectoryPane } from '../components/DirectoryPane'
import { ContextMenu, type Point } from '../components/ContextMenu'
import { languageLabel } from '../services/dialogue'
import { go, notify, workspace } from '../stores/workspace'
import { editor, selectVoice } from '../stores/profiles'
import { api, choose, invalidate, generationSpeech, client, modelName, rvcInfo } from '../services/api'
import type { Voice, Speech, RvcModel, RvcData } from '../services/types'
import { fileName, RvcProfile, RvcEditor } from './RvcProfile'
import { coverInfo } from './CoverHome'
import { adapterModel, isMultilingual, preferredModel, available } from '../services/models'
import { Sheet, VoiceForm } from './VoiceForm'
import { RvcPackages } from './RvcPackages'

export const voiceType = (x: Voice) =>
  x.kind === 'audio'
    ? '参考音频'
    : (x.kind === 'embedding' ? '说话人嵌入 ' : 'LoRA ') + (x.base || '版本未知')
const baseNames: Record<string, string> = {
  'v5-small': 'V5 Small',
  'v4.1-small': 'V4.1 Small',
  'v4-large': 'V4 Large',
}
const baseTag = (x: Voice) => (x.kind !== 'audio' && x.base ? baseNames[x.base] || x.base : '')
const customTags = (x: Voice) =>
  (x.tags || []).filter((t) => !baseTag(x) || t.toLowerCase().replace(' ', '-') !== x.base.toLowerCase())
type RvcEntry = RvcModel & { kind: 'rvc'; id: string; builtin?: false }
type Entry = Voice | RvcEntry
const rvcId = (model: string) => 'rvc:' + model.toLowerCase()
const tagsOf = (x: Entry) =>
  x.kind === 'rvc' ? ['RVC'] : [baseTag(x), ...customTags(x)].filter(Boolean)
function subtitle(x: Entry) {
  if (x.kind === 'rvc') {
    const status = !x.exists ? '模型失效' : !x.indexOk ? '索引失效' : x.index ? '已关联索引' : '无索引'
    return status + (x.reference ? ' · 有录音' : '') + (x.preset ? ' · 有预设' : '')
  }
  const type = x.kind === 'audio' ? '参考音频' : x.kind === 'embedding' ? '说话人嵌入' : 'LoRA'
  return (
    type +
    (x.extraSamples?.length
      ? ' · ' + (1 + x.extraSamples.length) + ' 段'
      : x.duration
        ? ' · ' + x.duration + ' 秒'
        : '')
  )
}
const palettes = ['#157e72', '#536da9', '#93649d', '#bb6450', '#8d742e', '#526e86']
function Avatar({ voice }: { voice: Entry }) {
  const first = Array.from(voice.name)[0] || '音'
  return (
    <span
      className="voiceAvatar"
      style={{ background: palettes[first.codePointAt(0)! % palettes.length] }}
    >
      {first}
    </span>
  )
}
function toggle(list: string[] = [], key: string) {
  return list.includes(key) ? list.filter((t) => t !== key) : [...list, key]
}
function prefersMultilingual(v: Speech, x: Voice) {
  const selected = editor.getState().version
  return v.qwen?.ready && x.defaultSample != null && (
    isMultilingual(selected) || (!selected && v.qwen.active) ||
    (x.kind === 'audio' ? !v.ready : !adapterModel(v, x.base, v.model))
  )
}
async function generate(v: Speech, x: Voice, multilingual = false) {
  if (multilingual || prefersMultilingual(v, x)) {
    const selected = editor.getState().version
    selectVoice(v, x.id, isMultilingual(selected) && available(v, selected) ? selected : preferredModel(v))
    return go('generate')
  }
  const model = x.kind !== 'audio' ? adapterModel(v, x.base, v.model) : undefined
  if (x.kind !== 'audio' && !model) return notify('请先在生成环境配置 ' + (x.base || '匹配的基础模型'))
  selectVoice(v, x.id, model)
  await go('generate')
}

type Menu = Point & { voice?: Entry; sub?: boolean }
export function Library() {
  const picker = workspace((s) => s.coverPicker)
  const forSeed = picker?.engine === 'seed'
  const { data: cover } = useQuery({ ...coverInfo, enabled: forSeed, staleTime: 0 })
  const { data: v, error } = useQuery(generationSpeech)
  const { data: rvc, error: rvcError, refetch } = useQuery({ ...rvcInfo, staleTime: 0 })
  const [rvcEdit, editRvc] = useState<RvcModel>()
  const [packs, showPacks] = useState<string>()
  const rvcTags = useRef<HTMLDivElement>(null)
  const [source, setSource] = useState(() => workspace.getState().rvcSource)
  const [edit, setEdit] = useState<{ voice?: Voice; path?: string }>()
  const [picked, pick] = useState(() =>
      picker?.engine === 'rvc' ? rvcId(picker.value) : picker?.value || '',
    ),
    [query, search] = useState(''),
    [kind, filter] = useState<string>(() => picker?.engine || (workspace.getState().rvc ? 'rvc' : ''))
  const [menu, setMenu] = useState<Menu>(),
    [group, setGroup] = useState<{ voice?: Entry }>(),
    [name, rename] = useState(''),
    [failure, fail] = useState('')
  const [tag, setTag] = useState('')
  const [sample, setSample] = useState({ id: '', index: 0 })
  const models: RvcEntry[] = (rvc?.voices || []).map((x) => ({ ...x, kind: 'rvc', id: rvcId(x.model) }))
  const entries: Entry[] = [...(v?.voices || []), ...models]
  const list = entries.filter(
    (x) =>
      (!kind || kind === x.kind || (kind === 'seed' && !!cover?.voices[x.kind==='rvc' ? x.reference?.id || '' : x.id])) &&
      [
        x.name,
        ...(x.kind === 'rvc' ? [fileName(x.model), fileName(x.index), x.reference?.name, x.reference && '有录音'] : [x.note, x.base]),
        ...tagsOf(x),
        ...(x.groups || []),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const selected =
    list.find((x) => x.id === picked || (forSeed && x.kind==='rvc' && x.reference?.id === picked)) ||
    list[0]
  const showRvc = selected?.kind === 'rvc' || (!selected && kind === 'rvc' && !query)
  useEffect(() => {
    if (!picker || !picked || (picked !== selected?.id && !(forSeed && selected?.kind==='rvc' && selected.reference?.id===picked))) return
    document.querySelector('#voiceGrid [aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [picker, picked, selected?.id])
  useEffect(() => {
    workspace.setState({ rvc: showRvc })
  }, [showRvc])
  if (!v) return error ? <ErrorView error={error} /> : <p>正在加载音色…</p>
  const groups = [...new Set([...(v.voiceGroups || []), ...models.flatMap((x) => x.groups || [])])]
  const personal = list.filter((x) => !x.builtin)
  const sections = [...groups, ''].map((g) => ({
    g,
    builtin: false,
    voices: personal.filter((x) => (g ? x.groups?.includes(g) : !x.groups?.length)),
  }))
  const builtins = list.filter((x) => x.builtin)
  if (builtins.length) sections.push({ g: '内置', builtin: true, voices: builtins })
  const active = selected?.kind === 'rvc' ? undefined : selected
  const model = selected?.kind === 'rvc' ? selected : undefined
  const matched = active && active.kind !== 'audio' ? adapterModel(v, active.base, v.model) : undefined
  const samples = active?.duration
    ? [
        { name: active.sampleName || '参考音频', text: active.referenceText, duration: active.duration },
        ...(active.extraSamples || []),
      ]
    : []
  const index = active?.id === sample.id && samples[sample.index] ? sample.index : 0
  const current = menu?.voice
  function openMenu(e: MouseEvent, voice?: Entry) {
    if ((e.target as HTMLElement).closest('input,textarea')) return
    e.preventDefault()
    e.stopPropagation()
    if (voice) {
      pick(voice.id)
      setTag('')
    }
    setMenu({ x: e.clientX, y: e.clientY, voice })
  }
  function addGroup(voice?: Entry) {
    setMenu(undefined)
    setGroup({ voice })
    rename('')
    fail('')
  }
  function select(id: string) {
    pick(id)
    if (forSeed) void invalidate('cover/info')
    filter('')
    search('')
    setTag('')
    setEdit(undefined)
  }
  async function action(x: Voice, op: string, req: unknown = {}) {
    setMenu(undefined)
    if (
      op === 'archive' &&
      !(await ask(
        '「' + x.name + '」将移到本地归档目录。使用它的角色需要重新分配音色，原文件与录音会保留。',
        { title: '从音色库删除？', accept: '删除' },
      ))
    )
      return
    if (op === 'backup' || op === 'reference') {
      if (
        op === 'reference' &&
        x.duration &&
        !(await ask('替换「' + x.name + '」的参考音频并清空原参考文本？', { accept: '替换' }))
      )
        return
      const path = await choose(op === 'backup' ? 'out' : 'source')
      if (!path) return
      req = { path }
    }
    const result = await api<Voice & { path?: string }>('tts/voices/' + x.id + '/' + op, req)
    if (op === 'open') return
    if (op === 'backup') return notify('已备份到 ' + result.path)
    if (op === 'reference') client.removeQueries({ queryKey: ['audio', 'tts/audio/voices/' + x.id] })
    await invalidate('tts/info', 'cover/info')
    if (op === 'duplicate') {
      select(result.id)
      notify('已复制音色')
    }
    if (op === 'archive') {
      setTag('')
      notify('已移入归档目录')
    }
  }
  async function fromFile() {
    setMenu(undefined)
    const path = await choose('voice')
    if (path) setEdit({ path })
  }
  async function saveRvc(body: { model: string; remove?: boolean }) {
    const next = await api<RvcData>('rvc/voice', body)
    client.setQueryData(rvcInfo.queryKey, next)
    await invalidate('cover/info')
    editRvc(undefined)
    if (!body.remove) select(rvcId(body.model))
  }
  async function linkRvc() {
    setMenu(undefined)
    const path = await choose('rvcWeight')
    if (!path) return
    if (!/\.pth$/i.test(path)) return notify('请使用 RVC 推理模型（.pth）')
    const known = models.find((x) => x.id === rvcId(path))
    if (!known) return saveRvc({ model: path })
    select(known.id)
    editRvc(known)
  }
  async function removeRvc(x: RvcModel) {
    setMenu(undefined)
    if (await ask('从音色库移除「' + x.name + '」及其换声预设' + (x.reference?'和参考录音副本':'') + '？保留原始文件和换声历史。'))
      await saveRvc({ model: x.model, remove: true })
  }
  function openRvc(x: RvcModel) {
    setMenu(undefined)
    return api('rvc/open', { model: x.model })
  }
  async function changeGroup(x: Entry, g: string) {
    const groups = toggle(x.groups, g)
    if (x.kind !== 'rvc') return action(x, 'edit', { groups })
    setMenu(undefined)
    const next = await api<RvcData>('rvc/groups', { model: x.model, groups })
    client.setQueryData(rvcInfo.queryKey, next)
  }
  const addTag = async (x: Voice) => {
    const values = tag
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (values.length) {
      await action(x, 'edit', { tags: [...new Set([...(x.tags || []), ...values])] })
      setTag('')
    }
  }
  const newVoice = () => {
    setMenu(undefined)
    setEdit({})
  }
  return (
    <div className="voiceDesk">
      <DirectoryPane kind="voice" onContextMenu={openMenu}>
        <div className="line">
          <h2>音色目录</h2>
          <small>{list.length} 个音色</small>
          <Button
            icon="refresh"
            className="plain"
            aria-label="刷新音色目录"
            title="刷新音色目录"
            onClick={() => Promise.all([invalidate('tts/info'), refetch()])}
          />
          <Button
            icon="plus"
            className="plain"
            aria-label="添加分组"
            title="添加分组"
            onClick={() => addGroup()}
          />
        </div>
        <div className="librarySearch">
          <label className="bookSearch">
            <Icon name="scan" />
            <input
              type="search"
              aria-label="搜索音色"
              placeholder="搜索名称、标签或备注"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <Choice
            label="音色类型"
            options={[
              ['', '全部'],
              ['audio', '录音'],
              ['lora', 'LoRA'],
              ['embedding', '说话人嵌入'],
              ['rvc', 'RVC'],
              ...(forSeed ? [['seed', '可参考'] as [string, string]] : []),
            ]}
            value={kind}
            onChange={filter}
          />
        </div>
        <nav id="voiceGrid">
          {sections.map(({ g, voices, builtin }) =>
            ((query || kind) && !voices.length) ||
            (!g && !voices.length && (groups.length || builtins.length)) ? null : (
              <details key={(builtin ? 'builtin' : 'group:' + g) + ':' + kind + ':' + !!query} open>
                <summary>
                  {g || '未分组'} <small>{voices.length}</small>
                </summary>
                {voices.map((x) => (
                  <div
                    className="voiceCard"
                    key={x.id}
                    aria-current={selected?.id === x.id}
                    onContextMenu={(e) => openMenu(e, x)}
                  >
                    <button
                      className="voicePick"
                      aria-label={x.kind === 'rvc' ? x.name + ' · RVC · ' + subtitle(x) : undefined}
                      onClick={() => {
                        pick(x.id)
                        setTag('')
                      }}
                    >
                      <Avatar voice={x} />
                      <span>
                        <b title={x.name}>{x.name}</b>
                        <small title={x.kind === 'rvc' ? x.model : undefined}>{subtitle(x)}</small>
                      </span>
                    </button>
                    <button
                      className="plain moreVoice"
                      title="更多操作"
                      aria-label={x.name + ' 更多操作'}
                      onClick={(e) => openMenu(e, x)}
                    >
                      •••
                    </button>
                    {!!tagsOf(x).length && (
                      <div
                        className="voiceBadges"
                        onClick={() => {
                          pick(x.id)
                          setTag('')
                        }}
                      >
                        {tagsOf(x)
                          .slice(0, 3)
                          .map((t) => (
                            <span key={t}>{t}</span>
                          ))}
                        {tagsOf(x).length > 3 && <small>+{tagsOf(x).length - 3}</small>}
                      </div>
                    )}
                  </div>
                ))}
                {!voices.length && <small>{entries.length ? '暂无音色' : '尚未导入音色'}</small>}
              </details>
            ),
          )}
          {rvcError && <small role="alert">RVC 音色加载失败，请刷新目录</small>}
          {!list.length && (query || kind) && (
            <p>{showRvc ? (rvc ? '请关联本地 RVC 模型' : '正在读取 RVC 音色…') : '没有匹配的音色'}</p>
          )}
        </nav>
      </DirectoryPane>
      <div className="voiceDetail">
        <header>
          {picker ? (
            <Button icon="back" className="plain" onClick={() => go('cover')}>
              返回翻唱
            </Button>
          ) : (
            <SectionTitle english="Voices">音色库</SectionTitle>
          )}
          <div className="actions">
            <Button onClick={() => showPacks(model?.exists && model.indexOk ? model.model : '')}>RVC 音色包</Button>
            <Button icon="sound" onClick={linkRvc}>
              关联 RVC 模型
            </Button>
            <Button icon="folder" onClick={fromFile}>
              从文件导入
            </Button>
            <Button className="primary" icon="plus" onClick={newVoice}>
              新建音色
            </Button>
          </div>
        </header>
        {showRvc ? (
          rvc ? (
            <>
              {model && (
                <div className="voiceProfile">
                  <div className="profileHead">
                    <Avatar voice={model} />
                    <div>
                      <h2>{model.name}</h2>
                      <small title={model.model}>{fileName(model.model)}</small>
                      <small title={model.index}> · {fileName(model.index) || '未使用索引'}</small>
                      {model.training && <small> · {model.training.version} · {model.training.rate / 1000} kHz · 第 {model.training.epoch} 轮</small>}
                    </div>
                    <div className="actions">
                      <Button
                        icon="folder"
                        title={model.exists ? model.model : '模型文件已移走'}
                        disabled={!model.exists}
                        onClick={() => openRvc(model)}
                      >
                        打开所在位置
                      </Button>
                      <Button onClick={() => editRvc(model)}>编辑音色</Button>
                      <Button className="plain destructive" onClick={() => removeRvc(model)}>
                        移除
                      </Button>
                      {forSeed && picker ? (
                        <Button icon="mic" className="primary" disabled={!model.reference}
                          onClick={() => {
                            if (!model.reference) return
                            picker.apply(model.reference.id)
                            return go('cover')
                          }}>
                          用于翻唱
                        </Button>
                      ) : (
                        <Button
                          icon="mic"
                          className="primary"
                          disabled={!model.exists}
                          onClick={() => {
                            if (!picker) return go('cover', { startCoverModel: model.model })
                            picker.apply(model.model)
                            return go('cover')
                          }}
                        >
                          用于翻唱
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="voiceTags" ref={rvcTags}>
                    <b>标签</b>
                    <span className="plain">RVC</span>
                    <Button
                      icon="project"
                      onClick={() => {
                        const rect = rvcTags.current!.getBoundingClientRect()
                        setMenu({ x: rect.left, y: rect.bottom, voice: model, sub: true })
                      }}
                    >
                      分组{model.groups?.length ? ' · ' + model.groups.length : ''}
                    </Button>
                  </div>
                </div>
              )}
              <RvcProfile data={rvc} active={model} source={source} select={setSource} />
            </>
          ) : rvcError ? (
            <ErrorView error={rvcError} />
          ) : (
            <p>正在读取 RVC 音色…</p>
          )
        ) : !active ? (
          <div className="voiceWelcome">
            <span>
              <Icon name="mic" />
            </span>
            <h2>{query || kind ? '没有匹配的音色' : '添加第一个音色'}</h2>
            <p>
              {query || kind
                ? '试试其他名称或标签。'
                : '从一段单人对白开始，或导入已有的 LoRA 和音色备份。'}
            </p>
            {query || kind ? (
              <Button onClick={() => select('')}>清除筛选</Button>
            ) : (
              <div>
                <Button icon="sound" onClick={newVoice}>
                  添加参考录音
                </Button>
                <Button icon="project" onClick={fromFile}>
                  导入音色包
                </Button>
              </div>
            )}
          </div>
        ) : (
          <section key={active.id} className="voiceProfile">
            <div className="profileHead">
              <Avatar voice={active} />
              <div>
                <h2>{active.name}</h2>
                <small>
                  {voiceType(active)} ·{' '}
                  {active.builtin
                    ? '内置音色'
                    : active.id.slice(0, 4) +
                      '-' +
                      active.id.slice(4, 6) +
                      '-' +
                      active.id.slice(6, 8) +
                      ' 创建'}
                  {active.referenceLanguage && ' · ' + languageLabel(active.referenceLanguage)}
                </small>
              </div>
              <div className="actions">
                <Button
                  icon="folder"
                  aria-label="打开音色目录"
                  title="打开音色目录"
                  onClick={() => action(active, 'open')}
                />
                {!active.builtin && <Button onClick={() => setEdit({ voice: active })}>编辑</Button>}
                {!forSeed && active.referenceLanguage && v.qwen?.ready && !prefersMultilingual(v, active) && (
                  <Button onClick={() => generate(v, active, true)}>用于多语种生成</Button>
                )}
                {picker?.engine === 'seed' ? (
                  <Button
                    icon="mic"
                    className="primary"
                    disabled={!cover?.voices[active.id]}
                    title={cover?.voices[active.id] ? '选择主参考录音' : '此音色缺少主参考录音'}
                    onClick={() => {
                      picker.apply(active.id)
                      return go('cover')
                    }}
                  >
                    用于翻唱
                  </Button>
                ) : (
                  <Button icon="speak" className="primary" onClick={() => generate(v, active)}>
                    {active.referenceLanguage && prefersMultilingual(v, active) ? '用于多语种生成' : '用于生成'}
                  </Button>
                )}
              </div>
            </div>
            {active.note && <p>{active.note}</p>}
            {forSeed && (
              <div className="voiceNotice">
                {cover?.voices[active.id]
                  ? 'Seed-VC 使用主参考录音（参考 1）的前 12 秒。试听其他片段不会更换主参考录音。'
                  : '此音色缺少主参考录音，请添加录音或选择其他音色。'}
              </div>
            )}
            {!forSeed && active.base && active.kind !== 'audio' && (
              <div className="voiceNotice">
                {matched
                  ? '生成时使用 ' + modelName(matched)
                  : '尚未配置匹配的生成模型 · ' + active.base}
              </div>
            )}
            <div className="voiceTags">
              <b>标签</b>
              {baseTag(active) && (
                <span className="plain" title="根据底模自动添加">
                  {baseTag(active)}
                </span>
              )}
              {active.builtin ? (
                customTags(active).map((t) => (
                  <span className="plain" key={t}>
                    {t}
                  </span>
                ))
              ) : (
                <>
                  {customTags(active).map((t) => (
                    <Button
                      className="plain"
                      title={'移除标签 ' + t}
                      key={t}
                      onClick={() => action(active, 'edit', { tags: toggle(active.tags, t) })}
                    >
                      {t}
                      <Icon name="close" />
                    </Button>
                  ))}
                  <input
                    placeholder="添加标签"
                    aria-label="添加标签"
                    maxLength={32}
                    value={active.id === picked ? tag : ''}
                    onChange={(e) => {
                      pick(active.id)
                      setTag(e.target.value)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                        (e.currentTarget.nextElementSibling as HTMLButtonElement)?.click()
                    }}
                  />
                  <Button
                    icon="plus"
                    className="plain"
                    aria-label="确认添加标签"
                    disabled={!tag.trim() || active.id !== picked}
                    onClick={() => addTag(active)}
                  />
                </>
              )}
            </div>
            {active.kind === 'embedding' ? (
              <small>固定说话人嵌入 · 生成时无需参考录音</small>
            ) : (
              <>
                <div className="line refHead">
                  <h3>参考音频{samples.length > 1 && ' · ' + samples.length + ' 段'}</h3>
                  {!active.builtin && (!active.duration || active.kind === 'audio') && (
                    <Button className="plain" icon="folder" onClick={() => action(active, 'reference')}>
                      {active.duration ? '替换音频' : '添加音频'}
                    </Button>
                  )}
                </div>
                {samples.length > 1 && (
                  <div className="referenceList">
                    {samples.map((r, i) => (
                      <button
                        key={i}
                        type="button"
                        title={r.name + ' · ' + (r.text || '')}
                        aria-pressed={index === i}
                        onClick={() => setSample({ id: active.id, index: i })}
                      >
                        {'参考 ' + (i + 1)}
                        <small>{r.duration.toFixed(1)} 秒</small>
                      </button>
                    ))}
                  </div>
                )}
                {active.duration ? (
                  <AudioPlayer
                    key={active.id + ':' + (active.sampleRevision || '') + ':' + index}
                    path={'tts/audio/voices/' + active.id + (index ? '/' + index : '')}
                  />
                ) : (
                  <p>未附带试听录音，可单独添加。</p>
                )}
                <h3>参考文本{samples.length > 1 && <small>　{samples[index].name}</small>}</h3>
                <div className="voiceTranscript">
                  {samples[index]?.text || (!index && active.referenceText) || (
                    <small>暂无参考文本</small>
                  )}
                </div>
              </>
            )}
            <div className="voiceOps">
              {!active.builtin && (
                <Button
                  icon="project"
                  onClick={() =>
                    setMenu({
                      x: document.querySelector('.voiceOps')!.getBoundingClientRect().left,
                      y: document.querySelector('.voiceOps')!.getBoundingClientRect().top,
                      voice: active,
                      sub: true,
                    })
                  }
                >
                  分组{active.groups?.length ? ' · ' + active.groups.length : ''}
                </Button>
              )}
              {active.builtin && <small>内置音色只读，复制后可编辑</small>}
              <Button icon="copy" onClick={() => action(active, 'duplicate')}>
                复制一份
              </Button>
              <Button icon="download" onClick={() => action(active, 'backup')}>
                备份
              </Button>
              {!active.builtin && (
                <Button className="plain destructive" onClick={() => action(active, 'archive')}>
                  删除
                </Button>
              )}
            </div>
          </section>
        )}
      </div>
      {menu && (
        <ContextMenu point={menu} close={() => setMenu(undefined)}>
          {!current ? (
            <>
              <Button icon="plus" onClick={() => addGroup()}>
                添加分组
              </Button>
              <Button icon="file" onClick={fromFile}>
                从文件导入
              </Button>
              <Button icon="sound" onClick={linkRvc}>
                关联 RVC 模型
              </Button>
              <Button onClick={() => {setMenu(undefined); showPacks('')}}>RVC 音色包</Button>
              <Button icon="mic" onClick={newVoice}>
                新建音色
              </Button>
            </>
          ) : menu.sub ? (
            <>
              <small>添加到自定义分组</small>
              {groups.map((g) => (
                <Button
                  key={g}
                  aria-pressed={current.groups?.includes(g) || false}
                  icon={current.groups?.includes(g) ? 'check' : 'folder'}
                  onClick={() => changeGroup(current, g)}
                >
                  {g}
                </Button>
              ))}
              <Button icon="plus" onClick={() => addGroup(current)}>
                新建分组…
              </Button>
            </>
          ) : (
            <>
              {!current.builtin && (
                <Button icon="folder" onClick={() => setMenu({ ...menu, sub: true })}>
                  添加到自定义分组
                  <Icon name="next" />
                </Button>
              )}
              {current.kind === 'rvc' ? (
                <>
                  <Button disabled={!current.exists || !current.indexOk} onClick={() => {setMenu(undefined); showPacks(current.model)}}>导出音色包</Button>
                  <Button icon="folder" disabled={!current.exists} onClick={() => openRvc(current)}>
                    打开所在位置
                  </Button>
                  <Button
                    onClick={() => {
                      setMenu(undefined)
                      editRvc(current)
                    }}
                  >
                    编辑音色
                  </Button>
                  <Button className="destructive" icon="trash" onClick={() => removeRvc(current)}>
                    移除
                  </Button>
                </>
              ) : (
                <>
                  <Button icon="copy" onClick={() => action(current, 'duplicate')}>
                    复制一份
                  </Button>
                  <Button icon="download" onClick={() => action(current, 'backup')}>
                    备份
                  </Button>
                  {!current.builtin && (
                    <Button
                      className="destructive"
                      icon="trash"
                      onClick={() => action(current, 'archive')}
                    >
                      删除
                    </Button>
                  )}
                </>
              )}
            </>
          )}
        </ContextMenu>
      )}
      {rvcEdit && <RvcEditor voice={rvcEdit} save={saveRvc} close={() => editRvc(undefined)} />}
      {packs !== undefined && <RvcPackages models={models} initial={packs} close={() => showPacks(undefined)} select={value=>{filter('rvc');select(rvcId(value))}}/>}
      {edit && (
        <VoiceForm
          speech={v}
          item={edit.voice}
          sampleIndex={index}
          initial={edit.path}
          done={select}
          close={() => setEdit(undefined)}
        />
      )}
      {group && (
        <Sheet title="新建分组" close={() => setGroup(undefined)}>
          <label>
            分组名称
            <input maxLength={32} value={name} onChange={(e) => rename(e.target.value)} />
          </label>
          {failure && <div role="alert">{failure}</div>}
          <Button
            className="primary"
            disabled={!name.trim()}
            onClick={async () => {
              try {
                await api('tts/voice-groups', { name })
                if (group.voice) await changeGroup(group.voice, name.trim())
                if (group.voice?.kind === 'rvc' || !group.voice) await invalidate('tts/info')
                setGroup(undefined)
              } catch (e) {
                fail((e as Error).message)
              }
            }}
          >
            创建分组
          </Button>
        </Sheet>
      )}
    </div>
  )
}
