import { laneCenters, PARKING_WIDTH } from './vehicleLanes';
import { MovementKeys, trackPointer } from './input';
// Bike, drive and jet pack modes: simple, forgiving physics with weather-dependent
// grip, street-network awareness (one-way streets, bike lanes, curbs) and a chase camera.
import * as THREE from 'three';
import type { Road } from './data';
import type { Footprints } from './footprints';
import type { RoadNet, Seg, Near } from './roadnet';
import { laneFor, inLane } from './bikelane';
import { riders } from './rider/cyclist';
import { BIKE as frame } from './rider/bicycle';
import { readable } from './rider/readable';
import { ENV } from './env';
import { carContact, contactMaterial, contactPlane, contactTexture } from './contact';

export type RideKind = 'bike' | 'drive' | 'jet';
type Ground = (x: number, y: number) => number;

export interface RideHud {
  kind: RideKind; speedKmh: number; street?: string; maxspeed?: string; bikeLane?: string; grip: number; gripLabel: string;
  sliding: boolean; warning?: string; altitude?: number; landed?: boolean; firstPerson: boolean;
  /** bike: signed lateral offset from the centreline (+ left of the way's stored direction) and the lane interval used */
  lateral?: number; lane?: { centre: number; half: number; side: number } | null; inLane?: boolean;
  falling?: boolean; wrongWayMetres?: number;
}

/** Metres of travel against a one-way street a car may make (reversing out of a spot, a short K-turn) before it is stopped. */
export const WRONG_WAY_ALLOWANCE = 12;

const G = 9.81;
/** streets are draped this far above the terrain (linear.ts), so wheels sit on the road surface */
const ROAD_LIFT = 0.3;
const BIKE = { accel: 2.4, vmax: 7.5, vsprint: 11, brake: 5.2, wheelbase: 1.1, maxSteer: 0.55, maxSlip: (18 * Math.PI) / 180 };
const CAR = { accel: 3.6, vmax: 19, vrev: 5, brake: 7.8, wheelbase: 2.7, maxSteer: 0.6, maxSlip: (28 * Math.PI) / 180 };

/** Pure longitudinal step used by the car and bike (exported for tests): braking is limited by grip. */
export function brakingDecel(kind: 'bike' | 'drive', grip: number) {
  const P = kind === 'bike' ? BIKE : CAR;
  return Math.max(1.2, Math.min(P.brake, P.brake * grip, grip * G * 0.95));
}

export class RideControls {
  enabled = false;
  kind: RideKind = 'bike';
  x = 0; y = 0; z = 0;
  heading = 0; // radians clockwise from north
  vx = 0; vy = 0; vz = 0;
  steer = 0;
  firstPerson = false;
  camYaw = 0; camPitch = 0.18;
  landed = false;
  prevKind: RideKind | null = null;
  dropping = false;
  hud: RideHud | null = null;
  /** optional obstacle test from the traffic simulation */
  obstacleAt: ((x: number, y: number, r: number) => boolean) | null = null;
  getGrip: () => number = () => 1;
  /** corner starts: is this point open carriageway (no walk, island or street furniture on it)? */
  openRoad: (x: number, y: number) => boolean = () => true;
  private bikeContact?: THREE.Mesh;
  onKindChange: ((k: RideKind) => void) | null = null;
  private keys = new MovementKeys();
  private dragging = false;
  resetDrag: () => void;
  private lastDrag = 0;
  private camPos = new THREE.Vector3();
  private camInit = false;
  private wheelSpin = 0;
  private hop = 0; private hopV = 0;
  private near: Near | null = null;
  readonly models: Record<RideKind, THREE.Group>;
  private pair?: Awaited<ReturnType<typeof riders>>;
  private rolled = 0;
  private foot = 1;
  private stride = 0;
  private turn = 0;
  private previousHeading = 0;
  private pull = new THREE.Vector3();
  private flat = new THREE.Quaternion();
  private brakeLights: THREE.MeshStandardMaterial | null = null;
  private wheels: THREE.Object3D[] = [];
  private carY: number | null = null; private carPitch = 0; private carRoll = 0;
  /** last pose that was on the street network (restored if the car or bike loses the road) */
  private legal: { x: number; y: number; heading: number } | null = null;
  private wrongWay = 0; // metres driven against a one-way street
  private falling = false; // jet pack: walked off a roof edge or lost support
  /** last message for the UI when a mode could not start (no street nearby) */
  lastError = '';

