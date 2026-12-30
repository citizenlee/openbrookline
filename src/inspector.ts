import roofs from './pierceRoofs.json';
// Inspector panel content + "Suggest a correction" generator.
import type { Building, Parcel, Poi, Road, Stop, Tree, World, CorrectionRecord } from './data';
import { toLonLat } from './data';
import { treeForm } from './trees';
import { useCategory, USE_COLOURS } from './buildings';
import { CONFIG } from './config';

export type Selection =
  | { kind: 'building'; index: number; f: Building }
  | { kind: 'parcel'; index: number; f: Parcel }
  | { kind: 'tree'; index: number; f: Tree }
  | { kind: 'parking'; index: number; f: World['parking'][number] }
  | { kind: 'road'; index: number; f: Road }
  | { kind: 'station' | 'busstop'; index: number; f: Stop }
  | { kind: 'poi'; index: number; f: Poi };

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const num = (n?: number, d = 0) => (n == null ? '' : n.toLocaleString('en-US', { maximumFractionDigits: d }));
const money = (n?: number) => (n ? `$${n.toLocaleString('en-US')}` : '');

function kv(rows: [string, unknown, string?][]) {
  const r = rows.filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!r.length) return '';
  return `<dl class="kv">${r.map(([k, v, note]) => `<dt>${esc(k)}</dt><dd>${v}${note ? ` <small>${esc(note)}</small>` : ''}</dd>`).join('')}</dl>`;
}
function section(title: string, body: string, note?: string) {
  if (!body) return '';
  return `<div class="insp-section"><h3>${esc(title)}</h3>${body}${note ? `<p class="src-note">${note}</p>` : ''}</div>`;
}
function badge(kind: 'measured' | 'estimated' | 'verified' | 'illustrative', text: string) {
  return `<span class="badge ${kind}">${esc(text)}</span>`;
}
function correctionsBlock(list?: CorrectionRecord[]) {
  if (!list?.length) return '';
  return section(
    'Community corrections',
    list
      .map((c) => kv([
        ['Correction', `<span class="id-chip">${esc(c.id)}</span>`],
        ['Fields', esc(c.fields.join(', '))],
        ['Date', esc(c.date)],
        ['Method', esc(c.method)],
        ['Source', c.sourceUrl ? `<a href="${esc(c.sourceUrl)}" target="_blank" rel="noopener">${esc(c.source)}</a>` : esc(c.source)],
        ['Contributor', esc(c.contributor)],
        ['Evidence', esc(c.evidence || c.photo)],
        ['Note', esc(c.note)],
      ]))
      .join('<hr style="border:0;border-top:1px dashed #d9d0bf">')
  );
}

function trafficSection(r: Road, world: World) {
  const t = world.traffic?.segments[r.id];
  if (!t || !world.traffic) return '';
  const [aadt, deriv, year, k, d, share] = t;
  const T = world.traffic;
  const isDefault = deriv < 0;
  return section('Traffic volume', kv([
    ['AADT', `${num(aadt)} vehicles/day <small>(two-way)</small>`, isDefault ? 'estimated: road-class default' : `MassDOT, ${esc(T.deriv[String(deriv)] || `code ${deriv}`)}${year ? `, ${year}` : ''}`],
    ['Design-hour K', k ? `${k}%` : undefined],
    ['Peak direction D', d ? `${d}%` : undefined],
    ['This way carries', r.oneway ? `${Math.round(share * 100)}% (one-way${share < 1 ? ' carriageway of a divided street' : ''})` : '50% each direction'],
  ]), isDefault ? 'No MassDOT segment matched this way; the simulated traffic uses an estimated default for its road class.' : `${esc(T.source)}, matched to this OSM way by position, heading and street name. Only ${T.massdotDerivation['1']?.count ?? 0} Brookline segments are actual counts; most values are grown or modeled by MassDOT.`);
}

