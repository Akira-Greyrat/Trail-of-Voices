/* 晴空手札 · ba-skynotes.js, adapted for Trail of Voices. */
export const duration=5200;
const TAU=Math.PI*2;
const clamp=x=>Math.min(1,Math.max(0,x));
const mix=(a,b,p)=>a+(b-a)*p;
const smooth=x=>x*x*(3-2*x);
const out=x=>1-(1-x)**3;
function random(seed) {
  return ()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
}
const white='#fff', navy='#234879';
function line(c,x,y,u,v,color,width=1){
  c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.stroke();
}
function poly(c,color,...points){
  c.fillStyle=color;c.beginPath();c.moveTo(points[0],points[1]);
  for(let i=2;i<points.length;i+=2)c.lineTo(points[i],points[i+1]);
  c.closePath();c.fill();
}
function rect(c,x,y,w,h,col){c.fillStyle=col;c.fillRect(x,y,w,h)}
function grad(c,y,end,...colors){
  const g=c.createLinearGradient(0,y,0,end);
  colors.forEach((s,i)=>g.addColorStop(i/(colors.length-1),s));
  return g;
}
function glow(c,x,y,r,color){
  const g=c.createRadialGradient(x,y,0,x,y,r);
  g.addColorStop(0,color);g.addColorStop(1,'rgba(255,255,255,0)');
  rect(c,x-r,y-r,2*r,2*r,g);
}
function spark(c,x,y,r){
  c.save();c.translate(x,y);c.scale(r,r);
  poly(c,white,0,-1,.14,-.16,.72,0,.14,.12,0,1,-.14,.12,-.72,0,-.14,-.16);
  c.restore();
}
function layer(paint){
  const a=document.createElement('canvas');a.width=2240;a.height=1125;
  const ctx=a.getContext('2d');ctx.scale(1.25,1.25);ctx.translate(96,0);paint(ctx);
  return a;
}

// Assemble each bank from lit, scalloped lobes. A common underpainting
// keeps neighboring lobes connected as the cloud drifts.
function cloud(c,rnd,x,y,scale,flip){
  c.save();c.translate(x,y);c.scale(scale*(flip?-1:1),scale);
  const balls=[
    [-115,-34,152],[28,-126,158],[60,-246,110],[138,-287,77],[172,-231,80],
    [226,-155,65],[190,-92,121],[317,-73,79],[387,-35,49],[453,-20,26]
  ];
  for(const [a,b,r] of balls){
    const lumps=[[a,b,r]];
    for(let i=0;i<26;i++){
      const k=rnd()*TAU;
      const size=(.05+rnd()*.27)*r;
      lumps.push([a+Math.sin(k)*r*.9,b+Math.cos(k)*r*.84,size]);
    }
    const circle=(cx,cy,rad,col)=>{
      c.fillStyle=col;c.beginPath();c.arc(cx,cy,rad,0,TAU);c.fill();
    };
    for(const [u,v,s] of lumps)circle(u,v,s,'#fcfeff');
    for(const [u,v,s] of lumps){
      const d=s*(.13+rnd()*.28);
      circle(u-d*.42,v+d,s*.91,grad(c,v-s,v+s,'#e4f6ff','#b8ddff','#8cbcf3'));
    }
    for(let i=0;i<18;i++){
      const k=rnd()*Math.PI;
      const s=r*(.03+rnd()*.22);
      const u=a+Math.cos(k)*r*.78,v=b-Math.sin(k)*r*.74;
      circle(u,v,s,grad(c,v-s,v+s,'#ffffff','#e7f6ff','#c7e7ff'));
    }
  }
  c.restore();
}
function paintSky(c){
  const rand=random(127);
  rect(c,-96,0,1792,900,grad(c,0,710,'#167aeb','#43b8ff','#9be6ff','#e5f9ff','#fbffff'));
  for(let i=0;i<50;i++){
    const x=rand()*1900-200,y=rand()*430;
    poly(c,'#edfcff15',x,y,x+210,y-42,x+85,y-12,x-100,y+22);
  }
  glow(c,1260,0,496,'#ffffff83');
  glow(c,320,80,360,'#93ffff51');
  for(let i=0;i<5;i++){
    const x=150+rand()*440;
    poly(c,'#ffffff12',1250,-50,1300,-50,x,677,x-200,677);
  }
  for(let i=0;i<2;i++)line(c,840,-50,90,385+i*8,'#ffffff6e',i?1.5:4);
}
function paintClouds(c){
  const r=random(734);
  for(let i=0;i<16;i++)cloud(c,r,-110+i*128,651+r()*28,.19+r()*.32,i%2);
  cloud(c,r,-62,645,1.42,false);
  cloud(c,r,1614,621,1.27,true);
  cloud(c,r,421,633,.39,false);
  cloud(c,r,1260,648,.59,true);
  cloud(c,r,140,650,.74,false);
  cloud(c,r,1484,664,.91,true);
  // Displace the painted cloud banks once, at several scales, to break
  // round silhouettes into small wind-torn edges without per-frame noise.
  const {width:w,height:h}=c.canvas;
  const pixels=c.getImageData(0,0,w,h), dst=pixels.data;
  const src=new Uint32Array(dst.buffer.slice(0)), to=new Uint32Array(dst.buffer);
  const rand=random(261);
  const table=Float32Array.from({length:65536},()=>rand()*2-1);
  const field=(x,y)=>{
    const ix=Math.floor(x),iy=Math.floor(y);
    const u=smooth(x-ix),v=smooth(y-iy);
    const j=(iy*243+ix)&65535;
    return mix(mix(table[j],table[(j+1)&65535],u),
               mix(table[(j+243)&65535],table[(j+244)&65535],u),v);
  };
  for(let y=6;y<h-12;y++)for(let x=0;x<w;x++){
    const i=y*w+x;
    if(!src[i] && !src[i+32*w] && !src[i-20*w] && !src[i+22] && !src[i-22])continue;
    const a=field(x/68,y/47),b=field(x/25,y/18),d=field(x/9,y/7),e=field(x/4,y/3);
    const sx=Math.min(w-1,Math.max(0,Math.round(x+19*a+10*b+4*d+2*e)));
    const sy=Math.round(y+12*field(y/43,x/37)+5*b-3*d+e);
    to[i]=src[sy*w+sx]||0;
  }
  c.putImageData(pixels,0,0);
  const haze=grad(c,400,680,'#ecfbff00','#e7f9ff55','#ffffff');
  rect(c,-96,400,1792,300,haze);
}

