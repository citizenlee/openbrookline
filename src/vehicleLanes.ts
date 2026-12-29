// Offsets are positive left of travel. Multiply by travel to get the signed
// offset in stored way coordinates (as used by RoadNet and bicycle ribbons).
import type { Road } from './data.ts';
import type { RoadNet, Seg } from './roadnet.ts';
import { bikeLanes, PARKING_WIDTH } from './bikelane.ts';

export { bikeLanes, PARKING_WIDTH };
export const BUS_HALF_WIDTH = 1.31, BUS_HALF_LENGTH = 6;
// Conservative envelope including the crossover trim and mirrors.
const CAR_HALF_LENGTH = 2.55, CAR_HALF_WIDTH = 1.16;
export const MIN_LANE = 2 * (BUS_HALF_WIDTH + .1);
export const YELLOW_OFFSET = .14, YELLOW_WIDTH = .1;
export const CENTERLINE_GAP = YELLOW_OFFSET + YELLOW_WIDTH / 2;
export type Travel = 1 | -1;
export interface TravelLane { index: number; centre: number; width: number; low: number; high: number }

export function laneBounds(road: Road) {
  const halfWidth = road.w / 2;
  let left = halfWidth - (road.parkLeft ? PARKING_WIDTH : 0);
  let right = halfWidth - (road.parkRight ? PARKING_WIDTH : 0);
  for (const lane of bikeLanes(road)) {
    if (lane.kind === 'shared') continue;
    const inner = Math.abs(lane.centre) - lane.half;
    if (lane.side > 0) left = Math.min(left, inner);
    else right = Math.min(right, inner);
  }
  return { halfWidth, left, right };
}

/** Outermost first. Do not infer extra through lanes from an odd total or
 * divide a narrow fitted approach into implausibly thin parallel lanes. */
export function travelLanes(road: Road, travel: Travel): TravelLane[] {
  if (road.kind !== 'road' || (road.oneway && travel < 0)) return [];
  const { left, right } = laneBounds(road);
  const low = travel > 0 ? -right : -left, high = road.oneway ? left : -CENTERLINE_GAP;
  const span = high - low;
  if (span < 2 * CAR_HALF_WIDTH) return [];
  const tagged = travel > 0 ? road.lanesForward : road.lanesBackward;
  const nominal = tagged ?? (road.oneway ? road.lanes ?? 1 : Math.floor((road.lanes ?? 2) / 2));
  const count = Math.max(1, Math.min(nominal, Math.floor(span / MIN_LANE)));
  const width = span / count;
  return Array.from({ length: count }, (_, index) => ({
    index, width, low: low + index * width, high: low + (index + 1) * width, centre: low + (index + .5) * width,
  }));
}

export function laneCenters(road: Road, travel: Travel) {
  return travelLanes(road, travel).map(l => l.centre);
}

export function busLane(road: Road, travel: Travel) {
  const lane = travelLanes(road, travel)[0];
  return lane && lane.width >= MIN_LANE ? lane : null;
}

export function hasYellow(road: Road) {
  return road.kind === 'road' && !road.oneway && (['trunk','primary','secondary','tertiary','trunk_link','primary_link','secondary_link'].includes(road.hw)
    || (road.lanes ?? 0) >= 2 && road.hw !== 'residential');
}

export interface VehiclePose { x: number; y: number; hx: number; hy: number }
export interface BusBox extends VehiclePose { half: number; speed: number }

export function carPose(net: RoadNet, edge: number, d: number, lane: number): VehiclePose | null {
  const e = net.edges[edge], s = net.segs[e.seg];
  const through = lane === 0 && e.through?.(d);
  if (through) return through;
  const offset = travelLanes(net.roads[s.ri], e.fwd ? 1 : -1)[lane]?.centre;
  if (offset == null) return null;
  const [x,y,hx,hy] = net.edgePoint(edge,d);
  return { x: x - hy * offset, y: y + hx * offset, hx, hy };
}

