"""Run the packaged WebView against a silent project in an isolated extraction."""
import json
import subprocess
import shutil
import sys
import tempfile
import time
import numpy as np
import wave
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
WORK = (ROOT / 'work').resolve()
WORK.mkdir(exist_ok=True)
SCRIPT = """
<script>
(async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  async function find(selector) {
    for (let i=0;i<90;i++) {
      const node = document.querySelector(selector)
      if (node && !node.disabled) return node
      await wait(100)
    }
    throw Error('Missing '+selector)
  }
  let result = 'PASS native playback'
  try {
    (await find('#extract')).click()
    ;(await find('button.project')).click()
    const player = await find('.trackBox .player[data-engine="native"]')
    const seek = (box, value) => {
      const input = box.querySelector('.wave input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input, value)
      input.dispatchEvent(new Event('input',{bubbles:true}))
    }
    seek(player,0.75)
    await wait(100)
    ;(await find('.trackBox button[aria-label="播放"]')).click()
    await find('.trackBox button[aria-label="暂停"]')
    await wait(650)
    if (player.dataset.engine !== 'native') throw Error('WebView fallback')
    if (Number(player.querySelector('.wave input').value) <= 0.75) throw Error('No playback progress')
    ;(await find('.trackBox button[aria-label="暂停"]')).click()
    ;(await find('.trackBox button[aria-label="播放"]')).click()
    await find('.trackBox button[aria-label="暂停"]')
    seek(player,0.991)
    await find('.trackBox button[aria-label="播放"]')
    if (player.dataset.engine !== 'native') throw Error('WebView fallback on resume')
    ;(await find('.trackBox .actions button[aria-pressed="false"]')).click()
    await wait(200)
    ;(await find('.trackBox button[aria-label="播放"]')).click()
    await wait(450)
    const mix=await find('.trackBox .player[data-engine="native"]')
    if (Number(mix.querySelector('.wave input').value)<=0) throw Error('Mix stopped')
    ;(await find('#generate')).click()
    const tts = await find('#ttsOutput .player[data-engine="native"]')
    ;(await find('#ttsOutput .volumeToggle')).click()
    ;(await find('.volumeMenu button[aria-label="静音"]')).click()
    await find('.volumeMenu button[aria-label="恢复音量"]')
    if (document.querySelector('.volumeMenu input').value !== '0') throw Error('Mute failed')
    ;(await find('#ttsOutput .volumeToggle')).click()
    await wait(100)
    ;(await find('#takeList button[aria-label="快捷试听"]')).click()
    await find('#takeList button[aria-label="暂停试听"]')
    await wait(350)
    if (tts.dataset.engine !== 'native'|| Number(tts.querySelector('.wave input').value)<=0) throw Error('TTS playback failed')
    if (tts.querySelector('audio').src) throw Error('Unexpected browser stream')
    ;(await find('#takeList button[aria-label="暂停试听"]')).click()
    await find('#ttsOutput button[aria-label="播放"]')
    ;(await find('#ttsOutput button[aria-label="播放"]')).click()
    await find('#takeList button[aria-label="暂停试听"]')
    await find('#ttsOutput button[aria-label="播放"]')
    await find('#takeList button[aria-label="快捷试听"]')
    ;(await find('#library')).click()
    await find('.voiceCard button')
    ;[...document.querySelectorAll('.voiceCard button')].find(b=>b.textContent.includes('试听')).click()
    const sample = await find('.player[data-engine="native"]')
    await wait(500)
    if (sample.dataset.engine !== 'native'|| Number(sample.querySelector('.wave input').value)<=0) throw Error('Voice audio failed')
    ;(await find('#training')).click()
    ;(await find('.recordingRow')).click()
    const clip = await find('.trainingListen .player[data-engine="native"]')
    await wait(400)
    if (clip.dataset.engine !== 'native'|| Number(clip.querySelector('.wave input').value)<=0) throw Error('Training playback failed')
    if (!clip.querySelector('.wave input').getAttribute('aria-valuetext').endsWith(' / 0:01.60')) throw Error('Training clip range ignored')
    ;(await find('.audition button[aria-pressed="false"]')).click()
    await wait(600)
    const pair = await find('.audition .player[data-engine="native"]')
    if (Number(pair.querySelector('.wave input').value)<=0) throw Error('Checkpoint playback failed')
    ;(await find('#trainingEnvironment')).click()
    await find('.trainingBanner')
    if (!document.querySelector('.trainingBanner .primary').disabled) throw Error('Empty training environment')
    ;(await find('#books')).click()
    ;(await find('.sentence button[aria-label^="试听"]')).click()
    await find('.bookPlayer .player[data-engine="native"]')
    ;(await find('.bookPlayer .plain')).click()
    ;(await find('.bookActions .actions:last-child button')).click()
    const chapter=await find('.bookPlayer .player[data-engine="native"]')
    await wait(500)
    if (Number(chapter.querySelector('.wave input').value)<=0) throw Error('Chapter playback failed')
    ;(await find('#generate')).click()
  } catch (e) { result = String(e).slice(0, 78) }
  await fetch('/api/preferences', {method:'POST',headers:{authorization:location.hash.slice(1),'Content-Type':'application/json'},body:JSON.stringify({key:'style', value:result})})
  ;(await find('#quit')).click()
})()
</script>
"""


