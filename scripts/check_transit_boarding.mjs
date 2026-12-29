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
  { createPassengerBatch },
  { TransitBoarding }, { LiveTransit },
] = await Promise.all([
  '/src/trolley.ts', '/src/bus.ts', '/src/traffic.ts', '/src/timetable.ts',
  '/src/transitDoors.ts', '/src/transitPassengers.ts', '/src/transitBoarding.ts', '/src/liveTransit.ts',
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
const surface = (x, y) => ground(x, y) + 0.32;
const rail = trolleys(ground);
const bus = buses(ground);
const platforms = JSON.parse(readFileSync('public/data/transit.json', 'utf8')).platforms;
const fleet = transitVehicles(ground, { transit: { platforms } });

const approx = (a, b, eps = 1e-6) => assert(Math.abs(a - b) <= eps, `${a} != ${b}`);
const smooth = (u) => { const v = Math.max(0, Math.min(1, u)); return v * v * (3 - 2 * v); };

let checkedDwells = 0;
let maxOpen = 0;
let maxRiderDistance = 0;
let maxGait = 0;
let minGrounded = Infinity;
let maxGrounded = -Infinity;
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
const exact = 37857;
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

assert.match(readFileSync('src/main.ts','utf8'), /fleet\.userData\.schedule\([^;]*dt,\s*camera\.position,/);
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

// Check the actual shader inputs for every vertex, including hands and shoe tips.
const { position: vertices, aPart, aGait } = fleet.userData.passengers.mesh.geometry.attributes;
for (let i = 0; i < vertices.count; i++) {
  const part = aPart.getX(i);
  const side = Math.sign(vertices.getX(i));
  if (part < 2) approx(aGait.getY(i), 0);
  else {
    approx(aGait.getX(i), part < 4 ? 1.395 : .94);
    approx(aGait.getY(i), side * (part < 4 ? -.65 : .46));
  }
}

// Rider motion, limb gait and grounding across every route and direction.
const boarding = new TransitBoarding(new THREE.Scene(), createPassengerBatch(new THREE.Scene()), surface);
for (const r of routes) {
  for (const [runIndex, run] of r.runs.slice(0, 8).entries()) {
    if (!(run[2] & (1 << 0))) continue;
    const t = times(r, run);
    for (let stopIndex = 0; stopIndex < t.length; stopIndex++) {
      const arrival = run[0] + t[stopIndex] - dwellOf(r);
      for (const offset of [1.5, 2.8, 4.2, dwellOf(r) - 1.2]) {
        const now = arrival + offset;
        const p = progress(r, run, now);
        if (!(p.dwell > 0 && p.dwell <= dwellOf(r))) continue;
        const timing = doorTiming(p.dwell, dwellOf(r));
        const d = p.d;
        let matrix;
        if (r.line === '66') {
          bus.begin(); bus.place(r, run, now, false, runIndex); bus.end();
          matrix = bus.pose.clone();
        } else {
          rail.begin(); rail.place(r, run, now, false, runIndex); rail.end();
          matrix = rail.sectionMatrices.at(-2).clone();
        }
        const isBus = r.line === '66';
        const rearMatrix = isBus ? matrix : rail.sectionMatrices[1];
        const frontAnchor = isBus ? bus.doorSnapshots[0].anchors[0] : rail.doorAnchors[0][1];
        const rearAnchor = isBus ? bus.doorSnapshots[0].anchors[1] : rail.doorAnchors[1][1];
        boarding.begin();
        boarding.add({
          kind: r.line === '66' ? 'bus' : 'trolley', route: r, routeIndex: 0, runIndex, stopIndex, stopName: r.stops[stopIndex],
          open: timing.open, active: true, elapsed: timing.elapsed, remaining: timing.remaining, vehicleMatrix: matrix,
          rearMatrix, frontAnchor, rearAnchor, side: frontAnchor.side, line: r.line,
          direction: r.line === '66' ? rows.get(r) : trolleyRow(r),
        }, eye);
        boarding.end(eye);
        const snapshots = boarding.snapshotsReadonly();
        for (const vehicle of snapshots) {
          assert(vehicle.riders.some((rider) => rider.role === 'board'), 'boarding rider missing');
          assert(vehicle.riders.some((rider) => rider.role === 'alight'), 'alighting rider missing');
          for (const rider of vehicle.riders) {
            assert(Number.isFinite(rider.x) && Number.isFinite(rider.y) && Number.isFinite(rider.z));
            maxRiderDistance = Math.max(maxRiderDistance, Math.hypot(rider.x - eye.x, rider.z - eye.z));
            const surfaceY = surface(rider.x, -rider.z);
            minGrounded = Math.min(minGrounded, rider.y - surfaceY);
            maxGrounded = Math.max(maxGrounded, rider.y - surfaceY);
            if (rider.stride > 0) maxGait = Math.max(maxGait, rider.stride, Math.abs(rider.phase));
          }
        }
      }
    }
  }
}
assert(maxOpen > 0.98, 'doors never fully opened during dwell');
assert(maxGait > 0.5, 'limb gait never moved');
assert(maxRiderDistance < 120, 'rider allocated beyond visibility radius');
assert(minGrounded > -0.05 && maxGrounded < 1.1, `rider grounding outside expected range: ${minGrounded}..${maxGrounded}`);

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
console.log({ checkedDwells, maxOpen: +maxOpen.toFixed(4), maxGait: +maxGait.toFixed(3), riderSurfaceRange: [+minGrounded.toFixed(3), +maxGrounded.toFixed(3)], deterministic: true });
