import * as THREE from 'three';
import type { Route } from './timetable';
import { dwellOf } from './timetable';
import type { DoorAnchor } from './transitDoors';
import { BUS_DOORS, TROLLEY_DOORS, clamp01, smooth } from './transitDoors';
import { PASSENGER_CAP, PASSENGER_LOW_CAP, RIDER_TYPES, riderLook, type PassengerBatch, type RiderType } from './transitPassengers';

/** Drawn height at a point: terrain raised by at least `minLift`, or the street ribbon above it. */
type Surface = (x: number, y: number, minLift?: number) => number;
/** Whether a point lies inside a building. */
type Blocked = (x: number, y: number) => boolean;

export interface BoardingVehicle {
  kind: 'trolley' | 'bus';
  route: Route;
  routeIndex: number;
  runIndex: number;
  stopIndex: number;
  stopName: string;
  open: number;
  active: boolean;
  elapsed: number;
  remaining: number;
  vehicleMatrix: THREE.Matrix4;
  rearMatrix: THREE.Matrix4;
  frontAnchor: DoorAnchor;
  rearAnchor: DoorAnchor;
  side: number;
  line: string;
  direction: number;
  /** set for a live vehicle, whose dwell has no scheduled end */
  liveId?: string;
}

export interface RiderPose {
  role: 'board' | 'alight';
  ordinal: number;
  key: string;
  type: RiderType;
  outfit: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  phase: number;
  /** 0 standing, 1 walking */
  stride: number;
  /** metres walked */
  distance: number;
  fade: number;
  visible: boolean;
}

export interface BoardingSnapshot extends BoardingVehicle {
  riders: RiderPose[];
}

/** Illustrative layout, in metres from the vehicle centreline unless noted. */
const TROLLEY = {
  sill: TROLLEY_DOORS.sill, skin: 1.18, step: 1.62,
  /** raised platform top above the terrain at its track edge (coolidgeTransit.ts) */
  platform: .50, edge: 1.93,
  /** the queue and the way out run along the platform; beside a station building the way out is the gap next to the train */
  queue: 2.35, exit: 2.3, gap: 1.56,
  speed: 1.3, walkOff: 7, start: 1.05, stagger: 1.15,
};
const BUS = {
  sill: BUS_DOORS.sill, skin: 1.30, step: 1.72,
  /** streets are drawn 0.30 m above the terrain, sidewalks about 0.10 m above that */
  road: .30, curb: .06, scan: 7, inset: .45, fallback: 3,
  speed: 1.4, hurry: 2, walkOff: 6.3, start: 1.05, stagger: .5,
};
const INSIDE = .62;
/** queue spacing along the platform */
const SLOT = 1.2;
const KNOT = .25;

interface RiderPlan {
  role: 'board' | 'alight';
  ordinal: number;
  seed: number;
  key: string;
  type: RiderType;
  outfit: number;
  /** path in world x/z, its cumulative length, and the distance from the vehicle centreline at each corner */
  x: number[];
  z: number[];
  out: number[];
  cum: number[];
  /** floor height every KNOT metres along the path */
  floor: number[];
  sill: number;
  skin: number;
  step: number;
  start: number;
  speed: number;
  /** heading while waiting: towards the doorway */
  wait: number;
}

interface Exchange {
  vehicle: BoardingVehicle;
  riders: RiderPlan[];
  /** seconds since the vehicle stopped */
  clock: number;
  /** seconds since the vehicle left, or -1 while it stands */
  gone: number;
  seen: boolean;
}

function hash(a: number, b: number, c: number, d: number, e: number): number {
  let value = (Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 2147483647) + Math.imul(d, 1274126177) + Math.imul(e, 1442695041)) >>> 0;
  value ^= value >>> 13; value = Math.imul(value, 1274126177) >>> 0; value ^= value >>> 16;
  return value >>> 0;
}

/** Shortest turn from heading a to heading b. */
const turn = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

function along(plan: RiderPlan, values: number[], distance: number): number {
  const { cum } = plan;
  let i = 1;
  while (i < cum.length - 1 && cum[i] < distance) i++;
  const t = clamp01((distance - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]));
  return values[i - 1] + (values[i] - values[i - 1]) * t;
}

/** Riders waiting, stepping aboard, stepping off and walking away. Every pose follows from the dwell clock. */
export class TransitBoarding {
  private readonly batch: PassengerBatch;
  private surface: Surface;
  private snapshots: BoardingSnapshot[] = [];
  private vehicles: BoardingVehicle[] = [];
  private exchanges = new Map<string, Exchange>();
  private visibilityRadius = 85;
  private lowQuality = false;
  private ready = false;

