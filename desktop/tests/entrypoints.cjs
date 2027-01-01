// Run against the checkout or a freshly extracted portable directory.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { chromium } = require('playwright-core')

const root = path.resolve(process.argv[2] || path.join(__dirname, '../..'))
const work = path.resolve(__dirname, '../../work')
fs.mkdirSync(work, { recursive: true })

async function check(browser, preview) {
  const data = fs.mkdtempSync(path.join(work, 'entry-'))
  // Ignore any stable runtime preferences in the developer's checkout.
  const preferences = path.join(data, 'preferences.json')
  if (preview && !process.argv[2]) fs.writeFileSync(preferences, '{}')
  const server = spawn(
    path.join(root, 'runtime/python/python.exe'),
    ['-B', '-u', '-X', 'utf8', 'backend/server.py', '--desktop'],
    {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONNOUSERSITE: '1',
        PYTHONPATH: path.join(root, 'vendor'),
        VOICE_STUDIO_PREVIEW: preview ? '071' : '0',
        VOICE_STUDIO_DATA: data,
      },
    },
  )
  server.stderr.pipe(process.stderr)
  const closed = once(server, 'exit')
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (response.status() >= 400) errors.push([response.status(), new URL(response.url()).pathname])
  })
  await page.route('**/*', (route) => {
    if (route.request().url().startsWith('http://127.0.0.1:')) return route.continue()
    errors.push('Unexpected network request')
    return route.abort()
  })
  try {
    const [url] = await Promise.race([once(server.stdout, 'data'), closed])
    assert.ok(Buffer.isBuffer(url), 'Backend exited before startup')
    const doc = await page.goto(url.toString().trim())
    assert.equal((await doc.text()).includes('/desktop/assets/'), preview)
    await page.waitForSelector(preview ? '#home' : '#guide', { timeout: 12000 })
    assert.equal(await page.title(), '声の軌跡')
    assert.ok(!(await page.locator('#drag').textContent()).includes('完全免费'))
    if (preview) {
      await page.click('#setup')
      await page.getByText('选择目录', { exact: true }).first().waitFor({ timeout: 8000 })
      await page.getByRole('button', { name: '生成与训练' }).click()
      const pack = page.locator('#tts-runtime .assetActions button[aria-haspopup=dialog]')
      await pack.waitFor({ timeout: 8000 })
      const left = page.locator('.ttsColumns > :first-child')
      assert.equal(await left.getByText(/导入|使用已有环境|选择目录/).count(), 0)
      assert.equal(await page.getByText('Python', { exact: true }).count(), 0)
      const builtin = page.getByText('V5 · Python 3.12', { exact: true })
      await builtin.waitFor({ timeout: 8000 })
      let kind
      let selected = ''
      await page.route('**/api/choose', (route) => {
        kind = route.request().postDataJSON().kind
        return route.fulfill({ json: selected })
      })
      async function pick(item, label, expected, selection = '') {
        selected = selection
        await page.locator('#tts-' + item + ' .assetActions button[aria-haspopup=dialog]').click()
        await Promise.all([
          page.waitForResponse('**/api/choose'),
          page.locator('.ttsImportMenu').getByText(label).click(),
        ])
        assert.equal(kind, expected)
        if (selection) await page.locator('#tts-' + item + ' .badge.ok').waitFor({ timeout: 30000 })
      }
      await pick('runtime', '导入运行包 ZIP', 'speechPack')
      await pick('runtime', '选择已解压的运行目录', 'folder')
      await pick('torch', '选择 PyTorch 目录', 'folder')
      await pick('codec', '选择解码器文件（.pth）', 'speechCodec')
      await pick('v5', '选择模型文件（.safetensors）', 'speechModel')
      await pick('v5-int8', '选择资源文件夹', 'folder')
      await page.getByRole('button', { name: 'V4 环境' }).click()
      await page.getByText('V4 · Python 3.10', { exact: true }).waitFor({ timeout: 8000 })
      assert.equal(await page.locator('.ttsAsset').count(), 7)
      async function checkTrainingLabels(standard, others) {
        const status = id => page.locator('[id="tts-' + id + '"] .ttsTrainingSupport').innerText()
        assert.equal(await status(standard), '支持 LoRA 训练')
        for (const id of others) assert.equal(await status(id), '不支持训练')
      }
      await checkTrainingLabels('v4.1', ['v4.1-int8', 'v4-large-int8', 'v4-large'])
      await page.locator('[id="tts-v4-large"]').scrollIntoViewIfNeeded()
      await page.screenshot({ path: path.join(data, 'Speech-v4.png') })
      await page.getByRole('button', { name: 'V5 环境' }).click()
      await builtin.waitFor({ timeout: 8000 })
      assert.equal(await page.locator('.ttsAsset').count(), 5)
      await checkTrainingLabels('v5', ['v5-int8'])
      console.log('PASS training support labels on all six Irodori models')
      await page.setViewportSize({ width: 1450, height: 990 })
      await page.locator('main').evaluate((e) => (e.scrollTop = 0))
      await page.screenshot({ path: path.join(data, 'Speech.png') })
      console.log(data)
      assert.doesNotMatch(await page.locator('main').innerText(), /Irodori (?:TTS )?Desktop/i)
      if (process.env.VOICE_TEST_TTS_MODEL && process.env.VOICE_TEST_TTS_CODEC) {
        await pick('v5', '选择模型文件（.safetensors）', 'speechModel', process.env.VOICE_TEST_TTS_MODEL)
        assert.equal(await page.locator('#tts-codec .badge.ok').count(), 0)
        await pick('codec', '选择资源文件夹', 'folder', process.env.VOICE_TEST_TTS_CODEC)
        await page.getByText('语音生成已就绪', { exact: true }).waitFor()
        const stored = JSON.parse(fs.readFileSync(preferences, 'utf8'))
        assert.equal(stored.ttsAssets.v5.v5, process.env.VOICE_TEST_TTS_MODEL)
        assert.equal(stored.ttsFolder, undefined)
        await page.reload()
        await page.click('#setup')
        await page.getByRole('button', { name: '生成与训练' }).click()
        await page.getByText('语音生成已就绪', { exact: true }).waitFor()
        await page.screenshot({ path: path.join(data, 'Linked.png') })
        await page.locator('#tts-v5 .ttsManage').click()
        await page.getByRole('button', { name: '恢复自动查找' }).click()
        await page.locator('#tts-v5 .badge.off').waitFor()
        assert.equal(await page.locator('#tts-codec .badge.ok').count(), 1)
        console.log('PASS existing model, separate decoder, reload and unlink')
      }
      if (!process.argv[2]) {
        fs.writeFileSync(preferences, JSON.stringify({ ttsRuntime: path.join(data, 'missing') }))
        await page.getByRole('button', { name: '重新检测', exact: true }).click()
        await pack.waitFor({ timeout: 8000 })
        assert.doesNotMatch(await page.locator('main').innerText(), /Irodori (?:TTS )?Desktop/i)
      }
    }
    if (preview && !process.argv[2]) await require('./appearance.cjs')(page, data)
    if (preview && process.argv[2]) {
      assert.ok(!fs.existsSync(path.join(root, 'data')))
      // A clean installation should expose the bundled project without a checkout.
      await page.click('#github')
      await page.locator('.ghBuiltin').waitFor({ timeout: 8000 })
      assert.equal(await page.locator('.ghItem').count(), 1)
      const api = new URL(url.toString().trim())
      const options = { headers: { authorization: api.hash.slice(1) } }
      const projects = api.origin + '/api/github'
      const [item] = await (await page.request.get(projects, options)).json()
      assert.equal(item.repo, 'Akira-Greyrat/Trail-of-Voices')
      assert.equal(item.path, '')
      const detail = projects + '/' + item.id
      const project = await (await page.request.get(detail, options)).json()
      assert.ok(project.bundledReadme && project.bundledLicense)
      const image = await page.request.post(detail + '/image', {
        ...options,
        data: { src: 'docs/images/cover.png' },
      })
      assert.equal(image.headers()['content-type'], 'image/png')
      console.log('PASS built-in GitHub project from packaged files')
    }
    assert.deepEqual(errors, [])
    console.log('PASS', preview ? 'preview' : 'stable', 'startup')
  } finally {
    await page.close()
    server.stdin.end()
    await closed
  }
}
async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    if (!process.argv[2]) await check(browser, false)
    await check(browser, true)
  } finally {
    await browser.close()
  }
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
