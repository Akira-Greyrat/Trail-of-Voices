import assert from 'node:assert/strict'
import test from 'node:test'
import { alternatives, regionLabel, sourceRange, voiceRegions } from '../src/features/voiceRegions.ts'

const root = { id: 'lead', songKey: 'song', stem: 'dry', name: 'A', pitch: 0 }

test('unison labels follow the selected phrase after a cut, offset and lead replacement', () => {
  const take = {
    ...root,
    singers: { 0: root, 1: { name: 'B' } },
    segments: [
      { group: 0, start: 0, end: 6, chorus: { source: 'lead', groups: [1], start: 1, end: 5 } },
    ],
  }
  const next = { ...root, id: 'solo', patch: { take: take.id, start: 2, end: 3, offset: 0 } }
  const rows = voiceRegions([take, next], next, [{ start: 0, end: 5, source: 1 }], 6, 100)
  assert.equal(regionLabel(rows.find((r) => r.chorus)), 'A + B')
  take.singers[1].pitch = 7
  const shifted = voiceRegions([take], take, [{ start: 0, end: 6, source: 0 }], 6, 0)
  assert.equal(regionLabel(shifted[1]), 'A + B（+7 半音）')
  assert.deepEqual(
    rows.filter((r) => r.chorus).map((r) => [r.start, r.end, r.chorus]),
    [
      [0.1, 1.1, 'B'],
      [2.1, 4.1, 'B'],
    ],
  )
})

test('a multi-region repair restores individual controls and is never offered as a single patch', () => {
  const repair = {
    ...root,
    id: 'fixed',
    patch: { take: root.id, start: 1, end: 2, offset: 0 },
    repair: {
      regions: [
        { start: 1, end: 2, controls: { protect: 0.18 } },
        { start: 3, end: 4, controls: { correction: 55 } },
      ],
    },
  }
  const clips = [{ start: 0, end: 6, source: 0 }]
  const rows = voiceRegions([root, repair], repair, clips, 6, 0)
  assert.deepEqual(
    rows.map((r) => r.voice.id),
    ['lead', 'fixed', 'lead', 'fixed', 'lead'],
  )
  assert.equal(rows[1].voice.protect, 0.18)
  assert.equal(rows[3].voice.correction, 55)
  assert.deepEqual(alternatives([repair], root, clips, 0), [])
})
const first = { ...root, id: 'one', pitch: 2, patch: { take: 'lead', start: 6, end: 9, offset: 10 } }
const latest = { ...root, id: 'two', pitch: -2, patch: { take: 'one', start: 7, end: 8, offset: 20 } }
const clips = [
  { start: 1, end: 4, source: 5 },
  { start: 4, end: 6, source: 8 },
]

test('a moved, split selection maps back to the aligned original', () => {
  assert.deepEqual(sourceRange(clips, 2, 5), { start: 6, end: 9 })
  assert.deepEqual(sourceRange(clips, 4, 6), { start: 8, end: 10 })
  assert.equal(sourceRange(clips, 0.9, 3), undefined)
  assert.equal(sourceRange(clips, 4, 6.001), undefined)
  assert.equal(sourceRange([clips[0], { ...clips[1], start: 4.001 }], 2, 5), undefined)
  assert.equal(sourceRange([clips[0], { ...clips[1], source: 9 }], 2, 5), undefined)
})

test('only fully preserved, aligned alternatives on this take are comparable', () => {
  const history = [root, first, latest, { ...first, songKey: 'other' }, { ...first, stem: 'backing' }]
  assert.deepEqual(alternatives(history, root, clips, 10), [{ start: 2, end: 5, voice: first }])
  assert.deepEqual(alternatives(history, root, clips, 20), [])
  assert.deepEqual(alternatives(history, root, clips.slice(0, 1), 10), [])
})

test('later patches override earlier patches only within their bounds after re-alignment', () => {
  const rows = voiceRegions([latest, root, first], latest, clips, 12, 20)
  assert.deepEqual(
    rows.map((r) => [r.start, r.end, r.voice.pitch]),
    [
      [1, 2.01, 0],
      [2.01, 3, 2],
      [3, 4, -2],
      [4, 5.01, 2],
      [5.01, 6, 0],
    ],
  )
})

test('multi-singer transitions use the stitch midpoint, preserve parameters and original voice', () => {
  const take = {
    ...root,
    segments: [
      { start: 1, end: 2, group: 0 },
      { start: 3, end: 4, group: 1 },
      { start: 5, end: 6, group: -1 },
    ],
    singers: {
      0: { name: 'A', pitch: -1, protect: 0.4 },
      1: { name: 'B', reference: 'voice', diffusion: 29, pitch: 2 },
    },
  }
  const rows = voiceRegions([take], take, [{ start: 0, end: 7, source: 0 }], 7, -10)
  assert.deepEqual(
    rows.map((r) => [r.start, r.end, r.voice.name]),
    [
      [0, 2.49, 'A'],
      [2.49, 4.49, 'B'],
      [4.49, 7, '原唱'],
    ],
  )
  assert.equal(rows[0].voice.protect, 0.4)
  assert.equal(rows[1].voice.engine, 'seed')
  assert.equal(rows[1].voice.diffusion, 29)
  assert.equal(rows[2].original, true)
})

test('missing or cyclic ancestry never attributes unknown sections to the latest singer', () => {
  const full = [{ start: 0, end: 12, source: 0 }]
  for (const parent of [
    { ...root, stem: 'backing' },
    { ...root, songKey: 'other' },
    { ...root, patch: { ...first.patch, take: first.id } },
  ]) {
    const rows = voiceRegions([first, parent], first, full, 12, 10)
    assert.deepEqual(rows, [{ start: 6, end: 9, voice: first }])
  }
})
