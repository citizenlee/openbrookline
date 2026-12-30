// Facade and roof attributes for each building, from public records.
//
// No openly usable public dataset records what the walls of Brookline
// buildings look like. So wall material, wall colour, window layout and roof
// form are ESTIMATED here by documented rules from public records: assessor
// style and year built (MassGIS L3), use class, storeys, the MHC inventory
// style, OSM building tags, and the Town storefront survey. Roof COLOUR can be
// derived from the public-domain MassGIS 2025 aerial imagery
// (scripts/bake_ortho.mjs). Community corrections override any of these.
//
// Every output carries its basis so the inspector can say exactly why.

import { shopSource } from './shopfronts.mjs';
import { DOMES } from './worship.mjs';

export const FACADE_MATERIALS = ['clapboard', 'shingle', 'brick', 'stone', 'stucco', 'concrete', 'glass', 'metal'];
export const ROOF_SHAPES = ['flat', 'gabled', 'hipped', 'pyramidal', 'gambrel', 'mansard', 'skillion'];

// deterministic hash of the building id → [0,1)
function hash01(s, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const pick = (arr, id, salt) => arr[Math.floor(hash01(id, salt) * arr.length) % arr.length];

// Palettes are typical New England finishes, chosen to read correctly, not measured.
const PALETTES = {
  clapboard: ['#ece8df', '#e9e4d6', '#e6d9a8', '#d9cfb8', '#b9b8ae', '#a7aaa6', '#9fae95', '#8f9eab', '#c8d3d6', '#e8dcc3', '#5f6f5c', '#7c8f9c', '#c9b48a', '#f1eee6'],
  victorian: ['#9fae95', '#c9a96e', '#8f6f8a', '#7f9a9e', '#b5795a', '#d8c9a0', '#6f8a6a', '#a3a7b8', '#e6d9a8', '#8a7464'],
  shingle: ['#8a6a4c', '#7d6650', '#8d8a82', '#9a8f7e', '#6e6152', '#a39a8a', '#7f7769'],
  brick: ['#8e4a35', '#7a3b2c', '#934f3a', '#6f4a3a', '#a05a3f', '#84503e', '#b89a74', '#9a6b4f'],
  stucco: ['#d9cdb4', '#e6dccb', '#c9a978', '#d8c6a4', '#efe6d4'],
  stone: ['#9a958a', '#8a8378', '#7a5b4a', '#a89f8e', '#b2aa98'],
  concrete: ['#b9b4aa', '#a8a49b', '#c4bfb4', '#9d998f'],
  glass: ['#5f7480', '#4f6470', '#6a7f88'],
  metal: ['#8e9297', '#a3a7aa'],
};

const MHC_FAMILY = [
  [/queen anne|stick|eastlake|second empire|italianate|gothic revival|romanesque/i, 'victorian'],
  [/shingle/i, 'shingle'],
  [/craftsman|bungalow|arts and crafts/i, 'shingle'],
  [/tudor|english revival|elizabethan|jacobethan/i, 'tudor'],
  [/colonial revival|federal|greek revival|georgian|dutch colonial|cape/i, 'colonial'],
  [/classical revival|beaux arts|renaissance revival|neoclassical/i, 'classical'],
  [/mediterranean|spanish|mission|italian renaissance/i, 'stucco'],
  [/modern|international|brutalist|post-modern|contemporary/i, 'modern'],
];

function useClass(b) {
  const c = (b.parcelClass || '').toUpperCase();
  const u = (b.use || '').toLowerCase();
  if (b.type === 'OUTBLDG') return 'outbuilding';
  if (/municipal|school|worship|library|fire|museum|community|public works|railroad/.test(u)) return 'civic';
  if (/TOWN OF|SCHOOL|RELIGIOUS|CHARITABLE|AUTHORITIES|US GOVT|STATE|HOSPITL|EXEM|CHILD CARE|FOREIGN|NURSING|ASSTD|FRAT/.test(c)) return 'civic';
  if (/PARK|GARAGE/.test(c) && !/APT|CONDO/.test(c)) return 'garage';
  if (/RETAIL|OFFICE|COMM|RST|BANK|LODGING|HOTEL|INN|MEDICAL|SERVICE|AUTO|SUPERMARKET|FUNERAL|WHS|CARWASH|HEALTH|ELECSUB|TEL/.test(c) || /commercial/.test(u)) return 'commercial';
  if (/CONDO|APT|MULT|AFF-MULTI/.test(c)) return 'multifamily';
  return 'residential';
}

/** Architectural family from assessor style first, then MHC style, then use and age. */
function family(b, use) {
  const s = (b.style || '').toUpperCase();
  const yr = b.yearBuilt || 0;
  if (use === 'outbuilding') return { fam: 'outbuilding', basis: `Town GIS type ${b.type}` };
  if (/DECKER/.test(s)) return { fam: 'decker', basis: `assessor style ${b.style}` };
  if (/TUDOR/.test(s)) return { fam: 'tudor', basis: `assessor style ${b.style}` };
  if (/VICTORIAN/.test(s)) return { fam: 'victorian', basis: `assessor style ${b.style}` };
  if (/CAPE/.test(s)) return { fam: 'cape', basis: `assessor style ${b.style}` };
  if (/RANCH|SPLIT/.test(s)) return { fam: 'ranch', basis: `assessor style ${b.style}` };
  if (/ROW|TOWN-HSE|TOWNHOUSE/.test(s)) return { fam: 'rowhouse', basis: `assessor style ${b.style}` };
  if (/COLONIAL|GARRISON|OLD.STYLE|CONVENTIONAL|FEDERAL|GAMBREL|DUTCH/.test(s)) {
    if (b.mhc?.style) for (const [re, f] of MHC_FAMILY) if (re.test(b.mhc.style) && f !== 'modern') return { fam: f, basis: `MHC inventory style ${b.mhc.style}; assessor style ${b.style}` };
    return { fam: 'colonial', basis: `assessor style ${b.style}` };
  }
  if (/CONTEMP|MODERN/.test(s)) return { fam: 'modern', basis: `assessor style ${b.style}` };
  if (b.mhc?.style) for (const [re, f] of MHC_FAMILY) if (re.test(b.mhc.style)) {
    if (use === 'commercial' && f !== 'modern') return { fam: 'commercial', basis: `MHC inventory style ${b.mhc.style}; commercial use` };
    if (use === 'multifamily' && (f === 'classical' || f === 'colonial')) return { fam: 'apartment', basis: `MHC inventory style ${b.mhc.style}; apartment use` };
    return { fam: f, basis: `MHC inventory style ${b.mhc.style}` };
  }
  if (use === 'commercial' || /RTL|OFC|STORE|RETAIL|BANK|REST/.test(s)) return { fam: yr && yr >= 1960 ? 'modern' : 'commercial', basis: b.style ? `assessor style ${b.style}` : `use class ${b.parcelClass || b.use || 'commercial'}` };
  if (use === 'garage') return { fam: 'garage', basis: `use class ${b.parcelClass}` };
  if (use === 'civic') return { fam: 'civic', basis: `use ${b.use || b.parcelClass || 'civic'}` };
  if (/APT|RISE|CONDO|MULTI|ELEV/.test(s) || use === 'multifamily') {
    const big = (b.stories || 0) >= 4 || b.h >= 13 || b.footprintM2 > 450;
    if (!big) return { fam: yr && yr < 1940 ? 'colonial' : 'rowhouse', basis: b.style ? `assessor style ${b.style}` : `use class ${b.parcelClass}` };
    return { fam: yr && yr >= 1960 ? 'modern' : 'apartment', basis: b.style ? `assessor style ${b.style}${yr ? ` (${yr})` : ''}` : `use class ${b.parcelClass}` };
  }
  if (b.h > 14 || b.footprintM2 > 700) return { fam: yr && yr >= 1960 ? 'modern' : 'apartment', basis: 'size (no style on record)' };
  return { fam: 'colonial', basis: b.style ? `assessor style ${b.style}` : 'residential default (no style on record)' };
}

const FAMILY_MATERIAL = {
  decker: () => 'clapboard', colonial: (id) => (hash01(id, 3) < 0.18 ? 'shingle' : hash01(id, 3) < 0.26 ? 'brick' : 'clapboard'),
  victorian: (id) => (hash01(id, 3) < 0.35 ? 'shingle' : 'clapboard'), shingle: () => 'shingle', tudor: (id) => (hash01(id, 3) < 0.3 ? 'brick' : 'stucco'),
  cape: (id) => (hash01(id, 3) < 0.3 ? 'shingle' : 'clapboard'), ranch: (id) => (hash01(id, 3) < 0.3 ? 'brick' : 'clapboard'),
  rowhouse: (id) => (hash01(id, 3) < 0.7 ? 'brick' : 'clapboard'), apartment: (id) => (hash01(id, 3) < 0.88 ? 'brick' : 'stone'),
  commercial: (id) => (hash01(id, 3) < 0.8 ? 'brick' : 'stone'), classical: (id) => (hash01(id, 3) < 0.5 ? 'stone' : 'brick'),
  civic: (id) => (hash01(id, 3) < 0.65 ? 'brick' : 'stone'), modern: (id, b) => ((b.stories || 0) >= 8 || b.h > 28 ? (hash01(id, 3) < 0.5 ? 'glass' : 'concrete') : hash01(id, 3) < 0.55 ? 'brick' : 'concrete'),
  stucco: () => 'stucco', garage: () => 'concrete', outbuilding: (id) => (hash01(id, 3) < 0.6 ? 'clapboard' : 'shingle'),
};

const OSM_MATERIAL = { brick: 'brick', wood: 'clapboard', stone: 'stone', concrete: 'concrete', glass: 'glass', metal: 'metal', plaster: 'stucco', stucco: 'stucco', timber_framing: 'stucco' };
const OSM_ROOF = { flat: 'flat', gabled: 'gabled', hipped: 'hipped', pyramidal: 'pyramidal', gambrel: 'gambrel', mansard: 'mansard', skillion: 'skillion', half_hipped: 'hipped', 'side_hipped': 'hipped', saltbox: 'gabled', round: 'flat', dome: 'flat', onion: 'flat' };

/** Map free text from a correction ("wood clapboard", "red brick", "Gable") to a known keyword, or null. */
export function matchKeyword(text, table) {
  const t = String(text || '').toLowerCase().replace(/[^a-z_ ]/g, ' ');
  for (const [k, v] of Object.entries(table)) if (new RegExp(`\\b${k}`).test(t)) return v;
  return null;
}
const CORR_MATERIAL = { clapboard: 'clapboard', siding: 'clapboard', vinyl: 'clapboard', wood: 'clapboard', shingle: 'shingle', shake: 'shingle', brick: 'brick', stone: 'stone', granite: 'stone', brownstone: 'stone', limestone: 'stone', stucco: 'stucco', plaster: 'stucco', concrete: 'concrete', glass: 'glass', curtain: 'glass', metal: 'metal' };
const CORR_ROOF = { flat: 'flat', gambrel: 'gambrel', mansard: 'mansard', hip: 'hipped', pyramid: 'pyramidal', gable: 'gabled', saltbox: 'gabled', skillion: 'skillion', shed: 'skillion' };

function roofRule(b, fam, use) {
  const yr = b.yearBuilt || 0;
  const big = b.footprintM2 > 420 || (b.stories || 0) >= 4 || b.rings.length > 1;
  if (big) return ['flat', 0, 'large or courtyard footprint'];
  switch (fam) {
    case 'decker': return yr && yr < 1900 ? ['gabled', 32, 'triple-decker, pre-1900'] : ['flat', 0, 'triple-decker, 1900 or later'];
    case 'colonial': return hash01(b.id, 7) < 0.22 ? ['hipped', 26, 'Colonial (hip variant)'] : ['gabled', 34, 'Colonial'];
    case 'victorian': return ['gabled', 42, 'Victorian'];
    case 'shingle': return ['gabled', 38, 'Shingle / Craftsman'];
    case 'tudor': return ['gabled', 46, 'Tudor'];
    case 'cape': return ['gabled', 40, 'Cape'];
    case 'ranch': return ['hipped', 20, 'Ranch'];
    case 'stucco': return ['hipped', 22, 'Mediterranean'];
    case 'outbuilding': return b.footprintM2 > 90 ? ['flat', 0, 'large outbuilding'] : ['gabled', 28, 'garage or shed'];
    case 'rowhouse': return yr && yr < 1920 ? ['flat', 0, 'row house'] : ['gabled', 28, 'townhouse'];
    case 'civic': return b.footprintM2 < 260 ? ['gabled', 38, 'small civic building'] : ['flat', 0, 'civic building'];
    default: return ['flat', 0, use === 'commercial' ? 'commercial block' : 'apartment or modern block'];
  }
}

export function demoted(b, code, shop, use = useClass(b)) {
  return !shop && use === 'commercial' && (code?.startsWith('1') || ['013', '017', '019'].includes(code));
}

function worshipMaterial(b, legacy, form) {
  if (form === 'dome' || /Gothic|Romanesque/.test(b.mhc?.style)) return 'stone';
  if (legacy === 'shingle' || /Shingle|Greek Revival/.test(b.mhc?.style))
    return legacy === 'shingle' ? 'shingle' : 'clapboard';
  return hash01(b.parcel, 3) < 0.6 ? 'brick' : 'stone';
}

function hex([r, g, b]) {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

/**
 * Compute facade + roof attributes. `ortho` is the optional roof-colour table
 * from scripts/bake_ortho.mjs. Mutates b: adds b.fac and b.roof.
 */
export function describeBuilding(b, ortho, { codes, shops, worship, domes }) {
  const use = useClass(b);
  const legacy = family(b, use);
  const stories = b.stories || Math.max(1, Math.round(b.h / 3.4));

  const code = codes.get(b.parcel);
  const shopSrc = shopSource(b, code, legacy.fam, stories, shops);
  const changeUse = demoted(b, code, shopSrc, use);
  const { wor, rise } = worship.get(b.id) || {};
  let { fam, basis } = legacy;
  if (changeUse) {
    if (/^APT/.test(b.style)) {
      fam = b.yearBuilt >= 1960 ? 'modern' : 'apartment';
      basis = `assessor style ${b.style}`;
    } else ({ fam, basis } = family(b, 'multifamily'));
  }
  if (wor && ['dome', 'gable', 'hall'].includes(wor.form)) {
    fam = 'worship';
    basis = { osm: 'OpenStreetMap', mhc: 'MHC inventory use', assessor: 'assessor use and style' }[wor.src];
  }
  const attached = wor?.form === 'hall' && domes.get(b.parcel)?.fac;
  const garden = changeUse && b.style === 'APT-GARDEN' && fam === 'apartment';

  // ----- wall material
  let mat, matSrc, matBasis;
  const corrMat = b.facadeMaterial && matchKeyword(b.facadeMaterial, CORR_MATERIAL);
  if (corrMat) { mat = corrMat; matSrc = 'verified'; matBasis = `community correction: "${b.facadeMaterial}"`; }
  else if (b.osm?.material && OSM_MATERIAL[b.osm.material]) { mat = OSM_MATERIAL[b.osm.material]; matSrc = 'osm'; matBasis = `OSM building:material=${b.osm.material}`; }
  else {
    matSrc = 'estimated';
    if (fam === 'worship') mat = attached?.m || worshipMaterial(b, legacy.fam, wor.form);
    else mat = garden ? 'brick' : FAMILY_MATERIAL[fam](b.id, b);
  }

  // ----- wall colour
  let col, colSrc;
  if (b.facadeColour && /^#[0-9a-f]{6}$/i.test(b.facadeColour)) { col = b.facadeColour.toLowerCase(); colSrc = 'verified'; }
  else {
    colSrc = 'estimated';
    // Retain the existing garden-apartment hues, including grey brick.
    const finish = garden && matSrc === 'estimated' ? FAMILY_MATERIAL[legacy.fam](b.id, b) : mat;
    let palette = PALETTES[finish];
    if (finish === 'clapboard' && (fam === 'victorian' || fam === 'decker')) palette = PALETTES.victorian.concat(palette);
    if (fam === 'worship' && mat === 'stone') palette = ['#c9bda4', '#b8ad97', '#a89f8e', '#9a958a'];
    col = attached?.c || (wor?.form === 'dome' && mat === 'stone' ? palette[0] : pick(palette, fam === 'worship' ? b.parcel : b.id, 11));
  }

  // ----- roof shape
  let shape, pitch, shapeSrc, shapeBasis;
  const corr = b.roofShape && (OSM_ROOF[String(b.roofShape).toLowerCase()] || matchKeyword(b.roofShape, CORR_ROOF));
  if (corr) { shape = corr; shapeSrc = 'verified'; shapeBasis = `community correction: "${b.roofShape}"`; }
  else if (b.osm?.roof && OSM_ROOF[b.osm.roof]) { shape = OSM_ROOF[b.osm.roof]; shapeSrc = 'osm'; shapeBasis = `OSM roof:shape=${b.osm.roof}`; }
  else { const [s, , why] = roofRule(b, legacy.fam, use); shape = s; shapeSrc = 'estimated'; shapeBasis = why; }
  // pitched forms we can draw well need a simple footprint
  const drawable = b.rings.length === 1 && b.footprintM2 <= 900;
  if (shape !== 'flat' && !drawable && shapeSrc === 'estimated') { shape = 'flat'; shapeBasis = 'complex footprint'; }
  pitch = { flat: 0, gabled: 36, hipped: 26, pyramidal: 30, gambrel: 50, mansard: 60, skillion: 15 }[shape];
  if (shapeSrc === 'estimated' && shape !== 'flat') pitch = roofRule(b, legacy.fam, use)[1] || pitch;

  if (changeUse && shapeBasis === 'commercial block') shapeBasis = 'apartment or lodging block';
  const churchGable = rise && shapeSrc === 'estimated' && !b.osm?.roof && !b.roofShape;
  if (churchGable) { shape = 'gabled'; pitch = 45; shapeBasis = 'church form (estimated)'; }

  // ----- roof colour
  let rc, rcSrc;
  const o = ortho?.[b.id];
  if (b.roofColour && /^#[0-9a-f]{6}$/i.test(b.roofColour)) { rc = b.roofColour.toLowerCase(); rcSrc = 'verified'; }
  else if (o && o[3] >= 12 && o[4] >= 0.4) { rc = hex(o); rcSrc = 'aerial'; }
  else { rc = shape === 'flat' ? pick(['#7d7b76', '#8a8883', '#6f6e6a', '#a9a7a1'], b.id, 5) : pick(['#5b5a58', '#4f4d4b', '#66615c', '#6b5148', '#56595c'], b.id, 5); rcSrc = 'estimated'; }

  b.fac = { fam, b: basis, m: mat, mSrc: matSrc, mBasis: matBasis, c: col, cSrc: colSrc, st: stories, shop: shopSrc ? true : undefined, shopSrc, wor };
  b.roof = { s: shape, p: pitch, sSrc: shapeSrc, sBasis: shapeBasis, c: rc, cSrc: rcSrc, rise: churchGable ? rise : undefined, dome: DOMES[b.id] };
  return b;
}
