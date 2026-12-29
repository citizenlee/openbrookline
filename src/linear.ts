import {coolidgeTransit} from './coolidgeTransit';
import type { RoadNet } from './roadnet';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import type { Road, World } from './data';
import { nextFrame, pairs } from './data';
import { ENV, GLSL_COMMON, surfaceWear } from './env';
import { bikeLanes, hasYellow, laneBounds, markingRanges, travelLanes, YELLOW_OFFSET, YELLOW_WIDTH, CENTERLINE_GAP, type Range } from './vehicleLanes';
import { riderSurface } from './rider/surface';

type Ground = (x: number, y: number) => number;

function densify(pts: [number, number][], maxSeg: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / maxSeg));
    for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Accumulates draped ribbons into one geometry, remembering which feature owns each triangle. */
export class RibbonBuilder {
  pos: number[] = [];
  col: number[] = [];
  real: number[] = [];
  ruv: number[] = [];
  rinfo: number[] = [];
  laneInfo: number[] = [];
  faceOwner: number[] = [];
  constructor(private ground: Ground) {}

  /**
   * real: colour in the realistic look; info: [surface code, half width, flags, detail, left limit, right limit, forward lanes, reverse lanes]
   * surface codes: 0 road, 1 sidewalk, 2 crossing, 3 path, 4 cycleway, 5 on-street bike lane, 6 steps, 7 rail,
   * 8 curb face, 9 gutter, 10 tactile warning pad, 11 storefront paving, 12 asphalt shoulder
   * flags: 1 two-way arterial (centre line), 2 one-way, 4 edge lines
   */
  add(flat: number[], width: number, lift: number, color: THREE.Color, owner: number, offset = 0, fixedY?: (x: number, y: number) => number, real?: THREE.Color, info?: number[], step = 8, ranges?: Range[], omitGaps = false) {
    let pts = pairs(flat);
    if (pts.length < 2) return;
    // Insert cut points before tessellation so paint ends exactly at the
    // approach boundary while the pavement remains a continuous ribbon.
    if (ranges) {
      const cuts = ranges.flat(), split = [pts[0]];
      let d = 0;
      for (let i=1; i<pts.length; i++) {
        const [x,y] = pts[i-1], [a,b] = pts[i], len = Math.hypot(a-x,b-y);
        for (const at of cuts) if (at>d+1e-6 && at<d+len-1e-6) {
          split.push([x+(a-x)*(at-d)/len,y+(b-y)*(at-d)/len]);
        }
        split.push(pts[i]);
        d += len;
      }
      pts = split;
    }
    pts = densify(pts, step);
    const n = pts.length;
    const half = width / 2;
    const L: [number, number, number][] = [], R: [number, number, number][] = [];
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
      let dx = b[0] - a[0], dy = b[1] - a[1];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      let nx = -dy, ny = dx; // left normal
      // miter correction (limited)
      if (i > 0 && i < n - 1) {
        const d1x = p[0] - a[0], d1y = p[1] - a[1], l1 = Math.hypot(d1x, d1y) || 1;
        const n1x = -d1y / l1, n1y = d1x / l1;
        if (ranges) {
          const l2 = Math.hypot(b[0]-p[0], b[1]-p[1]) || 1;
          nx = n1x - (b[1]-p[1])/l2; ny = n1y + (b[0]-p[0])/l2;
          const norm = Math.hypot(nx,ny) || 1;
          nx /= norm; ny /= norm;
        }
        const dot = nx * n1x + ny * n1y;
        const scale = 1 / Math.max(0.5, dot);
        nx *= scale; ny *= scale;
      }
      const cx = p[0] + nx * offset, cy = p[1] + ny * offset;
      const lx = cx + nx * half, ly = cy + ny * half, rx = cx - nx * half, ry = cy - ny * half;
      const gy = (x: number, y: number) => (fixedY ? fixedY(x, y) : this.ground(x, y)) + lift;
      L.push([lx, gy(lx, ly), -ly]);
      R.push([rx, gy(rx, ry), -ry]);
    }
    const rc = real || color;
    const inf = info || [0, half, 0, 0];
    let along = 0;
    for (let i = 0; i < n - 1; i++) {
      const seg = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      const marked = !ranges || ranges.some(([a,b]) => along+seg/2 >= a && along+seg/2 <= b);
      if (!marked && omitGaps) { along += seg; continue; }
      const quad = [L[i], R[i], R[i + 1], L[i], R[i + 1], L[i + 1]];
      const uvq = [[along, half], [along, -half], [along + seg, -half], [along, half], [along + seg, -half], [along + seg, half]];
      quad.forEach((v, q) => {
        this.pos.push(v[0], v[1], v[2]); this.col.push(color.r, color.g, color.b); this.real.push(rc.r, rc.g, rc.b);
        this.ruv.push(uvq[q][0], uvq[q][1]); this.rinfo.push(inf[0], inf[1], marked ? inf[2] : 0, inf[3]);
        this.laneInfo.push(inf[4] ?? half, inf[5] ?? half, marked ? inf[6] ?? 0 : 0, marked ? inf[7] ?? 0 : 0);
      });
      // Close the exposed 10 cm edge of raised sidewalks. Retain picking ownership.
      if(inf[0]===1) for(const side of [L,R]){
        const sign=side===L?1:-1;
        for(const j of side===L?[0,1,2,0,2,3]:[0,2,1,0,3,2]){
          const end=j===1||j===2, v=side[i+Number(end)];
          this.pos.push(v[0],v[1]-(j>=2 ? .10 : 0),v[2]);
          this.col.push(color.r,color.g,color.b); this.real.push(rc.r*.54,rc.g*.54,rc.b*.54);
          this.ruv.push(along+(end?seg:0),sign*(half-(j>=2 ? .10 : 0)));
          this.rinfo.push(8,half,0,0); this.laneInfo.push(0,0,0,0);
        }
        this.faceOwner.push(owner,owner);
      }
      along += seg;
      this.faceOwner.push(owner, owner);
    }
  }

  build(material: THREE.Material, name: string): THREE.Mesh {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    const thematic = new THREE.Float32BufferAttribute(this.col, 3);
    const real = new THREE.Float32BufferAttribute(this.real, 3);
    g.setAttribute('color', thematic);
    g.setAttribute('aRUv', new THREE.Float32BufferAttribute(this.ruv, 2));
    g.setAttribute('aLane', new THREE.Float32BufferAttribute(this.laneInfo, 4));
    g.setAttribute('aRInfo', new THREE.Float32BufferAttribute(this.rinfo, 4));
    g.userData.colours = { thematic, real };
    g.computeVertexNormals();
    // ribbons are nearly flat: force up-normals for even lighting
    const nrm = g.getAttribute('normal') as THREE.BufferAttribute;
    for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, 0, 1, 0);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, material);
    m.name = name;
    m.receiveShadow = true;
    m.userData.faceOwner = Uint32Array.from(this.faceOwner);
    return m;
  }
}

