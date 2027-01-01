const fs = require('node:fs'),
  path = require('node:path'),
  { spawn, execFileSync } = require('node:child_process'),
  assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const root = path.resolve(process.env.VOICE_TEST_PACKAGE || path.resolve(__dirname, '../..'))
fs.mkdirSync(path.join(root, 'work'), { recursive: true })
const data = fs.mkdtempSync(path.join(root, 'work', 'v070-'))
console.log(data)
const sample = path.join(data, 'test.wav')
if (process.env.VOICE_TEST_WAV) fs.copyFileSync(process.env.VOICE_TEST_WAV, sample)
else
  execFileSync(
    path.join(root, 'runtime/ffmpeg/ffmpeg.exe'),
    ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=400:duration=4', sample],
    { windowsHide: true },
  )
if (process.env.VOICE_TEST_HISTORY) {
  const output = path.join(data, 'generations')
  for (const id of fs.readdirSync(process.env.VOICE_TEST_HISTORY)) {
    if (!/^\d{8}_\d{6}_\d{6}$/.test(id)) continue
    fs.mkdirSync(path.join(output, id), { recursive: true })
    for (const file of ['info.json', 'sample.wav'])
      fs.copyFileSync(path.join(process.env.VOICE_TEST_HISTORY, id, file), path.join(output, id, file))
  }
}
const sub = path.join(data, 'test.srt')
fs.writeFileSync(sub, '1\n00:00:00,200 --> 00:00:03,600\nこんにちは。\n')
if (process.argv.includes('--dialogue') && process.env.VOICE_TEST_QWEN)
  fs.copyFileSync(process.env.VOICE_TEST_QWEN, path.join(data, 'qwen-tts.json'))
