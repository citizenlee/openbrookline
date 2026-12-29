// Pure Node validation for the Blender-authored Green Line trolley GLB.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';

const path = 'public/models/blender/trolley.glb';
assert(existsSync(path), `${path} is missing`);
const bytes = readFileSync(path);
const size = statSync(path).size;
assert(size >= 20 * 1024 && size <= 250 * 1024, `GLB size ${size} outside 20–250 KiB`);

const magic = bytes.toString('ascii', 0, 4);
const version = bytes.readUInt32LE(4);
const declaredLength = bytes.readUInt32LE(8);
assert.equal(magic, 'glTF', 'invalid GLB magic');
assert.equal(version, 2, 'GLB version must be 2');
assert.equal(declaredLength, size, 'GLB header length mismatch');

const jsonLength = bytes.readUInt32LE(12);
assert.equal(bytes.toString('ascii', 16, 20), 'JSON', 'first GLB chunk must be JSON');
const jsonText = bytes.toString('utf8', 20, 20 + jsonLength);
const doc = JSON.parse(jsonText);
const binStart = 20 + jsonLength;
assert.equal(bytes.toString('ascii', binStart + 4, binStart + 8), 'BIN\0', 'second GLB chunk must be BIN');
const binLength = bytes.readUInt32LE(binStart);
const binary = bytes.subarray(binStart + 8, binStart + 8 + binLength);

