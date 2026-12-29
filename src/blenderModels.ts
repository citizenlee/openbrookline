import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { nextFrame, type StreetObject } from './data';

import { contactMaterial, contactPlane, contactTexture } from './contact';
import { people, objectSeed } from './localPlacement';
import type { ObjectHeights } from './objectGround';

const furniture: Record<string,string> = {
  bike:'bicycle_rider', bench:'sidewalk_bench', lamp:'street_lamp_01', rack:'bike_rack', mailbox:'usps_collection_box'
};
type Part = { mesh:T.InstancedMesh, local:T.Matrix4 };

// Illustrative static meshes. Preserve the GLB node transforms, including the offset of the pram.
export class BlenderModels {
  private parts = new Map<string,Part[]>();
  private transform = new T.Matrix4();
  private tilt = new T.Matrix4();
  private composed = new T.Matrix4();
  constructor(group:T.Group, invalidate:()=>void) {
    const loader = new GLTFLoader();
    // Smaller assets first. Each worker waits for decoding and a paint before taking another.
    const queue = [furniture.rack, furniture.mailbox, furniture.bike, ...people.slice().sort((a,b) =>
      Number(b.endsWith('_student')) - Number(a.endsWith('_student'))), furniture.lamp, furniture.bench];
    const worker = async () => {
      while (queue.length) {
        const name = queue.shift()!;
        try {
          const {scene} = await loader.loadAsync(import.meta.env.BASE_URL+'models/blender/'+name+'.glb');
          scene.updateMatrixWorld(true);
          // The interactive rider has a full pedalling rig. Reuse the bicycle
          // from the posed Blender composition at racks, batched by finish.
          if(name===furniture.bike){
            const byFinish=new Map<T.Material,T.BufferGeometry[]>();
            scene.traverse(node=>{
              if(!(node instanceof T.Mesh) || /^(Rider|Forearm|Hand|Shin|Shoe|Thigh|UpperArm)/.test(node.name)) return;
              const g=node.geometry.index?node.geometry.toNonIndexed():node.geometry.clone();
              g.applyMatrix4(node.matrixWorld).rotateY(Math.PI/2);
              for(const key of Object.keys(g.attributes)) if(key!=='position' && key!=='normal') g.deleteAttribute(key);
              if(!byFinish.has(node.material)) byFinish.set(node.material,[]);
              byFinish.get(node.material)!.push(g);
            });
            scene.clear();
            for(const [mat,parts] of byFinish) scene.add(new T.Mesh(mergeGeometries(parts),mat));
            scene.updateMatrixWorld(true);
          }
          const parts:Part[]=[];
          scene.traverse(node=>{
            if(!(node instanceof T.Mesh)) return;
            const material = node.material as T.MeshStandardMaterial;
            if(/_opacity$/.test(material.name)) {
              material.alphaTest=.36;
              material.transparent=false;
              material.depthWrite=true;
              material.side=T.DoubleSide;
            } else if(material.transparent) material.depthWrite=false;
            // Preserve painted and powder-coated finishes in the outdoor environment.
            material.metalness=Math.min(material.metalness,.36);
            const mesh=new T.InstancedMesh(node.geometry,material,128);
            mesh.name=name;
            mesh.count=0;
            mesh.castShadow=!material.transparent;
            mesh.receiveShadow=true;
            group.add(mesh);
            parts.push({mesh,local:node.matrixWorld.clone()});
          });
          if(parts.length) this.parts.set(name,parts);
          invalidate();
        } catch (error) {
          console.warn('Using procedural fallback for '+name,error);
        }
        await nextFrame();
      }
    };
    void worker();
    void worker();
  }
  reset() {
    for(const parts of this.parts.values()) for(const {mesh} of parts) mesh.count=0;
  }
  place(o:StreetObject,heights:ObjectHeights) {
    const local=heights.locals.get(o);
    const name=local?.name??furniture[o.kind];
    const parts=this.parts.get(name);
    if(!parts || parts[0].mesh.count>=parts[0].mesh.instanceMatrix.count) return false;
    this.transform.makeRotationY(local?.angle??o.angle);
    const slope=heights.slope.get(o);
    if(slope) this.transform.multiply(local?this.tilt.makeRotationX(-slope):this.tilt.makeRotationZ(slope));
    this.transform.setPosition(o.x,heights.get(o)!-(o.kind==='bike'?.012:0),-o.y);
    if(o.kind==='bike' && slope) this.transform.multiply(this.tilt.makeTranslation(.34*Math.tan(slope),0,0));
    for(const {mesh,local} of parts)
      mesh.setMatrixAt(mesh.count++,this.composed.multiplyMatrices(this.transform,local));
    return true;
  }
  finish() {
    for(const parts of this.parts.values()) for(const {mesh} of parts) {
      mesh.visible=mesh.count>0;
      if(!mesh.visible) continue;
      mesh.instanceMatrix.needsUpdate=true;
      mesh.computeBoundingSphere();
    }
  }
}

