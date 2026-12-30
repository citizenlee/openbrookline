import type { Building, NewsItem } from './data';
import type { BuildingLayer } from './buildings';
import type { Footprints } from './footprints';

export type Point = { x: number; y: number };
export type Position = Point & { z: number };
export type Perch = Position & { heading: number; slope?: number; type: string; buildingId: string | null };
export type Sample = (x: number, y: number, r?: number) => number;
export const fallback = [
  { x: 562.6, y: 2014.6 },
  { x: 425.5, y: 1658 },
  { x: 1580.4, y: 1965.5 },
];
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export function order<T extends Point>(items: T[]) {
  const rest = items.slice(),
    result: T[] = [];
  while (rest.length) {
    const last = result.at(-1);
    if (last) rest.sort((a, b) => distance(last, a) - distance(last, b));
    result.push(rest.shift()!);
  }
  return result;
}
// Index conservative roof envelopes once. Each query uses the requested corridor radius.
export function roofIndex(buildings: Pick<Building, 'rings' | 'gnd' | 'h'>[]): Sample {
  type Box = { l: number; r: number; b: number; t: number; z: number };
  const grid = new Map<number, Box[]>(),
    cell = (v: number) => Math.floor(v / 32);
  for (const building of buildings) {
    const box = { l: Infinity, r: -Infinity, b: Infinity, t: -Infinity, z: building.gnd + building.h };
    const ring = building.rings[0];
    for (let i = 0; i < ring.length; i += 2) {
      box.l = Math.min(box.l, ring[i]);
      box.r = Math.max(box.r, ring[i]);
      box.b = Math.min(box.b, ring[i + 1]);
      box.t = Math.max(box.t, ring[i + 1]);
    }
    for (let i = cell(box.l); i <= cell(box.r); i++)
      for (let j = cell(box.b); j <= cell(box.t); j++) {
        const k = i * 10000 + j;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k)!.push(box);
      }
  }
  return (x, y, r = 8) => {
    let z = -Infinity;
    for (let i = cell(x - r); i <= cell(x + r); i++)
      for (let j = cell(y - r); j <= cell(y + r); j++) {
        const boxes = grid.get(i * 10000 + j);
        if (boxes)
          for (const a of boxes) if (a.l <= x + r && a.r >= x - r && a.b <= y + r && a.t >= y - r) z = Math.max(z, a.z);
      }
    return z;
  };
}
const N = 96,
  sub = 32;
