import {Fragment, useRef, useState, useEffect} from 'react'
import {createRoot} from 'react-dom/client'
import * as Select from '@radix-ui/react-select'
import * as Popover from '@radix-ui/react-popover'
import * as Checkbox from '@radix-ui/react-checkbox'
import * as Switch from '@radix-ui/react-switch'
import * as Slider from '@radix-ui/react-slider'
import * as Progress from '@radix-ui/react-progress'

// Each page owns its controls. Tear down portals and listeners as the page is replaced.
class VoiceControl extends HTMLElement {
  render(node) {
    this.root ??= createRoot(this)
    this.root.render(node)
  }
  disconnectedCallback() {
    this.root?.unmount()
    this.root = null
  }
}
customElements.define('voice-control', VoiceControl)

function Glyph({name}) {
  const d = {
    down: 'm5 9 7 7 7-7', check:'m4 12 5 5L20 6',
    user:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0',
    plus:'M5 12h14M12 5v14'
  }
  return <svg className="rxGlyph" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d[name]}/></svg>
}

const statusTone = {'待复核':'review','训练候选':'accept','确认用于训练':'accept','不导出':'skip'}
function Prefix({type,text,value}) {
  if(type==='accent')return <i aria-hidden="true" className="rxDot" data-accent={value}/>
  if(type==='role')return <Glyph name="user"/>
  if(type==='group'||type==='decision')return <i aria-hidden="true" className="rxDot" data-tone={statusTone[text]}/>
  return null
}

