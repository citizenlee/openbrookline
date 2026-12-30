#!/usr/bin/env node
// Data integrity verification for Open Brookline.
//
//   npm run verify
//
// Checks every baked layer in public/data against schema expectations,
// minimum feature counts, Brookline's boundary, the catalog, and the
// community-correction merge. Exits non-zero on any failure.

import { validateNews } from './lib/news.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHOP_SOURCES } from './lib/shopfronts.mjs';
import { ROOF_SHAPES, FACADE_MATERIALS } from './lib/facades.mjs';
import { loadCorrections, validateCorrection, EDITABLE, layerForId } from './lib/corrections.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const D = path.join(ROOT, 'public', 'data');
const fails = [], warns = [], passes = [];
const ok = (cond, msg, warnOnly = false) => {
  if (cond) passes.push(msg);
  else (warnOnly ? warns : fails).push(msg);
  return cond;
};
const read = (f) => JSON.parse(fs.readFileSync(path.join(D, f), 'utf8'));

// ---------------------------------------------------------------- files
validateNews(read('news.json'), read('boundary.json'));
const FILES = ['news.json', 'parking.json', 'buildings_coarse.json', 'roads_coarse.json', 'meta.json', 'terrain.bin', 'boundary.json', 'buildings.json', 'parcels.json', 'trees.json', 'roads.json', 'landcover.json', 'transit.json', 'places.json', 'tour.json', 'search.json', 'corrections_applied.json', 'catalog.json', 'traffic.json', 'construction.json', 'ground_ortho.jpg', 'objects.json'];
for (const f of FILES) ok(fs.existsSync(path.join(D, f)), `file present: public/data/${f}`);
if (fails.length) finish();

const meta = read('meta.json');
const boundary = read('boundary.json').rings;
const buildings = read('buildings.json').features;
const parcels = read('parcels.json').features;
const treesDoc = read('trees.json');
const trees = treesDoc.features;
const parking = read('parking.json');
const roads = read('roads.json').features;
const blocks = read('buildings_coarse.json');
ok(blocks.data.length === buildings.length * 8 && blocks.data.every(Number.isFinite) &&
  buildings.every((b, i) => {
    const k = i * 8;
    return blocks.types[blocks.data[k + 7]] === b.type && blocks.data[k + 2] > 0 && blocks.data[k + 3] > 0 &&
      blocks.data[k + 5] === Math.round(b.base * 10) / 10 && blocks.data[k + 6] === Math.round(b.h * 10) / 10;
  }), 'Coarse boxes cover every building in source order with matching type, base and height');
const sketch = read('roads_coarse.json');
ok(sketch.length > 0 && sketch.length <= roads.length &&
  sketch.every(line => line.length >= 5 && line.length % 2 === 1 && line[0] > 0 &&
    line.every(v => Number.isFinite(v) && Number.isInteger(v * 2))), 'Coarse road widths and polylines use half-metre units');
const lc = read('landcover.json');
const transit = read('transit.json');
const places = read('places.json');
const tour = read('tour.json');
const search = read('search.json');
const corr = read('corrections_applied.json');
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'layers', 'catalog.json'), 'utf8'));

