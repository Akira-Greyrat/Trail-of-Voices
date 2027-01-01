const assert = require('node:assert/strict')
const fs = require('node:fs'),
  path = require('node:path')
module.exports = async ({ p, button, shot, data, post }) => {
  p.setDefaultTimeout(6500)
  const id = '20260801_000000_000001',
    dir = path.join(data, 'books', id)
  const png = '0.png'
  fs.mkdirSync(path.join(dir, 'images'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'images', png),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  )
  const chapters = ['晴天', '雨天'].map((title, i) => {
    const cid = (i ? 'b' : 'a').repeat(32)
    const lines = ['おはよう。', '遠くの空を見た。'].map((text, j) => {
      const key = String(i * 2 + j + 1),
        pin = id.slice(0, -1) + key,
        here = path.join(dir, 'audio', pin)
      fs.mkdirSync(here, { recursive: true })
      const wav = Buffer.alloc(44 + 96000 * 2)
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
      fs.writeFileSync(path.join(here, 'sample.wav'), wav)
      const line = { id: key.repeat(32), text, role: '旁白', pin, params: {}, gap: 0, seed: 0 }
      fs.writeFileSync(
        path.join(here, 'info.json'),
        JSON.stringify({
          id: pin,
          chapterId: cid,
          lineId: line.id,
          text,
          role: '旁白',
          duration: 2,
          importedFile: 'sample.wav',
        }),
      )
      return line
    })
    return {
      id: cid,
      title,
      lead: 0,
      lines,
      pictures: [
        { image: png, after: '' },
        { image: png, after: lines[0].id },
      ],
    }
  })
  fs.writeFileSync(
    path.join(dir, 'book.json'),
    JSON.stringify({
      id,
      title: '空の色',
      revision: 1,
      cover: png,
      roles: { 旁白: {} },
      defaults: {},
      chapters,
    }),
  )
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'reading.json')))
  const route = 'reader/' + id + '/' + chapters[0].id
  const page = await (await post(route, {})).json()
  assert.deepEqual(page.cueLines, [1, 3])
  assert.equal(page.sentenceCount, 2)
  await p.click('#reader')
  await p.locator('.shelfMore').click()
  await button('编辑书籍信息').click()
  await p.getByLabel('书名', { exact: true }).fill('夏日')
  await button('☆ 收藏').click()
  await button('保存').click()
  await p.getByRole('combobox', { name: '书架布局' }).click()
  await p.getByRole('option', { name: '大封面' }).click()
  await p.getByRole('combobox', { name: '阅读状态' }).click()
  await p.getByRole('option', { name: '我的收藏' }).click()
  await p.locator('.rShelf img[src]').waitFor()
  await p.locator('.rShelf b').first().click()
  await p.locator('.rChapters button').first().click()
  const paper = p.locator('.readingPaper')
  const blank = () => paper.click({ position: { x: 12, y: 110 } })
  await blank()
  const mode = p.getByRole('switch', { name: '插图独立成页' })
  assert.equal(await mode.getAttribute('aria-checked'), 'true')
  const flow = p.locator('.readingPaper > .readingFlow')
  const extent = () => flow.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const pic = el.querySelector('.bookPicture').getBoundingClientRect()
    return el.dataset.vertical === 'true' ? pic.width / rect.width : pic.height / rect.height
  })
  assert(Math.abs((await extent()) - 1) < 0.01)
  await button('分页').click()
  for (const dir of ['横排', '竖排']) {
    await button(dir).click()
    assert(Math.abs((await extent()) - 1) < 0.01)
    await mode.click()
    assert((await extent()) < 0.6)
    await mode.click()
    assert(Math.abs((await extent()) - 1) < 0.01)
  }
  await p.getByText('已配音 2 / 2 句').waitFor()
  await p.getByText('自动播放下一章').click()
  await button('关闭阅读设置').click()
  await p.locator('.bookPicture img[src]').first().click()
  await p.locator('.artZoom img[src]').waitFor()
  await p.keyboard.press('Escape')
  await p.keyboard.press('PageDown')
  await p.waitForFunction(() => document.querySelector('.readingFlow').scrollTop > 0)
  await p.keyboard.press('PageDown')
  await blank()
  await p.locator('.addMark summary').click()
  await p.locator('.addMark input').fill('回到插图')
  await button('保存书签').click()
  await p.getByText('书签已保存').waitFor()
  await button('返回章节').last().click()
  await p.locator('.rContinue').waitFor()
  assert.equal(read().picture, 'pic-1-0.png')
  await p.locator('.shelfLocations summary').click()
  await p.getByText('回到插图').click()
  await p.locator('dialog.immersive').waitFor()
  await blank()
  await button('播放').click()
  await p.locator('.readingNow').waitFor()
  await button('关闭阅读设置').click()
  await p.locator('.listeningArt img[src]').waitFor()
  const full = button('收起插图，继续看正文')
  assert.equal((await full.boundingBox()).width, p.viewportSize().width)
  await full.click()
  await full.waitFor({ state: 'detached' })
  await p.waitForFunction(() =>
    document.querySelector('.readingOptions small')?.textContent.includes('雨天'),
  )
  await p.locator('.readingNow').waitFor()
  await full.waitFor()
  await p.keyboard.press('Escape')
  await full.waitFor({ state: 'detached' })
  await p.keyboard.press('Escape')
  await p.locator('.rContinue').waitFor()
  assert.equal(read().chapter, chapters[1].id)
  await p.locator('dialog.immersive').waitFor({ state: 'detached' })
  await p.locator('.shelfLocations input').fill('遠く')
  await button('搜索正文').click()
  await p.getByText('2 条结果').waitFor()
  await p.click('#books')
  const summary = p.locator('.bookTree summary').first()
  await summary.waitFor()
  if (!(await p.locator('.bookTree nav button').first().isVisible())) await summary.click()
  await p.locator('.bookTree nav button').first().click()
  await button('插图').click()
  const folderRoute = '**/api/books/' + id + '/folder'
  await p.route(folderRoute, route => route.fulfill({ json: { ok: true } }))
  const opened = p.waitForRequest(folderRoute)
  await button('打开图片所在目录').click()
  assert.deepEqual((await opened).postDataJSON(), { images: true })
  await p.unroute(folderRoute)
  const picker = p.waitForEvent('filechooser')
  await button('添加图片').click()
  await (await picker).setFiles(path.join(dir, 'images', png))
  await p.locator('.artEdit img').waitFor()
  await p.getByRole('combobox', { name: '图片位置' }).click()
  await p.getByRole('option', { name: /^第 2 句后/ }).click()
  await button('设为封面').click()
  await shot('artEditor')
  await button('保存图片').click()
  await p.locator('.artEditor').waitFor({ state: 'detached' })
  await p.locator('.artStrip').last().waitFor()
  assert.equal(await p.locator('.artStrip').count(), 3)
  const result = await (await post(route, {})).json()
  assert.equal(result.lines[0].image, png)
  assert.equal(result.lines.at(-1).image, JSON.parse(fs.readFileSync(path.join(dir, 'book.json'))).cover)
  assert.equal(result.path, page.path)
  await shot('artScript')
  const wav = path.join(dir, 'audio', chapters[0].lines[0].pin, 'sample.wav')
  fs.writeFileSync(wav.replace('.wav', '.srt'), '1\n00:00:00,000 --> 00:00:01,900\n音频字幕')
  await p.route('**/api/choose', (r) => r.fulfill({ json: wav }))
  await p.click('#reader')
  await button('导入音频').click()
  await p.locator('.rChapters').getByText('同步字幕').click()
  await p.locator('.readingFlow').getByText('音频字幕').waitFor()
  await blank()
  await button('播放').click()
  await p.locator('.readingNow').waitFor()
  await button('暂停').click()
  await button('返回章节').last().click()
  await p.locator('dialog.immersive').waitFor({ state: 'detached' })
  await p.getByText(/上次听到/).waitFor()
}
