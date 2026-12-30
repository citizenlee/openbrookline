// Use the assessor's three-character codes verbatim, including leading zeros.
export const ROW_CODES = new Set(['013', '031', '039']);
export const SHOP_CODES = new Set([
  '316', '324', '325', '326', '329', '330', '332', '334',
  '335', '338', '340', '341', '342', '345', '355', '374',
]);
export const SHOP_SOURCES = ['verified', 'survey', 'osm', 'row', 'code'];

export function edgeDistance({ x, y }, ring) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const dx = ring[i] - ring[j], dy = ring[i + 1] - ring[j + 1];
    const px = x - ring[j], py = y - ring[j + 1];
    const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, (px - t * dx) ** 2 + (py - t * dy) ** 2);
  }
  return Math.sqrt(best);
}

function assign(point, nearby, codes) {
  let nearest, distance = Infinity;
  for (const { building, contains } of nearby(point, 6)) {
    if (contains(point)) return building;
    const d = edgeDistance(point, building.rings[0]);
    if (d < distance) { distance = d; nearest = building; }
  }
  // Check eligibility only after finding the nearest footprint.
  if (distance <= 6 && nearest.type === 'BLDG' && !codes.get(nearest.parcel)?.startsWith('1')) return nearest;
}

export function shopEvidence(stores, pois, nearby, codes) {
  const direct = new Map(), byParcel = new Map();
  function record(p, source) {
    const b = assign(p, nearby, codes);
    if (!b) return;
    if (!direct.has(b.id)) direct.set(b.id, source);
    if (!b.parcel) return;
    if (!byParcel.has(b.parcel)) byParcel.set(b.parcel, []);
    byParcel.get(b.parcel).push(p);
  }
  for (const p of stores) if (!/^omit$/i.test(p.name?.trim())) record(p, 'survey');
  for (const p of pois) if (p.cat === 'business') record(p, 'osm');
  return { direct, byParcel };
}

export function shopSource(b, code, fam, stories, evidence) {
  if (b.storefrontName) return 'verified';
  if (evidence.direct.has(b.id)) return evidence.direct.get(b.id);
  const eligible = b.type !== 'OUTBLDG' && ((fam !== 'modern' && b.footprintM2 > 60) || stories <= 3);
  if (!eligible) return;
  if (ROW_CODES.has(code) && b.type === 'BLDG' &&
      evidence.byParcel.get(b.parcel)?.some(p => edgeDistance(p, b.rings[0]) <= (b.h <= 8.5 ? 25 : 12))) return 'row';
  if (SHOP_CODES.has(code)) return 'code';
}