function harbor(c){
  const rand=random(47);
  // Distant hills and a low skyline broken by roof antennae.
  for(let j=0;j<2;j++){
    c.beginPath();c.moveTo(-96,740);
    for(let i=-96;i<=1696;i+=5){
      const y=603+48*j+26*Math.sin(i*.006+j)+12*Math.sin(i*.024)+4*Math.cos(i*.1)
        +30*Math.cos(i*.002-1.65)+rand()*5;
      c.lineTo(i,y);
    }
    c.lineTo(1696,750);c.fillStyle=j?'#8ccef0':'#b5e3f8';c.fill();
  }
  for(let j=0;j<3;j++){
    const building=['#92c7e9','#73addc','#498ac1'][j];
    for(let x=-96;x<1700;){
      const w=7+rand()*31;
      const h=(8+rand()**3*83)*(1-.36*Math.sin(x*.002))+(j===0?40:0);
      const y=725+j*10-h;
      rect(c,x,y,w,h+12,building);rect(c,x,y,w*.66,h+12,j===0?'#d5f2ff':'#bcdef4');
      rect(c,x+w*.1,y-5,w*.38,6,building);
      if(rand()<.29)line(c,x+w*.3,y,x+w*.3,y-23,building,1.4);
      for(let yy=y+6;yy<726;yy+=7)rect(c,x+1,yy,w*.58,2,building);
      x+=w+rand()*10;
    }
  }
  for(const [x,h] of [[340,228],[1154,179],[1292,130],[1078,112]]){
    const top=735-h;
    poly(c,'#5895c8',x-18,732,x,top,x+16,732,x+10,732,x,top+24,x-10,732);
    line(c,x,top,x,top-34,'#4284bc',2);
    for(let i=1;i<10;i++){
      const a=top+i*17;
      line(c,x-1.2*i,a,x+1.2*i,a+17,'#498ac1',2);
      line(c,x+1.2*i,a,x-1.2*i,a+17,'#498ac1',2);
      if(i===2||i===5)rect(c,x-16,a,32,4,'#458bc4');
    }
  }
  rect(c,-96,726,1792,174,grad(c,726,900,'#b8f8ff','#47cded','#2a8ed9'));
  for(let i=0;i<1500;i++){
    const x=rand()*1792-96,y=rand()**1.6*175;
    rect(c,x,y+726,rand()*(12+y*.28),.55+rand()*2,rand()>.23?'#ffffff60':'#185cb52a');
  }
  glow(c,920,708,375,'#ffffffa0');
}

