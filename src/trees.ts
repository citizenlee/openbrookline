import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as THREE from 'three';
import type { Tree, World } from './data';
import { ENV } from './env';

// Crown geometry is ILLUSTRATIVE: the inventory records trunk diameter (DBH,
// inches), not canopy. We draw crowns with a simple generic rule so the street
// reads correctly; this is documented in BASELINE.md.
export function treeForm(t: Tree) {
  // Keep the two young Harvard St trees within 9 m of the bowed marquee
  // low and compact in both LODs. Preserve inventory positions and picking.
  if (t.id === 'tree-13940' || t.id === 'tree-10406')
    return { height: 3.75, crownR: .72, trunkH: 2.15, clearance: 2.15, trimmed: true };
  const dbh = t.dbh && t.dbh > 0 && !t.dbhSuspect ? t.dbh : 14;
  const height = Math.min(24, Math.max(4.5, 3.5 + 0.48 * dbh));
  const crownR = Math.min(8, Math.max(1.4, 1.1 + 0.13 * dbh));
  return { height, crownR, clearance: 2.95, trunkH: Math.max(1.8, height - crownR * 1.5) };
}

/** Conservative bounds for the illustrative foliage cards in both detail levels. */
export function crownEnvelope(t: Tree, i: number, f = treeForm(t)) {
  const squash = t.genus === 'Pinus' || t.genus === 'Picea' ? 1.5 : f.trimmed ? .9 : .79+.235*Math.sin(i*73);
  const center = t.g + Math.max(f.clearance, f.trunkH-.38*f.crownR) + f.crownR*squash*1.25;
  return { center, squash, r: f.crownR * 1.55, z: center + f.crownR * squash * 1.5 };
}

const GENUS_TINT: Record<string, string> = {
  Acer: '#7f9f5a', Quercus: '#6f8f4e', Tilia: '#8aa660', Gleditsia: '#9db56a', Malus: '#93a865', Pyrus: '#8ca25c',
  Prunus: '#94a86a', Zelkova: '#7a9a56', Ulmus: '#7c9b57', Platanus: '#86a35e', Ginkgo: '#a3b765', Pinus: '#5b7a4a',
  Picea: '#55734a', Cercis: '#8e9f63', Amelanchier: '#93a666', Syringa: '#8fa265', Liquidambar: '#7a9658', Betula: '#94ad6b',
};

