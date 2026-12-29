import {createServer} from 'vite';
import {Scene} from 'three';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RoadNet} from '../src/roadnet.ts';
import {fitWidths} from '../src/roadFit.ts';
import {parkingSpaces} from '../src/parkingPlan.ts';
import {buildBusPath} from '../src/busPath.ts';
import {bikeLanes,markingRanges,hasYellow,carPose,travelLanes,busGap} from '../src/vehicleLanes.ts';
import {chain,pathLength,pointAt,position,progress,times} from '../src/timetable.ts';

const read = name => JSON.parse(readFileSync(new URL('../public/data/'+name+'.json',import.meta.url)));
const roads = read('roads').features, net = new RoadNet(roads);
await fitWidths(net,false);
const spaces = parkingSpaces(read('parking').features,net);
const routes = read('rides').routes.filter(r=>!r.line.startsWith('Green-'));
const ranges = markingRanges(net);

// Construct the road and exclusion polygons independently of the route
// matcher. Intersect consecutive parallel offsets to form mitered corners.
const cells = new Map();
function add(poly,kind,way) {
  const xs=poly.map(p=>p[0]),ys=poly.map(p=>p[1]);
  for(let i=Math.floor((Math.min(...xs)-7)/20);i<=Math.floor((Math.max(...xs)+7)/20);i++)
    for(let j=Math.floor((Math.min(...ys)-7)/20);j<=Math.floor((Math.max(...ys)+7)/20);j++){
      const k=i*10000+j;
      if(!cells.has(k))cells.set(k,[]);
      cells.get(k).push({poly,kind,way});
    }
}
for (const [ri,r] of roads.entries()) {
  if(r.kind!=='road'||r.tunnel)continue;
  const pts=[],dirs=[];
  for(let i=0;i<r.c.length;i+=2) {
    const x=r.c[i],y=r.c[i+1],p=pts.at(-1);
    if(!p){pts.push([x,y,0]);continue}
    const len=Math.hypot(x-p[0],y-p[1]);
    if(len<.05)continue;
    dirs.push([(x-p[0])/len,(y-p[1])/len]);
    pts.push([x,y,p[2]+len]);
  }
  const bike=bikeLanes(r);
  for(let i=0;i<dirs.length;i++) {
    const [ax,ay,a]=pts[i],[bx,by,b]=pts[i+1],[hx,hy]=dirs[i];
    function vertex(d,off){
      const [ux,uy]=d===a&&i ? dirs[i-1] : d===b&&dirs[i+1] ? dirs[i+1] : dirs[i];
      const k=off/Math.max(.5,1+hx*ux+hy*uy);
      return [ax+(d-a)*hx-(hy+uy)*k,ay+(d-a)*hy+(hx+ux)*k];
    }
    function strip(start,end,l,h,kind){
      add([vertex(start,l),vertex(end,l),vertex(end,h),vertex(start,h)],kind,r.id);
    }
    strip(a,b,-r.w/2,r.w/2,'pavement');
    for(const [start,end] of ranges[ri]){
      const u=Math.max(start,a),v=Math.min(end,b);
      if(v<=u)continue;
      if(hasYellow(r))strip(u,v,-.19,.19,'yellow');
      if(r.parkLeft)strip(u,v,r.w/2-2.2,r.w/2,'parking');
      if(r.parkRight)strip(u,v,-r.w/2,-r.w/2+2.2,'parking');
      for(const l of bike)if(l.kind!=='shared')strip(u,v,l.centre-l.half,l.centre+l.half,'bike');
    }
  }
}
// Bevel the seam between adjoining way ends.
const ends = new Map();
for(const r of roads)if(r.kind==='road'&&!r.tunnel)for(const c of [r.c,[...r.c.slice(-2),...r.c.slice(-4,-2)]]){
  const [x,y,a,b]=c,l=Math.hypot(a-x,b-y),key=[x,y,r.layer??0].join(',');
  if(!l)continue;
  const hx=(a-x)/l,hy=(b-y)/l;
  const side=[x-hy*r.w/2,y+hx*r.w/2],other=[x+hy*r.w/2,y-hx*r.w/2];
  if(!ends.has(key))ends.set(key,[]);
  for(const t of ends.get(key)){
    if(hx*t.hx+hy*t.hy>-.45)continue;
    const [p,q]=hx*t.hy>hy*t.hx?[t.side,other]:[side,t.other];
    add([[x,y],p,q],'pavement',r.id);
  }
  ends.get(key).push({side,other,hx,hy});
}
function box({x,y,hx,hy},l,w) {
  return [[-l,-w],[l,-w],[l,w],[-l,w]].map(([u,v])=>[x+hx*u-hy*v,y+hy*u+hx*v]);
}
// Clip a convex polygon by a directed line, keeping the left or right side.
function clip(poly,a,b,sign){
  const out=[];
  const dist=p=>sign*((b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]));
  let p=poly.at(-1),d=dist(p);
  for(const q of poly){
    const e=dist(q);
    if((d<0)!==(e<0))out.push([p[0]+(q[0]-p[0])*d/(d-e),p[1]+(q[1]-p[1])*d/(d-e)]);
    if(e>=0)out.push(q);
    p=q;d=e;
  }
  return out;
}
function area(poly) {
  let sum=0;
  for(let i=1;i+1<poly.length;i++)sum+=(poly[i][0]-poly[0][0])*(poly[i+1][1]-poly[0][1])-(poly[i][1]-poly[0][1])*(poly[i+1][0]-poly[0][0]);
  return Math.abs(sum)/2;
}
function subtract(poly,quad){
  const outside=[];
  for(let i=0;i<quad.length&&poly.length;i++){
    const a=quad[i],b=quad[(i+1)%quad.length];
    const piece=clip(poly,a,b,-1);
    if(area(piece)>1e-8)outside.push(piece);
    poly=clip(poly,a,b,1);
  }
  return outside;
}
function clearance(p,poly) {
  let gap=-Infinity;
  function test(hx,hy){
    const extent=6*Math.abs(hx*p.hx+hy*p.hy)+1.31*Math.abs(hy*p.hx-hx*p.hy);
    const values=poly.map(([x,y])=>(x-p.x)*hx+(y-p.y)*hy);
    gap=Math.max(gap,Math.min(...values)-extent,-Math.max(...values)-extent);
  }
  test(p.hx,p.hy);test(-p.hy,p.hx);
  for(let i=0;i<poly.length;i++){
    const [x,y]=poly[i],[a,b]=poly[(i+1)%poly.length],l=Math.hypot(x-a,y-b);
    if(l)test((y-b)/l,(a-x)/l);
  }
  return gap;
}

