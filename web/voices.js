'use strict'
let setupTab='extract',generating=false,ttsMirror=false,activeTake=''
const speechDraft={text:'',style:'',voice:'',model:'',voiceCaption:'',describe:false,references:[],...samplingDefaults('v5')}
const modelName=k=>'Irodori-TTS '+k.split('-')[0]+' Small'+(k.endsWith('-int8')?' · 低显存':'')
const tts=(path,data,blob)=>api('tts/'+path,data,blob)
const disabled=flag=>flag?' disabled':''
const option=(id,text,chosen)=>'<option value="'+esc(id)+'"'+(id===chosen?' selected':'')+'>'+esc(text)+'</option>'
const when=id=>id.slice(4,6)+'/'+id.slice(6,8)+' '+id.slice(9,11)+':'+id.slice(11,13)
const ttsButton=(id,glyph,label,classes='')=>'<button id="'+id+'" class="'+classes+'">'+icon(glyph)+label+'</button>'
function environmentTabs(){
 return '<div class="setupTabs" aria-label="环境配置">'+[['extract','separate','分离提取'],['tts','speak','生成与训练']].map(([k,i,t])=>
 '<button data-setup-tab="'+k+'" aria-pressed="'+(setupTab===k)+'">'+icon(i)+t+'</button>').join('')+'</div>'
}
main.addEventListener('click',e=>{
 const tab=e.target.closest('[data-setup-tab]')
 if(tab&&setupTab!==tab.dataset.setupTab){setupTab=tab.dataset.setupTab;dashboard('home')}
})
function openSetup(){setupTab='tts';dashboard('home')}
function ttsStatus(v){
 $('state').textContent=generating?'生成中':v.ready?'生成就绪':'生成待配置'
 $('statusbar').classList.toggle('pending',!v.ready)
 $('statusText').textContent=(v.ready?modelName(v.model):'请在首页配置生成与训练环境')+'　·　'+(system.gpu||'未检测到 NVIDIA 显卡').replace('可用显存','检测时可用显存')
}
function locationTts(k){
 return '<button class="reveal" data-tts-open="'+k+'" aria-label="打开所在文件夹" title="打开所在文件夹">'+icon('folder')+'</button>'
}
async function setTts(action,value){
 const stamp=page
 const v=await tts('setup',{action,value,mirror:ttsMirror})
 if(page===stamp&&action!=='open')renderTtsSetup(v)
}
async function renderTtsSetup(v){
 const stamp=page
 if(!v){
   main.innerHTML='<header><h1>开始使用</h1></header>'+environmentTabs()
   v=await tts('info')
 }
 if(stamp!==page)return
 const ver=v.version,fast=ver+'-int8',busy=v.transfer.state==='running'
 generating=v.task.state==='running'
 ttsStatus(v)
 const label={torch:'PyTorch '+(ver==='v5'?'2.11':'2.10')+' · CUDA 12.8',codec:'Semantic DACVAE · 日语',[ver]:modelName(ver),[fast]:modelName(fast)}
 const descriptions={torch:'生成与训练使用的独立计算环境。',codec:'在语音特征和波形之间转换，两个版本共用。',[ver]:'标准版，可用于生成和训练。',[fast]:'INT8 权重，适合显存有限的设备，仅用于生成。'}
 function component(k){
   const available=v.paths[k],base=k===ver||k===fast
   const choose=base&&available?'<button data-tts-model="'+k+'" class="selectEngine '+(v.model===k?'using':'')+'"'+disabled(busy||v.model===k)+'>'+(v.model===k?'已选择':'选择')+'</button>':''
   return row(label[k],descriptions[k],available?'ok':'off','<div class="assetActions">'+choose+
     (available?'<span title="'+esc(available)+'">已就绪</span>'+locationTts(k):
     '<span>'+size(v.sizes[k])+'</span>'+(k==='torch'?'<button id="ttsWheels"'+disabled(busy)+'>导入 WHL</button>':'')+'<button data-tts-get="'+k+'"'+disabled(busy)+'>下载</button>')+'</div>')
 }
 const suggestions=v.candidates.map((item,i)=>'<button data-root="'+i+'" title="'+esc(item.path)+'"'+disabled(busy||item.path===v.root)+'>'+icon('folder')+(item.path===v.root?'当前 ':'使用 ')+item.version+' 环境</button>').join('')
 const message=!v.python?'直接导入 V5 或 V4.1 运行包 ZIP，无需解压。':!v.paths.torch?'配置 PyTorch 后再检测。分离与生成可使用不同版本。':!v.paths.codec?'还需要日语音频编解码器。':!v.ready?'请选择标准版或低显存版基础模型。':v.training?'可直接生成语音。标准版基础模型也可用于训练。':'可以生成语音，训练还需要标准版模型。'
 main.innerHTML='<header><h1>开始使用</h1>'+ttsButton('ttsGuide','guide','使用引导','plain')+'</header>'+environmentTabs()+
 '<section class="box banner">'+badge(v.ready?'ok':'warn')+'<div class="description"><b>'+(v.ready?'语音生成已就绪':'配置语音生成环境')+'</b><p>'+message+'</p></div><div class="actions">'+(v.ready?ttsButton('toSpeech','speak','去生成','primary'):!v.python?ttsButton('pickRuntime','folder','导入运行包','primary'):ttsButton('showAssets','folder','查看缺少项','primary'))+'</div></section>'+
 '<div id="progressBox" hidden></div><div class="columns ttsSetup"><section class="box"><div class="sectionhead">运行环境'+ttsButton('recheckTts','refresh','重新检测')+'</div>'+
 row('显卡',system.gpu||'需要兼容 CUDA 的 NVIDIA 显卡。',system.gpu?'ok':'warn')+
 row('磁盘空间','资源盘可用 '+size(v.free))+
 row('语音引擎',v.python?ver.toUpperCase()+' · Python '+(ver==='v5'?'3.12':'3.10')+' · '+v.root:'尚未配置',v.python?'ok':'off',v.python?locationTts('root'):'')+
 '<div class="actions ttsRoots">'+suggestions+(v.python?ttsButton('importRuntime','folder','导入运行包','plain'):'')+'<button id="chooseRuntime"'+disabled(busy)+'>使用已有环境</button></div>'+

 '<div class="pathline"><div><b>生成资源目录</b><p>'+esc(v.folder)+'</p></div><div class="pathbuttons">'+locationTts('folder')+'<button id="ttsDest"'+disabled(busy)+'>选择目录</button></div></div>'+
 '<p class="footnote">优先读取此目录，再检测 Irodori 自带资源。下载内容单独存放，原安装目录保持不变。</p></section>'+
 '<section class="box"><div class="sectionhead">计算环境与模型<button id="verifyTts"'+disabled(!v.python||!v.paths.torch||busy)+'>验证运行环境</button></div>'+
 '<label class="ttsSource">下载源<select id="ttsMirror">'+option('official','官方源 · Hugging Face / PyTorch',ttsMirror?'':'official')+option('mirror','镜像 · HF Mirror / 阿里云',ttsMirror?'mirror':'')+'</select></label>'+
 '<p class="category">必需组件</p>'+component('torch')+component('codec')+'<p class="category">基础模型 · 至少选择一项</p>'+component(ver)+component(fast)+
 '<p class="footnote">仅在确认后下载，支持断点续传和 SHA-256 校验。手动输入台词和导入参考音频无需转写模型。</p></section></div>'
 VoiceUI.select($('ttsMirror'))
 $('ttsMirror').onchange=e=>ttsMirror=e.target.value==='mirror'
 $('ttsGuide').onclick=()=>dialog('生成与训练环境','<ol class="steps"><li>选择 V5 或 V4.1 运行包 ZIP，校验后自动安装。</li><li>下载的组件会自动放入生成资源目录。缺少的计算环境可从匹配的 torch 与 torchaudio 两个 WHL 文件所在目录导入。</li><li>选择一个基础模型。标准版支持 LoRA，低显存版可用参考音频。训练请使用预览版的训练页面。</li></ol>')
 $('recheckTts').onclick=openSetup
 $('verifyTts').onclick=async e=>{
   const b=e.currentTarget;b.disabled=true;b.textContent='正在验证…'
   try{toast('验证通过 · '+(await tts('verify',{})).report)}finally{b.disabled=false;b.textContent='验证运行环境'}
 }
 async function choose(action){
   const path=await api('choose',{kind:'folder'})
   if(path&&stamp===page)setTts(action,path)
 }
 $('chooseRuntime').onclick=()=>choose('runtime')
 if($('showAssets'))$('showAssets').onclick=()=>document.querySelector('.ttsSetup .category')?.scrollIntoView()
 const pack=$('pickRuntime')||$('importRuntime')
 if(pack){pack.disabled=busy;pack.onclick=async()=>{const path=await api('choose',{kind:'speechPack'});if(path&&stamp===page)setTts('importRuntime',path)}}
 if($('toSpeech'))$('toSpeech').onclick=()=>speechPage()
 if($('ttsWheels'))$('ttsWheels').onclick=()=>choose('wheels')
 $('ttsDest').onclick=()=>choose('folder')
 for(const b of main.querySelectorAll('[data-root]'))b.onclick=()=>setTts('runtime',v.candidates[b.dataset.root].path)
 for(const b of main.querySelectorAll('[data-tts-open]'))b.onclick=()=>setTts('open',b.dataset.ttsOpen)
 for(const b of main.querySelectorAll('[data-tts-model]'))b.onclick=()=>{speechDraft.model='';setTts('model',b.dataset.ttsModel)}
 for(const b of main.querySelectorAll('[data-tts-get]'))b.onclick=()=>{
   const k=b.dataset.ttsGet
   dialog('确认下载','<p>'+esc(label[k])+' · '+size(v.sizes[k])+'</p><p>保存到 '+esc(v.folder)+'</p><div class="actions"><button id="confirmTts" class="primary">确认下载</button></div>')
   $('confirmTts').onclick=()=>{$('info').close();setTts('download',k)}
 }
 updateTransfer(v.transfer)
}
function playTts(category,id,autoplay=false){
 samplePreview?.clear()
 const node=$('form').content.querySelector('#samplePlayer').cloneNode(true)
 $('listenTts').replaceChildren(node)
 samplePreview=bindSamplePlayer(()=>tts('audio/'+category+'/'+id,undefined,true),autoplay)
}
function enterSpeech(id){
 reset();main.oninput=null;draft=null;modulePage(id)
 main.innerHTML='<p>正在读取本地音色与模型…</p>'
 return page
}
function libraryDialog(item=null){
 dialog(item?'编辑音色':'新建音色','<div class="voiceForm">'+(item?'':'<label>来源<select id="voiceKind"><option value="audio">参考音频或视频</option><option value="lora">LoRA 文件夹</option><option value="zip">LoRA ZIP 包</option></select></label><div class="line"><input id="voicePath" aria-label="本地文件路径" placeholder="选择文件或填写本地路径">'+ttsButton('voicePick','folder','浏览')+'</div><small id="voiceTip"></small>')+
 '<label>音色名称<input id="voiceName" maxlength="90" placeholder="留空使用原文件名"></label><label>备注<textarea rows="2" id="voiceNote" maxlength="300" placeholder="语言、语气或适用场景"></textarea></label></div><div class="actions"><button id="voiceSave" class="primary">'+(item?'保存修改':'导入音色')+'</button></div>')
 if(item){$('voiceName').value=item.name;$('voiceNote').value=item.note}
 else{
   function hint(){
     $('voicePath').value=''
     $('voiceTip').textContent=$('voiceKind').value==='audio'?'选择有权使用的清晰单人对白。取前 30 秒，保存为本地参考音频。':'选择包含 adapter_config.json 和 adapter_model.safetensors 的音色包。'
   }
   hint();VoiceUI.select($('voiceKind'));$('voiceKind').onchange=hint
   $('voicePick').onclick=async()=>{
     const kind={audio:'source',lora:'folder',zip:'adapter'}[$('voiceKind').value]
     const field=$('voicePath'),path=await api('choose',{kind})
     if(path)field.value=path
   }
 }
 $('voiceSave').onclick=async e=>{
   const b=e.currentTarget;b.disabled=true
   try{
     const data={name:$('voiceName').value,note:$('voiceNote').value}
     if(!item)Object.assign(data,{path:$('voicePath').value.trim(),kind:$('voiceKind').value==='audio'?'audio':'lora'})
     await tts(item?'voices/'+item.id+'/edit':'voices',data)
     if(b.isConnected&&$('info').open){$('info').close();libraryPage()}
   }catch(err){let hint=$('voiceError');if(!hint){hint=document.createElement('p');hint.id='voiceError';hint.className='warning';b.parentElement.before(hint)}hint.textContent=err.message}
   finally{b.disabled=false}
 }
}
function voiceType(v){return v.kind==='audio'?'参考音频':'LoRA'+(v.base?' · '+v.base:'')}
async function libraryPage(){
 const stamp=enterSpeech('library'),v=await tts('info')
 if(stamp!==page)return
 generating=v.task.state==='running';ttsStatus(v)
 main.innerHTML='<header><h1>音色库</h1>'+ttsButton('newVoice','plus','新建音色','primary')+'</header>'+
 '<div class="voiceTools"><div class="rxSearch">'+icon('scan')+'<input id="voiceSearch" type="search" aria-label="搜索音色" placeholder="搜索音色名称或备注"></div><select aria-label="音色类型" id="voiceFilter"><option value="">全部音色</option><option value="audio">参考音频</option><option value="lora">LoRA</option></select><small id="voiceCount"></small></div>'+
 '<div id="listenTts"></div><div id="voiceGrid"></div>'
 $('newVoice').onclick=()=>libraryDialog()
 function list(){
   const q=$('voiceSearch').value.trim().toLowerCase(),kind=$('voiceFilter').value
   const voices=v.voices.filter(x=>(!kind||x.kind===kind)&&(x.name+' '+x.note).toLowerCase().includes(q))
   $('voiceCount').textContent='共 '+voices.length+' 个音色'
   $('voiceGrid').innerHTML=voices.map((x,i)=>'<section class="box voiceCard"><div class="voiceTop"><span class="voiceIcon">'+icon(x.kind==='audio'?'mic':'library')+'</span><div><b>'+esc(x.name)+'</b><small>'+esc(voiceType(x))+(x.duration?' · '+x.duration+' 秒':'')+'</small></div><button class="plain" title="打开音色目录" aria-label="打开音色目录" data-open="'+i+'">'+icon('folder')+'</button></div>'+
    (x.note?'<p>'+esc(x.note)+'</p>':'')+'<div class="actions"><button data-edit="'+i+'">编辑</button><button data-remove="'+i+'">移出</button><button data-play="'+i+'"'+disabled(!x.duration)+'>试听</button><button data-use="'+i+'" class="primary">用于生成</button></div></section>').join('')||
    '<section class="box emptyVoices">'+icon('mic')+'<h2>'+(v.voices.length?'没有匹配的音色':'添加第一个音色')+'</h2><p>'+(v.voices.length?'试试其他名称或分类。':'导入参考音频或 LoRA，也可以在分离提取的片段中点击「存入音色库」。')+'</p></section>'
   const bind=(key,fn)=>{for(const b of $('voiceGrid').querySelectorAll('[data-'+key+']'))b.onclick=()=>fn(voices[b.dataset[key]])}
   bind('open',x=>tts('voices/'+x.id+'/open',{}))
   bind('edit',libraryDialog)
   bind('play',x=>playTts('voices',x.id,true))
   bind('use',async x=>{
     if(x.kind==='lora'){
       const version=x.base?x.base.replace(/-small$/,''):v.version
       if(version!==v.version){
         const alt=v.candidates.find(c=>c.version===version)
         if(!alt)return toast('该音色需要 '+x.base+'，请到首页选择对应环境')
         if(!confirm('该音色需要 '+x.base+'。切换到本机的 '+version+' 环境？\n'+alt.path))return
         await tts('setup',{action:'runtime',value:alt.path})
       }
     }
     if(stamp===page)speechPage(x.id)
   })
   bind('remove',async x=>{
     if(!confirm('将「'+x.name+'」移到本机归档目录？原始文件和生成历史会保留。'))return
     await tts('voices/'+x.id+'/archive',{})
     if(stamp===page)libraryPage()
   })
 }
 VoiceUI.select($('voiceFilter'));$('voiceSearch').oninput=$('voiceFilter').onchange=list;list()
}
function historyList(v){
 const query=$('takeSearch')?.value||''
 $('takes').innerHTML=`<div class="line treehead"><b>生成历史</b>
   <button class="plain" id="freshTake" aria-label="新建生成" title="新建生成">${icon('plus')}</button></div>
   <label class="takeSearch">${icon('scan')}<input id="takeSearch" type="search" aria-label="搜索生成历史" placeholder="搜索台词或音色"></label>
   <nav id="takeList" aria-label="生成历史"></nav><div class="treefoot" id="takeCount"></div>`
 const search=$('takeSearch'),list=$('takeList')
 search.value=query
 function render(){
   const q=search.value.trim().toLowerCase()
   const items=v.history.filter(x=>!q||(x.text+' '+x.voiceName).toLowerCase().includes(q))
   list.innerHTML=items.map(x=>`<button data-uid="${esc(x.id)}" class="${x.id===activeTake?'chosen':''}">
     <small class="line"><span>${when(x.id)}</span><span>${x.duration} 秒</span></small>
     <b>${esc(x.text.replace(/<\/?[a-z]+>|\[[^\]\n]+\]/gi,'').trim()||x.text)}</b>
     <small>${icon('sound')}${esc(x.voiceName)}</small></button>`).join('')||
     '<div class="emptyTakes">'+icon(q?'scan':'speak')+'<p>'+(q?'没有匹配的记录':'还没有生成记录')+'</p></div>'
   $('takeCount').textContent=q?'找到 '+items.length+' / '+v.history.length+' 条':'共 '+items.length+' 条'
 }
 v.renderTakes=render
 search.oninput=render
 list.onclick=e=>{
   const b=e.target.closest('[data-uid]')
   if(!b)return
   output(v.history.find(x=>x.id===b.dataset.uid))
   $('ttsOutput').scrollIntoView({block:'nearest'})
 }
 render()
 $('freshTake').onclick=()=>{speechDraft.text='';speechPage()}
}
function output(x){
 const out=$('ttsOutput')
 if(!out||!x)return
 activeTake=x.id
 for(const b of $('takeList').querySelectorAll('button'))b.classList.toggle('chosen',b.dataset.uid===x.id)
 out.hidden=false
 out.innerHTML='<div class="sectionhead"><div>输出 <small>'+esc(x.voiceName)+' · 种子 '+x.seed+' · '+x.steps+' 步 · '+x.duration+' 秒'+(x.synthesisSeconds!=null?' · '+(x.reused?'复用模型':'首次加载')+' · 合成 '+Number(x.synthesisSeconds).toFixed(2)+' 秒':'')+'</small></div><div class="actions">'+ttsButton('takeReuse','copy','复用参数')+'<button id="takeOpen" class="plain" title="打开所在目录" aria-label="打开所在目录">'+icon('folder')+'</button>'+ttsButton('takeExport','download','导出音频')+'</div></div><p>'+esc(x.text)+'</p><div id="listenTts"></div>'
 playTts('outputs',x.id)
 $('takeReuse').onclick=()=>{
   const d=speechDraft
   if(x.model&&!x.model.startsWith(d.version))return toast('这条记录使用 '+modelName(x.model)+'，请先切换生成环境')
   flushVoice()
   Object.assign(d,samplingDefaults(d.version),{references:[],voiceCaption:'',voice:'',style:''})
   for(const k in d)if(x[k]!=null)d[k]=Array.isArray(x[k])?[...x[k]]:x[k]
   d.describe=!!d.voiceCaption
   if(d.describe)d.voice=x.profileVoice||''
   if([...$('sVoice').options].some(o=>o.value===d.voice))rememberVoice()
   speechPage()
 }
 $('takeOpen').onclick=()=>tts('outputs/'+x.id+'/open',{})
 $('takeExport').onclick=async()=>{
   const path=await api('choose',{kind:'out'})
   if(path)toast('已导出 · '+(await tts('outputs/'+x.id+'/export',{path})).path)
 }
}
function showResident(state){
 const button=$('unloadTts')
 if(!button||(!button.hidden&&button.dataset.resident===state.resident&&state.state!=='running'))return
 button.dataset.resident=state.resident||''
 button.hidden=!state.resident||state.state==='running'
 if(button.hidden)return
 button.title=modelName(state.resident)+' 已加载，空闲 10 分钟后自动释放显存'
 button.onclick=async()=>{
   button.disabled=true
   try{
     await tts('unload',{})
     button.hidden=true
     toast('生成模型已释放，下次生成时重新加载')
   }finally{button.disabled=false}
 }
 const stamp=page
 async function check(){
   if(stamp!==page||button.hidden||generating)return
   const next=await tts('task')
   if(stamp===page&&!generating&&!button.hidden){
     button.hidden=!next.resident
     if(!button.hidden)setTimeout(check,5000)
   }
 }
 setTimeout(check,5000)
}
// Cache drafts per model family and voice. Never put the editor text in a profile.
const voiceProfiles=new Map()
let profileWrite=Promise.resolve(),profileTimer
function rememberVoice(){
 const {text,...draft}=speechDraft
 if(!draft.version)return
 const snapshot={...draft,references:[...draft.references]}
 voiceProfiles.set(snapshot.version+'/'+snapshot.voice,snapshot)
 clearTimeout(profileTimer);profileTimer=null
 profileWrite=profileWrite.then(()=>tts('profile',snapshot)).catch(err=>toast('保存音色设置失败 · '+err.message))
 return profileWrite
}
function flushVoice(){
 if(profileTimer){clearTimeout(profileTimer);profileTimer=null;rememberVoice()}
 return profileWrite
}
function scheduleVoice(){
 clearTimeout(profileTimer)
 profileTimer=setTimeout(()=>{profileTimer=null;rememberVoice()},180)
}
function selectVoice(v,voice){
 const version=v.version
 const profile=voiceProfiles.get(version+'/'+voice)||v.profiles?.[version]?.[voice||'base']
 const speaker=v.voices.find(x=>x.id===voice)
 Object.assign(speechDraft,samplingDefaults(version),{
   version,voice,style:'',voiceCaption:'',describe:false,model:v.model
 },profile,{references:[...(profile?.references||[])]})
 if(!v.paths[speechDraft.model])speechDraft.model=v.model
 if(speaker?.kind==='lora')speechDraft.model=version
}
window.addEventListener('pagehide',flushVoice)
const tagNames={tone:'语气',sound:'声音',pause:'停顿'}
let recentTags=[]
function speechTags(data){
 const scopes=data.scopes||['soft','whisper','slow','fast','forceful','emphasis','stress'].map((tag,i)=>({tag,zh:['轻柔','耳语','放慢','加快','有力','强调','重读'][i]}))
 const fallback={
   tone:'温柔|gentle,开心|happy,生气|angry,悲伤|sad,平静|calm,惊讶|surprised',
   sound:'轻轻吸气|soft inhalation,叹气|sigh,笑声|laugh,轻笑|chuckle,喘息|gasp,咳嗽|cough',
   pause:'短暂迟疑|brief hesitation,短暂停顿|brief pause,戏剧性停顿|dramatic pause,长停顿|long pause,停顿|pause,短停顿|short pause,稍作停顿|slight pause,迟疑|hesitation,短暂的戏剧性停顿|brief dramatic pause,出声的短暂迟疑|brief vocalized hesitation,刻意停顿|deliberate pause,短促的换气停顿|short breathy pause'
 }
 const phrases=data.phrases||Object.entries(fallback).flatMap(([category,list])=>list.split(',').map(s=>{
   const [zh,en]=s.split('|');return {category,zh,en}
 }))
 return [...scopes.map(({tag,zh})=>({category:'tone',zh,en:tag,scope:true})),
   ...phrases.sort((a,b)=>Number(b.common)-Number(a.common)||a.tier-b.tier)]
}
function checkScopes(text,lookup){
 const open=[]
 for(const [tag] of text.matchAll(/<\/?[a-z]+>/gi)){
   if(tag.startsWith('</')){
     const expected=tag.replace('</','<')
     if(open.pop()!==expected)return '请检查 '+tag+' 的配对顺序'
   }else{
     if(!lookup.has(tag))return '无法识别 '+tag+'，请从语气列表中选择'
     open.push(tag)
   }
 }
 if(open.length)return '请补全 '+open.at(-1)+' 的结束标记'
 if(/<([a-z]+)>\s*<\/\1>/i.test(text))return '请在成对语气标记之间填写台词'
 return ''
}
const batchLines=text=>text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
let batchMode=false
function bindTags(data){
 const tagKey=t=>t.scope?'<'+t.en+'>':t.en
 const tags=speechTags(data),lookup=new Map(tags.map(x=>[tagKey(x),x])),field=$('sText'),picker=$('tagPicker'),search=$('tagSearch')
 const buttons=[...$('tagBar').querySelectorAll('[data-tag]')]
 let category='',recent=false
 function close(){
   picker.hidden=true
   for(const b of buttons)b.setAttribute('aria-expanded','false')
 }
 function render(){
   const query=search.value.trim().toLowerCase()
   $('recentTags').setAttribute('aria-pressed',recent)
   $('allTags').setAttribute('aria-pressed',!recent)
   $('allTags').textContent=tagNames[category]
   const list=(recent?recentTags.map(en=>lookup.get(en)):tags).filter(t=>t?.category===category&&(t.zh+t.en).toLowerCase().includes(query))
   $('tagItems').innerHTML=list.map(t=>'<button data-id="'+esc(tagKey(t))+'" data-en="'+esc(t.en)+'" title="'+esc(t.zh+' · '+t.en)+'"><b>'+esc(t.zh)+'</b><code>'+esc(t.en)+'</code></button>').join('')||
     '<small>'+(query?'没有匹配的标记':'还没有使用过这类标记')+'</small>'
   $('tagItems').scrollTop=0
 }
 for(const b of buttons)b.onclick=()=>{
   const open=picker.hidden||category!==b.dataset.tag
   close()
   if(!open)return
   category=b.dataset.tag;recent=false;search.value=''
   b.setAttribute('aria-expanded','true')
   picker.hidden=false;$('tagItems').dataset.tag=category
   $('tagHelp').textContent=category==='tone'?'选中文字后，可用轻柔、耳语等语气包裹选区。':'在光标处插入'+tagNames[category]+'，保留后面的台词。'
   render();search.focus()
 }
 $('allTags').onclick=()=>{recent=false;render()}
 $('recentTags').onclick=()=>{recent=true;render()}
 search.oninput=render
 search.onkeydown=e=>{
   if(e.isComposing)return
   if(e.key==='Enter'){e.preventDefault();$('tagItems').querySelector('button')?.click()}
   if(e.key==='ArrowDown'){e.preventDefault();$('tagItems').querySelector('button')?.focus()}
 }
 $('tagBar').onkeydown=e=>{if(e.key==='Escape'&&!e.isComposing){close();field.focus()}}
 $('tagBar').onfocusout=e=>{if(!e.currentTarget.contains(e.relatedTarget)&&e.relatedTarget)close()}
 $('tagItems').onclick=e=>{
   const tag=lookup.get(e.target.closest('button')?.dataset.id)
   if(!tag)return
   const {en,scope}=tag,start=field.selectionStart,end=scope?field.selectionEnd:start
   const prefix=scope?'<'+en+'>':'['+en+']',suffix=scope?'</'+en+'>':''

   recentTags=[tagKey(tag),...recentTags.filter(s=>s!==tagKey(tag))].slice(0,48)
   close();field.focus()
   field.setRangeText(prefix+field.value.slice(start,end)+suffix,start,end,'end')
   if(scope&&start===end)field.setSelectionRange(start+prefix.length,start+prefix.length)
   field.dispatchEvent(new Event('input'))
 }
 function update(){
   const text=field.value,parts=text.split(/(\[[^\]\n]+\]|<\/?[a-z]+>)/g)
   const count=parts.filter((s,i)=>i%2&&!s.startsWith('</')).length
   const batch=$('batchSpeech').getAttribute('aria-pressed')==='true'
   const lines=batch?batchLines(text):[text]
   let issue=batch&&lines.length>200?'每批最多 200 条':''
   for(let i=0;!issue&&i<lines.length;i++){
     const problem=lines[i].length>500?'超过 500 字':speechDraft.version==='v5'?checkScopes(lines[i],lookup):''
     if(problem)issue=(batch?'第 '+(i+1)+' 条 · ':'')+problem
   }
   field.setCustomValidity(issue)
   $('sCount').textContent=issue||(batch?lines.length+' 条 · 每行最多 500 字':text.length+' / 500 字')+' · '+count+' 个标记'
   $('sCount').classList.toggle('tagWarning',!!issue)
   $('tagPreview').innerHTML=parts.map((s,i)=>{
     if(!(i%2))return esc(s)
     const t=lookup.get(s.startsWith('<')?s.replace('</','<'):s.slice(1,-1))
     return '<mark data-tag="'+(t?.category||'pause')+'" title="'+esc(s)+'">'+(s.startsWith('</')?'结束':'')+esc(t?.zh||s)+'</mark>'
   }).join('')
 }
 $('previewTags').onclick=()=>{
   const show=$('tagPreview').hidden
   $('tagPreview').hidden=!show;field.hidden=show
   $('previewTags').textContent=show?'编辑原文':'标签预览'
   for(const b of buttons)b.disabled=show
   if(!show)field.focus()
 }
 $('tagPreview').onclick=()=>$('previewTags').click()
 field.addEventListener('input',update)
 update()
 return close
}
document.addEventListener('pointerdown',e=>{
 if($('tagPicker')&&!$('tagPicker').hidden&&!e.target.closest('#tagBar')){
   $('tagBar').querySelector('[aria-expanded=true]')?.click()
 }
})
function samplingDefaults(version){
 return {cfgText:3,cfgSpeaker:5,cfgStyle:version==='v5'?5:3,cfgTag:5,cfgVoice:3,steps:40,seed:-1,scale:1,seconds:0}
}
function speechControls(v,d){
 const v5=v.version==='v5',defaults=samplingDefaults(v.version)
 const num=(k,label,min=0,max=10,step='any')=>'<label class="numberRow" data-key="'+k+'"><span>'+label+'</span><input type="number" id="s'+k[0].toUpperCase()+k.slice(1)+'" min="'+min+'" max="'+max+'" step="'+step+'" required></label>'
 const controls=$('speechParameters')
 controls.innerHTML=`
 <div class="speechPanel">
   <div class="line"><b>参数设置</b><button class="plain" id="chooseVoice">${icon('library')}音色库</button></div>
   ${v5?'<div class="sourceTabs"><button id="useRef">参考音频</button><button id="useCaption">文字描述</button></div>':''}
   <div class="roleSelect"><select aria-label="音色" id="sVoice">${option('','基础音色',d.voice)+v.voices.map(x=>option(x.id,x.name+' · '+voiceType(x),d.voice)).join('')}</select>
     <small>按音色自动保存设置</small></div>
   <div id="refMode">
     <div id="refFiles"></div><small id="refHint" hidden></small>
     <button id="pickRef" title="可多次选择文件，临时替代音色库中的音色">${icon('plus')}选择参考文件 <small>合计 ≤ 120 秒</small></button>
   </div>
   <textarea id="sCaption" aria-label="声音描述" rows="3" maxlength="300" placeholder="描述音色，例如「明るい若い女性の声」"></textarea>
   <label class="styleField">表演提示 <small>可选</small><textarea id="sStyle" maxlength="300" rows="2" placeholder="例如「落ち着いた声で話す」"></textarea></label>
 </div>
 <div class="speechPanel">
   <div class="line"><b>引导与采样</b><button class="plain" id="resetSpeech" title="恢复引导强度、步数、种子和时长">${icon('refresh')}恢复默认</button></div>
   <small id="guidanceHint">引导强度为 0～10（非百分比），支持小数，数值越大引导越强。</small>
   <div class="guidance" role="group" aria-label="引导强度" aria-describedby="guidanceHint">
     ${num('cfgText','文本引导')+num('cfgSpeaker','说话人引导')+(v5?num('cfgVoice','声音描述引导'):'')+num('cfgStyle','风格引导')+(v5?num('cfgTag','标记引导'):'')}
   </div>
   <div class="sampling">
     ${num('steps','采样步数',4,100,1)+num('seed','种子',-1,2147483647,1)}
   </div>
   <div class="line seedTip"><small>种子设为 −1 时随机生成</small><button id="randomSeed" class="plain">设为随机</button></div>
   <details id="timing"><summary>时长设置</summary>
     <div class="timeFields">${num('seconds','指定秒数',0,60)+num('scale','时长倍率',.5,2)}</div>
     <small>秒数填 0 时自动估算，可调整倍率。指定时长为 0.5 至 60 秒。</small>
   </details>
 </div>`
 $('chooseVoice').onclick=libraryPage
 controls.onfocusout=()=>flushVoice()
 function source(caption){
   d.describe=!!(v5&&caption)
   $('refMode').hidden=d.describe
   $('sCaption').hidden=!d.describe
   if(v5){
     $('useRef').setAttribute('aria-pressed',!d.describe)
     $('useCaption').setAttribute('aria-pressed',d.describe)
     controls.querySelector('[data-key=cfgVoice]').hidden=!d.describe
   }
   controls.querySelector('[data-key=cfgSpeaker]').hidden=d.describe
 }
 if(v5){
   $('useRef').onclick=()=>{source(false);rememberVoice()}
   $('useCaption').onclick=()=>{source(true);rememberVoice();$('sCaption').focus()}
 }
 source(d.describe)
 function refs(){
   $('refFiles').innerHTML=d.references.map((path,i)=>'<div class="line"><span title="'+esc(path)+'">'+esc(path.split(/[\\/]/).pop())+'</span><button class="plain" aria-label="移除参考文件" data-i="'+i+'">'+icon('close')+'</button></div>').join('')
   const speaker=v.voices.find(x=>x.id===d.voice)
   $('refHint').hidden=!speaker||!d.references.length
   $('refHint').textContent=speaker?.kind==='lora'?'所选参考文件将与 LoRA 一起使用。':'所选文件替代原参考音频，移除后恢复。'
 }
 $('refFiles').onclick=e=>{
   const b=e.target.closest('button')
   if(b){d.references.splice(Number(b.dataset.i),1);refs();rememberVoice()}
 }
 $('pickRef').onclick=async e=>{
   const voice=d.voice,b=e.currentTarget,path=await api('choose',{kind:'source'})
   if(!b.isConnected||voice!==d.voice||!path||d.references.includes(path))return
   if(d.references.length>=20)return toast('最多选择 20 段参考音频')
   d.references.push(path);refs();rememberVoice()
 }
 refs()
 for(const [key,id] of Object.entries({voiceCaption:'sCaption',style:'sStyle'})){
   const el=$(id);el.value=d[key]
   el.oninput=()=>{d[key]=el.value;scheduleVoice()}
 }
 const inputs=[...controls.querySelectorAll('.numberRow input')]
 function timing(){
   $('sScale').disabled=d.seconds>0
   $('timing').querySelector('summary').textContent='时长设置 · '+(d.seconds>0?d.seconds+' 秒':'自动 × '+(d.scale||'—'))
   $('sSeconds').setCustomValidity(d.seconds>0&&d.seconds<.5?'最短 0.5 秒，填 0 表示自动估算':'')
 }
 function fill(){
   for(const input of inputs){
     const key=input.parentElement.dataset.key
     input.value=key.startsWith('cfg')&&Number.isInteger(d[key])?d[key].toFixed(1):d[key]
     input.oninput=()=>{d[key]=input.value===''?'':Number(input.value);timing();scheduleVoice()}
   }
   timing()
 }
 fill()
 $('sVoice').onchange=e=>{
   flushVoice()
   selectVoice(v,e.target.value)
   $('sModel').value=d.model;VoiceUI.select($('sModel'))
   $('sStyle').value=d.style;$('sCaption').value=d.voiceCaption
   source(d.describe);refs();fill();rememberVoice()
 }
 $('resetSpeech').onclick=()=>{Object.assign(d,defaults);fill();rememberVoice()}
 $('randomSeed').onclick=()=>{d.seed=-1;$('sSeed').value=-1;rememberVoice()}
 return ()=>{
   const invalid=inputs.find(el=>!el.validity.valid&&!el.parentElement.hidden)
   if(invalid){
     if(invalid.closest('details'))$('timing').open=true
     invalid.scrollIntoView({block:'nearest'})
     requestAnimationFrame(()=>invalid.reportValidity())
     return null
   }
   if(d.describe&&!d.voiceCaption.trim()){
     $('sCaption').focus();toast('请填写声音描述');return null
   }
   const {describe,...req}=d
   if(describe){req.profileVoice=req.voice;req.voice='';req.references=[];req.cfgSpeaker=defaults.cfgSpeaker}
   else{req.voiceCaption='';req.cfgVoice=defaults.cfgVoice}
   if(req.seconds>0)req.scale=1
   return req
 }
}
async function speechPage(chosen){
 flushVoice()
 const stamp=enterSpeech('generate')
 $('takes').replaceChildren()
 const [v,tags]=await Promise.all([tts('info'),tts('tags').catch(()=>({}))])
 if(stamp!==page)return
 const d=speechDraft,v5=v.version==='v5'
 const target=chosen??(d.version===v.version?d.voice:v.profiles?.[v.version]?.selected)
 const voice=v.voices.some(x=>x.id===target)?target:''
 if(d.version!==v.version||voice!==d.voice||chosen!==undefined){
   selectVoice(v,voice)
   if(chosen!==undefined)rememberVoice()
 }
 if(!v.paths[d.model])d.model=v.model
 const models=[v.version,v.version+'-int8']
 main.innerHTML=`<header class="speechHead"><h1>生成</h1>
   <select id="sModel" aria-label="基础模型">${models.map(k=>option(k,modelName(k)+(v.paths[k]?'':'（未配置）'),d.model)).join('')}</select>
   <div class="actions"><button id="showHistory" class="plain" aria-controls="takes">${icon('panel')}生成历史</button>${ttsButton('speechSetup','settings','生成环境','plain')}</div>
   </header>`+
 (!v.ready?'<section class="box banner">'+badge('warn')+'<div class="description"><b>生成环境待配置</b><p>可以先编辑台词并选择音色，配置完成后再生成。</p></div><button id="setupSpeech" class="primary">去配置</button></section>':'')+`
 <section class="box speechEditor">
   <div class="line editorTop">
     <div id="tagBar">
       ${v5?Object.entries(tagNames).map(([key,label])=>'<button data-tag="'+key+'" aria-controls="tagPicker" aria-expanded="false">'+icon({tone:'tone',sound:'sound',pause:'pause'}[key])+label+'</button>').join(''):'<b>日语台词</b><small>切换到 v5 可使用台词标记</small>'}
       <div id="tagPicker" role="dialog" aria-label="插入标记" hidden>
         <div class="line"><button id="recentTags">最近</button><button id="allTags"></button><input id="tagSearch" type="search" aria-label="搜索标记" placeholder="搜索中文或英文"></div>
         <div id="tagItems"></div><small id="tagHelp"></small>
       </div>
     </div>
     <div class="editorStatus"><button id="batchSpeech" aria-pressed="${batchMode}" title="每个非空行生成一条音频">逐行生成</button><small id="sCount"></small><button class="plain" id="previewTags" ${v5?'':'hidden'}>标签预览</button></div>
   </div>
   <small id="batchTip" hidden>每个非空行单独生成，每批最多 200 条。所有台词使用提交时的音色和参数。</small>
   <textarea id="sText" aria-label="日语台词" placeholder="输入日语台词，例如「今日はどんな一日だった？」"></textarea>
   <div id="tagPreview" title="点击返回原文" hidden></div>
   <div class="line synthActions"><button id="exampleSpeech">填入示例</button><button id="clearSpeech" class="plain">清空</button>
   <small id="synthMessage" role="status"></small><button class="plain" id="unloadTts" hidden>释放模型</button><small class="synthShortcut">Ctrl + Enter</small><button id="stopTts" hidden>停止生成</button>${ttsButton('synthesize','speak','生成语音','primary')}</div><voice-control id="synthProgress" hidden></voice-control>
 </section>
 <section class="box" id="speechParameters" aria-label="参数设置与引导采样"></section>
 <section class="box" id="ttsOutput" hidden></section>`
 $('speechSetup').onclick=openSetup
 if($('setupSpeech'))$('setupSpeech').onclick=openSetup
 $('showHistory').onclick=()=>$('toggleTree').click()
 const field=$('sText')
 field.value=d.text;field.oninput=()=>{d.text=field.value}
 $('sModel').oninput=e=>{d.model=e.target.value;rememberVoice()}
 $('batchTip').hidden=!batchMode
 $('batchSpeech').onclick=()=>{
   batchMode=!batchMode
   $('batchSpeech').setAttribute('aria-pressed',batchMode)
   $('batchTip').hidden=!batchMode
   field.dispatchEvent(new Event('input'));speechQueue.buttonLabel()
 }
 const closePicker=bindTags(tags)
 function replaceText(text){
   if(field.hidden)$('previewTags').click()
   field.value=text;field.dispatchEvent(new Event('input'));field.focus()
 }
 $('exampleSpeech').onclick=()=>{
   if(!d.text||confirm('用示例替换当前台词？'))replaceText(v5?'<soft>おはよう。</soft>[brief pause][soft inhalation]今日はいい天気ですね。':'おはよう。今日はいい天気ですね。')
 }
 $('clearSpeech').onclick=()=>replaceText('')
 const request=speechControls(v,d)
 VoiceUI.enhance(main);historyList(v)
 if(v.history.length)output(v.history.find(x=>x.id===activeTake)||v.history[0])
 $('synthesize').onclick=async e=>{
   closePicker()
   if(!d.text.trim()){field.focus();return toast('请输入台词')}
   if(!field.validity.valid){
     if(field.hidden)$('previewTags').click()
     field.reportValidity();return
   }
   if(!v.paths[d.model])return toast('请先到生成环境配置所选模型')
   const req=request()
   if(!req)return
   const speaker=v.voices.find(x=>x.id===req.voice)
   if(speaker?.kind==='lora'&&speaker.base&&speaker.base!==v.version+'-small')return toast('音色需要 '+speaker.base+'，请从音色库点击「用于生成」切换环境')
   flushVoice()
   if(batchMode){req.lines=batchLines(d.text);delete req.text}
   await speechQueue.submit(req)
 }
 speechQueue.attach(v)
}
window.addEventListener('keydown',e=>{
 if(moduleId==='generate'&&e.ctrlKey&&e.key==='Enter'&&!e.isComposing&&!e.repeat&&!$('info').open){
   e.preventDefault();$('synthesize')?.click()
 }
})
$('generate').onclick=()=>{if(clean())speechPage()}
$('library').onclick=()=>{if(clean())libraryPage()}
dashboard('home',true)
speechQueue.poll()
