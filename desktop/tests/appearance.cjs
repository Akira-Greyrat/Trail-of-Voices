const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

async function opening(page, skin, data) {
  const panel = page.locator('#studioOpening')
  await page.locator('#studioOpening[open][data-ready]').waitFor({ timeout: 3500 })
  assert.equal(await panel.getAttribute('data-skin'), skin)
  assert.ok(await panel.evaluate(el => {
    const bounds = el.querySelector('canvas').getBoundingClientRect()
    const style = getComputedStyle(el)
    return el.matches(':modal') && bounds.x === 0 && bounds.y === 0 &&
      bounds.width === innerWidth && bounds.height === innerHeight &&
      style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderRadius === '0px'
  }))
  if (data) {
    await page.waitForTimeout(2950)
    assert.ok(await panel.isVisible())
    await page.screenshot({ path: path.join(data, skin + '-opening.png') })
  } else if (skin === 'azure') {
    await page.keyboard.press('Escape')
  } else {
    await page.getByRole('button', { name: '跳过开屏动画' }).click()
  }
  await panel.waitFor({ state: 'detached', timeout: data ? 3300 : 1000 })
}

async function checkWaveform(page, data, prefix = '') {
  const id = '20261218_214000_000002'
  const wav = execFileSync(path.resolve(__dirname, '../../runtime/ffmpeg/ffmpeg.exe'), [
    '-v', 'error', '-f', 'lavfi', '-i',
    'aevalsrc=0.01*sin(1250*t)*sin(2.5*t)^2*(0.55+0.3*sin(27*t)+0.15*sin(71*t)):d=4:s=24000',
    '-f', 'wav', 'pipe:1',
  ], { windowsHide: true })
  const output = '**/api/tts/audio/outputs/' + id
  await page.route(output, (route) => route.fulfill({ body: wav, contentType: 'audio/wav' }))
  await page.route('**/api/tts/info', async (route) => {
    const json = await (await route.fetch()).json()
    json.history = [{ id, text: '波形测试', voiceName: '测试', duration: 4, steps: 40, seed: 42 }]
    await route.fulfill({ json })
  })
  await page.reload()
  await opening(page, prefix ? 'endfield' : 'azure')
  await page.click('#generate')
  const player = page.locator('#ttsOutput .player')
  const slider = player.getByRole('slider', { name: '播放位置' })
  await player.getByText('0:04.00').waitFor({ timeout: 5000 })
  await player.locator('audio').evaluate((node) => { node.muted = true })
  await player.getByRole('button', { name: '播放', exact: true }).click()
  await player.getByRole('button', { name: '暂停', exact: true }).click()
  for (const [colorScheme, width] of [['light', 1707], ['dark', 970]]) {
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width, height: 850 })
    await page.locator(colorScheme === 'dark' ? 'html.night:not(.themeSweep)' : 'html:not(.night,.themeSweep)')
      .waitFor({ timeout: 3000 })
    await slider.scrollIntoViewIfNeeded()
    const box = await slider.boundingBox()
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width * 0.2, y)
    await page.mouse.down()
    assert.ok(Math.abs(Number(await slider.inputValue()) - 0.2) < 0.01)
    await page.mouse.move(box.x + box.width * 0.58, y, { steps: 5 })
    await page.mouse.up()
    assert.ok(Math.abs(Number(await slider.inputValue()) - 0.58) < 0.01)
    await slider.press('ArrowRight')
    const time = await player.locator('audio').evaluate((node) => node.currentTime)
    assert.ok(Math.abs(time - 2.42) < 0.04)
    await slider.blur()
    await page.mouse.move(0, 0)
    const head = await player.locator('.bars i').boundingBox()
    assert.ok(Math.abs(head.x + head.width / 2 - box.x - box.width * time / 4) < 1)
    await player.screenshot({ path: path.join(data, prefix + 'Wave-' + colorScheme + '.png') })
  }
  await page.unroute(output)
  await page.unroute('**/api/tts/info')
}