// Use the actual transit and traffic code without a browser, network or clock.
const loader=await createServer({configFile:false,appType:'custom',optimizeDeps:{noDiscovery:true},
  server:{middlewareMode:true,ws:false,watch:null}});
const [{TrafficSim},{buses},{LiveTransit,routeDirection},{buildStreets}]=await Promise.all(
  ['traffic','bus','liveTransit','linear'].map(name=>loader.ssrLoadModule('/src/'+name+'.ts'))
).finally(()=>loader.close());
globalThis.requestAnimationFrame=fn=>fn();
globalThis.document={createElementNS:()=>({addEventListener(){}}),addEventListener(){},createElement:()=>({getContext:()=>({fillRect(){},fillText(){}})})};
// Check the geometry submitted to the road shader, including the signed
// limits used for one-way dividers and the cut points in the bike mesh.
async function checkPaint(){
  const {streets,bike}=await buildStreets(roads,()=>0,net,[]);
  let yellow=0,dividers=0,exclusive=0;
  for(const mesh of [streets,bike]){
    const {position,aLane,aRInfo,aRUv}=mesh.geometry.attributes;
    assert.equal(aLane.count,position.count);
    assert.equal(position.count,mesh.userData.faceOwner.length*3);
    for(let i=0;i<position.count;i+=3){
      const ri=mesh.userData.faceOwner[i/3],r=roads[ri];
      if(r.kind!=='road')continue;
      const u=(aRUv.getX(i)+aRUv.getX(i+1)+aRUv.getX(i+2))/3;
      const marked=ranges[ri].some(([a,b])=>a<=u&&u<=b);
      if(mesh===bike){
        assert(marked,'Bicycle paint inside a junction on '+r.id);
        if(aRInfo.getX(i)===5)exclusive++;
        continue;
      }
      if(aRInfo.getX(i)!==0||aLane.getX(i)+aLane.getY(i)===0)continue;
      const flags=aRInfo.getZ(i);
      assert.equal(!!(flags&1),marked&&hasYellow(r),r.id+' centre paint');
      if(flags&1)yellow++;
      if(!marked)continue;
      const [low,high]=bounds(r,1);
      assert(Math.abs(aLane.getY(i)+low)<1e-5&&Math.abs(aLane.getX(i)-(r.oneway?high:-bounds(r,-1)[0]))<1e-5,r.id+' paint limits');
      if(aLane.getZ(i)>1||aLane.getW(i)>1)dividers++;
    }
  }
  assert(yellow&&dividers&&exclusive);
}
await checkPaint();
const fleet=buses(()=>0),origin=read('meta').origin;
const renderedBus=fleet.group.getObjectByName('illustrative-buses').instanceMatrix.array;
const live=new LiveTransit(()=>({routes}),origin);
const now=1000000;
live.update(0,now);
const stats={wrongWay:0,unmatched:0,yellow:0,curb:0,parking:0,bike:0,infeasible:0,jumps:0,centre:0,live:0,overlaps:0};
let maxLive=0,maxStep=0,maxCentre=0,checks=0,vehicles=0,encounters=0;
assert(routes.some(r=>r.line==='66'&&routeDirection(r)===0));
assert(routes.some(r=>r.line==='66'&&routeDirection(r)===1));
assert(spaces.length>0);
for(const space of spaces)add(box(space,2.24,.91),'parking',roads[space.ri].id);

