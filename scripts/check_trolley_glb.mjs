// Pure Node validation for the Blender-authored Green Line trolley GLB.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  frontmostHit,
  loadGlb,
  rayFirstHit,
  sideHit,
} from './lib/glb.mjs';

const path = 'public/models/blender/trolley.glb';
assert(existsSync(path), `${path} is missing`);
const glb = loadGlb(path, 420 * 1024, 20 * 1024);
const {
  doc, nodes, meshes, accessors, nodeByName, topLevel, size,
  meshData, meshStats, trianglesFor,
} = glb;

assert.deepEqual([...topLevel].sort(), ['Joint', 'Section'], 'GLB scene must contain only Section and Joint top-level nodes');
assert(!topLevel.has('DoorLeaf'), 'DoorLeaf must be a child of Section, not top-level');

const sectionNode = nodeByName.get('Section');
const jointNode = nodeByName.get('Joint');
const leafNode = nodeByName.get('DoorLeaf');
assert(sectionNode && jointNode, 'Section and Joint nodes are required');
assert(leafNode, 'missing child DoorLeaf mesh node');
assert.equal(typeof leafNode.mesh, 'number', 'DoorLeaf must reference a mesh');
assert.equal(leafNode.parent, undefined, 'DoorLeaf node must not declare a parent');
assert((sectionNode.children ?? []).includes(nodes.indexOf(leafNode)), 'Section must contain DoorLeaf as a child');
assert.equal(typeof sectionNode.mesh, 'number', 'Section must reference a mesh');
assert.equal(typeof jointNode.mesh, 'number', 'Joint must reference a mesh');
assert.equal(doc.scenes?.[doc.scene ?? 0]?.nodes?.length, 2, 'scene must list exactly Section and Joint');

for (const name of ['Section', 'Joint', 'DoorLeaf', 'Glass', 'DoorGlass']) {
  const data = meshData(name);
  assert.equal(data.length, 1, `${name} must have one indexed triangle primitive`);
  const mesh = meshes[nodeByName.get(name).mesh];
  const primitive = mesh.primitives[0];
  assert.equal(typeof primitive.attributes._GLOW, 'number', `${name} must use explicit _GLOW`);
  glb.assertGlowFormat(name, primitive.attributes._GLOW);
  const glowAccessor = accessors[primitive.attributes._GLOW];
  assert.equal(glowAccessor.componentType, 5126, `${name} _GLOW componentType must be 5126`);
  const glowView = glb.views[glowAccessor.bufferView];
  assert.equal(((glowView.byteOffset ?? 0) + (glowAccessor.byteOffset ?? 0)) % 4, 0,
    `${name} _GLOW offset must be 4-byte aligned`);
  assert.equal((glowView.byteStride ?? 4) % 4, 0, `${name} _GLOW stride must be 4-byte aligned`);
}

const section = meshStats('Section');
const joint = meshStats('Joint');
const leaf = meshStats('DoorLeaf');
assert(section.triangles >= 1800 && section.triangles <= 6200, `Section triangles ${section.triangles} outside 1800–6200`);
assert(joint.triangles >= 800 && joint.triangles <= 1800, `Joint triangles ${joint.triangles} outside 800–1800`);
assert(leaf.triangles > 0 && leaf.triangles <= 140, `DoorLeaf triangles ${leaf.triangles} outside 1–140`);
assert(section.max[0] - section.min[0] <= 2.35, `Section width ${(section.max[0] - section.min[0]).toFixed(3)} exceeds 2.35 m`);
assert(section.max[2] >= 11.0 && section.max[2] <= 11.4, `Section Z max ${section.max[2].toFixed(3)} outside 11.0–11.4 m`);
assert(Math.abs(section.min[1]) <= 0.03, `Section wheel contact Y ${section.min[1].toFixed(3)} is not near 0`);
assert(Math.abs(joint.min[1]) <= 0.03, `Joint wheel contact Y ${joint.min[1].toFixed(3)} is not near 0`);
assert(Math.abs(joint.max[1] - 5.52) <= 0.03, `Joint pantograph height ${joint.max[1].toFixed(3)} is not near 5.52 m`);
assert(joint.min[2] >= -0.88 && joint.max[2] <= 0.88,
  `Joint Z bounds [${joint.min[2].toFixed(3)}, ${joint.max[2].toFixed(3)}] outside [-0.88, 0.88]`);

// Door leaf is a canonical origin-centred, symmetric half-panel.
for (const axis of [0, 1, 2]) {
  assert(Math.abs(leaf.min[axis] + leaf.max[axis]) <= 0.015,
    `DoorLeaf is not origin-centred on axis ${axis}: [${leaf.min[axis].toFixed(3)}, ${leaf.max[axis].toFixed(3)}]`);
}
assert(leaf.max[0] - leaf.min[0] <= 0.05, 'DoorLeaf thickness exceeds 5 cm');
assert(Math.abs(leaf.min[1] + leaf.max[1]) <= 0.02, 'DoorLeaf must be vertically symmetric');