  constructor(private camera: THREE.PerspectiveCamera, dom: HTMLElement, private ground: Ground, private fp: Footprints, private net: RoadNet, private roads: Road[], scene: THREE.Scene, private surface: (x: number, y: number, minLift?: number) => number) {
    this.models = { bike: new THREE.Group(), drive: this.carModel(), jet: new THREE.Group() };
    for (const m of Object.values(this.models)) { m.visible = false; scene.add(m); }
    riders().then(pair => {
      this.pair = pair;
      // Both rigs face -Z. Brookline's vehicle roots face +Z.
      pair.cyclist.group.rotation.y = Math.PI;
      pair.pilot.group.rotation.set(0, Math.PI, 0, 'YXZ');
      this.models.bike.add(pair.cyclist.group);
      this.bikeContact = new THREE.Mesh(contactPlane(0.95, 2.3, 0.014), contactMaterial(contactTexture(0.42, 0.04, 1), 0.72));
      this.models.bike.add(this.bikeContact);
      this.models.jet.add(pair.pilot.group, pair.pilot.pack.dust);
    }).catch(error => console.error('Could not load riders', error));
    window.addEventListener('keydown', (e) => {
      if (!this.enabled || (e.target as HTMLElement).tagName === 'INPUT') return;
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      if (e.code === 'KeyV') this.firstPerson = !this.firstPerson;
      if (e.code === 'KeyJ') this.toggleJet();
      if (e.code === 'KeyR') this.snapToStreet();
      if (e.code === 'Space') this.bunnyHop();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    this.resetDrag = trackPointer(dom, () => this.enabled, (_, dx, dy) => {
      this.dragging = true;
      this.lastDrag = performance.now();
      if (this.kind === 'jet') this.heading += dx * 0.005;
      else this.camYaw += dx * 0.005;
      this.camPitch = Math.max(-0.5, Math.min(1.2, this.camPitch + dy * 0.004));
    }, () => { this.dragging = false; });
  }

  // ------------------------------------------------------------------ models (simple, illustrative)
  private carModel() {
    const g = new THREE.Group();
    const paint = new THREE.MeshPhysicalMaterial({ color: '#2f5d8a', roughness: 0.3, metalness: 0.5, clearcoat: 0.65, clearcoatRoughness: 0.1, envMapIntensity: 1.05 });
    const glass = new THREE.MeshStandardMaterial({ color: '#3a4a55', roughness: 0.08, metalness: 0.6 });
    const tyre = new THREE.MeshStandardMaterial({ color: '#151515', roughness: 0.9 });
    const head = new THREE.MeshStandardMaterial({ color: '#fffbe8', emissive: '#fff3c4', emissiveIntensity: 1.5 });
    this.brakeLights = new THREE.MeshStandardMaterial({ color: '#7a0d0d', emissive: '#ff2a1a', emissiveIntensity: 0.6 });
    const shape = carShapes();
    const body = new THREE.Mesh(shape.body, paint); g.add(body);
    const cabin = new THREE.Mesh(shape.glass, glass); cabin.name = 'windscreen'; g.add(cabin);
    const trimM = new THREE.MeshStandardMaterial({ color: '#202224', roughness: 0.7 });
    g.add(new THREE.Mesh(shape.trim, trimM));
    const wg = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 18); wg.rotateZ(Math.PI / 2);
    const hub = new THREE.MeshStandardMaterial({ color: '#9a9ea2', roughness: 0.35, metalness: 0.8 });
    const hg = new THREE.CylinderGeometry(0.2, 0.2, 0.25, 12); hg.rotateZ(Math.PI / 2);
    for (const [x, z] of [[-0.82, 1.38], [0.82, 1.38], [-0.82, -1.38], [0.82, -1.38]]) {
      const w = new THREE.Group(); w.position.set(x, 0.33, z);
      w.add(new THREE.Mesh(wg, tyre), new THREE.Mesh(hg, hub));
      g.add(w); this.wheels.push(w);
    }
    const front = carLamps(1), back = carLamps(-1);
    g.add(new THREE.Mesh(front.lens, head), new THREE.Mesh(back.lens, this.brakeLights));
    g.add(new THREE.Mesh(mergeGeos([front.housing, back.housing]), new THREE.MeshPhysicalMaterial({ color: '#0d0e10', roughness: 0.25, clearcoat: 0.8 })));
    const box = (w: number, h: number, d: number, y: number, z: number, m: THREE.Material) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(0, y, z); g.add(b); };
    const chrome = new THREE.MeshStandardMaterial({ color: '#c3c8ca', roughness: 0.22, metalness: 0.85 });
    for (const end of [-1, 1]) {
      box(1.36, 0.2, 0.05, 0.4, 2.262 * end, trimM); // bumper insert
      box(0.47, 0.15, 0.04, 0.545, 2.292 * end, new THREE.MeshStandardMaterial({ color: '#dcdbd2', roughness: 0.5 }));
      box(1.02, 0.018, 0.04, end === 1 ? 0.735 : 0.7, 2.276 * end, chrome);
    }
    g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = o.receiveShadow = true; });
    g.add(new THREE.Mesh(contactPlane(2.7, 5.5, 0.022), carContact()));
    return g;
  }
  // ------------------------------------------------------------------ lifecycle
  private filterFor(kind: RideKind) {
    return kind === 'drive' ? (s: Seg) => s.drive : (s: Seg) => s.bike;
  }

  bunnyHop() {
    if (this.enabled && this.kind === 'bike' && this.hop === 0) this.hopV = 3.2;
  }

  /** Begin riding at (x, y) facing headingDeg. Bike and car snap to the nearest suitable street;
   * returns false (and does not start) if there is no street within reach. */
  start(kind: RideKind, x: number, y: number, headingDeg: number, corner = false, retain = false) {
    const prev = { kind: this.kind, x: this.x, y: this.y, heading: this.heading };
    this.kind = kind;
    this.heading = (headingDeg * Math.PI) / 180;
    this.steer = this.hop = this.hopV = 0;
    this.vx = this.vy = this.vz = 0;
    this.previousHeading = this.heading;
    this.foot = 1;
    this.turn = 0;
    this.camYaw = 0;
    if (kind !== prev.kind || !this.enabled) this.firstPerson = kind === 'drive';
    this.camPitch = kind === 'jet' ? .3 : .16;
    this.carY = null; this.carPitch = this.carRoll = 0;
    this.x = x; this.y = y;
    this.dropping = false;
    this.falling = false;
    this.wrongWay = 0;
    this.lastError = '';
    if (kind === 'jet') {
      this.z = Math.max(this.ground(x, y) + (corner ? 2 : 40), this.fp.topAt(x, y) + 10);
      this.landed = false;
    } else {
      const near = retain && this.nearestFor(kind, x, y, 22);
      const margin = kind === 'bike' ? 2.4 : -.85;
      if (near && near.dist <= near.seg.halfW + margin && !this.fp.inside(x,y) &&
          !this.obstacleAt?.(x,y,kind === 'bike' ? .9 : 2.4)) {
        this.legal = {x,y,heading:this.heading};
      } else if (!this.snapToStreet()) {
        Object.assign(this, prev);
        this.lastError = `No ${kind === 'drive' ? 'street' : 'street or path'} within 250 m of this spot.`;
        return false;
      }
      if (corner) this.heading = this.previousHeading = headingDeg * Math.PI / 180;
      this.z = this.ground(this.x, this.y);
    }
    this.enabled = true;
    for (const [k, m] of Object.entries(this.models)) m.visible = k === kind;
    this.camInit = false;
    this.onKindChange?.(kind);
    return true;
  }
  /**
   * Start on the approach to the modelled corner: scan the northbound lanes of the named street near
   * (x, y) for the closest spot where the whole vehicle, and the metres just ahead of it, are open road.
   */
  startOnStreet(kind: 'bike' | 'drive', name: string, x: number, y: number, headingDeg: number) {
    const want = (headingDeg * Math.PI) / 180, wx = Math.sin(want), wy = Math.cos(want);
    let best: { x: number; y: number; h: number; score: number } | null = null;
    for (const s of this.net.segs) {
      const r = this.roads[s.ri];
      if (!s.drive || r.name !== name || Math.hypot(s.ax - x, s.ay - y) > 90 + s.len) continue;
      const travel: 1 | -1 = s.hx * wx + s.hy * wy >= 0 ? 1 : -1;
      if ((r.oneway && travel < 0) || Math.abs(s.hx * wx + s.hy * wy) < 0.8) continue;
      const hx = s.hx * travel, hy = s.hy * travel;
      const lane = kind === 'bike' ? laneFor(r, travel) : null;
      const curb = s.halfW - ((travel > 0 ? r.parkRight : r.parkLeft) ? PARKING_WIDTH + 1.1 : 1.1);
      const offs = kind === 'bike' ? [lane ? -lane.centre * travel : curb, curb, curb - 1, curb - 2]
        : laneCenters(r, travel).map(c => -c);
      const L = kind === 'bike' ? 0.95 : 2.35, W = kind === 'bike' ? 0.4 : 1;
      for (let d = 0.5; d < s.len; d += 1) for (const [k, off] of offs.entries()) {
        const px = s.ax + s.hx * d + hy * off, py = s.ay + s.hy * d - hx * off; // right of travel = (hy, -hx)
        const score = Math.hypot(px - x, py - y) + k * 2;
        if (score > 45 || (best && score >= best.score)) continue;
        let ok = !this.obstacleAt?.(px, py, kind === 'bike' ? 0.9 : 2.4);
        for (let a = -L; ok && a <= L + 5; a += 0.6) for (const b of [-W, 0, W]) {
          const qx = px + hx * a + hy * b, qy = py + hy * a - hx * b;
          if (this.fp.inside(qx, qy) || !this.openRoad(qx, qy)) { ok = false; break; }
        }
        if (ok) best = { x: px, y: py, h: Math.atan2(hx, hy), score };
      }
    }
    if (!best) return false;
    return this.start(kind, best.x, best.y, (best.h * 180) / Math.PI, true, true);
  }
  /** Is there a street (car) or street / path (bike) within 250 m of (x, y)? */
  canStart(kind: RideKind, x: number, y: number) {
    if (kind === 'jet') return true;
    return !!this.net.nearest(x, y, 250, this.filterFor(kind));
  }
  stop() {
    this.enabled = false;
    for (const m of Object.values(this.models)) m.visible = false;
    this.keys.clear();
  }

  /** Prefer a separated cycleway when the bike is inside its corridor (continuous legal route). */
  private nearestFor(kind: RideKind, x: number, y: number, r: number) {
    const f = this.filterFor(kind);
    if (kind !== 'bike') return this.net.nearest(x, y, r, f);
    const cyc = this.net.nearest(x, y, Math.min(r, 6), (s) => s.bike && this.roads[s.ri].kind === 'cycleway');
    if (cyc && cyc.dist <= cyc.seg.halfW + 0.6) return cyc;
    return this.net.nearest(x, y, r, f);
  }

  /** Put the rider on the nearest street: right-hand side; with traffic on one-way streets; bikes in the bike lane. */
  snapToStreet(radius = 250) {
    if (this.kind === 'jet') return false;
    // prefer real streets over alleys and parking aisles when placing the rider
    const ex = this.x, ey = this.y;
    // a mapped path can run through a building passage: never place the rider inside the walls
    const clear = (s: Seg) => {
      const d = Math.max(0, Math.min(s.len, (ex - s.ax) * s.hx + (ey - s.ay) * s.hy));
      return !this.fp.inside(s.ax + s.hx * d, s.ay + s.hy * d);
    };
    const main = (s: Seg) => this.filterFor(this.kind)(s) && clear(s) && this.roads[s.ri].hw !== 'service' && !['sidewalk', 'crossing'].includes(this.roads[s.ri].kind);
    const preferred = this.kind === 'drive' && this.net.nearest(this.x, this.y, Math.min(radius, 140), s => {
      const road = this.roads[s.ri];
      return s.drive && !!road.name?.trim() && ['primary', 'secondary', 'tertiary', 'residential', 'unclassified'].includes(road.hw);
    });
    const n = preferred || this.net.nearest(this.x, this.y, Math.min(radius, 120), main) || this.net.nearest(this.x, this.y, radius, this.filterFor(this.kind));
    if (!n) return false;
    const s = n.seg, r = this.roads[s.ri];
    let fwd = Math.sin(this.heading) * s.hx + Math.cos(this.heading) * s.hy >= 0;
    if (r.oneway && (this.kind === 'drive' || !r.bikeContra)) fwd = true;
    const dx = fwd ? s.hx : -s.hx, dy = fwd ? s.hy : -s.hy;
    // signed offset, + = left of the stored direction (same convention as Near.side and bikelane.ts)
    let off: number;
    if (this.kind === 'drive') {
      const travel = fwd ? 1 : -1, centre = laneCenters(r, travel)[0];
      if (centre == null) return false;
      off = travel * centre;
    } else {
      const lane = r.kind === 'road' ? laneFor(r, fwd ? 1 : -1) : null;
      off = lane ? lane.centre : r.kind === 'road' ? -(fwd ? 1 : -1) * Math.max(0, s.halfW - ((fwd ? r.parkRight : r.parkLeft) ? PARKING_WIDTH + 1.1 : 1.0)) : 0;
    }
    const lx = -s.hy, ly = s.hx; // left normal of the stored direction
    let px = n.px + lx * off, py = n.py + ly * off;
    if (this.fp.inside(px, py) || this.obstacleAt?.(px, py, this.kind === 'bike' ? .9 : 2.4)) {
      if (this.kind === 'drive') return false;
      px = n.px; py = n.py;
    }
    this.x = px; this.y = py;
    this.heading = Math.atan2(dx, dy);
    this.vx = this.vy = 0;
    this.wrongWay = 0;
    this.legal = { x: px, y: py, heading: this.heading };
    return true;
  }

  private toggleJet() {
    if (this.kind === 'jet') {
      // J again: come straight down onto whatever is below. Already standing on the street with a vehicle
      // to go back to: resume it now (only J resumes the previous vehicle; Q just sinks and lands).
      this.lastError = '';
      if (this.landed && this.prevKind) { this.dropping = true; this.landed = false; this.vz = -0.1; return; }
      this.dropping = true;
      this.falling = false;
      return;
    }
    this.prevKind = this.kind;
    const sp = Math.hypot(this.vx, this.vy);
    this.kind = 'jet';
    this.vz = 6;
    this.vx = Math.sin(this.heading) * sp; this.vy = Math.cos(this.heading) * sp;
    this.landed = false;
    this.falling = false;
    this.lastError = '';
    for (const [k, m] of Object.entries(this.models)) m.visible = k === 'jet';
    this.onKindChange?.('jet');
  }

  speed() { return Math.hypot(this.vx, this.vy); }

  // ------------------------------------------------------------------ simulation
  update(dtFrame: number) {
    if (!this.enabled) return;
    // fixed sub-steps for stable physics
    const steps = Math.max(1, Math.ceil(dtFrame / (1 / 120)));
    const dt = dtFrame / steps;
    for (let i = 0; i < steps; i++) {
      if (this.kind === 'jet') this.stepJet(dt);
      else this.stepGround(dt);
    }
    this.updateModel(dtFrame);
    this.updateCamera(dtFrame);
  }

  private stepGround(dt: number) {
    const k = this.keys;
    const car = this.kind === 'drive';
    const P = car ? CAR : BIKE;
    const grip = this.getGrip();
    const fwdKey = !k.has('Brake') && (k.has('KeyW') || k.has('ArrowUp'));
    const backKey = k.has('Brake') || k.has('KeyS') || k.has('ArrowDown');
    const left = k.has('KeyA') || k.has('ArrowLeft');
    const right = k.has('KeyD') || k.has('ArrowRight');
    const sprint = k.has('ShiftLeft') || k.has('ShiftRight');
    const fx = Math.sin(this.heading), fy = Math.cos(this.heading);
    const rx = Math.cos(this.heading), ry = -Math.sin(this.heading);
    let vf = this.vx * fx + this.vy * fy;
    let vl = this.vx * rx + this.vy * ry;
    const sp = Math.abs(vf);

    // street context
    this.near = this.nearestFor(this.kind, this.x, this.y, 40);
    const n = this.near;
    const road = n ? this.roads[n.seg.ri] : null;
    const along = n ? fx * n.seg.hx + fy * n.seg.hy : 0;
    const oneWayHere = !!(n && road && road.oneway && (car || !road.bikeContra) && n.dist < n.seg.halfW + 1);
    const wrongWay = oneWayHere && along < -0.3 && vf > 0.5;
    // car: signed travel along a one-way street; travel against it is allowed only for a short distance
    const blockWrongWay = car && oneWayHere && this.wrongWay >= WRONG_WAY_ALLOWANCE;

    // longitudinal
    const vmax = car ? (wrongWay ? 2.5 : CAR.vmax) : wrongWay ? 2.5 : sprint ? BIKE.vsprint : BIKE.vmax;
    const brake = brakingDecel(car ? 'drive' : 'bike', grip);
    let accel = 0;
    if (fwdKey) {
      if (vf < -0.2) accel = brake; // braking out of reverse
      else accel = vf < vmax ? P.accel * Math.min(1, grip * 1.3) * (1 - Math.max(0, vf) / (vmax * 1.15)) + 0.4 : -1.5;
    } else if (backKey) {
      if (vf > 0.3) accel = -brake;
      else if (car) accel = vf > -CAR.vrev ? -2.2 : 0;
      else accel = -Math.sign(vf) * Math.min(Math.abs(vf) / dt, 2);
    } else {
      const drag = (car ? 0.25 : 0.12) + 0.012 * vf * vf;
      accel = -Math.sign(vf) * Math.min(Math.abs(vf) / dt, drag);
    }
    if (wrongWay && vf > vmax) accel = -brake;
    if (blockWrongWay) {
      // past the allowance: the car will not move further against traffic; steering with throttle turns it round
      const vAlong = vf * along;
      if (vAlong < 0) accel = -Math.sign(vf) * brake * 1.5;
    }
    // car slows itself for sharp turns
    if (car && (left || right) && vf > 9) accel = Math.min(accel, -1.2);
    vf += accel * dt;

    // steering → yaw rate (bicycle model); grip limits lateral acceleration
    const steerIn = (left ? -1 : 0) + (right ? 1 : 0);
    const maxSteer = P.maxSteer / (1 + sp * (car ? 0.09 : 0.14));
    this.steer += (steerIn * maxSteer - this.steer) * Math.min(1, dt * (car ? 6 : 8));
    let yawRate = (vf * Math.tan(this.steer)) / P.wheelbase;
    if (!car && steerIn && Math.abs(vf) < 2) {
      const blend = Math.abs(vf) / 2;
      yawRate = yawRate * blend + steerIn * 1.45 * (1 - blend);
    }
    // a stopped wrong-way car can still turn round (a K-turn) with steering plus throttle
    if (blockWrongWay && steerIn && (fwdKey || backKey) && Math.abs(vf) < 1) yawRate = steerIn * 0.9 * (backKey ? -1 : 1);

    // lane assist: with no steering input, gently follow the street and keep right
    if (!steerIn && n && sp > 1.2 && n.dist < n.seg.halfW + 2) {
      const sx = n.seg.hx, sy = n.seg.hy;
      const sameDir = along >= 0;
      const tx = sameDir ? sx : -sx, ty = sameDir ? sy : -sy;
      const cross = fx * ty - fy * tx; // >0: street direction is to our left (counter-clockwise)
      const ang = Math.atan2(cross, fx * tx + fy * ty);
      if (Math.abs(ang) < 0.9) {
        const assist = car ? 1.6 : 1.1;
        yawRate += -ang * assist;
        // keep to the right side (bikes: inside the drawn bike lane): target signed offset, + = left of the stored direction
        const travel: 1 | -1 = sameDir ? 1 : -1;
        let targetSigned: number;
        if (car) {
          const centres = road ? laneCenters(road,travel) : [];
          targetSigned = centres.map(c=>c*travel).sort((a,b)=>Math.abs(a-n.side)-Math.abs(b-n.side))[0] ?? n.side;
        } else if (road?.kind === 'road') {
          const lane = laneFor(road, travel);
          targetSigned = lane ? lane.centre : -travel * Math.max(0, n.seg.halfW - ((sameDir ? road.parkRight : road.parkLeft) ? PARKING_WIDTH + 1.1 : 1.3));
        } else targetSigned = 0;
        // positive err: move to our right
        const err = (n.side - targetSigned) * travel;
        yawRate += THREE.MathUtils.clamp(err, -2, 2) * 0.05 * Math.min(1, sp / 4);
      }
    }
    this.heading += yawRate * dt;

    // lateral: tyres cancel sideways velocity up to the grip limit; beyond it we slide
    const latMax = grip * G * (car ? 0.85 : 0.75);
    const fx2 = Math.sin(this.heading), fy2 = Math.cos(this.heading);
    const rx2 = Math.cos(this.heading), ry2 = -Math.sin(this.heading);
    // re-project the old velocity into the new heading frame
    const ovx = vf * fx + vl * rx, ovy = vf * fy + vl * ry;
    vf = ovx * fx2 + ovy * fy2;
    vl = ovx * rx2 + ovy * ry2;
    const cancel = Math.min(Math.abs(vl), latMax * dt * 2.2);
    vl -= Math.sign(vl) * cancel;
    const maxSlip = P.maxSlip;
    if (Math.abs(vl) > Math.tan(maxSlip) * Math.abs(vf) + 0.3) vl = Math.sign(vl) * (Math.tan(maxSlip) * Math.abs(vf) + 0.3);
    // recover: heading drifts toward the direction of travel when sliding
    if (Math.abs(vl) > 0.2 && Math.abs(vf) > 1) this.heading += Math.atan2(vl, Math.abs(vf)) * dt * 1.4 * Math.sign(vf);
    this.vx = vf * fx2 + vl * rx2;
    this.vy = vf * fy2 + vl * ry2;

    // move with collisions: buildings block, curbs keep us in the street corridor
    let nx = this.x + this.vx * dt, ny = this.y + this.vy * dt;
    // a car may roll up against a stopped rider: never let that pin the rider in place
    const reach = car ? 2.4 : 0.9, trapped = !!this.obstacleAt?.(this.x, this.y, reach);
    const walled = this.fp.inside(this.x, this.y); // already inside a footprint: let the rider out
    const blocked = (x: number, y: number) => (!walled && this.fp.inside(x, y)) || (!trapped && !!this.obstacleAt?.(x, y, reach));
    if (blocked(nx, ny)) {
      const [sx, sy, hit] = this.fp.slide(this.x, this.y, this.vx * dt, this.vy * dt, blocked);
      nx = sx; ny = sy;
      if (hit) { this.vx *= 0.5; this.vy *= 0.5; }
    }
    const nn = this.nearestFor(this.kind, nx, ny, 40);
    if (!nn) {
      // no street or path within reach: never allow free driving or riding; go back to the last legal pose
      if (this.legal) { nx = this.legal.x; ny = this.legal.y; this.heading = this.legal.heading; }
      else { nx = this.x; ny = this.y; }
      this.vx = this.vy = 0; vf = 0; vl = 0;
    } else {
      const lim = car ? Math.max(0.6, nn.seg.halfW - 0.85) : nn.seg.halfW + 2.4;
      // Only bridge a gap if a parallel street lies beyond us, across the median.
      const median = !car && nn.dist > lim && this.net.nearest(nx, ny, 22, s => {
        if (!s.drive || !s.bike || s.ri === nn.seg.ri || Math.abs(s.hx * nn.seg.hx + s.hy * nn.seg.hy) < .75) return false;
        const d = Math.max(0, Math.min(s.len, (nx - s.ax) * s.hx + (ny - s.ay) * s.hy));
        return (s.ax + d * s.hx - nx) * (nx - nn.px) + (s.ay + d * s.hy - ny) * (ny - nn.py) > 0;
      });
      if (nn.dist > lim && !median) {
        // curb: push back to the corridor edge and bleed off speed into it
        const ox = (nx - nn.px) / nn.dist, oy = (ny - nn.py) / nn.dist;
        nx = nn.px + ox * lim; ny = nn.py + oy * lim;
        const into = this.vx * ox + this.vy * oy;
        if (!car && into > 0) {
          const headOn = into > .7 * Math.hypot(this.vx, this.vy);
          this.vx -= ox * into;
          this.vy -= oy * into;
          if (!steerIn && (headOn || fwdKey)) {
            const tangent = Math.atan2(oy, -ox);
            const delta = tangent - this.heading;
            // Nearest of the two tangent headings, with a stable head-on tie.
            const turn = Math.atan2(Math.sin(2 * delta), Math.cos(2 * delta)) / 2;
            this.heading += turn * Math.min(1, 4 * dt);
          }
        } else if (car && into > 0) { this.vx -= ox * into * 1.2; this.vy -= oy * into * 1.2; this.vx *= 0.97; this.vy *= 0.97; }
      }
    }
    if (!car && blocked(nx, ny)) { nx = this.x; ny = this.y; }
    // one-way bookkeeping (car): metres travelled against the street's direction
    if (nn && car) {
      const r2 = this.roads[nn.seg.ri];
      const onOneWay = r2.oneway && nn.dist < nn.seg.halfW + 1;
      const moved = (nx - this.x) * nn.seg.hx + (ny - this.y) * nn.seg.hy;
      if (onOneWay && moved < 0) {
        if (this.wrongWay >= WRONG_WAY_ALLOWANCE) { // hard stop: remove the against-traffic component of the move
          nx -= nn.seg.hx * moved; ny -= nn.seg.hy * moved;
          const va = this.vx * nn.seg.hx + this.vy * nn.seg.hy;
          if (va < 0) { this.vx -= nn.seg.hx * va; this.vy -= nn.seg.hy * va; }
        } else this.wrongWay += -moved;
      } else if (!onOneWay || moved > 0) this.wrongWay = Math.max(0, this.wrongWay - Math.max(0, moved) * 2 - (onOneWay ? 0 : 0.5));
    }
    this.x = nx; this.y = ny;
    if (nn && nn.dist <= nn.seg.halfW + 1.5) this.legal = { x: nx, y: ny, heading: this.heading };
    this.z = this.ground(this.x, this.y);
    // bunny hop
    if (this.hopV !== 0 || this.hop > 0) { this.hopV -= G * dt; this.hop = Math.max(0, this.hop + this.hopV * dt); if (this.hop === 0) this.hopV = 0; }

    this.hud = {
      kind: this.kind, speedKmh: Math.abs(vf) * 3.6, grip, gripLabel: gripLabel(grip), sliding: Math.abs(vl) > 0.45 && Math.abs(vf) > 2,
      firstPerson: this.firstPerson,
      warning: blockWrongWay ? 'One-way street: wrong-way travel stopped. Steer and press W or S to turn round' : wrongWay || (car && this.wrongWay > 1) ? (car ? `One-way street: turn around (${Math.max(0, WRONG_WAY_ALLOWANCE - this.wrongWay).toFixed(0)} m left)` : 'One-way street: ride with traffic or walk the bike') : !nn ? 'No street here: back to the last point on the street' : undefined,
      wrongWayMetres: car ? +this.wrongWay.toFixed(1) : undefined,
      ...this.streetInfo(),
    };
  }

  private streetInfo() {
    const named = this.net.nearest(this.x, this.y, 25, (s) => !!this.roads[s.ri].name && (s.drive || s.bike));
    const n = this.near;
    const road = n ? this.roads[n.seg.ri] : null;
    let bikeLane: string | undefined;
    let lane: RideHud['lane'] = null;
    let isIn = false;
    if (this.kind === 'bike' && n && road) {
      if (road.kind === 'cycleway') bikeLane = 'Separated cycleway';
      else if (road.kind === 'path' || road.kind === 'pedestrian') bikeLane = 'Shared path';
      else if (road.kind === 'road') {
        const travel: 1 | -1 = Math.sin(this.heading) * n.seg.hx + Math.cos(this.heading) * n.seg.hy >= 0 ? 1 : -1;
        const l = laneFor(road, travel);
        lane = l ? { centre: l.centre, half: l.half, side: l.side } : null;
        if (l && l.kind !== 'shared') {
          isIn = inLane(l, n.side);
          const name = l.kind === 'track' ? 'protected bike lane' : l.kind === 'buffered' ? 'buffered bike lane' : 'bike lane';
          bikeLane = isIn ? `In ${name} (${(l.side < 0) === (travel > 0) ? 'right' : 'left'} side)` : `${name[0].toUpperCase()}${name.slice(1)} on the ${(l.side < 0) === (travel > 0) ? 'right' : 'left'}: move over`;
        } else if (l) bikeLane = 'Shared lane markings (sharrows)';
        else if (road.bikeKind && road.bikeKind !== 'shared') bikeLane = 'Bike lane is for the other direction';
        else bikeLane = 'No bike lane: riding in traffic';
      }
    }
    const maxspeed = this.kind === 'drive' && n && road ? road.maxspeed : undefined;
    return { street: named ? this.roads[named.seg.ri].name : road?.name, maxspeed, bikeLane, lateral: n ? +n.side.toFixed(2) : undefined, lane, inLane: isIn };
  }

  private stepJet(dt: number) {
    const k = this.keys;
    const fast = k.has('ShiftLeft') || k.has('ShiftRight');
    const vmax = fast ? 30 : 13;
    let ix = 0, iy = 0;
    const fx = Math.sin(this.heading), fy = Math.cos(this.heading);
    const rx = Math.cos(this.heading), ry = -Math.sin(this.heading);
    if (k.has('KeyW') || k.has('ArrowUp')) { ix += fx; iy += fy; }
    if (k.has('KeyS') || k.has('ArrowDown')) { ix -= fx; iy -= fy; }
    if (k.has('KeyD')) { ix += rx; iy += ry; }
    if (k.has('KeyA')) { ix -= rx; iy -= ry; }
    if (k.has('ArrowLeft')) this.heading -= 1.6 * dt;
    if (k.has('ArrowRight')) this.heading += 1.6 * dt;
    const il = Math.hypot(ix, iy);
    const climb = k.has('Space'), sink = k.has('KeyQ');
    if (this.landed) {
      this.vx *= 0.8; this.vy *= 0.8;
      if (climb) { this.landed = false; this.vz = 5; this.dropping = false; this.falling = false; this.lastError = ''; }
      else if (il > 0) { // walk slowly on the ground or roof
        this.vx = (ix / il) * 2.5; this.vy = (iy / il) * 2.5;
      }
    } else {
      // horizontal: accelerate toward input, drag otherwise
      const tx = il ? (ix / il) * vmax : 0, ty = il ? (iy / il) * vmax : 0;
      const a = il ? 2.2 : this.falling ? 0.3 : 1.4;
      this.vx += (tx - this.vx) * Math.min(1, a * dt);
      this.vy += (ty - this.vy) * Math.min(1, a * dt);
      // vertical: thrust to climb, Q to sink, hover assist otherwise; J drops straight down.
      // After walking off a roof edge (falling) there is no hover: gravity until contact or Space.
      if (climb || sink) this.falling = false;
      if (this.falling && !this.dropping) this.vz -= G * dt;
      else {
        let tvz = 0;
        if (this.dropping) { tvz = -22; this.vx *= 0.96; this.vy *= 0.96; }
        else if (climb) tvz = fast ? 14 : 9;
        else if (sink) tvz = fast ? -14 : -8;
        this.vz += (tvz - this.vz) * Math.min(1, (this.dropping ? 3 : 2.5) * dt);
      }
    }
    // horizontal move: buildings are solid below their roofs; slide along walls
    const solid = (x: number, y: number) => this.fp.solid(x, y, this.z);
    const [nx, ny, hit] = this.fp.slide(this.x, this.y, this.vx * dt, this.vy * dt, solid);
    if (hit) { this.vx *= 0.6; this.vy *= 0.6; }
    this.x = nx; this.y = ny;
    const floorAt = () => Math.max(this.ground(this.x, this.y), this.fp.topAt(this.x, this.y));
    // support check after moving: follow small steps down (slopes, kerbs, sloping roofs); a bigger drop
    // (a roof edge) means there is nothing underfoot, so start falling. Never stand on air.
    if (this.landed) {
      const floor = floorAt();
      if (floor < this.z - 0.6) { this.landed = false; this.falling = true; this.vz = 0; }
      else this.z = floor;
    }
    // vertical: land on ground or roof
    const floor = floorAt();
    this.z += this.vz * dt;
    const ceiling = this.ground(this.x, this.y) + 600;
    if (this.z > ceiling) { this.z = ceiling; this.vz = Math.min(0, this.vz); }
    if (this.z <= floor) {
      this.z = floor;
      if (!this.landed && this.vz <= 0.5) {
        this.landed = true;
        this.falling = false;
        this.vz = 0;
        const onRoof = this.fp.topAt(this.x, this.y) > this.ground(this.x, this.y) + 0.5;
        if (this.dropping && this.prevKind && !onRoof) {
          // J drop onto the street: resume the previous mode if a street is close enough
          const back = this.prevKind;
          const keep = { x: this.x, y: this.y, heading: this.heading };
          this.kind = back;
          if (this.snapToStreet(60)) {
            this.dropping = false;
            this.prevKind = null;
            for (const [kk, m] of Object.entries(this.models)) m.visible = kk === back;
            this.onKindChange?.(back);
          } else {
            // no street within 60 m: stay on foot with the jet pack rather than drive off-road
            this.kind = 'jet';
            Object.assign(this, keep);
            this.lastError = `No street within 60 m to resume ${back === 'drive' ? 'driving' : 'riding'}: fly closer to a street and press J again.`;
          }
        }
        this.dropping = false;
      }
    }
    if (this.kind !== 'jet') return; // resumed bike or car: stepGround writes the HUD next step
    const agl = this.z - this.ground(this.x, this.y);
    const named = this.net.nearest(this.x, this.y, 30, (s) => !!this.roads[s.ri].name);
    const onRoof = this.landed && this.fp.topAt(this.x, this.y) > this.ground(this.x, this.y) + 0.5;
    this.hud = {
      kind: 'jet', speedKmh: Math.hypot(this.vx, this.vy) * 3.6, grip: 1, gripLabel: '', sliding: false, firstPerson: this.firstPerson,
      altitude: agl, landed: this.landed, falling: this.falling,
      warning: this.kind !== 'jet' ? undefined : this.lastError && this.landed ? this.lastError : this.falling ? 'Falling: hold Space to fire the jet pack' : this.landed ? (onRoof ? 'Landed on a roof: Space to take off' : 'Landed: Space to take off') : undefined,
      street: named ? this.roads[named.seg.ri].name : undefined,
    };
  }

  // ------------------------------------------------------------------ visuals & camera

  private updateModel(dt: number) {
    const m = this.models[this.kind], sp = this.speed();
    const fx = Math.sin(this.heading), fy = Math.cos(this.heading);
    const forward = fx * this.vx + fy * this.vy;
    const brake = this.keys.has('Brake') || this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const { clamp, damp, smoothstep } = THREE.MathUtils;
    const yaw = this.heading - this.previousHeading;
    this.previousHeading = this.heading;
    // The driver's eye sees the real bonnet and mirrors through the windscreen.
    m.visible = !this.firstPerson || this.kind === 'drive';
    if (this.kind === 'drive') m.getObjectByName('windscreen')!.visible = !this.firstPerson;
    m.position.set(this.x, this.z + ROAD_LIFT, -this.y);
    m.rotation.set(0, Math.PI - this.heading, 0, 'YXZ');
    if (this.kind === 'drive') {
      // rest all four wheels on the drawn surface: average the tracks, then pitch and roll to match
      const at = (f: number, r: number) => this.surface(this.x + fx * f + fy * r, this.y + fy * f - fx * r, ROAD_LIFT);
      const a = at(1.38, -0.8), b = at(1.38, 0.8), c = at(-1.38, -0.8), d = at(-1.38, 0.8);
      m.position.y = damp(this.carY ?? (a + b + c + d) / 4, (a + b + c + d) / 4, 18, dt);
      this.carY = m.position.y;
      this.carPitch = damp(this.carPitch, Math.atan((a + b - c - d) / 5.52), 14, dt);
      this.carRoll = damp(this.carRoll, Math.atan((b + d - a - c) / 3.2), 14, dt);
      m.rotation.x = -this.carPitch;
      m.rotation.z = -this.carRoll;
      this.wheelSpin += forward * dt / 0.33;
      for (const w of this.wheels) w.rotation.x = this.wheelSpin;
      if (this.brakeLights) this.brakeLights.emissiveIntensity = brake ? 3 : 0.6;
      return;
    }
    if (!this.pair) return;
    const { cyclist, pilot } = this.pair;
    const time = ENV.uTime.value;
    if (this.kind === 'bike') {
      // Sample both contact points so the frame follows the grade.
      const height = (z: number) => this.surface(this.x - fx * z, this.y - fy * z, ROAD_LIFT);
      const rear = height(frame.rear), front = height(frame.front);
      const grade = (front - rear) / (frame.rear - frame.front);
      m.position.y = rear + grade * frame.rear + this.hop;
      if (this.bikeContact) {
        this.bikeContact.position.y = -this.hop;
        (this.bikeContact.material as THREE.MeshBasicMaterial).opacity = 0.72 / (1 + this.hop * 3);
      }
      m.rotation.x = -Math.atan(grade);
      this.rolled += forward * dt;
      this.foot = damp(this.foot, this.hop ? 0 : 1 - smoothstep(sp, 0.1, 1.2), 12, dt);
      const bend = clamp(this.steer * sp * 0.4, -1, 1);
      const roll = cyclist.group.rotation.z = damp(cyclist.group.rotation.z, -bend * 0.34, 7, dt);
      const push = !brake && (this.keys.has('KeyW') || this.keys.has('ArrowUp')) ? 1 - this.foot : 0;
      cyclist.pose({
        side: 1, v: sp, bars: this.steer, phase: this.rolled * frame.cog / (frame.wheel * frame.ring),
        stand: smoothstep(this.hop, 0, 0.35), tuck: smoothstep(sp, 6, 11) * 0.45,
        foot: this.foot, brake: Number(brake), push, lean: -roll, bend, lookYaw: bend * 0.35,
        lookPitch: 0, give: 0, slip: 0, lift: 0, shake: 0, time,
      }, roll, this.rolled);
    } else {
      const floor = Math.max(this.ground(this.x, this.y), this.fp.topAt(this.x, this.y));
      const high = Math.max(0, this.z - floor);
      const lateral = fy * this.vx - fx * this.vy;
      const flight = smoothstep(high, 0, 1.2);
      const tilt = clamp(forward * 0.022, -0.35, 0.48) * flight;
      this.turn = damp(this.turn, clamp(lateral / 13 + yaw / Math.max(dt, 0.001) * 0.4, -1, 1), 7, dt);
      const thrust = this.landed || this.dropping || this.falling ? 0 :
        clamp(0.63 + sp * 0.009 + this.vz * 0.02 + (this.keys.has('Space') ? 0.23 : this.keys.has('KeyQ') ? -0.2 : 0), 0.18, 1.25);
      const surface = Math.max(floor, this.surface(this.x, this.y));
      m.position.y = this.z + (surface - floor) * (1 - flight);
      pilot.group.rotation.x = -tilt;
      pilot.group.rotation.z = -this.turn * 0.28 * flight;
      pilot.pack.dust.position.y = surface - m.position.y;
      if (this.landed) this.stride += sp * dt * Math.PI / 0.64;
      pilot.aloft(dt, {
        v: Math.hypot(sp, this.vz), thrust, tilt, turn: this.turn, high, wet: ENV.uWet.value > 0,
        lookYaw: this.turn * 0.38, lookPitch: tilt * 0.7 + this.vz * 0.012, time,
        pull: this.pull.set(-lateral * 0.45, -G * thrust / 0.63, forward * 0.65),
        stand: 1 - smoothstep(high, 0, 0.55), ready: 1 - smoothstep(high, 0.4, 3),
        crouch: 0.05 * (1 - flight), run: this.stride, pace: this.landed ? Math.min(1, sp / 2.5) : 0, ground: this.flat,
      });
    }
    const rig = this.kind === 'bike' ? cyclist.group : pilot.group;
    rig.updateWorldMatrix(true, false);
    readable(rig.matrixWorld, Number(this.kind === 'bike'));
  }

  private updateCamera(dt: number) {
    // drag offset springs back while riding
    if (!this.dragging && this.kind !== 'jet' && performance.now() - this.lastDrag > 1200) this.camYaw *= Math.exp(-dt * 1.5);
    const yaw = this.heading + this.camYaw;
    const fx = Math.sin(yaw), fy = Math.cos(yaw);
    const sp = this.speed();
    const headH = this.kind === 'drive' ? 1.25 : this.kind === 'bike' ? 1.65 + this.hop : 1.7;
    const target = new THREE.Vector3(this.x, this.z + headH, -this.y);
    if (this.firstPerson) {
      const eye = target.clone();
      if (this.kind === 'drive') {
        // Put the eye just behind the windscreen, clear of the near A-pillar.
        eye.y = (this.carY ?? this.z + ROAD_LIFT) + 1.38;
        eye.x += .76 * Math.sin(this.heading);
        eye.z -= .76 * Math.cos(this.heading);
        eye.x -= .35 * Math.cos(this.heading);
        eye.z -= .35 * Math.sin(this.heading);
      }
      this.camera.position.copy(eye);
      const p = -this.camPitch + (this.kind === 'drive' ? .18 : .16);
      this.camera.lookAt(eye.x + fx * Math.cos(p) * 10, eye.y + Math.sin(p) * 10, eye.z - fy * Math.cos(p) * 10);
      this.camInit = false;
      return;
    }
    const portrait = this.camera.aspect < 0.85;
    const dist = this.kind === 'drive' ? 8.5 + sp * 0.12 : this.kind === 'bike'
      ? (portrait ? 4.9 : 3.9) + sp * 0.065 : (portrait ? 5 : 4.5) + sp * 0.05;
    const pitch = this.camPitch - (this.kind === 'bike' ? .185 : 0);
    const want = new THREE.Vector3(this.x - fx * dist * Math.cos(pitch), this.z + headH + Math.sin(pitch) * dist + 0.6, -(this.y - fy * dist * Math.cos(pitch)));
    if (this.kind === 'bike' && !portrait) {
      want.x += fy * .77;
      want.z += fx * .77;
    }
    // keep the camera out of buildings and above ground
    for (let i = 0; i < 6; i++) {
      if (!this.fp.solid(want.x, -want.z, want.y)) break;
      want.lerp(target, 0.3);
    }
    want.y = Math.max(want.y, this.ground(want.x, -want.z) + 0.6);
    if (!this.camInit) { this.camPos.copy(want); this.camInit = true; }
    this.camPos.lerp(want, 1 - Math.exp(-dt * 7));
    this.camera.position.copy(this.camPos);
    const ahead = this.kind === 'drive' ? 4 : portrait ? 0.55 : 1.25;
    this.camera.lookAt(target.x + fx * ahead, target.y - (this.kind === 'drive' ? 0.2 : this.kind === 'jet' ? 0.65 : .08), target.z - fy * ahead);
  }

  headingDeg() { return ((this.heading * 180) / Math.PI + 360) % 360; }
}

