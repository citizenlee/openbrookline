import { chain, pathLength, routePose, type Route, type Service } from './timetable.ts';

// Live MBTA vehicle positions for Green Line C and Route 66. Polls the public
// MBTA V3 API from the browser (CORS enabled, no key), snaps each vehicle to
// the baked route path and interpolates between polls. Falls back to the
// schedule-driven timetable when the viewer is not at "now" or the feed is
// stale. Positions are illustrative of the feed, not a prediction.

export interface Origin { lat: number; lon: number }

export interface LiveVehicle {
  id: string;
  line: 'Green-C' | '66';
  routeIndex: number;
  directionId: number;
  /** distance along the route path in metres */
  d: number;
  /** path position (data metres) */
  x: number;
  y: number;
  heading: number;
  /** destination-sign row for the model */
  row: number;
  speed: number;
  updatedAt: number;
  stoppedAt: number; // route stop index, -1 in transit
  dwellElapsed: number;
  reportedD: number;
  reportedAt: number;
  lastSeen: number;
}

interface RawVehicle {
  id: string;
  line: 'Green-C' | '66';
  directionId: number;
  bearing: number | null;
  lat: number;
  lon: number;
  stopped: boolean;
  speed: number | null;
  updatedAt: number;
}

interface Snap { routeIndex: number; d: number; dist: number; heading: number }

const API = 'https://api-v3.mbta.com/vehicles?filter[route]=Green-C,66';
const POLL_MS = 13000;
const BACKOFF_MS = [15000, 30000, 60000, 120000];
const STALE_MS = 90000;
const FRESH_MS = 180000;
const SNAP_M = 40;
const R = 6378137;

export function projectLonLat(lon: number, lat: number, origin: Origin): [number, number] {
  const kx = (Math.PI / 180) * R * Math.cos((origin.lat * Math.PI) / 180);
  const ky = (Math.PI / 180) * R;
  return [(lon - origin.lon) * kx, (lat - origin.lat) * ky];
}

/** Direction id used by the MBTA feed for each baked route path. */
export function routeDirection(r: Route): number {
  const a = r.path[0], b = r.path[r.path.length - 1];
  if (r.line === '66') return b[1] > a[1] ? 0 : 1; // 0 = Harvard, 1 = Nubian
  return b[0] > a[0] ? 1 : 0; // 0 = outbound (west), 1 = inbound (east)
}

export function signRow(r: Route): number {
  if (r.line === '66') return routeDirection(r) === 0 ? 0 : 1;
  return routeDirection(r) === 1 ? 1 : 0;
}