  constructor(_scene: THREE.Object3D, batch: PassengerBatch, surface: Surface, private blocked: Blocked = () => false) {
    this.batch = batch;
    this.surface = surface;
  }

  setSurface(surface: Surface): void { this.surface = surface; this.ready = true; this.exchanges.clear(); }
  setQuality(low: boolean): void { this.lowQuality = low; }
  setVisibility(radius: number): void { this.visibilityRadius = radius; }
  isReady(): boolean { return this.ready; }

  begin(): void {
    this.vehicles.length = 0;
    this.snapshots.length = 0;
    this.batch.begin();
  }

  private distance(vehicle: BoardingVehicle, camera: THREE.Vector3): number {
    const e = vehicle.vehicleMatrix.elements;
    return Math.hypot(e[12] - camera.x, e[13] - camera.y, e[14] - camera.z);
  }

  add(vehicle: BoardingVehicle, cameraPosition: THREE.Vector3 | null): void {
    if (!vehicle.active || !cameraPosition || this.distance(vehicle, cameraPosition) > this.visibilityRadius) return;
    this.vehicles.push(vehicle);
  }

  /** `seek` draws an exact moment: nothing carries over from earlier frames. */
  end(cameraPosition: THREE.Vector3 | null, dt = 0, seek = false): void {
    if (!cameraPosition) {
      this.exchanges.clear();
      this.batch.end(dt);
      return;
    }
    if (seek) for (const [key, exchange] of this.exchanges) if (exchange.gone >= 0) this.exchanges.delete(key);
    for (const exchange of this.exchanges.values()) exchange.seen = false;
    for (const vehicle of this.vehicles) {
      const key = `${vehicle.routeIndex}:${vehicle.runIndex}:${vehicle.stopIndex}:${vehicle.liveId ?? ''}`;
      const old = this.exchanges.get(key);
      const moved = old ? this.shift(old.vehicle, vehicle) : Infinity;
      const riders = old && moved < .15 ? old.riders : this.plan(vehicle, key);
      // A live vehicle holds its dwell time until it leaves; its riders keep walking.
      const clock = vehicle.liveId !== undefined && old && old.gone < 0 && !seek
        ? Math.max(vehicle.elapsed, old.clock + dt) : vehicle.elapsed;
      // Keep the pose the plan was made for, so slow drift still adds up to a new plan.
      const planned = old && riders === old.riders
        ? { ...vehicle, vehicleMatrix: old.vehicle.vehicleMatrix, rearMatrix: old.vehicle.rearMatrix } : vehicle;
      this.exchanges.set(key, { vehicle: planned, riders, clock, gone: -1, seen: true });
    }
    for (const [key, exchange] of this.exchanges) {
      if (exchange.seen) continue;
      // The vehicle has left: let the people it dropped off finish their walk.
      exchange.clock += dt;
      exchange.gone = Math.max(0, exchange.gone) + dt;
      const over = exchange.riders.every((r) => r.role === 'board' ? exchange.gone > .6
        : exchange.clock > r.start + r.cum[r.cum.length - 1] / r.speed);
      if (seek || over || this.distance(exchange.vehicle, cameraPosition) > this.visibilityRadius) this.exchanges.delete(key);
    }
    const order = [...this.exchanges.values()].map((exchange) => ({ exchange, d: this.distance(exchange.vehicle, cameraPosition) }));
    order.sort((a, b) => a.d - b.d || a.exchange.vehicle.routeIndex - b.exchange.vehicle.routeIndex
      || a.exchange.vehicle.runIndex - b.exchange.vehicle.runIndex || a.exchange.vehicle.stopIndex - b.exchange.vehicle.stopIndex);
    const cap = this.lowQuality ? PASSENGER_LOW_CAP : PASSENGER_CAP;
    for (const { exchange } of order) {
      const riders = exchange.riders.map((rider) => this.pose(rider, exchange, cap));
      if (exchange.gone < 0) this.snapshots.push({ ...exchange.vehicle, riders });
    }
    this.batch.end(dt);
  }

  snapshotsReadonly(): readonly BoardingSnapshot[] { return this.snapshots; }
  boardingCount(): number { return this.batch.count; }

  private shift(a: BoardingVehicle, b: BoardingVehicle): number {
    if (a.side !== b.side) return Infinity;
    const p = a.vehicleMatrix.elements, q = b.vehicleMatrix.elements;
    return Math.hypot(p[12] - q[12], p[13] - q[13], p[14] - q[14]);
  }

