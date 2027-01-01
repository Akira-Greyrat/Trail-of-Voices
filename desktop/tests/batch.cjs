const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

module.exports = async ({ p, button, shot, data, sample }) => {
  const extra = ['第二首.wav', '第三首.wav'].map((n) => path.join(data, n))
  extra.forEach((f) => fs.copyFileSync(sample, f))
  for (const kind of ['rvc', 'songs', 'cover']) {
    await p.route('**/api/' + kind + '/info', async (r) => {
      const j = await (await r.fetch()).json()
      if (kind === 'songs') Object.assign(j, { missing: [], models: ['368', 'harmony', 'dry'] })
      if (kind === 'rvc')
        Object.assign(j, {
          missing: [],
          selected: 'a.pth',
          voices: [{ model: 'a.pth', name: '演示', exists: true, index: '', groups: [] }],
        })
      if (kind === 'cover') {
        j.config.engine = 'rvc'
        j.voices = { demo: '样例录音' }
        j.seedMissing = []
      }
      await r.fulfill({ json: j })
    })
  }
  await p.route('**/api/choose', (r) =>
    r.fulfill({ json: r.request().postDataJSON().kind === 'songs' ? extra : sample }),
  )
  await p.route('**/api/probe', async (r) => {
    const j = await (await r.fetch()).json()
    if (r.request().postDataJSON().source === extra[0]) j.tracks.push('音轨二')
    await r.fulfill({ json: j })
  })
  let submitted
  await p.route('**/api/cover/run', (r) => {
    submitted = r.request().postDataJSON()
    return r.fulfill({ json: { accepted: ['20260101_111111_000001'] } })
  })
  async function enter() {
    await p.reload()
    await p.click('#cover')
    await button('自动翻唱')
    await button('无需训练')
  }
  async function choose(name, value) {
    await p.getByRole('combobox', { name }).click()
    await p.getByRole('option', { name: value }).click()
  }
  await enter()
  await button('下一步 · 选择歌曲')
  await button('选择本地歌曲')
  await button('批量添加歌曲')
  await p
    .getByText(/第三首.wav/)
    .first()
    .waitFor()
  await button('下一步 · 音色与试唱')
  await button('下一步 · 生成设置')
  await button('曲目 2 设置')
  await choose('曲目 2 音轨', '音轨二')
  await choose('曲目 2 引擎', 'Seed-VC')
  await choose('曲目 2 格式', 'FLAC · 24 bit')
  await shot('Batch')
  assert(await p.locator('#main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await p.locator('.batchRow').first().click({ button: 'right' })
  await button('复制设置')
  await button('曲目 3 操作')
  const saved = p.waitForResponse(
    (r) =>
      r.url().endsWith('/cover/runs/draft') &&
      r.request().postDataJSON()?.input?.overrides?.[extra[1]]?.engine === 'seed',
  )
  await button('粘贴设置（保留音轨）')
  assert((await saved).ok())
  await enter()
  await p.getByRole('button', { name: /恢复上次草稿/ }).click()
  await button('开始批量翻唱 · 3 首')
  assert.equal(submitted.engine, 'rvc')
  for (const [index, file] of extra.entries()) {
    const row = submitted.overrides[file]
    assert.equal(row.track, index === 0 ? 1 : 0)
    assert.equal(row.engine, 'seed')
    assert.equal(row.format, 'flac')
    assert.equal(row.reference, 'demo')
    assert.equal(row.model, undefined)
    assert.equal(row.inherit, true)
  }
  console.log('PASS batch per-song tracks, engine switching, copying, draft restore and submit')
}
