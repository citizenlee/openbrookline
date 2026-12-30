import * as T from 'three';
import type { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { loadNews, type NewsItem, type World } from './data';
import { crownEnvelope } from './trees';
import excluded from './pierceRoofs.json';
import { makeOwl } from './owlModel';
import {
  Flight,
  approach,
  glidePoint, inbound, launchDistance, launchTime, launchPoint, cruiseSpeed, circlePoint, flarePoint,
  order,
  resolvePerch,
  roofIndex,
  signObstacles,
  fallback,
  distance,
  type Habitat,
  type Perch,
  type Position,
} from './owlFlight';
import type { RoadNet } from './roadnet';
const phases = ['PERCHED', 'TAKEOFF', 'CRUISE', 'CIRCLE', 'APPROACH', 'LANDING'] as const;
type Phase = (typeof phases)[number];
type Context = Pick<Habitat, 'ground' | 'fp' | 'layer'> & {
  scene: T.Scene;
  camera: T.PerspectiveCamera;
  controls: MapControls;
  world: World;
  roadNet: RoadNet;
  street: () => boolean;
  atlas: () => void;
  cancel: () => void;
  changed: () => void;
  signs: () => readonly { site: { x: number; y: number }; sprite: T.Sprite; btn: HTMLElement }[];
};
const rad = Math.PI / 180,
  clamp = T.MathUtils.clamp,
  lerp = T.MathUtils.lerp;
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
}
function icon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const [x, y, r, color] of [
    [12, 12, 11, '#96765b'],
    [8, 11, 5.5, '#eee5d5'],
    [16, 11, 5.5, '#eee5d5'],
    [8, 11, 2.6, '#201712'],
    [16, 11, 2.6, '#201712'],
    [12, 16, 1.8, '#edb64d'],
  ] as const) {
    const c = document.createElementNS(svg.namespaceURI, 'circle');
    for (const [k, v] of Object.entries({ cx: x, cy: y, r, fill: color })) c.setAttribute(k, String(v));
    svg.append(c);
  }
  return svg;
}
function makeSnag() {
  const wood = new T.CylinderGeometry(0.16, 0.16, 6.5, 16, 12);
  const points = wood.getAttribute('position'),
    colors = [];
  const color = new T.Color();
  for (let i = 0; i < points.count; i++) {
    const x = points.getX(i),
      z = points.getZ(i),
      y = points.getY(i);
    const grain = Math.sin(Math.atan2(z, x) * 7 + y * 0.4);
    color.setHex(0x907b68).multiplyScalar(0.88 + 0.16 * grain + 0.08 * Math.sin(y * 14 + grain));
    colors.push(color.r, color.g, color.b);
  }
  wood.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  return new T.Mesh(wood, new T.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
}
export class NewsOwl {
  private ctx: Context;
  private habitat: Habitat;
  private roof: ReturnType<typeof roofIndex>;
  private bird = makeOwl();
  private snag = makeSnag();
  private pill = document.querySelector<HTMLButtonElement>('#owl-pill')!;
  private card = document.querySelector<HTMLElement>('#owl-card')!;
  private tag = document.querySelector<HTMLButtonElement>('#owl-tag')!;
  private announce = node('span', '');
  private label = node('span', '');
  private bearing = node('div', '');
  private returnTo: HTMLElement | null = null;
  private announced = new Set<string>();
  private stories: NewsItem[] = [];
  private stops: Perch[] = [];
  private index = 0;
  private phase: Phase = 'PERCHED';
  private elapsed = 0;
  private time = 0;
  private speed = 0;
  private shortcut = false;
  private transfer?: { start: T.Vector3; end: T.Vector3; offset: T.Vector3; t: number; follow: boolean };
  private heading = 0;
  private fold = 1;
  private from!: Perch;
  private dest!: Perch;
  private path!: Flight;
  private ring!: ReturnType<typeof approach>;
  private pos: Position = { x: 0, y: 0, z: 0 };
  private ahead = { ...this.pos };
  private visible = true;
  private frozen = false;
  private manual: number | null = null;
  private following = false;
  private restore?: () => void;
  private delta = new T.Vector3();
  private centre = new T.Vector3();
  private screen = new T.Vector3();
  private near = false;
  private lastLabel = '';
  private lastStreet = false;
  private lastBearing = 0;
  private tx = -1000;
  private ty = -1000;
  private timings = new Float64Array(101);
  private frames = 0;
  private reduced = matchMedia('(prefers-reduced-motion: reduce)');
  constructor(ctx: Context) {
    this.ctx = ctx;
    this.roof = roofIndex(ctx.world.buildings);
    const trees = ctx.world.trees.map((t, i) => ({ x: t.x, y: t.y, ...crownEnvelope(t, i) }));
    const grid = new Map<number, typeof trees>();
    for (const t of trees)
      for (let i = Math.floor((t.x - t.r) / 20); i <= Math.floor((t.x + t.r) / 20); i++)
        for (let j = Math.floor((t.y - t.r) / 20); j <= Math.floor((t.y + t.r) / 20); j++) {
          const key = i * 10000 + j;
          if (!grid.has(key)) grid.set(key, []);
          grid.get(key)!.push(t);
        }
    this.habitat = {
      ...ctx,
      excluded: new Set(Object.keys(excluded).map((k) => 'bldg-' + k)),
      street: (x, y, r) => {
        const n = ctx.roadNet.nearest(x, y, r, (s) => ctx.world.roads[s.ri].kind === 'road');
        return n ? [(n.px - x) / (n.dist || 1), (n.py - y) / (n.dist || 1), n.dist] : null;
      },
      signs: signObstacles(ctx.layer),
      crown: (x, y, radius = 0) => {
        let z = -Infinity;
        for (let i = Math.floor((x - radius) / 20); i <= Math.floor((x + radius) / 20); i++)
          for (let j = Math.floor((y - radius) / 20); j <= Math.floor((y + radius) / 20); j++)
            for (const t of grid.get(i * 10000 + j) ?? [])
              if ((x - t.x) ** 2 + (y - t.y) ** 2 <= (t.r + radius) ** 2) z = Math.max(z, t.z);
        return z;
      },
    };
    this.bird.root.name = 'News Owl';
    this.snag.name = 'Illustrative wooden snag';
    this.bird.root.visible = this.snag.visible = false;
    ctx.scene.add(this.bird.root, this.snag);
    this.pill.append(icon(), this.label);
    this.tag.append(icon());
    this.tag.setAttribute('aria-label', 'Open News Owl');
    this.announce.className = 'owl-live';
    this.announce.setAttribute('aria-live', 'polite');
    document.body.append(this.announce);
    this.pill.onclick = this.tag.onclick = (e) => {
      this.open(!e.detail);
      if (e.detail && ctx.street()) (e.currentTarget as HTMLElement).blur();
    };
    this.card.tabIndex = -1;
    void loadNews()
      .then((doc) => {
        this.stories = order(doc?.items ?? []);
        this.stops = (this.stories.length ? this.stories : fallback).map((p) => resolvePerch(p, this.habitat));
        this.go(0, true);
        ctx.changed();
      })
      .catch((e) => console.warn('News Owl unavailable', e));
  }
  private plan(a: Perch, b: Perch) {
    this.from = a;
    this.dest = b;
    const sign = this.ctx
      .signs()
      .some((s) => s.sprite.visible && s.sprite.material.opacity > 0 && distance(s.site, b) < 22);
    const r = (this.ring = approach(b, !!sign, this.roof, this.habitat.crown, this.ctx.ground, a));
    this.path = inbound(a, b, r, parseInt(this.stories[this.index]?.id.slice(-4) ?? '1', 16), this.ctx.ground, this.roof);
  }
  private go(i: number, instant = false) {
    if (!Number.isInteger(i) || !this.stops[i]) return false;
    const a = this.dest ?? this.stops[i];
    this.shortcut = false;
    this.transfer = undefined;
    this.index = i;
    const cut = instant || this.reduced.matches;
    if (cut) {
      this.plan(this.stops[i], this.stops[(i + 1) % this.stops.length]);
      this.phase = 'PERCHED';
      this.heading = this.from.heading;
      this.elapsed = 0;
      this.time = 0;
    } else {
      const start = this.phase === 'PERCHED' ? this.from : { ...a, ...this.pos, heading: this.heading, type: 'air' };
      this.plan(start, this.stops[i]);
      this.phase = 'TAKEOFF';
      this.elapsed = 0;
      if (this.path.length > 250) {
        this.shortcut = true;
        if (!this.ctx.street()) {
          const { camera, controls } = this.ctx;
          const follow = this.following;
          if (!this.cameraActive()) this.captureControls();
          this.ctx.cancel();
          this.path.sample(this.path.length - 220, this.ahead);
          const end = new T.Vector3(this.ahead.x, this.ahead.z, -this.ahead.y);
          const offset = camera.position.clone().sub(controls.target);
          this.transfer = { start: controls.target.clone(), end, offset, t: 0, follow };
        }
      }
    }
    this.place(0);
    this.render();
    return true;
  }
  private duration() {
    switch (this.phase) {
      case 'PERCHED':
        return 16;
      case 'TAKEOFF':
        return launchTime(this.path.length);
      case 'CRUISE':
        return this.path.length;
      case 'CIRCLE':
        return (this.ring.radius * this.ring.arc) / 12;
      case 'APPROACH':
        return 4;
      case 'LANDING':
        return 1.8;
    }
  }
  private step(dt: number) {
    if (this.shortcut && !this.onScreen()) {
      this.shortcut = false;
      this.phase = 'CRUISE';
      this.elapsed = this.path.length - 220;
    }
    if (this.phase === 'CRUISE' && this.path.length - this.elapsed <= 220) this.shortcut = false;
    if (
      this.phase === 'PERCHED' &&
      (this.reduced.matches ||
        !this.card.hidden ||
        (this.ctx.street() && this.ctx.camera.position.distanceTo(this.bird.root.position) < 60))
    )
      return;
    if (this.phase === 'CRUISE') {
      const l = this.path.length;
      this.speed = cruiseSpeed(l, this.elapsed);
      this.elapsed += this.speed * dt;
    } else this.elapsed += dt;
    if (this.elapsed < this.duration()) return;
    const remaining = (this.elapsed - this.duration()) / (this.phase === 'CRUISE' ? this.speed : 1);
    if (this.phase === 'PERCHED') {
      this.index = (this.index + 1) % this.stops.length;
      this.plan(this.from, this.stops[this.index]);
    } else if (this.phase === 'LANDING') {
      this.from = this.dest;
    }
    const launch = this.phase === 'TAKEOFF';
    if (this.phase === 'CRUISE') this.shortcut = false;
    this.phase = phases[(phases.indexOf(this.phase) + 1) % phases.length];
    this.elapsed = launch ? launchDistance(this.path.length) : 0;
    this.render();
    if (remaining > 0) this.step(remaining);
  }
  private place(dt: number) {
    const { phase, from: a, dest: b, pos: p, ring: r, path: f } = this,
      t = clamp(this.elapsed / (this.duration() || 1), 0, 1);
    let heading = a.heading,
      flare = 0,
      bank = 0;
    const old = p.z,
      oldX = p.x,
      oldY = p.y;
    this.fold = 0;
    switch (phase) {
      case 'PERCHED':
        p.x = a.x;
        p.y = a.y;
        p.z = a.z;
        this.fold = 1;
        this.speed = 0;
        break;
      case 'TAKEOFF':
        this.fold = a.type === 'air' ? 0 : Math.max(0, 1 - this.elapsed / 0.7);
        f.sample(launchPoint(f, a, t, p) + 1, this.ahead);
        heading = Math.atan2(this.ahead.x - p.x, this.ahead.y - p.y);
        break;
      case 'CRUISE':
        f.sample(this.elapsed, p);
        f.sample(Math.min(f.length, this.elapsed + 1), this.ahead);
        heading = Math.atan2(this.ahead.x - p.x, this.ahead.y - p.y);
        if (dt && this.speed > 0) {
          const turn = Math.atan2(Math.sin(heading - this.heading), Math.cos(heading - this.heading));
          bank = clamp(-Math.atan((this.speed * turn * 8) / 9.81), -32 * rad, 32 * rad);
        }
        break;
      case 'CIRCLE': {
        heading = circlePoint(b, r, f, t, p);
        this.speed = 12;
        bank =
          -r.direction * Math.min(32 * rad, Math.atan(144 / (9.81 * r.radius))) *
          Math.sin((Math.PI * Math.min(1, t * 8)) / 2) *
          Math.min(1, (1 - t) * 8);
        break;
      }
      case 'APPROACH': {
        heading = glidePoint(b, r, t, p);
        break;
      }
      case 'LANDING': {
        const u = clamp(this.elapsed / 1.1, 0, 1);
        flarePoint(b, r, u, p);
        this.fold = clamp((this.elapsed - 1.1) / 0.7, 0, 1);
        flare = u * (1 - this.fold);
        const incoming = r.angle + Math.PI;
        heading = incoming + Math.atan2(Math.sin(b.heading - incoming), Math.cos(b.heading - incoming)) * u;
        break;
      }
    }
    if (dt && phase !== 'CRUISE') this.speed = Math.hypot(p.x - oldX, p.y - oldY, p.z - old) / dt;
    this.heading +=
      Math.atan2(Math.sin(heading - this.heading), Math.cos(heading - this.heading)) * (dt ? 1 - Math.exp(-8 * dt) : 1);
    const root = this.bird.root,
      cam = this.ctx.camera.position;
    root.position.set(p.x, p.z, -p.y);
    root.rotation.y = Math.PI - this.heading;
    const d = cam.distanceTo(root.position);
    root.scale.setScalar(lerp(root.scale.x, clamp(d / 55, 2.4, 7), dt ? 1 - Math.exp(-4 * dt) : 1));
    this.centre.copy(root.position);
    this.centre.y += 0.29 * root.scale.x;
    this.bird.pose(
      this.time,
      this.fold,
      flare,
      bank,
      dt ? (p.z - old) / dt : 0,
      this.manual,
      (phase === 'PERCHED' || phase === 'TAKEOFF' ? a : b).slope ?? 0,
      d < 25 ? Math.atan2(cam.x - p.x, cam.z + p.y) - root.rotation.y : null,
    );
    root.visible = this.visible;
    const post = phase === 'PERCHED' || phase === 'TAKEOFF' ? a : b;
    this.snag.visible = this.visible && post.type === 'snag' && (phase !== 'CRUISE' || distance(p, post) < 250);
    this.snag.position.set(post.x, post.z - 3.25, -post.y);
  }
  // Conservative local bounds include the tail and the full wing stroke.
  screenBox() {
    if (!this.visible || !this.stops.length) return;
    const { camera } = this.ctx, root = this.bird.root;
    root.updateMatrixWorld();
    const span = this.fold === 1 ? 0.48 : 0.95;
    const box = new T.Box3(new T.Vector3(-span, 0.29 - span, -span), new T.Vector3(span, 0.29 + span, span));
    const view = new T.Matrix4().multiplyMatrices(camera.matrixWorldInverse, root.matrixWorld);
    box.applyMatrix4(view);
    if (box.min.z >= -camera.near) return;
    box.max.z = Math.min(box.max.z, -camera.near);
    box.applyMatrix4(camera.projectionMatrix);
    const { min, max } = box;
    if (min.x > 1 || max.x < -1 || min.y > 1 || max.y < -1 || min.z > 1) return;
    return {
      left: (1 + min.x) * innerWidth / 2, right: (1 + max.x) * innerWidth / 2,
      top: (1 - max.y) * innerHeight / 2, bottom: (1 - min.y) * innerHeight / 2,
    };
  }
  private onScreen() {
    const q = this.screen.copy(this.centre).project(this.ctx.camera);
    return Math.abs(q.x) < 1 && Math.abs(q.y) < 1 && Math.abs(q.z) < 1;
  }
  update(dt: number) {
    if (!this.visible || !this.stops.length) return;
    const start = performance.now();
    if (!this.frozen) {
      this.time += dt;
      this.step(dt);
      this.place(dt);
    }
    const street = this.ctx.street(),
      d = this.ctx.camera.position.distanceTo(this.bird.root.position),
      item = this.stories[this.index];
    if (street !== this.lastStreet) {
      this.lastStreet = street;
      this.render();
    }
    this.near = street && d < (this.near ? 60 : 45);
    const label =
      this.near && item
        ? 'Owl nearby: ' + item.title + ' · O to read'
        : 'News Owl · ' + (item ? this.stories.length + ' stories' : 'on patrol');
    if (label !== this.lastLabel) {
      this.label.textContent = this.lastLabel = label;
      if (this.near && item && !this.announced.has(item.id)) {
        this.announced.add(item.id);
        this.announce.textContent = label;
      }
    }
    if (this.pill.hidden === this.card.hidden) this.pill.hidden = !this.card.hidden;
    if (street && !this.card.hidden && start - this.lastBearing > 250) {
      this.lastBearing = start;
      const c = this.ctx.camera.position;
      this.bearing.textContent =
        Math.round(d) + ' m · ' + Math.round((Math.atan2(this.pos.x - c.x, this.pos.y + c.z) / rad + 360) % 360) + '°';
    }
    this.timings[this.frames++ % 101] = performance.now() - start;
  }
  // Called after camera and sign scales have been updated for this frame.
  updateTag() {
    if (!this.visible || !this.stops.length) return;
    const start = performance.now();
    this.positionTag();
    this.timings[(this.frames + 100) % 101] += performance.now() - start;
  }
  private positionTag() {
    const street = this.ctx.street(), d = this.ctx.camera.position.distanceTo(this.bird.root.position);
    const hideTag = street || d < 90 || !this.onScreen();
    if (this.tag.hidden !== hideTag) this.tag.hidden = hideTag;
    if (!this.tag.hidden) {
      const x = clamp(Math.round(((1 + this.screen.x) * innerWidth) / 2), 14, innerWidth - 14);
      const desired = clamp(Math.round(((1 - this.screen.y) * innerHeight) / 2) - 30, 14, innerHeight - 14);
      const camera = this.ctx.camera, blocked: [number, number][] = [];
      for (const { sprite } of this.ctx.signs()) {
        if (!sprite.visible || !sprite.parent?.visible || !sprite.material.opacity) continue;
        const base = this.screen.copy(sprite.position).applyMatrix4(camera.matrixWorldInverse);
        if (base.z >= -camera.near || base.z < -camera.far) continue;
        const pixels = -innerHeight * camera.projectionMatrix.elements[5] / (2 * base.z);
        base.applyMatrix4(camera.projectionMatrix);
        const cx = (1 + base.x) * innerWidth / 2, bottom = (1 - base.y) * innerHeight / 2;
        if (Math.abs(cx - x) < sprite.scale.x * pixels / 2 + 19)
          blocked.push([Math.floor(bottom - sprite.scale.y * pixels) - 19, Math.ceil(bottom) + 19]);
      }
      // The nearest free centre is either the preferred point or an interval boundary.
      let y = NaN;
      for (const candidate of [desired, ...blocked.flat()]) {
        if (candidate < 14 || candidate > innerHeight - 14 || blocked.some(([a,b]) => candidate > a && candidate < b)) continue;
        if (!Number.isFinite(y) || Math.abs(candidate - desired) < Math.abs(y - desired)) y = candidate;
      }
      if (!Number.isFinite(y)) { this.tag.hidden = true; return; }
      if (x !== this.tx || y !== this.ty) {
        this.tx = x;
        this.ty = y;
        this.tag.style.transform = 'translate(' + (x - 14) + 'px,' + (y - 14) + 'px)';
      }
    }
  }
  pick(ray: T.Ray, hit: number, ground: number) {
    if (!this.visible || !this.stops.length) return false;
    const d = this.centre.distanceTo(ray.origin),
      px = document.body.classList.contains('touch') ? 30 : 22;
    const r = Math.max(
      0.75 * this.bird.root.scale.x,
      (2 * d * Math.tan((this.ctx.camera.fov * rad) / 2) * px) / innerHeight,
    );
    const point = ray.intersectSphere(new T.Sphere(this.centre, r), new T.Vector3());
    if (!point || point.distanceTo(ray.origin) >= Math.min(hit + 1, ground)) return false;
    this.open();
    return true;
  }
  private render() {
    if (this.card.hidden) return;
    const card = this.card,
      item = this.stories[this.index],
      n = this.stories.length;
    card.replaceChildren();
    const button = (name: string, action: () => void) => {
      const b = node('button', name);
      b.type = 'button';
      b.onclick = (e) => {
        action();
        if (e.detail && this.ctx.street()) b.blur();
      };
      return b;
    };
    const close = button('×', () => this.close());
    close.setAttribute('aria-label', 'Close News Owl');
    card.append(close, node('strong', 'NEWS OWL' + (item ? ' · ' + (this.index + 1) + ' OF ' + n : '')));
    const nav = node('nav', '');
    if (item) {
      const date = new Date(item.date + 'T12:00:00Z').toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      });
      card.append(
        node('h2', item.title),
        node('div', item.source + ' · ' + date),
        node('p', '⌖ ' + (['street', 'neighborhood'].includes(item.kind) ? 'near ' : '') + item.place),
        node('small', 'Location matched from headline or feed summary'),
      );
      const link = node('a', 'Read article ↗');
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.href = item.url;
      card.append(link);
      nav.append(
        button('‹ Prev', () => this.go((this.index + n - 1) % n)),
        button('Next ›', () => this.go((this.index + 1) % n)),
      );
    } else card.append(node('p', 'No local headlines loaded right now. The owl is patrolling Corey Hill.'));
    if (this.phase !== 'PERCHED') card.append(node('p', 'On the way'));
    if (this.ctx.street()) card.append(this.bearing);
    nav.append(
      button(this.ctx.street() ? 'Watch from above' : this.following ? 'Stop following' : 'Follow owl', () =>
        this.follow(!this.following),
      ),
    );
    card.append(nav);
  }
  open(key = false) {
    if (!this.visible || !this.stops.length) return;
    if (key && !this.ctx.street()) this.returnTo = document.activeElement as HTMLElement;
    this.card.hidden = false;
    this.pill.hidden = true;
    this.render();
    if (key && !this.ctx.street()) this.card.focus();
  }
  close() {
    this.card.hidden = true;
    this.pill.hidden = !this.visible || !this.stops.length;
    if (this.returnTo === document.body) this.pill.focus();
    else this.returnTo?.focus();
    this.returnTo = null;
  }
  toggle() {
    if (this.card.hidden) this.open(true);
    else this.close();
  }
  escape() {
    if (this.card.hidden && !this.cameraActive()) return false;
    this.close();
    this.stopFollow();
    return true;
  }
  setVisible(on: boolean) {
    this.visible = on;
    this.bird.root.visible = on && !!this.stops.length;
    if (!on) {
      this.stopFollow();
      this.close();
      this.snag.visible = false;
      this.tag.hidden = true;
    } else if (this.stops.length) this.place(0);
  }
  cameraActive() {
    return !!this.restore;
  }
  stopFollow() {
    this.transfer = undefined;
    this.restore?.();
    this.restore = undefined;
    this.following = false;
    this.render();
  }
  private follow(on: boolean) {
    if (!on) {
      this.stopFollow();
      return;
    }
    if (this.ctx.street()) this.ctx.atlas();
    this.view(28, this.phase === 'PERCHED' ? 35 : 145, 18);
    this.following = true;
    this.render();
  }
  private captureControls() {
    const c = this.ctx.controls;
    if (!this.restore) {
      const { enablePan, zoomToCursor, minDistance, maxPolarAngle } = c,
        left = c.mouseButtons.LEFT,
        one = c.touches.ONE;
      this.restore = () => {
        Object.assign(c, { enablePan, zoomToCursor, minDistance, maxPolarAngle });
        c.mouseButtons.LEFT = left;
        c.touches.ONE = one;
      };
    }
    c.enablePan = c.zoomToCursor = false;
    c.minDistance = 3;
    c.maxPolarAngle = Math.PI - 0.01;
    c.mouseButtons.LEFT = T.MOUSE.ROTATE;
    c.touches.ONE = T.TOUCH.ROTATE;
  }
  private view(d: number, az: number, el: number) {
    if (!this.stops.length || !this.visible) return;
    this.transfer = undefined;
    const { camera, controls: c } = this.ctx;
    this.ctx.cancel();
    this.captureControls();
    const angle = Math.PI - this.heading + az * rad;
    this.bird.root.scale.setScalar(clamp(d / 55, 2.4, 7));
    this.centre.copy(this.bird.root.position);
    this.centre.y += 0.29 * this.bird.root.scale.x;
    c.target.copy(this.centre);
    camera.position.setFromSphericalCoords(d, Math.PI / 2 - el * rad, angle).add(c.target);
    this.updateCamera(0);
    if (this.frozen) this.place(0);
  }
  updateCamera(dt: number) {
    const { camera, controls, ground } = this.ctx;
    if (this.transfer) {
      const hop = this.transfer;
      hop.t = Math.min(1, hop.t + dt / 1.7);
      const k = hop.t * hop.t * (3 - 2 * hop.t);
      controls.target.lerpVectors(hop.start, hop.end, k);
      camera.position
        .copy(hop.offset)
        .setLength(lerp(hop.offset.length(), hop.follow ? 28 : 110, k))
        .add(controls.target);
      camera.position.y += Math.sin(k * Math.PI) * Math.min(300, hop.start.distanceTo(hop.end) * 0.2);
      if (hop.t === 1) {
        this.transfer = undefined;
        if (!hop.follow) this.stopFollow();
      }
    } else if (this.following) {
      this.delta.subVectors(this.centre, controls.target).multiplyScalar(1 - Math.exp(-10 * dt));
      camera.position.add(this.delta);
      controls.target.add(this.delta);
    }
    camera.position.y = Math.max(camera.position.y, ground(camera.position.x, -camera.position.z) + 2.5);
    controls.update();
  }
  api = {
    screenBox: () => this.screenBox(),
    ready: () => !!this.stops.length,
    stories: () => this.stories.slice(),
    state: () => ({
      phase: this.phase,
      storyIndex: this.index,
      stories: this.stories.length,
      ...this.pos,
      scale: this.bird.root.scale.x,
      heading: this.heading,
      speed: this.speed,
      wingFold: this.fold,
      following: this.following,
      cardOpen: !this.card.hidden,
      perch:
        this.phase === 'PERCHED'
          ? {
              type: this.from.type,
              buildingId: this.from.buildingId,
              surfaceZ: this.from.z,
              footGap: this.bird.root.position.y - this.from.z,
            }
          : null,
    }),
    goTo: (i: number, opts?: { instant?: boolean }) => this.go(i, opts?.instant),
    perchAt: (x: number, y: number) => {
      if (!Number.isFinite(x + y) || !this.stops.length) return false;
      this.plan(resolvePerch({ x, y }, this.habitat), this.stops[this.index]);
      this.phase = 'PERCHED';
      this.elapsed = 0;
      this.time = 0;
      this.place(0);
      return true;
    },
    setPhase: (phase: Phase, t: number) => {
      if (!phases.includes(phase)) return;
      this.phase = phase;
      this.elapsed = lerp(phase === 'CRUISE' ? launchDistance(this.path.length) : 0, this.duration(), clamp(t, 0, 1));
      this.time = this.elapsed / (phase === 'CRUISE' ? clamp(this.path.length / 40, 12, 45) : 1);
      this.place(0);
      this.render();
    },
    setFlap: (v: number | null) => {
      this.manual = v;
      this.place(0);
    },
    freeze: (on: boolean) => {
      this.frozen = on;
    },
    view: (d: number, a: number, e: number) => this.view(d, a, e),
    open: () => this.open(),
    close: () => this.close(),
    follow: (on: boolean) => this.follow(on),
    clearance: () => ({
      minRoof: this.path.minRoof,
      minGround: this.path.minGround,
      length: this.path.length,
      speed: clamp(this.path.length / 40, 12, 45),
    }),
    updateMs: () =>
      this.timings.slice(0, Math.min(this.frames, 101)).sort()[Math.floor(Math.min(this.frames, 101) / 2)] ?? 0,
    triangles: () => this.bird.triangles,
  };
}