const ROAD_COLOURS: Record<string, string> = {
  major: '#b5aea2',
  minor: '#c9c3b7',
  service: '#d2ccc1',
  sidewalk: '#e8e3d8',
  crossing: '#faf8f2',
  path: '#d6c9a8',
  steps: '#c9b993',
  pedestrian: '#e4ddcf',
  cycleway: '#4f9e68',
  bikelane: '#3f9a5d',
};
// realistic-look surface colours (illustrative finishes, not measured)
const REAL_COLOURS: Record<string, string> = {
  major: '#4b4c4e', minor: '#535456', service: '#5c5c5c', sidewalk: '#9d998f', crossing: '#4b4c4e', path: '#8c8474', steps: '#9a958c',
  pedestrian: '#938e85', cycleway: '#4f6656', bikelane: '#55585a',
};
const SURFACE: Record<string, number> = { major: 0, minor: 0, service: 0, sidewalk: 1, crossing: 2, path: 3, steps: 6, pedestrian: 1, cycleway: 4, bikelane: 5 };

export const STREET_LEGEND = [
  ['Arterial street', ROAD_COLOURS.major],
  ['Local street', ROAD_COLOURS.minor],
  ['Sidewalk', ROAD_COLOURS.sidewalk],
  ['Crosswalk', ROAD_COLOURS.crossing],
  ['Path / steps', ROAD_COLOURS.path],
  ['Bike lane / cycleway', ROAD_COLOURS.bikelane],
];

/**
 * Paint lies on the road surface, about a centimetre up. Far away that is finer than the depth buffer, so
 * paint vertices are also drawn a fraction of a percent nearer the eye. Scaling the view-space position
 * towards the camera changes depth only: the outline on screen does not move.
 */
