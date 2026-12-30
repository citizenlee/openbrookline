#!/usr/bin/env node
// Bake cached raw public data (data/raw/) into compact viewer layers
// (public/data/), apply community corrections, and write layers/catalog.json.
//
//   node scripts/build_layers.mjs
//
// Coordinates in public/data are metres on a local tangent plane around
// ORIGIN (see scripts/lib/geo.mjs): [x east, y north], rounded to 0.1 m.

import { streetObjects } from './lib/street_objects.mjs';
import { newsCatalogEntry } from './lib/news.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { ROOT, RAW, readJSON, writeJSON } from './lib/fetchers.mjs';
import {
  BBOX, ORIGIN, OSM_RELATION, project, unproject, ringArea, ringCentroid, pointInRing, pointInPolygon,
  simplify, stitchRings, tileXToLon, tileYToLat, lonToTileX, latToTileY,
} from './lib/geo.mjs';
import { shopEvidence } from './lib/shopfronts.mjs';
import { DOMES, worshipEvidence } from './lib/worship.mjs';
import { describeBuilding } from './lib/facades.mjs';
import { matchTraffic, PROFILES, CLASS_DEFAULT, DERIV } from './lib/traffic.mjs';
import { loadCorrections, applyCorrections } from './lib/corrections.mjs';

const OUT = path.join(ROOT, 'public', 'data');
fs.mkdirSync(OUT, { recursive: true });
const raw = (f) => readJSON(path.join(RAW, f));
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const clean = (s) => (typeof s === 'string' ? s.trim() : s) || undefined;
const titleCase = (s) =>
  s ? s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Of|And|The)\b/g, (m) => m.toLowerCase()).replace(/^./, (m) => m.toUpperCase()) : s;
const FT = 0.3048;
const SQFT = 0.09290304;
const fetchedDate = (fc) => (fc._source?.fetched || new Date().toISOString()).slice(0, 10);
const catalog = [];
const counts = {};

function flat(ring) {
  const out = [];
  for (const [x, y] of ring) out.push(r1(x), r1(y));
  return out;
}
function projRing(ring) {
  return ring.map(([lon, lat]) => project(lon, lat));
}
function stripClosing(ring) {
  if (ring.length > 1) {
    const a = ring[0], b = ring[ring.length - 1];
    if (Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9) return ring.slice(0, -1);
  }
  return ring;
}
/** GeoJSON Polygon/MultiPolygon -> array of polygons, each [outer, ...holes] in local metres, open rings. */
function geomPolys(g) {
  if (!g) return [];
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return polys.map((p) => p.map((r) => stripClosing(projRing(r))).filter((r) => r.length >= 3)).filter((p) => p.length);
}

// ---------------------------------------------------------------- spatial index
class Grid {
  constructor(cell = 100) { this.cell = cell; this.m = new Map(); }
  key(i, j) { return i * 100003 + j; }
  insertBBox(idx, minx, miny, maxx, maxy) {
    const c = this.cell;
    for (let i = Math.floor(minx / c); i <= Math.floor(maxx / c); i++)
      for (let j = Math.floor(miny / c); j <= Math.floor(maxy / c); j++) {
        const k = this.key(i, j);
        if (!this.m.has(k)) this.m.set(k, []);
        this.m.get(k).push(idx);
      }
  }
  insertPoint(idx, x, y) { this.insertBBox(idx, x, y, x, y); }
  query(x, y, r = 0) {
    const c = this.cell, out = new Set();
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) for (const v of this.m.get(this.key(i, j)) || []) out.add(v);
    return [...out];
  }
}
const bboxOf = (ring) => {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of ring) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
  return [a, b, c, d];
};

// ---------------------------------------------------------------- town boundary
console.log('Boundary');
const bRel = raw('osm_boundary.json').elements[0];
const outerSegs = bRel.members.filter((m) => m.type === 'way' && m.role === 'outer').map((m) => m.geometry.map((p) => [p.lon, p.lat]));
const boundaryLL = stitchRings(outerSegs).sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)));
const boundary = boundaryLL.map((r) => stripClosing(projRing(r)));
const boundaryRing = boundary[0];
const inTown = (x, y) => boundary.some((r) => pointInRing([x, y], r));
const townAreaKm2 = boundary.reduce((s, r) => s + Math.abs(ringArea(r)), 0) / 1e6;
writeJSON(path.join(OUT, 'boundary.json'), { source: `OSM relation ${OSM_RELATION}`, rings: boundary.map(flat) });
console.log(`  rings ${boundary.length}, area ${townAreaKm2.toFixed(2)} km²`);
catalog.push({
  id: 'boundary', title: 'Town of Brookline boundary', file: 'public/data/boundary.json', group: 'Context',
  source: 'OpenStreetMap', sourceUrl: `https://www.openstreetmap.org/relation/${OSM_RELATION}`, license: 'ODbL-1.0',
  snapshot: fetchedDate(raw('osm_boundary.json')._source ? { _source: raw('osm_boundary.json')._source } : {}),
  featureCount: boundary.length, provenance: 'measured',
  notes: `Outer ring area ${townAreaKm2.toFixed(2)} km². Used for clipping and the "inside Brookline" integrity check.`,
  gaps: 'OSM municipal boundary; not a surveyed legal boundary.',
});

// ---------------------------------------------------------------- terrain
console.log('Terrain');
const tIndex = readJSON(path.join(RAW, 'terrain', 'index.json'));
const tiles = new Map();
for (const [x, y] of tIndex.tiles) {
  const png = PNG.sync.read(fs.readFileSync(path.join(RAW, 'terrain', `terrarium_${tIndex.z}_${x}_${y}.png`)));
  tiles.set(`${x},${y}`, png);
}
function elevPixel(px, py) {
  const tx = Math.floor(px / 256), ty = Math.floor(py / 256);
  const t = tiles.get(`${tx},${ty}`);
  if (!t) return NaN;
  const ix = Math.min(255, Math.max(0, Math.floor(px - tx * 256)));
  const iy = Math.min(255, Math.max(0, Math.floor(py - ty * 256)));
  const o = (iy * t.width + ix) * 4;
  return t.data[o] * 256 + t.data[o + 1] + t.data[o + 2] / 256 - 32768;
}
function elevLL(lon, lat) {
  const px = lonToTileX(lon, tIndex.z) * 256 - 0.5, py = latToTileY(lat, tIndex.z) * 256 - 0.5;
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const a = elevPixel(x0, y0), b = elevPixel(x0 + 1, y0), c = elevPixel(x0, y0 + 1), d = elevPixel(x0 + 1, y0 + 1);
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}
const TCELL = 10;
const [tx0, ty0] = project(BBOX.west, BBOX.south);
const [tx1, ty1] = project(BBOX.east, BBOX.north);
const gx0 = Math.floor(tx0 / TCELL) * TCELL, gy0 = Math.floor(ty0 / TCELL) * TCELL;
const GW = Math.ceil((tx1 - gx0) / TCELL) + 1, GH = Math.ceil((ty1 - gy0) / TCELL) + 1;
const terr = new Int16Array(GW * GH);
let tmin = Infinity, tmax = -Infinity;
for (let j = 0; j < GH; j++)
  for (let i = 0; i < GW; i++) {
    const [lon, lat] = unproject(gx0 + i * TCELL, gy0 + j * TCELL);
    let e = elevLL(lon, lat);
    if (!Number.isFinite(e)) e = 0;
    terr[j * GW + i] = Math.round(e * 10);
    if (e < tmin) tmin = e;
    if (e > tmax) tmax = e;
  }
fs.writeFileSync(path.join(OUT, 'terrain.bin'), Buffer.from(terr.buffer));
function ground(x, y) {
  const fx = (x - gx0) / TCELL, fy = (y - gy0) / TCELL;
  const i = Math.max(0, Math.min(GW - 2, Math.floor(fx))), j = Math.max(0, Math.min(GH - 2, Math.floor(fy)));
  const u = Math.max(0, Math.min(1, fx - i)), v = Math.max(0, Math.min(1, fy - j));
  const g = (a, b) => terr[b * GW + a] / 10;
  return g(i, j) * (1 - u) * (1 - v) + g(i + 1, j) * u * (1 - v) + g(i, j + 1) * (1 - u) * v + g(i + 1, j + 1) * u * v;
}
console.log(`  grid ${GW}x${GH} @ ${TCELL} m, elevation ${tmin.toFixed(1)}–${tmax.toFixed(1)} m`);
const terrainMeta = { file: 'terrain.bin', format: 'int16-le decimetres, row-major from south-west', cell: TCELL, x0: gx0, y0: gy0, w: GW, h: GH, min: r1(tmin), max: r1(tmax) };
catalog.push({
  id: 'terrain', title: 'Terrain elevation', file: 'public/data/terrain.bin', group: 'Context',
  source: 'AWS Open Data Terrain Tiles (Mapzen terrarium encoding); US coverage derived from USGS 3DEP/NED',
  sourceUrl: tIndex.url, license: 'Public domain (USGS 3DEP); see https://github.com/tilezen/joerd/blob/master/docs/attribution.md',
  snapshot: tIndex.fetched.slice(0, 10), featureCount: GW * GH, provenance: 'measured',
  notes: `Resampled from z${tIndex.z} tiles (~7 m/px) to a ${TCELL} m grid in metres above sea level. Range ${tmin.toFixed(1)}–${tmax.toFixed(1)} m.`,
  gaps: 'Bare-earth model at ~7–10 m resolution: retaining walls, embankments and small knolls are smoothed. Not LiDAR roof detail.',
});

