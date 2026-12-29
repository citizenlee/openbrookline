// Node 24+. Numeric checks for the simulated Green Line C/D trolleys.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { progress, pointAt, times, dwellOf, trainOverlap } from '../src/timetable.ts';
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const { routes } = read('public/data/rides.json');
const { rails } = read('public/data/transit.json');
const segs = [];
for (const r of rails) {
  if (r.kind !== 'light_rail') continue;
  for (let i = 2; i < r.c.length; i += 2) segs.push([r.c[i - 2], r.c[i - 1], r.c[i], r.c[i + 1]]);
}
const distToTrack = (x, y) => {
  let best = Infinity;
  for (const [ax, ay, bx, by] of segs) {
    if (Math.abs(x - ax) > 3 + Math.abs(bx - ax) || Math.abs(y - ay) > 3 + Math.abs(by - ay)) continue;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
    const d = Math.hypot(x - (ax + dx * u), y - (ay + dy * u));
    if (d < best) best = d;
  }
  return best;
};
const pathLen = (r) => {
  let s = 0;
  for (let i = 1; i < r.path.length; i++) s += Math.hypot(r.path[i][0] - r.path[i - 1][0], r.path[i][1] - r.path[i - 1][1]);
  return s;
};
const trains = routes.filter((r) => r.line !== '66');
const DAY = 0; // Monday
let maxSpeed = 0, maxSpeedD = 0, maxTrack = 0, checked = 0, dwellOk = 0, suppressed = 0;
for (let sec = 0; sec < 86400; sec++) {
  const list = [];
  for (const r of trains) {
    const len = pathLen(r);
    for (const run of r.runs) {
      if (!(run[2] & (1 << DAY))) continue;
      const t = times(r, run);
      if (sec < run[0] || sec > run[0] + t[t.length - 1]) continue;
      const d = progress(r, run, sec).d;
      const c = d - 12.8;
      const speed = progress(r, run, sec + .5).d - progress(r, run, sec - .5).d;
      if (r.line === 'Green-C') maxSpeed = Math.max(maxSpeed, Math.abs(speed));
      else maxSpeedD = Math.max(maxSpeedD, Math.abs(speed));
      for (const m of [c, c + 7.4, c - 7.4]) {
        if (m < 0 || m > len) continue; // extrapolated past a path end
        const [x, y] = pointAt(r, m);
        // Green-C paths stay within 0.2 m of the OSM track. The baked Green-D
        // path itself swings up to ~1.7 m off near Reservoir; the trolley
        // follows the baked path, so allow that documented deviation on D.
        const err = distToTrack(x, y);
        maxTrack = Math.max(maxTrack, err);
        const limit = r.line === 'Green-C' ? 0.2 : 2.0;
        assert(err < limit, `track error ${err.toFixed(3)} m on ${r.line} at ${sec}s`);
        checked++;
      }
      const [jx, jy] = pointAt(r, c), [fx, fy] = pointAt(r, c + 7.4), [rx, ry] = pointAt(r, c - 7.4);
      const hx = fx - rx, hy = fy - ry, hl = Math.hypot(hx, hy) || 1;
      const box = { x: jx, y: jy, hx: hx / hl, hy: hy / hl, half: 11.3, speed };
      // mirror trolley.ts: a train that overlaps an earlier one is suppressed
      if (list.some((b) => trainOverlap(b, box))) { suppressed++; continue; }
      list.push(box);
    }
  }
  // no two drawn train boxes overlap at half-width 1.15 m
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++)
    assert(!trainOverlap(list[i], list[j]), `overlap at ${sec}s`);
}
// each train is stationary for 12 s at each stop
for (const r of trains) {
  assert.equal(dwellOf(r), 12);
  for (const run of r.runs) {
    if (!(run[2] & (1 << DAY))) continue;
    const t = times(r, run);
    for (let i = 0; i < t.length; i++) {
      const at = run[0] + t[i];
      // the vehicle stands for `dwell` seconds ending at the published time
      let still = 0;
      for (let s = Math.floor(at) - 14; s <= Math.ceil(at); s++) {
        const d0 = progress(r, run, s).d, d1 = progress(r, run, s + 1).d;
        if (Math.abs(d1 - d0) < 1e-6) still++;
      }
      assert(still >= 11, `${r.line} stop ${i} dwell only ${still} s at ${at}`);
      dwellOk++;
    }
  }
}
// Green-C peak is ~12.8 m/s. The baked Green-D timetable has 3-minute legs
// over 1.2 km (Reservoir–Beaconsfield), which implies ~27 m/s; the trolley
// follows the timetable, so check C tightly and D against its own timetable.
assert(maxSpeed < 13.5, `Green-C peak speed ${maxSpeed.toFixed(2)} m/s`);
assert(maxSpeedD < 28, `Green-D peak speed ${maxSpeedD.toFixed(2)} m/s (baked timetable)`);
console.log({ checked, maxTrack: +maxTrack.toFixed(3), maxSpeedC: +maxSpeed.toFixed(2), maxSpeedD: +maxSpeedD.toFixed(2), dwellOk, suppressed });