function checkStrings(value) {
  if (typeof value === 'string') {
    assert(!/(?:^|[^A-Za-z])[A-Za-z]:(?:[\\/]|$)/.test(value), `Windows path in GLB JSON: ${value}`);
    assert(!/\/(?:Users|home|private|var|tmp|opt|Applications|Volumes)\//.test(value), `filesystem path in GLB JSON: ${value}`);
    assert(!/:\/\//.test(value), `URI in GLB JSON: ${value}`);
    assert(!/^(?:file|data):/i.test(value), `external URI in GLB JSON: ${value}`);
    assert(!/@/.test(value), `address-like string in GLB JSON: ${value}`);
  } else if (Array.isArray(value)) {
    for (const item of value) checkStrings(item);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) checkStrings(item);
  }
}
checkStrings(doc);
for (const buffer of doc.buffers ?? []) assert(!buffer.uri, 'GLB must not contain external buffer URIs');
for (const image of doc.images ?? []) assert(!image.uri, 'GLB must not contain external image URIs');

const nodes = doc.nodes ?? [];
const meshes = doc.meshes ?? [];
const accessors = doc.accessors ?? [];
const views = doc.bufferViews ?? [];
const nodeByName = new Map(nodes.map((node) => [node.name, node]));
const topLevel = new Set((doc.scenes?.[doc.scene ?? 0]?.nodes ?? []).map((index) => nodes[index]?.name));
assert.deepEqual([...topLevel].sort(), ['Joint', 'Section'], 'GLB scene must contain only Section and Joint top-level nodes');
const componentBytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const componentCount = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function assertTrianglePrimitive(primitive, name) {
  const mode = primitive.mode === undefined ? 4 : primitive.mode;
  assert.equal(mode, 4, `${name} primitive mode ${mode} is not TRIANGLES (4)`);
}

function accessorInfo(index) {
  const accessor = accessors[index];
  assert(accessor, `missing accessor ${index}`);
  const view = views[accessor.bufferView];
  assert(view, `missing bufferView for accessor ${index}`);
  const count = accessor.count;
  const comps = componentCount[accessor.type];
  const bytesPer = componentBytes[accessor.componentType];
  assert(comps && bytesPer, `unsupported accessor ${index}`);
  const stride = view.byteStride ?? comps * bytesPer;
  const offset = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  assert(offset + (count - 1) * stride + comps * bytesPer <= binary.length, `accessor ${index} exceeds BIN chunk`);
  if (view.target === 34962) {
    assert.equal(offset % 4, 0, `vertex attribute accessor ${index} must be 4-byte aligned`);
    assert.equal(stride % 4, 0, `vertex attribute accessor ${index} stride ${stride} is not 4-byte aligned`);
    assert.equal(comps * bytesPer % 4, 0, `vertex attribute accessor ${index} element size is not 4-byte aligned`);
  }
  return { accessor, view, count, comps, bytesPer, stride, offset };
}

function readFloats(index) {
  const info = accessorInfo(index);
  assert.equal(info.accessor.componentType, 5126, `accessor ${index} must be FLOAT`);
  const out = new Float32Array(info.count * info.comps);
  for (let i = 0; i < info.count; i++) {
    for (let c = 0; c < info.comps; c++) {
      out[i * info.comps + c] = binary.readFloatLE(info.offset + i * info.stride + c * 4);
    }
  }
  return out;
}

function readIndexArray(index) {
  const info = accessorInfo(index);
  assert.equal(info.comps, 1, `accessor ${index} must be scalar`);
  const out = new Uint32Array(info.count);
  for (let i = 0; i < info.count; i++) {
    const at = info.offset + i * info.stride;
    if (info.accessor.componentType === 5123) out[i] = binary.readUInt16LE(at);
    else if (info.accessor.componentType === 5125) out[i] = binary.readUInt32LE(at);
    else assert.fail(`accessor ${index} has unsupported index component type`);
  }
  return out;
}

function readAttribute(index) {
  const info = accessorInfo(index);
  const out = [];
  for (let i = 0; i < info.count; i++) {
    const item = [];
    for (let c = 0; c < info.comps; c++) {
      const at = info.offset + i * info.stride + c * info.bytesPer;
      if (info.accessor.componentType === 5126) item.push(binary.readFloatLE(at));
      else if (info.accessor.componentType === 5121) item.push(binary.readUInt8(at) / (info.accessor.normalized ? 255 : 1));
      else if (info.accessor.componentType === 5123) item.push(binary.readUInt16LE(at) / (info.accessor.normalized ? 65535 : 1));
      else assert.fail(`unsupported attribute component type ${info.accessor.componentType}`);
    }
    out.push(info.comps === 1 ? item[0] : item);
  }
  return out;
}

function meshData(name) {
  const node = nodeByName.get(name);
  assert(node, `missing top-level mesh node ${name}`);
  const mesh = meshes[node.mesh];
  assert(mesh, `${name} mesh missing`);
  const primitives = [];
  for (const primitive of mesh.primitives ?? []) {
    assertTrianglePrimitive(primitive, name);
    const attributes = primitive.attributes ?? {};
    assert.equal(typeof attributes.POSITION, 'number', `${name} primitive lacks POSITION`);
    const positions = readFloats(attributes.POSITION);
    assert.equal(typeof attributes.NORMAL, 'number', `${name} primitive lacks NORMAL`);
    assert.equal(typeof attributes.COLOR_0, 'number', `${name} primitive lacks COLOR_0`);
    assert.equal(typeof (attributes._GLOW ?? attributes._glow), 'number', `${name} primitive lacks _GLOW`);
    const normals = readFloats(attributes.NORMAL);
    const colors = readAttribute(attributes.COLOR_0);
    const glow = readAttribute(attributes._GLOW ?? attributes._glow);
    assert.equal(normals.length, positions.length, `${name} NORMAL count differs from POSITION`);
    assert.equal(colors.length * (Array.isArray(colors[0]) ? colors[0].length : 1), positions.length / 3 * 4, `${name} COLOR_0 count differs from POSITION`);
    assert.equal(glow.length, positions.length / 3, `${name} _GLOW count differs from POSITION`);
    const indices = typeof primitive.indices === 'number' ? readAttribute(primitive.indices).map((v) => v) : null;
    primitives.push({ positions, normals, colors, glow, indices });
  }
  return primitives;
}

function triangleList(data) {
  const out = [];
  for (const primitive of data) {
    const { positions, normals, indices } = primitive;
    if (indices) {
      for (let i = 0; i < indices.length; i += 3) out.push([indices[i], indices[i + 1], indices[i + 2]]);
    } else {
      for (let i = 0; i < positions.length / 3; i += 3) out.push([i, i + 1, i + 2]);
    }
  }
  return out;
}

function pointInTriangle2D(x, y, a, b, c) {
  const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  if (Math.abs(d) < 1e-9) return null;
  const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
  const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
  const w = 1 - u - v;
  if (u < -1e-6 || v < -1e-6 || w < -1e-6) return null;
  return [u, v, w];
}

function rayHitsTriangle(origin, direction, a, b, c, maxT = Infinity) {
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const p = [
    direction[1] * e2[2] - direction[2] * e2[1],
    direction[2] * e2[0] - direction[0] * e2[2],
    direction[0] * e2[1] - direction[1] * e2[0],
  ];
  const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
  if (Math.abs(det) < 1e-9) return null;
  const inv = 1 / det;
  const tvec = [origin[0] - a[0], origin[1] - a[1], origin[2] - a[2]];
  const u = (tvec[0] * p[0] + tvec[1] * p[1] + tvec[2] * p[2]) * inv;
  if (u < -1e-6 || u > 1 + 1e-6) return null;
  const q = [
    tvec[1] * e1[2] - tvec[2] * e1[1],
    tvec[2] * e1[0] - tvec[0] * e1[2],
    tvec[0] * e1[1] - tvec[1] * e1[0],
  ];
  const v = (direction[0] * q[0] + direction[1] * q[1] + direction[2] * q[2]) * inv;
  if (v < -1e-6 || u + v > 1 + 1e-6) return null;
  const t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv;
  return t > 1e-5 && t <= maxT ? t : null;
}

function meshStats(name) {
  const node = nodeByName.get(name);
  assert(node, `missing top-level mesh node ${name}`);
  assert.equal(typeof node.mesh, 'number', `${name} must reference a mesh`);
  const mesh = meshes[node.mesh];
  assert(mesh, `${name} mesh missing`);
  let triangles = 0;
  let vertexCount = 0;
  const attrs = new Set();
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const primitive of mesh.primitives ?? []) {
    assertTrianglePrimitive(primitive, name);
    const attributes = primitive.attributes ?? {};
    for (const key of Object.keys(attributes)) attrs.add(key);
    const positionIndex = attributes.POSITION;
    assert.equal(typeof positionIndex, 'number', `${name} primitive lacks POSITION`);
    const positions = readFloats(positionIndex);
    vertexCount += positions.length / 3;
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], positions[i + axis]);
        max[axis] = Math.max(max[axis], positions[i + axis]);
      }
    }
    if (typeof primitive.indices === 'number') {
      const indices = accessorInfo(primitive.indices);
      assert.equal(indices.comps, 1, `${name} indices must be scalar`);
      triangles += indices.count / 3;
    } else {
      triangles += positions.length / 9;
    }
  }
  for (const required of ['POSITION', 'NORMAL', 'COLOR_0']) {
    assert(attrs.has(required), `${name} lacks ${required}`);
  }
  assert(attrs.has('_GLOW') || attrs.has('_glow'), `${name} lacks _GLOW or _glow`);
  return { triangles, vertexCount, attrs, min, max };
}