// Illustrative sprays of overlapping leaves. Mips filter individual leaves into
// larger masses at distance. The same alpha test cuts the shadow silhouette.
function texture(leaves: boolean) {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const ctx = c.getContext('2d')!;
  let seed=leaves?41:18;
  const rand=()=>(seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296;
  if (leaves) {
    for (let i = 0; i < 78; i++) {
      const a = rand()*6.28, r = Math.sqrt(rand())*198;
      const x = 256 + Math.cos(a)*r, y = 256 + Math.sin(a)*r;
      const light = 42 + rand()*41 + (256-y)*.08;
      for (let j = 0; j < 33; j++) {
        const angle = rand()*6.28, d = rand()*49;
        const hue=62+rand()*33;
        ctx.fillStyle='hsl('+hue+' 27% '+(light+rand()*16)+'%)';
        ctx.beginPath();
        ctx.ellipse(x+d*Math.cos(angle),y+d*Math.sin(angle),3+rand()*6,1.6+rand()*3,angle,0,Math.PI*2);
        ctx.fill();
      }
    }
  } else {
    ctx.fillStyle = '#645346'; ctx.fillRect(0,0,512,512);
    for (let i=0;i<6500;i++) {
      const x=rand()*512, y=rand()*570-58;
      ctx.strokeStyle = rand()<.6 ? '#2b211d66' : '#c4ad8b55';
      ctx.lineWidth = 1+rand()*2;
      ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(x+rand()*6-3,y+rand()*54); ctx.stroke();
    }
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

function sprays(low = false) {
  const cards = [];
  const count=low ? 21 : 34;
  for (let i=0;i<count;i++) {
    const a=i*2.4, h=(i+.5)/count*1.44-.72;
    const r=(.62+.245*Math.sin(i*37))*Math.sqrt(1-h*h*1.6);
    const size=(low?1.24:.98)+.24*Math.cos(i*13.5);
    // A shallow fold keeps the spray from disappearing edge-on.
    const card = new THREE.PlaneGeometry(size,size*.88,low ? 2 : 4,low ? 1 : 3);
    const pos=card.getAttribute('position');
    for(let j=0;j<pos.count;j++){
      pos.setZ(j,.21-.38*(pos.getX(j)**2+pos.getY(j)**2));
    }
    card.rotateX(Math.sin(i*31)*.62).rotateY(a+1.1).translate(r*Math.cos(a)+.14*h,h+.105*Math.sin(i*11),r*Math.sin(a));
    const p=card.getAttribute('position'), n=card.getAttribute('normal');
    for(let j=0;j<p.count;j++) {
      const v=new THREE.Vector3().fromBufferAttribute(p,j).normalize();
      n.setXYZ(j,v.x,v.y,v.z);
    }
    cards.push(card);
  }
  return mergeGeometries(cards);
}

// Test the actual ribbon triangles, including mitered bends. Suppress conflicting
// street-level instances only. Atlas locations and inventory IDs stay unchanged.
function treeSites(world:World, ribbons:THREE.Mesh[]) {
  const trees=world.trees;
  const verges=new Map<number,THREE.Vector3>();
  const blocked=new Set<number>(), beds=new Map<number,THREE.Matrix4>();
  const cells=new Map<number,number[]>();
  trees.forEach((t,i)=>{
    const k=Math.floor(t.x/12)*100000+Math.floor(-t.y/12);
    if(!cells.has(k)) cells.set(k,[]);
    cells.get(k)!.push(i);
  });
  const tri=new THREE.Triangle(), point=new THREE.Vector3(), hit=new THREE.Vector3();
  const along=new THREE.Vector3(), across=new THREE.Vector3(), up=new THREE.Vector3();
  for(const mesh of ribbons){
    const pos=mesh.geometry.getAttribute('position'), info=mesh.geometry.getAttribute('aRInfo');
    for(let j=0;j<pos.count;j+=3){
      const code=info.getX(j);
      if(![0,1,2,3,4,5,9].includes(code)) continue;
      const margin=code===3 ? 3 : .4;
      const {a,b,c}=tri;
      a.fromBufferAttribute(pos,j); b.fromBufferAttribute(pos,j+1); c.fromBufferAttribute(pos,j+2);
      const y=a.y;
      across.subVectors(hit.fromBufferAttribute(pos,j-j%6+1),a).normalize();
      tri.getNormal(up);
      if(up.y<0) up.negate();
      along.crossVectors(up,across).normalize();
      a.y=b.y=c.y=0;
      for(let x=Math.floor((Math.min(a.x,b.x,c.x)-margin)/12);x<=Math.floor((Math.max(a.x,b.x,c.x)+margin)/12);x++)
        for(let z=Math.floor((Math.min(a.z,b.z,c.z)-margin)/12);z<=Math.floor((Math.max(a.z,b.z,c.z)+margin)/12);z++)
          for(const i of cells.get(x*100000+z)??[]){
            if(blocked.has(i)) continue;
            const t=trees[i];
            point.set(t.x,0,-t.y);
            tri.closestPointToPoint(point,hit);
            const d=point.distanceTo(hit);
            if(code===3 && d>.52 && d<3 && t.src==='town'){
              verges.set(i,along.clone());
            } else if(code!==1 && code!==3){
              if(d<.38) blocked.add(i);
            } else if(d<.001 && up.y>.8){
              const height=y-(up.x*(point.x-a.x)+up.z*(point.z-a.z))/up.y;
              const lateral=Math.abs(hit.copy(point).sub(a).dot(across));
              const width=Math.min(1.12,2*lateral,2*(info.getY(j)*2-lateral));
              if(width>.48) beds.set(i,new THREE.Matrix4().makeBasis(along,up,across)
                .scale(new THREE.Vector3(1.42,1,width)).setPosition(t.x,height+.017,-t.y));
            }
          }
    }
  }
  // Hide street-mode trees whose trunk stands within 1.7 m of a surface light-rail track.
  const railSegs: number[][] = [];
  for (const rail of world.transit.rails) {
    if (rail.kind !== 'light_rail' || rail.tunnel) continue;
    const c = rail.c;
    for (let i = 2; i < c.length; i += 2) railSegs.push([c[i - 2], c[i - 1], c[i], c[i + 1]]);
  }
  if (railSegs.length) {
    trees.forEach((t, i) => {
      if (blocked.has(i)) return;
      for (const [ax, ay, bx, by] of railSegs) {
        if (Math.abs(t.x - ax) > 1.7 + Math.abs(bx - ax) || Math.abs(t.y - ay) > 1.7 + Math.abs(by - ay)) continue;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        const u = Math.max(0, Math.min(1, ((t.x - ax) * dx + (t.y - ay) * dy) / l2));
        if (Math.hypot(t.x - (ax + dx * u), t.y - (ay + dy * u)) < 1.7) { blocked.add(i); break; }
      }
    });
  }
  // Trees beside paved paths often stand on the terrain between ribbons.
  // Use the same triangle split as the terrain mesh for a flush frame.
  const {x0,y0,w,h,cell}=world.meta.terrain, heights=world.terrain;
  for(const [i,axis] of verges){
    if(beds.has(i)||blocked.has(i)) continue;
    const {x,y}=trees[i], gx=(x-x0)/cell, gy=(y-y0)/cell;
    const ix=Math.floor(gx), iy=Math.floor(gy);
    if(ix<0||iy<0||ix>=w-1||iy>=h-1) continue;
    const u=gx-ix,v=gy-iy,k=ix+iy*w;
    const upper=u+v>1;
    const dx=upper?heights[k+w+1]-heights[k+w]:heights[k+1]-heights[k];
    const dy=upper?heights[k+w+1]-heights[k+1]:heights[k+w]-heights[k];
    const z=upper?heights[k+w+1]+dx*(u-1)+dy*(v-1):heights[k]+dx*u+dy*v;
    up.set(-dx,10*cell,dy).normalize();
    across.crossVectors(axis,up).normalize();
    along.crossVectors(up,across);
    beds.set(i,new THREE.Matrix4().makeBasis(along,up,across)
      .scale(new THREE.Vector3(1.32,1,.98)).setPosition(x,z/10+.018,-y));
  }
  return {blocked,beds};
}

function treeBed(){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=256;
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle='#242324';ctx.fillRect(0,0,256,256);
  ctx.strokeStyle='#8e8173';ctx.lineWidth=3;ctx.strokeRect(4,4,248,248);
  ctx.fillStyle='#38251b';ctx.fillRect(12,12,232,232);
  for(let i=0;i<3800;i++){
    ctx.fillStyle=['#5e4030','#271c17','#76563b'][i%3];
    ctx.fillRect(14+Math.sin(i*87.2)**2*221,14+Math.sin(i*14.3)**2*224,6,3);
  }
  const shade=ctx.createRadialGradient(128,128,36,128,128,112);
  shade.addColorStop(0,'#000b');shade.addColorStop(1,'#0000');
  ctx.fillStyle=shade;ctx.fillRect(0,0,256,256);
  const map=new THREE.CanvasTexture(canvas);map.colorSpace=THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({map,roughness:.95});
}

export class TreeLayer {
  group = new THREE.Group();
  crowns: THREE.InstancedMesh;
  trunks: THREE.InstancedMesh;
  selected = -1;
  private baseColours: THREE.Color[] = [];

  private sites:ReturnType<typeof treeSites>;
  private pits:THREE.InstancedMesh;

  trees:Tree[];
  constructor(world:World, streets:THREE.Mesh, bike:THREE.Mesh, footprints:import('./footprints').Footprints) {
    const trees=this.trees=world.trees;
    this.sites=treeSites(world,[streets,bike]);
    trees.forEach((tree,i)=>{
      if(footprints.inside(tree.x,tree.y)) this.sites.blocked.add(i);
    });
    this.pits=new THREE.InstancedMesh(new THREE.PlaneGeometry().rotateX(-Math.PI/2),treeBed(),this.sites.beds.size);
    this.pits.frustumCulled=false;
    this.pits.receiveShadow=true;
    this.group.add(this.pits);
    const n = trees.length;
    const crownGeo = sprays(true);
    const trunkGeo = new THREE.CylinderGeometry(0.048, 0.221, 1, 10);
    trunkGeo.translate(0, 0.5, 0);
    const crownMat = new THREE.MeshLambertMaterial({ map:texture(true), side:THREE.DoubleSide, alphaTest:.32 });
    crownMat.onBeforeCompile = (sh) => {
      sh.uniforms.uSnow = ENV.uSnow;
      sh.uniforms.uReal = this.uReal;
      sh.uniforms.uTime = ENV.uTime;
      sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        // Vary the lean, spread and upper lobes per tree. Keep the
        // lower branches fixed where they meet the trunk.
        float phase=dot(instanceMatrix[3].xz,vec2(.57,.23));
        float tip=smoothstep(-.6,1.,position.y);
        transformed.x+=tip*.28*sin(phase);
        transformed.z+=tip*.23*cos(phase*3.);
        transformed.y+=.13*sin(phase+position.x*3.)*cos(position.z*3.1);
        transformed.x += .015 * (position.y+1.2) * sin(1.65*uTime + instanceMatrix[3].x + position.z*3.);
      `);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vUpN;').replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nvUpN = normal.y;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <alphatest_fragment>', `
// Grazing sprays can collapse into slivers as the texture mips average out.
vec2 du=dFdx(vMapUv), dv=dFdy(vMapUv);
float facing=abs(du.x*dv.y-du.y*dv.x)/max(1e-10,dot(du,du)+dot(dv,dv));
diffuseColor.a*=smoothstep(.035,.19,facing)*(1.-smoothstep(.39,.48,length(vMapUv-.5)));
#include <alphatest_fragment>`)
        .replace('#include <common>', '#include <common>\nuniform float uSnow; uniform float uReal; varying float vUpN;')
        .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= mix(1.,.88+.42*max(vUpN,0.),uReal);
float lum = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(lum * 0.95, lum * 0.92, lum * 0.85), uSnow * 0.6);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.94, 0.97), uSnow * smoothstep(0.1, 0.7, vUpN) * 0.75);`);
    };
    this.crowns = new THREE.InstancedMesh(crownGeo, crownMat, n);
    const trunkMat = new THREE.MeshLambertMaterial({ map: texture(false) });
    this.limbs = new THREE.InstancedMesh(new THREE.CylinderGeometry(.39,1,1,7), trunkMat, 12000);
    this.limbs.castShadow = this.limbs.receiveShadow = true;
    this.limbs.frustumCulled = false;
    this.group.add(this.limbs);
    this.trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    const c = new THREE.Color();
    trees.forEach((t, i) => {
      const cell = Math.floor(t.x / 200) + ',' + Math.floor(-t.y / 200);
      if (!this.grid.has(cell)) this.grid.set(cell, []);
      this.grid.get(cell)!.push(i);
      const f = treeForm(t);
      const { squash, center } = crownEnvelope(t, i, f);
      q.setFromAxisAngle(new THREE.Vector3(0,1,0), i*2.4);
      p.set(t.x, center, -t.y);
      s.set(f.crownR, f.crownR * squash, f.crownR*(.89+.13*Math.sin(i*49)));
      m.compose(p, q, s);
      this.crowns.setMatrixAt(i, m);
      p.set(t.x, t.g - 0.3, -t.y);
      const d = t.dbhSuspect ? 12 : t.dbh || 12;
      const tw = Math.max(0.6, Math.min(1.6, d / 14)); // trunk girth (illustrative), capped so trunks stay off the roadway
      s.set(tw, Math.max(f.clearance + .6, f.trunkH + 0.3 + f.crownR * 0.75), tw);
      m.compose(p, q, s);
      this.trunks.setMatrixAt(i, m);
      c.set(t.condition === 'Dead' ? '#9a9184' : t.condition === 'Poor' ? '#a3a06a' : GENUS_TINT[t.genus || ''] || (t.src === 'osm' ? '#6f8f55' : '#7d9b58'));
      // tiny deterministic jitter so rows don't look stamped
      const j = ((i * 2654435761) % 1000) / 1000 - 0.5;
      c.offsetHSL(j * .056, -.06, j * .09);
      this.baseColours.push(c.clone());
      this.crowns.setColorAt(i, c);
    });
    this.crowns.castShadow = true;
    this.crowns.receiveShadow = true;
    this.trunks.receiveShadow = true;
    this.trunks.castShadow = true;
    this.crowns.computeBoundingSphere();
    this.trunks.computeBoundingSphere();
    this.localCrowns = new THREE.InstancedMesh(sprays(),crownMat,n);
    this.localTrunks = new THREE.InstancedMesh(trunkGeo,trunkMat,n);
    for(const mesh of [this.localCrowns,this.localTrunks]){
      mesh.castShadow=mesh.receiveShadow=true;
      mesh.frustumCulled=false;
      this.group.add(mesh);
    }
    this.crowns.userData.layer = 'tree';
    this.group.add(this.crowns, this.trunks);
    this.group.name = 'trees';
  }

  select(i: number) {
    if (this.selected >= 0) this.crowns.setColorAt(this.selected, this.baseColours[this.selected]);
    this.last.x=Infinity;
    this.selected = i;
    if (i >= 0) this.crowns.setColorAt(i, new THREE.Color('#c4502f'));
    this.crowns.instanceColor!.needsUpdate = true;
  }

  private grid = new Map<string, number[]>();
  private *nearby(cam: THREE.Vector3, radius: number) {
    for (let x = Math.floor((cam.x - radius) / 200); x <= Math.floor((cam.x + radius) / 200); x++) {
      for (let z = Math.floor((cam.z - radius) / 200); z <= Math.floor((cam.z + radius) / 200); z++) {
        const indices = this.grid.get(x + ',' + z);
        if (indices) yield* indices;
      }
    }
  }

  private uReal = { value: 0 };
  private limbs: THREE.InstancedMesh;
  private last = new THREE.Vector3(Infinity,0,0);

  private localCrowns:THREE.InstancedMesh;
  private localTrunks:THREE.InstancedMesh;

  updateLod(cam: THREE.Vector3, street:boolean) {
    // Keep the inventory meshes intact for atlas rendering and instance-ID picking.
    if(this.crowns.visible===street) this.last.x=Infinity;
    this.crowns.visible=this.trunks.visible=!street;
    this.localCrowns.visible=this.localTrunks.visible=street;
    if (this.last.distanceToSquared(cam)<36) return;
    this.last.copy(cam);
    let k=0;
    const m=new THREE.Matrix4(), up=new THREE.Vector3(0,1,0);
    const limb=(a:THREE.Vector3,b:THREE.Vector3,r:number)=>{
      const axis=b.clone().sub(a), length=axis.length();
      m.compose(a.clone().lerp(b,.5),new THREE.Quaternion().setFromUnitVectors(up,axis.normalize()),new THREE.Vector3(r,length,r));
      this.limbs.setMatrixAt(k++,m);
    };
    let local=0, beds=0;
    const tint=new THREE.Color();
    for (const i of this.nearby(cam, street ? 650 : 155)) {
      const t=this.trees[i];
      const dist2=(cam.x-t.x)**2+(cam.z+t.y)**2+(cam.y-t.g)**2;
      if(street && this.sites.blocked.has(i)) continue;
      const bed=this.sites.beds.get(i);
      if(street && bed && dist2<105**2) this.pits.setMatrixAt(beds++,bed);
      if(street && dist2<650**2){
        this.crowns.getMatrixAt(i,m);
        this.localCrowns.setMatrixAt(local,m);
        this.crowns.getColorAt(i,tint);
        this.localCrowns.setColorAt(local,tint);
        this.trunks.getMatrixAt(i,m);
        this.localTrunks.setMatrixAt(local++,m);
      }
      if(dist2>155**2 || k>this.limbs.instanceMatrix.count-24) continue;
      this.crowns.getMatrixAt(i,m);
      const centre=new THREE.Vector3().setFromMatrixPosition(m);
      const {crownR:r,trunkH:h}=treeForm(t);
      for(let j=0;j<6;j++){
        const angle=i*1.73+j*2.4;
        const start=new THREE.Vector3(t.x,t.g+Math.max(2.15,h*(.52+.075*j)),-t.y);
        const fork=centre.clone().add(new THREE.Vector3(.49*Math.cos(angle),-.69+j*.098,.49*Math.sin(angle)).multiplyScalar(r));
        const width=Math.min(.125,r*.033);
        const elbow=start.clone().lerp(fork,.48);
        elbow.x+=r*.125*Math.sin(angle);
        elbow.z-=r*.125*Math.cos(angle);
        limb(start,elbow,width);
        limb(elbow,fork,width*.71);
        for(const sign of [-1,1]) limb(fork,centre.clone().add(new THREE.Vector3(.61*Math.cos(angle+sign*.43),.05+j*.074,.61*Math.sin(angle+sign*.43)).multiplyScalar(r)),width*.43);
      }
    }
    if(street){
      this.localCrowns.count=this.localTrunks.count=local;
      this.localCrowns.instanceMatrix.needsUpdate=this.localTrunks.instanceMatrix.needsUpdate=true;
      if(this.localCrowns.instanceColor) this.localCrowns.instanceColor.needsUpdate=true;
    }
    this.pits.count=beds; this.pits.instanceMatrix.needsUpdate=true;
    this.limbs.count=k;
    this.limbs.instanceMatrix.needsUpdate=true;
  }
  /** realistic look: slightly deeper foliage tones under ACES tone mapping */
  setRealistic(on: boolean) { this.uReal.value = on ? 1 : 0; }

  setEmphasis(on: boolean) {
    const mat = this.crowns.material as THREE.MeshLambertMaterial;
    mat.emissive.set(on ? '#1d3a12' : '#000000');
  }
}
