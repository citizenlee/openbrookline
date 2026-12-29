import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { progress, pointAt, trainOverlap, type Route } from './timetable';
import { ENV } from './env';
import { carContact, contactPlane } from './contact';
import { transitGlazing, transitSign, transitLamp } from './busModel';
import { loadTrolleyModel } from './trolleyModel';
import { swapModel } from './vehicleModel';
import { TROLLEY_DOORS, doorLeafMatrix, doorTiming, type DoorAnchor } from './transitDoors';

// Illustrative MBTA Green Line C/D trolleys: one articulated two-section car per
// train, placed from the baked timetable. Geometry, livery, 2.30 m width and
// 12 s dwell are illustrative (see BASELINE.md).
type Ground = (x: number, y: number) => number;

export interface TrainBox { x: number; y: number; hx: number; hy: number; half: number; speed: number }

export interface TrolleyDoorSnapshot {
  line: string;
  direction: number;
  run: number;
  stop: number;
  open: number;
  active: boolean;
  side: number;
  anchors: DoorAnchor[];
}

export const trolleyRow = (r: Route) => (r.line === 'Green-D' ? 2 : 0) + (r.path[r.path.length - 1][0] > r.path[0][0] ? 1 : 0);
export const trolleySide = (r: Route, d: number, section: number, world?: { transit?: { platforms?: Array<{ id: string; name?: string; c: number[] }> } }) => {
  const [sx, sy] = pointAt(r, d);
  const [fx, fy] = pointAt(r, d + TRUCK), [rx, ry] = pointAt(r, d - TRUCK);
  const hx = fx - rx, hy = fy - ry;
  let platformDx = 0, platformDy = 0, best = Infinity;
  for (const platform of world?.transit?.platforms ?? []) {
    const points = platform.c;
    for (let i = 0; i + 3 < points.length; i += 2) {
      const ax = points[i], ay = points[i + 1], bx = points[i + 2], by = points[i + 3];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const u = Math.max(0, Math.min(1, ((sx - ax) * dx + (sy - ay) * dy) / l2));
      const px = ax + dx * u, py = ay + dy * u;
      const distance = Math.hypot(px - sx, py - sy);
      if (distance < best && distance < 6.5) {
        best = distance;
        platformDx = px - sx;
        platformDy = py - sy;
      }
    }
  }
  // A corner beyond the platform end may belong to the other track.
  // Reject a diagonal match when the nearest edge is more than a car
  // half-width ahead or behind this cross-section.
  const along = Math.abs(hx * platformDx + hy * platformDy) / (Math.hypot(hx, hy) || 1);
  // Local +X = up × forward, i.e. travel-left in east/north coordinates.
  // With no lateral platform evidence use travel-right (-X).
  const side = along <= 1.15 && hx * platformDy - hy * platformDx > 1e-5 ? 1 : -1;
  return section < 0 ? -side : side;
};

const CAP_TRAINS = 24;
const CAP_SECTIONS = CAP_TRAINS * 2;
const CENTRE_OFFSET = 12.8; // train centre sits this far behind the stop reference
const TRUCK = 7.4; // articulation joint to each outer truck
const HALF = 11.3;

const SILVER = 0xc3c8ca, GREEN = 0x00843d, GLASS = 0x14232c, ROOF = 0x8f979a, EQUIP = 0x747c80;
const DARK = 0x1b1d1e, DOOR = 0x2a3a42, SEAM = 0xd5d9da, SKIRT = 0x2b2f31, WIND = 0x0f1b22;
const BELLOWS_A = 0x26292b, BELLOWS_B = 0x34383a, PANTO = 0x33383a;

interface Part { g: THREE.BufferGeometry; color: number; glow?: number }

function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number, glow = 0): Part {
  return { g: new THREE.BoxGeometry(w, h, d).translate(x, y, z), color, glow };
}

function wheel(x: number, z: number): Part {
  return { g: new THREE.CylinderGeometry(.33, .33, .2, 12).rotateZ(Math.PI / 2).translate(x, .33, z), color: DARK };
}

