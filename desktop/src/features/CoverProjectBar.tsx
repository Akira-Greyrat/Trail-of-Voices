import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Choice } from '../components/ui'
import { ContextMenu, type Point } from '../components/ContextMenu'
import { clock } from '../components/AudioPlayer'
import { ask } from '../components/Decision'
import { api, choose, invalidate, when } from '../services/api'
import type { RvcResult } from '../services/types'
import { go, notify, setPanel, workspace } from '../stores/workspace'
import { activeMix, available, forgetHistory, protectedTakes, replaceMix } from './mixHistory'
import type { CoverProject, MixVersion } from './coverProjects'
import {
  coverProjects,
  coverStatus,
  flushProject,
  projectName,
  saveProject,
  savedProject,
} from './coverProjects'
import type { Song } from './SongSeparation'

export function NewCover({
  songs,
  selected,
  close,
}: {
  songs: Song[]
  selected?: Song
  close: () => void
}) {
  const { data } = useQuery(coverProjects)
  const available = songs.filter((s) => !data?.items[s.id])
  const [songId, setSong] = useState(selected?.id || '')
  const [name, edit] = useState('')
  const song = available.find((s) => s.id === songId) || available[0]
  function create() {
    if (!song) return
    void saveProject(song, { name: name.trim() || projectName(song) })
    workspace.setState({ songId: song.id, mixTake: '' })
    close()
  }
  return (
    <section className="panel newCover">
      <div className="sectionhead">
        <b>新建翻唱工程</b>
        <Button className="plain" onClick={close}>
          取消
        </Button>
      </div>
      {song ? (
        <div className="mixSources">
          <div>
            <b>使用已有分轨</b>
            <Choice
              label="工程分轨"
              value={song.id}
              options={available.map((s) => [s.id, s.source + ' · ' + when(s.id)])}
              onChange={setSong}
            />
          </div>
          <label>
            工程名称
            <input
              maxLength={90}
              value={name}
              placeholder={projectName(song)}
              onChange={(e) => edit(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) create()
              }}
            />
          </label>
        </div>
      ) : (
        <small>暂无未建工程的分轨，可先分离一首新歌。</small>
      )}
      <div className="mixHint">
        <small>每组分轨对应一个工程，各主唱版本分别保存混音。</small>
        <div className="actions">
          <Button onClick={() => go('extract', { extractMode: 'song', songId: '', mixTake: '' })}>
            分离新歌曲
          </Button>
          {song && (
            <Button className="primary" onClick={create}>
              创建工程
            </Button>
          )}
        </div>
      </div>
    </section>
  )
}

