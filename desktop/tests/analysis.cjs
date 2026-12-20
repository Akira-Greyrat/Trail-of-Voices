const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const exec = require('node:child_process').execFileSync

module.exports = async ({ p, button, post, shot, root, data }) => {
  p.setDefaultTimeout(11000)
  await p.click('#training')
  await button('数据分析').click()
  await button('前往训练项目').waitFor()
  const dir = path.join(data, '录音')
  fs.mkdirSync(dir)
  const runtime = process.env.VOICE_TEST_ANALYSIS
  if (runtime !== 'offline')
    assert((await post('tts/setup', { action: 'runtime', value: runtime })).ok())
  const times = [
    0.7, 1.1, 1.2, 1.3, 2.4, 2.5, 3.4, 3.6, 6.8, 8.5, 11, 13, 15.2, 2, 2.1, 3.1, 3.2, 3, 3.2, 3.1, 3, 3,
    3, 3.5, 3.7,
  ]
  times.forEach((s, i) => {
    let audio = 'sine=frequency=' + (240 + i * 6) + ':duration=' + s
    if (i === 3) audio += ',apad=pad_dur=2'
    if (i === 5) audio += ',volume=0.07'
    exec(
      path.join(root, 'runtime/ffmpeg/ffmpeg.exe'),
      ['-v', 'error', '-f', 'lavfi', '-i', audio, path.join(dir, i + '.wav')],
      { windowsHide: true },
    )
    if (i !== 1)
      fs.writeFileSync(
        path.join(dir, i + '.txt'),
        i === 9
          ? 'え？'
          : i === 7
            ? '<soft>今日はいい天気ですね。</soft>'
            : i === 8
              ? '今日はいい天気ですね。'
              : '昨日の出来事は' + i + '回目。',
      )
  })
  const resp = await post('training/projects', {
    name: '雨の日の物語',
    role: '葵',
    source: { kind: 'folder', folder: dir },
  })
  assert(resp.ok(), await resp.text())
  const record = (await resp.json()).project
  assert.equal(record.clips.length, 25)
  assert.equal(
    (await post('training/projects/' + record.id + '/analysis', { updated: 0 })).status(),
    400,
  )
  const second = await post('training/projects', {
    name: '少量录音',
    role: '蓮',
    source: { kind: 'files', files: [path.join(dir, '3.wav')] },
  })
  assert(second.ok(), await second.text())
  await p.reload()
  await p.click('#training')
  await button('数据分析').click()
  await p.getByText('素材待处理').waitFor()
  await button('开始分析').click()
  await p.getByText(/至少需要 5 条时长/).waitFor()
  await p.locator('.trainingEntry').filter({ hasText: '雨の日の物語' }).click()
  await p.getByText('素材可训练').waitFor()
  await button('开始分析').waitFor()
  await p.locator('.taPlot').waitFor()
  await shot('Analysis')
  const fit = async () =>
    assert(
      await p.evaluate(() =>
        ['main', '.ta', '.taPlot'].every((selector) => {
          const e = document.querySelector(selector)
          return e.scrollWidth <= e.clientWidth + 1
        }),
      ),
    )
  await fit()
  await button('时长').click()
  await p.locator('.taPlot button').first().click()
  await p.waitForSelector('.editScript textarea')
  assert.equal(await p.locator('.recordingRow').count(), 1)
  await button('返回分析').click()
  await p.locator('.taLinks button').filter({ hasText: '重复台词' }).click()
  await p.waitForSelector('.trainingListen')
  assert.equal(await p.locator('.recordingRow').count(), 2)
  await shot('Review')
  await p.fill('.editScript textarea', '雨が止んだ。')
  await button('保存修改').click()
  await p
    .getByText(/已保存 · /)
    .first()
    .waitFor()
  await button('返回分析').click()
  await p.getByText('重复台词 · 0 组').waitFor()
  await p.locator('.taLinks button').filter({ hasText: '低电平偏多' }).click()
  assert.equal(await p.locator('.recordingRow').count(), 1)
  await button('返回分析').click()
  await button('开始分析').click()
  await button('取消分析').click()
  await button('开始分析').click()
  await button('重新分析').waitFor({ timeout: 45000 })
  await p.getByText(/从最低分复听/).waitFor()
  if (runtime === 'offline') await p.getByText(/未找到本地日语词典/).waitFor()
  else assert((await p.locator('.taPhones button:enabled').count()) > 5)
  await p.locator('.taDeep').scrollIntoViewIfNeeded()
  await shot('Diagnostics')
  await button('重新分析').click()
  await p.getByText(/复用缓存 · 声纹 24 条/).waitFor()
  if (runtime!=='offline') await p.getByText(/音素 21 条/).waitFor()
  await p.getByText(/从最低分复听/).click()
  await p.locator('.recordingRow .qualityTag').first().waitFor()
  assert.equal(await p.locator('.recordingRow').count(), 24)
  await button('返回分析').click()
  if (runtime !== 'offline') {
    await p.locator('.taPhones button:enabled').first().click()
    await p.locator('.taReturn').waitFor()
    assert((await p.locator('.recordingRow').count()) > 0)
    await button('返回分析').click()
  }
  await p.setViewportSize({ width: 930, height: 650 })
  await p.waitForTimeout(400)
  await fit()
  await p.evaluate(() => (document.querySelector('main').scrollTop = 0))
  await shot('Narrow')
  await p.locator('.ta .qualityStats summary').click()
  await p.getByLabel('快速下限（倍）').fill('4')
  await button('应用到本项目').click()
  await p.getByText(/≥ 4 倍/).waitFor()
  await button('开始分析').waitFor()
  await button('训练项目').click()
  await p.locator('.trainingClips').waitFor()
}
