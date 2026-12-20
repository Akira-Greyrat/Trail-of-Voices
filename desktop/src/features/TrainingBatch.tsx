import { useEffect, useRef, useState } from 'react'
import { AudioPlayer, clock } from '../components/AudioPlayer'
import { Button } from '../components/ui'
import { ask } from '../components/Decision'
import { api, invalidate } from '../services/api'
import { workspace, notify } from '../stores/workspace'
import type { Dataset, Recording } from './TrainingProjects'
import { suspect } from './TrainingQuality'
import { duration, seconds } from './trainingStats'
import './trainingBatch.css'

type Action = 'confirm' | 'exclude' | 'restore'
const labels = { confirm: '批量确认', exclude: '批量排除', restore: '批量恢复' }

export function eligible(c: Recording, action: Action) {
  if (action === 'restore') return c.state === 'excluded'
  if (action === 'exclude') return c.state !== 'excluded'
  return (c.state === 'ready' || c.state === 'review') && (!c.verified || suspect(c))
}

export function useBatch(project: Dataset, store: (record: Dataset) => Promise<void>) {
  const [mode, setMode] = useState(false)
  const [pending, lock] = useState(false)
  const [chosen, set] = useState(new Set<string>())
  const anchor = useRef('')
  function clear() {
    set(new Set())
    anchor.current = ''
  }
  function toggle() {
    clear()
    setMode(!mode)
  }
  function mark(rows: Recording[], index: number, shift: boolean) {
    const target = rows[index].id
    const from = shift ? rows.findIndex((c) => c.id === anchor.current) : -1
    const range = from < 0 ? [rows[index]] : rows.slice(Math.min(from, index), Math.max(from, index) + 1)
    const next = new Set(chosen)
    for (const row of range) {
      if (chosen.has(target)) next.delete(row.id)
      else next.add(row.id)
    }
    if (from < 0) anchor.current = target
    set(next)
  }
  function all(rows: Recording[]) {
    anchor.current = ''
    set(rows.every((c) => chosen.has(c.id)) ? new Set() : new Set(rows.map((c) => c.id)))
  }
  async function apply(action: Action, selection: Recording[], after: () => void, keep?: Recording) {
    if (pending || workspace.getState().dirty) return notify('请先保存或撤销当前修改')
    const targets = selection.filter((c) => eligible(c, action))
    if (!targets.length) return
    const skipped = selection.length - targets.length
    const pace = targets.filter(suspect).length
    const message =
      action === 'confirm'
        ? '确认已核对所选录音的台词、切点与质量。' +
          (pace ? '其中 ' + pace + ' 条语速提示也会标为已核对。' : '')
        : action === 'restore'
          ? '恢复后按原台词、切点和复核状态重新判断训练资格。'
          : (keep ? '保留「' + keep.label + '」，排除本组其余可见录音。' : '') +
            '排除后不再参与新训练，原文件和切点会保留，可在「已排除」中恢复。'
    if (
      !(await ask(message + (skipped ? '\n跳过 ' + skipped + ' 条不适用的录音。' : ''), {
        title: labels[action] + ' ' + targets.length + ' 条录音？',
        accept: labels[action],
      }))
    )
      return
    lock(true)
    const path = 'training/projects/' + project.id
    try {
      const result = await api<{ project: Dataset; changed: number; skipped: number }>(path + '/batch', {
        action,
        updated: project.updated,
        clips: selection.map(({ id, revision }) => ({ id, revision })),
      })
      await store(result.project)
      clear()
      after()
      notify(
        labels[action] +
          ' ' +
          result.changed +
          ' 条' +
          (result.skipped ? ' · 已跳过 ' + result.skipped + ' 条' : ''),
      )
    } catch (e) {
      clear()
      await invalidate(path)
      throw e
    } finally {
      lock(false)
    }
  }
  return { mode, chosen, mark, clear, toggle, all, apply, pending }
}

type Batch = ReturnType<typeof useBatch>
export function BatchBar({
  batch,
  rows,
  locked,
  after,
}: {
  batch: Batch
  rows: Recording[]
  locked: boolean
  after: () => void
}) {
  const selected = rows.filter((c) => batch.chosen.has(c.id))
  return (
    <div className="batchStrip">
      <b>
        已选 {selected.length} / {rows.length} 条 · {duration(seconds(selected))}
      </b>
      <div className="actions">
        {(['confirm', 'exclude', 'restore'] as const).map((action) => (
          <Button
            key={action}
            disabled={locked || !selected.some((c) => eligible(c, action))}
            onClick={() => batch.apply(action, selected, after)}
          >
            {labels[action]}
          </Button>
        ))}
      </div>
      <label>
        全选
        <input
          type="checkbox"
          aria-label="全选筛选结果"
          disabled={!rows.length || batch.pending}
          checked={!!rows.length && selected.length === rows.length}
          ref={(el) => {
            if (el) el.indeterminate = selected.length > 0 && selected.length < rows.length
          }}
          onChange={() => batch.all(rows)}
        />
      </label>
    </div>
  )
}

export function CompareTakes({
  id,
  groups,
  batch,
  close,
  locked,
}: {
  id: string
  groups: Recording[][]
  batch: Batch
  close: () => void
  locked: boolean
}) {
  const [position, jump] = useState(0)
  const group = Math.min(position, groups.length - 1)
  const rows = groups[group]
  const [index, pick] = useState(0)
  const [sequence, replay] = useState(0)
  const [continuous, run] = useState(true)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  const current = rows?.[index] || rows?.[0]
  if (!current) return null
  function play(i: number, all = false) {
    run(all)
    pick(i)
    replay((n) => n + 1)
  }
  return (
    <div className="takeCompare" ref={panel}>
      <div className="line">
        <b>
          同句对比 · 第 {group + 1} / {groups.length} 组
        </b>
        <div className="actions">
          {groups.length > 1 && (
            <>
              <Button
                disabled={!group}
                onClick={() => {
                  jump(group - 1)
                  play(0, true)
                }}
              >
                上一组
              </Button>
              <Button
                disabled={group === groups.length - 1}
                onClick={() => {
                  jump(group + 1)
                  play(0, true)
                }}
              >
                下一组
              </Button>
            </>
          )}
          <Button icon="play" onClick={() => play(0, true)}>
            整组连播
          </Button>
          <Button icon="close" aria-label="关闭对比" className="plain" onClick={close} />
        </div>
      </div>
      <p>{current.text}</p>
      <div className="compareChoices">
        {rows.map((c, i) => (
          <button key={c.id} aria-pressed={c === current} title={c.label} onClick={() => play(i)}>
            {i + 1} · {clock(c.length)}
          </button>
        ))}
      </div>
      <AudioPlayer
        key={current.id + ':' + sequence}
        path={'training/audio/' + id + '/' + current.id}
        start={current.trimStart}
        end={current.trimEnd}
        auto
        onEnd={() => {
          if (continuous && index + 1 < rows.length) play(index + 1, true)
          else run(false)
        }}
      />
      <div className="line">
        <small>
          {current.label} · {continuous ? '连播中' : '单条试听'} · RMS {current.rms} dBFS
        </small>
        <Button
          disabled={locked}
          onClick={() => {
            run(false)
            return batch.apply(
              'exclude',
              rows.filter((c) => c !== current),
              close,
              current,
            )
          }}
        >
          仅保留此条
        </Button>
      </div>
    </div>
  )
}
