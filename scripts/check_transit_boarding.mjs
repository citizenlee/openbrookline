// Deterministic runtime verification for doors and articulated boarding.
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const loader = await createServer({
  configFile: false,
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, ws: false, watch: null },
});
const [
  { trolleys, trolleyRow, trolleySide },
  { buses },
  { transitVehicles },
  { progress, times, dwellOf, position },
  { TROLLEY_DOORS, BUS_DOORS, doorTiming, doorLeafMatrix },
  { createPassengerBatch, PASSENGER_CAP, PASSENGER_LOW_CAP, RIDER_TYPES },
  { TransitBoarding }, { LiveTransit },
  { RoadNet }, { fitWidths }, { buildBusPath }, { buildStreets }, { riderSurface },
] = await Promise.all([
  '/src/trolley.ts', '/src/bus.ts', '/src/traffic.ts', '/src/timetable.ts',
  '/src/transitDoors.ts', '/src/transitPassengers.ts', '/src/transitBoarding.ts', '/src/liveTransit.ts',
  '/src/roadnet.ts', '/src/roadFit.ts', '/src/busPath.ts', '/src/linear.ts', '/src/rider/surface.ts',
].map((path) => loader.ssrLoadModule(path))).finally(() => loader.close());

import * as THREE from 'three';
import { readFileSync } from 'node:fs';

globalThis.document = {
  addEventListener() {},
  createElement: () => ({
    width: 0, height: 0,
    getContext: () => ({ fillStyle: '', font: '', textAlign: '', textBaseline: '', fillRect() {}, fillText() {}, measureText: (text) => ({ width: String(text).length * 30 }) }),
  }),
};

const { routes } = JSON.parse(readFileSync('public/data/rides.json', 'utf8'));
const ground = (x,y) => 25 + .012 * (x - 1545) + .008 * (y - 1948);
const surface = (x, y, minLift = 0) => ground(x, y) + Math.max(minLift, 0.32);
const rail = trolleys(ground);
const bus = buses(ground);
const platforms = JSON.parse(readFileSync('public/data/transit.json', 'utf8')).platforms;
const fleet = transitVehicles(ground, { transit: { platforms } });

const approx = (a, b, eps = 1e-6) => assert(Math.abs(a - b) <= eps, `${a} != ${b}`);
const smooth = (u) => { const v = Math.max(0, Math.min(1, u)); return v * v * (3 - 2 * v); };

let checkedDwells = 0;
let maxOpen = 0;
const rows = new Map();
for (const r of routes) rows.set(r, r.path.at(-1)[1] > r.path[0][1] ? 0 : 1);
for (const r of routes) {
  if (r.line !== '66') continue;
  const routeIndex = routes.indexOf(r);
  const north = r.path.at(-1)[1] > r.path[0][1];
  r.busPath = {
    at: (d) => ({ x: routeIndex * 20, y: north ? d : -d, hx: 0, hy: north ? 1 : -1, leg: { start: 0, end: 1000, offset: 0 }, along: d }),
  };
}