// ------------------------------------------------------------------ animated pedestrians
// Rigged Microsoft Rocketbox characters (MIT). Placement and walking are illustrative: anchors come from
// the street-object sampler, and walkers pace along the same OSM sidewalk way their anchor was sampled on.
const WALKERS: Record<string,{file:string,speed:number}> = {
  young_professional:{file:'person_young_professional_anim',speed:1.32},
  student:{file:'person_student_anim',speed:1.38},
  medical_female:{file:'person_medical_female_anim',speed:1.18},
  older:{file:'person_older_anim',speed:.85},
};
const IDLERS: Record<string,string> = { resident:'person_resident_anim', parent_stroller:'person_parent_stroller_anim' };
/** 'person_medical_female_posed' → 'medical_female' */
export const personType = (name:string) => name.replace(/^person_/,'').replace(/_posed$/,'');

export type PersonProto = {
  scene:T.Object3D, clip:T.AnimationClip,
  /** ground speed (m/s) at which the clip's planted feet do not slide, at time scale 1 */
  natural:number,
  /** rotation that brings the model's forward axis to local +Z */
  yaw:number,
  /** rotation keys fixed by repairClip (exported walk loops carry isolated 180° bone flips) */
  repaired:number,
};
type Proto = PersonProto;
type Path = { c:number[], cum:number[], lo:number, hi:number, lateral:number };
type Actor = {
  type:string, root:T.Object3D, mixer:T.AnimationMixer, action:T.AnimationAction, proto:Proto,
  o?:StreetObject, path?:Path, s:number, dir:number, speed:number, lift:number,
  yaw:number, turn:number, x:number, y:number,
};
type Ground = (x:number,y:number)=>number;

const wrap = (a:number) => Math.atan2(Math.sin(a),Math.cos(a));

/** One download and decode per character, shared by the street pedestrians and the transit riders. */
const people3d = new Map<string,Promise<PersonProto>>();
export function loadPerson(type:string):Promise<PersonProto> {
  let entry=people3d.get(type);
  if(!entry) {
    const file=WALKERS[type]?.file??IDLERS[type];
    entry=new GLTFLoader().loadAsync(import.meta.env.BASE_URL+'models/blender/'+file+'.glb').then(gltf=>{
      const clip=gltf.animations[0];
      if(!clip) throw new Error(file+' has no animation');
      fixRocketbox(gltf.scene);
      const repaired=repairClip(clip);
      return {scene:gltf.scene,clip,repaired,...calibrate(gltf.scene,clip,type in WALKERS)};
    });
    people3d.set(type,entry);
  }
  return entry;
}

/** A dressed clone facing local +Z. `n` picks the clothing wash and the day pack. */
export function clonePerson(proto:PersonProto,type:string,n:number) {
  const root=new T.Group();
  const body=cloneSkinned(proto.scene);
  body.rotation.y=proto.yaw;
  root.add(body);
  dress(body,n);
  if(type==='student' || (type==='resident' && n%2===0)) backpack(body,n);
  return {root,body};
}

/** Another character's clip for the same skeleton: joint rotations and the pelvis sway, keeping this body's own
 * bone lengths. Returns the ground speed at which its feet do not slide on this body. */
export function borrowClip(proto:PersonProto,clip:T.AnimationClip,walk:boolean) {
  const tracks=clip.tracks.filter(t=>t instanceof T.QuaternionKeyframeTrack || /Pelvis\.position$/.test(t.name));
  const borrowed=new T.AnimationClip(clip.name,clip.duration,tracks);
  return {clip:borrowed,natural:calibrate(proto.scene,borrowed,walk).natural};
}

