const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const exec = require('node:child_process').execFileSync

module.exports = async ({ p, button, post, shot, root, data }) => {
  p.setDefaultTimeout(13000)
  const dir = path.join(data, '素材')
  fs.mkdirSync(dir)
  const lines = ['ありがとう。', 'ありがとう！', '雨が降る。', 'おはよう。', 'やあ。', '']
  for (const [i, text] of lines.entries()) {
    const wav = path.join(dir, i + '.wav')
    const audio =
      'sine=frequency=' +
      (260 + i * 45) +
      ':duration=' +
      (i < 3 ? 0.65 : 1.3) +
      (i === 2 ? ',volume=0.05' : '')
    exec(
      path.join(root, 'runtime/ffmpeg/ffmpeg.exe'),
      ['-v', 'error', '-f', 'lavfi', '-i', audio, wav],
      { windowsHide: true },
    )
    if (text) fs.writeFileSync(path.join(dir, i + '.txt'), text)
  }
  const response = await post('training/projects', {
    name: '冬の朝',
    role: '奈々',
    source: { kind: 'folder', folder: dir },
  })
  assert(response.ok(), await response.text())
  const project = (await response.json()).project
  const manifest = path.join(data, 'training', project.id, 'project.json')
  const saved = () => JSON.parse(fs.readFileSync(manifest, 'utf8')).clips
  await p.reload()
  await p.click('#training')
  await button('训练前检查').click()
  await p.locator('.trainReport').waitFor()
  await shot('Report')
  const rows = p.locator('.recordingRow')
  const boxes = p.locator('.batchRow input')
  const accept = async () => p.locator('dialog.decision .primary').click()
  const all = p.getByLabel('全选筛选结果')
  assert.equal(await boxes.count(), 0)
  await p.locator('.trainReport .issueTags button').filter({ hasText: '待复核' }).click()
  await button('退出报告筛选').waitFor()
  assert.equal(await rows.count(), 3)
  await button('退出报告筛选').click()
  await button('异常筛选').click()
  await button('多选').click()
  const tag = (text) => p.locator('.issueChoices button').filter({ hasText: text })
  await tag('不足 1 秒').click()
  await tag('音量偏低').click()
  assert.equal(await rows.count(), 3)
  await button('全部满足').click()
  assert.equal(await rows.count(), 1)
  await all.click()
  await button('任一满足').click()
  assert.equal(await boxes.first().isChecked(), false)
  await boxes.first().click()
  await boxes.nth(2).click({ modifiers: ['Shift'] })
  assert(await all.isChecked())
  await p.locator('.batchTools').scrollIntoViewIfNeeded()
  assert(await rows.first().evaluate((row) => row.querySelector('b').clientWidth > 150))
  await shot('Multi')
  await button('批量确认').click()
  await accept()
  await p.locator('.qualityTag.ready').first().waitFor()
  assert.equal(saved().filter((c) => c.verified).length, 3)
  await button('清除筛选').click()
  await rows.first().click()
  await p.fill('.editScript textarea', '改稿')
  await all.check()
  assert(await button('批量排除').isDisabled())
  await button('撤销修改').click()
  await button('批量排除').click()
  await p.locator('dialog.decision [data-default]').click()
  assert(!saved().some((c) => c.excluded))
  await all.click()
  await button('退出多选').click()
  await button('同句对比 · 1 组').click()
  await p.waitForSelector('.compareChoices button:nth-child(2)[aria-pressed="true"]')
  await shot('Compare')
  await button('仅保留此条').click()
  await accept()
  await p.waitForSelector('.qualityTag.excluded')
  assert(saved()[0].excluded && !saved()[1].excluded)
  await p.locator('.reviewTabs button').filter({ hasText: '已排除' }).click()
  await button('多选').click()
  await all.check()
  await button('批量恢复').click()
  await accept()
  await p.waitForSelector('.qualityTag.excluded', { state: 'detached' })
  assert(!saved()[0].excluded && saved()[0].verified)
  await p.locator('.reviewTabs button').first().click()
  await p.setViewportSize({ width: 930, height: 650 })
  await p.waitForTimeout(420)
  await p.locator('.batchStrip').scrollIntoViewIfNeeded()
  await shot('NarrowBatch')
  assert(
    await p.evaluate(
      () => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1,
    ),
  )
  await button('数据分析').click()
  await p.locator('.taLinks button').filter({ hasText: '重复台词' }).click()
  await button('多选').click()
  assert.equal(await boxes.count(), 2)
  await all.check()
  await button('批量排除').click()
  await accept()
  await p.waitForSelector('.qualityTag.excluded')
  await button('返回分析').click()
  await p.getByText('重复台词 · 0 组').waitFor()
  assert.equal(saved().filter((c) => c.excluded).length, 2)
}
