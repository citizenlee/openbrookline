import { busLane, type Travel, type VehiclePose } from './vehicleLanes.ts';
import type { RoadNet } from './roadnet.ts';
import { chain, pathLength, pointAt, type Route } from './timetable.ts';

interface Leg {
  edge: number; start: number; end: number; travel: Travel; offset: number;
}
export interface BusPath {
  legs: Leg[];
  transitions: number[];
  at(d: number): VehiclePose & { leg: Leg; along: number };
}

// Score only connected, directed paths. Integrate distance and heading error
// along each edge, so tiny intersection links are not lost between samples.
function directedPath(net: RoadNet, route: Route) {
  const length = pathLength(route);
  const shape: VehiclePose[] = [];
  for (let d = 0; d < length + 2; d += 2) {
    const [x,y] = pointAt(route,Math.min(d,length));
    const [a,b] = pointAt(route,Math.max(0,d-4)), [c,f] = pointAt(route,Math.min(length,d+4));
    const l = Math.hypot(c-a,f-b) || 1;
    shape.push({x,y,hx:(c-a)/l,hy:(f-b)/l});
  }
  function eligible(e: number) {
    const edge = net.edges[e], r = net.roads[net.segs[edge.seg].ri];
    return r.hw !== 'service' && !r.tunnel && (!r.layer || r.bridge) && busLane(r,edge.fwd ? 1 : -1);
  }
  function terminal(p: VehiclePose) {
    const candidates: {edge: number; along: number; score: number}[] = [];
    net.edges.forEach((v,e) => {
      const s = net.segs[v.seg], t = v.fwd ? 1 : -1;
      const dot = (s.hx*p.hx + s.hy*p.hy)*t;
      if (dot < .6) return;
      const d = Math.max(0,Math.min(s.len,(p.x-s.ax)*s.hx + (p.y-s.ay)*s.hy));
      const score = Math.hypot(p.x-s.ax-d*s.hx,p.y-s.ay-d*s.hy) + 10*(1-dot);
      if (score < 12 && eligible(e)) candidates.push({edge:e,along:v.fwd ? d : s.len-d,score});
    });
    if (!candidates.length) throw Error('No legal road at bus terminal');
    return candidates.sort((a,b)=>a.score-b.score);
  }
  const starts = terminal(shape[0]), last = terminal(shape.at(-1)!)[0];
  const costs = new Map<number,number>(), prev = new Map<number,number>();
  const open = new Set<number>();
  for (const {edge,along,score} of starts) {
    costs.set(edge, net.segs[net.edges[edge].seg].len-along + 4*score);
    open.add(edge);
  }
  while (open.size) {
    let e = -1, best = Infinity;
    for (const i of open) if (costs.get(i)! < best) { best = costs.get(i)!; e = i; }
    if (e === last.edge) break;
    open.delete(e);
    const edge = net.edges[e];
    for (const i of net.out[edge.to]) {
      const v = net.edges[i], s = net.segs[v.seg];
      if (v.seg === edge.seg || !eligible(i) || (costs.get(i) ?? Infinity) <= best) continue;
      const span = i === last.edge ? last.along : s.len;
      const n = Math.ceil(span/2);
      const minor = ['residential','living_street','unclassified'].includes(net.roads[s.ri].hw);
      let cost = best;
      for (let k = 0; k < n; k++) {
        const [x,y,hx,hy] = net.edgePoint(i,(k+.5)*span/n);
        let error = Infinity;
        for (const p of shape) {
          const dx = p.x-x, dy = p.y-y;
          const d2 = dx*dx + dy*dy;
          if (d2 > 26*26 || d2 >= error) continue;
          error = Math.min(error,d2 + 60*(1-p.hx*hx-p.hy*hy));
        }
        if (!Number.isFinite(error)) { cost = Infinity; break; }
        cost += span/n * (1 + error/30 + (minor ? 2 : 0));
      }
      if (cost < (costs.get(i) ?? Infinity)) {
        costs.set(i,cost); prev.set(i,e); open.add(i);
      }
    }
  }
  if (!costs.has(last.edge)) throw Error('No connected bus path within the route corridor');
  const edges = [last.edge];
  while (prev.has(edges[0])) edges.unshift(prev.get(edges[0])!);
  const first = starts.find(p => p.edge === edges[0])!;
  let start = -first.along;
  const legs = edges.map(edge => {
    const v = net.edges[edge], s = net.segs[v.seg], travel: Travel = v.fwd ? 1 : -1;
    const offset = busLane(net.roads[s.ri], travel)!.centre;
    const leg = {edge,start,end:start+s.len,travel,offset};
    start = leg.end;
    return leg;
  });
  return {legs,total:legs.at(-1)!.start + last.along};
}

/** Berths set back along the lane from the mapped stop point, in metres, so both doors
 * face straight curb clear of the crosswalk. Estimated: see BASELINE.md. */
const BERTHS = [
  { x: 1588.4, y: 1936.7, back: 8.5 }, // Harvard St @ Beacon St, northbound
];