function checkDwell(r, run, runIndex, stopIndex) {
  const t = times(r, run);
  const dwell = dwellOf(r);
  const departure = run[0] + t[stopIndex];
  const arrival = departure - dwell;
  const samples = [0, 0.01, 0.85, dwell / 2, dwell - 1.11, dwell - 0.16, dwell - 0.15, dwell - 0.01];
  let previousOpen = -1;
  for (const offset of samples) {
    const now = arrival + offset;
    const p = progress(r, run, now);
    assert.equal(p.i, stopIndex, `${r.line} run ${runIndex} stop ${stopIndex} progress mismatch`);
    const timing = doorTiming(p.dwell, dwell);
    assert(timing.active || offset === 0 || offset >= dwell - 0.15, 'door timing unexpectedly inactive');
    const expected = offset <= 0 || offset >= dwell - 0.15 ? 0 : smooth(Math.min(offset / 0.85, (dwell - offset - 0.15) / 0.85));
    approx(timing.open, expected, 1e-9);
    assert(timing.open >= previousOpen - 1e-9 || offset > dwell / 2, 'door did not close monotonically');
    previousOpen = timing.open;
    maxOpen = Math.max(maxOpen, timing.open);

    if (r.line === '66') {
      bus.begin();
      bus.place(r, run, now, false, runIndex);
      bus.end();
      const snapshot = bus.doorSnapshots.at(-1);
      assert(snapshot, 'bus door snapshot missing');
      approx(snapshot.open, timing.open);
      assert.equal(snapshot.side, -1, 'bus doors must open on curbside -X');
      assert.equal(snapshot.anchors.length, 2, 'bus must expose both doors');
      const pathPose = r.busPath.at(p.d);
      for (const anchor of snapshot.anchors) {
        assert(anchor.nx * pathPose.hy + anchor.nz * pathPose.hx > 0.99, 'bus door normal must point curbside right');
      }
    } else {
      rail.begin();
      rail.place(r, run, now, false, runIndex, { transit: { platforms } });
      rail.end();
      const snapshots = rail.doorSnapshots;
      assert.equal(snapshots.length, 2, 'trolley must emit two section door records');
      const side = trolleySide(r, p.d, 1, { transit: { platforms } });
      if (r.stops[stopIndex] === 'Coolidge Corner') {
        assert.equal(side, -1, 'Coolidge must open travel-right in both directions');
        const forward = rail.sectionMatrices[0].elements;
        for (const section of snapshots) for (const a of section.anchors)
          assert(a.nz * forward[8] - a.nx * forward[10] > .98);
      }
      assert.equal(snapshots[0].side, side, 'leading trolley section side mismatch');
      assert.equal(snapshots[1].side, -side, 'trailing trolley section must be opposite');
      for (const snapshot of snapshots) {
        approx(snapshot.open, timing.open);
        assert.equal(snapshot.anchors.length, 2, 'trolley must expose front and centre/rear doors');
      }
      const platformOpen = rail.doorLeaves.filter((leaf) => (leaf.side === side || leaf.side === -side) && leaf.open > 0);
      assert(platformOpen.length > 0 || timing.open === 0, 'no opening trolley leaves recorded');
      assert(platformOpen.every((leaf) => Math.abs(leaf.open - timing.open) < 1e-9), 'platform leaves must open together');
      assert(rail.doorLeaves.every((leaf) => leaf.open === 0 || leaf.open === timing.open), 'unexpected leaf open fraction');
    }
    checkedDwells++;
  }
  const atDeparture = doorTiming(progress(r, run, departure).dwell, dwell);
  assert.equal(atDeparture.open, 0, 'doors must be fully closed at departure');
}

for (const r of routes) {
  const day = 0;
  for (const [runIndex, run] of r.runs.entries()) {
    if (!(run[2] & (1 << day))) continue;
    const t = times(r, run);
    for (let stopIndex = 0; stopIndex < t.length; stopIndex++) checkDwell(r, run, runIndex, stopIndex);
  }
}

// Exact seek determinism through the fleet's public schedule entry point.
const routeList = routes.filter((r) => r.line === 'Green-C' || r.line === '66');
const service = { week: 'verify', routes: routeList };
const exact = 37971; // three seconds into a dwell at Coolidge Corner
const eye = new THREE.Vector3(1544.7, 27, -1948.4);
const capture = () => {
  fleet.userData.schedule(service, 0, Math.floor(exact / 60), 0, eye, exact, null, true, 'high');
  const states = fleet.userData.transitDwells();
  return JSON.stringify(states.map((s) => ({
    line: s.line, run: s.run, stop: s.stop, open: s.open, side: s.side,
    riders: s.riders.map((r) => [r.role, r.ordinal, r.x, r.y, r.z, r.phase, r.stride, r.visible]),
  })));
};
const first = capture();
const back = capture();
const repeated = capture();
assert.equal(first, back, 'backward seek changed door or rider state');
assert.equal(first, repeated, 'repeated seek changed door or rider state');
assert(fleet.userData.transitDwells().length > 0, 'expected active dwell at capture time');

