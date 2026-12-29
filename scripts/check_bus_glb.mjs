// Pure Node validation for the Blender-authored Route 66 low-floor bus GLB.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  frontmostHit,
  loadGlb,
  rayFirstHit,
  rearmostHit,
  sideHit,
} from './lib/glb.mjs';

const path = 'public/models/blender/bus.glb';
assert(existsSync(path), `${path} is missing`);
const glb = loadGlb(path, 350 * 1024, 20 * 1024);
const {
  accessors, doc, meshes, nodeByName, nodes, size,
  meshData, meshStats, trianglesFor,
} = glb;

const expectedTop = ['BusBody', 'FrontDoorLeaf', 'RearDoorLeaf', 'BusGlass', 'FrontDoorGlass', 'RearDoorGlass'];
assert.deepEqual([...glb.topLevel].sort(), [...expectedTop].sort(),
  `GLB scene must contain ${expectedTop.join(', ')}`);
for (const name of expectedTop) {
  const node = nodeByName.get(name);
  assert(node, `missing node ${name}`);
  assert.equal(typeof node.mesh, 'number', `${name} must reference a mesh`);
  const data = meshData(name);
  assert.equal(data.length, 1, `${name} must have one indexed triangle primitive`);
  const mesh = meshes[node.mesh];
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

const body = meshStats('BusBody');
const frontLeaf = meshStats('FrontDoorLeaf');
const rearLeaf = meshStats('RearDoorLeaf');
assert(body.triangles >= 2000 && body.triangles <= 8200,
  `BusBody triangles ${body.triangles} outside 2000–8200`);
assert(frontLeaf.triangles > 0 && frontLeaf.triangles <= 140,
  `FrontDoorLeaf triangles ${frontLeaf.triangles} outside 1–140`);
assert(rearLeaf.triangles > 0 && rearLeaf.triangles <= 140,
  `RearDoorLeaf triangles ${rearLeaf.triangles} outside 1–140`);

// Envelope, ground contact and door-leaf symmetry.
assert(body.min[2] >= -6.0 && body.max[2] <= 6.0,
  `BusBody Z bounds [${body.min[2].toFixed(3)}, ${body.max[2].toFixed(3)}] exceed 12 m envelope`);
assert(body.max[0] <= 1.31 && body.min[0] >= -1.31,
  `BusBody X bounds [${body.min[0].toFixed(3)}, ${body.max[0].toFixed(3)}] exceed 1.31 m half-width`);
assert(Math.abs(body.min[1]) <= 0.02, `BusBody wheel contact Y ${body.min[1].toFixed(3)} is not near 0`);
for (const [name, stats] of [['FrontDoorLeaf', frontLeaf], ['RearDoorLeaf', rearLeaf]]) {
  for (const axis of [0, 1, 2]) {
    assert(Math.abs(stats.min[axis] + stats.max[axis]) <= 0.015,
      `${name} is not origin-centred on axis ${axis}: [${stats.min[axis].toFixed(3)}, ${stats.max[axis].toFixed(3)}]`);
  }
  assert(stats.max[0] - stats.min[0] <= 0.05, `${name} thickness exceeds 5 cm`);
}

const opaque = trianglesFor('BusBody');
const glazing = new Set(trianglesFor('BusGlass'));
const bodyTriangles = [...opaque, ...glazing];
for (const name of ['BusGlass', 'FrontDoorGlass', 'RearDoorGlass']) {
  assert(meshData(name)[0].glow.every(g => g === 0), name + ' must never emit light');
}
for (const door of ['FrontDoor', 'RearDoor']) {
  assert(sideHit(trianglesFor(door + 'Glass'), .32, 0), door + ' pane missing');
  assert(!sideHit(trianglesFor(door + 'Leaf'), .32, 0), door + ' pane blocked');
}


// Front fascia and wrap-around raked glazing must be curved and visible.
const frontSamples = {
  windshield: [[-0.72, 1.45], [-0.45, 1.62], [0, 1.9], [0.45, 2.15], [0.72, 2.35]],
  sign: [[-0.55, 2.73], [0, 2.73], [0.55, 2.73]],
  headlight: [[-0.90, 0.84], [0.90, 0.84]],
};
for (const [name, samples] of Object.entries(frontSamples)) {
  for (const [x, y] of samples) {
    const hit = frontmostHit(bodyTriangles, x, y);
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

// Every edge of the wraparound pane must meet a matching edge of the skin.
const key = p => p.join(',');
const edge = (a, b) => [key(a), key(b)].sort().join('|');
const edges = t => t.p.map((a, i) => edge(a, t.p[(i + 1) % 3]));
const boundary = new Set();
for (const t of glazing) if (t.p.every(p => p[2] > 5.25)) {
  for (const e of edges(t)) if (!boundary.delete(e)) boundary.add(e);
}
const skin = new Set(opaque.flatMap(edges));
assert(boundary.size >= 30 && [...boundary].every(e => skin.has(e)), 'windshield surround is detached');
// A detached projecting frame introduces a second outer surface.
for (const t of opaque) for (const [x, y, z] of t.p) {
  if (Math.abs(x) > 1.15 || y < 1.17 || y > 2.55 || z <= 5.25) continue;
  const width = y <= 2.05 ? 1.24 : 1.23;
  const depth = y <= 1.6 ? .65 : .63 - .15 * (y - 1.6);
  assert(z <= 5.25 + depth * Math.sqrt(Math.max(0, 1 - (x / width) ** 2)) + .015,
    'projecting windshield trim at ' + [x, y, z]);
}

// Curved plan-view fascia: centre extends farther forward than corners, and the
// outer glazing wraps rearward relative to the centre.
const zAtX = (triangles, x, y) => {
  let best = -Infinity;
  for (const triangle of triangles) {
    const [a, b, c] = triangle.p;
    const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(det) < 1e-12) continue;
    const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / det;
    const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / det;
    const w = 1 - u - v;
    if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
    best = Math.max(best, u * a[2] + v * b[2] + w * c[2]);
  }
  return best;
};
const fasciaCentre = zAtX(bodyTriangles, 0.0, 1.15);
const fasciaEdge = zAtX(bodyTriangles, 0.86, 1.15);
assert(Number.isFinite(fasciaCentre) && Number.isFinite(fasciaEdge), 'fascia samples are missing');
assert(fasciaCentre > fasciaEdge + 0.10,
  `front fascia is too flat: centre z=${fasciaCentre.toFixed(3)}, edge z=${fasciaEdge.toFixed(3)}`);
const frontGlassCentre = zAtX(bodyTriangles, 0.0, 1.75);
const frontGlassEdge = zAtX(bodyTriangles, 0.68, 1.75);
assert(frontGlassCentre > frontGlassEdge + 0.08,
  `windshield does not wrap around the front corners (${frontGlassCentre.toFixed(3)} vs ${frontGlassEdge.toFixed(3)})`);

// Curved side tumblehome and roof silhouette, sampled at a window pillar.
const sideWidths = [0.46, 1.20, 1.38, 2.28, 2.57, 2.87, 3.01]
  .map((y) => sideHit(bodyTriangles, y, 2.65)?.x ?? 0);
assert(sideWidths.every((width) => width > 0.7), `side profile samples missing: ${sideWidths}`);
assert(Math.max(...sideWidths) - Math.min(...sideWidths) >= 0.35,
  `bus side tumblehome is too flat: ${sideWidths.map((v) => v.toFixed(3))}`);
assert(sideWidths[1] > sideWidths[0] + 0.02 && sideWidths[2] >= sideWidths[1] - 0.005
  && sideWidths[2] > sideWidths[3] + 0.02 && sideWidths[3] > sideWidths[4] + 0.015
  && sideWidths[4] > sideWidths[5] + 0.05 && sideWidths[5] > sideWidths[6] + 0.05,
  `bus upper side curvature is not tapered: ${sideWidths.map((v) => v.toFixed(3))}`);
const roofSamples = bodyTriangles
  .flatMap((triangle) => triangle.p)
  .filter((point) => Math.abs(point[0]) < 0.95 && Math.abs(point[2]) < 3.0 && point[1] > 3.02);
assert(roofSamples.length > 20, 'curved roofline is missing');
const roofYs = roofSamples.map((point) => point[1]);
assert(Math.max(...roofYs) > 3.20 && Math.min(...roofYs) < 3.10,
  'roof crown/shroud does not rise above the body');

// Side glazing must be visible and recessed, with multiple rounded panes.
const sideGlassHits = [];
const sidePaneCentres = [
  [-5.18, -4.34], [-4.14, -3.30], [-3.10, -2.26], [-2.06, -1.22],
  [0.14, 0.98], [1.18, 2.04], [2.24, 3.10], [3.30, 4.06],
].map(([a, b]) => (a + b) * 0.5);
for (const z of sidePaneCentres) {
  for (const y of [1.65, 1.95, 2.18]) {
    const hit = sideHit(bodyTriangles, y, z, 1);
    assert(hit, `missing side skin at y=${y}, z=${z}`);
    if (glazing.has(hit.triangle)) sideGlassHits.push(hit);
  }
}
assert(sideGlassHits.length >= 12, `side glazing is not visible (${sideGlassHits.length} samples)`);
const sideOuterWidth = sideHit(bodyTriangles, 2.1, 2.14, 1)?.x ?? 0;
const sideGlassWidth = sideHit(bodyTriangles, 2.1, 2.67, 1)?.x ?? 0;
assert(sideOuterWidth > sideGlassWidth + .01 && sideGlassWidth > 1.0, 'side glazing envelope is invalid');

// Rear window and vertical lamp clusters are visible from behind.
const rearWindow = rearmostHit(bodyTriangles, 0.0, 1.98);
assert(rearWindow && glazing.has(rearWindow.triangle),
  'inset rear window is not visible from the rear');
for (const x of [-1.02, 1.02]) {
  const lamp = rearmostHit(bodyTriangles, x, 1.15);
  assert(lamp, `missing rear lamp at x=${x}`);
  const [r, g, b] = lamp.triangle.color;
  assert(r > 120 && g < 90 && b < 90, `rear lamp at x=${x} is occluded or unlit`);
}

// Wheel contact and visible 20-segment tyres/hubs.
for (const zc of [3.32, -3.66]) {
  for (const side of [-1, 1]) {
    const hit = sideHit(bodyTriangles, 0.50, zc, side);
    assert(hit && Math.abs(hit.x) > 1.05, `wheel missing at z=${zc}, side=${side}`);
  }
  const contactTriangles = bodyTriangles.filter((triangle) =>
    triangle.p.some((p) => Math.abs(p[2] - zc) < 0.30 && Math.abs(p[1]) < 0.01 && Math.abs(p[0]) > 0.9));
  assert(contactTriangles.length >= 8, `wheel at z=${zc} has too few ground-contact segments`);
}

// Mirrors stay inside the 1.31 m half-width envelope and protrude from the cab.
for (const side of [-1, 1]) {
  const mirrorTriangles = bodyTriangles.filter((triangle) =>
    triangle.p.every((p) => p[2] > 5.25 && p[2] < 5.60 && p[1] > 2.02 && p[1] < 2.34
      && Math.abs(p[0]) > 1.18 && Math.sign(p[0]) === side));
  assert(mirrorTriangles.length >= 4, `mirror missing on side ${side}`);
  const maxAbsX = Math.max(...mirrorTriangles.flatMap((triangle) => triangle.p.map((p) => Math.abs(p[0]))));
  assert(maxAbsX <= 1.31, `mirror exceeds 1.31 m half-width (${maxAbsX.toFixed(3)})`);
}

// Curbside-only (-X) door apertures must be clear to a dark interior at both doors.
for (const zc of [4.72, -0.52]) {
  for (const y of [0.55, 0.95, 1.45, 1.95, 2.38]) {
    const origin = [-2.0, y, zc];
    const direction = [1, 0, 0];
    const hit = rayFirstHit(bodyTriangles, origin, direction, 3.0);
    assert(hit, `door aperture at z=${zc}, y=${y} has no interior`);
    const hitPoint = origin[0] + direction[0] * hit.t;
    assert(hitPoint < -0.38 && hitPoint > -.80,
      `door aperture at z=${zc}, y=${y} is blocked by outer skin at x=${hitPoint.toFixed(3)}`);
    const [r, g, b] = hit.triangle.color;
    assert(r < 85 && g < 85 && b < 85,
      `door interior at z=${zc}, y=${y} is not dark (${r},${g},${b})`);
  }
  const adjacent = sideHit(bodyTriangles, 1.05, zc - 0.95, -1);
  assert(adjacent && Math.abs(adjacent.x) > 1.10, `outer skin missing beside door z=${zc}`);
}
// The opposite (driver/off-curb) side must remain solid at the doorway centres.
for (const zc of [4.72, -0.52]) {
  const solid = sideHit(bodyTriangles, 1.45, zc, 1);
  assert(solid && solid.x > 1.05, `doorway was incorrectly cut on +X at z=${zc}`);
}

for (const z of sidePaneCentres) {
  for (const side of [-1, 1]) {
    const pane = sideHit(bodyTriangles, 1.87, z, side);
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
  busBodyTriangles: body.triangles,
  frontDoorLeafTriangles: frontLeaf.triangles,
  rearDoorLeafTriangles: rearLeaf.triangles,
  bounds: { min: body.min.map((v) => +v.toFixed(3)), max: body.max.map((v) => +v.toFixed(3)) },
  fascia: { centre: +fasciaCentre.toFixed(3), edge: +fasciaEdge.toFixed(3) },
  sideWidths: sideWidths.map((v) => +v.toFixed(3)),
});
