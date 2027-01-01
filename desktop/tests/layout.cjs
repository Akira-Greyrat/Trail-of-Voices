const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')

// Use isolated data and the same local server as the workflow tests.
module.exports = async ({ p, button, data }) => {
  const results = []
  const pages = await p.locator('#rail button').evaluateAll((nodes) => nodes.map((n) => n.id))
  for (const [width, height] of [
    [1280, 840],
    [940, 680],
    [1140, 760],
    [1536, 864],
  ]) {
    await p.setViewportSize({ width, height })
    if (width === 940) {
      await p.locator('#rail #sys').click()
      await button('深色')
      await p.waitForSelector('html.night', { state: 'attached' })
      if (await p.locator('body.compact').count()) await p.locator('#hamburger').click()
    }
    if (width === 1140) {
      await p.locator('#rail #sys').click()
      await p.getByRole('combobox', { name: '文字大小' }).click()
      await p.getByRole('option', { name: '更大', exact: true }).click()
      await p.waitForFunction(
        () => document.documentElement.style.getPropertyValue('--text-factor') === '1.2',
      )
    }
    if (width === 1536) {
      await p.locator('#rail #sys').click()
      await button('浅色')
      await p.waitForSelector('html.night', { state: 'detached' })
    }
    for (const id of pages) {
      await p.locator('#rail #' + id).click()
      await p.waitForSelector('#main.' + (id === 'sys' ? 'settings' : id))
      if (id === 'cover') await p.locator('.flowChoose').waitFor()
      await p.waitForTimeout(320)
      assert.equal(await p.locator('#rail [aria-current=page]').getAttribute('id'), id)
      if (id === 'generate') {
        const filter = await p.locator('.historyHead .choice button').first().boundingBox()
        const search = await p.locator('.historyHead .takeSearch').boundingBox()
        assert(
          filter &&
            search &&
            (filter.x + filter.width <= search.x || filter.y + filter.height <= search.y),
          'History fields overlap',
        )
      }
      if (id === 'cover') {
        for (const train of [true, false]) {
          await button(train ? '训练新音色' : '无需训练')
          await p.mouse.move(1, 1)
          const steps = p.locator('.flowSteps')
          assert.equal(await steps.locator('button').count(), train ? 6 : 5)
          assert(
            await steps.evaluate((el) => {
              if (el.scrollWidth > el.clientWidth) return false
              return Array.from(el.children)
                .slice(1)
                .every((step) => {
                  const prev = step.previousElementSibling
                  const badge = step.querySelector('span').getBoundingClientRect()
                  if (getComputedStyle(step).flexDirection === 'column') {
                    return badge.left - prev.querySelector('span').getBoundingClientRect().left <= 84
                  }
                  const text = document.createRange()
                  text.selectNodeContents(prev.lastChild)
                  const gap = badge.left - text.getBoundingClientRect().right
                  return gap > 0 && gap <= 46
                })
            }),
            'Stepper must fit compactly',
          )
          const next = await p.locator('.flowNext button').boundingBox()
          const main = await p.locator('#main').boundingBox()
          assert(next.y + next.height <= main.y + main.height, 'Next step below fold')
          if (train) await p.screenshot({ path: path.join(data, 'train-' + width + '.png') })
        }
      }
      const check = await p.evaluate(() => {
        const roots = [
          ...document.querySelectorAll('#main,#tree:not([inert]),#rail,#titlebar,#statusbar'),
        ]
        const visible = (node) => node.getClientRects().length && !node.closest('[inert],[hidden]')
        const identify = (el) =>
          (el.id || el.className || el.tagName) +
          ' ' +
          (el.innerText || el.getAttribute('aria-label') || '').slice(0, 24).replaceAll('\n', ' ')
        const overflow = [],
          blank = [],
          cropped = []
        for (const root of roots) {
          if (!visible(root)) continue
          if (root.scrollWidth > root.clientWidth + 2)
            overflow.push([root.id, root.scrollWidth - root.clientWidth])
          for (const el of root.querySelectorAll('button,input:not([type=hidden]),select,textarea')) {
            if (!visible(el)) continue
            if (!(
              el.innerText?.trim() ||
              el.getAttribute('aria-label') ||
              el.getAttribute('title') ||
              el.getAttribute('aria-labelledby') ||
              el.labels?.length ||
              el.closest('label')
            ))
              blank.push(identify(el))
            if (
              el.tagName === 'BUTTON' &&
              el.clientWidth > 0 &&
              el.scrollWidth > el.clientWidth + 3 &&
              getComputedStyle(el).textOverflow !== 'ellipsis'
            )
              cropped.push(identify(el))
          }
        }
        return { overflow, blank, cropped }
      })
      results.push({ width, id, ...check })
      await p.screenshot({ path: path.join(data, id + '-' + width + '.png') })
    }
    await p.locator('#quickNav').click()
    const search = p.getByRole('combobox', { name: '搜索页面或功能' })
    await search.fill('翻唱')
    await p.keyboard.press('ArrowDown')
    await p.screenshot({ path: path.join(data, 'quick-' + width + '.png') })
    await p.keyboard.press('Escape')
    await search.waitFor({ state: 'hidden' })
    assert(await p.locator('#quickNav').evaluate((el) => el === document.activeElement))
    await p.keyboard.press('Control+k')
    await search.fill('翻唱')
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Enter')
    await p.getByRole('heading', { name: '翻唱记录', exact: true }).first().waitFor()
    await button('返回制作')
    await p.locator('.flowChoose').waitFor()
  }
  fs.writeFileSync(path.join(data, 'layout.json'), JSON.stringify(results, null, 2))
  const issues = results.filter((r) => r.overflow.length || r.blank.length || r.cropped.length)
  console.log(JSON.stringify(issues))
  assert.equal(issues.length, 0, 'Review layout.json for overflow and unlabeled controls')
  console.log('PASS', results.length, 'page layouts')
}
