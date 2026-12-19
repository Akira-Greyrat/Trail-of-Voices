// Isolated preview. The optional GPU run uses existing resources, never a download.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const root = path.resolve(__dirname, '../..')
fs.mkdirSync(path.join(root, 'work'), { recursive: true })
const data = fs.mkdtempSync(path.join(root, 'work', 'training-'))
console.log(data)
fs.writeFileSync(path.join(data, 'preferences.json'), '{}')

async function run(browser) {
  const server = spawn(
    path.join(root, 'runtime/python/python.exe'),
    ['-B', '-u', '-X', 'utf8', 'backend/server.py', '--desktop'],
    {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONPATH: path.join(root, 'vendor'),
        PYTHONNOUSERSITE: '1',
        VOICE_STUDIO_DATA: data,
        VOICE_STUDIO_PREVIEW: '062',
      },
    },
  )
  const closed = once(server, 'exit')
  server.stderr.pipe(process.stderr)
  const p = await browser.newPage({ viewport: { width: 1280, height: 840 } })
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('request', (req) => {
    if (
      !new URL(req.url()).origin.startsWith('http://127.0.0.1:') ||
      req.postData()?.includes('"download"')
    )
      errors.push('unexpected request ' + req.url())
  })
  const shot = (name) => p.screenshot({ path: path.join(data, name + '.png') })
  const button = (name) => p.getByRole('button', { name, exact: true })
  try {
    const [line] = await Promise.race([once(server.stdout, 'data'), closed])
    const url = new URL(line.toString().trim())
    const post = (route, body) =>
      p.request.post(url.origin + '/api/' + route, {
        headers: { authorization: url.hash.slice(1) },
        data: body,
      })
    await p.goto(url.href)
    if (process.env.VOICE_TEST_BOOKS === 'offline') {
      await require('./books.cjs').offline({ p, button, shot })
      assert.deepEqual(errors, [])
      return
    }
    if (process.env.VOICE_TEST_BOOKS) {
      await require('./books.cjs')({ p, button, post, shot, root, data })
      assert.deepEqual(errors, [])
      return
    }
    if (process.env.VOICE_TEST_LORA) {
      await require('./lora.cjs')({ p, button, post, shot, root, data })
      assert.deepEqual(errors, [])
      return
    }
    await button('生成与训练').click()
    await button('查看训练环境').click()
    await button('一步试训练').waitFor()
    assert(await button('一步试训练').isDisabled())
    assert.equal((await post('training/check', { trial: true })).status(), 400)
    await shot('Missing')
    assert.equal((await post('training/open', { index: -1 })).status(), 400)
    p.setDefaultTimeout(6000)
    const folder = path.join(data, '录音')
    fs.mkdirSync(folder)
    const file = path.join(folder, 'テスト.wav')
    const exec = require('node:child_process').execFileSync
    exec(
      path.join(root, 'runtime/ffmpeg/ffmpeg.exe'),
      ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3', file],
      { windowsHide: true },
    )
    await p.route('**/api/choose', (r) =>
      r.fulfill({ json: r.request().postDataJSON().kind === 'recordings' ? [file] : folder }),
    )
    await button('训练项目').click()
    await p.fill('#trainingName', '第一章 · 雨の朝')
    await p.fill('#trainingRole', '春')
    await button('选择文件').click()
    await button('创建并导入').waitFor()
    await shot('Create')
    await p.click('#saveTraining')
    await p.click('.recordingRow')
    await p.waitForSelector('.trainingListen .player button[aria-label="暂停"]')
    await p.waitForTimeout(400)
    assert.match(await p.locator('.trainFacts').textContent(), /待补台词 1/)
    await shot('Project')
    await button('训练设置').click()
    assert(await button('开始训练').isDisabled())
    await button('收起设置').click()
    await p.click('.recordingRow')
    fs.writeFileSync(file.replace('.wav', '.txt'), 'おはよう。')
    await button('添加录音').click()
    await button('选择文件夹').click()
    await p.click('#saveTraining:enabled')
    await p.getByText(/补齐台词 1 条/).waitFor()
    assert.equal(await p.locator('.recordingRow').count(), 1)
    await button('收起导入').click()
    await p.click('.recordingRow')
    await p.fill('.editScript textarea', 'おはようございます。')
    await p.getByLabel('起点（秒）').fill('0.25')
    await p.getByLabel('终点（秒）').fill('0.9')
    await button('试听选区').click()
    await p.waitForSelector('.trainingListen button[aria-label="暂停"]')
    await button('保存修改').click()
    await p.waitForSelector('.qualityTag.review')
    assert.match(await p.locator('.trainFacts').textContent(), /有效时长 0:00.00/)
    await shot('Review')
    await button('确认可用').click()
    await p.waitForSelector('.qualityTag.ready')
    assert.match(await p.locator('.trainFacts').textContent(), /有效时长 0:00.65/)
    await p.getByLabel('排除此条').check()
    await button('保存修改').click()
    await p.waitForSelector('.qualityTag.excluded')
    await button('收起编辑').click()
    await p.getByRole('button', { name: /异常录音/ }).click()
    assert.equal(await p.locator('.recordingRow').count(), 1)
    await p.click('.recordingRow')
    await p.getByLabel('排除此条').uncheck()
    await button('恢复全长').click()
    await button('保存修改').click()
    await p.waitForSelector('.datasetRows p')
    await p.locator('.reviewTabs button').first().click()
    await p.waitForSelector('.qualityTag.ready')
    await p.getByLabel('训练项目名称', { exact: true }).fill('第一章 · 旁白')
    await p.click('.trainFacts')
    await p.locator('.trainingEntry').getByText('第一章 · 旁白').waitFor()
    await p.click('#toggleTree')
    await p.waitForSelector('#tree[aria-hidden=true]')
    await p.click('#toggleTree')
    await p.getByLabel('搜索训练项目').fill('无匹配')
    await p.getByText('没有匹配的项目').waitFor()
    const job = path.join(data, 'projects', '20260101_000000_000001')
    fs.mkdirSync(job, { recursive: true })
    fs.copyFileSync(file, path.join(job, 'vox.wav'))
    exec(
      path.join(root, 'runtime/python/python.exe'),
      [
        '-B',
        '-X',
        'utf8',
        '-c',
        'import sys,wave,numpy as np; a=wave.open(sys.argv[1]); np.save(sys.argv[2],np.frombuffer(a.readframes(a.getnframes()),dtype="<i2").astype(np.float32)/32768)',
        path.join(job, 'vox.wav'),
        path.join(job, 'vox.npy'),
      ],
      { windowsHide: true, env: { ...process.env, PYTHONPATH: path.join(root, 'vendor') } },
    )
    const save = (k, v) => fs.writeFileSync(path.join(job, k + '.json'), JSON.stringify(v))
    save('request', {
      mode: 'roles',
      name: '切句测试',
      track: 0,
      source: file,
      separator: 'ht',
      start: 0,
      length: 0,
      device: 'auto',
    })
    save('media', { duration: 3 })
    save('status', { state: 'done', percent: 100, action: 'process' })
    save(
      'rows',
      ['accept', 'review'].map((decision, i) => ({
        id: i + 1,
        start: i * 1.5,
        end: i * 1.5 + 1.4,
        decision,
        role: '夏',
        text: i ? '未确认' : 'こんにちは。',
        overlap: false,
        note: '',
        sub: '',
        edges: [-60, -60],
        speech: 1.3,
        votes: [],
        reference: false,
      })),
    )
    await button('新建训练项目').click()
    await button('分离项目').click()
    await p.click('#originProject')
    await p.getByRole('option', { name: /切句测试/ }).click()
    await p.waitForFunction(() =>
      document.querySelector('.trainingSource p')?.textContent.includes('请选择已确认'),
    )
    await p.click('#originRole')
    await p.getByRole('option', { name: /夏/ }).click()
    await shot('Role')
    await p.click('#saveTraining:enabled')
    await p.locator('.recordingRow').getByText('こんにちは。').waitFor()
    assert.equal(await p.locator('.recordingRow').count(), 1)
    await p.click('#extract')
    await p.click('button.project')
    await button('创建训练项目').click()
    await p.waitForSelector('#saveTraining:enabled')
    assert.equal(await p.inputValue('#trainingName'), '夏')
    assert.match(await p.locator('#originRole').textContent(), /夏/)
    await p.reload()
    await p.click('#training')
    await p.waitForSelector('.trainingEntry')
    assert.equal(await p.locator('.trainingEntry').count(), 2)
    await p.setViewportSize({ width: 930, height: 650 })
    await p.waitForTimeout(320)
    await shot('Narrow')
    assert(
      await p.evaluate(() =>
        ['main', '#trainingTree'].every((s) => {
          const e = document.querySelector(s)
          return e.scrollWidth <= e.clientWidth + 1
        }),
      ),
    )
    await p.click('.recordingRow')
    await p.waitForTimeout(450)
    await shot('NarrowReview')
    assert(
      await p.evaluate(
        () =>
          document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1,
      ),
    )
    await p.setViewportSize({ width: 1280, height: 840 })
    if (process.env.VOICE_TEST_ASR_SAMPLE) {
      await button('新建训练项目').click()
      await p.fill('#trainingName', 'Whisper 试音')
      await p.fill('#trainingRole', '测试')
      fs.copyFileSync(process.env.VOICE_TEST_ASR_SAMPLE, path.join(folder, 'speech.wav'))
      await button('选择文件夹').click()
      await p.click('#saveTraining:enabled')
      await p.waitForSelector('.qualityTag.missing')
      await post('tasks/hold', {})
      await p.getByRole('button', { name: /补转写/ }).click()
      await p
        .locator('.trainingClips [role=status]')
        .getByText(/等待处理/)
        .waitFor()
      await post('tasks/continue', {})
      await p.waitForFunction(
        () =>
          document
            .querySelector('.trainingClips [role=status]')
            ?.textContent.match(/已补转写|转写失败|未补入/),
        null,
        { timeout: 120000 },
      )
      console.log(await p.locator('.trainingClips [role=status]').textContent())
      await p.locator('.recordingRow').filter({ hasText: '机器稿待确认' }).click()
      assert.match(await p.inputValue('.editScript textarea'), /おはよう/)
      await p.waitForTimeout(500)
      await shot('Draft')
      await button('下一条').click()
      assert.equal(await p.inputValue('.editScript textarea'), 'おはよう。')
      await button('上一条').click()
      await button('确认可用').click()
      await p.waitForSelector('.qualityTag.review', { state: 'detached' })
      assert.equal(await p.locator('.qualityTag.ready').count(), 2)
      await p.fill('.editScript textarea', '手動の台詞。')
      await button('保存修改').click()
      await button('重新转写对照').click()
      await p.waitForSelector('.suggestion', { timeout: 120000 })
      assert.equal(await p.inputValue('.editScript textarea'), '手動の台詞。')
      assert.match(await p.locator('.suggestion').textContent(), /おはよう/)
      await shot('CompareText')
      await button('填入对照稿').click()
      assert.match(await p.inputValue('.editScript textarea'), /おはよう/)
      await button('撤销修改').click()
      assert.equal(await p.inputValue('.editScript textarea'), '手動の台詞。')
      await button('保留原文').click()
      await button('保存修改').click()
      await button('保存修改').evaluate((b) => b.blur())
      await p.waitForFunction(
        () => !document.querySelector('.trainingListen').textContent.includes('移除对照稿'),
      )
      console.log('PASS Whisper comparison with manual transcript preserved')
    }
    await require('./quality.cjs')({ p, button, post, shot, folder: data, file })
    await p.click('#trainingEnvironment')
    p.setDefaultTimeout(30000)
    if (process.env.VOICE_TEST_TRAINING) {
      const prefs = JSON.parse(fs.readFileSync(path.join(root, 'data-preview/preferences.json'), 'utf8'))
      for (const [action, value] of [
        ['folder', prefs.ttsFolder],
        ['runtime', prefs.ttsRuntime],
      ]) {
        if (value) assert((await post('tts/setup', { action, value })).ok())
      }
      await button('重新检测').click()
      await p.waitForSelector('.trainingBanner .primary:enabled')
      await shot('Ready')
      await button('验证训练环境').click()
      await button('取消检查').waitFor()
      assert.equal((await post('training/check', { trial: true })).status(), 400)
      assert.equal(
        (await post('tts/setup', { action: 'runtime', value: prefs.ttsRuntime })).status(),
        409,
      )
      await button('取消检查').click()
      await button('一步试训练').waitFor()
      await button('验证训练环境').click()
      await p.waitForSelector('.trainingReport .passed', { timeout: 180000 })
      assert.match(await p.locator('.trainingReport .passed').textContent(), /验证通过/)
      await button('一步试训练').click()
      await p.locator('dialog.decision .primary').click()
      await button('取消检查').waitFor()
      await p.click('#queueChip')
      await p.locator('#queuePanel').getByText('LoRA 一步试训练', { exact: false }).first().waitFor()
      await shot('Queue')
      await p.keyboard.press('Escape')
      await p.click('#generate')
      await p.click('#training')
      await p.waitForFunction(
        () =>
          document.querySelector('.trainingReport .passed')?.textContent.includes('一步训练') ||
          document.querySelector('.training .failed'),
        null,
        { timeout: 360000 },
      )
      await shot('Result')
      const report = JSON.parse(fs.readFileSync(path.join(data, 'training-check.json'), 'utf8'))
      console.log(report)
      assert(report.passed && report.trial && report.peak > 0 && Number.isFinite(report.loss))
      await p.reload()
      await p.click('#training')
      await p.click('#trainingEnvironment')
      await p.waitForSelector('.trainingReport .passed')
      assert(!fs.readdirSync(data).some((file) => file.startsWith('training-check-')))
    }
    assert.deepEqual(errors, [])
    console.log('PASS training projects + environment')
  } catch (error) {
    await shot('Failure')
    throw error
  } finally {
    await p.close()
    server.stdin.end()
    await closed
  }
}
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    await run(browser)
  } finally {
    await browser.close()
  }
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
