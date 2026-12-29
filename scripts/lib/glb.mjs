// Shared pure-Node GLB parser and geometry helpers for vehicle verification.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

export function loadGlb(path, maxBytes, minBytes = 20 * 1024) {
  const bytes = readFileSync(path);
  const size = statSync(path).size;
  assert(size >= minBytes && size <= maxBytes, `GLB size ${size} outside ${minBytes}–${maxBytes} bytes`);
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF', 'invalid GLB magic');
  assert.equal(bytes.readUInt32LE(4), 2, 'GLB version must be 2');
  assert.equal(bytes.readUInt32LE(8), size, 'GLB header length mismatch');
  const jsonLength = bytes.readUInt32LE(12);
  assert.equal(bytes.toString('ascii', 16, 20), 'JSON', 'first GLB chunk must be JSON');
  const doc = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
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

  function assertGlowFormat(name, index) {
    const info = accessorInfo(index);
    assert.equal(info.accessor.componentType, 5126, `${name} _GLOW must be FLOAT (5126)`);
    assert.equal(info.accessor.type, 'SCALAR', `${name} _GLOW must be SCALAR`);
    assert.equal(info.offset % 4, 0, `${name} _GLOW offset must be 4-byte aligned`);
    assert.equal(info.stride % 4, 0, `${name} _GLOW stride must be 4-byte aligned`);
    assert.equal(info.bytesPer % 4, 0, `${name} _GLOW component must be 4-byte aligned`);
  }

  function meshData(name, expectedType = 'node') {
    const node = nodeByName.get(name);
    assert(node, `missing mesh node ${name}`);
    assert.equal(typeof node.mesh, 'number', `${name} must reference a mesh`);
    const mesh = meshes[node.mesh];
    assert(mesh, `${name} mesh missing`);
    const primitives = [];
    for (const primitive of mesh.primitives ?? []) {
      assertTrianglePrimitive(primitive, name);
      const attributes = primitive.attributes ?? {};
      assert.equal(typeof attributes.POSITION, 'number', `${name} primitive lacks POSITION`);
      assert.equal(typeof attributes.NORMAL, 'number', `${name} primitive lacks NORMAL`);
      assert.equal(typeof attributes.COLOR_0, 'number', `${name} primitive lacks COLOR_0`);
      const glowKey = typeof attributes._GLOW === 'number' ? '_GLOW' : (typeof attributes._glow === 'number' ? '_glow' : null);
      assert(glowKey, `${name} primitive lacks _GLOW`);
      assert.equal(accessors[attributes.POSITION].componentType, 5126, `${name} POSITION must be FLOAT`);
      assert.equal(accessors[attributes.NORMAL].componentType, 5126, `${name} NORMAL must be FLOAT`);
      assert.equal(accessors[attributes.COLOR_0].componentType, 5121, `${name} COLOR_0 must be normalized uint8`);
      assert.equal(accessors[attributes.COLOR_0].normalized, true, `${name} COLOR_0 must be normalized`);
      assertGlowFormat(name, attributes[glowKey]);
      assert.equal(typeof primitive.indices, 'number', `${name} must use indexed geometry`);
      const indexInfo = accessorInfo(primitive.indices);
      assert.equal(indexInfo.accessor.componentType, 5123, `${name} indices must be uint16 (5123)`);
      const positions = readFloats(attributes.POSITION);
      const normals = readFloats(attributes.NORMAL);
      const colors = readAttribute(attributes.COLOR_0);
      const glow = readAttribute(attributes[glowKey]);
      const indices = readIndexArray(primitive.indices);
      assert.equal(normals.length, positions.length, `${name} NORMAL count differs from POSITION`);
      assert.equal(colors.length * (Array.isArray(colors[0]) ? colors[0].length : 1), positions.length / 3 * 4, `${name} COLOR_0 count differs from POSITION`);
      assert.equal(glow.length, positions.length / 3, `${name} _GLOW count differs from POSITION`);
      for (const index of indices) assert(index < positions.length / 3, `${name} index ${index} outside POSITION count`);
      primitives.push({ positions, normals, colors, glow, indices });
    }
    return primitives;
  }

  function meshStats(name) {
    const node = nodeByName.get(name);
    assert(node, `missing mesh node ${name}`);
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
      const indices = accessorInfo(primitive.indices);
      triangles += indices.count / 3;
    }
    for (const required of ['POSITION', 'NORMAL', 'COLOR_0']) assert(attrs.has(required), `${name} lacks ${required}`);
    assert(attrs.has('_GLOW') || attrs.has('_glow'), `${name} lacks _GLOW or _glow`);
    return { triangles, vertexCount, attrs, min, max };
  }

  function trianglesFor(name) {
    const result = [];
    for (const { positions, normals, colors, glow, indices } of meshData(name)) {
      for (let i = 0; i < indices.length; i += 3) {
        const ids = [indices[i], indices[i + 1], indices[i + 2]];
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

  return {
    bytes, size, doc, binary, nodes, meshes, accessors, views, nodeByName,
    topLevel: new Set((doc.scenes?.[doc.scene ?? 0]?.nodes ?? []).map((index) => nodes[index]?.name)),
    accessorInfo, readFloats, readAttribute, readIndexArray, meshData, meshStats,
    trianglesFor, assertGlowFormat,
  };
}

export function frontmostHit(triangles, x, y) {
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

export function rearmostHit(triangles, x, y) {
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
    if (!best || z < best.z) best = { z, triangle };
  }
  return best;
}

export function sideHit(triangles, y, z, side = 1) {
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
    if (side > 0) {
      if (!best || x > best.x) best = { x, triangle };
    } else if (!best || x < best.x) best = { x, triangle };
  }
  return best;
}

export function pointInTriangle2D(x, y, a, b, c) {
  const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  if (Math.abs(d) < 1e-9) return null;
  const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
  const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
  const w = 1 - u - v;
  if (u < -1e-6 || v < -1e-6 || w < -1e-6) return null;
  return [u, v, w];
}

export function rayHitsTriangle(origin, direction, a, b, c, maxT = Infinity) {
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

export function rayFirstHit(triangles, origin, direction, maxT = Infinity) {
  let best = null;
  for (const triangle of triangles) {
    const t = rayHitsTriangle(origin, direction, triangle.p[0], triangle.p[1], triangle.p[2], maxT);
    if (t !== null && (!best || t < best.t)) best = { t, triangle };
  }
  return best;
}
