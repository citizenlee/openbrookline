// Offline invariants for the baked layers. Optionally compare against a Git revision.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Color } from 'three';
import { createServer } from 'vite';
import { schedule } from '../src/frontageSchedule.ts';
import { pointInRing } from './lib/geo.mjs';
import { demoted } from './lib/facades.mjs';
import { edgeDistance, ROW_CODES, SHOP_CODES, SHOP_SOURCES } from './lib/shopfronts.mjs';

const { values: { base } } = parseArgs({ options: { base: { type: 'string' } } });
const read = name => JSON.parse(readFileSync(new URL(`../public/data/${name}.json`, import.meta.url), 'utf8'));
const buildings = read('buildings').features;
const ids = new Map(buildings.map(b => [b.id, b]));
const codes = new Map(read('parcels').features.map(p => [p.id, p.classCode]));
const code = b => codes.get(b.parcel) || '';
const business = read('places').pois.filter(p => p.cat === 'business');
const prior = base && JSON.parse(execFileSync('git', ['show', `${base}:public/data/buildings.json`], {
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
})).features;

function category(c) {
  if (!c) return 'no code';
  if (ROW_CODES.has(c)) return '013/031/039';
  if (c.startsWith('0')) return 'other mixed';
  if (['121', '300', '302'].includes(c)) return 'lodging and hotel';
  if (c.startsWith('1')) return 'residential';
  if (['390', '391', '392'].includes(c)) return '390–392';
  if (c.startsWith('3')) return 'pure commercial';
  if (c.startsWith('4')) return 'utility';
  return 'exempt and civic';
}
const categories = ['pure commercial', '013/031/039', 'other mixed', 'residential',
  'lodging and hotel', '390–392', 'utility', 'exempt and civic', 'no code'];
function counts(list) {
  const result = Object.fromEntries(['total', ...categories, 'unrecorded', ...SHOP_SOURCES].map(k => [k, 0]));
  for (const b of list) if (b.fac.shop) {
    result.total++;
    result[category(code(b))]++;
    result[b.fac.shopSrc || 'unrecorded']++;
  }
  return result;
}
const after = counts(buildings), before = prior && counts(prior);
console.log('Shopfront buildings'.padEnd(24), before ? ' before   after' : '  after');
for (const key of Object.keys(after)) {
  console.log(key.padEnd(24), (before ? String(before[key]).padStart(7) + ' ' : '') + String(after[key]).padStart(7));
}

const ring = flat => Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]]);
const inside = new Set();
for (const b of buildings) {
  const { shop, shopSrc } = b.fac;
  assert(shop === undefined || shop === true, b.id);
  assert(shop ? SHOP_SOURCES.includes(shopSrc) : shopSrc === undefined, b.id);
  if (b.storefronts?.some(s => !/^omit$/i.test(s.name?.trim()))) assert(shop, b.id);
  if (b.storefrontName) assert.equal(shopSrc, 'verified', b.id);
  if (shopSrc === 'row') assert(ROW_CODES.has(code(b)) && b.type === 'BLDG', b.id);
  if (shopSrc === 'code') assert(SHOP_CODES.has(code(b)), b.id);
  if (shop && !ROW_CODES.has(code(b)) && !SHOP_CODES.has(code(b)))
    assert(['verified', 'survey', 'osm'].includes(shopSrc), b.id);
  if (b.fac.wor) assert(!shop && b.type === 'BLDG', b.id);
  const outer = ring(b.rings[0]);
  if (business.some(p => pointInRing([p.x, p.y], outer))) {
    inside.add(b.id);
    assert(shop, `OSM business inside ${b.id}`);
  }
}
const apartments = buildings.filter(b => b.parcel === 'parcel-118-1314');
assert.equal(apartments.length, 11);
for (const b of apartments) assert(!b.fac.shop && b.fac.fam === 'apartment' && b.fac.m === 'brick' && b.roof.s === 'flat', b.id);
const golf = buildings.filter(b => b.parcel === 'parcel-441-0100');
assert(golf.length && golf.every(b => !b.fac.shop));
const temple = ids.get('bldg-c4e35a04'), wing = ids.get('bldg-6092a6f9');
for (const b of [temple, wing]) {
  assert.equal(code(b), '960');
  assert.equal(b.fac.wor.k, 'synagogue');
  assert.equal(b.fac.fam, 'worship');
  assert.equal(b.fac.m, 'stone');
  assert.equal(b.fac.c, '#c9bda4');
}
assert.equal(temple.fac.wor.form, 'dome');
assert.equal(wing.fac.wor.form, 'hall');
const d = temple.roof.dome;
assert(d && pointInRing([d.x, d.y], ring(temple.rings[0])));
assert(temple.rings.every((r, i) => edgeDistance(d, r) >= d.r && (!i || !pointInRing([d.x, d.y], ring(r)))));
function checkSet(list, expected) {
  assert.deepEqual(list.map(b => b.id).sort(), expected.split(/\s+/).map(id => 'bldg-' + id).sort());
}
checkSet(buildings.filter(b => b.fac.wor), `0aa34dca a3bd5af9 19f31f98 4d48fc1e 5c084962 cb804066 f7bd67c4
  3936f9e6 95b9e195 a745a1c3 a45afd3b 94cedd1a d919ef52 28c964ae c4e35a04 6092a6f9
  aded7573 f25a2c66 f1dc7385 1cf24823 7a464d25 337a6cc2 54077ecb`);