function paintDepth(sh: { vertexShader: string }, all: boolean) {
  sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
float obPull = ${all ? '.0013' : 'aRInfo.x == 10. ? .002 : aRInfo.x > 1.5 && aRInfo.x < 2.5 ? .0016 : 0.'};
gl_Position = projectionMatrix * vec4(mvPosition.xyz * (1. - obPull), 1.);`);
}

function ribbonMaterial(offsetUnits: number, paint?: 'crossings' | 'all') {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: offsetUnits });
  if (paint) {
    m.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aRInfo;');
      paintDepth(sh, paint === 'all');
    };
    m.customProgramCacheKey = () => 'ob-ribbon-' + paint;
  }
  return m;
}

/** Realistic road surface: asphalt and concrete texture, lane markings, zebra crossings, wet sheen, snow. */
let scan:THREE.Texture|undefined;
export function roadMaterial(offsetUnits: number, bike = false) {
  if(!scan) {
    scan=new THREE.TextureLoader().load(import.meta.env.BASE_URL+'textures/asphalt_02.jpg');
    scan.wrapS=scan.wrapT=THREE.RepeatWrapping;
    scan.anisotropy=8;
  }
  const m = new THREE.MeshStandardMaterial({ side:THREE.DoubleSide, vertexColors: true, roughness: 0.92, metalness: 0, envMapIntensity: 0.45, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: offsetUnits });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uAsphalt:{value:scan},uWear:{value:surfaceWear()}, uWet: ENV.uWet, uSnow: ENV.uSnow, uNight: ENV.uNight });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aRUv; attribute vec4 aRInfo; attribute vec4 aLane; varying vec4 vLane; varying vec2 vRUv; varying vec4 vRInfo; varying vec3 vRW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRUv = aRUv; vRInfo = aRInfo; vLane = aLane; vRW = (modelMatrix * vec4(position, 1.0)).xyz;');
    paintDepth(sh, bike);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec4 vLane; uniform sampler2D uAsphalt; uniform sampler2D uWear; uniform float uWet; uniform float uSnow; uniform float uNight; varying vec2 vRUv; varying vec4 vRInfo; varying vec3 vRW;
${GLSL_COMMON}
float obLine(float x, float c, float w, float pix) { return 1.0 - smoothstep(w * 0.5, w * 0.5 + min(pix,.16), abs(x - c)); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
float code = floor(vRInfo.x+.5); float hw = vRInfo.y; float flg = floor(vRInfo.z+.5);
vec2 ruv = vRUv; float pix = max(fwidth(ruv.x), fwidth(ruv.y));
float kd = 1.-smoothstep(.04,.65,pix);
float pixelWidth = max(length(dFdx(vRW)),length(dFdy(vRW)));
// Shared lanes have no separate paved surface. Their thematic overlay
// otherwise cuts a second pair of dark gutters through the intersection.
${bike ? 'if(code<.5) discard;' : ''}
vec3 sc = diffuseColor.rgb;
float grain = obNoise(vRW.xz * 1.3) * 0.6 + obNoise(vRW.xz * 0.21) * 0.4;
vec3 wear = texture2D(uWear,vRW.xz/8.0).rgb;
// A second, rotated scale breaks up the repeating eight-metre surface.
vec2 axis = mat2(.8,.6,-.6,.8)*vRW.xz;
vec3 coarse = texture2D(uWear,axis/19.3).rgb;
float grit = wear.r-.5+.32*(coarse.r-.5);
float damage = max(wear.g,.78*wear.b);
float edge = hw-abs(ruv.y);
float heightField = grit*.46 - damage;
sc *= (.78 + .39*grain + .74*grit)*(1.-damage*.64);
float iron=0., sheen=0.;
float paint = 0.0; vec3 paintCol = vec3(0.92);
if (code < 0.5) {
  float aggregate=texture2D(uAsphalt,vRW.xz/3.).r;
  float breakup=texture2D(uAsphalt,axis/6.9).g;
  float relief=(aggregate-.35)*.76+(breakup-.35)*.24;
  sc*=clamp(1.+1.68*relief,.52,1.58);
  heightField+=relief*.85;
  float patchWear = obFbm(axis*.49);
  // At the Harvard / Beacon junction the two draped carriageways overlap.
  // Use continuous world-space aggregate through the intersection instead
  // of drawing each approach's gutter, wheel tracks and drains across it.
  vec2 delta=vRW.xz-vec2(1571.,-1966.);
  float approach=smoothstep(12.,19.,length(vec2(dot(delta,vec2(.93,-.37)),dot(delta,vec2(.37,.93))*.76)));
  vec3 junction=sc*(1.+.24*(patchWear-.5));
  // Tar-edged utility trenches run with the lane. Feather distant cuts.
  vec2 repair = vec2(mod(ruv.x+5.,33.)-12.,ruv.y+.32*hw);
  float cut=max(abs(repair.x)-3.1,abs(repair.y)-.51)+.055*(breakup-.5);
  float aa=clamp(pixelWidth,.008,.22);
  sc*=1.-.19*(1.-smoothstep(-aa,aa,cut))-.23*(1.-smoothstep(.014,.014+aa,abs(cut)))*kd;
  float seal = smoothstep(.08,.35,coarse.b);
  float chips = obNoise(axis*23.)-.5;
  float detail = 1.-smoothstep(.012,.053,pixelWidth);
  sc *= (1. + .61*chips*detail + .27*(patchWear-.5))*(1.-.5*seal);
  sc += vec3(.013,.009,.004)*smoothstep(.42,.7,patchWear);
  heightField += chips*.33*detail+seal*.24;
  float tyre = abs(abs(abs(ruv.y)-.5*hw)-.79);
  sheen=.24*(1.-smoothstep(.04,.35,tyre));
  sc *= .76+.24*smoothstep(.05,.46,tyre);
  sc *= .61+.39*smoothstep(0.,.46,edge);
  vec2 cover=vec2(mod(ruv.x,47.)-16.,ruv.y-.68);
  float radius=length(cover);
  vec2 drain=vec2(mod(ruv.x,31.)-8.,edge-.29);
  if(hw>1.8 && (radius<.36 || (abs(drain.x)<.34 && abs(drain.y)<.22))) {
    iron=1.;
    float ribs=radius<.36 ? step(.54,fract(radius*17.)) : step(.43,fract(drain.x*15.));
    sc=vec3(.031,.028,.025)*(.4+1.7*ribs+grit);
    heightField+=ribs*.45;
  }
  if (mod(flg, 2.0) >= 1.0) {
    paint = obLine(abs(ruv.y), ${YELLOW_OFFSET}, ${YELLOW_WIDTH}, pix);
    paintCol = vec3(0.85, 0.68, 0.2);
  }
  bool oneWay = mod(floor(flg / 2.0), 2.0) >= 1.0;
  bool left = ruv.y > 0.0 && !oneWay;
  float lanes = left ? vLane.w : vLane.z;
  float outer = left ? vLane.x : vLane.y;
  float inner = oneWay ? vLane.x : -${CENTERLINE_GAP};
  float lateral = left ? -ruv.y : ruv.y;
  float white = 0.;
  if (mod(floor(flg / 4.0), 2.0) >= 1.0)
    white = max(obLine(ruv.y, vLane.x - .15, .12, pix), obLine(ruv.y, -vLane.y + .15, .12, pix));
  if (lanes > 1.5) {
    float spacing = (inner + outer) / lanes;
    float i = clamp(floor((lateral+outer)/spacing+.5),1.,lanes-1.);
    white = max(white, obLine(lateral, -outer + i*spacing, .12, pix)*step(fract(ruv.x / 12.), .3));
  }
  if (white > paint) { paint = white; paintCol = vec3(.92); }
  sc=mix(junction,sc,approach);
  paint*=approach;
  iron*=approach;
  sheen*=approach;
} else if (code < 1.5) {
  // concrete sidewalk slabs
  float slab = floor(ruv.x/1.52);
  float joint = obLine(abs(mod(ruv.x+.76,1.52)-.76),0.,.015,pix);
  if(hw>1.25) joint=max(joint,obLine(ruv.y,0.,.014,pix));
  float curb=1.-smoothstep(.16,.16+pix,edge);
  joint=max(joint,obLine(edge,.16,.022,pix));
  sc*=.82+.26*obH21(vec2(slab,step(0.,ruv.y)));
  // exposed aggregate in broom-finished concrete; trowelled margin along each slab joint
  float agg=obNoise(vRW.xz*41.);
  sc*=mix(1.,.83+.34*agg,kd);
  heightField+=.3*agg*kd;
  // granite curb: speckled grey stone, grimy where it meets the gutter
  float speck=obNoise(vRW.xz*63.)*.6+obNoise(vRW.xz*17.)*.4;
  vec3 granite=vec3(.46,.455,.44)*(.57+.83*speck+.57*grit)*(.72+.28*smoothstep(0.,.07,edge));
  sc=mix(sc,granite,curb);
  sc*=(1.-.66*joint*kd)*(.62+.38*smoothstep(0.,.05,edge));
  heightField-=joint;
} else if (code < 2.5) {
  float course=floor(ruv.x/.113);
  vec2 bond=vec2(ruv.x/.113,ruv.y/.235+mod(course,2.)*.5);
  vec2 joints = min(fract(bond),1.-fract(bond));
  vec2 fw = max(fwidth(ruv)/vec2(.113,.235),vec2(.0001));
  vec2 lines = 1.-smoothstep(vec2(.025,.012),vec2(.025,.012)+min(.17*fw,vec2(.12)),joints);
  float mortar=max(lines.x,lines.y)*(1.-smoothstep(.32,1.15,max(fw.x,fw.y)));
  sc=mix(vec3(.185,.076,.045)*(.66+.43*mix(.5,obH21(floor(bond)),kd)+.54*grit+.24*grain),vec3(.115,.065,.049),mortar);
  heightField-=mortar*.16;
  paint=obLine(edge,.14,.16,pix);
} else if (code > 4.5 && code < 5.5) {
  paint = max(obLine(ruv.y, hw - 0.08, 0.12, pix), obLine(ruv.y, -hw + 0.08, 0.12, pix));
  // Paired chevrons point along the lane.
  float v=mod(ruv.x,25.)-4.+abs(ruv.y)*.83;
  paint=max(paint,step(abs(ruv.y),.38)*obLine(abs(v),.22,.09,pix));
}
if(code==7.) {
  float rail=obLine(abs(ruv.y),.718,.074,pix);
  float tie=obLine(mod(ruv.x,.62),.31,.206,pix)*step(abs(ruv.y),1.18);
  sc=mix(vec3(.16,.145,.132)*(.8+1.1*grit),vec3(.089,.066,.05),tie);
  sc*=1.-.66*obLine(abs(ruv.y),.708,.145,pix);
  sc=mix(sc,vec3(.39,.39,.38),rail);
  iron=rail;
  heightField+=rail+tie*.32;
}
if(code==9.) {
  float gutter=hw+ruv.y*vRInfo.z-.09;
  float dirt=obFbm(vRW.xz*3.);
  sc*=(.36+.64*smoothstep(0.,.42,gutter))*(.68+.61*dirt);
  sc*=1.-.38*obLine(gutter,.36,.018,pix);
  vec2 grate=abs(vec2(mod(ruv.x+8.,18.)-10.,gutter-.25));
  if(grate.x<.39 && grate.y<.21){
    iron=1.;
    float slot=step(.42,fract(grate.x*14.))*step(grate.x,.35)*step(grate.y,.17)*step(.018,grate.y);
    sc=vec3(.061,.05,.043)*(1.-.94*slot+.48*grit);
    heightField-=slot;
  }
}
if(code==11.) {
  vec2 paving=mat2(.93,.37,-.37,.93)*vRW.xz;
  vec2 joint=abs(mod(paving+.76,1.52)-.76);
  float cut=obLine(min(joint.x,joint.y),0.,.018,pixelWidth);
  float occlusion=.44+.56*smoothstep(0.,1.05,ruv.y);
  sc*=occlusion*(.89+.18*obH21(floor(paving/1.52))+.32*grit)*(1.-.54*cut*kd);
  heightField-=cut;
}
if(code==10.) {
  // cast tactile warning pad: staggered truncated domes on a yellow tile
  vec2 cell=ruv/.0605;
  cell.x+=.5*mod(floor(cell.y),2.);
  float dome=1.-smoothstep(.2,.36,length(fract(cell)-.5));
  float near=1.-smoothstep(.006,.03,pix);
  sc=vec3(.72,.43,.055)*(.72+.3*grain+.34*grit)*mix(1.,.8+.34*dome,near);
  sc*=.6+.4*smoothstep(0.,.03,edge);
  heightField=mix(grit*.2,dome*1.2,near);
}
if(code==8.) {
  float speckle=obNoise(vec2(ruv.x,ruv.y)*86.);
  sc=vec3(.165,.157,.143)*(.58+.82*speckle)*(.6+.4*smoothstep(.0,.06,.45-edge));
  sc*=mix(1.,.58,smoothstep(.11,.135,edge));
  sc*=.62+.38*smoothstep(.0,.018,abs(mod(ruv.x+.76,1.52)-.76));
  heightField=speckle;
}
float flake = smoothstep(.47,.74,obNoise(axis*9.)+.25*grit);
paint *= (1.-.64*flake*kd)*(1.-smoothstep(.75,4.,pixelWidth));
sc = mix(sc,paintCol,clamp(paint*(.46+.32*kd)*(1.-.72*damage)*(.82+.34*grit),0.,1.));
// wet: darker, with puddles
float puddle = smoothstep(0.55, 0.7, obFbm(vRW.xz * 0.12));
sc *= 1.0 - uWet * (0.35 + 0.25 * puddle);
// snow: sidewalks white, roads slushy with wheel tracks
float tracks = code < 0.5 ? 1.0 - 0.6 * max(obLine(abs(ruv.y), hw * 0.5 - 0.9, 0.5, pix), obLine(abs(ruv.y), hw * 0.5 + 0.9, 0.5, pix)) : 1.0;
float sn = uSnow * (code < 0.5 || code > 4.5 ? 0.55 * tracks : 0.92) * (0.75 + 0.25 * obNoise(vRW.xz * 0.5));
sc = mix(sc, vec3(0.9, 0.92, 0.95), sn);
diffuseColor.rgb = sc;`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
roughnessFactor = mix(clamp(.83-sheen+grit*.24-.28*wear.b-.39*iron-.14*paint,.24,1.), mix(0.32, 0.06, puddle), uWet);
roughnessFactor = mix(roughnessFactor, 0.75, sn);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
normal=normalize(normal+.28*(1.-smoothstep(.035,.16,pixelWidth))*(dFdx(heightField)*normalize(dFdx(vViewPosition))+dFdy(heightField)*normalize(dFdy(vViewPosition))));`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
// illustrative streetlight pools at night (lamp positions are not mapped data)
if (uNight > 0.01 && code < 1.5) {
  float a = fract(ruv.x / 34.0) - 0.5;
  float pool = exp(-a * a * 34.0 * 34.0 / 60.0) * (0.55 + 0.45 * exp(-ruv.y * ruv.y / (hw * hw + 4.0)));
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.82, 0.6) * uNight * (0.1 + 0.55 * pool) * (code > 0.5 ? 0.45 : 1.0) * (1.0 + 0.6 * uWet);
}`);
  };
  m.customProgramCacheKey = () => 'ob-road-v4' + (bike ? 'b' : '');
  return m;
}

