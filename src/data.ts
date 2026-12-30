// Types and loaders for the baked layers in public/data/.
// Coordinates are local metres: [x east, y north]. In three.js space a data
// point (x, y) at elevation e becomes Vector3(x, e, -y).

export type Provenance = 'measured' | 'estimated' | 'verified';

export interface CorrectionRecord {
  id: string;
  date: string;
  method?: string;
  source: string;
  sourceUrl?: string;
  note?: string;
  photo?: string;
  contributor?: string;
  evidence?: string;
  fields: string[];
}

interface Correctable {
  id: string;
  verified?: boolean;
  corrections?: CorrectionRecord[];
  baseline?: Record<string, unknown>;
  note?: string;
}

export interface Building extends Correctable {
  rings: number[][];
  h: number;
  hProv: Provenance;
  hSource: string;
  base: number;
  gnd: number;
  type: string;
  use?: string;
  name?: string;
  nameSource?: string;
  address?: string;
  zip?: string;
  stories?: number;
  heightFt?: number;
  footprintM2: number;
  townFeatureId?: string;
  townEdited?: string;
  parcel?: string;
  parcelClass?: string;
  yearBuilt?: number;
  style?: string;
  zoning?: string;
  units?: number;
  mhc?: { id?: string; name?: string; built?: string; style?: string; maker?: string; use?: string; designation?: string; legend?: string; join?: string };
  osm?: { id: string; name?: string; levels?: number; roof?: string; material?: string };
  storefronts?: { name?: string; status?: string; type?: string }[];
  facadeMaterial?: string;
  facadeColour?: string;
  roofShape?: string;
  roofColour?: string;
  /** facade: family, family basis, material + source/basis, colour + source, storeys, shopfront */
  fac: { fam: string; b: string; m: string; mSrc: 'estimated' | 'osm' | 'verified'; mBasis?: string; c: string; cSrc: 'estimated' | 'verified'; st: number;
    shop?: boolean;
    shopSrc?: 'verified' | 'survey' | 'osm' | 'row' | 'code';
    wor?: { k: 'church' | 'synagogue' | 'other'; form: 'dome' | 'gable' | 'hall' | 'modern' | 'house'; src: 'osm' | 'mhc' | 'assessor' };
  };
  /** roof: shape, pitch (deg), shape source + basis, colour + source */
  roof: { s: string; p: number; sSrc: 'estimated' | 'osm' | 'verified'; sBasis: string; c: string; cSrc: 'aerial' | 'estimated' | 'verified';
    rise?: number;
    dome?: { x: number; y: number; r: number; drum: number; rise: number; c: string };
  };
  storefrontName?: string;
  historicNote?: string;
  c: [number, number];
}

export interface Parcel extends Correctable {
  rings: number[][][];
  parcelId: string;
  address?: string;
  classCode?: string;
  classDesc?: string;
  assessorNbhd?: string;
  landAreaSqft?: number;
  finishedAreaSqft?: number;
  landValue?: number;
  buildingValue?: number;
  totalValue?: number;
  locId?: string;
  yearBuilt?: number;
  style?: string;
  assessorStories?: number;
  units?: number;
  zoning?: string;
  assessorRecords?: number;
  fy?: number;
  historicNote?: string;
}

export interface Tree extends Correctable {
  x: number; y: number; g: number;
  dbh?: number; dbhSuspect?: boolean; common?: string; sci?: string; genus?: string; planted?: number; condition?: string; site?: string;
  park?: boolean; wires?: boolean; address?: string; src: 'town' | 'osm'; leafType?: string;
}

