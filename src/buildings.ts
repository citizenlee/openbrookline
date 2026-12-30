import { schedule, type Front } from './frontageSchedule';
import * as THREE from 'three';
import type { Building } from './data';
import { nextFrame, pairs } from './data';
import { ENV, GLSL_COMMON, shopAtlas } from './env';
import type { Footprints } from './footprints';

/** 'real' = data-informed realistic facades; the others are the v0.1 thematic views. */
export type ColourMode = 'real' | 'use' | 'provenance' | 'age' | 'height';

export const USE_COLOURS: Record<string, { label: string; color: string }> = {
  residential: { label: '1–3 family homes', color: '#f2ead9' },
  multifamily: { label: 'Condos & apartments', color: '#e6d3b3' },
  mixed: { label: 'Mixed use / commercial', color: '#d79f82' },
  civic: { label: 'Civic, school, worship, institutional', color: '#a3b7c7' },
  outbuilding: { label: 'Garages & outbuildings', color: '#d7d1c5' },
  other: { label: 'Other / unknown', color: '#e0dbd0' },
};
export const PROV_COLOURS: Record<string, { label: string; color: string }> = {
  measured: { label: 'Measured height (public record)', color: '#7f9fc2' },
  estimated: { label: 'Estimated height (storeys / default)', color: '#e7b85c' },
  verified: { label: 'Community-verified', color: '#3f9a63' },
};
export const AGE_RAMP = { from: 1800, to: 2020, stops: ['#6b3d2a', '#a8653f', '#d9a86a', '#efe2b8', '#bcd3d6', '#6f97b0'] };
export const HEIGHT_RAMP = { from: 0, to: 45, stops: ['#f3ecdc', '#e8cf9f', '#d89a68', '#b75f45', '#7a3434'] };

export function useCategory(b: Building): keyof typeof USE_COLOURS {
  const c = (b.parcelClass || '').toUpperCase();
  const u = (b.use || '').toLowerCase();
  if (b.type === 'OUTBLDG') return 'outbuilding';
  if (/municipal|school|worship|library|fire|museum|community|public works|railroad|historic/.test(u)) return 'civic';
  if (/TOWN OF|SCHOOL|RELIGIOUS|CHARITABLE|AUTHORITIES|US GOVT|STATE|HOSPITL|EXEM|CHILD CARE|FOREIGN|NURSING|ASSTD|FRAT/.test(c)) return 'civic';
  if (/RETAIL|OFFICE|COMM|RST|BANK|LODGING|HOTEL|INN|MEDICAL|SERVICE|AUTO|SUPERMARKET|FUNERAL|WHS|PARK|CARWASH|HEALTH|ELECSUB|TEL/.test(c) || /commercial/.test(u)) return 'mixed';
  if (/CONDO|APT|MULT|AFF-MULTI/.test(c)) return 'multifamily';
  if (/ONE FAMILY|TWO FAM|3 FAM|RES/.test(c)) return 'residential';
  return 'other';
}

function ramp(stops: string[], t: number, out: THREE.Color) {
  t = Math.max(0, Math.min(1, t));
  const f = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(f));
  const a = new THREE.Color(stops[i]), b = new THREE.Color(stops[i + 1]);
  return out.copy(a).lerp(b, f - i);
}

export function buildingColour(b: Building, mode: ColourMode, out: THREE.Color): THREE.Color {
  if (mode === 'use' || mode === 'real') return out.set(USE_COLOURS[useCategory(b)].color);
  if (mode === 'provenance') return out.set(PROV_COLOURS[b.verified ? 'verified' : b.hProv].color);
  if (mode === 'age') {
    if (!b.yearBuilt) return out.set('#d9d6cf');
    return ramp(AGE_RAMP.stops, (b.yearBuilt - AGE_RAMP.from) / (AGE_RAMP.to - AGE_RAMP.from), out);
  }
  return ramp(HEIGHT_RAMP.stops, b.h / HEIGHT_RAMP.to, out);
}

// ------------------------------------------------------------------ facade codes
const MAT_ID: Record<string, number> = { clapboard: 0, shingle: 1, brick: 2, stone: 3, stucco: 4, concrete: 5, glass: 6, metal: 7 };
const M_TUDOR = 8, M_ROOF_FLAT = 10, M_ROOF_PITCH = 11, M_TRIM = 12, M_DOME = 13, M_DRUM_GLASS = 14;
const F_SHOP = 1, F_FRONT = 2, F_PARTY = 4, F_CORNICE = 8;
/** window style: 0 house, 1 apartment, 2 commercial, 3 modern, 4 civic, 5 garage, 6 curtain wall, 7 worship */
function windowStyle(b: Building) {
  if (b.fac.fam === 'worship') return 7;
  if (b.fac.m === 'glass') return 6;
  switch (b.fac.fam) {
    case 'apartment': return 1;
    case 'commercial': return 2;
    case 'modern': return 3;
    case 'civic': case 'classical': return 4;
    case 'garage': case 'outbuilding': return 5;
    default: return 0;
  }
}
const PARAPET_FAMS = new Set(['commercial', 'apartment', 'modern', 'civic', 'classical', 'garage', 'worship']);
function hash01(s: string, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ------------------------------------------------------------------ roof model
interface RoofModel {
  parapetTop?: number;
  kind: 0 | 1 | 2; // flat, gable, hip
  roofZ: number; // flat roof surface
  eave: number;
  planes: [number, number, number][]; // H = a x + b y + c (metres above eave)
  dome?: Building['roof']['dome'];
  azimuth?: number;
  ridge?: { cx: number; cy: number; ux: number; uy: number; halfL: number; halfW: number; rise: number };
}
function roofHeight(m: RoofModel, x: number, y: number) {
  if (m.kind === 0) {
    const d = m.dome;
    if (!d) return m.roofZ;
    const dx = x - d.x, dy = y - d.y, r = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx) - m.azimuth!;
    // Distance along the normal of the nearest polygon side.
    const side = (n: number) => r * Math.cos(angle - Math.round(angle * n / (2 * Math.PI)) * 2 * Math.PI / n);
    const spring = m.roofZ + 1 + d.drum + .35;
    const radius = side(24) / Math.cos(Math.PI / 24);
    const lantern = side(8) / Math.cos(Math.PI / 8);
    if (lantern <= 1.1) return spring + d.rise + 1.6 + .7 * (1 - lantern / 1.1);
    if (radius <= d.r) {
      // Interpolate the same six chords used by the mesh, including at the lip.
      const step = Math.PI / 12, a = Math.floor(Math.acos(radius / d.r) / step) * step;
      const t = (Math.cos(a) - radius / d.r) / (Math.cos(a) - Math.cos(a + step));
      return spring + d.rise * THREE.MathUtils.lerp(Math.sin(a), Math.sin(a + step), t);
    }
    if (radius <= 12.1) return spring;
    return m.roofZ + (side(8) <= 12.2 ? 1 : 0);
  }
  let h = Infinity;
  for (const [a, b, c] of m.planes) h = Math.min(h, a * x + b * y + c);
  return m.eave + Math.max(0, h);
}

/** Minimum-area oriented bounding rectangle over edge directions. */
function obb(r: [number, number][]) {
  let best = { area: Infinity, ux: 1, uy: 0, a0: 0, a1: 0, p0: 0, p1: 0 };
  for (let i = 0; i < r.length; i++) {
    const [ax, ay] = r[i], [bx, by] = r[(i + 1) % r.length];
    const L = Math.hypot(bx - ax, by - ay);
    if (L < 0.5) continue;
    const ux = (bx - ax) / L, uy = (by - ay) / L;
    let a0 = Infinity, a1 = -Infinity, p0 = Infinity, p1 = -Infinity;
    for (const [x, y] of r) {
      const a = x * ux + y * uy, p = -x * uy + y * ux;
      a0 = Math.min(a0, a); a1 = Math.max(a1, a); p0 = Math.min(p0, p); p1 = Math.max(p1, p);
    }
    const area = (a1 - a0) * (p1 - p0);
    if (area < best.area) best = { area, ux, uy, a0, a1, p0, p1 };
  }
  let { ux, uy, a0, a1, p0, p1 } = best;
  // long axis along u
  if (p1 - p0 > a1 - a0) { [ux, uy] = [-uy, ux]; const t0 = a0, t1 = a1; a0 = p0; a1 = p1; p0 = -t1; p1 = -t0; }
  const ca = (a0 + a1) / 2, cp = (p0 + p1) / 2;
  return { ux, uy, cx: ca * ux - cp * uy, cy: ca * uy + cp * ux, halfL: (a1 - a0) / 2, halfW: (p1 - p0) / 2, fill: 0 };
}

function clipHalf(poly: [number, number][], A: number, B: number, C: number): [number, number][] {
  // keep A x + B y + C <= 0
  const out: [number, number][] = [];
  for (let i = 0; i < poly.length; i++) {
    const P = poly[i], Q = poly[(i + 1) % poly.length];
    const fp = A * P[0] + B * P[1] + C, fq = A * Q[0] + B * Q[1] + C;
    if (fp <= 0) out.push(P);
    if ((fp <= 0) !== (fq <= 0)) { const t = fp / (fp - fq); out.push([P[0] + (Q[0] - P[0]) * t, P[1] + (Q[1] - P[1]) * t]); }
  }
  return out;
}

const signedArea = (r: [number, number][]) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };

// ------------------------------------------------------------------ geometry accumulator
class Acc {
  pos: number[] = []; nor: number[] = []; tone: number[] = []; f2b: number[] = [];
  fuv: number[] = []; info: number[] = []; info2: number[] = []; wall: number[] = [];
  vert(x: number, y: number, z: number, n: number[], tone: number, u: number, v: number, info: number[], info2: number[], col: THREE.Color) {
    this.pos.push(x, z, -y); this.nor.push(n[0], n[1], n[2]); this.tone.push(tone);
    this.fuv.push(u, v); this.info.push(info[0], info[1], info[2], info[3]); this.info2.push(info2[0], info2[1], info2[2], info2[3]);
    this.wall.push(col.r, col.g, col.b);
  }
  get count() { return this.pos.length / 3; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aFUv', new THREE.Float32BufferAttribute(this.fuv, 2));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 4));
    g.setAttribute('aInfo2', new THREE.Float32BufferAttribute(this.info2, 4));
    g.setAttribute('aWall', new THREE.Float32BufferAttribute(this.wall, 3));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

// Local s runs along a wall and d projects out from it.
function wallBox(D: Acc, a: [number, number], c: [number, number], len: number, g: number, fh: number, col: THREE.Color, seed: number) {
  const tx = (c[0] - a[0]) / len, ty = (c[1] - a[1]) / len;
  const nx = ty, ny = -tx; // outward for CCW ring
  const info2 = [seed, 0, 0, 0];
  return (sA: number, sB: number, dA: number, dB: number, z0: number, z1: number) => {
    const P = (s: number, d: number): [number, number] => [a[0] + tx * s + nx * d, a[1] + ty * s + ny * d];
    const p00 = P(sA, dA), p10 = P(sB, dA), p11 = P(sB, dB), p01 = P(sA, dB);
    const info = [M_TRIM, fh, 0, 99];
    const quad = (p: [number, number], q: [number, number], z0q: number, z1q: number, n: number[]) => {
      D.vert(p[0], p[1], z0q, n, 1, 0, z0q - g, info, info2, col); D.vert(q[0], q[1], z0q, n, 1, 1, z0q - g, info, info2, col); D.vert(q[0], q[1], z1q, n, 1, 1, z1q - g, info, info2, col);
      D.vert(p[0], p[1], z0q, n, 1, 0, z0q - g, info, info2, col); D.vert(q[0], q[1], z1q, n, 1, 1, z1q - g, info, info2, col); D.vert(p[0], p[1], z1q, n, 1, 0, z1q - g, info, info2, col);
    };
    // sides (CCW order p00 → p10 → p11 → p01 when d increases outward and s to the right)
    const ring = [p00, p01, p11, p10];
    for (let i = 0; i < 4; i++) {
      const p = ring[i], q = ring[(i + 1) % 4];
      const ex = q[0] - p[0], ey = q[1] - p[1], el = Math.hypot(ex, ey) || 1;
      quad(p, q, z0, z1, [ey / el, 0, ex / el]);
    }
    // top and bottom (porch floors and roofs are seen from below at street level)
    const up = [0, 1, 0], down = [0, -1, 0], infoTop = [M_TRIM, fh, 0, 99];
    for (const p of [p00, p01, p11, p00, p11, p10]) D.vert(p[0], p[1], z1, up, 1, 0, 0, infoTop, info2, col);
    for (const p of [p00, p10, p11, p00, p11, p01]) D.vert(p[0], p[1], z0, down, 1, 0, 0, infoTop, info2, col);
  };
}

function addPortal(D: Acc, b: Building, a: [number, number], c: [number, number], len: number, wallTop: number, seed: number, ground: FacadeContext['ground']) {
  const form = b.fac.wor!.form;
  const dx = (c[0] - a[0]) / len, dy = (c[1] - a[1]) / len;
  // The approach can be well below the footprint's median terrain sample.
  const g = ground((a[0]+c[0])/2 + dy*1.75, (a[1]+c[1])/2 - dx*1.75);
  const footing = Math.min(b.base, g) - .3;
  const width = THREE.MathUtils.clamp(len * .4, 3.6, 11);
  // Size from the recorded wall, but fit the entire entrance between the
  // approach and the eave, even on a slope or under a pitched roof.
  const eave = wallTop - b.gnd;
  const clearance = wallTop - g;
  const minLeaf = 2.1;
  if (clearance <= minLeaf) return;
  const height = Math.min(clearance, THREE.MathUtils.clamp(eave * .72, 3, 8.5));
  const framed = height >= 3, low = height < .45 + minLeaf + .95;
  const steps = low ? 1 : 3;
  const rise = Math.min(.15, clearance - minLeaf);
  const threshold = g + steps * rise;
  const top = g + height;
  const cap = low ? .1 : .25;
  const lintel = low ? .25 : .7;
  const head = framed
    ? top - (form === 'modern' ? .25 : lintel + cap)
    : Math.max(threshold + minLeaf, top - .05);
  const left = (len - width) / 2, right = left + width;
  const count = width >= 8 ? 3 : 1, span = (width - 1.4 - (count - 1) * .5) / count;
  const stone = new THREE.Color(0xd8cfba);
  const box = wallBox(D, a, c, len, g, eave, stone, seed);
  if (framed) {
    for (const x of [left, right - .7]) box(x, x + .7, 0, .7, footing, head);
  }
  const recess = wallBox(D, a, c, len, g, eave, new THREE.Color(0x253440), seed);
  const door = wallBox(D, a, c, len, g, eave, new THREE.Color(0x4a2f20), seed);
  for (let i = 0; i < count; i++) {
    const x = left + .7 + i * (span + .5), mid = x + span / 2;
    const leaf = Math.min(2, span / 2 - .06);
    if (framed && i) box(x - .5, x, 0, .7, threshold, head);
    // Clear the 0.27 m sill face while staying behind the 0.70 m piers.
    // On a low eave the backing only fills the joint between the leaves.
    const half = framed ? span / 2 : leaf + .02;
    recess(mid - half, mid + half, 0, .32, threshold, head);
    for (const l of [mid - leaf - .02, mid + .02]) {
      door(l, l + leaf, .32, .39, threshold, Math.min(threshold + 3.2, head));
    }
  }
  for (let i = 0; i < steps; i++) {
    const depth = .7 + i * .35;
    box(left + .7, right - .7, i ? depth : 0, depth + .35, footing, g + (steps - i) * rise);
  }
  if (!framed) return;
  if (form === 'modern') box(left, right, 0, 1.2, head, top);
  else {
    box(left, right, 0, .7, head, top - cap);
    box(left - .1, right + .1, 0, .8, top - cap, top);
    const peak = Math.min(top + width * .16, wallTop - .05);
    if (form === 'gable' && peak > top) {
      // Triangular prism, with two sloping top faces.
      const points = [[left, .7, top], [right, .7, top], [len/2, .7, peak],
                      [left, 0, top], [right, 0, top], [len/2, 0, peak]];
      for (const face of [[0,1,2], [3,0,2], [3,2,5], [2,1,4], [2,4,5]]) {
        const slope = (face[0] === 3 ? -2 : 2) * (peak - top) / width;
        const n = face[0] === 0 ? [dy,0,dx] : new THREE.Vector3(slope*dx,1,-slope*dy).normalize().toArray();
        for (const i of face) {
          const [s,d,z] = points[i];
          D.vert(a[0]+dx*s+dy*d,a[1]+dy*s-dx*d,z,n,1,s,z-g,[M_TRIM,eave,0,99],[seed,0,0,0],stone);
        }
      }
    }
  }
}

// Revolve a cross-section in data coordinates. Each triangle shares the
// building's picking index and colour span, including the drum glazing.
function addDome(A: Acc, bi: number, model: RoofModel, mat: number, wall: THREE.Color) {
  const d = model.dome!, start = model.azimuth!, z = model.roofZ;
  const trim = new THREE.Color(0xd8cfba), copper = new THREE.Color(d.c), glass = new THREE.Color(0x263844);
  const spring = z + 1 + d.drum + .35;
  function band(n: number, r0: number, r1: number, z0: number, z1: number, m: number, col: THREE.Color, windows = false) {
    const step = 2 * Math.PI / n;
    for (let i = 0; i < n; i++) {
      const angle = start + i * step, nx = Math.cos(angle), ny = Math.sin(angle);
      const normal = new THREE.Vector3(nx*(z1-z0),r0-r1,-ny*(z1-z0)).normalize().toArray();
      const vertex = (j: number, upper: boolean) => {
        const a = start + (j - .5) * step, x = Math.cos(a), y = Math.sin(a);
        const r = upper ? r1 : r0, h = upper ? z1 : z0;
        const smooth = m === M_DOME && n === 24;
        const norm = smooth ? new THREE.Vector3(x*r/d.r**2,(h-spring)/d.rise**2,-y*r/d.r**2).normalize().toArray() : normal;
        A.vert(d.x + r*x, d.y + r*y, h, norm, 1, smooth ? j : j*r0*step, h-z+1, [m,4,F_PARTY,99],[0,0,0,0],col);
      };
      vertex(i,false); vertex(i+1,false); vertex(i+1,true);
      A.f2b.push(bi);
      if (r1 > 0) {
        vertex(i,false); vertex(i+1,true); vertex(i,true);
        A.f2b.push(bi);
      }
      if (windows && i % 2 === 0) {
        const offset = r0 * Math.cos(step/2) + .05;
        for (const [s,t] of [[-1,-1],[1,-1],[1,1],[-1,-1],[1,1],[-1,1]]) {
          A.vert(d.x+nx*offset-ny*s*.65,d.y+ny*offset+nx*s*.65,(z0+z1)/2+t*.95,normal,1,s,t,
            [M_DRUM_GLASS,4,0,0],[0,0,0,0],glass);
        }
        A.f2b.push(bi,bi);
      }
    }
  }
  const base = 12.2 / Math.cos(Math.PI/8);
  band(8,base,base,z,z+1,mat,wall);
  band(8,base,0,z+1,z+1,M_TRIM,wall);
  band(24,11.6,11.6,z+1,spring-.35,mat,wall,true);
  band(24,11.6,12.1,spring-.35,spring-.35,M_TRIM,trim);
  band(24,12.1,12.1,spring-.35,spring,M_TRIM,trim);
  band(24,12.1,d.r,spring,spring,M_TRIM,trim);
  let r = d.r, h = spring;
  for (let i = 1; i <= 6; i++) {
    const a = i * Math.PI / 12, nextR = i === 6 ? 0 : d.r * Math.cos(a), nextH = spring + d.rise * Math.sin(a);
    band(24,r,nextR,h,nextH,M_DOME,copper);
    r = nextR; h = nextH;
  }
  band(8,1.1,1.1,h-.2,h+1.6,M_TRIM,trim);
  band(8,1.1,0,h+1.6,h+2.3,M_TRIM,copper);
}

interface Chunk {
  mesh: THREE.Mesh;
  detail: THREE.Mesh | null;
  faceToBuilding: Uint32Array;
  colors: THREE.BufferAttribute;
  tone: Float32Array;
  centre: THREE.Vector3;
  /** chimneys and rooftop units for this chunk (shown only near the camera) */
  clutter: THREE.Group | null;
}
interface Span { chunk: number; start: number; count: number }

export interface FacadeContext {
  footprints: Footprints;
  ground: (x: number, y: number) => number;
  /** unit vector (data space) from (x,y) toward the nearest street within r metres, or null */
  streetDir: (x: number, y: number, r: number) => [number, number, number] | null;
}

export interface StreetWall {
  front?: Front;
  bi: number;
  ax: number; ay: number;
  dx: number; dy: number;
  len: number; g: number; eave: number;
  /** height of the drawn sign band above grade, on walls with modelled shopfronts */
  band?: number;
}

export class BuildingLayer {
  group = new THREE.Group();
  chunks: Chunk[] = [];
  spans: Span[] = [];
  material: THREE.MeshLambertMaterial;
  realMaterial: THREE.MeshStandardMaterial;
  mode: ColourMode = 'real';
  selected = -1;
  roofObstacles = new Map<number, [number, number, number][]>();
  roofs: RoofModel[] = [];
  clutter = new THREE.Group();
  private outline: THREE.LineSegments | null = null;
  private tmp = new THREE.Color();
  private tmp2 = new THREE.Color();
  private highlight = new THREE.Color('#c4502f');
  private xray = false;
  stats = { pitched: 0, porches: 0, chimneys: 0, chimneysSkipped: 0, hvac: 0, shopWalls: 0, partyWalls: 0 };

  private constructor(public buildings: Building[], private ctx: FacadeContext) {
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.realMaterial = makeFacadeMaterial();
  }

  static async create(buildings: Building[], ctx: FacadeContext, chunkSize = 600) {
    const layer = new BuildingLayer(buildings, ctx);
    const byChunk = new Map<string, number[]>();
    buildings.forEach((b, i) => {
      const k = `${Math.floor(b.c[0] / chunkSize)},${Math.floor(b.c[1] / chunkSize)}`;
      if (!byChunk.has(k)) byChunk.set(k, []);
      byChunk.get(k)!.push(i);
    });
    layer.spans = new Array(buildings.length);
    layer.roofs = new Array(buildings.length);
    let start = performance.now();
    for (const ids of byChunk.values()) {
      layer.buildChunk(ids);
      if (performance.now() - start > 12) {
        await nextFrame();
        start = performance.now();
      }
    }
    layer.clutter.name = 'roof-clutter';
    layer.group.name = 'buildings';
    layer.trimMesh.count=0;
    layer.trimMesh.frustumCulled=false;
    layer.trimMesh.castShadow=layer.trimMesh.receiveShadow=true;
    layer.group.add(layer.clutter,layer.trimMesh);
    ctx.footprints.roofAt = (bi, x, y) => roofHeight(layer.roofs[bi], x, y);
    return layer;
  }

  private buildChunk(ids: number[]) {
    const chimneys: number[][] = [], hvac: number[][] = [];
    const A = new Acc(), D = new Acc();
    const chunkIndex = this.chunks.length;
    const trim = new THREE.Color();
    const fp = this.ctx.footprints;
    let cx = 0, cz = 0;
    for (const bi of ids) {
      const b = this.buildings[bi];
      cx += b.c[0]; cz += -b.c[1];
      const start = A.count;
      const bottom = b.base - 2;
      // The west shelter inherited a two-storey residential default. Keep the
      // source record intact and match its visual mass to the opposite shelter.
      const shelter=b.id==='bldg-fdf1b6a9' || b.id==='bldg-aa4e3a73';
      const top = b.gnd + (shelter ? 3.5 : b.h);
      const rings = b.rings.map((r) => pairs(r));
      const fronts = schedule.get(b.id);
      const reversed = fronts && signedArea(rings[0]) < 0;
      rings.forEach((r, k) => { const s = signedArea(r); if ((k === 0 && s < 0) || (k > 0 && s > 0)) r.reverse(); });
      const seed = hash01(b.id, 1);
      const style = windowStyle(b);
      const fam = b.fac.fam;
      const wallCol = new THREE.Color(b.fac.c);
      const roofCol = new THREE.Color(b.roof.c);
      let matId = MAT_ID[b.fac.m] ?? 0;
      if (fam === 'tudor' && b.fac.m === 'stucco') matId = M_TUDOR;

      // ---------- roof model
      let model: RoofModel = { kind: 0, roofZ: top, eave: top, planes: [] };
      const pitched = b.roof.s !== 'flat' && rings.length === 1 && rings[0].length >= 3;
      if (pitched) {
        const o = obb(rings[0]);
        const hip = b.roof.s === 'hipped' || b.roof.s === 'pyramidal' || b.roof.s === 'mansard';
        const pitch = (Math.max(12, Math.min(60, b.roof.p || 30)) * Math.PI) / 180;
        const rise = b.roof.rise ?? Math.min(Math.tan(pitch) * o.halfW, b.h * 0.45, 7.5);
        if (rise > 0.6 && o.halfW > 1.5) {
          const k = rise / o.halfW;
          const nx = -o.uy, ny = o.ux;
          const cpd = o.cx * nx + o.cy * ny, cad = o.cx * o.ux + o.cy * o.uy;
          const planes: [number, number, number][] = [
            [-k * nx, -k * ny, k * (o.halfW + cpd)],
            [k * nx, k * ny, k * (o.halfW - cpd)],
          ];
          if (hip) planes.push([-k * o.ux, -k * o.uy, k * (o.halfL + cad)], [k * o.ux, k * o.uy, k * (o.halfL - cad)]);
          model = { kind: hip ? 2 : 1, roofZ: top, eave: b.roof.rise ? top : top - rise, planes, ridge: { cx: o.cx, cy: o.cy, ux: o.ux, uy: o.uy, halfL: o.halfL, halfW: o.halfW, rise } };
          this.stats.pitched++;
        }
      }
      const parapet = model.kind === 0 && PARAPET_FAMS.has(fam) && b.h > 6;
      if (parapet) { model.roofZ = top - 0.55; model.parapetTop = top; }
      this.roofs[bi] = model;
      const eaveRel = model.eave - b.gnd;
      const st = style === 7 ? 1 : Math.max(1, Math.min(b.fac.st || 1, Math.floor(eaveRel / 2.5) || 1));
      const fh = style === 7 ? Math.max(2.5, eaveRel) : Math.max(2.5, Math.min(5.2, eaveRel / st));

      // ---------- per-edge flags: party walls, front, shopfronts
      const portal = b.fac.wor && b.fac.wor.form !== 'house';
      const outer = rings[0];
      const edgeInfo: { party: boolean; street: number }[] = [];
      let frontEdge = -1, frontScore = -Infinity;
      for (let i = 0; i < outer.length; i++) {
        const [ax, ay] = outer[i], [bx, by] = outer[(i + 1) % outer.length];
        const len = Math.hypot(bx - ax, by - ay);
        if (len < 1e-3) { edgeInfo.push({ party: false, street: 0 }); continue; }
        const nx = (by - ay) / len, ny = -(bx - ax) / len;
        const mx = (ax + bx) / 2, my = (ay + by) / 2;
        const party = len > 1.5 && (fp.at(mx + nx * 0.7, my + ny * 0.7, bi) >= 0 || fp.at(mx + nx * 0.7 + (bx - ax) * 0.25, my + ny * 0.7 + (by - ay) * 0.25, bi) >= 0);
        const sd = this.ctx.streetDir(mx, my, 35);
        const street = sd ? nx * sd[0] + ny * sd[1] : 0;
        edgeInfo.push({ party, street });
        if (!party && len > 2.5 && sd) {
          const score = portal ? street * Math.min(len, 40) : street * Math.min(len, 9) - sd[2] * 0.05;
          if (score > frontScore) { frontScore = score; frontEdge = i; }
        }
      }

      // ---------- walls
      const wallTone = 0.9;
      for (let ri = 0; ri < rings.length; ri++) {
        const r = rings[ri];
        for (let i = 0; i < r.length; i++) {
          const [ax, ay] = r[i], [bx, by] = r[(i + 1) % r.length];
          const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
          if (len < 1e-3) continue;
          const n = [dy / len, 0, dx / len];
          const ei = ri === 0 ? edgeInfo[i] : { party: false, street: 0 };
          let flags = 0;
          if (ei.party) { flags |= F_PARTY; this.stats.partyWalls++; }
          if (ri === 0 && i === frontEdge) flags |= F_FRONT;
          const front = ri === 0 ? fronts?.get(reversed ? (r.length * 2 - 2 - i) % r.length : i) : undefined;
          const facesStreet = ei.street > 0.55 || (i === frontEdge && (b.fac.shopSrc !== 'row' || ei.street > 0.3));
          if (!front && b.fac.shop && !ei.party && ri === 0 && facesStreet) { flags |= F_SHOP; this.stats.shopWalls++; }
          if (model.kind === 0 && (parapet || fam === 'decker' || fam === 'rowhouse')) flags |= F_CORNICE;
          if(!ri && len>1.8 && b.type!=='OUTBLDG')
            this.edges.push({bi,front,streetFacing: !ei.party && ei.street > 0.55,ax,ay,dx:dx/len,dy:dy/len,len,g:b.gnd,fh,eave:eaveRel,flags,style,seed:Math.round((seed+i*.137)*1024)/1024});
          const info = [matId, fh, flags, eaveRel];
          // Keep the round light off long side walls and shallow roof returns.
          const ridge = model.ridge;
          const gableEnd = style === 7 && ridge && len > 7 && Math.abs(dx*ridge.ux + dy*ridge.uy) < len*.7
            && roofHeight(model, (ax+bx)/2, (ay+by)/2) >= model.eave + 3.26;
          const info2 = [seed + i * 0.137, gableEnd ? 1 : 0, style, len];
          // split edge where the roof function changes slope
          const ts = [0, 1];
          if (model.kind !== 0) {
            const P = model.planes;
            for (let p = 0; p < P.length; p++) for (let q = p + 1; q < P.length; q++) {
              const fa = (P[p][0] - P[q][0]) * ax + (P[p][1] - P[q][1]) * ay + P[p][2] - P[q][2];
              const fb = (P[p][0] - P[q][0]) * bx + (P[p][1] - P[q][1]) * by + P[p][2] - P[q][2];
              if ((fa < 0) !== (fb < 0)) ts.push(fa / (fa - fb));
            }
            ts.sort((m, k) => m - k);
          }
          for (let s = 0; s < ts.length - 1; s++) {
            const t0 = ts[s], t1 = ts[s + 1];
            if (t1 - t0 < 1e-4) continue;
            const x0 = ax + dx * t0, y0 = ay + dy * t0, x1 = ax + dx * t1, y1 = ay + dy * t1;
            const z0 = model.kind === 0 ? top : roofHeight(model, x0, y0);
            const z1 = model.kind === 0 ? top : roofHeight(model, x1, y1);
            const u0 = len * t0, u1 = len * t1;
            const vb = bottom - b.gnd;
            A.vert(x0, y0, bottom, n, wallTone, u0, vb, info, info2, wallCol);
            A.vert(x1, y1, bottom, n, wallTone, u1, vb, info, info2, wallCol);
            A.vert(x1, y1, z1, n, wallTone, u1, z1 - b.gnd, info, info2, wallCol);
            A.vert(x0, y0, bottom, n, wallTone, u0, vb, info, info2, wallCol);
            A.vert(x1, y1, z1, n, wallTone, u1, z1 - b.gnd, info, info2, wallCol);
            A.vert(x0, y0, z0, n, wallTone, u0, z0 - b.gnd, info, info2, wallCol);
            A.f2b.push(bi, bi);
          }
          // parapet inner face
          if (parapet && ri === 0) {
            const ni = [-n[0], 0, -n[2]];
            const inf = [matId, fh, F_PARTY, eaveRel];
            // A narrow coping gives the parapet a physical top surface.
            const cap = (x: number, y: number, inset: number) =>
              A.vert(x - inset * n[0], y + inset * n[2], top, [0, 1, 0], wallTone, 0, top - b.gnd, inf, info2, wallCol);
            cap(ax, ay, 0); cap(bx, by, 0); cap(bx, by, .24);
            cap(ax, ay, 0); cap(bx, by, .24); cap(ax, ay, .24);
            A.f2b.push(bi, bi);
            const rz = model.roofZ;
            A.vert(bx, by, rz, ni, wallTone, len, rz - b.gnd, inf, info2, wallCol);
            A.vert(ax, ay, rz, ni, wallTone, 0, rz - b.gnd, inf, info2, wallCol);
            A.vert(ax, ay, top, ni, wallTone, 0, top - b.gnd, inf, info2, wallCol);
            A.vert(bx, by, rz, ni, wallTone, len, rz - b.gnd, inf, info2, wallCol);
            A.vert(ax, ay, top, ni, wallTone, 0, top - b.gnd, inf, info2, wallCol);
            A.vert(bx, by, top, ni, wallTone, len, top - b.gnd, inf, info2, wallCol);
            A.f2b.push(bi, bi);
          }
        }
      }

      // ---------- roof surfaces
      const roofInfo2 = [seed, 0, 0, 0];
      const emitTris = (contour: [number, number][], holes: [number, number][][], zf: (x: number, y: number) => number, nrm: number[], uvf: (x: number, y: number) => [number, number], mat: number) => {
        const cv = contour.map(([x, y]) => new THREE.Vector2(x, y));
        const hv = holes.map((h) => h.map(([x, y]) => new THREE.Vector2(x, y)));
        const flatPts = cv.concat(...hv);
        let tris: number[][] = [];
        try { tris = THREE.ShapeUtils.triangulateShape(cv, hv); } catch { tris = []; }
        const info = [mat, fh, 0, eaveRel];
        for (const t of tris) {
          let [a, b2, c2] = t;
          const P = flatPts[a], Q = flatPts[b2], R = flatPts[c2];
          if (!P || !Q || !R) continue;
          if ((Q.x - P.x) * (R.y - P.y) - (Q.y - P.y) * (R.x - P.x) < 0) [b2, c2] = [c2, b2];
          for (const k of [a, b2, c2]) {
            const p = flatPts[k];
            const [u, v] = uvf(p.x, p.y);
            A.vert(p.x, p.y, zf(p.x, p.y), nrm, 1.04, u, v, info, roofInfo2, roofCol);
          }
          A.f2b.push(bi);
        }
      };
      if (model.kind === 0) {
        emitTris(rings[0], rings.slice(1), () => model.roofZ, [0, 1, 0], (x, y) => [x, y], M_ROOF_FLAT);
      } else {
        const P = model.planes;
        for (let i = 0; i < P.length; i++) {
          let poly = rings[0].slice();
          for (let j = 0; j < P.length && poly.length >= 3; j++) {
            if (j === i) continue;
            poly = clipHalf(poly, P[i][0] - P[j][0], P[i][1] - P[j][1], P[i][2] - P[j][2]);
          }
          if (poly.length < 3 || Math.abs(signedArea(poly)) < 0.05) continue;
          if (signedArea(poly) < 0) poly.reverse();
          const [a, b2, c2] = P[i];
          const g = Math.hypot(a, b2) || 1;
          const nl = Math.hypot(a, b2, 1);
          const nrm = [-a / nl, 1 / nl, b2 / nl];
          const sec = Math.sqrt(1 + g * g);
          emitTris(poly, [], (x, y) => model.eave + Math.max(0, a * x + b2 * y + c2), nrm, (x, y) => [(-b2 * x + a * y) / g, ((a * x + b2 * y + c2) / g) * sec], M_ROOF_PITCH);
        }
      }
      if (b.roof.dome) {
        const i = Math.max(0, frontEdge);
        const [ax, ay] = outer[i], [bx, by] = outer[(i + 1) % outer.length];
        model.dome = b.roof.dome;
        model.azimuth = Math.atan2(ax - bx, by - ay);
        addDome(A, bi, model, matId, wallCol);
      }
      this.spans[bi] = { chunk: chunkIndex, start, count: A.count - start };

      // ---------- details (porches) and roof clutter (illustrative)
      if (frontEdge >= 0 && b.type !== 'OUTBLDG') {
        const porchFam = fam === 'decker' ? 'stack' : (fam === 'victorian' || (fam === 'colonial' && hash01(b.id, 21) < 0.45) || fam === 'shingle') ? 'single' : null;
        if (portal) {
          const a = outer[frontEdge], c = outer[(frontEdge + 1) % outer.length];
          const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
          if (len >= 5 && !edgeInfo[frontEdge].party) addPortal(D, b, a, c, len, model.eave, seed, this.ctx.ground);
        } else if (porchFam) {
          const [ax, ay] = outer[frontEdge], [bx, by] = outer[(frontEdge + 1) % outer.length];
          const len = Math.hypot(bx - ax, by - ay);
          if (len >= 4.5) {
            trim.set(fam === 'decker' && hash01(b.id, 9) < 0.3 ? '#d9d2c3' : '#f1ede4');
            // stacked porches: one per storey. Town GIS NUMSTORIES says 2 for many assessor "3-DECKER" buildings
            // whose walls are 8.5 m+ tall; the porch stack then follows the wall height (estimated rule, BASELINE.md).
            const lv = porchFam === 'stack' ? (st < 3 && eaveRel >= 8.4 ? 3 : st) : 1;
            this.porch(D, b, bi, [ax, ay], [bx, by], len, lv, porchFam === 'stack' ? Math.max(2.5, eaveRel / lv) : fh, trim, seed);
            this.stats.porches++;
          }
        }
      }
      if (model.kind !== 0 && model.ridge && b.type !== 'OUTBLDG' && b.footprintM2 > 45 && ['colonial', 'victorian', 'tudor', 'cape', 'shingle', 'decker', 'ranch'].includes(fam)) {
        const R = model.ridge;
        const s = (hash01(b.id, 5) < 0.5 ? -1 : 1) * R.halfL * 0.45;
        // the oriented box's ridge can leave the footprint on L-shaped houses: keep chimneys inside it
        let x = R.cx + R.ux * s, y = R.cy + R.uy * s;
        if (fp.at(x, y) !== bi) { x = R.cx + R.ux * s * 0.4; y = R.cy + R.uy * s * 0.4; }
        if (fp.at(x, y) !== bi) { x = R.cx; y = R.cy; }
        if (fp.at(x, y) === bi) {
          const zTop = roofHeight(model, x, y);
          chimneys.push([x, y, zTop - 1.6, zTop + 1.1, hash01(b.id, 6)]);
          if (!this.roofObstacles.has(bi)) this.roofObstacles.set(bi, []);
          this.roofObstacles.get(bi)!.push([x, y, 0.6]);
          this.stats.chimneys++;
        } else this.stats.chimneysSkipped++;
      }
      if (model.kind === 0 && fam !== 'worship' && PARAPET_FAMS.has(fam) && b.footprintM2 > 250) {
        const n = Math.min(5, Math.floor(b.footprintM2 / 280));
        for (let k = 0; k < n; k++) {
          const x = b.c[0] + (hash01(b.id, 30 + k) - 0.5) * Math.sqrt(b.footprintM2) * 0.6;
          const y = b.c[1] + (hash01(b.id, 50 + k) - 0.5) * Math.sqrt(b.footprintM2) * 0.6;
          if (fp.at(x, y) !== bi) continue;
          hvac.push([x, y, model.roofZ, 1.2 + hash01(b.id, 70 + k) * 2, hash01(b.id, 90 + k)]);
          if (!this.roofObstacles.has(bi)) this.roofObstacles.set(bi, []);
          this.roofObstacles.get(bi)!.push([x, y, hvac[hvac.length - 1][3] * 0.75]);
          this.stats.hvac++;
        }
      }
    }
    const geo = A.geometry();
    const colors = new THREE.Float32BufferAttribute(new Float32Array(A.pos.length), 3);
    geo.setAttribute('color', colors);
    const mesh = new THREE.Mesh(geo, this.realMaterial);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.layer = 'buildings';
    mesh.userData.chunk = chunkIndex;
    this.group.add(mesh);
    let detail: THREE.Mesh | null = null;
    if (D.count) {
      const dg = D.geometry();
      dg.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(D.pos.length).fill(0.85), 3));
      detail = new THREE.Mesh(dg, this.realMaterial);
      detail.castShadow = true;
      detail.receiveShadow = true;
      detail.userData.layer = 'building-detail';
      this.group.add(detail);
    }
    const centre = new THREE.Vector3(cx / ids.length, 0, cz / ids.length);
    const clutter = chimneys.length || hvac.length ? this.buildClutter(chimneys, hvac) : null;
    if (clutter) this.clutter.add(clutter);
    this.chunks.push({ mesh, detail, faceToBuilding: Uint32Array.from(A.f2b), colors, tone: Float32Array.from(A.tone), centre, clutter });
  }