export function gripLabel(g: number) {
  if (g >= 0.95) return 'Dry: full grip';
  if (g >= 0.8) return 'Damp: slightly reduced grip';
  if (g >= 0.5) return 'Wet: longer braking, wider turns';
  return 'Snow: slippery, brake early';
}

/** A car silhouette (illustrative): lofted body with a bonnet and boot, a glass cabin, dark trim and wheel arches.
 * Shared by the player car and the traffic cars. Local frame: +z forward, y up, wheels on y = 0. */
export function carShapes() {
  // Sweep rounded cross sections along the wheelbase. Shared vertices give
  // continuous highlights over the bonnet, belt line and swept windscreen.
  type Row = [number,number,number][];
  function loft(rows:Row[],cap=false){
    const geo=new THREE.BufferGeometry(), idx:number[]=[], n=rows[0].length;
    geo.setAttribute('position',new THREE.Float32BufferAttribute(rows.flat(2),3));
    for(let i=0;i<rows.length-1;i++) for(let j=0;j<n-1;j++){
      const k=i*n+j;
      idx.push(k,k+n,k+1,k+1,k+n,k+n+1);
    }
    if(cap) for(let i=1;i<n-1;i++){
      const k=(rows.length-1)*n;
      idx.push(0,i,i+1,k,k+i+1,k+i);
    }
    geo.setIndex(idx);geo.computeVertexNormals();
    return geo;
  }
  const body:Row[]=[], cabin:Row[]=[], roof:Row[]=[];
  const smooth=THREE.MathUtils.smoothstep;
  const stations=[-2.27,-2.23,-2.14,-1.94,-1.79,-.97,-.65,0,.65,.97,1.79,1.94,2.14,2.23,2.27];
  for(const z of [-1.38,1.38]) for(let i=0;i<=12;i++) stations.push(z+.39*Math.cos(i*Math.PI/12));
  for(const z of stations.sort((a,b)=>a-b)){
    const end=smooth(Math.abs(z),1.78,2.35);
    const w=.915-.194*end, h=.99-.035*z-.124*end;
    const arch=Math.abs(Math.abs(z)-1.38);
    const low=arch<=.391?.33+Math.sqrt(Math.max(0,.39**2-arch**2)):.235+.065*end;
    const row:Row=[];
    for(const [x,t] of [[-.92,0],[-.986,.09],[-1,.58],[-.984,.79],[-.944,.92],[-.8,.98],[0,1],[.8,.98],[.944,.92],[.984,.79],[1,.58],[.986,.09],[.92,0]]){
      row.push([x*w,low+(h-low)*t,z]);
    }
    body.push(row);
  }
  const trim:THREE.BufferGeometry[]=[], paint=[loft(body,true)];
  const rail=[-1.78,-1.62,-1.43,-1.22,-1.04,-.85,-.54,-.21,.09,.28,.44,.63,.87,1.1,1.25];
  const pillars:THREE.Vector3[][]=[[],[]];
  for(const z of rail){
    const base=.92-.04*z;
    const rise=.594-Math.pow(Math.max(0,Math.abs(z+.26)-.33),1.55)*.443;
    const top=base+Math.max(.012,rise), w=.808-.24*(top-base);
    cabin.push([[-.819,base,z],[-w-.045,top-.063,z],[-w,top-.018,z],[-w*.72,top+.006,z],[0,top+.022,z],[w*.72,top+.006,z],[w,top-.018,z],[w+.045,top-.063,z],[.819,base,z]]);
    if(z>=-1.04 && z<=.44) roof.push([[-w-.025,top-.029,z],[-w,top+.009,z],[0,top+.048,z],[w,top+.009,z],[w+.025,top-.029,z]]);
    for(const [i,side] of [-1,1].entries()) pillars[i].push(new THREE.Vector3(side*w,top-.013,z));
  }
  paint.push(loft(roof));
  // Shallow shut lines and lower door crease follow the body, not the wheel openings.
  for(const side of [-1,1]){
    const seam = (points:number[][],radius:number) => trim.push(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(points.map(([x,y,z])=>new THREE.Vector3(side*x,y,z))),8,radius,5));
    seam([[.901,.91,-.28],[.916,.68,-.28],[.907,.37,-.26],[.898,.29,-.26]],.006);
    seam([[.89,.92,-1.38],[.913,.89,-1.25],[.917,.68,-1.02],[.91,.34,-.94]],.007);
    seam([[.885,.838,1.06],[.913,.76,1.01],[.916,.65,.94],[.907,.32,.92]],.007);
    seam([[.821,.99,-1.58],[.82,.95,-.6],[.821,.902,.6],[.821,.89,1.13]],.017);
    trim.push(new THREE.BoxGeometry(.026,.025,1.84).translate(.906*side,.325,0));
  }
  for(const path of pillars) paint.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(path),16,.039,6));
  for(const side of [-1,1]){
    trim.push(new THREE.BoxGeometry(.052,.54,.095).rotateZ(side*.245).translate(.763*side,1.2,-.28));
    trim.push(new THREE.BoxGeometry(.065,.07,1.94).translate(.876*side,.26,0));
    trim.push(new THREE.BoxGeometry(.21,.045,.075).translate(.891*side,1.037,.74));
    paint.push(new THREE.SphereGeometry(1,10,6).scale(.133,.07,.098).translate(.994*side,1.068,.74));
    for(const z of [-1.38,1.38]){
      trim.push(new THREE.TorusGeometry(.369,.029,5,16,Math.PI).rotateY(Math.PI/2).translate(.897*side,.33,z));
    }
  }
  trim.push(new THREE.BoxGeometry(1.15,.27,.042).translate(0,.506,2.265));
  for(const end of [-1,1]) trim.push(new THREE.BoxGeometry(1.43,.073,.083).translate(0,.323,2.231*end));
  return {body:mergeGeos(paint),glass:loft(cabin),trim:mergeGeos(trim)};
}