// Foreground rooftop railing and overhead wires on a separate depth plane.
function roof(c){
  const steel='#265386';
  const wire=(a,b,d,w)=>{
    c.beginPath();c.moveTo(-96,a);c.quadraticCurveTo(486,d,1500,b);c.strokeStyle=steel;c.lineWidth=w;c.stroke();
  };
  wire(21,-620,241,3.3);wire(32,-610,261,1.7);wire(98,-530,213,2);
  c.save();c.translate(96,0);c.transform(1,0,-.054,1,0,0);
  rect(c,-6,-5,24,940,steel);rect(c,12,0,6,900,'#67a4cf');
  for(const y of [58,128,260]){
    rect(c,-85,y,181,8,steel);
    line(c,0,y+60,79,y,steel,5);
    for(let i=0;i<4;i++){
      const x=-64+i*47;
      rect(c,x-4,y-14,9,14,steel);rect(c,x-8,y-10,17,6,steel);
    }
  }
  rect(c,-18,183,50,65,steel);rect(c,-11,188,39,48,'#4a86b3');
  c.restore();
  for(let i=0;i<2;i++){
    const offset=i?198:0;
    c.beginPath();c.moveTo(151,121);c.quadraticCurveTo(462+offset,214,842+offset,-120);
    c.strokeStyle=steel;c.lineWidth=1.6;c.stroke();
  }
  for(let i=0;i<3;i++){
    c.beginPath();c.moveTo(1155+i*93,-10);c.quadraticCurveTo(1400+i*65,165,1700,122+i*20);
    c.strokeStyle='#376499';c.lineWidth=i===1?2.3:1.25;c.stroke();
  }
  for(let x=-90;x<1700;x+=174){
    rect(c,x,808,10,92,steel);rect(c,x+9,810,4,90,'#88c1e6');
  }
  for(const y of [812,877]){
    rect(c,-96,y,1792,9,steel);rect(c,-96,y-2,1792,3,'#8dd3fa');
  }
}
function plane(c,x,y,s,angle,bank){
  c.save();c.translate(x,y);c.rotate(angle);c.scale(s,s);
  const wing=48+17*Math.sin(bank);
  poly(c,'#3d8ccb',-116,17,94,0,-62,39);
  poly(c,'#71bef1',-62,39,-53,10,94,0);
  poly(c,white,-112,-wing,94,0,-72,11);
  poly(c,'#c6eaff',-112,-wing,94,0,-24,-6);
  poly(c,'#2b8ae6',-72,11,94,0,-54,18);
  poly(c,'#f6fdff',-25,65,94,0,-54,18);
  poly(c,'#bce9ff',-25,65,94,0,-30,48);
  poly(c,'#4eaeff',-42,37,-11,29,-39,44);
  line(c,-112,-wing,94,0,white,2.2);
  line(c,-54,18,94,0,white,2.3);
  c.restore();
}
function triangles(c,w,h,t,closing){
  const step=Math.max(w/15,h/10),rh=step*.866;
  for(let i=-1;i<=Math.ceil(h/rh);i++){
    for(let j=-3;j<=2*w/step+2;j++){
      const up=(i+j)%2===0;
      const x=j*step*.5,y=i*rh;
      const wave=(x/w*.62+y/h*.24+.16*Math.abs(Math.sin(i*173+j*19)));
      const p=closing?clamp((t-3990-wave*515)/350):clamp(1-(t-wave*470)/410);
      if(!p)continue;
      const r=out(p);
      const flip=up?-1:1;
      c.save();c.translate(x,y+rh*(up?2/3:1/3));c.rotate((1-r)*flip*1.06);
      c.scale(1.04*r,1.04*r);
      const col=['#19a3ff','#46c2ff','#90e8ff','#d3f8ff','#ffffff'];
      const k=Math.min(4,Math.floor(p*4.65+Math.abs((i*7+j*3)%4)*.12));
      poly(c,col[Math.max(0,k)],0,flip*rh*2/3,-step/2,-flip*rh/3,step/2,-flip*rh/3);
      c.restore();
    }
  }
}

