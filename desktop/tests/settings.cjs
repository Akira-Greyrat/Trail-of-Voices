const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
module.exports = async ({ p, button, shot, data }) => {
  p.setDefaultTimeout(12000)
  fs.mkdirSync(path.join(data, 'reader-speech'))
  fs.writeFileSync(path.join(data, 'reader-speech', 'a'.repeat(64) + '.wav'), Buffer.alloc(4096))
  await p.click('#about')
  await p.getByText('支持作者', { exact: true }).waitFor()
  const opened = []
  await p.route('**/api/about/*', async (route) => {
    opened.push(new URL(route.request().url()).pathname)
    await route.fulfill({ json: { ok: true } })
  })
  await p.evaluate(() => {
    navigator.clipboard.writeText = async (value) => {
      window.testClipboard = value
    }
  })
  await p.locator('.aboutPayments image').first().waitFor()
  await shot('about')
  await button('分享给朋友').click()
  const shared = await p.evaluate(() => window.testClipboard)
  assert.match(shared, /声の軌跡.*免费.*本地.*配音/)
  assert(shared.endsWith('https://github.com/Akira-Greyrat/Trail-of-Voices/releases'))
  assert.match(await p.locator('.aboutLetter').textContent(), /千万不要付费购买哦。.*买token/s)
  assert.equal(await p.locator('.aboutSign').textContent(), '软件作者-Kiri')
  const trigger = button('加入交流群')
  await trigger.hover()
  const group = p.getByRole('dialog', { name: '声の軌跡交流群' })
  await group.getByRole('img').waitFor()
  await shot('aboutGroup')
  await group.getByRole('img').hover()
  await p.waitForTimeout(300)
  assert(await group.isVisible())
  await button('分享给朋友').hover()
  await group.waitFor({ state: 'hidden' })
  await trigger.hover()
  await group.getByRole('img').waitFor()
  await button('复制群号').click()
  assert.equal(await p.evaluate(() => window.testClipboard), '1140576723')
  await button('加入 QQ 群').click()
  await p.keyboard.press('Escape')
  await group.waitFor({ state: 'hidden' })
  await trigger.focus()
  await p.keyboard.press('Enter')
  await group.getByRole('img').waitFor()
  await p.keyboard.press('Escape')
  await group.waitFor({ state: 'hidden' })
  await button('点个星').click()
  await button('反馈问题').click()
  const dialog = p.locator('.aboutDialog[open]')
  const credits = p.getByRole('region', { name: '致谢与许可' })
  await credits.waitFor()
  assert.equal(await p.locator('.aboutBrand .aboutLicense + .aboutCredits').count(), 1)
  assert.equal(await dialog.count(), 0)
  assert.equal(await credits.locator('details').count(), 0)
  const projectLinks = []
  for (const [id, name] of Object.entries({
    react: 'React',
    radix: 'Radix UI',
    codemirror: 'CodeMirror',
    query: 'TanStack Query',
    zustand: 'Zustand',
    bandit: 'Bandit v2 适配代码',
  })) {
    const license = id === 'bandit' ? 'Apache-2.0' : 'MIT'
    await credits.getByRole('button', { name, exact: true }).click()
    await credits.getByRole('button', { name: `${name} 的 ${license} 许可`, exact: true }).click()
    projectLinks.push('/api/about/' + id, '/api/about/' + id + '-license')
  }
  await button('AGPL-3.0').click()
  assert.deepEqual(opened, [
    '/api/about/group',
    '/api/about/home',
    '/api/about/issues',
    ...projectLinks,
    '/api/about/license',
  ])
  await p.unroute('**/api/about/*')
  await p.evaluate(() => {
    delete navigator.clipboard.writeText
    delete window.testClipboard
  })
  for (const kind of ['微信', '支付宝']) {
    await button('放大' + kind + '收款码').click()
    await dialog.getByRole('img', { name: kind + '二维码' }).waitFor()
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await button('使用协议').click()
  await dialog.getByText('声の軌跡使用协议').waitFor()
  await shot('aboutTerms')
  await button('关闭窗口').click()
  await dialog.waitFor({ state: 'hidden' })
  console.log('PASS About, sharing, community, donation codes, licenses and terms')
  await p.click('#sys')
  const nav = p.getByRole('navigation', { name: '设置分类' })
  const visit = async (name) => {
    await nav.getByRole('button', { name, exact: true }).click()
    await nav.locator('button[aria-current]').filter({ hasText: name }).waitFor()
    assert(await p.locator('#main').evaluate((m) => m.scrollWidth <= m.clientWidth + 1))
  }
  await p.locator('#machine div').first().waitFor()
  await shot('settings')
  await button('深色').click()
  await p.locator('html.night').waitFor()
  await p.click('#about')
  await p.setViewportSize({ width: 824, height: 640 })
  assert(await p.locator('#main').evaluate((m) => m.scrollWidth <= m.clientWidth + 1))
  await shot('aboutDark')
  await p.click('#sys')
  await p.locator('#machine div').first().waitFor()
  await p.setViewportSize({ width: 990, height: 650 })
  await shot('settingsDark')
  await p.getByRole('combobox', { name: '文字大小' }).click()
  await p.getByRole('option', { name: '大', exact: true }).click()
  await p.waitForFunction(
    () => document.documentElement.style.getPropertyValue('--text-factor') === '1.1',
  )
  await visit('常规选项')
  for (const name of ['任务完成通知', '最小化或关闭时收起到托盘']) {
    const toggle = p.getByRole('switch', { name })
    await toggle.click()
    await p.locator('.settingsRail').getByText('已保存').waitFor()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  }
  await visit('数据管理')
  await button('创建备份').waitFor()
  await shot('dataSettings')
  await visit('MCP 服务')
  const power = p.getByRole('switch', { name: '启用 MCP 服务' })
  await power.click()
  const production = p.getByRole('switch', { name: '允许制作与导入导出' })
  await production.click()
  await button('允许').click()
  await p.getByText('文件交换目录').waitFor()
  await button('TOML').click()
  await p.getByText(/mcp_servers.trail-of-voices/).waitFor()
  await shot('mcpSettings')
  await power.click()
  await button('TOML').waitFor({ state: 'hidden' })
  for (const name of ['分离与转写', '计算与模型', '日志与诊断', '生成与阅读']) await visit(name)
  await p.locator('.readerCache').getByText(/1 GiB/).waitFor()
  await shot('settingsVoice')
  await p.getByRole('combobox', { name: '下载源' }).click()
  await p.getByRole('option', { name: /HF Mirror/ }).click()
  await p.locator('.settingsRail').getByText('已保存').waitFor()
  await visit('空间管理')
  await p.locator('.spaceGroup').first().waitFor({ timeout: 60000 })
  await shot('settingsSpaceDark')
  await p.click('#toggleTree')
  await p.waitForTimeout(300)
  await visit('空间管理')
  await shot('settingsNarrow')
  await p.click('#toggleTree')
  await p.waitForTimeout(300)
  await p.setViewportSize({ width: 1280, height: 840 })
  await visit('界面外观')
  await button('浅色').click()
  await visit('空间管理')
  await p.locator('.spaceGroupHead').filter({ hasText: '阅读与词典' }).click()
  await shot('settingsSpace')
  const search = p.getByLabel('搜索存储位置')
  await search.fill('reader-speech')
  await p.locator('.spaceRow').filter({ hasText: '选词配音缓存' }).waitFor()
  assert.equal(await p.locator('.spaceRow').count(), 1)
  await button('外部复用').click()
  assert.equal(await p.locator('.spaceRow').count(), 0)
  await button('本应用').click()
  await p.getByText('4 KiB', { exact: true }).first().waitFor()
  await visit('生成与阅读')
  await button('配置环境').click()
  await p.getByRole('combobox', { name: '下载源' }).filter({ hasText: 'HF Mirror' }).waitFor()
  await p.getByRole('combobox', { name: '下载源' }).click()
  await p.getByRole('option', { name: /官方源/ }).click()
  await p.getByRole('combobox', { name: '下载源' }).filter({ hasText: '官方源' }).waitFor()
  await p.click('#sys')
  await p.getByRole('combobox', { name: '下载源' }).filter({ hasText: '官方源' }).waitFor()
  console.log('PASS settings navigation, storage search, source persistence and reader limit')
}