const MAT_LABEL: Record<string, string> = { clapboard: 'Clapboard (wood or vinyl siding)', shingle: 'Shingles', brick: 'Brick', stone: 'Stone', stucco: 'Stucco', concrete: 'Concrete', glass: 'Glass curtain wall', metal: 'Metal panels' };
const FAM_LABEL: Record<string, string> = { worship: 'House of worship', decker: 'Triple-decker', colonial: 'Colonial', victorian: 'Victorian', tudor: 'Tudor', cape: 'Cape', ranch: 'Ranch', rowhouse: 'Row house / townhouse', apartment: 'Brick apartment block', commercial: 'Commercial block', modern: 'Modern building', civic: 'Civic / institutional', classical: 'Classical civic', shingle: 'Shingle / Craftsman', stucco: 'Mediterranean', garage: 'Parking garage', outbuilding: 'Garage or outbuilding' };
const swatch = (c: string) => `<i style="display:inline-block;width:12px;height:12px;border-radius:2px;border:1px solid rgba(0,0,0,.2);vertical-align:-2px;margin-right:5px;background:${esc(c)}"></i>`;
function facadeBadges(b: Building) {
  if (!b.fac) return '';
  const f = b.fac.mSrc === 'verified' ? badge('verified', 'Facade: community-verified') : b.fac.mSrc === 'osm' ? badge('measured', 'Facade: OSM tag') : badge('estimated', 'Facade: estimated');
  const r = b.roof.cSrc === 'aerial' ? badge('measured', 'Roof colour: 2025 aerial imagery') : b.roof.cSrc === 'verified' ? badge('verified', 'Roof colour: verified') : badge('estimated', 'Roof colour: estimated');
  return f + r;
}
function facadeSection(b: Building) {
  if (!b.fac) return '';
  const f = b.fac, r = b.roof;
  const shopNote = f.shopSrc && {
    verified: 'community-verified', survey: 'Town Storefront Survey', osm: 'business mapped in OpenStreetMap',
    row: 'estimated: recorded businesses nearby on the same parcel', code: 'estimated from commercial use code',
  }[f.shopSrc];
  const w = f.wor;
  const roofNote = r.sSrc === 'verified' ? 'community-verified' : r.sSrc === 'osm' ? r.sBasis : `estimated: ${r.sBasis}`;
  const srcNote = (src: string, basis?: string) => src === 'verified' ? 'community-verified' : src === 'osm' ? basis || 'OpenStreetMap' : `estimated${basis ? ` from ${basis}` : ''}`;
  return section('Facade & roof (data-informed illustration)', kv([
    ['Type', esc(FAM_LABEL[f.fam] || f.fam), `from ${f.b}`],
    ['Walls', esc(MAT_LABEL[f.m] || f.m), srcNote(f.mSrc, f.mBasis || (f.mSrc === 'estimated' ? f.b : undefined))],
    ['Wall colour', `${swatch(f.c)}${esc(f.c)}`, f.cSrc === 'verified' ? 'community-verified' : 'estimated (typical palette, not observed)'],
    ['Ground floor', f.shop ? (f.shopSrc === 'row' || f.shopSrc === 'code' ? 'Shopfronts (estimated)' : 'Shopfronts') : undefined, shopNote],
    ['Place of worship', w && { church: 'Church', synagogue: 'Synagogue', other: 'Place of worship' }[w.k],
      w && { osm: 'OpenStreetMap', mhc: 'MHC inventory use', assessor: 'assessor use and style' }[w.src]],
    ['Roof shape', `${esc(r.s)}${r.s !== 'flat' ? ` <small>(${r.p}° pitch)</small>` : ''}`, roofNote + (r.rise ? ' · roof height above the walls is illustrative' : '')],
    ['Dome', r.dome && `about ${2 * r.dome.r} m across`, 'position, width and colour from MassGIS 2025 aerial imagery; height illustrative'],
    ['Roof colour', `${swatch(r.c)}${esc(r.c)}`, r.cSrc === 'aerial' ? 'derived from MassGIS 2025 aerial imagery' : r.cSrc === 'verified' ? 'community-verified' : 'estimated (no clean aerial sample)'],
  ]), 'No open public dataset records what Brookline\'s walls look like, so wall material, colour, windows, doors and porches are drawn by documented rules from the assessor style, year built, storeys, use, MHC inventory and OSM tags. Height provenance is separate (above). Know better? Suggest a correction with <code>facade_material</code>, <code>facade_colour</code>, <code>roof_shape</code> or <code>roof_colour</code>.');
}

