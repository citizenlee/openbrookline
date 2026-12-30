import { cornerLocals } from './localPlacement';
import { explore } from './explore';
import { buildingPreview } from './buildingPreview';
import { objectTiles } from './objectTiles';
import { streetProbe } from './shopGlass';
import { fieldNotes, type Pin } from './notes';
import { riderSurface } from './rider/surface';
import { world as riderLight } from './rider/materials';
import { StreetObjects } from './objects';
import { objectGround } from './objectGround';
import './style.css';
import './touch.css';
import './hud.css';
import './owl.css';
import type { NewsOwl } from './newsOwl';
import { buildStorefronts } from './storefronts';
import { setupTouch } from './touch';
import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { DownloadError, loadLayout, loadStreets, loadFeatures, nextFrame, makeGround, toLonLat, pairs, type SearchEntry, type Catalog } from './data';
import { buildBlocks, buildRoadSketch } from './coarse';
import { buildCoarseTerrain, buildTerrain, pickGround, LANDCOVER_COLORS } from './terrain';
import { BuildingLayer, USE_COLOURS, PROV_COLOURS, AGE_RAMP, HEIGHT_RAMP, type ColourMode } from './buildings';
import { buildParking, parkingSpaces } from './parking';
import { buildMissingWalks, buildStreets, buildParcelLines, buildTransitLines, buildStops, STREET_LEGEND, GREEN } from './linear';
import { TreeLayer } from './trees';
import { LabelLayer, type LabelSpec } from './labels';
import { WalkControls } from './walk';
import { solarDirection, solarPositionOn, formatTime, SEASONS, type Season } from './sun';
import { Footprints } from './footprints';
import { RoadNet } from './roadnet';
import { fitWidths } from './roadFit';
import { RideControls, brakingDecel, type RideKind } from './ride';
import { Atmosphere, WEATHER, QUALITY, type Weather, type Quality } from './atmosphere';
import { TrafficSim, transitVehicles, DAYS, MONTHS } from './traffic';
import type { TrainBox } from './trolley';
import { BUS_HALF_WIDTH, type BusBox } from './vehicleLanes';
import { LiveTransit } from './liveTransit';
import { renderInspector, correctionTemplate, selectionCentre, type Selection } from './inspector';
import { ConstructionLayer, constructionCard } from './construction';
import type { ConstructionSite } from './data';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

type Mode = 'atlas' | 'walk' | 'bike' | 'drive' | 'jet' | 'xray';
const RIDE_MODES: Mode[] = ['bike', 'drive', 'jet'];
const isRide = (m: Mode) => RIDE_MODES.includes(m);
const isStreet = (m: Mode) => m === 'walk' || isRide(m);
const COOLIDGE_START = { x: 1570.9, y: 1972.5, heading: 325 };
const CORNER_APPROACH = { x: 1592.6, y: 1933, heading: 348 };
type LayerKey = 'news' | 'parking' | 'objects' | 'buildings' | 'parcels' | 'streets' | 'bike' | 'trees' | 'parks' | 'transit' | 'landmarks' | 'construction' | 'planning' | 'permits';

/** animated pedestrians within 75 m: fewer on phones and fanless laptops */
const PEOPLE_CAP: Record<Quality, number> = { low: 10, medium: 16, high: 18 };