export function CoverProjectBar({ song, take }: { song: Song; take?: RvcResult }) {
  const { data } = useQuery(coverProjects)
  const project = data?.items[song.id]
  useEffect(() => {
    if (!project) return
    if (take && project.take !== take.id) void saveProject(song, { take: take.id })
    else if (data?.last !== song.id && (!project.take || take)) void saveProject(song, {})
  }, [project?.take, !!project, take?.id, song.id])
  const status = coverStatus((s) => s[song.id])
  const [draft, edit] = useState<string>()
  const sidebar = workspace((s) => s.panels.cover)
  const name = project?.name || projectName(song)
  return (
    <div className="projectBar">
      <div className="mixHint">
        <div className="projectTitle">
          {project ? (
            <input
              id="projectTitle"
              aria-label="修改工程名称"
              title={name}
              maxLength={90}
              value={draft ?? name}
              onChange={(e) => edit(e.target.value)}
              onBlur={(e) => {
                const next = e.currentTarget.value.trim()
                edit(undefined)
                if (next && next !== name) void saveProject(song, { name: next })
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  e.currentTarget.value = name
                  e.currentTarget.blur()
                }
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
          ) : (
            <b>{name}</b>
          )}
          <small role="status">
            {status === 'saving'
              ? '保存中…'
              : status === 'error'
                ? '未保存'
                : project
                  ? '已保存 · ' + when(project.updated)
                  : '调节混音后自动建工程'}
          </small>
        </div>
        {status === 'error' && <Button onClick={() => flushProject(song.id)}>重试保存</Button>}
        {!sidebar && (
          <Button icon="panel" onClick={() => setPanel('cover', true)}>
            工程管理
          </Button>
        )}
      </div>
    </div>
  )
}

function ProjectVersions({
  song,
  project,
  history,
  blocked,
  adding,
  add,
}: {
  song: Song
  project?: CoverProject
  history: RvcResult[]
  blocked: boolean
  adding: boolean
  add: (v: boolean) => void
}) {
  const live = activeMix((s) => (s.song === song.id ? s.mix : undefined))
  const versions = project?.versions ?? []
  const draft = project?.drafts[project.take]
  const current = live ?? (draft && project ? { take: project.take, draft } : undefined)
  const [editing, edit] = useState('')
  const [expanded, expand] = useState('')
  const [menu, show] = useState<Point & { version: MixVersion }>()
  const close = () => show(undefined)
  const canSave = current && available(current, history) && versions.length < 50
  function titleField(version?: MixVersion) {
    return (
      <input
        autoFocus
        key={version?.id ?? 'add'}
        aria-label={version ? '修改版本名称' : '新版本名称'}
        placeholder="输入版本名称"
        maxLength={60}
        defaultValue={version?.name ?? ''}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') e.currentTarget.value = ''
          if (e.key === 'Escape' || e.key === 'Enter') e.currentTarget.blur()
        }}
        onBlur={(e) => {
          const name = e.currentTarget.value.trim()
          if (version) {
            edit('')
            if (name && name !== version.name)
              void saveProject(song, { version: { action: 'rename', id: version.id, name } })
          } else {
            add(false)
            if (name && current && canSave)
              void saveProject(song, {
                take: current.take,
                draft: current.draft,
                version: { action: 'save', name },
              })
          }
        }}
      />
    )
  }
  async function remove(v: MixVersion) {
    close()
    if (
      await ask('仅移除「' + v.name + '」的版本记录，当前混音和音频文件都会保留。', {
        title: '删除工程版本？',
        accept: '删除版本',
      })
    )
      await saveProject(song, { version: { action: 'remove', id: v.id } })
  }
  function restore(version: MixVersion) {
    close()
    if (!available(version, history) || blocked) return
    replaceMix(song, current && available(current, history) ? current : undefined, version)
    workspace.setState({ songId: song.id, coverView: 'mix', coverStep: 'mix', coverHistory: undefined })
    notify('已载入「' + version.name + '」' + (current && available(current, history) ? '，可撤销' : ''))
  }
  return (
    <div className="versionPanel">
      <div className="versionHeading">
        <span>工程版本{versions.length ? ' · ' + versions.length : ''}</span>
        <Button
          className="plain"
          icon="plus"
          aria-label="保存当前版本"
          title={
            canSave
              ? '保存当前版本'
              : versions.length >= 50
                ? '已达到 50 个版本'
                : '请先打开混音调整并确认音频可用'
          }
          disabled={blocked || !canSave}
          onClick={() => add(true)}
        />
      </div>
      {adding && titleField()}
      {versions.map((v) => {
        const missing = !available(v, history)
        const name = history.find((h) => h.id === v.take)?.name
        return editing === v.id ? (
          titleField(v)
        ) : (
          <div
            key={v.id}
            className="versionItem"
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
              show({ x: e.clientX, y: e.clientY, version: v })
            }}
          >
            <button
              type="button"
              className="plain versionName"
              title={v.name}
              aria-expanded={expanded === v.id}
              onClick={() => expand(expanded === v.id ? '' : v.id)}
            >
              <span>{v.name}</span>
              <small>{when(v.created)}</small>
            </button>
            <button
              type="button"
              className="plain versionMore"
              aria-haspopup="dialog"
              aria-label={v.name + ' 版本操作'}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                show({ x: r.left, y: r.bottom, version: v })
              }}
            >
              •••
            </button>
            {expanded === v.id && (
              <div className="versionDetail">
                <small>
                  {missing
                    ? '请先恢复缺失的音频'
                    : name + ' · ' + v.draft.levels.voice + ' dB · ' + v.draft.format.toUpperCase()}
                </small>
                {!missing && (
                  <Button disabled={blocked} onClick={() => restore(v)}>
                    恢复此版本
                  </Button>
                )}
              </div>
            )}
          </div>
        )
      })}
      {menu && (
        <ContextMenu point={menu} close={close}>
          <Button
            icon="project"
            disabled={blocked || !available(menu.version, history)}
            onClick={() => restore(menu.version)}
          >
            恢复此版本
          </Button>
          <Button
            icon="edit"
            disabled={blocked}
            onClick={() => {
              edit(menu.version.id)
              close()
            }}
          >
            重命名
          </Button>
          <Button
            icon="trash"
            className="destructive"
            disabled={blocked}
            onClick={() => remove(menu.version)}
          >
            删除工程版本
          </Button>
        </ContextMenu>
      )}
    </div>
  )
}