/**
 * Lamp clusters set back in dark housings: a back plate, a lens in front of it and a raised bezel, plus a
 * side repeater that wraps the corner. end: 1 front, -1 rear.
 */
export function carLamps(end: 1 | -1) {
  const y = end === 1 ? .679 : .783, z = 2.262 * end, housing: THREE.BufferGeometry[] = [], lens: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    const tilt = .087 * side, x = .52 * side;
    const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, dx: number, dy: number, dz: number) =>
      list.push(new THREE.BoxGeometry(w, h, d).translate(dx, dy, 0).rotateZ(tilt).translate(x, y, z + dz * end));
    box(housing, .39, .125, .03, 0, 0, 0);
    box(lens, .335, .058, .03, 0, .006, .012);
    for (const s of [-1, 1]) {
      box(housing, .39, .016, .05, 0, s * .056, .018);
      box(housing, .018, .125, .05, s * .19, 0, .018);
    }
    const wrap = (list: THREE.BufferGeometry[], w: number, h: number, d: number, out: number) =>
      list.push(new THREE.BoxGeometry(w, h, d).rotateY(-side * end * .66).translate((.762 + out) * side, y + .013, (2.19 + out) * end));
    wrap(housing, .06, .115, .225, 0);
    wrap(lens, .06, .06, .18, .009);
  }
  return { housing: mergeGeos(housing), lens: mergeGeos(lens) };
}

export function mergeGeos(list: THREE.BufferGeometry[]) {
  const pos: number[] = [], nor: number[] = [];
  for (const g of list) {
    const ng = g.index ? g.toNonIndexed() : g;
    pos.push(...(ng.getAttribute('position').array as Float32Array));
    nor.push(...(ng.getAttribute('normal').array as Float32Array));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