const layersByCanvas=new WeakMap();
function scenery(canvas){
  let art=layersByCanvas.get(canvas);
  if(!art){
    art=[paintSky,paintClouds,harbor,roof].map(layer);
    layersByCanvas.set(canvas,art);
  }
  return art;
}
function sky(c,w,h,t){
  const time=t/1000;
  const s=Math.max(w/1600,h/900);
  const v=w/s;
  const cam=1-clamp(t/4100);
  const layers=scenery(c.canvas);
  c.save();c.translate(w/2,h/2);c.scale(s,s);
  layers.forEach((img,k)=>{
    if(k===3)return;
    c.save();
    const zoom=1+cam*cam*[.023,.055,.087][k];
    c.scale(zoom,zoom);
    c.translate([-4,12*time-32,-10*cam][k],-cam*cam*15);
    c.drawImage(img,-896,-450,1792,900);
    c.restore();
  });
  const rand=random(512);
  for(let i=0;i<58;i++){
    const x=(rand()-.5)*v,y=287+rand()*73;
    const b=Math.sin(t*.004+i*7);
    if(b>0){c.globalAlpha=b;spark(c,x,y,3+b*6)}
  }
  c.globalAlpha=1;
  c.save();c.scale(1+.14*cam*cam,1+.14*cam*cam);
  c.translate(-45*cam*cam,0);
  c.drawImage(layers[3],-896,-450,1792,900);c.restore();
  for(let i=0;i<8;i++){
    const x=-v*.41+rand()*v*.27+time*21, y=-138+rand()*94-time*5;
    const m=4+rand()*6, wing=Math.sin(time*4+i*13)*3-3;
    c.strokeStyle='#487aa7';c.lineWidth=1.7;
    c.beginPath();c.moveTo(x-m,y+wing);c.quadraticCurveTo(x-4,y-4,x,y);
    c.quadraticCurveTo(x+4,y-5,x+m,y+wing);c.stroke();
  }
  c.restore();
}

