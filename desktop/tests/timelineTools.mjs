import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dragGroup,
  graduations,
  snapShift,
  spliceLanes,
  zoomOrigin,
} from '../src/features/timelineTools.ts'

const all = ['voice', 'instrumental', 'backing']
const clip = { start: 2, end: 5, source: 1 }
const base = {
  voice: { clips: [clip], points: [{ time: 4, db: -6 }] },
  instrumental: {
    clips: [
      { ...clip, source: 0.5 },
      { start: 6, end: 8, source: 3 },
    ],
  },
  backing: { clips: [{ ...clip, source: 6 }] },
}

test('group split and removal preserve source time, gaps, envelopes and undo input', () => {
  const split = spliceLanes(base, all, 10, 3.1)
  assert.deepEqual(split.voice.clips[1], { start: 3.1, end: 5, source: 2.1 })
  assert.equal(split.instrumental.clips[1].source, 1.6)
  assert.equal(split.backing.clips[1].source, 7.1)
  const cut = spliceLanes(split, all, 10, 2.5, 4)
  assert.deepEqual(cut.voice.clips, [
    { ...clip, end: 2.5 },
    { start: 4, end: 5, source: 3 },
  ])
  assert.deepEqual(cut.voice.points, base.voice.points)
  assert.equal(base.voice.clips.length, 1)
  assert.equal(spliceLanes(cut, all, 10, 2.5, 4), undefined)
  assert.deepEqual(spliceLanes({}, ['voice'], 10, 0, 10).voice.clips, [])
})
test('linked trim obeys tightest source, project, adjacent clip and length constraints', () => {
  const trim = dragGroup(base, all, 10, clip, 'left')
  assert.equal(trim(-4).start, 1.5)
  assert.equal(trim(-4).next.instrumental.clips[0].source, 0)
  assert.equal(trim(8).start, 4.995)
  const right = dragGroup(base, all, 10, clip, 'right')
  assert.equal(right(5).end, 6)
  assert.equal(right(-8).end, 2.005)
  const move = dragGroup(base, all, 10, clip, 'move')
  assert.equal(move(7).delta, 1)
  assert.equal(move(-4).next.voice.clips[0].source, 1)
  assert.equal(move(-4).start, 0)
  assert.equal(dragGroup({ ...base, voice: {} }, all, 10, clip, 'move'), undefined)
})
test('reject overflowing linked edits without changing other lanes', () => {
  const clips = Array.from({ length: 512 }, (_, start) => ({ start, end: start + 1, source: start }))
  assert.equal(spliceLanes({ backing: { clips } }, all, 512, 3.5), undefined)
  assert.equal(clips.length, 512)
})
test('zoom keeps pointer stable, ticks stay readable and snapping uses the closest edge', () => {
  assert.equal(zoomOrigin(25, 0.25, 100, 2), 12.5)
  assert.equal(zoomOrigin(85, 0.25, 100, 1), 0)
  assert.equal(zoomOrigin(0, 0.25, 100, 4), 0)
  const ticks = graduations(1.5, 8, 624).filter((t) => t.major)
  assert.deepEqual(
    ticks.map((t) => t.time),
    [2, 3, 4, 5, 6, 7, 8, 9],
  )
  assert.deepEqual(snapShift([1.5, 4.25], [1, 4.5], 0.6), { shift: 0.25, guide: 4.5 })
  assert.equal(snapShift([1], [1.002], 0).guide, undefined)
})