export function overlapsBus(car: VehiclePose, bus: BusBox) {
  const dx = car.x - bus.x, dy = car.y - bus.y;
  if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return false;
  const dot = Math.abs(car.hx * bus.hx + car.hy * bus.hy);
  const cross = Math.abs(car.hy * bus.hx - car.hx * bus.hy);
  return Math.abs(dx * bus.hx + dy * bus.hy) < bus.half + CAR_HALF_LENGTH * dot + CAR_HALF_WIDTH * cross &&
    Math.abs(dy * bus.hx - dx * bus.hy) < BUS_HALF_WIDTH + CAR_HALF_LENGTH * cross + CAR_HALF_WIDTH * dot &&
    Math.abs(dx * car.hx + dy * car.hy) < CAR_HALF_LENGTH + bus.half * dot + BUS_HALF_WIDTH * cross &&
    Math.abs(dy * car.hx - dx * car.hy) < CAR_HALF_WIDTH + bus.half * cross + BUS_HALF_WIDTH * dot;
}

export type Range = [number,number];
/** Painted intervals outside the estimated intersection of the road ribbons.
 * Ranges use metres along the stored polyline, including intermediate nodes. */
export function markingRanges(net: RoadNet) {
  const incident: Seg[][] = net.nodes.map(()=>[]);
  const cuts = net.roads.map(()=>[] as Range[]);
  const lengths = new Float64Array(net.roads.length);
  for (const s of net.segs) if (s.drive) {
    incident[s.na].push(s); incident[s.nb].push(s);
    lengths[s.ri] = s.s0+s.len;
  }
  function cut(s: Seg, node: number, d: number) {
    const ri = s.ri, r = net.roads[ri], links = incident[node];
    let reach = 0;
    function intersect(t: Seg) {
      const sin = Math.abs(t.hx*s.hy-t.hy*s.hx);
      if (sin < .35) return;
      const cos = Math.abs(t.hx*s.hx+t.hy*s.hy);
      reach = Math.max(reach,Math.min(18,(t.halfW+s.halfW*cos)/sin+3));
    }
    if (links.length >= 3) {
      reach = s.halfW+3;
      links.forEach(intersect);
    } else if (links.length === 1) {
      // Simplification can remove the corresponding vertex on a through road.
      const [x,y] = net.nodes[node];
      const hit = net.nearest(x,y,2,t=>t.drive && t.ri!==ri && net.roads[t.ri].layer===r.layer);
      if (hit) {
        intersect(hit.seg);
        const at = hit.seg.s0+hit.seg.len*hit.t;
        cuts[hit.seg.ri].push([at-s.halfW-3,at+s.halfW+3]);
      }
    }
    if (reach) cuts[ri].push([d-reach,d+reach]);
  }
  for (const s of net.segs) if (s.drive) {
    cut(s,s.na,s.s0); cut(s,s.nb,s.s0+s.len);
  }
  return cuts.map((gaps,i) => {
    const ranges: Range[] = [];
    let at = 0;
    for (const [a,b] of gaps.sort((a,b)=>a[0]-b[0])) {
      if (a > at) ranges.push([at,a]);
      at = Math.max(at,b);
    }
    if (at < lengths[i]) ranges.push([at,lengths[i]]);
    return ranges;
  });
}

/** Effective following gap, including a crossing bus's near-term sweep. */
export function busGap(car: VehiclePose, bus: BusBox) {
  const dx = bus.x-car.x, dy = bus.y-car.y;
  const ahead = dx*car.hx+dy*car.hy;
  if (ahead <= 0 || ahead > 45) return Infinity;
  const side = dy*car.hx-dx*car.hy;
  const cross = car.hx*bus.hy-car.hy*bus.hx;
  const dot = car.hx*bus.hx+car.hy*bus.hy;
  const margin = 1.2 + BUS_HALF_WIDTH*Math.abs(dot) + bus.half*Math.abs(cross);
  const projected = side + 3*Math.max(0,bus.speed)*cross;
  if (Math.min(side,projected) > margin || Math.max(side,projected) < -margin) return Infinity;
  return ahead - bus.half*Math.abs(dot) - BUS_HALF_WIDTH*Math.abs(cross);
}