export function CoverProjectEntry({
  song,
  history,
  selected,
  open,
}: {
  song: Song
  history: RvcResult[]
  selected: boolean
  open: () => void
}) {
  const [expanded, expand] = useState(false)
  const [menu, showMenu] = useState<Point>()
  const [cleanup, showCleanup] = useState(false)
  const [adding, add] = useState(false)
  const [editing, rename] = useState(false)
  const close = () => showMenu(undefined)
  const inEditor = workspace(
    (s) => s.coverView === 'mix' && ['voice', 'mix', 'export'].includes(s.coverStep),
  )
  const active = selected && inEditor
  useEffect(() => {
    if (!active) {
      expand(false)
      showCleanup(false)
      add(false)
    }
  }, [active])
  function toggle() {
    expand(!expanded)
    if (!expanded && !active) open()
  }
  const { data } = useQuery(coverProjects)
  const project = data?.items[song.id]
  const status = coverStatus((s) => s[song.id])
  const selectedTake = workspace((s) => s.mixTake)
  const inMix = activeMix((s) => s.song === song.id)
  const [picked, pick] = useState('')
  const busy = status === 'saving'
  const linked = expanded ? history.filter((t) => t.songKey === song.id) : []
  const used = new Set([selectedTake])
  if (expanded && cleanup) {
    for (const id of protectedTakes()) used.add(id)
    for (const t of history) {
      if (t.patch?.take) used.add(t.patch.take)
      if (t.ensembleTake) used.add(t.ensembleTake)
    }
    for (const entry of Object.values(data?.items ?? {})) {
      used.add(entry.take)
      for (const version of entry.versions ?? []) {
        used.add(version.take)
        if (version.draft.backingTake) used.add(version.draft.backingTake)
      }
      for (const [id, mix] of Object.entries(entry.drafts)) {
        used.add(id)
        if (mix.backingTake) used.add(mix.backingTake)
      }
    }
  }
  const unused = linked.filter((t) => !used.has(t.id))
  const candidate = unused.find((t) => t.id === picked) ?? unused[0]
  const label = (t: RvcResult) =>
    (t.stem === 'backing' ? '和声' : t.patch ? '局部' : '主唱') +
    ' · ' +
    t.name +
    ' · ' +
    when(t.id) +
    ':' +
    t.id.slice(13, 15)
  async function discard() {
    if (!candidate || !project) return
    if (
      !(await ask(
        '将永久删除「' + label(candidate) + '」的换声音频和生成记录。原曲、分轨和已采用的版本会保留。',
        { title: '清理未采用版本？', accept: '永久删除' },
      ))
    )
      return
    await api('cover/projects/' + song.id + '/discard', {
      revision: project.revision,
      take: candidate.id,
    })
    await invalidate('rvc/info')
    notify('已清理所选换声版本')
  }
  async function remove() {
    if (
      !project ||
      !(await ask(
        '将移除「' +
          project.name +
          '」和所有版本的混音设置。原曲、分轨、歌词、换声结果及已导出的文件都会保留。',
        { title: '删除翻唱工程？', accept: '删除工程' },
      ))
    )
      return
    await saveProject(song, { remove: true })
    if (!savedProject(song.id)) {
      forgetHistory(song.id)
      const state = workspace.getState()
      if (state.songId === song.id || state.songId === song.taskId)
        workspace.setState({
          songId: '',
          mixTake: '',
          ...(state.coverView === 'mix' && !['train', 'choose'].includes(state.coverStep)
            ? { coverStep: 'song' as const }
            : {}),
        })
      showCleanup(false)
      expand(false)
      notify('已删除工程，素材仍可在歌曲分轨中使用')
    }
  }
  const name = project?.name || song.source
  const backing = linked.filter((t) => t.stem === 'backing').length
  const blocked = busy || status === 'error'
  return (
    <div
      className="projectEntry"
      onContextMenu={(e) => {
        if ((e.target as Element).closest('input,[role=dialog]')) return
        e.preventDefault()
        showMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div className="projectRow" data-active={active}>
        {editing && project ? (
          <input
            autoFocus
            aria-label="重命名翻唱工程"
            maxLength={90}
            defaultValue={name}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => {
              const next = e.currentTarget.value.trim()
              rename(false)
              if (next && next !== name) void saveProject(song, { name: next })
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') e.currentTarget.value = name
              if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur()
            }}
          />
        ) : (
          <button
            className="songEntry"
            title={name}
            aria-current={active}
            aria-expanded={expanded}
            onClick={toggle}
          >
            <span className="projectCaret" aria-hidden="true" />
            <span>
              <b>{name}</b>
              <small>
                {project ? when(project.updated) : '未建工程'} · {clock(song.duration)}
              </small>
            </span>
          </button>
        )}
        <button
          className="plain projectMore"
          aria-label={name + ' 更多操作'}
          title="更多操作"
          aria-haspopup="dialog"
          aria-expanded={!!menu}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            showMenu({ x: r.left, y: r.bottom })
          }}
        >
          •••
        </button>
      </div>
      {expanded && (
        <section className="coverManage" aria-label={name + ' 工程详情'}>
          {song.missingFiles?.map(({ stem, take, label }) => (
            <Button
              key={stem || take}
              disabled={blocked}
              onClick={async () => {
                const source = await choose('source')
                if (
                  !source ||
                  !(await ask('校验后会将所选 WAV 复制回缺失位置，保留所选文件。', {
                    title: '恢复' + label + '？',
                    accept: '恢复文件',
                  }))
                )
                  return
                await api('cover/projects/' + song.id + '/relink', { source, stem, take })
                await invalidate(
                  'songs/info',
                  'rvc/info',
                  'cover-original',
                  'cover/source',
                  'lyrics/' + song.id,
                )
                notify('已恢复' + label)
              }}
            >
              恢复缺失的{label}
              {take && ' · ' + when(take)}
            </Button>
          ))}
          {(project || inMix) && !cleanup && (
            <ProjectVersions
              song={song}
              project={project}
              history={history}
              blocked={blocked}
              adding={adding}
              add={add}
            />
          )}
          <details className="projectFiles">
            <summary>工程素材</summary>
            <small title={song.sourcePath || song.source}>{song.source}</small>
            <small>
              {song.tracks.length} 条分轨 · {linked.length - backing} 版主唱 · {backing} 版和声
            </small>
            <small>{song.tracks.map((t) => t.label).join(' · ')}</small>
            {linked.map((t) => (
              <small key={t.id} title={label(t)}>
                {project?.take === t.id ? '✓ ' : ''}
                {t.stem === 'backing' ? '和声' : t.patch ? '局部' : '主唱'} · {t.name}
              </small>
            ))}
          </details>
          {cleanup && project && (
            <div className="coverCleanup">
              <div className="line">
                <b>清理未采用版本</b>
                <Button
                  className="plain"
                  icon="close"
                  aria-label="收起清理"
                  onClick={() => showCleanup(false)}
                />
              </div>
              {candidate ? (
                <>
                  <small>保留当前混音、工程版本、撤销记录和局部换声引用的音频。</small>
                  <Choice
                    label="未采用版本"
                    value={candidate.id}
                    options={unused.map((t) => [t.id, label(t)])}
                    onChange={pick}
                  />
                  <div className="actions">
                    <Button onClick={() => api('rvc/result/' + candidate.id, { open: true })}>
                      查看文件
                    </Button>
                    <Button disabled={busy || status === 'error'} onClick={discard}>
                      清理此版
                    </Button>
                  </div>
                </>
              ) : (
                <small>没有可清理的版本</small>
              )}
            </div>
          )}
        </section>
      )}
      {menu && (
        <ContextMenu point={menu} close={close}>
          <Button
            icon="project"
            onClick={() => {
              close()
              expand(true)
              open()
            }}
          >
            {project ? '打开工程' : '使用此分轨'}
          </Button>
          <Button
            icon="rows"
            onClick={() => {
              close()
              workspace.setState({ coverHistory: song.id })
            }}
          >
            查看本曲翻唱记录
          </Button>
          {project ? (
            <Button
              icon="edit"
              onClick={() => {
                close()
                rename(true)
              }}
            >
              重命名
            </Button>
          ) : (
            <Button
              icon="plus"
              onClick={() => {
                close()
                void saveProject(song, { name: projectName(song) })
                expand(true)
                open()
              }}
            >
              新建工程
            </Button>
          )}
          <Button
            icon="folder"
            onClick={() => {
              close()
              return api('songs/' + song.id + '/result', { open: true })
            }}
          >
            打开分轨目录
          </Button>
          {project && (
            <Button
              icon="download"
              disabled={blocked}
              onClick={async () => {
                close()
                const path = await choose('out')
                if (!path) return
                notify('正在打包分轨、歌词、换声和混音版本…')
                const result = await api<{ path: string }>('cover/projects/' + song.id + '/pack', {
                  path,
                  revision: project.revision,
                })
                notify('工程包已保存至 ' + result.path)
              }}
              title="包含分轨、换声、歌词和混音版本，不含原曲、模型和导出成品"
            >
              打包工程
            </Button>
          )}
          <Button
            icon="folder"
            disabled={blocked}
            onClick={async () => {
              close()
              const source = await choose('source')
              if (!source) return
              if (
                !(await ask(
                  '将原曲位置更新为 ' + source + '？已有分轨和混音将保留，请确认是同一首录音。',
                  { title: '重新关联原曲', accept: '确认关联' },
                ))
              )
                return
              await api('cover/projects/' + song.id + '/relink', { source })
              await invalidate('songs/info', 'cover-original', 'cover/source')
              notify('已重新关联原曲')
            }}
          >
            重新关联原曲
          </Button>
          {(project || inMix) && (
            <Button
              icon="plus"
              disabled={
                blocked ||
                (!inMix && !project?.drafts[project.take]) ||
                (project?.versions?.length ?? 0) >= 50
              }
              onClick={() => {
                close()
                if (!active) open()
                expand(true)
                showCleanup(false)
                add(true)
              }}
            >
              保存当前版本
            </Button>
          )}
          {project && (
            <>
              <Button
                icon="rows"
                onClick={() => {
                  close()
                  expand(true)
                  add(false)
                  showCleanup(true)
                }}
              >
                清理未采用版本
              </Button>
              {status === 'error' && (
                <Button
                  onClick={() => {
                    close()
                    return flushProject(song.id)
                  }}
                >
                  重试保存
                </Button>
              )}
              <Button
                icon="trash"
                className="destructive"
                disabled={blocked}
                onClick={() => {
                  close()
                  return remove()
                }}
              >
                删除工程
              </Button>
            </>
          )}
        </ContextMenu>
      )}
    </div>
  )
}
