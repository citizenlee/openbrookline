import * as THREE from 'three';
import type { Route } from './timetable';
import { dwellOf } from './timetable';
import type { DoorAnchor } from './transitDoors';
import { BUS_DOORS, TROLLEY_DOORS, clamp01, smooth } from './transitDoors';
import type { PassengerBatch, PassengerInstance } from './transitPassengers';

type Surface = (x: number, y: number, minLift?: number) => number;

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
}

export interface RiderPose {
  role: 'board' | 'alight';
  ordinal: number;
  x: number;
  y: number;
  z: number;
  phase: number;
  stride: number;
  visible: boolean;
}

export interface BoardingSnapshot extends BoardingVehicle {
  riders: RiderPose[];
}

interface PathPoint { x: number; z: number }

const _matrix = new THREE.Matrix4(), _quat = new THREE.Quaternion(), _pos = new THREE.Vector3(), _scale = new THREE.Vector3(1, 1, 1);
const _shadow = new THREE.Matrix4();

function hash(a: number, b: number, c: number, d: number, e: number): number {
  let value = (a * 374761393 + b * 668265263 + c * 2147483647 + d * 1274126177 + e * 1442695041) >>> 0;
  value ^= value >>> 13; value = Math.imul(value, 1274126177) >>> 0; value ^= value >>> 16;
  return value >>> 0;
}

function normalize(x: number, z: number): [number, number] {
  const length = Math.hypot(x, z) || 1;
  return [x / length, z / length];
}

/** Deterministic, terrain-grounded articulated boarding manager. */
export class TransitBoarding {
  private readonly batch: PassengerBatch;
  private surface: Surface;
  private snapshots: BoardingSnapshot[] = [];
  private vehicles: BoardingVehicle[] = [];
  private visibilityRadius = 95;
  private lowQuality = false;
  private ready = false;

  constructor(_scene: THREE.Scene, batch: PassengerBatch, surface: Surface) {
    this.batch = batch;
    this.surface = surface;
  }

  setSurface(surface: Surface): void { this.surface = surface; this.ready = true; }
  setQuality(low: boolean): void { this.lowQuality = low; }
  setVisibility(radius: number): void { this.visibilityRadius = radius; }
  isReady(): boolean { return this.ready; }

  begin(): void {
    this.vehicles.length = 0;
    this.snapshots.length = 0;
    this.batch.begin();
  }

  add(vehicle: BoardingVehicle, cameraPosition: THREE.Vector3 | null): void {
    if (!vehicle.active || !cameraPosition) return;
    const distance = Math.hypot(vehicle.vehicleMatrix.elements[12] - cameraPosition.x,
      vehicle.vehicleMatrix.elements[13] - cameraPosition.y,
      vehicle.vehicleMatrix.elements[14] - cameraPosition.z);
    if (distance > this.visibilityRadius) return;
    this.vehicles.push(vehicle);
  }

  end(cameraPosition: THREE.Vector3 | null): void {
    if (!cameraPosition || this.vehicles.length === 0) {
      this.batch.end();
      return;
    }
    this.vehicles.sort((a, b) => {
      const da = Math.hypot(a.vehicleMatrix.elements[12] - cameraPosition.x, a.vehicleMatrix.elements[14] - cameraPosition.z);
      const db = Math.hypot(b.vehicleMatrix.elements[12] - cameraPosition.x, b.vehicleMatrix.elements[14] - cameraPosition.z);
      return da - db || a.routeIndex - b.routeIndex || a.runIndex - b.runIndex || a.stopIndex - b.stopIndex;
    });
    const cap = this.lowQuality ? 24 : 48;
    for (const vehicle of this.vehicles) {
      if (this.batch.mesh.count >= cap) break;
      const snapshot = this.renderVehicle(vehicle, cap);
      this.snapshots.push(snapshot);
    }
    this.batch.end();
  }

  snapshotsReadonly(): readonly BoardingSnapshot[] { return this.snapshots; }
  boardingCount(): number { return this.batch.mesh.count; }

