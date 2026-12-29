// One definition of where an on-street bike facility sits across a road, shared by
// the renderer (linear.ts), bike steering and the bike HUD (ride.ts), so the drawn
// lane, the rider's position and the HUD always agree.
//
// Offsets are signed metres from the centreline, POSITIVE TO THE LEFT of the road's
// stored direction (the direction of its coordinate list; for one-way streets that is
// the direction of traffic). RoadNet.nearest() reports `side` with the same sign.
import type { Road, BikeSideKind } from './data';

export const PARKING_WIDTH = 2.2;

export interface BikeLane {
  side: 1 | -1; // +1 left of the stored direction, -1 right
  kind: BikeSideKind;
  /** permitted direction: 1 with the stored direction, -1 against it, 0 both */
  dir: number;
  centre: number; // signed offset of the lane centre
  half: number; // half width of the lane
}

export function laneWidth(kind: BikeSideKind) {
  return kind === 'buffered' ? 2.1 : kind === 'track' ? 1.8 : 1.5;
}

/** Bike facilities on a road, one per side that has one. */
export function bikeLanes(r: Road): BikeLane[] {
  if (r.kind !== 'road') return [];
  let L = r.bikeL, R = r.bikeR, dL = r.bikeLDir, dR = r.bikeRDir;
  // older bakes without per-side tags: infer (right side for one-way streets, both sides otherwise)
  if (!L && !R && r.bikeKind) {
    R = r.bikeKind; dR = 1;
    if (!r.oneway) { L = r.bikeKind; dL = -1; }
  }
  const out: BikeLane[] = [];
  const add = (kind: BikeSideKind | undefined, side: 1 | -1, dir: number | undefined) => {
    if (!kind) return;
    const w = kind === 'shared' ? 1.5 : laneWidth(kind);
    const inset = kind === 'shared' ? 0.95 - w / 2 : 0.2; // sharrows sit about 1 m off the curb
    const parking = (side === 1 ? r.parkLeft : r.parkRight) ? PARKING_WIDTH : 0;
    const centre = side * Math.max(w / 2, r.w / 2 - w / 2 - inset - parking);
    out.push({ side, kind, dir: dir ?? (side === -1 ? 1 : r.oneway ? 1 : -1), centre, half: w / 2 });
  };
  add(L, 1, dL);
  add(R, -1, dR);
  return out;
}

/** May a bike ride this lane when travelling with (+1) or against (-1) the stored direction? */
export function laneAllows(l: BikeLane, travel: 1 | -1) {
  return l.dir === 0 || l.dir === travel;
}

/** The lane a rider going in `travel` direction should use (dedicated lanes before sharrows). */
export function laneFor(r: Road, travel: 1 | -1): BikeLane | null {
  const ok = bikeLanes(r).filter((l) => laneAllows(l, travel));
  if (!ok.length) return null;
  // prefer a dedicated lane, then the side on the rider's right
  ok.sort((a, b) => (a.kind === 'shared' ? 1 : 0) - (b.kind === 'shared' ? 1 : 0) || (a.side === -travel ? -1 : 1) - (b.side === -travel ? -1 : 1));
  return ok[0];
}

/** Is a signed offset (same convention as `side`) inside the lane? */
export function inLane(l: BikeLane, offset: number, slack = 0.25) {
  return Math.abs(offset - l.centre) <= l.half + slack;
}
