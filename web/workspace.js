'use strict'
const drawings={
 tone:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM8 9v1m8-1v1m-8 4q4 5 8 0',
 pause:'M7 5v14M17 5v14',
 speak:'M3 10v4m4-8v12m4-15v18m4-12v6m3-8 5 5-5 5Z',
 library:'M3 4h4v16H3zM10 4h3v16h-3zM16 5l3-1 4 15-3 1Z',
 mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v4m-3 0h6',
 scan:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
 copy:'M9 3h10q2 0 2 2v11M5 7h9q2 0 2 2v10q0 2-2 2H5q-2 0-2-2V9q0-2 2-2Z',
 panel:'M4 3.5h16q2 0 2 2v13q0 2-2 2H4q-2 0-2-2v-13q0-2 2-2ZM15.5 4v16',
 menu:'M3 5.5h18M3 12h11M3 18.5h18',min:'M4 12h16',max:'M4 4h16v16H4Z',close:'M5 5l14 14M19 5 5 19',
 home:'M3 10.5Q3 9 4 8.2L10.5 3q1.5-1.2 3 0L20 8.2q1 .8 1 2.3V19q0 2-2 2H5q-2 0-2-2ZM9 14v2m3-5v7m3-5v3',
 separate:'M2 10v4M5.6 6v12M9.2 9v6M12.5 12h1.2c3.2 0 1.8-6 5-6H22m-9.5 6h1.2c3.2 0 1.8 6 5 6H22',
 guide:'M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1ZM12 6v14M6 9h3m6 0h3',
 settings:'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0m5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
 project:'M2 6q0-2 2-2h5l2.5 3H20q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM8 13v2m4-5v7m4-5v3',
 plus:'M12 5v14M5 12h14',folder:'M3 10V6q0-2 2-2h5l2.5 3H19q2 0 2 2v1M2 10h20l-1.4 8q-.3 2-2 2H5.4q-1.7 0-2-2Z',
 check:'M5 12.5l4.5 4.3L19 7',warn:'M12 5v8m0 5v.3',refresh:'M21 9a9 9 0 0 0-15-3L3.5 9m0-5v5h5m-5 6a9 9 0 0 0 15 3l2.5-3m0 5v-5h-5',
 download:'M3 16v2q0 2 2 2h14q2 0 2-2v-2M12 3v12m-5-5 5 5 5-5',
 next:'M9 5l7 7-7 7',file:'M5 2h9l5 5v15H5zm8 0v6h6M9 13h6m-6 4h5',sound:'M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4'
}
function icon(k){return '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+drawings[k]+'"/></svg>'}
for(const el of document.querySelectorAll('[data-icon]'))el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon))
let moduleId='home',draft=null,system=null,transferTimer,workspaceRequest=0
const win=window.__TAURI__?.window.getCurrentWindow()
if(win){
 $('min').onclick=()=>win.minimize()
 $('max').onclick=()=>win.toggleMaximize()
 $('quit').onclick=async()=>{await renamePending;await flushVoice();if(clean()&&(!generating&&!projects.some(p=>p.status.state==='running')||confirm('关闭会停止当前任务并清空等待队列，确定退出？')))win.close()}
 $('drag').onmousedown=e=>{if(e.button===0){if(e.detail===2)win.toggleMaximize();else win.startDragging()}}
}else document.body.classList.add('browser')
function collapse(compact){
 document.body.classList.toggle('compact',compact)
 const title=compact?'展开侧栏':'收起侧栏'
 $('hamburger').title=title;$('hamburger').setAttribute('aria-label',title);$('hamburger').setAttribute('aria-expanded',!compact)
 setTimeout(draw,180)
}
$('hamburger').onclick=()=>{
 const value=!document.body.classList.contains('compact')
 collapse(value);api('setup',{action:'collapse',value})
}
const panels={home:false,extract:true,sys:false,generate:true,library:false}
function syncTree(){
 const visible=panels[moduleId],button=$('toggleTree')
 $('tree').inert=!visible
 $('tree').setAttribute('aria-hidden',String(!visible))
 $('surface').classList.toggle('split',visible)
 const takes=moduleId==='generate'
 $('tree').firstElementChild.hidden=takes
 $('takes').hidden=!takes
 button.hidden=moduleId==='library'
 button.setAttribute('aria-controls',takes?'takes':'tree')
 button.title=(visible?'收起':'展开')+(takes?'生成历史':'右侧项目栏')
 button.setAttribute('aria-label',button.title)
 button.setAttribute('aria-expanded',String(visible))
 requestAnimationFrame(draw)
}
$('surface').addEventListener('transitionend',e=>{if(e.propertyName==='grid-template-columns')draw()})
$('toggleTree').onclick=()=>{
 const value=panels[moduleId]=!panels[moduleId]
 syncTree()
 if(value&&moduleId!=='generate'&&!projects.length)sidebar()
 api('setup',{action:'panel',module:moduleId,value})
}
function modulePage(id){
 moduleId=id
 for(const b of $('rail').querySelectorAll('button'))b.classList.toggle('chosen',b.id===id)
 syncTree()
 if(!['generate','extract'].includes(id)&&panels[id])sidebar()
 main.className=id==='sys'?'settings':id
 if(system)statusBar()
}
$('home').onclick=()=>{if(clean()){if(moduleId==='extract')setupTab='extract';if(['generate','library'].includes(moduleId))setupTab='tts';dashboard('home')}}
$('sys').onclick=()=>{if(clean())dashboard('sys')}
$('extract').onclick=()=>{if(moduleId!=='extract')form()}
$('new').onclick=()=>{if(clean())form()}
$('filter').oninput=tree
async function sidebar(){
 const stamp=++workspaceRequest,list=await api('projects')
 if(stamp!==workspaceRequest)return
 projects=list;tree()
}
function updateProjectName(uid,name){
 const item=projects.find(j=>j.uid===uid)
 if(!item)return
 item.cfg.name=name
 const label=$('history').querySelector('.project[data-id="'+uid+'"] b')
 const matches=name.toLowerCase().includes($('filter').value.trim().toLowerCase())
 if(!!label!==matches)tree()
 else if(label)label.textContent=name
}
function tree(){
 const q=$('filter').value.trim().toLowerCase(),sel=current?.uid||draft
 const list=projects.filter(j=>j.cfg.name.toLowerCase().includes(q))
 $('num').textContent='共 '+projects.length+' 个项目'
 $('history').innerHTML=list.map(j=>{
 const active=sel===j.uid,k=j.status.state
 const files=[['source','原始媒体']]
 if(j.files.includes('mix.wav')&&j.media)files.push(['mix','原始混音.wav'])
 if(j.files.includes('vox.wav')&&j.media)files.push(['vox','分离人声.wav'])
 if(j.files.includes('music.wav')&&j.media)files.push(['music','背景音乐.wav'])
 if(j.files.includes('sfx.wav')&&j.media)files.push(['sfx','音效.wav'])
 if(j.files.includes('rows.json'))files.push(['rows','角色切片与校对'])
 if(j.export)files.push(['result','导出素材'])
 if(j.files.includes('worker.log'))files.push(['log','处理日志'])
 return '<section class="branch '+(active?'expanded':'')+'"><div class="branchhead"><button class="arrow" aria-label="展开项目">'+icon('next')+'</button><button class="project" data-id="'+j.uid+'" title="'+esc(j.cfg.source)+'">'+icon('project')+'<span><b>'+esc(j.cfg.name)+'</b><small>'+j.uid.slice(4,6)+'/'+j.uid.slice(6,8)+' '+j.uid.slice(9,11)+':'+j.uid.slice(11,13)+' · '+states[k]+'</small></span></button></div><div class="children">'+files.map(([key,name])=>'<button data-child="'+key+'">'+icon(['mix','vox','music','sfx'].includes(key)?'sound':key==='result'?'folder':'file')+name+'</button>').join('')+'<button data-child="folder">'+icon('folder')+'打开项目目录</button></div></section>'
 }).join('')||'<div class="empty">'+icon('project')+'<b>'+(q?'未找到项目':'暂无项目')+'</b><p>'+(q?'试试其他关键词':'选择音频或视频后，这里会建立对应的目录。')+'</p></div>'
 for(const branch of $('history').querySelectorAll('.branch')){
 const b=branch.querySelector('.project'),uid=b.dataset.id
 branch.querySelector('.arrow').onclick=()=>branch.classList.toggle('expanded')
 b.onclick=()=>{if(clean())openJob(uid)}
 for(const child of branch.querySelectorAll('[data-child]'))child.onclick=async()=>{
 const what=child.dataset.child
 if(['result','log','folder'].includes(what))return api('projects/'+uid+'/'+what,{})
 if(what==='source'){
 const src=projects.find(j=>j.uid===uid).cfg.source
 if(uid===draft)return $('pick').scrollIntoView()
 return dialog('原始媒体','<p>'+esc(src)+'</p><p>项目仅保留原始媒体的路径。</p>')
 }
 if(!clean())return
 if(current?.uid!==uid)await openJob(uid)
 if(what==='rows')$('list')?.scrollIntoView({block:'center'})
 else if($(what)){$(what).click();$('wave').scrollIntoView({block:'center'});if(player.paused)$('play').click()}
 }
 }
}
function dialog(title,content){
 $('info').innerHTML='<div class="sectionhead"><b>'+title+'</b><button id="dismiss" aria-label="关闭">'+icon('close')+'</button></div>'+content
 $('dismiss').onclick=()=>$('info').close()
 if(!$('info').open)$('info').showModal()
}
function intro(){
 dialog('开始使用声の軌跡','<ol class="steps"><li><b>选择计算环境</b><p>有兼容的 NVIDIA 显卡可选 CUDA，其他电脑选 CPU。可先选择资源目录，再决定下载哪些文件。</p></li><li><b>准备模型</b><p>选择一个分离模型即可。HTDemucs 用于通用人声，FT 使用人声微调权重，Bandit v2 分离影视对白、音乐和音效。多语种转写可选 Whisper small。已有资源可以从文件或目录导入。</p></li><li><b>分离提取</b><p>在左侧进入分离提取，选择原片与音轨。建议先试跑 30 秒，在右栏查看结果。</p></li></ol><div class="actions"><button class="primary" id="guideDone">知道了</button></div>')
 $('guideDone').onclick=()=>$('info').close()
}
const size=n=>n>1e9?(n/1e9).toFixed(2)+' GB':Math.ceil(n/1e6)+' MB'
const separators=['ht','ft','bandit']
const names={cpu:'PyTorch · CPU',cu128:'PyTorch · NVIDIA CUDA 12.8',ht:'HTDemucs',ft:'HTDemucs FT',bandit:'Bandit v2',asr:'Whisper small'}
const note={cpu:'无需独立显卡，适合通用电脑。',cu128:'适用于驱动兼容的 NVIDIA 显卡。',ht:'从混音中提取人声。',ft:'使用人声微调权重，输出单独的人声轨。',bandit:'多语言影视模型，分别输出对白、音乐和音效。',asr:'按句检测语言，也可指定原文语言。已有原文字幕可跳过。'}
function badge(state){return '<span class="badge '+state+'">'+(state==='off'?'':icon(state==='ok'?'check':'warn'))+'</span>'}
function row(label,desc,state='ok',side=''){
 return '<div class="checkrow">'+badge(state)+'<div class="description"><b>'+esc(label)+'</b><p>'+esc(desc)+'</p></div>'+side+'</div>'
}
const locationNames={...names,projects:'项目目录',resources:'资源目录',python:'Python',ffmpeg:'FFmpeg',ffprobe:'FFprobe',models:'语音检测与声纹模型',runtime:'基础环境','silero.onnx':'Silero VAD','eres2net.onnx':'ERes2Net','campplus.onnx':'CAM++'}
function folderButton(k){
 const path=system.locations[k]
 if(!path)return ''
 const title='打开 '+locationNames[k]+' 所在文件夹'
 return '<button class="reveal" data-location="'+k+'" title="'+esc(title+'\n'+path)+'" aria-label="'+esc(title)+'">'+icon('folder')+'</button>'
}
function asset(k){
 const ready=system.paths[k],selected=k===system.engine||k===system.general.separator,isEngine=['cpu','cu128'].includes(k)
 const choose=isEngine||separators.includes(k)?'<button class="selectEngine '+(selected?'using':'')+'" data-choice="'+k+'" aria-label="选择 '+names[k]+'" '+(selected?'disabled':'')+'>'+(selected?'已选择':'选择')+'</button>':''
 const btn=ready?'<span title="'+esc(ready)+'">已就绪</span>'+folderButton(k):'<span>约 '+size(system.sizes[k])+'</span><button data-download="'+k+'">下载</button>'
 return row(names[k],note[k],ready?'ok':'off','<div class="assetActions">'+choose+btn+'</div>')
}
function statusBar(){
 const ready=system.paths[system.engine]&&system.paths[system.general.separator]&&system.media
 $('home').classList.toggle('pending',!ready)
 $('state').textContent=ready?'就绪':'待配置'
 $('statusbar').classList.toggle('pending',!ready)
 $('statusText').textContent=(system.engine==='cu128'?'CUDA 12.8':'CPU')+'　·　'+(system.gpu||'未检测到 NVIDIA 显卡')
}
async function dashboard(id,first=false){
 reset();draft=null;main.oninput=null;modulePage(id)
 const stamp=page
 if(!system)main.innerHTML='<p>正在检查本机环境…</p>'
 await prefQueue
 const snapshot=await api('info')
 if(stamp!==page)return
 system=snapshot
 if(first){
   collapse(system.collapsed)
   Object.assign(panels,system.panels)
   syncTree()
   if(panels[id])sidebar()
 }
 renderDashboard()
}
function renderDashboard(){
 const v=system
 statusBar()
 applyAppearance(v.general)
 if(moduleId==='sys'){renderSettings(v);return}
 if(setupTab==='tts'){renderTtsSetup();return}
 const missing=[v.engine,v.general.separator,...(v.general.mode==='roles'&&v.general.asr?['asr']:[])].filter(k=>!v.paths[k]),total=missing.reduce((n,k)=>n+v.sizes[k],0)
 const ready=!!v.paths[v.engine]&&!!v.paths[v.general.separator]&&v.media
 const offline='<button id="import">'+icon('folder')+'从本地导入</button>'
 const buttons=offline+(ready?'<button id="go" class="primary">分离提取 '+icon('next')+'</button>':'')+(total?'<button id="all" class="primary">'+icon('download')+'下载约 '+size(total)+'</button>':'')
 const header='<header><h1>开始使用</h1><button id="guide" class="plain">'+icon('guide')+'使用引导</button></header>'
 const banner='<section class="banner box">'+badge(ready?'ok':'warn')+'<div class="description"><b>'+(ready?'人声分离已就绪':missing.length?'还差 '+missing.length+' 项':'请检查媒体组件')+'</b><p>'+(total?(ready?'可选的多语种转写模型':'所选环境和模型')+'还需下载约 '+size(total)+'，可用空间 '+size(v.free)+'。':'可以选择音频或视频，开始提取人声。')+'</p></div><div class="actions">'+buttons+'</div></section>'
 const choosePath='<div class="pathline"><div><b>资源目录</b><p>'+esc(v.folder)+'</p></div><div class="pathbuttons">'+folderButton('resources')+'<button id="path">'+icon('folder')+'选择目录</button></div></div>'
 const bundled=Object.values(v.bundled).every(Boolean)
 const check='<section class="box"><div class="sectionhead"><b>检查电脑</b><button id="recheck">'+icon('refresh')+'重新检测</button></div>'+
 row('显卡',v.gpu||'未检测到 NVIDIA 显卡，可使用 CPU。',v.gpu?'ok':'off')+
 row('磁盘空间','当前资源目录所在磁盘可用 '+size(v.free)+'。',v.free>total+3e9?'ok':'warn')+
 row('基础环境',v.media?'Python 3.10、FFmpeg 和 FFprobe 已就绪。':'请重新解压软件中的 runtime 文件夹。',v.media?'ok':'warn',folderButton('runtime'))+
 row('语音检测与声纹',bundled?'Silero VAD、ERes2Net 和 CAM++ 已就绪。':'请从完整软件包恢复 models 目录。',bundled?'ok':'warn',folderButton('models'))+choosePath+'</section>'
 const components='<section class="box"><div class="sectionhead"><b>计算环境与模型</b></div><p class="category">计算环境 · 选择一项</p>'+asset('cu128')+asset('cpu')+'<p class="category">人声分离 · 选择一个默认模型</p>'+separators.map(asset).join('')+'<p class="category">可选 · 多语种转写</p>'+asset('asr')+'<p class="footnote">仅在点击下载并确认后联网。导入或下载的权重和安装包会校验 SHA-256。</p></section>'
 const welcome=!ready?'<div class="firstSteps"><b>首次使用</b><span>1　选择计算环境</span>'+icon('next')+'<span>2　指定目录，下载或导入模型</span>'+icon('next')+'<span>3　进入分离提取</span></div>':''
 main.innerHTML=header+environmentTabs()+welcome+banner+'<div id="progressBox" hidden></div><div class="columns">'+check+components+'</div>'
 for(const b of main.querySelectorAll('[data-location]'))b.onclick=()=>api('locations/'+b.dataset.location,{})
 $('guide').onclick=intro
 if($('recheck'))$('recheck').onclick=()=>dashboard('home')
 if($('go'))$('go').onclick=()=>form()
 $('path').onclick=()=>pickFolder('folder')
 $('import').onclick=imports
 if($('all'))$('all').onclick=()=>download(missing)
 for(const b of main.querySelectorAll('[data-choice]'))b.onclick=()=>{
   const value=b.dataset.choice
   setup(separators.includes(value)?'separator':'engine',value)
 }
 for(const b of main.querySelectorAll('[data-download]'))b.onclick=()=>download([b.dataset.download])
 updateTransfer(v.transfer)
}
function imports(){
 dialog('从本地导入','<p>选择 .th、.ckpt、.pt 权重或已准备好的目录。模型会校验并复制到当前资源目录。</p><p>计算环境可选择包含两个配套 WHL 的目录，或已解压的 PyTorch 2.10 与 torchaudio 目录。只选择可信来源，程序将加载其中的组件进行验证。</p><p>当前使用 '+esc(names[system.engine])+'，需 Windows x64、Python 3.10。</p><div class="actions"><button id="weight">选择模型文件</button><button id="local">选择已有目录</button></div>')
 $('weight').onclick=()=>pickFolder('weights')
 $('local').onclick=()=>pickFolder('offline')
}
async function pickFolder(kind){
 $('info').close()
 const path=await api('choose',{kind})
 if(path)setup(kind,path)
}
function download(items){
 const total=items.reduce((n,k)=>n+system.sizes[k],0)
 dialog('确认下载','<p>以下组件共约 '+size(total)+'，下载后自动校验并配置。</p><ul>'+items.map(k=>'<li>'+names[k]+'　约 '+size(system.sizes[k])+'</li>').join('')+'</ul>'+(items.includes('bandit')?'<p>Bandit v2 多语言权重由 Watcharasupat、Wu 和 Orife 发布，许可为 CC BY-SA 4.0。优先从 Zenodo 下载，连接失败时使用 Hugging Face 同一文件。</p>':'')+'<p>资源目录</p><p>'+esc(system.folder)+'</p><div class="actions"><button id="chooseDest">'+icon('folder')+'更换目录</button><button id="confirm" class="primary">'+icon('download')+'确认下载</button></div>')
 $('chooseDest').onclick=()=>pickFolder('folder')
 $('confirm').onclick=()=>{$('info').close();setup('download',null,items)}
}
async function setup(action,value,items){
 const id=page
 await prefQueue
 const snapshot=await api('setup',{action,value,items})
 if(id!==page)return
 if(action==='cancel'){toast('正在取消');return}
 system=snapshot;renderDashboard()
}
let transferPoint=null,downloadScope=''
$('downloadState').onclick=()=>{
 if(!clean())return
 setupTab=downloadScope==='tts'?'tts':'extract'
 dashboard('home')
}
function updateTransfer(t){
 clearTimeout(transferTimer)
 const box=$('progressBox'),running=t.state==='running'
 $('downloadState').hidden=!running
 if(!running){
   transferPoint=null
   if(box&&t.state!=='idle'&&(t.scope==='tts')===(moduleId==='home'&&setupTab==='tts')){
     box.hidden=false;box.textContent=t.msg
   }
   return
 }
 downloadScope=t.scope
 const value=t.total?100*t.done/t.total:null
 $('downloadState').firstElementChild.textContent=t.total?'下载中':'正在配置'
 $('downloadState').title=t.msg
 VoiceUI.progress($('titleProgress'),value,t.msg)
 const now=Date.now()
 const speed=transferPoint&&transferPoint.msg===t.msg&&t.done>transferPoint.done?(t.done-transferPoint.done)*1000/Math.max(1,now-transferPoint.time):0
 transferPoint={time:now,msg:t.msg,done:t.done}
 if(box){
   box.hidden=false
   if(!$('transferBar')){
     box.innerHTML='<div class="line"><span id="transferMsg"></span><button id="cancelTransfer">暂停</button></div><voice-control id="transferBar"></voice-control><small id="transferSize"></small>'
     $('cancelTransfer').onclick=()=>setup('cancel')
   }
   $('transferMsg').textContent=t.msg
   VoiceUI.progress($('transferBar'),value,t.msg)
   $('transferSize').textContent=t.done?size(t.done)+(t.total?' / '+size(t.total):'')+(speed?' · '+size(speed)+'/s'+(t.total?' · 预计剩余 '+Math.ceil((t.total-t.done)/speed)+' 秒':''):''):''
 }
 transferTimer=setTimeout(async()=>{
   const x=await api('transfer')
   if(x.state!=='running'&&['home','sys'].includes(moduleId))dashboard(moduleId)
   else{updateTransfer(x);if(x.state!=='running')toast(x.msg)}
 },850)
}