function Choice({field, label, type, options, current}) {
  // Use indices as Radix keys. The underlying filters may legitimately use an empty value.
  function choose(value) {
    field.selectedIndex=Number(value)
    field.dispatchEvent(new Event('input',{bubbles:true}))
    field.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const text=options[current]?.text||'请选择'
  return <Select.Root value={current<0?'':String(current)} disabled={field.disabled||!options.length} onValueChange={choose}>
    <Select.Trigger className="rxTrigger" id={type+'Trigger'} aria-label={label+'，'+text} title={text}>
      <Prefix type={type} text={text} value={options[current]?.value}/><span className="rxText">{text}</span>
      <Select.Icon asChild><span className="rxChevron"><Glyph name="down"/></span></Select.Icon>
    </Select.Trigger>
    <Select.Portal container={field.closest('dialog')||undefined}>
      <Select.Content className="rxMenu" position="popper" align="start" sideOffset={5} collisionPadding={10}
        aria-label={label} onKeyDown={e=>e.stopPropagation()}>
        <Select.Viewport className="rxViewport">
          {options.map(({text,disabled,value},i)=><Fragment key={value}>
            {i===1&&(type==='role'||type==='group')&&<Select.Separator className="rxDivider"/>}
            <Select.Item className="rxOption" value={String(i)} disabled={disabled} textValue={text}>
              <Prefix type={type} text={text} value={value}/>
              <Select.ItemText>{text}</Select.ItemText>
              <Select.ItemIndicator className="rxTick"><Glyph name="check"/></Select.ItemIndicator>
            </Select.Item>
          </Fragment>)}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}

// Keep a native value source for existing form validation and project serialization.
export function select(field) {
  let host=field.nextElementSibling
  if(!(host instanceof VoiceControl) || host.field!==field){
    host=document.createElement('voice-control')
    host.field=field
    host.type=field.id||field.dataset.pref
    const label=field.labels?.[0]
    host.label=field.getAttribute('aria-label')||label?.querySelector('span')?.textContent||
      label?.firstChild?.textContent?.trim()||'选择'
    if(label)label.htmlFor=host.type+'Trigger'
    field.hidden=true
    field.after(host)
    field.addEventListener('change',()=>{if(field.isConnected)select(field)})
  }
  host.render(<Choice field={field} type={host.type} label={host.label} current={field.selectedIndex}
    options={Array.from(field.options,o=>({value:o.value,text:o.text,disabled:o.disabled}))}/>)
}

function synced(field,update) {
  if(field.control)return field.control
  const host=document.createElement('voice-control')
  host.className='rxInline'
  field.control=host
  field.hidden=true
  field.after(host)
  field.addEventListener('change',()=>{if(field.isConnected)update(field)})
  return host
}

export function toggle(field) {
  const host=synced(field,toggle)
  const label=field.closest('label')
  const id=(field.id||field.dataset.pref)+'Toggle'
  label.htmlFor=id
  const properties={
    id,checked:field.checked,disabled:field.disabled,
    onCheckedChange:checked=>{
      field.checked=checked
      field.dispatchEvent(new Event('input',{bubbles:true}))
      field.dispatchEvent(new Event('change',{bubbles:true}))
    }
  }
  host.render(field.getAttribute('role')==='switch'
    ? <Switch.Root {...properties} className="rxSwitch"><Switch.Thumb className="rxKnob"/></Switch.Root>
    : <Checkbox.Root {...properties} className="rxCheck"><Checkbox.Indicator><Glyph name="check"/></Checkbox.Indicator></Checkbox.Root>)
}

export function volume(field) {
  const host=synced(field,volume)
  host.render(<Slider.Root className="rxVolume" value={[Number(field.value)]} min={0} max={100}
    onValueChange={([v])=>{field.value=v;field.dispatchEvent(new Event('input',{bubbles:true}))}}>
    <Slider.Track className="rxVolumeTrack"><Slider.Range className="rxVolumeRange"/></Slider.Track>
    <Slider.Thumb className="rxThumb" aria-label="音量" aria-valuetext={field.value+'%'}/>
  </Slider.Root>)
}

export function enhance(container) {
  container.querySelectorAll('select:not([aria-hidden],voice-control *)').forEach(select)
  container.querySelectorAll('input[type=checkbox]:not([aria-hidden],voice-control *)').forEach(toggle)
}

function Speaker({names,initial,onPick}) {
  const input=useRef(null),anchor=useRef(null)
  const [open,setOpen]=useState(false)
  const [text,setText]=useState(initial??'')
  const [query,setQuery]=useState('')
  const [active,setActive]=useState(-1)
  const matches=names.filter(s=>s.toLowerCase().includes(query.trim().toLowerCase()))
  const add=query.trim()&&!names.includes(query.trim())
  const options=add?[...matches,query.trim()]:matches
  function show(){
    setQuery('');setActive(-1);setOpen(true)
  }
  function pick(value){
    if(value!==text)onPick()
    setText(value);setOpen(false)
    input.current.focus({preventScroll:true})
  }
  function keys(e){
    if(e.nativeEvent.isComposing||e.keyCode===229)return
    if(e.key==='Escape'||e.key==='Tab'){setOpen(false);return}
    if(e.key==='Enter'&&open){
      e.preventDefault()
      if(active>=0&&options[active])pick(options[active])
      else setOpen(false)
    }
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault()
      const count=open?options.length:names.length
      if(!open)show()
      const index=open?active:-1
      if(count)setActive(e.key==='ArrowDown'?(index+1)%count:index<=0?count-1:index-1)
    }
  }
  useEffect(()=>{
    if(open&&active>=0)document.getElementById('voiceOption'+active)?.scrollIntoView({block:'nearest'})
  },[active,open])
  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Anchor asChild>
      <div ref={anchor} className="rxSpeaker" data-open={open}>
        <Glyph name="user"/>
        <input ref={input} id="speaker" value={text} placeholder="输入或选择角色" autoComplete="off"
          role="combobox" aria-autocomplete="list" aria-expanded={open}
          aria-controls={open?'voiceOptions':undefined}
          aria-activedescendant={open&&active>=0?'voiceOption'+active:undefined}
          onClick={()=>{if(!open)show()}} onKeyDown={keys}
          onChange={e=>{setText(e.target.value);setQuery(e.target.value);setActive(-1);setOpen(true)}}/>
        <button type="button" className="rxChevron" aria-label={open?"收起角色列表":"展开角色列表"} aria-expanded={open} tabIndex={-1}
          onMouseDown={e=>e.preventDefault()} onClick={()=>{input.current.focus();if(open)setOpen(false);else show()}}>
          <Glyph name="down"/>
        </button>
      </div>
    </Popover.Anchor>
    <Popover.Portal>
      <Popover.Content className="rxMenu rxNames" align="start" sideOffset={5} collisionPadding={10}
        aria-label="角色建议" onOpenAutoFocus={e=>e.preventDefault()} onCloseAutoFocus={e=>e.preventDefault()}
        onInteractOutside={e=>{if(anchor.current?.contains(e.target))e.preventDefault()}}>
        <div className="rxViewport" role="listbox" id="voiceOptions" aria-label="角色列表">
          {options.length===0&&<div className="rxEmpty">输入角色名，保存后可再次选用</div>}
          {options.map((name,i)=><div role="option" className="rxOption" id={'voiceOption'+i} key={name}
            data-highlighted={active===i?'':undefined} aria-selected={name===text&&i<matches.length}
            onPointerMove={()=>setActive(i)} onMouseDown={e=>e.preventDefault()} onClick={()=>pick(name)}>
            <Glyph name={i===matches.length?'plus':'user'}/>
            <span>{i===matches.length?'使用新角色「'+name+'」':name}</span>
            {name===text&&i<matches.length&&<span className="rxTick"><Glyph name="check"/></span>}
          </div>)}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
export function speaker(host,initial,names,onPick) {
  host.render(<Speaker initial={initial} names={names} onPick={onPick}/>)
}

export function progress(host,percent,label) {
  const value=Number.isFinite(percent)?Math.max(0,Math.min(100,percent)):null
  host.render(<div className="rxProgressLine">
    <Progress.Root aria-label={label} value={value} className="rxTrack">
      <Progress.Indicator className="rxBar" style={value===null?{}:{transform:'translateX('+(value-100)+'%)'}}/>
    </Progress.Root>
    {value!==null&&<span className="rxPercent">{Math.floor(value)}%</span>}
  </div>)
}