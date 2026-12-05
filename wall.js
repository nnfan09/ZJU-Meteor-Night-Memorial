"use strict";
(() => {
  const el = id => document.getElementById(id);
  const canvas = el("field"), ctx = canvas.getContext("2d");
  const sky = document.querySelector(".sky");
  const quote = "从此，你将与历史上众多灿若星辰的名字一起，共享“浙大人”这个无上荣光的称号！";
  const photoChoice = 11;
  const writingHint = "留下你的签名或留言";
  const phases = ["夜幕待机","书写准备","光迹书写","等待确认","汇入夜幕","夜空漫游","追踪流星","流星消隐","记忆展开","标语幕间","渐隐回归","照片留念"];
  const hints = [writingHint,writingHint,writingHint,"可继续添写，或确认留名。","","长按空白夜空继续书写，按住流星可重温记忆。","","","","","",""];
  const colors = ["183,197,224","195,177,222","214,190,147","167,205,214","206,182,216","221,197,153"];
  const holdDuration = 450;
  const travelPeriod = 68000;
  const skyWidth = 1.28;
  const dropPerWidth = .22;
  const meteorScale = 1.28;
  const tailLength = index => Math.min(w,1450)*(.064+(index%3)*.012);
  let hold = null;
  const slots = [[.20,.34],[.77,.23],[.84,.56],[.30,.68],[.12,.54],[.62,.34],[.53,.70],[.39,.19]];
  const seeds = [
    [[[-.45,.12],[-.31,-.22],[-.17,.13],[-.22,-.03],[-.42,.02]],[[-.12,.09],[-.04,-.08],[.01,.08],[.08,-.07],[.1,.07],[.19,-.05],[.24,.05],[.42,-.02]]],
    [[[-.42,.15],[-.32,-.17],[-.19,-.11],[-.36,.01],[-.15,-.03]],[[-.11,-.18],[-.12,.10],[.04,.04],[.11,-.08],[.05,-.10],[.04,.05],[.28,.00],[.39,-.10]]]
  ];
  const makeSample = i => seeds[i%2].map(line=>line.map(([x,y])=>({x:.5+x*.39,y:.47+y*.40})));
  let stars=slots.slice(0,5).map((_,i)=>({slot:i, strokes:makeSample(i),photo:"assets/campus.webp",read:false}));
  let state=0, entered=performance.now(), activity=entered;
  let w=1,h=1,dpr=1,pressed=false,tip=null,engaged=false,auto=false,debug=false;
  let strokes=[],stroke=null,inkLength=0,selected=null,candidate=null,newStar=null;
  let hitSince=null,hitMs=0,origin={x:.5,y:.42},center=origin,box=null;
  let lastLit=0,mottoStarted=0,fadeBase=0,lastDebug=0,demoPoints=[],particles=[],activePointer=null;
  const dust=Array.from({length:100},()=>({x:Math.random(),y:Math.random()*.88,r:.25+Math.random()*.82,v:.25+Math.random(),p:Math.random()*6.28}));
  const clamp=(v,min,max)=>Math.max(min,Math.min(v,max));
  const ease=p=>p*p*(3-2*p);
  const mix=(a,b,p)=>a+(b-a)*p;
  const valid=p=>p && Number.isFinite(p.x) && Number.isFinite(p.y);
  const validInk=lines=>Array.isArray(lines)&&lines.length>0&&lines.every(l=>Array.isArray(l)&&l.every(valid))&&lines.some(l=>l.length>1);
  const resetInk=()=>{strokes=[];stroke=null;inkLength=0;};
  function resize(){
    w=canvas.clientWidth;h=canvas.clientHeight;dpr=Math.min(window.devicePixelRatio||1,2);
    canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);
  }
  function showState(next,t){
    state=next;entered=t;el("night").dataset.state=String(next);el("phase").textContent=phases[next];
    el("hint").textContent=hints[next];el("actions").hidden=next!==3;
    el("welcome").classList.toggle("off",engaged||next>=2);
    sky.classList.toggle("quiet",next>=2&&next<=4);
    sky.classList.toggle("deep",next>=8&&next<=10);
    if(next===5){
      hold=null;candidate=null;hitSince=null;hitMs=0;resetInk();selected=null;
      el("memory").style.opacity="0";el("motto").replaceChildren();
    }
    if(next===8){
      const memory=el("memory"), photo=memory.querySelector("img");
      memory.classList.toggle("signature-only",!selected.photo);
      if(selected.photo){
        photo.hidden=false;
        photo.alt=selected.photo.startsWith("blob:") ? "这颗流星的留念照片" : "夜色中的校园建筑，预览示意照片";
        photo.src=selected.photo;
      }
      else{photo.hidden=true;photo.removeAttribute("src");}
      el("memory").style.opacity="1";
    }
    if(next===4){
      mottoStarted=t;lastLit=0;el("motto").style.transition="";
      el("motto").replaceChildren(...[...quote].map(char=>{const s=document.createElement("span");s.textContent=char;return s;}));
      el("motto").style.opacity="1";
    }
    if(next===10){
      fadeBase=el("memory").style.opacity==="1"?1:.35;
      el("memory").style.transition="opacity 1.75s";el("memory").style.opacity="0";
      el("motto").style.transition="opacity 1.75s";el("motto").style.opacity="0";
    }
    if(next===1||next===5){el("memory").style.transition="";el("motto").style.transition="";}
  }
  function position(star,t){
    const [startX,startY]=slots[star.slot];
    const elapsed=Math.max(0,t-(star.launchTime||0));
    const distance=(1.14-startX+elapsed/travelPeriod*skyWidth)%skyWidth;
    const x=1.14-distance;
    return {x,y:startY+(startX-x)*dropPerWidth};
  }
  function bounds(lines){
    let x0=1,y0=1,x1=0,y1=0;
    for(const line of lines)for(const p of line){x0=Math.min(x0,p.x);x1=Math.max(x1,p.x);y0=Math.min(y0,p.y);y1=Math.max(y1,p.y);}
    return {x:(x0+x1)/2,y:(y0+y1)/2,dx:Math.max(.002,x1-x0),dy:Math.max(.002,y1-y0)};
  }
  function ready(t){engaged=true;activity=t;showState(1,t);}
  function rewrite(t){resetInk();ready(t);}
  function commit(t){
    if(state!==3)return;
    if(!validInk(strokes)){rewrite(t);el("hint").textContent="笔迹未能读取，请重新书写。";return;}
    if(auto){launch(t,"assets/campus.webp");return;}
    showState(photoChoice,t);
    chooseMemorialPhoto(photo=>{
      if(state===photoChoice)launch(performance.now(),photo);
    });
  }
  function launch(t,photo){
    const free=slots.findIndex((_,i)=>!stars.some(s=>s.slot===i));
    let slot=free;
    if(slot<0){
      const index=stars.findIndex(s=>s.read), removed=stars.splice(Math.max(0,index),1)[0];
      slot=removed.slot;
      if(removed.photo?.startsWith("blob:"))URL.revokeObjectURL(removed.photo);
    }
    newStar={slot,strokes,launchTime:t+2900,photo,read:false};
    stars.push(newStar);
    center=bounds(strokes);activity=t;showState(4,t);
  }
  function beginTracking(t){candidate=null;hitSince=null;hitMs=0;showState(6,t);}
  function finishHit(star,t){
    activity=t;selected=star;origin=position(star,t);box=bounds(star.strokes);star.read=true;
    for(let i=0;i<12;i++)particles.push({x:origin.x,y:origin.y,dx:(Math.random()-.5)*.027,dy:(Math.random()-.5)*.033,born:t,life:800});
    pressed=false;showState(7,t);
  }
  function starAt(point,t){
    let nearest=null,distance=Math.max(36,w*.052);
    const angle=-Math.atan2(dropPerWidth*h,w),ux=Math.cos(angle),uy=Math.sin(angle);
    for(const star of stars){
      if(star.read)continue;
      const p=position(star,t),dx=(point.x-p.x)*w,dy=(point.y-p.y)*h;
      const along=clamp(dx*ux+dy*uy,0,tailLength(star.slot)*meteorScale);
      const d=Math.hypot(dx-along*ux,dy-along*uy);
      if(d<=distance){nearest=star;distance=d;}
    }
    return nearest;
  }
  function track(t){
    if(!pressed||!tip)return;
    const target=starAt(tip,t);
    if(target!==candidate){candidate=target;hitSince=target?t:null;}
    hitMs=target?Math.max(0,t-hitSince):0;
    if(hitMs>=300)finishHit(target,t);
  }
  const inside=p=>p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1;
  function clipSegment(a,b){
    const dx=b.x-a.x,dy=b.y-a.y;let lo=0,hi=1;
    for(const [p,q] of [[-dx,a.x],[dx,1-a.x],[-dy,a.y],[dy,1-a.y]]){
      if(p===0){if(q<0)return null;continue;}
      if(p<0)lo=Math.max(lo,q/p);else hi=Math.min(hi,q/p);
      if(lo>hi)return null;
    }
    return [lo,hi].map(f=>({x:a.x+f*dx,y:a.y+f*dy}));
  }
  function write(a,b,t){
    const segment=clipSegment(a,b);if(!segment){stroke=null;return;}
    const [start,end]=segment,dist=Math.hypot((end.x-start.x)*w,(end.y-start.y)*h);
    if(dist<.15)return;
    if(!stroke){stroke=[start];strokes.push(stroke);}
    stroke.push(end);inkLength+=dist;
    if(!inside(b))stroke=null;
    if(inkLength>w*3)el("hint").textContent="写短一点，更容易在星空中辨认。";
    if(particles.length<50&&Math.random()<.3)particles.push({x:end.x,y:end.y,dx:(Math.random()-.5)*.004,dy:-.009,born:t,life:600});
  }
  // Device adapter contract: normalized coordinates, light on/off, monotonic milliseconds.
  function sample({x,y,on,time}){
    if(!Number.isFinite(time))return;
    if(!valid({x,y})){if(state>=1&&state<=3){pressed=false;rewrite(time);el("hint").textContent="笔迹异常，请重新书写。";}return;}
    const previous=tip,was=pressed;tip={x,y};pressed=!!on;activity=time;
    if(auto||state===7||state===8||state===10||state===4||state===photoChoice)return;
    if(state===5||state===9){
      if(!pressed){hold=null;return;}
      if(!was){
        if(state===5&&starAt(tip,time)){beginTracking(time);track(time);}
        else if(inside(tip))hold={...tip,since:time};
      }else if(hold&&Math.hypot((x-hold.x)*w,(y-hold.y)*h)>15)hold=null;
      return;
    }
    if(state===0)showState(1,time);
    if([1,3].includes(state)&&pressed&&!was&&inside(tip)){engaged=true;stroke=null;showState(2,time);}
    if(state===2){
      if(was&&previous)write(previous,tip,time);
      if(!pressed){stroke=null;showState(validInk(strokes)?3:1,time);}
    }
    if(state===6){
      if(pressed)track(time);
      else{candidate=null;hitSince=null;hitMs=0;showState(5,time);}
    }
  }
  function preview(t){
    if(state===3){commit(t);return;}
    if(state===2||state===6||state===7||state===8||state===10)return;
    if(state>=4&&state!==5){auto=true;activity=t;return;}
    engaged=true;auto=true;activity=t;resetInk();demoPoints=makeSample(0);showState(1,t);
  }
  function update(t){
    if(state===photoChoice)return;
    const dt=t-entered;
    if(hold&&pressed&&(state===5||state===9)&&t-hold.since>=holdDuration){
      hold=null;resetInk();auto=false;activity=t;engaged=true;
      el("motto").replaceChildren();showState(2,t);return;
    }
    if(engaged&&state!==5&&state!==10&&t-activity>=20000){
      hold=null;pressed=false;auto=false;showState(10,t);return;
    }
    if(state===4||state===9){
      const count=Math.min(quote.length,Math.floor((t-mottoStarted)/167)+1);
      while(lastLit<count)el("motto").children[lastLit++].className="lit";
    }
    if(auto&&state===1&&dt>=550){strokes=demoPoints;showState(2,t);}
    else if(auto&&state===2&&dt>=1700)showState(3,t);
    else if(auto&&state===3&&dt>=1400)commit(t);
    else if(state===3&&dt>=5000){rewrite(t);}
    else if(state===4&&dt>=2900)showState(9,t);
    else if(auto&&state===5&&dt>=1500){pressed=true;tip=position(newStar,t);beginTracking(t);}
    else if(state===6){if(auto){pressed=true;tip=position(newStar,t);}track(t);}
    else if(state===7&&dt>=480){auto=false;showState(8,t);}
    else if(state===8&&dt>=5600)showState(10,t);
    else if(state===9&&t-mottoStarted>=quote.length*167+3700){
      hold=null;showState(10,t);
    }
    else if(state===10&&dt>=1750){pressed=false;tip=null;showState(5,t);}
  }
  function halo(x,y,r,color,alpha){
    const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba('+color+','+alpha+')');g.addColorStop(.22,'rgba('+color+','+alpha*.42+')');g.addColorStop(1,'rgba('+color+',0)');ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2);
  }
  function meteor(p,color,index,alpha,tail=1,lit=false){
    ctx.save();ctx.translate(p.x*w,p.y*h);ctx.scale(meteorScale,meteorScale);
    const x=0,y=0,len=tailLength(index)*tail;
    const angle=-Math.atan2(dropPerWidth*h,w),dx=Math.cos(angle)*len,dy=Math.sin(angle)*len;
    ctx.save();ctx.globalAlpha=alpha;ctx.translate(x,y);ctx.rotate(angle);
    const grad=ctx.createLinearGradient(0,0,Math.max(1,len),0);grad.addColorStop(0,'rgba('+color+',.90)');grad.addColorStop(.38,'rgba('+color+',.37)');grad.addColorStop(1,'rgba('+color+',0)');
    ctx.fillStyle=grad;ctx.shadowColor='rgb('+color+')';ctx.shadowBlur=5;ctx.beginPath();ctx.moveTo(-1,0);ctx.quadraticCurveTo(2,-2.4,len,0);ctx.quadraticCurveTo(3,1.8,-1,0);ctx.fill();
    ctx.shadowBlur=0;ctx.restore();ctx.save();ctx.globalAlpha=alpha;halo(x,y,lit?25:15,color,.48);
    ctx.fillStyle='rgb('+color+')';ctx.beginPath();ctx.arc(x,y,lit?2.7:1.9,0,Math.PI*2);ctx.fill();
    ctx.strokeStyle='rgba('+color+',.35)';ctx.lineWidth=.65;ctx.beginPath();ctx.moveTo(x-5,y);ctx.lineTo(x+5,y);ctx.moveTo(x,y-5);ctx.lineTo(x,y+5);ctx.stroke();
    for(let i=1;i<9;i++){const f=i/10;ctx.fillStyle='rgba('+color+','+(1-f)*.45+')';ctx.fillRect(x+dx*f+Math.sin(i*4+index)*3,y+dy*f+Math.cos(i*3+index)*2,1,1);}
    ctx.restore();ctx.restore();
  }
  function ink(lines,transform,progress=1,alpha=1){
    const total=lines.reduce((n,l)=>n+l.length,0);let remaining=Math.ceil(total*progress);
    ctx.save();ctx.globalAlpha=alpha;ctx.lineCap="round";ctx.lineJoin="round";ctx.beginPath();
    for(const line of lines){
      const n=Math.min(line.length,remaining);
      for(let i=0;i<n;i++){const p=transform(line[i]);if(i===0)ctx.moveTo(p.x*w,p.y*h);else ctx.lineTo(p.x*w,p.y*h);}
      remaining-=n;if(remaining<=0)break;
    }
    ctx.shadowColor="#cdb58e";ctx.shadowBlur=9;ctx.strokeStyle="rgba(204,184,144,.32)";ctx.lineWidth=4;ctx.stroke();
    ctx.strokeStyle="#d7c9a9";ctx.lineWidth=1.75;ctx.stroke();ctx.restore();
  }
  function render(t){
    ctx.clearRect(0,0,w,h);const dt=t-entered,deep=state>=8?.30:1;
    for(const d of dust){const x=((d.x+t*.00000055*d.v)%1)*w,y=(d.y+.002*Math.sin(t*.0002+d.p))*h;ctx.fillStyle='rgba(185,200,218,'+deep*(.32+.15*Math.sin(d.p+t*.0003))+')';ctx.beginPath();ctx.arc(x,y,d.r,0,6.29);ctx.fill();}
    for(const star of stars){
      if(star===newStar&&state===4)continue;
      if(star===selected&&state===7){const f=clamp(dt/480,0,1);meteor(origin,colors[star.slot%6],star.slot,1-f*f,1-f,true);continue;}
      const p=position(star,t);
      if(star.read){halo(p.x*w,p.y*h,2,colors[star.slot%6],.27);continue;}
      meteor(p,colors[star.slot%6],star.slot,(star===newStar?1:.83)*deep*(state>=2&&state<=3?.35:1),1,star===candidate);
    }
    if(state===2||state===3)ink(strokes,p=>p,state===2&&auto?clamp(dt/1550,0,1):1,state===3?.94:1);
    if(state===4){
      const shrink=ease(clamp(dt/1200,0,1)),flight=ease(clamp((dt-650)/2250,0,1)),end=position(newStar,t);
      const x=mix(center.x,end.x,flight),y=mix(center.y,end.y,flight)-.09*Math.sin(flight*Math.PI);
      if(shrink<1)ink(strokes,p=>({x:x+(p.x-center.x)*(1-shrink),y:y+(p.y-center.y)*(1-shrink)}));
      meteor({x,y},colors[2],2,shrink,flight,true);
    }
    if(selected&&state>=8){
      const progress=state===8?clamp(dt/2100,0,1):1;
      const reveal=ease(progress),alpha=state===8?1:fadeBase*(1-clamp(dt/1750,0,1));
      const scale=Math.min(.29/box.dx,.24/box.dy);
      const signatureX=selected.photo ? .36 : .5;
      ink(selected.strokes,p=>({x:mix(origin.x,signatureX,reveal)+(p.x-box.x)*scale*reveal,y:mix(origin.y,.43,reveal)+(p.y-box.y)*scale*reveal}),progress,alpha);
    }
    if(tip&&[1,2,3,5,6].includes(state)&&(!auto||state===6)){
      halo(tip.x*w,tip.y*h,12,colors[2],.42);ctx.fillStyle="#d5c6a4";ctx.beginPath();ctx.arc(tip.x*w,tip.y*h,1.6,0,6.29);ctx.fill();
    }
    if(hold&&tip&&pressed){
      const progress=clamp((t-hold.since)/holdDuration,0,1);
      ctx.strokeStyle="rgba(199,183,149,.68)";ctx.lineWidth=1;ctx.beginPath();
      ctx.arc(tip.x*w,tip.y*h,9,-Math.PI/2,-Math.PI/2+progress*Math.PI*2);ctx.stroke();
    }
    particles=particles.filter(p=>t-p.born<p.life);
    for(const p of particles){const f=(t-p.born)/p.life;halo((p.x+p.dx*f)*w,(p.y+p.dy*f)*h,2.4,colors[2],.6*(1-f));}
    if(debug&&t-lastDebug>80){el("debug").textContent='S'+state+' · '+phases[state]+'\n命中 '+Math.round(hitMs)+' / 300 ms\n夜幕流星 '+stars.filter(s=>!s.read).length;lastDebug=t;}
  }
  function frame(t){update(t);render(t);requestAnimationFrame(frame);}
  function toggleDebug(){debug=!debug;el("debug").hidden=!debug;el("debug-toggle").setAttribute("aria-pressed",String(debug));}
  function mouse(e,on){const rect=canvas.getBoundingClientRect();sample({x:(e.clientX-rect.x)/w,y:(e.clientY-rect.y)/h,on,time:performance.now()});}
  canvas.addEventListener("pointerdown",e=>{if(!e.isPrimary||e.button!==0)return;e.preventDefault();activePointer=e.pointerId;canvas.setPointerCapture(e.pointerId);mouse(e,true);});
  canvas.addEventListener("pointermove",e=>{if(e.isPrimary)mouse(e,activePointer===e.pointerId&&!!(e.buttons&1));});
  canvas.addEventListener("pointerup",e=>{if(e.pointerId===activePointer){mouse(e,false);activePointer=null;}});
  function interrupt(){hold=null;activePointer=null;pressed=false;tip=null;if(state===2)showState(validInk(strokes)?3:1,performance.now());if(state===6){candidate=null;hitSince=null;hitMs=0;showState(5,performance.now());}}
  canvas.addEventListener("pointercancel",interrupt);canvas.addEventListener("pointerleave",()=>{if(activePointer===null)tip=null;});
  window.addEventListener("blur",interrupt);
  document.addEventListener("keydown",e=>{
    if(state===photoChoice||e.repeat||e.ctrlKey||e.metaKey||e.altKey)return;
    const t=performance.now();
    if(e.code==="Space"){if(e.target.tagName==="BUTTON"&&e.target.matches(":focus-visible"))return;e.preventDefault();if(state===3)commit(t);else preview(t);}
    if(e.code==="KeyR"&&state>=1&&state<=3){auto=false;rewrite(t);}
    if(e.code==="KeyD")toggleDebug();
  });
  el("begin").onclick=()=>{ready(performance.now());el("begin").blur();};
  el("demo").onclick=()=>{preview(performance.now());el("demo").blur();};
  el("confirm").onclick=()=>commit(performance.now());el("rewrite").onclick=()=>rewrite(performance.now());
  el("debug-toggle").onclick=toggleDebug;
  el("fullscreen").onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{el("hint").textContent="此窗口不支持全屏，可在浏览器中使用全屏模式。";}};
  document.addEventListener("fullscreenchange",()=>{const label=document.fullscreenElement?"退出全屏":"进入全屏";el("fullscreen").title=label;el("fullscreen").setAttribute("aria-label",label);});
  document.querySelector(".photo img").onerror=e=>{e.target.hidden=true;};
  window.signatureWall=Object.freeze({sample,confirm:()=>commit(performance.now()),rewrite:()=>{if(state>=1&&state<=3)rewrite(performance.now());}});
  resize();window.addEventListener("resize",resize);requestAnimationFrame(frame);
})();
