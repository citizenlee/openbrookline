// Position, radius and colour read from the MassGIS 2025 aerial. Heights are illustrative.
export const DOMES = {
  'bldg-c4e35a04': { x: 2146, y: 2120, r: 12, drum: 3.2, rise: 9.5, c: '#6a7879' },
};

function kind(b, ...tags) {
  for (const t of tags) {
    if (t?.religion) return t.religion === 'christian' ? 'church' : t.religion === 'jewish' ? 'synagogue' : 'other';
    if (['synagogue', 'church'].includes(t?.building)) return t.building;
  }
  const use = b.mhc?.use || '';
  return /\bSynagogue\b/.test(use) ? 'synagogue' : /\b(Church|Chapel)\b/.test(use) ? 'church' : 'other';
}

// Same minimum-area box over edge directions as the viewer's ridge model.
function box(r) {
  let area = Infinity, width;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const dx = r[i] - r[j], dy = r[i + 1] - r[j + 1], len = Math.hypot(dx, dy);
    if (len < 0.5) continue;
    const along = [], across = [];
    for (let k = 0; k < r.length; k += 2) {
      along.push((r[k] * dx + r[k + 1] * dy) / len);
      across.push((r[k + 1] * dx - r[k] * dy) / len);
    }
    const a = Math.max(...along) - Math.min(...along), w = Math.max(...across) - Math.min(...across);
    if (a * w < area) { area = a * w; width = Math.min(a, w); }
  }
  return { area, width };
}

function formOf(b, k) {
  if (DOMES[b.id]) return { form: 'dome' };
  if (b.style !== 'REL-CHURCH') return { form: 'house' };
  if (b.yearBuilt >= 1960 || /International|Modern/.test(b.mhc?.style)) return { form: 'modern' };
  if (k === 'church' && b.rings.length === 1) {
    const { area, width } = box(b.rings[0]);
    if (b.footprintM2 / area >= 0.60 && width <= 33)
      return { form: 'gable', rise: Math.round(Math.min(8.5, width / 2) * 10) / 10 };
  }
  return { form: 'hall' };
}

export function worshipEvidence(buildings, pois, nearby, codes, poiRaw, osmBT) {
  const points = new Map(), matched = new Set(), largest = new Map(), results = new Map();
  const poiTags = new Map(poiRaw.map(e => [`osm-${e.type}-${e.id}`, e.tags]));
  const buildingTags = new Map(osmBT.map(e => [`${e.type}/${e.id}`, e.tags]));
  for (const p of pois) if (p.cat === 'worship') {
    for (const { building, contains } of nearby(p)) if (contains(p)) points.set(building.id, p);
  }
  function select(b, src) {
    const k = kind(b, poiTags.get(points.get(b.id)?.id), buildingTags.get(b.osm?.id));
    const { form, rise } = formOf(b, k);
    results.set(b.id, { wor: { k, form, src }, rise });
    matched.add(b.parcel);
  }
  for (const b of buildings) {
    if (b.type !== 'BLDG') continue;
    const code = codes.get(b.parcel);
    if (['960', '091', '093'].includes(code) && points.has(b.id)) select(b, 'osm');
    else if (code === '960' && b.style === 'REL-CHURCH') {
      if (/\b(Church(?! Hall)|Synagogue|Chapel)\b/.test(b.mhc?.use)) select(b, 'mhc');
      else if (b.footprintM2 >= 200 && b.footprintM2 > (largest.get(b.parcel)?.footprintM2 || 0)) largest.set(b.parcel, b);
    }
  }
  for (const b of largest.values()) if (!matched.has(b.parcel)) select(b, 'assessor');
  return results;
}
