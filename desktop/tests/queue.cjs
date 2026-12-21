// Exercise queue recovery through the real HTTP server and UI, without loading AI weights.
const fs = require('node:fs')
const path = require('node:path')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const root = path.resolve(__dirname, '../..')
fs.mkdirSync(path.join(root, 'work'), { recursive: true })
const data = fs.mkdtempSync(path.join(root, 'work', 'tasks-'))
console.log(data)
const source = path.join(data, 'episode.wav')
execFileSync(
  path.join(root, 'runtime/ffmpeg/ffmpeg.exe'),
  ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=3', source],
  { windowsHide: true },
)

async function launch(browser, check) {
  const server = spawn(
    path.join(root, 'runtime/python/python.exe'),
    ['-B', '-u', '-X', 'utf8', 'backend/server.py', '--desktop'],
    {
      cwd: root,
      env: {
        ...process.env,
        PYTHONPATH: path.join(root, 'vendor'),
        PYTHONNOUSERSITE: '1',
        VOICE_STUDIO_DATA: data,
        VOICE_STUDIO_PREVIEW: '069',
      },
      windowsHide: true,
    },
  )
  const closed = once(server, 'exit')
  server.stderr.pipe(process.stderr)
  const page = await browser.newPage({ viewport: { width: 1240, height: 800 } })
  page.setDefaultTimeout(18000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + new URL(r.url()).pathname)
  })
  try {
    const [line] = await Promise.race([once(server.stdout, 'data'), closed])
    const url = new URL(line.toString().trim())
    const headers = { authorization: url.hash.slice(1) }
    const post = async (route, body) => {
      const r = await page.request.post(url.origin + '/api/' + route, { headers, data: body })
      if (!r.ok()) throw Error(await r.text())
      return r.json()
    }
    await page.route('**/api/choose', (r) => r.fulfill({ json: source }))
    await page.goto(url.href)
    await page.waitForSelector('#home')
    await check(page, post)
    assert.deepEqual(errors, [])
  } catch (e) {
    await page.screenshot({ path: path.join(data, 'failure.png') })
    throw e
  } finally {
    await page.close()
    server.stdin.end()
    await closed
  }
}