assert.match(readFileSync('src/main.ts','utf8'), /fleet\.userData\.schedule\([^;]*simDt,\s*camera\.position,/);
for (const r of routeList) {
  const single = { routes: [{ ...r, runs: [] }] };
  const feed = new LiveTransit(() => single, {lat:0, lon:0});
  const now = Date.now();
  feed.update(0, now);
  const i = r.stops.findIndex(name => name.includes('Coolidge'));
  const [x,y] = r.path[r.indices[i]];
  const report = status => feed.ingest([{id:'test', attributes:{
    route_id:r.line, latitude:y*180/Math.PI/6378137, longitude:x*180/Math.PI/6378137,
    current_status:status, speed:0,
  }}], now);
  const draw = dt => {
    feed.update(dt,now);
    const [v] = feed.vehicles(now);
    fleet.userData.schedule(single,0,0,dt,new THREE.Vector3(v.x,ground(v.x,v.y)+2,-v.y),0,[v]);
    return fleet.userData.transitDwells()[0];
  };
  report('STOPPED_AT');
  const state = draw(1);
  assert.equal(state.stopIndex,i);
  assert.equal(state.open,1);
  assert.equal(state.side,-1);
  assert(fleet.userData.boardingCount() > 0);
  const busMode = r.line === '66';
  const emitted = busMode ? fleet.userData.busStates() : fleet.userData.trolleyStates();
  assert.equal(emitted[0].open,1);
  if (!busMode) assert(state.rearMatrix.elements[8]*state.vehicleMatrix.elements[8] +
    state.rearMatrix.elements[10]*state.vehicleMatrix.elements[10] < -.9);
  const exit = state.riders.find(p=>p.role==='alight');
  const local = new THREE.Vector3(exit.x,exit.y,exit.z).applyMatrix4(state.rearMatrix.clone().invert());
  approx(local.z,state.rearAnchor.zLocal);
  approx(local.y,busMode ? .30 : .39);
  report('STOPPED_AT');
  assert(draw(1).riders.some(p=>p.role==='alight' && p.visible));
  assert.equal(draw(20).open,1);
  report('IN_TRANSIT_TO');
  assert.equal(draw(0),undefined);
  assert.equal(emitted[0].open,0);
}

// Riders through whole exchanges: queue, gait direction, footing, spacing, identity and walk-off.
const PLATFORM = .50, ROAD = .30, CURB = .40;
const CURB_OUT = 3.4; // curb line for the bus checks, metres from the bus centreline
let curbFrame = null;
const street = (x, y, minLift = 0) => {
  let lift = Math.max(minLift, ROAD);
  if (curbFrame) {
    const local = new THREE.Vector3(x, 0, -y).applyMatrix4(curbFrame);
    if (local.x < -CURB_OUT) lift = Math.max(lift, CURB);
  }
  return ground(x, y) + lift;
};
const batch = createPassengerBatch(new THREE.Scene());
const boarding = new TransitBoarding(new THREE.Scene(), batch, street);
const stats = { exchanges: 0, minSpacing: Infinity, walkOff: [Infinity, -Infinity], footing: { trolley: [Infinity, -Infinity], bus: [Infinity, -Infinity] }, minForward: 1, maxTurn: 0, maxCount: 0 };
const seenTypes = new Set();
const STEP = 1 / 20;

function vehicleAt(r, run, runIndex, stopIndex, elapsed) {
  const isBus = r.line === '66';
  const now = run[0] + times(r, run)[stopIndex] - dwellOf(r) + elapsed;
  if (isBus) { bus.begin(); bus.place(r, run, now, false, runIndex); bus.end(); }
  else { rail.begin(); rail.place(r, run, now, false, runIndex, { transit: { platforms } }); rail.end(); }
  const matrix = isBus ? bus.pose.clone() : rail.sectionMatrices[0];
  const rearMatrix = isBus ? matrix : rail.sectionMatrices[1];
  const frontAnchor = isBus ? bus.doorSnapshots[0].anchors[0] : rail.doorAnchors[0][1];
  const rearAnchor = isBus ? bus.doorSnapshots[0].anchors[1] : rail.doorAnchors[1][1];
  const timing = doorTiming(dwellOf(r) - elapsed, dwellOf(r));
  return {
    kind: isBus ? 'bus' : 'trolley', route: r, routeIndex: routes.indexOf(r), runIndex, stopIndex, stopName: r.stops[stopIndex],
    ...timing, vehicleMatrix: matrix, rearMatrix, frontAnchor, rearAnchor, side: frontAnchor.side, line: r.line,
    direction: isBus ? rows.get(r) : trolleyRow(r),
  };
}

function checkExchange(r, run, runIndex, stopIndex) {
  const dwell = dwellOf(r), isBus = r.line === '66', kind = isBus ? 'bus' : 'trolley';
  const spec = isBus ? BUS_DOORS : TROLLEY_DOORS;
  const vehicle = vehicleAt(r, run, runIndex, stopIndex, dwell / 2);
  const inverse = vehicle.vehicleMatrix.clone().invert(), rearInverse = vehicle.rearMatrix.clone().invert();
  curbFrame = isBus ? inverse : null;
  const camera = new THREE.Vector3().setFromMatrixPosition(vehicle.vehicleMatrix);
  const previous = new Map(), looks = new Map(), alightStart = new Map(), alightEnd = new Map();
  let boarded = 0;
  // Run on past the departure: people who got off finish their walk.
  for (let k = 1; k * STEP < dwell + 8; k++) {
    const elapsed = k * STEP;
    boarding.begin();
    if (elapsed < dwell) boarding.add({ ...vehicle, ...doorTiming(dwell - elapsed, dwell) }, camera);
    boarding.end(camera, STEP);
    const drawn = batch.riders;
    stats.maxCount = Math.max(stats.maxCount, drawn.length);
    if (elapsed < dwell) {
      const [snapshot] = boarding.snapshotsReadonly();
      assert.equal(new Set(snapshot.riders.map((p) => p.role)).size, 2, 'boarding or alighting rider missing');
      for (const p of snapshot.riders) {
        seenTypes.add(p.type);
        const look = `${p.type}/${p.outfit}`;
        assert.equal(looks.get(p.key) ?? look, look, 'rider changed character or clothes');
        looks.set(p.key, look);
        if (elapsed > .5 && elapsed < .55 && p.role === 'board' && p.distance === 0) {
          assert(p.visible && p.stride === 0, 'a waiting rider must stand on the platform');
          const door = new THREE.Vector3(vehicle.side * 1.2, spec.sill, vehicle.frontAnchor.zLocal).applyMatrix4(vehicle.vehicleMatrix);
          const length = Math.hypot(door.x - p.x, door.z - p.z);
          assert((Math.sin(p.yaw) * (door.x - p.x) + Math.cos(p.yaw) * (door.z - p.z)) / length > .99, 'waiting rider must face the front door');
        }
        if (elapsed > dwell - 1 && p.role === 'board') { assert(!p.visible, 'rider still boarding as the doors close'); boarded++; }
      }
    }
    for (const p of drawn) {
      assert([p.x, p.y, p.z, p.yaw].every(Number.isFinite));
      const alight = p.key.includes(':alight:');
      const local = new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(alight ? rearInverse : inverse);
      const out = Math.abs(local.x), terrain = ground(p.x, -p.z);
      const footing = p.y - terrain;
      // Soles never drop below the platform or the street, and never rise above the sill.
      const range = stats.footing[kind];
      range[0] = Math.min(range[0], footing); range[1] = Math.max(range[1], footing);
      if (!isBus && out > 1.7) assert(Math.abs(footing - PLATFORM) < .04, `trolley rider ${footing.toFixed(3)} m above the terrain on a ${PLATFORM} m platform`);
      if (isBus) assert(p.y >= street(p.x, -p.z) - .005, `bus rider sunk ${(street(p.x, -p.z) - p.y).toFixed(4)} m into the street, ${out.toFixed(2)} m out`);
      if (isBus && out > 1.8) assert(p.y <= street(p.x, -p.z) + CURB - ROAD + .04, 'bus rider floats');
      if (isBus && out > CURB_OUT + .3) assert(Math.abs(footing - CURB) < .04, 'bus rider is not on the sidewalk');
      const sill = new THREE.Vector3(0, spec.sill, local.z).applyMatrix4(alight ? vehicle.rearMatrix : vehicle.vehicleMatrix).y;
      assert(p.y < sill + .06, 'rider above the door sill');
      if (!isBus) assert(out < 3.97, 'rider left the platform');

      const before = previous.get(p.key);
      if (before) {
        const dx = p.x - before.x, dz = p.z - before.z, moved = Math.hypot(dx, dz);
        assert(moved < 1.2 * STEP + 1e-6, 'rider jumped or hurried');
        assert(Math.abs(p.y - before.y) < .09, 'rider dropped or popped up');
        const bend = Math.abs(Math.atan2(Math.sin(p.yaw - before.yaw), Math.cos(p.yaw - before.yaw)));
        stats.maxTurn = Math.max(stats.maxTurn, bend);
        // A rider's first half metre turns from facing the door to facing along the queue.
        if (moved > 1e-4 && p.walk === 1 && before.settled) stats.minForward = Math.min(stats.minForward, (Math.sin(p.yaw) * dx + Math.cos(p.yaw) * dz) / moved);
      }
      const walked = (before?.walked ?? 0) + (before ? Math.hypot(p.x - before.x, p.z - before.z) : 0);
      previous.set(p.key, { x: p.x, y: p.y, z: p.z, yaw: p.yaw, walked, settled: alight || walked > .5 });
      if (alight) {
        if (!alightStart.has(p.key)) {
          alightStart.set(p.key, local.clone());
          assert(out < 1.2, 'alighting rider must appear in the doorway');
          assert(Math.abs(local.z - vehicle.rearAnchor.zLocal) < .1, 'alighting rider must use the rear door');
        }
        alightEnd.set(p.key, { out, along: Math.abs(local.z - vehicle.rearAnchor.zLocal), elapsed });
      }
    }
    for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++)
      stats.minSpacing = Math.min(stats.minSpacing, Math.hypot(drawn[i].x - drawn[j].x, drawn[i].z - drawn[j].z));
  }
  assert(boarded > 0 && alightEnd.size > 0, 'no complete exchange');
  assert.equal(batch.count, 0, 'riders must be gone after their walk');
  for (const end of alightEnd.values()) {
    stats.walkOff[0] = Math.min(stats.walkOff[0], end.along);
    stats.walkOff[1] = Math.max(stats.walkOff[1], end.along);
  }
  stats.exchanges++;
}
for (const r of routes) for (const [runIndex, run] of r.runs.slice(0, 4).entries())
  for (let stopIndex = 0; stopIndex < r.stops.length; stopIndex++) checkExchange(r, run, runIndex, stopIndex);