// ---------------------------------------------------------------- parcels
console.log('Parcels');
const parcelsFC = raw('brookline_parcels.geojson');
const l3 = raw('massgis_l3_parcels_brookline_attrs.json');
const l3ByLoc = new Map();
for (const f of l3.features) {
  const p = f.properties;
  if (!p.LOC_ID) continue;
  if (!l3ByLoc.has(p.LOC_ID)) l3ByLoc.set(p.LOC_ID, []);
  l3ByLoc.get(p.LOC_ID).push(p);
}
function summariseL3(rows) {
  if (!rows?.length) return {};
  const years = rows.map((r) => r.YEAR_BUILT).filter((y) => y && y > 1600 && y < 2100);
  const styles = {};
  for (const r of rows) if (clean(r.STYLE)) styles[r.STYLE.trim()] = (styles[r.STYLE.trim()] || 0) + 1;
  const stories = rows.map((r) => parseFloat(r.STORIES)).filter((s) => s > 0 && s < 40);
  const units = rows.reduce((s, r) => s + (r.UNITS || 0), 0);
  const zoning = rows.map((r) => clean(r.ZONING)).find(Boolean);
  return {
    yearBuilt: years.length ? Math.min(...years) : undefined,
    style: Object.entries(styles).sort((a, b) => b[1] - a[1])[0]?.[0],
    assessorStories: stories.length ? Math.max(...stories) : undefined,
    units: units || undefined,
    zoning,
    assessorRecords: rows.length,
    fy: rows.find((r) => r.FY)?.FY,
  };
}
const parcels = [];
const parcelGrid = new Grid(80);
const parcelPolys = [];
for (const f of parcelsFC.features) {
  const p = f.properties;
  const polys = geomPolys(f.geometry);
  if (!polys.length) continue;
  const l3s = summariseL3(l3ByLoc.get(p.LOC_ID));
  const addr = [p.PAR_ADD_NO_1 || '', clean(p.PAR_ADD_NO_2) ? `-${p.PAR_ADD_NO_2.trim()}` : '', ' ', clean(p.PAR_ADD_ST_1) || ''].join('').trim();
  const id = `parcel-${(p.PARCEL_ID || String(p.OBJECTID)).replace(/\s+/g, '-')}`;
  const idx = parcels.length;
  const rec = {
    id,
    rings: polys.map((poly) => poly.map(flat)),
    parcelId: p.PARCEL_ID,
    address: addr ? titleCase(addr) : undefined,
    classCode: p.CLASS_CODE,
    classDesc: clean(p.CLASS_CODE_DESC),
    assessorNbhd: clean(p.N_CODE_DESC),
    landAreaSqft: p.TOT_LND_AREA || undefined,
    finishedAreaSqft: p.TOT_FIN_AREA || undefined,
    landValue: p.LAND_VALUE || undefined,
    buildingValue: p.BLDG_VALUE || undefined,
    totalValue: p.TOT_VALUE || undefined,
    locId: p.LOC_ID,
    ...l3s,
  };
  parcels.push(rec);
  parcelPolys.push(polys);
  for (const poly of polys) parcelGrid.insertBBox(idx, ...bboxOf(poly[0]));
}
// duplicate PARCEL_IDs get a suffix so feature ids stay unique
{
  const seen = new Map();
  for (const p of parcels) {
    const n = seen.get(p.id) || 0;
    seen.set(p.id, n + 1);
    if (n) p.id = `${p.id}-${n + 1}`;
  }
}
function parcelAt(x, y) {
  for (const i of parcelGrid.query(x, y)) if (parcelPolys[i].some((poly) => pointInPolygon([x, y], poly))) return i;
  return -1;
}
console.log(`  ${parcels.length} parcels, ${parcels.filter((p) => p.yearBuilt).length} with MassGIS year built`);

// ---------------------------------------------------------------- auxiliary point layers for building joins
const mhcFC = raw('massgis_mhc_inventory_brookline.geojson');
const mhc = mhcFC.features
  .filter((f) => f.geometry)
  .map((f) => {
    const p = f.properties;
    const [x, y] = project(...f.geometry.coordinates);
    return {
      x, y,
      mhcId: clean(p.MHCN),
      historicName: clean(p.HISTORIC_N),
      commonName: clean(p.COMMON_NAM),
      address: clean(p.ADDRESS),
      built: clean(p.CONSTRUCTI),
      style: clean(p.ARCHITECTU)?.replace(/;\s*$/, ''),
      maker: clean(p.MAKER)?.replace(/;\s*$/, ''),
      use: clean(p.USE_TYPE)?.replace(/;\s*$/, ''),
      significance: clean(p.SIGNIFICAN)?.replace(/;\s*$/, ''),
      designation: clean(p.DESIGNATIO),
      legend: clean(p.LEGEND),
      demolished: clean(p.DEMOLISHED),
      type: clean(p.TYPE),
    };
  });
const mhcGrid = new Grid(60);
mhc.forEach((m, i) => mhcGrid.insertPoint(i, m.x, m.y));
// address fallback for MHC records whose point falls just outside the footprint
const STREET_ABBR = { STREET: 'ST', AVENUE: 'AVE', ROAD: 'RD', TERRACE: 'TER', PLACE: 'PL', PARKWAY: 'PKWY', COURT: 'CT', LANE: 'LN', SQUARE: 'SQ', CIRCLE: 'CIR', DRIVE: 'DR', BOULEVARD: 'BLVD', PATH: 'PATH', WAY: 'WAY', ROW: 'ROW', HIGHWAY: 'HWY' };
function normStreet(s) {
  return String(s || '').toUpperCase().replace(/[.,]/g, '').split(/\s+/).map((w) => STREET_ABBR[w] || w).join(' ').trim();
}
function parseAddr(a) {
  const m = String(a || '').trim().match(/^(\d+)[A-Z]?(?:\s*-\s*(\d+)[A-Z]?)?\s+(.+)$/i);
  if (!m) return null;
  return { from: +m[1], to: m[2] ? +m[2] : +m[1], street: normStreet(m[3]) };
}
const mhcByStreet = new Map();
mhc.forEach((m, i) => {
  if (m.type === 'Area' || m.type === 'Object' || m.type === 'Structure') return;
  for (const part of String(m.address || '').split(/;|,/)) {
    const a = parseAddr(part);
    if (!a) continue;
    if (!mhcByStreet.has(a.street)) mhcByStreet.set(a.street, []);
    mhcByStreet.get(a.street).push({ ...a, i });
  }
});
function mhcByAddress(addr, cx, cy) {
  const a = parseAddr(addr);
  if (!a) return [];
  return (mhcByStreet.get(a.street) || [])
    .filter((r) => a.from >= r.from && a.from <= r.to && Math.hypot(mhc[r.i].x - cx, mhc[r.i].y - cy) < 120)
    .map((r) => mhc[r.i]);
}

const osmBT = raw('osm_building_tags.json').elements.filter((e) => e.center);
const osmB = osmBT.map((e) => {
  const [x, y] = project(e.center.lon, e.center.lat);
  const t = e.tags;
  return { x, y, osmId: `${e.type}/${e.id}`, name: t.name, levels: t['building:levels'] ? parseFloat(t['building:levels']) : undefined, height: t.height ? parseFloat(t.height) : undefined, roof: t['roof:shape'], material: t['building:material'], building: t.building };
});
const osmBGrid = new Grid(60);
osmB.forEach((m, i) => osmBGrid.insertPoint(i, m.x, m.y));

const storeFC = raw('brookline_storefronts.geojson');
const stores = storeFC.features.filter((f) => f.geometry).map((f) => {
  const p = f.properties;
  const [x, y] = project(...f.geometry.coordinates);
  return { x, y, name: clean(p.BusinessName), status: clean(p.ActiveorVacant), type: clean(p.BusinessType), area: clean(p.CommercialArea), address: clean(p.Address) };
});
const storeGrid = new Grid(60);
stores.forEach((m, i) => storeGrid.insertPoint(i, m.x, m.y));

