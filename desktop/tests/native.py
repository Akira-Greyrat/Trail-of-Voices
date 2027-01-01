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
    ;(await find('#cover')).click()
    ;(await find('[aria-label="翻唱工程管理"]')).click()
    const menu = await find('.appMenu')
    if (!menu.textContent.includes('导入翻唱工程') || !menu.textContent.includes('清理试音缓存'))
      throw Error('Missing cover transfer menu')
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
    const cache = await fetch('/api/cover/cache', {
      method:'POST',headers:{authorization:location.hash.slice(1),'Content-Type':'application/json'},
      body:'{}'
    })
    if (!cache.ok || (await cache.json()).count!==0) throw Error('Packaged cover cache failed')
    ;(await find('#setup')).click()
    await find('.setupTabs')
    const centerY = el => {
      const rect = el.getBoundingClientRect()
      return rect.top + rect.height / 2
    }
    const queueY = centerY(await find('#queueChip'))
    for (const id of ['min','max','quit']) {
      if (Math.abs(centerY(await find('#'+id)) - queueY) > 0.5)
        throw Error('Misaligned title bar button: '+id)
    }
    const appWindow = window.__TAURI__.webviewWindow.getCurrentWebviewWindow()
    await appWindow.setZoom(1.1)
    await appWindow.setZoom(1)
    for (const icon of ['azure', 'endfield', 'default']) {
      await window.__TAURI__.core.invoke('tray_mode',{enabled:true, icon})
    }
    await window.__TAURI__.core.invoke('tray_mode',{enabled:false})
    ;(await find('.setupTabs button:nth-child(3)')).click()
    await find('.dictionaryHome .banner button')
    const response = await fetch('/api/dictionary/import', {
      method:'POST',headers:{authorization:location.hash.slice(1),'Content-Type':'application/json'},
      body:JSON.stringify({path:window.testDictionary})
    })
    if (!response.ok) throw Error('Dictionary API failed')
    ;(await find('.setupTabs button:first-child')).click()
    ;(await find('.setupTabs button:nth-child(3)')).click()
    await find('.dictionarySearch input')
    ;(await find('#extract')).click()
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
    ;(await find('.voicePick')).click()
    ;(await find('.voiceDetail .player button[aria-label="播放"]')).click()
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
    ;(await find('#trainingAnalysis')).click()
    await find('.taOverview')
    ;(await find('.taPlot button:enabled')).click()
    await find('.taReturn')
    await find('.trainingListen .player[data-engine="native"]')
    ;(await find('#trainingEnvironment')).click()
    await find('.trainingBanner')
    if (!document.querySelector('.trainingBanner .primary').disabled) throw Error('Empty training environment')
    ;(await find('#books')).click()
    const second = await find('.timePlay[aria-label="试听第 2 句"]')
    if (!document.querySelector('.timePlay').disabled) throw Error('First line should be unfinished')
    if (second.textContent.trim() !== '7.0 秒') throw Error('Missing duration')
    second.querySelector('span').click()
    const preview = await find('.bookPlayer .player[data-engine="native"]')
    await wait(600)
    if (Number(preview.querySelector('.wave input').value)<=0) throw Error('Second line did not start')
    if (!second.textContent.includes('00:00.')) throw Error('Line clock did not start')
    ;(await find('.timePlay[aria-label="暂停第 2 句"]')).click()
    await find('.bookPlayer button[aria-label="播放"]')
    ;(await find('.timePlay[aria-label="试听第 2 句"]')).click()
    await find('.bookPlayer button[aria-label="暂停"]')
    ;(await find('.bookPlayer .plain')).click()
    ;(await find('.bookTree nav button[title="complete"]')).click()
    await find('.timePlay[aria-label="试听第 1 句"]')
    ;(await find('.bookActions .actions:last-child button')).click()
    const chapter=await find('.bookPlayer .player[data-engine="native"]')
    await wait(500)
    if (Number(chapter.querySelector('.wave input').value)<=0) throw Error('Chapter playback failed')
    ;(await find('#reader')).click()
    ;(await find('.rShelf button')).click()
    ;(await find('.rChapters button:last-child')).click()
    await find('dialog.immersive[open] .player[data-engine="native"]')
    const firstLine = await find('.readingPaper article span')
    const range = document.createRange()
    range.selectNodeContents(firstLine)
    const sel = getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    firstLine.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:220,clientY:100}))
    const entry=await find('.readSelection .dictionaryResults')
    if (!entry.textContent.includes('示例')) throw Error('Dictionary lookup failed')
    // Feed a silent cached selection through the real authenticated audio endpoint.
    const originalFetch = window.fetch
    window.fetch = (url, init) => url === '/api/reader-speech/generate'
      ? Promise.resolve(Response.json({key:'a'.repeat(64),cached:true}))
      : originalFetch(url, init)
    const speak=await find('.readSelection + button')
    if (speak.textContent.trim()!=='生成配音') throw Error('Missing selection speech')
    speak.click()
    for (let i=0; i<50 && !speak.textContent.includes('再次播放'); i++) await wait(100)
    window.fetch = originalFetch
    if (!speak.textContent.includes('再次播放')) throw Error('Selection playback failed: '+speak.parentElement.textContent)
    sel.removeAllRanges()
    document.querySelector('.readSelection').closest('.appMenu').querySelector('button:last-child').click()
    await wait(600)
    if (Number(document.querySelector('.immersive .wave input').value)<=0) throw Error('Reader playback failed')
    ;(await find('.readingPaper')).click()
    const speed=await find('.readTransport [role="combobox"][aria-label="播放倍速"]')
    speed.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
    await find('.rxMenu [role="option"]')
    const faster=Array.from(document.querySelectorAll('.rxMenu [role="option"]'))
      .find(option=>option.textContent.trim()==='1.5×')
    if (!faster) throw Error('Missing 1.5× speed option')
    faster.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
    await find('.readTransport [aria-label="播放倍速"][title="1.5×"]')
    const at=Number(document.querySelector('.immersive .wave input').value)
    await wait(500)
    if (!document.querySelector('.immersive .player[data-engine="native"]') ||
        Number(document.querySelector('.immersive .wave input').value)<=at) throw Error('Native speed switch failed')
    if (!CSS.highlights.get('read-prefix')?.size) throw Error('No progress highlight')
    const sweep=await find('.readingSweep')
    const frames=new Set()
    for (let i=0; i<12; i++) {
      await new Promise(resolve=>requestAnimationFrame(resolve))
      if (!sweep.hidden) frames.add(sweep.style.transform)
    }
    if (frames.size<3) throw Error('No smooth progress between native samples')
    const direction=await find('.readingSettings [aria-label="阅读方向"] button:last-child')
    direction.click()
    const vertical=await find('.readingFlow[data-vertical="true"]')
    if (getComputedStyle(vertical).writingMode!=='vertical-rl') throw Error('Reader vertical layout failed')
    ;(await find('.readingSettings [aria-label="翻阅方式"] button:last-child')).click()
    await find('.readingFlow[data-paged="true"][data-vertical="true"]')
    await find('.immersive .player[data-engine="native"]')
    ;(await find('.readingSettings footer button')).click()
    ;(await find('.rContinue button')).click()
    await find('.readingFlow[data-paged="true"][data-vertical="true"]')
    await wait(600)
    if (Number(document.querySelector('.immersive .wave input').value)<=0) throw Error('Reader resume failed')
    await find('.readingFlow[data-highlight="false"]')
    ;(await find('.readingPaper')).click()
    ;(await find('.readingSettings footer button')).click()
    await wait(350)
    ;(await find('.rChapters button:first-child')).click()
    await find('.readAudio .player[data-engine="native"]')
    ;(await find('.readingPaper')).click()
    ;(await find('.readAudio [aria-label="播放"]:enabled')).click()
    await wait(600)
    if (Number(document.querySelector('.immersive .wave input').value)<=0) throw Error('Partial playback failed')
    await find('.readingFlow[data-highlight="true"] .readingNow[data-line="1"]')
    ;(await find('.readAudio [aria-label="暂停"]')).click()
    await find('.readingFlow[data-highlight="false"]')
    ;(await find('.readingSettings footer button')).click()
    await wait(350)
    ;(await find('.readingHub header button')).click()
    const drop = new DataTransfer()
    drop.items.add(new File(['第一章\\n新しい本です。'], '新しい本.txt',{type:'text/plain'}))
    ;(await find('.readingHub')).dispatchEvent(new DragEvent('drop',{dataTransfer:drop,bubbles:true,cancelable:true}))
    await find('.voiceForm textarea')
    ;(await find('.voiceForm button.primary')).click()
    ;(await find('.shelfItem b[title="新しい本"]')).click()
    ;(await find('.rChapters button')).click()
    const novel = await find('.readingFlow[data-vertical="true"] article')
    if (!novel.textContent.includes('新しい本です。')) throw Error('Reader import failed')
    ;(await find('.readingPaper')).click()
    ;(await find('.readingSettings footer button')).click()
    await wait(350)
    ;(await find('#generate')).click()
  } catch (e) { result = String(e).slice(0, 78) }
  await fetch('/api/preferences', {method:'POST',headers:{authorization:location.hash.slice(1),'Content-Type':'application/json'},body:JSON.stringify({key:'style', value:result})})
  if (result === 'PASS native playback') {
    await window.__TAURI__.core.invoke('tray_mode', {enabled:true})
    window.dispatchEvent(new Event('studio-exit'))
  } else {
    ;(await find('#quit')).click()
  }
})()
</script>
"""


def smoke(folder):
    with ZipFile(sys.argv[1]) as archive:
        archive.extractall(folder)
    base = folder / '声の軌跡'
    data = base.parent / '迁移后的测试数据'
    (base / 'data-preview-location.json').write_text(json.dumps({'path':str(data)}), encoding='utf8')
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
    (data/'reader-speech').mkdir()
    shutil.copyfile(data/'voices'/project.name/'sample.wav', data/'reader-speech'/('a'*64+'.wav'))
    book = data / 'books' / project.name
    take = book / 'audio' / project.name
    take.mkdir(parents=True)
    with wave.open(str(take / 'sample.wav'), 'wb') as wav:
        wav.setparams((1, 2, 48000, 0, 'NONE', 'NONE'))
        wav.writeframes(bytes(7 * 48000 * 2))
    item['duration'] = 7
    row = dict(id='d'*32, role='demo', text='demo', gap=.1, style='', seed=1, pin=project.name)
    missing = dict(row, id='1'*32, text='unfinished', pin='')
    chapter = dict(id='e'*32, title='demo', lines=[missing, row], lead=0)
    another = book / 'audio' / '20260101_000000_000002'
    another.mkdir()
    shutil.copyfile(take / 'sample.wav', another / 'sample.wav')
    complete = dict(id='f'*32, title='complete', lines=[dict(row, id='2'*32, pin=another.name)], lead=0)
    (another/'info.json').write_text(json.dumps(dict(item, id=another.name, role='demo', lineId='2'*32, chapterId=complete['id'])))
    (take/'info.json').write_text(json.dumps(dict(item, role='demo', lineId=row['id'], chapterId=chapter['id'])))
    role = dict(voice='base', steps=40, scale=1, style='')
    (book/'book.json').write_text(json.dumps(dict(id=project.name, revision=1, chapters=[chapter, complete], title='test', roles={'demo':role})))
    training = data / 'training' / project.name
    (training / 'clips').mkdir(parents=True)
    key = 'a' * 64
    with wave.open(str(training / 'clips' / (key+'.wav')), 'wb') as wav:
        wav.setparams((1, 2, 44100, 0, 'NONE', 'NONE'))
        # Keep the smoke test inaudible but distinct from a fully silent (broken) clip.
        wav.writeframes(b'\x01\x00\xff\xff' * 44100)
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
    with (base / 'desktop/dist-071/index.html').open('a', encoding='utf8') as html:
        dictionary = data / '词典测试.zip'
        with ZipFile(dictionary, 'w') as archive:
            archive.writestr('index.json', json.dumps(dict(format=3, title='sample')))
            archive.writestr('term_bank_1.json', json.dumps([['demo', 'デモ', '', '', 1, ['示例'], 1, '']]))
        html.write('<script>window.testDictionary=' + json.dumps(str(dictionary)) + '</script>')
        html.write(SCRIPT)
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = subprocess.SW_HIDE
    subprocess.run([str(next(base.glob('*.exe')))], cwd=base, startupinfo=startup, timeout=50, check=True)
    # WebView2 may release the application process before its Python child exits.
    time.sleep(2)
    log = (data / 'server.log').read_text('utf8').strip()
    if log:
        print(log[-1200:])
    result = json.loads((data / 'preferences.json').read_text('utf8')).get('general', {}).get('style')
    if not result:
        print('Missing native test result', [p.name for p in data.iterdir()])
    print(result)
    assert not log, log[-1100:]
    assert result == 'PASS native playback'


with tempfile.TemporaryDirectory(dir=WORK, prefix='native-smoke-') as location:
    folder = Path(location).resolve()
    assert folder.parent == WORK and folder.name.startswith('native-smoke-')
    smoke(folder)
