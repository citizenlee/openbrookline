import type { RoadNet } from './roadnet.ts';

const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

/**
 * Many OSM width tags in Brookline are right-of-way widths (40, 50 or 80 ft): drawn literally, asphalt
 * runs under the sidewalks to the shopfronts and lane paint lands on the pavement. Where parallel
 * sidewalks are mapped, narrow the drawn street to the gap between them. ESTIMATED: see BASELINE.md.
 * The tag itself is kept in wTag for the inspector and for corrections. Nothing is ever widened.
 */
export async function fitWidths(net: RoadNet, yieldFrames = true) {
  const roads = net.roads, own = new Map<number, number[]>();
  net.segs.forEach((s, i) => {
    const r = roads[s.ri];
    if (r.kind !== 'road' || !s.drive || r.hw === 'service' || r.bridge || r.tunnel || r.verified) return;
    if (!own.has(s.ri)) own.set(s.ri, []);
    own.get(s.ri)!.push(i);
  });
  const middle = (a: number[]) => a.sort((p, q) => p - q)[a.length >> 1];
  const fitted = new Map<number, number>();
  let start = performance.now();
  for (const [ri, segs] of own) {
    if (yieldFrames && performance.now() - start > 14) { await nextFrame(); start = performance.now(); }
    const r = roads[ri], sides: [number[], number[]] = [[], []];
    for (const i of segs) {
      const s = net.segs[i], n = Math.max(1, Math.round(s.len / 5));
      for (let k = 0; k < n; k++) {
        const d = (k + .5) / n * s.len, x = s.ax + s.hx * d, y = s.ay + s.hy * d;
        for (const side of [0, 1]) {
          const hit = net.nearest(x, y, s.halfW + 2.5, t => roads[t.ri].kind === 'sidewalk' && Math.abs(t.hx * s.hx + t.hy * s.hy) > .9,
            t => {
              const q = Math.max(0, Math.min(t.len, (x - t.ax) * t.hx + (y - t.ay) * t.hy));
              return (s.hx * (t.ay + t.hy * q - y) - s.hy * (t.ax + t.hx * q - x)) * (side ? -1 : 1) > 0;
            });
          if (hit) sides[side].push(hit.dist - hit.seg.halfW);
        }
      }
    }
    const gaps = sides.filter(a => a.length).map(middle);
    if (!gaps.length) continue;
    const floor = Math.max(2.4, (r.lanes ?? (r.oneway ? 1 : 2)) * 1.4);
    fitted.set(ri, Math.max(floor, Math.min(...gaps)));
  }
  // Short links inside a junction have no parallel walk: they continue the street they join.
  for (let pass = 0; pass < 2; pass++) for (const [ri, segs] of own) {
    if (fitted.has(ri) || !roads[ri].name) continue;
    const ends = [net.segs[segs[0]].na, net.segs[segs[segs.length - 1]].nb];
    for (const [rj, half] of fitted) {
      if (roads[rj].name !== roads[ri].name || !!roads[rj].oneway !== !!roads[ri].oneway || Math.abs(roads[rj].w - roads[ri].w) > 1) continue;
      const other = own.get(rj)!;
      if (ends.includes(net.segs[other[0]].na) || ends.includes(net.segs[other[other.length - 1]].nb)) { fitted.set(ri, half); break; }
    }
  }
  let count = 0;
  for (const [ri, half] of fitted) {
    const r = roads[ri];
    if (r.wTag != null || r.w / 2 <= half + .4) continue;
    r.wTag = r.w;
    r.w = Math.round(half * 20) / 10;
    for (const i of own.get(ri)!) net.segs[i].halfW = r.w / 2;
    count++;
  }
  return count;
}
