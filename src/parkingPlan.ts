import { busLane, markingRanges, PARKING_WIDTH } from './vehicleLanes.ts';
import type { Parking } from './data.ts';
import type { RoadNet } from './roadnet.ts';

type Point = { x: number; y: number };
type Pose = Point & { hx: number; hy: number; index: number };

export function sample(c: number[], step: number, start: number, visit: (x: number, y: number, hx: number, hy: number) => void) {
  let d = start;
  for (let i = 2; i < c.length; i += 2) {
    const dx = c[i] - c[i - 2], dy = c[i + 1] - c[i - 1], len = Math.hypot(dx, dy);
    if (!len) continue;
    for (; d < len; d += step) visit(c[i - 2] + dx * d / len, c[i - 1] + dy * d / len, dx / len, dy / len);
    d -= len;
  }
}

// Allocate curb space before lane paint, lane assist and traffic use the road widths.
export function parkingSpaces(zones: Parking[], net: RoadNet) {
  const spaces: (Pose & { curbX: number; curbY: number; ri: number; d: number })[] = [];
  for (const dataset of ['onstreet', 'osm', 'meters']) zones.forEach((z, index) => {
    if (z.dataset !== dataset || !['permit', 'metered', 'time_limited', 'osm_lane'].includes(z.kind)) return;
    function curb(x: number, y: number, ux: number, uy: number) {
      const n = net.nearest(x, y, 20, s => {
        const r = net.roads[s.ri];
        return s.drive && !r.bridge && !r.tunnel && r.hw !== 'service' && s.halfW >= 3.3 &&
          (!z.road || z.road === r.id) && (!ux && !uy || Math.abs(s.hx * ux + s.hy * uy) > .75);
      }, (s, _, d) => Math.abs(d - s.halfW) < 5);
      if (!n) return;
      const { hx, hy, halfW } = n.seg;
      const side = z.side ?? Math.sign(n.side);
      if (!side) return;
      const off = side * (halfW - PARKING_WIDTH / 2 - .1);
      const px = n.px - hy * off, py = n.py + hx * off;
      if (Math.hypot(px - x, py - y) > 6) return;
      const road = net.roads[n.seg.ri];
      // A curb record does not establish that a full parking strip fits
      // inside the fitted pavement alongside a dedicated cycle facility.
      const proposed = { ...road, [side > 0 ? 'parkLeft' : 'parkRight']: true };
      if (!busLane(proposed, road.oneway || side < 0 ? 1 : -1)) return;
      if (side > 0) road.parkLeft = true;
      else road.parkRight = true;
      const direction = side > 0 && !road.oneway ? -1 : 1;
      spaces.push({ x: px, y: py, hx: hx * direction, hy: hy * direction, index, curbX: x, curbY: y, ri:n.seg.ri, d:n.seg.s0+n.t*n.seg.len });
    }
    if (dataset === 'meters') curb(z.c[0], z.c[1], 0, 0);
    else sample(z.c, 6.3, 3.15, curb);
  });
  const ranges = markingRanges(net);
  return spaces.filter(({ri,d}) => ranges[ri].some(([a,b]) => a+2.35 <= d && d <= b-2.35));
}