function snap(r: Route, x: number, y: number): Snap {
  const a = chain(r), p = r.path;
  let best = Infinity, bd = 0, bh = 0;
  for (let i = 1; i < p.length; i++) {
    const ax = p[i - 1][0], ay = p[i - 1][1], bx = p[i][0], by = p[i][1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
    const px = ax + dx * u, py = ay + dy * u;
    const dist = Math.hypot(x - px, y - py);
    if (dist < best) {
      best = dist;
      bd = a[i - 1] + Math.sqrt(l2) * u;
      bh = Math.atan2(dx, dy);
    }
  }
  return { routeIndex: -1, d: bd, dist: best, heading: bh };
}

function bearingDiff(a: number, b: number) {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

export class LiveTransit {
  private applicable = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: AbortController | undefined;
  private nextPollAt = 0;
  private backoff = 0;
  private lastPollAt = 0;
  private lastSuccessAt = 0;
  private lastHttpStatus = 0;
  private error: string | null = null;
  private vehiclesById = new Map<string, LiveVehicle>();
  private raw: RawVehicle[] = [];
  private service: Service | undefined;

  constructor(private getService: () => Service | undefined, private origin: Origin) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.wake();
      else {
        this.clearTimer();
        this.inFlight?.abort();
        this.inFlight = undefined;
      }
    });
  }

  setApplicable(on: boolean) {
    if (on === this.applicable) return;
    this.applicable = on;
    if (on) this.wake();
    else {
      this.clearTimer();
      this.inFlight?.abort();
      this.inFlight = undefined;
    }
  }

  private clearTimer() {
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined; }
  }

  private wake() {
    if (!this.applicable || document.visibilityState !== 'visible') return;
    if (this.inFlight) return;
    const now = Date.now();
    if (now >= this.nextPollAt) void this.poll();
    else this.schedule(this.nextPollAt - now);
  }

  private schedule(ms: number) {
    this.clearTimer();
    this.nextPollAt = Date.now() + ms;
    this.timer = setTimeout(() => { this.timer = undefined; void this.poll(); }, Math.max(0, ms));
  }

  async poll() {
    if (!this.applicable || document.visibilityState !== 'visible' || this.inFlight) return;
    const service = this.getService();
    if (!service) { this.schedule(2000); return; }
    this.service = service;
    this.lastPollAt = Date.now();
    const ctrl = new AbortController();
    this.inFlight = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 8000);
    try {
      const res = await fetch(API, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
      this.lastHttpStatus = res.status;
      if (!res.ok) throw new Error(res.status === 429 ? 'rate limited (429)' : `HTTP ${res.status}`);
      const json = await res.json() as { data?: unknown[] };
      this.ingest(json.data ?? [], Date.now());
      this.lastSuccessAt = Date.now();
      this.backoff = 0;
      this.error = null;
      this.schedule(POLL_MS);
    } catch (e) {
      if (!this.applicable || document.visibilityState !== 'visible') { this.error = null; return; }
      const msg = e instanceof Error ? e.message : String(e);
      this.error = msg === 'The operation was aborted.' || msg === 'This operation was aborted' ? 'request timed out' : msg;
      const wait = BACKOFF_MS[Math.min(this.backoff, BACKOFF_MS.length - 1)];
      this.backoff++;
      this.schedule(wait);
    } finally {
      clearTimeout(timeout);
      if (this.inFlight === ctrl) this.inFlight = undefined;
    }
  }

  private ingest(data: unknown[], now: number) {
    const service = this.service;
    if (!service) return;
    const raw: RawVehicle[] = [];
    for (const item of data) {
      const v = item as {
        id?: string;
        attributes?: Record<string, unknown>;
        relationships?: { route?: { data?: { id?: string } } };
      };
      const a = v.attributes;
      if (!a || !v.id) continue;
      const routeId = v.relationships?.route?.data?.id ?? (a.route_id as string | undefined);
      const line = routeId === 'Green-C' ? 'Green-C' : routeId === '66' ? '66' : null;
      if (!line) continue;
      const lat = Number(a.latitude), lon = Number(a.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const updated = Date.parse(String(a.updated_at ?? ''));
      raw.push({
        id: v.id, line,
        directionId: Number(a.direction_id ?? -1),
        bearing: a.bearing == null ? null : Number(a.bearing),
        lat, lon,
        stopped: a.current_status === 'STOPPED_AT',
        speed: a.speed == null ? null : Number(a.speed),
        updatedAt: Number.isFinite(updated) ? updated : now,
      });
    }
    this.raw = raw;
    this.rebuild(now);
  }

  private rebuild(now: number) {
    const service = this.service;
    if (!service) return;
    const seen = new Set<string>();
    for (const rv of this.raw) {
      if (now - rv.updatedAt > FRESH_MS) continue;
      const [x, y] = projectLonLat(rv.lon, rv.lat, this.origin);
      let best: Snap | null = null, bestScore = Infinity;
      for (let i = 0; i < service.routes.length; i++) {
        const r = service.routes[i];
        if (r.line !== rv.line) continue;
        const dir = routeDirection(r);
        if (rv.directionId >= 0 && dir !== rv.directionId) continue;
        const s = snap(r, x, y);
        if (s.dist > SNAP_M) continue;
        // Prefer the path whose direction matches direction_id and bearing.
        let score = s.dist;
        if (rv.bearing != null) score += bearingDiff(rv.bearing, s.heading * 180 / Math.PI) * 0.25;
        if (score < bestScore) { bestScore = score; best = { ...s, routeIndex: i }; }
      }
      if (!best) continue;
      const route = service.routes[best.routeIndex];
      const len = pathLength(route);
      const d = Math.max(0, Math.min(len, best.d));
      const distances = chain(route);
      let stoppedAt = -1, nearest = Infinity;
      if (rv.stopped) route.indices.forEach((index, i) => {
        const delta = Math.abs(distances[index] - d);
        if (delta < nearest) { nearest = delta; stoppedAt = i; }
      });
      const speed = !rv.stopped && Number.isFinite(rv.speed) ? Math.max(0, rv.speed!) : 0;
      const existing = this.vehiclesById.get(rv.id);
      if (existing) {
        if (existing.routeIndex !== best.routeIndex || existing.stoppedAt !== stoppedAt) existing.dwellElapsed = 0;
        existing.stoppedAt = stoppedAt;
        if (rv.stopped || existing.routeIndex !== best.routeIndex) {
          existing.d = d;
          Object.assign(existing,routePose(route,d));
        }
        existing.line = rv.line;
        existing.routeIndex = best.routeIndex;
        existing.directionId = rv.directionId;
        if (rv.updatedAt !== existing.updatedAt) {
          existing.reportedD = d;
          existing.reportedAt = rv.updatedAt;
          existing.updatedAt = rv.updatedAt;
        }
        existing.speed = speed;
        existing.lastSeen = now;
        existing.row = signRow(route);
      } else {
        this.vehiclesById.set(rv.id, {
          id: rv.id, line: rv.line, routeIndex: best.routeIndex,
          directionId: rv.directionId, d, ...routePose(route,d),
          stoppedAt, dwellElapsed: 0, row: signRow(route), speed, updatedAt: rv.updatedAt,
          reportedD: d, reportedAt: rv.updatedAt, lastSeen: now,
        });
      }
      seen.add(rv.id);
    }
    // Drop stale vehicles and those that have left the feed for a while.
    for (const [id, v] of this.vehiclesById) {
      if (now - v.updatedAt > FRESH_MS || (!seen.has(id) && now - v.lastSeen > 45000)) this.vehiclesById.delete(id);
    }
  }

  /** Advance displayed positions smoothly toward the latest reported positions. */
  update(dt: number, now = Date.now()) {
    const service = this.service ?? this.getService();
    if (!service) return;
    this.service = service;
    for (const v of this.vehiclesById.values()) {
      if (now - v.updatedAt > FRESH_MS) continue;
      const route = service.routes[v.routeIndex];
      if (!route) continue;
      if (v.stoppedAt >= 0) { v.dwellElapsed += dt; continue; }
      const len = pathLength(route);
      const age = Math.max(0, Math.min(30, (now - v.reportedAt) / 1000));
      const desired = Math.max(0, Math.min(len, v.reportedD + v.speed * age));
      const delta = desired - v.d;
      // A later GPS fix can be behind the extrapolated bus. Hold until it
      // catches up, and approach a large forward correction at bounded speed.
      if (v.line !== '66' && (delta < -60 || delta > 150)) {
        v.d = desired;
      } else {
        const fwd = Math.min(20, v.speed + 6);
        const step = delta > 0 ? Math.min(delta, fwd * dt) : v.line === '66' ? 0 : Math.max(delta, -2 * dt);
        v.d = Math.max(0, Math.min(len, v.d + step));
      }
      Object.assign(v,routePose(route,v.d));
    }
  }

  vehicles(now = Date.now()): LiveVehicle[] {
    return [...this.vehiclesById.values()].filter((v) => now - v.updatedAt <= FRESH_MS);
  }

  mode(now = Date.now()): 'live' | 'schedule' {
    if (!this.applicable) return 'schedule';
    if (!this.getService()) return 'schedule';
    if (!this.lastSuccessAt || now - this.lastSuccessAt > STALE_MS) return 'schedule';
    if (!this.vehicles(now).length) return 'schedule';
    return 'live';
  }

  status(now = Date.now()) {
    const list = this.vehicles(now);
    return {
      mode: this.mode(now),
      applicable: this.applicable,
      lastPollAt: this.lastPollAt || null,
      lastSuccessAt: this.lastSuccessAt || null,
      stale: !this.lastSuccessAt || now - this.lastSuccessAt > STALE_MS,
      nextPollMs: this.nextPollAt ? Math.max(0, this.nextPollAt - now) : null,
      backoffMs: this.backoff ? BACKOFF_MS[Math.min(this.backoff - 1, BACKOFF_MS.length - 1)] : 0,
      error: this.error,
      httpStatus: this.lastHttpStatus || null,
      vehicles: {
        total: list.length,
        greenC: list.filter((v) => v.line === 'Green-C').length,
        route66: list.filter((v) => v.line === '66').length,
      },
    };
  }
}
