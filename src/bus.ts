import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { pointAt, progress, type Route } from './timetable';
import { ENV } from './env';
import { carContact, contactPlane } from './contact';
import { mergeGeos } from './ride';
import { DRIVABLE } from './roadnet';
import type { Road } from './data';

// Illustrative MBTA Route 66 buses: silver/white body with the MBTA yellow
// stripe, dark windows, amber destination signs and lamps that glow at dusk,
// night, rain and snow. Geometry, livery and signs are illustrative (see
// BASELINE.md). Buses follow the baked timetable on the right side of the road.
type Ground = (x: number, y: number) => number;

const CAP = 48;
const SILVER = 0xd9dcdc, YELLOW = 0xffc72c, GLASS = 0x132835, ROOF = 0xb3b7b5, EQUIP = 0x8f979a;
const DARK = 0x1b1d1e, DOOR = 0x2a3a42, SEAM = 0xd5d9da, SKIRT = 0x2b2f31, WIND = 0x0f1b22, SIGN_BG = 0x0b0d0e;

interface Part { g: THREE.BufferGeometry; color: number; glow?: number }

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number, glow = 0): Part {
  return { g: new THREE.BoxGeometry(w, h, d).translate(x, y, z), color, glow };
}

function mergeParts(parts: Part[]) {
  const pos: number[] = [], nor: number[] = [], col: number[] = [], glow: number[] = [];
  const c = new THREE.Color();
  for (const part of parts) {
    const ng = part.g.index ? part.g.toNonIndexed() : part.g;
    const P = ng.getAttribute('position'), N = ng.getAttribute('normal');
    c.setHex(part.color);
    for (let i = 0; i < P.count; i++) {
      pos.push(P.getX(i), P.getY(i), P.getZ(i));
      nor.push(N.getX(i), N.getY(i), N.getZ(i));
      col.push(c.r, c.g, c.b);
      glow.push(part.glow ?? 0);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glow, 1));
  return g;
}

function busGeo() {
  const parts: Part[] = [
    box(2.46, 1.03, 11.7, 0, .86, 0, SILVER), // lower body
    box(2.50, .26, 11.79, 0, 1.24, 0, YELLOW), // MBTA yellow stripe
    box(2.42, 1.26, 11.12, 0, 1.99, 0, GLASS, 1), // window band
    box(2.48, .32, 11.28, 0, 2.72, 0, SILVER), // upper body
    box(1.88, .29, 6, 0, 3.01, -.7, ROOF), // roof
    box(1.5, .18, 2.2, 0, 3.24, -1.5, EQUIP), // roof equipment
    box(2.2, 1.25, .06, 0, 1.98, 5.86, WIND, .35), // windscreen
    box(2.0, 1.0, .06, 0, 2.05, -5.86, WIND, .35), // rear window
    box(2.46, .28, .22, 0, .48, 5.89, DARK), // front bumper
    box(2.46, .28, .22, 0, .48, -5.89, DARK), // rear bumper
    box(2.1, .16, 9.8, 0, .40, 0, SKIRT), // skirt
    box(1.55, .30, .05, 0, 2.72, 5.88, SIGN_BG), // front sign housing
    box(1.55, .30, .05, 0, 2.72, -5.88, SIGN_BG), // rear sign housing
  ];
  for (const s of [-1, 1]) {
    for (let j = -5; j <= 5; j++) parts.push(box(.048, 1.27, .081, s * 1.219, 1.98, j * 1.05, SILVER));
    for (const z of [-3.66, 3.32]) {
      parts.push({ g: new THREE.CylinderGeometry(.51, .51, .265, 20).rotateZ(Math.PI / 2).translate(s * 1.15, .51, z), color: DARK });
      parts.push({ g: new THREE.CylinderGeometry(.29, .29, .04, 16).rotateZ(Math.PI / 2).translate(s * 1.29, .51, z), color: SEAM });
    }
    parts.push(box(.47, .235, .055, s * .9, .84, 5.86, DARK)); // headlight housing
    parts.push(box(.38, .17, .048, s * .9, .84, -5.86, DARK)); // taillight housing
  }
  // Doors on the right side (local -x when +z is forward).
  for (const z of [-.52, 4.72]) {
    parts.push(box(.052, 2.27, 1.04, -1.26, 1.43, z, DOOR, .6));
    parts.push(box(.024, 2.27, .05, -1.29, 1.43, z, SEAM));
  }
  return mergeParts(parts);
}

