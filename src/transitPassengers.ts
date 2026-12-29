import * as THREE from 'three';

export const PASSENGER_CAP = 48;
export const PASSENGER_LOW_CAP = 24;

export type PassengerPart = 'torso' | 'head' | 'upperArm' | 'lowerArm' | 'thigh' | 'shin' | 'shoe';

interface PartBox { part: PassengerPart; cx: number; cy: number; cz: number; w: number; h: number; d: number; color: number }

const PARTS: PartBox[] = [
  { part: 'torso', cx: 0, cy: 1.18, cz: 0, w: .36, h: .48, d: .22, color: 0x51657b },
  { part: 'head', cx: 0, cy: 1.60, cz: .01, w: .21, h: .25, d: .21, color: 0xc89572 },
  { part: 'upperArm', cx: .25, cy: 1.25, cz: 0, w: .11, h: .29, d: .12, color: 0x455568 },
  { part: 'lowerArm', cx: .25, cy: .97, cz: 0, w: .10, h: .27, d: .10, color: 0xc89572 },
  { part: 'thigh', cx: .11, cy: .74, cz: 0, w: .15, h: .39, d: .16, color: 0x303b4a },
  { part: 'shin', cx: .11, cy: .33, cz: 0, w: .12, h: .39, d: .13, color: 0x27313e },
  { part: 'shoe', cx: .11, cy: .055, cz: .06, w: .14, h: .11, d: .27, color: 0x17191c },
];

const PART_ID: Record<PassengerPart, number> = {
  torso: 0, head: 1, upperArm: 2, lowerArm: 3, thigh: 4, shin: 5, shoe: 6,
};

/** One merged, vertex-coloured low-poly human (~420 triangles). */
export function passengerGeometry(): THREE.BufferGeometry {
  const positions: number[] = [], normals: number[] = [], colors: number[] = [], parts: number[] = [];
  const gait: number[] = [];
  const color = new THREE.Color();
  const add = (source: THREE.BufferGeometry, part: PassengerPart, hex: number, mirror = 1) => {
    const g = source.index ? source.toNonIndexed() : source;
    const p = g.getAttribute('position'), n = g.getAttribute('normal');
    const arm = part === 'upperArm' || part === 'lowerArm';
    const leg = part === 'thigh' || part === 'shin' || part === 'shoe';
    color.setHex(hex);
    for (let i = 0; i < p.count; i++) {
      positions.push(p.getX(i) * mirror, p.getY(i), p.getZ(i));
      normals.push(n.getX(i) * mirror, n.getY(i), n.getZ(i));
      colors.push(color.r, color.g, color.b);
      parts.push(PART_ID[part]);
      gait.push(arm ? 1.395 : .94, Math.sign(p.getX(i) * mirror) * (arm ? -.65 : leg ? .46 : 0));
    }
    g.dispose();
  };
  for (const box of PARTS) {
    if (box.part === 'torso') {
      add(new THREE.CylinderGeometry(.16, .20, .48, 8).translate(box.cx, box.cy, box.cz), box.part, box.color, 1);
      continue;
    }
    if (box.part === 'head') {
      add(new THREE.SphereGeometry(.135, 8, 5).translate(box.cx, box.cy, box.cz), box.part, box.color, 1);
      continue;
    }
    for (const side of [-1, 1]) {
      const make = () => new THREE.BoxGeometry(box.w, box.h, box.d).translate(side * box.cx, box.cy, box.cz);
      add(make(), box.part, box.color, 1);
    }
  }
  // Connect the shoulder and neck volumes into the limb assemblies.
  const shoulder = new THREE.CylinderGeometry(.16, .21, .16, 6).rotateX(Math.PI / 2).translate(0, 1.43, 0);
  add(shoulder, 'torso', 0x51657b, 1);
  const neck = new THREE.CylinderGeometry(.065, .075, .12, 6).translate(0, 1.47, 0);
  add(neck, 'head', 0xc89572, 1);
  const hip = new THREE.CylinderGeometry(.15, .16, .18, 8).translate(0, .94, 0);
  add(hip, 'torso', 0x303b4a, 1);
  const hands = [[-1, 'lowerArm'], [1, 'lowerArm']] as const;
  for (const [side, part] of hands) {
    add(new THREE.SphereGeometry(.052, 5, 3).translate(side * .25, .81, .01), part, 0xc89572, 1);
  }
  const nose = new THREE.ConeGeometry(.025, .07, 4).rotateX(Math.PI / 2).translate(0, 1.59, .125);
  add(nose, 'head', 0xb98566, 1);
  add(new THREE.BoxGeometry(.24, .32, .12).translate(0, 1.18, -.16), 'torso', 0x354456, 1);
  const shoe = new THREE.SphereGeometry(.085, 6, 3).scale(1.25, .65, 1.45).translate(.11, .055, .12);
  add(shoe, 'shoe', 0x17191c, 1);
  add(new THREE.SphereGeometry(.085, 6, 3).scale(1.25, .65, 1.45).translate(-.11, .055, .12), 'shoe', 0x17191c, 1);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 1));
  geometry.setAttribute('aGait', new THREE.Float32BufferAttribute(gait, 2));
  geometry.computeBoundingSphere();
  return geometry;
}

