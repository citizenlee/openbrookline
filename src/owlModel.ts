import * as T from 'three';
import { ENV } from './env';
const rad = Math.PI / 180,
  clamp = (x: number) => Math.max(0, Math.min(1, x));
function seeded() {
  let n = 3163;
  return () => ((n = Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296;
}
function atlas() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const c = canvas.getContext('2d')!,
    rand = seeded();
  const paints = [
    '#e9dfcd',
    '#e9dfcd',
    '#6b5442',
    '#b9a487',
    '#cfc2b0',
    '#17100c',
    '#d9b04a',
    '#2d2826',
    '#fffdfa',
    '#49382e',
    '#f5ebd6',
    '#967557',
  ];
  paints.forEach((base, i) => {
    c.save();
    c.translate((i % 4) * 128, Math.floor(i / 4) * 128);
    c.fillStyle = base;
    c.fillRect(0, 0, 128, 128);
    c.beginPath();
    c.rect(0, 0, 128, 128);
    c.clip();
    if (i < 3) {
      for (let y = 0; y < 140; y += i === 0 ? 17 : 25)
        for (let x = 0; x < 150; x += i === 0 ? 30 : 17) {
          // Fade both patterns into a common buff transition at the waist.
          c.globalAlpha = i === 0 ? clamp(y / 24) : i === 1 ? clamp((128 - y) / 26) : 1;
          c.fillStyle = ['#5b4433', '#6a4d38', '#d9c9ae'][i];
          c.beginPath();
          c.ellipse(
            x + rand() * 8,
            y + rand() * 6,
            i === 0 ? 17 : 2 + rand() * 2,
            i === 1 ? 12 : 2 + rand() * 2,
            rand() * 0.35 - 0.175,
            0,
            Math.PI * 2,
          );
          c.fill();
        }
    }
    c.globalAlpha = 1;
    if (i === 3) {
      c.fillStyle = '#4d3a2d';
      for (let x = 0; x < 128; x += 23) c.fillRect(x, 0, 10, 128);
    }
    if (i === 4)
      for (const r of [20, 34, 45, 55, 61]) {
        c.beginPath();
        c.arc(64, 64, r, 0, Math.PI * 2);
        c.strokeStyle = r === 61 ? '#49382e' : '#8b7763';
        c.lineWidth = r === 61 ? 6 : 1.5;
        c.stroke();
      }
    if (i < 5)
      for (let k = 0; k < 1700; k++) {
        c.fillStyle = rand() < 0.5 ? '#fff2' : '#2102';
        c.fillRect(rand() * 128, rand() * 128, 0.7, rand() * 6);
      }
    c.restore();
  });
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}
type XYZ = [number, number, number];
class Skin {
  pos: number[] = [];
  uv: number[] = [];
  indices: number[] = [];
  weights: number[] = [];
  faces: number[] = [];
  grid(
    bone: T.Bone,
    tile: number | ((u: number, v: number) => number),
    cols: number,
    rows: number,
    shape: (u: number, v: number) => XYZ,
    blend?: (x: number) => [T.Bone, number],
  ) {
    const start = this.pos.length / 3;
    for (let j = 0; j <= rows; j++)
      for (let i = 0; i <= cols; i++) {
        const u = i / cols,
          v = j / rows,
          p = shape(u, v),
          t = typeof tile === 'number' ? tile : tile(u, v);
        const [other, w] = blend?.(p[0]) ?? [bone, 0];
        this.pos.push(...p);
        this.indices.push(bone.userData.index, other.userData.index, 0, 0);
        this.weights.push(1 - w, w, 0, 0);
        this.uv.push(((t % 4) * 128 + 3 + 122 * u) / 512, 1 - (Math.floor(t / 4) * 128 + 3 + 122 * v) / 512);
        if (i && j) {
          const k = start + j * (cols + 1) + i;
          this.faces.push(k - cols - 2, k - 1, k, k - cols - 2, k, k - cols - 1);
        }
      }
  }
  oval(b: T.Bone, t: number, x: number, y: number, z: number, w: number, h: number, d: number, n = 8, m = 5, tilt = 0) {
    this.grid(b, t, n, m, (u, v) => {
      const a = 2 * Math.PI * u,
        l = Math.PI * (v - 0.5),
        r = Math.cos(l),
        Y = h * Math.sin(l),
        Z = d * r * Math.cos(a);
      return [
        x + w * r * Math.sin(a),
        y + Y * Math.cos(tilt) - Z * Math.sin(tilt),
        z + Z * Math.cos(tilt) + Y * Math.sin(tilt),
      ];
    });
  }
  mesh(mat: T.Material, skeleton: T.Skeleton) {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(this.indices, 4));
    g.setAttribute('skinWeight', new T.Float32BufferAttribute(this.weights, 4));
    g.setIndex(this.faces);
    g.computeVertexNormals();
    const mesh = new T.SkinnedMesh(g, mat);
    mesh.bind(skeleton, new T.Matrix4());
    mesh.boundingSphere = new T.Sphere(new T.Vector3(0, 0.22, 0), 0.75);
    return mesh;
  }
}
export function makeOwl() {
  const root = new T.Group(),
    bones: T.Bone[] = [],
    body = new Skin(),
    eyes = new Skin(),
    rand = seeded();
  function joint(parent: T.Object3D, x: number, y: number, z: number) {
    const b = new T.Bone();
    b.userData.index = bones.length;
    bones.push(b);
    parent.add(b);
    b.position.set(x, y, z);
    return b;
  }
  const hips = joint(root, 0, 0.2, 0),
    chest = joint(hips, 0, 0.1, 0.01),
    head = joint(chest, 0, 0.085, 0.005),
    tail = joint(hips, 0, -0.04, -0.07);
  // Separate UV islands keep breast bars from bleeding into belly streaks.
  for (const side of [0, 1])
    for (const half of [0, 1]) {
      body.grid(chest, side ? 2 : 1 - half, 8, 4, (u, v) => {
        const a = (u - 0.5 + side) * Math.PI,
          l = ((v + half) * Math.PI) / 2 - Math.PI / 2,
          r = Math.cos(l) * (1 + 0.17 * Math.sin(l));
        return [0.099 * r * Math.sin(a), 0.235 + 0.15 * Math.sin(l), 0.095 * r * Math.cos(a)];
      });
    }
  body.oval(head, 2, 0, 0.413, 0.015, 0.095, 0.0825, 0.085, 16, 9);
  for (const s of [-1, 1]) {
    const lid = joint(head, 0.028 * s, 0.025, 0.093);
    const wing = joint(chest, 0.08 * s, 0.035, -0.01),
      fore = joint(wing, 0.12 * s, 0, 0),
      hand = joint(fore, 0.15 * s, 0, 0),
      fold = joint(chest, 0.08 * s, 0.02, -0.01);
    const leg = joint(hips, 0.035 * s, -0.1, 0.01),
      foot = joint(leg, 0, -0.09, 0),
      heel = joint(leg, 0, -0.09, 0);
    body.grid(head, 4, 14, 14, (u, v) => {
      const a = u * 2 - 1,
        b = v * 2 - 1,
        r = Math.max(1, Math.hypot(a, b)),
        x = a / r,
        y = b / r;
      return [s * 0.034 + 0.062 * x, 0.411 + 0.062 * y, 0.108 - 0.021 * (x * x + y * y) - 0.009 * s * x];
    });
    eyes.oval(head, 5, 0.028 * s, 0.412, 0.111, 0.0165, 0.0165, 0.0165, 10, 7);
    eyes.oval(head, 8, 0.028 * s - 0.005, 0.418, 0.126, 0.004, 0.004, 0.003, 6, 4);
    body.oval(lid, 4, 0.028 * s, 0.412, 0.116, 0.018, 0.018, 0.014);
    for (const sign of [-1, 1])
      body.oval(head, 10, s * 0.01, 0.41 + sign * 0.019, 0.111, 0.006, 0.026, 0.005, 6, 3, sign * 0.15);
    body.grid(fold, 2, 10, 7, (u, v) => {
      const a = 2 * Math.PI * u,
        l = (v - 0.5) * Math.PI,
        r = Math.cos(l) * (0.92 + 0.33 * Math.sin(l));
      return [
        s * (0.077 + 0.022 * r * Math.cos(a) - 0.028 * (1 - v) ** 3),
        0.222 + 0.125 * Math.sin(l) - 0.022 * r * Math.sin(a),
        -0.032 + 0.065 * Math.sin(l) + 0.048 * r * Math.sin(a),
      ];
    });
    body.oval(leg, 1, 0.035 * s, 0.088, 0.008, 0.03, 0.078, 0.031);
    for (const f of [-1, 0, 1, 2]) {
      const rear = f === 2,
        dx = rear ? 0 : f * 0.018,
        dz = rear ? -0.028 : 0.045;
      body.grid(rear ? heel : foot, 11, 5, 2, (u, v) => [
        s * 0.035 + dx * v + 0.006 * Math.sin(u * 2 * Math.PI),
        0.008 + 0.006 * Math.cos(u * 2 * Math.PI),
        0.01 + dz * v,
      ]);
      body.oval(rear ? heel : foot, 7, s * 0.035 + dx, 0.006, 0.01 + dz, 0.004, 0.006, 0.009, 5, 3);
    }
    const blend = (x: number): [T.Bone, number] => [
      fore,
      clamp(1 - Math.max(0.2 - Math.abs(x), Math.abs(x) - 0.35, 0) / 0.03),
    ];
    // Cambered leading edge and overlapping rounded flight feathers.
    for (const [b, start, end] of [
      [wing, 0.07, 0.2],
      [hand, 0.2, 0.52],
    ] as const) {
      body.grid(
        b,
        2,
        10,
        5,
        (u, v) => {
          const x = start + (end - start) * u;
          return [
            s * x,
            0.335 + 0.026 * Math.sin(v * Math.PI) - 0.018 * (x - 0.08),
            0.095 - v * (0.21 - 0.15 * (x - 0.08)) - 0.07 * x,
          ];
        },
        blend,
      );
    }
    for (let i = 0; i < 14; i++) {
      const primary = i >= 8,
        x = primary ? 0.31 + (i - 8) * 0.028 : 0.087 + i * 0.029;
      const end = primary ? 0.455 + (i - 8) * 0.019 : x + 0.033;
      body.grid(
        primary ? hand : wing,
        3,
        6,
        2,
        (u, v) => {
          const w = (v - 0.5) * (primary ? 0.044 : 0.052) * Math.sqrt(1 - u ** 8);
          return [
            s * (x + (end - x) * u + w * (primary ? 0.35 : 1)),
            0.34 + 0.012 * Math.sin(u * Math.PI) - 0.01 * u,
            0.024 - u * (primary ? 0.21 - 0.024 * (i - 8) : 0.174) + w * (primary ? 1 : 0.12),
          ];
        },
        blend,
      );
    }
  }
  body.grid(head, 6, 8, 3, (u, v) => {
    const r = [0.011, 0.01, 0.006, 0.0005][Math.round(v * 3)];
    return [
      r * Math.sin(2 * Math.PI * u),
      0.408 - 0.028 * v,
      0.114 + 0.017 * Math.sin(v * 2.1) + r * Math.cos(2 * Math.PI * u),
    ];
  });
  const blades: T.Bone[] = [];
  for (let i = -3; i <= 3; i++) {
    const b = joint(tail, 0, 0, 0);
    blades.push(b);
    body.grid(b, 3, 6, 2, (u, v) => [
      (v - 0.5) * 0.057 * Math.sqrt(1 - u ** 8),
      0.16 - 0.069 * u + 0.001 * i,
      -0.07 - 0.188 * u,
    ]);
  }
  root.updateMatrixWorld(true);
  const skeleton = new T.Skeleton(bones),
    map = atlas(),
    mat = new T.MeshStandardMaterial({
      map,
      emissiveMap: map,
      emissive: 0xffffff,
      roughness: 0.92,
      metalness: 0,
      envMapIntensity: 0.6,
      side: T.DoubleSide,
    });
  const skin = body.mesh(mat, skeleton),
    gloss = eyes.mesh(new T.MeshStandardMaterial({ map, roughness: 0.12, side: T.DoubleSide }), skeleton);
  skin.castShadow = skin.receiveShadow = true;
  root.add(skin, gloss);
  const glances = [{ time: 0, angle: 0 }],
    blinks = [3 + rand() * 4];
  for (let i = 1; i < 128; i++) {
    glances.push({ time: glances[i - 1].time + 1.42 + rand() * 2.8, angle: (rand() - 0.5) * 220 * rad });
    blinks.push(blinks[i - 1] + 3 + rand() * 4);
  }
  let glanceIndex = 0,
    blinkIndex = 0,
    glance = 0,
    previous = 0;
  function pose(
    time: number,
    fold: number,
    flare: number,
    bank: number,
    climb: number,
    manual: number | null,
    slope: number,
    look: number | null,
  ) {
    const phase = manual ?? (time * 2.3) % 1,
      down = phase < 0.56;
    const stroke = (p: number) => 10 + 36 * Math.cos(Math.PI * (p < 0.56 ? p / 0.56 : 1 + (p - 0.56) / 0.44));
    const flex = down ? 0 : Math.sin((Math.PI * (phase - 0.56)) / 0.44);
    // Six wingbeats and a glide per cycle, varying the count across three cycles.
    const block = time % (18 / 2.3 + 6.6),
      first = 5 / 2.3 + 2.2,
      second = first + 6 / 2.3 + 2.2;
    const beat = block < first ? 5 : block < second ? 6 : 7,
      cycle = block - (beat === 5 ? 0 : beat === 6 ? first : second);
    const glide =
      manual !== null || climb > 1.5 ? 0 : clamp(Math.min(cycle - beat / 2.3, beat / 2.3 + 2.2 - cycle) * 4);
    const pitch = (76 - 56 * flare) * (1 - fold) + 12 * fold,
      open = 1 - clamp((fold - 0.8) * 5);
    hips.rotation.set(pitch * rad, 0, bank, 'ZXY');
    hips.position.y = 0.2 - 0.018 * Math.cos(phase * Math.PI * 2) * (1 - fold) * (1 - glide) * (1 - flare);
    chest.scale.y = 1 + 0.01 * Math.sin(time * 1.885) * fold;
    const local = time % glances.at(-1)!.time,
      eyesTime = time % blinks.at(-1)!;
    if (local < glances[glanceIndex].time) {
      glanceIndex = 0;
      glance = previous = 0;
    }
    while (glances[glanceIndex + 1]?.time <= local) {
      previous = glance;
      glanceIndex++;
      glance =
        glanceIndex % 2 === 0 && look !== null
          ? T.MathUtils.clamp(look, -110 * rad, 110 * rad)
          : glances[glanceIndex].angle;
    }
    if (eyesTime < blinks[blinkIndex] - 0.16) blinkIndex = 0;
    while (blinks[blinkIndex] + 0.16 < eyesTime) blinkIndex++;
    head.rotation.x = -pitch * rad;
    head.rotation.y =
      fold *
      T.MathUtils.lerp(
        previous,
        glance,
        0.5 - 0.5 * Math.cos(Math.PI * clamp((local - glances[glanceIndex].time) / 0.22)),
      );
    tail.rotation.x = -pitch * rad - 0.47 * fold + 0.22 * (1 - fold);
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1,
        k = 4 + i * 8,
        lid = bones[k],
        wing = bones[k + 1],
        fore = bones[k + 2],
        hand = bones[k + 3],
        shell = bones[k + 4],
        leg = bones[k + 5],
        foot = bones[k + 6],
        heel = bones[k + 7];
      lid.scale.setScalar(Math.max(0.001, Math.sin(Math.PI * clamp((eyesTime - blinks[blinkIndex]) / 0.16))));
      const angle = T.MathUtils.lerp(stroke(phase), 6 + 1.5 * Math.sin(time * 2), glide);
      wing.rotation.set(
        -pitch * rad,
        0,
        s * rad * ((1 - flare) * angle + flare * 43 - 85 * clamp((fold - 0.48) * 2)),
        'XYZ',
      );
      fore.rotation.y = s * rad * (5 + 33 * flex * (1 - glide) + 75 * clamp((fold - 0.24) * 2.5));
      hand.rotation.y = -s * rad * (5 + 41 * flex * (1 - glide) + 125 * clamp(fold * 3));
      hand.rotation.x = -12 * rad * (1 - glide);
      hand.rotation.z = s * rad * (stroke((phase + 0.92) % 1) - stroke(phase)) * (1 - glide) * (1 - flare);
      wing.scale.setScalar(Math.max(0.001, open));
      shell.scale.setScalar(Math.max(0.001, 1 - open));
      leg.rotation.x = -pitch * rad - (1 - fold) * (0.8 * flare - 1.9 * (1 - flare));
      // Counter the hip lean so the toe joint is over the ridge. Each
      // half of the foot follows its own roof plane.
      const flat = -leg.rotation.x - pitch * rad + 2.8 * (1 - flare) * (1 - fold);
      const lean = 12 * rad, offset = slope ? 0 : 0.0144 / root.scale.x;
      leg.position.z = T.MathUtils.lerp(0.01, 0.1 * Math.sin(lean) + offset * Math.cos(lean), fold);
      leg.position.y = T.MathUtils.lerp(-0.1, -0.1 * Math.cos(lean) + offset * Math.sin(lean), fold);
      foot.scale.z = heel.scale.z = T.MathUtils.lerp(1, Math.min(1, 2.4 / root.scale.x), fold);
      foot.rotation.x = flat + slope * fold;
      heel.rotation.x = flat - slope * fold;
    }
    blades.forEach((b, i) => (b.rotation.y = ((i - 3) * rad * (10 + 38 * flare)) / 6));
    mat.emissiveIntensity = 0.22 * ENV.uNight.value;
  }
  return { root, pose, triangles: (skin.geometry.index!.count + gloss.geometry.index!.count) / 3 };
}