function trianglesFor(name) {
  const result = [];
  for (const { positions, normals, colors, glow, indices } of meshData(name)) {
    const indexList = indices ?? Array.from({ length: positions.length / 3 }, (_, index) => index);
    for (let i = 0; i < indexList.length; i += 3) {
      const ids = [indexList[i], indexList[i + 1], indexList[i + 2]];
      result.push({
        ids,
        p: ids.map((id) => [positions[id * 3], positions[id * 3 + 1], positions[id * 3 + 2]]),
        n: ids.map((id) => [normals[id * 3], normals[id * 3 + 1], normals[id * 3 + 2]]),
        color: colors[ids[0]].slice(0, 3).map((v) => Math.round(v * 255)),
        glow: glow[ids[0]],
      });
    }
  }
  return result;
}

meshData('Section');
meshData('Joint');

function frontmostHit(triangles, x, y) {
  let best = null;
  for (const triangle of triangles) {
    const [a, b, c] = triangle.p;
    const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(det) < 1e-12) continue;
    const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det;
    const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det;
    const w = 1 - u - v;
    if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
    const z = u * a[2] + v * b[2] + w * c[2];
    if (!best || z > best.z) best = { z, triangle };
  }
  return best;
}

function sideHit(triangles, y, z) {
  let best = null;
  for (const triangle of triangles) {
    const [a, b, c] = triangle.p;
    const det = (b[2] - c[2]) * (a[1] - c[1]) + (c[1] - b[1]) * (a[2] - c[2]);
    if (Math.abs(det) < 1e-12) continue;
    const u = ((b[2] - c[2]) * (y - c[1]) + (c[1] - b[1]) * (z - c[2])) / det;
    const v = ((c[2] - a[2]) * (y - c[1]) + (a[1] - c[1]) * (z - c[2])) / det;
    const w = 1 - u - v;
    if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
    const x = u * a[0] + v * b[0] + w * c[0];
    if (!best || x > best.x) best = { x, triangle };
  }
  return best;
}

const section = meshStats('Section');
const joint = meshStats('Joint');
assert(section.triangles >= 1800 && section.triangles <= 4000, `Section triangles ${section.triangles} outside 1800–4000`);
assert(joint.triangles >= 800 && joint.triangles <= 1200, `Joint triangles ${joint.triangles} outside 800–1200`);
assert(section.max[0] - section.min[0] <= 2.35, `Section width ${(section.max[0] - section.min[0]).toFixed(3)} exceeds 2.35 m`);
assert(section.max[2] >= 11.0 && section.max[2] <= 11.4, `Section Z max ${section.max[2].toFixed(3)} outside 11.0–11.4 m`);
assert(Math.abs(section.min[1]) <= 0.03, `Section wheel contact Y ${section.min[1].toFixed(3)} is not near 0`);
assert(Math.abs(joint.min[1]) <= 0.03, `Joint wheel contact Y ${joint.min[1].toFixed(3)} is not near 0`);
assert(Math.abs(joint.max[1] - 5.52) <= 0.03, `Joint pantograph height ${joint.max[1].toFixed(3)} is not near 5.52 m`);
assert(joint.min[2] >= -0.88 && joint.max[2] <= 0.88,
  `Joint Z bounds [${joint.min[2].toFixed(3)}, ${joint.max[2].toFixed(3)}] outside [-0.88, 0.88]`);