for (const [parent, child] of [['Section', 'Glass'], ['DoorLeaf', 'DoorGlass']]) {
  assert(nodeByName.get(parent).children.includes(nodes.indexOf(nodeByName.get(child))), child);
}
const opaque = trianglesFor('Section');
const glazing = new Set(trianglesFor('Glass'));
const sectionTriangles = [...opaque, ...glazing];
for (const name of ['Glass', 'DoorGlass']) {
  assert(meshData(name)[0].glow.every(g => g === 0), name + ' must never emit light');
}
assert(sideHit(trianglesFor('DoorGlass'), .32, 0), 'Door pane missing');
assert(!sideHit(trianglesFor('DoorLeaf'), .32, 0), 'Door pane blocked');

const jointTriangles = trianglesFor('Joint');

// Curved roof crown winding and normals.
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

// Front-ray visibility for windshield, destination sign and headlight lenses.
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
    if (name === 'windshield') {
      assert(glazing.has(hit.triangle), `windshield is occluded at (${x}, ${y})`);
      const cab = frontmostHit(opaque, x, y);
      assert(cab && cab.z < hit.z - .08 && cab.triangle.glow === 0 &&
        Math.max(...cab.triangle.color) < 60, 'windshield needs dark recessed backing');
    }
    if (name === 'sign') assert(r > 150 && g > 60 && b < 80, `destination sign is occluded at (${x}, ${y})`);
    if (name === 'headlight') assert(r > 180 && g > 160 && b > 90, `headlight is occluded at (${x}, ${y})`);
  }
}

// Joint continuity on the side profile.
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

// Side profile must curve through the tumblehome and crown rather than form a slab.
const profileWidths = [0.34, 0.76, 1.30, 1.92, 2.42, 2.70, 2.93]
  .map((y) => sideHit(sectionTriangles, y, 4.55)?.x ?? 0);
assert(profileWidths.every((width) => width > 0.8), `side profile samples are missing: ${profileWidths}`);
assert(Math.max(...profileWidths) - Math.min(...profileWidths) >= 0.12,
  `side profile is too flat: ${profileWidths.map((v) => v.toFixed(3))}`);
assert(profileWidths[3] > profileWidths[4] + 0.015 && profileWidths[4] > profileWidths[5] + 0.015
  && profileWidths[5] > profileWidths[6] + 0.03,
  `upper tumblehome is not curved: ${profileWidths.map((v) => v.toFixed(3))}`);
const sideSlopeSamples = sectionTriangles
  .flatMap((triangle) => triangle.p)
  .filter((point) => point[2] > 2.0 && point[2] < 7.0 && point[1] > 1.2 && point[1] < 2.8);
const distinctX = new Set(sideSlopeSamples.map((point) => point[0].toFixed(2)));
assert(distinctX.size >= 6, `side skin does not carry enough longitudinal curvature (${distinctX.size} x samples)`);

// Real doorway recesses: rays through each door centre clear the outer skin and hit a dark vestibule.
for (const side of [-1, 1]) {
  for (const zc of [2.60, 8.90]) {
    for (const y of [0.65, 1.15, 1.70, 2.15]) {
      const origin = [side * 2.0, y, zc];
      const direction = [-side, 0, 0];
      const hit = rayFirstHit(sectionTriangles, origin, direction, 3.0);
      assert(hit, `door aperture at z=${zc}, y=${y} has no interior`);
      const hitPoint = origin[0] + direction[0] * hit.t;
      assert(Math.abs(hitPoint) < 0.92,
        `door aperture at z=${zc}, y=${y}, side=${side} is blocked by outer skin at x=${hitPoint.toFixed(3)}`);
      const [r, g, b] = hit.triangle.color;
      assert(r < 80 && g < 80 && b < 80,
        `door vestibule at z=${zc}, y=${y} is not dark (${r},${g},${b})`);
    }
    // Adjacent body skin must remain present.
    const adjacentZ = zc + 1.0;
    const adjacent = sideHit(sectionTriangles, 1.2, adjacentZ, side);
    assert(adjacent && Math.abs(adjacent.x) > 1.0,
      `outer skin missing beside door z=${zc}`);
  }
}

for (const z of [1.26, 3.9, 5.07, 6.31, 7.61]) {
  for (const side of [-1, 1]) {
    const pane = sideHit(sectionTriangles, 1.87, z, side);
    const lining = sideHit(opaque, 1.87, z, side);
    assert(pane && glazing.has(pane.triangle), 'passenger glass occluded at ' + z);
    assert(lining && lining.triangle.glow > 0 && (pane.x - lining.x) * side > .2,
      'missing recessed cabin at ' + z);
  }
}
console.log({
  glassTriangles: glazing.size,
  totalTriangles: nodes.reduce((total, node) => total + meshStats(node.name).triangles, 0),
  bytes: size,
  sectionTriangles: section.triangles,
  jointTriangles: joint.triangles,
  doorLeafTriangles: leaf.triangles,
  sectionBounds: { min: section.min.map((v) => +v.toFixed(3)), max: section.max.map((v) => +v.toFixed(3)) },
  jointBounds: { min: joint.min.map((v) => +v.toFixed(3)), max: joint.max.map((v) => +v.toFixed(3)) },
  doorLeafBounds: { min: leaf.min.map((v) => +v.toFixed(3)), max: leaf.max.map((v) => +v.toFixed(3)) },
  profileWidths: profileWidths.map((v) => +v.toFixed(3)),
});
