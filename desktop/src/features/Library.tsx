import { ask } from '../components/Decision'
import { useState, type MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice, ErrorView, Icon } from '../components/ui'
import { AudioPlayer } from '../components/AudioPlayer'
import { DirectoryPane } from '../components/DirectoryPane'
import { ContextMenu, type Point } from '../components/ContextMenu'
import { go, notify } from '../stores/workspace'
import { selectVoice } from '../stores/profiles'
import { api, choose, invalidate, speech, client, modelName } from '../services/api'
import type { Voice, Speech } from '../services/types'
import { adapterModel } from '../services/models'
import { Sheet, VoiceForm } from './VoiceForm'

export const voiceType = (x: Voice) =>
  x.kind === 'audio' ? '参考音频' : 'LoRA ' + (x.base || '版本未知')
const palettes = ['#157e72', '#536da9', '#93649d', '#bb6450', '#8d742e', '#526e86']
function Avatar({ voice }: { voice: Voice }) {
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
async function generate(v: Speech, x: Voice) {
  const model = x.kind === 'lora' ? adapterModel(v, x.base, v.model) : undefined
  if (x.kind === 'lora' && !model) return notify('请先在生成环境配置 ' + (x.base || '匹配的基础模型'))
  selectVoice(v, x.id, model)
  await go('generate')
}

type Menu = Point & { voice?: Voice; sub?: boolean }
export function Library() {
  const { data: v, error } = useQuery(speech)
  const [edit, setEdit] = useState<{ voice?: Voice; path?: string }>()
  const [picked, pick] = useState(''),
    [query, search] = useState(''),
    [kind, filter] = useState('')
  const [menu, setMenu] = useState<Menu>(),
    [group, setGroup] = useState<{ voice?: Voice }>(),
    [name, rename] = useState(''),
    [failure, fail] = useState('')
  const [tag, setTag] = useState('')
  const [sample, setSample] = useState({ id: '', index: 0 })
  if (!v) return error ? <ErrorView error={error} /> : <p>正在加载音色…</p>
  const list = v.voices.filter(
    (x) =>
      (!kind || kind === x.kind) &&
      [x.name, x.note, ...(x.tags || []), ...(x.groups || [])]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  const groups = v.voiceGroups || []
  const personal = list.filter((x) => !x.builtin)
  const sections = [...groups, ''].map((g) => ({
    g,
    builtin: false,
    voices: personal.filter((x) => (g ? x.groups?.includes(g) : !x.groups?.length)),
  }))
  const builtins = list.filter((x) => x.builtin)
  if (builtins.length) sections.push({ g: '内置', builtin: true, voices: builtins })
  const active = list.find((x) => x.id === picked) || list[0]
  const matched = active?.kind === 'lora' ? adapterModel(v, active.base, v.model) : undefined
  const samples = active?.duration
    ? [
        { name: active.sampleName || '参考音频', text: active.referenceText, duration: active.duration },
        ...(active.extraSamples || []),
      ]
    : []
  const index = active?.id === sample.id && samples[sample.index] ? sample.index : 0
  const current = menu?.voice
  function openMenu(e: MouseEvent, voice?: Voice) {
    if ((e.target as HTMLElement).closest('input,textarea')) return
    e.preventDefault()
    e.stopPropagation()
    if (voice) {
      pick(voice.id)
      setTag('')
    }
    setMenu({ x: e.clientX, y: e.clientY, voice })
  }
  function addGroup(voice?: Voice) {
    setMenu(undefined)
    setGroup({ voice })
    rename('')
    fail('')
  }
  function select(id: string) {
    pick(id)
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
    await invalidate('tts/info')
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
  const changeGroup = (x: Voice, g: string) => action(x, 'edit', { groups: toggle(x.groups, g) })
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
            ]}
            value={kind}
            onChange={filter}
          />
        </div>
        <nav id="voiceGrid">
          {sections.map(({ g, voices, builtin }) =>
            ((query || kind) && !voices.length) ||
            (!g && !voices.length && (groups.length || builtins.length)) ? null : (
              <details key={builtin ? 'builtin' : 'group:' + g} open>
                <summary>
                  {g || '未分组'} <small>{voices.length}</small>
                </summary>
                {voices.map((x) => (
                  <div
                    className="voiceCard"
                    key={x.id}
                    aria-current={active?.id === x.id}
                    onContextMenu={(e) => openMenu(e, x)}
                  >
                    <button
                      className="voicePick"
                      onClick={() => {
                        pick(x.id)
                        setTag('')
                      }}
                    >
                      <Avatar voice={x} />
                      <span>
                        <b title={x.name}>{x.name}</b>
                        <small>
                          {x.kind === 'audio' ? '参考音频' : 'LoRA'}
                          {x.extraSamples?.length
                            ? ' · ' + (1 + x.extraSamples.length) + ' 段'
                            : x.duration
                              ? ' · ' + x.duration + ' 秒'
                              : ''}
                        </small>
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
                    {!!x.tags?.length && (
                      <div
                        className="voiceBadges"
                        onClick={() => {
                          pick(x.id)
                          setTag('')
                        }}
                      >
                        {x.tags.slice(0, 3).map((t) => (
                          <span key={t}>{t}</span>
                        ))}
                        {x.tags.length > 3 && <small>+{x.tags.length - 3}</small>}
                      </div>
                    )}
                  </div>
                ))}
                {!voices.length && <small>{v.voices.length ? '暂无音色' : '尚未导入音色'}</small>}
              </details>
            ),
          )}
          {!list.length && (query || kind) && <p>没有匹配的音色</p>}
        </nav>
      </DirectoryPane>
      <div className="voiceDetail">
        <header>
          <h1>音色库</h1>
          <div className="actions">
            <Button icon="folder" onClick={fromFile}>
              从文件导入
            </Button>
            <Button className="primary" icon="plus" onClick={newVoice}>
              新建音色
            </Button>
          </div>
        </header>
        {!active ? (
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
                <Button icon="speak" className="primary" onClick={() => generate(v, active)}>
                  用于生成
                </Button>
              </div>
            </div>
            {active.note && <p>{active.note}</p>}
            {active.base && active.kind === 'lora' && (
              <div className="voiceNotice">
                {matched
                  ? '生成时使用 ' + modelName(matched)
                  : '尚未配置匹配的生成模型 · ' + active.base}
              </div>
            )}
            <div className="voiceTags">
              <b>标签</b>
              {active.builtin ? (
                active.tags?.map((t) => (
                  <span className="plain" key={t}>
                    {t}
                  </span>
                ))
              ) : (
                <>
                  {active.tags?.map((t) => (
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
              {samples[index]?.text || (!index && active.referenceText) || <small>暂无参考文本</small>}
            </div>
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
              <Button icon="copy" onClick={() => action(current, 'duplicate')}>
                复制一份
              </Button>
              <Button icon="download" onClick={() => action(current, 'backup')}>
                备份
              </Button>
              {!current.builtin && (
                <Button className="destructive" icon="trash" onClick={() => action(current, 'archive')}>
                  删除
                </Button>
              )}
            </>
          )}
        </ContextMenu>
      )}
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
                else await invalidate('tts/info')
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