type Top = (x: number, y: number) => number;
/** Highest point of a set of ribbon triangles at (x, y), or -Infinity where there are none. */
function topOf(pos: number[], from: number, to: number): Top {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos.slice(from, to), 3));
  return riderSurface([new THREE.Mesh(g)], () => -Infinity);
}

/** Where a crossing leaves the sidewalk: the pad sits on the last 0.6 m of concrete before the curb. */
function tactilePad(c: number[], walk: Top, road: Top): number[] | null {
  const pts = pairs(c);
  let on = -1, d = 0;
  for (let i = 1; i < pts.length && d < 9; i++) {
    const [ax, ay] = pts[i - 1], dx = pts[i][0] - ax, dy = pts[i][1] - ay, len = Math.hypot(dx, dy);
    for (let t = 0; t < len; t += .1) {
      const x = ax + dx * t / len, y = ay + dy * t / len;
      if (walk(x, y) > -Infinity) on = d + t;
      else if (on > .7 && road(x, y) > -Infinity) {
        const ux = dx / len, uy = dy / len;
        return [x - ux * .78, y - uy * .78, x - ux * .17, y - uy * .17];
      }
    }
    d += len;
  }
  return null;
}
/** Tactile pads are illustrative and drawn only at the modelled corner (data metres). */
const PADS = { x: 1571, y: 1972, r: 230 };