function signTexture() {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0b0d0e'; ctx.fillRect(0, 0, 1024, 256);
  const rows = ['66 · Harvard Sq', '66 · Nubian'];
  ctx.fillStyle = '#ffb52e';
  ctx.font = 'bold 56px sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  rows.forEach((s, i) => ctx.fillText(s, 512, i * 128 + 64, 980));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function signGeo() {
  return mergeGeometries([
    new THREE.PlaneGeometry(1.45, .26).translate(0, 2.72, 5.91),
    new THREE.PlaneGeometry(1.50, .22).rotateY(Math.PI / 2).translate(1.255, 2.72, 3.6),
    new THREE.PlaneGeometry(1.50, .22).rotateY(-Math.PI / 2).translate(-1.255, 2.72, 3.6),
  ]);
}

function lampGeo() {
  const parts: THREE.BufferGeometry[] = [];
  for (const x of [-.9, .9]) parts.push(new THREE.CircleGeometry(.15, 12).translate(x, .84, 5.915));
  return mergeGeos(parts);
}

function tailGeo() {
  const parts: THREE.BufferGeometry[] = [];
  for (const x of [-.9, .9]) parts.push(new THREE.BoxGeometry(.34, .15, .03).translate(x, .84, -5.915));
  return mergeGeos(parts);
}

// Bus placement relative to the OSM road centreline: a lane-width to the right
// of the centreline in the direction of travel, snapped to the nearest
// drivable road segment that runs roughly parallel to the bus heading.
const LANE_OFFSET = 3.2;
const SNAP_RADIUS = 12;
const PARALLEL_COS = 0.85;
const CELL = 30;
const cellKey = (gx: number, gy: number) => gx * 100003 + gy;

interface CentreSeg { ax: number; ay: number; bx: number; by: number; len: number; hx: number; hy: number; halfW: number }

function centrelineGrid(roads: Road[]) {
  const segs: CentreSeg[] = [];
  const grid = new Map<number, number[]>();
  for (const r of roads) {
    if (r.kind !== 'road' || !DRIVABLE.has(r.hw)) continue;
    if (r.tunnel && r.hw === 'motorway') continue;
    for (let i = 0; i + 3 < r.c.length; i += 2) {
      const ax = r.c[i], ay = r.c[i + 1], bx = r.c[i + 2], by = r.c[i + 3];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.05) continue;
      const si = segs.length;
      segs.push({ ax, ay, bx, by, len, hx: (bx - ax) / len, hy: (by - ay) / len, halfW: r.w / 2 });
      const minx = Math.min(ax, bx) - SNAP_RADIUS, maxx = Math.max(ax, bx) + SNAP_RADIUS;
      const miny = Math.min(ay, by) - SNAP_RADIUS, maxy = Math.max(ay, by) + SNAP_RADIUS;
      for (let gx = Math.floor(minx / CELL); gx <= Math.floor(maxx / CELL); gx++)
        for (let gy = Math.floor(miny / CELL); gy <= Math.floor(maxy / CELL); gy++) {
          const k = cellKey(gx, gy);
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k)!.push(si);
        }
    }
  }
  return { segs, grid };
}