curbFrame = null;
assert(maxOpen > 0.98, 'doors never fully opened during dwell');
assert(stats.minSpacing >= .95, `riders ${stats.minSpacing.toFixed(2)} m apart`);
assert(stats.minForward > .6, `rider walks ${stats.minForward.toFixed(2)} off its heading`);
assert(stats.walkOff[0] >= 6 && stats.walkOff[1] <= 10, `walk-off ${stats.walkOff}`);
assert(stats.footing.trolley[0] >= PLATFORM - .04, `ditch: trolley rider ${stats.footing.trolley[0]} m above the terrain`);
assert(stats.footing.bus[0] >= ROAD - .001, `ditch: bus rider ${stats.footing.bus[0]} m above the terrain`);
assert.equal(seenTypes.size, RIDER_TYPES.length, 'every character should appear');

// The Coolidge Corner station buildings stand against the train: riders use a clear door and never enter a wall.
{
  const rings = JSON.parse(readFileSync('public/data/buildings.json', 'utf8'));
  const list = (rings.features ?? rings.buildings ?? rings).filter((b) => ['bldg-fdf1b6a9', 'bldg-aa4e3a73'].includes(b.id));
  assert.equal(list.length, 2, 'station buildings missing from the data');
  const inside = (x, y) => list.some(({ rings: [c] }) => {
    let hit = false;
    for (let i = 0, j = c.length - 2; i < c.length; j = i, i += 2)
      if ((c[i + 1] > y) !== (c[j + 1] > y) && x < (c[j] - c[i]) * (y - c[i + 1]) / (c[j + 1] - c[i + 1]) + c[i]) hit = !hit;
    return hit;
  });
  const walled = new TransitBoarding(new THREE.Scene(), batch, street, inside);
  for (const r of routes.filter((q) => q.line === 'Green-C')) {
    const stop = r.stops.indexOf('Coolidge Corner');
    for (const [runIndex, run] of r.runs.slice(0, 12).entries()) {
      const vehicle = vehicleAt(r, run, runIndex, stop, 6);
      const camera = new THREE.Vector3().setFromMatrixPosition(vehicle.vehicleMatrix);
      let walk = 0;
      for (let e = .1; e < 18; e += .1) {
        walled.begin();
        if (e < 12) walled.add({ ...vehicle, ...doorTiming(12 - e, 12) }, camera);
        walled.end(camera, .1);
        for (const p of batch.riders) {
          assert(!inside(p.x, -p.z), `${p.key} is inside a station building ${e.toFixed(1)} s into the stop`);
          if (p.key.includes(':alight:')) walk = Math.max(walk, Math.hypot(p.x - vehicle.rearAnchor.x, p.z - vehicle.rearAnchor.z));
        }
      }
      assert(walk > 6 && walk < 10, `walk-off past the station building: ${walk.toFixed(1)} m`);
    }
  }
}