export function buildBusPath(net: RoadNet, route: Route): BusPath {
  const {legs,total} = directedPath(net,route);
  const length = pathLength(route);
  function legAt(s: number) {
    let lo = 0, hi = legs.length-1;
    while (lo < hi) {
      const mid = (lo+hi)>>1;
      if (s < legs[mid].end) hi = mid; else lo = mid+1;
    }
    return legs[lo];
  }
  // Pin the timetable at stops. Project on the matched route only, preserving
  // the order and positive slope of the original chainage between stops.
  const anchors = route.indices.map(i => {
    const [x,y] = route.path[i];
    let best = Infinity, s = 0;
    for (const leg of legs) {
      const [a,b,hx,hy] = net.edgePoint(leg.edge,0);
      const q = Math.max(0,Math.min(leg.end-leg.start,(x-a)*hx+(y-b)*hy));
      const dist = Math.hypot(x-a-q*hx,y-b-q*hy);
      if (dist < best) { best = dist; s = leg.start+q; }
    }
    const berth = BERTHS.find(b => Math.hypot(b.x-x,b.y-y) < 1);
    if (berth) s -= berth.back;
    return {d:chain(route)[i],s};
  });
  anchors[0].s = 0; anchors.at(-1)!.s = total;
  for (let i=1; i<anchors.length; i++) {
    if (anchors[i].s <= anchors[i-1].s || anchors[i].d <= anchors[i-1].d) throw Error('Bus stops out of order');
  }
  function map(value: number, from: 's'|'d', to: 's'|'d') {
    let i = 1;
    while (i < anchors.length-1 && value > anchors[i][from]) i++;
    const a = anchors[i-1], b = anchors[i];
    return a[to] + (value-a[from])*(b[to]-a[to])/(b[from]-a[from]);
  }

  // A symmetric triangular filter rounds bends and spreads changes in lane
  // offset across the approach. Extrapolate at the terminals to keep tangents.
  const step = .25, pad = 18/step + 2;
  const shifts = legs.slice(1).filter((leg,i) => Math.abs(leg.offset-legs[i].offset) > .1);
  const turns = legs.slice(1).filter((leg,i) => {
    const [,,ax,ay] = net.edgePoint(legs[i].edge,0);
    const [,,bx,by] = net.edgePoint(leg.edge,0);
    return ax*bx+ay*by < .5;
  });
  const raw: number[][] = [];
  for (let i=-pad; i<=Math.ceil(total/step)+pad; i++) {
    const s = i*step, leg = legAt(s);
    const [x,y,hx,hy] = net.edgePoint(leg.edge,s-leg.start);
    // Start a merge before a narrowing and wait for the wider pavement
    // before moving outward. Keep the cross-section in the local heading.
    let offset = leg.offset;
    for (const other of [legAt(s-7),legAt(s+7)]) {
      if (Math.abs(offset) > Math.abs(other.offset) && Math.abs(offset-other.offset) > .3) offset = other.offset;
    }
    raw.push([x-hy*offset,y+hx*offset]);
  }
  const points: number[][] = [];
  for (let i=-1; i<=Math.ceil(total/step)+2; i++) {
    // A tight junction turn needs a larger turning radius than a bend.
    let radius = 9;
    for (const shift of shifts) {
      const t = Math.max(0,Math.min(1,(25-Math.abs(i*step-shift.start))/10));
      radius = Math.max(radius,9+3*t*t*(3-2*t));
    }
    for (const turn of turns) {
      const t = Math.max(0,Math.min(1,(30-Math.abs(i*step-turn.start))/16));
      radius += (18-radius)*t*t*(3-2*t);
    }
    let x=0, y=0, weight=0;
    for (let j=1-Math.ceil(radius/step); j<radius/step; j++) {
      const w = radius-Math.abs(j)*step, p = raw[i+j+pad];
      x += p[0]*w; y += p[1]*w; weight += w;
    }
    points.push([x/weight,y/weight]);
  }
  // Cubic interpolation gives a common tangent on either side of each
  // sample. Cars on the same through lane use the same curve in road metres.
  function pose(along: number) {
    const i = Math.floor(along/step)+1, t = along/step-(i-1);
    function component(axis: number) {
      const a = points[i-1][axis], b = points[i][axis], c = points[i+1][axis], d = points[i+2][axis];
      const u = (c-a)/2, v = (d-b)/2;
      const k = 3*(c-b)-2*u-v, m = u+v-2*(c-b);
      return [b+t*(u+t*(k+t*m)),u+t*(2*k+3*t*m)];
    }
    const [x,dx] = component(0), [y,dy] = component(1);
    const len = Math.hypot(dx,dy);
    return {x,y,hx:dx/len,hy:dy/len};
  }
  for (const leg of legs) {
    net.edges[leg.edge].through = d => {
      const s = leg.start+d;
      return s >= 0 && s <= total ? pose(s) : undefined;
    };
  }
  return {
    legs, transitions: legs.slice(1).map(l=>map(l.start,'s','d')),
    at(d) {
      const along = map(Math.max(0,Math.min(length,d)),'d','s');
      return {...pose(along),leg:legAt(along),along};
    },
  };
}