export function buses(ground: Ground, roads: Road[] = []) {
  const { segs, grid } = centrelineGrid(roads);
  const group = new THREE.Group();
  group.name = 'buses';

  const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .32, metalness: .31 });
  bodyMat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = ENV.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.,.80,.52)*vGlow*uNight*.85;');
  };

  const mesh = new THREE.InstancedMesh(busGeo(), bodyMat, CAP);
  mesh.count = 0; mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = true;
  mesh.name = 'illustrative-buses';

  const signMat = new THREE.MeshBasicMaterial({ map: signTexture() });
  signMat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = ENV.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRow;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = vec2(uv.x,(uv.y+1.-aRow)/2.);');
  };
  const signs = new THREE.InstancedMesh(signGeo(), signMat, CAP);
  signs.count = 0; signs.frustumCulled = false;
  signs.name = 'bus-signs';
  const signRow = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1);
  signs.geometry.setAttribute('aRow', signRow);

  const lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const lamps = new THREE.InstancedMesh(lampGeo(), lampMat, CAP);
  lamps.count = 0; lamps.frustumCulled = false;
  lamps.name = 'bus-lamps';

  const tailMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const tails = new THREE.InstancedMesh(tailGeo(), tailMat, CAP);
  tails.count = 0; tails.frustumCulled = false;
  tails.name = 'bus-tails';

  const contact = new THREE.InstancedMesh(contactPlane(2.8, 11.8, .02), carContact(), CAP);
  contact.instanceMatrix = mesh.instanceMatrix;
  contact.count = 0; contact.frustumCulled = false;
  contact.name = 'bus-contact';

  group.add(mesh, signs, lamps, tails, contact);

  const pose = new THREE.Matrix4();
  let n = 0;

  function begin() { n = 0; }

  function placePose(m: THREE.Matrix4, row: number) {
    if (n >= CAP) return;
    mesh.setMatrixAt(n, m);
    signs.setMatrixAt(n, m); signRow.setX(n, row);
    lamps.setMatrixAt(n, m);
    tails.setMatrixAt(n, m);
    n++;
  }

  function placeAt(r: Route, d: number, row: number, hidden: boolean) {
    if (hidden || n >= CAP) return;
    const [x, y] = pointAt(r, d);
    const [ax, ay] = pointAt(r, d - 5), [bx, by] = pointAt(r, d + 5);
    const heading = Math.atan2(bx - ax, by - ay);
    // Right of travel is (cos heading, -sin heading) in data coordinates.
    const tx = Math.sin(heading), ty = Math.cos(heading);
    let px = x + 1.6 * Math.cos(heading), py = y - 1.6 * Math.sin(heading);
    // Snap to the nearest drivable centreline segment roughly parallel to the
    // bus heading, then sit a lane-width to the right of that centreline.
    let best: CentreSeg | null = null, bestT = 0, bestD = SNAP_RADIUS, bestDot = 0;
    const seen = new Set<number>();
    const g0x = Math.floor((x - SNAP_RADIUS) / CELL), g1x = Math.floor((x + SNAP_RADIUS) / CELL);
    const g0y = Math.floor((y - SNAP_RADIUS) / CELL), g1y = Math.floor((y + SNAP_RADIUS) / CELL);
    for (let gx = g0x; gx <= g1x; gx++)
      for (let gy = g0y; gy <= g1y; gy++)
        for (const si of grid.get(cellKey(gx, gy)) || []) {
          if (seen.has(si)) continue;
          seen.add(si);
          const s = segs[si];
          const dot = tx * s.hx + ty * s.hy;
          if (Math.abs(dot) < PARALLEL_COS) continue;
          const t = Math.max(0, Math.min(1, ((x - s.ax) * s.hx + (y - s.ay) * s.hy) / s.len));
          const qx = s.ax + s.hx * s.len * t, qy = s.ay + s.hy * s.len * t;
          const dist = Math.hypot(x - qx, y - qy);
          if (dist > SNAP_RADIUS) continue;
          if (!best || dist < bestD || (dist === bestD && s.halfW > best.halfW)) {
            best = s; bestT = t; bestD = dist; bestDot = dot;
          }
        }
    if (best) {
      const qx = best.ax + best.hx * best.len * bestT, qy = best.ay + best.hy * best.len * bestT;
      // Left normal of the segment is (-hy, hx); right of travel is the
      // opposite side when the segment runs with the bus heading.
      const side = bestDot > 0 ? -1 : 1;
      px = qx + side * LANE_OFFSET * -best.hy;
      py = qy + side * LANE_OFFSET * best.hx;
    }
    pose.makeRotationY(Math.PI - heading).setPosition(px, ground(px, py) + .3, -py);
    placePose(pose, row);
  }

  function place(r: Route, run: number[], now: number, hidden: boolean) {
    const d = progress(r, run, now).d;
    const north = r.path[r.path.length - 1][1] > r.path[0][1];
    placeAt(r, d, north ? 0 : 1, hidden);
  }

  function end() {
    mesh.count = signs.count = lamps.count = tails.count = contact.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    signs.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
    tails.instanceMatrix.needsUpdate = true;
    signRow.needsUpdate = true;
    const on = ENV.uNight.value > .35 || ENV.uWet.value > .3 || ENV.uSnow.value > .3;
    lampMat.color.setScalar(on ? 3 : .95);
    tailMat.color.setRGB(on ? 2.2 : .56, .018, .008);
    signMat.color.setScalar(1 + .5 * ENV.uNight.value);
  }

  return { group, begin, place, placeAt, end };
}
