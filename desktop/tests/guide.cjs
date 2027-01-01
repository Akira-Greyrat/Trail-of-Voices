const assert = require('node:assert/strict')
module.exports = async ({ p, button, shot }) => {
  p.setDefaultTimeout(5000)
  await p.click('#setup')
  const tour = p.locator('.tour')
  const trigger = p.getByRole('button', { name: /^(使用引导|再次引导)$/ })
  const run = async (name, ids) => {
    await trigger.click()
    for (const [i, id] of ids.entries()) {
      await p.locator('.tour[data-step="' + id + '"]').waitFor()
      if (name === 'CompactSpeech' && id === 'runtime')
        await p.setViewportSize({ width: 930, height: 650 })
      await p.waitForTimeout(280)
      const check = await tour.evaluate((el) => {
        const rect = (node) => node.getBoundingClientRect()
        const frame = rect(el.querySelector('.tourFrame')),
          tip = rect(el.querySelector('.tourTip'))
        const main = rect(document.querySelector('main'))
        const nodes = document.querySelectorAll('[data-guide="' + el.dataset.step + '"]')
        return {
          onScreen:
            frame.top >= main.top &&
            frame.bottom <= main.bottom &&
            tip.top >= 0 &&
            tip.bottom <= innerHeight &&
            tip.left >= 0 &&
            tip.right <= innerWidth,
          aligned: [...nodes].every((node) => {
            const r = rect(node)
            return (
              frame.top <= r.top &&
              frame.bottom >= r.bottom &&
              frame.left <= r.left &&
              frame.right >= r.right
            )
          }),
          separate:
            tip.right <= frame.left ||
            tip.left >= frame.right ||
            tip.top >= frame.bottom ||
            tip.bottom <= frame.top,
          frame: frame.toJSON(),
          tip: tip.toJSON(),
        }
      })
      if (i === 0 || id === 'separator' || id === 'required' || id === 'training')
        await shot(name + '-' + id)
      assert(check.onScreen && check.aligned && check.separate, id + JSON.stringify(check))
      if (id === 'hardware') {
        await button('重新检测').click()
        await tour.waitFor()
      }
      if (id === 'source') {
        await p.getByRole('combobox', { name: '下载源' }).click()
        await p.getByRole('listbox').waitFor()
        await p.keyboard.press('Escape')
        await tour.waitFor()
      }
      await button(i === ids.length - 1 ? '完成' : '下一步').click()
    }
    await tour.waitFor({ state: 'detached' })
  }
  await trigger.click()
  await p.keyboard.press('ArrowRight')
  await p.locator('.tour[data-step=resources]').waitFor()
  await button('上一步').click()
  await p.keyboard.press('Escape')
  await tour.waitFor({ state: 'detached' })
  assert(await trigger.evaluate((el) => el === document.activeElement))
  const extraction = ['hardware', 'resources', 'engine', 'separator', 'asr', 'start']
  const speech = ['runtime', 'resources', 'source', 'required', 'models', 'verify', 'training', 'start']
  const settings = [
    'appearance',
    'processing',
    'projects',
    'resources',
    'transcribe',
    'policy',
    'backup',
    'mcp',
    'logs',
    'storage',
  ]
  await run('Extraction', extraction)
  await button('生成与训练').click()
  await run('Speech', speech)
  await p.click('#sys')
  await run('Settings', settings)
  await p.click('#setup')
  await button('生成与训练').click()
  await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await run('CompactSpeech', speech)
  await p.click('#sys')
  await run('CompactSettings', settings)
  await p.click('#setup')
  await p.locator('.setupTabs button').first().click()
  await run('CompactExtraction', extraction)
  await trigger.click()
  await button('跳过').click()
  await tour.waitFor({ state: 'detached' })
  console.log('PASS guided tours, positioning, keyboard, interactive controls')
}