module.exports = async function appearance(page, data) {
  const button = (name) => page.getByRole('button', { name, exact: true })
  const toggle = (name) => page.getByRole('switch', { name, exact: true })
  const root = page.locator('html')
  async function checkShelfMenu(name) {
    const status = page.getByRole('combobox', { name: '阅读状态' })
    const bounds = await status.boundingBox()
    await status.click()
    const menu = page.getByRole('listbox')
    await menu.locator('.rxOption[data-state=checked] .rxTick').waitFor()
    assert.equal(await menu.getByRole('option').count(), 5)
    await menu.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
    await page.screenshot({
      path: path.join(data, name + '-shelf-menu.png'),
      clip: { x: bounds.x - 10, y: bounds.y - 10, width: 524, height: 260 },
    })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
    assert.ok(await status.evaluate(el => el === document.activeElement))
    assert.ok(await page.locator('.shelfBar .rxText').evaluateAll(labels =>
      labels.length >= 3 && labels.every(el => el.scrollWidth <= el.clientWidth + 1)))
  }
  const shot = async (name) => {
    await page.waitForTimeout(340)
    assert.ok(await page.locator('#main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), name)
    await page.screenshot({ path: path.join(data, name + '.png') })
  }
  const save = async (control) => {
    const [res] = await Promise.all([page.waitForResponse('**/api/preferences'), control.click()])
    assert.ok(res.ok())
  }
  async function checkSweep(name, dark, change) {
    // Hold both frames halfway through the wipe for visual regression checks.
    const pause = await page.addStyleTag({ content: `
      .themeSweep::view-transition-new(root), .themeSweep::view-transition-old(root) {
        animation-play-state: paused;
        animation-timing-function: linear;
        animation-delay: -220ms;
      }` })
    await change()
    await page.waitForFunction(() => document.getAnimations()
      .filter(a => ['sweepIn', 'sweepOut'].includes(a.animationName)).length === 2, null, { timeout: 3000 })
    assert.equal(await root.evaluate(el => el.classList.contains('night')), dark)
    await page.screenshot({ path: path.join(data, name + '-sweep.png') })
    await pause.evaluate(el => el.remove())
    await page.locator('html.themeSweep').waitFor({ state: 'detached', timeout: 3000 })
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
  await page.setViewportSize({ width: 1360, height: 850 })
  await page.click('#sys')
  await button('蔚蓝档案').waitFor()
  await checkSweep('Default', true, () => save(button('深色')))
  await checkSweep('Light', false, () => save(button('浅色')))
  await save(button('深色'))
  await page.locator('html.night.themeSweep').waitFor({ timeout: 2000 })
  await page.keyboard.press('Shift')
  await page.locator('html.night:not(.themeSweep)').waitFor({ timeout: 2000 })
  await save(button('浅色'))
  await page.locator('html:not(.night,.themeSweep)').waitFor({ timeout: 2000 })
  await save(button('跟随系统'))
  assert.equal(await page.locator('.themeSweep').count(), 0)
  assert.equal(await button('默认').getAttribute('aria-pressed'), 'true')
  const follow = toggle('跟随主题')
  const currentIcon = () => page.locator('.iconSamples [aria-pressed=true] img').getAttribute('data-icon')
  assert.equal(await follow.getAttribute('aria-checked'), 'true')
  assert.equal(await currentIcon(), 'default')
  await page.locator('.iconSamples img').evaluateAll(images => Promise.all(images.map(img => img.decode())))
  await save(button('终末地图标'))
  assert.equal(await follow.getAttribute('aria-checked'), 'false')
  assert.equal(await page.locator('#drag .appIcon').getAttribute('data-icon'), 'endfield')
  const accent = await root.getAttribute('data-accent')
  await save(button('蔚蓝档案'))
  await opening(page, 'azure', data)
  await page.locator('html.azure.azureMotion').waitFor()
  assert.equal(await currentIcon(), 'endfield')
  await page.reload()
  await opening(page, 'azure')
  await page.click('#about')
  const aboutIcon = page.locator('.aboutBrand .appIcon')
  await aboutIcon.waitFor()
  assert.equal(await aboutIcon.getAttribute('data-icon'), 'endfield')
  assert.ok(await aboutIcon.evaluate(img => img.src === document.querySelector('link[rel=icon]').href))
  await page.click('#sys')
  await save(follow)
  assert.equal(await currentIcon(), 'azure')
  await page.locator('.iconSamples').screenshot({ path: path.join(data, 'App-icons.png') })
  const title = page.locator('#drag img.azureTitle')
  await title.evaluate((img) => img.decode())
  assert.equal(await title.evaluate((img) => getComputedStyle(img).pointerEvents), 'none')
  assert.equal(await page.locator('#drag span, #drag svg').count(), 0)
  assert.equal(await title.evaluate((img) => getComputedStyle(img).filter), 'none')
  await save(toggle('自定义鼠标指针'))
  await page.locator('html.azureCursor').waitFor()
  assert.match(await page.locator('#home').evaluate((el) => getComputedStyle(el).cursor), /svg/)
  await shot('Appearance')
  await page.click('#home')
  await page.locator('.azureBurst').waitFor({ state: 'attached', timeout: 1000 })
  assert.equal(await page.locator('.workflowArt').count(), 5)
  await page.mouse.move(0, 0)
  await shot('Azure')
  // Exercise the generation UI without starting a model or writing audio.
  const task = {
    state: 'running', kind: 'tts', label: '生成', id: 'progress-test', revision: 100000,
    msg: '正在加载生成模型', waiting: 0, pending: [], recent: [], completions: { done: 0, error: 0 },
  }
  await page.route('**/api/tasks', (route) => route.fulfill({ json: task }))
  await page.reload()
  await opening(page, 'azure')
  await page.click('#generate')
  const progress = page.locator('.synthActions + .meterLine .meter')
  await progress.waitFor({ timeout: 5000 })
  for (const width of [1707, 970]) {
    await page.setViewportSize({ width, height: 850 })
    const gaps = await progress.evaluate((el) => {
      const fill = el.firstElementChild
      const animation = fill.getAnimations().find((a) => a instanceof CSSAnimation)
      animation.pause()
      const track = el.getBoundingClientRect()
      return [0, 1, 2, 0.5].map((t) => {
        animation.currentTime = animation.effect.getTiming().duration * t
        const rect = fill.getBoundingClientRect()
        if (t === 0.5) return (rect.left + rect.right - track.left - track.right) / 2
        return t === 1 ? track.right - rect.right : rect.left - track.left
      })
    })
    assert.ok(gaps.every((gap) => Math.abs(gap) < 1), 'meter sweep ' + width + ' ' + gaps)
    await page.locator('.synthActions').locator('..').screenshot({ path: path.join(data, 'Meter-' + width + '.png') })
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await progress.evaluate((el) => el.firstElementChild.getAnimations().length), 0)
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'dark' })
  task.percent = 42
  await page.reload()
  await opening(page, 'azure')
  await page.click('#generate')
  await page.locator('.synthActions + .meterLine .meter[aria-valuenow="42"]').waitFor({ timeout: 5000 })
  await progress.evaluate((el) => {
    const fill = el.firstElementChild
    if (Math.abs(fill.getBoundingClientRect().width / el.getBoundingClientRect().width - 0.42) > 0.001)
      throw new Error('Incorrect generation percentage')
  })
  await page.locator('.synthActions').locator('..').screenshot({ path: path.join(data, 'Meter-night.png') })
  await page.unroute('**/api/tasks')
  await checkWaveform(page, data)
  await page.emulateMedia({ colorScheme: 'light' })
  await page.reload()
  await opening(page, 'azure')
  await page.locator('html.azure #home').waitFor()
  await page.setViewportSize({ width: 1707, height: 1067 })
  await page.click('#hamburger')
  for (const id of ['generate', 'github']) {
    await page.click('#' + id)
    const heading = page.locator('main.' + id + ' h1').first()
    await heading.waitFor()
    await heading.evaluate((el) => document.fonts.ready.then(() => true))
    const room = await heading.evaluate((el) => {
      const text = document.createRange()
      text.selectNodeContents(el)
      return el.getBoundingClientRect().right - text.getBoundingClientRect().right
    })
    assert.ok(room >= 3, id + ' italic heading needs room for the last glyph')
    await shot('Wide-' + id)
  }
  const grid = (selector) => page.locator(selector).evaluate((el) => {
    const { x, width } = el.getBoundingClientRect()
    return { x, width, columns: getComputedStyle(el).gridTemplateColumns }
  })
  const github = await grid('.ghCards')
  const books = ['春の風', '夏の空', '秋の海', '冬の朝', '星の光'].map((title, i) => ({
    id: String(i), title, tags: ['小说'], format: 'epub', chapters: [{ id: '1', title: '第一章', count: 10 }],
    progress: { chapter: '1', index: i }, added: i, lastRead: i,
  }))
  await page.route('**/api/ebooks', (route) => route.fulfill({ json: books }))
  await page.click('#reader')
  await page.locator('.shelfItem').nth(4).waitFor()
  await shot('Wide-reader')
  assert.deepEqual(await grid('.rShelf'), github)
  await page.setViewportSize({ width: 970, height: 680 })
  await shot('Narrow-reader')
  await checkShelfMenu('Azure')
  await page.getByRole('combobox', { name: '标签筛选' }).click()
  await page.getByRole('option', { name: '小说' }).click()
  await page.unroute('**/api/ebooks')
  await page.click('#hamburger')
  await page.setViewportSize({ width: 1360, height: 850 })
  await page.click('#home')
  await page.reload()
  await opening(page, 'azure')
  await page.locator('html.azure.azureCursor .workflowArt').first().waitFor()
  await checkSweep('Azure', true, () => page.emulateMedia({ colorScheme: 'dark' }))
  assert.equal(await page.locator('#studioOpening').count(), 0)
  await page.locator('html.azure.night').waitFor()
  await title.evaluate((img) => img.decode())
  assert.notEqual(await title.evaluate((img) => getComputedStyle(img).filter), 'none')
  await shot('Night')
  await page.click('#setup')
  await button('生成与训练').click()
  await page.locator('#tts-v5').waitFor()
  await shot('SetupNight')
  await page.click('#cover')
  await page.locator('.flowSteps').waitFor({ timeout: 5000 })
  await shot('CoverNight')
  assert.equal(
    await page.locator('.flowSteps [aria-current=step]').evaluate((el) => getComputedStyle(el).opacity),
    '1',
  )
  if (process.env.VOICE_THEME_REVIEW) {
    await page.click('#hamburger')
    for (const pageId of [
      'home',
      'library',
      'training',
      'generate',
      'books',
      'reader',
      'github',
      'about',
      'extract',
    ]) {
      await page.click('#' + pageId)
      await page.locator('main.' + pageId).waitFor()
      await shot(pageId)
    }
    await page.click('#hamburger')
  }
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
  await page.locator('html.azure:not(.azureMotion):not(.night)').waitFor()
  await page.click('#home')
  assert.equal(await page.locator('.azureBurst').count(), 0)
  await page.setViewportSize({ width: 970, height: 680 })
  await shot('Narrow')
  await page.click('#sys')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await save(toggle('点击光效'))
  await save(toggle('页面过渡与任务完成动效'))
  await page.click('#home')
  assert.equal(await page.locator('.azureBurst').count(), 0)
  assert.equal(await page.locator('html.azureMotion').count(), 0)
  await page.click('#sys')
  await save(toggle('减少动画'))
  assert.ok(await toggle('点击光效').isDisabled())
  assert.ok(await toggle('开屏动画').isDisabled())
  await save(toggle('减少动画'))
  await save(button('默认'))
  await page.locator('html:not(.azure):not(.azureCursor)').waitFor()
  assert.equal(await title.count(), 0)
  assert.equal(await page.locator('#drag span').innerText(), '声の軌跡')
  assert.equal(await root.getAttribute('data-accent'), accent)
  await page.click('#home')
  assert.equal(await page.locator('.workflowArt').count(), 0)
  assert.doesNotMatch(await page.locator('#home').evaluate((el) => getComputedStyle(el).cursor), /svg/)
  await page.click('#sys')
  await save(button('终末地'))
  await opening(page, 'endfield', data)
  await page.locator('html.ef[data-tone=signal]').waitFor()
  assert.equal(await currentIcon(), 'endfield')
  const wordmark = page.getByRole('img', { name: '声之轨迹 · Trail of Voices' })
  async function checkWordmark(mode) {
    await wordmark.evaluate(img => img.decode())
    const rect = await wordmark.boundingBox()
    const version = await page.locator('#drag em').boundingBox()
    assert.ok(rect.width >= 180 && rect.x + rect.width <= version.x)
    assert.equal(await wordmark.evaluate(img => {
      const r = img.getBoundingClientRect()
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).id
    }), 'drag')
    await page.mouse.move(410, 90)
    await page.screenshot({ path: path.join(data, 'Wordmark-' + mode + '.png'),
      clip: { x: 0, y: 0, width: 340, height: 48 } })
  }
  await checkWordmark('light')
  await shot('Endfield-settings')
  const burst = page.locator('.efBurst')
  assert.equal(await toggle('点击光效').getAttribute('aria-checked'), 'true')
  await save(toggle('点击光效'))
  await burst.waitFor({ state: 'detached' })
  await page.click('#home')
  assert.equal(await burst.count(), 0)
  await page.click('#sys')
  await save(toggle('点击光效'))
  await page.click('#setup')
  await burst.waitFor({ state: 'attached', timeout: 1000 })
  assert.equal(await burst.evaluate(el => getComputedStyle(el).pointerEvents), 'none')
  assert.equal(await burst.locator('i').count(), 6)
  const hit = await page.locator('#setup').boundingBox()
  const center = await burst.evaluate(el => el.getBoundingClientRect().toJSON())
  assert.ok(Math.abs(center.x - hit.x - hit.width / 2) <= 1 && Math.abs(center.y - hit.y - hit.height / 2) <= 1)
  await page.screenshot({ path: path.join(data, 'Endfield-click.png'),
    clip: { x: 0, y: Math.floor(hit.y) - 20, width: 78, height: 80 } })
  await burst.waitFor({ state: 'detached', timeout: 1200 })
  assert.equal(await page.locator('#rail .railSignal').count(), await page.locator('#rail button').count())
  await page.locator('.environmentTabs button').first().click()
  await page.locator('.environmentTabs .setupIndicator').first().waitFor()
  assert.ok(await page.locator('.environmentTabs .setupIndicator').evaluateAll(icons =>
    icons.length === 5 && icons.every(icon => getComputedStyle(icon).clipPath.startsWith('polygon'))))
  await shot('Endfield-separation')
  const banner = page.locator('.banner .assetActions button')
  assert.ok(await banner.evaluateAll(buttons => {
    const rects = buttons.map(button => button.getBoundingClientRect())
    return rects.length >= 3 && rects.every(r => r.height === rects[0].height &&
      (Math.abs(r.y - rects[0].y) < 1 || r.y >= rects[0].bottom))
  }))
  await page.click('#extract')
  const modes = page.getByRole('group', { name: '分离流程' })
  const checkMode = async (label, index) => {
    const option = modes.getByRole('button', { name: label })
    await option.click()
    await page.locator('#main > header').waitFor()
    assert.equal(await option.getAttribute('aria-pressed'), 'true')
    await modes.evaluate(async el => {
      getComputedStyle(el, '::before').transform
      await Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished))
    })
    const track = await modes.evaluate(el => {
      const style = getComputedStyle(el, '::before')
      return { x: new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform).m41,
        duration: style.transitionDuration, left: el.getBoundingClientRect().left }
    })
    const header = await page.locator('#main > header').boundingBox()
    assert.ok(Math.abs(track.left - header.x) < 1)
    assert.ok(Math.abs(track.x - index * (await option.boundingBox()).width) < 1)
    return track.duration
  }
  await page.setViewportSize({ width: 1920, height: 950 })
  const separator = page.locator('#separatorTrigger')
  const skipSeparation = toggle('已是纯对白，跳过分离')
  await separator.waitFor()
  await shot('Endfield-separator')
  const centers = await page.locator('.separatorControls').evaluate(row =>
    ['#separatorTrigger', 'label.toggle', '[role=switch]'].map(selector => {
      const rect = row.querySelector(selector).getBoundingClientRect()
      return rect.y + rect.height / 2
    }))
  assert.ok(Math.max(...centers) - Math.min(...centers) < 1, 'separator centers: ' + centers)
  await skipSeparation.click()
  assert.ok(await separator.isDisabled())
  await skipSeparation.click()
  assert.ok(await separator.isEnabled())
  assert.notEqual(await checkMode('歌曲分离', 1), '0s')
  await shot('Endfield-song')
  await page.setViewportSize({ width: 970, height: 680 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal(await checkMode('对白提取', 0), '0s')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  const start = page.locator('#run')
  await start.scrollIntoViewIfNeeded()
  assert.ok(await start.evaluate(el => {
    const style = getComputedStyle(el)
    const footer = getComputedStyle(el.closest('footer'))
    return style.backgroundImage.includes('gradient') && style.borderRadius === '0px'
      && footer.boxShadow.includes(footer.backgroundColor)
  }))
  await shot('Endfield-extract')
  await page.click('#home')
  assert.equal(await page.locator('.efDiagram').count(), 5)
  for (const diagram of await page.locator('.efDiagram').all()) {
    assert.ok(await diagram.evaluate(el => {
      const bounds = el.getBBox(), view = el.viewBox.baseVal
      return bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= view.width && bounds.y + bounds.height <= view.height
    }), 'workflow diagram clipped')
  }
  await shot('Endfield-narrow')
  await page.setViewportSize({ width: 1440, height: 950 })
  await page.click('#hamburger')
  await shot('Endfield-home')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html.ef.night:not(.themeSweep)').waitFor({ timeout: 3000 })
  await checkWordmark('dark')
  await shot('Endfield-dark')
  const pages = ['home', 'setup', 'extract', 'cover', 'training', 'library', 'books', 'reader', 'github', 'about', 'generate', 'sys']
  for (const id of pages) {
    await page.click('#' + id)
    const title = page.locator('#main h1.efHeading').first()
    await title.waitFor({ timeout: 5000 })
    assert.ok(await title.evaluate(el => {
      const label = el.querySelector('.efHeadingLabel[aria-hidden=true]')
      return label?.querySelector('svg') && /[a-z]/i.test(label.textContent) &&
        label.scrollWidth <= label.clientWidth + 1 && el.scrollWidth <= el.clientWidth + 1 &&
        label.getBoundingClientRect().bottom < el.getBoundingClientRect().bottom - 10
    }), id + ' bilingual title')
    assert.match(await page.locator('#main').evaluate(el => getComputedStyle(el).backgroundImage), /svg/)
    if (id === 'cover') {
      const step = page.locator('.flowSteps [aria-current=step]')
      assert.equal(await step.evaluate(el => getComputedStyle(el).opacity), '1')
    }
    await shot('Endfield-dark-' + id)
    if (id === 'reader') await checkShelfMenu('Endfield-dark')
    await page.setViewportSize({ width: 970, height: 680 })
    assert.ok(await page.locator('#main').evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      [...el.querySelectorAll('.efHeadingLabel')].every(label => label.scrollWidth <= label.clientWidth + 1)
    ), id + ' narrow layout')
    await page.setViewportSize({ width: 1440, height: 950 })
  }
  async function tone(name) {
    await page.getByRole('combobox', { name: '终末地配色' }).click()
    await save(page.getByRole('option', { name, exact: true }))
  }
  await tone('工业金')
  assert.equal(await root.getAttribute('data-tone'), 'gold')
  await tone('莱茵橙')
  await page.reload()
  await opening(page, 'endfield')
  await page.locator('html.ef.night[data-tone=rhine] .efDiagram').first().waitFor()
  await shot('Endfield-rhine')
  await checkSweep('Endfield', false, () => page.emulateMedia({ colorScheme: 'light' }))
  await page.click('#reader')
  await checkShelfMenu('Endfield-rhine')
  await page.click('#sys')
  await tone('信号黄')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.click('#home')
  assert.equal(await burst.count(), 0)
  assert.equal(await page.locator('main').evaluate(el => getComputedStyle(el).animationName), 'none')
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' })
  task.percent = 42
  await page.route('**/api/tasks', (route) => route.fulfill({ json: task }))
  await checkWaveform(page, data, 'Endfield-')
  await page.setViewportSize({ width: 1440, height: 950 })
  await shot('Endfield-generate')
  await page.unroute('**/api/tasks')
  await page.reload()
  await opening(page, 'endfield')
  await page.click('#sys')
  const splash = toggle('开屏动画')
  const noOpening = async (skin) => {
    await page.locator('html.' + skin).waitFor()
    assert.equal(await page.locator('#studioOpening').count(), 0)
  }
  assert.equal(await splash.getAttribute('aria-checked'), 'true')
  await save(splash)
  await shot('Endfield-opening-off')
  await page.reload()
  await noOpening('ef')
  await page.click('#sys')
  assert.equal(await splash.getAttribute('aria-checked'), 'false')
  await save(button('蔚蓝档案'))
  await opening(page, 'azure')
  assert.equal(await splash.getAttribute('aria-checked'), 'true')
  await save(splash)
  await save(button('终末地'))
  await noOpening('ef')
  await save(button('蔚蓝档案'))
  await noOpening('azure')
  await page.reload()
  await noOpening('azure')
  await page.click('#sys')
  assert.equal(await splash.getAttribute('aria-checked'), 'false')
  await save(splash)
  await noOpening('azure')
  await save(button('终末地'))
  await noOpening('ef')
  await save(splash)
  await noOpening('ef')
  console.log('PASS independent opening switches on startup, theme entry and re-enable')
  await save(toggle('减少动画'))
  await page.locator('html.ef.reduced').waitFor()
  await save(button('深色'))
  await page.locator('html.ef.night').waitFor()
  assert.equal(await page.locator('.themeSweep').count(), 0)
  await save(button('跟随系统'))
  assert.ok(await toggle('点击光效').isDisabled())
  assert.ok(await toggle('开屏动画').isDisabled())
  await save(button('蔚蓝档案'))
  await page.locator('html.azure.reduced').waitFor()
  assert.equal(await page.locator('#studioOpening').count(), 0)
  await save(button('终末地'))
  assert.equal(await page.locator('#studioOpening').count(), 0)
  await save(toggle('减少动画'))
  const writes = []
  const record = res => {
    if (res.url().endsWith('/api/preferences')) writes.push(res.ok())
  }
  page.on('response', record)
  for (const skin of ['蔚蓝档案', '终末地', '默认']) {
    await button(skin).click()
    if (skin !== '默认') await opening(page, skin === '终末地' ? 'endfield' : 'azure')
  }
  for (let i = 0; i < 100 && writes.length < 3; i++) await page.waitForTimeout(30)
  page.off('response', record)
  assert.deepEqual(writes, [true, true, true])
  await page.reload()
  await page.locator('#home').waitFor()
  await page.locator('html:not(.azure):not(.ef):not([data-tone])').waitFor()
  assert.equal(await wordmark.count(), 0)
  assert.equal(await page.locator('#studioOpening').count(), 0)
  assert.equal(await page.locator('.railSignal, .efBurst, .efHeading').count(), 0)
  await page.click('#reader')
  await checkShelfMenu('Default')
  assert.equal(await root.getAttribute('data-accent'), accent)
  console.log('PASS Endfield palettes, persistence, media and reset')
  console.log('PASS theme, reload, light/dark, cursor, effects and reset')
}