export class AnimatedPeople {
  group = new T.Group();
  /** pedestrians animated at once (10 on low quality: phones and fanless laptops) */
  cap = 18;
  readonly radius = 75;
  /** soft shade under each pair of shoes (and the pram) */
  private contacts = new T.InstancedMesh(contactPlane(1,1,.016),contactMaterial(contactTexture(1,.05,1),.62),32);
  private decal = new T.Matrix4();
  private protos = new Map<string,Proto>();
  private stroller:T.Object3D|null = null;
  private free:Actor[] = [];
  private made = 0;
  readonly active = new Map<StreetObject,Actor>();
  private loading = false;
  constructor(private ground:Ground, private ways:Map<string,number[]>, private onLoad:()=>void) {
    this.group.name='animated-people';
    this.contacts.frustumCulled=false;
    this.contacts.count=0;
    this.group.add(this.contacts);
  }
  /** Loads on first use at street level, so the aerial view never pays for the characters. */
  load() {
    if(this.loading) return;
    this.loading=true;
    const jobs=[...Object.keys(WALKERS),...Object.keys(IDLERS)];
    jobs.sort((a,b)=>Number(b==='student')-Number(a==='student')); // smallest file first
    const strollerReady=new GLTFLoader().loadAsync(import.meta.env.BASE_URL+'models/blender/stroller.glb').then(g=>{
      g.scene.traverse(n=>{ if((n as T.Mesh).isMesh){ n.castShadow=true; n.receiveShadow=true; } });
      this.stroller=g.scene;
    }).catch(e=>console.warn('No stroller model',e));
    const worker=async()=>{
      while(jobs.length) {
        const type=jobs.shift()!;
        try {
          const proto=await loadPerson(type);
          if(type==='parent_stroller') await strollerReady;
          this.protos.set(type,proto);
          this.onLoad();
        } catch(error) { console.warn('Animated '+type+' unavailable; using the posed model',error); }
        await nextFrame();
      }
    };
    void worker(); void worker();
  }
  has(type:string) { return this.protos.has(type); }
  /** test hook: loaded types with measured gait, and where each animated character is */
  debug() {
    return {
      repairedKeys:[...this.protos.values()].reduce((n,p)=>n+p.repaired,0),
      loaded:[...this.protos].map(([k,p])=>({type:k,natural:+p.natural.toFixed(2),yaw:+p.yaw.toFixed(2)})),
      actors:[...this.active.values()].map(a=>({type:a.type,x:+a.x.toFixed(2),y:+a.y.toFixed(2),walking:!!a.path,speed:+a.speed.toFixed(2),timeScale:+a.action.timeScale.toFixed(2)})),
    };
  }

  /** Animate the nearest people (list sorted by distance); everyone else stays a static instance. */
  assign(list:StreetObject[], heights:ObjectHeights) {
    const keep=new Set<StreetObject>();
    for(const o of list) {
      if(keep.size>=this.cap) break;
      const type=personType(heights.locals.get(o)?.name??'');
      if(this.protos.has(type)) keep.add(o);
    }
    for(const [o,a] of this.active) if(!keep.has(o)) { this.active.delete(o); a.root.visible=false; a.action.stop(); this.free.push(a); }
    for(const o of keep) {
      if(this.active.has(o)) continue;
      const local=heights.locals.get(o)!, type=personType(local.name);
      const a=this.actor(type);
      this.place(a,o,local.angle,heights.get(o)!);
      this.active.set(o,a);
    }
  }

  private actor(type:string):Actor {
    const i=this.free.findIndex(a=>a.type===type);
    if(i>=0) return this.free.splice(i,1)[0];
    const proto=this.protos.get(type)!;
    const {root,body}=clonePerson(proto,type,this.made++);
    if(type==='parent_stroller' && this.stroller) {
      // same offset as the Blender composition of person_parent_stroller.glb: pram 0.895 m ahead, handle at the hands
      const pram=this.stroller.clone();
      pram.position.z=.895;
      root.add(pram);
    }
    const mixer=new T.AnimationMixer(body);
    const action=mixer.clipAction(proto.clip);
    this.group.add(root);
    return {type,root,mixer,action,proto,s:0,dir:1,speed:0,lift:0,yaw:0,turn:0,x:0,y:0};
  }

