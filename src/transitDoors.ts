import * as THREE from 'three';

export interface DoorSpec {
  centers: readonly number[];
  width: number;
  sill: number;
  height: number;
}

export const TROLLEY_DOORS: DoorSpec = Object.freeze({ centers: [2.60, 8.90] as const, width: 1.25, sill: 0.39, height: 1.98 });
export const BUS_DOORS: DoorSpec = Object.freeze({ centers: [4.72, -0.52] as const, width: 1.04, sill: 0.30, height: 2.27 });
export const DOOR_OPEN_SECONDS = 0.85;
export const DOOR_CLOSE_MARGIN = 0.15;

export const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
export const smooth = (value: number) => {
  const u = clamp01(value);
  return u * u * (3 - 2 * u);
};

export interface DoorTiming {
  active: boolean;
  open: number;
  elapsed: number;
  remaining: number;
}

/** Exact timetable dwell timing: doors never open from low speed alone. */
export function doorTiming(dwell: number, dwellSeconds: number): DoorTiming {
  if (!Number.isFinite(dwell) || !Number.isFinite(dwellSeconds) || dwellSeconds <= 0) return { active: false, open: 0, elapsed: 0, remaining: 0 };
  const active = dwell > 0 && dwell <= dwellSeconds;
  const elapsed = active ? dwellSeconds - dwell : 0;
  const open = active && elapsed > 0 && elapsed < dwellSeconds - DOOR_CLOSE_MARGIN
    ? smooth(Math.min(elapsed / DOOR_OPEN_SECONDS, (dwellSeconds - elapsed - DOOR_CLOSE_MARGIN) / DOOR_OPEN_SECONDS))
    : 0;
  return { active, open, elapsed, remaining: dwell };
}

/** A leaf is a symmetric half-panel; q is -1/+1 for the two halves of a doorway. */
export function doorLeafMatrix(
  vehicleMatrix: THREE.Matrix4,
  out: THREE.Matrix4,
  spec: DoorSpec,
  centerZ: number,
  side: number,
  half: number,
  open: number,
  isBus: boolean,
): THREE.Matrix4 {
  if (out === vehicleMatrix) throw new Error('door leaf matrix must be separate from vehicle matrix');
  const slide = smooth((open - 0.15) / 0.85);
  const plug = smooth(open / 0.15);
  const x = side * (isBus ? 1.245 + 0.045 * plug : 1.11 + 0.03 * plug);
  const z = centerZ + half * (spec.width * 0.25 + (spec.width * 0.5 + 0.015) * slide);
  const y = spec.sill + spec.height * 0.5;
  const translation = scratchTranslation.makeTranslation(x, y, z);
  out.copy(vehicleMatrix).multiply(translation);
  return out;
}

const scratchTranslation = new THREE.Matrix4();

/** Deterministic sign used to choose the leading-section side of the train. */
export function sideSign(hx: number, hy: number, dx: number, dy: number): number {
  const cross = hx * dy - hy * dx;
  return cross < 0 ? -1 : 1;
}

export interface DoorAnchor {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  side: number;
  zLocal: number;
}

export function doorAnchor(vehicleMatrix: THREE.Matrix4, centerZ: number, side: number, spec: DoorSpec, isBus: boolean): DoorAnchor {
  const x = side * (isBus ? 1.30 : 1.15);
  const y = spec.sill + 0.45;
  const point = new THREE.Vector3(x, y, centerZ).applyMatrix4(vehicleMatrix);
  const normal = new THREE.Vector3(side, 0, 0).transformDirection(vehicleMatrix);
  return { x: point.x, y: point.y, z: point.z, nx: normal.x, ny: normal.y, nz: normal.z, side, zLocal: centerZ };
}