// Northbound Route 66 at Coolidge Corner, on the drawn streets: both doors face the curb and nobody steps into the road.
{
  globalThis.requestAnimationFrame = (fn) => fn();
  document.createElementNS = () => ({ addEventListener() {} });
  const read = (name) => JSON.parse(readFileSync(`public/data/${name}.json`, 'utf8'));
  const roads = read('roads').features, net = new RoadNet(roads);
  await fitWidths(net, false);
  const { streets } = await buildStreets(roads, ground, net, read('transit').rails);
  const drawn = riderSurface([streets], ground);
  const { position, aRInfo } = streets.geometry.attributes;
  const only = (code) => {
    const points = [];
    for (let i = 0; i < position.count; i++)
      if (aRInfo.getX(i) === code) points.push(position.getX(i), position.getY(i), position.getZ(i));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    return riderSurface([new THREE.Mesh(g)], () => -Infinity);
  };
  const walk = only(1), crossing = only(2);
  const [x1, y1, x2, y2] = roads.find((road) => road.id === 'osm-way-1284553406').c;
  assert(Number.isFinite(crossing((x1 + x2) / 2, (y1 + y2) / 2)), 'Harvard Street crosswalk missing from drawn streets');
  const source = routes.find((q) => q.line === '66' && rows.get(q) === 0);
  const r = { ...source, busPath: buildBusPath(net, source) };
  const stopIndex = r.stops.indexOf('Harvard St @ Beacon St');
  const d = r.path.slice(1, r.indices[stopIndex] + 1)
    .reduce((sum, [x, y], i) => sum + Math.hypot(x - r.path[i][0], y - r.path[i][1]), 0);
  bus.begin(); bus.placeAt(r, d, 0, false, 0, 0, stopIndex, 1, true); bus.end();
  const matrix = bus.pose.clone(), inverse = matrix.clone().invert();
  const [frontAnchor, rearAnchor] = bus.doorSnapshots[0].anchors;
  const world = (out, z) => { const p = new THREE.Vector3(-out, 0, z).applyMatrix4(matrix); return [p.x, -p.z]; };
  const paved = (x, y) => walk(x, y) >= drawn(x, y) - .02;
  for (const c of BUS_DOORS.centers) for (const z of [c - BUS_DOORS.width / 2, c, c + BUS_DOORS.width / 2])
    assert(paved(...world(1.72, z)), `no sidewalk outside the bus door at ${z.toFixed(2)}`);
  for (let z = -6; z <= 9; z += .1) for (const out of [-1.3, 0, 1.3])
    assert(crossing(...world(out, z)) === -Infinity, 'bus stands on, or within 3 m of, the crosswalk');
  const trees = read('trees').features
    .filter((t) => Math.hypot(t.x - matrix.elements[12], t.y + matrix.elements[14]) < 20);
  assert(trees.some((t) => t.id === 'tree-353'), 'street tree missing at the Coolidge Corner berth');
  // The route index seeds the walk-off distance. Check the route alone and in the full timetable.
  for (const routeIndex of new Set([0, routes.indexOf(source)])) {
    const stop = new TransitBoarding(new THREE.Scene(), batch, drawn);
    const camera = new THREE.Vector3().setFromMatrixPosition(matrix);
    const vehicle = { kind: 'bus', route: r, routeIndex, runIndex: 0, stopIndex, stopName: r.stops[stopIndex],
      vehicleMatrix: matrix, rearMatrix: matrix, frontAnchor, rearAnchor, side: -1, line: '66', direction: 0 };
    let steps = 0;
    for (let e = .05; e < 14; e += .05) {
      stop.begin();
      if (e < 6) stop.add({ ...vehicle, ...doorTiming(6 - e, 6) }, camera);
      stop.end(camera, .05);
      for (const p of batch.riders) {
        if (-new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(inverse).x < 1.72) continue;
        assert(paved(p.x, -p.z), `${p.key} is off the sidewalk ${e.toFixed(2)} s into the stop`);
        assert(trees.every((t) => Math.hypot(t.x - p.x, t.y + p.z) > .6), `${p.key} walks into a street tree`);
        steps++;
      }
    }
    assert(steps > 100, 'no riders at the Coolidge Corner berth');
  }
}