export class Flight {
  points = new Float64Array((N + 1) * 3);
  arc = new Float64Array(N * sub + 1);
  length = 0;
  minRoof = Infinity;
  minGround = Infinity;
  constructor(a: Point, b: Point, side: number, ground: Sample, roof: Sample, tangent?: number) {
    const p = this.points,
      L = distance(a, b) || 1,
      dx = b.x - a.x,
      dy = b.y - a.y,
      bow = Math.min(90, 0.08 * L) * (side % 2 ? 1 : -1);
    // A departure inside the ring has no straight tangent. Bend the whole
    // approach with a Hermite term whose end derivative points along the ring.
    const tx = tangent === undefined ? dx : L * Math.sin(tangent);
    const ty = tangent === undefined ? dy : L * Math.cos(tangent);
    for (let i = 0; i <= N; i++) {
      const t = i / N,
        u = t * 0.25 + 0.75 * t * t * (3 - 2 * t),
        v = (16 * t * t * (1 - t) ** 2 * bow) / L,
        k = i * 3;
      p[k] = a.x + dx * u - dy * v + (tx - dx) * u * u * (u - 1);
      p[k + 1] = a.y + dy * u + dx * v + (ty - dy) * u * u * (u - 1);
      p[k + 2] = Math.max(ground(p[k], p[k + 1]) + 30, roof(p[k], p[k + 1]) + 14);
    }
    // Constrain the last spline chord, including for starts inside the ring.
    if (tangent !== undefined) {
      const k = N * 3, ds = Math.hypot(p[k] - p[k-3], p[k+1] - p[k-2]);
      p[k-3] = b.x - ds * Math.sin(tangent);
      p[k-2] = b.y - ds * Math.cos(tangent);
    }
    for (const d of [3, -3])
      for (let k = d > 0 ? 3 : N * 3 - 3; k >= 0 && k <= 3 * N; k += d)
        p[k + 2] = Math.max(p[k + 2], p[k - d + 2] - 0.35 * Math.hypot(p[k] - p[k - d], p[k + 1] - p[k - d + 1]));
    for (let pass = 0; pass < 3; pass++) {
      const prev = p.slice();
      for (let k = 5; k < N * 3; k += 3) p[k] = (prev[k - 3] + 2 * prev[k] + prev[k + 3]) / 4;
    }
    if (tangent !== undefined) p[N * 3 - 1] = p[N * 3 + 2] = Math.max(p[N * 3 - 1], p[N * 3 + 2]);
    // Inspect the interpolant between knots too, including narrow roofs on long legs.
    const q = { x: 0, y: 0, z: 0 };
    let x = p[0],
      y = p[1],
      z = p[2];
    for (let i = 0; i <= N * sub; i++) {
      this.cubic(i / sub, q);
      const ds = Math.hypot(q.x - x, q.y - y, q.z - z);
      if (i) this.arc[i] = this.arc[i - 1] + ds;
      const n = Math.max(1, Math.ceil(ds * 2));
      for (let j = 1; j <= n; j++) {
        const X = x + ((q.x - x) * j) / n,
          Y = y + ((q.y - y) * j) / n,
          Z = z + ((q.z - z) * j) / n;
        this.minGround = Math.min(this.minGround, Z - ground(X, Y));
        this.minRoof = Math.min(this.minRoof, Z - roof(X, Y, 8.5));
      }
      x = q.x;
      y = q.y;
      z = q.z;
    }
    const lift = Math.max(0, 30 - this.minGround, 14 - this.minRoof) + 0.5;
    for (let k = 2; k < p.length; k += 3) p[k] += lift;
    this.minRoof += lift;
    this.minGround += lift;
    this.length = this.arc[N * sub];
  }
  private coord(k: number, t: number) {
    const p = this.points,
      a = k < 3 ? 2 * p[k] - p[k + 3] : p[k - 3],
      b = p[k],
      c = p[k + 3],
      d = k + 6 >= p.length ? 2 * c - b : p[k + 6];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  }
  private cubic(u: number, out: Position) {
    const i = Math.min(N - 1, Math.floor(u)),
      k = i * 3,
      t = u - i;
    out.x = this.coord(k, t);
    out.y = this.coord(k + 1, t);
    out.z = this.coord(k + 2, t);
  }
  sample(s: number, out: Position) {
    let lo = 0,
      hi = N * sub;
    s = Math.min(this.length, Math.max(0, s));
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (this.arc[m] < s) lo = m;
      else hi = m;
    }
    this.cubic((lo + (s - this.arc[lo]) / (this.arc[hi] - this.arc[lo] || 1)) / sub, out);
  }
}
function inside(r: number[], x: number, y: number) {
  let hit = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
    if (r[i + 1] > y !== r[j + 1] > y && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i])
      hit = !hit;
  return hit;
}
// Use the same wall coordinates as buildFrontage and the storefront fascia boards.
export function signObstacles(layer: BuildingLayer) {
  const walls = [...layer.streetWalls()].filter(w => w.front || w.band);
  return (x: number, y: number, z: number) => walls.some(w => {
    const along = (x - w.ax) * w.dx + (y - w.ay) * w.dy;
    const out = (x - w.ax) * w.dy - (y - w.ay) * w.dx;
    if (w.front?.treatment === 'theatre' && z <= w.g + 13.5 &&
        Math.abs(along - (w.len + w.front.inset) / 2) < 1.6 && out > -1.5 && out < 3.5) return true;
    return z <= w.g + (w.band ?? 3.4) + 0.6 && Math.abs(out) < 1 && along > -1 && along < w.len + 1;
  });
}
export interface Habitat {
  fp: Footprints;
  layer: BuildingLayer;
  excluded: Set<string>;
  ground: Sample;
  crown: Sample;
  signs: ReturnType<typeof signObstacles>;
  street: (x: number, y: number, r: number) => [number, number, number] | null;
}
export function resolvePerch(p: Point & Partial<NewsItem>, h: Habitat): Perch {
  const { fp, layer } = h,
    r = /park|playground/i.test(p.place ?? '') || ['neighborhood', 'street'].includes(p.kind ?? '') ? 120 : 60;
  const candidates = [...fp.nearby(p.x, p.y, r)];
  const ref = p.ref ? fp.buildings.findIndex((b) => b.id === p.ref) : -1;
  if (ref >= 0 && !candidates.includes(ref)) candidates.push(ref);
  const dist = (i: number) => (i === ref ? -1 : Math.hypot(fp.buildings[i].c[0] - p.x, fp.buildings[i].c[1] - p.y));
  for (const i of candidates.sort((a, b) => dist(a) - dist(b))) {
    const b = fp.buildings[i],
      m = layer.roofs[i];
    if (!m || dist(i) > r || b.h < 3.5 || h.excluded.has(b.id) || ['OUTBLDG', 'OVHD-WALKWAY'].includes(b.type))
      continue;
    const options: (Perch & { rank: number })[] = [];
    if (m.ridge) {
      const { cx, cy, ux, uy, halfL } = m.ridge;
      for (const f of [0, 0.2, -0.2, 0.35, -0.35]) {
        const x = cx + ux * f * halfL,
          y = cy + uy * f * halfL;
        options.push({
          x,
          y,
          z: layer.roofAt(i, x, y),
          heading: Math.atan2(-uy, ux),
          buildingId: b.id,
          type: 'ridge',
          slope: Math.atan(m.ridge.rise / m.ridge.halfW),
          rank: 0,
        });
      }
    } else {
      const ring = fp.rings[i];
      for (let j = 0; j < ring.length; j++) {
        const [a, c] = ring[j],
          [u, v] = ring[(j + 1) % ring.length],
          len = Math.hypot(u - a, v - c);
        if (len < 2) continue;
        let nx = (v - c) / len,
          ny = (a - u) / len;
        const X = (a + u) / 2,
          Y = (c + v) / 2;
        if (fp.at(X + 0.05 * nx, Y + 0.05 * ny) === i) {
          nx = -nx;
          ny = -ny;
        }
        const sd = h.street(X, Y, 80),
          inset = m.parapetTop !== undefined ? 0.15 : 0.25;
        for (const f of [0, 0.2, -0.2, 0.35, -0.35])
          options.push({
            x: X + f * (u - a) - inset * nx,
            y: Y + f * (v - c) - inset * ny,
            z: m.parapetTop ?? m.roofZ,
            heading: Math.atan2(nx, ny),
            buildingId: b.id,
            type: m.parapetTop ? 'parapet' : 'flat',
            rank: sd ? sd[2] - 25 * (nx * sd[0] + ny * sd[1]) : -len,
          });
      }
    }
    for (const o of options.sort((a, b) => a.rank - b.rank)) {
      const { x, y, z } = o;
      if (
        fp.at(x, y) !== i ||
        b.rings.slice(1).some((r) => inside(r, x, y)) ||
        layer.roofObstacles.get(i)?.some(([a, b, r]) => Math.hypot(x - a, y - b) < r + 1.2) ||
        h.signs(x, y, z) ||
        h.crown(x, y, 0.6) >= z
      )
        continue;
      if (
        [...fp.nearby(x, y, 3)].some(
          (j) =>
            j !== i &&
            fp.buildings[j].gnd + fp.buildings[j].h > z &&
            fp.rings[j].some(([a, b], k, r) => {
              const [u, v] = r[(k + 1) % r.length],
                dx = u - a,
                dy = v - b,
                t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
              return Math.hypot(x - a - t * dx, y - b - t * dy) < 3;
            }),
        )
      )
        continue;
      return o;
    }
  }
  for (let d = 0; ; d++) {
    const n = Math.max(1, Math.ceil(6.3 * d));
    for (let j = 0; j < n; j++) {
      const x = p.x + d * Math.sin((j * 2 * Math.PI) / n),
        y = p.y + d * Math.cos((j * 2 * Math.PI) / n);
      const z = h.ground(x, y) + 6;
      // Allow 1.5 m beyond even the enlarged folded silhouette and tail.
      if (fp.inside(x, y) || h.street(x, y, 4) || h.crown(x, y, 3.5) >= z - 1.5) continue;
      for (let k = 0; k < 12; k++) {
        const heading = k * Math.PI / 6;
        let clear = true;
        for (let s = 1; s <= 20; s++) {
          const u = x + s * Math.sin(heading), v = y + s * Math.cos(heading);
          if (h.crown(u, v, 1.6) >= z || fp.inside(u, v)) {
            clear = false;
            break;
          }
        }
        if (clear) return { x, y, z, heading, type: 'snag', buildingId: null };
      }
    }
  }
}
export function glidePoint(b: Position, r: { radius: number; angle: number; steep: boolean; direction?: number; z: number }, t: number, p: Position) {
  // Cubic Hermite in the radial/tangent frame. Match 12 m/s on exit
  // and the initial horizontal and vertical flare velocities on arrival.
  const u = 1 - t, glide = r.steep ? 0 : 4;
  const smooth = t * t * (3 - 2 * t), end = 8 / 1.1;
  const radial = r.radius + (glide - r.radius) * smooth + glide * end * t * t * u;
  const lateral = (r.direction ?? 1) * 48 * t * u * u * (r.steep ? u : 1);
  const dr = (glide - r.radius) * 6 * t * u + glide * end * t * (2 - 3 * t);
  const dl = (r.direction ?? 1) * 48 * u * (r.steep ? u * (1 - 4 * t) : 1 - 3 * t);
  const sin = Math.sin(r.angle), cos = Math.cos(r.angle);
  p.x = b.x + radial * sin + lateral * cos;
  p.y = b.y + radial * cos - lateral * sin;
  p.z = r.z + (b.z + 3 - r.z) * smooth + 3 * end * t * t * u;
  return r.angle + (r.steep && t === 1 ? Math.PI : Math.atan2(dl, dr));
}