// ---------------------------------------------------------------- buildings
console.log('Buildings');
const bFC = raw('brookline_buildings.geojson');
const M_PER_STORY = 3.96; // median BLDGHEIGHT/NUMSTORIES across 10,389 town footprints with both values
const buildings = [];
const usedIds = new Set();
const hCounts = { townHeight: 0, townStories: 0, osmHeight: 0, osmLevels: 0, assessorStories: 0, typeDefault: 0 };
for (const f of bFC.features) {
  const p = f.properties;
  const polys = geomPolys(f.geometry);
  if (!polys.length) continue;
  const poly = polys.sort((a, b) => Math.abs(ringArea(b[0])) - Math.abs(ringArea(a[0])))[0];
  const outer = poly[0];
  const area = Math.abs(ringArea(outer)) - poly.slice(1).reduce((s, h) => s + Math.abs(ringArea(h)), 0);
  if (area < 4) continue;
  const [cx, cy] = ringCentroid(outer);
  const inside = (pt) => pointInPolygon(pt, poly);
  const near = (grid, list) => grid.query(cx, cy, 80).map((i) => list[i]).filter((m) => inside([m.x, m.y]));
  let mh = near(mhcGrid, mhc).filter((m) => m.type !== 'Area');
  let mhcJoin = 'point-in-footprint';
  if (!mh.length) { mh = mhcByAddress(clean(p.ADDRESSFUL) || clean(p.ADDRESS), cx, cy); mhcJoin = 'address match'; }
  const ob = near(osmBGrid, osmB);
  const sf = near(storeGrid, stores);
  const pIdx = parcelAt(...(inside([cx, cy]) ? [cx, cy] : outer[0]));
  const parcel = pIdx >= 0 ? parcels[pIdx] : undefined;

  // ground: sample terrain at vertices
  const gs = outer.map(([x, y]) => ground(x, y)).sort((a, b) => a - b);
  const gMin = gs[0], gMed = gs[Math.floor(gs.length / 2)];

  // height with explicit provenance
  const type = clean(p.TYPE)?.replace(/\s+/g, '') || 'BLDG';
  let height, hSource, hProv;
  const osmH = ob.find((o) => o.height > 0)?.height;
  const osmL = ob.find((o) => o.levels > 0)?.levels;
  if (p.BLDGHEIGHT > 0) { height = p.BLDGHEIGHT * FT; hSource = 'Town of Brookline GIS BLDGHEIGHT (ft)'; hProv = 'measured'; hCounts.townHeight++; }
  else if (osmH) { height = osmH; hSource = 'OpenStreetMap height tag'; hProv = 'measured'; hCounts.osmHeight++; }
  else if (p.NUMSTORIES > 0) { height = p.NUMSTORIES * M_PER_STORY; hSource = `Town GIS NUMSTORIES (${p.NUMSTORIES}) × ${M_PER_STORY} m/storey`; hProv = 'estimated'; hCounts.townStories++; }
  else if (osmL) { height = osmL * M_PER_STORY; hSource = `OSM building:levels (${osmL}) × ${M_PER_STORY} m/storey`; hProv = 'estimated'; hCounts.osmLevels++; }
  else if (parcel?.assessorStories && type === 'BLDG') { height = parcel.assessorStories * M_PER_STORY; hSource = `MassGIS assessor STORIES (${parcel.assessorStories}) × ${M_PER_STORY} m/storey`; hProv = 'estimated'; hCounts.assessorStories++; }
  else { height = type === 'OUTBLDG' ? 3.5 : type === 'OVHD-WALKWAY' ? 4 : 7.9; hSource = `Default for ${type} (no height or storey data)`; hProv = 'estimated'; hCounts.typeDefault++; }
  height = Math.max(2.5, Math.min(height, 160));

  let id = `bldg-${String(p.GlobalID || p.OBJECTID).replace(/[{}]/g, '').slice(0, 8).toLowerCase()}`;
  if (usedIds.has(id)) id = `bldg-${String(p.GlobalID).replace(/[{}]/g, '').toLowerCase()}`;
  usedIds.add(id);

  const mhcBest = mh.sort((a, b) => (b.historicName ? 1 : 0) - (a.historicName ? 1 : 0))[0];
  const name = clean(p.NAME) ? titleCase(p.NAME.trim()) : ob.find((o) => o.name)?.name || mhcBest?.historicName || mhcBest?.commonName;
  buildings.push({
    id,
    rings: poly.map(flat),
    h: r1(height),
    hProv,
    hSource,
    base: r1(gMin),
    gnd: r1(gMed),
    type,
    use: clean(p.FEATURECOD),
    name,
    nameSource: clean(p.NAME) ? 'town' : ob.find((o) => o.name) ? 'osm' : mhcBest?.historicName || mhcBest?.commonName ? 'mhc' : undefined,
    address: clean(p.ADDRESSFUL) ? titleCase(p.ADDRESSFUL.trim()) : clean(p.ADDRESS) ? titleCase(p.ADDRESS.trim()) : parcel?.address,
    zip: clean(p.ZIPCODE),
    stories: p.NUMSTORIES || undefined,
    heightFt: p.BLDGHEIGHT || undefined,
    footprintM2: r1(area),
    townFeatureId: clean(p.FEATUREID),
    townEdited: p.last_edi_1 ? new Date(p.last_edi_1).toISOString().slice(0, 10) : undefined,
    parcel: parcel?.id,
    parcelClass: parcel?.classDesc,
    yearBuilt: parcel?.yearBuilt,
    style: parcel?.style,
    zoning: parcel?.zoning,
    units: parcel?.units,
    mhc: mhcBest ? { id: mhcBest.mhcId, name: mhcBest.historicName || mhcBest.commonName, built: mhcBest.built, style: mhcBest.style, maker: mhcBest.maker, use: mhcBest.use, designation: mhcBest.designation, legend: mhcBest.legend, join: mhcJoin } : undefined,
    osm: ob.length ? { id: ob[0].osmId, name: ob[0].name, levels: ob[0].levels, roof: ob[0].roof, material: ob[0].material } : undefined,
    storefronts: sf.length ? sf.map((s) => ({ name: s.name, status: s.status, type: s.type })) : undefined,
    c: [r1(cx), r1(cy)],
  });
}
console.log(`  ${buildings.length} buildings`, hCounts);

// ---------------------------------------------------------------- trees
console.log('Trees');
const COND = ['Excellent', 'Good', 'Fair', 'Poor', 'Dead'];
const LOCN = { 1: 'Tree pit', 2: 'Tree lawn', 3: 'Median', 4: 'Natural area' };
const treeFC = raw('brookline_trees.geojson');
const trees = [];
const treeGrid = new Grid(20);
const seenTreeIds = new Set();
for (const f of treeFC.features) {
  const p = f.properties;
  if (!f.geometry || p.IsStump === 1) continue;
  const [x, y] = project(...f.geometry.coordinates);
  let id = `tree-${p.ID || p.OBJECTID}`;
  if (seenTreeIds.has(id)) id = `tree-${p.ID}-o${p.OBJECTID}`;
  seenTreeIds.add(id);
  trees.push({
    id, x: r1(x), y: r1(y), g: r1(ground(x, y)),
    dbh: p.DBH || undefined,
    dbhSuspect: p.DBH > 80 || undefined, // >80 in DBH is exceptional (>300 in is surely a typo); kept as recorded, flagged for verification
    common: clean(p.CommonName),
    sci: clean(p.ScientificName),
    genus: clean(p.Genus),
    planted: p.YR_PLANT || undefined,
    condition: COND[p.CONDITION],
    site: LOCN[p.LOCATION],
    park: p.PARKTREE === 1 || undefined,
    wires: p.OV_WIRE === 1 || undefined,
    address: [p.STRNUM || clean(p.ADDRESS), clean(p.STREETNAME)].filter(Boolean).join(' ') ? titleCase([p.STRNUM || clean(p.ADDRESS), clean(p.STREETNAME)].filter(Boolean).join(' ')) : undefined,
    src: 'town',
  });
  treeGrid.insertPoint(trees.length - 1, x, y);
}
const townTreeCount = trees.length;
const osmTrees = raw('osm_trees.json');
let osmTreeAdded = 0;
for (const e of osmTrees.elements) {
  if (e.type !== 'node') continue;
  const [x, y] = project(e.lon, e.lat);
  if (treeGrid.query(x, y, 4).some((i) => Math.hypot(trees[i].x - x, trees[i].y - y) < 4)) continue; // already in town inventory
  trees.push({ id: `osm-node-${e.id}`, x: r1(x), y: r1(y), g: r1(ground(x, y)), common: e.tags.species ? undefined : e.tags['species:en'] || e.tags.genus, sci: e.tags.species || e.tags.genus, src: 'osm', leafType: e.tags.leaf_type });
  osmTreeAdded++;
}
const treeRows = osmTrees.elements.filter((e) => e.type === 'way').map((e) => ({ id: `osm-way-${e.id}`, c: flat(e.geometry.map((p) => project(p.lon, p.lat))) }));
console.log(`  ${trees.filter((t) => t.dbhSuspect).length} trees flagged with unusually large DBH (>80 in) for verification`);
console.log(`  ${townTreeCount} town inventory trees + ${osmTreeAdded} OSM-only trees, ${treeRows.length} OSM tree rows`);