function bar(a: THREE.Vector3, b: THREE.Vector3, thick: number, color: number): Part {
  const d = b.clone().sub(a), len = d.length();
  const g = new THREE.BoxGeometry(thick, len, thick);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return { g, color };
}

function noseGeo() {
  // 5-point side profile extruded in x, narrowing to 1.90 m at the nose tip.
  const shape = new THREE.Shape();
  shape.moveTo(10.70, .35); shape.lineTo(11.10, .35); shape.lineTo(11.10, 1.45);
  shape.lineTo(10.95, 2.45); shape.lineTo(10.70, 2.87); shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 2.28, bevelEnabled: false, steps: 1 });
  g.rotateY(-Math.PI / 2);
  g.translate(1.14, 0, 0);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const z = p.getZ(i);
    if (z > 10.70) p.setX(i, p.getX(i) * (1 - (1 - 1.90 / 2.28) * (z - 10.70) / .40));
  }
  p.needsUpdate = true;
  g.computeVertexNormals();
  return g;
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

function sectionGeo() {
  const parts: Part[] = [
    box(2.28, .95, 10.30, 0, .825, 5.55, SILVER), // lower body y .35–1.30
    box(2.30, .30, 10.32, 0, 1.27, 5.56, GREEN), // green stripe y 1.12–1.42
    box(2.24, 1.05, 10.20, 0, 1.945, 5.50, GLASS, 0), // window band y 1.42–2.47
    box(2.28, .40, 10.25, 0, 2.67, 5.525, SILVER), // upper body y 2.47–2.87
    box(2.30, .09, 10.25, 0, 2.545, 5.525, GREEN), // upper green line y 2.50–2.59
    box(2.05, .18, 9.95, 0, 2.96, 5.425, ROOF), // roof y 2.87–3.05
    box(1.45, .26, 3.2, 0, 3.18, 6.2, EQUIP), // roof equipment y 3.05–3.31
    { g: noseGeo(), color: SILVER },
    { g: new THREE.BoxGeometry(1.75, 1.0, .03).rotateX(-Math.atan(.15)).translate(0, 1.953, 11.07), color: WIND, glow: 0 },
    box(1.92, .30, .04, 0, 1.27, 11.11, GREEN), // nose stripe
    box(2.10, .25, 9.7, 0, .245, 5.65, SKIRT), // skirt y .12–.37
    box(.30, .18, .20, 0, .50, 11.20, DARK), // coupler
  ];
  // pillars; doorway recesses and leaves are handled separately
  for (const s of [-1, 1]) {
    for (const z of [.9, 4.2, 5.6, 7.0, 10.3]) parts.push(box(.03, 1.05, .09, s * 1.13, 1.945, z, SILVER));
  }
  for (const z of [6.5, 8.3]) for (const x of [-.72, .72]) parts.push(wheel(x, z));
  return mergeParts(parts);
}

function jointGeo() {
  const parts: Part[] = [];
  for (let i = 0; i < 5; i++) {
    const w = i % 2 === 0 ? 2.12 : 2.00;
    parts.push(box(w, 2.45, .22, 0, 1.675, -.44 + i * .22, i % 2 === 0 ? BELLOWS_A : BELLOWS_B));
  }
  for (const z of [-.85, .85]) for (const x of [-.72, .72]) parts.push(wheel(x, z));
  // pantograph: base, two lower arms, two upper arms, head bar (top at y 5.52)
  parts.push(box(1.1, .10, 1.2, 0, 3.12, 0, PANTO));
  for (const x of [-.45, .45]) {
    const base = new THREE.Vector3(x, 3.17, .45), knee = new THREE.Vector3(x, 4.3, -.9), head = new THREE.Vector3(x, 5.495, 0);
    parts.push(bar(base, knee, .05, PANTO), bar(knee, head, .05, PANTO));
  }
  parts.push(box(1.55, .05, .10, 0, 5.495, 0, PANTO));
  return mergeParts(parts);
}