export function approach(p: Perch, sign: boolean, roof: Sample, crown: Sample, ground: Sample, from: Point) {
  const radius = sign ? 34 : 22;
  let z = p.z + 9;
  for (let i = 0; i < 144; i++) {
    const x = p.x + radius * Math.sin((i * Math.PI) / 72),
      y = p.y + radius * Math.cos((i * Math.PI) / 72);
    z = Math.max(z, roof(x, y, 2) + 8, ground(x, y) + 8, crown(x, y) + 3);
  }
  const turn = 2 * Math.PI, bearing = Math.atan2(from.x - p.x, from.y - p.y);
  const offset = Math.acos(Math.min(1, radius / Math.max(1, distance(from, p))));
  function entries(angle: number) {
    return [1, -1].map(direction => {
      // Inside the ring, leave room for a curved run-up to the tangent.
      const entry = bearing + direction * (offset || Math.PI / 2);
      const arc = turn + ((direction * (angle - entry) % turn + turn) % turn);
      return { radius, z, angle, steep: false, direction, entry, arc };
    }).sort((a, b) => a.arc - b.arc);
  }
  for (let i = 0; i < 12; i++) {
    const angle = p.heading + (i * Math.PI) / 6,
      dx = Math.sin(angle),
      dy = Math.cos(angle);
    let clear = true;
    for (let d = 1; d <= 40; d++) {
      const x = p.x + d * dx,
        y = p.y + d * dy;
      if (Math.max(ground(x, y), roof(x, y, 0), crown(x, y)) + 2.5 > p.z + Math.max(3, (d / 40) * (z - p.z))) {
        clear = false;
        break;
      }
    }
    if (!clear) continue;
    for (const ring of entries(angle)) {
      clear = true;
      const q = { x: 0, y: 0, z: 0 };
      for (let j = 0; clear && j <= 96; j++) {
        glidePoint(p, ring, j / 96, q);
        clear = Math.max(ground(q.x, q.y), roof(q.x, q.y, 0), crown(q.x, q.y)) + 2.5 <= q.z;
      }
      if (clear) return ring;
    }
  }
  return { ...entries(p.heading)[0], steep: true };
}