// ---------------------------------------------------------------- roads & paths
console.log('Streets, sidewalks, bike facilities');
const hw = raw('osm_highways.json');
const ROAD_W = { motorway: 14, trunk: 13, trunk_link: 7, primary: 12, primary_link: 7, secondary: 11, secondary_link: 6, tertiary: 9, tertiary_link: 6, residential: 7.5, unclassified: 7, living_street: 6, service: 4.5, pedestrian: 6, track: 3, construction: 6 };
const oneWayTag = (t) => t.oneway === 'yes' || t.oneway === '-1' || (t.junction === 'roundabout' && t.oneway !== 'no');
const roads = [];
for (const e of hw.elements) {
  const t = e.tags;
  if (!e.geometry || e.geometry.length < 2) continue;
  if (['proposed', 'abandoned', 'razed', 'platform', 'elevator', 'corridor', 'bus_stop'].includes(t.highway)) continue;
  let kind;
  if (t.highway === 'footway' && t.footway === 'sidewalk') kind = 'sidewalk';
  else if (t.highway === 'footway' && t.footway === 'crossing') kind = 'crossing';
  else if (t.highway === 'cycleway' || (t.highway === 'path' && t.bicycle === 'designated')) kind = 'cycleway';
  else if (['footway', 'path', 'steps', 'bridleway', 'track'].includes(t.highway) && t.highway !== 'track') kind = t.highway === 'steps' ? 'steps' : 'path';
  else if (t.highway === 'pedestrian') kind = 'pedestrian';
  else if (ROAD_W[t.highway]) kind = 'road';
  else continue;
  const lanes = parseInt(t.lanes) || undefined;
  let width = t.width ? parseFloat(t.width) : undefined;
  let osmWidthSuspect;
  // Some Massachusetts OSM ways carry right-of-way widths (e.g. 51.8/61/76.2 m = 170/200/250 ft) in width=*.
  // Those are not carriageway widths, so we keep the tag for reference and estimate instead.
  if (width && (!(width > 0) || width > (kind === 'road' ? 25 : 12))) { osmWidthSuspect = t.width; width = undefined; }
  const widthSource = width ? 'osm' : 'estimated';
  if (!width) width = kind === 'road' ? (lanes ? Math.max(ROAD_W[t.highway] * 0.6, lanes * 3.3 + 1.5) : ROAD_W[t.highway]) : kind === 'sidewalk' ? 1.8 : kind === 'crossing' ? 3 : kind === 'cycleway' ? 2.2 : kind === 'pedestrian' ? 6 : 1.6;
  const bike = [t.cycleway, t['cycleway:both'], t['cycleway:right'], t['cycleway:left']].filter((v) => v && !['no', 'separate'].includes(v));
  let geom = e.geometry;
  // oneway=-1 means traffic flows against the way's drawing direction: store it reversed
  if (t.oneway === '-1') geom = geom.slice().reverse();
  const oneway = t.oneway === 'yes' || t.oneway === '-1' || (t.junction === 'roundabout' && t.oneway !== 'no') || undefined;
  // bicycles may ride against a one-way street where OSM says so
  const bikeContra = oneway && (t['oneway:bicycle'] === 'no' || /opposite/.test(t.cycleway || '') || /opposite/.test(t['cycleway:left'] || '') || t['cycleway:left:oneway'] === '-1' || t['cycleway:right:oneway'] === '-1' || t['cycleway:left:oneway'] === 'no' || t['cycleway:right:oneway'] === 'no' || t['cycleway:both:oneway'] === 'no') || undefined;
  // strongest on-street bike facility: track > buffered lane > lane > shared lane
  const tagVals = Object.entries(t).filter(([k]) => /^cycleway(:both|:left|:right)?$/.test(k)).map(([, v]) => v);
  const buffered = Object.entries(t).some(([k, v]) => /^cycleway(:both|:left|:right)?:buffer/.test(k) && v !== 'no');
  const bikeKind = tagVals.includes('track') ? 'track' : tagVals.includes('lane') ? (buffered ? 'buffered' : 'lane') : tagVals.some((v) => /shared_lane|share_busway|shoulder/.test(v)) ? 'shared' : undefined;
  // Per-side bike facilities, in the STORED direction of the way (after any oneway=-1 reversal):
  // bikeL / bikeR = facility on the left / right of the stored direction; bikeLDir / bikeRDir = 1 with the
  // stored direction, -1 against it, 0 both ways. Shared by rendering, bike steering and the HUD.
  const sideKind = (v, side) => {
    if (!v || ['no', 'separate', 'crossing'].includes(v)) return undefined;
    const buf = Object.entries(t).some(([k, bv]) => (k.startsWith(`cycleway:${side}:buffer`) || k.startsWith('cycleway:both:buffer') || k.startsWith('cycleway:buffer')) && bv !== 'no');
    if (/track/.test(v)) return 'track';
    if (/lane/.test(v) && !/shared_lane/.test(v)) return buf ? 'buffered' : 'lane';
    if (/shared_lane|share_busway|shoulder/.test(v)) return 'shared';
    return undefined;
  };
  let sL, sR;
  const plain = t.cycleway, both = t['cycleway:both'];
  if (both) { sL = sideKind(both, 'left'); sR = sideKind(both, 'right'); }
  if (plain && !/opposite/.test(plain)) {
    if (oneWayTag(t)) sR = sR || sideKind(plain, 'right'); // cycleway=* on a one-way: with traffic, on the right
    else { sL = sL || sideKind(plain, 'left'); sR = sR || sideKind(plain, 'right'); }
  }
  if (plain && /opposite_(lane|track)/.test(plain)) sL = sL || (plain === 'opposite_track' ? 'track' : 'lane');
  if (t['cycleway:left']) sL = sideKind(t['cycleway:left'], 'left') ?? sL;
  if (t['cycleway:right']) sR = sideKind(t['cycleway:right'], 'right') ?? sR;
  const sideDir = (side, defaultDir) => {
    const o = t[`cycleway:${side}:oneway`] ?? t['cycleway:both:oneway'];
    if (o === '-1') return -1;
    if (o === 'no') return 0;
    if (o === 'yes') return 1;
    return defaultDir;
  };
  const isOne = oneWayTag(t);
  let dL = sL ? (plain && /opposite/.test(plain) && !t['cycleway:left'] ? -1 : sideDir('left', isOne ? 1 : -1)) : undefined;
  let dR = sR ? sideDir('right', 1) : undefined;
  if (t.oneway === '-1') { // stored reversed: left and right swap, directions flip
    [sL, sR] = [sR, sL];
    [dL, dR] = [dR == null ? undefined : -dR || 0, dL == null ? undefined : -dL || 0];
  }
  const pts = simplify(geom.map((p) => project(p.lon, p.lat)), 0.3);
  roads.push({
    id: `osm-way-${e.id}`, kind, hw: t.highway, name: t.name, ref: t.ref,
    w: r1(width), wSrc: widthSource, osmWidthSuspect, lanes, oneway,
    lanesForward: parseInt(t[t.oneway === '-1' ? 'lanes:backward' : 'lanes:forward']) || undefined,
    lanesBackward: parseInt(t[t.oneway === '-1' ? 'lanes:forward' : 'lanes:backward']) || undefined,
    maxspeed: t.maxspeed, surface: t.surface,
    bike: bike.length ? [...new Set(bike)].join(', ') : undefined, bikeKind: kind === 'road' ? bikeKind : undefined, bikeContra,
    bikeL: kind === 'road' ? sL : undefined, bikeR: kind === 'road' ? sR : undefined, bikeLDir: kind === 'road' && sL ? dL : undefined, bikeRDir: kind === 'road' && sR ? dR : undefined,
    bridge: t.bridge === 'yes' || undefined, tunnel: t.tunnel === 'yes' || undefined, layer: t.layer ? parseInt(t.layer) : undefined,
    c: flat(pts),
  });
}
const rk = roads.reduce((m, r) => ((m[r.kind] = (m[r.kind] || 0) + 1), m), {});
const bikeLaneWays = roads.filter((r) => r.kind === 'road' && r.bike).length;
console.log('  ', rk, 'roads with on-street bike facilities:', bikeLaneWays);

// ---------------------------------------------------------------- landcover (parks, water, woods)
console.log('Parks, open space, water');
const gw = raw('osm_green_water.json');
function lcKind(t) {
  if (t.natural === 'water' || t.landuse === 'reservoir' || t.landuse === 'basin' || t.water) return 'water';
  if (t.natural === 'wetland') return 'wetland';
  if (t.leisure === 'golf_course') return 'golf';
  if (t.landuse === 'cemetery' || t.amenity === 'grave_yard') return 'cemetery';
  if (t.natural === 'wood' || t.landuse === 'forest') return 'wood';
  if (t.leisure === 'pitch' || t.leisure === 'track' || t.leisure === 'sports_centre') return 'pitch';
  if (t.leisure === 'playground') return 'playground';
  if (t.leisure === 'park' || t.leisure === 'garden' || t.leisure === 'nature_reserve' || t.leisure === 'common' || t.leisure === 'dog_park' || t.leisure === 'recreation_ground' || t.landuse === 'recreation_ground' || t.landuse === 'village_green') return 'park';
  if (t.landuse === 'grass' || t.landuse === 'meadow' || t.natural === 'grassland' || t.natural === 'scrub') return 'grass';
  return null;
}
const landcover = [];
const waterways = [];
for (const e of gw.elements) {
  const t = e.tags || {};
  if (e.type === 'way' && t.waterway) {
    waterways.push({ id: `osm-way-${e.id}`, kind: t.waterway, name: t.name, c: flat(e.geometry.map((p) => project(p.lon, p.lat))) });
    continue;
  }
  const kind = lcKind(t);
  if (!kind) continue;
  let polys = [];
  if (e.type === 'way') {
    const g = e.geometry.map((p) => [p.lon, p.lat]);
    if (g.length < 4) continue;
    polys = [[stripClosing(projRing(g))]];
  } else if (e.type === 'relation') {
    const seg = (role) => e.members.filter((m) => m.type === 'way' && m.geometry && (m.role || 'outer') === role).map((m) => m.geometry.map((p) => [p.lon, p.lat]));
    const outers = stitchRings(seg('outer')).map((r) => stripClosing(projRing(r)));
    const inners = stitchRings(seg('inner')).map((r) => stripClosing(projRing(r)));
    polys = outers.map((o) => [o, ...inners.filter((h) => pointInRing(h[0], o))]);
  }
  for (const poly of polys) {
    const sp = poly.map((r) => simplify(r, 0.4)).filter((r) => r.length >= 3);
    if (!sp.length) continue;
    landcover.push({ id: `osm-${e.type}-${e.id}`, kind, name: t.name, operator: t.operator, access: t.access, area: Math.round(Math.abs(ringArea(sp[0]))), rings: sp.map(flat) });
  }
}
// draw order: big first
landcover.sort((a, b) => b.area - a.area);
const lk = landcover.reduce((m, r) => ((m[r.kind] = (m[r.kind] || 0) + 1), m), {});
console.log('  ', lk, 'waterways', waterways.length);

// ---------------------------------------------------------------- transit
console.log('Transit');
function decodePolyline(str) {
  let i = 0, lat = 0, lon = 0;
  const out = [];
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += d; else lon += d;
    }
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}
const inBBox = (lon, lat) => lon >= BBOX.west && lon <= BBOX.east && lat >= BBOX.south && lat <= BBOX.north;
const transitLines = [];
const stations = [];
for (const route of ['Green-B', 'Green-C', 'Green-D', 'Green-E']) {
  const shapes = raw(`mbta_shapes_${route}.json`).data;
  const canon = shapes.find((s) => s.id.startsWith('canonical')) || shapes[0];
  const ll = decodePolyline(canon.attributes.polyline);
  // keep only the part inside the bbox (with a 1-vertex margin)
  const keep = ll.map(([lon, lat]) => inBBox(lon, lat));
  const pts = ll.filter((_, i) => keep[i] || keep[i - 1] || keep[i + 1]);
  if (pts.length >= 2) transitLines.push({ id: `mbta-shape-${canon.id}`, route, kind: 'light_rail', name: `Green Line ${route.split('-')[1]} Branch`, source: 'MBTA V3 API shapes (GTFS)', c: flat(simplify(pts.map(([a, b]) => project(a, b)), 0.5)) });
  for (const s of raw(`mbta_stops_${route}.json`).data) {
    const a = s.attributes;
    if (!inBBox(a.longitude, a.latitude)) continue;
    const ex = stations.find((x) => x.mbtaId === s.id);
    if (ex) { ex.routes.push(route); continue; }
    const [x, y] = project(a.longitude, a.latitude);
    stations.push({ id: `stop-${s.id}`, mbtaId: s.id, name: a.name, routes: [route], x: r1(x), y: r1(y), g: r1(ground(x, y)), wheelchair: a.wheelchair_boarding === 1, municipality: a.municipality, inTown: inTown(x, y) });
  }
}
const tr = raw('osm_transit.json');
const rails = tr.elements.filter((e) => e.type === 'way' && ['light_rail', 'tram', 'subway', 'rail'].includes(e.tags.railway)).map((e) => ({
  id: `osm-way-${e.id}`, kind: e.tags.railway, name: e.tags.name, tunnel: e.tags.tunnel === 'yes' || undefined, bridge: e.tags.bridge === 'yes' || undefined,
  c: flat(e.geometry.map((p) => project(p.lon, p.lat))),
}));
const platforms = tr.elements.filter((e) => e.type === 'way' && e.tags.railway === 'platform' && e.geometry?.length >= 3).map((e) => ({ id: `osm-way-${e.id}`, name: e.tags.name, c: flat(e.geometry.map((p) => project(p.lon, p.lat))) }));
const busStopsRaw = raw('mbta_bus_stops.json').data;
const busRoutesRaw = raw('osm_bus_routes.json').elements;
const busRoutes = [];
for (const rel of busRoutesRaw) {
  const ref = rel.tags.ref;
  if (busRoutes.some((b) => b.ref === ref)) continue; // one direction is enough for display
  const segs = rel.members.filter((m) => m.type === 'way' && m.geometry && !m.role).map((m) => flat(simplify(m.geometry.map((p) => project(p.lon, p.lat)), 1)));
  busRoutes.push({ id: `osm-relation-${rel.id}`, ref, name: rel.tags.name, operator: rel.tags.operator, network: rel.tags.network, segs });
}
const busStops = [];
for (const s of busStopsRaw) {
  const a = s.attributes;
  const [x, y] = project(a.longitude, a.latitude);
  if (!inTown(x, y)) continue;
  busStops.push({ id: `stop-${s.id}`, mbtaId: s.id, name: a.name, onStreet: a.on_street, atStreet: a.at_street, wheelchair: a.wheelchair_boarding === 1, x: r1(x), y: r1(y), g: r1(ground(x, y)) });
}
console.log(`  ${transitLines.length} Green Line shapes, ${stations.length} light-rail stops in area (${stations.filter((s) => s.inTown).length} in town), ${rails.length} OSM track ways, ${busRoutes.length} bus routes, ${busStops.length} bus stops in town`);

