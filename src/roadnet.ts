// A street network built from the OSM ways in roads.json, shared by bike and
// drive modes (where am I, which way is the street going, is it one-way) and
// by simulated traffic (a directed graph of road segments).
import type { VehiclePose } from './vehicleLanes.ts';
import type { Road } from './data.ts';

export const DRIVABLE = new Set(['motorway', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'residential', 'unclassified', 'living_street', 'service']);

export interface Seg {
  ri: number; // road index
  ax: number; ay: number; bx: number; by: number;
  len: number; hx: number; hy: number; // unit direction a → b (direction of travel for one-way roads)
  halfW: number;
  drive: boolean; bike: boolean;
  na: number; nb: number; // graph node ids
  s0: number; // distance along the road at a
}
export interface Near { seg: Seg; t: number; px: number; py: number; dist: number; side: number }

const CELL = 30;
const k2 = (gx: number, gy: number) => gx * 100003 + gy;

export class RoadNet {
  roads: Road[];
  segs: Seg[] = [];
  private grid = new Map<number, number[]>();
  nodes: [number, number][] = [];
  private nodeIdx = new Map<string, number>();
  /** directed edges for traffic: [segIndex, forward] */
  edges: { seg: number; fwd: boolean; from: number; to: number; through?: (d: number) => VehiclePose | undefined }[] = [];
  out: number[][] = [];

  constructor(roads: Road[]) {
    this.roads = roads;
    roads.forEach((r, ri) => {
      if (r.tunnel && r.hw === 'motorway') return;
      const drive = r.kind === 'road' && DRIVABLE.has(r.hw);
      const bike = drive && r.hw !== 'motorway' && r.hw !== 'trunk' ? true : r.kind === 'sidewalk' || r.kind === 'cycleway' || r.kind === 'path' || r.kind === 'pedestrian' || r.kind === 'crossing';
      if (!drive && !bike) return;
      let s0 = 0;
      for (let i = 0; i + 3 < r.c.length; i += 2) {
        const ax = r.c[i], ay = r.c[i + 1], bx = r.c[i + 2], by = r.c[i + 3];
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 0.05) continue;
        const si = this.segs.length;
        const seg: Seg = { ri, ax, ay, bx, by, len, hx: (bx - ax) / len, hy: (by - ay) / len, halfW: r.w / 2, drive, bike, na: this.node(ax, ay), nb: this.node(bx, by), s0 };
        s0 += len;
        this.segs.push(seg);
        const minx = Math.min(ax, bx) - r.w, maxx = Math.max(ax, bx) + r.w, miny = Math.min(ay, by) - r.w, maxy = Math.max(ay, by) + r.w;
        for (let gx = Math.floor(minx / CELL); gx <= Math.floor(maxx / CELL); gx++)
          for (let gy = Math.floor(miny / CELL); gy <= Math.floor(maxy / CELL); gy++) {
            const k = k2(gx, gy);
            if (!this.grid.has(k)) this.grid.set(k, []);
            this.grid.get(k)!.push(si);
          }
        if (drive) {
          this.addEdge(si, true);
          if (!r.oneway) this.addEdge(si, false);
        }
      }
    });
  }

  private node(x: number, y: number) {
    const key = `${Math.round(x * 10)},${Math.round(y * 10)}`;
    let n = this.nodeIdx.get(key);
    if (n == null) { n = this.nodes.length; this.nodes.push([x, y]); this.nodeIdx.set(key, n); this.out.push([]); }
    return n;
  }
  private addEdge(seg: number, fwd: boolean) {
    const s = this.segs[seg];
    const from = fwd ? s.na : s.nb, to = fwd ? s.nb : s.na;
    const e = this.edges.length;
    this.edges.push({ seg, fwd, from, to });
    this.out[from].push(e);
  }

  /** Nearest segment within r metres passing `filter`. side > 0 means left of the segment direction. */
  nearest(x: number, y: number, r: number, filter: (s: Seg) => boolean, accept?: (s: Seg, side: number, dist: number) => boolean): Near | null {
    let best: Near | null = null;
    const g0x = Math.floor((x - r) / CELL), g1x = Math.floor((x + r) / CELL), g0y = Math.floor((y - r) / CELL), g1y = Math.floor((y + r) / CELL);
    const seen = new Set<number>();
    for (let gx = g0x; gx <= g1x; gx++)
      for (let gy = g0y; gy <= g1y; gy++)
        for (const si of this.grid.get(k2(gx, gy)) || []) {
          if (seen.has(si)) continue;
          seen.add(si);
          const s = this.segs[si];
          if (!filter(s)) continue;
          const t = Math.max(0, Math.min(1, ((x - s.ax) * s.hx + (y - s.ay) * s.hy) / s.len));
          const px = s.ax + s.hx * s.len * t, py = s.ay + s.hy * s.len * t;
          const d = Math.hypot(x - px, y - py);
          // prefer the segment whose corridor we are inside
          // prefer the corridor we are deepest inside (distance beyond the road edge)
          const score = d - s.halfW;
          if (d <= r && (!best || score < best.dist - best.seg.halfW)) {
            const side = s.hx * (y - s.ay) - s.hy * (x - s.ax);
            if (accept && !accept(s, side, d)) continue;
            best = { seg: s, t, px, py, dist: d, side };
          }
        }
    return best;
  }

  /** Data-space unit vector toward the nearest drivable street within r, plus the distance. */
  streetDir(x: number, y: number, r: number): [number, number, number] | null {
    const n = this.nearest(x, y, r, (s) => s.drive && this.roads[s.ri].hw !== 'service');
    if (!n || n.dist < 0.01) return null;
    return [(n.px - x) / n.dist, (n.py - y) / n.dist, n.dist];
  }

  edgePoint(e: number, d: number): [number, number, number, number] {
    const E = this.edges[e], s = this.segs[E.seg];
    const t = d / s.len;
    if (E.fwd) return [s.ax + (s.bx - s.ax) * t, s.ay + (s.by - s.ay) * t, s.hx, s.hy];
    return [s.bx + (s.ax - s.bx) * t, s.by + (s.ay - s.by) * t, -s.hx, -s.hy];
  }

  /** Pick the next edge after arriving at the end of edge e (no U-turns unless a dead end). */
  nextEdge(e: number, rnd: number, weight?: (e: number) => number): number {
    const E = this.edges[e];
    const outs = this.out[E.to].filter((o) => this.edges[o].seg !== E.seg);
    if (!outs.length) {
      const back = this.out[E.to].find((o) => this.edges[o].seg === E.seg && o !== e);
      return back ?? -1;
    }
    // prefer going roughly straight, weighted by traffic volume
    const s = this.segs[E.seg];
    const hx = E.fwd ? s.hx : -s.hx, hy = E.fwd ? s.hy : -s.hy;
    const w = outs.map((o) => {
      const O = this.edges[o], so = this.segs[O.seg];
      const ox = O.fwd ? so.hx : -so.hx, oy = O.fwd ? so.hy : -so.hy;
      const straight = hx * ox + hy * oy;
      return Math.max(0.05, 0.6 + straight) * (weight ? weight(o) : 1);
    });
    const tot = w.reduce((a, b) => a + b, 0);
    let acc = rnd * tot;
    for (let i = 0; i < outs.length; i++) { acc -= w[i]; if (acc <= 0) return outs[i]; }
    return outs[outs.length - 1];
  }
}