export interface StreetLayers { streets: THREE.Mesh; bike: THREE.Mesh; roadTop: Top; setRealistic: (on: boolean) => void }

export async function buildStreets(roads: Road[], ground: Ground, net: RoadNet, rails: World['transit']['rails']): Promise<StreetLayers> {
  const ranges = markingRanges(net);
  const sb = new RibbonBuilder(ground);
  const bb = new RibbonBuilder(ground);
  const c = new THREE.Color(), rc = new THREE.Color();
  // draw order: roads, then sidewalks/paths, then crossings
  const order = (r: Road) => (r.kind === 'road' ? 0 : r.kind === 'crossing' ? 2 : 1);
  const idx = roads.map((_, i) => i).sort((a, b) => order(roads[a]) - order(roads[b]));
  let start = performance.now();
  // Crossings and lane paint follow the asphalt they lie on (and the track bed where they cross it).
  const tracks = new RibbonBuilder(ground);
  for (const t of rails) if (t.kind === 'light_rail' && !t.tunnel) tracks.add(t.c, 2.65, .33 + (t.bridge ? .6 : 0), c, 0);
  const trackTop = topOf(tracks.pos, 0, tracks.pos.length);
  let roadTop: Top = () => -Infinity, walkTop: Top = roadTop;
  // Close triangular cracks at changes of way direction. Only join existing
  // end corners of continuing roads, without extending the curb outwards.
  type End = { hx:number; hy:number; left:number[]; right:number[] };
  const ends = new Map<string,End[]>();
  function bevel(r:Road, i:number, lift:number) {
    for (const end of [false,true]) {
      const j = end ? r.c.length-2 : 0, k = j+(end ? -2 : 2);
      const x=r.c[j], y=r.c[j+1], len=Math.hypot(r.c[k]-x,r.c[k+1]-y);
      if (!len) continue;
      const hx=(r.c[k]-x)/len, hy=(r.c[k+1]-y)/len;
      const key = [x,y,r.layer ?? 0].join(',');
      const left=[x-hy*r.w/2,y+hx*r.w/2], right=[x+hy*r.w/2,y-hx*r.w/2];
      const list = ends.get(key) ?? [];
      for (const t of list) {
        if (hx*t.hx+hy*t.hy > -.45) continue;
        const [p,q] = hx*t.hy > hy*t.hx ? [t.left,right] : [left,t.right];
        for (const [a,b] of [[x,y],p,q]) {
          sb.pos.push(a,ground(a,b)+lift,-b);
          sb.col.push(c.r,c.g,c.b); sb.real.push(rc.r,rc.g,rc.b);
          sb.ruv.push(a-x,b-y); sb.rinfo.push(0,r.w/2,0,0); sb.laneInfo.push(0,0,0,0);
        }
        sb.faceOwner.push(i);
      }
      list.push({hx,hy,left,right}); ends.set(key,list);
    }
  }
  let paved = 0, stage = 0;
  const laid = (lift: number, over: number): Ground => (x, y) => Math.max(roadTop(x, y), trackTop(x, y), ground(x, y) + lift) + over;
  for (const i of idx) {
    if (stage === 0 && roads[i].kind !== 'road') { stage = 1; paved = sb.pos.length; roadTop = topOf(sb.pos, 0, paved); }
    if (stage === 1 && order(roads[i]) === 2) { stage = 2; walkTop = topOf(sb.pos, paved, sb.pos.length); }
    if (performance.now() - start > 12) {
      await nextFrame();
      start = performance.now();
    }
    const r = roads[i];
    if (r.tunnel) continue;
    const bridgeLift = r.bridge ? 0.6 : 0;
    if (r.kind === 'cycleway') {
      bb.add(r.c, r.w, 0, c.set(ROAD_COLOURS.cycleway), i, 0, laid(.405 + bridgeLift, .012), rc.set(REAL_COLOURS.cycleway), [4, r.w / 2, 0, 0], 3);
      continue;
    }
    if (r.kind === 'crossing') {
      sb.add(r.c, r.w, 0, c.set(ROAD_COLOURS.crossing), i, 0, laid(.3 + bridgeLift, .012), rc.set(REAL_COLOURS.crossing), [2, r.w / 2, 0, 0], 1);
      if (Math.hypot(r.c[0] - PADS.x, r.c[1] - PADS.y) < PADS.r) for (const way of [r.c, pairs(r.c).reverse().flat()]) {
        const pad = tactilePad(way, walkTop, roadTop);
        if (pad) sb.add(pad, 1.5, .009, c.set(ROAD_COLOURS.sidewalk), i, 0, (x, y) => Math.max(walkTop(x, y), ground(x, y) + .4), rc.set('#c9942c'), [10, .75, 0, 0]);
      }
      continue;
    }
    let key: string;
    if (r.kind === 'road') key = ['motorway', 'trunk', 'primary', 'secondary', 'trunk_link', 'primary_link', 'secondary_link'].includes(r.hw) ? 'major' : r.hw === 'service' || r.hw === 'track' ? 'service' : 'minor';
    else key = r.kind;
    const lift = r.kind === 'road' ? 0.3 : 0.4;
    const major = ['trunk', 'primary', 'secondary', 'tertiary', 'trunk_link', 'primary_link', 'secondary_link'].includes(r.hw);
    const flags = r.kind === 'road' ? (hasYellow(r) ? 1 : 0) | (r.oneway ? 2 : 0) | (major ? 4 : 0) : 0;
    const {left,right} = laneBounds(r);
    sb.add(r.c, r.w, lift + bridgeLift, c.set(ROAD_COLOURS[key] || ROAD_COLOURS.minor), i, 0, undefined,
      rc.set(REAL_COLOURS[key] || REAL_COLOURS.minor),
      [SURFACE[key] ?? 0, r.w / 2, flags, 0, left, right, travelLanes(r,1).length, travelLanes(r,-1).length],
      8, r.kind === 'road' ? ranges[i] : undefined);
    if (r.kind === 'road') bevel(r,i,lift+bridgeLift);
    // Bridge the orthophoto gap only on the road-facing side of parallel
    // sidewalks. Recess the infill below lane paint and the sidewalk lip.
    if(r.kind==='sidewalk') {
      for(let j=0;j+3<r.c.length;j+=2){
        const [x,y,bx,by]=r.c.slice(j,j+4), dx=bx-x,dy=by-y;
        const len=Math.hypot(dx,dy);
        const near=net.nearest((x+bx)/2,(y+by)/2,18,s=>s.drive && Math.abs(s.hx*dx+s.hy*dy)>=.79*len);
        if(!near || len<.05) continue;
        const gap=near.dist-near.seg.halfW-r.w/2;
        if(gap<-.2 || gap>4.8) continue;
        const side=dx*(near.py-y)-dy*(near.px-x)>0?1:-1;
        const width=Math.max(.55,gap+.72);
        sb.add([x,y,bx,by],width,.245,c,i,side*(r.w/2+width/2-.09),undefined,
          rc.set('#505052'),[9,width/2,side,0]);
      }
    }
  }
  // Illustrative infill inside the mapped Pierce curb. Its inner edge
  // follows the building, with a shallow fall to the public sidewalk.
  const corner = roads.findIndex(r=>r.id==='osm-way-952081348');
  if (corner>=0) {
    const walk = c.set(ROAD_COLOURS.sidewalk);
    // Follow the centreline to keep the infill underneath the curb ribbon.
    const rim = [[1534.91,1965.51],[1545.47,1968.63],[1553.8,1972.3],
      [1555.4,1974.8],[1555.7,1977.7],[1555.3,1979.7],[1553.4,1983]];
    const wall = [[1533.6,1968.7],[1543.8,1973.1],[1547.4,1974.5],
      [1549.4,1976.1],[1549.7,1977.4],[1549.9,1979.6],[1548.6,1981.4]];
    for(let i=1;i<rim.length;i++){
      for(const [j,inner] of [[i-1,0],[i,1],[i-1,1],[i-1,0],[i,0],[i,1]]){
        const [x,y]=(inner?wall:rim)[j];
        sb.pos.push(x,ground(x,y)+.386,-y);
        sb.col.push(walk.r,walk.g,walk.b);
        sb.real.push(.30,.28,.25);
        sb.ruv.push(x*.93+y*.37,Math.hypot(x-wall[j][0],y-wall[j][1]));
        sb.rinfo.push(11,6,0,0); sb.laneInfo.push(0,0,0,0);
      }
      sb.faceOwner.push(corner,corner);
    }
    // Recess the asphalt shoulder under the meeting of the two road meshes.
    sb.add([1550,1971,1561,1975],7,.255,c.set(ROAD_COLOURS.major),corner,0,
      undefined,rc.set(REAL_COLOURS.major),[12,3,0,0]);
  }
  // on-street facilities: one ribbon per side that has one, placed by the shared lane rule (bikelane.ts)
  for (const i of idx) {
    const r = roads[i];
    if (r.tunnel || r.kind !== 'road') continue;
    const on = laid(.3 + (r.bridge ? .6 : 0), .008);
    for (const l of bikeLanes(r)) {
      if (performance.now() - start > 12) { await nextFrame(); start = performance.now(); }
      if (l.kind === 'shared') bb.add(r.c, l.half * 2, 0, c.set(ROAD_COLOURS.bikelane), i, l.centre, on, rc.set(REAL_COLOURS.minor), [0, l.half, 0, 0], 2, ranges[i], true);
      // In the realistic look an on-street bike lane is asphalt with white edge lines (green paint only marks separated cycleways)
      else bb.add(r.c, l.half * 2, 0, c.set(ROAD_COLOURS.bikelane), i, l.centre, on, rc.set(l.kind === 'track' ? REAL_COLOURS.cycleway : REAL_COLOURS.bikelane), [5, l.half, 0, 0], 2, ranges[i], true);
    }
  }
  await nextFrame();
  const streets = sb.build(ribbonMaterial(-2, 'crossings'), 'streets');
  const bike = bb.build(ribbonMaterial(-4, 'all'), 'bike');
  streets.userData.layer = 'roads';
  bike.userData.layer = 'roads';
  const mats = { s: [streets.material as THREE.Material, roadMaterial(-2)], b: [bike.material as THREE.Material, roadMaterial(-4, true)] };
  const setRealistic = (on: boolean) => {
    for (const [mesh, pair] of [[streets, mats.s], [bike, mats.b]] as [THREE.Mesh, THREE.Material[]][]) {
      mesh.material = pair[on ? 1 : 0];
      const cols = mesh.geometry.userData.colours;
      mesh.geometry.setAttribute('color', on ? cols.real : cols.thematic);
    }
  };
  return { streets, bike, roadTop, setRealistic };
}