// ---------------------------------------------------------------- landmarks, neighbourhoods
console.log('Landmarks & neighbourhoods');
const placesRaw = raw('osm_places.json').elements;
const neighborhoods = placesRaw
  .filter((e) => ['neighbourhood', 'suburb', 'hamlet', 'village', 'locality', 'quarter'].includes(e.tags.place) && e.tags.name !== 'Brookline')
  .map((e) => { const [x, y] = project(e.lon, e.lat); return { id: `osm-node-${e.id}`, name: e.tags.name, place: e.tags.place, x: r1(x), y: r1(y), g: r1(ground(x, y)) }; })
  .filter((n, i, a) => a.findIndex((m) => m.name === n.name) === i);
const poiRaw = raw('osm_pois.json').elements;
const LANDMARK_AMENITY = new Set(['townhall', 'library', 'school', 'place_of_worship', 'theatre', 'cinema', 'fire_station', 'police', 'hospital', 'community_centre', 'arts_centre', 'post_office', 'courthouse', 'university', 'college', 'museum']);
const pois = [];
for (const e of poiRaw) {
  const t = e.tags;
  const lat = e.lat ?? e.center?.lat, lon = e.lon ?? e.center?.lon;
  if (lat == null) continue;
  const [x, y] = project(lon, lat);
  let cat;
  if (t.tourism === 'museum' || t.amenity === 'museum') cat = 'museum';
  else if (t.historic) cat = 'historic';
  else if (t.amenity === 'townhall' || t.office === 'government' || t.amenity === 'courthouse' || t.amenity === 'police' || t.amenity === 'fire_station' || t.amenity === 'post_office') cat = 'civic';
  else if (t.amenity === 'library') cat = 'library';
  else if (['school', 'university', 'college', 'kindergarten'].includes(t.amenity)) cat = 'school';
  else if (t.amenity === 'place_of_worship') cat = 'worship';
  else if (['theatre', 'cinema', 'arts_centre', 'community_centre'].includes(t.amenity)) cat = 'culture';
  else if (t.leisure) cat = 'park';
  else if (t.shop || ['restaurant', 'cafe', 'bar', 'pub', 'fast_food', 'ice_cream', 'bank', 'pharmacy'].includes(t.amenity)) cat = 'business';
  else if (t.tourism) cat = 'tourism';
  else cat = 'amenity';
  pois.push({
    id: `osm-${e.type}-${e.id}`, name: t.name, cat, x: r1(x), y: r1(y), g: r1(ground(x, y)),
    landmark: LANDMARK_AMENITY.has(t.amenity) || !!t.historic || t.tourism === 'museum' || t.leisure === 'park' || t.office === 'government' || undefined,
    kind: t.amenity || t.tourism || t.historic || t.leisure || t.shop || t.office || t.building,
    addr: t['addr:housenumber'] && t['addr:street'] ? `${t['addr:housenumber']} ${t['addr:street']}` : undefined,
    website: t.website, wikidata: t.wikidata, wikipedia: t.wikipedia, heritage: t.heritage,
  });
}
// NRHP / local-district MHC inventory items with names become historic landmarks
const mhcLandmarks = mhc
  .filter((m) => (m.historicName || m.commonName) && m.designation && /NR|LHD|PR|LL/.test(m.designation) && m.type !== 'Area')
  .map((m) => ({ id: `mhc-${m.mhcId}`, name: m.historicName || m.commonName, cat: 'historic', x: r1(m.x), y: r1(m.y), g: r1(ground(m.x, m.y)), kind: m.use, mhcId: m.mhcId, built: m.built, style: m.style, maker: m.maker, designation: m.designation, addr: m.address }));
console.log(`  ${neighborhoods.length} named places, ${pois.length} OSM points of interest, ${mhcLandmarks.length} named MHC-designated historic resources`);

// ---------------------------------------------------------------- corrections
console.log('Corrections');
const layersForCorrections = { buildings, parcels, trees, roads, stations, busStops, pois, landcover };
const corrections = loadCorrections(path.join(ROOT, 'corrections'));
const corrReport = applyCorrections(corrections, layersForCorrections);
console.log(`  ${corrReport.applied.length} applied, ${corrReport.errors.length} errors`);
for (const e of corrReport.errors) console.log('   !', e);
writeJSON(path.join(OUT, 'corrections_applied.json'), corrReport, true);

// ---------------------------------------------------------------- facades & roofs (after corrections, so overrides apply)
console.log('Facades & roofs');
const orthoFile = path.join(RAW, 'ortho_roof_colours.json');
const orthoDoc = fs.existsSync(orthoFile) ? readJSON(orthoFile) : null;
if (!orthoDoc) console.log('  (no data/raw/ortho_roof_colours.json: run `npm run ortho` for aerial roof colours)');
// Index the final, rounded outer rings used by the viewer. Do not alter the
// original point-in-polygon survey lists or publish extra OSM tags.
const codes = new Map(parcels.map(p => [p.id, p.classCode]));
const footprintGrid = new Grid(60);
for (const building of buildings) {
  const flat = building.rings[0], ring = [];
  for (let i = 0; i < flat.length; i += 2) ring.push([flat[i], flat[i + 1]]);
  footprintGrid.insertBBox({ building, contains: p => pointInRing([p.x, p.y], ring) }, ...bboxOf(ring));
}
const nearby = (p, radius) => footprintGrid.query(p.x, p.y, radius);
const shops = shopEvidence(stores, pois, nearby, codes);
const worship = worshipEvidence(buildings, pois, nearby, codes, poiRaw, osmBT);
const domes = new Map(buildings.filter(b => DOMES[b.id]).map(b => [b.parcel, b]));
const context = { codes, shops, worship, domes };
// Resolve finishes on the domed buildings before their attached halls.
for (const b of domes.values()) describeBuilding(b, orthoDoc?.roofs, context);
for (const b of buildings) if (!DOMES[b.id]) describeBuilding(b, orthoDoc?.roofs, context);
const facCounts = { material: {}, materialSrc: {}, roofShape: {}, roofShapeSrc: {}, roofColourSrc: {}, family: {}, shopfront: 0, shopfrontSrc: {}, worship: worship.size };
for (const b of buildings) {
  const inc = (o, k) => (o[k] = (o[k] || 0) + 1);
  inc(facCounts.material, b.fac.m); inc(facCounts.materialSrc, b.fac.mSrc); inc(facCounts.family, b.fac.fam);
  inc(facCounts.roofShape, b.roof.s); inc(facCounts.roofShapeSrc, b.roof.sSrc); inc(facCounts.roofColourSrc, b.roof.cSrc);
  if (b.fac.shop) { facCounts.shopfront++; inc(facCounts.shopfrontSrc, b.fac.shopSrc); }
}
console.log('  ', JSON.stringify(facCounts));

// ---------------------------------------------------------------- traffic (MassDOT AADT matched to OSM roads)
console.log('Traffic');
const tiFile = path.join(RAW, 'massdot_traffic_inventory_brookline.geojson');
let trafficDoc = null;
if (fs.existsSync(tiFile)) {
  const ti = readJSON(tiFile);
  const md = ti.features.filter((f) => f.geometry?.type === 'LineString').map((f) => ({ props: f.properties, coords: f.geometry.coordinates.map(([lon, lat]) => project(lon, lat)) }));
  const { segments, stats } = matchTraffic(roads, md);
  const derivCounts = ti.features.reduce((m, f) => ((m[f.properties.AADT_Deriv] = (m[f.properties.AADT_Deriv] || 0) + 1), m), {});
  trafficDoc = {
    source: 'MassDOT Road Inventory, Traffic Inventory 2024 (year-end), City=46 (Brookline)',
    sourceUrl: 'https://gis.massdot.state.ma.us/arcgis/rest/services/Roads/TrafficInventoryYearEnd/FeatureServer/1',
    snapshot: fetchedDate(ti),
    massdotSegments: ti.features.length,
    massdotDerivation: Object.fromEntries(Object.entries(derivCounts).map(([k, v]) => [k, { label: DERIV[k] || `code ${k}`, count: v }])),
    deriv: DERIV,
    fields: ['aadt (two-way vehicles/day)', 'deriv (MassDOT AADT_Deriv code; -1 = road-class default, estimated)', 'aadtYear', 'kFactor (% of AADT in design hour)', 'dFactor (% in peak direction)', 'dirShare (share of AADT carried by this way in its direction of travel)'],
    classDefaults: CLASS_DEFAULT,
    profiles: PROFILES,
    stats,
    segments,
  };
  writeJSON(path.join(OUT, 'traffic.json'), trafficDoc);
  console.log('  ', JSON.stringify(stats));
} else console.log('  (no MassDOT traffic inventory cached: run `npm run fetch -- traffic`)');