  /** Front porch: one level, or a stacked triple-decker porch (illustrative). */
  private porch(D: Acc, b: Building, _bi: number, a: [number, number], c: [number, number], len: number, levels: number, fh: number, col: THREE.Color, seed: number) {
    const width = levels > 1 ? Math.min(len - 1, Math.max(3.6, len * 0.55)) : Math.min(len - 1.2, 3.4);
    const s0 = levels > 1 ? (hash01(b.id, 13) < 0.5 ? 0.4 : len - width - 0.4) : (len - width) / 2;
    const depth = levels > 1 ? 2.3 : 2.0;
    const g = b.gnd;
    const box = wallBox(D, a, c, len, g, fh, col, seed);
    for (let k = 0; k < levels; k++) {
      const zf = g + (k === 0 ? 0.55 : k * fh + 0.35);
      if (k === 0) box(s0 + 0.05, s0 + width - 0.05, 0.02, depth - 0.05, b.base, zf - 0.2); // foundation skirt down to grade
      box(s0, s0 + width, 0, depth, zf - 0.22, zf); // floor
      // open railings: top and bottom rails with a centre post, not solid walls
      const rail = (sA: number, sB: number, dA: number, dB: number) => { box(sA, sB, dA, dB, zf + 0.86, zf + 0.95); box(sA, sB, dA, dB, zf + 0.08, zf + 0.15); };
      rail(s0, s0 + width, depth - 0.07, depth);
      rail(s0, s0 + 0.07, 0.1, depth);
      rail(s0 + width - 0.07, s0 + width, 0.1, depth);
      box(s0 + width / 2 - 0.06, s0 + width / 2 + 0.06, depth - 0.1, depth, zf, zf + 0.9);
      if (k === 0) { // steps to the ground-floor porch
        const sw = Math.min(1.4, width * 0.4), sc = s0 + width / 2;
        box(sc - sw / 2, sc + sw / 2, depth, depth + 0.35, g, zf - 0.28);
        box(sc - sw / 2, sc + sw / 2, depth + 0.35, depth + 0.7, g, zf - 0.55 > g ? zf - 0.55 : g + 0.12);
      }
      const zNext = g + (k + 1) * fh + 0.13;
      box(s0, s0 + 0.18, depth - 0.18, depth, zf, zNext); // posts
      box(s0 + width - 0.18, s0 + width, depth - 0.18, depth, zf, zNext);
    }
    box(s0 - 0.1, s0 + width + 0.1, 0, depth + 0.15, g + levels * fh + 0.13, g + levels * fh + 0.33); // porch roof
  }

