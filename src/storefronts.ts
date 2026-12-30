import { buildFrontage } from './frontages';
import { scheduledNodes } from './frontageSchedule';
import { cutLetters, paintBoard, signMaterial } from './shopFinish';
import * as THREE from 'three';
import type { BuildingLayer, StreetWall } from './buildings';
import type { World } from './data';
import type { Footprints } from './footprints';

type Tenant = { name: string; along: number };

function fascia(name: string, width: number, height: number, depth: number) {
  const canvas = document.createElement('canvas');
  canvas.height = 96;
  canvas.width = Math.ceil(canvas.height * width / height);
  const ctx = canvas.getContext('2d')!;
  paintBoard(ctx, canvas.width, canvas.height, '#192d30', '#bea97a');
  ctx.font = '600 56px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  cutLetters(ctx, name, canvas.width / 2, 50, '#fff6db', 56, canvas.width - 36);
  // a shallow box, so the sign has an edge and throws a shadow on the wall
  const face = signMaterial(canvas), edge = new THREE.MeshStandardMaterial({ color: '#15211f', roughness: 0.6 });
  const board = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), [edge, edge, edge, edge, face, edge]);
  board.castShadow = board.receiveShadow = true;
  return board;
}

/** OSM supplies names and points. Wall assignments and sign designs are illustrative. */
export function buildStorefronts(world: World, buildings: BuildingLayer, footprints: Footprints) {
  const group = new THREE.Group();
  group.name = 'storefronts';
  const walls = new Map<number, StreetWall[]>();
  const names = new Map(world.places.pois.map(p => [p.id, p.name]));
  const surveyed=new Map<number,string[]>();
  const reserved=new Set(['bldg-968a0e4b','bldg-8d6295a3']); // Adjacent survey points for Burdick and Booksmith
  world.buildings.forEach((b,i)=>{
    if(b.storefrontName)surveyed.set(i,[b.storefrontName]);
    else if(b.storefronts?.length)surveyed.set(i,b.storefronts.flatMap(s=>
      s.status==='Active'&&s.name?.trim()&&!/vacant/i.test(s.name)?[s.name.trim()]:[]));
  });
  const handled=new Set<number>(),placed=new Set<number>();
  const key=(s:string)=>s.normalize('NFD').toLowerCase().replace(/[^a-z0-9]/g,'');
  for (const wall of buildings.streetWalls()) {
    if (wall.front) {
      const id=world.buildings[wall.bi].id,active=surveyed.get(wall.bi);
      const front={...wall.front};
      if(active&&!front.shop&&!handled.has(wall.bi)){
        front.titles=reserved.has(id)?[]:active.length===1?active:
          front.nodes.map(n=>active.find(s=>key(s)===key(names.get('osm-node-'+n)??''))??'');
      }
      // Two adjacent OSM signs duplicate the Town survey. Keep their POIs
      // searchable and prefer the surveyed bay when that record is active.
      if ((id==='bldg-ac27b5b2' && surveyed.get(world.buildings.findIndex(b=>b.id==='bldg-e151f1a9'))?.some(n=>/upper crust/i.test(n))) ||
          (id==='bldg-5de5b36d' && surveyed.get(world.buildings.findIndex(b=>b.id==='bldg-a382b7b7'))?.some(n=>/^cvs/i.test(n))))
        front.titles=[];
      handled.add(wall.bi);
      group.add(buildFrontage(wall,front,names,id));
      continue;
    }
    const list = walls.get(wall.bi) ?? [];
    list.push(wall);
    walls.set(wall.bi, list);
  }
  const tenants = new Map<StreetWall, Tenant[]>();
  for (const p of world.places.pois) {
    if (scheduledNodes.has(p.id) || p.cat !== 'business' || !p.name?.trim()) continue;
    const owner = footprints.at(p.x, p.y);
    let best: StreetWall | undefined, along = 0;
    let distance = owner < 0 ? 16 ** 2 : Infinity;
    const nearby = owner >= 0 ? [owner] : footprints.nearby(p.x, p.y, 16);
    for (const bi of nearby) for (const wall of walls.get(bi) ?? []) {
      if (!world.buildings[bi].fac.shop) continue;
      const x = p.x - wall.ax, y = p.y - wall.ay;
      const t = THREE.MathUtils.clamp(x * wall.dx + y * wall.dy, 0, wall.len);
      const d = (x - t * wall.dx) ** 2 + (y - t * wall.dy) ** 2;
      if (d > distance) continue;
      best = wall;
      distance = d;
      along = t;
    }
    if (!best) continue;
    if(handled.has(best.bi))continue;
    const active=surveyed.get(best.bi);
    const name=active?active.find(s=>key(s)===key(p.name)):p.name;
    if(!name)continue;
    const list = tenants.get(best) ?? [];
    if(!list.some(t=>t.name===name))list.push({name,along});
    placed.add(best.bi);
    tenants.set(best, list);
  }

  // Only infer one sign when there is a unique active survey record.
  for(const [bi,active] of surveyed){
    if (!world.buildings[bi].fac.shop) continue;
    if(active.length!==1||handled.has(bi)||placed.has(bi))continue;
    const wall=walls.get(bi)?.sort((a,b)=>b.len-a.len)[0];
    if(wall)tenants.set(wall,[{name:active[0],along:wall.len/2}]);
  }
  for (const [wall, list] of tenants) {
    const { ax, ay, dx, dy, len, g, eave } = wall;
    // Order shared frontages along the wall and reserve a separate bay per tenant.
    list.sort((a, b) => a.along - b.along);
    const bay = len / list.length;
    list.forEach(({ name, along }, i) => {
      const width = Math.min(bay * 0.9, 8, Math.max(3, name.length * 0.32 + 0.8));
      const height = Math.min(0.68, width / 4);
      const t = THREE.MathUtils.clamp(along, i * bay + width / 2, (i + 1) * bay - width / 2);
      const sign = fascia(name, width, height, wall.band ? 0.31 : 0.1);
      sign.name = name;sign.userData.building=world.buildings[wall.bi].id;
      // Exterior rings run counterclockwise, so the right normal points out.
      // On a modelled shopfront the board fills the sign band and stands just proud of its mouldings.
      const out = wall.band ? 0.155 : 0.12;
      sign.position.set(ax + dx * t + dy * out, g + (wall.band ?? Math.min(3.4, eave - 0.6)), -(ay + dy * t - dx * out));
      sign.rotation.y = Math.atan2(dy, dx);
      group.add(sign);
    });
  }
  return group;
}
