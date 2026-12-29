import type { BusPath } from './busPath.ts';
export type Route={busPath?:BusPath;line:string;path:number[][];stops:string[];indices:number[];runs:number[][];profiles:number[][][]};
export type Service={week:string;routes:Route[]};
const distances=new WeakMap<Route,number[]>();
export function chain(r:Route){
  let a=distances.get(r);
  if(!a){
    a=[0];
    for(let i=1;i<r.path.length;i++){
      const [x,y]=r.path[i-1];
      a.push(a[i-1]+Math.hypot(r.path[i][0]-x,r.path[i][1]-y));
    }
    distances.set(r,a);
  }
  return a;
}
/** Dwell at each stop in seconds: 12 s for light rail, 6 s for buses. Illustrative. */
export const dwellOf=(r:Route)=>r.line==='66'?6:12;
/** Total length of the route path in metres. */
export const pathLength=(r:Route)=>chain(r)[r.path.length-1];
// Some minute-rounded bus times tie. Interpolate intermediate stops inside the published interval.
const offsets=new WeakMap<number[][],number[]>();
export function times(r:Route,run:number[]){
  const p=r.profiles[run[1]];
  if(offsets.has(p))return offsets.get(p)!;
  const t=p.map(a=>a[1]);
  for(let i=1;i<t.length;i++)if(t[i]<=t[i-1]){
    let j=i+1;
    while(j<t.length&&t[j]<=t[i-1])j++;
    if(j===t.length){
      for(let k=i;k<t.length;k++)t[k]=t[k-1]+18;
    }else for(let k=i;k<j;k++)t[k]=t[i-1]+(t[j]-t[i-1])*(k-i+1)/(j-i+1);
    i=j;
  }
  offsets.set(p,t);return t;
}
export function nextRun(r:Route,i:number,day:number,sec:number){
  let best=Infinity,chosen:number[]|undefined;
  for(const run of r.runs){
    if(!(run[2]&(1<<day)))continue;
    const dep=run[0]+times(r,run)[i];
    if(dep>=sec&&dep<best){best=dep;chosen=run}
  }
  return chosen;
}
/** Timetable progress: distance along the path `d` at the stop reference, stop index `i`, dwell seconds and last index. */
export function progress(r:Route,run:number[],seconds:number){
  const t=times(r,run),elapsed=seconds-run[0],last=t.length-1,dwellSec=dwellOf(r);
  let i=0;while(i<last&&elapsed>=t[i+1]-dwellSec)i++;
  const dwell=t[i]-elapsed;
  const f=i===last?0:Math.max(0,Math.min(1,-dwell/Math.max(1,t[i+1]-dwellSec-t[i])));
  const a=chain(r),start=a[r.indices[i]],end=a[r.indices[Math.min(last,i+1)]];
  const d=start+(end-start)*f*f*(3-2*f);
  return {d,i,dwell,last};
}
/** Point at distance `m` along the route path, extrapolating straight past either end. */
export function pointAt(r:Route,m:number):[number,number]{
  const a=chain(r),p=r.path,n=p.length;
  if(m<=0){
    const dx=p[1][0]-p[0][0],dy=p[1][1]-p[0][1],l=Math.hypot(dx,dy)||1;
    return [p[0][0]+dx/l*m,p[0][1]+dy/l*m];
  }
  const len=a[n-1];
  if(m>=len){
    const dx=p[n-1][0]-p[n-2][0],dy=p[n-1][1]-p[n-2][1],l=Math.hypot(dx,dy)||1,e=m-len;
    return [p[n-1][0]+dx/l*e,p[n-1][1]+dy/l*e];
  }
  let k=1;
  while(k<n-1&&a[k]<m)k++;
  const u=(m-a[k-1])/Math.max(.001,a[k]-a[k-1]);
  return [p[k-1][0]+(p[k][0]-p[k-1][0])*u,p[k-1][1]+(p[k][1]-p[k-1][1])*u];
}
/** Rendered position, retaining the original timetable distance for GPS and dwell. */
export function routePose(r:Route,d:number){
  if(r.busPath){
    const {x,y,hx,hy}=r.busPath.at(d);
    return {x,y,heading:Math.atan2(hx,hy)};
  }
  const [ax,ay]=pointAt(r,d-5),[bx,by]=pointAt(r,d+5),[x,y]=pointAt(r,d);
  return {x,y,heading:Math.atan2(bx-ax,by-ay)};
}
export function position(r:Route,run:number[],seconds:number){
  const {d,i,dwell,last}=progress(r,run,seconds);
  const dwellSec=dwellOf(r);
  return {...routePose(r,d),i,dwell,last,
    door:Math.max(0,Math.min(1,dwell,dwellSec-dwell))};
}

/** Oriented-box overlap test for two trolley envelopes (body + nose, both sections). */
export interface TrainPose{x:number;y:number;hx:number;hy:number}
function boxHit(ax:number,ay:number,ahx:number,ahy:number,al:number,aw:number,
                bx:number,by:number,bhx:number,bhy:number,bl:number,bw:number){
  const dx=bx-ax,dy=by-ay;
  for(const [hx,hy] of [[ahx,ahy],[bhx,bhy]]){
    const u=Math.abs(dx*hx+dy*hy),w=Math.abs(dy*hx-dx*hy);
    const dot=Math.abs(ahx*hx+ahy*hy),cross=Math.abs(ahx*hy-ahy*hx);
    if(u>=al+bl*dot+bw*cross)return false;
    if(w>=aw+bl*cross+bw*dot)return false;
  }
  return true;
}
export function trainOverlap(a:TrainPose,b:TrainPose){
  // body z .4–10.7 (half 5.15, half-width 1.15), nose z 10.7–11.1 (half .2, half-width .95)
  for(const s of [1,-1])for(const [zc,hl,hw] of [[5.55,5.15,1.15],[10.9,.2,.95]]){
    const ax=a.x+a.hx*s*zc,ay=a.y+a.hy*s*zc;
    for(const t of [1,-1])for(const [zc2,hl2,hw2] of [[5.55,5.15,1.15],[10.9,.2,.95]]){
      const bx=b.x+b.hx*t*zc2,by=b.y+b.hy*t*zc2;
      if(boxHit(ax,ay,a.hx,a.hy,hl,hw,bx,by,b.hx,b.hy,hl2,hw2))return true;
    }
  }
  return false;
}
