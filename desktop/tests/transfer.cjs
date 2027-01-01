const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')

module.exports = async ({ p, button, shot, data }) => {
  const id = '20260304_010203_000004'
  const dir = path.join(data, 'song-outputs', id)
  fs.mkdirSync(dir, { recursive: true })
  const audio = path.join(dir, 'vocals.wav')
  execFileSync(
    path.resolve(__dirname, '../../runtime/ffmpeg/ffmpeg.exe'),
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'anoisesrc=c=pink:r=44100:a=0.03:seed=23',
      '-t',
      '2',
      '-ac',
      '2',
      audio,
    ],
    { windowsHide: true },
  )
  fs.copyFileSync(audio, path.join(dir, 'instrumental.wav'))
  const json = (file, obj) => fs.writeFileSync(path.join(data, file), JSON.stringify(obj))
  json('song-outputs/' + id + '/info.json', {
    taskId: id,
    source: '素材.wav',
    duration: 2,
    model: '368',
    track: 0,
  })
  json('cover-projects.json', {
    version: 1,
    last: id,
    items: { [id]: { name: '本地测试', revision: 'one', updated: id, take: '', drafts: {} } },
  })
  const trials = path.join(data, 'cover-runs/trials')
  fs.mkdirSync(trials, { recursive: true })
  const temp = path.join(trials, id + '.wav')
  fs.copyFileSync(audio, temp)
  json('cover-runs/' + id + '.json', { finished: true, trial: { source: '素材.wav' } })
  await p.route('**/api/choose', (r) =>
    r.fulfill({
      json: r.request().postDataJSON().kind === 'out' ? data : path.join(data, '本地测试_翻唱工程.zip'),
    }),
  )
  await p.reload()
  await p.click('#cover')
  const entry = p.locator('#tree .projectEntry').filter({ hasText: '本地测试' })
  await entry.locator('.songEntry').click({ button: 'right' })
  const packed = p.waitForResponse((r) => r.url().endsWith('/pack'))
  await button('打包工程')
  assert((await packed).ok())
  await button('翻唱工程管理')
  await shot('Transfer')
  await button('导入翻唱工程')
  await entry.nth(1).waitFor()
  const projects = JSON.parse(fs.readFileSync(path.join(data, 'cover-projects.json'), 'utf8'))
  assert(projects.last !== id && projects.items[id])
  assert(
    fs
      .readFileSync(path.join(data, 'song-outputs', projects.last, 'vocals.wav'))
      .equals(fs.readFileSync(audio)),
  )
  await button('翻唱工程管理')
  await button('清理试音缓存')
  const dialog = p.locator('dialog.decision')
  await dialog.waitFor()
  assert(fs.existsSync(temp))
  const cleaned = p.waitForResponse(
    (r) => r.url().endsWith('/cover/cache') && r.request().postDataJSON().clear,
  )
  await dialog.getByRole('button', { name: '清理缓存' }).click()
  assert((await cleaned).ok())
  assert(!fs.existsSync(temp) && fs.existsSync(audio))
  console.log('PASS project pack, import, fresh IDs, preview cache confirmation and cleanup')
}