export function buildParcelLines(world: World, ground: Ground): THREE.LineSegments {
  const pts: number[] = [];
  for (const p of world.parcels)
    for (const poly of p.rings)
      for (const ring of poly) {
        const r = pairs(ring);
        for (let i = 0; i < r.length; i++) {
          const seg = densify([r[i], r[(i + 1) % r.length]], 10);
          for (let k = 0; k < seg.length - 1; k++) {
            const [ax, ay] = seg[k], [bx, by] = seg[k + 1];
            pts.push(ax, ground(ax, ay) + 0.7, -ay, bx, ground(bx, by) + 0.7, -by);
          }
        }
      }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#8c6a48', transparent: true, opacity: 0.55, depthWrite: false }));
  m.name = 'parcels';
  m.renderOrder = 2;
  return m;
}

export const GREEN = '#00843d';

export function buildTransitLines(world: World, ground: Ground, roadTop: Top): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'transit';
  const rb = new RibbonBuilder(ground);
  const c = new THREE.Color();
  world.transit.rails.forEach((r, i) => {
    if (r.tunnel) return;
    const w = r.kind === 'rail' ? 3.2 : 2.65;
    rb.add(r.c, w, (r.kind === 'light_rail' ? .33 : .38) + (r.bridge ? 0.6 : 0), c.set(r.kind === 'rail' ? '#8a8378' : '#3f3e3a'), i,0,undefined,undefined,[7,w/2,0,0]);
  });
  const rails = rb.build(ribbonMaterial(-8), 'rails');
  const thematicRails=rails.material, track=roadMaterial(-8);
  grp.add(rails);
  // Green Line C & D service shapes (MBTA GTFS) as a thicker green band
  const gl = new RibbonBuilder(ground);
  world.transit.lines.forEach((l, i) => {
    if (l.route !== 'Green-C' && l.route !== 'Green-D') return;
    gl.add(l.c, 4.2, 0.6, c.set(GREEN), i);
  });
  const glMesh = gl.build(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -5 }), 'greenline');
  glMesh.userData.layer = 'greenline';
  grp.add(glMesh);
  // bus routes as thin draped lines
  const bus: number[] = [];
  for (const br of world.transit.busRoutes)
    for (const seg of br.segs) {
      const s = densify(pairs(seg), 15);
      for (let k = 0; k < s.length - 1; k++) {
        const [ax, ay] = s[k], [bx, by] = s[k + 1];
        bus.push(ax, ground(ax, ay) + 1.2, -ay, bx, ground(bx, by) + 1.2, -by);
      }
    }
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(bus, 3));
  const busLines = new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: '#c0782a', transparent: true, opacity: 0.8 }));
  busLines.name = 'busroutes';
  grp.add(busLines);
  const corner=coolidgeTransit(world,ground,roadTop);
  corner.visible=false;
  grp.add(corner);
  grp.userData.streetView=(on:boolean)=>{
    corner.visible=on;
    glMesh.visible=busLines.visible=!on;
    rails.material=on?track:thematicRails;
  };
  return grp;
}