// ---------------------------------------------------------------- construction & permit signs
// Source: data/construction/construction_sites.json, a dated (2026-12-26) research snapshot of Town of
// Brookline Accela Building records, the Town 40B tracker, Public Schools of Brookline updates and local
// news, compiled from public local sources (see data/construction/SOURCES.md). No personal data is kept:
// the snapshot has no applicant, contractor or unit fields, and we copy only the fields below.
console.log('Construction & permit signs');
const consFile = path.join(ROOT, 'data', 'construction', 'construction_sites.json');
let constructionDoc = null;
if (fs.existsSync(consFile)) {
  const sites = readJSON(consFile);
  const asOf = sites.reduce((m, s) => (s.snapshot_date > m ? s.snapshot_date : m), '');
  const PLANNING = { 'waldo-durgin': true, '26-pleasant': false, '1299-beacon': false }; // value = shown by default
  const HEADLINE = {
    // Plain-English wording agreed with the research notes (data/construction/los_amigos.md): a cleared site with
    // plans, NOT a construction start.
    'waldo-durgin': {
      title: 'Cleared site: former garages',
      text: `Cleared site. Former garages. Plans: about 143 apartments, shops and a hotel (Waldo–Durgin / The Coolidge). Building construction not confirmed as of ${asOf}.`,
      near: 'Behind Los Amigos Taqueria, 1294 Beacon Street',
    },
  };
  const keep = (src) => ({ name: src.source_name, url: src.source_url, date: src.source_date, record: src.record_id ?? undefined, recordType: src.record_type ?? undefined, recordStatus: src.record_status ?? undefined, recordCreated: src.record_created ?? undefined });
  const out = [];
  const excluded = [];
  for (const s of sites) {
    let tier = null;
    if (s.expiration_date && s.expiration_date < asOf) { excluded.push({ id: s.id, why: 'permit expired before the snapshot' }); continue; }
    if (s.status === 'under construction' && s.display === 'primary') tier = 'sign';
    else if (s.status === 'active permit' && s.display === 'primary') tier = 'sign';
    else if (s.status === 'active permit' && s.display === 'secondary') tier = 'permit';
    else if (s.id in PLANNING && (s.status === 'proposed' || s.status === 'approved not started')) tier = 'planning';
    if (!tier) { excluded.push({ id: s.id, why: `status "${s.status}", display "${s.display}": not shown` }); continue; }
    const label = s.status === 'under construction' ? 'Under construction' : s.status === 'active permit' ? 'Building permit issued' : s.status === 'approved not started' ? 'Approved, not started' : 'Proposed, not started';
    const h = HEADLINE[s.id];
    out.push({
      id: `cons-${s.id}`, name: s.name, address: s.address, parcel: s.parcel_id, x: r1(s.x), y: r1(s.y), g: r1(ground(s.x, s.y)),
      status: s.status, label, tier, defaultOn: tier === 'sign' || (tier === 'planning' && PLANNING[s.id] === true),
      title: h?.title, headline: h?.text, near: h?.near,
      description: s.description || 'Details not found in public data',
      notes: s.notes || undefined, confidence: s.confidence, locatedBy: s.located_by,
      checked: s.snapshot_date,
      source: keep(s), more: (s.additional_sources || []).map(keep),
    });
  }
  const tiers = out.reduce((m, s) => ((m[s.tier] = (m[s.tier] || 0) + 1), m), {});
  constructionDoc = {
    source: 'Open Brookline construction research snapshot (data/construction/construction_sites.json)', snapshot: asOf,
    provenance: 'measured (public records, dated)', tiers, excluded,
    caveat: '“Building permit issued” means the Town permit portal showed the record as Issued on the checked date with no later closeout found. It does not prove crews are on site. “Under construction” is used only where a dated public source reports work underway.',
    sites: out,
  };
  writeJSON(path.join(OUT, 'construction.json'), constructionDoc);
  console.log('  ', JSON.stringify(tiers), `${excluded.length} records not shown`);
} else console.log('  (no data/construction/construction_sites.json)');

// ---------------------------------------------------------------- search index
console.log('Search index');
const search = [];
const addS = (label, kind, x, y, ref, extra) => search.push([label, kind, r1(x), r1(y), ref ?? null, extra ?? null]);
for (const n of neighborhoods) addS(n.name, 'neighborhood', n.x, n.y, n.id);
for (const p of pois) if (p.landmark || p.cat === 'business') addS(p.name, p.landmark ? 'landmark' : 'place', p.x, p.y, p.id, p.addr);
for (const p of mhcLandmarks) addS(p.name, 'landmark', p.x, p.y, p.id, p.addr);
for (const s of stations) addS(`${s.name} (Green Line ${s.routes.map((r) => r.split('-')[1]).join('/')})`, 'transit', s.x, s.y, s.id);
const seenAddr = new Set();
for (const b of buildings) {
  if (b.name) addS(b.name, 'building', b.c[0], b.c[1], b.id, b.address);
  if (b.address && !seenAddr.has(b.address)) { seenAddr.add(b.address); addS(b.address, 'address', b.c[0], b.c[1], b.id); }
}
// address points (only those not already represented by a footprint address)
const addrFC = raw('brookline_addresses.geojson');
let addrPts = 0;
for (const f of addrFC.features) {
  const a = clean(f.properties.SiteAddress) || clean(f.properties.FullAddress);
  if (!a || !f.geometry) continue;
  const label = titleCase(a);
  if (seenAddr.has(label)) continue;
  seenAddr.add(label);
  const [x, y] = project(...f.geometry.coordinates);
  addS(label, 'address', x, y, null);
  addrPts++;
}
const streetAgg = new Map();
for (const r of roads) if (r.name && (r.kind === 'road' || r.kind === 'pedestrian')) {
  const c = r.c, mid = Math.floor(c.length / 4) * 2;
  if (!streetAgg.has(r.name)) streetAgg.set(r.name, { n: 0, x: 0, y: 0, ref: r.id });
  const s = streetAgg.get(r.name); s.n++; s.x += c[mid]; s.y += c[mid + 1];
}
for (const [name, s] of streetAgg) {
  // jump to the way vertex nearest the mean position so the camera lands on the street itself
  let best = null, bd = Infinity;
  for (const r of roads) if (r.name === name) for (let i = 0; i < r.c.length; i += 2) { const d = Math.hypot(r.c[i] - s.x / s.n, r.c[i + 1] - s.y / s.n); if (d < bd) { bd = d; best = [r.c[i], r.c[i + 1], r.id]; } }
  addS(name, 'street', best[0], best[1], best[2]);
}
console.log(`  ${search.length} entries (${seenAddr.size} unique addresses, ${addrPts} from address points, ${streetAgg.size} streets)`);

// ---------------------------------------------------------------- tour
const tourDef = readJSON(path.join(ROOT, 'layers', 'tour.source.json'));
const findName = (re) => {
  const rx = new RegExp(re, 'i');
  return (
    stations.find((s) => rx.test(s.name)) || pois.find((p) => rx.test(p.name)) || mhcLandmarks.find((p) => rx.test(p.name)) ||
    buildings.find((b) => b.name && rx.test(b.name)) || neighborhoods.find((n) => rx.test(n.name)) || landcover.find((l) => l.name && rx.test(l.name))
  );
};
const tour = tourDef.stops.map((s) => {
  const hit = s.anchor ? findName(s.anchor) : null;
  let x, y;
  if (hit) {
    if (hit.c && hit.rings) [x, y] = hit.c;
    else if (hit.rings) [x, y] = ringCentroid(chunk2(hit.rings[0]));
    else [x, y] = [hit.x, hit.y];
  } else [x, y] = project(s.fallback[1], s.fallback[0]);
  return { ...s, x: r1(x), y: r1(y), g: r1(ground(x, y)), anchoredTo: hit ? hit.id : 'fallback coordinate' };
});
function chunk2(fl) { const o = []; for (let i = 0; i < fl.length; i += 2) o.push([fl[i], fl[i + 1]]); return o; }
for (const t of tour) console.log(`  tour: ${t.title} -> ${t.anchoredTo}`);

// ---------------------------------------------------------------- write layers
const W = (name, obj) => writeJSON(path.join(OUT, name), obj);
const furniture = raw('osm_street_furniture.json');
const objects = streetObjects(furniture, { Grid, rails, transitLines, roads, buildings, trees, stores, busStops, inTown, chunk2, bboxOf });
counts.objects = objects.length;
W('objects.json', { features: objects, models: 'illustrative' });
catalog.push({
  id: 'objects', title: 'Street furniture, parked bikes & people', group: 'Streets', file: 'public/data/objects.json',
  source: '© OpenStreetMap contributors, Town of Brookline storefronts, buildings & trees, MBTA stops',
  sourceUrl: 'https://www.openstreetmap.org/copyright', snapshot: fetchedDate(furniture),
  license: 'ODbL-1.0, Town public GIS, MassDOT Developers License Agreement',
  featureCount: objects.length, provenance: 'Measured OSM nodes or bounds centres. All designs, people, parked bikes and supplemental sidewalk lamps are illustrative.',
  breakdown: Object.fromEntries(['measured','illustrative'].map(k => [k,objects.filter(o=>o.provenance===k).length])),
  gaps: 'Incomplete mapping. Signal nodes locate junctions, not poles. People and bikes do not represent occupancy or demand. Lamp spacing follows simulated lighting.',
});
W('buildings.json', { count: buildings.length, features: buildings });
W('parcels.json', { count: parcels.length, features: parcels });
W('trees.json', { count: trees.length, features: trees, rows: treeRows });
W('roads.json', { count: roads.length, features: roads });
W('landcover.json', { count: landcover.length, features: landcover, waterways });
W('transit.json', { lines: transitLines, rails, platforms, stations, busRoutes, busStops });
W('places.json', { neighborhoods, pois, historic: mhcLandmarks });
W('search.json', search);
W('tour.json', tour);

