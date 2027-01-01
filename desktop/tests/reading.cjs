const assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
module.exports = async ({ p, button, post, shot, data }) => {
  p.setDefaultTimeout(6000)
  const id = '20260101_000000_000001',
    dir = path.join(data, 'books', id)
  const voiceId = '20261101_000000_000001'
  const voiceDir = path.join(data, 'voices', voiceId)
  fs.mkdirSync(voiceDir, { recursive: true })
  fs.writeFileSync(
    path.join(voiceDir, 'info.json'),
    JSON.stringify({ id: voiceId, name: '阅读测试', kind: 'audio', duration: 2 }),
  )
  const chapter = 'a'.repeat(32)
  const lines = ['<soft>小鳥遊</soft>さん、こんにちは。', '今日は雨ですね。'].map((text, i) => {
    const uid = id.slice(0, -1) + String(i + 1),
      folder = path.join(dir, 'audio', uid)
    fs.mkdirSync(folder, { recursive: true })
    const line = {
      id: String(i + 1).repeat(32),
      text,
      role: '旁白',
      gap: 0.25,
      pin: uid,
      seed: 1,
      params: {},
    }
    const wav = Buffer.alloc(44 + 96000 * 3)
    wav.write('RIFF')
    wav.writeUInt32LE(wav.length - 8, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(48000, 24)
    wav.writeUInt32LE(96000, 28)
    wav.writeUInt16LE(2, 32)
    wav.writeUInt16LE(16, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(wav.length - 44, 40)
    fs.writeFileSync(path.join(folder, 'sample.wav'), wav)
    fs.writeFileSync(
      path.join(folder, 'info.json'),
      JSON.stringify({
        id: uid,
        chapterId: chapter,
        role: line.role,
        lineId: line.id,
        text,
        importedFile: 'audio.wav',
        duration: 3,
      }),
    )
    return line
  })
  const second = {
    id: 'b'.repeat(32),
    title: '第二章',
    lead: 0,
    lines: [{ ...lines[0], id: '3'.repeat(32), pin: '' }],
  }
  const long = {
    id: 'c'.repeat(32),
    title: '長い章',
    lead: 0,
    lines: Array.from({ length: 120 }, (_, i) => ({
      ...second.lines[0],
      id: (i + 10).toString(16).padStart(32, '0'),
      text: String(i + 1) + '　雨が降り始めた。遠くで小さな足音がした。'.repeat(1 + (i % 4)),
    })),
  }
  fs.writeFileSync(
    path.join(dir, 'book.json'),
    JSON.stringify({
      id,
      revision: 1,
      title: '雨の日',
      defaults: {},
      roles: { 旁白: {} },
      chapters: [{ id: chapter, title: '第一章', lead: 0, lines }, long, second],
    }),
  )
  // Independent, fully voiced book with enough lines for multi-page tests.
  const otherId = '20251231_000000_000001'
  const other = path.join(data, 'books', otherId)
  const narrated = long.lines.slice(0, 24).map((row, i) => {
    const pin = '20260102_000001_' + String(i).padStart(6, '0')
    const folder = path.join(other, 'audio', pin)
    fs.mkdirSync(folder, { recursive: true })
    const text = i === 0 ? '雨が降り始めた。'.repeat(54) : row.text
    fs.copyFileSync(path.join(dir, 'audio', lines[0].pin, 'sample.wav'), path.join(folder, 'sample.wav'))
    fs.writeFileSync(
      path.join(folder, 'info.json'),
      JSON.stringify({
        id: pin,
        chapterId: chapter,
        role: row.role,
        lineId: row.id,
        text,
        importedFile: 'read.wav',
        duration: 3,
      }),
    )
    return { ...row, pin, text }
  })
  const partial = {
    id: 'd'.repeat(32),
    title: '部分配音',
    lead: 0,
    lines: narrated.slice(1, 7).map((row, i) => ({
      ...row,
      id: (i + 1000).toString(16).padStart(32, '0'),
      pin: i === 1 ? '20260102_000002_000001' : '',
    })),
  }
  const clip = partial.lines[1]
  const clipFolder = path.join(other, 'audio', clip.pin)
  fs.mkdirSync(clipFolder, { recursive: true })
  fs.copyFileSync(
    path.join(dir, 'audio', lines[0].pin, 'sample.wav'),
    path.join(clipFolder, 'sample.wav'),
  )
  fs.writeFileSync(
    path.join(clipFolder, 'info.json'),
    JSON.stringify({
      id: clip.pin,
      chapterId: partial.id,
      role: clip.role,
      lineId: clip.id,
      text: clip.text,
      importedFile: 'read.wav',
      duration: 3,
    }),
  )
  fs.writeFileSync(
    path.join(other, 'book.json'),
    JSON.stringify({
      id: otherId,
      revision: 1,
      title: '海の音',
      defaults: {},
      roles: { 旁白: {} },
      chapters: [{ id: chapter, title: '波', lead: 0, lines: narrated }, partial],
    }),
  )
  if (process.env.VOICE_TEST_READING === 'curl') {
    // The first recording spans multiple pages. Let playback cross a real
    // boundary without a seek, then compare it with the keyboard animation.
    await post('reader/preferences', { paged: true, size: 38, status: true, curl: true })
    await p.click('#reader')
    await p.locator('.rShelf b').filter({ hasText: '海の音' }).click()
    await p.locator('.rChapters button').first().click()
    const paper = p.locator('.readingPaper')
    const status = p.locator('.readingStatus')
    const curl = paper.locator('.pageCurl')
    const settings = () => paper.click({ position: { x: 12, y: 110 } })
    const turn = async (automatic, direction) => {
      await p.keyboard.press('Home')
      await status.filter({ hasText: '第 1 /' }).waitFor()
      await curl.waitFor({ state: 'detached' })
      await p.keyboard.press(automatic ? 'Space' : 'PageDown')
      await status.filter({ hasText: '第 2 /' }).waitFor()
      if (automatic) await p.keyboard.press('Space')
      assert.equal(await curl.count(), direction === null ? 0 : 1)
      if (direction !== null)
        assert.equal(await curl.evaluate((el) => el.style.transform), direction)
      await curl.waitFor({ state: 'detached' })
    }
    await paper.waitFor()
    for (const [mode, direction] of [['横排', ''], ['竖排', 'scaleX(-1)']]) {
      await settings()
      await button(mode).click()
      await button('关闭阅读设置').click()
      await turn(false, direction)
      await turn(true, direction)
    }
    await p.emulateMedia({ reducedMotion: 'reduce' })
    await turn(true, null)
    await p.emulateMedia({ reducedMotion: 'no-preference' })
    await settings()
    await p.getByRole('switch', { name: '仿真翻页' }).click()
    await button('关闭阅读设置').click()
    await turn(false, null)
    await turn(true, null)
    return
  }
  await p.click('#setup')
  await button('词典').click()
  await button('下载词库 · 35 MiB').waitFor()
  await p.route('**/api/dictionary/open', async (route) => {
    assert.equal(route.request().method(), 'POST')
    assert.deepEqual(route.request().postDataJSON(), {})
    await route.fulfill({ json: { folder: data } })
  })
  await Promise.all([p.waitForResponse('**/api/dictionary/open'), button('打开词库目录').click()])
  await p.unroute('**/api/dictionary/open')
  await shot('dictionarySetup')
  if (process.env.VOICE_TEST_DICT) {
    await p.route('**/api/choose', async (route) => {
      assert.equal(route.request().postDataJSON().kind, 'dictionary')
      await route.fulfill({ json: process.env.VOICE_TEST_DICT })
    })
    await button('导入 ZIP').click()
    await p.getByText('日中词库已就绪').waitFor({ timeout: 120000 })
    await p.unroute('**/api/choose')
    await p.getByLabel('日语单词或假名').fill('食べました')
    await button('查词').click()
    await p.locator('.dictionaryResults').getByText('たべる').waitFor()
    assert.equal(await p.locator('.dictionaryHome .banner > p').count(), 0)
    await button('打开词库目录').waitFor()
    await shot('dictionaryInstalled')
    const viewport = p.viewportSize()
    await p.setViewportSize({ width: 760, height: 670 })
    const info = await p.locator('.dictionaryMeta').boundingBox()
    const openButton = await button('打开词库目录').boundingBox()
    assert(openButton.y >= info.y + info.height)
    await shot('dictionaryCompact')
    await p.setViewportSize(viewport)
  }
  await p.locator('#books').click()
  await button('发音词典').click()
  await button('添加词条').click()
  await p.getByLabel('原词', { exact: true }).fill('小鳥遊')
  await p.getByLabel('假名读音', { exact: true }).fill('たかなし')
  await p.getByText('查看本书读音变化 · 2 句').click()
  await shot('lex')
  await button('保存词典').click()
  await p.locator('dialog.lexicon').waitFor({ state: 'detached' })
  await p.locator('#generate').click()
  await button('发音词典').click()
  await p
    .locator('.lexicon input[type=file]')
    .setInputFiles({ name: 'sample.tsv', mimeType: 'text/plain', buffer: Buffer.from('雨\tあめ\t1') })
  await p.getByLabel('试读文本').fill('小鳥遊さん、雨。')
  await p.getByText('小鳥遊さん、あめ。').waitFor()
  await button('保存词典').click()
  await p.locator('dialog.lexicon').waitFor({ state: 'detached' })
  await p.locator('#reader').click()
  await p.locator('.rShelf button').filter({ hasText: '雨の日' }).click()
  await p.locator('.rChapters button').first().click()
  const paper = p.locator('.readingPaper')
  const expectSweep = async (vertical) => {
    await p.waitForFunction((vertical) => {
      const bar = document.querySelector('.readingSweep')
      if (!bar || bar.hidden) return false
      const rect = bar.getBoundingClientRect()
      const part = vertical ? rect.height / bar.offsetHeight : rect.width / bar.offsetWidth
      return part > 0.1 && part < 0.9 && bar.style.transform.startsWith(vertical ? 'scaleY' : 'scaleX')
    }, vertical)
  }
  const expectHighlight = async (mode) => {
    await paper.locator('.readingFlow[data-highlight="' + (mode !== 'off') + '"]').waitFor()
    const painted = await paper.locator('article').evaluate((article) => {
      const span = article.querySelector('.readingNow span') ?? article.querySelector('span')
      const clear = 'rgba(0, 0, 0, 0)'
      if (getComputedStyle(span).backgroundColor !== clear) return 'sentence'
      return getComputedStyle(span, '::highlight(read-prefix)').backgroundColor === clear
        ? 'off'
        : 'prefix'
    })
    assert.equal(painted, mode)
  }
  const backArrow = button('返回章节列表')
  const blank = () => paper.click({ position: { x: 55, y: 260 } })
  await paper.waitFor()
  await expectHighlight('off')
  assert.equal(await backArrow.count(), 0)
  assert(!(await paper.innerText()).includes('soft'))
  assert.equal(await p.locator('.readingStatus,.readingPaper header').count(), 0)
  async function setupSpeech() {
    const prefs = JSON.parse(
      fs.readFileSync(path.join(path.dirname(path.dirname(data)), 'data-preview/preferences.json')),
    )
    for (const [action, value] of [
      ['folder', prefs.ttsFolder],
      ['runtime', prefs.ttsRuntime],
    ])
      if (value) assert((await post('tts/setup', { action, value })).ok())
  }
  if (process.env.VOICE_TEST_WORD) await setupSpeech()
  const openSelection = () =>
    paper
      .locator('article span')
      .last()
      .evaluate((el) => {
        const node = el.firstChild,
          start = node.textContent.indexOf('雨')
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + 1)
        const sel = window.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
        const r = range.getBoundingClientRect()
        el.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: r.left,
            clientY: r.bottom,
          }),
        )
      })
  await openSelection()
  await p
    .locator('.immersive .appMenu')
    .getByText(/读音 · あめ/)
    .waitFor()
  await button('复制假名').waitFor()
  if (process.env.VOICE_TEST_DICT) {
    await p.locator('.readSelection .dictionaryResults').getByText(/雨天/).waitFor()
  } else {
    await p.getByText(/添加日中词库后/).waitFor()
  }
  await button('生成配音').waitFor()
  await shot('readSelection')
  if (process.env.VOICE_TEST_WORD) {
    const generate = async (name, cached) => {
      const next = p.waitForResponse((r) => r.url().endsWith('/reader-speech/generate'))
      await button(name).click()
      const response = await next
      assert(response.ok(), await response.text())
      const clip = await response.json()
      assert.equal(clip.cached, cached)
      await p
        .locator('.appMenu')
        .getByText('再次播放', { exact: true })
        .or(p.locator('.speechNotice'))
        .waitFor({ timeout: 150000 })
      assert.equal(
        await p
          .locator('.speechNotice')
          .textContent({ timeout: 100 })
          .catch(() => ''),
        '',
      )
      return clip.key
    }
    const key = await generate('生成配音', false)
    assert.equal(await generate('再次播放', true), key)
    assert(fs.statSync(path.join(data, 'reader-speech', key + '.wav')).size > 44)
    const history = path.join(data, 'generations')
    assert(!fs.existsSync(history) || !fs.readdirSync(history).length)
  }
  await button('从这句播放').click()
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input')?.value > 0.49)
  await blank()
  await expectHighlight('prefix')
  await expectSweep(false)
  await button('暂停').click()
  await expectHighlight('off')
  assert(await paper.locator('.readingSweep').isHidden())
  assert(await button('下一句').isDisabled())
  const rate = p.getByRole('combobox', { name: '播放倍速' })
  await rate.click()
  await p.locator('dialog.immersive .rxMenu').waitFor()
  await p.keyboard.press('Escape')
  await p.locator('.rxMenu').waitFor({ state: 'detached' })
  await rate.click()
  await p.getByRole('option', { name: '2×', exact: true }).click()
  await button('上一句').click()
  await button('暂停').waitFor()
  assert(await button('上一句').isDisabled())
  assert.equal(await p.locator('.immersive audio').evaluate((el) => el.playbackRate), 2)
  await p.waitForFunction(() => [...CSS.highlights.get('read-prefix')][0].toString().length > 1)
  await paper.locator('.readingNow[data-line="1"]').waitFor()
  await button('上一句').click()
  await button('下一句').click()
  await button('暂停').click()
  await button('关闭阅读设置').click()
  await p.keyboard.press('Comma')
  await paper.locator('.readingNow[data-line="0"]').waitFor()
  await p.keyboard.press('Period')
  await paper.locator('.readingNow[data-line="1"]').waitFor()
  await blank()
  await button('暂停').click()
  await rate.click()
  await p.getByRole('option', { name: '1.25×', exact: true }).click()
  await p.getByRole('switch', { name: '显示状态' }).click()
  await p.locator('.readingStatus').waitFor()
  await p.getByRole('switch', { name: '显示章节' }).click()
  await paper.locator('header').waitFor()
  const voicePicker = p.getByRole('combobox', { name: '选词默认音色' })
  await voicePicker.waitFor()
  assert.equal(await voicePicker.innerText(), '基础音色')
  const sleep = p.getByRole('combobox', { name: '定时停止' })
  await sleep.click()
  await p.getByRole('option', { name: '10 分钟', exact: true }).click()
  assert.match(await sleep.innerText(), /停止/)
  await sleep.click()
  assert.ok(await p.getByRole('option', { name: /停止/ }).isDisabled())
  await p.getByRole('option', { name: '关闭', exact: true }).click()
  await button('打开缓存目录').waitFor({ state: 'attached' })
  await p.locator('.readerCache').getByText(/1 GiB/).waitFor({state:'attached'})
  await shot('readMenu')
  const voiceSaved = p.waitForResponse((r) => r.url().endsWith('/reader-speech/voice'))
  await voicePicker.click()
  await p.getByRole('option', { name: '阅读测试', exact: true }).click()
  assert((await voiceSaved).ok())
  await p.locator('.readingOptions .readerVoice').scrollIntoViewIfNeeded()
  await shot('readVoice')
  const field = (label) => p.getByRole('spinbutton', { name: label, exact: true })
  await button('竖排').click()
  await button('暖纸').click()
  await button('黑体').click()
  await field('字号').fill('27')
  await field('列距').fill('1.6')
  await field('段距').fill('0.55')
  await field('字距').fill('0.12')
  await field('首行缩进').fill('1')
  const flow = paper.locator('.readingFlow')
  const style = () =>
    paper
      .locator('article p')
      .first()
      .evaluate((el) => {
        const s = getComputedStyle(el)
        return [s.writingMode, s.fontSize, s.lineHeight, s.letterSpacing, s.textIndent]
      })
  assert.deepEqual(await style(), ['vertical-rl', '27px', '43.2px', '3.24px', '27px'])
  assert.equal(await paper.locator('.readingNow').getAttribute('data-line'), '1')
  const progressive = p.getByRole('switch', { name: '逐字高亮（估算）' })
  await button('播放').click()
  await expectSweep(true)
  await button('暂停').click()
  await progressive.click()
  await expectHighlight('off')
  await button('播放').click()
  await expectHighlight('sentence')
  await button('暂停').click()
  await expectHighlight('off')
  await button('页面边距').click()
  for (const [name, value] of Object.entries({ 上: 10, 下: 15, 左: 20, 右: 25 }))
    await field(name + '边距').fill(String(value))
  const rect = await flow.boundingBox(),
    box = await paper.boundingBox()
  assert(Math.abs(rect.width - box.width * 0.55) < 1 && Math.abs(rect.height - box.height * 0.75) < 1)
  assert(Math.abs(rect.x - box.width * 0.2) < 1 && Math.abs(rect.y - box.height * 0.1) < 1)
  await shot('verticalMenu')
  await button('关闭阅读设置').click()
  await shot('read')
  await p.keyboard.press('Escape')
  await paper.waitFor({ state: 'detached' })
  await p.locator('.rChapters button').first().click()
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input')?.value > 0.49)
  await p.locator('.readingStatus').waitFor()
  assert.deepEqual(await style(), ['vertical-rl', '27px', '43.2px', '3.24px', '27px'])
  await expectHighlight('off')
  assert.equal(await p.locator('.immersive').getAttribute('data-paper'), 'paper')
  await blank()
  assert.equal(await rate.innerText(), '1.25×')
  await button('返回章节').click()
  await p.locator('.rChapters button').nth(1).click()
  await paper.waitFor()
  await p.mouse.move(550, 420)
  await p.mouse.wheel(0, 1500)
  await p.waitForFunction(() => document.querySelector('.readingFlow').scrollLeft < -1000)
  const middle = () =>
    flow.evaluate((el) => {
      const b = el.getBoundingClientRect()
      return [...el.querySelectorAll('p')].findIndex(
        (row) => row.getBoundingClientRect().left < b.left + b.width / 2,
      )
    })
  await blank()
  const before = await middle()
  assert(before > 2)
  await button('横排').click()
  const target = paper.locator('article p').nth(before)
  assert(
    await target.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        b = el.closest('.readingFlow').getBoundingClientRect()
      return r.top < b.bottom && r.bottom > b.top
    }),
  )
  await button('竖排').click()
  await button('关闭阅读设置').click()
  await p.keyboard.press('Home')
  // Fractional insets can round the vertical-rl origin to 1px on Chromium.
  await p.waitForFunction(() => Math.abs(document.querySelector('.readingFlow').scrollLeft) <= 1)
  await p.keyboard.press('ArrowLeft')
  await p.waitForFunction(() => document.querySelector('.readingFlow').scrollLeft < -10)
  await blank()
  await button('分页').click()
  await button('关闭阅读设置').click()
  const status = p.locator('.readingStatus')
  const pageNum = async () =>
    (await status.innerText())
      .match(/第 (\d+) \/ (\d+) 页/)
      .slice(1)
      .map(Number)
  await p.keyboard.press('Home')
  assert.equal((await pageNum())[0], 1)
  await p.keyboard.press('ArrowLeft')
  assert.equal((await pageNum())[0], 2)
  await p.keyboard.press('PageDown')
  assert.equal((await pageNum())[0], 3)
  await shot('pagesVertical')
  await p.keyboard.press('Escape')
  await paper.waitFor({ state: 'detached' })
  const mark = (folder) => JSON.parse(fs.readFileSync(path.join(folder, 'reading.json')))
  await p.locator('.rContinue').filter({ hasText: '長い章' }).locator('button').click()
  await paper.waitFor()
  assert.equal((await pageNum())[0], 3)
  await blank()
  await button('横排').click()
  await button('关闭阅读设置').click()
  await p.keyboard.press('Home')
  await button('下一页').click()
  assert.equal((await pageNum())[0], 2)
  await p.keyboard.press('End')
  const [end, count] = await pageNum()
  assert(count > 3 && end === count)
  await shot('pagesLast')
  await p.keyboard.press('PageUp')
  await p.keyboard.press('Escape')
  await paper.waitFor({ state: 'detached' })
  const saved = mark(dir)
  assert.equal(saved.chapter, long.id)
  assert(saved.index > 40)
  await button('‹ 返回书架').click()
  await p.locator('.rShelf button').filter({ hasText: '海の音' }).click()
  await p.locator('.rChapters button').first().click()
  await paper.waitFor()
  await p.keyboard.press('PageDown')
  const duration = narrated.length * 3.25
  await p.waitForFunction(() => {
    const f = +document.querySelector('.immersive .wave input')?.value
    return f > 0 && f < 0.08
  })
  assert.equal((await pageNum())[0], 2)
  await p.keyboard.press('PageDown')
  await shot('pagesHorizontal')
  await p.keyboard.press('Escape')
  await paper.waitFor({ state: 'detached' })
  assert(mark(other).seconds > 0)
  assert.deepEqual(mark(dir), saved)
  await p.reload()
  await p.locator('#reader').click()
  const resumeBook = (name) =>
    p.locator('.shelfItem').filter({ hasText: name }).locator('.resumeBook').click()
  await resumeBook('海の音')
  await paper.waitFor()
  assert.equal((await pageNum())[0], 3)
  await p.waitForFunction(
    (t) => Math.abs(+document.querySelector('.immersive .wave input')?.value - t) < 0.00001,
    mark(other).seconds / duration,
  )
  await blank()
  await button('关闭阅读设置').click()
  await p.keyboard.press('Home')
  await p.keyboard.press('Space')
  await p.waitForFunction(() => document.querySelector('.readingStatus').textContent.includes('第 2 /'))
  await p.keyboard.press('PageDown')
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input').value > 0.14)
  await p.keyboard.press('Space')
  await p.waitForFunction(() => document.querySelector('.readingStatus').textContent.includes('暂停'))
  await blank()
  await button('竖排').click()
  await button('关闭阅读设置').click()
  await p.keyboard.press('Home')
  await p.keyboard.press('ArrowLeft')
  await p.waitForFunction(() => {
    const v = +document.querySelector('.immersive .wave input').value
    return v > 0 && v < 0.1
  })
  assert.equal((await pageNum())[0], 2)
  await blank()
  await button('横排').click()
  await button('连续滚动').click()
  await button('关闭阅读设置').click()
  await p.keyboard.press('End')
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input')?.value > 0.55)
  await p.keyboard.press('Escape')
  await paper.waitFor({ state: 'detached' })
  await p.locator('.rContinue button').click()
  await paper.waitFor()
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input')?.value > 0.55)
  assert(await flow.evaluate((el) => el.scrollTop > el.clientHeight))
  await blank()
  await button('关闭阅读设置').click()
  await p.keyboard.press('Home')
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input')?.value === 0)
  await p.keyboard.press('Escape')
  await paper.waitFor({ state: 'detached' })
  await p.locator('.rChapters button').last().click()
  await paper.waitFor()
  assert.equal(await paper.locator('article p').count(), 6)
  assert.equal(await paper.locator('span[title="从这句播放"]').count(), 1)
  await blank()
  await p.getByText('已配音 1 / 6 句').waitFor()
  await p.getByText(/第 2 句可播放/).waitFor()
  assert((await button('播放').boundingBox()).width >= 60)
  await button('播放').click()
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input').value > 0.04)
  await button('暂停').click()
  assert.equal(await paper.locator('.readingNow').getAttribute('data-line'), '1')
  assert(await button('上一句').isDisabled())
  assert(await button('下一句').isDisabled())
  await shot('partialPlayback')
  const arrow = await backArrow.boundingBox()
  assert(arrow.x < 24 && arrow.y < 24)
  await backArrow.click()
  await p.locator('.rContinue button').click()
  await paper.waitFor()
  await p.waitForFunction(() => +document.querySelector('.immersive .wave input').value > 0.04)
  assert.equal(await paper.locator('.readingNow').getAttribute('data-line'), '1')
  await expectHighlight('off')
  await blank()
  await button('播放').click()
  await button('暂停').waitFor()
  await p.locator('.immersive audio').evaluate((el) => {
    el.currentTime = el.duration - 0.25
  })
  await button('播放').waitFor()
  await expectHighlight('off')
  await button('关闭阅读设置').click()
  await p.keyboard.press('Escape')
  await paper.waitFor({ state: 'detached' })
  await button('‹ 返回书架').click()
  await resumeBook('雨の日')
  await paper.waitFor()
  await blank()
  await button('分页').click()
  await button('关闭阅读设置').click()
  assert.equal((await pageNum())[0], count - 1)
  await blank()
  await button('恢复默认').click()
  assert.equal((await style())[0], 'horizontal-tb')
  await button('返回章节').click()
  await p.locator('.rChapters button').last().click()
  await paper.waitFor()
  await blank()
  await p.getByText(/还有 1 句未配音/).waitFor()
  assert(await button('播放').isDisabled())
  await button('返回章节').click()
  await p.locator('#books').click()
  await button('发音词典').click()
  await p.getByLabel('假名读音', { exact: true }).fill('ことり')
  await p.getByText('查看本书读音变化 · 2 句').waitFor()
  await button('关闭词典').click()
  await button('放弃修改').click()
  await p.locator('#sys').click()
  await button('生成与阅读').click()
  const selectVoice = p.getByLabel('选词默认音色')
  assert.equal(await selectVoice.innerText(), '阅读测试')
  await selectVoice.scrollIntoViewIfNeeded()
  await shot('readerSpeechSettings')
  if (process.env.VOICE_TEST_WORD) {
    await button('清空缓存').click()
    await p.locator('dialog').getByRole('button', { name: '清空缓存' }).click()
    await p.locator('.readerCache').getByText(/0 条/).waitFor()
    assert.equal(fs.readdirSync(path.join(data, 'reader-speech')).length, 0)
  }
  if (process.env.VOICE_TEST_READING === 'gpu') {
    await setupSpeech()
    for (const model of ['v5', 'v4.1']) {
      const options = { model, steps: 8 }
      const result = await post('pronunciation/audition', {
        ...JSON.parse(fs.readFileSync(path.join(data, 'pronunciation.json'))),
        shared: [{ word: '雨', kana: 'あめ', enabled: true }],
        local: [],
        text: '雨が降りました。',
        options,
      })
      assert(result.ok(), await result.text())
      const dir = path.join(data, 'generations')
      let records = []
      for (let i = 0; i < 150; i++) {
        await p.waitForTimeout(1000)
        records = fs.existsSync(dir)
          ? fs
              .readdirSync(dir)
              .map((d) => path.join(dir, d, 'info.json'))
              .filter((f) => fs.existsSync(f))
              .map((f) => JSON.parse(fs.readFileSync(f)))
              .filter((r) => r.model === model)
          : []
        if (records.length === 2) break
        if (
          fs.existsSync(path.join(data, 'server.log')) &&
          fs.statSync(path.join(data, 'server.log')).size
        )
          console.log('check server log')
      }
      assert.equal(records.length, 2)
      assert.equal(records[0].seed, records[1].seed)
      assert(records.every((r) => r.text === '雨が降りました。' && r.duration > 0))
      assert.equal(records.filter((r) => r.spokenText === 'あめが降りました。').length, 1)
      console.log(
        'PASS paired synthesis',
        model,
        records.map((r) => r.duration),
      )
    }
  }
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(data, 'pronunciation.json'))).books[id][0].kana,
    'たかなし',
  )
}