function doorLeafGeo() {
  const g = new THREE.BoxGeometry(.018, TROLLEY_DOORS.height, TROLLEY_DOORS.width * .5);
  const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
  const col = new Float32Array(pos.count * 3), glow = new Float32Array(pos.count);
  const door = new THREE.Color(DOOR), seam = new THREE.Color(SEAM), glass = new THREE.Color(GLASS);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), z = pos.getZ(i);
    const isGlass = Math.abs(z) < TROLLEY_DOORS.width * .17 && Math.abs(y - .32) < .34;
    const color = isGlass ? glass : Math.abs(y) > TROLLEY_DOORS.height * .44 ? seam : door;
    col[i * 3] = color.r; col[i * 3 + 1] = color.g; col[i * 3 + 2] = color.b;
    glow[i] = 0;
    if (!Number.isFinite(nor.getX(i))) nor.setXYZ(i, 1, 0, 0);
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glow, 1));
  return g;
}

function signTexture() {
  const c = document.createElement('canvas');
  // Each row is 1024×144 (about 7.1:1), close to the side (7.7:1) and front
  // (6.25:1) sign panels, so glyphs are not horizontally squashed.
  const rowH = 144;
  c.width = 1024; c.height = rowH * 4;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0b0d0e'; ctx.fillRect(0, 0, c.width, c.height);
  // Rows 2 and 3 are Green-D. rides.json has no headsigns and the D
  // destination names are not verified against GTFS trip_headsign here.
  const rows = ['C · Cleveland Circle', 'C · Government Center', '', ''];
  ctx.fillStyle = '#ffb52e';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  rows.forEach((s, i) => {
    if (!s) return;
    let size = Math.floor(rowH * 0.82);
    ctx.font = `bold ${size}px sans-serif`;
    const w = ctx.measureText(s).width;
    if (w > 1000) {
      size = Math.floor(size * 1000 / w);
      ctx.font = `bold ${size}px sans-serif`;
    }
    ctx.fillText(s, 512, i * rowH + rowH / 2, 1000);
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function signGeo() {
  const parts = [
    transitSign(2.66, 10.9),
    new THREE.PlaneGeometry(1.70, .22).rotateY(Math.PI / 2).translate(1.069, 2.68, 5.6),
    new THREE.PlaneGeometry(1.70, .22).rotateY(-Math.PI / 2).translate(-1.069, 2.68, 5.6),
  ];
  return mergeGeometries(parts);
}

function lampGeo() {
  return transitLamp(.72, .92, 10.80, .70);
}

export function trolleys(ground: Ground) {
  const group = new THREE.Group();
  group.name = 'trolleys';
  const boxes: TrainBox[] = [];

  const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .34, metalness: .25 });
  bodyMat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = ENV.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aGlow;\nvarying float vGlow;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = aGlow;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying float vGlow;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.,.53,.21)*vGlow*uNight*.85;');
  };

  const sections = new THREE.InstancedMesh(sectionGeo(), bodyMat, CAP_SECTIONS);
  sections.count = 0; sections.frustumCulled = false; sections.castShadow = sections.receiveShadow = true;
  sections.name = 'trolley-sections';

  const joint = new THREE.InstancedMesh(jointGeo(), bodyMat, CAP_TRAINS);
  joint.count = 0; joint.frustumCulled = false; joint.castShadow = joint.receiveShadow = true;
  joint.name = 'trolley-joints';

  const lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const lamps = new THREE.InstancedMesh(lampGeo(), lampMat, CAP_SECTIONS);
  lamps.count = 0; lamps.frustumCulled = false;
  lamps.name = 'trolley-lamps';

  const signMat = new THREE.MeshBasicMaterial({ map: signTexture() });
  signMat.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = ENV.uNight;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRow;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = vec2(uv.x,(uv.y+3.-aRow)/4.);');
  };
  const signs = new THREE.InstancedMesh(signGeo(), signMat, CAP_SECTIONS);
  signs.count = 0; signs.frustumCulled = false;
  signs.name = 'trolley-signs';
  const signRow = new THREE.InstancedBufferAttribute(new Float32Array(CAP_SECTIONS), 1);
  signs.geometry.setAttribute('aRow', signRow);
  let loaded = false;

  const contact = new THREE.InstancedMesh(contactPlane(2.5, 10.8, .02).translate(0, 0, 5.6), carContact(), CAP_SECTIONS);
  contact.instanceMatrix = sections.instanceMatrix;
  contact.count = 0; contact.frustumCulled = false;
  contact.name = 'trolley-contact';

  const doors = new THREE.InstancedMesh(doorLeafGeo(), bodyMat, CAP_SECTIONS * 2 * 2 * 4);
  doors.count = 0; doors.frustumCulled = false; doors.castShadow = doors.receiveShadow = false;
  doors.name = 'trolley-door-leaves';

  group.add(sections, joint, lamps, signs, contact, doors);

  let syncGlass: (() => void) | undefined;
  void loadTrolleyModel().then((model) => {
    if (!model) return;
    swapModel(
      { section: model.section, joint: model.joint, doorLeaf: model.doorLeaf },
      { section: sections, joint, doorLeaf: doors },
      model.materials,
      bodyMat,
    );
    syncGlass = transitGlazing(group, [
      [sections, model.glass],
      [doors, model.doorGlass],
    ]);
    syncGlass();
    loaded = true;
  });

  const UP = new THREE.Vector3(0, 1, 0);
  const zAxis = new THREE.Vector3(), xAxis = new THREE.Vector3(), yAxis = new THREE.Vector3();
  const J = new THREE.Vector3(), F = new THREE.Vector3(), R = new THREE.Vector3();
  const m4 = new THREE.Matrix4();
  const frontCol = new THREE.Color(1, .94, .78), rearCol = new THREE.Color(.75, .012, .008);
  let nSec = 0, nJoint = 0, nDoor = 0;
  const doorSnapshots: TrolleyDoorSnapshot[] = [];
  const sectionMatrices: THREE.Matrix4[] = [];
  const sectionSides: number[] = [];
  const doorLeaves: Array<{ side: number; open: number }> = [];
  const doorAnchors: DoorAnchor[][] = [];
  const doorMatrix = new THREE.Matrix4();

  const lift = (x: number, y: number, out: THREE.Vector3) => out.set(x, ground(x, y) + .36, -y);
  const basis = (origin: THREE.Vector3, dx: number, dy: number, dz: number, out: THREE.Matrix4) => {
    zAxis.set(dx, dy, dz).normalize();
    xAxis.crossVectors(UP, zAxis).normalize();
    yAxis.crossVectors(zAxis, xAxis);
    out.makeBasis(xAxis, yAxis, zAxis).setPosition(origin);
  };

  function begin() {
    nSec = 0; nJoint = 0; nDoor = 0; boxes.length = 0; doorSnapshots.length = 0; sectionMatrices.length = 0; sectionSides.length = 0; doorLeaves.length = 0; doorAnchors.length = 0;
  }

  function emitSection(r: Route, runIndex: number, stopIndex: number, row: number, open: number, side: number, active: boolean, matrix: THREE.Matrix4, front: boolean) {
    sections.setMatrixAt(nSec, matrix);
    sectionMatrices[nSec] = matrix.clone();
    sectionSides[nSec] = side;
    lamps.setMatrixAt(nSec, matrix); lamps.setColorAt(nSec, front ? frontCol : rearCol);
    signs.setMatrixAt(nSec, matrix); signRow.setX(nSec, row);
    nSec++;
    const anchors: DoorAnchor[] = [];
    for (const zc of TROLLEY_DOORS.centers) {
      for (const leafSide of [-1, 1]) {
        const leafOpen = leafSide === side ? open : 0;
        for (const half of [-1, 1]) {
          doorLeafMatrix(matrix, doorMatrix, TROLLEY_DOORS, zc, leafSide, half, leafOpen, false);
          doors.setMatrixAt(nDoor++, doorMatrix);
          doorLeaves.push({ side: leafSide, open: leafOpen });
        }
      }
      const anchor = new THREE.Vector3(side * 1.18, TROLLEY_DOORS.sill + .45, zc).applyMatrix4(matrix);
      const normal = new THREE.Vector3(side, 0, 0).transformDirection(matrix);
      anchors.push({ x: anchor.x, y: anchor.y, z: anchor.z, nx: normal.x, ny: normal.y, nz: normal.z, side, zLocal: zc });
    }
    doorAnchors[nSec - 1] = anchors;
    doorSnapshots.push({
      line: r.line, direction: row, run: runIndex, stop: stopIndex,
      open, active, side, anchors,
    });
  }

  function placeAt(r: Route, centre: number, row: number, hidden: boolean, speed: number, runIndex = -1, stopIndex = -1, open = 0, side = -1, active = false, sign = 1) {
    const c = centre;
    const [jx, jy] = pointAt(r, c), [fx, fy] = pointAt(r, c + sign * TRUCK), [rx, ry] = pointAt(r, c - sign * TRUCK);
    lift(jx, jy, J); lift(fx, fy, F); lift(rx, ry, R);
    const hx = fx - rx, hy = fy - ry, hl = Math.hypot(hx, hy) || 1;
    const box: TrainBox = { x: jx, y: jy, hx: hx / hl, hy: hy / hl, half: HALF, speed };
    // At a terminal the baked path ends at the stop point, so a train's rear is
    // extrapolated onto the opposing track. Suppress the later train rather than
    // draw two cars clipping; the arriving train stays visible.
    if (boxes.some(b => trainOverlap(b, box))) return;
    boxes.push(box);
    if (hidden || nSec + 2 > CAP_SECTIONS || nJoint >= CAP_TRAINS) return;
    // front section: origin J, +z towards F; rear section: origin J, +z towards R
    basis(J, F.x - J.x, F.y - J.y, F.z - J.z, m4);
    const frontMatrix = m4.clone();
    emitSection(r, runIndex, stopIndex, row, open, side, active, frontMatrix, true);
    basis(J, R.x - J.x, R.y - J.y, R.z - J.z, m4);
    const rearMatrix = m4.clone();
    emitSection(r, runIndex, stopIndex, row, open, -side, active, rearMatrix, false);
    // joint unit: origin J, +z along F-R
    basis(J, F.x - R.x, F.y - R.y, F.z - R.z, m4);
    joint.setMatrixAt(nJoint++, m4);
  }

  function place(r: Route, run: number[], now: number, hidden: boolean, runIndex = -1, world?: { transit?: { platforms?: Array<{ id: string; name?: string; c: number[] }> } }) {
    const p = progress(r, run, now);
    const d = p.d;
    const row = trolleyRow(r);
    const speed = progress(r, run, now + .5).d - progress(r, run, now - .5).d;
    const timing = doorTiming(p.dwell, 12);
    const side = trolleySide(r, d - CENTRE_OFFSET, 1, world);
    placeAt(r, d - CENTRE_OFFSET, row, hidden, speed, runIndex, p.i, timing.open, side, timing.active);
  }

  // Live positions already represent the vehicle centre on a directed route.
  function placeLive(r: Route, d: number, row: number, sign: number, hidden: boolean, speed: number,
    runIndex = -1, stopIndex = -1, open = 0, active = false, world?: Parameters<typeof trolleySide>[3]) {
    const side = active ? trolleySide(r, d, sign, world) : -1;
    placeAt(r, d, row, hidden, speed, runIndex, stopIndex, open, side, active, sign);
  }

  function end() {
    sections.count = lamps.count = signs.count = contact.count = nSec;
    joint.count = nJoint;
    doors.count = nDoor;
    sections.instanceMatrix.needsUpdate = true;
    joint.instanceMatrix.needsUpdate = true;
    doors.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
    signs.instanceMatrix.needsUpdate = true;
    if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
    signRow.needsUpdate = true;
    syncGlass?.();
    const on = ENV.uNight.value > .35 || ENV.uWet.value > .3 || ENV.uSnow.value > .3;
    lampMat.color.setScalar(on ? 3 : .95);
    signMat.color.setScalar(1 + .5 * ENV.uNight.value);
  }

  return { group, boxes, begin, place, placeAt, placeLive, end, doorSnapshots, sectionMatrices, sectionSides, doorLeaves, doorAnchors, ready: () => loaded };
}