  private renderVehicle(vehicle: BoardingVehicle, cap: number): BoardingSnapshot {
    const duration = dwellOf(vehicle.route);
    const boardingCount = vehicle.kind === 'trolley' ? (vehicle.stopIndex % 2 === 0 ? 3 : 2) : 2;
    const alightingCount = vehicle.kind === 'trolley' ? (vehicle.stopIndex % 3 === 0 ? 2 : 1) : 1;
    const riders: RiderPose[] = [];
    const sill = vehicle.kind === 'trolley' ? TROLLEY_DOORS.sill : BUS_DOORS.sill;
    const doorway = (matrix: THREE.Matrix4, anchor: DoorAnchor) => {
      const point = (offset: number) => new THREE.Vector3(anchor.side * offset, sill, anchor.zLocal).applyMatrix4(matrix);
      return { inside: point(.62), outside: point(vehicle.kind === 'trolley' ? 1.58 : 1.72) };
    };
    const front = doorway(vehicle.vehicleMatrix, vehicle.frontAnchor);
    const rear = doorway(vehicle.rearMatrix, vehicle.rearAnchor);
    const riderStart = (offset: number) => 1.05 + offset;

    const addRider = (role: 'board' | 'alight', ordinal: number) => {
      if (this.batch.mesh.count >= cap) return;
      const seed = hash(vehicle.routeIndex, vehicle.runIndex, vehicle.stopIndex, role === 'board' ? 0 : 1, ordinal);
      const stagger = ordinal * 1.25;
      const start = riderStart(stagger);
      const travel = Math.max(2.0, duration - 1.10 - start);
      const progress = clamp01((vehicle.elapsed - start) / travel);
      const boarding = role === 'board';
      const { inside, outside } = boarding ? front : rear;
      const [nx, nz] = normalize(outside.x - inside.x, outside.z - inside.z);
      const offset = (out: number, along: number) => ({
        x: outside.x + nx * out - nz * along, z: outside.z + nz * out + nx * along,
      });
      const along = (ordinal - ((boarding ? boardingCount : alightingCount) - 1) / 2) * 1.15;
      const path: PathPoint[] = boarding
        ? [offset(1.5, along), offset(.6, along * .22), outside, inside]
        : [inside, outside, offset(.95, along * .25), offset(1.25, 2.8 + along)];
      const lengths = [0];
      for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z));
      const total = lengths[lengths.length - 1] || 1;
      const distance = progress * total;
      let segment = 1;
      while (segment < path.length - 1 && lengths[segment] < distance) segment++;
      const t = clamp01((distance - lengths[segment - 1]) / Math.max(1e-5, lengths[segment] - lengths[segment - 1]));
      const a = path[segment - 1], b = path[segment];
      const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
      const ground = this.surface(x, -z, 0);
      const crossing = boarding ? segment === path.length - 1 : segment === 1;
      const depth = crossing ? (boarding ? t : 1 - t) : 0;
      const y = ground + (inside.y - ground) * smooth(depth);
      const yaw = Math.atan2(b.x - a.x, b.z - a.z);
      const phase = 2 * Math.PI * distance / 1.35 + (seed % 6283) / 1000;
      const moving = progress > 0 && progress < 1;
      const stride = moving ? (0.72 + ((seed >>> 8) & 255) / 255 * .26) : 0;
      const scale = 1 - smooth((depth - .55) / .45);
      const visible = scale > .001;
      _scale.setScalar(scale);
      _pos.set(x, y, z);
      _quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      _matrix.compose(_pos, _quat, _scale);
      _shadow.makeTranslation(x, ground + .012, z).scale(_scale);
      const tint = 0.82 + ((seed >>> 16) & 127) / 127 * .34;
      const instance: PassengerInstance = { phase, stride, tint };
      if (visible) this.batch.push(_matrix, instance, _shadow, cap);
      riders.push({ role, ordinal, x, y, z, phase, stride, visible });
    };
    for (let i = 0; i < boardingCount; i++) addRider('board', i);
    for (let i = 0; i < alightingCount; i++) addRider('alight', i);
    return { ...vehicle, riders };
  }
}
