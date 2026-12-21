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
        VOICE_STUDIO_PREVIEW: preview ? '070' : '0',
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
    if (preview && process.argv[2]) {
      await page.getByText('选择目录', { exact: true }).first().waitFor({ timeout: 8000 })
      await page.getByRole('button', { name: '生成与训练' }).click()
      await page.getByText('选择运行目录', { exact: true }).first().waitFor({ timeout: 8000 })
      assert.ok(!fs.existsSync(path.join(root, 'data')))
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
