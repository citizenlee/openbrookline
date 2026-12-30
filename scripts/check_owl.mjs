import fs from 'node:fs';
import assert from 'node:assert/strict';
import { approach, inbound, launchDistance, launchTime, launchPoint, cruiseSpeed, circlePoint, flarePoint, glidePoint, resolvePerch, signObstacles, Flight, order, fallback, roofIndex } from '../src/owlFlight.ts';
const read = (k) => JSON.parse(fs.readFileSync('public/data/' + k + '.json'));
const buildings = read('buildings').features,
  roof = roofIndex(buildings);
const { x0, y0, w, h, cell } = read('meta').terrain,
  buf = fs.readFileSync('public/data/terrain.bin'),
  t = new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2);
function ground(x, y) {
  const a = Math.max(0, Math.min(w - 1.001, (x - x0) / cell)),
    b = Math.max(0, Math.min(h - 1.001, (y - y0) / cell)),
    u = a % 1,
    v = b % 1,
    k = Math.floor(a) + Math.floor(b) * w;
  return ((t[k] * (1 - u) + t[k + 1] * u) * (1 - v) + (t[k + w] * (1 - u) + t[k + w + 1] * u) * v) / 10;
}
let count = 0,
  seed = 357;
function test(a, b) {
  count++;
  const f = new Flight(a, b, b.id ? parseInt(b.id.slice(-4), 16) : count, ground, roof),
    p = { x: 0, y: 0, z: 0 };
  const step = Math.max(12, Math.min(45, f.length / 40)) / 60;
  f.sample(0, p);
  for (let s = 0; s < f.length + step; s += step) {
    const { x, y, z } = p;
    f.sample(s, p);
    assert(Math.hypot(p.x - x, p.y - y, p.z - z) <= step * 1.05, 'speed');
    assert(p.z >= ground(p.x, p.y) + 30, 'terrain');
    assert(p.z >= roof(p.x, p.y) + 14, 'roof');
  }
}
const items = read('news').items;
for (const loop of [items, order(items), fallback]) loop.forEach((p, i) => test(p, loop[(i + 1) % loop.length]));
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const [x, y] = buildings[seed % buildings.length].c;
  return { x, y };
}
for (let i = 0; i < 200; i++) test(random(), random());
console.log(count, 'flight legs passed clearance and speed checks');

// Illustrative 7 m frontage with a centred blade. Only the outer offsets clear it.
const wall = { ax: 0, ay: 0, dx: 1, dy: 0, len: 7, g: 0, front: { treatment: 'theatre', inset: 0 } };
const habitat = {
  fp: {
    buildings: [{ id: 'test', c: [3.5, 5], h: 8, rings: [[]] }],
    rings: [[[0, 0], [7, 0], [7, 10], [0, 10]]],
    nearby: () => [0],
    at: (x, y) => x > 0 && x < 7 && y > 0 && y < 10 ? 0 : -1,
    inside: () => false,
  },
  layer: { roofs: [{ roofZ: 7.45, parapetTop: 8 }], roofObstacles: new Map() },
  signs: signObstacles({ streetWalls: () => [wall] }),
  excluded: new Set(),
  ground: () => 0,
  crown: () => -Infinity,
  street: () => [0, -1, 5],
};
const edge = resolvePerch({ x: 3.5, y: 5 }, habitat);
assert.equal(edge.y, 0.15);
assert(Math.abs(Math.abs(edge.x - 3.5) - 2.45) < 1e-6);
const snag = resolvePerch({ x: 0, y: 0 }, {
  ...habitat,
  excluded: new Set(['test']),
  street: () => null,
  crown: (x, y, r = 0) => Math.hypot(x, y) < 1 + r ? 10 : -Infinity,
});
assert.equal(snag.type, 'snag');
assert(Math.hypot(snag.x, snag.y) >= 4.5);
for (const radius of [22, 34]) for (const steep of [true, false]) {
  const ring = { radius, steep, angle: 0, z: 30 };
  const point = (t) => {
    const out = {};
    glidePoint({ x: 0, y: 0, z: 10 }, ring, t, out);
    return out;
  };
  const dt = 1e-5, a = point(0), b = point(dt), c = point(1 - dt), d = point(1);
  assert(Math.abs((b.x - a.x) / (4 * dt) - 12) < 0.001);
  assert(Math.abs(b.y - a.y) < 1e-7 && Math.abs(b.z - a.z) < 1e-7);
  assert.equal(d.y, steep ? 0 : 4);
  assert(Math.abs((d.y - c.y) / (4 * dt) + (steep ? 0 : 8 / 1.1)) < 0.001);
  assert(Math.abs((d.z - c.z) / (4 * dt) + 6 / 1.1) < 0.001);
}
console.log('Blade, snag and glide checks passed');

// One-sided 3D velocities in seconds, including the wrap back to the lead story.
function continuity(a, b, sign) {
  const ring = approach(b, sign, roof, () => -Infinity, ground, a);
  const f = inbound(a, b, ring, parseInt(b.id.slice(-4), 16), ground, roof);
  const launch = launchDistance(f.length), seconds = launchTime(f.length);
  const orbit = ring.radius * ring.arc / 12;
  const dt = 1e-4;
  const takeoff = (t, p) => launchPoint(f, a, 1 + t / seconds, p);
  const cruise = s => (t, p) => f.sample(s + t * cruiseSpeed(f.length, s), p);
  const circle = u => (t, p) => circlePoint(b, ring, f, u + t / orbit, p);
  const glide = u => (t, p) => glidePoint(b, ring, u + t / 4, p);
  const flare = (t, p) => flarePoint(b, ring, t / 1.1, p);
  function join(name, left, right) {
    const sample = (fn, t) => {
      const p = {};
      fn(t, p);
      return [p.x, p.y, p.z];
    };
    const diff = (v, w) => v.map((x, i) => x - w[i]);
    const l = sample(left, 0), r = sample(right, 0);
    const v = diff(l, sample(left, -dt)), w = diff(sample(right, dt), r);
    const speed = Math.hypot(...v) / dt, next = Math.hypot(...w) / dt;
    const cosine = v.reduce((sum, x, i) => sum + x * w[i], 0) / (speed * next * dt * dt);
    const leg = a.id + ' -> ' + b.id + ' ' + name;
    assert(Math.hypot(...diff(l, r)) < 1e-6, leg + ' position');
    assert(Math.abs(speed - next) < 0.05, leg + ' speed ' + speed + ' -> ' + next);
    assert(cosine > Math.cos(0.1 * Math.PI / 180), leg + ' direction ' + cosine);
  }
  join('takeoff/cruise', takeoff, cruise(launch));
  join('cruise/circle', cruise(f.length), circle(0));
  join('circle/glide', circle(1), glide(0));
  join('glide/flare', glide(1), flare);
}
const stops = order(items).map(p => ({ ...p, z: Math.max(ground(p.x, p.y) + 6, roof(p.x, p.y, 0)), heading: 0 }));
stops.forEach((a, i) => {
  for (const sign of [false, true]) continuity(a, stops[(i + 1) % stops.length], sign);
});
console.log('Direction and speed continuous at all four transitions on', stops.length, 'story legs, both ring radii');