  private place(a:Actor,o:StreetObject,angle:number,h:number) {
    const seed=objectSeed(o);
    const rnd=(k:number)=>((seed>>>k)&255)/255;
    a.o=o; a.x=o.x; a.y=o.y; a.turn=0;
    // Moving feet follow the current sidewalk triangles, even across changes
    // in curb height. Preserve the sampled placement of stationary actors.
    a.lift=h-this.ground(o.x,o.y);
    a.yaw=angle; a.path=undefined;
    a.action.reset().play();
    a.action.time=rnd(3)*a.proto.clip.duration;
    const walker=WALKERS[a.type];
    if(walker) {
      a.speed=walker.speed*(.92+.16*rnd(11));
      a.action.timeScale=a.speed/a.proto.natural;
      const path=this.path(o, 10+8*rnd(19));
      if(path) {
        a.path=path;
        const fx=Math.sin(angle), fy=-Math.cos(angle); // model forward in data coordinates
        a.s=project(path.c,path.cum,o.x,o.y).s;
        const [,,tx,ty]=pointAt(path,a.s);
        a.dir=fx*tx+fy*ty>=0?1:-1;
      }
    } else {
      a.speed=0;
      a.action.timeScale=.85+.3*rnd(11);
    }
    this.pose(a,0,true);
    a.root.visible=true;
  }

  private path(o:StreetObject,len:number):Path|undefined {
    const c=o.sourceId?this.ways.get(o.sourceId):undefined;
    if(!c || c.length<4) return;
    const cum=[0];
    for(let i=2;i<c.length;i+=2) cum.push(cum[cum.length-1]+Math.hypot(c[i]-c[i-2],c[i+1]-c[i-1]));
    const total=cum[cum.length-1];
    const {s,lateral}=project(c,cum,o.x,o.y);
    if(Math.abs(lateral)>3 || total<4) return;
    let lo=Math.max(.5,s-len/2), hi=Math.min(total-.5,s+len/2);
    if(hi-lo<4) return;
    return {c,cum,lo,hi,lateral};
  }

  private pose(a:Actor,dt:number,snap=false) {
    if(a.path) {
      const p=a.path;
      if(a.turn>0) {
        // stepping round at the end of the stretch: slow the gait, swing the heading
        a.turn=Math.max(0,a.turn-dt);
        a.action.timeScale=.55*a.speed/a.proto.natural;
        if(a.turn===0) a.action.timeScale=a.speed/a.proto.natural;
      } else {
        a.s+=a.dir*a.speed*dt;
        if(a.s>=p.hi || a.s<=p.lo) { a.s=Math.max(p.lo,Math.min(p.hi,a.s)); a.dir=-a.dir; a.turn=1.3; }
      }
      const [x,y,tx,ty]=pointAt(p,a.s);
      a.x=x; a.y=y;
      const want=Math.atan2(tx*a.dir,-ty*a.dir);
      a.yaw+=wrap(want-a.yaw)*Math.min(1,dt*(a.turn>0?3.2:6));
      if(snap) a.yaw=want;
    }
    a.root.position.set(a.x,this.ground(a.x,a.y)+(a.path?0:a.lift),-a.y);
    a.root.rotation.y=a.yaw;
  }

  /** Per frame: advance gaits and walk along the sidewalks. */
  tick(dt:number) {
    if(!this.group.visible) return;
    let n=0;
    for(const a of this.active.values()) {
      this.pose(a,dt); a.mixer.update(dt);
      if(n>=32) continue;
      const pram=a.type==='parent_stroller';
      this.decal.makeRotationY(a.yaw).scale(new T.Vector3(.74,1,.94));
      this.decal.elements[12]+=a.x; this.decal.elements[13]+=a.root.position.y; this.decal.elements[14]-=a.y;
      this.contacts.setMatrixAt(n++,this.decal);
      if(pram && n<32){
        const x=a.x+.895*Math.sin(a.yaw), z=-a.y+.895*Math.cos(a.yaw);
        this.decal.makeRotationY(a.yaw).scale(new T.Vector3(.86,1,1.25))
          .setPosition(x,this.ground(x,-z),z);
        this.contacts.setMatrixAt(n++,this.decal);
      }
    }
    this.contacts.count=n;
    this.contacts.instanceMatrix.needsUpdate=true;
  }
}

/** Clothing washes, so two people of the same type do not match. Skin and hair keep their own materials. */
const WASH=[0xffffff,0xb9c9e2,0xe2c3ae,0xb4cdbb,0xd3bfd9,0xe6d9ac,0xa9b3bf,0xdfb0ab];
function dress(body:T.Object3D,n:number) {
  body.traverse(node=>{
    const mesh=node as T.Mesh;
    if(!mesh.isMesh || Array.isArray(mesh.material) || !/_body$/.test(mesh.material.name)) return;
    const m=mesh.material.clone() as T.MeshStandardMaterial;
    m.color.multiply(new T.Color(WASH[(n*3)%WASH.length]));
    mesh.material=m;
  });
}