// Reconstruct reserved boundaries from the source sides, independently of
// the offsets and lane widths chosen by the matcher.
function bounds(r,t) {
  function limit(side) {
    let b=r.w/2-((side>0?r.parkLeft:r.parkRight)?2.2:0);
    for(const l of bikeLanes(r))if(l.side===side&&l.kind!=='shared')b=Math.min(b,Math.abs(l.centre)-l.half);
    return b;
  }
  return [-limit(-t),r.oneway?limit(t):-.19];
}
function report(kind,r,d,leg,detail) {
  stats[kind]++;
  const way=roads[net.segs[net.edges[leg.edge].seg].ri];
  console.error({kind,line:r.line,direction:routeDirection(r),metres:d,way:way.id,bounds:bounds(way,leg.travel),...detail});
}
for(const r of routes) {
  const path=r.busPath=buildBusPath(net,r),len=pathLength(r),north=routeDirection(r)===0;
  const ways=[];
  for(const [i,leg] of path.legs.entries()){
    const e=net.edges[leg.edge],road=roads[net.segs[e.seg].ri];
    if(i)assert.equal(net.edges[path.legs[i-1].edge].to,e.from,'Disconnected bus path');
    if(ways.at(-1)!==road.id)ways.push(road.id);
  }
  if(r.line==='66'){
    const expected=north?[426450174,50131811,426450180,426612720]:[426612720,50131810,426450181,426450174];
    assert(ways.join(' ').includes(expected.map(n=>'osm-way-'+n).join(' ')),'Incorrect Harvard and Beacon carriageway');
  }
  const samples=new Set([...chain(r),...path.transitions]);
  if(!north&&r.line==='66')for(const d of [932.61,984,1020,1100,2259])samples.add(d);
  for(let d=0;d<len;d+=.25)samples.add(d);
  // Replay a projected vehicle report from each stop and check six-second dwell.
  const run=r.runs[0];
  for(const [i,index] of r.indices.entries()){
    const [x,y]=r.path[index],k=6378137*Math.PI/180;
    live.ingest([{id:'bus',attributes:{route_id:r.line,direction_id:routeDirection(r),
      latitude:origin.lat+y/k,longitude:origin.lon+x/(k*Math.cos(origin.lat*Math.PI/180)),speed:0}}],now+i);
    live.update(0,now+i);
    const v=live.vehicles(now+i)[0];
    assert(v&&routes[v.routeIndex]===r&&Math.abs(v.reportedD-chain(r)[index])<.01,'GPS projection missed stop');
    const sec=run[0]+times(r,run)[i]-3;
    const p=position(r,run,sec);
    assert.equal(p.i,i);assert.equal(p.door,1);
    assert.equal(progress(r,run,sec-2).d,progress(r,run,sec+2).d);
    fleet.begin();fleet.place(r,run,sec,false);
    assert(Math.hypot(p.x-fleet.boxes[0].x,p.y-fleet.boxes[0].y)<.01,'Onboard camera missed bus');
  }
  const v=live.vehicles(now)[0];
  v.d=100;v.reportedD=400;
  live.update(.1,now);
  assert(v.d>100&&v.d<=102,'Forward GPS correction jumped');
  const held=v.d;v.reportedD=0;
  live.update(.1,now);
  assert.equal(v.d,held,'Stale GPS correction reversed the bus');
  let prev,previousD,minClearance=Infinity;
  for(const d of [...samples].sort((a,b)=>a-b)){
    checks++;
    const p=path.at(d);
    assert(p?.leg&&[p.x,p.y,p.hx,p.hy,p.along].every(Number.isFinite),r.line+' unmatched at '+d);
    const edge=net.edges[p.leg.edge],s=net.segs[edge.seg],road=roads[s.ri],t=p.leg.travel;
    const fail=(kind,detail)=>report(kind,r,d,p.leg,detail);
    const [a,b]=pointAt(r,d-3),[x,y]=pointAt(r,d+3);
    if((road.oneway&&t!==1)||edge.fwd!==(t===1)||t*(s.hx*p.hx+s.hy*p.hy)<=0||
        (x-a)*p.hx+(y-b)*p.hy<=0)fail('wrongWay',{});
    if(road.hw==='service'||road.tunnel||Math.hypot(p.x-(a+x)/2,p.y-(b+y)/2)>26)fail('unmatched',{});
    const [low,high]=bounds(road,t),lanes=travelLanes(road,t);
    const width=(high-low)/lanes.length;
    if(!lanes.length||width<2.82-1e-8)fail('infeasible',{clearance:width/2-1.31});
    const car=carPose(net,p.leg.edge,p.along-p.leg.start,0);
    const centreError=Math.max(Math.abs(p.leg.offset-low-width/2),Math.hypot(p.x-car.x,p.y-car.y));
    maxCentre=Math.max(maxCentre,centreError);
    if(centreError>1e-6)fail('centre',{centreError});
    // Feed the identical chainage through the live interpolation and fleet.
    v.reportedD=v.d=d;
    live.update(0,now);
    fleet.begin();fleet.placeAt(r,v.d,v.row,false,v.speed);
    const bus=fleet.boxes[0];
    const error=Math.max(Math.hypot(v.x-p.x,v.y-p.y),Math.hypot(bus.x-p.x,bus.y-p.y));
    const renderError=Math.hypot(renderedBus[12]-p.x,renderedBus[14]+p.y);
    if(renderError>.001||renderedBus[8]*p.hx-renderedBus[10]*p.hy<.999999)fail('live',{renderError});
    maxLive=Math.max(maxLive,error);
    if(error>.01||bus.hx*p.hx+bus.hy*p.hy<.999999||bus.half!==6)fail('live',{error});
    // Subtract the union of all pavement polygons, including junctions.
    // No special cases for turns or transition samples.
    const nearby=cells.get(Math.floor(p.x/20)*10000+Math.floor(p.y/20))??[];
    let remaining=[box(bus,6,1.31)];
    for(const {poly,kind,way} of nearby){
      const gap=clearance(bus,poly);
      if(kind!=='pavement')minClearance=Math.min(minClearance,gap);
      if(gap>=-1e-7)continue;
      if(kind==='pavement')remaining=remaining.flatMap(q=>subtract(q,poly));
      else fail(kind,{obstacle:way,clearance:gap});
    }
    if(remaining.length)fail('curb',{outsideSquareMetres:remaining.reduce((a,q)=>a+area(q),0)});
    if(prev){
      const step=Math.hypot(p.x-prev.x,p.y-prev.y),delta=d-previousD;
      const turn=Math.acos(Math.min(1,p.hx*prev.hx+p.hy*prev.hy));
      maxStep=Math.max(maxStep,step);
      if(p.along<=prev.along||step>1.5*delta+1e-7||turn>.2*delta+1e-6||
        (p.x-prev.x)*prev.hx+(p.y-prev.y)*prev.hy<=0)fail('jumps',{step,delta,turn});
    }
    prev=p;previousD=d;
  }
  console.log(r.line,north?'northbound':'southbound',samples.size,'samples,',r.stops.length,'stops,',path.legs.length,'directed edges,',minClearance.toFixed(4),'m minimum separation from paint or reserved space');
}

