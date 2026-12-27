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
      await page.getByText('选择目录', { exact: true }).first().waitFor({ timeout: 8000 })
      await page.getByRole('button', { name: '生成与训练' }).click()
      const pack = page.getByRole('button', { name: '导入运行包', exact: true })
      await pack.waitFor({ timeout: 8000 })
      assert.equal(await page.getByText('Python', { exact: true }).count(), 0)
      const builtin = page.getByText('V5 · Python 3.12', { exact: true })
      if (fs.existsSync(path.join(root, 'runtime/tts/v5/python/python.exe'))) {
        await builtin.waitFor({ timeout: 8000 })
        await page.getByRole('button', { name: 'V4 环境' }).click()
        await page.getByText('V4 · Python 3.10', { exact: true }).waitFor({ timeout: 8000 })
        await page.getByRole('button', { name: 'V5 环境' }).click()
        await builtin.waitFor({ timeout: 8000 })
      } else {
        await page.getByText(/选择 V5 或 V4.1 运行包 ZIP/).waitFor({ timeout: 8000 })
        let kind
        await page.route('**/api/choose', (route) => {
          kind = route.request().postDataJSON().kind
          return route.fulfill({ json: '' })
        })
        await Promise.all([page.waitForResponse('**/api/choose'), pack.click()])
        assert.equal(kind, 'speechPack')
      }
      assert.equal(await page.getByText('选择运行目录', { exact: true }).count(), 0)
      assert.doesNotMatch(await page.locator('main').innerText(), /Irodori (?:TTS )?Desktop/i)
      if (!process.argv[2]) {
        fs.writeFileSync(preferences, JSON.stringify({ ttsRuntime: path.join(data, 'missing') }))
        await page.getByRole('button', { name: '重新检测', exact: true }).click()
        await pack.waitFor({ timeout: 8000 })
        assert.doesNotMatch(await page.locator('main').innerText(), /Irodori (?:TTS )?Desktop/i)
      }
    }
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
    server.stdin.end()
    await page.close()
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