const sectionTriangles = trianglesFor('Section');
const jointTriangles = trianglesFor('Joint');
const roofShellTriangles = sectionTriangles.filter((triangle) =>
  triangle.p.every((p) => p[1] > 2.89 && p[1] < 3.23 && Math.abs(p[0]) < 1.01)
  && triangle.p.some((p) => Math.abs(p[2] - 1.0) < 0.01)
  && triangle.p.some((p) => Math.abs(p[2] - 9.8) < 0.01)
  && triangle.p.some((p) => p[1] > 3.0));
assert(roofShellTriangles.length >= 8, `Section has only ${roofShellTriangles.length} curved roof triangles`);
for (const triangle of roofShellTriangles) {
  const a = triangle.p[0], b = triangle.p[1], c = triangle.p[2];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const geometric = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  assert(geometric[1] > 0, `roof triangle winding is reversed at ${a.map((value) => +value.toFixed(3))}`);
  for (let i = 0; i < 3; i++) {
    const p = triangle.p[i];
    const normal = triangle.n[i];
    assert(normal[1] > 0 || normal[0] * p[0] + normal[1] * (p[1] - 3) > 0,
      `roof normal does not point outward at ${p.map((value) => +value.toFixed(3))}`);
  }
}

const roofEndCaps = sectionTriangles.filter((triangle) =>
  triangle.p.every((p) => p[1] > 2.89 && p[1] < 3.23 && Math.abs(p[0]) < 1.01)
  && (triangle.p.every((p) => Math.abs(p[2] - 1.0) < 0.01)
    || triangle.p.every((p) => Math.abs(p[2] - 9.8) < 0.01)));
assert(roofEndCaps.length >= 10, `Section roof end caps have only ${roofEndCaps.length} triangles`);
for (const triangle of roofEndCaps) {
  const [a, b, c] = triangle.p;
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const geometricZ = u[0] * v[1] - u[1] * v[0];
  const expectedZ = a[2] < 5 ? -1 : 1;
  assert(geometricZ * expectedZ > 0,
    `roof end cap winding is reversed at ${a.map((value) => +value.toFixed(3))}`);
  for (const normal of triangle.n) {
    assert(normal[2] * expectedZ > 0.9,
      `roof end cap normal does not point outward at ${a.map((value) => +value.toFixed(3))}`);
  }
}

const frontSamples = {
  windshield: [[-0.6, 1.55], [-0.3, 1.7], [0, 1.9], [0.3, 2.1], [0.6, 2.2]],
  sign: [[-0.5, 2.59], [0, 2.6], [0, 2.7], [0.5, 2.75]],
  headlight: [[-0.72, 0.92], [0.72, 0.92]],
};
for (const [name, samples] of Object.entries(frontSamples)) {
  for (const [x, y] of samples) {
    const hit = frontmostHit(sectionTriangles, x, y);
    assert(hit, `front ray missed ${name} at (${x}, ${y})`);
    const [r, g, b] = hit.triangle.color;
    if (name === 'windshield') assert(hit.triangle.glow > 0.2, `windshield is occluded at (${x}, ${y})`);
    if (name === 'sign') assert(r > 150 && g > 60 && b < 80, `destination sign is occluded at (${x}, ${y})`);
    if (name === 'headlight') assert(r > 180 && g > 160 && b > 90, `headlight is occluded at (${x}, ${y})`);
  }
}

for (const z of [-0.80, -0.55, -0.4, -0.21, 0, 0.21, 0.345, 0.4, 0.55, 0.80]) {
  for (const y of [0.45, 0.8, 1.2, 1.7, 2.2, 2.85]) {
    assert(sideHit(jointTriangles, y, z), `joint has a side-through gap at y=${y}, z=${z}`);
  }
}
for (const z of [-0.80, -0.55, 0, 0.55, 0.80]) {
  for (const y of [0.45, 0.8, 1.2, 1.7, 2.2, 2.85]) {
    const hit = sideHit(jointTriangles, y, z);
    assert(hit && hit.x >= 0.95, `joint core is not continuous at y=${y}, z=${z}`);
  }
}

console.log({
  bytes: size,
  sectionTriangles: section.triangles,
  jointTriangles: joint.triangles,
  sectionBounds: { min: section.min.map((v) => +v.toFixed(3)), max: section.max.map((v) => +v.toFixed(3)) },
  jointBounds: { min: joint.min.map((v) => +v.toFixed(3)), max: joint.max.map((v) => +v.toFixed(3)) },
});
