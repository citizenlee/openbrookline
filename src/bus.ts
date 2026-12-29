import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { progress, type Route } from './timetable';
import { ENV } from './env';
import { carContact, contactPlane } from './contact';
import { mergeGeos } from './ride';
import { BUS_HALF_LENGTH, type BusBox } from './vehicleLanes';
import { loadBusModel } from './busModel';
import { swapModel } from './vehicleModel';
import { BUS_DOORS, doorLeafMatrix, doorTiming, type DoorAnchor } from './transitDoors';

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
  // Door recesses are cut into the GLB body; the leaves render as instances.
  return mergeParts(parts);
}

function doorLeafGeo(kind: 'front' | 'rear') {
  const g = new THREE.BoxGeometry(.018, BUS_DOORS.height, BUS_DOORS.width * .5);
  const pos = g.getAttribute('position');
  const col = new Float32Array(pos.count * 3), glow = new Float32Array(pos.count);
  const door = new THREE.Color(DOOR), seam = new THREE.Color(SEAM), glass = new THREE.Color(GLASS);
  const glassY = kind === 'front' ? .30 : .34;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), z = pos.getZ(i);
    const isGlass = Math.abs(z) < BUS_DOORS.width * .17 && Math.abs(y - glassY) < (kind === 'front' ? .40 : .44);
    const color = isGlass ? glass : Math.abs(y) > BUS_DOORS.height * .44 ? seam : door;
    col[i * 3] = color.r; col[i * 3 + 1] = color.g; col[i * 3 + 2] = color.b;
    glow[i] = isGlass ? .55 : 0;
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(glow, 1));
  return g;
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

export function buses(ground: Ground) {
  const boxes: BusBox[] = [];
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
  let loaded = false;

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

  const frontDoors = new THREE.InstancedMesh(doorLeafGeo('front'), bodyMat, CAP * 2);
  frontDoors.count = 0; frontDoors.frustumCulled = false; frontDoors.castShadow = frontDoors.receiveShadow = false;
  frontDoors.name = 'bus-front-door-leaves';
  const rearDoors = new THREE.InstancedMesh(doorLeafGeo('rear'), bodyMat, CAP * 2);
  rearDoors.count = 0; rearDoors.frustumCulled = false; rearDoors.castShadow = rearDoors.receiveShadow = false;
  rearDoors.name = 'bus-rear-door-leaves';

  group.add(mesh, signs, lamps, tails, contact, frontDoors, rearDoors);

  void loadBusModel().then((model) => {
    if (!model) return;
    swapModel(
      { body: model.body, frontDoorLeaf: model.frontDoorLeaf, rearDoorLeaf: model.rearDoorLeaf },
      { body: mesh, frontDoorLeaf: frontDoors, rearDoorLeaf: rearDoors },
      model.materials,
      bodyMat,
    );
    loaded = true;
  });

  const pose = new THREE.Matrix4();
  const doorMatrix = new THREE.Matrix4();
  let n = 0, nFront = 0, nRear = 0;
  const doorSnapshots: Array<{
    line: string; direction: number; run: number; stop: number; open: number; active: boolean;
    side: number; anchors: DoorAnchor[];
  }> = [];

  function begin() { n = 0; nFront = 0; nRear = 0; boxes.length = 0; doorSnapshots.length = 0; }

  function placePose(m: THREE.Matrix4, row: number) {
    if (n >= CAP) return;
    mesh.setMatrixAt(n, m);
    signs.setMatrixAt(n, m); signRow.setX(n, row);
    lamps.setMatrixAt(n, m);
    tails.setMatrixAt(n, m);
    n++;
  }

  function placeAt(r: Route, d: number, row: number, hidden: boolean, speed = 0, runIndex = -1, stopIndex = -1, open = 0, active = false) {
    if (n >= CAP) return;
    if (!r.busPath) throw Error('Bus route has no matched road path');
    const {x:px, y:py, hx, hy} = r.busPath.at(d);
    const heading = Math.atan2(hx, hy);
    boxes.push({ x: px, y: py, hx, hy, half: BUS_HALF_LENGTH, speed });
    if (hidden) return;
    pose.makeRotationY(Math.PI - heading).setPosition(px, ground(px, py) + .3, -py);
    placePose(pose, row);
    const anchors: DoorAnchor[] = [];
    for (const [zc, target] of [[BUS_DOORS.centers[0], frontDoors], [BUS_DOORS.centers[1], rearDoors]] as const) {
      for (const half of [-1, 1]) {
        doorLeafMatrix(pose, doorMatrix, BUS_DOORS, zc, -1, half, open, true);
        target.setMatrixAt(target === frontDoors ? nFront++ : nRear++, doorMatrix);
      }
      const anchor = new THREE.Vector3(-1.31, BUS_DOORS.sill + .45, zc).applyMatrix4(pose);
      const normal = new THREE.Vector3(-1, 0, 0).transformDirection(pose);
      anchors.push({ x: anchor.x, y: anchor.y, z: anchor.z, nx: normal.x, ny: normal.y, nz: normal.z, side: -1, zLocal: zc });
    }
    doorSnapshots.push({ line: r.line, direction: row, run: runIndex, stop: stopIndex, open, active, side: -1, anchors });
  }

  function place(r: Route, run: number[], now: number, hidden: boolean, runIndex = -1) {
    const p = progress(r, run, now);
    const d = p.d;
    const north = r.path[r.path.length - 1][1] > r.path[0][1];
    const speed = progress(r, run, now + .5).d - progress(r, run, now - .5).d;
    const timing = doorTiming(p.dwell, 6);
    placeAt(r, d, north ? 0 : 1, hidden, speed, runIndex, p.i, timing.open, timing.active);
  }

  function end() {
    mesh.count = signs.count = lamps.count = tails.count = contact.count = n;
    frontDoors.count = nFront;
    rearDoors.count = nRear;
    mesh.instanceMatrix.needsUpdate = true;
    signs.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
    tails.instanceMatrix.needsUpdate = true;
    frontDoors.instanceMatrix.needsUpdate = true;
    rearDoors.instanceMatrix.needsUpdate = true;
    signRow.needsUpdate = true;
    const on = ENV.uNight.value > .35 || ENV.uWet.value > .3 || ENV.uSnow.value > .3;
    lampMat.color.setScalar(on ? 3 : .95);
    tailMat.color.setRGB(on ? 2.2 : .56, .018, .008);
    signMat.color.setScalar(1 + .5 * ENV.uNight.value);
  }

  return { group, boxes, begin, place, placeAt, end, doorSnapshots, pose, ready: () => loaded };
}