async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] })
  try {
    await launch(browser, async (p, post) => {
      if (process.env.VOICE_TEST_GUARD) {
        await p.click('#generate')
        await p.click('#preloadModel')
        await p.waitForFunction(() =>
          document.querySelector('#queueChip').innerText.includes('队列已暂停'),
        )
        await p.click('#queueChip')
        await p.waitForSelector('#queuePanel')
        await p
          .getByText(/冷启动预估/)
          .first()
          .waitFor()
        await p.waitForSelector('#toast', { state: 'hidden', timeout: 6500 })
        await p.waitForTimeout(300)
        await p.screenshot({ path: path.join(data, 'Memory.png') })
        await p.getByRole('button', { name: '取消任务 预加载生成模型' }).click()
        await p.waitForFunction(() => document.querySelector('#queueCount').innerText === '0')
        assert.ok(
          !fs.existsSync(path.join(data, 'generations')) ||
            !fs.readdirSync(path.join(data, 'generations')).length,
        )
        console.log('PASS cold start held; no generation history')
        await p.keyboard.press('Escape')
      }
      await p.click('#sys')
      const guard = p.getByRole('switch', { name: '显存保护' })
      await guard.click()
      await p.waitForSelector('#main [role=switch][aria-label="显存保护"][aria-checked=false]:enabled')
      await guard.click()
      await p.waitForSelector('#main [role=switch][aria-label="显存保护"][aria-checked=true]:enabled')
      await p.click('#idleTime')
      await p.getByRole('option', { name: '5 分钟', exact: true }).click()
      await p.waitForFunction(() => document.querySelector('#idleTime')?.innerText.includes('5 分钟'))
      await p.getByRole('switch', { name: '任务完成通知' }).click()
      await p.locator('.settingsRail').getByText('已保存').waitFor()
      await p.click('#queueChip')
      if (!(await p.locator('#queueChip').innerText()).includes('已暂停')) await p.click('#queueHold')
      await p.waitForSelector('.taskHint')
      await p.keyboard.press('Escape')
      await p.click('#extract')
      await p.click('#pick')
      await p.waitForSelector('#run:not([disabled])')
      await p.getByRole('switch', { name: '已是纯对白，跳过分离' }).click()
      await p.locator('input[value=track]').check()
      await p.click('#run')
      await p.waitForSelector('#projectTitle')
      const cfg = JSON.parse(
        fs.readFileSync(
          path.join(data, 'projects', fs.readdirSync(path.join(data, 'projects'))[0], 'request.json'),
        ),
      )
      await post('projects', { ...cfg, name: '第二集 · 对白', source })
      const mixed = process.env.VOICE_TEST_MIXED
      if (mixed) {
        await p.click('#generate')
        await p.click('#batchSpeech')
        assert.equal(await p.locator('#batchName').count(), 0)
        await p.fill('#sText', '第一句。\n第二句。')
        await p.click('#synthesize')
        await p.waitForFunction(() => document.querySelector('#queueCount').innerText === '4')
      }
      await p.click('#queueChip')
      await p.waitForFunction(
        (n) => document.querySelectorAll('.queueRow.waiting').length === n,
        mixed ? 4 : 2,
      )
      await p.locator('.queueRow.waiting').nth(1).getByText('置顶').click()
      await p.waitForFunction(() => document.querySelector('.queueRow b')?.innerText.includes('第二集'))
      await p.locator('.queueRow.waiting').nth(1).getByText('暂停', { exact: true }).click()
      await p.waitForSelector('.queueRow button:text-is("继续")')
      await p.waitForSelector('#toast', { state: 'hidden' })
      const checkPanel = async () => {
        assert.equal(
          await p
            .locator(
              '#queuePanel nav, #queuePanel .taskResources, #queuePanel .taskFooter, #queuePanel .taskPolicy, #queuePanel .queueSection',
            )
            .count(),
          0,
        )
        assert.doesNotMatch(
          await p.locator('#queuePanel').innerText(),
          /批次|历史|可用内存|显存保护|空闲释放|最近任务/,
        )
      }
      await checkPanel()
      await p.screenshot({ path: path.join(data, 'Queue.png') })
      if (mixed) {
        await p.locator('.queueRow.waiting').nth(2).getByText('优先', { exact: true }).click()
        await p.waitForFunction(() =>
          document.querySelector('.queueRow b')?.innerText.includes('第一句'),
        )
      }
    })
    await launch(browser, async (p, post) => {
      await p.click('#sys')
      await p.waitForFunction(() => document.querySelector('#idleTime')?.innerText.includes('5 分钟'))
      assert.equal(await p.getByRole('switch', { name: '任务完成通知' }).getAttribute('aria-checked'), 'true')
      await p.click('#home')
      await p.click('#queueChip')
      await p.waitForSelector('.taskHint')
      await p.waitForSelector('.queueRow button:text-is("继续")')
      if (process.env.VOICE_TEST_MIXED) {
        assert.match(await p.locator('.queueRow b').first().innerText(), /第一句/)
        await p.locator('.queueRow.waiting').first().getByText('普通', { exact: true }).click()
        await p.waitForFunction(() =>
          document.querySelector('.queueRow b')?.innerText.includes('第二集'),
        )
      }
      assert.match(await p.locator('.queueRow b').first().innerText(), /第二集/)
      for (const text of ['第一句。', '第二句。']) {
        if (process.env.VOICE_TEST_MIXED) {
          await p.getByRole('button', { name: '取消任务 ' + text }).click()
          await p.getByRole('button', { name: '取消任务 ' + text }).waitFor({ state: 'hidden' })
        }
      }
      await p.click('#queueHold')
      await p.waitForFunction(() => document.querySelector('#queueCount').innerText === '1')
      assert.equal(await p.locator('.queueRow.waiting').count(), 1)
      await p.locator('.queueRow.waiting').getByText('继续', { exact: true }).click()
      await p.waitForFunction(() => document.querySelector('#queueCount').innerText === '0')
      await p.waitForSelector('#queuePanel .queueEmpty')
      assert.equal(await p.locator('#queuePanel .queueRow').count(), 0)
      assert.doesNotMatch(
        await p.locator('#queuePanel').innerText(),
        /批次|历史|可用内存|显存保护|空闲释放|最近任务|已完成|已取消/,
      )
      const jobs = path.join(data, 'projects')
      for (const folder of fs.readdirSync(jobs)) {
        assert.equal(JSON.parse(fs.readFileSync(path.join(jobs, folder, 'status.json'))).state, 'done')
      }
      await p
        .locator('#toast')
        .filter({ hasText: /已完成 \d+ 项任务/ })
        .waitFor()
      await p.screenshot({ path: path.join(data, 'Empty.png') })
      console.log('PASS active only, settings saved, priority, resume and empty after completion')
    })
  } finally {
    await browser.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