export function renderInspector(sel: Selection, world: World): string {
  const snap = world.meta.snapshots;
  const actions = `<div class="actions"><button class="btn" data-act="correct">Suggest a correction</button><button class="btn ghost" data-act="walk">Walk here</button><button class="btn ghost" data-act="copylink">Copy link</button></div>`;
  switch (sel.kind) {
    case 'building': {
      const b = sel.f;
      const cat = USE_COLOURS[useCategory(b)].label;
      const profile=roofs[b.id.slice(5) as keyof typeof roofs];
      const heightBadge = b.hProv === 'verified' ? badge('verified', 'Height: community-verified') : b.hProv === 'measured' ? badge('measured', 'Height: measured (public record)') : badge('estimated', 'Height: estimated');
      const title = b.name || b.address || 'Building';
      const sub = b.name && b.address ? b.address : cat;
      return `
        <div class="insp-kind">Building</div>
        <h2 class="insp-title">${esc(title)}</h2>
        <p class="insp-sub">${esc(sub)}${b.zip ? ` · ${esc(b.zip)}` : ''}</p>
        <div class="badges">${badge('measured', 'Footprint: Town GIS')}${heightBadge}${facadeBadges(b)}${b.verified ? badge('verified', 'Community-verified') : ''}</div>
        ${section('Form', kv([
          ['Height', `${num(b.h, 1)} m <small>(${num(b.h / 0.3048, 0)} ft)</small>`],
          ['Height source', esc(b.hSource)],
          ['Shelter display', b.id==='bldg-fdf1b6a9'?'3.5 m base model to match the opposite shelter. Illustrated canopy above.':undefined],
          ['Visual roof estimate', profile ? num('height' in profile ? profile.height : profile.ridge,1)+' m · USGS 2021 LiDAR, '+profile.returns+' building returns' : undefined],
          ['Storeys', b.stories ? esc(b.stories) : undefined, 'Town GIS'],
          ['Footprint', `${num(b.footprintM2)} m² <small>(${num(b.footprintM2 * 10.7639)} sq ft)</small>`],
          ['Ground elev.', `${num(b.gnd, 1)} m`, 'terrain model, not surveyed'],
          ['Type', esc([b.type, b.use].filter(Boolean).join(' · '))],
        ]), `Footprint &amp; height: Town of Brookline GIS BuildingFootprint, snapshot ${esc(snap.brooklineGis)}${b.townEdited ? `; record last edited ${esc(b.townEdited)}` : ''}.`)}
        ${facadeSection(b)}
        ${section('Parcel & assessor record', kv([
          ['Parcel', b.parcel ? `<a href="#" data-goto="${esc(b.parcel)}">${esc(b.parcel.replace('parcel-', ''))}</a>` : undefined],
          ['Use class', esc(b.parcelClass)],
          ['Year built', b.yearBuilt ? esc(b.yearBuilt) : undefined, 'assessor'],
          ['Style', esc(b.style)],
          ['Units', b.units ? esc(b.units) : undefined],
          ['Zoning', esc(b.zoning)],
        ]), `Town of Brookline Parcels joined to MassGIS Level 3 assessor attributes (snapshot ${esc(snap.massgis)}). Owner names are deliberately not shown.`)}
        ${b.mhc ? section('Historic inventory (MACRIS)', kv([
          ['MHC no.', esc(b.mhc.id)],
          ['Historic name', esc(b.mhc.name)],
          ['Built', esc(b.mhc.built)],
          ['Style', esc(b.mhc.style)],
          ['Architect / builder', esc(b.mhc.maker)],
          ['Use', esc(b.mhc.use)],
          ['Designation', esc([b.mhc.designation, b.mhc.legend].filter(Boolean).join(' · '))],
        ]), `Massachusetts Historical Commission Inventory via MassGIS (joined by ${esc(b.mhc.join || 'location')}).`) : ''}
        ${b.historicNote ? section('Historic note', `<p>${esc(b.historicNote)}</p>`) : ''}
        ${b.storefronts?.length || b.storefrontName ? section('Storefronts', `<ul style="margin:6px 0 0;padding-left:18px">${b.storefrontName ? `<li>${esc(b.storefrontName)} <small>(community)</small></li>` : ''}${(b.storefronts || []).map((s) => `<li>${esc(s.name || '—')} <small>${esc([s.type, s.status].filter(Boolean).join(' · '))}</small></li>`).join('')}</ul>`, 'Town of Brookline Storefront Survey.') : ''}
        ${correctionsBlock(b.corrections)}
        ${actions}
        <p class="src-note id-chip">${esc(b.id)}${b.townFeatureId ? ` · town FEATUREID ${esc(b.townFeatureId)}` : ''}${b.osm ? ` · OSM ${esc(b.osm.id)}` : ''}</p>`;
    }
    case 'parcel': {
      const p = sel.f;
      return `
        <div class="insp-kind">Parcel</div>
        <h2 class="insp-title">${esc(p.address || p.parcelId)}</h2>
        <p class="insp-sub">${esc(p.classDesc || '')}</p>
        <div class="badges">${badge('measured', 'Assessor record')}${p.verified ? badge('verified', 'Community-verified') : ''}</div>
        ${section('Assessor', kv([
          ['Parcel ID', esc(p.parcelId)],
          ['Class', esc([p.classCode, p.classDesc].filter(Boolean).join(' · '))],
          ['Land area', p.landAreaSqft ? `${num(p.landAreaSqft)} sq ft <small>(${num(p.landAreaSqft * 0.092903)} m²)</small>` : undefined],
          ['Finished area', p.finishedAreaSqft ? `${num(p.finishedAreaSqft)} sq ft` : undefined],
          ['Year built', p.yearBuilt ? esc(p.yearBuilt) : undefined],
          ['Style', esc(p.style)],
          ['Storeys', p.assessorStories ? esc(p.assessorStories) : undefined],
          ['Units', p.units ? esc(p.units) : undefined],
          ['Zoning', esc(p.zoning)],
          ['Assessor nbhd.', esc(p.assessorNbhd)],
        ]), `Town of Brookline Parcels (snapshot ${esc(snap.brooklineGis)}) + MassGIS L3 FY${esc(p.fy ?? '')} (${esc(p.assessorRecords ?? 0)} assessor record${p.assessorRecords === 1 ? '' : 's'}).`)}
        ${section('Assessed value', kv([
          ['Land', money(p.landValue)],
          ['Building', money(p.buildingValue)],
          ['Total', money(p.totalValue)],
        ]), 'Public assessment values. Owner names and mailing addresses are intentionally not included in Open Brookline.')}
        ${p.historicNote ? section('Historic note', `<p>${esc(p.historicNote)}</p>`) : ''}
        ${correctionsBlock(p.corrections)}
        ${actions}
        <p class="src-note id-chip">${esc(p.id)} · LOC_ID ${esc(p.locId)}</p>`;
    }
    case 'tree': {
      const t = sel.f;
      const form = treeForm(t);
      return `
        <div class="insp-kind">${t.park ? 'Park tree' : 'Street tree'}</div>
        <h2 class="insp-title">${esc(t.common || t.sci || 'Tree')}</h2>
        <p class="insp-sub"><em>${esc(t.sci || '')}</em></p>
        <div class="badges">${t.src === 'town' ? badge('measured', 'Town tree inventory') : badge('measured', 'OpenStreetMap')}${badge('illustrative', 'Crown shape illustrative')}${t.verified ? badge('verified', 'Community-verified') : ''}</div>
        ${section('Inventory record', kv([
          ['Trunk diameter', t.dbh ? `${esc(t.dbh)} in DBH <small>(${num(t.dbh * 2.54)} cm)</small>${t.dbhSuspect ? ' <span class="badge estimated">unusually large: please verify</span>' : ''}` : undefined],
          ['Condition', esc(t.condition)],
          ['Planted', t.planted ? esc(t.planted) : undefined],
          ['Site', esc(t.site)],
          ['Near', esc(t.address)],
          ['Under wires', t.wires ? 'Yes' : undefined],
          ['Genus', esc(t.genus)],
        ]), t.src === 'town' ? `Town of Brookline Tree Inventory (snapshot ${esc(snap.brooklineGis)}).` : `OpenStreetMap natural=tree (snapshot ${esc(snap.osm)}).`)}
        ${section('As drawn', kv([
          ['Drawn height', `${num(form.height, 1)} m`],
          ['Drawn crown', `${num(form.crownR * 2, 1)} m wide`],
        ]), form.trimmed ? 'Illustrative pruning keeps the theatre marquee visible. Canopy dimensions are unmeasured.' : 'Illustrative only: derived from DBH with a generic rule, not a canopy measurement.')}
        ${t.note ? section('Note', `<p>${esc(t.note)}</p>`) : ''}
        ${correctionsBlock(t.corrections)}
        ${actions}
        <p class="src-note id-chip">${esc(t.id)}</p>`;
    }
    case 'parking': {
      const z = sel.f;
      const title = z.kind === 'osm_lane' ? 'Unmarked on-street parking' :
        z.kind === 'other' ? 'Parking restriction' : z.kind.replaceAll('_', ' ');
      return `<div class="insp-kind">Parking · ${esc(title)}</div>
        <h2 class="insp-title">${esc(z.description || z.location || title)}</h2>
        ${section('Parking record', kv([
          ['Regulations', esc(z.regulations)], ['Inventory', z.inventory], ['OSM tags', esc(z.tag)],
          ['Rate', esc(z.rate)], ['Time limit', esc(z.limit)], ['Location ID', esc(z.location)],
          ['Length (ft)', num(z.lengthFt, 1)], ['Source', esc(z.source)],
        ]), 'Cars and markings are illustrative. Check posted signs for current rules.')}
        <button class="btn ghost" data-act="copylink">Copy link</button>`;
    }
    case 'road': {
      const r = sel.f;
      const kindLabel: Record<string, string> = { road: 'Street', sidewalk: 'Sidewalk', crossing: 'Crosswalk', cycleway: 'Cycleway', path: 'Path', steps: 'Steps', pedestrian: 'Pedestrian way' };
      return `
        <div class="insp-kind">${esc(kindLabel[r.kind] || 'Way')}</div>
        <h2 class="insp-title">${esc(r.name || kindLabel[r.kind])}</h2>
        <p class="insp-sub">OSM highway=${esc(r.hw)}${r.ref ? ` · Route ${esc(r.ref)}` : ''}</p>
        <div class="badges">${badge('measured', 'Centreline: OpenStreetMap')}${r.wSrc === 'osm' && r.wTag == null ? badge('measured', 'Width: OSM') : badge('estimated', 'Width: estimated')}${r.verified ? badge('verified', 'Community-verified') : ''}</div>
        ${section('Attributes', kv([
          ['Class', esc(r.hw)],
          ['Drawn width', `${num(r.w, 1)} m`, r.wTag != null ? `fitted between mapped sidewalks; ${r.wSrc === 'osm' ? 'OSM tag' : 'class and lanes'} gave ${num(r.wTag, 1)} m` : r.wSrc === 'osm' ? 'OSM width=*' : 'from class & lanes'],
          ['Lanes', r.lanes ? esc(r.lanes) : undefined],
          ['One-way', r.oneway ? 'Yes' : undefined],
          ['Speed limit', esc(r.maxspeed)],
          ['Surface', esc(r.surface)],
          ['Bike facility', esc(r.bike)],
          ['OSM width tag', r.osmWidthSuspect ? `${esc(r.osmWidthSuspect)} <small>ignored: looks like a right-of-way width</small>` : undefined],
          ['Bridge', r.bridge ? 'Yes' : undefined],
          ['Bikes against one-way', r.bikeContra ? 'Allowed (OSM)' : undefined],
        ]), `© OpenStreetMap contributors, ODbL. Snapshot ${esc(snap.osm)}. <a href="https://www.openstreetmap.org/way/${esc(r.id.replace('osm-way-', ''))}" target="_blank" rel="noopener">View on OSM</a>`)}
        ${trafficSection(r, world)}
        ${correctionsBlock(r.corrections)}
        ${actions}
        <p class="src-note id-chip">${esc(r.id)}</p>`;
    }
    case 'station':
    case 'busstop': {
      const s = sel.f;
      const isGreen = sel.kind === 'station';
      return `
        <div class="insp-kind">${isGreen ? 'MBTA Green Line stop' : 'MBTA bus stop'}</div>
        <h2 class="insp-title">${esc(s.name)}</h2>
        <p class="insp-sub">${isGreen ? esc((s.routes || []).map((r) => r.replace('Green-', '') + ' Branch').join(' · ')) : esc([s.onStreet, s.atStreet].filter(Boolean).join(' @ '))}</p>
        <div class="badges">${badge('measured', 'MBTA V3 API')}${s.verified ? badge('verified', 'Community-verified') : ''}</div>
        ${section('Stop', kv([
          ['MBTA stop id', `<span class="id-chip">${esc(s.mbtaId)}</span>`],
          ['Accessible', s.wheelchair ? 'Wheelchair accessible' : 'Not marked accessible'],
          ['Municipality', esc(s.municipality)],
          ['Ground elev.', `${num(s.g, 1)} m`],
        ]), `MBTA V3 API, snapshot ${esc(snap.mbta)}. <a href="https://www.mbta.com/stops/${esc(s.mbtaId)}" target="_blank" rel="noopener">mbta.com</a>`)}
        ${correctionsBlock(s.corrections)}
        ${actions}
        <p class="src-note id-chip">${esc(s.id)}</p>`;
    }
    case 'poi': {
      const p = sel.f;
      const isMhc = p.id.startsWith('mhc-');
      return `
        <div class="insp-kind">${isMhc ? 'Historic resource' : 'Place'}</div>
        <h2 class="insp-title">${esc(p.name)}</h2>
        <p class="insp-sub">${esc([p.kind, p.addr].filter(Boolean).join(' · '))}</p>
        <div class="badges">${badge('measured', isMhc ? 'MHC Inventory (MassGIS)' : 'OpenStreetMap')}</div>
        ${section('Details', kv([
          ['Built', esc(p.built)],
          ['Style', esc(p.style)],
          ['Architect / builder', esc(p.maker)],
          ['Designation', esc(p.designation)],
          ['MHC no.', esc(p.mhcId)],
          ['Heritage', esc(p.heritage)],
          ['Website', p.website && /^https?:\/\//i.test(p.website) ? `<a href="${esc(p.website)}" target="_blank" rel="noopener">${esc(p.website.replace(/^https?:\/\//, ''))}</a>` : undefined],
          ['Wikipedia', p.wikipedia ? `<a href="https://en.wikipedia.org/wiki/${esc(p.wikipedia.replace(/^en:/, ''))}" target="_blank" rel="noopener">${esc(p.wikipedia.replace(/^en:/, ''))}</a>` : undefined],
        ]))}
        ${correctionsBlock(p.corrections)}
        ${actions}
        <p class="src-note id-chip">${esc(p.id)}</p>`;
    }
  }
}

/** Fields offered in the correction template, with current values. */
function editableSnapshot(sel: Selection): { layer: string; set: Record<string, unknown> } {
  switch (sel.kind) {
    case 'building': {
      const b = sel.f;
      return { layer: 'buildings', set: { name: b.name ?? null, height_m: b.h, stories: b.stories ?? null, address: b.address ?? null, year_built: b.yearBuilt ?? null, facade_material: b.facadeMaterial ?? b.fac?.m ?? null, facade_colour: b.facadeColour ?? b.fac?.c ?? null, roof_shape: b.roofShape ?? b.roof?.s ?? b.osm?.roof ?? null, roof_colour: b.roofColour ?? b.roof?.c ?? null, storefront_name: b.storefrontName ?? null, historic_note: b.historicNote ?? null } };
    }
    case 'parcel': return { layer: 'parcels', set: { address: sel.f.address ?? null, historic_note: sel.f.historicNote ?? null } };
    case 'tree': return { layer: 'trees', set: { common_name: sel.f.common ?? null, scientific_name: sel.f.sci ?? null, dbh_in: sel.f.dbh ?? null, condition: sel.f.condition ?? null, planted: sel.f.planted ?? null } };
    case 'parking': return { layer: 'parking', set: {} };
    case 'road': return { layer: 'roads', set: { name: sel.f.name ?? null, bike: sel.f.bike ?? null, width_m: sel.f.wTag ?? sel.f.w, surface: sel.f.surface ?? null } };
    case 'station': case 'busstop': return { layer: 'stops', set: { name: sel.f.name, wheelchair: !!sel.f.wheelchair } };
    case 'poi': return { layer: 'pois', set: { name: sel.f.name, website: sel.f.website ?? null } };
  }
}

export function selectionCentre(sel: Selection): [number, number] {
  const f = sel.f as unknown as { c?: number[]; x?: number; y?: number; rings?: number[][][] };
  if (sel.kind === 'building') return sel.f.c;
  if (sel.kind === 'parking') {
    const c = sel.f.c;
    if (c.length === 2) return [c[0], c[1]];
    const i = Math.floor((c.length / 2 - 1) / 2) * 2;
    return [(c[i] + c[i+2]) / 2, (c[i+1] + c[i+3]) / 2];
  }
  if (sel.kind === 'road') { const c = sel.f.c; const m = Math.floor(c.length / 4) * 2; return [c[m], c[m + 1]]; }
  if (sel.kind === 'parcel') { const r = sel.f.rings[0][0]; let x = 0, y = 0; for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; } return [x / (r.length / 2), y / (r.length / 2)]; }
  return [f.x!, f.y!];
}

export function correctionTemplate(sel: Selection, world: World) {
  const [x, y] = selectionCentre(sel);
  const [lon, lat] = toLonLat(world.meta, x, y);
  const today = new Date().toISOString().slice(0, 10);
  const snap = editableSnapshot(sel);
  const json = {
    id: `c-${today.replace(/-/g, '')}-${sel.f.id.replace(/[^a-z0-9]/gi, '').slice(-8)}`,
    target: sel.f.id,
    set: Object.fromEntries(Object.entries(snap.set).filter(([, v]) => v !== null)),
    method: 'field-observation | photo | documentary | permit | measurement | local-knowledge',
    source: 'Describe your source: site visit, photo, building permit, assessor card, historic atlas…',
    sourceUrl: '',
    date: today,
    observed: today,
    photo: 'evidence/YYYY-MM-DD-short-description.jpg',
    contributor: 'your name or handle',
    note: 'Edit only the fields in "set" you are correcting and delete the rest.',
    _context: { layer: snap.layer, lat: +lat.toFixed(6), lon: +lon.toFixed(6), current: snap.set, editable: Object.keys(snap.set), viewer: `#select=${sel.f.id}` },
  };
  const jsonText = JSON.stringify(json, null, 2);
  const title = `Correction: ${(sel.f as { name?: string; address?: string }).name || (sel.f as { address?: string }).address || sel.f.id}`;
  const issue = `### Feature\n\`${sel.f.id}\` (${snap.layer}) at ${lat.toFixed(6)}, ${lon.toFixed(6)}\n\n### What is wrong?\n<!-- e.g. "This building is 4 storeys, not 3" -->\n\n### What should it be?\n\n### Evidence (date + source or photo)\n- Date observed: ${today}\n- Source / link / photo:\n\n### Current values in Open Brookline\n\`\`\`json\n${JSON.stringify(snap.set, null, 2)}\n\`\`\`\n\n### Ready-to-merge correction (optional)\n\`\`\`json\n${jsonText}\n\`\`\`\n`;
  const issueUrl = CONFIG.repoUrl ? `${CONFIG.repoUrl}/issues/new?${new URLSearchParams({ title, body: issue, labels: 'correction' })}` : '';
  return { jsonText, issue, issueUrl, title };
}
