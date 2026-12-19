const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

module.exports = async ({ p, button, post, shot, folder, file }) => {
  const dir = path.join(folder, 'quality')
  fs.mkdirSync(dir)
  const normal = '今日はいい天気ですね。'
  for (let i = 0; i < 22; i++) {
    const wav = fs.readFileSync(file)
    wav.writeInt16LE(500 + i, wav.length - 420)
    fs.writeFileSync(path.join(dir, i + '.wav'), wav)
    fs.writeFileSync(path.join(dir, i + '.txt'), i === 0 ? 'え？' : i === 1 ? normal.repeat(3) : normal)
  }
  const response = await post('training/projects', {
    name: '夏の午後 · 素材复核',
    role: '葵',
    source: { kind: 'folder', folder: dir },
  })
  assert(response.ok(), await response.text())
  const record = (await response.json()).project
  assert.equal(record.quality.pending, 2)
  assert(record.clips.every((c) => c.state === 'ready'))
  await p.reload()
  await p.click('#training')
  await p.locator('.qualityJump').click()
  await p.locator('.qualityStats summary').click()
  assert.equal(await p.locator('.recordingRow').count(), 2)
  await p.getByLabel('快速下限（倍）').fill('4')
  await button('应用到本项目').click()
  await p.waitForFunction(() => document.querySelectorAll('.recordingRow').length === 1)
  await button('填入默认值').click()
  await button('应用到本项目').click()
  await p.waitForFunction(() => document.querySelectorAll('.recordingRow').length === 2)
  await p.locator('.qualityStats').scrollIntoViewIfNeeded()
  await p.waitForTimeout(300)
  await shot('Stats')
  await p.locator('.qualityStats summary').click()
  await button('开始复听').click()
  await p.locator('.warnPace').waitFor()
  assert.equal(await p.inputValue('.editScript textarea'), 'え？')
  await p.waitForTimeout(320)
  await shot('Mismatch')
  await p.setViewportSize({ width: 930, height: 650 })
  await p.waitForTimeout(350)
  await p.locator('.trainingListen').scrollIntoViewIfNeeded()
  assert(
    await p.evaluate(
      () => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1,
    ),
  )
  await shot('NarrowQuality')
  await button('确认并下一条').click()
  await p.waitForFunction(() => document.querySelector('.warnPace')?.textContent.includes('偏快'))
  assert.equal(await p.locator('.recordingRow').count(), 1)
  await p.fill('.editScript textarea', normal)
  await button('保存修改').click()
  await p.getByText('暂无待核对的错配提示').waitFor()
  await p.getByRole('button', { name: /错配已核对/ }).click()
  assert.equal(await p.locator('.recordingRow').count(), 1)
  await p.reload()
  await p.click('#training')
  await p
    .locator('.trainFacts')
    .getByText(/22 条录音/)
    .waitFor()
  assert.equal(await p.locator('.qualityTag.ready').count(), 22)
  assert.match(await p.locator('#paceFilter').innerText(), /0/)
  await p.setViewportSize({ width: 1280, height: 840 })
  console.log('PASS timeline quality, threshold edits, rapid review and persistence')
}
