const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

// Optional real-engine test, isolated from normal history and preferences.
module.exports = async ({ p, button, shot, data }) => {
  const config = JSON.parse(fs.readFileSync(process.env.VOICE_TEST_QWEN, 'utf8'))
  await p.route('**/api/choose', (route) => {
    const kind = route.request().postDataJSON().kind
    if (kind === 'recording')
      return route.fulfill({
        json: path.join(
          data,
          'generations',
          fs.readdirSync(path.join(data, 'generations')).sort()[0],
          'sample.wav',
        ),
      })
    return route.fulfill({ json: kind === 'qwenModel' ? config.model : config.binary })
  })
  await p.click('#generate')
  await p.waitForSelector('#sText')
  const choose = async (field, name) => {
    await p.getByRole('combobox', { name: field, exact: true }).click()
    await p.getByRole('option', { name, exact: true }).click()
  }
  await choose('基础模型', 'Qwen3-TTS 0.6B Base · 待配置')
  await button('生成环境')
  const banner = p.locator('.banner[data-guide="qwenStart"]')
  const start = banner.getByRole('button', { name: '去生成' })
  await banner.getByText('请关联运行程序和模型').waitFor()
  assert(await start.isDisabled())
  const downloads = []
  await p.route('**/api/tts/setup', (route) => {
    const body = route.request().postDataJSON()
    if (body.action !== 'audioCppDownload') return route.continue()
    downloads.push([body.value, body.part])
    return route.fulfill({ json: {} })
  })
  await choose('运行包版本', 'CPU 通用版')
  await p.getByText(/CPU 合成不占用/).waitFor()
  await choose('运行包版本', 'Vulkan')
  await p.getByText(/冷启动预计需要/).waitFor()
  assert.equal(await p.getByRole('button', { name: /下载运行库/ }).count(), 0)
  await choose('运行包版本', 'NVIDIA CUDA 13.3')
  await shot('audio-cpp-downloads')
  await button('下载程序包 · 277 MB')
  await button('下载运行库 · 575 MB')
  await p.waitForFunction(() => !document.querySelector('.audioCppDownload button:disabled'))
  assert.deepEqual(downloads, [
    ['cuda13.3', 'bin'],
    ['cuda13.3', 'cudart'],
  ])
  await button('导入程序')
  await button('导入模型')
  await banner.getByText('多语种生成已就绪').waitFor()
  const status = await banner.boundingBox()
  const settings = await p.locator('[data-guide="qwenBinary"]').boundingBox()
  assert(status.y + status.height <= settings.y)
  await shot('qwen-config')
  await choose('多语种模型', 'IndexTTS 2.5 · 待导入')
  await p.getByText(/情绪分析会额外/).waitFor()
  assert(await start.isDisabled())
  await shot('index-config')
  await choose('多语种模型', 'Qwen3-TTS 0.6B Base · 已关联')
  await start.click()
  await p.waitForSelector('#sText')
  await shot('qwen')
  await button('填入示例')
  const text = await p.inputValue('#sText')
  assert(text.includes('早上好'))
  await p.click('#synthesize')
  await p
    .locator('#ttsOutput')
    .getByText(/Qwen3-TTS 0.6B Base · 中文/)
    .waitFor({ timeout: 90000 })
  await choose('合成语言', '英语')
  await p.fill('#sText', 'Hello, nice to meet you.\nWhat a sunny day!')
  await p.click('#batchSpeech')
  await p.click('#synthesize')
  await p
    .locator('#takes')
    .getByText(/Qwen3-TTS 0.6B Base · 英语/)
    .nth(1)
    .waitFor({ timeout: 90000 })
  await shot('qwen-result')
  const folder = path.join(data, 'generations')
  const results = fs
    .readdirSync(folder)
    .sort()
    .map((id) => {
      assert(fs.statSync(path.join(folder, id, 'sample.wav')).size > 44)
      return JSON.parse(fs.readFileSync(path.join(folder, id, 'info.json'), 'utf8'))
    })
  assert.deepEqual(
    results.map((t) => t.language),
    ['chinese', 'english', 'english'],
  )
  assert(results[2].reused)
  await p.locator('#takes').getByText(text, { exact: true }).click()
  await p.locator('#ttsOutput').getByText('复用参数').click()
  assert.equal(await p.inputValue('#sText'), text)
  assert.equal(await p.getByRole('combobox', { name: '合成语言' }).innerText(), '中文')
  await p.click('#unloadTts')
  await p.waitForSelector('#unloadTts', { state: 'detached' })
  await p.reload()
  await p.click('#generate')
  await p.getByRole('combobox', { name: '合成语言' }).waitFor()
  assert.equal(await p.getByRole('combobox', { name: '合成语言' }).innerText(), '中文')
  await p.click('#pickRef')
  await p.locator('#speechParameters .player button.playbackToggle:enabled').waitFor()
  await p.fill('#speechParameters textarea', text)
  await p.fill('#sText', '你好，今天过得怎么样？')
  await p.click('#synthesize')
  await p.locator('#ttsOutput').getByText('你好，今天过得怎么样？').waitFor({ timeout: 60000 })
  await shot('qwen-local')
  await p.getByRole('combobox', { name: '基础模型' }).click()
  await p
    .getByRole('option', { name: /Irodori/ })
    .first()
    .click()
  await p.getByLabel('日语台词').waitFor()
  await choose('基础模型', 'Qwen3-TTS 0.6B Base')
  assert.equal(await p.locator('#speechParameters textarea').inputValue(), text)
  await choose('基础模型', 'IndexTTS 2.5 · 待配置')
  await p.getByLabel(/情绪描述/).waitFor()
  await p.getByRole('combobox', { name: '合成语言' }).click()
  assert.equal(await p.getByRole('option').count(), 5)
  await p.keyboard.press('Escape')
  if (process.env.VOICE_TEST_COSY) {
    await choose('基础模型', 'CosyVoice3')
    await p.getByLabel(/表演提示/).fill('用轻快的语气说话。')
    assert(await p.getByLabel(/参考文本/).isDisabled())
    await p.fill('#sText', '你好，欢迎。')
    await shot('cosy')
    await p.click('#synthesize')
    await p
      .locator('#ttsOutput')
      .getByText(/CosyVoice3 · 自动识别/)
      .waitFor({ timeout: 120000 })
    await choose('基础模型', 'Qwen3-TTS 0.6B Base')
    assert.equal(await p.locator('#speechParameters textarea').inputValue(), text)
    await choose('基础模型', 'CosyVoice3')
    assert.equal(await p.getByLabel(/表演提示/).inputValue(), '用轻快的语气说话。')
    await p.reload()
    await p.click('#generate')
    await p.getByLabel(/表演提示/).waitFor()
    assert.equal(await p.getByLabel(/表演提示/).inputValue(), '用轻快的语气说话。')
  }
  console.log('PASS real Qwen3-TTS setup, Mandarin, English batch, reuse, unload and restore')
}
