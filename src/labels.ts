import * as THREE from 'three';

/** Cache both camera matrices and the inputs that affect screen-space placement. */
export class ProjectionCache {
  private view = new THREE.Matrix4();
  private projection = new THREE.Matrix4();
  private key = '';

  invalidate() { this.key = ''; }

  unchanged(camera: THREE.PerspectiveCamera, key: string) {
    if (this.key === key && this.view.equals(camera.matrixWorldInverse)
      && this.projection.equals(camera.projectionMatrix)) return true;
    this.view.copy(camera.matrixWorldInverse);
    this.projection.copy(camera.projectionMatrix);
    this.key = key;
    return false;
  }
}

export interface LabelSpec {
  text: string;
  cls: 'nbhd' | 'poi' | 'stn';
  x: number; y: number; z: number; // three.js space
  priority: number;
  maxDist: number;
  minDist?: number;
  layer: string;
  dot?: string;
  onClick?: () => void;
}

/** Shop and amenity chips are capped so a busy block stays legible. */
const MINOR = 10, MAX_MINOR = 7, MAX_POI = 14, GAP = 10;

/** Lightweight HTML labels with distance culling, a chip budget, edge clamping and greedy overlap removal. */
export class LabelLayer {
  private cache = new ProjectionCache();
  private els: HTMLElement[] = [];
  private widths: number[] = [];
  private shown: boolean[] = [];
  private v = new THREE.Vector3();
  hiddenLayers = new Set<string>();
  distScale = 1;
  /** walk, bike and drive: the storefronts carry the names, so place chips stay hidden */
  street = false;
  /** screen margins (px) that chips never cross */
  inset = { left: 16, right: 16, top: 68, bottom: 40 };

  constructor(root: HTMLElement, private specs: LabelSpec[]) {
    specs.sort((a, b) => b.priority - a.priority);
    const ctx = document.createElement('canvas').getContext('2d')!;
    const sans = getComputedStyle(document.body).fontFamily;
    for (const s of specs) {
      const el = document.createElement('div');
      el.className = `lbl ${s.cls}`;
      if (s.dot) {
        const d = document.createElement('span');
        d.className = 'dot';
        d.style.background = s.dot;
        el.appendChild(d);
      }
      el.appendChild(document.createTextNode(s.text));
      if (s.onClick) el.addEventListener('click', (e) => { e.stopPropagation(); s.onClick!(); });
      el.style.display = 'none';
      root.appendChild(el);
      this.els.push(el);
      ctx.font = s.cls === 'nbhd' ? 'italic 600 14px Georgia, serif' : `600 11.5px ${sans}`;
      this.widths.push(Math.ceil(ctx.measureText(s.text).width) + (s.cls === 'nbhd' ? 6 : 28));
    }
  }

  private active: HTMLElement[] = [];

  avoid(box?: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>) {
    // Visibility preserves layout so a moving bird can uncover a cached label.
    const hidden = this.active.map(el => {
      if (!box) return false;
      const r = el.getBoundingClientRect();
      return r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
    });
    this.active.forEach((el, i) => {
      const value = hidden[i] ? 'hidden' : '';
      if (el.style.visibility !== value) el.style.visibility = value;
    });
  }

  update(camera: THREE.PerspectiveCamera, w: number, h: number) {
    const m = this.inset;
    if (this.cache.unchanged(camera, `${w}:${h}:${this.distScale}:${this.street}:${m.left}:${m.top}:${[...this.hiddenLayers]}`)) return;
    const placed: [number, number, number, number][] = [];
    const camPos = camera.position;
    const candidates: { i: number; d: number; sx: number; sy: number; rank: number }[] = [];
    for (let i = 0; i < this.specs.length; i++) {
      const s = this.specs[i];
      if (this.hiddenLayers.has(s.layer) || (this.street && s.cls !== 'stn')) continue;
      const d = Math.hypot(s.x - camPos.x, s.y - camPos.y, s.z - camPos.z);
      if (this.street && d > 80) continue;
      if (d <= (s.minDist ?? 0) || d >= s.maxDist * this.distScale) continue;
      this.v.set(s.x, s.y, s.z).project(camera);
      if (this.v.z >= 1 || Math.abs(this.v.x) > 1 || Math.abs(this.v.y) > 1) continue;
      const sx = (this.v.x * 0.5 + 0.5) * w, sy = (-this.v.y * 0.5 + 0.5) * h;
      if (sy < m.top || sy > h - m.bottom) continue;
      // Among equal priorities the chip nearest the camera and the middle of the view wins; one already
      // on screen gets a small head start so chips do not flicker while the camera moves.
      const rank = s.cls === 'nbhd' ? i : d * (1 + Math.hypot(this.v.x, this.v.y)) * (this.shown[i] ? 0.8 : 1);
      candidates.push({ i, d, sx, sy, rank });
    }
    candidates.sort((a, b) => this.specs[b.i].priority - this.specs[a.i].priority || a.rank - b.rank);
    const next: boolean[] = [];
    let minor = 0, pois = 0;
    for (const { i, d, sx, sy } of candidates) {
      const s = this.specs[i], bw = this.widths[i], bh = 22;
      const isMinor = s.cls === 'poi' && s.priority <= MINOR;
      if (s.cls === 'poi' && (pois >= MAX_POI || (isMinor && minor >= MAX_MINOR))) continue;
      if (bw > w - m.left - m.right) continue;
      const x = Math.max(m.left + bw / 2, Math.min(w - m.right - bw / 2, sx));
      const y = s.cls === 'nbhd' ? sy : Math.max(m.top + bh, sy);
      const top = y - (s.cls === 'nbhd' ? bh / 2 : bh);
      const gap = isMinor ? GAP : 3;
      const rect: [number, number, number, number] = [x - bw / 2 - gap, top - gap, x + bw / 2 + gap, top + bh + gap];
      if (placed.some((r) => r[0] < rect[2] && r[2] > rect[0] && r[1] < rect[3] && r[3] > rect[1])) continue;
      placed.push(rect);
      if (s.cls === 'poi') { pois++; if (isMinor) minor++; }
      next[i] = true;
      const el = this.els[i];
      const transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, ${s.cls === 'nbhd' ? '-50%' : '-100%'})`;
      if (el.style.transform !== transform) el.style.transform = transform;
      // the stem keeps pointing at the place when the chip is pushed in from the edge
      const tip = `${Math.round(Math.max(-bw / 2 + 8, Math.min(bw / 2 - 8, sx - x)))}px`;
      if (el.style.getPropertyValue('--tip') !== tip) el.style.setProperty('--tip', tip);
      const far = 1 - d / (s.maxDist * this.distScale);
      const opacity = String(Math.round(Math.min(1, 0.7 + far * 1.5) * 20) / 20);
      if (el.style.opacity !== opacity) el.style.opacity = opacity;
    }
    this.shown = next;
    this.active = this.els.filter((_, i) => next[i]);
    this.els.forEach((el, i) => {
      const disp = next[i] ? '' : 'none';
      if (el.style.display !== disp) el.style.display = disp;
    });
  }
}
