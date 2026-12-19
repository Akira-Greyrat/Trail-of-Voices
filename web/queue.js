'use strict'
// One monitor for the window. Switching modules never restarts or pauses the queue.
const speechQueue=(()=>{
 const panel=$('queuePanel'),chip=$('queueChip'),list=$('queueList'),now=$('queueNow')
 let version=0,timer,view=null,sending=false,lastList='',lastCurrent=''
 function row(job,kind){
   const running=kind==='running',pending=kind==='waiting',bad=kind==='error'
   const label=running?'生成中':pending?'等待中':bad?'失败':kind==='done'?'已完成':'已取消'
   return `<div class="queueRow ${kind}">
    <div><b title="${esc(job.text)}">${esc(job.text)}</b>
     <small>${esc(job.voiceName)} · ${esc(job.model)} · ${job.steps} 步</small>
     ${bad?'<small class="queueError">'+esc(job.msg)+'</small>':''}
    </div>
    <span>${label}</span>
    ${running||pending?'<button class="plain" data-cancel="'+esc(job.id)+'" aria-label="取消任务 '+esc(job.text)+'">取消</button>':''}
    ${running?'<div class="queueDetail"><small></small><voice-control id="queueProgress"></voice-control></div>':''}
   </div>`
 }
 function display(state){
   const count=(state.waiting||0)+Number(generating)
   $('queueCount').textContent=count
   chip.classList.toggle('busy',generating)
   $('queueMeter').hidden=!generating
   $('queueMeter').firstChild.style.width=(state.percent||0)+'%'
   $('queueMeter').classList.toggle('loading',state.percent==null)
   if(!panel.matches(':popover-open'))return
   $('queueSummary').textContent=generating?'正在生成 1 条 · 等待 '+(state.waiting||0)+' 条':'暂无进行中的任务'
   $('queueCancelAll').hidden=!generating
   const current=generating?state.id:''
   if(current!==lastCurrent){
     now.innerHTML=generating?row(state,'running'):''
     lastCurrent=current
   }
   if(generating){
     now.querySelector('.queueDetail small').textContent=state.msg
     now.querySelector('button').disabled=!!state.cancelling
     VoiceUI.progress($('queueProgress'),state.percent,state.msg)
   }
   if(!state.pending)return
   const token=JSON.stringify([state.pending.map(j=>j.id),state.recent.map(j=>j.id)])
   if(lastList===token)return
   lastList=token
   list.innerHTML=state.pending.map(j=>row(j,'waiting')).join('')+
     (state.recent.length?'<div class="queueSection">本次运行 · 最近任务</div>'+state.recent.map(j=>row(j,j.state)).join(''):'')+
     (!count&&!state.recent.length?'<div class="queueEmpty">'+icon('speak')+'<b>队列为空</b><small>在生成页提交台词后，可在这里查看进度和取消任务。</small></div>':'')
 }
 function buttonLabel(){
   const b=$('synthesize')
   if(!b)return
   const batch=$('batchSpeech').getAttribute('aria-pressed')==='true'
   const label=generating?(batch?'批量加入队列':'加入队列'):(batch?'批量生成':'生成语音')
   if(b.lastChild.textContent!==label)b.lastChild.textContent=label
 }
 function render(state){
   const was=generating
   generating=state.state==='running'
   display(state)
   if(view?.stamp===page){
     const v=view.v
     ttsStatus(v)
     showResident(state)
     $('synthesize').disabled=sending||!v.ready
     buttonLabel()
     $('stopTts').hidden=!generating
     $('stopTts').disabled=!!state.cancelling
     $('stopTts').onclick=()=>cancel({id:state.id})
     $('synthProgress').hidden=!generating
     $('synthMessage').textContent=generating?state.msg+(state.waiting?' · 等待 '+state.waiting+' 条':'')+' · '+Math.max(0,Math.floor(Date.now()/1000-state.started))+' 秒':['error','stopped'].includes(state.state)?state.msg:''
     if(generating)VoiceUI.progress($('synthProgress'),state.percent,state.msg)
   }else if(was&&!generating){
     if(view&&(moduleId==='library'||(moduleId==='home'&&setupTab==='tts')))ttsStatus(view.v)
     activeTake=state.lastDone||activeTake
     toast(state.msg)
   }
 }
 async function history(state){
   if(view?.stamp!==page||!state.lastDone||view.last===state.lastDone)return
   const target=view,v=target.v
   const added=await tts('history?after='+encodeURIComponent(v.history[0]?.id||''))
   if(target!==view||view.stamp!==page)return
   view.last=state.lastDone
   const items=added.filter(x=>!v.history.some(y=>y.id===x.id))
   if(!items.length||!v.renderTakes)return
   v.history.unshift(...items)
   v.renderTakes()
   // Keep a playing take and the editor focus intact while other lines finish.
   if(!$('sampleAudio')||$('sampleAudio').paused)output(items[0])
 }
 function schedule(ms){
   clearTimeout(timer)
   timer=setTimeout(poll,ms)
 }
 async function poll(){
   clearTimeout(timer)
   const ticket=++version
   try{
     const state=await tts(panel.matches(':popover-open')?'task?details=true':'task')
     if(ticket!==version)return
     render(state)
     await history(state)
     if(ticket===version&&generating)schedule(400)
   }catch(err){
     if(ticket===version){schedule(1800);console.warn(err.message)}
   }
 }
 function attach(v){
   ++version
   clearTimeout(timer)
   view={v,stamp:page,last:v.task.lastDone}
   render(v.task)
   if(generating||panel.matches(':popover-open'))schedule(0)
 }
 async function submit(req){
   if(sending)return
   sending=true
   $('synthesize').disabled=true
   $('unloadTts').hidden=true
   try{
     const state=await tts('generate',req)
     ++version
     render(state)
     if(state.accepted?.length>1||state.waiting)toast('已加入 '+state.accepted.length+' 条台词，可在标题栏查看队列')
   }catch(err){toast(err.message)}
   finally{
     sending=false
     if(view?.stamp===page)$('synthesize').disabled=!view.v.ready
     schedule(0)
   }
 }
 async function cancel(req){
   const state=await tts('stop',req)
   ++version
   render(state)
   schedule(0)
 }
 panel.addEventListener('toggle',()=>{
   const open=panel.matches(':popover-open')
   chip.setAttribute('aria-expanded',String(open))
   if(open)poll()
 })
 panel.addEventListener('click',e=>{
   const b=e.target.closest('[data-cancel]')
   if(b)cancel({id:b.dataset.cancel})
 })
 $('queueCancelAll').onclick=()=>{if(confirm('停止当前生成并取消全部等待任务？已生成的音频会保留。'))cancel({all:true})}
 return {attach,submit,poll,buttonLabel}
})()