export type BikeSideKind = 'track' | 'buffered' | 'lane' | 'shared';
export interface Road extends Correctable {
  // Runtime estimates derived from projected parking candidates.
  parkLeft?: boolean; parkRight?: boolean;
  /** width in the data when the viewer drew the street narrower to fit its mapped sidewalks (roadFit.ts) */
  wTag?: number;
  kind: 'road' | 'sidewalk' | 'crossing' | 'cycleway' | 'path' | 'steps' | 'pedestrian';
  hw: string; name?: string; ref?: string; w: number; wSrc: string; lanes?: number; lanesForward?: number; lanesBackward?: number; oneway?: boolean; maxspeed?: string;
  surface?: string; bike?: string; bikeKind?: 'track' | 'buffered' | 'lane' | 'shared'; bikeContra?: boolean;
  /** per-side bike facility relative to the stored direction of c; Dir: 1 with it, -1 against, 0 both ways */
  bikeL?: BikeSideKind; bikeR?: BikeSideKind; bikeLDir?: number; bikeRDir?: number; osmWidthSuspect?: string; bridge?: boolean; tunnel?: boolean; layer?: number; c: number[];
}

export interface LandcoverFeature { id: string; kind: string; name?: string; operator?: string; access?: string; area: number; rings: number[][] }
export interface Waterway { id: string; kind: string; name?: string; c: number[] }

export interface Stop extends Correctable {
  mbtaId: string; name: string; routes?: string[]; x: number; y: number; g: number; wheelchair?: boolean; municipality?: string;
  inTown?: boolean; onStreet?: string; atStreet?: string;
}
export interface TransitData {
  lines: { id: string; route: string; name: string; source: string; c: number[] }[];
  rails: { id: string; kind: string; name?: string; tunnel?: boolean; bridge?: boolean; c: number[] }[];
  platforms: { id: string; name?: string; c: number[] }[];
  stations: Stop[];
  busRoutes: { id: string; ref: string; name?: string; operator?: string; segs: number[][] }[];
  busStops: Stop[];
}

export interface Poi extends Correctable {
  name: string; cat: string; x: number; y: number; g: number; landmark?: boolean; kind?: string; addr?: string;
  website?: string; wikidata?: string; wikipedia?: string; heritage?: string;
  mhcId?: string; built?: string; style?: string; maker?: string; designation?: string;
}
export interface PlacesData {
  neighborhoods: { id: string; name: string; place: string; x: number; y: number; g: number }[];
  pois: Poi[];
  historic: Poi[];
}

export interface TourStop { key: string; title: string; blurb: string; x: number; y: number; g: number; dist: number; heading: number; pitch: number; anchoredTo: string }
export type SearchEntry = [label: string, kind: string, x: number, y: number, ref: string | null, extra: string | null];

export interface Meta {
  built: string;
  origin: { lat: number; lon: number };
  terrain: { cell: number; x0: number; y0: number; w: number; h: number; min: number; max: number };
  counts: Record<string, number>;
  snapshots: Record<string, string>;
  heightCounts: Record<string, number>;
  metresPerStorey: number;
  townAreaKm2: number;
}

export interface Catalog { layers: { id: string; title: string; source: string; sourceUrl: string; license: string; snapshot: string; featureCount: number; provenance: string; notes?: string; gaps?: string; illustrative?: string; estimated?: string }[] }

/** traffic.json: MassDOT AADT matched to OSM roads, plus estimated time profiles */
export interface TrafficData {
  source: string; sourceUrl: string; snapshot: string; massdotSegments: number;
  massdotDerivation: Record<string, { label: string; count: number }>;
  deriv: Record<string, string>;
  classDefaults: Record<string, number>;
  profiles: { weekdayHourShare: number[]; weekendHourShare: number[]; dayOfWeek: number[]; month: number[]; provenance: string; basis: string };
  stats: { matched: number; defaulted: number; byDeriv: Record<string, number>; dividedCarriageways?: number };
  /** road id → [aadt, deriv (-1 = class default), year, K %, D %, dirShare] */
  segments: Record<string, [number, number, number, number, number, number]>;
}

export interface ConstructionSource { name: string; url: string; date: string; record?: string; recordType?: string; recordStatus?: string; recordCreated?: string }
export interface ConstructionSite {
  id: string; name: string; address: string; parcel?: string; x: number; y: number; g: number;
  status: 'under construction' | 'active permit' | 'approved not started' | 'proposed';
  label: string; tier: 'sign' | 'planning' | 'permit'; defaultOn: boolean;
  title?: string; headline?: string; near?: string; description: string; notes?: string; confidence?: string; locatedBy?: string;
  checked: string; source: ConstructionSource; more: ConstructionSource[];
}
export interface ConstructionData { source: string; snapshot: string; provenance: string; tiers: Record<string, number>; caveat: string; excluded: { id: string; why: string }[]; sites: ConstructionSite[] }

