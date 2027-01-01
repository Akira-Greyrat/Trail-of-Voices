/* 北岭巡检 · endfield-splash.js, adapted for Trail of Voices. AGPL-3.0, see LICENSE. */
export const duration = 4500;
const tau = 2 * Math.PI;
const clamp = n => Math.min(1, Math.max(0, n));
const out = n => 1 - (1 - n) ** 3;
const ease = n => n * n * (3 - 2 * n);
const noise = n => {
  const x = Math.sin(n * 738.91 + 2.1) * 20972;
  return x - Math.floor(x);
};
const white = '#f5f5ee';
const mono = 'Consolas, "Liberation Mono", monospace';
const sans = '"Segoe UI", "Microsoft YaHei UI", sans-serif';
const badge = new Path2D('M0 56 30 0H48L18 56ZM26 56 56 0H80L72 14H64L42 56ZM50 56 62 34 76 56Z');
const skyCache=new WeakMap();
function sky(canvas) {
  const {width:w,height:h}=canvas;
  const cached=skyCache.get(canvas);
  if(cached && cached.width===w && cached.height===h) return cached;
  const layer=document.createElement('canvas');
  // The soft luminance gradient contains no high-frequency geometry.
  layer.width=Math.ceil(w/4);layer.height=Math.ceil(h/4);
  const g=layer.getContext('2d');
  const x=layer.width/2,y=layer.height*.461;
  const light=g.createRadialGradient(x,y,0,x,y,Math.hypot(layer.width,layer.height)*.57);
  light.addColorStop(0,'#262b2b');light.addColorStop(.63,'#15191a');light.addColorStop(1,'#090b0c');
  g.fillStyle=light;g.fillRect(0,0,layer.width,layer.height);
  skyCache.set(canvas,{width:w,height:h,layer});
  return skyCache.get(canvas);
}