/** MBTA stop points often fall in the carriageway. Stand the (illustrative) post at the curb beside it. */
function curbside(net: RoadNet, x: number, y: number): [number, number] {
  const n = net.nearest(x, y, 14, s => s.drive && net.roads[s.ri].hw !== 'service');
  if (!n || n.dist > n.seg.halfW + .3) return [x, y];
  const side = n.side >= 0 ? 1 : -1, off = side * (n.seg.halfW + .45);
  return [n.px - n.seg.hy * off, n.py + n.seg.hx * off];
}

export function buildStops(world: World, heights: Map<object, number>, net: RoadNet, surface: Ground): { group: THREE.Group; markers: THREE.Group; pickables: THREE.Object3D[] } {
  const group = new THREE.Group();
  group.name = 'stops';
  const pickables: THREE.Object3D[] = [];
  /** oversized map symbols: they belong to the Atlas, not to the street */
  const markers = new THREE.Group();
  group.add(markers);
  const stMat = new THREE.MeshLambertMaterial({ color: GREEN });
  const capMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const poleGeo = new THREE.CylinderGeometry(0.35, 0.35, 9, 8);
  const discGeo = new THREE.CylinderGeometry(2.4, 2.4, 0.7, 24);
  const capGeo = new THREE.CylinderGeometry(1.6, 1.6, 0.75, 24);
  world.transit.stations.forEach((s, i) => {
    if (!s.routes?.some((r) => r === 'Green-C' || r === 'Green-D')) return;
    const g = new THREE.Group();
    const pole = new THREE.Mesh(poleGeo, stMat);
    pole.position.y = 4.5;
    const disc = new THREE.Mesh(discGeo, stMat);
    disc.rotation.x = Math.PI / 2;
    disc.position.y = 10.5;
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.rotation.x = Math.PI / 2;
    cap.position.set(0, 10.5, 0.05);
    g.add(pole, disc, cap);
    g.position.set(s.x, s.g, -s.y);
    g.userData = { layer: 'station', index: i };
    for (const m of [pole, disc, cap]) { m.userData = g.userData; m.castShadow = true; pickables.push(m); }
    markers.add(g);
  });
  // bus stops: instanced posts
  const n = world.transit.busStops.length;
  // Preserve the MBTA instance index used for picking.
  const panel = (w:number,h:number,d:number,y:number,hex:number) => {
    const g = new THREE.BoxGeometry(w,h,d).translate(0,y,0);
    const c = new THREE.Color(hex);
    const rgb = new Float32Array(g.getAttribute('position').count*3);
    for(let i=0;i<rgb.length;i+=3) c.toArray(rgb,i);
    g.setAttribute('color',new THREE.BufferAttribute(rgb,3));
    return g;
  };
  const busGeo = mergeGeometries([
    panel(.067,2.78,.067,1.32,0x657377), panel(.474,.617,.09,2.461,0xf4ecdc),
    panel(.474,.164,.101,2.69,0xf6b822), panel(.308,.132,.102,2.459,0x24323c),
    panel(.35,.04,.102,2.259,0x365886),
  ]);
  const inst = new THREE.InstancedMesh(busGeo, new THREE.MeshLambertMaterial({vertexColors:true}), n);
  const m4 = new THREE.Matrix4();
  world.transit.busStops.forEach((s, i) => { const [x, y] = curbside(net, s.x, s.y); m4.makeTranslation(x, (x === s.x && y === s.y ? heights.get(s)! : surface(x, y)) - .02, -y); inst.setMatrixAt(i, m4); });
  inst.userData = { layer: 'busstop' };
  inst.castShadow = true;
  inst.computeBoundingSphere();
  group.add(inst);
  // Enamel stop flags share one canvas and the same pole transforms.
  const flag=document.createElement('canvas');
  flag.width=256;flag.height=336;
  const ink=flag.getContext('2d')!;
  ink.fillStyle='#f5f1e6';ink.fillRect(0,0,256,336);
  ink.fillStyle='#f8ba24';ink.fillRect(0,0,256,93);
  ink.fillStyle='#17222b';ink.textAlign='center';ink.font='bold 65px Arial';ink.fillText('BUS',128,71);
  ink.beginPath();ink.arc(128,194,76,0,Math.PI*2);ink.lineWidth=10;ink.strokeStyle='#17222b';ink.stroke();
  ink.fillRect(76,150,104,25);ink.fillRect(115,166,26,82);
  ink.fillStyle='#224872';ink.fillRect(0,288,256,48);
  ink.fillStyle='#ffffff';ink.font='bold 32px Arial';ink.fillText('BUS STOP',128,324);
  const map=new THREE.CanvasTexture(flag);map.colorSpace=THREE.SRGBColorSpace;map.anisotropy=4;
  const faces=new THREE.InstancedMesh(new THREE.PlaneGeometry(.474,.617).translate(0,2.461,.054),
    new THREE.MeshStandardMaterial({map,roughness:.52}),n*2);
  const reverse=new THREE.Matrix4().makeRotationY(Math.PI);
  for(let i=0;i<n;i++){
    inst.getMatrixAt(i,m4);
    faces.setMatrixAt(2*i,m4);
    faces.setMatrixAt(2*i+1,m4.multiply(reverse));
  }
  faces.receiveShadow=true;
  group.add(faces);
  pickables.push(inst);
  return { group, markers, pickables };
}