export interface StreetObject {
  id: string;
  kind: 'bench'|'picnic'|'mailbox'|'lamp'|'hydrant'|'signal'|'fountain'|'bin'|'bike'|'rack'|'station'|'shelter'|'person';
  x: number; y: number; angle: number; reach?: number;
  provenance: 'measured'|'illustrative';
  sourceId?: string;
}

export interface Parking {
  id: string; source: string; dataset: 'osm' | 'meters' | 'lots' | 'onstreet' | 'offstreet';
  kind: 'metered' | 'permit' | 'time_limited' | 'loading' | 'no_parking' | 'public_lot' | 'osm_lane' | 'private' | 'public' | 'other';
  regulations?: string; tag?: string; inventory?: number; location?: string | number;
  description?: string; rate?: string; limit?: string; lengthFt?: number;
  c: number[]; rings?: number[][][]; road?: string; side?: number;
}

export interface World {
  parking: Parking[];
  objects: StreetObject[];
  meta: Meta;
  terrain: Int16Array;
  boundary: number[][];
  buildings: Building[];
  parcels: Parcel[];
  trees: Tree[];
  treeRows: { id: string; c: number[] }[];
  roads: Road[];
  landcover: LandcoverFeature[];
  waterways: Waterway[];
  transit: TransitData;
  places: PlacesData;
  tour: TourStop[];
  search: SearchEntry[];
  traffic: TrafficData | null;
  construction: ConstructionData | null;
  corrections: { applied: (CorrectionRecord & { target: string; layer: string })[]; errors: string[] };
}

const base = `${import.meta.env.BASE_URL}data/`;

export const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));

export interface CoarseBuildings { types: string[]; data: number[] }

type Progress = (fraction: number) => void;
const delays = [300, 900, 2000];

export class DownloadError extends Error {}

async function get(file: string, onProgress?: (loaded: number, total: number) => void) {
  for (let attempt = 0; ; attempt++) {
    let res: Response | undefined;
    try {
      res = await fetch(base + file);
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        throw new DownloadError(`Failed to load ${file}: HTTP ${res.status}`);
      }
      const total = Number(res.headers.get('Content-Length'));
      // Fetch exposes decoded bytes, while compressed lengths describe wire bytes.
      if (!onProgress || !res.body || !(total > 0) || res.headers.has('Content-Encoding')) {
        return file.endsWith('.bin') ? await res.arrayBuffer() : await res.json();
      }
      const reader = res.body.getReader();
      const bytes = new Uint8Array(total);
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes.set(value, loaded);
        loaded += value.length;
        onProgress(loaded, total);
      }
      if (loaded !== total) throw new DownloadError(`Incomplete download of ${file}`);
      return file.endsWith('.bin') ? bytes.buffer : JSON.parse(new TextDecoder().decode(bytes));
    } catch (err) {
      const transient = !res || res.status >= 500 || [408, 429].includes(res.status)
        || (res.ok && (err instanceof TypeError || err instanceof DownloadError || err instanceof DOMException));
      if (!transient || attempt >= delays.length) {
        if (transient && !(err instanceof DownloadError)) throw new DownloadError(`${file}: ${err}`);
        throw err;
      }
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
}

// Equal file weights keep the denominator stable as response headers arrive.
async function download(files: string[], progress?: Progress) {
  const fractions = files.map(() => 0);
  let active = true;
  try {
    return await Promise.all(files.map(async (file, i) => {
      const report = (fraction: number) => {
        if (!active || !progress || fraction <= fractions[i]) return;
        fractions[i] = fraction;
        progress(fractions.reduce((a, b) => a + b, 0) / files.length);
      };
      const result = await get(file, progress && ((loaded, total) => report(loaded / total)));
      report(1);
      return result;
    }));
  } finally {
    active = false;
  }
}

