import { carShapes, carLamps, mergeGeos } from './ride';
import * as THREE from 'three';
import { pairs, type Parking } from './data';
import { cutsBox, type Footprints } from './footprints';
import { RibbonBuilder } from './linear';
import type { RoadNet } from './roadnet';
import { carContact, contactPlane } from './contact';
import { sample, parkingSpaces } from './parkingPlan';

export { parkingSpaces };

// Octagonal sections soften the shoulders and taper the nose and tail.
// Dimensions stay inside the 4.48 × 1.82 m parking collision envelope.
function coachwork(sections: number[][]) {
  const positions:number[]=[], indices:number[]=[];
  for(const [y,rear,front,w,chamfer] of sections) {
    const k=positions.length/3;
    for(const [x,z] of [[rear,-w+chamfer],[rear+chamfer,-w],[front-chamfer,-w],[front,-w+chamfer],
      [front,w-chamfer],[front-chamfer,w],[rear+chamfer,w],[rear,w-chamfer]]) positions.push(x,y,z);
    if(k) for(let j=0;j<8;j++){
      const a=k+j,b=k+(j+1)%8;
      indices.push(a-8,a,b,b,b-8,a-8);
    }
  }
  const last=positions.length/3-8;
  for(let j=1;j<7;j++) indices.push(0,j,j+1,last,last+j+1,last+j);
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

const colours = {
  metered: '#27a6b2', permit: '#a278d9', time_limited: '#d3a347', loading: '#e48b51',
  no_parking: '#bd6055', public_lot: '#259d70', osm_lane: '#deded1',
  private: '#938c80', public: '#7aa692', other: '#aaa692',
};
const paint = ['#3a4c63','#dddcd8','#762f32','#43464a','#979fa6','#2e3937','#bfbbb0','#565c67'];
type Point = { x: number; y: number };
type Pose = Point & { hx: number; hy: number; index: number };

// Small local index for clearances and rider collision checks.
class Nearby<T extends Point> {
  cells = new Map<number, T[]>();
  add(p: T) {
    const k = Math.floor(p.x/12)*10000 + Math.floor(p.y/12);
    if (!this.cells.has(k)) this.cells.set(k, []);
    this.cells.get(k)!.push(p);
  }
  any(x: number, y: number, radius: number, test: (p: T) => boolean = () => true) {
    for (let i = Math.floor((x-radius)/12); i <= Math.floor((x+radius)/12); i++)
      for (let j = Math.floor((y-radius)/12); j <= Math.floor((y+radius)/12); j++)
        for (const p of this.cells.get(i*10000+j) ?? [])
          if (Math.hypot(p.x-x,p.y-y) <= radius && test(p)) return true;
    return false;
  }
}

function inside(ring: [number, number][], x: number, y: number) {
  let yes = false;
  for (let i = 0, j = ring.length-1; i < ring.length; j = i++) {
    const [a,b] = ring[i], [c,d] = ring[j];
    if ((b > y) !== (d > y) && x < a + (c-a)*(y-b)/(d-b)) yes = !yes;
  }
  return yes;
}

export function buildParking(zones: Parking[], net: RoadNet, fp: Footprints, ground: (x:number,y:number)=>number, spaces: ReturnType<typeof parkingSpaces>, roadTop: (x:number,y:number)=>number) {
  const group = new THREE.Group(), strips = new RibbonBuilder(ground);
  const junctions = new Nearby<Point>(), restricted = new Nearby<Point>(), occupied = new Nearby<Pose>();
  const cars: Pose[] = [], meters: Pose[] = [];
  const degree = new Uint16Array(net.nodes.length);
  for (const s of net.segs) if (s.drive) { degree[s.na]++; degree[s.nb]++; }
  net.nodes.forEach(([x,y],i) => { if (degree[i] >= 3) junctions.add({x,y}); });
  const polygons: { rings: [number, number][][]; index: number }[] = [];
  zones.forEach((z,index) => {
    const colour = new THREE.Color(colours[z.kind]);
    if (z.rings) {
      for (const part of z.rings) {
        polygons.push({ rings: part.map(pairs), index });
        for (const ring of part) strips.add(ring,.55,.43,colour,index);
      }
    } else if (z.dataset === 'meters') {
      const [x,y] = z.c;
      if (!fp.inside(x,y)) meters.push({x,y,hx:1,hy:0,index});
    } else {
      strips.add(z.c,.48,.47,colour,index);
      if (['no_parking','loading','private','other'].includes(z.kind)) {
        sample(z.c, .75, 0, (x,y) => restricted.add({x,y}));
        restricted.add({x:z.c.at(-2)!,y:z.c.at(-1)!});
      }
    }
  });

  // Reserve empty slots too, so duplicate meter/OSM coverage cannot fill gaps.
  let seed = 1933;
  function reserve(p: Pose, lot = false) {
    const {x,y,hx,hy} = p;
    if (junctions.any(x,y,9.6) || restricted.any(x,y,3.5) ||
        occupied.any(x,y,lot ? 5 : 5.8) || fp.overlaps(x,y,hx,hy,2.35,1)) return;
    const near = net.nearest(x,y,22,s => {
      const kind = net.roads[s.ri].kind;
      return kind === 'crossing' || kind === 'sidewalk' || (lot && s.drive && net.roads[s.ri].hw !== 'service');
    }, (s,_,dist) => dist <= s.halfW + (net.roads[s.ri].kind === 'crossing' ? 9.6 :
      2.35*Math.abs(hx*s.hy-hy*s.hx) + Math.abs(hx*s.hx+hy*s.hy)));
    if (near) return;
    occupied.add(p);
    seed = (Math.imul(seed,1664525)+1013904223) >>> 0;
    if (seed / 4294967296 < .69) cars.push(p);
  }
  for (const space of spaces) {
    const {x,y,hx,hy,index,curbX,curbY} = space;
    if (restricted.any(curbX,curbY,2.5)) continue;
    if (zones[index].dataset === 'meters' && !restricted.any(x,y,3.5)) {
      strips.add([x-2*hx,y-2*hy,x+2*hx,y+2*hy],.32,.37,new THREE.Color(colours.metered),index);
    }
    reserve(space);
  }
  const assigned = new Map<number, number>();
  for (const {rings,index} of polygons) {
    const z = zones[index];
    if (z.kind !== 'public_lot' || !z.inventory) continue;
    const xs = rings[0].map(p=>p[0]), ys = rings[0].map(p=>p[1]);
    const xmax = Math.max(...xs), ymax = Math.max(...ys);
    let slots = assigned.get(index) ?? 0;
    for (let x = Math.min(...xs)+2.5; x < xmax && slots < z.inventory; x += 6.3)
      for (let y = Math.min(...ys)+1.3; y < ymax && slots < z.inventory; y += 5.2) {
        if (!inside(rings[0],x,y) || rings.slice(1).some(r=>inside(r,x,y)) ||
            rings.some(r=>cutsBox(r,x,y,1,0,2.35,1))) continue;
        reserve({x,y,hx:1,hy:0,index},true);
        slots++;
      }
    assigned.set(index,slots);
  }

  const material = new THREE.MeshBasicMaterial({vertexColors:true, polygonOffset:true, polygonOffsetFactor:-3,
    polygonOffsetUnits:-6, transparent:true, opacity:.78, side:THREE.DoubleSide});
  const markings = strips.build(material,'Parking zones');
  group.add(markings);
  const pickables: THREE.Mesh[] = [markings];
  const box = new THREE.BoxGeometry(), cylinder = new THREE.CylinderGeometry(.5,.5,1,10);
  const matrix = new THREE.Matrix4(), local = new THREE.Matrix4();
  // wheels rest on the drawn asphalt; car parks off the street rest on the terrain
  const detailed:Pose[]=[], distant:Pose[]=[];
  const carStyle=(p:Pose)=>Math.abs(Math.round(p.x*17+p.y*37))%5;
  const poses=new Map<Pose,THREE.Matrix4>();
  for(const p of cars){
    const {x,y,hx,hy}=p;
    const near=Math.hypot(x-1550,y-1980)<215;
    (near?detailed:distant).push(p);
    const top=roadTop(x,y);
    const at=(u:number,v:number)=>{
      const X=x+hx*u-hy*v,Y=y+hy*u+hx*v;
      const z=near ? roadTop(X,Y) : -Infinity;
      // Off the nominal carriageway, sample the projected gutter height.
      if(near && !Number.isFinite(z) && 'curbX' in p) return ground(X,Y)+.245;
      return Number.isFinite(z) ? z : ground(X,Y)+(Number.isFinite(top)?top-ground(x,y):.03);
    };
    const a=at(1.38,.8), b=at(1.38,-.8), c=at(-1.38,.8), d=at(-1.38,-.8);
    const pose=new THREE.Matrix4().makeRotationY(Math.atan2(hy,hx))
      .multiply(local.makeRotationZ(Math.atan((a+b-c-d)/5.52)))
      .multiply(local.makeRotationX(Math.atan((a+c-b-d)/3.2)))
      .setPosition(x,(a+b+c+d)/4,-y);
    // Spaces on one metered block can share a parking feature ID.
    // Vary silhouettes by position, keeping every component on one transform.
    const variant=carStyle(p);
    pose.scale(new THREE.Vector3(variant===1?.88:variant===3?.94:1,variant===2?1.13:variant===3?1.07:1,variant===1?.95:1));
    poses.set(p,pose);
  }
  // Batch the town by neighbourhood so distant parking can be culled as a unit.
  const blocks=new Map<number,Pose[]>();
  for(const p of distant){
    const key=Math.floor(p.x/650)*10000+Math.floor(p.y/650);
    if(!blocks.has(key)) blocks.set(key,[]);
    blocks.get(key)!.push(p);
  }
  function part(list: Pose[], size: number[], offsets: number[][], colour?: string, wheel = false, pick = false, shape?: THREE.BufferGeometry, roughness=.65, finish?: THREE.Material) {
    if(list===distant){
      const mat=finish ?? new THREE.MeshStandardMaterial({color:colour ?? '#ffffff',roughness});
      for(const block of blocks.values()) part(block,size,offsets,colour,wheel,pick,shape,roughness,mat);
      return;
    }
    const mesh = new THREE.InstancedMesh(shape ?? (wheel ? cylinder : box),
      finish ?? new THREE.MeshStandardMaterial({color:colour ?? '#ffffff',roughness}),list.length*offsets.length);
    mesh.receiveShadow=finish !== carContact();
    mesh.castShadow=(pick || !!shape) && finish !== carContact();
    list.forEach(({x,y,hx,hy},i) => {
      const pose=poses.get(list[i]);
      if(pose) matrix.copy(pose);
      else matrix.makeRotationY(Math.atan2(hy,hx)).setPosition(x,ground(x,y)+.40,-y);
      offsets.forEach(([a,b,c],j) => {
        local.makeRotationX(wheel ? Math.PI/2 : 0).scale(new THREE.Vector3(size[0],size[1],size[2])).setPosition(a,b,c);
        mesh.setMatrixAt(i*offsets.length+j,local.premultiply(matrix));
      });
      if (!colour && finish !== carContact()) mesh.setColorAt(i,new THREE.Color(paint[(i*17+list[i].index)%paint.length]));
    });
    if (pick) { mesh.userData.owners = list.map(p=>p.index); pickables.push(mesh); }
    group.add(mesh);
  }
  const shell=coachwork([[.24,-2.12,2.11,.81,.22],[.36,-2.23,2.23,.89,.25],
    [.69,-2.24,2.22,.905,.26],[.82,-2.18,2.13,.89,.25],[.98,-2.08,1.58,.83,.21]]);
  const glazing=coachwork([[.955,-1.85,1.4,.825,.21],[1.47,-1.22,.61,.68,.14]]);
  const roof=coachwork([[1.46,-1.27,.66,.705,.14],[1.53,-1.14,.49,.64,.15],[1.56,-.88,.27,.57,.15]]);
  const unit=[1,1,1], origin=[[0,0,0]];
  const coat=new THREE.MeshPhysicalMaterial({roughness:.32,metalness:.42,clearcoat:.55,clearcoatRoughness:.14,envMapIntensity:1});
  part(cars,unit,origin,undefined,false,false,contactPlane(2.6,5.4,.024).rotateY(Math.PI/2),0,carContact());
  // Local +z points forward on the driving model. Parking uses +x.
  const city=carShapes(), nose=carLamps(1), tail=carLamps(-1);
  const fit=(g:THREE.BufferGeometry)=>g.rotateY(Math.PI/2).scale(.985,1,.955);
  part(detailed,unit,origin,undefined,false,true,fit(city.body),0,coat);
  part(detailed,unit,origin,'#203344',false,false,fit(city.glass),0,
    new THREE.MeshPhysicalMaterial({color:0x192934,roughness:.095,metalness:.35,clearcoat:1,envMapIntensity:1.8}));
  part(detailed,unit,origin,'#18191c',false,false,fit(mergeGeos([city.trim,nose.housing,tail.housing])),.47);
  part(detailed,unit,origin,'#b21a1c',false,false,fit(tail.lens),.16);
  part(detailed,unit,origin,'#d6e5ee',false,false,fit(nose.lens),.13);
  const hubsNear=[-1.38,1.38].flatMap(a=>[-1,1].map(c=>[a*.985,.33,c*.79]));
  part(detailed,unit,hubsNear,'#171719',false,false,new THREE.CylinderGeometry(.33,.33,.215,24).rotateX(Math.PI/2),.89);
  const alloy:THREE.BufferGeometry[]=[new THREE.TorusGeometry(.205,.015,5,22),new THREE.CylinderGeometry(.061,.061,.034,12).rotateX(Math.PI/2)];
  for(let i=0;i<10;i++) alloy.push(new THREE.BoxGeometry(.024,.159,.018).translate(0,.123,0).rotateZ(i*Math.PI/5));
  part(detailed,unit,hubsNear.map(([x,y,z])=>[x,y,Math.sign(z)*.902]),'#aeb1b5',false,false,mergeGeos(alloy),.31);
  // A sealed undertray stops sunlight passing through the hollow body.
  const lower = mergeGeos([
    new THREE.BoxGeometry(4.04,.125,1.51).translate(0,.264,0),
    new THREE.BoxGeometry(.115,.143,1.35).translate(-2.208,.333,0),
    new THREE.BoxGeometry(.07,.194,.54).translate(-2.232,.551,0),
    new THREE.BoxGeometry(.036,.019,1.23).translate(-2.231,.688,0),
    new THREE.BoxGeometry(.06,.173,.53).translate(2.242,.528,0),
  ]);
  part(detailed,unit,origin,'#191b20',false,false,lower,.61);
  part(detailed,unit,hubsNear.map(([x,,z])=>[x,0,z]),undefined,false,false,contactPlane(.72,.52,.017),0,carContact());
  part(detailed,[.04,.14,.46],[[-2.271,.551,0],[2.272,.528,0]],'#d8d6c8');
  const brightwork=mergeGeos([
    new THREE.BoxGeometry(.025,.022,1.22).translate(-2.254,.715,0),
    new THREE.BoxGeometry(.018,.017,1.19).translate(-2.274,.378,0),
    new THREE.TorusGeometry(.046,.009,5,16).rotateY(Math.PI/2).translate(-2.254,.812,0),
    ...[-1,1].map(s=>new THREE.BoxGeometry(.024,.025,.12).translate(-2.262,.79,.45*s)),
  ]);
  part(detailed,unit,origin,'#b6babe',false,false,brightwork,.26);
  part(detailed,[.036,.043,.22],[-1,1].map(s=>[-2.262,.431,s*.521]),'#a12927');
  part(detailed,[.15,.032,.032],[-1,1].flatMap(side=>[[-.89,.838,side*.861],[.13,.812,side*.861]]),'#b1b3b1');
  // Roof rails on the taller cars, and a glass sunroof on selected sedans.
  const tall=detailed.filter(p=>[2,3].includes(carStyle(p)));
  const touring=detailed.filter(p=>carStyle(p)===4);
  part(tall,[1.56,.045,.055],[-1,1].map(s=>[-.24,1.586,s*.524]),'#9ea2a1');
  part(tall,[.13,.12,.069],[-1,1].flatMap(s=>[-.91,.42].map(x=>[x,1.527,s*.524])),'#222629');
  part(touring,unit,origin,'#1c2b34',false,false,
    new THREE.BoxGeometry(.78,.029,.91).rotateZ(-.055).translate(-.19,1.564,0),.13);
  part(distant,unit,origin,undefined,false,true,shell,.29,coat);
  part(distant,unit,origin,'#182936',false,false,glazing,.1);
  part(distant,unit,origin,undefined,false,false,roof,.32,coat);
  const hubs=[-1.45,1.45].flatMap(a=>[-1,1].map(c=>[a,.332,c]));
  part(distant,[.66,.21,.66],hubs.map(([a,b,c])=>[a,b,c*.803]),'#171719',true);
  part(distant,[.41,.024,.41],hubs.map(([a,b,c])=>[a,b,c*.902]),'#919599',true);
  part(distant,[.22,.028,.22],hubs.map(([a,b,c])=>[a,b,c*.905]),'#3b4046',true);
  // lamps set into the flat nose and tail, below the shoulder: dark housing, then the lens
  part(distant,[.05,.15,.37],[[-2.219,.6,-.43],[-2.219,.6,.43],[2.206,.6,-.43],[2.206,.6,.43]],'#0e0f11');
  part(distant,[.05,.085,.31],[[-2.223,.605,-.43],[-2.223,.605,.43]],'#a41617',false,false,undefined,.2);
  part(distant,[.05,.075,.3],[[2.21,.605,-.43],[2.21,.605,.43]],'#e6eeee',false,false,undefined,.12);
  part(distant,[.05,.14,.44],[[2.207,.54,0]],'#19191a');
  part(distant,[.05,.15,.32],[[-2.235,.535,0]],'#ddd8c7');
  part(distant,[2.27,.065,.035],[[0,.28,-.886],[0,.28,.886]],'#202327');
  part(distant,[.15,.1,.18],[[.9,1.05,-.83],[.9,1.05,.83]],'#24272a');
  part(distant,[.098,.118,.034],[-1,1].flatMap(side=>Array.from({length:5},(_,j)=>
    [-.28,1.005+j*.103,side*(.82-j*.029)])),'#181f26');
  part(distant,[.158,.033,.043],[-1,1].flatMap(side=>[[-1.15,.853,side*.869],[.046,.853,side*.89]]),'#acadae');
  part(meters,[.075,1.13,.075],[[0,.55,0]],'#555c60');
  part(meters,[.28,.37,.2],[[0,1.23,0]],'#36464b',false,true);
  part(meters,[.2,.12,.21],[[0,1.28,0]],'#92bdba');
  const parked = new Set(cars);
  return {group, pickables, markings, cars,
    highlight(on:boolean) { material.opacity = on ? 1 : .18; },
    at(x:number,y:number) {
      return polygons.find(({rings}) => inside(rings[0],x,y) && !rings.slice(1).some(r=>inside(r,x,y)))?.index;
    },
    blocks(x:number,y:number,r:number) {
      return occupied.any(x,y,r+2.5,p=>parked.has(p) &&
        Math.abs((x-p.x)*p.hx+(y-p.y)*p.hy) < 2.24+r*.55 &&
        Math.abs((y-p.y)*p.hx-(x-p.x)*p.hy) < .91+r*.45);
    },
  };
}