checkSet(buildings.filter(b => b.roof.rise), 'cb804066 3936f9e6 95b9e195 a745a1c3 94cedd1a d919ef52 1cf24823 aded7573');
for (const id of schedule.keys()) assert(ids.has(id), id);
for (const [k, n] of Object.entries({ total: 986, code: 235, survey: 595, osm: 67, row: 89 })) assert.equal(after[k], n, k);

if (prior) {
  assert.equal(prior.length, buildings.length);
  const gains = [], losses = [];
  for (const [i, old] of prior.entries()) {
    const b = buildings[i];
    const { fac: oldFac, roof: oldRoof, ...oldFields } = old;
    const { fac, roof, ...fields } = b;
    assert.deepEqual(fields, oldFields, old.id);
    if (!oldFac.shop && fac.shop) gains.push(b);
    if (oldFac.shop && !fac.shop) {
      losses.push(b);
      assert(!old.storefronts?.length && !inside.has(old.id), old.id);
    }
    if (fac.wor) continue;
    if (demoted(old, code(old), fac.shop)) {
      assert.deepEqual(roof, { ...oldRoof, sBasis: oldRoof.sBasis === 'commercial block' ? 'apartment or lodging block' : oldRoof.sBasis }, b.id);
    } else {
      const strip = ({ shop, shopSrc, ...rest }) => rest;
      assert.deepEqual(strip(fac), strip(oldFac), b.id);
      assert.deepEqual(roof, oldRoof, b.id);
    }
  }
  for (const b of apartments) assert.equal(b.fac.c, prior.find(old => old.id === b.id).fac.c, b.id);
  assert.equal(losses.length, 178);
  checkSet(gains, 'd84b694d 6e60214a 735a57f8 3e0a77af ea3ab506 fdaeff4b 11d03058');
  assert(gains.every(b => b.fac.shopSrc === 'osm'));
  console.log(`Compared with ${base}. ${losses.length} lost, ${gains.length} gained. Containment passed.`);
}
console.log('Shopfront evidence, scheduled buildings, 23 worship buildings and 8 gables passed.');

// Measure the emitted geometry, including the pediment, on the same terrain
// and street network the viewer uses to choose and place each entrance.
const loader = await createServer({
  configFile: false, appType: 'custom', optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, ws: false, watch: null },
});
const [{ BuildingLayer }, { Footprints }, { RoadNet }, { fitWidths }, { makeGround }] = await Promise.all(
  ['buildings', 'footprints', 'roadnet', 'roadFit', 'data'].map(name => loader.ssrLoadModule('/src/' + name + '.ts'))
).finally(() => loader.close());
const net = new RoadNet(read('roads').features);
await fitWidths(net, false);
const terrain = readFileSync(new URL('../public/data/terrain.bin', import.meta.url));
const ground = makeGround(read('meta'), new Int16Array(terrain.buffer, terrain.byteOffset, terrain.length / 2));
const ctx = { ground, footprints: new Footprints(buildings), streetDir: net.streetDir.bind(net) };
let portals = 0, leaves = 0;
console.log('Worship entrance   min leaf   portal top   wall top (m)');
for (const [bi, b] of buildings.entries()) {
  if (!b.fac.wor || b.fac.wor.form === 'house') continue;
  // Isolate this building's details while keeping the full party-wall index.
  const layer = new BuildingLayer(buildings, ctx);
  layer.buildChunk([bi]);
  const detail = layer.chunks[0].detail?.geometry;
  assert(detail, 'Missing entrance ' + b.id);
  const { position, aWall } = detail.attributes;
  const wallTop = layer.roofs[bi].eave, top = detail.boundingBox.max.y;
  const heights = [];
  const { ax, ay, dx, dy } = layer.edges.find(edge => edge.flags & 2); // F_FRONT
  // Each leaf and recess is a twelve-triangle box. Project its vertices
  // onto the outward wall normal to check clearance past the 0.27 m sills.
  for (let i = 0; i + 36 <= position.count; i += 36) {
    const colour = new Color().fromBufferAttribute(aWall, i).getHex();
    if (colour !== 0x4a2f20 && colour !== 0x253440) continue;
    let bottom = Infinity, head = -Infinity, face = -Infinity;
    for (let j = i; j < i + 36; j++) {
      bottom = Math.min(bottom, position.getY(j));
      head = Math.max(head, position.getY(j));
      face = Math.max(face, (position.getX(j) - ax) * dy + (position.getZ(j) + ay) * dx);
    }
    assert(face > .27 && face < .7, 'Opening must clear sills and sit behind piers ' + b.id);
    if (colour === 0x4a2f20) heights.push(head - bottom);
  }
  const leaf = Math.min(...heights);
  console.log(b.id, ...[leaf, top, wallTop].map(v => v.toFixed(3).padStart(10)));
  assert(heights.length === 2 || heights.length === 6, 'Missing door leaves ' + b.id);
  assert(leaf >= 2.1 - 1e-5 && top <= wallTop + 1e-5, 'Entrance outside height limits ' + b.id);
  portals++;
  leaves += heights.length;
}
assert.equal(portals, 22);
assert.equal(leaves, 64);
console.log(`${portals} entrances fit below the eaves. All ${leaves} leaves are at least 2.1 m high.`);
