import { buildBusPath } from './busPath';
import type { RoadNet } from './roadnet';
import * as T from 'three';
import { nextRun,position,times,type Service,type Route } from './timetable';
import { formatTime } from './sun';
import type { TourStop } from './data';
import type { WalkControls } from './walk';

function cabin(scene:T.Scene){
  const body=new T.Group();scene.add(body);body.visible=false;
  const cube=new T.BoxGeometry();
  function panel(x:number,y:number,z:number,w:number,h:number,d:number,color:number){
    const o=new T.Mesh(cube,new T.MeshStandardMaterial({color,roughness:.45}));
    o.scale.set(w,h,d);o.position.set(x,y,z);body.add(o);return o;
  }
  panel(0,.21,0,2.6,.09,8,0x343939);panel(0,2.74,0,2.6,.1,8,0xe2dacf);
  const trim=panel(0,2.53,-2,2.6,.32,.1,0x006441);
  panel(0,1,-2,2.6,1.24,.12,0x35404a);panel(0,1.58,-1.9,2.5,.08,.28,0x262c30);
  const doors:T.Mesh[]=[];
  for(const s of [-1,1]){
    panel(s*1.23,1.5,-2,.14,2.5,.15,0xc2b8ac);
    panel(s*.93,1.5,-1.31,.044,2.5,.044,0xffbf39);
    for(const z of [-1,1]){
      panel(s*1.26,1.48,z,.09,2.5,.1,0x444544);
      const door=panel(s*1.26,1.47,z*.4,.06,2.4,.8,0x839ba6);
      door.material.transparent=true;door.material.opacity=.22;
      const edge=panel(s*1.26,1.47,z*.02,.07,2.4,.05,0x212424);
      doors.push(door,edge);
      panel(s*1.26,.64,z*1.45,.08,1.18,1.25,0x889195);
      panel(s*.95,.63,z*2.1,.52,.32,.84,0x304163);
    }
    panel(s*.55,2.66,0,.18,.02,5,0xffffeb).material.emissive.setHex(0xffedce);
  }
  return {body,trim,doors};
}

function ambience(){
  const ctx=new AudioContext(),source=ctx.createBufferSource(),filter=ctx.createBiquadFilter(),volume=ctx.createGain();
  const buffer=ctx.createBuffer(1,ctx.sampleRate*4,ctx.sampleRate),samples=buffer.getChannelData(0);
  for(let i=0;i<samples.length;i++)samples[i]=Math.random()*2-1;
  source.buffer=buffer;source.loop=true;filter.type='lowpass';volume.gain.value=0;
  source.connect(filter).connect(volume).connect(ctx.destination);source.start();
  return {ctx,update(on:boolean,riding:boolean,moving:boolean,wind:boolean,rain:boolean){
    const t=ctx.currentTime;
    filter.frequency.setTargetAtTime(rain?2300:wind?950:riding?280:470+130*Math.sin(t*.67),t,.1);
    const pulse=riding&&moving?.08*Math.pow(Math.abs(Math.sin(t*6)),12):0;
    volume.gain.setTargetAtTime(on?.065+pulse+(wind?.05:0):0,t,.05);
  }};
}

