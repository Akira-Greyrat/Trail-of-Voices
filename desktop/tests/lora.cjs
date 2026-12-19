// Opt in with a folder containing two isolated generated Japanese test samples.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
module.exports = async ({ p, button, post, shot, root, data }) => {
  const prefs = JSON.parse(fs.readFileSync(path.join(root, 'data-preview/preferences.json'), 'utf8'))
  for (const [action, value] of [
    ['folder', prefs.ttsFolder],
    ['runtime', prefs.ttsRuntime],
  ]) {
    if (value) assert((await post('tts/setup', { action, value })).ok())
  }
  const source = process.env.VOICE_TEST_LORA
  const folder = path.join(data, 'demo')
  fs.mkdirSync(folder)
  for (const k of fs.readdirSync(source).slice(0, 2)) {
    const row = JSON.parse(fs.readFileSync(path.join(source, k, 'info.json'), 'utf8'))
    fs.writeFileSync(path.join(folder, k + '.txt'), row.text)
    fs.copyFileSync(path.join(source, k, 'sample.wav'), path.join(folder, k + '.wav'))
  }
  const created = await post('training/projects', {
    name: '试音 · 日常对白',
    role: '春',
    source: { kind: 'folder', folder },
  })
  assert(created.ok())
  const key = (await created.json()).project.id
  await p.reload()
  await p.click('#training')
  await button('训练设置').click()
  await p.getByLabel('训练步数').fill('3')
  await p.getByLabel('每隔几步保存').fill('2')
  await p.getByLabel('梯度累积').fill('2')
  await p.locator('.loraSettings .primary:enabled').waitFor()
  await shot('Settings')
  await p.setViewportSize({ width: 930, height: 650 })
  await p.waitForTimeout(350)
  assert(
    await p.evaluate(
      () => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1,
    ),
  )
  await p.setViewportSize({ width: 1280, height: 840 })
  await post('tasks/hold', {})
  await button('开始训练').click()
  await p.locator('dialog.decision .primary').click()
  await button('暂停训练').click()
  await button('继续训练').click()
  await post('tasks/continue', {})
  await p.waitForSelector('.loraTask')
  await p.waitForTimeout(2500)
  await shot('Running')
  await p.waitForSelector('.loraResult,.loraNotice', { timeout: 180000 })
  await shot('Result')
  console.log(await p.locator('.loraPanel').textContent())
  assert(JSON.parse(fs.readFileSync(path.join(data, 'training-check.json'), 'utf8')).passed)
  await p.locator('.lossPlot').waitFor({ timeout: 5000 })
  assert.equal(await p.locator('.lossPlot').getAttribute('aria-valuemax'), '3')
  await p.locator('.checkpointBox summary').click({ timeout: 5000 })
  await p.getByLabel('试听种子').fill('123')
  await p.getByLabel('试听台词').fill('おはようございます。')
  await button('生成对比').click()
  await p.waitForSelector('.audition, .checkpointBox [role=alert]', { timeout: 120000 })
  console.log(await p.locator('.checkpointBox').textContent())
  await p.locator('.audition .player').waitFor({ timeout: 5000 })
  await button('B · 最终权重').click()
  await p.waitForTimeout(550)
  await shot('Compare')
  const runs = path.join(data, 'training', key, 'runs')
  const work = path.join(runs, fs.readdirSync(runs)[0])
  const pair = JSON.parse(fs.readFileSync(path.join(work, 'pair.json'), 'utf8'))
  assert.equal(pair.a, 'checkpoint_0000002')
  assert.equal(pair.b, 'checkpoint_final')
  assert.equal(pair.seed, 123)
  const wav = (side) => fs.readFileSync(path.join(work, 'auditions', pair.attempt, side, 'sample.wav'))
  assert(wav('a').length > 44 && wav('b').length > 44 && !wav('a').equals(wav('b')))
  assert(
    !fs.existsSync(path.join(data, 'generations')) ||
      !fs.readdirSync(path.join(data, 'generations')).length,
  )
  await p.setViewportSize({ width: 930, height: 650 })
  await p.waitForTimeout(360)
  assert(
    await p.evaluate(
      () => document.querySelector('main').scrollWidth <= document.querySelector('main').clientWidth + 1,
    ),
  )
  await shot('Narrow')
  await p.setViewportSize({ width: 1280, height: 840 })
  await button('保存音色').click()
  await button('已入库').waitFor({ timeout: 5000 })
  await button('清理').click()
  await p.locator('dialog.decision .primary').click()
  await button('清理').waitFor({ state: 'detached', timeout: 6000 })
  assert(!fs.existsSync(path.join(work, 'checkpoints', pair.a)))
  assert(fs.existsSync(path.join(work, 'checkpoints', pair.b)))
  console.log('PASS loss, A/B audio and cleanup')
  await button('复用参数').click()
  assert.equal(await p.getByLabel('梯度累积').inputValue(), '2')
  await button('收起设置').click()
  await button('加入音色库').click({ timeout: 3000 })
  await button('用于生成').click()
  await p.fill('#sText', 'おはようございます。')
  await button('生成语音').click()
  await p.waitForSelector('#ttsOutput .player', { timeout: 110000 })
  const gen = path.join(data, 'generations')
  const info = JSON.parse(fs.readFileSync(path.join(gen, fs.readdirSync(gen)[0], 'info.json'), 'utf8'))
  assert.equal(info.voiceName, '春')
  assert.equal(info.voice, JSON.parse(fs.readFileSync(path.join(work, 'voice-id.json'), 'utf8')).id)
  const mid = JSON.parse(fs.readFileSync(path.join(work, pair.a + '.voice.json'), 'utf8'))
  assert.notEqual(mid.id, info.voice)
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(data, 'voices', mid.id, 'info.json'), 'utf8')).base,
    'v5-small',
  )
  assert(fs.existsSync(path.join(data, 'voices', mid.id, 'adapter', 'adapter_model.safetensors')))
  assert(info.duration > 0)
  await shot('Output')
  console.log('PASS LoRA training, publish, synthesis', key, info.duration)
}
