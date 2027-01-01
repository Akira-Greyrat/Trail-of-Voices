import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button, Choice, Numeric } from '../components/ui'
import { ContextMenu, type Point } from '../components/ContextMenu'
import { api } from '../services/api'
import type { RvcData, RvcResult } from '../services/types'
import { coverInfo } from './CoverHome'

type Row = NonNullable<RvcResult['segments']>[number]
type Chorus = NonNullable<Row['chorus']>
type Scan = { segments: Row[]; count: number; lyrics: boolean }
type Group = { voice: string; pitch: number }
const letter = (index: number) => '歌手 ' + 'ABCD'[index]
const blank = () => ({ voice: '', pitch: 0 })

export function SingerTurns({
  hasBacking,
  song,
  stem,
  voices,
  submit,
  pending,
}: {
  hasBacking: boolean
  song: string
  stem: string
  voices: RvcData
  submit: (plan: object) => void
  pending: boolean
}) {
  const { data: env } = useQuery(coverInfo)
  const [count, chooseCount] = useState(0)
  const [groups, setGroups] = useState<Group[]>([])
  const [rows, setRows] = useState<Row[]>([])
  const [listen, play] = useState<number>()
  const [preview, hear] = useState<{ start: number; end: number; stem: string }>()
  const [menu, show] = useState<Point & { index: number }>()
  const [editor, edit] = useState<{ index: number; layer: Chorus }>()
  const close = () => show(undefined)
  function stop() {
    play(undefined)
    hear(undefined)
  }
  const [filter, reviewOnly] = useState(false)
  const [description, describe] = useState('')
  const previous = voices.history.find(
    (t) => t.songKey === song && t.stem === stem && t.singers && t.segments?.length,
  )
  const scan = useMutation({
    mutationFn: () => api<Scan>('cover/projects/' + song + '/singers', { stem, count }),
    onSuccess(data) {
      setGroups(Array.from({ length: data.count }, (_, i) => groups[i] ?? blank()))
      setRows(data.segments)
      stop()
      edit(undefined)
      reviewOnly(false)
      describe(data.lyrics ? '按歌词和声纹分析' : '按停顿和声纹分析')
    },
  })
  function restore(t: RvcResult) {
    const segments = t.segments!
    setRows(segments)
    setGroups(
      Array.from(
        { length: Math.max(...segments.flatMap((r) => [r.group, ...(r.chorus?.groups ?? [])])) + 1 },
        (_, i) => {
          const g = t.singers![i]
          return g && (g.model || g.reference)
            ? { voice: g.reference ? 'seed:' + g.reference : 'rvc:' + g.model, pitch: g.pitch }
            : blank()
        },
      ),
    )
    describe('已载入上次制作的分组')
    stop()
    edit(undefined)
    reviewOnly(false)
  }
  const choices: [string, string][] = []
  if (!voices.missing.length)
    for (const v of voices.voices) if (v.exists) choices.push(['rvc:' + v.model, 'RVC · ' + v.name])
  if (env && !env.seedMissing.length)
    for (const [id, name] of Object.entries(env.voices))
      choices.push(['seed:' + id, 'Seed-VC · ' + name])
  const uncertain = rows.filter((r) => r.review).length
  const active = listen === undefined ? undefined : rows[listen]
  const used = groups.map(
    (_, i) => rows.filter((row) => row.group === i || row.chorus?.groups.includes(i)).length,
  )
  const missing = groups.findIndex((g, i) => used[i] && !choices.some((v) => v[0] === g.voice))
  const reason = editor
    ? '请先应用或取消合唱设置'
    : rows.some((r) => r.chorus?.source === 'backing' && !hasBacking)
      ? '缺少原和声，请更改合唱方式'
      : uncertain
        ? '还有 ' + uncertain + ' 段需要确认'
        : !used.some(Boolean)
          ? '请至少分配一段人声'
          : missing >= 0
            ? '请为' + letter(missing) + '选择目标音色'
            : ''
  function update(i: number, patch: Partial<Group>) {
    setGroups(groups.map((v, n) => (n === i ? { ...v, ...patch } : v)))
  }
  function assign(i: number, group: number) {
    const chorus = rows[i].chorus
    const others = chorus?.groups.filter((g) => g !== group)
    setRows(
      rows.map((r, n) =>
        i === n
          ? {
              ...r,
              group,
              review: false,
              chorus: chorus && others?.length ? { ...chorus, groups: others } : undefined,
            }
          : r,
      ),
    )
  }
  function configure(i: number) {
    close()
    stop()
    const r = rows[i]
    const ids = groups.map((_, g) => g).filter((g) => g !== r.group)
    if (!ids.length) {
      ids.push(groups.length)
      setGroups([...groups, blank()])
    }
    edit({
      index: i,
      layer: r.chorus ?? {
        source: hasBacking ? 'backing' : 'lead',
        groups: ids.slice(0, 1),
        start: r.start,
        end: r.end,
        gain: hasBacking ? 0 : -6,
      },
    })
  }
  function apply(i: number, chorus?: Chorus) {
    setRows(rows.map((r, n) => (i === n ? { ...r, chorus, review: chorus ? false : r.review } : r)))
    edit(undefined)
    close()
    stop()
  }
  const layer = editor?.layer
  function change(values: Partial<Chorus>) {
    if (editor) edit({ ...editor, layer: { ...editor.layer, ...values } })
    hear(undefined)
  }
  function start() {
    stop()
    submit({
      engine: 'singers',
      song,
      stem,
      segments: rows,
      groups: groups.map(({ voice, pitch }) =>
        voice.startsWith('seed:')
          ? { engine: 'seed', reference: voice.slice(5), pitch }
          : { engine: 'rvc', model: voice.slice(4), pitch },
      ),
    })
  }
  return (
    <div className="singerTurns">
      <div className="mixHint">
        <Choice
          label="歌手人数"
          disabled={scan.isPending}
          value={count}
          onChange={chooseCount}
          options={[
            [0, '自动判断人数'],
            [1, '1 人'],
            [2, '2 人'],
            [3, '3 人'],
            [4, '4 人'],
          ]}
        />
        <Button disabled={scan.isPending || pending} onClick={() => scan.mutate()}>
          {scan.isPending ? '正在分析声纹…' : rows.length ? '重新识别歌手' : '识别歌手'}
        </Button>
        {previous && (
          <Button disabled={scan.isPending || pending} onClick={() => restore(previous)}>
            复用上次分组
          </Button>
        )}
      </div>
      <small>右键片段或点「⋯」设置合唱。重新识别会重置分段。</small>
      {scan.error && <p role="alert">{scan.error.message}</p>}
      {!!rows.length && !scan.isPending && (
        <>
          <div className="mixHint">
            <b>
              {description} · {rows.length} 段
            </b>
            {groups.length < 4 && (
              <Button icon="plus" onClick={() => setGroups([...groups, blank()])}>
                添加歌手
              </Button>
            )}
          </div>
          {groups.map((g, i) => (
            <div key={i} className="singerGroup">
              <b>
                {letter(i)} · {used[i]} 段
              </b>
              <Choice
                label={letter(i) + '目标音色'}
                value={g.voice}
                options={choices}
                onChange={(voice) => update(i, { voice })}
              />
              <Numeric
                label="半音"
                min={-24}
                max={24}
                step={1}
                value={g.pitch}
                onChange={(pitch) => update(i, { pitch })}
              />
            </div>
          ))}
          {!choices.length && <small>请在翻唱环境配置 RVC 模型或 Seed-VC 参考音色。</small>}
          <div className="mixHint">
            <b>逐段试听</b>
            <Button disabled={!!editor} aria-pressed={filter} onClick={() => reviewOnly(!filter)}>
              {filter ? '显示全部' : '只看待确认 · ' + uncertain}
            </Button>
          </div>
          {preview ? (
            <AudioPlayer
              key={preview.stem}
              path="lyrics/clip"
              auto
              body={{ song, ...preview, offset: 0 }}
            />
          ) : (
            active && (
              <AudioPlayer
                key={listen}
                path="lyrics/clip"
                auto
                body={{ song, stem, start: active.start, end: active.end, offset: 0 }}
              />
            )
          )}
          <div className="singerList">
            {rows.map(
              (r, i) =>
                (!filter || r.review) && (
                  <div
                    className="singerRow"
                    key={i}
                    onContextMenu={(e) => {
                      if ((e.target as Element).closest('input,[role=combobox],[role=listbox]')) return
                      e.preventDefault()
                      if (!editor) show({ x: e.clientX, y: e.clientY, index: i })
                    }}
                  >
                    <Button
                      className="plain"
                      icon="play"
                      aria-pressed={listen === i}
                      onClick={() => {
                        hear(undefined)
                        play(listen === i ? undefined : i)
                      }}
                    >
                      {clock(r.start)} – {clock(r.end)}
                    </Button>
                    <Choice
                      disabled={!!editor}
                      label={'第 ' + (i + 1) + ' 段歌手'}
                      value={r.group}
                      onChange={(group) => assign(i, group)}
                      options={[
                        ...groups.map((_, k): [number, string] => [k, letter(k)]),
                        [-1, '保留原唱'],
                      ]}
                    />
                    <div className="singerActions">
                      {r.review ? (
                        <Button disabled={!!editor} onClick={() => assign(i, r.group)}>
                          确认此段
                        </Button>
                      ) : r.chorus ? (
                        <Button className="plain" disabled={!!editor} onClick={() => configure(i)}>
                          {r.chorus.source === 'backing' ? '和声' : '齐唱'}{' '}
                          {r.chorus.groups.map((g) => 'ABCD'[g]).join('+')}
                        </Button>
                      ) : (
                        r.overlap && <small title="主唱与和声同时有声，请试听确认">疑似合唱</small>
                      )}
                      <button
                        type="button"
                        className="plain"
                        disabled={!!editor}
                        aria-label={'第 ' + (i + 1) + ' 段操作'}
                        aria-haspopup="dialog"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect()
                          show({ x: rect.left, y: rect.bottom, index: i })
                        }}
                      >
                        •••
                      </button>
                    </div>
                    {editor?.index === i && layer && (
                      <div
                        className="chorusEditor"
                        ref={(el) => {
                          if (el && el.dataset.ready !== '1') {
                            el.dataset.ready = '1'
                            el.scrollIntoView({ block: 'nearest' })
                          }
                        }}
                      >
                        <div className="actions">
                          {hasBacking && (
                            <Button
                              aria-pressed={layer.source === 'backing'}
                              onClick={() => change({ source: 'backing', gain: 0 })}
                            >
                              独立和声
                            </Button>
                          )}
                          <Button
                            aria-pressed={layer.source === 'lead'}
                            onClick={() => change({ source: 'lead', gain: -6 })}
                          >
                            同旋律齐唱
                          </Button>
                          {groups.map((_, g) =>
                            g === r.group ? null : (
                              <Button
                                key={g}
                                aria-pressed={layer.groups.includes(g)}
                                disabled={!layer.groups.includes(g) && layer.groups.length === 3}
                                onClick={() =>
                                  change({
                                    groups: layer.groups.includes(g)
                                      ? layer.groups.filter((n) => n !== g)
                                      : [...layer.groups, g],
                                  })
                                }
                              >
                                {letter(g)}
                              </Button>
                            ),
                          )}
                        </div>
                        <small>
                          {layer.source === 'backing'
                            ? '仅替换这一段和声，保留原和声旋律。'
                            : '用主唱旋律叠加所选音色，无法拆分混在一起的歌手。'}
                        </small>
                        <div className="chorusRange">
                          <Numeric
                            label="开始（秒）"
                            value={layer.start}
                            min={r.start}
                            max={r.end - 0.1}
                            onChange={(start) => change({ start })}
                          />
                          <Numeric
                            label="结束（秒）"
                            value={layer.end}
                            min={r.start + 0.1}
                            max={r.end}
                            onChange={(end) => change({ end })}
                          />
                          <Numeric
                            label="附加声部 dB"
                            value={layer.gain}
                            min={-24}
                            max={0}
                            onChange={(gain) => change({ gain })}
                          />
                        </div>
                        <div className="actions">
                          <Button
                            disabled={!validSpan(layer, r)}
                            onClick={() => {
                              play(undefined)
                              hear(
                                preview
                                  ? undefined
                                  : {
                                      stem: layer.source === 'backing' ? 'backing' : stem,
                                      start: layer.start,
                                      end: layer.end,
                                    },
                              )
                            }}
                          >
                            {preview
                              ? '停止试听'
                              : layer.source === 'backing'
                                ? '试听原和声'
                                : '试听原主唱'}
                          </Button>
                          <Button
                            onClick={() => {
                              stop()
                              edit(undefined)
                            }}
                          >
                            取消
                          </Button>
                          <Button
                            className="primary"
                            disabled={
                              !validSpan(layer, r) ||
                              !layer.groups.length ||
                              !(layer.gain >= -24 && layer.gain <= 0) ||
                              (!hasBacking && layer.source === 'backing')
                            }
                            onClick={() => apply(i, layer)}
                          >
                            应用合唱
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                ),
            )}
            {filter && !uncertain && <small>待确认片段已处理完毕</small>}
          </div>
          {menu && (
            <ContextMenu point={menu} close={close}>
              <Button icon="sound" onClick={() => configure(menu.index)}>
                设置合唱
              </Button>
              {rows[menu.index].chorus && <Button onClick={() => apply(menu.index)}>取消合唱</Button>}
              <Button
                onClick={() => {
                  assign(menu.index, -1)
                  close()
                }}
              >
                保留原主唱
              </Button>
            </ContextMenu>
          )}
          <div className="mixHint">
            <small role="status">
              {reason ||
                (rows.some((r) => r.chorus?.source === 'backing')
                  ? '主唱和和声分别另存，混音时自动配对。'
                  : '按组依次换声，衔接处自动淡化，另存一版完整主唱。')}
            </small>
            <Button className="primary" disabled={!!reason || pending} onClick={start}>
              开始多人换声
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function validSpan(layer: Chorus, row: Row) {
  return layer.start >= row.start && layer.end <= row.end && layer.end - layer.start >= 0.0999
}