export function draw(canvas,progress,logo){
  const c=canvas.getContext('2d');
  const w=canvas.width,h=canvas.height;
  const t=clamp(progress)*duration;
  const phase=(a,b)=>clamp((t-a)/(b-a));
  const u=Math.min(w/1600,h/900), small=w/h<1.1;
  c.clearRect(0,0,w,h);
  if(t>=duration)return;
  c.save();
  sky(c,w,h,t);
  const arrival=out(phase(960,2310));
  const x=w/2,y=h*.414;
  const unit=small?Math.min(w/1020,h/770):u;
  const rand=random(794);
  // Sunlit suspended glass and falling petals.
  for(let i=0;i<68;i++){
    const k=rand(),px=((rand()+t*.000037*(k+.8))%1)*w;
    const py=((rand()+1-t*.000022*(k+1))%1)*h;
    const r=(k**3*37+4)*unit;
    if(i%4===0) {
      const m=Math.max(0,Math.sin(t*.0036+i));
      c.globalAlpha=m;spark(c,px,py,(5+8*m)*unit);
    }else{
      c.save();c.translate(px,py);c.rotate(t*.0006+i*3);
      c.globalAlpha=.14+k*.31;
      poly(c,i%3===0?'#8ae7ff':white,-r,-r*.58,r,-r*.58,0,r*1.15);
      c.restore();
    }
  }
  c.globalAlpha=1;
  const halo=out(phase(400,2110));
  c.save();c.translate(x,y);
  c.rotate(-.22);c.scale(1,.38);
  for(let i=0;i<2;i++){
    c.beginPath();
    c.arc(0,0,unit*(621+35*i-95*halo),-2.9+i,-2.9+i+TAU*halo);
    c.strokeStyle=white;c.lineWidth=(i?2.5:6)*unit;c.globalAlpha=(.83-.6*arrival)*halo;c.stroke();
  }
  c.restore();
  glow(c,x,y,unit*615,'rgba(255,255,255,'+(.91*arrival)+')');
  if(logo && arrival>0){
    c.save();
    const width=unit*(small?864:804)*(1+.22*(1-arrival));
    const height=width*logo.naturalHeight/logo.naturalWidth;
    // Center the ink, compensating for the transparent left and bottom margins.
    c.translate(x-width*42/808,y+height*23/250+(1-arrival)*75*unit);
    c.globalAlpha=arrival;
    const wipe=out(phase(940,2270));
    c.beginPath();c.rect(-width/2,-height/2,width*wipe,height);c.clip();
    c.shadowColor=white;c.shadowBlur=12*unit;
    c.drawImage(logo,-width/2,-height/2,width,height);
    c.shadowBlur=0;c.drawImage(logo,-width/2,-height/2,width,height);
    c.restore();
    const caption=out(phase(1830,2710));
    c.save();c.globalAlpha=caption;
    c.translate(x,y+unit*((small?171:154)+(1-caption)*33));
    c.scale(unit,unit);
    c.font='bold '+(small?38:30)+'px "Segoe UI",Arial,sans-serif';
    c.textAlign='center';c.textBaseline='middle';c.fillStyle=navy;
    const name='声之轨迹';
    const tracking=(small?66:52)+21*(1-caption);
    for(let i=0;i<name.length;i++)c.fillText(name[i],(i-1.5)*tracking,0);
    for(const d of [-1,1]){
      const a=d*(small?190:166);
      line(c,a,0,a+d*110*caption,0,'#4599d7',2);
      poly(c,'#118cf4',a-6,0,a,-6,a+6,0,a,6);
    }
    c.restore();
  }

  // The plane accelerates toward the viewer, banks, then climbs away.
  const pos=p=>[
    w*(-.22+p*1.56),
    h*(.87-.77*p-.126*Math.sin(p*TAU)+.035*Math.sin(p*Math.PI))
  ];
  const travel=phase(60,2670);
  const p=travel*.8+.2*smooth(travel);
  for(let k=0;k<2;k++){
    c.beginPath();
    for(let i=0;i<=80;i++){
      const a=p-.48*(1-i/80),[X,Y]=pos(a);
      c.lineTo(X,Y+(k?8:-5)*unit*(1+.6*Math.sin(6*a)));
    }
    c.globalAlpha=(1-phase(2030,2700))*(k?.7:.94);
    c.lineWidth=unit*(k?2:6);c.strokeStyle=white;c.stroke();
  }
  c.globalAlpha=1;
  if(p<1){
    for(let i=0;i<32;i++){
      const q=p-rand()*.29;
      const [X,Y]=pos(q);
      const m=clamp(1-(p-q)/.29);
      c.globalAlpha=m;spark(c,X,Y+(rand()-.5)*100*unit,unit*(5+rand()*12));
    }
    c.globalAlpha=1;
    const [X,Y]=pos(p),[x2,y2]=pos(p+.01);
    const size=unit*(.42+1.06*Math.exp(-((p-.28)**2)/.035));
    c.save();c.shadowColor='#1472c459';c.shadowBlur=10*unit;c.shadowOffsetY=7*unit;
    plane(c,X,Y,size,Math.atan2(y2-Y,x2-X),TAU*p*2);c.restore();
  }
  for(let i=0;i<16;i++){
    const q=(rand()+t*.000102)%1;
    const px=w*q,py=h*(rand()*.92+.06)+unit*41*Math.sin(TAU*q+i);
    if(Math.abs(px-x)<unit*394 && Math.abs(py-y)<unit*210)continue;
    const s=unit*(.4+rand()*1.05);
    c.save();c.translate(px,py);c.rotate(i+t*.0014);c.scale(s,s*(.1+.9*Math.cos(t*.002+i)));
    c.fillStyle=i%3===0?'#ffd4e3':'#fff6fb';c.beginPath();c.moveTo(-14,0);
    c.bezierCurveTo(-5,-9,8,-7,14,-2);c.lineTo(9,0);c.lineTo(14,2);
    c.bezierCurveTo(3,10,-9,6,-14,0);c.fill();c.restore();
  }
  if(t<890)triangles(c,w,h,t,false);
  if(t>=3990)triangles(c,w,h,t,true);
  if(t>4720){
    const close=smooth(phase(4720,4890));
    rect(c,0,0,w,h,'rgba(255,255,255,'+close+')');
    c.globalCompositeOperation='destination-out';
    rect(c,0,0,w,h,'rgba(0,0,0,'+smooth(phase(4880,5200))+')');
  }
  c.restore();
}
