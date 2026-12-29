import { position, times, dwellOf, type Route, type Service } from './timetable';
// Simulated traffic: instanced cars that follow the directed street graph.
// How many cars a street gets comes from MassDOT AADT (matched to OSM ways at
// bake time) scaled by ESTIMATED hour-of-day, day-of-week and month profiles.
// It is a picture of typical volume, not a traffic model.
import * as THREE from 'three';
import type { Road, TrafficData } from './data';
import type { RoadNet } from './roadnet';
import { ENV } from './env';
import { carLamps, carShapes } from './ride';
import { carContact, contactPlane } from './contact';
import { trolleys, type TrainBox } from './trolley';
import { buses } from './bus';
import type { LiveVehicle } from './liveTransit';
import { carPose, laneCenters, overlapsBus, busGap, type BusBox } from './vehicleLanes';
import { createPassengerBatch } from './transitPassengers';
import { TransitBoarding, type BoardingVehicle } from './transitBoarding';
import { doorAnchor, doorTiming, TROLLEY_DOORS, BUS_DOORS, type DoorTiming } from './transitDoors';

type Ground = (x: number, y: number) => number;
const SPEED: Record<string, number> = { motorway: 24, trunk: 18, trunk_link: 12, primary: 11, primary_link: 9, secondary: 11, secondary_link: 9, tertiary: 10, tertiary_link: 8, residential: 8.5, unclassified: 8.5, living_street: 5, service: 4.5 };
const COLOURS = ['#e9e9e6', '#1c1d1f', '#8d9196', '#5a5e63', '#7a1f1f', '#203a5c', '#c2c4c4', '#3b4a3c', '#a8a196', '#2b2b2e', '#bcbfc3', '#55402f'];
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

interface Agent { e: number; d: number; v: number; lane: number; col: number; alive: boolean; x?: number; y?: number; hx?: number; hy?: number }

export class TrafficSim {
  enabled = true;
  day = 2; // Wednesday
  month = 2; // March
  minutes = 900;
  cap = 800;
  radius = 650;
  /** street-level player (walker, rider or driver): cars yield to it and never spawn on top of it */
  player: { x: number; y: number; car?: boolean } | null = null;
  /** drawn street height (lift above terrain included), used for cars near the viewer */
  surface: ((x: number, y: number, minLift?: number) => number) | null = null;
  agents: Agent[] = [];
  mesh: THREE.InstancedMesh;
  /** glass, trim and wheels (one colour scheme for every car) */
  detail: THREE.InstancedMesh;
  lights: THREE.InstancedMesh;
  tails: THREE.InstancedMesh;
  private contact: THREE.InstancedMesh;
  private edgeVol: Float32Array; // AADT × dirShare per directed edge
  private edgeSpeed: Float32Array;
  private grid = new Map<number, number[]>();
  private candidates: number[] = [];
  private candW: number[] = []; // cumulative expected vehicles at factor 1 (unit-factor weights)
  private candAt = new THREE.Vector2(1e9, 1e9);
  private baseExpected = 0; // expected vehicles in the radius at factor 1
  private expected = 0; // baseExpected × current factor (recomputed every update)
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3(1, 1, 1);
  private p = new THREE.Vector3();
  private spawnAcc = 0;
  lightsOn = false;
  /** train boxes from the rail fleet, for yielding and overlap fallback */
  trains: TrainBox[] = [];
  /** bus boxes from the transit fleet, for yielding and overlap fallback */
  buses: BusBox[] = [];