// ---------------------------------------------------------------- geometry helpers
const ring = boundary[0];
const pts = (flat) => { const o = []; for (let i = 0; i < flat.length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
const B = pts(ring);
function inTown(x, y, buffer = 0) {
  let inside = false;
  for (let i = 0, j = B.length - 1; i < B.length; j = i++) {
    const [xi, yi] = B[i], [xj, yj] = B[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (inside || !buffer) return inside;
  // within buffer metres of the boundary line
  for (let i = 0, j = B.length - 1; i < B.length; j = i++) {
    const [ax, ay] = B[j], [bx, by] = B[i];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
    if (Math.hypot(ax + t * dx - x, ay + t * dy - y) < buffer) return true;
  }
  return false;
}
const R = 6378137, kx = (Math.PI / 180) * R * Math.cos((meta.origin.lat * Math.PI) / 180), ky = (Math.PI / 180) * R;
const toLL = (x, y) => [x / kx + meta.origin.lon, y / ky + meta.origin.lat];
const finite = (...v) => v.every((n) => typeof n === 'number' && Number.isFinite(n));
const share = (arr, fn) => arr.filter(fn).length / Math.max(1, arr.length);

// ---------------------------------------------------------------- street objects
{
  const { features, models } = read('objects.json');
  const entry = catalog.layers.find(l=>l.id==='objects');
  const byId = new Map(features.map(f=>[f.id,f]));
  const paths = new Set(roads.filter(r=>['sidewalk','path','pedestrian'].includes(r.kind)).map(r=>r.id));
  const kinds = ['signal','mailbox','bench','station','hydrant','bin','lamp','rack','picnic','fountain','shelter'];
  ok(models==='illustrative' && entry?.featureCount===features.length && meta.counts.objects===features.length && !!entry.gaps,
    'street objects: illustrative models, catalog and metadata agree');
  ok(byId.size===features.length && features.every(o=>finite(o.x,o.y,o.angle)&&inTown(o.x,o.y,.2)),
    'street objects: unique IDs, finite poses and in-town locations');
  ok(kinds.every(k=>features.some(o=>o.kind===k && o.provenance==='measured')) &&
    features.every(o=>o.provenance==='measured' ?
      kinds.includes(o.kind) && /^osm-(node|way|relation)-[0-9]+$/.test(o.id) &&
      (o.kind!=='signal'||(finite(o.reach)&&o.reach>0)) :
      o.provenance==='illustrative' && (o.kind==='bike' ?
        ['rack','station'].includes(byId.get(o.sourceId)?.kind) :
        ['lamp','person'].includes(o.kind)&&paths.has(o.sourceId))),
    'street objects: mapped furniture has OSM IDs, illustrations reference paths or bike facilities');
  for(const k of ['measured','illustrative']) ok(entry?.breakdown?.[k]===features.filter(o=>o.provenance===k).length,
    'street objects: catalog matches '+k+' count');
  ok(['person','bike','lamp'].every(k=>features.some(o=>o.kind===k&&o.provenance==='illustrative')),
    'street objects: illustrative people, bikes and lamps present');
}

// ---------------------------------------------------------------- boundary / meta
ok(B.length > 100, `boundary has ${B.length} vertices`);
ok(meta.townAreaKm2 > 17 && meta.townAreaKm2 < 18.5, `town area ${meta.townAreaKm2} km² is within 17–18.5 (Brookline ≈ 6.8 sq mi / 17.6 km²)`);
const [clon, clat] = toLL(0, 0);
ok(clat > 42.29 && clat < 42.36 && clon > -71.18 && clon < -71.10, `scene origin ${clat.toFixed(4)}, ${clon.toFixed(4)} lies in Brookline's lat/lon envelope`);

// ---------------------------------------------------------------- minimum counts (real, non-empty data)
const MIN = { buildings: 13000, parcels: 8000, trees: 15000, roads: 2000, sidewalks: 1000, parks: 100, water: 20, greenStops: 14, busStops: 50, search: 15000, neighborhoods: 8 };
const parksN = lc.features.filter((f) => ['park', 'golf', 'cemetery', 'pitch', 'playground', 'wood', 'grass'].includes(f.kind)).length;
const waterN = lc.features.filter((f) => f.kind === 'water' || f.kind === 'wetland').length;
const greenInTown = transit.stations.filter((s) => s.inTown && s.routes.some((r) => r === 'Green-C' || r === 'Green-D'));
const counts = {
  buildings: buildings.length, parcels: parcels.length, trees: trees.length,
  roads: roads.filter((r) => r.kind === 'road').length, sidewalks: roads.filter((r) => r.kind === 'sidewalk').length,
  parks: parksN, water: waterN, greenStops: greenInTown.length, busStops: transit.busStops.length, search: search.length, neighborhoods: places.neighborhoods.length,
};
for (const [k, min] of Object.entries(MIN)) ok(counts[k] >= min, `${k}: ${counts[k].toLocaleString()} ≥ ${min.toLocaleString()}`);
ok(meta.counts.buildings === buildings.length && meta.counts.parcels === parcels.length, 'meta.json counts match layer files');

// ---------------------------------------------------------------- ids
const ids = new Map();
const dup = [];
for (const [layer, arr] of [['buildings', buildings], ['parcels', parcels], ['trees', trees], ['roads', roads], ['parking', parking.features], ['stations', transit.stations], ['busStops', transit.busStops]]) {
  for (const f of arr) {
    if (!f.id) dup.push(`${layer}: missing id`);
    else if (ids.has(f.id)) dup.push(`${f.id} (${layer} & ${ids.get(f.id)})`);
    else ids.set(f.id, layer);
  }
}
ok(dup.length === 0, `feature ids unique across layers (${ids.size.toLocaleString()} ids)${dup.length ? ': ' + dup.slice(0, 5).join(', ') : ''}`);

// ---------------------------------------------------------------- buildings schema
const badB = buildings.filter((b) => !Array.isArray(b.rings) || b.rings[0].length < 6 || !finite(b.h, b.base, b.gnd, b.footprintM2, ...b.c) || b.h <= 0 || b.h > 200 || !['measured', 'estimated', 'verified'].includes(b.hProv) || !b.hSource);
ok(badB.length === 0, `buildings schema valid (${badB.length} bad)${badB.length ? ': ' + badB.slice(0, 3).map((b) => b.id).join(', ') : ''}`);
const bIn = share(buildings, (b) => inTown(b.c[0], b.c[1], 30));
ok(bIn >= 0.995, `buildings inside Brookline (±30 m): ${(bIn * 100).toFixed(2)}%`);
const measured = buildings.filter((b) => b.hProv === 'measured').length;
ok(measured / buildings.length > 0.7, `buildings with measured height: ${measured.toLocaleString()} (${((measured / buildings.length) * 100).toFixed(1)}%)`);
ok(buildings.every((b) => b.hProv !== 'measured' || /BLDGHEIGHT|OSM height/.test(b.hSource)), 'every "measured" height cites a measured source field');
ok(buildings.every((b) => b.hProv !== 'estimated' || /×|Default/.test(b.hSource)), 'every "estimated" height documents its derivation');
const tall = buildings.filter((b) => b.h > 60).map((b) => `${b.address || b.id} ${b.h} m`);
ok(tall.length < 15, `few very tall (>60 m) buildings: ${tall.length} ${tall.slice(0, 4).join('; ')}`, true);

// ---------------------------------------------------------------- parcels
const badP = parcels.filter((p) => !p.rings?.[0]?.[0] || p.rings[0][0].length < 6 || !p.parcelId);
ok(badP.length === 0, `parcels schema valid (${badP.length} bad)`);
ok(parcels.every((p) => !('owner' in p) && !('ownerName' in p) && !('OWNER_NAME' in p)), 'no parcel owner names republished');
const pIn = share(parcels, (p) => { const r = p.rings[0][0]; return inTown(r[0], r[1], 60); });
ok(pIn >= 0.99, `parcels inside Brookline (±60 m): ${(pIn * 100).toFixed(2)}%`);
ok(share(parcels, (p) => p.yearBuilt) > 0.8, `parcels with MassGIS year built: ${parcels.filter((p) => p.yearBuilt).length.toLocaleString()}`);

// ---------------------------------------------------------------- trees
const badT = trees.filter((t) => !finite(t.x, t.y, t.g) || (t.dbh != null && (t.dbh <= 0 || (t.dbh > 120 && !t.dbhSuspect))));
ok(badT.length === 0, `trees schema valid (${badT.length} bad)`);
const tIn = share(trees, (t) => inTown(t.x, t.y, 40));
ok(tIn >= 0.99, `trees inside Brookline (±40 m): ${(tIn * 100).toFixed(2)}%`);
ok(trees.filter((t) => t.dbhSuspect).length < 25, `trees with unusually large DBH (>80 in) flagged for verification: ${trees.filter((t) => t.dbhSuspect).map((t) => `${t.id} (${t.dbh} in)`).join(', ')}`, true);
ok(share(trees.filter((t) => t.src === 'town'), (t) => t.common || t.sci) > 0.95, 'town inventory trees carry species');

// Parking records combine Town inventories and separately tagged OSM curb sides.
const parkEntry = catalog.layers.find(l => l.id === 'parking');
ok(parkEntry?.gaps && parkEntry.featureCount === parking.count && parking.count === parking.features.length,
  'Parking count and coverage caveats match catalog');
const lineValid = c => c.length >= 2 && c.length % 2 === 0 && c.every(Number.isFinite);
ok(parking.features.every(z => z.source && lineValid(z.c) &&
  (z.dataset === 'meters' ? z.c.length === 2 && z.kind === 'metered' : z.c.length >= 4) &&
  (!z.rings || z.rings.every(poly => poly.every(r => r.length >= 8 && lineValid(r)))) &&
  (z.kind !== 'permit' || /permit/i.test(z.regulations)) &&
  (z.dataset !== 'osm' || (z.tag && ['osm_lane','no_parking'].includes(z.kind)))),
  'Parking geometry, source tags and permit provenance');
for (const dataset of ['onstreet','offstreet','lots','meters','osm']) {
  const records = parking.features.filter(z => z.dataset === dataset);
  ok(records.length > 0, 'Parking dataset present: ' + dataset);
  const file = path.join(ROOT, 'data/raw/brookline_parking_' + dataset + '.geojson');
  if (dataset === 'osm' || !fs.existsSync(file)) continue;
  const source = JSON.parse(fs.readFileSync(file,'utf8')).features;
  const byId = new Map(records.map(z => [z.id,z]));
  ok(source.length === records.length && source.every(({properties:p}) => {
    const z = byId.get('parking-' + dataset + '-' + p.OBJECTID);
    return z && z.regulations === p.Regulations && z.inventory === (p.Inventory ?? p.NUM_SPACE);
  }), 'Parking matches original regulations and inventory: ' + dataset);
}

// ---------------------------------------------------------------- roads / landcover / transit
const badR = roads.filter((r) => !r.c || r.c.length < 4 || !finite(r.w) || r.w <= 0 || r.w > 40);
ok(badR.length === 0, `roads schema valid (${badR.length} bad)`);
ok(true, `OSM width tags rejected as right-of-way values: ${roads.filter((r) => r.osmWidthSuspect).length}`);
ok(share(roads, (r) => inTown(r.c[0], r.c[1], 300)) > 0.98, 'roads start inside Brookline (±300 m)');
for (const name of ['Beacon Street', 'Harvard Street', 'Washington Street', 'Boylston Street']) ok(roads.some((r) => r.name === name), `street present: ${name}`);
for (const name of ['Leverett Pond', 'Brookline Reservoir', 'Larz Anderson Park', 'Olmsted Park']) ok(lc.features.some((f) => f.name === name) || places.pois.some((p) => p.name === name), `park/water present: ${name}`, true);
ok(transit.lines.some((l) => l.route === 'Green-C') && transit.lines.some((l) => l.route === 'Green-D'), 'Green Line C and D shapes present');
for (const n of ['Coolidge Corner', 'Washington Square', 'Brookline Village', 'Brookline Hills', 'Reservoir', 'Longwood', 'Beaconsfield']) ok(transit.stations.some((s) => s.name === n), `Green Line stop present: ${n}`);

// ---------------------------------------------------------------- terrain
const tbuf = fs.readFileSync(path.join(D, 'terrain.bin'));
const t = meta.terrain;
ok(tbuf.length === t.w * t.h * 2, `terrain.bin size matches ${t.w}×${t.h} grid`);
ok(t.min > -10 && t.max < 160 && t.max - t.min > 40, `terrain range ${t.min}–${t.max} m is plausible for Brookline's hills`);

// ---------------------------------------------------------------- search & tour
const labels = new Set(search.map((s) => s[0]));
for (const q of ['Coolidge Corner', 'Larz Anderson Park', 'Beacon Street', 'Brookline Village']) ok([...labels].some((l) => l.startsWith(q)), `search index contains "${q}"`);
ok(search.every((s) => finite(s[2], s[3])), 'search entries have coordinates');
ok(tour.length >= 9, `tour has ${tour.length} stops`);
for (const s of tour) {
  ok(inTown(s.x, s.y, 400), `tour stop in/near town: ${s.title}`);
  ok(s.anchoredTo !== 'fallback coordinate', `tour stop anchored to data: ${s.title} → ${s.anchoredTo}`, true);
}

// ---------------------------------------------------------------- v0.2: facades, roofs, aerial, traffic
{
  const FAM = new Set(['decker', 'colonial', 'victorian', 'tudor', 'cape', 'ranch', 'modern', 'apartment', 'commercial', 'civic', 'garage', 'rowhouse', 'shingle', 'outbuilding', 'stucco', 'classical', 'worship']);
  const badF = buildings.filter((b) => !b.fac || !b.roof || !b.fac.m || !/^#[0-9a-f]{6}$/i.test(b.fac.c) || !/^#[0-9a-f]{6}$/i.test(b.roof.c)
    || !['estimated', 'osm', 'verified'].includes(b.fac.mSrc) || !['estimated', 'verified'].includes(b.fac.cSrc) || !b.fac.b
    || !ROOF_SHAPES.includes(b.roof.s) || !FACADE_MATERIALS.includes(b.fac.m) || !['estimated', 'osm', 'verified'].includes(b.roof.sSrc) || !['aerial', 'estimated', 'verified'].includes(b.roof.cSrc));
  ok(badF.length === 0, `every building has facade + roof attributes with provenance (${badF.length} bad)${badF.length ? ': ' + badF.slice(0, 3).map((b) => b.id).join(', ') : ''}`);
  ok(buildings.every((b) => b.fac.mSrc !== 'osm' || b.fac.mBasis), 'facade materials from OSM cite their tag');
  ok(buildings.every((b) => b.roof.sSrc === 'verified' || b.roof.sBasis), 'every roof shape documents its rule or tag');
  ok(buildings.every(({ fac: f, roof: r }) => {
    const w = f.wor, d = r.dome;
    return (f.shop === true ? SHOP_SOURCES.includes(f.shopSrc) : f.shop === undefined && f.shopSrc === undefined)
      && (w === undefined || (w && ['church', 'synagogue', 'other'].includes(w.k)
        && ['dome', 'gable', 'hall', 'modern', 'house'].includes(w.form) && ['osm', 'mhc', 'assessor'].includes(w.src)))
      && (f.fam === 'worship') === ['dome', 'gable', 'hall'].includes(w?.form)
      && (r.rise === undefined || (w?.form === 'gable' && r.s === 'gabled' && r.p === 45 && r.sSrc === 'estimated'
        && Number.isFinite(r.rise) && r.rise > 0 && r.rise <= 8.5))
      && (d === undefined ? w?.form !== 'dome' : d && w?.form === 'dome' && [d.x, d.y].every(Number.isFinite)
        && [d.r, d.drum, d.rise].every(n => Number.isFinite(n) && n > 0) && /^#[0-9a-f]{6}$/i.test(d.c));
  }), 'shopfront sources, worship forms, roof rises and dome dimensions are valid');
  const fams = new Set(buildings.map((b) => b.fac.fam));
  ok([...fams].every((f) => FAM.has(f)), `facade families known: ${[...fams].join(', ')}`, true);
  const aerial = buildings.filter((b) => b.roof.cSrc === 'aerial').length;
  ok(aerial / buildings.length > 0.8, `roof colours sampled from 2025 aerial imagery: ${aerial.toLocaleString()} (${((aerial / buildings.length) * 100).toFixed(1)}%)`);
  const catF = catalog.layers.find((l) => l.id === 'facades');
  const catR = catalog.layers.find((l) => l.id === 'roof-colour');
  ok(catF && catF.featureCount === buildings.length, 'catalog: facades entry matches building count');
  ok(catR && catR.featureCount === aerial, `catalog: roof-colour entry matches aerial count (${catR?.featureCount})`);
  ok(catF && /estimat|illustrat/i.test(JSON.stringify(catF)), 'catalog: facades are labelled estimated / illustrative');
  const jpg = fs.readFileSync(path.join(D, 'ground_ortho.jpg'));
  ok(jpg[0] === 0xff && jpg[1] === 0xd8 && jpg.length > 500000, `ground_ortho.jpg is a JPEG (${(jpg.length / 1e6).toFixed(1)} MB)`);
  ok(!!catalog.layers.find((l) => l.id === 'ground-imagery'), 'catalog: ground-imagery entry present');

  const tr = read('traffic.json');
  const roadIds = new Set(roads.map((r) => r.id));
  const segs = Object.entries(tr.segments);
  ok(tr.massdotSegments >= 1500, `MassDOT traffic inventory segments for Brookline: ${tr.massdotSegments}`);
  ok(segs.every(([id]) => roadIds.has(id)), 'traffic segments key into roads.json');
  ok(segs.every(([, v]) => Array.isArray(v) && v.length === 6 && finite(v[0], v[1], v[5]) && v[0] > 0 && v[5] > 0 && v[5] <= 1), 'traffic segment rows valid [aadt, deriv, year, K, D, share]');
  ok(segs.every(([, v]) => v[1] === -1 || tr.deriv[String(v[1])]), 'every matched AADT cites a MassDOT derivation code');
  const matched = segs.filter(([, v]) => v[1] !== -1).length;
  ok(matched === tr.stats.matched && matched > 500, `OSM ways with matched MassDOT AADT: ${matched}`);
  const P = tr.profiles;
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  ok(Math.abs(sum(P.weekdayHourShare) - 1) < 0.01 && Math.abs(sum(P.weekendHourShare) - 1) < 0.01, 'hourly profiles sum to 1');
  ok(P.dayOfWeek.length === 7 && P.month.length === 12, 'day-of-week and month factors present');
  ok(/estimat/i.test(JSON.stringify(P)) || /estimat/i.test(JSON.stringify(tr.fields)), 'traffic profiles labelled estimated');
  const catT = catalog.layers.find((l) => l.id === 'traffic');
  ok(catT && catT.featureCount === segs.length, `catalog: traffic entry matches (${catT?.featureCount})`);
  for (const k of ['facade_colour', 'roof_colour', 'facade_material', 'roof_shape']) ok(!!EDITABLE.buildings[k], `corrections: buildings.${k} is editable`);
  for (const l of catalog.layers.filter((x) => ['facades', 'roof-colour', 'ground-imagery', 'traffic'].includes(x.id))) ok(!!l.gaps, `catalog entry lists gaps: ${l.id}`);
}

// ---------------------------------------------------------------- catalog
const actual = { news: read('news.json').items.length, parking: parking.features.length, buildings: buildings.length, parcels: parcels.length, trees: trees.length, roads: roads.length, corrections: corr.applied.length };
for (const l of catalog.layers) {
  ok(['id', 'title', 'source', 'sourceUrl', 'license', 'snapshot', 'featureCount', 'provenance'].every((k) => l[k] !== undefined && l[k] !== ''), `catalog entry complete: ${l.id}`);
  if (actual[l.id] != null) ok(l.featureCount === actual[l.id], `catalog featureCount matches data: ${l.id} (${l.featureCount})`);
}
ok(JSON.stringify(read('catalog.json').layers.map((l) => l.id)) === JSON.stringify(catalog.layers.map((l) => l.id)), 'public/data/catalog.json mirrors layers/catalog.json');

// ---------------------------------------------------------------- corrections
const files = loadCorrections(path.join(ROOT, 'corrections'));
const structural = files.flatMap(validateCorrection);
ok(structural.length === 0, `correction files valid (${files.length} corrections)${structural.length ? ': ' + structural.join(' | ') : ''}`);
ok(corr.errors.length === 0, `bake applied corrections without errors${corr.errors.length ? ': ' + corr.errors.join(' | ') : ''}`);
ok(corr.applied.length === files.length, `all ${files.length} corrections applied (${corr.applied.length})`);
const byId = new Map([...buildings, ...parcels, ...trees, ...roads, ...transit.stations, ...transit.busStops, ...places.pois].map((f) => [f.id, f]));
for (const a of corr.applied) {
  const f = byId.get(a.target);
  const layer = layerForId(a.target);
  ok(!!f && f.verified === true, `correction ${a.id}: target ${a.target} flagged verified`);
  if (!f) continue;
  for (const [prop, v] of Object.entries(a.set)) ok(JSON.stringify(f[prop]) === JSON.stringify(v), `correction ${a.id}: ${prop} merged`);
  ok(f.corrections?.some((c) => c.id === a.id), `correction ${a.id}: provenance record attached`);
  ok(Object.keys(f.baseline || {}).length > 0, `correction ${a.id}: baseline value preserved`);
  ok(layer && Object.keys(EDITABLE[layer]).length > 0, `correction ${a.id}: layer ${layer} editable`);
}
// ---------------------------------------------------------------- v0.3: construction signs
{
  const has = fs.existsSync(path.join(D, 'construction.json'));
  ok(has, 'file present: public/data/construction.json');
  if (has) {
    const cons = read('construction.json');
    const S = cons.sites;
    const signs = S.filter((s) => s.tier === 'sign'), permits = S.filter((s) => s.tier === 'permit'), planning = S.filter((s) => s.tier === 'planning');
    ok(signs.length === 12, `construction: 12 primary signs (${signs.length})`);
    ok(permits.length === 117 && permits.every((s) => !s.defaultOn), `construction: 117 routine permit markers, all off by default (${permits.length})`);
    const uc = S.filter((s) => s.label === 'Under construction').map((s) => s.id).sort();
    ok(JSON.stringify(uc) === JSON.stringify(['cons-pierce-school', 'cons-the-bartlett']), `construction: "Under construction" only for Pierce School and The Bartlett (${uc.join(', ')})`);
    ok(S.filter((s) => s.status === 'active permit').every((s) => s.label === 'Building permit issued'), 'construction: every active permit says "Building permit issued"');
    const w = S.find((s) => s.id === 'cons-waldo-durgin');
    ok(!!w && w.tier === 'planning' && w.defaultOn && w.label !== 'Under construction' && /not confirmed/i.test(w.headline || '') && /143 apartments/.test(w.headline || ''), 'construction: Waldo–Durgin (behind Los Amigos) is a default-on cleared-site sign, not "under construction"');
    ok(!!w && w.source?.url && w.more.length >= 3, 'construction: Waldo–Durgin card carries its sources');
    ok(planning.filter((s) => !s.defaultOn).map((s) => s.id).sort().join() === 'cons-1299-beacon,cons-26-pleasant', 'construction: 26 Pleasant and 1299 Beacon on the optional proposals layer');
    ok(!S.some((s) => s.id === 'cons-eleven80'), 'construction: Eleven80 (status unknown, occupancy issued) not shown');
    ok(S.every((s) => s.source?.url && /^https:\/\//.test(s.source.url) && /^\d{4}-\d{2}-\d{2}$/.test(s.checked) && (s.description || '').length > 5), 'construction: every site has a source link, checked date and description');
    const PERSONAL = /applicant|contractor|owner|phone|email|contact|unit_number|licen[cs]ee/i;
    ok(S.every((s) => !Object.keys(s).some((k) => PERSONAL.test(k)) && !s.more.some((m) => Object.keys(m).some((k) => PERSONAL.test(k)))), 'construction: no applicant, contractor or contact fields');
    ok(S.filter((s) => !inTown(s.x, s.y, 300)).length === 0, 'construction: every sign is in Brookline');
    ok(S.every((s) => Number.isFinite(s.g) && s.g > 0), 'construction: ground elevation sampled for every sign');
    const ce = catalog.layers.find((l) => l.id === 'construction');
    ok(!!ce && ['source', 'sourceUrl', 'license', 'snapshot', 'featureCount', 'provenance', 'gaps'].every((k) => ce[k] != null && ce[k] !== ''), 'catalog: construction entry complete');
    ok(fs.existsSync(path.join(ROOT, 'data', 'construction', 'construction_sites.json')) && fs.existsSync(path.join(ROOT, 'data', 'construction', 'SOURCES.md')), 'construction: source snapshot and SOURCES.md kept in data/construction/');
  }
}

// ---------------------------------------------------------------- v0.3: fixed defects (bike lanes, traffic, regressions)
{
  const { bikeLanes } = await import('../src/bikelane.ts');
  const beacon = roads.find((r) => r.id === 'osm-way-8814040');
  ok(beacon && beacon.bikeR === 'buffered' && !beacon.bikeL && beacon.oneway, 'bike: Beacon St (osm-way-8814040) keeps its right-side buffered lane tag');
  const bl = beacon ? bikeLanes(beacon) : [];
  ok(bl.length === 1 && bl[0].centre < 0 && bl[0].dir === 1, `bike: Beacon St lane drawn on the right of traffic (centre ${bl[0]?.centre?.toFixed(2)} m)`);
  const withLane = roads.filter((r) => r.kind === 'road' && r.bikeKind);
  ok(withLane.every((r) => r.bikeL || r.bikeR), `bike: every street with a bike facility has a side (${withLane.length})`);
  const bad = roads.filter((r) => bikeLanes(r).some((l) => Math.abs(l.centre) + l.half > r.w / 2 + 0.01));
  ok(bad.length === 0, `bike: every bike lane lies inside its street (${bad.length} outside)`);
  // directional tags survive oneway=-1 reversal (needs the raw OSM cache)
  const rawHw = path.join(ROOT, 'data', 'raw', 'osm_highways.json');
  if (fs.existsSync(rawHw)) {
    const rawById = new Map(JSON.parse(fs.readFileSync(rawHw, 'utf8')).elements.map((e) => [`osm-way-${e.id}`, e.tags || {}]));
    let checked = 0, wrong = 0;
    for (const r of roads) {
      const t = rawById.get(r.id);
      if (!t || r.kind !== 'road') continue;
      const L = t['cycleway:left'], R = t['cycleway:right'];
      const real = (v) => v && !['no', 'separate'].includes(v) && /lane|track/.test(v);
      if (!real(L) === !real(R)) continue; // only one side tagged
      checked++;
      const rev = t.oneway === '-1';
      const expectLeft = !!real(L) !== rev;
      if (expectLeft ? !r.bikeL : !r.bikeR) wrong++;
    }
    ok(wrong === 0, `bike: single-side cycleway tags land on the correct side, including oneway=-1 (${checked} checked, ${wrong} wrong)`);
  } else ok(true, 'bike: raw OSM cache absent, side check skipped', true);
  const traffic = read('traffic.json');
  const beaconWays = roads.filter((r) => r.kind === 'road' && r.name === 'Beacon Street' && r.oneway);
  const divided = beaconWays.filter((r) => traffic.segments[r.id]?.[5] === 0.5);
  const dm = divided.filter((r) => traffic.segments[r.id][1] !== -1);
  ok(divided.length > 30 && dm.length / divided.length > 0.95, `traffic: divided Beacon St carriageways matched to MassDOT (${dm.length}/${divided.length})`);
  ok(traffic.massdotDerivation['1']?.count === 5 && typeof traffic.stats.byDeriv['1'] === 'number', `traffic: actual-count MassDOT source segments (${traffic.massdotDerivation['1']?.count}) and matched OSM ways (${traffic.stats.byDeriv['1']}) both recorded`);
  const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const trafficTs = src('src/traffic.ts'), mainTs = src('src/main.ts'), bldTs = src('src/buildings.ts'), rideTs = src('src/ride.ts'), atmTs = src('src/atmosphere.ts');
  ok(/source segments are actual counts/.test(trafficTs), 'traffic: readout labels MassDOT source segments vs matched OSM ways');
  ok(/this\.expected = this\.baseExpected \* this\.factor\(\)/.test(trafficTs), 'traffic: hour/weekday/month factor applied every update (no stale cache)');
  ok(/setSun: \([^)]*\) => \{[^}]*setSeason\(s\)/.test(mainTs), 'regression: window.ob.setSun routes through the season logic (month and day)');
  ok(/h\.set\('view'/.test(mainTs) && /h\.set\('time'/.test(mainTs) && /h\.set\('dow'/.test(mainTs) && /h\.set\('look'/.test(mainTs) && /h\.set\('quality'/.test(mainTs), 'regression: deep links keep view, time, month, dow, look and quality');
  ok(/down = \[0, -1, 0\]/.test(bldTs), 'facades: porch floors and roofs have bottom faces');
  ok(/fp\.at\(x, y\) === bi\) \{\s*const zTop/.test(bldTs), 'facades: chimneys placed inside their footprint');
  ok(/ch\.clutter\.visible = d </.test(bldTs), 'facades: roof clutter distance-culled per chunk');
  ok(/VIS\(fw\.y, 0\.077\)/.test(bldTs) && /VIS\(fw\.y, 0\.13\)/.test(bldTs), 'facades: brick courses and clapboard fade by per-axis pixel size');
  ok(/WRONG_WAY_ALLOWANCE/.test(rideTs) && /this\.falling = true/.test(rideTs) && /No street or path within reach|never allow free driving/.test(rideTs), 'ride: wrong-way limit, roof-edge falling and no free driving off the network');
  ok(/UnrealBloomPass\(.*,\s*1\.2\);/.test(atmTs), 'realism: bloom threshold above 1 (sunlit paint does not bloom)');
  const bcat = catalog.layers.find((l) => l.id === 'buildings');
  ok(bcat && !/Roofs rendered flat/.test(bcat.gaps), 'catalog: stale "Roofs rendered flat" gap removed');
  ok(/dow=0[^\n]*Monday/.test(src('README.md')) && !/0 = Sunday/.test(src('README.md')), 'docs: README weekday numbering matches the code (0 = Monday)');
}

for (const c of files) if (c.photo && c.photo.startsWith('evidence/')) ok(fs.existsSync(path.join(ROOT, c.photo)), `evidence photo exists: ${c.photo}`);
for (const c of files) if (c.evidence) ok(fs.existsSync(path.join(ROOT, c.evidence)), `evidence record exists: ${c.evidence}`);

finish();

function finish() {
  console.log('Open Brookline · data integrity check\n');
  if (typeof counts !== 'undefined') {
    console.log('Feature counts');
    const c = meta.counts;
    const rows = [
      ['Buildings (Town GIS footprints)', c.buildings], ['  with measured height', c.buildingsMeasuredHeight], ['  with estimated height', c.buildingsEstimatedHeight], ['  community-verified', c.buildingsVerified],
      ['Parcels (Town GIS + MassGIS L3)', c.parcels], ['Address points (Town GIS)', c.addressPoints], ['Unique searchable addresses', c.uniqueSearchAddresses],
      ['Trees (Town inventory)', c.treesTownInventory], ['Trees (OSM-only)', c.treesOsmOnly],
      ['Parking records', parking.count], ['Street ways (OSM)', c.roads], ['Named streets', c.namedStreets], ['Sidewalk ways', c.sidewalks], ['Crosswalk ways', c.crossings], ['Paths & steps', c.paths], ['Cycleways', c.cycleways], ['Streets with bike lanes', c.roadsWithBikeFacility],
      ['Parks & open space polygons', c.parksAndOpenSpace], ['Water & wetland polygons', c.waterBodies], ['Waterways', c.waterways],
      ['Green Line stops in town (C/D)', c.greenLineStopsInTown], ['Bus stops in town', c.busStopsInTown], ['Bus routes (OSM)', c.busRoutes],
      ['Neighbourhood labels', c.neighborhoods], ['Points of interest', c.pois], ['MHC historic inventory records', c.historicResources], ['Storefront survey points', c.storefronts],
      ['Search index entries', c.searchEntries], ['Corrections applied', c.corrections],
    ];
    for (const [k, v] of rows) console.log(`  ${k.padEnd(34)} ${String(v?.toLocaleString?.() ?? v).padStart(8)}`);
    console.log('');
  }
  for (const w of warns) console.log(`  ⚠ ${w}`);
  for (const f of fails) console.log(`  ✗ ${f}`);
  console.log(`\n${passes.length} checks passed, ${warns.length} warnings, ${fails.length} failures.`);
  process.exit(fails.length ? 1 : 0);
}
