const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

module.exports = async ({ p, button, shot, data, root }) => {
  const encode = (...args) =>
    execFileSync(path.join(root, 'runtime/ffmpeg/ffmpeg.exe'), ['-v', 'error', ...args], { windowsHide: true })
  const mp3 = path.join(data, 'tagged.mp3')
  const video = path.join(data, '多音轨.mkv')
  encode(
    '-f', 'lavfi', '-i', 'anoisesrc=c=pink:r=44100:a=0.04:d=25:seed=45',
    '-f', 'lavfi', '-i', 'testsrc2=s=256x256:r=1:d=1',
    '-map', '0:a', '-map', '1:v', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic',
    '-metadata', 'title=海岸线', '-metadata', 'artist=测试歌手', '-metadata', 'album=回声',
    '-metadata', 'date=2026', mp3,
  )
  encode(
    '-f', 'lavfi', '-i', 'anullsrc=d=16', '-i', mp3,
    '-map', '0:a', '-map', '1:a', '-map_metadata', '-1', '-c:a', 'flac',
    '-metadata:s:a:1', 'title=第二声轨', video,
  )
  let source = mp3
  const folder = path.join(data, 'song-outputs', '20260101_010210_000001')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'info.json'), JSON.stringify({
    taskId: 'stems', source: '分轨试听.wav', duration: 25, track: 0, model: '368'
  }))
  for (const [index, stem] of ['vocals', 'instrumental', 'lead', 'backing', 'dry', 'reverb'].entries()) {
    encode('-i', mp3, '-map', '0:a', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s24le',
      '-af', 'volume=' + (.08 * (index + 1)), path.join(folder, stem + '.wav'))
    const levels = Array.from({length: 600}, (_, i) => Math.sin(i * (index+1)/260)**2 * (.6 + .4*Math.cos(i)))
    fs.writeFileSync(path.join(folder, stem + '.json'), JSON.stringify(levels))
  }
  await p.route('**/api/choose', (route) => route.fulfill({ json: source }))
  await p.click('#extract')
  await button('歌曲分离')
  const pick = p.locator('.songPanel .source')
  await pick.click()
  await pick.getByText('海岸线', { exact: true }).waitFor()
  assert.match(await pick.innerText(), /测试歌手 · 《回声》 · 2026/)
  assert.match(await pick.innerText(), /MP3 · 1 声道 · 44100 Hz · \d+ kbps/)
  await p.waitForFunction(() => document.querySelector('.songArt')?.naturalWidth > 0)
  const audio = p.locator('.songPanel audio')
  const duration = async (expected) =>
    p.waitForFunction((t) => Math.abs(document.querySelector('.songPanel audio')?.duration - t) < .3, expected)
  await duration(25)
  assert(await audio.evaluate((el) => el.paused))
  assert.equal(await p.getByText('试听原曲').count(), 0)
  assert.equal(await p.getByRole('combobox', {name: '歌曲音轨'}).count(), 0)
  await shot('SongSource')
  const slider = p.getByRole('slider', { name: '播放位置' })
  const bounds = await slider.boundingBox()
  await slider.click({ position: { x: bounds.width * .9, y: bounds.height / 2 } })
  await button('播放')
  await p.waitForFunction(() => {
    const el = document.querySelector('.songPanel audio')
    return !el.paused && el.currentTime > 22
  })
  source = video
  await pick.click()
  await duration(16)
  assert(await audio.evaluate((el) => el.paused && el.currentTime === 0))
  assert.equal(await pick.locator('img').count(), 0)
  await pick.getByText('多音轨', { exact: true }).waitFor()
  await p.getByRole('combobox', {name: '歌曲音轨'}).click()
  await p.getByRole('option', {name: /第二声轨/}).click()
  await duration(25)
  await pick.getByText('第二声轨', { exact: true }).waitFor()
  await shot('SongTracks')
  console.log('PASS full song, metadata, embedded art, seeking, file and track changes')
  await p.locator('.songEntry').filter({hasText:'分轨试听.wav'}).click()
  await button('人声')
  assert.equal(await audio.count(), 0)
  await button('干声')
  await duration(25)
  await button('播放')
  await p.waitForFunction(() => document.querySelector('.songPanel audio').currentTime > .5)
  await button('混响')
  await p.waitForFunction(() => {
    const el = document.querySelector('.songPanel audio')
    return el.src.includes('/listen/dry,reverb/') && !el.paused && el.currentTime > .5
  })
  await duration(25)
  assert.deepEqual(await p.locator('.stemLane b').allTextContents(), ['干声', '混响'])
  await p.locator('.stemLane .bars').nth(1).waitFor()
  const wave = p.getByRole('slider', {name:'混响播放位置'})
  await wave.click({position:{x:(await wave.boundingBox()).width * .7,y:15}})
  await p.waitForFunction(() => document.querySelector('.songPanel audio').currentTime > 17)
  await shot('StemPair')
  const positions = await p.locator('.stemLane input').evaluateAll(nodes => nodes.map(n => n.value))
  assert.equal(positions[0], positions[1])
  await button('混响')
  await p.waitForFunction(() => {
    const el = document.querySelector('.songPanel audio')
    return el.src.includes('/dry/audio') && !el.paused && el.currentTime > 17
  })
  assert.equal(await wave.count(), 0)
  await button('暂停')
  await button('混响')
  await duration(25)
  assert(await audio.evaluate(el => el.paused && el.currentTime > 17))
  const exportDir = path.join(data, 'stem-export')
  fs.mkdirSync(exportDir)
  source = exportDir
  await button('导出所选分轨')
  await p.getByText(/已导出 2 条音轨到/).first().waitFor()
  assert.deepEqual(fs.readdirSync(exportDir).map(f => f.split('_').pop()).sort(), ['干声.wav', '混响.wav'])
  await button('播放')
  for (const name of ['人声', '伴奏', '主唱', '和声']) await button(name)
  await p.locator('.stemLane .bars').nth(5).waitFor()
  await p.waitForFunction(() => {
    const el = document.querySelector('.songPanel audio')
    return el.src.includes('/listen/vocals,instrumental,lead,backing,dry,reverb/') &&
      !el.paused && el.currentTime > 17
  })
  for (const name of ['人声', '伴奏', '主唱', '和声']) await button(name)
  await p.waitForFunction(() => {
    const el = document.querySelector('.songPanel audio')
    return el.src.includes('/listen/dry,reverb/') && !el.paused && el.currentTime > 17
  })
  await button('干声')
  await button('混响')
  assert.equal(await audio.count(), 0)
  console.log('PASS linked dry and reverb playback, seek, pause and deselect')
}