counts.buildings = buildings.length;
counts.buildingsMeasuredHeight = buildings.filter((b) => b.hProv === 'measured').length;
counts.buildingsEstimatedHeight = buildings.filter((b) => b.hProv === 'estimated').length;
counts.buildingsVerified = buildings.filter((b) => b.verified).length;
counts.parcels = parcels.length;
counts.addressPoints = addrFC.features.length;
counts.uniqueSearchAddresses = seenAddr.size;
counts.treesTownInventory = townTreeCount;
counts.treesOsmOnly = osmTreeAdded;
counts.treeRows = treeRows.length;
counts.roads = roads.filter((r) => r.kind === 'road').length;
counts.sidewalks = roads.filter((r) => r.kind === 'sidewalk').length;
counts.crossings = roads.filter((r) => r.kind === 'crossing').length;
counts.paths = roads.filter((r) => ['path', 'steps', 'pedestrian'].includes(r.kind)).length;
counts.cycleways = roads.filter((r) => r.kind === 'cycleway').length;
counts.roadsWithBikeFacility = bikeLaneWays;
counts.namedStreets = streetAgg.size;
counts.landcover = landcover.length;
counts.parksAndOpenSpace = landcover.filter((l) => ['park', 'golf', 'cemetery', 'pitch', 'playground', 'wood', 'grass'].includes(l.kind)).length;
counts.waterBodies = landcover.filter((l) => l.kind === 'water' || l.kind === 'wetland').length;
counts.waterways = waterways.length;
counts.greenLineStopsInArea = stations.length;
counts.greenLineStopsInTown = stations.filter((s) => s.inTown).length;
counts.busStopsInTown = busStops.length;
counts.busRoutes = busRoutes.length;
counts.railWays = rails.length;
counts.neighborhoods = neighborhoods.length;
counts.pois = pois.length;
counts.historicResources = mhc.length;
counts.historicLandmarks = mhcLandmarks.length;
counts.storefronts = stores.length;
counts.searchEntries = search.length;
counts.corrections = corrReport.applied.length;
counts.trafficWaysMatched = trafficDoc?.stats.matched ?? 0;
counts.roofColoursFromAerial = facCounts.roofColourSrc.aerial || 0;
counts.buildingsWithShopfront = facCounts.shopfront;
counts.treesSuspectDbh = trees.filter((t) => t.dbhSuspect).length;
counts.roadsSuspectWidthTag = roads.filter((r) => r.osmWidthSuspect).length;

const today = new Date().toISOString().slice(0, 10);
const meta = {
  name: 'Open Brookline',
  built: new Date().toISOString(),
  origin: ORIGIN,
  bbox: BBOX,
  crs: 'Local tangent plane (equirectangular about origin), metres; x east, y north. Source data WGS84 (EPSG:4326).',
  terrain: terrainMeta,
  townAreaKm2: r2(townAreaKm2),
  heightCounts: hCounts,
  metresPerStorey: M_PER_STORY,
  counts,
  snapshots: {
    brooklineGis: fetchedDate(bFC),
    massgis: fetchedDate(l3),
    osm: (raw('osm_highways.json')._source?.fetched || today).slice(0, 10),
    osmBase: raw('osm_highways.json').osm3s?.timestamp_osm_base,
    mbta: fs.statSync(path.join(RAW, 'mbta_stops_Green-C.json')).mtime.toISOString().slice(0, 10),
    terrain: tIndex.fetched.slice(0, 10),
  },
};
W('meta.json', meta);