  private clutterMat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  private buildClutter(chimneys: number[][], hvac: number[][]) {
    const out = new THREE.Group();
    const mat = this.clutterMat;
    const box = new THREE.BoxGeometry(1, 1, 1);
    box.translate(0, 0.5, 0);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), c = new THREE.Color();
    if (chimneys.length) {
      const im = new THREE.InstancedMesh(box, mat, chimneys.length);
      chimneys.forEach(([x, y, z0, z1, h], i) => {
        p.set(x, z0, -y); s.set(0.75, z1 - z0, 0.75);
        m4.compose(p, q, s); im.setMatrixAt(i, m4);
        im.setColorAt(i, c.set(h < 0.7 ? '#8a4a36' : h < 0.85 ? '#6e4a3c' : '#8d8a84'));
      });
      im.castShadow = true;
      im.computeBoundingSphere();
      out.add(im);
    }
    if (hvac.length) {
      const im = new THREE.InstancedMesh(box, mat, hvac.length);
      hvac.forEach(([x, y, z0, w, h], i) => {
        p.set(x, z0, -y); s.set(w, 1.1 + h * 0.6, w * (0.6 + h * 0.5));
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), h * 3);
        m4.compose(p, q, s); im.setMatrixAt(i, m4);
        im.setColorAt(i, c.set(h < 0.5 ? '#a9aaa6' : '#8f918e'));
      });
      im.castShadow = true;
      im.computeBoundingSphere();
      out.add(im);
    }
    return out;
  }

  /** Top of the roof surface at a point inside building bi. */
  roofAt(bi: number, x: number, y: number) {
    return roofHeight(this.roofs[bi], x, y);
  }

  private paint(bi: number) {
    const s = this.spans[bi];
    if (!s) return;
    const ch = this.chunks[s.chunk];
    const c = bi === this.selected ? this.highlight : buildingColour(this.buildings[bi], this.mode, this.tmp);
    const arr = ch.colors.array as Float32Array;
    const lin = this.tmp2.copy(c);
    for (let v = s.start; v < s.start + s.count; v++) {
      const t = ch.tone[v];
      arr[v * 3] = lin.r * t; arr[v * 3 + 1] = lin.g * t; arr[v * 3 + 2] = lin.b * t;
    }
  }

  get realistic() { return this.mode === 'real' && !this.xray; }

  private applyMaterial() {
    const real = this.realistic;
    for (const ch of this.chunks) {
      ch.mesh.material = real ? this.realMaterial : this.material;
      if (ch.detail) ch.detail.visible = real;
    }
    this.trimMesh.visible = this.clutter.visible = real;
  }

  recolour(mode: ColourMode = this.mode) {
    this.mode = mode;
    for (let i = 0; i < this.buildings.length; i++) this.paint(i);
    for (const ch of this.chunks) ch.colors.needsUpdate = true;
    this.applyMaterial();
  }

  select(bi: number) {
    const prev = this.selected;
    this.selected = bi;
    for (const i of [prev, bi]) if (i >= 0) { this.paint(i); this.chunks[this.spans[i].chunk].colors.needsUpdate = true; }
    if (this.outline) { this.group.remove(this.outline); this.outline.geometry.dispose(); this.outline = null; }
    if (bi >= 0) {
      const b = this.buildings[bi];
      const pts: number[] = [];
      const m = this.roofs[bi];
      for (const ring of b.rings) {
        const r = pairs(ring);
        for (let i = 0; i < r.length; i++) {
          const [ax, ay] = r[i], [bx, by] = r[(i + 1) % r.length];
          const ta = (m ? (m.kind === 0 ? b.gnd + b.h : roofHeight(m, ax, ay)) : b.gnd + b.h) + 0.05;
          const tb = (m ? (m.kind === 0 ? b.gnd + b.h : roofHeight(m, bx, by)) : b.gnd + b.h) + 0.05;
          pts.push(ax, ta, -ay, bx, tb, -by, ax, b.base, -ay, ax, ta, -ay);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      this.outline = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: this.mode === 'real' ? '#ff6a3d' : '#7a2a16', depthTest: true }));
      this.outline.renderOrder = 3;
      this.group.add(this.outline);
    }
  }

  setXray(on: boolean) {
    this.xray = on;
    this.material.transparent = on;
    this.material.opacity = on ? 0.28 : 1;
    this.material.depthWrite = !on;
    this.material.needsUpdate = true;
    for (const ch of this.chunks) ch.mesh.castShadow = !on;
    this.applyMaterial();
  }

  // Store wall coordinates once, then instance only nearby architectural details.
  *streetWalls(): Generator<StreetWall> {
    for (const edge of this.edges) {
      if (edge.front || (edge.streetFacing && edge.len >= 2.5 && edge.eave >= 3)) {
        if (edge.flags & F_SHOP) edge.band = Math.min(edge.fh - .7, 3.3) + .27;
        yield edge;
      }
    }
  }

  private edges: (StreetWall & {
    streetFacing: boolean; fh: number; flags: number; style: number; seed: number;
  })[] = [];
  private trimAt = new THREE.Vector3(Infinity,0,0);
  private trimMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial({roughness:.52,metalness:.16}),24000);

  private updateTrim(cam:THREE.Vector3) {
    if(this.trimAt.distanceToSquared(cam)<16) return;
    this.trimAt.copy(cam);
    const mesh=this.trimMesh, m=new THREE.Matrix4(), c=new THREE.Color();
    const p=new THREE.Vector3(), q=new THREE.Quaternion(), scale=new THREE.Vector3();
    let count=0;
    for(const {bi,ax,ay,dx,dy,len,g,fh,eave,flags,style,seed,front} of this.edges){
      if(front?.treatment && front.treatment!=='theatre') continue;
      const x=cam.x-ax,y=-cam.z-ay;
      const u=THREE.MathUtils.clamp(x*dx+y*dy,0,len);
      if((x-u*dx)**2+(y-u*dy)**2+(cam.y-g)**2>95**2) continue;
      const box=(along:number,h:number,out:number,w:number,height:number,d:number,col:number,tilt=0)=>{
        if(count>=mesh.instanceMatrix.count) return;
        p.set(ax+dx*along+dy*out,g+h,-ay-dy*along+dx*out);
        q.setFromEuler(new THREE.Euler(tilt,Math.atan2(dy,dx),0,'YXZ'));
        mesh.setMatrixAt(count,m.compose(p,q,scale.set(w,height,d)));
        mesh.setColorAt(count++,c.setHex(col));
      };
      const n=Math.max(1,Math.floor(len/[2.8,2.4,2.6,1.8,3.4,6,1.6,4.2][style]+.35)), bw=len/n;
      if (style === 7) {
        const trim = 0xd8cfba, below = g - this.buildings[bi].base + .3;
        box(len/2,eave-.13,.12,len,.19,.34,trim);
        for (let i=0; i<=n; i++) {
          box(i*bw,(eave-below)/2,.09,.35,eave+below,.18,trim);
          if (i<n) box((i+.5)*bw,.22*fh-.08,.12,bw*.36+.44,.16,.3,trim);
        }
        continue;
      }
      const stone=style===0?0xefe6ce:0xbca98f, metal=0x263236;
      if(flags&F_CORNICE){
        box(len/2,eave-.13,.12,len,.19,.34,stone);
        box(len/2,eave-.38,.07,len,.07,.21,0x69594b);
      }
      for(let i=0;i<n;i++){
        const mid=(i+.5)*bw;
        if(flags&F_SHOP){
          const top=Math.min(fh-.7,3.3), door=i===Math.floor(n/2);
          const shop=(Math.floor(seed*37)+i)%6;
          const fabric=[0x135448,0x873832,0x15516a,0x51642c,0x67364e,0x343947][shop];
          const inset=door ? .035 : .19;

          for(const h of [top+.035,top+.5]) box(mid,h,.26,bw,.032,.06,0xd3ae69);
          for(const s of [-1,1]) {
            box(mid+s*(bw/2-.095),top/2,.13,.18,top,.31,stone);
            box(mid+s*(bw/2-.20),top/2,.135,.068,top,.30,metal);
          }
          box(mid,top-.4,inset,bw-.36,.065,.09,metal);
          box(mid,top-.055,inset,bw-.36,.1,.1,metal);
          box(mid,.24,inset,bw-.36,.49,.11,metal);
          box(mid,.44,inset+.058,bw-.4,.025,.025,0xc29962);
          if(door){
            for(const s of [-1,1]) {
              box(mid+s*.51,top/2,.054,.078,top,.105,metal);
              box(mid+s*.38,1.31,.13,.029,.47,.055,0xd6b274);
            }
          } else {
            box(mid,(top+.45)/2,inset,.054,top-.45,.1,metal);
          }
          if(top>2.62 && shop!==2 && shop!==0){
            const stripes=shop===3?9:shop===4?13:1;
            const depth=shop===5?.72:1.16;
            for(let j=0;j<stripes;j++){
              const a=mid+((j+.5)/stripes-.5)*(bw-.16), w=(bw-.16)/stripes;
              const colour=j%2?0xf2dfbb:fabric;
              box(a,top-.16,.1+depth/2,w,.048,depth,colour,shop===5?.18:.34);
              box(a,top-(shop===5?.29:.43),.1+depth*.96,w,shop===3?.24:.14,.042,colour);
            }
          }
        }
        if(style===6 || style===5) continue;
        const w=Math.min(bw*[.36,.48,.55,.78,.42][style],style===0?1.15:3);
        for(let f=0;f<Math.min(8,Math.floor((eave+.3)/fh));f++){
          if(!f && (front || (flags&F_SHOP)||((flags&F_FRONT)&&i===Math.floor(n/2)))) continue;
          const h=(f+(style===2 ? .28 : .3))*fh, wh=fh*[.48,.5,.58,.55,.6][style];
          if (front || (flags&F_SHOP)) {
            // Layer the shop block's stone hood, stop bead and paired sash
            // over its recessed shader glass. All share the wall's bay pitch.
            box(mid,h-.14,.11,w+.38,.095,.30,0x75604e);
            box(mid,h+wh+.165,.12,w+.42,.07,.36,stone);
            box(mid,h+wh+.095,.13,w+.26,.09,.29,0x8e7862);
            for(const side of [-1,1]){
              box(mid+side*(w/2+.058),h+wh/2,.092,.12,wh+.12,.235,stone);
              box(mid+side*(w/2-.04),h+wh/2,.062,.06,wh,.11,metal);
            }
            box(mid,h+.68*wh,.072,w,.071,.117,metal);
            if(w>1.25) box(mid,h+.5*wh,.079,.067,wh,.131,metal);
          }
          box(mid,h-.055,.078,w+.23,.11,.22,stone);
          box(mid,h+wh+.067,.045,w+.18,.134,.145,stone);
          for(const s of [-1,1]) box(mid+s*(w/2+.026),h+wh/2,.044,.065,wh,.115,stone);
        }
      }
    }
    mesh.count=count;
    mesh.instanceMatrix.needsUpdate=true;
    if(mesh.instanceColor) mesh.instanceColor.needsUpdate=true;
  }

  /** Porches and roof clutter only near the camera (cheap level of detail, per 600 m chunk). */
  updateLod(camPos: THREE.Vector3) {
    if (!this.realistic) return;
    this.updateTrim(camPos);
    for (const ch of this.chunks) {
      const d = Math.hypot(ch.centre.x - camPos.x, ch.centre.z - camPos.z);
      if (ch.detail) ch.detail.visible = d < 900 + camPos.y * 0.5 && camPos.y < 2500;
      if (ch.clutter) ch.clutter.visible = d < 700 + camPos.y * 0.3 && camPos.y < 1200;
    }
  }
  /** How many chunks currently show roof clutter (for tests). */
  clutterVisible() { return this.chunks.filter((c) => c.clutter?.visible).length; }

  /** Map a raycast hit to a building index. */
  hitToBuilding(hit: THREE.Intersection): number {
    const ch = this.chunks[hit.object.userData.chunk];
    if (!ch || hit.faceIndex == null) return -1;
    return ch.faceToBuilding[hit.faceIndex];
  }
}