const PACKS=[0x23344c,0x7d2f2b,0x2f4a3b,0x33343a,0x8a6a2f,0x4a3a5c];
let packGeo:T.BufferGeometry[]|undefined;
/** A day pack carried on the upper spine, so it moves with the walk. Measured from the bind pose. */
function backpack(body:T.Object3D,n:number) {
  const spine=body.getObjectByName('Bip01_Spine2')??body.getObjectByName('Bip01 Spine2');
  if(!spine) return;
  packGeo??=[
    new RoundedBoxGeometry(.31,.44,.15,3,.055),
    new RoundedBoxGeometry(.25,.19,.06,2,.026).translate(0,-.09,-.095),
    new T.TorusGeometry(.035,.008,5,12).translate(0,.232,.01),
    new T.BoxGeometry(.235,.008,.012).translate(0,.075,-.076),
  ];
  const cloth=new T.MeshStandardMaterial({color:PACKS[n%PACKS.length],roughness:.86});
  const dark=new T.MeshStandardMaterial({color:0x17181b,roughness:.7});
  const pack=new T.Group();
  packGeo.forEach((g,i)=>{ const m=new T.Mesh(g,i<2?cloth:dark); m.castShadow=m.receiveShadow=true; pack.add(m); });
  for(const side of [-1,1]) {
    const strap=new T.Mesh(new T.TubeGeometry(new T.CatmullRomCurve3([[.1,.18,.06],[.115,.25,.13],[.12,.2,.255],[.125,.03,.27],[.14,-.13,.18],[.13,-.17,.05]]
      .map(([x,y,z])=>new T.Vector3(x*side,y,z))),18,.013,5),dark);
    strap.castShadow=true;
    pack.add(strap);
  }
  // Rocketbox faces +Z before the yaw correction. Express the pack in the spine's own frame.
  const holder=new T.Object3D(), yaw=body.rotation.y;
  body.rotation.y=0;
  body.updateMatrixWorld(true);
  const at=new T.Vector3().setFromMatrixPosition(spine.matrixWorld);
  holder.position.copy(at).add(new T.Vector3(-Math.sin(yaw)*.17,-.03,-Math.cos(yaw)*.17));
  holder.rotation.y=-yaw;
  holder.updateMatrixWorld(true);
  holder.matrix.copy(spine.matrixWorld).invert().multiply(holder.matrixWorld);
  holder.matrix.decompose(holder.position,holder.quaternion,holder.scale);
  body.rotation.y=yaw;
  holder.add(pack);
  spine.add(holder);
}

/** The exported walk loops contain isolated keys where a bone flips ~180° for one frame (seen as a figure
 * folding over mid-stride). A key that disagrees with at least 3 of its 4 nearest neighbours by more than
 * 0.8 rad (a walking joint turns < 0.3 rad per 1/30 s) is replaced by a slerp between the nearest good keys. */
function repairClip(clip:T.AnimationClip) {
  let fixed=0;
  const a=new T.Quaternion(), b=new T.Quaternion(), q=new T.Quaternion();
  for(const track of clip.tracks) {
    if(!(track instanceof T.QuaternionKeyframeTrack)) continue;
    const v=track.values, times=track.times, n=times.length;
    if(n<5) continue;
    const at=(i:number,out:T.Quaternion)=>out.fromArray(v,((i%n)+n)%n*4);
    const bad:boolean[]=[];
    for(let i=0;i<n;i++) {
      at(i,a);
      let off=0;
      for(const d of [-2,-1,1,2]) if(a.angleTo(at(i+d,b))>.8) off++;
      bad.push(off>=3);
    }
    if(!bad.includes(true) || bad.every(Boolean)) continue;
    for(let i=0;i<n;i++) {
      if(!bad[i]) continue;
      let lo=i-1, hi=i+1;
      while(bad[((lo%n)+n)%n]) lo--;
      while(bad[hi%n]) hi++;
      const t=(i-lo)/(hi-lo);
      q.slerpQuaternions(at(lo,a),at(hi,b),t).toArray(v,i*4);
      fixed++;
    }
  }
  return fixed;
}