// ---------------------------------------------------------------- catalog
const osmSnap = meta.snapshots.osm;
const BKL = 'https://services1.arcgis.com/Oknk0tvfHOElpgGU/arcgis/rest/services';
const MG = 'https://services1.arcgis.com/hGdibHYSPO59RG1h/arcgis/rest/services';
catalog.push(
  {
    id: 'buildings', title: 'Building footprints & heights', file: 'public/data/buildings.json', group: 'Buildings',
    source: 'Town of Brookline GIS — BuildingFootprint', sourceUrl: `${BKL}/BuildingFootprint/FeatureServer/0`, license: 'Town of Brookline public GIS data (no explicit licence published; attribute the Town of Brookline)',
    snapshot: meta.snapshots.brooklineGis, featureCount: buildings.length, provenance: 'measured+estimated',
    joins: [
      'Parcel (centroid-in-polygon) → Town Parcels → MassGIS L3 assessor attributes via LOC_ID (year built, style, zoning, units)',
      'MassGIS MHC Inventory points inside footprint (historic name, date, style, architect, designation)',
      'OSM building tags with centre inside footprint (name, levels, roof shape, material)',
      'Town Storefront Survey points inside footprint (business names)',
    ],
    heightMethod: {
      measured: `Town GIS BLDGHEIGHT in feet (${hCounts.townHeight}) or OSM height tag (${hCounts.osmHeight})`,
      estimated: `Town NUMSTORIES × ${M_PER_STORY} m (${hCounts.townStories}); OSM levels × ${M_PER_STORY} m (${hCounts.osmLevels}); MassGIS assessor stories × ${M_PER_STORY} m (${hCounts.assessorStories}); type default (${hCounts.typeDefault})`,
      factor: `${M_PER_STORY} m/storey is the median BLDGHEIGHT/NUMSTORIES ratio over the Town footprints that have both.`,
    },
    crs: meta.crs,
    gaps: `No town-wide roof-shape record: pitched or flat roof forms are estimated from building family (see the facades layer), except ${facCounts.roofShapeSrc.osm || 0} OSM roof:shape tags. Town height attribute is a single value per footprint; terraced or stepped buildings are simplified. Base elevation is sampled from the ~10 m terrain grid, not surveyed.`,
  },
  {
    id: 'parcels', title: 'Assessor parcels', file: 'public/data/parcels.json', group: 'Parcels',
    source: 'Town of Brookline GIS — Parcels; MassGIS Level 3 Property Tax Parcels (attributes, TOWN_ID=46)', sourceUrl: `${BKL}/Parcels/FeatureServer/0 ; ${MG}/Massachusetts_Property_Tax_Parcels/FeatureServer/0`,
    license: 'Town of Brookline public GIS data; MassGIS data is free public data of the Commonwealth of Massachusetts',
    snapshot: meta.snapshots.brooklineGis, featureCount: parcels.length, provenance: 'measured',
    notes: `Owner names and mailing addresses are intentionally NOT downloaded or republished. ${parcels.filter((p) => p.yearBuilt).length} parcels joined to MassGIS year built (FY${meta.counts && l3.features.find((f) => f.properties.FY)?.properties.FY}).`,
    gaps: 'Parcel lines are assessor maps, not legal surveys. Condominium parcels share one polygon; year built is the earliest among assessor records.',
    crs: meta.crs,
  },
  {
    id: 'addresses', title: 'Address points (search)', file: 'public/data/search.json', group: 'Search',
    source: 'Town of Brookline GIS — AddressPoint', sourceUrl: `${BKL}/AddressPoint/FeatureServer/1`, license: 'Town of Brookline public GIS data',
    snapshot: meta.snapshots.brooklineGis, featureCount: addrFC.features.length, provenance: 'measured',
    notes: `${seenAddr.size} unique site addresses indexed for search (units collapsed).`, gaps: 'Unit-level addresses are collapsed to site address.', crs: meta.crs,
  },
  {
    id: 'trees', title: 'Street & park trees', file: 'public/data/trees.json', group: 'Trees',
    source: 'Town of Brookline Tree Inventory (Brookline Tree Viewer); OSM natural=tree for trees not in the inventory', sourceUrl: `${BKL}/Brookline_Tree_Viewer_Web_WFL1/FeatureServer/0`,
    license: 'Town of Brookline public GIS data; OSM ODbL-1.0', snapshot: meta.snapshots.brooklineGis, featureCount: trees.length, provenance: 'measured',
    notes: `${townTreeCount} inventory trees (stumps excluded) with species, DBH (inches), condition and planting year; ${osmTreeAdded} additional OSM trees more than 4 m from any inventory tree.`,
    illustrative: 'Crown size and shape in 3D are ILLUSTRATIVE: drawn from DBH with a generic allometric rule, not measured canopy.',
    gaps: 'Inventory covers public (street/park) trees only; private-yard trees and woodland canopy are represented only by OSM woods polygons.', crs: meta.crs,
  },
  {
    id: 'roads', title: 'Streets, sidewalks, crosswalks, paths & bike facilities', file: 'public/data/roads.json', group: 'Streets',
    source: 'OpenStreetMap highway=* inside OSM relation 2306361', sourceUrl: 'https://overpass-api.de/api/interpreter', license: 'ODbL-1.0 © OpenStreetMap contributors',
    snapshot: osmSnap, featureCount: roads.length, provenance: 'measured+estimated',
    breakdown: rk, notes: `${bikeLaneWays} street ways carry cycleway=lane/shared_lane/track tags; ${rk.cycleway || 0} separate cycleways.`,
    estimated: 'Carriageway widths are ESTIMATED from highway class and lane count unless OSM has width=*.', gaps: 'OSM sidewalk mapping coverage varies by neighbourhood; curb lines are not modelled.', crs: meta.crs,
  },
  {
    id: 'landcover', title: 'Parks, open space, woods & water', file: 'public/data/landcover.json', group: 'Parks & Water',
    source: 'OpenStreetMap leisure/landuse/natural/waterway', sourceUrl: 'https://overpass-api.de/api/interpreter', license: 'ODbL-1.0 © OpenStreetMap contributors',
    snapshot: osmSnap, featureCount: landcover.length + waterways.length, provenance: 'measured', breakdown: { ...lk, waterways: waterways.length },
    gaps: 'Includes features in the surrounding bounding box (Boston/Newton edges) for context. Not the Town’s official open space inventory.', crs: meta.crs,
  },
  {
    id: 'transit', title: 'MBTA Green Line C & D, bus routes and stops', file: 'public/data/transit.json', group: 'Transit',
    source: 'MBTA V3 API (stops, GTFS shapes); OpenStreetMap railway=* and route=bus relations', sourceUrl: 'https://api-v3.mbta.com', license: 'MBTA Developer data (MassDOT Developers License Agreement); OSM ODbL-1.0',
    snapshot: meta.snapshots.mbta, featureCount: transitLines.length + stations.length + rails.length + busRoutes.length + busStops.length, provenance: 'measured',
    breakdown: { greenLineShapes: transitLines.length, lightRailStops: stations.length, osmTrackWays: rails.length, busRoutes: busRoutes.length, busStopsInTown: busStops.length },
    gaps: 'Bus route geometry is from OSM relations (may lag MBTA service changes). No signal, catenary, or platform-edge inventory yet.', crs: meta.crs,
  },
  {
    id: 'places', title: 'Neighbourhoods, landmarks & historic resources', file: 'public/data/places.json', group: 'Landmarks',
    source: 'OpenStreetMap place=* and named POIs; MassGIS / Massachusetts Historical Commission (MACRIS) Inventory', sourceUrl: `${MG}/MHC_Inventory_GDB/FeatureServer/0`, license: 'ODbL-1.0; MassGIS public data',
    snapshot: osmSnap, featureCount: neighborhoods.length + pois.length + mhcLandmarks.length, provenance: 'measured',
    notes: `${mhc.length} MHC inventory records joined to buildings; ${mhcLandmarks.length} named, designated records shown as landmarks.`,
    gaps: 'Neighbourhoods are OSM label points, NOT official boundaries — Brookline has no official neighbourhood polygons.', crs: meta.crs,
  },
  {
    id: 'storefronts', title: 'Storefront survey (joined to buildings)', file: 'public/data/buildings.json', group: 'Buildings',
    source: 'Town of Brookline Storefront Survey View Layer', sourceUrl: `${BKL}/Storefront_Survey_View_Layer/FeatureServer/0`, license: 'Town of Brookline public GIS data',
    snapshot: meta.snapshots.brooklineGis, featureCount: stores.length, provenance: 'measured', notes: 'Realtor contact fields are not downloaded.', gaps: 'Commercial areas only; survey date varies by record.', crs: meta.crs,
  },
  {
    id: 'corrections', title: 'Community corrections', file: 'public/data/corrections_applied.json', group: 'Community',
    source: 'corrections/*.json in this repository', sourceUrl: 'corrections/README.md', license: 'CC0-1.0 / contributor-provided (see CONTRIBUTING.md)',
    snapshot: today, featureCount: corrReport.applied.length, provenance: 'community-verified',
    notes: 'Applied on top of the baseline at bake time; affected features are flagged verified=true with the correction record attached.', gaps: '', crs: meta.crs,
  }
);
catalog.push(
  {
    id: 'facades', title: 'Facades & roofs (data-informed illustration)', file: 'public/data/buildings.json (fac, roof)', group: 'Buildings',
    source: 'Rules in scripts/lib/facades.mjs over MassGIS L3 assessor STYLE / YEAR_BUILT, Town GIS storeys and use, MHC inventory style and use, OSM building tags and business and worship points, Town Storefront Survey, parcel use codes, community corrections and MassGIS 2025 aerial imagery', sourceUrl: 'scripts/lib/facades.mjs',
    license: 'Derived; inherits the source licences above', snapshot: today, featureCount: buildings.length, provenance: 'estimated',
    counts: facCounts,
    estimated: 'Wall material, wall colour, window layout, doors, trim and porches are ESTIMATED illustrations. No open public dataset records the actual wall appearance of Brookline buildings. Shopfronts use corrections, survey records, OSM businesses, nearby evidence on the same parcel or commercial codes. Worship roof rise and dome height are illustrative estimates above the recorded walls. Dome position, width and colour come from MassGIS 2025 aerial imagery. Roof shape is estimated from style and size unless OSM roof:shape or a correction says otherwise.',
    notes: 'Each building carries fac.mSrc / fac.cSrc / roof.sSrc / roof.cSrc so the inspector can say which values are estimated, from OSM, from aerial imagery or community-verified.',
    gaps: 'Porch placement, window counts and exact colours are not measured. LiDAR roof form (USGS/MassGIS 2021 QL1) is not used yet: the raw point clouds are too large to fetch for this release.', crs: meta.crs,
  },
  {
    id: 'roof-colour', title: 'Roof colour from 2025 aerial imagery', file: 'public/data/buildings.json (roof.c where roof.cSrc = aerial)', group: 'Buildings',
    source: 'MassGIS Massachusetts Aerial Imagery 2025 (tile layer)', sourceUrl: 'https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Aerial_Imagery_2025/MapServer',
    license: 'Public domain (MassGIS: "No restrictions apply to these data")', snapshot: orthoDoc ? String(orthoDoc.fetched).slice(0, 10) : today,
    featureCount: facCounts.roofColourSrc.aerial || 0, provenance: 'derived (measured imagery)',
    notes: orthoDoc ? `${orthoDoc.method} Tiles at z${orthoDoc.z} (~${orthoDoc.metresPerPixel} m/pixel). Imagery flown 18 Mar to 23 Apr 2025, leaf-off.` : 'Not generated in this bake.',
    gaps: 'Straight-down imagery: building lean, overhanging trees and shadows can tint the sampled colour. Buildings with too few clean samples fall back to an estimated colour. Walls are never visible in it.', crs: meta.crs,
  },
  {
    id: 'ground-imagery', title: 'Ground texture from 2025 aerial imagery', file: 'public/data/ground_ortho.jpg', group: 'Base',
    source: 'MassGIS Massachusetts Aerial Imagery 2025 (tile layer)', sourceUrl: 'https://tiles.arcgis.com/tiles/hGdibHYSPO59RG1h/arcgis/rest/services/Massachusetts_Aerial_Imagery_2025/MapServer',
    license: 'Public domain (MassGIS: "No restrictions apply to these data")', snapshot: orthoDoc ? String(orthoDoc.fetched).slice(0, 10) : today,
    featureCount: fs.existsSync(path.join(OUT, 'ground_ortho.jpg')) ? 1 : 0, provenance: 'measured (imagery)',
    notes: '4096 x 4096 JPEG resampled from z17 tiles to the local terrain grid (about 1.7 m x 1.9 m per pixel). Leaf-off spring imagery, so lawns look brown and trees bare.', gaps: 'Roofs and tree crowns appear on the ground texture under the 3D model.', crs: meta.crs,
  },
  ...(constructionDoc ? [{
    id: 'construction', title: 'Construction, permit and planning signs', file: 'public/data/construction.json', group: 'Construction',
    source: 'Town of Brookline Accela Building records; Town Chapter 40B tracker and Planning updates; Public Schools of Brookline project updates; local news (Brookline.News, Boston.com), compiled in data/construction/ (see SOURCES.md)',
    sourceUrl: 'https://aca-prod.accela.com/BROOKLINE/Cap/CapHome.aspx?module=Building&TabName=Building', license: 'Public records, facts summarised with links; no explicit open-data licence published (see data/construction/SOURCES.md)',
    snapshot: constructionDoc.snapshot, featureCount: constructionDoc.sites.length, provenance: 'measured (dated public records)', breakdown: constructionDoc.tiers,
    notes: `${constructionDoc.tiers.sign || 0} large signs (2 under construction with a dated source, the rest "Building permit issued"), ${constructionDoc.tiers.planning || 0} planning signs (cleared or proposed sites, clearly labelled not started), ${constructionDoc.tiers.permit || 0} small routine-permit markers (off by default). ${constructionDoc.excluded.length} research record${constructionDoc.excluded.length === 1 ? ' is' : 's are'} not shown.`,
    gaps: 'A dated snapshot, not a live feed: permits can close or start after the checked date. An issued permit does not prove work is under way. Marker positions are address or parcel points, not excavation outlines. Applicant, contractor and unit details are deliberately omitted.', crs: meta.crs,
  }] : []),
  ...(trafficDoc ? [{
    id: 'traffic', title: 'Traffic volumes (AADT) for simulated vehicles', file: 'public/data/traffic.json', group: 'Streets',
    source: trafficDoc.source, sourceUrl: trafficDoc.sourceUrl, license: 'MassDOT public data (Commonwealth of Massachusetts)', snapshot: trafficDoc.snapshot,
    featureCount: Object.keys(trafficDoc.segments).length, provenance: 'measured+modeled+estimated',
    notes: `${trafficDoc.massdotSegments} MassDOT segments in Brookline; derivation: ${Object.values(trafficDoc.massdotDerivation).map((d) => `${d.count} ${d.label}`).join(', ')}. ${trafficDoc.stats.matched} OSM road ways matched by geometry, heading and name; ${trafficDoc.stats.defaulted} use a road-class default.`,
    estimated: 'Hour-of-day, day-of-week and month profiles are ESTIMATED (typical urban pattern). Road-class defaults are ESTIMATED. Most MassDOT AADT values are themselves grown or modeled, not counted.',
    gaps: 'MassDOT hourly count data and seasonal factor PDFs were not reachable (HTTP 403). Vehicles are a visual simulation of volume, not a traffic model: no signals, turning counts or congestion.', crs: meta.crs,
  }] : []),
);
const newsFile = path.join(OUT, 'news.json');
if (fs.existsSync(newsFile)) catalog.push(newsCatalogEntry(readJSON(newsFile)));
const catalogDoc = { generated: meta.built, project: 'Open Brookline', counts, layers: catalog };
writeJSON(path.join(ROOT, 'layers', 'catalog.json'), catalogDoc, true);
writeJSON(path.join(OUT, 'catalog.json'), catalogDoc);
let total = 0;
for (const f of fs.readdirSync(OUT)) total += fs.statSync(path.join(OUT, f)).size;
console.log(`\nWrote public/data (${(total / 1e6).toFixed(1)} MB) and layers/catalog.json`);
console.log(counts);
