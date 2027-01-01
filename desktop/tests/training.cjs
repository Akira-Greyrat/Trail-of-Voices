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
        VOICE_STUDIO_PREVIEW: '071',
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
    if (process.env.VOICE_TEST_GITHUB) {
      await require('./github.cjs')({ p, button, shot, data, post })
      assert.deepEqual(errors, [])
      console.log('PASS GitHub favorites')
      return
    }
    if (process.env.VOICE_TEST_ILLUSTRATED) {
      await require('./illustrated.cjs')({p,button,shot,root,data,post})
      assert.deepEqual(errors, [])
      console.log('PASS illustrated shelf')
      return
    }
    if (process.env.VOICE_TEST_SETTINGS) {
      await require('./settings.cjs')({ p, button, shot, data })
      assert.deepEqual(errors, [])
      return
    }
    if (process.env.VOICE_TEST_EBOOKS) {
      await require('./ebooks.cjs')({p,button,shot,root,data})
      assert.deepEqual(errors, [])
      console.log('PASS EPUB and TXT')
      return
    }
    if (process.env.VOICE_TEST_READING) {
      await require('./reading.cjs')({p,button,post,shot,root,data})
      assert.deepEqual(errors, [])
      console.log('PASS dictionary and reader')
      return
    }
    if (process.env.VOICE_TEST_BATCH) {
      await require('./batch.cjs')({p,button,post,shot,root,data})
      assert.deepEqual(errors, [])
      console.log('PASS training batch')
      return
    }
    if (process.env.VOICE_TEST_ANALYSIS) {
      await require('./analysis.cjs')({p,button,post,shot,root,data})
      assert.deepEqual(errors, [])
      console.log('PASS analysis')
      return
    }
    if (process.env.VOICE_TEST_GUIDE) {
      await require('./guide.cjs')({ p, button, shot })
      assert.deepEqual(errors, [])
      return
    }
    if (process.env.VOICE_TEST_V4) {
      const runtime = process.env.VOICE_TEST_V4
      const linked = await post('tts/setup', { action: 'runtime', value: runtime })
      assert(linked.ok())
      const info = await linked.json()
      assert.equal(info.version, 'v5')
      for (const k of ['v4.1', 'v4.1-int8', 'v4-large-int8']) assert(info.linkedModels[k])
      // The real workers are tested separately. Stub just the voice list to avoid copying weights.
      const id = '20260101_000000_000001'
      const voice = {
        id,
        kind: 'lora',
        name: 'Large 测试',
        base: 'v4-large',
        duration: 1,
        referenceText: '一',
        extraSamples: Array.from({ length: 4 }, (_, i) => ({
          name: 'sample-' + i,
          text: '台词' + i,
          duration: 1,
        })),
      }
      fs.mkdirSync(path.join(data, 'voices', id), { recursive: true })
      fs.writeFileSync(path.join(data, 'voices', id, 'info.json'), JSON.stringify(voice))
      const wav = path.join(data, 'voices', id, 'sample.wav')
      require('node:child_process').execFileSync(
        path.join(root, 'runtime/ffmpeg/ffmpeg.exe'),
        ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', wav],
        { windowsHide: true },
      )
      for (let i = 1; i <= 4; i++)
        fs.copyFileSync(wav, path.join(data, 'voices', id, 'sample-' + i + '.wav'))
      await p.reload()
      p.setDefaultTimeout(8500)
      await p.click('#setup')
      await button('生成与训练').click()
      await button('V4 环境').waitFor()
      assert.equal(await p.getByText(/已关联其他/).count(), 0)
      await p.getByText('必需组件').waitFor()
      await p.getByText('至少选一个，其余可选').waitFor()
      await shot('Setup5')
      const prefs = () => JSON.parse(fs.readFileSync(path.join(data, 'preferences.json'), 'utf8'))
      const before = prefs()
      await button('V4 环境').click()
      await p.getByText('Irodori-TTS v4 Large', { exact: true }).waitFor()
      await shot('Setup4')
      assert.deepEqual(prefs(), before)
      await p.click('#training')
      await p.click('#trainingEnvironment')
      const trainingVersion = p.getByRole('combobox', { name: '训练版本' })
      await p.getByText('v5 Small 标准版与分词器').waitFor()
      await trainingVersion.click()
      await p.getByRole('option', { name: 'V4.1 Small' }).click()
      await p.getByText('v4.1 Small 标准版与分词器').waitFor()
      assert.equal(await button('一步试训练').isEnabled(), true)
      assert.deepEqual(prefs(), { ...before, trainingVersion: 'v4.1' })
      await shot('Training4')
      await p.click('#setup')
      await button('V5 环境').click()
      await p.getByText('Irodori-TTS v5 Small', { exact: true }).waitFor()
      assert.deepEqual(prefs(), { ...before, trainingVersion: 'v4.1' })
      await p.reload()
      await p.click('#training')
      await p.click('#trainingEnvironment')
      await p.getByText('v4.1 Small 标准版与分词器').waitFor()
      assert.match(await trainingVersion.innerText(), /V4.1 Small/)
      await button('音色库').click()
      const recordings = p.locator('.referenceList button')
      await recordings.nth(4).click()
      assert.equal(await recordings.count(), 5)
      assert.equal(await p.locator('.voiceTranscript').innerText(), '台词3')
      assert.equal(await recordings.nth(4).getAttribute('aria-pressed'), 'true')
      assert.equal(await recordings.first().getAttribute('aria-pressed'), 'false')
      await p.waitForTimeout(300)
      await shot('MultipleReferences')
      assert.match(await recordings.first().innerText(), /参考 1/)
      assert.equal(await button('用录音在 V5 生成').count(), 0)
      assert.equal(await button('替换默认录音').count(), 0)
      await button('编辑').click()
      const dialog = p.getByRole('dialog')
      assert.equal(await dialog.getByLabel('参考文本').inputValue(), '台词3')
      await dialog.getByLabel('参考文本').fill('修订五')
      await dialog.getByText('参考 1', { exact: true }).click()
      assert.equal(await dialog.getByLabel('参考文本').inputValue(), '一')
      await dialog.locator('button.primary').click()
      await p.locator('.voiceTranscript').getByText('修订五').waitFor()
      await button('用于生成').click()
      const model = p.locator('.speechHead [role=combobox]')
      await model.waitFor()
      assert.match(await model.innerText(), /v4 Large.*低显存/)
      assert(await p.locator('#preloadModel').isEnabled())
      assert(await p.locator('#synthesize').isEnabled())
      assert.equal(await p.locator('#previewTags').count(), 0)
      await p.fill('#sText', '今日はいい天気ですね。')
      await model.click()
      await p.waitForTimeout(250)
      assert.equal(await p.getByRole('option', { name: /未配置/ }).count(), 0)
      assert.equal(await p.getByRole('option').count(), 4)
      await shot('LocalModels')
      await p.getByRole('option', { name: 'Irodori-TTS v4.1 Small', exact: true }).click()
      assert.match(await model.innerText(), /v4.1 Small/)
      assert.equal(await p.locator('#tagBar [data-tag]').count(), 3)
      await p.locator('#tagBar [data-tag="sound"]').click()
      await p.locator('#tagItems button').first().click()
      assert(await p.inputValue('#sStyle'))
      assert.equal(await p.inputValue('#sText'), '今日はいい天気ですね。')
      await model.click()
      await p.getByRole('option', { name: 'Irodori-TTS v5 Small', exact: true }).click()
      await p.locator('#previewTags').waitFor()
      assert.equal(await p.inputValue('#sText'), '今日はいい天気ですね。')
      await button('有声书').click()
      await p.getByLabel('书名', { exact: true }).fill('混合配音')
      await button('创建书籍').click()
      await button('AI 提示词').click()
      const dict = JSON.parse(
        fs
          .readFileSync(path.join(runtime, 'backend/irodori_tts/desktop/tags/dictionary.json'), 'utf8')
          .replace(/^\uFEFF/, ''),
      )
      const total = dict.scopes.length + dict.phrases.length
      await p
        .locator('.ruleBook')
        .getByText('V5 完整词典 · ' + total + ' 项')
        .waitFor()
      await p.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await button('复制词典').click()
      await p
        .locator('.ruleBook')
        .getByText(/已复制词典/)
        .waitFor()
      const clipboard = await p.evaluate(() => navigator.clipboard.readText())
      const entries = clipboard
        .replaceAll('\r', '')
        .split('\n')
        .filter((s) => s.startsWith('<') || s.startsWith('['))
      const labels = new Map(dict.groups.map((g) => [g.id, g.zh]))
      const expected = [
        ...dict.scopes.map((t) => '<' + t.tag + '>…</' + t.tag + '>\t' + t.zh),
        ...dict.phrases.map((t) =>
          ['[' + t.en + ']', t.zh, labels.get(t.group) || t.group, t.tier, t.common ? '常用' : '']
            .join('\t')
            .trimEnd(),
        ),
      ]
      assert.deepEqual(entries.sort(), expected.sort())
      await shot('Dictionary')
      await button('复制提示词').click()
      await p
        .locator('.ruleBook')
        .getByText(/已复制提示词/)
        .waitFor()
      assert(!(await p.evaluate(() => navigator.clipboard.readText())).includes('V5 表演词典'))
      await button('关闭提示词').click()
      console.log('PASS clipboard matches all ' + total + ' local tags')
      await p.getByLabel('剧本原文').fill('こんにちは。\nこんばんは。')
      await button('追加到本章').click()
      await button('第 1 句设置').click()
      await p.locator('#sVoiceTrigger').click()
      await p.getByRole('option', { name: /Large 测试/ }).click()
      const bookModel = p.locator('#speechParameters [aria-label="基础模型"]')
      assert.match(await bookModel.innerText(), /v4 Large.*低显存/)
      await button('第 2 句设置').click()
      assert.match(await bookModel.innerText(), /v5 Small/)
      await button('第 1 句设置').click()
      assert.match(await bookModel.innerText(), /v4 Large.*低显存/)
      await p.locator('#sStyle').fill('低い声で')
      await p.route('**/api/choose', (route) => route.fulfill({ json: wav }), { times: 1 })
      await button('导入录音').click()
      await button('当前版本 #1').waitFor()
      const checkStyle = async () => {
        const field = p.locator('.styleField')
        assert.match(await field.innerText(), /表演提示/)
        assert.equal(await field.evaluate((el) => getComputedStyle(el).borderTopWidth), '1px')
        assert.equal(await p.locator('#tagBar [data-tag]').count(), 3)
      }
      await checkStyle()
      await shot('MixedChapter')
      const first = p.getByLabel('第 1 句台词')
      const beforeCue = await first.inputValue()
      for (const category of ['tone', 'sound', 'pause']) {
        await p.locator('#tagBar [data-tag="' + category + '"]').click()
        await p.getByText('V4 · 添加到表演提示').waitFor()
        if (category === 'pause') await shot('V4Cues')
        const cue = p.locator('#tagItems button').first()
        const value = await cue.getAttribute('title')
        await cue.click()
        assert((await p.inputValue('#sStyle')).includes(value))
        assert((await p.inputValue('#sStyle')).startsWith('低い声で'))
        assert.equal(await first.inputValue(), beforeCue)
      }
      assert.equal(await p.locator('.takeVersion').count(), 1)
      await button('第 2 句设置').click()
      await checkStyle()
      assert.equal(await p.inputValue('#sStyle'), '')
      await p.route('**/api/choose', (route) => route.fulfill({ json: wav }), { times: 1 })
      await button('导入录音').click()
      await button('当前版本 #1').waitFor()
      await checkStyle()
      const second = p.getByLabel('第 2 句台词')
      await second.selectText()
      await p.locator('#tagBar [data-tag="tone"]').click()
      await p.locator('.tagGroups').getByText('温柔', { exact: true }).waitFor()
      await shot('TonePicker')
      await p.locator('.tagGroups').getByText('温柔', { exact: true }).click()
      await p.fill('#tagSearch', 'gentle')
      await p.locator('#tagItems [data-en=gentle]').waitFor()
      await p.keyboard.press('Escape')
      await p.locator('#tagBar [data-tag="sound"]').click()
      await p.locator('.tagGroups').getByText('呼吸', { exact: true }).click()
      await p.fill('#tagSearch', '带气声的吸气')
      await p.locator('#tagItems [data-en="breathy inhale"]').waitFor()
      await shot('SoundPicker')
      await p.keyboard.press('Escape')
      await second.selectText()
      await p.locator('#tagBar [data-tag="tone"]').click()
      await p.locator('#tagItems button').first().click()
      assert.match(await second.inputValue(), /<[^>]+>こんばんは。<\/[^>]+>/)
      assert.equal(await p.locator('.takeVersion').count(), 1)
      await shot('V5Cues')
      assert.deepEqual(errors, [])
      console.log('PASS linked v4 LoRA, Small, Large INT8, v5, draft and mixed chapter')
      return
    }
    if (process.env.VOICE_TEST_LIBRARY) {
      await require('./library.cjs')({ p, button, post, shot, root, data })
      assert.deepEqual(errors, [])
      return
    }
    if (process.env.VOICE_TEST_BOOKS === 'projects') {
      await require('./books.cjs').projects({ p, button, post, shot, data })
      assert.deepEqual(errors, [])
      return
    }
    if (process.env.VOICE_TEST_BOOKS === 'offline') {
      await require('./books.cjs').offline({ p, button, shot, root, data })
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
    await p.click('#setup')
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
    await p.locator('.trainEngine').getByText('RVC').click()
    const check = p.locator('.rvcRecordings input[type=checkbox]').first()
    await p.getByText('重复片段',{exact:false}).first().waitFor()
    assert.equal(await check.isChecked(),false)
    await button('全选可用').click()
    await p.waitForSelector('.rvcRecordings input:checked')
    assert.doesNotMatch(await p.locator('.trainFacts').innerText(), /待补台词/)
    assert.match(await p.locator('.trainFacts').innerText(), /有效时长 0:03.*1 条/)
    await p.locator('.rvcTrain').getByText(/开始训练|配置环境/).first().waitFor()
    await shot('RvcProject')
    if (await button('开始训练').isVisible()) {
      await button('训练设置').click()
      await p.getByLabel('音色名称',{exact:true}).fill('春 · RVC')
      await shot('RvcSettings')
      await button('收起设置').click()
    }
    await check.uncheck()
    await button('数据分析').click()
    await button('返回训练项目').waitFor()
    assert.equal(await check.isChecked(),false)
    await button('全选可用').click()
    await p.click('.rvcRecordings button')
    await p.waitForSelector('.trainingListen .player')
    assert.equal(await p.locator('.trainingListen textarea').count(),0)
    await shot('RvcAnalysis')
    await button('返回训练项目').click()
    if (await button('开始训练').isVisible()) {
      await p.locator('.rvcTrain').getByText(/春 · RVC/).waitFor()
    }
    await p.locator('.trainEngine').getByText('Irodori-TTS').click()
    await p.click('.recordingRow')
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
    // Exercise a published RVC model without queuing a GPU training run.
    const [dataset] = fs.readdirSync(path.join(data,'training')).filter(id=>/^\d{8}_/.test(id))
    const model = path.join(data,'shared.pth')
    fs.writeFileSync(model, 'fixture')
    fs.writeFileSync(path.join(data,'rvc-library.json'), JSON.stringify({
      [model.toLowerCase()]:{name:'共享工程试音',model,index:'',training:{version:'v2',rate:40000,epoch:30,dataset}}
    }))
    await p.reload()
    await p.click('#cover')
    for (const [method,target] of [['自动翻唱','选择歌曲'],['手动翻唱','歌曲分轨']]) {
      await button(method).click()
      await button('训练新音色').click()
      await button('下一步 · 训练音色').click()
      await button('前往训练').click()
      await p.locator('.trainingEntry').filter({hasText:'RVC'}).first().click()
      await p.locator('.rvcTrain').getByText(/共享工程试音/).first().waitFor()
      await button('用于翻唱').click()
      await p.locator('.flowSteps [aria-current=step][aria-label="'+target+'"]').waitFor()
      await button('上一步').click()
      await p.getByRole('combobox',{name:'已有音色'}).filter({hasText:'共享工程试音'}).waitFor()
      await button('上一步').click()
    }
    assert.deepEqual(errors, [])
    console.log('PASS shared training projects, environment, automatic and manual RVC handoffs')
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