export function draw(canvas, progress, logo, accent) {
  const ctx = canvas.getContext('2d');
  const t = duration * clamp(progress);
  const phase = (a,b) => clamp((t-a)/(b-a));
  const w = canvas.width, h = canvas.height;
  const unit = Math.min(w/1280, h/720);
  const narrow = w/h < 1.1;
  const px = Math.max(unit, Math.min(w/406,h/500));
  const cx = w/2, cy = h*.461;
  const key = accent || '#fffa00';
  const edge = Math.min(w,h)*.061;
  const exit = phase(3680,4500);
  const lock = out(phase(70,1020));
  const expand = ease(phase(1420,2120));
  const title = out(phase(1690,2600));
  const sweep = ease(phase(220,2360));
  ctx.clearRect(0,0,w,h);
  if (t>=duration) return;
  function rect(x,y,width,height,color,alpha=1) {
    ctx.globalAlpha=clamp(alpha); ctx.fillStyle=color; ctx.fillRect(x,y,width,height);
  }
  function line(x,y,X,Y,color,alpha=1,size=unit) {
    ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(X,Y);
    ctx.lineWidth=size;ctx.globalAlpha=clamp(alpha);ctx.strokeStyle=color;ctx.stroke();
  }
  function label(text,x,y,size,color,align='left',alpha=1,font=mono,weight=600) {
    ctx.font=weight+' '+size+'px '+font;
    ctx.textAlign=align;ctx.textBaseline='middle';ctx.globalAlpha=clamp(alpha);
    ctx.fillStyle=color;ctx.fillText(text,x,y);
  }
  function plus(x,y,r,color,alpha=1) {
    line(x-r,y,x+r,y,color,alpha,1.15*px);
    line(x,y-r,x,y+r,color,alpha,1.15*px);
  }
  function arc(r,start,end,color,alpha,size) {
    ctx.beginPath();ctx.arc(0,0,r,start*tau,end*tau);
    ctx.globalAlpha=clamp(alpha);ctx.strokeStyle=color;ctx.lineWidth=size;ctx.stroke();
  }

  // Distance along the normal of two slanted aperture blades.
  const spread = (w*.5+h*.148+30*px) * (exit<.5 ? 4*exit**3 : 1-4*(1-exit)**3);
  const blade = x => {
    const s = h*.148;
    ctx.moveTo(x+s,0);ctx.lineTo(x-s,h);
  };
  ctx.save();
  if (exit>0) {
    ctx.beginPath();ctx.rect(0,0,w,h);
    blade(cx-spread);ctx.lineTo(cx+spread-h*.148,h);ctx.lineTo(cx+spread+h*.148,0);
    ctx.closePath();ctx.clip('evenodd');
  }

  ctx.globalAlpha=1;ctx.drawImage(sky(canvas).layer,0,0,w,h);
  const grid = (narrow?90:80)*px;
  for(let x=cx%grid;x<w;x+=grid) line(x,0,x,h,white,.035,px*.75);
  for(let y=cy%grid;y<h;y+=grid) line(0,y,w,y,white,.035,px*.75);
  for(let i=0;i<125;i++) {
    const x=w*noise(i), y=h*((noise(i+211)+1-t*.000018*(1+noise(i+22)))%1);
    const a=.08+.25*(.5+.5*Math.sin(i+t*.004));
    if(i%11===0) plus(x,y,2.8*px,white,a);
    else rect(x,y,1.4*px,1.4*px,white,a);
  }

  // Project the terrain from front to back. Intersect each profile with
  // the running skyline so buried segments never enter the stroke paths.
  const rise=out(phase(0,1370));
  const scan=sweep*1.35-.18;
  const layers=narrow?50:66, cols=narrow?112:180;
  const skyline=new Float32Array(cols+1).fill(h+1);
  const wires=Array.from({length:6},()=>new Path2D());
  const step=w/cols;
  for(let row=layers;row>=0;row--) {
    const z=row/layers, near=.56+.44*z;
    const depth=1/(1.63-.77*z);
    const v=z*.92+t*.000024;
    const base=h*(.622+.49*(depth-.61));
    const lit=Math.max(0,1-Math.abs(z-scan)*21);
    const path=wires[lit>.64?5:lit>.2?4:(row%5===0?2:0)+(z>.52?1:0)];
    let lastY=0,lastGap=0;
    const ridge=(x,a,b,s)=>Math.exp(-((x-a)**2+(v-b)**2)*s);
    for(let j=0;j<=cols;j++) {
      const x=(j/cols-.5)*1.7/depth+t*.000008;
      const peaks=1.06*ridge(x,-.63,.31,11)+.84*ridge(x,.59,.18,14)+.97*ridge(x,.43,.68,16)+.69*ridge(x,-.43,.81,18);
      const wave=Math.sin(16*x+7*v)*.107+Math.sin(23*x-14*v)*.074+Math.cos(45*x+12*v)*.041
        +Math.sin(75*x-32*v)*.021+Math.sin(154*x+33*v)*.011;
      const y=base+h*.35*(1-rise)-h*(narrow?.22:.324)*(peaks*(.88+wave)+wave*.33)*near;
      const gap=skyline[j]-y;
      if(j===0 && gap>0) path.moveTo(0,y);
      if(j>0 && (lastGap>0)!==(gap>0)) {
        const f=lastGap/(lastGap-gap);
        const ix=(j-1+f)*step,iy=lastY+(y-lastY)*f;
        if(gap>0)path.moveTo(ix,iy);else path.lineTo(ix,iy);
      }
      if(gap>0) {
        if(j>0)path.lineTo(j*step,y);
        skyline[j]=y;
      }
      lastY=y;lastGap=gap;
    }
  }
  ctx.beginPath();ctx.moveTo(0,h);
  for(let j=0;j<=cols;j++)ctx.lineTo(j*step,skyline[j]);
  ctx.lineTo(w,h);ctx.fillStyle='#101415';ctx.globalAlpha=1;ctx.fill();
  wires.forEach((path,i)=>{
    ctx.lineWidth=(i>=4?1.75:i>=2?1.14:.83)*px;
    ctx.globalAlpha=[.21,.32,.41,.52,.56,.97][i]*rise;
    ctx.strokeStyle=i>=4?key:'#b6c2bf';ctx.stroke(path);
  });
  const shade=ctx.createLinearGradient(0,h*.66,0,h);
  shade.addColorStop(0,'rgba(9,11,12,0)');shade.addColorStop(1,'rgba(9,11,12,.96)');
  rect(0,h*.66,w,h*.34,shade);
  const veil=ctx.createRadialGradient(cx,cy,0,cx,cy,w*.38);
  veil.addColorStop(0,'rgba(14,17,18,.96)');veil.addColorStop(.54,'rgba(14,17,18,.68)');
  veil.addColorStop(1,'rgba(14,17,18,0)');
  if(title>0)rect(.12*w,Math.max(0,cy-.38*w),.76*w,.76*w,veil,title);

  // Sight, indexing wheel and closing brackets.
  const scale=narrow?Math.min(w/650,h/710):unit;
  ctx.save();ctx.translate(cx,cy);ctx.scale(scale,scale);
  const ring=out(phase(0,720))*(1-expand*.85)*(1-phase(3240,3740));
  const r=226-68*lock+115*expand;
  const turn=.23*(1-lock)+.09*expand;
  const a=-.25+turn;
  arc(r,a,a+phase(0,805),white,.36*ring,.9);
  arc(r-27,0,1,white,.2*ring,.8);
  arc(r+18,a,a+phase(260,1500),key,.87*ring,2.4);
  for(let i=0;i<120;i++) {
    const large=i%10===0;
    const angle=tau*(a+i/120);
    const X=Math.cos(angle),Y=Math.sin(angle),len=large?14:i%5===0?9:4;
    line(X*(r-6),Y*(r-6),X*(r-6-len),Y*(r-6-len),large?key:white,ring*(large?.9:.52),large?2:1);
  }
  for(let i=0;i<4;i++){
    const th=i*.25+.035-turn;
    arc(r-36,th,th+.18,white,ring*.66,2);
  }
  const focus=out(phase(0,560))*(1-expand);
  for(const d of [-1,1]){
    const q=91+280*(1-lock);
    line(d*(r+35),0,d*540,0,white,.23*focus,1);
    for(const dy of [-1,1]) {
      line(d*q,dy*q,d*(q-18),dy*q,key,focus,3);
      line(d*q,dy*q,d*q,dy*(q-18),key,focus,3);
    }
    for(let i=0;i<10;i++)rect(d*(r+65+22*i),-3,1,6,white,focus*.63);
  }
  ctx.save();
  const iconScale=(.42+out(phase(0,910))*1.06)*(1-.54*expand);
  ctx.translate(0,-113*expand);
  ctx.scale(iconScale,iconScale);ctx.translate(-40,-28);
  ctx.globalAlpha=1;ctx.fillStyle=key;
  ctx.shadowColor=key;ctx.shadowBlur=scale*14*Math.sin(Math.PI*phase(875,1460));ctx.fill(badge);
  ctx.restore();
  // Reveal the four characters and the English plate in the supplied 176 × 32 wordmark.
  const caption='VOICE STUDIO';
  const wordScale=narrow?2.7:3.8;
  const cuts=[0,32,64,97,130,176];
  ctx.save();ctx.scale(wordScale,wordScale);
  if(t>=2670) {
    ctx.globalAlpha=1;
    ctx.drawImage(logo,-88,-16,176,32);
  } else for(let i=0;i<cuts.length-1;i++) {
    const start=1590+i*145;
    const p=out(phase(start,start+500));
    if(!p)continue;
    ctx.save();
    const left=cuts[i]-88, top=16-32*p, width=cuts[i+1]-cuts[i];
    ctx.beginPath();ctx.rect(left,top,width,32*p);ctx.clip();
    ctx.globalAlpha=p;
    ctx.drawImage(logo,-88+8*(1-p),-16,176,32);
    if(p<1)rect(left,top,width,1.2,key,1);
    ctx.restore();
  }
  ctx.restore();
  const sub=out(phase(2190,2920));
  const lower=narrow?102:124;
  ctx.save();ctx.translate(0,lower+14*(1-sub));
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.font='700 '+(narrow?32:23)+'px '+sans;
  ctx.fillStyle=white;ctx.globalAlpha=sub;
  if ('letterSpacing' in ctx) ctx.letterSpacing=(narrow?10:12)+'px';
  ctx.fillText(caption,5,0,330);
  ctx.restore();
  for(const d of [-1,1]) {
    const end=narrow?246:343;
    const x=d*end, y=lower;
    line(x,y,x-d*(end-179)*sub,y,white,sub*.64,1);
    rect(x-3,y-3,6,6,key,sub);
    plus(d*(end+32+72*(1-title)),0,7,key,title);
  }
  ctx.restore();

  // Small registration marks remain fixed while the center resolves.
  const hud=out(phase(0,530));
  const fx=edge, fy=edge;
  const size=px*12;
  const stage=t<750?0:t<1670?1:t<2740?2:3;
  const abbr=t>=3640?'READY':['INDEX','SCAN','ASSEMBLY','ALIGN'][stage];
  const top=fy+8*px;
  for(let n=0;n<3;n++) {
    ctx.save();ctx.translate(fx+(5+n*7)*px,top-7*px);ctx.transform(1,0,-.32,1,0,0);
    rect(0,0,4*px,14*px,key,hud);ctx.restore();
  }
  label(narrow?'TV   /   01':'TRAIL OF VOICES    /    01',fx+36*px,top,size,white,'left',hud);
  if(!narrow) {
    label('N',cx,top,size,white,'center',hud);
    for(let i=-20;i<=20;i++) {
      if(!i) continue;
      const x=cx+i*10*unit;
      line(x,top-4*unit,x,top+(i%5===0?7:0)*unit,white,hud*(.65-Math.abs(i)*.025),unit);
    }
  }
  const bottom=h-fy;
  const pct=clamp(t/3640);
  const ticks=Math.floor((w-2*fx)/(7*px));
  for(let i=0;i<ticks;i++) {
    const x=fx+i*(w-2*fx)/ticks;
    const v=i/ticks, active=v<pct;
    const ht=(i%10===0?11:6)*px;
    rect(x,bottom-ht,Math.max(1.1,2.5*px),ht,active?key:white,hud*(active?.94:.24));
  }
  label('0'+(stage+1)+'   /   '+abbr,fx,bottom-33*px,size,white,'left',hud);
  label((Math.floor(pct*100)+'').padStart(3,'0')+' %',w-fx,bottom-34*px,px*19,key,'right',hud);
  if(!narrow) {
    const centers=['01','02','03','04'];
    centers.forEach((n,i)=>{
      const y=cy+(i-1.5)*31*px;
      rect(fx,y-1*px,(stage===i?21:8)*px,2*px,i===stage?key:white,hud*(i<=stage?1:.38));
      label(n,fx+32*px,y,11*px,i===stage?key:white,'left',hud*(i<=stage?1:.42));
    });
    for(let i=-12;i<=12;i++) {
      const y=cy+i*9*px;
      line(w-fx,y,w-fx-(i%6===0?14:6)*px,y,white,hud*.54,px);
    }
    rect(w-fx-20*px,cy+(1-pct*2)*108*px,20*px,3*px,key,hud);
  }
  if(exit>0) {
    const stripe=Math.sin(Math.PI*exit);
    for(const d of [-1,1]) {
      const x=cx+d*spread;
      ctx.beginPath();blade(x);
      ctx.lineWidth=px*(1+stripe*23);ctx.strokeStyle=key;ctx.globalAlpha=clamp(exit*16);ctx.stroke();
      ctx.beginPath();blade(x+d*36*stripe*px);
      ctx.lineWidth=px*1.7;ctx.strokeStyle=white;ctx.globalAlpha=stripe;ctx.stroke();
    }
  }
  ctx.restore();
}