const server = spawn(
  path.join(root, 'runtime/python/python.exe'),
  ['-B', '-u', '-X', 'utf8', 'backend/server.py', '--desktop'],
  {
    cwd: root,
    env: {
      ...process.env,
      PYTHONNOUSERSITE: '1',
      PYTHONPATH: path.join(root, 'vendor'),
      PYTHONUTF8: '1',
      VOICE_STUDIO_DATA: data,
      VOICE_STUDIO_PREVIEW: '071',
    },
    windowsHide: true,
  },
)
server.stderr.pipe(process.stderr)
server.on('exit', (code) => {
  if (code) process.exitCode = code
})
server.stdout.once('data', async (dataUrl) => {
  let browser, p
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] })
    p = await browser.newPage({ viewport: { width: 1280, height: 840 } })
    const shot = async (n) => {
      await p.waitForTimeout(280)
      await p.screenshot({ path: path.join(data, n + '.png') })
    }
    const errors = []
    const updates = []
    p.on('websocket', (ws) => {
      if (new URL(ws.url()).pathname === '/api/events') {
        ws.on('framereceived', ({ payload }) => updates.push(JSON.parse(payload)))
      }
    })
    p.on('pageerror', (e) => {
      console.error(e)
      errors.push(e.message)
    })
    p.on('response', (r) => {
      if (r.status() >= 400) {
        console.log('HTTP', r.status(), new URL(r.url()).pathname)
        errors.push(r.status())
      }
    })
    p.on('request', (r) => {
      if (!/^(data:|blob:|http:\/\/127\.0\.0\.1:)/.test(r.url()))
        errors.push('unexpected external request')
    })
    await p.route('**/api/choose', (r) =>
      r.fulfill({ json: r.request().postDataJSON().kind === 'sub' ? sub : sample }),
    )
    await p.goto(dataUrl.toString().trim())
    p.setDefaultTimeout(8500)
    const click = (id) => p.click('#' + id),
      button = (t) => p.getByRole('button', { name: t, exact: true }).first().click()
    await p.waitForSelector('#home')
    await p.waitForSelector('html[data-accent=ocean]', {state:'attached'})
    await shot('Home')
    if (process.argv.includes('--dialogue')) {
      await require('./dialogue.cjs')({ p, button, shot })
      assert.deepEqual(errors, [])
      return
    }
    if (process.argv.includes('--song-source')) {
      await require('./songSource.cjs')({ p, button, shot, data, root })
      assert.deepEqual(errors, [])
      return
    }
    if (process.argv.includes('--qwen')) {
      await require('./qwen.cjs')({ p, button, shot, data })
      assert.deepEqual(errors, [])
      return
    }
    if (process.env.VOICE_TEST_BATCH || process.argv.includes('--batch')) {
      await require('./batch.cjs')({ p, button, shot, data, sample })
      assert.deepEqual(errors, [])
      return
    }
    if (process.argv.includes('--transfer')) {
      await require('./transfer.cjs')({ p, button, shot, data })
      assert.deepEqual(errors, [])
      return
    }
    await require('./workflows.cjs')({p, button, shot})
    if (process.env.VOICE_TEST_LAYOUT) {
      await require('./layout.cjs')({ p, button, data })
      assert.deepEqual(errors, [])
      return
    }
    await require('./cover.cjs')({ p, button, shot, data })
    if (process.env.VOICE_TEST_COVER_ONLY) {
      assert.deepEqual(errors, [])
      return
    }
    await button('生成与训练')
    await p.waitForSelector('#main .ttsSource')
    await shot('TtsHome')
    await p.locator('.setupTabs button').first().click()
    await click('hamburger')
    await click('sys')
    await p.waitForSelector('#machine')
    await shot('Settings')
    await p.route('**/api/locations/diagnostics', (r) => r.fulfill({ json: true }))
    await button('导出诊断包')
    await p
      .getByText(/\.zip$/i)
      .first()
      .waitFor()
    assert.ok(fs.readdirSync(path.join(data, 'diagnostics')).some((file) => file.endsWith('.zip')))
    await p.getByRole('switch', { name: '减少动画' }).click()
    await p.waitForSelector('html.reduced', { state: 'attached' })
    await click('hamburger')
    await click('extract')
    await click('pick')
    await p.waitForSelector('#run:not([disabled])')
    await button('试听')
    await p.waitForFunction(() => document.querySelector('audio')?.duration > 0)
    if (!process.env.VOICE_TEST_HT) await p.getByRole('switch', { name: '已是纯对白，跳过分离' }).click()
    if (process.env.VOICE_TEST_ROLES) {
      await p.getByRole('button', { name: '选择', exact: true }).first().click()
      await p.getByRole('switch', { name: '使用字幕作为原文' }).click()
    } else await p.locator('input[value=track]').check()
    await shot('Extract')
    await click('run')
    await p.waitForSelector('#projectTitle')
    const recover = process.env.VOICE_TEST_RECOVERY && process.env.VOICE_TEST_ROLES
    const projectDir = path.join(data, 'projects', fs.readdirSync(path.join(data, 'projects'))[0])
    const checkpoint = path.join(projectDir, 'resume.json')
    if (recover) {
      const deadline = Date.now() + 90000
      while (!fs.existsSync(checkpoint) || JSON.parse(fs.readFileSync(checkpoint)).stage !== 'extract') {
        assert.ok(Date.now() < deadline, 'missing extraction checkpoint')
        await p.waitForTimeout(40)
      }
      await button('暂停任务')
      await p.getByText('已暂停 · 人声提取已保存', { exact: true }).first().waitFor()
      await click('queueChip')
      await shot('Recovery')
      await p.keyboard.press('Escape')
      await button('继续任务')
    }
    await p.waitForSelector('.trackBox', { timeout: 120000 })
    if (recover) {
      const log = fs.readFileSync(path.join(projectDir, 'worker.log'), 'utf8')
      assert.match(log, /复用已提取的人声/)
      assert.equal(log.match(/解码所选音轨/g)?.length, 1)
      assert.ok(!fs.existsSync(checkpoint))
      console.log('PASS resumed after extraction and cleaned checkpoints')
    }
    await p.fill('#projectTitle', '预览版导入测试')
    await p.press('#projectTitle', 'Enter')
    await p.waitForFunction(() => document.querySelector('.project b')?.textContent === '预览版导入测试')
    await shot('Review')
    assert.ok(
      updates.some((msg) => msg.project?.state === 'done'),
      'missing project completion push',
    )
    assert.ok(fs.existsSync(path.join(data, 'projects.sqlite3')))
    const uid = fs.readdirSync(path.join(data, 'projects'))[0]
    const pcm = await p.request.get(
      new URL('/api/projects/' + uid + '/pcm?kind=vox&start=0&end=0.1', p.url()).href,
      { headers: { authorization: new URL(p.url()).hash.slice(1) } },
    )
    assert.equal(pcm.status(), 200)
    const raw = await pcm.body()
    assert.equal(raw.readUInt32LE(), 44100)
    assert.equal(raw.length, 8 + 4410 * 2)
    console.log('PASS project push, index and PCM range')
    if (process.env.VOICE_TEST_ROLES) {
      await p.fill('#speaker', '角色甲')
      await click('save')
      await p.waitForFunction(() => document.querySelector('.row b')?.textContent === '角色甲')
      await click('clipExport')
      await p.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('已导出'))
      await click('clipVoice')
      await p.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('已存入'))
    }
    await click('library')
    const catalog = path.join(root, 'builtin-voices', 'manifest.json')
    if (fs.existsSync(catalog) && Object.entries(JSON.parse(fs.readFileSync(catalog, 'utf8'))).every(
      ([id, files]) => Object.keys(files).every((file) => fs.existsSync(path.join(path.dirname(catalog), id, file))),
    )) {
      const builtin = p.locator('#voiceGrid details').filter({has: p.locator('summary', {hasText: '内置'})})
      await builtin.waitFor()
      assert.equal(await builtin.locator('.voiceCard').count(), 2)
      for (const name of ['丰川祥子/Oblivionis', '藤田琴音 / 藤田ことね']) {
        await builtin.locator('.voicePick', {hasText: name}).click()
        await p.locator('.profileHead h2', {hasText: name}).waitFor()
        assert.equal(await p.locator('.referenceList button').count(), 5)
        await p.locator('.referenceList button').last().click()
        assert.equal(await p.locator('.voiceProfile .destructive, .voiceTags input').count(), 0)
      }
      await shot('Builtins')
    }
    await button('新建音色')
    await button('浏览')
    await button('导入音色')
    await p.waitForSelector('#voiceGrid .voiceCard')
    await shot('Library')
    await button('用于生成')
    await p.waitForSelector('#sText')
    if (process.env.VOICE_TEST_HISTORY) {
      await p.click('#ttsOutput button[aria-label="播放"]:enabled')
      await p.waitForFunction(
        () => Number(document.querySelector('#ttsOutput .wave input')?.value) > 0.26,
      )
      await p.locator('#ttsOutput').screenshot({ path: path.join(data, 'Output.png') })
      const current = await p.locator('#ttsOutput p').textContent()
      await p.locator('#takeList .takeDetails').nth(1).click()
      await p.waitForFunction(
        (text) => document.querySelector('#ttsOutput p')?.textContent !== text,
        current,
      )
      await p.click('#ttsOutput button[aria-label="播放"]:enabled')
      await p.waitForFunction(() => Number(document.querySelector('#ttsOutput .wave input')?.value) > 0)
      console.log('PASS output playback and history switch')
    }
    await p.fill('#sStyle', '穏やかに話す。')
    await p.fill('#sSteps', '16')
    await p.fill('#sSeed', '123456')
    await click('pickRef')
    await p.waitForSelector('#refFiles span')
    await click('sVoiceTrigger')
    await p.getByRole('option', { name: '基础音色', exact: true }).click()
    assert.equal(await p.inputValue('#sStyle'), '')
    await click('sVoiceTrigger')
    await p.getByRole('option', { name: /test/ }).first().click()
    assert.equal(await p.inputValue('#sStyle'), '穏やかに話す。')
    await p.fill('#sText', 'おはようございます。\nこんにちは。\nキャンセル。')
    await click('batchSpeech')
    await shot('Generate')
    const checkSearch = async () => {
      const delta = await p.locator('.takeSearch').evaluate((label) => {
        const center = (selector) => {
          const box = label.querySelector(selector).getBoundingClientRect()
          return box.top + box.height / 2
        }
        return Math.abs(center('.ico') - center('input'))
      })
      assert.ok(delta < 0.6, 'search vertical offset ' + delta)
    }
    await checkSearch()
    await p.fill('#takeSearch', '测试')
    await checkSearch()
    await p.fill('#takeSearch', '')
    await click('queueChip')
    await shot('Queue')
    await p.keyboard.press('Escape')
    console.log('PASS navigation, player, separation, library, profiles, queue')
    if (process.env.VOICE_TEST_TTS) {
      await click('synthesize')
      await p.waitForFunction(() => document.querySelector('#queueCount').textContent === '3')
      await click('queueChip')
      await p.locator('.queueRow.waiting button').last().click()
      await p.waitForFunction(() => document.querySelector('#queueCount').textContent === '2')
      await shot('Busy')
      await p.keyboard.press('Escape')
      await click('library')
      await p.waitForFunction(() => document.querySelector('#queueCount').textContent === '0', null, {
        timeout: 240000,
      })
      await click('generate')
      await p.waitForSelector('#ttsOutput')
      await p.click('#ttsOutput button[aria-label="播放"]:enabled')
      await p.waitForFunction(() => Number(document.querySelector('#ttsOutput .wave input')?.value) > 0)
      await p.locator('#ttsOutput').screenshot({ path: path.join(data, 'Output.png') })
      await p.waitForSelector('#ttsOutput button[aria-label="播放"]')
      assert.equal(
        fs
          .readdirSync(path.join(data, 'generations'))
          .filter((k) => fs.existsSync(path.join(data, 'generations', k, 'info.json'))).length,
        2,
      )
      await click('unloadTts')
      await p.waitForSelector('#unloadTts', { state: 'detached' })
      assert.ok(
        updates.some((msg) => msg.queue?.state === 'running'),
        'missing generation push',
      )
      console.log('PASS v5 synthesis and cancel')
    }
    await p.reload()
    await click('generate')
    await p.waitForSelector('#sStyle')
    assert.equal(await p.inputValue('#sStyle'), '穏やかに話す。')
    await p.setViewportSize({ width: 930, height: 650 })
    await shot('Narrow')
    if (await p.locator('[data-tag=pause]').count()) {
      await p.locator('[data-tag=pause]').click()
      await p.fill('#tagSearch', 'short pause')
      await p.click('[data-en="short pause"]')
      assert((await p.inputValue('#sText')).includes('[short pause]'))
    }
    if (!process.env.VOICE_TEST_TTS && !process.env.VOICE_TEST_HISTORY) {
      const ids = ['20261218_214000_000002', '20261218_213900_000001']
      const model = Object.keys(
        JSON.parse(fs.readFileSync(path.join(data, 'speech-profiles.json'), 'utf8')),
      )[0]
      for (const [i, id] of ids.entries()) {
        const dir = path.join(data, 'generations', id)
        fs.mkdirSync(dir, { recursive: true })
        fs.copyFileSync(sample, path.join(dir, 'sample.wav'))
        fs.writeFileSync(
          path.join(dir, 'info.json'),
          JSON.stringify({
            id,
            model,
            voice: '',
            voiceName: i ? '夜间电台 · 温柔的旁白音色' : '基础音色',
            text: i
              ? '静かな夜に、遠くの街から小さな鐘の音が聞こえてきました。'
              : '今日はどんな一日だった？',
            duration: 4,
            synthesisSeconds: 2.74,
            seed: 1111326341 + i,
            steps: 27,
            style: 'ゆっくり',
            cfgText: 3.5,
            references: [sample],
          }),
        )
      }
      await p.reload()
      await click('generate')
      const draft = '今日の予定。\n明日の予定。'
      await p.fill('#sText', draft)
      await click('batchSpeech')
      const rows = p.locator('#takeList .takeItem')
      await p.waitForSelector('#ttsOutput .player')
      const checkOutput = async (width, height) => {
        await p.setViewportSize({ width, height })
        await shot('Output' + width)
        const layout = await p.evaluate(() => {
          const rect = (selector) => document.querySelector(selector).getBoundingClientRect()
          return [
            rect('.speechEditor').bottom,
            rect('#ttsOutput').top,
            rect('#ttsOutput .player').bottom,
            rect('#takes').top,
            rect('#main').bottom,
          ]
        })
        const [editor, output, player, history, bottom] = layout
        assert.ok(
          editor <= output && player < history && player <= bottom,
          'Output layout ' + width + ' ' + layout,
        )
      }
      await checkOutput(1280, 840)
      await checkOutput(930, 650)
      // Also check the small window with the optional speech runtime unconfigured.
      if (!(await p.locator('.speechHead + .banner').count())) {
        await p.locator('.speechHead').evaluate((head) => {
          const notice = document.createElement('section')
          notice.className = 'box banner'
          notice.id = 'testMissingSpeech'
          notice.textContent = '所选模型或运行环境待配置'
          const button = document.createElement('button')
          button.textContent = '去配置'
          notice.append(button)
          head.after(notice)
        })
        await checkOutput(930, 650)
        await p.locator('#testMissingSpeech').evaluate((notice) => notice.remove())
      }
      const action = (i, name) => rows.nth(i).getByRole('button', { name, exact: true })
      await action(1, '快捷试听').click()
      await action(1, '暂停试听').waitFor()
      await p.waitForFunction(() => Number(document.querySelector('#ttsOutput .wave input')?.value) > 0)
      await p.locator('#takes').screenshot({ path: path.join(data, 'History.png') })
      await action(1, '暂停试听').click()
      await p.waitForSelector('#ttsOutput button[aria-label="播放"]')
      await action(1, '快捷试听').click()
      await action(1, '暂停试听').waitFor()
      await action(0, '快捷试听').click()
      await action(0, '暂停试听').waitFor()
      assert.equal(await p.locator('#takeList [aria-pressed=true]').count(), 1)
      await p.click('#ttsOutput button[aria-label="暂停"]')
      await action(0, '快捷试听').waitFor()
      const filter = p.getByLabel('筛选音色', { exact: true })
      await filter.click()
      await p.getByRole('option', { name: '基础音色', exact: true }).click()
      assert.equal(await rows.count(), 1)
      await filter.click()
      await p.getByRole('option', { name: '全部音色', exact: true }).click()
      assert.equal(await rows.count(), 2)
      await p.fill('#takeSearch', '静かな')
      assert.equal(await rows.count(), 1)
      await action(0, '参数回填').click()
      assert.equal(
        await p.inputValue('#sText'),
        '静かな夜に、遠くの街から小さな鐘の音が聞こえてきました。',
      )
      assert.equal(await p.getAttribute('#batchSpeech', 'aria-pressed'), 'false')
      assert.equal(await p.inputValue('#sSeed'), '1111326342')
      assert.equal(await p.inputValue('#sSteps'), '27')
      assert.equal(await p.inputValue('#sCfgText'), '3.5')
      assert.equal(await p.inputValue('#sStyle'), 'ゆっくり')
      assert.equal(await p.locator('#refFiles span').first().getAttribute('title'), sample)
      await p.route('**/api/tts/outputs/*/open', (r) => r.fulfill({ json: {} }))
      const open = p.waitForRequest('**/api/tts/outputs/*/open')
      await action(0, '打开所在文件夹').click()
      assert.equal((await open).method(), 'POST')
      assert.equal(new URL((await open).url()).pathname, '/api/tts/outputs/' + ids[1] + '/open')
      assert.equal(await p.locator('#ttsOutput p').textContent(), '今日はどんな一日だった？')
      await rows.first().locator('.takeDetails').click()
      await p.waitForFunction(() =>
        document.querySelector('#ttsOutput p')?.textContent.startsWith('静かな'),
      )
      await p.setViewportSize({ width: 1280, height: 840 })
      assert.equal(await p.locator('#samplingPanel > summary').count(), 0)
      assert(await p.locator('#sSteps').isVisible())
      await p.locator('#speechParameters').evaluate((el) => el.scrollIntoView({ block: 'end' }))
      await shot('Sampling')
      const volume = p.locator('#ttsOutput .volumeToggle')
      const slider = p.getByRole('slider', { name: '音量', exact: true })
      assert(await slider.isHidden())
      await volume.click()
      await slider.waitFor()
      await slider.press('ArrowLeft')
      assert.equal(await slider.inputValue(), '0.99')
      await p.getByRole('button', { name: '静音', exact: true }).click()
      assert.equal(await slider.inputValue(), '0')
      await p.getByRole('button', { name: '恢复音量', exact: true }).click()
      assert.equal(await slider.inputValue(), '0.99')
      await shot('Volume')
      await p.keyboard.press('Escape')
      await slider.waitFor({ state: 'hidden' })
      await volume.click()
      assert.equal(await slider.inputValue(), '0.99')
      await p.locator('#samplingPanel b').first().click()
      await slider.waitFor({ state: 'hidden' })
      await p.reload()
      await click('generate')
      await p.waitForSelector('#sSteps')
      assert.equal(await p.inputValue('#sSeed'), '1111326342')
      await p.fill('#takeSearch', '静かな')
      const remove = action(0, '删除生成结果和文件')
      await remove.click()
      await p.locator('dialog.decision').getByText('取消').click()
      const deleted = path.join(data, 'generations', ids[1])
      assert(fs.existsSync(path.join(deleted, 'sample.wav')))
      await remove.click()
      await p.locator('dialog.decision').getByText('删除文件').click()
      await rows.first().waitFor({ state: 'detached' })
      assert(!fs.existsSync(deleted))
      assert(fs.existsSync(path.join(data, 'generations', ids[0], 'sample.wav')))
      console.log('PASS always-visible sampling and volume popover')
      console.log('PASS history playback, pause, switching, refill, open and selection')
    }
    await click('sys')
    await p.getByRole('button', { name: '深色', exact: true }).click()
    await p.waitForSelector('html.night', { state: 'attached' })
    await shot('Dark')
    assert.deepEqual(errors, [])
    console.log('PASS')
  } catch (e) {
    console.error(e)
    if (p) {
      console.log((await p.locator('body').innerText()).slice(-460))
      await p.screenshot({ path: path.join(data, 'Error.png') })
    }
    process.exitCode = 1
  } finally {
    await browser?.close()
    server.stdin.end()
  }
})