/** Rocketbox hair and lashes: cut-out instead of blended, so they sort and shadow correctly. */
function fixRocketbox(scene:T.Object3D) {
  scene.traverse(n=>{
    const mesh=n as T.SkinnedMesh;
    if(!mesh.isMesh) return;
    mesh.castShadow=true; mesh.receiveShadow=true;
    // skinned bounds come from the bind pose; never cull an animated character
    if(mesh.isSkinnedMesh) mesh.frustumCulled=false;
    for(const m of (Array.isArray(mesh.material)?mesh.material:[mesh.material]) as T.MeshStandardMaterial[]) {
      if(/_opacity$/.test(m.name) || m.transparent) {
        m.alphaTest=.36; m.transparent=false; m.depthWrite=true; m.side=T.DoubleSide;
      }
      m.metalness=Math.min(m.metalness,.1);
      m.envMapIntensity=.6;
    }
  });
}

/** Measure the in-place walk: the forward axis and the speed at which planted feet don't slide. */
function calibrate(scene:T.Object3D,clip:T.AnimationClip,walk:boolean) {
  if(!walk) return {natural:1,yaw:0};
  const body=cloneSkinned(scene);
  const mixer=new T.AnimationMixer(body);
  mixer.clipAction(clip).play();
  const feet=['L','R'].map(s=>body.getObjectByName('Bip01_'+s+'_Foot')??body.getObjectByName('Bip01 '+s+' Foot')).filter(Boolean) as T.Object3D[];
  if(feet.length<2) return {natural:1.25,yaw:0};
  const N=48, dt=clip.duration/N, v=new T.Vector3();
  let natural=0, yaw=0;
  const zs=feet.map(()=>[] as number[]), xs=feet.map(()=>[] as number[]);
  for(let i=0;i<N;i++) {
    mixer.setTime(i*dt);
    body.updateMatrixWorld(true);
    feet.forEach((f,k)=>{ f.getWorldPosition(v); zs[k].push(v.z); xs[k].push(v.x); });
  }
  // stride axis = the horizontal axis along which the feet travel most
  const range=(a:number[])=>Math.max(...a)-Math.min(...a);
  const alongZ=range(zs[0])>=range(xs[0]);
  let back=0, total=0, stroke=0;
  feet.forEach((_,k)=>{
    const a=alongZ?zs[k]:xs[k];
    // a planted foot moves backward slowly for most of the cycle; that sign gives forward
    let neg=0;
    for(let i=0;i<N;i++) {
      const d=a[(i+1)%N]-a[i];
      if(d<0) neg++;
    }
    back+=neg; total+=N;
    stroke+=range(a);
  });
  const forwardPositive=back>total/2; // feet mostly drifting toward -axis → the body faces +axis
  // stance ≈ 60% of the cycle; the planted foot covers the stroke in that time
  natural=(stroke/feet.length)/(.6*clip.duration);
  // model forward (+axis) → local +Z
  if(alongZ) yaw=forwardPositive?0:Math.PI;
  else yaw=forwardPositive?-Math.PI/2:Math.PI/2;
  natural=Math.max(.6,Math.min(1.8,natural||1.25));
  return {natural,yaw};
}

function project(c:number[],cum:number[],x:number,y:number) {
  let best=Infinity, s=0, lateral=0;
  for(let i=0,j=0;i+3<c.length;i+=2,j++) {
    const ax=c[i],ay=c[i+1],dx=c[i+2]-ax,dy=c[i+3]-ay, L=Math.hypot(dx,dy)||1;
    const t=Math.max(0,Math.min(L,((x-ax)*dx+(y-ay)*dy)/L));
    const px=ax+dx/L*t, py=ay+dy/L*t, d=Math.hypot(x-px,y-py);
    if(d<best) { best=d; s=cum[j]+t; lateral=(dx*(y-ay)-dy*(x-ax))/L; }
  }
  return {s,lateral};
}

/** Position (with the anchor's lateral offset, + = left) and unit tangent at arc length s. */
function pointAt(p:Path,s:number):[number,number,number,number] {
  const {c,cum}=p;
  let j=0;
  while(j<cum.length-2 && cum[j+1]<s) j++;
  const ax=c[2*j],ay=c[2*j+1],dx=c[2*j+2]-ax,dy=c[2*j+3]-ay,L=Math.hypot(dx,dy)||1;
  const ux=dx/L, uy=dy/L, t=s-cum[j];
  return [ax+ux*t-uy*p.lateral, ay+uy*t+ux*p.lateral, ux, uy];
}