export async function loadLayout(progress: (fraction: number) => void) {
  const files = ['meta.json', 'terrain.bin', 'boundary.json', 'tour.json', 'buildings_coarse.json', 'roads_coarse.json'];
  const [meta, terrain, boundary, tour, blocks, roads] = await download(files, progress);
  // Keep one world reference throughout refinement, including for automation.
  const world: World = {
    meta, terrain: new Int16Array(terrain), boundary: boundary.rings, tour,
    parking: [], objects: [], buildings: [], parcels: [], trees: [], treeRows: [], roads: [], landcover: [], waterways: [],
    transit: { lines: [], rails: [], platforms: [], stations: [], busRoutes: [], busStops: [] },
    places: { neighborhoods: [], pois: [], historic: [] }, search: [], corrections: { applied: [], errors: [] },
    traffic: null, construction: null,
  };
  return { world, blocks: blocks as CoarseBuildings, roads: roads as number[][] };
}

export async function loadStreets(world: World, onProgress?: Progress) {
  const [land, roads, transit, places, search, corrections, traffic, construction, parking] = await download(
    ['landcover', 'roads', 'transit', 'places', 'search', 'corrections_applied', 'traffic', 'construction', 'parking']
      .map(name => name + '.json'), onProgress);
  Object.assign(world, { landcover: land.features, waterways: land.waterways, roads: roads.features,
    transit, places, search, corrections, traffic, construction, parking: parking.features });
}

export async function loadFeatures(world: World, layer: 'buildings' | 'parcels' | 'trees' | 'objects', onProgress?: Progress) {
  const [data] = await download([layer + '.json'], onProgress);
  world[layer] = data.features;
  if (layer === 'trees') world.treeRows = data.rows;
  await nextFrame();
}

/** Bilinear terrain sampler in metres above sea level. */
export function makeGround(meta: Meta, t: Int16Array) {
  const { cell, x0, y0, w, h } = meta.terrain;
  return (x: number, y: number): number => {
    const fx = (x - x0) / cell, fy = (y - y0) / cell;
    const i = Math.max(0, Math.min(w - 2, Math.floor(fx)));
    const j = Math.max(0, Math.min(h - 2, Math.floor(fy)));
    const u = Math.max(0, Math.min(1, fx - i)), v = Math.max(0, Math.min(1, fy - j));
    const a = t[j * w + i], b = t[j * w + i + 1], c = t[(j + 1) * w + i], d = t[(j + 1) * w + i + 1];
    return (a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v) / 10;
  };
}

/** Convert local metres back to WGS84 (inverse of scripts/lib/geo.mjs project()). */
export function toLonLat(meta: Meta, x: number, y: number): [number, number] {
  const R = 6378137;
  const kx = (Math.PI / 180) * R * Math.cos((meta.origin.lat * Math.PI) / 180);
  const ky = (Math.PI / 180) * R;
  return [x / kx + meta.origin.lon, y / ky + meta.origin.lat];
}

export function pairs(flat: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

export interface NewsItem {
  id: string; title: string; source: string; url: string; date: string;
  place: string; kind: 'address'|'intersection'|'landmark'|'transit'|'neighborhood'|'street';
  x: number; y: number; ref: string | null;
}
export interface NewsData { schema: 1; updated: string; items: NewsItem[] }

export async function loadNews(): Promise<NewsData | null> {
  try {
    const response = await fetch(base + 'news.json', { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const doc: NewsData = await response.json();
    if (doc.schema !== 1 || !Array.isArray(doc.items) || !Number.isFinite(Date.parse(doc.updated))) return null;
    doc.items = doc.items.filter(p => {
      try {
        return Number.isFinite(p.x) && Number.isFinite(p.y) && typeof p.title === 'string' && p.title.trim() &&
          new URL(p.url).protocol === 'https:' && typeof p.id === 'string' && typeof p.place === 'string' &&
          typeof p.source === 'string' && Number.isFinite(Date.parse(p.date));
      } catch { return false; }
    });
    return doc;
  } catch { return null; }
}