// The pool stays bounded, and the nearest vehicle is served first.
{
  const r = routes.find((q) => q.line === 'Green-C'), run = r.runs[0];
  const near = vehicleAt(r, run, 0, 0, 1);
  const camera = new THREE.Vector3().setFromMatrixPosition(near.vehicleMatrix);
  for (const [low, cap] of [[false, PASSENGER_CAP], [true, PASSENGER_LOW_CAP]]) {
    boarding.setQuality(low);
    boarding.begin();
    for (let i = 7; i >= 0; i--) {
      const matrix = near.vehicleMatrix.clone(), rearMatrix = near.rearMatrix.clone();
      matrix.elements[12] += i * 8; rearMatrix.elements[12] += i * 8;
      boarding.add({ ...near, runIndex: 100 + i, vehicleMatrix: matrix, rearMatrix }, camera);
    }
    boarding.end(camera, 0, true);
    assert.equal(boarding.boardingCount(), cap);
    assert.equal(boarding.snapshotsReadonly()[0].runIndex, 100);
    assert(boarding.snapshotsReadonly()[0].riders.filter((p) => p.role === 'board').every((p) => p.visible));
  }
}

// Door leaf transforms must stay clear of the skin while fully closed and opened.
const identity = new THREE.Matrix4();
const leaf = new THREE.Matrix4();
for (const [spec, isBus] of [[TROLLEY_DOORS, false], [BUS_DOORS, true]]) {
  const closed = [...doorLeafMatrix(identity, leaf, spec, spec.centers[0], isBus ? -1 : 1, 1, 0, isBus).elements];
  const open = [...doorLeafMatrix(identity, leaf, spec, spec.centers[0], isBus ? -1 : 1, 1, 1, isBus).elements];
  const closedZ = closed[14], openZ = open[14];
  const closedX = closed[12], openX = open[12];
  assert(openZ !== closedZ, 'door leaf did not slide');
  approx(closed[13], spec.sill + spec.height / 2, 1e-6);
  assert(isBus ? openX < -1.28 : openX > 1.13, 'door leaf did not clear the body skin');
}

assert.equal(trolleyRow(routes.find((r) => r.line === 'Green-D')), 2, 'Green-D sign row must remain unchanged');
const round = (v) => Array.isArray(v) ? v.map(round) : +v.toFixed(3);
console.log({ checkedDwells, maxOpen: round(maxOpen), exchanges: stats.exchanges, minSpacing: round(stats.minSpacing), walkOff: round(stats.walkOff),
  trolleyFooting: round(stats.footing.trolley), busFooting: round(stats.footing.bus), minForward: round(stats.minForward), deterministic: true });