  /** Paths and floor heights for one stop. A pure function of the vehicle pose, worked out once per dwell. */
  private plan(vehicle: BoardingVehicle, key: string): RiderPlan[] {
    const trolley = vehicle.kind === 'trolley';
    const layout = trolley ? TROLLEY : BUS;
    const boarding = trolley ? (vehicle.stopIndex % 2 === 0 ? 3 : 2) : 2;
    const alighting = trolley ? (vehicle.stopIndex % 3 === 0 ? 2 : 1) : 1;
    const deal = hash(vehicle.routeIndex, vehicle.runIndex, vehicle.stopIndex, 2, 0) % RIDER_TYPES.length;
    const point = new THREE.Vector3();
    const at = (matrix: THREE.Matrix4, side: number, out: number, z: number) => point.set(side * out, layout.sill, z).applyMatrix4(matrix);

    /** Drawn floor: the platform top beside a trolley, the street or sidewalk beside a bus. */
    const floorAt = (matrix: THREE.Matrix4, side: number, out: number, z: number): number => {
      const p = at(matrix, side, out, z), here = this.surface(p.x, -p.z, trolley ? 0 : BUS.road);
      if (!trolley) return here;
      // The platform is level across its width, so take its height from the terrain at the track edge.
      const e = at(matrix, side, TROLLEY.edge, z);
      return Math.max(here, this.surface(e.x, -e.z, TROLLEY.platform));
    };
    /** Distance out to the sidewalk beside a bus: just past the first step up. */
    const sidewalk = (matrix: THREE.Matrix4, side: number, z: number): number | null => {
      let last = floorAt(matrix, side, BUS.skin, z);
      for (let out = BUS.skin + .2; out <= BUS.scan; out += .2) {
        const h = floorAt(matrix, side, out, z);
        if (h - last > BUS.curb) return Math.max(BUS.step + .3, out + BUS.inset);
        last = h;
      }
      return null;
    };

    const wall = (matrix: THREE.Matrix4, side: number, out: number, z: number): boolean => {
      const p = at(matrix, side, out, z);
      return this.blocked(p.x, -p.z);
    };
    /** The end door of a car, or its other door where a building stands against that one. */
    const doorway = (matrix: THREE.Matrix4, { side, zLocal }: DoorAnchor): number =>
      trolley && wall(matrix, side, TROLLEY.gap, zLocal) && !wall(matrix, side, TROLLEY.gap, TROLLEY_DOORS.centers[0])
        ? TROLLEY_DOORS.centers[0] : zLocal;

    const plans: RiderPlan[] = [];
    const addRider = (role: 'board' | 'alight', ordinal: number) => {
      const board = role === 'board';
      const matrix = board ? vehicle.vehicleMatrix : vehicle.rearMatrix;
      const anchor = board ? vehicle.frontAnchor : vehicle.rearAnchor;
      const side = anchor.side, zLocal = doorway(matrix, anchor);
      // Deal the characters out in turn, so the riders at one stop all differ.
      const code = hash(vehicle.routeIndex, vehicle.runIndex, vehicle.stopIndex, board ? 0 : 1, ordinal);
      const seed = code - code % RIDER_TYPES.length + (deal + ordinal + (board ? 0 : boarding)) % RIDER_TYPES.length;
      // Both walk away from the front door: +Z in the rear trolley section, which faces backwards, -Z in a bus.
      const span = layout.walkOff + ((seed >>> 16) & 255) / 255 * .8;
      const exit = (z: number) => [-.3, 0, .3].some((d) => wall(matrix, side, TROLLEY.exit + .25, z + d)) ? TROLLEY.gap : TROLLEY.exit;
      const lane = trolley ? (board ? TROLLEY.queue : exit(zLocal)) : sidewalk(matrix, side, zLocal) ?? BUS.fallback;
      const corners: [number, number][] = [[INSIDE, zLocal], [lane, zLocal]];
      if (board) {
        if (ordinal) corners.push([lane, zLocal - SLOT * ordinal]);
        corners.reverse();
      } else if (trolley) {
        for (let d = .8, last = lane; d < span; d += .4) {
          const next = exit(zLocal + d);
          if (next === last) continue;
          // step sideways on whichever side of the wall's corner is clear
          const from = next > last ? d : d - 1.2;
          corners.push([last, zLocal + Math.max(.1, from)], [next, zLocal + Math.max(.1, from) + .8]);
          last = next;
          d += .8;
        }
        corners.push([corners[corners.length - 1][0], zLocal + span]);
      } else {
        // follow the curb line, ignoring sudden jumps at driveways and crossings
        let out = lane;
        for (const part of [.5, 1]) {
          const next = sidewalk(matrix, side, zLocal - span * part) ?? out;
          if (Math.abs(next - out) < 1.2) out = next;
          corners.push([out, zLocal - span * part]);
        }
      }
      const x: number[] = [], z: number[] = [], out: number[] = [], cum: number[] = [], zs: number[] = [];
      corners.forEach(([o, zl], i) => {
        const p = at(matrix, side, o, zl);
        x.push(p.x); z.push(p.z); out.push(o); zs.push(zl);
        cum.push(i ? cum[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]) : 0);
      });
      const total = cum[cum.length - 1];
      const door = at(matrix, side, layout.skin, zLocal);
      const first = board ? 0 : x.length - 1;
      const wait = Math.atan2(door.x - x[first], door.z - z[first]);
      let speed = layout.speed, start = layout.start + ordinal * layout.stagger;
      if (!trolley && board) {
        // Buses stop for six seconds. Where the curb is beyond a parking lane, the whole queue sets off
        // sooner and walks faster, so that its last rider is aboard before the doors close.
        const last = lane - INSIDE + SLOT * (boarding - 1);
        const time = dwellOf(vehicle.route) - 1.1 - layout.stagger * (boarding - 1);
        const begin = Math.max(.2, Math.min(layout.start, time - last / speed));
        speed = Math.min(BUS.hurry, Math.max(speed, last / (time - begin)));
        start = begin + ordinal * layout.stagger;
      }
      const plan: RiderPlan = { role, ordinal, seed, key: `${key}:${role}:${ordinal}`, ...riderLook(seed), x, z, out, cum, floor: [],
        sill: at(matrix, side, INSIDE, zLocal).y, skin: layout.skin, step: layout.step, start, speed, wait };
      const raw: number[] = [];
      for (let i = 0; i <= Math.ceil(total / KNOT); i++) {
        const s = Math.min(total, i * KNOT);
        raw.push(floorAt(matrix, side, Math.max(layout.skin, along(plan, out, s)), along(plan, zs, s)));
      }
      // Take the higher neighbour, so a foot meets the top of a curb and never cuts through it.
      plan.floor = raw.map((h, i) => Math.max(h, raw[i - 1] ?? h, raw[i + 1] ?? h));
      plans.push(plan);
    };
    for (let i = 0; i < boarding; i++) addRider('board', i);
    for (let i = 0; i < alighting; i++) addRider('alight', i);
    return plans;
  }

  private pose(plan: RiderPlan, exchange: Exchange, cap: number): RiderPose {
    const { role, ordinal, key, type, outfit, seed, cum, start, speed } = plan;
    const board = role === 'board';
    const total = cum[cum.length - 1];
    const walked = Math.max(0, exchange.clock - start) * speed;
    const distance = Math.min(total, walked);
    const x = along(plan, plan.x, distance), z = along(plan, plan.z, distance), out = along(plan, plan.out, distance);

    // The last knot sits at the end of the path, less than a full interval on.
    const i = Math.min(plan.floor.length - 2, Math.floor(distance / KNOT));
    const floor = plan.floor[i] + (plan.floor[i + 1] - plan.floor[i])
      * clamp01((distance - i * KNOT) / Math.max(1e-6, Math.min(KNOT, total - i * KNOT)));
    // Step between the floor and the sill over the last stride, outside the vehicle skin.
    const y = floor + (plan.sill - floor) * smooth((plan.step - out) / (plan.step - plan.skin));

    // Head along the path, looking a little either way so corners are rounded.
    const a = Math.max(0, distance - .3), b = Math.min(total, distance + .3);
    let yaw = Math.atan2(along(plan, plan.x, b) - along(plan, plan.x, a), along(plan, plan.z, b) - along(plan, plan.z, a));
    if (board) yaw = plan.wait + turn(plan.wait, yaw) * smooth(distance / .5);

    const inside = smooth((out - INSIDE) / (plan.skin - INSIDE));
    let fade: number;
    if (board) {
      fade = walked >= total ? 0 : Math.min(inside, smooth(exchange.clock / .5));
      if (exchange.gone >= 0) fade *= 1 - smooth(exchange.gone / .6);
    } else fade = walked <= 0 || walked >= total ? 0 : Math.min(inside, smooth((total - distance) / 1.2));
    const stride = walked >= total ? 0 : board ? smooth(distance / .3) : Number(walked > 0);
    const phase = 2 * Math.PI * distance / 1.35 + (seed % 6283) / 1000;
    const visible = fade > .01 &&
      this.batch.push({ key, seed, x, y, z, yaw, speed, walk: stride, fade, phase }, cap);
    return { role, ordinal, key, type, outfit, x, y, z, yaw, phase, stride, distance, fade, visible };
  }
}