// Footprints arrive one refinement stage after roads. Keep inferred walks
// separate so the mapped network can already be displayed during download.
export async function buildMissingWalks(net: RoadNet, ground: Ground, fp: import('./footprints').Footprints) {
  const rb = new RibbonBuilder(ground);
  const thematic = new THREE.Color(ROAD_COLOURS.sidewalk), real = new THREE.Color(REAL_COLOURS.sidewalk);
  let start = performance.now();
  for (const s of net.segs) {
    const r = net.roads[s.ri];
    if (!s.drive || r.bridge || r.tunnel || !['primary','secondary','tertiary','residential','unclassified','living_street'].includes(r.hw)) continue;
    if (performance.now() - start > 14) { await nextFrame(); start = performance.now(); }
    const width = ['primary','secondary','tertiary'].includes(r.hw) ? 2 : 1.6;
    const count = Math.ceil(s.len / 3), step = s.len / count;
    for (const side of [-1, 1]) {
      const off = side * (s.halfW + width / 2 - .08);
      let run = -1;
      for (let i = 0; i <= count; i++) {
        const d = (i + .5) * step;
        const x = s.ax + d*s.hx, y = s.ay + d*s.hy;
        const cx = x - off*s.hy, cy = y + off*s.hx;
        const clear = i < count &&
          !net.nearest(x, y, s.halfW + 4.5, t => net.roads[t.ri].kind === 'sidewalk' &&
            Math.abs(s.hx*t.hx + s.hy*t.hy) > .78,
            (t, lateral) => lateral * side * (s.hx*t.hx + s.hy*t.hy) < 0) &&
          !net.nearest(cx, cy, 23, t => t.drive && t.ri !== s.ri && !net.roads[t.ri].bridge && !net.roads[t.ri].tunnel,
            (t, _, dist) => dist < t.halfW + Math.abs(s.hx*t.hy - s.hy*t.hx)*step/2 + width/2) &&
          !fp.overlaps(cx, cy, s.hx, s.hy, step/2, width/2);
        if (clear && run < 0) run = i;
        if (!clear && run >= 0) {
          const point = (k: number) => [s.ax + s.hx*k*step, s.ay + s.hy*k*step];
          rb.add([...point(run), ...point(i)], width, .40, thematic, s.ri, off, undefined, real, [1,width/2,0,0]);
          run = -1;
        }
      }
    }
  }
  const flat = ribbonMaterial(-2), concrete = roadMaterial(-2);
  const mesh = rb.build(flat, 'Estimated sidewalks');
  return { mesh, setRealistic(on: boolean) {
    mesh.material = on ? concrete : flat;
    const colours = mesh.geometry.userData.colours;
    mesh.geometry.setAttribute('color', on ? colours.real : colours.thematic);
  } };
}