def smoke(folder):
    with ZipFile(sys.argv[1]) as archive:
        archive.extractall(folder)
    base = folder / '声の軌跡'
    data = base / 'data-preview'
    project = data / 'projects' / '20260101_000000_000001'
    project.mkdir(parents=True)
    for category, rate in [('generations', 48000), ('voices', 44100)]:
        folder = data / category / project.name
        folder.mkdir(parents=True)
        with wave.open(str(folder / 'sample.wav'), 'wb') as wav:
            wav.setparams((1, 2, rate, 0, 'NONE', 'NONE'))
            wav.writeframes(bytes(rate * 4))
        if category == 'generations' and len(sys.argv)>2:
            shutil.copyfile(sys.argv[2], folder / 'sample.wav')
        item = dict(id=project.name, voiceName='demo', name='demo', kind='audio', base='v5',
                    voice='', model='v5', note='', text='demo', seed=4, steps=20, duration=2)
        (folder / 'info.json').write_text(json.dumps(item), 'utf8')
    book = data / 'books' / project.name
    take = book / 'audio' / project.name
    take.mkdir(parents=True)
    shutil.copyfile(data / 'voices' / project.name / 'sample.wav', take / 'sample.wav')
    row = dict(id='d'*32, role='demo', text='demo', gap=.1, style='', seed=1, pin=project.name)
    chapter = dict(id='e'*32, title='demo', lines=[row], lead=0)
    (take/'info.json').write_text(json.dumps(dict(item, role='demo', lineId=row['id'], chapterId=chapter['id'])))
    role = dict(voice='base', steps=40, scale=1, style='')
    (book/'book.json').write_text(json.dumps(dict(id=project.name, revision=1, chapters=[chapter], title='test', roles={'demo':role})))
    training = data / 'training' / project.name
    (training / 'clips').mkdir(parents=True)
    key = 'a' * 64
    shutil.copyfile(data / 'voices' / project.name / 'sample.wav', training / 'clips' / (key+'.wav'))
    record = dict(id=project.name, name='Test', role='Test', updated=123, clips=[
        dict(id=key, kind='local', label='test.wav', text='test', seconds=2, trimStart=.3, trimEnd=1.6)])
    (training / 'project.json').write_text(json.dumps(record), 'utf8')
    run = training/'runs'/('b'*32)
    final = run/'checkpoints'/'checkpoint_final'
    final.mkdir(parents=True)
    files = {'adapter_model.safetensors':1, 'trainer_state.pt':1, 'adapter_config.json':1}
    for name in files:
        (final/name).write_bytes(b'0')
    (final/'complete.json').write_text(json.dumps(dict(step=1, files=files)))
    result = dict(state='done',id=run.name,passed=True,name='test',timestamp=123,
                  step=1,loss=.3,count=2,duration=3,params=dict(rank=16))
    for name in ('status.json','result.json'):
        (run/name).write_text(json.dumps(result))
    for side in ('a','b'):
        dest = run/'auditions'/project.name/side
        dest.mkdir(parents=True)
        shutil.copyfile(training/'clips'/(key+'.wav'), dest/'sample.wav')
    (run/'pair.json').write_text(json.dumps(dict(a='base',b='checkpoint_final',seed=42,
                                                attempt=project.name,text='test')))
    with wave.open(str(project / 'mix.wav'), 'wb') as wav:
        wav.setparams((2, 2, 44100, 0, 'NONE', 'NONE'))
        for _ in range(90):
            wav.writeframesraw(bytes(44100 * 4))
    with wave.open(str(project / 'vox.wav'), 'wb') as wav:
        wav.setparams((1, 2, 44100, 0, 'NONE', 'NONE'))
        for _ in range(90):
            wav.writeframesraw(bytes(44100 * 2))
    np.save(project / 'vox.npy', np.zeros(90*44100, dtype=np.float32))
    config = {'mode': 'track', 'name': 'Silent test', 'track': 0, 'source': str(project / 'vox.wav'),
              'separator': 'ht', 'start': 0, 'length': 0, 'device': 'auto'}
    for name, value in [('request', config), ('media', {'duration': 90.0}),
                        ('status', {'state': 'done', 'percent': 100, 'action': 'process'})]:
        (project / (name + '.json')).write_text(json.dumps(value), 'utf8')
    with (base / 'desktop/dist-062/index.html').open('a', encoding='utf8') as html:
        html.write(SCRIPT)
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = subprocess.SW_HIDE
    subprocess.run([str(next(base.glob('*.exe')))], cwd=base, startupinfo=startup, timeout=50, check=True)
    # WebView2 may release the application process before its Python child exits.
    time.sleep(2)
    log = (data / 'server.log').read_text('utf8').strip()
    result = json.loads((data / 'preferences.json').read_text('utf8'))['general']['style']
    print(result)
    assert not log, log[-1100:]
    assert result == 'PASS native playback'


with tempfile.TemporaryDirectory(dir=WORK, prefix='native-smoke-') as location:
    folder = Path(location).resolve()
    assert folder.parent == WORK and folder.name.startswith('native-smoke-')
    smoke(folder)
