const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

module.exports = async ({ p, button, shot, data, post }) => {
  p.setDefaultTimeout(6000)
  if (process.env.VOICE_TEST_README) {
    const folder = process.env.VOICE_TEST_README
    const row = await (
      await post('github/save', { path: folder, url: process.env.VOICE_TEST_REPO })
    ).json()
    await p.click('#github')
    await button('查看项目 ' + (row.repo || row.name)).click()
    await p.waitForFunction(
      () => {
        const images = document.querySelectorAll('.ghMarkdown img')
        return images.length === 7 && Array.from(images).every((img) => img.complete && img.naturalWidth)
      },
      null,
      { timeout: 25000 },
    )
    const top = async () => p.locator('.ghDoc').evaluate((el) => el.scrollIntoView())
    await top()
    await shot('actual')
    await p.getByRole('link', { name: '功能一览', exact: true }).click()
    await shot('features')
    await top()
    const logo = p.locator('.ghMarkdown h1 img')
    const original = await logo.getAttribute('src')
    await p.evaluate(() => document.documentElement.classList.toggle('night'))
    await p.waitForFunction((src) => {
      const el = document.querySelector('.ghMarkdown h1 img')
      return el && el.src !== src && el.naturalWidth
    }, original)
    await top()
    await shot('night')
    await p.setViewportSize({ width: 720, height: 700 })
    await top()
    await shot('narrow')
    return
  }
  const dir = path.join(data, '音频工具')
  fs.mkdirSync(dir)
  for (const [ext, size] of Object.entries({
    tsx: 3590,
    js: 2560,
    kt: 2210,
    swift: 1430,
    css: 130,
    html: 30,
    py: 25,
    rs: 25,
  }))
    fs.writeFileSync(path.join(dir, 'main.' + ext), Buffer.alloc(size, 97))
  const readme = path.join(dir, 'README.md')
  fs.writeFileSync(
    readme,
    '# 音频工具\n\n处理 **音频**。\n\n|功能|状态|\n|---|---|\n|分离|正常|\n\n![预览](https://example.org/test.png)\n\n<script>alert("x")</script>',
  )
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'Apache License, Version 2.0\n\nLocal terms')
  fs.writeFileSync(
    path.join(dir, 'logo.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="20"><rect width="80" height="20" fill="teal"/></svg>',
  )
  fs.appendFileSync(
    readme,
    '\n\n<div align="center"><img src="logo.svg" width="60" onload="alert(1)" alt="标志"></div>\n\n[链接](javascript:alert)\n\n<iframe src="https://example.org/"></iframe>\n\n[许可原文](LICENSE)',
  )
  await p.route('**/api/choose', (r) => r.fulfill({ json: dir }))
  const calls = []
  await p.route('**/api/github/*/open', (r) => {
    calls.push(r.request().postDataJSON().kind)
    return r.fulfill({ json: { ok: true } })
  })
  await p.click('#github')
  const builtIn = button('查看项目 Akira-Greyrat/Trail-of-Voices')
  await builtIn.waitFor()
  await p.locator('.ghBuiltin').waitFor()
  assert.equal(await p.locator('.ghItem').count(), 1)
  assert.equal(await p.locator('.ghItem button[aria-label^="打开所在文件夹"]').count(), 0)
  await button('移除收藏 · 声の軌跡').waitFor()
  await shot('builtin')
  await button('仅看本地').click()
  await p.getByText('没有匹配的项目').waitFor()
  await button('清除筛选').click()
  const refresh = '**/api/github/*/refresh'
  await p.route(refresh, async (r) => {
    const response = await p.request.get(r.request().url().replace('/refresh', ''), {
      headers: { authorization: r.request().headers().authorization },
    })
    await r.fulfill({ json: await response.json() })
  })
  await builtIn.click()
  await p.getByText('随附文档').waitFor()
  await button('编辑关联').waitFor()
  await p.waitForFunction(
    () => {
      const images = document.querySelectorAll('.ghMarkdown img')
      return images.length >= 11 && Array.from(images).every((img) => img.complete && img.naturalWidth)
    },
    null,
    { timeout: 12000 },
  )
  await shot('builtin-doc')
  await button('许可').click()
  await p.locator('.ghText pre').filter({ hasText: 'GNU AFFERO GENERAL PUBLIC LICENSE' }).waitFor()
  const checkout = path.join(data, 'checkout')
  fs.mkdirSync(checkout)
  fs.writeFileSync(path.join(checkout, 'README.md'), '# 关联了本地声之轨迹')
  await button('编辑关联').click()
  await p.getByLabel('本地项目目录').fill(checkout)
  await button('保存').click()
  await p.getByText('关联了本地声之轨迹').waitFor()
  await button('打开所在文件夹 · 声の軌跡').waitFor()
  await button('返回收藏').click()
  await button('移除收藏 · 声の軌跡').click()
  await button('移除收藏').click()
  await p.getByText('收藏第一个项目').waitFor()
  assert(fs.existsSync(path.join(checkout, 'README.md')))
  await p.reload()
  await p.click('#github')
  await p.getByText('收藏第一个项目').waitFor()
  await button('添加网址').click()
  await p.getByLabel('GitHub 网址').fill('Akira-Greyrat/Trail-of-Voices')
  await button('添加收藏').click()
  await p.getByText('随附文档').waitFor()
  await button('返回收藏').click()
  await builtIn.waitFor()
  assert.equal(await p.locator('.ghItem').count(), 1)
  await p.unroute(refresh)
  await button('导入本地项目').click()
  await shot('add')
  await button('添加收藏').click()
  await p.locator('.ghText table').waitFor()
  await p.locator('.ghLangHead').filter({ hasText: '本地估算' }).waitFor()
  assert.equal(await p.locator('.ghBar > span').count(), 7)
  assert.match(await p.locator('.ghLegend').textContent(), /TypeScript35.9%.*其他0.5%/)
  await button('全部 8 种语言').click()
  assert.equal(await p.locator('.ghLegend b').count(), 8)
  await button('收起').click()
  await p.locator('.ghText [align="center"] img[alt="标志"]').waitFor()
  assert.equal(
    await p
      .locator('.ghText script,.ghText iframe,.ghText [onload],.ghText img:not([src^="blob:"])')
      .count(),
    0,
  )
  assert.equal(await p.locator('.ghText [role=link]').count(), 1)
  await shot('readme')
  await button('原文').click()
  await p.locator('.ghText pre').filter({ hasText: '# 音频工具' }).waitFor()
  await button('原文').click()
  await p.getByRole('link', { name: '许可原文' }).click()
  await p.getByText(/Local terms/).waitFor()
  await button('返回收藏').click()
  fs.appendFileSync(readme, '\n\n本地修改立即生效')
  await button('查看项目 音频工具').click()
  await p.getByText('本地修改立即生效').waitFor()
  await button('返回收藏').click()
  await button('打开所在文件夹 · 音频工具').click()
  await button('添加网址').click()
  await p.getByLabel('GitHub 网址').fill('https://github.com/psf/requests.git')
  await p.getByLabel('项目标签').fill('Python， 网络,python')
  if (process.env.VOICE_TEST_GITHUB !== 'live') {
    await p.route('**/api/github/*/refresh', async (r) => {
      const id = r.request().url().split('/').at(-2)
      const project = await (
        await p.request.get(r.request().url().replace('/refresh', ''), {
          headers: { authorization: r.request().headers().authorization },
        })
      ).json()
      const snapshot = {
        ...project,
        id,
        readme: '# Requests',
        version: 'v1.2',
        kind: 'release',
        license: 'MIT',
        licenseText: 'Example license',
        checked: Date.now() / 1000,
        composition: {
          checked: Date.now() / 1000,
          source: 'github',
          languages: [
            { name: 'Python', color: '#3572A5', bytes: 900 },
            { name: 'Shell', color: '#89e051', bytes: 100 },
          ],
        },
      }
      fs.writeFileSync(
        path.join(data, 'github', id + '.json'),
        JSON.stringify({
          ...project,
          remote: {
            ...snapshot,
            spdx: 'MIT',
            license: 'Example license',
            composition: { checked: snapshot.checked, bytes: { Python: 900, Shell: 100 } },
          },
        }),
      )
      await r.fulfill({ json: snapshot })
    })
  }
  await button('添加收藏').click()
  await p.locator('.ghVersion').waitFor({ timeout: 50000 })
  await p.locator('.ghText h1, .ghText p').first().waitFor()
  await shot('remote')
  await button('返回收藏').click()
  await button('requests').click()
  await button('requests 的许可').click()
  await p.locator('.ghText pre').waitFor()
  await button('返回收藏').click()
  assert.deepEqual(calls, ['folder', 'repo'])
  await button('筛选标签 Python').click()
  assert.equal(await p.locator('.ghItem').count(), 1)
  const choose = async (label, name) => {
    await p.getByRole('combobox', { name: label }).click()
    await p.getByRole('option', { name, exact: true }).click()
  }
  await choose('按标签筛选', '未标记')
  await button('编辑标签 · 音频工具').click()
  await p.getByLabel('项目标签').fill('声学，音频处理')
  await button('保存').click()
  await p.locator('dialog.ghDialog').waitFor({ state: 'detached' })
  await choose('按标签筛选', '全部标签')
  await choose('收藏排序', '最近添加')
  assert.match(await p.locator('.ghItem').first().innerText(), /requests/)
  await choose('收藏排序', '首字母 A–Z')
  assert.deepEqual(await p.locator('.ghItem .ghLink b').allTextContents(), [
    'requests',
    '声の軌跡',
    '音频工具',
  ])
  const ordered = await p.locator('.ghOwner').allTextContents()
  await choose('收藏排序', '首字母 Z–A')
  assert.deepEqual(await p.locator('.ghOwner').allTextContents(), ordered.reverse())
  await p.reload()
  await p.click('#github')
  await p.getByRole('combobox', { name: '收藏排序' }).filter({ hasText: 'Z–A' }).waitFor()
  await choose('按标签筛选', '声学')
  assert.equal(await p.locator('.ghItem').count(), 1)
  await button('筛选标签 声学').click()
  await choose('收藏排序', '最早添加')
  assert(!/requests/.test(await p.locator('.ghItem').first().innerText()))
  await choose('收藏排序', '最近添加')
  const localItem = p.locator('.ghItem').filter({ hasText: '音频工具' })
  // A short repository name used to force the license into 46% of the combined width.
  async function checkLicense() {
    const fits = await localItem
      .getByText('Apache-2.0', { exact: true })
      .evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)
    assert(fits, 'Apache-2.0 should be fully visible')
  }
  await checkLicense()
  assert.equal(await localItem.locator('.ghLegend b').count(), 3)
  assert.match(await localItem.locator('.ghHit').getAttribute('title'), /Swift 14.3%/)
  await shot('cards')
  await button('列表视图').click()
  await checkLicense()
  assert.equal(await localItem.locator('.ghLegend b').count(), 1)
  await p.getByLabel('搜索收藏').fill('kotlin')
  assert.equal(await p.locator('.ghItem').count(), 1)
  await p.getByLabel('搜索收藏').fill('')
  await shot('list')
  await p.setViewportSize({ width: 800, height: 600 })
  assert(await p.locator('#main').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await shot('compact')
  await p.getByLabel('搜索收藏').fill('psf')
  assert.equal(await p.locator('.ghItem').count(), 1)
  await p.getByLabel('搜索收藏').fill('')
  await button('仅看本地').click()
  assert.equal(await p.locator('.ghItem').count(), 1)
  fs.renameSync(dir, dir + '-moved')
  await p.reload()
  await p.click('#github')
  await p.locator('.ghList').waitFor()
  await button('查看项目 psf/requests').click()
  await p.locator('.ghText h1, .ghText p').first().waitFor()
  await button('返回收藏').click()
  assert(await button('打开所在文件夹 · 音频工具').isDisabled())
  await button('查看项目 音频工具').click()
  await p.locator('.ghText table').waitFor()
  await button('编辑关联').click()
  await p.getByLabel('本地项目目录').fill(dir + '-moved')
  await button('保存').click()
  await p.locator('dialog.ghDialog').waitFor({ state: 'detached' })
  await button('返回收藏').click()
  await button('移除收藏 · 音频工具-moved').click()
  await button('移除收藏').click()
  await p.getByText('已移除收藏').waitFor()
  assert(fs.existsSync(path.join(dir + '-moved', 'README.md')))
  assert.equal(await p.locator('.ghItem').count(), 2)
  if (process.env.VOICE_TEST_GITHUB !== 'live') {
    const linked = path.join(data, 'linked')
    fs.mkdirSync(linked)
    fs.writeFileSync(path.join(linked, 'README.md'), '# Local Requests\n\n![local](local.svg)')
    fs.copyFileSync(path.join(dir + '-moved', 'logo.svg'), path.join(linked, 'local.svg'))
    await button('查看项目 psf/requests').click()
    await button('编辑关联').click()
    await p.getByLabel('本地项目目录').fill(linked)
    await button('保存').click()
    await p.locator('.ghMarkdown img[alt=local]').waitFor()
    assert.equal(await p.locator('.ghMarkdown h1').innerText(), 'Local Requests')
    assert.equal(await p.locator('.ghTabs small').innerText(), '本地文件')
  }
}