export interface PassengerInstance {
  phase: number;
  stride: number;
  tint: number;
}

/** Single instanced rider batch with deterministic shader gait. */
export function createPassengerBatch(scene: THREE.Scene) {
  const geometry = passengerGeometry();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .78, metalness: .02 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aPart;
attribute vec2 aGait;
attribute float aPhase;
attribute float aStride;
attribute float aTint;
varying float vPart;
varying float vTint;`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
float angle = sin(aPhase) * aStride * aGait.y;
mat2 gait = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
objectNormal.yz = gait * objectNormal.yz;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vPart = aPart;
vTint = aTint;
vec2 pivot = vec2(aGait.x, 0.0);
transformed.yz = pivot + gait * (position.yz - pivot);
transformed.y += 0.018 * aStride * abs(sin(aPhase));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vPart;
varying float vTint;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= mix(1.0, vTint, step(1.5, vPart));`);
  };
  material.customProgramCacheKey = () => 'ob-transit-passenger-v2';
  const mesh = new THREE.InstancedMesh(geometry, material, PASSENGER_CAP);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.name = 'transit-passengers';
  const phase = new THREE.InstancedBufferAttribute(new Float32Array(PASSENGER_CAP), 1);
  const stride = new THREE.InstancedBufferAttribute(new Float32Array(PASSENGER_CAP), 1);
  const tint = new THREE.InstancedBufferAttribute(new Float32Array(PASSENGER_CAP), 1);
  geometry.setAttribute('aPhase', phase);
  geometry.setAttribute('aStride', stride);
  geometry.setAttribute('aTint', tint);
  scene.add(mesh);

  const shadowGeometry = new THREE.CircleGeometry(.32, 12).rotateX(-Math.PI / 2);
  const shadowMaterial = new THREE.MeshBasicMaterial({ color: 0x101214, transparent: true, opacity: .24, depthWrite: false });
  const shadows = new THREE.InstancedMesh(shadowGeometry, shadowMaterial, PASSENGER_CAP);
  shadows.count = 0;
  shadows.frustumCulled = false;
  shadows.name = 'transit-passenger-shadows';
  scene.add(shadows);

  return {
    mesh,
    shadows,
    phase,
    stride,
    tint,
    begin() { mesh.count = shadows.count = 0; },
    push(matrix: THREE.Matrix4, instance: PassengerInstance, shadow: THREE.Matrix4, cap = PASSENGER_CAP) {
      if (mesh.count >= Math.min(cap, PASSENGER_CAP)) return;
      const i = mesh.count++;
      mesh.setMatrixAt(i, matrix);
      phase.setX(i, instance.phase);
      stride.setX(i, instance.stride);
      tint.setX(i, instance.tint);
      shadows.setMatrixAt(shadows.count++, shadow);
    },
    end() {
      mesh.instanceMatrix.needsUpdate = true;
      phase.needsUpdate = true;
      stride.needsUpdate = true;
      tint.needsUpdate = true;
      shadows.instanceMatrix.needsUpdate = true;
    },
  };
}

export type PassengerBatch = ReturnType<typeof createPassengerBatch>;
