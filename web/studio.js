'use strict'
const $=id=>document.getElementById(id), main=$('main'), key=location.hash.slice(1)
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const time=t=>Math.floor(t/60)+':'+(t%60).toFixed(2).padStart(5,'0')
function listen(audio){audio.play().catch(e=>{if(e.name!=='AbortError')toast('播放失败，请检查音频文件')})}
const states={draft:'待处理',running:'处理中',error:'已中断',done:'已完成'}
let processingOptions={}
let current=null,projects=[],timer,notice,source='',dirty=false,player=null,selected,view=[],kind='vox',continuous=false,filters=['','',''],peaks=[],range=[0,0],page=0
function toast(s){$('toast').textContent=s;$('toast').hidden=false;clearTimeout(notice);notice=setTimeout(()=>$('toast').hidden=true,4600)}
async function api(url,data,blob=false){
 const r=await fetch('/api/'+url,{method:data?'POST':'GET',headers:{authorization:key,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined})
 if(!r.ok)throw Error((await r.json()).detail||'操作未完成')
 return blob?r.blob():r.json()
}
window.addEventListener('unhandledrejection',e=>toast(e.reason.message||String(e.reason)))
function clean(){return !dirty||confirm('还有未保存的修订，放弃这些修改？')}
function reset(){
 if($('sampleAudio'))$('sampleAudio').pause()
 page++;dirty=false;clearTimeout(timer);player?.pause();player=null;current=null;selected=null;continuous=false;kind='vox';filters=['','',''];main.scrollTop=0
}
function mode(){
 const roles=document.querySelector('input[name=mode]:checked').value==='roles'
 $('roles').hidden=!roles
 const sep=$('separator').value
 $('separator').disabled=$('clean').checked
 $('modelHint').textContent=$('clean').checked?'已跳过分离，直接使用原音轨。':!system?.paths[sep]?'请先到首页下载或导入 '+names[sep]+'。':note[sep]
 $('modelHint').classList.toggle('missing',!$('clean').checked&&!system?.paths[sep])
 for(const el of document.querySelectorAll('.subopt'))el.hidden=!roles
 $('asr').disabled=$('japanese').checked
 $('optlabel').textContent=[$('device').selectedOptions[0].textContent,+$('start').value+' s 起',+$('length').value?$('length').value+' s':'到结尾',$('clean').checked?'跳过分离':''].filter(Boolean).join(' · ')
}
function config(){
 const c={...processingOptions,source,draft,mode:document.querySelector('input[name=mode]:checked').value,track:+$('track').value}
 for(const k of ['name','style','device','sub','refs','separator'])c[k]=$(k).value.trim().replace(/^"|"$/g,'')
 for(const k of ['clean','asr','japanese'])c[k]=$(k).checked
 for(const k of ['start','length','offset'])c[k]=+$(k).value
 return c
}
async function setSource(path,cfg,existing=false){
 if(!path)return
 const id=page,meta=existing?await api('probe',{source:path}):await api('drafts',{...config(),...cfg,source:path,name:cfg?.name||'',track:cfg?.track||0})
 if(id!==page)return
 if(!existing) draft=meta.uid
 source=path;sidebar()
 $('filename').textContent=path.split(/[\\/]/).pop()
 $('filepath').textContent=path
 $('duration').textContent=time(meta.duration)+'　·　'+meta.tracks.length+' 条音轨'
 $('details').hidden=false;$('sampleAudio').hidden=true;$('sampleAudio').pause();$('sampleAudio').removeAttribute('src')
 $('track').innerHTML=meta.tracks.map((v,i)=>'<option value="'+i+'">'+esc(v)+'</option>').join('')
 $('track').value=cfg?.track||0
 $('name').value=cfg?.name||meta.name
}
async function form(cfg,uid=null){
 await prefQueue
 if(!system||system.transfer?.state==='running'){
   const stamp=page,info=await api('info')
   if(stamp!==page)return
   system=info
 }
 reset();modulePage('extract');draft=uid;sidebar();source='';main.replaceChildren($('form').content.cloneNode(true))
 $('stripe').innerHTML=Array.from({length:105},(_,i)=>{
 const h=(4+Math.abs(Math.sin(i*.073)**3)*34)*(.42+.58*Math.sin(i*i*2.5)**2)
 return '<path stroke="currentColor" stroke-width="2.3" stroke-linecap="round" d="M'+(5*i)+' '+(45-h)+'v'+2*h+'"/>'
 }).join('')
 $('pick').onclick=async()=>setSource(await api('choose',{kind:'source'}))
 for(const b of document.querySelectorAll('[data-pick]')) b.onclick=async()=>{
 const k=b.dataset.pick,v=await api('choose',{kind:k});if(v&&$(k))$(k).value=v
 }
 $('sample').onclick=async()=>{
 const a=$('sampleAudio');a.src=URL.createObjectURL(await api('preview',config(),true));a.hidden=false;listen(a)
 }
 $('run').onclick=async()=>{
 if(!source)return toast('请先选择音视频文件')
 $('sampleAudio').pause()
 $('run').textContent='正在检查文件…'
 $('run').disabled=true
 try{const j=await api('projects',config());await openJob(j.uid)}
 finally{if($('run')){$('run').disabled=false;$('run').textContent='开始处理　→'}}
 }
 main.oninput=mode
 const defaults=cfg||system?.general||{}
 $('separator').innerHTML=separators.map(k=>'<option value="'+k+'">'+names[k]+(system?.paths[k]?'':'（未配置）')+'</option>').join('')
 $('separator').value=defaults.separator||'ht'
 processingOptions={shifts:defaults.shifts??1,batch:defaults.batch??6,speech:defaults.speech??.35}
 if(!cfg&&defaults.mode){
   document.querySelector('input[value="'+defaults.mode+'"]').checked=true
   for(const k of ['style','device'])$(k).value=defaults[k]
   for(const k of ['asr','clean'])$(k).checked=defaults[k]
 }
 if(cfg){
 document.querySelector('input[value="'+cfg.mode+'"]').checked=true
 for(const k of ['style','device','sub','refs','start','length','offset'])$(k).value=cfg[k]
 for(const k of ['asr','japanese','clean'])$(k).checked=cfg[k]
 await setSource(cfg.source,cfg,!!uid)
 }
 mode()
}
const endpoint=(suffix='')=>'projects/'+current.uid+suffix
async function openJob(uid){
 reset();modulePage('extract');draft=null;main.oninput=null
 const id=page,job=await api('projects/'+uid)
 if(id!==page)return
 if(job.status.state==='draft')return form(job.cfg,job.uid)
 current=job;sidebar();showJob()
}
function showJob(){
 const j=current,c=j.cfg,st=j.status,running=st.state==='running',rows=j.rows?.length
 main.innerHTML='<header><div><h1 title="'+esc(c.name)+'">'+esc(c.name)+'</h1><p>'+ (c.mode==='track'?'整轨人声':'角色切句')+' · '+(c.clean?'跳过分离':names[c.separator||'ht'])+' · 音轨 '+(c.track+1)+' · '+time(c.start)+' 起'+(j.media?' · '+time(j.media.duration):'')+'</p></div><div class="actions"><button id="folder">项目目录</button><button id="reuse">复用参数</button></div></header>'
 if(running||st.state==='error')main.insertAdjacentHTML('beforeend','<section class="panel"><div class="sectionhead"><b id="msg">'+esc(st.msg)+'</b>'+(running?'<button id="stop">停止处理</button>':'<span class="warning">处理已中断</span>')+'</div>'+(running?'<progress id="progress" value="'+st.percent+'" max="100"></progress><p>处理时请保持应用开启。</p>':'<p>可在项目目录查看 worker.log，或复用参数重新处理。</p>')+'</section>')
 $('folder').onclick=()=>api(endpoint('/folder'),{})
 $('reuse').onclick=()=>{if(clean())form(c)}
 if(running){
 $('stop').onclick=async()=>{if(confirm('停止当前任务？已保存的项目文件会保留。')){await api(endpoint('/stop'),{});await openJob(j.uid)}}
 const id=page
 async function poll(){
 if(id!==page)return
 try{
 const s=(await api('projects')).find(p=>p.uid===j.uid).status
 if(id!==page)return
 if(s.state!=='running')return openJob(j.uid)
 $('msg').textContent=s.msg+'　'+s.percent+'%';$('progress').value=s.percent
 }finally{if(id===page)timer=setTimeout(poll,850)}
 }
 timer=setTimeout(poll,600);return
 }
 if(!j.media)return
 main.insertAdjacentHTML('beforeend','<div class="player"><div class="transport"><button id="play">▶ 播放</button><button id="vox" class="on">人声</button><button id="mix">原混音</button>'+(j.files.includes('music.wav')?'<button id="music">音乐</button><button id="sfx">音效</button>':'')+(rows?'<button id="prev">上一句</button><button id="next">下一句</button><button id="auto">连播</button>':'')+'<span id="clock"></span></div><canvas id="wave"></canvas><div class="line"><small id="from"></small><small>点击波形定位 · 原片时间</small><small id="to"></small></div></div>')
 if(rows)main.insertAdjacentHTML('beforeend','<div class="line stats"><small id="stats"></small><div class="actions"><button id="match">重新分析与比对</button>'+(j.export?'<button id="result">打开导出目录</button>':'')+'<button id="export" class="primary">导出素材</button></div></div><div class="review"><section class="panel"><div class="filters"><select id="role"></select><select id="group"><option value="">全部分组</option><option>待复核</option><option>训练候选</option><option>不导出</option><option>无自动警告</option></select><input type="search" id="search" placeholder="搜索字幕、日文、角色或编号"></div><div id="list"></div></section><section class="panel" id="editor"></section></div>')
 else main.insertAdjacentHTML('beforeend','<section class="panel"><b>人声音轨已保存</b><p>在项目目录打开 vox.wav 即可使用，mix.wav 保留原始混音。'+(j.files.includes('music.wav')?'音乐和音效分别保存在 music.wav 和 sfx.wav。':'')+'</p></section>')
 initPlayer()
 if(!rows){waveform(0,j.media.duration);return}
 for(const act of ['export','match'])$(act).onclick=async()=>{
 if(dirty)return toast('请先保存修订')
 if(act==='export'&&!j.rows.some(r=>r.group==='训练候选')&&!confirm('尚无人工确认的训练候选，只导出待复核音频和空训练清单？'))return
 const info=await api(endpoint('/'+act),{});await openJob(info.uid)
 }
 if(j.export){$('result').onclick=()=>api(endpoint('/result'),{});$('result').title=j.export.folder}
 for(const k of ['role','group','search'])$(k).oninput=()=>{filters=['role','group','search'].map(n=>$(n).value);listing()}
 listing();select(j.rows[0])
}
function listing(){
 const rows=current.rows,roles=[...new Set(rows.map(r=>r.role||'未标角色'))]
 const accepted=rows.filter(r=>r.group==='训练候选').length
 $('role').innerHTML='<option value="">全部角色</option>'+roles.map(v=>'<option>'+esc(v)+'</option>').join('')
 if(!roles.includes(filters[0]))filters[0]=''
 $('role').value=filters[0]
 const [role,g,q]=filters
 view=rows.filter(r=>(!role||(r.role||'未标角色')===role)&&(!g||r.group===g||g==='无自动警告'&&!r.why.length)&&[r.text,r.sub,r.role,r.id,r.note].join(' ').includes(q))
 $('stats').textContent='显示 '+view.length+' / '+rows.length+' 句　·　训练候选 '+accepted
 $('list').innerHTML=view.map(r=>'<button data-row="'+r.id+'" class="row '+(selected?.id===r.id?'active':'')+'"><em class="'+(r.group==='训练候选'?'ok':'')+'">'+r.group+'</em><b>'+esc(r.role||'未标角色')+'</b><small>#'+r.id+' · '+time(r.start+current.cfg.start)+'</small><div>'+esc(r.text||r.sub||'未转写')+'</div></button>').join('')||'<p>没有匹配的片段</p>'
 for(const b of $('list').children)if(b.dataset.row)b.onclick=()=>{if(clean())select(view.find(r=>r.id===+b.dataset.row),true)}
}
function select(r,play=false){
 if(!r)return
 player.pause();dirty=false;selected=r
 document.querySelector('.row.active')?.classList.remove('active')
 const btn=document.querySelector('[data-row="'+r.id+'"]')
 btn?.classList.add('active');btn?.scrollIntoView({block:'nearest'})
 $('editor').innerHTML='<div class="sectionhead"><b>片段 #'+r.id+'</b><small>有效语音 '+r.speech+' s　边界 '+r.edges.join(' / ')+' dB</small></div>'+
 '<div class="grid"><label>开始（原片秒）<input id="l" type="number" step=".01"></label><label>结束（原片秒）<input id="r" type="number" step=".01"></label></div>'+
 '<p>字幕　'+esc(r.sub||'无')+'</p><label>日文台词<textarea id="text" rows="2"></textarea></label>'+
 (r.asr?'<p>机器初稿　'+esc(r.asr[0])+'</p>':'')+
 '<div class="grid"><label>角色<input id="speaker" list="speakers" placeholder="输入角色名"></label><label>分组<select id="decision"><option value="review">待复核</option><option value="accept">确认用于训练</option><option value="skip">不导出</option></select></label></div><datalist id="speakers">'+[...new Set(current.rows.map(v=>v.role).filter(Boolean))].map(s=>'<option>'+esc(s)+'</option>').join('')+'</datalist>'+
 '<div class="checks"><label><input type="checkbox" id="overlap">多人重叠</label><label><input type="checkbox" id="reference">作为角色参考句</label></div>'+
 '<label><input id="note" placeholder="备注，如病中声线、背景音"></label>'+
 (r.votes||[]).map((v,i)=>'<p>'+(i?'CAM++':'ERes2Net')+'　'+esc(v.role)+' · 相似度 '+v.score+' · 分差 '+v.gap+'<br>首尾　'+esc(v.ends.join(' / '))+'</p>').join('')+
 (r.why.length?'<p class="warning">'+esc(r.why.join(' · '))+'</p>':'<p>自动检查通过，请复听音质与角色。</p>')+
 '<div class="actions"><button id="save" class="primary">保存修订</button><button id="advance">保存并下一句</button><button id="copy">另存新句</button></div>'
 for(const [k,v] of Object.entries({l:(r.start+current.cfg.start).toFixed(2),r:(r.end+current.cfg.start).toFixed(2),speaker:r.role,text:r.text,note:r.note,decision:r.decision}))$(k).value=v
 for(const k of ['overlap','reference'])$(k).checked=r[k]
 $('editor').oninput=()=>{dirty=true;$('save').textContent='保存修订 *'}
 for(const k of ['l','r'])$(k).onchange=()=>{let [a,b]=bounds();if(a>=0&&b>a&&b<=current.media.duration){player.pause();player.currentTime=a;waveform(a,b);$('decision').value='review'}}
 $('overlap').onchange=()=>{if($('overlap').checked){$('decision').value='review';$('reference').checked=false}}
 $('save').onclick=()=>saveRow(false,false)
 $('advance').onclick=()=>saveRow(true,false)
 $('copy').onclick=()=>saveRow(false,true)
 player.currentTime=r.start;waveform(r.start,r.end);if(play)listen(player)
}
async function saveRow(advance,duplicate){
 const [start,end]=bounds(),next=view[view.indexOf(selected)+1]
 const payload={id:selected.id,start,end,role:$('speaker').value,text:$('text').value,note:$('note').value,decision:duplicate?'review':$('decision').value,overlap:$('overlap').checked,reference:$('reference').checked,duplicate}
 if(!Number.isFinite(start)||!Number.isFinite(end)||!$('l').value||!$('r').value)return toast('请填写起止时间')
 const result=await api(endpoint('/save'),payload)
 current.rows=result.rows;listing();select(result.rows.find(r=>r.id===(advance&&next?next.id:result.id)),advance&&!!next);toast('修订已保存')
}
function bounds(){return selected?[+$('l').value-current.cfg.start,+$('r').value-current.cfg.start]:[0,current.media.duration]}
function trackURL(){return '/api/'+endpoint('/audio')+'?kind='+kind+'&key='+encodeURIComponent(key)}
function step(n,play=true){
 if(!clean())return
 const i=view.indexOf(selected),next=view[i<0?0:i+n]
 if(next)select(next,play);else{continuous=false;$('auto').classList.remove('on');toast('已到列表边界')}
}
function initPlayer(){
 const a=player=new Audio(trackURL());a.preload='auto'
 $('play').onclick=()=>{
 if(!a.paused)return a.pause()
 const [l,r]=bounds()
 if(a.currentTime<l||a.currentTime>=r-.02)a.currentTime=l
 listen(a)
 }
 function tick(){
 if(a!==player||a.paused)return
 const end=bounds()[1]
 draw()
 if(a.currentTime>=end){a.pause();if(continuous&&!dirty)step(1);return}
 requestAnimationFrame(tick)
 }
 a.onplay=()=>{if(a===player){$('play').textContent='Ⅱ 暂停';tick()}}
 a.onpause=()=>{if(a===player)$('play').textContent='▶ 播放'}
 a.onended=()=>{if(a===player&&continuous&&!dirty)step(1)}
 a.onseeked=()=>{if(a===player)draw()}
 for(const k of ['mix','vox','music','sfx'])if($(k))$(k).onclick=()=>{
 if(k===kind)return
 const pos=a.currentTime,was=!a.paused
 $(kind).classList.remove('on');kind=k;$(k).classList.add('on')
 a.src=trackURL();a.currentTime=pos;if(was)listen(a)
 waveform(...range)
 }
 $('wave').onclick=e=>{const t=range[0]+e.offsetX/e.target.clientWidth*(range[1]-range[0]);a.currentTime=t;draw()}
 if($('prev')){
 $('prev').onclick=()=>step(-1);$('next').onclick=()=>step(1)
 $('auto').onclick=()=>{continuous=!continuous;$('auto').classList.toggle('on',continuous);if(continuous&&a.paused)$('play').click()}
 }
}
async function waveform(start,end){
 const marker=range=[start,end],id=page
 $('from').textContent=time(start+current.cfg.start);$('to').textContent=time(end+current.cfg.start)
 const values=await api(endpoint('/peaks')+'?kind='+kind+'&start='+start+'&end='+end)
 if(id===page&&marker===range){peaks=values;draw()}
}
function draw(){
 const c=$('wave');if(!c||!player)return
 const t=player.currentTime
 $('clock').textContent=time(current.cfg.start+t)
 const w=c.width=c.clientWidth*2,h=c.height=c.clientHeight*2,ctx=c.getContext('2d'),pos=w*(t-range[0])/(range[1]-range[0])
 let scale=h*.48/Math.max(.01,...peaks)
 peaks.forEach((v,i)=>{let x=i*w/peaks.length,y=Math.max(1.5,v*scale);ctx.fillStyle=x<pos?'#83eac0':'#679d91';ctx.fillRect(x,h/2-y,Math.max(1,w/peaks.length-1),2*y)})
 ctx.fillStyle='#ffc579';ctx.fillRect(pos,0,3,h)
}
window.onresize=draw
window.onkeydown=e=>{if(e.code==='Space'&&player&&!$('info').open&&!e.target.matches('input,select,textarea,button')){e.preventDefault();$('play').click()}}