export function explore(scene:T.Scene,camera:T.PerspectiveCamera,ground:(x:number,y:number)=>number,
  tour:TourStop[],walkAt:(x:number,y:number,h:number)=>void,clock:()=>[number,number],
  setClock:(minutes:number)=>void,toast:(s:string)=>void){
  const dock=document.querySelector('#field-tools')!,button=document.createElement('button');
  button.textContent='Explore';button.id='explore';dock.append(button);
  const menu=document.createElement('dialog');menu.id='journeys';
  menu.innerHTML=`<header><strong>Explore Brookline</strong><button aria-label="Close">×</button></header>
    <h3>Ride the T</h3><div id="departures"></div>
    <p id="service-note">Loading local departures…</p>
    <button id="sound" aria-pressed="false">Street sound · Off</button>
    <h3 id="stamps">Walking passport</h3><p>Walk within 55 m to collect a stamp on this device.</p>
    <button id="trail">Start Coolidge walk · 4 stops</button>
    <div id="walks"></div>`;
  const hud=document.createElement('aside');hud.id='trip';hud.hidden=true;
  hud.innerHTML='<span role="status"></span><button id="speed">1×</button><button id="leave">Exit next stop</button>';
  document.body.append(menu,hud);
  const status=hud.querySelector('span')!,speed=hud.querySelector<HTMLButtonElement>('#speed')!,leave=hud.querySelector<HTMLButtonElement>('#leave')!;
  const stops=menu.querySelector('#departures')!,note=menu.querySelector('#service-note')!;
  menu.querySelector('button')!.onclick=()=>menu.close();
  window.addEventListener('keydown',e=>{if(menu.open)e.stopImmediatePropagation()},true);
  let audio:ReturnType<typeof ambience>|undefined,on=false,guide:TourStop|undefined;
  const sound=menu.querySelector<HTMLButtonElement>('#sound')!;
  sound.onclick=()=>{
    audio??=ambience();void audio.ctx.resume();on=!on;
    sound.setAttribute('aria-pressed',String(on));sound.textContent='Street sound · '+(on?'On':'Off');
  };
  const stamps=new Set<string>();
  try{for(const id of JSON.parse(localStorage.getItem('brookline-walks')||'[]'))stamps.add(id)}catch{}
  const cab=cabin(scene);
  let data:Service|undefined,trip:{r:Route;run:number[];sec:number;exit:number;rate:number;message:string}|undefined;
  const write=(value:string)=>{if(status.textContent!==value)status.textContent=value};
  const trail=['coolidge','jfk','corey','washsq'].map(k=>tour.find(t=>t.key===k)).filter((t):t is TourStop=>!!t);
  let step=-1;
  const next=document.createElement('button');next.textContent='Next';hud.append(next);next.hidden=true;
  next.onclick=()=>{guide=trail[++step];next.hidden=true};
  const startGuide=(t:TourStop)=>{
    menu.close();if(trip||!document.body.classList.contains('walk'))walkAt(camera.position.x,-camera.position.z,0);
    cancel();guide=t;hud.hidden=false;speed.hidden=true;leave.textContent='End walk';
  };
  const trailButton=menu.querySelector<HTMLButtonElement>('#trail')!;
  trailButton.hidden=!trail.length;
  trailButton.onclick=()=>{startGuide(trail[0]);step=0};
  function cancel(){document.body.classList.remove('onboard');next.hidden=true;step=-1;trip=undefined;cab.body.visible=false;hud.hidden=true;guide=undefined;button.textContent='Explore'}
  function departures(){
    if(!data)return;
    const [day,minutes]=clock();
    stops.replaceChildren();
    const dist=([x,y]:number[])=>Math.hypot(camera.position.x-x,camera.position.z+y);
    for(const r of data.routes){
      const select=document.createElement('select'),board=document.createElement('button');
      const row=document.createElement('div'),heading=document.createElement('strong');
      heading.textContent=r.line+' → '+r.stops.at(-1);select.setAttribute('aria-label',heading.textContent+' boarding stop');
      let nearest=Infinity;
      r.indices.slice(0,-1).forEach((k,i)=>{
        const d=dist(r.path[k]);select.add(new Option(r.stops[i]+' · '+Math.round(d)+' m',String(i)));
        if(d<nearest){nearest=d;select.value=String(i)}
      });
      function choose(){
        const i=+select.value,run=nextRun(r,i,day,minutes*60);
        board.disabled=!run;board.textContent=run?'Board '+formatTime(Math.floor((run[0]+times(r,run)[i])/60)):'Last trip passed';
        board.onclick=()=>{
          if(!run)return;
          menu.close();const [x,y]=r.path[r.indices[i]];
          walkAt(x,y,0);cancel();
          trip={r,run,sec:run[0]+times(r,run)[i]-5,exit:r.stops.length-1,rate:1,message:''};
          document.body.classList.add('onboard');
          cab.body.visible=true;cab.trim.material.color.setHex(r.line==='66'?0xecad22:0x006441);
          speed.textContent='1×';speed.hidden=false;leave.textContent='Exit next stop';hud.hidden=false;
          button.textContent='Explore';
        };
      }
      select.onchange=choose;choose();row.append(heading,select,board);stops.append(row);
    }
    note.textContent='Boarding jumps to the selected departure. Typical MBTA service for the week of '+data.week+', Brookline stops only. Simulated, no live predictions.';
  }
  let streets: RoadNet | undefined;
  function matchBuses(net: RoadNet | undefined) {
    streets = net;
    if (net && data) for (const r of data.routes) {
      if (r.line === '66') r.busPath ??= buildBusPath(net,r);
    }
  }
  async function load(){
    try{
      const res=await fetch(import.meta.env.BASE_URL+'data/rides.json');
      if(!res.ok)throw Error();
      data=await res.json();matchBuses(streets);if(menu.open)departures();
    }catch{note.textContent='Timetable unavailable. Reopen to retry.'}
  }
  void load();
  button.onclick=()=>{
    if(!data)void load();else departures();
    menu.querySelector('#stamps')!.textContent='Walking passport · '+stamps.size+' / '+tour.length;
    const walks=menu.querySelector('#walks')!;walks.replaceChildren();
    for(const t of tour){
      const b=document.createElement('button');
      b.textContent=(stamps.has(t.key)?'✓ ':'')+t.title+' · '+Math.round(Math.hypot(camera.position.x-t.x,camera.position.z+t.y))+' m';
      b.onclick=()=>startGuide(t);
      walks.append(b);
    }
    menu.showModal();
  };
  speed.onclick=()=>{if(trip){trip.rate=trip.rate===1?5:trip.rate===5?30:1;speed.textContent=trip.rate+'×'}};
  leave.onclick=()=>{
    if(!trip){cancel();return}
    const p=position(trip.r,trip.run,trip.sec);
    trip.exit=p.dwell>0?p.i:Math.min(p.last,p.i+1);
    leave.textContent='Exit requested';
  };
  let moving=false;
  function tick(dt:number,mode:string,walk:WalkControls,rain:boolean){
    const street=mode!=='atlas'&&mode!=='xray';
    audio?.update(on&&street,!!trip,moving,mode==='jet',rain);
    if(!street){if(trip||guide)cancel();return false}
    if(menu.open)return true;
    if(!trip){
      for(const t of tour){
        const dx=t.x-camera.position.x,dy=t.y+camera.position.z,d=Math.hypot(dx,dy);
        if(mode==='walk'&&d<55&&!stamps.has(t.key)){
          stamps.add(t.key);try{localStorage.setItem('brookline-walks',JSON.stringify([...stamps]))}catch{}
          toast('Passport stamp · '+t.title);
        }
        if(t===guide){
          const bearing=['N','NE','E','SE','S','SW','W','NW'][(Math.round(Math.atan2(dx,dy)*4/Math.PI)+8)%8];
          next.hidden=step<0||step>=trail.length-1||!stamps.has(t.key);
          const turn=Math.atan2(dx,dy)+Math.atan2(camera.matrixWorld.elements[8],camera.matrixWorld.elements[10]);
          const arrow=['↑','↗','→','↘','↓','↙','←','↖'][(Math.round(turn*4/Math.PI)+80)%8];
          write(d<55?t.blurb:arrow+' '+t.title+' · '+bearing+' · '+Math.round(d)+' m direct');
        }
      }
      return false;
    }
    const a=trip;
    a.sec+=dt*a.rate;
    const p=position(a.r,a.run,a.sec);
    moving=p.dwell<0;
    const m=Math.floor(a.sec/60)%1440;
    if(m!==clock()[1])setClock(m);
    const y=ground(p.x,p.y);
    cab.body.position.set(p.x,y,-p.y);cab.body.rotation.y=-p.heading;
    cab.doors.forEach((d,j)=>{d.position.z=Math.sign(d.position.z)*((j%2?.02:.4)+p.door*.79)});
    camera.position.set(p.x,y+2.03,-p.y);
    camera.rotation.set(walk.pitch,walk.yaw-p.heading,0,'YXZ');
    const msg=a.r.line+' · '+(p.dwell>=0?'At '+a.r.stops[p.i]:'Next stop · '+a.r.stops[p.i+1]);
    if(msg!==a.message){
      a.message=msg;write(msg);
      const voice=window.speechSynthesis?.getVoices().find(v=>v.localService&&v.lang.startsWith('en'));
      if(on&&voice){const u=new SpeechSynthesisUtterance(msg);u.voice=voice;speechSynthesis.speak(u)}
    }
    if(p.i>=a.exit&&p.dwell<=3){
      cancel();walk.start(p.x+Math.cos(p.heading)*3,p.y-Math.sin(p.heading)*3,p.heading*180/Math.PI);
      toast('Arrived · '+a.r.stops[p.i]);
    }
    return true;
  }
  return {tick,cancel,matchBuses,riding:()=>!!trip,seconds:()=>trip?.sec,service:()=>data};
}