// Inspect the matrices of cars that were actually submitted for drawing.
let seed=66;
const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const scene=new Scene(),traffic=new TrafficSim(net,roads,read('traffic'),()=>0,scene,random);
const cars=scene.getObjectByName('traffic');
traffic.cap=140;
for(const r of routes){
  traffic.clear();
  const run=r.runs[0],end=times(r,run).at(-1);
  for(let elapsed=0;elapsed<=end;elapsed+=.2){
    const sec=run[0]+elapsed,d=progress(r,run,sec).d;
    fleet.begin();fleet.place(r,run,sec,false);
    const bus=fleet.boxes[0],p=r.busPath.at(d);
    const onboard=position(r,run,sec);
    assert(Math.hypot(onboard.x-bus.x,onboard.y-bus.y)<.01,'Scheduled camera mismatch');
    fleet.placeAt(r,d,routeDirection(r),false,bus.speed);
    const fromFeed=fleet.boxes.pop();
    const error=Math.hypot(bus.x-fromFeed.x,bus.y-fromFeed.y);
    maxLive=Math.max(maxLive,error);
    if(error>.01)report('live',r,d,p.leg,{error});
    traffic.buses=fleet.boxes;
    traffic.update(.2,bus.x,bus.y,true);
    vehicles+=cars.count;
    const m=cars.instanceMatrix.array;
    for(let j=0;j<cars.count*16;j+=16){
      const x=m[j+12],y=-m[j+14];
      if(Math.hypot(x-bus.x,y-bus.y)>15)continue;
      encounters++;
      const l=Math.hypot(m[j+8],m[j+10]);
      const gap=clearance(bus,box({x,y,hx:m[j+8]/l,hy:-m[j+10]/l},2.55,1.16));
      if(gap<0)report('overlaps',r,d,p.leg,{clearance:gap});
    }
  }
}
assert(encounters>0);
assert.equal(busGap({x:0,y:0,hx:1,hy:0},{x:16,y:0,hx:1,hy:0,half:6,speed:0}),10);
console.log({checks,maxStepMetres:+maxStep.toFixed(4),maxCentreErrorMetres:+maxCentre.toFixed(9),maxLiveErrorMetres:maxLive,carFrames:vehicles,encounters,...stats});
assert.equal(Object.values(stats).reduce((a,b)=>a+b),0,'Bus lane regressions');