export type Ring = ReturnType<typeof approach>;
export function inbound(a: Point, b: Point, r: Ring, side: number, ground: Sample, roof: Sample) {
  const end = { x: b.x + r.radius * Math.sin(r.entry), y: b.y + r.radius * Math.cos(r.entry) };
  return new Flight(a, end, side, ground, roof, r.entry + r.direction * Math.PI / 2);
}

export function cruiseSpeed(length: number, s: number) {
  const peak = Math.max(12, Math.min(45, length / 40));
  const v = peak * (0.4 + 0.6 * Math.min(1, s / 60));
  const t = Math.max(0, Math.min(1, (length - s) / Math.min(60, length / 2)));
  return 12 + (v - 12) * t * t * (3 - 2 * t);
}

export function launchDistance(length: number) {
  const v = Math.max(12, Math.min(45, length / 40));
  // Solve s = 1.5 v(s) with the 60 m ramp cap. Extend short climbs where space permits.
  return Math.min(length / 2, Math.max(36, Math.min(1.5 * v, 0.6 * v / (1 - 0.015 * v))));
}
export function launchTime(length: number) {
  const s = launchDistance(length);
  return 2 * s / cruiseSpeed(length, s);
}
export function launchPoint(f: Flight, a: Position, t: number, p: Position) {
  const s = launchDistance(f.length) * t * t;
  f.sample(s, p);
  p.z -= (f.points[2] - a.z) * (1 - t) ** 2 * (1 + 2 * t);
  return s;
}
export function circlePoint(b: Position, r: Ring, f: Flight, t: number, p: Position) {
  const angle = r.entry + r.direction * t * r.arc;
  p.x = b.x + r.radius * Math.sin(angle);
  p.y = b.y + r.radius * Math.cos(angle);
  const u = Math.min(1, t * 2);
  p.z = r.z + (f.points[f.points.length - 1] - r.z) * (1 - u) ** 2 * (1 + 2 * u);
  return angle + r.direction * Math.PI / 2;
}
export function flarePoint(b: Position, r: Ring, u: number, p: Position) {
  const d = r.steep ? 0 : 4 * (1 - u) ** 2;
  p.x = b.x + d * Math.sin(r.angle);
  p.y = b.y + d * Math.cos(r.angle);
  p.z = b.z + 3 * (1 - u) ** 2;
}
