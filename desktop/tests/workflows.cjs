const assert = require('node:assert/strict')

module.exports = async ({ p, button, shot }) => {
  const tour = p.locator('.tour')
  const pick = async (name) => {
    await p.click('#home')
    await p.locator('[data-flow="' + name + '"]').click()
    await p.locator('#main.setup').waitFor()
  }
  assert.equal(await p.locator('.workflowCard').count(), 5)
  for (const id of ['irodori', 'qwen', 'books', 'rvc', 'seed']) {
    await pick(id)
    await tour.waitFor()
    await shot('Tour-' + id)
    if (id === 'irodori') await button('跳过')
    else {
      for (let i = 1; i < 4; i++) {
        if (id === 'qwen') assert.equal(await tour.getAttribute('data-step'), ['qwenBinary','qwenModel','qwenDevice'][i-1])
        await button('下一步')
      }
      if (id === 'qwen') assert.equal(await tour.getAttribute('data-step'), 'qwenStart')
      await button('完成')
    }
    await tour.waitFor({ state: 'detached' })
    await button('再次引导')
    await tour.waitFor()
    await p.keyboard.press('Escape')
    await tour.waitFor({ state: 'detached' })
    await p.reload()
    await pick(id)
    await p.getByRole('button', { name: '再次引导' }).waitFor()
    assert.equal(await tour.count(), 0)
    if (id === 'books') await p.getByRole('button', { name: '打开有声书' }).waitFor()
    if (id === 'rvc' || id === 'seed')
      await p.getByText(id === 'rvc' ? 'RVC 安装清单' : 'Seed-VC 安装清单').waitFor()
  }
  for (const [id, title] of [
    ['irodori', 'Irodori'],
    ['rvc', 'RVC'],
  ]) {
    await pick(id)
    await button('停用 ' + title)
    await button('停用')
    await p.getByRole('button', { name: '启用 ' + title, exact: true }).waitFor()
    await p.reload()
    await p
      .locator('[data-flow="' + id + '"]')
      .filter({ hasText: '启用并配置' })
      .waitFor()
    if (id === 'irodori') {
      assert.equal(await p.locator('#generate').count(), 0)
      await pick('qwen')
      await p.locator('[data-guide="qwenBinary"]').waitFor()
      await p.locator('[data-tour-trigger="qwen"]').click()
      await tour.waitFor()
      await p.keyboard.press('Escape')
      await tour.waitFor({ state: 'detached' })
      assert.equal(await p.locator('#generate').count(), 0)
      await p.click('#training')
      await p.getByText('RVC v2 · 40 kHz', {exact:true}).waitFor()
      await p.click('#trainingEnvironment')
      await p.getByText('RVC v2 · 40 kHz · RMVPE', {exact:true}).waitFor()
      assert.equal(await p.getByRole('combobox',{name:'训练版本'}).count(),0)
      await p.click('#books')
      await p.locator('#main.books').waitFor()
    } else {
      await p.click('#cover')
      await p.locator('.flowChoose').waitFor()
      assert.equal(await p.getByRole('button', { name: '训练新音色' }).count(), 0)
      await button('翻唱环境')
      await p.getByRole('button', { name: '选择Seed-VC 项目目录' }).waitFor()
    }
    await pick(id)
    await p.getByRole('button', { name: '停用 ' + title, exact: true }).waitFor()
    assert.equal(await tour.count(), 0)
  }
  await pick('seed')
  await p.click('#home')
  console.log('PASS workflow routes, first-run guides, replay and detachable engines')
}
