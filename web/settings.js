'use strict'
// Separate persistent application settings from per-project fields.
const systemTheme=matchMedia('(prefers-color-scheme: dark)')
function applyAppearance(g){
 if(!g)return
 const root=document.documentElement
 root.dataset.accent=g.accent
 root.classList.toggle('night',g.theme==='dark'||(g.theme==='system'&&systemTheme.matches))
 root.classList.toggle('reduced',g.reduce)
}
systemTheme.onchange=()=>applyAppearance(system?.general)
let prefQueue=Promise.resolve()
function chooseSetting(key,label,items){
 return '<label class="pref"><span>'+label+'</span><select data-pref="'+key+'">'+items.map(([id,text])=>'<option value="'+id+'" '+(system.general[key]===id?'selected':'')+'>'+text+'</option>').join('')+'</select></label>'
}
function switchSetting(key,label){
 return '<label class="pref switchline"><span>'+label+'</span><input type="checkbox" role="switch" data-pref="'+key+'" '+(system.general[key]?'checked':'')+'></label>'
}
function pathSetting(key,label,edit){
 const path=key==='resources'?system.folder:key==='projects'?system.root:system.locations[key]
 const change=edit?'<button data-pick-path="'+key+'" title="更改'+label+'" aria-label="更改'+label+'">'+icon('edit')+'</button>':''
 return '<div class="pref pathpref"><span>'+label+'</span><div class="pathbuttons"><span class="truncate" title="'+esc(path)+'">'+esc(path||'未配置')+'</span>'+folderButton(key)+change+'</div></div>'
}
function actionButton(id,key,text){
 return '<button id="'+id+'">'+icon(key)+text+'</button>'
}
function modelLine(k){
 const path=system.locations[k]
 const name=locationNames[k]
 const state=path?'已就绪':(k in system.sizes?'未安装':'未找到')
 const action=path?folderButton(k):k in system.sizes?'<button data-download="'+k+'">下载</button>':''
 return '<div class="modelrow"><span class="modelName">'+name+'</span><span title="'+esc(path||'')+'" class="modelstate '+(path?'installed':'')+'">'+state+'</span>'+action+'</div>'
}
function renderSettings(v){
 Object.assign(drawings,{
 edit:'M4 16 16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1ZM14 6l4 4',
 archive:'M3 4h18v4H3zM5 8v12h14V8m-9 4h4',
 export:'M3 15v5h18v-5M12 16V3m-5 5 5-5 5 5'
 })
 const selected=v.engine
 const models=[...separators,'asr','silero.onnx','eres2net.onnx','campplus.onnx']
 const modelCount=models.filter(k=>v.locations[k]).length
 const header=(title,tools='')=>'<div class="sect"><h2>'+title+'</h2>'+tools+'</div>'
 const general='<section class="box">'+header('常规','<small id="saved" role="status">改动自动保存</small>')+
 chooseSetting('theme','外观',[['system','跟随系统'],['light','浅色'],['dark','深色']])+
 chooseSetting('accent','主题色',[['jade','松石绿'],['ocean','湖蓝'],['indigo','靛紫'],['amber','琥珀']])+
 switchSetting('reduce','减少动画')+
 '<hr>'+chooseSetting('mode','默认处理方式',[['roles','提取并按角色切句'],['track','仅提取人声']])+
 chooseSetting('device','计算设备',[['auto','自动 · 优先 CUDA'],['cpu','CPU'],['cuda','NVIDIA CUDA']])+
 chooseSetting('separator','默认分离模型',separators.map(k=>[k,names[k]+(v.paths[k]?'':'（未配置）')]))+
 chooseSetting('shifts','分离强度',[[1,'标准'],[2,'精细 · 2 倍计算量'],[4,'精细 · 4 倍计算量']])+
 switchSetting('clean','默认跳过人声分离')+
 pathSetting('projects','项目默认位置',true)+
 '<div class="actions">'+actionButton('guide','guide','重新开始引导')+'<small>处理默认值仅用于新项目</small></div></section>'
 const assets='<section class="box">'+header('计算环境与模型','<small class="installed">'+modelCount+' / '+models.length+' 个模型已就绪</small>')+
 '<label class="pref"><span>计算环境</span><select id="engineChoice">'+['cu128','cpu'].map(k=>'<option value="'+k+'" '+(k===selected?'selected':'')+'>'+names[k]+(v.paths[k]?'':'（未配置）')+'</option>').join('')+'</select></label>'+
 '<div class="models">'+[selected,...models].map(modelLine).join('')+'</div>'+pathSetting('resources','资源目录',true)+
 '<div class="actions">'+actionButton('verify','check','校验模型')+actionButton('import','folder','从本地导入')+actionButton('exportModels','export','导出权重')+'</div>'+
 '<details><summary>依赖路径与文件夹</summary><div class="locations">'+['python','ffmpeg','ffprobe','cpu','cu128',...models].map(k=>pathSetting(k,locationNames[k],false)).join('')+'</div></details></section>'
 const transcribe='<section class="box">'+header('自动转写')+switchSetting('asr','默认启用 Whisper 对白转写')+
 chooseSetting('asrLanguage','默认转写语言',Object.entries(v.dialogueLanguages))+
 chooseSetting('batch','转写批量',[[1,'1 句'],[2,'2 句'],[4,'4 句'],[6,'6 句（默认）'],[8,'8 句']])+
 chooseSetting('speech','最短有效语音',[[.2,'0.20 秒'],[.35,'0.35 秒（默认）'],[.6,'0.60 秒'],[1,'1.00 秒']])+
 '<label class="pref"><span>ASS 字幕样式</span><input data-pref="style" maxlength="80" value="'+esc(v.general.style)+'" placeholder="留空读取全部样式"></label><small>显存不足时可调低批量。使用 CPU 时每批最多 2 句。</small></section>'
 const runtime='<section class="box">'+header('运行环境','<div class="actions">'+actionButton('detect','refresh','重新检测')+'<button title="复制环境信息" aria-label="复制环境信息" class="plain" id="copyReport">'+icon('copy')+'</button></div>')+
 '<div id="machine">正在读取设备信息…</div></section>'
 const diag='<section class="box">'+header('日志与诊断')+'<div class="actions diagnosis">'+actionButton('logs','file','查看任务日志')+actionButton('diag','archive','导出诊断包')+'<button id="retry" disabled>'+icon('refresh')+'重试失败任务</button></div>'+
 switchSetting('logDetail','诊断包附带日志（可能含路径和文本）')+'<small>诊断包仅保存在本机，不包含音频和模型权重。</small></section>'
 const storage='<section class="box storage">'+header('存储','<div class="actions"><small id="totalSize"></small>'+actionButton('scan','scan','扫描')+'</div>')+
 '<div class="diskhead"><span>类别</span><span>所属项目</span><span>占用空间</span><span></span></div><div id="diskRows"><div class="scanEmpty">点击扫描，查看项目和模型占用的空间</div></div></section>'
 main.innerHTML='<header><h1>设置</h1></header><div id="progressBox" hidden></div><div class="settingsGrid"><div>'+general+assets+transcribe+'</div><div>'+runtime+diag+storage+'</div></div>'
 bindSettings()
 VoiceUI.enhance(main)
 updateTransfer(v.transfer)
}
function bindSettings(){
 const stamp=page
 let report={},failure=null
 const present=()=>page===stamp&&moduleId==='sys'
 const busy=(id,fn)=>{
   const b=$(id)
   b.onclick=async()=>{b.disabled=true;try{await fn()}finally{b.disabled=false}}
 }
 for(const el of main.querySelectorAll('[data-pref]')){
   el.onchange=()=>{
     const key=el.dataset.pref
     const value=el.type==='checkbox'?el.checked:typeof system.general[key]==='number'?Number(el.value):el.value
     $('saved').textContent='正在保存…'
     const label=$('saved')
     prefQueue=prefQueue.then(async()=>{
       const result=await api('preferences',{key,value})
       system.general=result;applyAppearance(result);statusBar()
       label.textContent='已保存'
     }).catch(err=>{
       if(el.type==='checkbox')el.checked=system.general[key];else el.value=system.general[key]
       if(el.isConnected&&el.tagName==='SELECT')VoiceUI.select(el)
       if(el.isConnected&&el.type==='checkbox')VoiceUI.toggle(el)
       label.textContent='保存失败';toast(err.message)
     })
   }
 }
 for(const b of main.querySelectorAll('[data-location]'))b.onclick=()=>api('locations/'+b.dataset.location,{})
 for(const b of main.querySelectorAll('[data-download]'))b.onclick=()=>download([b.dataset.download])
 $('guide').onclick=intro
 $('import').onclick=imports
 $('engineChoice').onchange=e=>setup('engine',e.target.value)
 for(const b of main.querySelectorAll('[data-pick-path]'))b.onclick=async()=>{
   if(b.dataset.pickPath==='resources')return pickFolder('folder')
   const value=await api('choose',{kind:'projects'})
   if(!value)return
   system=await api('preferences',{key:'projects',value})
   if(present()){renderDashboard();toast('新项目将保存到所选目录，旧项目保留在原处')}
 }
 async function detect(){
   $('detect').disabled=$('copyReport').disabled=$('retry').disabled=true
   try{
     const r=await api('system')
     if(!present())return
     report=r.machine;failure=r.failure
     $('machine').innerHTML=Object.entries(report).map(([k,v])=>'<div><span>'+esc(k)+'</span><span>'+esc(v)+'</span></div>').join('')
     $('retry').disabled=!failure;$('retry').title=failure?'重试最近一次失败的任务':'没有可重试的失败任务'
     $('copyReport').disabled=false
   }finally{if(present())$('detect').disabled=false}
 }
 $('detect').onclick=detect;detect()
 $('copyReport').onclick=async()=>{
   const text=Object.entries(report).map(([k,v])=>k+'　'+v).join('\n')
   try{await navigator.clipboard.writeText(text);toast('环境信息已复制')}catch{dialog('复制环境信息','<textarea rows="8" readonly>'+esc(text)+'</textarea>');$('info').querySelector('textarea').select()}
 }
 busy('verify',async()=>{
   const result=await api('maintenance/verify',{})
   if(!present())return
   dialog('模型文件校验',Object.entries(result).map(([k,v])=>'<p class="line"><b>'+locationNames[k]+'</b><span>'+esc(v)+'</span></p>').join(''))
 })
 busy('exportModels',async()=>{
   const folder=await api('choose',{kind:'out'})
   if(!folder)return
   const result=await api('maintenance/export',{folder})
   if(present())dialog('已导出分离与转写权重','<p>'+esc(result.path)+'</p>')
 })
 $('exportModels').disabled=![...separators,'asr'].some(k=>system.paths[k])
 busy('logs',async()=>{
   const l=await api('maintenance/logs',{})
   if(present())dialog('最近任务日志','<p>'+esc(l.name)+'</p><pre>'+esc(l.text||'暂无日志记录')+'</pre>')
 })
 busy('diag',async()=>{
   await prefQueue
   const result=await api('maintenance/diagnostics',{})
   if(present()){
     dialog('诊断包已保存','<p>'+esc(result.path)+'</p><div class="actions">'+actionButton('showDiag','folder','打开文件夹')+'</div>')
     $('showDiag').onclick=()=>api('locations/diagnostics',{})
   }
 })
 busy('retry',async()=>{
   if(!failure||!confirm('重试最近一次失败的任务？重新提取会创建新项目，原有数据会保留。'))return
   const job=await api('maintenance/retry',{uid:failure})
   if(present())openJob(job.uid)
 })
 busy('scan',async()=>{
   const target=$('diskRows')
   target.innerHTML='<div class="scanEmpty">正在统计本地文件…</div>'
   const rows=await api('storage')
   if(!present())return
   $('totalSize').textContent='合计 '+fileSize(rows.reduce((n,r)=>n+r.bytes,0))
   target.innerHTML=rows.map(r=>'<div class="diskrow"><span>'+esc(r.label)+'</span><span title="'+esc(r.owner)+'">'+esc(r.owner)+'</span><span>'+fileSize(r.bytes)+'</span><button class="plain" title="打开文件夹" aria-label="打开文件夹">'+icon('folder')+'</button></div>').join('')||'<div class="scanEmpty">暂无记录</div>'
   target.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>api(rows[i].uid?'projects/'+rows[i].uid+'/folder':'locations/'+rows[i].location,{}))
 })
}
function fileSize(n){
 return n>=2**30?(n/2**30).toFixed(2)+' GB':n>=2**20?(n/2**20).toFixed(1)+' MB':Math.ceil(n/1024)+' KB'
}