// ------------------------------------------------------------------ facade shader
function makeFacadeMaterial() {
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, metalness: 0 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uShop:{value:shopAtlas()}, uNight: ENV.uNight, uWet: ENV.uWet, uSnow: ENV.uSnow, uInterior: ENV.uInterior, uTime: ENV.uTime, uSkyCol: ENV.uSkyCol });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec2 aFUv; attribute vec4 aInfo; attribute vec4 aInfo2; attribute vec3 aWall;
varying vec2 vFUv; varying vec4 vInfo; varying vec4 vInfo2; varying vec3 vWall; varying vec3 vWPos; varying vec3 vWN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vFUv = aFUv; vInfo = aInfo; vInfo2 = aInfo2; vWall = aWall; vWN = normal;
vWPos = (modelMatrix * vec4(position, 1.0)).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uShop; uniform float uNight; uniform float uWet; uniform float uSnow; uniform float uInterior; uniform float uTime; uniform vec3 uSkyCol;
varying vec2 vFUv; varying vec4 vInfo; varying vec4 vInfo2; varying vec3 vWall; varying vec3 vWPos; varying vec3 vWN;
${GLSL_COMMON}
${FACADE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
FacOut fo = facade();
float tooth = obNoise(vFUv*82.)-.5;
float relief = step(.51,fo.rough)*clamp(1.-length(fwidth(vFUv))*14.,0.,1.);
diffuseColor.rgb = fo.col*(1.+relief*tooth*.36);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = clamp(fo.rough + relief*tooth*.21,.05,1.);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
float faceHeight = dot(fo.col,vec3(.24,.6,.16))*.6 + tooth*.22 + obRelief*.85;
normal = normalize(normal + relief*.48*(dFdx(faceHeight)*normalize(dFdx(vViewPosition))+dFdy(faceHeight)*normalize(dFdy(vViewPosition))));`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
metalnessFactor = fo.metal;`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += fo.emis;`);
  };
  mat.customProgramCacheKey = () => 'ob-facade-v5';
  return mat;
}

const FACADE_GLSL = /* glsl */ `
struct FacOut { vec3 col; float rough; float metal; vec3 emis; };
// relief height written by facade(): recessed mortar and stone joints, clapboard laps (drives the normal)
float obRelief = 0.0;

// Ray through a window into a box room (interior mapping). p = position in the window (m),
// size = window (m), v = view ray in wall space (x along, y up, z into wall). Returns shade.
vec3 room(vec2 p, vec2 size, vec3 v, float seed, bool shop) {
  float depth = shop ? 5.0 : 3.2;
  vec2 lo = -p, hi = size - p;
  float tx = v.x > 0.0 ? hi.x / v.x : lo.x / min(v.x, -1e-4);
  float ty = v.y > 0.0 ? hi.y / v.y : lo.y / min(v.y, -1e-4);
  float tz = depth / max(v.z, 1e-3);
  float t = min(tx, min(ty, tz));
  vec3 h = vec3(p, 0.0) + v * t;
  vec3 wallC = mix(vec3(0.82, 0.78, 0.7), vec3(0.72, 0.78, 0.8), obH21(vec2(seed, 3.1)));
  vec3 c;
  if (t == tz) {
    c = wallC;
    if (shop) {
      // shelves with goods
      float sh = fract(h.y / 0.55);
      float item = obH21(floor(vec2(h.x / 0.35, h.y / 0.55)) + seed);
      vec3 goods = 0.35 + 0.6 * vec3(obH21(vec2(item, 1.0)), obH21(vec2(item, 2.0)), obH21(vec2(item, 3.0)));
      c = h.y < 2.3 ? (sh < 0.12 ? vec3(0.35, 0.3, 0.26) : goods) : wallC;
    } else if (obH21(vec2(seed, 7.0)) < 0.5) {
      // a picture or a shelf on the back wall
      vec2 q = h.xy - vec2(size.x * 0.5, 1.4);
      if (abs(q.x) < 0.45 && abs(q.y) < 0.3) c = vec3(0.3, 0.35, 0.42);
    }
  } else if (t == ty) {
    c = v.y < 0.0 ? vec3(0.42, 0.32, 0.24) : vec3(0.9, 0.88, 0.84);
  } else {
    c = wallC * 0.82;
  }
  // depth darkening
  return c * (1.0 - 0.45 * clamp(h.z / depth, 0.0, 1.0));
}

FacOut facade() {
  FacOut o;
  vec3 base = vWall;
  float m = vInfo.x;
  vec2 uv = vFUv;
  vec2 fw = fwidth(uv);
  float pix = max(max(fw.x, fw.y), 1e-4);
  float rough = 0.88;
  float metal = 0.0;
  vec3 emis = vec3(0.0);
  float wet = uWet;
  float snow = uSnow;

  if (m >= 9.5) {
    // ---------------- roofs and trim
    if (m > 13.5) {
      // Drum glass shares the arched windows' warm night colour.
      emis = uNight * .14 * vec3(1.,.66,.3);
      rough = .24;
    } else if (m > 12.5) {
      float rib = abs(fract(uv.x + .5) - .5);
      base *= 1.0 - .13 * (1.0 - smoothstep(.01, .035 + fw.x, rib));
      rough = .55;
    } else if (m < 10.5) {
      // flat roof: membrane / gravel, faint seams
      float n = obNoise(uv * 1.7);
      base *= 0.92 + 0.12 * n;
      float seam = smoothstep(0.03, 0.0, abs(fract(uv.x / 1.0) - 0.5) - 0.47);
      base *= 1.0 - 0.06 * seam * clamp(1.0 - pix * 8.0, 0.0, 1.0);
      rough = 0.9;
    } else if (m < 11.5) {
      // asphalt shingles in courses along the slope
      float row = floor(uv.y / 0.14);
      float off = obH21(vec2(row, 1.7)) * 0.5;
      float tab = floor(uv.x / 0.33 + off + row * 0.5);
      float tint = obH21(vec2(tab, row));
      float k = clamp(1.0 - pix * 7.0, 0.0, 1.0);
      base *= mix(1.0, 0.86 + 0.24 * tint, k);
      float edge = smoothstep(0.0, 0.2, fract(uv.y / 0.14));
      base *= mix(1.0, mix(0.72, 1.0, edge), k);
      rough = 0.82;
    } else {
      // painted trim (porches)
      base *= 0.96 + 0.04 * obNoise(uv * 3.0);
      rough = 0.6;
    }
    float up = smoothstep(0.35, 0.8, vWN.y);
    // wet roofs darken and gain sheen; snow settles on surfaces facing up
    base *= 1.0 - 0.3 * wet;
    rough = mix(rough, 0.35, wet * up);
    float sn = snow * up * smoothstep(0.25, 0.6, snow + 0.25 * obNoise(vWPos.xz * 0.6));
    base = mix(base, vec3(0.93, 0.95, 0.98), sn);
    rough = mix(rough, 0.7, sn);
    o.col = base; o.rough = rough; o.metal = 0.0; o.emis = emis;
    return o;
  }

  // ---------------- walls
  float fh = vInfo.y;
  float flags = floor(vInfo.z + .5);
  float eave = vInfo.w;
  float len = vInfo2.w;
  float style = floor(vInfo2.z + .5);
  float seed = floor(vInfo2.x*1024.+.5)/1024.;
  bool shop = mod(flags, 2.0) >= 1.0;
  bool front = mod(floor(flags / 2.0), 2.0) >= 1.0;
  bool party = mod(floor(flags / 4.0), 2.0) >= 1.0;
  bool cornice = mod(floor(flags / 8.0), 2.0) >= 1.0;
  float k = clamp(1.0 - pix * 9.0, 0.0, 1.0); // pattern visibility (fades with distance)
  // per-axis visibility of a repeating pattern of period p (m): full while one period spans >= ~6 px,
  // gone at ~2 px. Courses (horizontal lines) use the vertical derivative, which stays small on walls
  // seen at a glancing angle, so brick and clapboard keep their lines to 30-60 m instead of 10-20 m.
  #define VIS(fwa, p) clamp(1.5 - 3.0 * (fwa) / (p), 0.0, 1.0)
  // macro variation that never fades: weathering and soiling patches, slightly stronger near the ground
  float macro = 0.93 + 0.1 * obNoise(uv * vec2(0.35, 0.9) + seed * 13.0) + 0.04 * obNoise(uv * vec2(1.7, 0.4) + seed * 5.0);
  macro *= .8+.2*obFbm(uv*vec2(1.8,.22));

  // Adjacent volumes hide shared bays in the depth buffer. Keep exposed
  // returns and floors above lower neighbours fully articulated.
  if (party && len>4. && (m==4. || m==5.)) m=2.;
  if (m < 0.5) {
    // clapboard: 13 cm boards with a shadow line under each; far away the boards average to a slightly darker tone
    float b = fract(uv.y / 0.13);
    float kc = VIS(fw.y, 0.13);
    float boards = mix(0.8, 1.0, smoothstep(0.0, 0.22, b));
    // vertical corner boards / board butt joints every few metres, and slight per-board tint
    float tintB = 0.97 + 0.06 * obH21(vec2(floor(uv.y / 0.13), floor(uv.x / 4.2) + seed));
    base *= macro * mix(0.94, boards * tintB, kc);
    obRelief = (smoothstep(0.0, 0.22, b) - 0.5) * kc;
    rough = 0.75;
  } else if (m < 1.5) {
    // cedar shingles
    float row = floor(uv.y / 0.19);
    float x = uv.x / 0.18 + obH21(vec2(row, 4.0));
    float id = floor(x);
    float t = obH21(vec2(id, row));
    float ks = VIS(fw.y, 0.19), kx = VIS(fw.x, 0.18);
    base *= macro * mix(0.93, mix(0.82, 1.0, smoothstep(0.0, 0.18, fract(uv.y / 0.19))) * mix(1.0, (0.84 + 0.3 * t) * mix(0.7, 1.0, smoothstep(0.0, 0.06, fract(x))), kx), ks);
    rough = 0.9;
  } else if (m < 2.5) {
    // brick, running bond
    float row = floor(uv.y / 0.077);
    float x = uv.x / 0.205 + 0.5 * mod(row, 2.0);
    float id = floor(x);
    float t = obH21(vec2(id, row) + seed);
    vec3 brick = base * (0.69 + 0.53 * t);
    vec3 mcol = vec3(0.29, 0.26, 0.235);
    float kr = VIS(fw.y, 0.077), kh = VIS(fw.x, 0.205 * 0.75);
    // antialiased joints: distance (m) to the nearest joint against the pixel footprint, so thin mortar lines
    // average out instead of aliasing into moire on walls seen at a glancing angle
    float dBed = abs(fract(uv.y / 0.077 - 0.065 + 0.5) - 0.5) * 0.077;  // to the bed-joint centre
    float dHead = abs(fract(x - 0.025 + 0.5) - 0.5) * 0.205;            // to the head-joint centre
    float bedJ = 1.0 - smoothstep(0.005 - 0.5 * fw.y, 0.005 + 0.5 * fw.y, dBed);
    float headJ = 1.0 - smoothstep(0.005 - 0.5 * fw.x, 0.005 + 0.5 * fw.x, dHead);
    // courses (bed joints) stay visible longest; head joints and per-brick tint need more pixels
    vec3 face = mix(base, brick, kh);
    face = mix(face, mcol, headJ * kh);
    vec3 nearCol = mix(face, mcol, bedJ);
    vec3 farCol = mix(base, mcol, 0.14) * 0.97; // what the bond averages to from afar
    base = mix(farCol, nearCol, kr) * macro;
    // joints are struck about 6 mm behind the brick face; each brick is slightly proud or sunken
    obRelief = (-max(bedJ, headJ * kh) * 1.3 + (t - 0.5) * 0.25 * kh) * kr;
    rough = 0.92 - 0.1 * (t - 0.5) * kh;
  } else if (m < 3.5) {
    // ashlar stone
    float row = floor(uv.y / 0.48);
    float x = uv.x / 0.95 + 0.37 * mod(row, 2.0);
    float t = obH21(vec2(floor(x), row));
    float joint = max(step(fract(x), 0.02), step(fract(uv.y / 0.48), 0.04));
    base = mix(base, mix(base * (0.88 + 0.22 * t), base * 0.7, joint), k);
    obRelief = (-joint + 0.3 * (obNoise(uv * 9.0) - 0.5)) * k;
    rough = 0.9;
  } else if (m < 4.5 || (m > 7.5 && m < 8.5)) {
    // stucco (and Tudor half-timbering above the ground floor)
    base *= 0.93 + 0.1 * obFbm(uv * 2.5);
    rough = 0.95;
    if (m > 7.5 && uv.y > fh) {
      float bay = len / max(1.0, floor(len / 1.6));
      float lx = mod(uv.x, bay);
      float ly = mod(uv.y - fh, fh);
      float tim = step(lx, 0.18) + step(ly, 0.2) + step(abs(lx - ly * bay / fh), 0.12) * step(fh * 0.55, ly);
      if (tim > 0.0) { base = vec3(0.23, 0.17, 0.13); rough = 0.8; }
    }
  } else if (m < 5.5) {
    // precast concrete panels
    base *= 0.94 + 0.08 * obNoise(uv * 0.8);
    float jx = step(abs(fract(uv.x / 3.0) - 0.5), 0.49);
    float jy = step(abs(fract(uv.y / fh) - 0.5), 0.49);
    base *= mix(1.0, mix(0.8, 1.0, jx * jy), k);
    rough = 0.85;
  } else {
    // glass curtain wall or metal panels
    rough = 0.2; metal = m > 6.5 ? 0.6 : 0.1;
  }

  // foundation
  if (uv.y < 0.45 && style != 6.0) { base = mix(vec3(0.48, 0.46, 0.43), vec3(0.6, 0.57, 0.52), obNoise(uv * 3.0)); rough = 0.95; }

  // cornice band at the top of flat-roofed walls
  if (cornice && uv.y > eave - 0.75 && uv.y < eave + 0.05) {
    float cz = (eave - uv.y) / 0.75;
    vec3 cc = m < 2.5 && m > 1.5 ? vec3(0.78, 0.74, 0.66) : base * 1.08;
    base = cc * (cz < 0.3 ? 0.78 : cz < 0.55 ? 1.0 : 0.9);
  }

  // ---------------- windows, doors and shopfronts
  bool curtain = style == 6.0;
  bool worship = style == 7.0;
  if (len > 1.8 && uv.y > 0.0 && (uv.y < eave + 0.01 || worship)) {
    float bay = worship ? 4.2 : style == 0.0 ? 2.8 : style == 1.0 ? 2.4 : style == 2.0 ? 2.6 : style == 3.0 ? 1.8 : style == 4.0 ? 3.4 : style == 5.0 ? 6.0 : 1.6;
    float wf = worship ? 0.36 : style == 0.0 ? 0.36 : style == 1.0 ? 0.48 : style == 2.0 ? 0.55 : style == 3.0 ? 0.78 : style == 4.0 ? 0.42 : style == 5.0 ? 0.25 : 0.94;
    float whf = worship ? 0.62 : style == 0.0 ? 0.48 : style == 1.0 ? 0.5 : style == 2.0 ? 0.58 : style == 3.0 ? 0.55 : style == 4.0 ? 0.6 : style == 5.0 ? 0.3 : 0.9;
    float nb = max(1.0, floor(len / bay + 0.35));
    float bw = len / nb;
    float bi = floor(uv.x / bw);
    float lx = uv.x - bi * bw;
    float kind=mod(floor(seed*37.)+bi,6.);
    float fi = floor(uv.y / fh);
    float ly = uv.y - fi * fh;
    float nFloors = floor((eave + 0.3) / fh);
    float ww = min(bw * wf, style == 0.0 ? 1.15 : 3.0);
    float wh = fh * whf;
    float x0 = (bw - ww) * 0.5;
    float y0 = worship ? fh * .22 : curtain ? fh * 0.05 : style == 2.0 ? fh * 0.28 : fh * 0.3;
    bool isWin = false, isDoor = false, isShop = false;
    vec2 wp = vec2(0.0), wsz = vec2(1.0);
    if (worship) {
      // Signed distance to the arched opening, or the round light in a gable.
      float radius = ww * .5;
      vec2 q = vec2(lx - bw * .5, uv.y - y0);
      float edge = max(-q.y, length(vec2(q.x, max(0., q.y - wh + radius))) - radius);
      if (uv.y > eave && vInfo2.y > .5 && !party) {
        q = uv - vec2(len * .5, eave + 2.2);
        edge = length(q) - .9;
      }
      if (edge < 0.) {
        vec2 pane = q / .45;
        vec2 lead = abs(fract(pane + .5) - .5);
        float light = smoothstep(.022, .045 + pix, min(lead.x, lead.y));
        float tint = obH21(floor(pane) + seed * 41.);
        vec3 glass = mix(vec3(.024,.051,.083), vec3(.065,.12,.16), tint);
        if (tint > .83) glass = vec3(.16,.094,.034);
        base = mix(vec3(.014), glass, light);
        emis = uNight * light * (.14 + .32 * tint) * vec3(1.,.66,.3);
        rough = .24;
      } else if (edge < .16) base = vec3(.687,.624,.491);
    } else if (fi < 0.5 && shop) {
      // shopfront glazing with a sign band
      float top = min(fh - 0.7, 3.3);
      if (ly > 0.45 && ly < top && lx > 0.18 && lx < bw - 0.18) { isShop = true; wp = vec2(lx - 0.18, ly - 0.45); wsz = vec2(bw - 0.36, top - 0.45); }
      else if (ly >= top && ly < top + 0.55) {
        base = texture2D(uShop,vec2(lx/bw,1.-(kind+(1.-(ly-top)/.55)*.193)/6.)).rgb;
        emis += base*.24;
        rough = 0.5;
      }
    } else if (fi < 0.5 && front && bi == floor(nb * 0.5) && style != 5.0 && !curtain) {
      float dw = style == 0.0 ? 1.0 : 1.6;
      if (abs(lx - bw * 0.5) < dw * 0.5 && ly < 2.35 && ly > 0.25) isDoor = true;
      else if (abs(lx - bw * 0.5) < dw * 0.5 + 0.12 && ly < 2.47 && ly > 0.25) { base = vec3(0.93, 0.92, 0.88); rough = 0.6; }
    } else if (fi < nFloors - 0.5 || curtain) {
      if (lx > x0 && lx < x0 + ww && ly > y0 && ly < y0 + wh) { isWin = true; wp = vec2(lx - x0, ly - y0); wsz = vec2(ww, wh); }
      else if (!curtain && style != 3.0) {
        // trim, sill and lintel
        float t = style == 0.0 ? 0.1 : 0.07;
        bool frame = lx > x0 - t && lx < x0 + ww + t && ly > y0 - t && ly < y0 + wh + t;
        bool sill = lx > x0 - 0.12 && lx < x0 + ww + 0.12 && ly > y0 - 0.12 && ly < y0;
        bool lintel = m > 1.5 && m < 3.5 && lx > x0 - 0.1 && lx < x0 + ww + 0.1 && ly > y0 + wh && ly < y0 + wh + 0.2;
        if ((frame && (m < 1.5 || m > 3.5)) || sill || lintel) {
          vec3 tc = m < 1.5 ? vec3(0.94, 0.93, 0.9) : vec3(0.78, 0.75, 0.68);
          base = mix(base, tc, k * 0.9 + 0.1);
          rough = 0.6;
        }
      }
    }
    if (isDoor) {
      base = mix(vec3(0.25, 0.14, 0.1), vec3(0.12, 0.2, 0.25), obH21(vec2(seed, 9.0)));
      rough = 0.5;
    }
    if (isWin || isShop) {
      // glass: dark reflective, with an interior behind it
      vec3 V = normalize(vWPos - cameraPosition);
      vec3 N = normalize(vWN);
      vec3 T = normalize(cross(vec3(0.0, 1.0, 0.0), N));
      vec3 vt = vec3(dot(V, T), V.y, dot(V, -N));
      float cellSeed = obH21(vec2(bi + seed * 31.0, fi));
      vec3 inside = uInterior > 0.5 ? room(wp, wsz, vt, cellSeed, isShop) : vec3(0.55, 0.5, 0.45);
      // blinds or curtains in some windows
      if (!isShop && obH21(vec2(cellSeed, 5.0)) < 0.25) inside = mix(inside, vec3(0.86, 0.82, 0.72), step(wsz.y * (0.45 + 0.4 * obH21(vec2(cellSeed, 6.0))), wsz.y - wp.y));
      float lit = step(obH21(vec2(cellSeed, 11.0)), (isShop ? 0.75 : 0.42) * uNight);
      // muntins (house sash windows) and mullions
      float bar = 0.0;
      if (style == 0.0 && !isShop) bar = step(abs(wp.y - wsz.y * 0.5), 0.035) + step(abs(wp.x - wsz.x * 0.5), 0.025);
      vec2 edge = min(wp,wsz-wp);
      float reveal = min(edge.x,edge.y);
      bar = max(bar, step(reveal,.05));
      if (isShop) bar = max(bar,max(step(abs(wp.x-.5*wsz.x),.027),step(abs(edge.y-.40),.032)*step(.5*wsz.y,wp.y)));
      else bar = max(bar,step(abs(wp.y-.51*wsz.y),.032));
      if (curtain) bar = step(fract(wp.x / 1.5), 0.04) + step(fract(uv.y / fh), 0.05);
      float day = 1.0 - uNight;
      // daytime glass: the room behind it (darker than outside), plus a Fresnel reflection of the sky and the
      // street, so windows read as glass rather than flat grey even where the PMREM reflection is weak
      float cosv = clamp(abs(dot(V, N)), 0.0, 1.0);
      float fres = 0.18 + 0.7 * pow(1.0 - cosv, 2.5);
      vec3 R = reflect(V, N);
      vec3 refl = mix(uSkyCol * vec3(0.32, 0.34, 0.36), uSkyCol * vec3(0.85, 0.95, 1.1), smoothstep(-0.15, 0.35, R.y));
      refl *= 0.85 + 0.3 * obNoise(vec2(uv.x * 0.7, fi * 3.1)); // broken reflections of the street
      // Reflected street silhouettes and sky move with the viewing ray.
      float az = atan(R.z,R.x);
      vec2 street = vec2(az*13.+vWPos.x*.09+vWPos.z*.09, R.y*14.);
      float roof = 1.0+obH21(vec2(floor(street.x*.35),seed))*3.;
      float sky = smoothstep(roof-.08,roof+.08,street.y);
      float pane = step(.29,fract(street.x*1.6))*step(.32,fract(street.y));
      refl *= mix(.17+.22*pane,1.35,sky);
      vec3 room0 = inside * (isShop ? vec3(.067,.035,.017) : vec3(.068,.062,.056));
      base = mix(room0, refl*vec3(.38,.53,.63), min(.9,fres*1.7) * day);
      base *= .42+.58*smoothstep(.05,.145,reveal);
      rough = .19;
      metal = .33;
      if(isShop) {
        // Glazing, display and back room sit at different optical depths.
        vec2 display=(wp+vt.xy/max(.27,vt.z)*.37)/wsz;
        float mask=smoothstep(0.,.08,min(min(display.x,1.-display.x),min(display.y,1.-display.y)));
        display=clamp(display,.008,.992);
        vec3 goods=texture2D(uShop,vec2(display.x,1.-(kind+.198+.8*(1.-display.y))/6.)).rgb;
        float transmit=(1.-fres)*(.94-.54*smoothstep(.66,1.,display.y));
        base=base*.72+goods*(.16*mask*transmit);
        emis+=mix(inside*vec3(.16,.106,.058),goods*(.34+.38*uNight),mask)*transmit
             +refl*vec3(.46,.62,.71)*fres*day;
        if(kind==1. || kind>=4.){
          float lamp=length((display-vec2(.68,.78))*wsz);
          emis+=vec3(1.,.56,.21)*(.75*exp(-lamp*4.)+1.8*(1.-smoothstep(.065,.09,lamp)));
        }
      } else {
        float blind=step(.98-.48*cellSeed,wp.y/wsz.y);
        float slat=.65+.35*smoothstep(.1,.45,fract(wp.y*13.));
        base=mix(base,vec3(.43,.38,.29)*slat,blind*.44);
        emis+=day*(mix(vec3(.026,.052,.072),vec3(.14,.31,.49),smoothstep(-.08,.42,R.y))
          *(.38+.62*sky)+refl*.14)*(1.-blind*.42);
        bar=max(bar,step(abs(wp.x-.5*wsz.x),.024));
      }
      emis += inside * lit * (isShop ? 1.6 : 1.1) * vec3(1.0, 0.82, 0.55);
      if (bar > 0.0) { base = style == 0.0 && !isShop ? vec3(0.92, 0.91, 0.88) : (isShop?vec3(.023,.032,.037):vec3(.14,.135,.116)); rough = 0.5; emis *= 0.0; }
      base *= 0.75 + 0.25 * day;
    }
  }
  // gable ends above the eave: plain wall, maybe a small attic window
  if (!party && uv.y > eave + 0.8 && style == 0.0) {
    float cxw = len * 0.5;
    if (abs(uv.x - cxw) < 0.35 && abs(uv.y - eave - 1.4) < 0.4) { base = vec3(0.06, 0.07, 0.09); rough = 0.08; emis += vec3(1.0, 0.8, 0.55) * 0.5 * step(obH21(vec2(seed, 13.0)), 0.3 * uNight); }
  }

  // weather on walls
  base *= (.42+.58*smoothstep(.18,.96,uv.y))*(1.0 - 0.18 * wet);
  o.col = base; o.rough = rough; o.metal = metal; o.emis = emis;
  return o;
}
`;