async function main() {
  function meter(id: 'loading' | 'refine', value: number) {
    const bar = $(`#${id}-bar`);
    const label = $(`#${id}-percent`);
    if (bar.style.width === value + '%') return;
    bar.style.width = label.textContent = value + '%';
    bar.parentElement!.setAttribute('aria-valuenow', String(value));
  }
  const hash = new URLSearchParams(location.hash.slice(1));
  const mobile = matchMedia('(pointer: coarse)').matches || /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || innerWidth < 768;
  const defaultQuality = mobile ? 'low' : 'high';
  const requested = hash.get('quality') as Quality;
  const quality = Object.hasOwn(QUALITY, requested) ? requested : defaultQuality;
  const { world, blocks, roads } = await loadLayout(f => { meter('loading', Math.round(f * 85)); });
  $('#loading-text').textContent = 'Drawing town layout…';
  await nextFrame();
  const ground = makeGround(world.meta, world.terrain);

  // ------------------------------------------------------------ renderer & scene
  const canvas = $('#scene') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, mobile ? 1 : 2));
  renderer.info.autoReset = false; // reset once per frame in tick()
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  let newsOwl: NewsOwl | undefined;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.5, 30000);

  const hemi = new THREE.HemisphereLight('#f6f4ee', '#a99c86', 1.0);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff4e0', 2.4);
  sun.castShadow = true;
  const initShadow = QUALITY[quality].shadowMap;
  sun.shadow.mapSize.set(initShadow, initShadow);
  sun.shadow.bias = -0.000003;
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 6000;
  sun.shadow.radius = 1.65;
  scene.add(sun, sun.target);
  const probe=streetProbe(renderer,scene,camera);
  const atmosphere = new Atmosphere(renderer, scene, camera, sun, hemi, quality);

  // ------------------------------------------------------------ layers
  const terrainSketch = buildCoarseTerrain(world, ground);
  let massing: ReturnType<typeof buildBlocks> | null = buildBlocks(blocks);
  let roadSketch: ReturnType<typeof buildRoadSketch> | null = buildRoadSketch(roads, ground);
  scene.add(terrainSketch, massing, roadSketch);

  let terrain: Awaited<ReturnType<typeof buildTerrain>>;
  let spaces: ReturnType<typeof parkingSpaces>;
  let parking: ReturnType<typeof buildParking>;
  let infill: Awaited<ReturnType<typeof buildMissingWalks>>;
  let streets: Awaited<ReturnType<typeof buildStreets>>;
  let transit: THREE.Group, fleet: THREE.Group;
  let roadNet: RoadNet, traffic: TrafficSim, construction: ConstructionLayer, labels: LabelLayer;
  let footprints: Footprints, buildings: BuildingLayer, walk: WalkControls, ride: RideControls;
  let streamObjects:((x:number,y:number)=>void)|undefined;
  let trees: TreeLayer, objects: StreetObjects, stops: ReturnType<typeof buildStops>;
  let parcelLines: THREE.LineSegments;
  let colour: ColourMode = 'real';

  // ------------------------------------------------------------ controls
  const controls = new MapControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.panSpeed = 1.15;
  controls.rotateSpeed = 0.9;
  controls.zoomSpeed = 1.15;
  controls.screenSpacePanning = false;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.minDistance = 8;
  controls.maxDistance = 9000;
  controls.zoomToCursor = true;
  function frame(x: number, y: number, dist: number, heading: number, pitch: number) {
    const h = (heading * Math.PI) / 180, p = (pitch * Math.PI) / 180;
    const target = new THREE.Vector3(x, ground(x, y), -y);
    const pos = target.clone().add(new THREE.Vector3(-Math.sin(h) * dist * Math.cos(p), dist * Math.sin(p), Math.cos(h) * dist * Math.cos(p)));
    // Centre shallow neighbourhood orbits on the elevation, leaving room
    // for the roofline. Raise both points equally to preserve orbit angles.
    const lift = Math.min(10.5, dist*.20) * THREE.MathUtils.smoothstep(dist, 12, 30)
      * (1-THREE.MathUtils.smoothstep(dist, 58, 80)) * (1-THREE.MathUtils.smoothstep(pitch, 18, 26));
    target.y += lift;
    pos.y += lift;
    return { target, pos };
  }
  let anim: { t0: number; dur: number; fromPos: THREE.Vector3; fromTgt: THREE.Vector3; toPos: THREE.Vector3; toTgt: THREE.Vector3 } | null = null;
  function flyTo(x: number, y: number, dist = 400, heading?: number, pitch = 40, dur = 1400) {
    newsOwl?.stopFollow();
    if (isStreet(mode)) setMode('atlas');
    if (heading == null) {
      const d = camera.position.clone().sub(controls.target);
      heading = (Math.atan2(-d.x, d.z) * 180) / Math.PI;
    }
    const f = frame(x, y, dist, heading, pitch);
    anim = { t0: performance.now(), dur, fromPos: camera.position.clone(), fromTgt: controls.target.clone(), toPos: f.pos, toTgt: f.target };
  }
  function jumpTo(x: number, y: number, dist: number, heading: number, pitch: number) {
    newsOwl?.stopFollow();
    anim = null; // an instant jump cancels any fly-to still in progress
    const f = frame(x, y, dist, heading, pitch);
    camera.position.copy(f.pos);
    controls.target.copy(f.target);
    controls.update();
  }

  // ------------------------------------------------------------ labels
  function buildLabels() {
    const specs: LabelSpec[] = [];
    for (const n of world.places.neighborhoods) specs.push({ text: n.name, cls: 'nbhd', x: n.x, y: n.g + 40, z: -n.y, priority: 100, maxDist: 9000, layer: 'landmarks' });
    world.transit.stations.forEach((s, i) => {
      if (!s.routes?.some((r) => r === 'Green-C' || r === 'Green-D')) return;
      specs.push({ text: s.name, cls: 'stn', x: s.x, y: s.g + 13, z: -s.y, priority: 80, maxDist: 2600, layer: 'transit', onClick: () => select({ kind: 'station', index: i, f: s }, true) });
    });
    const CAT_STYLE: Record<string, [number, number, string]> = {
      civic: [62, 2600, '#a8442a'], library: [62, 2600, '#a8442a'], museum: [64, 3200, '#7a4a8a'], culture: [58, 2200, '#7a4a8a'], historic: [50, 1800, '#8a6d2a'],
      park: [52, 2400, '#5a8a3a'], school: [42, 1500, '#2f5d8a'], worship: [36, 1200, '#6a6a6a'], tourism: [40, 1500, '#7a4a8a'], business: [8, 250, '#b07a3a'], amenity: [10, 420, '#888'],
    };
    world.places.pois.forEach((p, i) => {
      const st = CAT_STYLE[p.cat] || CAT_STYLE.amenity;
      if (!p.landmark && p.cat !== 'business') return;
      specs.push({ text: p.name, cls: 'poi', dot: st[2], x: p.x, y: p.g + 8, z: -p.y, priority: st[0], maxDist: st[1], minDist: p.cat === 'business' ? 55 : 0, layer: 'landmarks', onClick: () => select({ kind: 'poi', index: i, f: p }, true) });
    });
    labels = new LabelLayer($('#labels'), specs);
  }

  // ------------------------------------------------------------ layer toggles
  const layerState: Record<LayerKey, boolean> = { news: true, parking: true, objects: true, buildings: true, parcels: false, streets: true, bike: true, trees: true, parks: true, transit: true, landmarks: true, construction: true, planning: false, permits: false };
  function renderLayers() {
    const LAYERS: { key: LayerKey; name: string; sw: string; count: number | undefined }[] = [
      { key: 'news', name: 'News Owl', sw: '#8a6a4a', count: newsOwl?.api.stories().length ?? 0 },
      { key: 'buildings', name: 'Buildings', sw: '#e6d3b3', count: world.meta.counts.buildings },
      { key: 'parcels', name: 'Parcels / lots', sw: '#8c6a48', count: world.meta.counts.parcels },
      { key: 'streets', name: 'Streets & sidewalks', sw: '#b5aea2', count: world.meta.counts.roads + world.meta.counts.sidewalks + world.meta.counts.crossings + world.meta.counts.paths },
      { key: 'parking', name: 'Parking & zones', sw: '#27a6b2', count: world.parking.length || undefined },
      { key: 'objects', name: 'Street objects & people', sw: '#356277', count: world.meta.counts.objects },
      { key: 'bike', name: 'Bike lanes & cycleways', sw: '#3f9a5d', count: world.meta.counts.roadsWithBikeFacility + world.meta.counts.cycleways },
      { key: 'trees', name: 'Street trees & canopy', sw: '#7d9b58', count: world.meta.counts.treesTownInventory + world.meta.counts.treesOsmOnly },
      { key: 'parks', name: 'Parks & water', sw: LANDCOVER_COLORS.park, count: world.meta.counts.landcover },
      { key: 'transit', name: 'Transit: Green Line & bus', sw: GREEN, count: world.meta.counts.greenLineStopsInTown + world.meta.counts.busStopsInTown },
      { key: 'landmarks', name: 'Landmarks & names', sw: '#a8442a', count: labels ? world.places.pois.filter((p) => p.landmark).length + world.places.neighborhoods.length : undefined },
      { key: 'construction', name: 'Construction signs', sw: '#e8772e', count: construction?.count('default') },
      { key: 'planning', name: 'Proposals (not started)', sw: '#3b6f96', count: construction?.count('planning') },
      { key: 'permits', name: 'Routine building permits', sw: '#f2c230', count: construction?.count('permit') },
    ];
    $('#layer-list').innerHTML = LAYERS.map((l) => `<label class="layer"><input type="checkbox" data-layer="${l.key}" ${layerState[l.key] ? 'checked' : ''}/><span class="sw" style="background:${l.sw}"></span><span class="name">${l.name}</span><span class="count">${l.count?.toLocaleString() ?? '…'}</span></label>`).join('');
  }
  renderLayers();
  let storefronts: THREE.Group | undefined;
  function applyLayers() {
    newsOwl?.setVisible(layerState.news);
    if (parking) { parking.group.visible = layerState.parking; parking.highlight(mode === 'xray'); }
    if (infill) infill.mesh.visible = layerState.streets;
    if (storefronts) storefronts.visible = layerState.buildings;
    (massing ?? buildings.group).visible = layerState.buildings;
    (roadSketch ?? streets.streets).visible = layerState.streets;
    if (parcelLines) parcelLines.visible = layerState.parcels;
    else if (layerState.parcels) void ensureParcels();
    if (streets) streets.bike.visible = layerState.bike;
    if (trees) trees.group.visible = layerState.trees;
    if (transit) transit.visible = layerState.transit;
    if (stops) { stops.group.visible = layerState.transit; }
    if (construction) {
      construction.show = { construction: layerState.construction, planning: layerState.planning, permits: layerState.permits };
      construction.apply();
    }
    if (labels) {
      labels.hiddenLayers.clear();
      if (!layerState.landmarks) labels.hiddenLayers.add('landmarks');
      if (!layerState.transit) labels.hiddenLayers.add('transit');
    }
    document.querySelectorAll<HTMLInputElement>('[data-layer]').forEach((el) => (el.checked = layerState[el.dataset.layer as LayerKey]));
  }
  function setLayer(k: LayerKey, on: boolean) {
    layerState[k] = on;
    if (k === 'parks') terrain?.repaint({ parks: on, water: on });
    applyLayers();
    updateHash();
  }
  $('#layer-list').addEventListener('change', event => {
    const el = event.target as HTMLInputElement;
    if (el.dataset.layer) setLayer(el.dataset.layer as LayerKey, el.checked);
  });

  // ------------------------------------------------------------ collapsible panels (keep Date/time and Tour above the fold)
  document.querySelectorAll<HTMLElement>('#sidebar .panel').forEach((panel) => {
    const h2 = panel.querySelector('h2')!;
    const btn = document.createElement('button');
    btn.className = 'ptoggle';
    btn.type = 'button';
    while (h2.firstChild) btn.appendChild(h2.firstChild);
    const chev = document.createElement('span'); chev.className = 'chev'; chev.textContent = '▼'; chev.setAttribute('aria-hidden', 'true');
    btn.appendChild(chev);
    h2.appendChild(btn);
    const sync = () => btn.setAttribute('aria-expanded', String(!panel.classList.contains('collapsed')));
    btn.addEventListener('click', () => { panel.classList.toggle('collapsed'); sync(); });
    sync();
  });

  // ------------------------------------------------------------ colour modes & legend
  function legend(m: ColourMode) {
    const rows = (o: Record<string, { label: string; color: string }>) => Object.values(o).map((v) => `<div class="legend-row"><i style="background:${v.color}"></i>${v.label}</div>`).join('');
    const rampRow = (r: { from: number; to: number; stops: string[] }, unit: string) => `<div class="legend-ramp" style="background:linear-gradient(90deg,${r.stops.join(',')})"></div><div class="legend-ends"><span>${r.from}${unit}</span><span>${r.to}${unit}+</span></div>`;
    let html = '';
    if (m === 'real') {
      const c = world.meta.counts;
      html = `<details class="look-note"><summary>About this look (estimated facades)</summary><p class="fine" style="margin-top:4px">Facades and roofs are <b>data-informed illustrations</b>: wall material, colour, windows and porches are <b>estimated</b> from assessor style, year built, storeys, use and the MHC inventory. Shop signs and displays are illustrative and do not identify actual tenants. No public dataset records real wall appearance. ${(c.roofColoursFromAerial || 0).toLocaleString()} roof colours are sampled from MassGIS 2025 aerial imagery; the ground is that imagery (leaf-off, spring 2025). Click a building for its sources.</p></details>`;
    }
    if (m === 'use') html = rows(USE_COLOURS);
    if (m === 'provenance') {
      const c = world.meta.counts;
      html = rows(PROV_COLOURS) + `<p class="fine">${c.buildingsMeasuredHeight.toLocaleString()} measured · ${c.buildingsEstimatedHeight.toLocaleString()} estimated · ${c.buildingsVerified} verified</p>`;
    }
    if (m === 'age') html = rampRow(AGE_RAMP, '') + '<div class="legend-row"><i style="background:#d9d6cf"></i>No assessor year</div><p class="fine">Year built from MassGIS assessor records.</p>';
    if (m === 'height') html = rampRow(HEIGHT_RAMP, ' m');
    if (m !== 'real') html += `<div style="margin-top:8px;border-top:1px solid var(--rule);padding-top:8px">${STREET_LEGEND.map(([l, c]) => `<div class="legend-row"><i style="background:${c}"></i>${l}</div>`).join('')}<div class="legend-row"><i style="background:${GREEN}"></i>MBTA Green Line C / D</div><div class="legend-row"><i style="background:${LANDCOVER_COLORS.park}"></i>Park / open space</div><div class="legend-row"><i style="background:${LANDCOVER_COLORS.water}"></i>Water</div></div>`;
    $('#legend').innerHTML = html;
  }
  function applyLook() {
    const real = buildings?.realistic ?? (colour === 'real');
    atmosphere.setRealistic(real);
    terrain?.setGround(real);
    streets?.setRealistic(real);
    infill?.setRealistic(real);
    trees?.setRealistic(real);
  }
  function setColour(m: ColourMode) {
    colour = m;
    buildings?.recolour(m);
    document.querySelectorAll<HTMLButtonElement>('[data-colour]').forEach((b) => b.classList.toggle('active', b.dataset.colour === m));
    legend(m);
    applyLook();
  }
  document.querySelectorAll<HTMLButtonElement>('[data-colour]').forEach((b) => b.addEventListener('click', () => setColour(b.dataset.colour as ColourMode)));

  // ------------------------------------------------------------ sun & shadows
  // the date drives the sun; the month and weekday also drive simulated traffic
  let season: Season | null = 'equinox';
  let month = 3, day = 20; // 1-12, day of month
  let dow = 2; // 0 = Monday
  const defaultMinutes = 16 * 60 + 30;
  let minutes = defaultMinutes;
  let transitTime: number | null = null;
  let transitSeek = false;
  let lastTransitTime: number | null = null;
  const sunDir = new THREE.Vector3(0, 1, 0);
  const monthSel = $<HTMLSelectElement>('#month'), dowSel = $<HTMLSelectElement>('#dow');
  monthSel.innerHTML = MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('');
  dowSel.innerHTML = DAYS.map((d, i) => `<option value="${i}">${d}</option>`).join('');
  /** True when the viewer's date and clock match the real Eastern time. */
  const easternClock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'numeric',day:'numeric',weekday:'short',hour:'numeric',minute:'numeric',hourCycle:'h23'});
  const EASTERN_DOW=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  function easternNow() {
    const parts=easternClock.formatToParts(new Date());
    const get=(t:string)=>parts.find(p=>p.type===t)?.value??'';
    return {
      month:+get('month'), day:+get('day'),
      dow:EASTERN_DOW.indexOf(get('weekday')),
      minutes:+get('hour')*60+ +get('minute'),
    };
  }
  function isLiveNow() {
    const r=easternNow();
    if(month!==r.month||day!==r.day||dow!==r.dow)return false;
    const diff=Math.abs(minutes-r.minutes);
    return Math.min(diff,1440-diff)<=2;
  }
  let followNow=false;
  const nowBtn=$<HTMLButtonElement>('#now-btn');
  function syncFollowNow() {
    nowBtn.classList.toggle('active',followNow);
    nowBtn.setAttribute('aria-pressed',String(followNow));
  }
  function leaveFollowNow() {
    if(!followNow)return;
    followNow=false;
    syncFollowNow();
  }
  function setFollowNow(on:boolean) {
    followNow=on;
    syncFollowNow();
  }
  function updateLiveLabel(liveDrawn=false) {
    const st=liveTransit.status();
    const live=liveDrawn&&st.mode==='live';
    liveLabel.hidden=false;
    liveLabel.textContent=live?'Live':'Scheduled';
    liveLabel.classList.toggle('live',live);
    liveLabel.dataset.mode=live?'live':'schedule';
  }
  function updateSun() {
    const { lat, lon } = world.meta.origin;
    const sp = solarPositionOn(lat, lon, month, day, minutes);
    sunDir.set(...solarDirection(sp.azimuth, sp.elevation));
    atmosphere.setSun(sunDir, sp.elevation);
    const up = sp.elevation > 0;
    $('#time-label').textContent = formatTime(minutes);
    const dateLabel = season ? SEASONS[season].label : `${MONTHS[month - 1]} ${day}`;
    $('#sun-readout').textContent = up
      ? `${dateLabel}: sun ${sp.elevation.toFixed(1)}° above horizon, azimuth ${sp.azimuth.toFixed(0)}° · ${sp.tz}`
      : `${dateLabel}: sun below the horizon (${sp.elevation.toFixed(1)}°) · ${sp.tz}`;
    monthSel.value = String(month);
    dowSel.value = String(dow);
    document.querySelectorAll<HTMLButtonElement>('[data-season]').forEach((x) => x.classList.toggle('active', x.dataset.season === season));
    syncFollowNow();
    if (!traffic) return;
    traffic.minutes = minutes; traffic.month = month - 1; traffic.day = dow;
    updateTrafficReadout();
  }
  $<HTMLInputElement>('#time').addEventListener('input', (e) => { leaveFollowNow(); minutes = +(e.target as HTMLInputElement).value; updateSun(); });
  $<HTMLInputElement>('#time').addEventListener('change', () => updateHash());
  /** Season buttons and window.ob.setSun share this, so the sun position always uses the season's month and day. */
  function setSeason(s: Season) {
    leaveFollowNow();
    season = s;
    month = SEASONS[s].month; day = SEASONS[s].day;
    updateSun();
    updateHash();
  }
  document.querySelectorAll<HTMLButtonElement>('[data-season]').forEach((b) => b.addEventListener('click', () => setSeason(b.dataset.season as Season)));
  monthSel.addEventListener('change', () => { leaveFollowNow(); month = +monthSel.value; day = 15; season = null; updateSun(); updateHash(); });
  dowSel.addEventListener('change', () => { leaveFollowNow(); dow = +dowSel.value; updateSun(); updateHash(); });
  nowBtn.addEventListener('click', () => {
    const r = easternNow();
    month = r.month; day = r.day; dow = r.dow; minutes = r.minutes; season = null;
    $<HTMLInputElement>('#time').value = String(minutes);
    setFollowNow(true);
    updateSun();
    updateHash();
  });
  $<HTMLInputElement>('#shadows').addEventListener('change', (e) => { sun.castShadow = (e.target as HTMLInputElement).checked; });

  // ------------------------------------------------------------ weather & quality
  function setWeather(w: Weather) {
    atmosphere.setWeather(w);
    document.querySelectorAll<HTMLButtonElement>('[data-weather]').forEach((b) => b.classList.toggle('active', b.dataset.weather === w));
    const P = WEATHER[w];
    $('#weather-readout').textContent = `${P.label}. Road grip ${Math.round(P.grip * 100)}% of dry${P.grip < 1 ? ': bikes and cars brake later and slide in turns' : ''}. Weather is a simulation, not a forecast.`;
    $('#shadow-note').hidden = w === 'clear';
    $('#weather-sum').textContent = P.label;
    updateHash();
  }
  function setQuality(q: Quality) {
    atmosphere.setQuality(q);
    if (traffic) traffic.cap = QUALITY[q].traffic;
    fleet?.userData.setQuality?.(q === 'low');
    objects?.setPeopleCap(PEOPLE_CAP[q]);
    document.querySelectorAll<HTMLButtonElement>('[data-quality]').forEach((b) => b.classList.toggle('active', b.dataset.quality === q));
    updateHash();
  }
  document.querySelectorAll<HTMLButtonElement>('[data-weather]').forEach((b) => b.addEventListener('click', () => setWeather(b.dataset.weather as Weather)));
  document.querySelectorAll<HTMLButtonElement>('[data-quality]').forEach((b) => b.addEventListener('click', () => setQuality(b.dataset.quality as Quality)));
  $('#shadow-clear').addEventListener('click', (e) => { e.preventDefault(); setWeather('clear'); });

  // ------------------------------------------------------------ traffic readout
  function updateTrafficReadout() {
    if (!traffic) return;
    const f = traffic.factor();
    const st = traffic.stats();
    $('#traffic-sum').textContent = traffic.enabled ? traffic.levelLabel(f) : 'off';
    $('#traffic-readout').innerHTML = `<b>${traffic.levelLabel(f)}</b> · ${DAYS[dow]} ${formatTime(minutes)}, ${MONTHS[month - 1]}: ${f.toFixed(2)}× an average hour
      <div class="meter"><i style="width:${Math.min(100, (f / 2) * 100).toFixed(0)}%"></i></div>
      ${traffic.enabled ? `${st.shown} vehicles shown near the view${st.expected > st.cap ? ` (capped at ${st.cap}; about ${st.expected} expected)` : ''}.` : 'Traffic hidden.'}<br>${esc(traffic.basis())}`;
  }
  $<HTMLInputElement>('#traffic-on').addEventListener('change', (e) => { if (!traffic) return; traffic.enabled = (e.target as HTMLInputElement).checked; if (!traffic.enabled) traffic.clear(); updateTrafficReadout(); });

  // ------------------------------------------------------------ modes
  let mode: Mode = 'atlas';
  let preXray: { colour: ColourMode; parcels: boolean } | null = null;
  /** The keys you need first; everything else is behind the "?" button (or the ? key). */
  const HELP: Record<'walk' | RideKind, [string, string]> = {
    walk: ['<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> walk · drag to look · <kbd>Esc</kbd> atlas',
      '<kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> also move · <kbd>Shift</kbd> hurry · <kbd>I</kbd> inspect the centre of the view · <kbd>N</kbd> leave a note'],
    bike: ['<kbd>W</kbd>/<kbd>S</kbd> pedal, brake · <kbd>A</kbd>/<kbd>D</kbd> steer · <kbd>Esc</kbd> atlas',
      '<kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> also ride · <kbd>Shift</kbd> sprint · <kbd>Space</kbd> hop · <kbd>J</kbd> jet pack · <kbd>V</kbd> first person · <kbd>R</kbd> back to street · drag to look'],
    drive: ['<kbd>W</kbd>/<kbd>S</kbd> go, brake · <kbd>A</kbd>/<kbd>D</kbd> steer · <kbd>Esc</kbd> atlas',
      '<kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> also drive · hold <kbd>S</kbd> to reverse · <kbd>J</kbd> jet pack · <kbd>V</kbd> first person · <kbd>R</kbd> back to street · drag to look'],
    jet: ['<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> fly · <kbd>Space</kbd>/<kbd>Q</kbd> up, down · <kbd>Esc</kbd> atlas',
      '<kbd>Shift</kbd> faster · drag or <kbd>←</kbd><kbd>→</kbd> to turn · <kbd>J</kbd> drop straight down (lands on street, ground or roof)'],
  };
  let helpOpen = false;
  function renderHelp() {
    if (!isStreet(mode)) return;
    const [short, full] = HELP[mode as 'walk' | RideKind];
    $(mode === 'walk' ? '#walk-help' : '#ride-help').innerHTML = `${helpOpen ? `<div class="help-more">${full}</div>` : ''}<div class="help-row"><span>${short}</span><button type="button" class="help-toggle" aria-expanded="${helpOpen}" aria-label="${helpOpen ? 'Hide' : 'Show'} all keys" title="All keys (?)">?</button></div>`;
  }
  function toggleHelp() { helpOpen = !helpOpen; renderHelp(); }
  for (const id of ['#walk-help', '#ride-help']) $(id).addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('.help-toggle')) toggleHelp();
  });
  const touch = setupTouch(world, streetFocus);
  $('#hop').addEventListener('pointerdown', () => ride.bunnyHop());
  function syncModeUi() {
    walk.resetDrag();
    ride.resetDrag();
    touch.sync(mode, isStreet(mode));
    document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    document.body.classList.toggle('walk', mode === 'walk');
    document.body.classList.toggle('ride', isRide(mode));
    $('#walk-help').hidden = mode !== 'walk';
    $('#ride-help').hidden = !isRide(mode);
    $('#ride-hud').hidden = !isRide(mode);
    renderHelp();
    updateHash();
  }
  function streetFocus(): [number, number, number] {
    if (mode === 'walk') return [camera.position.x, -camera.position.z, walk.heading()];
    if (isRide(mode)) return [ride.x, ride.y, ride.headingDeg()];
    const t = controls.target;
    const d = camera.position.clone().sub(t);
    return [t.x, -t.z, (Math.atan2(-d.x, d.z) * 180) / Math.PI];
  }
  let toastTimer = 0;
  function toast(msg: string) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (t.hidden = true), 4500);
  }
  type Start = [number, number, number];
  let pendingStart: Start | undefined;
  let pendingMode = hash.get('mode') as Mode | null;
  function setMode(m: Mode, start?: Start) {
    newsOwl?.stopFollow();
    if (m === 'xray') void ensureParcels();
    if (!buildings && m !== 'atlas') {
      pendingStart = start;
      pendingMode = m;
      toast('This mode will open when buildings are ready.');
      return;
    }
    pendingMode = null;
    if (m === mode) return;
    journeys.cancel();
    const prev = mode;
    ($('#search-results') as HTMLElement).hidden = true; // never leave a search dropdown over the view
    const corner = !start && !isStreet(prev) && isStreet(m);
    let [fx, fy, fh] = start ?? streetFocus();
    // A change of vehicle at the pedestrian starting point needs a lane,
    // even if the sidewalk falls inside the estimated roadway envelope.
    const approach = !start && (m === 'bike' || m === 'drive') &&
      (corner || (prev === 'walk' && Math.hypot(fx-1554.6,fy-1970.5)<8) ||
       (prev === 'bike' && m === 'drive' && Math.hypot(fx-CORNER_APPROACH.x,fy-CORNER_APPROACH.y)<12));
    if (corner || approach) {
      const { x, y, heading } = COOLIDGE_START;
      [fx, fy, fh] = [x, y, heading];
      // On foot: the mapped walk on the Pierce corner, looking along Beacon past the shop windows.
      if (m === 'walk') [fx, fy, fh] = [1554.6, 1970.5, 276];
      // Bike and car: northbound Harvard Street, just short of the Beacon Street crossing.
      if (m === 'bike' || m === 'drive') [fx, fy, fh] = [CORNER_APPROACH.x, CORNER_APPROACH.y, CORNER_APPROACH.heading];
    }
    // bike and car need a street: refuse rather than start off the network
    if ((m === 'bike' || m === 'drive') && !(isRide(prev) && ride.enabled) && !ride.canStart(m, fx, fy)) {
      toast(`No ${m === 'drive' ? 'street' : 'street or path'} within 250 m of the view centre: move closer to a street to ${m === 'drive' ? 'drive' : 'ride'}.`);
      syncModeUi();
      return;
    }
    mode = m;
    camera.fov = m === 'walk' ? (mobile ? 70 : 62) : m === 'bike' || m === 'drive' ? 56 : 42;
    camera.updateProjectionMatrix();
    if (prev === 'xray' && preXray) {
      buildings.setXray(false);
      trees?.setEmphasis(false);
      layerState.parcels = preXray.parcels;
      setColour(preXray.colour);
      preXray = null;
    }
    if (m === 'xray') {
      preXray = { colour: buildings.mode, parcels: layerState.parcels };
      buildings.setXray(true);
      trees?.setEmphasis(true);
      layerState.parcels = true;
      setColour('provenance');
    }
    if (prev === 'walk') walk.enabled = false;
    if (isRide(prev) && !isRide(m)) ride.stop();
    if (isStreet(m)) {
      select(null);
      anim = null;
      controls.enabled = false;
      camera.near = 0.3;
      camera.updateProjectionMatrix();
      if (m === 'walk') { walk.enabled = true; walk.start(fx, fy, fh); if (corner) walk.pitch = .045; }
      else if (approach && (traffic.clearAround(fx, fy, 45), ride.startOnStreet(m as 'bike' | 'drive', 'Harvard Street', fx, fy, fh))) { /* clear lane on the approach */ }
      else if (!ride.start(m as RideKind, fx, fy, fh, corner && m === 'jet', isStreet(prev))) { toast(ride.lastError); mode = 'atlas'; controls.enabled = true; camera.near = 0.5; camera.updateProjectionMatrix(); }
    } else if (isStreet(prev)) {
      controls.enabled = true;
      camera.near = 0.5;
      camera.updateProjectionMatrix();
      const ahead = [fx + Math.sin((fh * Math.PI) / 180) * 60, fy + Math.cos((fh * Math.PI) / 180) * 60];
      jumpTo(ahead[0], ahead[1], 320, fh, 38);
    }
    syncModeUi();
    applyLayers();
  }
  function rideAt(kind: RideKind, x: number, y: number, heading = 0) {
    setMode('atlas');
    jumpTo(x, y, 200, heading, 40);
    setMode(kind, [x, y, heading]);
  }
  document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    if (mode === 'atlas' && b.dataset.mode === 'atlas') {
      anim = null;
      jumpTo(COOLIDGE_START.x, COOLIDGE_START.y, 1500, 210, 45);
    }
    setMode(b.dataset.mode as Mode);
  }));
  function walkAt(x: number, y: number, heading?: number) {
    setMode('atlas');
    jumpTo(x, y, 200, heading ?? 0, 40);
    setMode('walk', [x, y, heading ?? 0]);
  }

  // ------------------------------------------------------------ selection & inspector
  const idIndex = new Map<string, Selection>();
  let pendingSearch: string | null = null;
  let current: Selection | null = null;
  let currentSign: string | null = null;
  let hashReady = false; // do not rewrite the hash until the initial deep link has been applied
  /** Deep link: #select / sign / mode / weather / view / time / month / day / dow / look / quality / layers. */
  function updateHash() {
    if (!hashReady) return;
    const h = new URLSearchParams();
    if (current) h.set('select', current.f.id);
    if (currentSign) h.set('sign', currentSign);
    if (mode !== 'atlas') h.set('mode', mode);
    if (atmosphere.weather !== 'clear') h.set('weather', atmosphere.weather);
    if (mode === 'atlas' || mode === 'xray') {
      const t = controls.target, d = camera.position.clone().sub(t);
      const dist = d.length(), hd = (Math.atan2(-d.x, d.z) * 180) / Math.PI, pt = (Math.asin(Math.min(1, d.y / dist)) * 180) / Math.PI;
      h.set('view', [t.x, -t.z, dist, hd, pt].map((v) => v.toFixed(0)).join(','));
    }
    if (minutes !== defaultMinutes) h.set('time', String(minutes));
    if (season) { if (season !== 'equinox') h.set('season', season); }
    else { h.set('month', String(month)); h.set('day', String(day)); }
    if (dow !== 2) h.set('dow', String(dow));
    if (colour !== 'real') h.set('look', colour === 'use' ? 'map' : colour);
    if (atmosphere.quality !== defaultQuality) h.set('quality', atmosphere.quality);
    const extra = (['planning', 'permits'] as LayerKey[]).filter((k) => layerState[k]);
    if (extra.length) h.set('layers', extra.join(','));
    const str = h.toString();
    history.replaceState(null, '', str ? `#${str}` : location.pathname + location.search);
  }
  let viewHashTimer = 0;
  controls.addEventListener('end', () => { clearTimeout(viewHashTimer); viewHashTimer = window.setTimeout(updateHash, 300); });
  const selMarker = new THREE.Mesh(new THREE.RingGeometry(3, 4.2, 40), new THREE.MeshBasicMaterial({ color: '#c4502f', side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 }));
  selMarker.rotation.x = -Math.PI / 2;
  selMarker.renderOrder = 10;
  selMarker.visible = false;
  scene.add(selMarker);
  let selLine: THREE.Line | null = null;

  function select(sel: Selection | null, fly = false) {
    if (sel) newsOwl?.stopFollow();
    pendingSearch = null;
    current = sel;
    currentSign = null;
    buildings?.select(sel?.kind === 'building' ? sel.index : -1);
    trees?.select(sel?.kind === 'tree' ? sel.index : -1);
    if (selLine) { scene.remove(selLine); selLine.geometry.dispose(); selLine = null; }
    selMarker.visible = false;
    const insp = $('#inspector');
    if (!sel) { insp.hidden = true; updateHash(); return; }
    const [cx, cy] = selectionCentre(sel);
    if (sel.kind === 'parcel' || sel.kind === 'road') {
      const pts: number[] = [];
      const add = (ring: number[], closed: boolean) => {
        const r = pairs(ring);
        if (closed) r.push(r[0]);
        for (const [x, y] of r) pts.push(x, ground(x, y) + 1.2, -y);
      };
      if (sel.kind === 'parcel') sel.f.rings.forEach((poly) => poly.forEach((ring) => add(ring, true)));
      else add(sel.f.c, false);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      selLine = new THREE.Line(g, new THREE.LineBasicMaterial({ color: '#c4502f', depthTest: false }));
      selLine.renderOrder = 10;
      scene.add(selLine);
    } else if (sel.kind !== 'building' && sel.kind !== 'tree') {
      selMarker.position.set(cx, ground(cx, cy) + 0.8, -cy);
      selMarker.visible = true;
    }
    $('#inspector-body').innerHTML = renderInspector(sel, world);
    addNoteAction();
    insp.hidden = false;
    insp.scrollTop = 0;
    updateHash();
    if (fly) {
      const dist = sel.kind === 'building' ? Math.max(140, sel.f.h * 6 + Math.sqrt(sel.f.footprintM2) * 4) : sel.kind === 'tree' ? 70 : sel.kind === 'road' ? 260 : 220;
      flyTo(cx, cy, dist, undefined, 42);
    }
  }
  $('#inspector-close').addEventListener('click', () => { if (!closeSign()) select(null); });
  $('#inspector-body').addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const goto = t.closest<HTMLElement>('[data-goto]');
    if (goto) {
      e.preventDefault();
      const id = goto.dataset.goto!;
      if (id.startsWith('parcel-')) {
        setLayer('parcels', true);
        void ensureParcels().then(() => { if (layerState.parcels && goto.isConnected) api.select(id); });
      } else api.select(id);
      return;
    }
    const act = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (!act || !current) return;
    if (act === 'correct') openCorrection(current);
    if (act === 'walk') { const [x, y] = selectionCentre(current); walkAt(x, y); }
    if (act === 'copylink') navigator.clipboard?.writeText(location.href).catch(() => {});
  });
  $('#inspector-body').addEventListener('click', (e) => {
    const c = (e.target as HTMLElement).closest<HTMLElement>('[data-copy]');
    if (c) { e.preventDefault(); navigator.clipboard?.writeText(c.dataset.copy!).then(() => (c.textContent = 'copied'), () => (c.textContent = 'select it to copy')); }
  });

  // ------------------------------------------------------------ construction signs
  let signReturnFocus: HTMLElement | null = null;
  function openSign(site: ConstructionSite, from?: HTMLElement | null, fly = false) {
    if (!world.construction) return;
    select(null);
    currentSign = site.id;
    signReturnFocus = from ?? null;
    $('#inspector-body').innerHTML = constructionCard(site, world.construction);
    const insp = $('#inspector');
    addNoteAction();
    insp.hidden = false;
    insp.scrollTop = 0;
    selMarker.position.set(site.x, ground(site.x, site.y) + 0.8, -site.y);
    selMarker.visible = true;
    if (fly) flyTo(site.x, site.y, site.tier === 'permit' ? 260 : 420, undefined, 38);
    ($('#inspector-close') as HTMLElement).focus({ preventScroll: true });
    updateHash();
  }
  function closeSign() {
    if (!currentSign) return false;
    select(null);
    signReturnFocus?.focus({ preventScroll: true });
    signReturnFocus = null;
    return true;
  }

  // picking
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let downAt: [number, number] | null = null, tapTimer = 0;
  canvas.addEventListener('pointerdown', e => {
    downAt = e.isPrimary ? [e.clientX, e.clientY] : null;
    if (!e.isPrimary) { clearTimeout(tapTimer); tapTimer = 0; }
  });
  canvas.addEventListener('pointercancel', () => { downAt = null; });
  canvas.addEventListener('pointerup', (e) => {
    if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
    downAt = null;
    if (e.pointerType !== 'touch') { pick(e.clientX, e.clientY); return; }
    // Delay touch picking in both Atlas and street modes. A pinch or a
    // second tap must never leave a full-screen inspector over the map.
    if (tapTimer) { clearTimeout(tapTimer); tapTimer = 0; return; }
    const at = mode;
    tapTimer = window.setTimeout(() => { tapTimer = 0; if (mode === at) pick(e.clientX, e.clientY); }, 280);
  });
  const parcelGrid = new Map<number, number[]>();
  let parcelLoad: Promise<void> | undefined;
  function ensureParcels() {
    return parcelLoad ??= buildParcels().catch(error => {
      parcelLoad = undefined;
      console.warn(error);
      setLayer('parcels', false);
      toast('Could not load parcels. Enable the layer to retry.');
    });
  }
  async function buildParcels() {
    await loadFeatures(world, 'parcels');
    world.parcels.forEach((f, index) => idIndex.set(f.id, { kind: 'parcel', index, f }));
    world.parcels.forEach((p, i) => {
      const r = p.rings[0][0];
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (let k = 0; k < r.length; k += 2) { a = Math.min(a, r[k]); b = Math.min(b, r[k + 1]); c = Math.max(c, r[k]); d = Math.max(d, r[k + 1]); }
      for (let gx = Math.floor(a / 60); gx <= Math.floor(c / 60); gx++) for (let gy = Math.floor(b / 60); gy <= Math.floor(d / 60); gy++) {
        const k = gx * 100003 + gy;
        if (!parcelGrid.has(k)) parcelGrid.set(k, []);
        parcelGrid.get(k)!.push(i);
      }
    });
    parcelLines = buildParcelLines(world, ground);
    parcelLines.visible = layerState.parcels;
    scene.add(parcelLines);
  }
  function parcelAt(x: number, y: number) {
    const inRing = (r: number[]) => { let ins = false; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1]; if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins; } return ins; };
    for (const i of parcelGrid.get(Math.floor(x / 60) * 100003 + Math.floor(y / 60)) || [])
      if (world.parcels[i].rings.some((poly) => inRing(poly[0]) && !poly.slice(1).some(inRing))) return i;
    return -1;
  }
  function pick(cx: number, cy: number, locate?: (point:THREE.Vector3|null,sel?:Selection)=>void) {
    if (!buildings) return;
    const rect = canvas.getBoundingClientRect();
    ndc.set(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const targets: THREE.Object3D[] = [];
    if (layerState.buildings) targets.push(...buildings.chunks.map((c) => c.mesh));
    if (trees && layerState.trees) targets.push(trees.crowns);
    if (stops && layerState.transit) targets.push(...stops.pickables);
    if (layerState.streets) targets.push(streets.streets);
    if (layerState.bike) targets.push(streets.bike);
    if (layerState.streets && infill) targets.push(infill.mesh);
    if (layerState.parking && parking) targets.push(...parking.pickables);
    targets.push(...construction.pickables);
    const hits = raycaster.intersectObjects(targets, false);
    const g = pickGround(raycaster.ray, ground);
    const groundDist = g ? g.distanceTo(raycaster.ray.origin) : Infinity;
    if (!locate && newsOwl?.pick(raycaster.ray, hits[0]?.distance ?? Infinity, groundDist)) return;
    // a sign hovering in front of everything else wins
    const signHit = hits.find((h) => h.object.userData.layer === 'construction');
    if (!locate && signHit) { const sg = construction?.byId(signHit.object.userData.id); if (sg) return openSign(sg.site, sg.btn); }

    const hit = hits.find((h) => h.distance <= groundDist + 3);
    const choose=(sel:Selection|null)=>{
      if(locate)locate(hit?.point ?? g,sel??undefined);
      else select(sel);
    };
    if (parking && layerState.parking) {
      let i: number | undefined;
      if (hit?.object === parking.markings) i = hit.object.userData.faceOwner[hit.faceIndex!];
      else if (hit?.object.userData.owners) i = hit.object.userData.owners[hit.instanceId!];
      else if (g && (!hit || hit.object === streets.streets)) i = parking.at(g.x, -g.z);
      if (i != null) return choose({kind:'parking', index:i, f:world.parking[i]});
    }
    // parcels win over streets/terrain when the parcel layer is on
    const preferParcel = layerState.parcels && (!hit || hit.object === streets.streets || hit.object === streets.bike);
    if (preferParcel && g) {
      const pi = parcelAt(g.x, -g.z);
      if (pi >= 0) return choose({ kind: 'parcel', index: pi, f: world.parcels[pi] });
    }
    if (!hit) return choose(null);
    const o = hit.object;
    if (o.userData.layer === 'buildings') { const bi = buildings.hitToBuilding(hit); if (bi >= 0) return choose({ kind: 'building', index: bi, f: world.buildings[bi] }); }
    if (o === trees?.crowns && hit.instanceId != null) return choose({ kind: 'tree', index: hit.instanceId, f: world.trees[hit.instanceId] });
    if (o.userData.layer === 'station') { const i = o.userData.index; return choose({ kind: 'station', index: i, f: world.transit.stations[i] }); }
    if (o.userData.layer === 'busstop' && hit.instanceId != null) return choose({ kind: 'busstop', index: hit.instanceId, f: world.transit.busStops[hit.instanceId] });
    if ((o === infill?.mesh || o === streets.streets || o === streets.bike) && hit.faceIndex != null) {
      const ri = (o.userData.faceOwner as Uint32Array)[hit.faceIndex];
      return choose({ kind: 'road', index: ri, f: world.roads[ri] });
    }
    choose(null);
  }


  function locateNote(selected=false):Pin {
    let point=camera.position.clone(), item:Selection|undefined;
    let place='Current viewpoint',target:string|undefined;
    const ray=camera.getWorldDirection(new THREE.Vector3());
    if(selected && current){
      item=current;
      const [x,y]=selectionCentre(item);
      point.set(x,ground(x,y),-y);
    }else if(selected && currentSign){
      point.copy(selMarker.position);target=currentSign;place='Construction · '+currentSign;
    }else{
      pick(innerWidth/2,innerHeight/2,(p,sel)=>{
        if(p && p.distanceTo(camera.position)<800){
          point.copy(p);item=sel;place='Center of view';
        }
      });
    }
    if(item){
      const f=item.f as {name?:string,address?:string,id:string};
      target=f.id;place=f.name||f.address||item.kind+' · '+target;
    }
    const [lon,lat]=toLonLat(world.meta,point.x,-point.z);
    return {place,mode,target,lat:+lat.toFixed(6),lon:+lon.toFixed(6),
      heading:(Math.round(Math.atan2(ray.x,-ray.z)*180/Math.PI)+360)%360,
      height:+(point.y-ground(point.x,-point.z)).toFixed(1)};
  }
  const notes=fieldNotes(()=>locateNote(),()=>{
    pick(innerWidth/2,innerHeight/2);
    if(!current&&!currentSign)toast('Aim at a building, street or tree, or tap it directly.');
  },()=>isStreet(mode)&&!!$('#modal').hidden,id=>buildingPreview(renderer,buildings,storefronts,id));
  const journeys=explore(scene,camera,ground,world.tour,walkAt,()=>[dow,minutes],m=>{
    minutes=m;$<HTMLInputElement>('#time').value=String(m);updateSun();
  },toast);
  const liveTransit=new LiveTransit(()=>journeys.service(),world.meta.origin);
  const liveLabel=document.createElement('span');
  liveLabel.id='live-label';liveLabel.className='live-label';liveLabel.hidden=true;
  liveLabel.title='Live MBTA vehicle positions for Green-C and Route 66 while the viewer shows the current date and time';
  const liveLabelSlot=$('#time-label');
  if(liveLabelSlot?.parentElement)liveLabelSlot.parentElement.append(liveLabel);
  function addNoteAction(){
    const b=document.createElement('button');
    b.className='note-selected';b.textContent='＋ Leave a note or photo';
    b.onclick=()=>notes.open(locateNote(true));
    const title=$('#inspector-body h2');
    if(title)title.after(b);else $('#inspector-body').prepend(b);
  }
  // ------------------------------------------------------------ correction & about modals
  const modal = $('#modal');
  const closeModal = () => (modal.hidden = true);
  $('#modal-close').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  function openCorrection(sel: Selection) {
    const t = correctionTemplate(sel, world);
    $('#modal-body').innerHTML = `
      <h2>Suggest a correction</h2>
      <p>Help get this block right. Edit the values you know are wrong, add a dated source (a photo, permit, assessor card, historic atlas or site visit), and either open an issue or save the JSON as a file in <code>corrections/</code> in a pull request. See <code>CONTRIBUTING.md</code>.</p>
      <div class="tabs"><button class="active" data-tab="json">Correction JSON</button><button data-tab="issue">Issue text</button></div>
      <pre id="corr-text">${esc(t.jsonText)}</pre>
      <div class="actions">
        <button class="btn" id="corr-copy">Copy</button>
        ${t.issueUrl ? `<a class="btn ghost" href="${esc(t.issueUrl)}" target="_blank" rel="noopener">Open GitHub issue</a>` : '<span class="fine">Repository URL not configured yet (src/config.ts) — copy the issue text instead.</span>'}
      </div>`;
    let which: 'json' | 'issue' = 'json';
    modal.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((b) => b.addEventListener('click', () => {
      which = b.dataset.tab as 'json' | 'issue';
      modal.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('active', x === b));
      $('#corr-text').textContent = which === 'json' ? t.jsonText : t.issue;
    }));
    $('#corr-copy').addEventListener('click', () => {
      navigator.clipboard?.writeText(which === 'json' ? t.jsonText : t.issue).then(() => ($('#corr-copy').textContent = 'Copied'), () => ($('#corr-copy').textContent = 'Select & copy manually'));
    });
    modal.hidden = false;
  }
  let catalog: Catalog | null = null;
  $('#about-link').addEventListener('click', async (e) => {
    e.preventDefault();
    if (!catalog) catalog = await fetch(`${import.meta.env.BASE_URL}data/catalog.json`).then((r) => r.json()).catch(() => null);
    const photos: {source_url:string;source_title:string;author:string;date:string;license_url:string;license:string;modifications:string}[] =
      await fetch(import.meta.env.BASE_URL + 'textures/photos/ATTRIBUTION.json').then(r=>r.json()).catch(()=>[]);
    const c = world.meta.counts;
    $('#modal-body').innerHTML = `<div class="about">
      <h2>About Open Brookline</h2>
      <p>Town of Brookline Parking GIS supplies curb and off-street inventories, meters and public lots. © OpenStreetMap contributors supply additional parking tags. Parked vehicles, occupancy and curb markings are illustrative. Check posted signs for current restrictions. Gaps in mapped sidewalks are filled with estimated concrete walks.</p>
      <h3>Reading the street layers</h3>
      <p>Parking · teal meters, violet permits, gold time limits, red restrictions, green public lots. Click a marking or car for details. Cars, inferred sidewalks, people, parked bikes and extra lamps are illustrative. Business names and furniture locations from © OpenStreetMap contributors. Sign designs and wall placements are illustrative.</p>
      <p>An open, contributable 3D model of the Town of Brookline, Massachusetts, built entirely from public records. Every feature carries its source. <b>Measured</b> means a value from a public dataset (Town GIS, MassGIS, MBTA, OSM, USGS). <b>Estimated</b> means we derived it (for example, height from storey count). <b>Community-verified</b> means a dated correction in <code>corrections/</code> was applied. Some details are <b>estimated or illustrative</b>: facade materials and colours, roof forms, tree crown shapes, the weather, and the simulated traffic (MassDOT volumes with estimated time profiles). Construction signs come from dated public records (checked ${esc(world.construction?.snapshot ?? 'n/a')}).</p>
      <p>${c.buildings.toLocaleString()} buildings (${c.buildingsMeasuredHeight.toLocaleString()} with measured height) · ${c.parcels.toLocaleString()} parcels · ${(c.treesTownInventory + c.treesOsmOnly).toLocaleString()} trees · ${c.namedStreets} named streets · ${c.greenLineStopsInTown} Green Line stops · ${c.busStopsInTown} bus stops in town. Data baked ${esc(world.meta.built.slice(0, 10))}.</p>
      <p>Illustrative riders, bicycle and jetpack adapted from Jetpack City © 2026 dannomayernotabot, with the Microsoft Rocketbox avatar © 2020 Microsoft. Both are <a href="${import.meta.env.BASE_URL}THIRD-PARTY-LICENSES.txt" target="_blank" rel="noopener">MIT licensed</a>.</p>
      <h3>Harvard Street · Wikimedia Commons</h3>
      <p>Storefront lettering uses OpenStreetMap names. Wall assignments, bays and finishes are illustrative. We crop and adjust perspective in the viewer. The adapted Pierce imagery remains CC BY-SA 3.0.</p>
      ${photos.map(p => `<p><a href="${esc(p.source_url)}" target="_blank" rel="noopener">${esc(p.source_title)}</a> · ${esc(p.author)} (${esc(p.date)}) · <a href="${esc(p.license_url)}" target="_blank" rel="noopener">${esc(p.license)}</a><br>${esc(p.modifications)}</p>`).join('')}
      <h3>Layers & sources</h3>
      <table><tr><th>Layer</th><th>Source</th><th>Snapshot</th><th>Count</th><th>Licence</th></tr>
      ${(catalog?.layers || []).map((l) => `<tr><td>${esc(l.title)}<br><small class="fine">${esc(l.provenance)}</small></td><td>${esc(l.source)}</td><td>${esc(l.snapshot)}</td><td>${l.featureCount.toLocaleString()}</td><td><small>${esc(l.license)}</small></td></tr>`).join('')}
      </table>
      <h3>Known gaps</h3>
      <ul>${(catalog?.layers || []).filter((l) => l.gaps).map((l) => `<li><b>${esc(l.title)}:</b> ${esc(l.gaps)}</li>`).join('')}</ul>
      <p class="fine">Code MIT. Map data © OpenStreetMap contributors (ODbL); Town of Brookline GIS; MassGIS (Commonwealth of Massachusetts); MBTA; USGS 3DEP via AWS Terrain Tiles.</p>
    </div>`;
    modal.hidden = false;
  });

  // ------------------------------------------------------------ search
  const input = $<HTMLInputElement>('#search-input');
  const results = $('#search-results');
  const norm = (s: string) => s.toLowerCase().replace(/[.'’,]/g, '').replace(/\bstreet\b/g, 'st').replace(/\bavenue\b/g, 'ave').replace(/\broad\b/g, 'rd').replace(/\s+/g, ' ').trim();
  const KIND_RANK: Record<string, number> = { neighborhood: 0, landmark: 1, transit: 1, street: 2, building: 3, address: 4, place: 5 };
  let searchIdx: { e: SearchEntry; n: string }[] = [];
  input.disabled = true;
  let shown: SearchEntry[] = [];
  let active = 0;
  function runSearch() {
    newsOwl?.stopFollow();
    const q = norm(input.value);
    if (q.length < 2) { results.hidden = true; return; }
    const toks = q.split(' ');
    const scored: [number, SearchEntry][] = [];
    for (const { e, n } of searchIdx) {
      if (!toks.every((t) => n.includes(t))) continue;
      let s = KIND_RANK[e[1]] ?? 6;
      if (n === q) s -= 6;
      else if (n.startsWith(q)) s -= 2.5;
      else if (n.includes(' ' + toks[0])) s -= 1;
      s += n.length / 60;
      scored.push([s, e]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    shown = scored.slice(0, 12).map((x) => x[1]);
    active = 0;
    results.innerHTML = shown.length
      ? shown.map((e, i) => `<li role="option" data-i="${i}" aria-selected="${i === 0}"><span class="kind">${esc(e[1])}</span><span class="label">${esc(e[0])}</span>${e[5] ? `<span class="extra">${esc(e[5])}</span>` : ''}</li>`).join('')
      : '<li class="empty">No match in Brookline’s public records. Try a street name.</li>';
    results.hidden = false;
  }
  function choose(e: SearchEntry) {
    results.hidden = true;
    input.value = e[0];
    input.blur();
    const sel = e[4] ? idIndex.get(e[4]) : undefined;
    pendingSearch = !buildings && e[4]?.startsWith('bldg-') ? e[4] : null;
    if (sel?.kind === 'parking') {
      setLayer('parking', true);
      select(sel, true);
      return;
    }
    if (sel && (e[1] === 'building' || e[1] === 'address' || e[1] === 'transit' || e[1] === 'landmark' || e[1] === 'place')) { select(sel, true); return; }
    const dist = e[1] === 'neighborhood' ? 900 : e[1] === 'street' ? 420 : 220;
    if (sel && e[1] === 'street') select(sel);
    flyTo(e[2], e[3], dist, undefined, e[1] === 'neighborhood' ? 45 : 40);
  }
  input.addEventListener('input', runSearch);
  input.addEventListener('focus', runSearch);
  input.addEventListener('keydown', (ev) => {
    const items = results.querySelectorAll<HTMLElement>('li[data-i]');
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      active = (active + (ev.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
      items.forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    } else if (ev.key === 'Enter' && shown[active]) choose(shown[active]);
    else if (ev.key === 'Escape') { results.hidden = true; input.blur(); }
  });
  results.addEventListener('mousedown', (ev) => {
    const li = (ev.target as HTMLElement).closest<HTMLElement>('li[data-i]');
    if (li) { ev.preventDefault(); choose(shown[+li.dataset.i!]); }
  });
  input.addEventListener('blur', () => setTimeout(() => (results.hidden = true), 120));

  // ------------------------------------------------------------ tour
  $('#tour-list').innerHTML = world.tour.map((t, i) => `<li data-tour="${i}" title="${esc(t.blurb)}">${esc(t.title)}</li>`).join('');
  function tourStop(i: number) {
    const t = world.tour[i];
    document.querySelectorAll('#tour-list li').forEach((li, k) => li.classList.toggle('active', k === i));
    select(null);
    flyTo(t.x, t.y, t.dist, t.heading, t.pitch, 1800);
    $('#inspector-body').innerHTML = `<div class="insp-kind">Tour · ${i + 1} of ${world.tour.length}</div><h2 class="insp-title">${esc(t.title)}</h2><p>${esc(t.blurb)}</p>
      <p class="src-note">Camera framing is an editorial choice. The stop is anchored to <span class="id-chip">${esc(t.anchoredTo)}</span>. Click any building, tree, street or stop to inspect its public record.</p>
      <div class="actions"><button class="btn ghost" data-tour-nav="-1">← Previous</button><button class="btn" data-tour-nav="1">Next stop →</button><button class="btn ghost" data-tour-walk="${i}">Walk here</button></div>`;
    $('#inspector').hidden = false;
  }
  $('#tour-list').addEventListener('click', (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>('[data-tour]'); if (li) tourStop(+li.dataset.tour!); });
  $('#inspector-body').addEventListener('click', (e) => {
    const nav = (e.target as HTMLElement).closest<HTMLElement>('[data-tour-nav]');
    const active = [...document.querySelectorAll('#tour-list li')].findIndex((li) => li.classList.contains('active'));
    if (nav) tourStop((active + +nav.dataset.tourNav! + world.tour.length) % world.tour.length);
    const w = (e.target as HTMLElement).closest<HTMLElement>('[data-tour-walk]');
    if (w) { const t = world.tour[+w.dataset.tourWalk!]; walkAt(t.x, t.y, t.heading); }
  });

  // ------------------------------------------------------------ keyboard
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'Escape') { if (!modal.hidden) closeModal(); else if (closeSign()) { /* returned focus to the sign */ } else if (newsOwl?.escape()) return; else if(current) select(null); else if (isStreet(mode)) setMode('atlas'); else select(null); }
    if (e.key.toLowerCase() === 'o' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat &&
        !(e.target as HTMLElement).closest('input, textarea, select') && modal.hidden) newsOwl?.toggle();
    const KEYS: Record<string, Mode> = { '1': 'atlas', '2': 'walk', '3': 'xray', '4': 'bike', '5': 'drive', '6': 'jet' };
    if (KEYS[e.key]) setMode(KEYS[e.key]);
    if (e.key === '?' && isStreet(mode)) { toggleHelp(); return; }
    if (e.key === '/' ) { e.preventDefault(); input.focus(); }
  });

  // ------------------------------------------------------------ resize & loop
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    atmosphere.resize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  const statusCoords = $('#status-coords');
  let frames = 0, fpsT = performance.now(), fps = 0, last = performance.now(), hudAt = 0, liveLabelAt = 0, trafficTick = 0;
  const hudEl = $('#ride-hud');

  function renderHud() {
    const h = ride.hud!;
    const warning = document.body.classList.contains('touch')
      ? h.warning?.replace('hold Space', 'hold Up').replace('Space to take off', 'Up to take off')
        .replace('Steer and press W or S', 'Steer and move forward or back')
        .replace('press J again', 'tap the travel mode again')
      : h.warning;
    const mph = h.speedKmh / 1.609;
    const rows: [string, string][] = [];
    if (h.street) rows.push(['Street', esc(h.street)]);
    if (h.kind === 'drive') rows.push(['Speed limit', esc(h.maxspeed || 'not tagged in OSM')]);
    if (h.kind === 'bike' && h.bikeLane) rows.push(['Bike lane', esc(h.bikeLane)]);
    if (h.kind === 'jet') rows.push(['Altitude', `${(h.altitude ?? 0).toFixed(0)} m above ground`]);
    const gripCls = h.grip >= 0.95 ? '' : h.grip >= 0.5 ? 'low' : 'vlow';
    hudEl.innerHTML = `<div class="spd">${mph.toFixed(0)}<small>mph</small> <small>${h.speedKmh.toFixed(0)} km/h</small></div>
      ${rows.map(([k, v]) => `<div class="row"><span>${k}</span><span>${v}</span></div>`).join('')}
      ${h.kind !== 'jet' ? `<div class="grip ${gripCls}">Grip ${Math.round(h.grip * 100)}% · ${esc(h.gripLabel)}${h.sliding ? ' · <span class="slide">sliding</span>' : ''}</div>` : ''}
      ${warning ? `<div class="warn">${esc(warning)}</div>` : ''}`;
  }
  const shadowAhead = new THREE.Vector3(), shadowRight = new THREE.Vector3(), shadowUp = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0), FWD = new THREE.Vector3(0, 0, 1);
  function tick(now: number) {
    // The first RAF timestamp can predate initialization after a long scene build.
    const dt = THREE.MathUtils.clamp((now - last) / 1000, 0, .1);
    last = now;
    // A manual transit clock also drives the walkers: held time holds the pose.
    const simDt = transitTime === null ? dt
      : lastTransitTime === null ? 0 : THREE.MathUtils.clamp(transitTime - lastTransitTime, 0, .1);
    lastTransitTime = transitTime;
    newsOwl?.update(dt);
    if (anim) {
      const t = Math.min(1, (now - anim.t0) / anim.dur);
      const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      camera.position.lerpVectors(anim.fromPos, anim.toPos, k);
      // arc up mid-flight for long hops
      const hop = anim.fromTgt.distanceTo(anim.toTgt);
      camera.position.y += Math.sin(Math.PI * k) * Math.min(1200, hop * 0.25);
      controls.target.lerpVectors(anim.fromTgt, anim.toTgt, k);
      if (t >= 1) anim = null;
    }
    if(notes.paused() || (isStreet(mode) && !$('#inspector').hidden)) { /* Hold the viewpoint while reading or typing. */ }
    else if(journeys.tick(dt,mode,walk,atmosphere.weather==='rain')){ /* On board or selecting a trip. */ }
    else if (mode === 'walk') walk.update(dt);
    else if (isRide(mode)) ride.update(dt);
    else if (newsOwl?.cameraActive()) newsOwl.updateCamera(dt);
    else {
      controls.update();
      // keep the orbit target on the ground and the camera above it
      const tg = controls.target;
      // close views may aim a few metres up a wall; far views keep the target on the ground
      const tgGround = ground(tg.x, -tg.z), camDist = camera.position.distanceTo(tg);
      if (camDist > 80 || tg.y < tgGround || tg.y > tgGround + 15) tg.y += (tgGround - tg.y) * 0.2;
      const minY = ground(camera.position.x, -camera.position.z) + (camDist < 80 ? 2.5 : 6);
      if (camera.position.y < minY) camera.position.y = minY;
    }
    // sun & shadow frustum follow the view
    const dist = isStreet(mode) ? (mode === 'jet' ? 350 : 220) : camera.position.distanceTo(controls.target);
    // street level: a tight frustum (≈3–5 cm texels at 2048) centred a little ahead of the eye, so people,
    // the bike, cars and tree trunks cast crisp, grounded shadows where the viewer is looking
    const streetS = mode === 'walk' ? 52 : mode === 'bike' ? 60 : 85;
    const S = isStreet(mode) && mode !== 'jet' ? streetS : Math.max(57, Math.min(1800, dist * 1.1));
    let focus = isStreet(mode) ? camera.position : controls.target;
    if (isStreet(mode) && mode !== 'jet') {
      camera.getWorldDirection(shadowAhead);
      shadowAhead.y = 0;
      if (shadowAhead.lengthSq() > 1e-6) shadowAhead.normalize().multiplyScalar(S * 0.45);
      focus = shadowAhead.add(camera.position);
      // snap to whole shadow texels in the light's view plane so edges don't crawl as the camera moves
      const texel = (2 * S) / sun.shadow.mapSize.x;
      shadowRight.crossVectors(sunDir, Math.abs(sunDir.y) > 0.999 ? FWD : UP).normalize();
      shadowUp.crossVectors(shadowRight, sunDir).normalize();
      const r = focus.dot(shadowRight), u = focus.dot(shadowUp), f = focus.dot(sunDir);
      focus.copy(sunDir).multiplyScalar(f)
        .addScaledVector(shadowRight, Math.round(r / texel) * texel)
        .addScaledVector(shadowUp, Math.round(u / texel) * texel);
    }
    sun.shadow.normalBias = S * .92 / sun.shadow.mapSize.x;
    const cam = sun.shadow.camera;
    if (Math.abs(cam.right - S) > S * 0.04) { cam.left = -S; cam.right = S; cam.top = S; cam.bottom = -S; cam.updateProjectionMatrix(); }
    riderLight.sun.value.copy(sunDir);
    riderLight.sunColour.value.copy(sun.color).multiplyScalar(sun.intensity * 0.25);
    sun.target.position.copy(focus);
    sun.position.copy(focus).addScaledVector(sunDir, 2500);
    selMarker.scale.setScalar(Math.max(1, dist / 250));

    const gCam = ground(camera.position.x, -camera.position.z);
    const tfx = isStreet(mode) ? camera.position.x : controls.target.x, tfy = isStreet(mode) ? -camera.position.z : -controls.target.z;
    if(objects&&layerState.objects&&layerState.streets&&camera.position.y-gCam<110)streamObjects?.(camera.position.x,-camera.position.z);
    objects?.update(camera.position, layerState.objects && layerState.streets, camera.position.y - gCam);
    objects?.tick(simDt);
    atmosphere.update(dt, gCam, !!terrain);
    const real = buildings?.realistic ?? (colour === 'real');
    // close realistic views show the track itself; the green route band is for the wider map
    // oversized map symbols and curb-zone tints give way too (zones stay clickable).
    const close = real && (isStreet(mode) || mode === 'atlas' && dist < 320);
    transit?.userData.streetView(close);
    if (stops) stops.markers.visible = !close;
    if (parking) parking.markings.visible = !close;
    if(followNow){
      const r=easternNow();
      if(r.month!==month||r.day!==day||r.dow!==dow||r.minutes!==minutes){
        month=r.month;day=r.day;dow=r.dow;minutes=r.minutes;
        $<HTMLInputElement>('#time').value=String(minutes);
        updateSun();
      }
    }
    const liveTick=now-liveLabelAt>250;
    if(liveTick){liveLabelAt=now;liveTransit.setApplicable(isLiveNow());}
    let live=null;
    if(liveTransit.mode()==='live'){
      liveTransit.update(dt);
      const vs=liveTransit.vehicles();
      if(vs.length)live=vs;
    }
    if(liveTick)updateLiveLabel(!!live);
    if (fleet) {
      fleet.visible=real&&traffic.enabled&&layerState.streets;
      const service=journeys.service();
      if(service&&fleet.visible)fleet.userData.schedule(service,dow,minutes,simDt,camera.position,transitTime??journeys.seconds(),transitTime===null?live:null,transitTime!==null||transitSeek,atmosphere.quality,journeys.riding());
      transitSeek = false;
    }
    if (traffic) {
      traffic.trains = fleet?.visible ? fleet.userData.trains : [];
      traffic.buses = fleet?.visible ? fleet.userData.buses : [];
      traffic.player = mode === 'walk' ? { x: camera.position.x, y: -camera.position.z } : isRide(mode) && ride.kind !== 'jet' ? { x: ride.x, y: ride.y, car: ride.kind === 'drive' } : null;
      traffic.update(dt, tfx, tfy, layerState.streets && (isStreet(mode) || dist < 2600));
    }
    trees?.updateLod(camera.position,isStreet(mode) && mode!=='jet');
    buildings?.updateLod(camera.position);
    camera.updateMatrixWorld();
    construction?.update(camera, window.innerWidth, window.innerHeight, true, isStreet(mode) || dist < 100);
    newsOwl?.updateTag();
    renderer.info.reset(); // count every pass of the frame (bloom composer included)
    if (storefronts?.visible) {
      for (const item of storefronts.children) {
        const pilot = !!item.userData.nodes;
        item.visible = (pilot ? real : layerState.landmarks) && item.position.distanceToSquared(camera.position) < (pilot ? 270 : 120) ** 2;
      }
    }
    probe(!journeys.riding() && !!storefronts?.visible && real && (isStreet(mode) || dist < 80) && atmosphere.quality!=='low' &&
      Math.hypot(camera.position.x-1570,camera.position.z+1970)<175 && camera.position.y-gCam<22,
      [atmosphere.weather,month,Math.floor(minutes/15)].join('/'));
    atmosphere.render();
    touch.draw(now);
    if (isRide(mode) && ride.hud && now - hudAt > 100) { hudAt = now; renderHud(); }
    if (labels) {
      // A low Atlas camera can look straight through a landmark to distant labels.
      labels.distScale = isStreet(mode) ? 0.22 : dist < 80 || camera.position.y - gCam < 16 ? 0.04 : THREE.MathUtils.clamp(Math.round(dist / 40) / 7, 0.2, 1);
      labels.street = isStreet(mode) && mode !== 'jet';
      const phone = document.body.classList.contains('touch');
      labels.inset.left = phone || isStreet(mode) ? 16 : 84;
      labels.inset.top = phone ? 78 : 68;
    }
    labels?.update(camera, window.innerWidth, window.innerHeight);
    labels?.avoid(newsOwl?.screenBox());
    frames++;
    if (now - fpsT > 500) {
      fps = (frames * 1000) / (now - fpsT);
      frames = 0;
      fpsT = now;
      const p = isStreet(mode) ? camera.position : controls.target;
      const [lon, lat] = toLonLat(world.meta, p.x, -p.z);
      const gnd = ground(p.x, -p.z);
      statusCoords.textContent = `${lat.toFixed(5)}°N ${Math.abs(lon).toFixed(5)}°W · ground ${gnd.toFixed(0)} m${mode === 'walk' ? ` · heading ${((360-Math.atan2(camera.matrixWorld.elements[8],camera.matrixWorld.elements[10])*180/Math.PI)%360).toFixed(0)}°` : isRide(mode) ? ` · heading ${ride.headingDeg().toFixed(0)}°` : ''} · ${fps.toFixed(0)} fps`;
      if (++trafficTick % 4 === 0) updateTrafficReadout();
    }
    requestAnimationFrame(tick);
  }

  // ------------------------------------------------------------ initial view (hash deep links)
  jumpTo(COOLIDGE_START.x, COOLIDGE_START.y, 1500, 210, 45);
  if (hash.get('view')) {
    const [x, y, d, h, p] = hash.get('view')!.split(',').map(Number);
    jumpTo(x, y, d, h, p);
  }
  if (hash.get('weather') && hash.get('weather')! in WEATHER) setWeather(hash.get('weather') as Weather);
  else setWeather('clear');
  if (hash.get('time')) minutes = Math.max(0, Math.min(1435, +hash.get('time')!));
  const hs = hash.get('season') as Season | null;
  if (hs && hs in SEASONS) { season = hs; month = SEASONS[hs].month; day = SEASONS[hs].day; }
  if (hash.get('month')) { month = Math.max(1, Math.min(12, +hash.get('month')!)); day = Math.max(1, Math.min(31, +(hash.get('day') || 15))); season = null; }
  if (hash.get('dow')) dow = Math.max(0, Math.min(6, +hash.get('dow')!));
  ($('#time') as HTMLInputElement).value = String(minutes);
  updateSun();
  const look = hash.get('look');
  setColour(look === 'map' || look === 'use' ? 'use' : look && ['provenance', 'age', 'height'].includes(look) ? (look as ColourMode) : 'real');
  setQuality(quality);
  for (const k of (hash.get('layers') || '').split(',')) if (k === 'planning' || k === 'permits') layerState[k] = true;
  applyLayers();
  requestAnimationFrame(tick);
  await nextFrame();
  meter('loading', 100);
  $('#loading').classList.add('done');
  const status = $('#refine-status');
  const completedStages = new Set<string>();
  let failedStage: string | null = null;
  let error: string | null = null;
  let stage = 'streets', percent = 0;
  let selected: string | null = null;

  // ------------------------------------------------------------ test / automation hooks
  const api = {
    get owl() { return newsOwl?.api; },
    coarseReady: true,
    fullReady: false,
    ready: false,
    stage: 'coarse',
    retryRefinement,
    progress: () => ({ percent, stage, failedStage, error }),
    world,
    jumpTo,
    flyTo,
    setMode: (m: Mode) => {
      const focus = streetFocus();
      // A general mode switch near the junction uses the pedestrian entry.
      // walkAt remains the exact-coordinate entry point.
      const cornerWalk = m === 'walk' && !isStreet(mode) && Math.hypot(focus[0]-COOLIDGE_START.x,focus[1]-COOLIDGE_START.y)<30;
      setMode(m, cornerWalk ? undefined : focus);
    },
    setColour,
    tourStop,
    walkAt,
    get walk() { return walk; },
    select: (id: string, fly = true) => { const s = idIndex.get(id); if (s) select(s, fly); return !!s; },
    setSun: (s: Season, min: number) => { minutes = min; ($('#time') as HTMLInputElement).value = String(min); setSeason(s); return { month, day }; },
    groundAt: (x: number, y: number) => ground(x, y),
    /** Atlas camera at (x, y, z) looking at (tx, ty, tz), all data coordinates (tests and screenshots). */
    lookFrom: (x: number, y: number, z: number, tx: number, ty: number, tz: number) => {
      if (mode !== 'atlas') setMode('atlas');
      anim = null;
      camera.position.set(x, z, -y);
      controls.target.set(tx, tz, -ty);
      controls.update();
    },
    sunState: () => ({ season, month, day, minutes, elevation: Math.asin(sunDir.y) * 180 / Math.PI }),
    get construction() { return construction; },
    openSign: (id: string, fly = true) => { const sg = construction?.byId(id); if (sg) openSign(sg.site, sg.btn, fly); return !!sg; },
    closeSign,
    toast,
    setWeather,
    setQuality,
    rideAt,
    get ride() { return ride; },
    get traffic() { return traffic; },
    setTransitTime: (seconds: number | null) => { transitTime = seconds === null ? null : Math.max(0, seconds); return transitTime; },
    get objects() { return objects; },
    atmosphere,
    get buildings() { return buildings; },
    get footprints() { return footprints; },
    get roadNet() { return roadNet; },
    setDate: (m: number, d: number, dayOfWeek: number) => { leaveFollowNow(); month = m; day = d; dow = dayOfWeek; season = null; updateSun(); updateHash(); },
    setTime: (min: number) => { leaveFollowNow(); minutes = min; transitTime = null; transitSeek = true; ($('#time') as HTMLInputElement).value = String(min); updateSun(); updateHash(); },
    mode: () => mode,
    /** Simulated stopping distance (m) from v0 m/s with the brake held, using the live ride physics on the current street. */
    brakeTest: (kind: 'bike' | 'drive', weather: Weather, v0: number) => {
      if (!ride) return null;
      const prevW = atmosphere.weather;
      atmosphere.setWeather(weather);
      const r = ride as unknown as { keys: Set<string>; stepGround: (dt: number) => void; obstacleAt: unknown };
      const savedObs = ride.obstacleAt;
      ride.obstacleAt = null;
      const x0 = ride.x, y0 = ride.y, h0 = ride.heading;
      ride.kind = kind;
      ride.vx = Math.sin(ride.heading) * v0; ride.vy = Math.cos(ride.heading) * v0;
      r.keys.clear(); r.keys.add('KeyS');
      let dist = 0, t = 0;
      while (ride.speed() > 0.05 && t < 30) { const px = ride.x, py = ride.y; r.stepGround(1 / 120); dist += Math.hypot(ride.x - px, ride.y - py); t += 1 / 120; }
      r.keys.clear();
      ride.x = x0; ride.y = y0; ride.heading = h0; ride.vx = ride.vy = 0;
      ride.obstacleAt = savedObs;
      atmosphere.setWeather(prevW);
      return { kind, weather, v0, distance: +dist.toFixed(2), seconds: +t.toFixed(2), decel: brakingDecel(kind, WEATHER[weather].grip) };
    },
    setLayer,
    layerState: () => ({ ...layerState }),
    search: (q: string) => { input.value = q; runSearch(); return shown.map((e) => e[0]); },
    chooseFirst: () => shown[0] && choose(shown[0]),
    pickAt: pick,
    stats: () => ({ fps, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
    trains: () => (fleet?.userData.trains ?? []) as TrainBox[],
    buses: () => (fleet?.userData.buses ?? []) as BusBox[],
    transitStatus: () => liveTransit.status(),
    transitDwells: () => (fleet?.userData.transitDwells?.() ?? []) as unknown[],
    transitReady: () => ({ timetable: !!journeys.service(), busPaths: (journeys.service()?.routes ?? []).filter((r) => r.line === '66').every((r) => !!r.busPath), glbs: { trolley: !!fleet?.userData.trolleyReady?.(), bus: !!fleet?.userData.busReady?.() }, boardingSurface: !!fleet?.userData.boardingReady }),
    boardingCount: () => (fleet?.userData.boardingCount?.() ?? 0) as number,
    busStates: () => (fleet?.userData.busStates?.() ?? []) as unknown[],
    trolleyStates: () => (fleet?.userData.trolleyStates?.() ?? []) as unknown[],
    liveVehicles: () => liveTransit.vehicles(),
    pollLive: () => liveTransit.poll(),
    _three: { scene, renderer, sun, camera, raycaster },
    find: (re: string) => world.buildings.find((b) => b.name && new RegExp(re, 'i').test(b.name))?.id,
  };
  (window as unknown as { ob: typeof api }).ob = api;

  async function refineStreets() {
    if (!terrain) {
      const parks = layerState.parks;
      terrain = await buildTerrain(world, renderer, mobile, parks);
      if (parks !== layerState.parks) terrain.repaint({ parks: layerState.parks, water: layerState.parks });
      scene.add(terrain.mesh);
      terrainSketch.removeFromParent();
      terrainSketch.geometry.dispose();
      terrainSketch.material.dispose();
      terrain.loadOrtho();
    }
    applyLook();
    await nextFrame();
    advance(23);
    if (!roadNet) { roadNet = new RoadNet(world.roads); await fitWidths(roadNet); }
    spaces ??= parkingSpaces(world.parking, roadNet);
    journeys.matchBuses(roadNet);
    await nextFrame();
    if (roadSketch) {
      streets = await buildStreets(world.roads, ground, roadNet, world.transit.rails);
      scene.add(streets.streets, streets.bike);
      roadSketch.removeFromParent();
      roadSketch.geometry.dispose();
      roadSketch.material.dispose();
      roadSketch = null;
    }
    applyLayers();
    applyLook();
    await nextFrame();
    advance(27);
    traffic ??= new TrafficSim(roadNet, world.roads, world.traffic, ground, scene);
    traffic.cap = QUALITY[atmosphere.quality].traffic;
    traffic.enabled = $<HTMLInputElement>('#traffic-on').checked;
    updateSun();
    await nextFrame();
    if (!transit) {
      transit = buildTransitLines(world, ground, streets.roadTop);
      fleet = transitVehicles(ground, world);
      transit.add(fleet);
      scene.add(transit);
    }
    applyLayers();
    await nextFrame();
    world.roads.forEach((f, index) => idIndex.set(f.id, { kind: 'road', index, f }));
    world.transit.stations.forEach((f, index) => idIndex.set(f.id, { kind: 'station', index, f }));
    world.transit.busStops.forEach((f, index) => idIndex.set(f.id, { kind: 'busstop', index, f }));
    world.places.pois.forEach((f, index) => idIndex.set(f.id, { kind: 'poi', index, f }));
    world.places.historic.forEach((f, index) => idIndex.set(f.id, { kind: 'poi', index, f }));

    if (!labels) buildLabels();
    searchIdx = world.search.map(e => ({ e, n: norm(e[0]) }));
    input.disabled = false;
    await nextFrame();
    if (!construction) {
      construction = new ConstructionLayer(world.construction, ground, $('#cons-overlay'));
      construction.onOpen = (site, btn) => openSign(site, btn);
      scene.add(construction.group);
    }
    renderLayers();
    applyLayers();
  }

  async function refineBuildings() {
    footprints ??= new Footprints(world.buildings);
    if (!infill) {
      infill = await buildMissingWalks(roadNet, ground, footprints);
      scene.add(infill.mesh);
      applyLook();
    }
    if (!parking) {
      parking = buildParking(world.parking, roadNet, footprints, ground, spaces, streets.roadTop);
      scene.add(parking.group);
      world.parking.forEach((f, index) => {
        const sel = { kind: 'parking' as const, index, f };
        idIndex.set(f.id, sel);
        const [x, y] = selectionCentre(sel);
        const label = f.dataset === 'meters' ? 'Parking meter ' + f.location :
          f.kind === 'public_lot' ? 'Public parking lot' :
          f.kind === 'osm_lane' ? 'Unmarked parking' : f.regulations || 'No parking';
        const extra = f.description || String(f.location ?? '');
        const e: SearchEntry = [label, 'parking', x, y, f.id, extra];
        searchIdx.push({ e, n: norm(label + ' ' + extra) });
      });
      applyLayers();
    }
    await nextFrame();
    advance(56);
    buildings ??= await BuildingLayer.create(world.buildings, { footprints, ground, streetDir: (x, y, r) => roadNet.streetDir(x, y, r) });
    buildings.recolour(colour);
    if (massing) {
      massing.removeFromParent();
      massing.dispose();
      massing.geometry.dispose();
      massing.material.dispose();
      massing = null;
      scene.add(buildings.group);
    }
    if (!storefronts) {
      storefronts = buildStorefronts(world, buildings, footprints);
      scene.add(storefronts);
    }
    construction.alignRoofs((x, y) => footprints.topAt(x, y));
    world.buildings.forEach((f, index) => idIndex.set(f.id, { kind: 'building', index, f }));
    const surface = riderSurface([streets.streets, streets.bike, infill.mesh, transit.getObjectByName('rails') as THREE.Mesh], ground);
    walk ??= new WalkControls(camera, canvas, surface, world.buildings);
    ride ??= new RideControls(camera, canvas, ground, footprints, roadNet, world.roads, scene, surface);
    ride.getGrip = () => atmosphere.grip();
    traffic.surface = surface;
    fleet?.userData.setSurface?.(surface);
    if (fleet) fleet.userData.boardingReady = true;
    // Corner starts: bare asphalt or lane paint, off the crossings, and clear of poles and street furniture.
    let known: unknown, fixtures: { x: number; y: number }[] = [];
    const poles = () => {
      if (known !== world.objects) {
        known = world.objects;
        fixtures = world.objects.filter(o => o.kind !== 'person' && Math.hypot(o.x - COOLIDGE_START.x, o.y - COOLIDGE_START.y) < 120)
          .map(o => o.kind === 'signal' ? { x: o.x - o.reach! * Math.cos(o.angle), y: o.y - o.reach! * Math.sin(o.angle) } : o);
      }
      return fixtures;
    };
    ride.openRoad = (x, y) => surface(x, y) - streets.roadTop(x, y) < .05 &&
      !roadNet.nearest(x, y, 12, s => world.roads[s.ri].kind === 'crossing', (s, _, d) => d < s.halfW + .3) &&
      !poles().some(o => Math.hypot(o.x - x, o.y - y) < 1);
    ride.obstacleAt = (x, y, r) => (traffic.enabled && traffic.near(x, y, r)) || (layerState.parking && parking.blocks(x,y,r)) ||
      (!!fleet?.visible && (fleet.userData.trains as TrainBox[]).some(t => {
        const dx = x - t.x, dy = y - t.y;
        return Math.abs(dy * t.hx - dx * t.hy) < 1.15 + r * .4 && Math.abs(dx * t.hx + dy * t.hy) < 11.3 + r * .5;
      })) ||
      (!!fleet?.visible && (fleet.userData.buses as BusBox[]).some(b => {
        const dx = x - b.x, dy = y - b.y;
        return Math.abs(dy * b.hx - dx * b.hy) < BUS_HALF_WIDTH + r * .4 && Math.abs(dx * b.hx + dy * b.hy) < b.half + r * .5;
      }));
    ride.onKindChange = (k) => { if (mode !== k && isRide(mode)) { mode = k; syncModeUi(); } };

    applyLayers();
    selected = pendingSearch ?? hash.get('select');
    if (selected?.startsWith('parcel-')) void ensureParcels().then(() => api.select(selected!));
    else if (selected) api.select(selected);
    if (pendingMode && ['walk', 'bike', 'drive', 'jet', 'xray'].includes(pendingMode)) setMode(pendingMode, pendingStart);
    if (hash.has('sign')) api.openSign(hash.get('sign')!, !hash.has('view'));
    await nextFrame();
  }

  async function refineTrees() {
    if (!trees) {
      trees = new TreeLayer(world, streets.streets, streets.bike, footprints);
      scene.add(trees.group);
    }
    world.trees.forEach((f, index) => idIndex.set(f.id, { kind: 'tree', index, f }));
    trees.setEmphasis(api.mode() === 'xray');
    applyLook();
    applyLayers();
    if (selected?.startsWith('tree-')) api.select(selected);
    hashReady = true;
    updateHash();
    try {
      const { NewsOwl } = await import('./newsOwl');
      newsOwl ??= new NewsOwl({
        scene, camera, controls, world, ground, fp: footprints, layer: buildings, roadNet,
        street: () => isStreet(mode), atlas: () => setMode('atlas'), cancel: () => { anim = null; },
        changed: renderLayers, signs: () => construction.signs,
      });
      newsOwl.setVisible(layerState.news);
    } catch (error) { console.warn('News Owl unavailable', error); }
  }

  async function refineObjects() {
    if (!streamObjects) world.objects=cornerLocals(world.roads,world.objects);
    const heights = objectGround(world, [streets.streets, streets.bike]);
    await nextFrame();
    objects ??= new StreetObjects(world.objects, heights, traffic.surface ?? ground, world.roads);
    objects.setPeopleCap(PEOPLE_CAP[atmosphere.quality]);
    stops ??= buildStops(world, heights, roadNet, traffic.surface ?? ground);
    scene.add(objects.group, stops.group);
    applyLayers();
    await nextFrame();
  }

  // Reserve the last part of each interval for geometry and scene setup.
  const stages = [
    { id: 'streets', title: 'Loading roads & terrain', start: 0, downloaded: 20, end: 30, build: refineStreets },
    { id: 'buildings', title: 'Refining facades & roofs', start: 30, downloaded: 54, end: 65, build: refineBuildings },
    { id: 'trees', title: 'Loading street trees', start: 65, downloaded: 80, end: 85, build: refineTrees },
    { id: 'objects', title: 'Placing street objects', start: 85, downloaded: 95, end: 100, build: refineObjects },
  ] as const;
  const milestones = Array.from(status.querySelectorAll('li'));
  const title = $('#refine-title');
  const actions = $('#refine-actions');
  let downloaded = false;

  function advance(value: number) {
    percent = Math.max(percent, Math.floor(value));
    meter('refine', percent);
  }

  function showStage(message: string) {
    status.hidden = false;
    status.classList.toggle('paused', !!failedStage);
    status.classList.toggle('complete', stage === 'full');
    title.textContent = message;
    actions.hidden = !failedStage;
    stages.forEach(({ id }, i) => {
      milestones[i].className = completedStages.has(id) ? 'done' : id === failedStage ? 'error' : id === stage ? 'active' : '';
    });
  }

  async function refine() {
    for (const step of stages) {
      if (completedStages.has(step.id)) continue;
      stage = step.id;
      advance(step.start);
      showStage(step.title);
      await nextFrame();
      try {
        if (!downloaded) {
          const progress = (f: number) => advance(step.start + f * (step.downloaded - step.start));
          if (step.id === 'streets') await loadStreets(world, progress);
          else if(step.id==='objects'){
            try{
              streamObjects=await objectTiles(items=>{
                world.objects=cornerLocals(world.roads,items);
                objects.replace(world.objects,objectGround(world,[streets.streets,streets.bike]));
              });
            }catch{await loadFeatures(world,'objects',progress)}
          }else await loadFeatures(world, step.id, progress);
          downloaded = true;
          await nextFrame();
        }
        await step.build();
      } catch (err) {
        failedStage = stage;
        error = err instanceof Error ? err.message : String(err);
        const name = milestones[stages.indexOf(step)].textContent;
        const reason = err instanceof DownloadError ? 'connection interrupted' : 'could not prepare details';
        showStage(`Paused at ${name} — ${reason}`);
        return;
      }
      downloaded = false;
      completedStages.add(stage);
      advance(step.end);
      if (stage !== 'objects') api.stage = stage;
    }
    stage = 'full';
    showStage('Full town ready ·');
    await new Promise(resolve => setTimeout(resolve, 1400));
    status.hidden = true;
    api.stage = 'full';
    api.fullReady = api.ready = true;
  }

  function retryRefinement() {
    if (!failedStage) return;
    failedStage = error = null;
    return refine();
  }
  $('#retry-refinement').addEventListener('click', retryRefinement);
  $('#dismiss-refinement').addEventListener('click', () => { status.hidden = true; });
  await refine();
}

main().catch((err) => {
  console.error(err);
  const t = document.getElementById('loading-text');
  if (t) t.textContent = `Could not load Open Brookline: ${err.message}. Run "npm run bake" to generate public/data.`;
});
