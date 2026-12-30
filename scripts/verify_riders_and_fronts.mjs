// npm run build && PLAYWRIGHT_BROWSERS_PATH=0 node scripts/verify_riders_and_fronts.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { preview } from 'vite';
import { chromium } from 'playwright';
const output = new URL('../verify-shots/', import.meta.url).pathname;
mkdirSync(output,{recursive:true});
const server = await preview({preview:{port:43971,host:'127.0.0.1'}});
const browser = await chromium.launch({args:['--use-angle=metal','--enable-unsafe-swiftshader']});
const errors = [];
async function open(phone=false) {
  const page = await browser.newPage({viewport:phone?{width:390,height:844}:{width:1280,height:800},deviceScaleFactor:1,hasTouch:phone,isMobile:phone});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{
    if(m.type()==='error'||(m.type()==='warning'&&/webgl|three|shader/i.test(m.text()))) errors.push(m.text());
  });
  page.on('response',r=>{if(r.status()>=400)errors.push(r.url());});
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(()=>window.ob?.ready && ob.ride.models.jet.children.length,null,{timeout:120000});
  if(!phone) await page.addStyleTag({content:'#app > :not(#scene) {visibility:hidden!important}'});
  await page.evaluate(()=>{ob.setSun('summer',660);ob.setLayer('construction',false);});
  return page;
}
async function shot(page,name) {
  await page.screenshot({path:output+name+'.png'});
  console.log(name);
}
try {
  const page = await open();
  if (!process.env.FRONTS_ONLY) for (const mode of ['bike','jet']) {
    await page.evaluate(m=>{
      ob.rideAt(m,930.8,1699.7,73);
      if(m==='jet'){
        ob._three.camera.fov=31;
        ob._three.camera.updateProjectionMatrix();
      }
      ob.ride.camYaw=m==='bike'?Math.PI/2:-.49;
      ob.ride.camPitch=m==='bike'?-.1:.07;
      ob.ride.lastDrag=performance.now()+5000;
    },mode);
    await page.keyboard.down('w');
    if(mode==='jet') await page.keyboard.down('Space');
    await page.waitForTimeout(1500);
    assert(await page.evaluate(m=>{
      const ride=ob.ride, rig=ride.models[m].children[0];
      const d=rig.getWorldDirection(rig.position.clone()).negate();
      return !!rig.getObjectByProperty('isSkinnedMesh',true) &&
        d.x*Math.sin(ride.heading)-d.z*Math.cos(ride.heading)>.5 &&
        (m==='bike'?ride.speed()>0:ride.vz>0);
    },mode));
    await shot(page,mode==='bike'?'1-bike-rider-side':'2-jetpack-person');
    await page.keyboard.up('w');
    await page.keyboard.up('Space');
  }
  await page.evaluate(()=>{
    ob._three.camera.fov=42;
    ob._three.camera.updateProjectionMatrix();
    ob.rideAt('drive',1567,1989,303);
    ob.ride.camYaw=296*Math.PI/180-ob.ride.heading;
    ob.ride.lastDrag=performance.now()+5000;
    const on=document.querySelector('#traffic-on');
    if(!on.checked)on.click();
  });
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(()=>ob.mode()),'drive');
  await shot(page,'3-coolidge-storefronts');
  const fronts=await page.evaluate(()=>{
    const scene=ob._three.scene, names=[], textures=new Set();
    const group=scene.getObjectByName('storefronts');
    const shops=new Set(ob.world.buildings.filter(b=>b.fac.shop).map(b=>b.id));
    for(const {userData} of group.children) {
      if(userData.building && !shops.has(userData.building)) throw Error('Sign without shopfront '+userData.building);
    }
    const temple=ob.world.buildings.find(b=>b.id==='bldg-c4e35a04');
    const domeHeight=ob.footprints.topAt(2146,2120)-temple.gnd-temple.h;
    const scheduled=group.children.filter(c=>c.userData.nodes);
    const labels=scheduled.map(wall=>{
      for(const id of wall.userData.nodes){
        const poi=ob.world.places.pois.find(p=>p.id==='osm-node-'+id);
        if(!poi?.name)throw Error('Missing business '+id);
        names.push(poi.name);
      }
      const titles=[];
      wall.traverse(m=>{
        if(m!==wall && m.name)titles.push(m.name);
        const img=m.material?.map?.image;
        if(img?.src?.includes('/textures/photos/')&&img.naturalWidth)textures.add(img.src.split('/').pop());
      });
      return [wall.name,wall.userData.nodes,titles];
    });
    return {walls:scheduled.length,names,photos:[...textures].sort(),labels:labels.sort(),
      shopWalls:ob.buildings.stats.shopWalls,domeHeight};
  });
  const {labels,...summary}=fronts;
  console.log(summary);
  // d3611d3 includes the extra corner returns. Survey titles, custom lettering
  // and duplicate suppression mean the visible labels can differ from OSM.
  // Compare every wall's id, node list and named descendants with that scene.
  assert.equal(fronts.walls,75);
  assert.equal(fronts.names.length,26);
  assert.deepEqual(fronts.photos,['bv_harvard_brick_ccby3.jpg','cc_theatre_marquee_cc0.jpg']);
  assert.equal(createHash('sha256').update(JSON.stringify(labels)).digest('hex'),
    '6e4bf0b8ee548390bf5dded07ac82d7274181a97e7722a4100749538da870321','Scheduled wall or label changed');
  assert(fronts.shopWalls<3764);
  assert(fronts.domeHeight>12);
  const views = [
    ['coolidge-pierce',1574,1989,24.3,1544,2000,21.4],
    ['4-brookline-village-storefronts',1757,1117,18.4,1779,1093,16.1],
    ['coolidge-theatre',1514,2039,27.6,1491,2032,25.2],
    ['coolidge-booksmith',1532,2008,22.6,1549,2019,20.3],
    ['village-warhammer',1771,1060,17.2,1784,1068,15.6],
    ['village-starbucks',1776,1032,18,1792,1019,16],
  ];
  for(const [name,...view] of views) {
    await page.evaluate(([name,v])=>{
      ob.setSun('summer',name.startsWith('vil')||name.startsWith('4')?910:660);
      ob.lookFrom(...v);
    },[name,view]);
    await page.waitForTimeout(1400);
    if(name.startsWith('4-')){
      // Wait for simulated traffic on the visible stretch of Harvard Street.
      await page.waitForFunction(()=>{
        const {mesh}=ob.traffic,m=mesh.matrixWorld.clone();
        for(let i=0;i<mesh.count;i++){
          mesh.getMatrixAt(i,m);
          const x=m.elements[12],y=-m.elements[14];
          if(y<1040||y>1102||x<1756||x>1790)continue;
          const n=ob.roadNet.nearest(x,y,15,s=>s.drive);
          if(n && ob.world.roads[n.seg.ri].name==='Harvard Street' && n.dist<=n.seg.halfW)return true;
        }
        return false;
      },null,{timeout:60000});
    }
    await shot(page,name);
  }
  await page.evaluate(()=>document.querySelector('#about-link').click());
  await page.waitForFunction(()=>document.querySelectorAll('#modal-body a[href*="commons.wikimedia.org"]').length===4);
  const credits=await page.locator('#modal-body').textContent();
  for(const name of ['John Phelan','Ddogas','Arisdoga','dannomayernotabot','Microsoft Rocketbox'])assert(credits.includes(name),name);
  await page.close();
  if(!process.env.FRONTS_ONLY){
    const phone=await open(true);
    await phone.evaluate(()=>ob.rideAt('bike',930.8,1699.7,73));
    await phone.waitForTimeout(850);
    const cdp=await phone.context().newCDPSession(phone);
    const stick=await phone.locator('#stick').boundingBox();
    const boost=await phone.locator('[data-key="ShiftLeft"]').boundingBox();
    const points=[{id:1,x:stick.x+stick.width/2,y:stick.y+stick.height*.18}];
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points});
    points.push({id:2,x:boost.x+boost.width/2,y:boost.y+boost.height/2});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points});
    await phone.waitForTimeout(1000);
    assert(await phone.evaluate(()=>ob.ride.keys.has('ShiftLeft')&&ob.ride.speed()>0));
    await shot(phone,'5-phone-touch');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    assert(await phone.evaluate(()=>!ob.ride.keys.has('ShiftLeft')&&!ob.ride.keys.has('KeyW')));
  }
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
  server.httpServer.close();
}