  constructor(private net: RoadNet, private roads: Road[], private data: TrafficData | null, private ground: Ground, scene: THREE.Scene, private random = Math.random) {
    const E = net.edges.length;
    this.edgeVol = new Float32Array(E);
    this.edgeSpeed = new Float32Array(E);
    net.edges.forEach((ed, i) => {
      const s = net.segs[ed.seg], r = roads[s.ri];
      if (!s.drive || r.kind !== 'road' || ['footway', 'path', 'pedestrian', 'cycleway', 'steps'].includes(r.hw)) return;
      const t = data?.segments[r.id];
      const aadt = t ? t[0] : data?.classDefaults[r.hw] ?? 800;
      const share = r.oneway ? (t ? t[5] : 1) : 0.5;
      this.edgeVol[i] = aadt * share;
      this.edgeSpeed[i] = SPEED[r.hw] ?? 8;
      const mx = (s.ax + s.bx) / 2, my = (s.ay + s.by) / 2;
      const k = Math.floor(mx / 200) * 100003 + Math.floor(my / 200);
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k)!.push(i);
    });
    // geometry: car silhouette (body coloured per car) + glass, trim and wheels; lights as separate instanced quads
    const shape = carShapes();
    const geo = shape.body;
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshPhysicalMaterial({ roughness: .26, metalness: .52, clearcoat: .94, clearcoatRoughness: .13, envMapIntensity: 1.4 }), 1200);
    this.mesh.count = 0;
    this.mesh.receiveShadow = this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'traffic';
    const tint = (g: THREE.BufferGeometry, hex: string) => {
      // count vertices after de-indexing, or the colour buffer is shorter than the positions (GL_INVALID_OPERATION)
      const ng = g.index ? g.toNonIndexed() : g;
      const c = new THREE.Color(hex), n = ng.getAttribute('position').count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      ng.setAttribute('color', new THREE.Float32BufferAttribute(a, 3));
      return ng;
    };
    const wheel = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 18); wheel.rotateZ(Math.PI / 2);
    const wheels = [[-0.82, 1.38], [0.82, 1.38], [-0.82, -1.38], [0.82, -1.38]].map(([x, z]) => wheel.clone().translate(x, 0.33, z));
    const parts = [tint(shape.glass, '#2a3540'), tint(shape.trim, '#1b1c1e'), ...wheels.map((w) => tint(w, '#151516')),
      tint(carLamps(1).housing, '#0c0d0f'), tint(carLamps(-1).housing, '#0c0d0f')];
    for(const side of [-1,1]){
      for(const z of [-1.38,1.38]){
        const hub=new THREE.TorusGeometry(.20,.015,4,18).rotateY(Math.PI/2);
        parts.push(tint(hub.translate(.943*side,.33,z),'#b5b8b9'));
        parts.push(tint(new THREE.CylinderGeometry(.059,.059,.025,10).rotateZ(Math.PI/2).translate(.947*side,.33,z),'#a1a6ab'));
        for(let j=0;j<8;j++){
          const a=j*Math.PI*.25;
          const spoke=new THREE.BoxGeometry(.021,.17,.03).rotateX(a);
          parts.push(tint(spoke.translate(.948*side,.33+.12*Math.cos(a),z+.12*Math.sin(a)),'#b3b7b9'));
        }
      }
      for(const z of [-.88,.11]) parts.push(tint(new THREE.BoxGeometry(.034,.038,.17).translate(.899*side,.83,z),'#a5abad'));
    }
    for(const end of [-1,1]){
      parts.push(tint(new THREE.BoxGeometry(.47,.145,.036).translate(0,.536,2.305*end),'#d7d6ca'));
      parts.push(tint(new THREE.BoxGeometry(1.02,.017,.035).translate(0,.717,2.276*end),'#a6abae'));
    }
    for(let i=0;i<4;i++) parts.push(tint(new THREE.BoxGeometry(1.11,.014,.028).translate(0,.398+.049*i,2.286),'#56595c'));
    for(const side of [-1,1]){
      parts.push(tint(new THREE.BoxGeometry(.17,.072,.014).translate(.99*side,1.069,.658),'#91adbe'));
    }
    const dpos: number[] = [], dnor: number[] = [], dcol: number[] = [];
    for (const g of parts) {
      dpos.push(...(g.getAttribute('position').array as Float32Array));
      dnor.push(...(g.getAttribute('normal').array as Float32Array));
      dcol.push(...(g.getAttribute('color').array as Float32Array));
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.Float32BufferAttribute(dpos, 3));
    dg.setAttribute('normal', new THREE.Float32BufferAttribute(dnor, 3));
    dg.setAttribute('color', new THREE.Float32BufferAttribute(dcol, 3));
    this.detail = new THREE.InstancedMesh(dg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.35 }), 1200);
    // Stretch the rear cabin into an upright hatch on crossover instances.
    // Apply the same deformation to the shadow pass.
    for(const mesh of [this.mesh,this.detail]){
      mesh.customDepthMaterial=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
      for(const mat of [mesh.material as THREE.Material,mesh.customDepthMaterial]){
        mat.onBeforeCompile=shader=>{
          shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
            float suv=step(1.1,length(instanceMatrix[1].xyz));
            float rear=smoothstep(.35,1.22,-position.z);
            transformed.z-=suv*rear*smoothstep(.85,1.46,position.y)*.46;
            transformed.y+=suv*smoothstep(.93,1.42,position.y)*.09;
          `);
        };
      }
    }
    this.detail.count = 0;
    this.detail.receiveShadow = true;
    this.detail.castShadow = false;
    this.detail.frustumCulled = false;
    this.detail.name = 'traffic-detail';
    const hl = carLamps(1).lens, tl = carLamps(-1).lens;
    this.contact = new THREE.InstancedMesh(contactPlane(2.7, 5.5, 0.024), carContact(), 1200);
    this.contact.instanceMatrix=this.mesh.instanceMatrix;
    this.contact.frustumCulled=false;
    this.contact.count=0;
    scene.add(this.contact);
    this.lights = new THREE.InstancedMesh(hl, new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.8, 2.2) }), 1200);
    this.tails = new THREE.InstancedMesh(tl, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.15, 0.1) }), 1200);
    for (const m of [this.lights, this.tails]) { m.count = 0; m.frustumCulled = false; }
    scene.add(this.mesh, this.detail, this.lights, this.tails);
  }

  /** Hour-of-day × day-of-week × month multiplier relative to the average hour of the year. */
  factor(minutes = this.minutes, day = this.day, month = this.month) {
    const P = this.data?.profiles;
    if (!P) return 1;
    const prof = day >= 5 ? P.weekendHourShare : P.weekdayHourShare;
    const h = (minutes / 60) % 24;
    const i0 = Math.floor(h), i1 = (i0 + 1) % 24, f = h - i0;
    const share = prof[i0] * (1 - f) + prof[i1] * f;
    return share * 24 * P.dayOfWeek[day] * P.month[month];
  }

  levelLabel(f = this.factor()) {
    return f < 0.35 ? 'Very light' : f < 0.75 ? 'Light' : f < 1.15 ? 'Moderate' : f < 1.5 ? 'Busy' : 'Rush hour';
  }

  basis() {
    if (!this.data) return 'No traffic data baked: road-class defaults only (estimated).';
    const st = this.data.stats;
    const actualSrc = this.data.massdotDerivation?.['1']?.count ?? 0;
    return `MassDOT ${this.data.source.match(/\d{4}/)?.[0] ?? ''} AADT matched to ${st.matched.toLocaleString()} OSM street ways (mostly grown or modeled by MassDOT). Only ${actualSrc} of ${this.data.massdotSegments.toLocaleString()} MassDOT source segments are actual counts; ${st.byDeriv['1'] ?? 0} OSM ways take their volume from one of those. Road-class defaults on ${st.defaulted.toLocaleString()} ways (estimated). Hour, weekday and month profiles: estimated.`;
  }

  /** vehicles per metre on edge e right now */
  private density(e: number, f: number) {
    return (this.edgeVol[e] * f) / 24 / (this.edgeSpeed[e] * 3600);
  }

  /** Candidate edges near (cx, cy) with unit-factor weights; the time factor is applied every update. */
  private refreshCandidates(cx: number, cy: number) {
    this.candidates = []; this.candW = [];
    let exp = 0;
    const R = this.radius;
    for (let gx = Math.floor((cx - R) / 200); gx <= Math.floor((cx + R) / 200); gx++)
      for (let gy = Math.floor((cy - R) / 200); gy <= Math.floor((cy + R) / 200); gy++)
        for (const e of this.grid.get(gx * 100003 + gy) || []) {
          const s = this.net.segs[this.net.edges[e].seg];
          const mx = (s.ax + s.bx) / 2, my = (s.ay + s.by) / 2;
          if (Math.hypot(mx - cx, my - cy) > R) continue;
          const w = this.density(e, 1) * s.len;
          exp += w;
          this.candidates.push(e);
          this.candW.push(w);
        }
    this.baseExpected = exp;
    for (let i = 1; i < this.candW.length; i++) this.candW[i] += this.candW[i - 1];
    this.candAt.set(cx, cy);
  }

  private spawn(): boolean {
    const tot = this.candW[this.candW.length - 1];
    if (!tot) return false;
    const r = this.random() * tot;
    const pl = this.player;
    let lo = 0, hi = this.candW.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.candW[mid] < r) lo = mid + 1; else hi = mid; }
    const e = this.candidates[lo];
    const s = this.net.segs[this.net.edges[e].seg];
    const d = this.random() * s.len;
    if (pl) { const [sx, sy] = this.net.edgePoint(e, d); if (Math.hypot(sx - pl.x, sy - pl.y) < 30) return false; }
    // keep spacing
    for (const a of this.agents) if (a.alive && a.e === e && Math.abs(a.d - d) < 8) return false;
    const road = this.roads[s.ri];
    const lanes = laneCenters(road, this.net.edges[e].fwd ? 1 : -1).length;
    if (!lanes) return false;
    const lane = Math.floor(this.random() * lanes);
    const pose = carPose(this.net,e,d,lane);
    if (!pose || this.buses.some(b => overlapsBus(pose,b) || busGap(pose,b) < 12)) return false;
    this.agents.push({ e, d, v: this.edgeSpeed[e] * 0.8, lane, col: Math.floor(this.random() * COLOURS.length), alive: true });
    return true;
  }

  /** count of vehicles near (x, y) within r (used as an obstacle by bike / drive modes) */
  near(x: number, y: number, r: number) {
    for (const a of this.agents) {
      if (!a.alive) continue;
      // test against the car where it is drawn (in its lane), as an oriented box
      if (a.x == null || Math.abs(a.x - x) > r + 4 || Math.abs(a.y! - y) > r + 4) continue;
      const dx = x - a.x, dy = y - a.y!;
      if (Math.abs(dx * a.hx! + dy * a.hy!) < 2.3 + r * .5 && Math.abs(dy * a.hx! - dx * a.hy!) < .92 + r * .4) return true;
    }
    return false;
  }

  /** Give a starting rider room: drop the simulated cars around (x, y). */
  clearAround(x: number, y: number, r: number) {
    this.agents = this.agents.filter((a) => Math.hypot((a.x ?? 1e9) - x, (a.y ?? 1e9) - y) > r);
  }

  clear() { this.agents = []; this.contact.count = this.mesh.count = this.detail.count = this.lights.count = this.tails.count = 0; }

  update(dt: number, cx: number, cy: number, visible: boolean) {
    if (!this.enabled || !visible) { this.contact.visible = this.mesh.visible = this.detail.visible = this.lights.visible = this.tails.visible = false; return; }
    this.contact.visible = this.mesh.visible = this.detail.visible = true;
    if (Math.hypot(cx - this.candAt.x, cy - this.candAt.y) > 120 || this.candidates.length === 0) this.refreshCandidates(cx, cy);
    // the hour / weekday / month factor applies every frame, so changing the time updates the count in place
    this.expected = this.baseExpected * this.factor();
    const target = Math.min(this.cap, Math.round(this.expected));
    // despawn far or dead agents
    this.agents = this.agents.filter((a) => {
      if (!a.alive) return false;
      const [px, py] = this.net.edgePoint(a.e, a.d);
      return Math.hypot(px - cx, py - cy) < this.radius * 1.15;
    });
    // spawn toward the target count (a few per frame)
    this.spawnAcc += dt * 400;
    let tries = 0;
    while (this.agents.length < target && this.spawnAcc >= 1 && tries++ < 60) { this.spawn(); this.spawnAcc -= 1; }
    if (this.agents.length >= target) this.spawnAcc = 0;
    // converge downward too (rush hour → night): retire the farthest cars first, quickly but not all in one frame
    if (this.agents.length > target) {
      const excess = this.agents.length - target;
      const n = Math.min(excess, Math.max(1, Math.ceil(dt * 400)));
      const d2 = (a: Agent) => { const [px, py] = this.net.edgePoint(a.e, a.d); return (px - cx) ** 2 + (py - cy) ** 2; };
      this.agents.sort((p, q) => d2(p) - d2(q));
      this.agents.length -= n;
    }

    // car following on each edge
    const byEdge = new Map<number, Agent[]>();
    for (const a of this.agents) { if (!byEdge.has(a.e)) byEdge.set(a.e, []); byEdge.get(a.e)!.push(a); }
    for (const list of byEdge.values()) list.sort((p, q) => q.d - p.d);
    for (const [e, list] of byEdge) {
      const len = this.net.segs[this.net.edges[e].seg].len;
      for (let i = 0; i < list.length; i++) {
        const a = list[i];
        let gap = Infinity;
        if (i > 0 && list[i - 1].lane === a.lane) gap = list[i - 1].d - a.d;
        else if (i > 1 && list[i - 2].lane === a.lane) gap = list[i - 2].d - a.d;
        if (gap === Infinity) gap = len - a.d + 30;
        if (this.player) {
          // yield to the player when it is in this car's path
          const [px, py, hx, hy] = this.net.edgePoint(a.e, a.d);
          const dx = this.player.x - px, dy = this.player.y - py;
          const along = dx * hx + dy * hy;
          if (along > 0 && along < 30) {
            const s = this.net.segs[this.net.edges[a.e].seg];
            const lat = dx * hy - dy * hx; // + is right of travel
            if (lat > -1.2 && lat < s.halfW + 0.5) gap = Math.min(gap, along - (this.player.car ? 9 : 4)); // leave room for the chase camera
          }
        }
        if (this.trains.length) {
          // yield to a crossing train: project the car into each train's frame
          const [px, py, hx, hy] = this.net.edgePoint(a.e, a.d);
          for (const t of this.trains) {
            const dx = px - t.x, dy = py - t.y;
            const u = dx * t.hx + dy * t.hy, w = dy * t.hx - dx * t.hy;
            const du = hx * t.hx + hy * t.hy, dw = hy * t.hx - hx * t.hy;
            if (Math.abs(dw) < .35 || Math.abs(w) < 3.6) continue;
            if (dw * w > 0) continue; // moving away from the track
            const tt = (Math.abs(w) - 3.6) / Math.abs(dw);
            if (tt > 30) continue;
            const uc = u + du * Math.abs(w) / Math.abs(dw);
            if (uc > -t.half - 2 && uc < t.half + 2 + 3 * Math.max(0, t.speed)) gap = Math.min(gap, tt + 6);
          }
        }
        if (this.buses.length) {
          const pose = carPose(this.net,a.e,a.d,a.lane);
          if (pose) for (const b of this.buses) gap = Math.min(gap,busGap(pose,b));
        }
        const vT = this.edgeSpeed[e] * (gap < 7 ? 0 : gap < 25 ? (gap - 7) / 18 : 1);
        a.v += THREE.MathUtils.clamp(vT - a.v, -6 * dt, 2.5 * dt);
        a.d += Math.max(0, a.v) * dt;
        while (a.alive && a.d >= this.net.segs[this.net.edges[a.e].seg].len) {
          a.d -= this.net.segs[this.net.edges[a.e].seg].len;
          const ne = this.net.nextEdge(a.e, this.random(), (o) => 0.2 + Math.sqrt(this.edgeVol[o] / 1000));
          if (ne < 0) { a.alive = false; break; }
          a.e = ne;
          const newRoad = this.roads[this.net.segs[this.net.edges[ne].seg].ri];
          const newLanes = laneCenters(newRoad, this.net.edges[ne].fwd ? 1 : -1).length;
          if (!newLanes) { a.alive = false; break; }
          a.lane = Math.min(a.lane, newLanes - 1);
        }
      }
    }

    // Short links have separate following queues. Resolve overlapping vehicle
    // footprints where those links join, preserving the earlier vehicle.
    const nearby:Agent[]=[];
    // write instances
    const col = new THREE.Color();
    this.lightsOn = ENV.uNight.value > 0.35 || ENV.uWet.value > 0.3 || ENV.uSnow.value > 0.3;
    let n = 0;
    for (const a of this.agents) {
      if (!a.alive || n >= 1200) continue;
      const pose = carPose(this.net,a.e,a.d,a.lane);
      if (!pose || this.buses.some(b=>overlapsBus(pose,b))) { a.alive = false; continue; }
      const {x,y,hx,hy} = pose;
      if(Math.abs(x-cx)<125 && Math.abs(y-cy)<125){
        if(nearby.some(b=>{
          const dx=x-b.x!,dy=y-b.y!;
          if(Math.abs(dx)>5.4 || Math.abs(dy)>5.4) return false;
          const dot=Math.abs(hx*b.hx!+hy*b.hy!), cross=Math.abs(hx*b.hy!-hy*b.hx!);
          const l=2.43*(1+dot)+cross, w=1+dot+2.43*cross;
          return Math.abs(dx*hx+dy*hy)<l && Math.abs(dx*hy-dy*hx)<w &&
            Math.abs(dx*b.hx!+dy*b.hy!)<l && Math.abs(dx*b.hy!-dy*b.hx!)<w;
        })) {a.alive=false;continue;}
        nearby.push(a);
      }
      if (this.trains.length) {
        let hit = false;
        for (const t of this.trains) {
          const dx = x - t.x, dy = y - t.y;
          const u = dx * t.hx + dy * t.hy, w = dy * t.hx - dx * t.hy;
          const dot = Math.abs(hx * t.hx + hy * t.hy), cross = Math.abs(hy * t.hx - hx * t.hy);
          const Eu = 2.3 * dot + .95 * cross, Ew = 2.3 * cross + .95 * dot;
          if (Math.abs(w) < 1.15 + Ew && Math.abs(u) < t.half + Eu) { hit = true; break; }
        }
        if (hit) { a.alive = false; continue; }
      }
      a.x = x; a.y = y; a.hx = hx; a.hy = hy;
      // streets are draped 0.3 m above the terrain; near the viewer rest the car on the drawn triangles
      const close = this.surface && this.player && Math.abs(x - cx) < 90 && Math.abs(y - cy) < 90;
      this.p.set(x, close ? this.surface!(x, y, 0.3) : this.ground(x, y) + 0.3, -y);
      const grade=(this.ground(x+hx,y+hy)-this.ground(x-hx,y-hy))*.5;
      const bank=(this.ground(x-hy,y+hx)-this.ground(x+hy,y-hx))*.5;
      this.q.setFromEuler(new THREE.Euler(-Math.atan(grade), Math.atan2(hx,-hy), Math.atan(bank),'YXZ'));
      // Higher beltline and longer wheelbase for the crossover variant.
      if (a.col%3===1) this.s.set(1.07,1.115,1.08);
      else this.s.set(1,1,1);
      this.m4.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(n, this.m4);
      this.mesh.setColorAt(n, col.set(COLOURS[a.col]));
      this.detail.setMatrixAt(n, this.m4);
      this.lights.setMatrixAt(n, this.m4);
      this.tails.setMatrixAt(n, this.m4);
      n++;
    }
    this.contact.count = this.mesh.count = this.detail.count = n;
    this.lights.count = this.tails.count = n;
    (this.lights.material as THREE.MeshBasicMaterial).color.setScalar(this.lightsOn ? 3 : .87);
    (this.tails.material as THREE.MeshBasicMaterial).color.setRGB(this.lightsOn ? 2.2 : .56,.018,.008);
    this.lights.visible = this.tails.visible = true;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.detail.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.lights.instanceMatrix.needsUpdate = true;
    this.tails.instanceMatrix.needsUpdate = true;
  }

  stats() {
    return { shown: this.mesh.count, alive: this.agents.length, expected: Math.round(this.baseExpected * this.factor()), cap: this.cap, factor: this.factor() };
  }
}

/** Point-in-footprint test (outer rings), for keeping riders out of the station buildings. */
function insideBuilding(buildings:()=>Array<{rings:number[][]}>|undefined) {
  let source:unknown, boxes:{c:number[],x0:number,x1:number,y0:number,y1:number}[]=[];
  return (x:number,y:number)=>{
    const list=buildings();
    if(list!==source) {
      source=list;
      boxes=(list??[]).map(({rings:[c]})=>{
        const b={c,x0:Infinity,x1:-Infinity,y0:Infinity,y1:-Infinity};
        for(let i=0;i<c.length;i+=2) {
          b.x0=Math.min(b.x0,c[i]); b.x1=Math.max(b.x1,c[i]); b.y0=Math.min(b.y0,c[i+1]); b.y1=Math.max(b.y1,c[i+1]);
        }
        return b;
      });
    }
    return boxes.some(({c,x0,x1,y0,y1})=>{
      if(x<x0||x>x1||y<y0||y>y1) return false;
      let inside=false;
      for(let i=0,j=c.length-2;i<c.length;j=i,i+=2)
        if((c[i+1]>y)!==(c[j+1]>y) && x<(c[j]-c[i])*(y-c[i+1])/(c[j+1]-c[i+1])+c[i]) inside=!inside;
      return inside;
    });
  };
}

// Illustrative transit vehicles. Route 66 buses follow the baked timetable on
// the right side of the road; Green Line C/D trolleys are animated from the
// same timetable (see trolley.ts and bus.ts). Live MBTA positions are passed
// into group.userData.schedule and replace the scheduled vehicles.
export function transitVehicles(ground:Ground,world?:{transit?:{platforms?:Array<{id:string;name?:string;c:number[]}>};buildings?:Array<{rings:number[][]}>}) {
  const group=new THREE.Group();
  const bus=buses(ground);
  group.add(bus.group);
  const rail=trolleys(ground);
  group.add(rail.group);
  const passengers=createPassengerBatch(group as unknown as THREE.Scene);
  const boarding=new TransitBoarding(group as unknown as THREE.Scene,passengers,(x,y,minLift)=>ground(x,y)+(minLift??0),insideBuilding(()=>world?.buildings));
  group.userData.trains=rail.boxes;
  group.userData.buses=bus.boxes;
  group.userData.passengers=passengers;
  group.userData.boarding=boarding;
  group.userData.transitDwells=()=>boarding.snapshotsReadonly();
  group.userData.trolleyStates=()=>rail.doorSnapshots;
  group.userData.boardingCount=()=>boarding.boardingCount();
  group.userData.trolleyReady=()=>rail.ready();
  group.userData.busReady=()=>bus.ready();
  group.userData.busStates=()=>bus.doorSnapshots;
  group.userData.setSurface=(surface:(x:number,y:number,minLift?:number)=>number)=>boarding.setSurface(surface);
  group.userData.setQuality=(low:boolean)=>boarding.setQuality(low);

  let elapsed=0,last=-1;
  group.userData.schedule=(data:Service,day:number,minute:number,dt:number,eye:THREE.Vector3|null,tripTime?:number,live?:LiveVehicle[]|null,seek=false,quality='high',onboard=false)=>{
    elapsed=seek||last!==minute?0:elapsed+dt;last=minute;
    const now=tripTime??(minute*60+elapsed);
    bus.begin();
    rail.begin();
    boarding.begin();
    boarding.setQuality(quality==='low');
    boarding.setVisibility(quality==='low'?55:85);
    const place = (r: Route, runIndex: number, stop: number, timing: DoorTiming,
      x: number, y: number, draw: (hidden: boolean) => void, liveId?: string) => {
      const isBus = r.line === '66';
      const states = isBus ? bus.doorSnapshots : rail.doorSnapshots;
      const before = states.length;
      draw(onboard && !!eye && Math.hypot(eye.x-x, eye.z+y) < (isBus ? 20 : 1.5));
      // A hidden, overlapping or capacity-limited vehicle emitted no new pose.
      if (!timing.active || states.length === before) return;
      const matrix = isBus ? bus.pose.clone() : rail.sectionMatrices.at(-2)!;
      const rearMatrix = isBus ? matrix : rail.sectionMatrices.at(-1)!;
      const spec = isBus ? BUS_DOORS : TROLLEY_DOORS;
      const { side, direction } = states[before];
      const vehicle: BoardingVehicle = {
        kind: isBus ? 'bus' : 'trolley', route:r, routeIndex:data.routes.indexOf(r), runIndex,
        stopIndex:stop, stopName:r.stops[stop] ?? '', ...timing, vehicleMatrix:matrix, rearMatrix,
        frontAnchor:doorAnchor(matrix, spec.centers[isBus ? 0 : 1], side, spec, isBus),
        rearAnchor:doorAnchor(rearMatrix, spec.centers[1], isBus ? side : -side, spec, isBus),
        side, line:r.line, direction, liveId,
      };
      boarding.add(vehicle,eye);
    };
    for (const v of live ?? []) {
      const r = data.routes[v.routeIndex];
      if (!r) continue;
      // Hold open after one exchange until this vehicle leaves STOPPED_AT.
      const duration = dwellOf(r);
      const timing = doorTiming(v.stoppedAt >= 0 ? Math.max(1.1, duration - v.dwellElapsed) : 0, duration);
      place(r, -1, v.stoppedAt, timing, v.x, v.y, hidden => {
        if (r.line === '66') bus.placeAt(r,v.d,v.row,hidden,v.speed,-1,v.stoppedAt,timing.open,timing.active);
        else rail.placeLive(r,v.d,v.row,1,hidden,v.speed,-1,v.stoppedAt,timing.open,timing.active,world);
      }, v.id);
    }
    for (const r of data.routes) {
      if (live && r.line !== 'Green-D') continue;
      for (const [runIndex,run] of r.runs.entries()) {
        if (run[0] > now+dwellOf(r)) break;
        if (!(run[2] & (1<<day)) || run[0]+times(r,run).at(-1)! < now) continue;
        const p = position(r,run,now);
        place(r, runIndex, p.i, doorTiming(p.dwell,dwellOf(r)), p.x, p.y, hidden => {
          if (r.line === '66') bus.place(r,run,now,hidden,runIndex);
          else rail.place(r,run,now,hidden,runIndex,world);
        });
      }
    }
    bus.end();
    rail.end();
    boarding.end(eye,dt,seek);
  };
  return group;
}
