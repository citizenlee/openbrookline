import * as T from 'three';
import type { World } from './data';
import { pairs } from './data';

// OSM track alignments, illustrative wire supports, platform edges and fittings.
export function coolidgeTransit(world:World,ground:(x:number,y:number)=>number,roadTop:(x:number,y:number)=>number){
  const group=new T.Group();
  group.name='Coolidge Corner · illustrative street railway';
  const up=new T.Vector3(0,1,0);
  const shapes:[T.Matrix4,number][]=[];
  const metal=0x263633;
  const post=(from:T.Vector3,to:T.Vector3,w:number,d:number,color:number)=>{
    const delta=to.clone().sub(from);
    const rot=new T.Quaternion().setFromUnitVectors(up,delta.clone().normalize());
    shapes.push([new T.Matrix4().compose(from.clone().lerp(to,.5),rot,new T.Vector3(w,delta.length(),d)),color]);
  };
  const worldPoint=(x:number,y:number,h:number)=>new T.Vector3(x,ground(x,y)+h,-y);
  const rails=world.transit.rails.filter(r=>r.id==='osm-way-832397804'||r.id==='osm-way-832397805');
  for(const rail of rails){
    const north=rail.id.endsWith('804');
    const points=pairs(rail.c).filter(([x])=>x>=1480 && x<=1670).sort((a,b)=>a[0]-b[0]);
    for(let i=1;i<points.length;i++){
      const [x,y]=points[i-1], [u,v]=points[i];
      const span=Math.hypot(u-x,v-y);
      if(span<.1)continue;
      const across=north?1:-1;
      const point=(t:number,lift:number,offset=0)=>worldPoint(x+t*(u-x)-offset*(v-y)/span,y+t*(v-y)+offset*(u-x)/span,lift);
      post(point(0,5.9),point(1,5.9),.031,.031,metal);
      // Follow the paved triangles through the intersection. A dark flangeway
      // borders each polished head, including where the ballast is buried.
      for(const side of [-1,1]){
        const steps=Math.ceil(span/1.25);
        const railPoint=(j:number,offset:number)=>{
          const p=point(j/steps,.348,side*offset);
          p.y=Math.max(p.y,roadTop(p.x,-p.z)+.022);
          return p;
        };
        for(let j=0;j<steps;j++){
          post(railPoint(j,.665),railPoint(j+1,.665),.067,.014,0x342f2a);
          post(railPoint(j,.718),railPoint(j+1,.718),.066,.025,0xa9a6a0);
        }
      }
      if((north && x>=1584 && x<1645)||(!north&&u<=1563&&x>=1516)){
        const edge=point(0,.42,across*1.93), end=point(1,.42,across*1.93);
        const yaw=Math.atan2(v-y,u-x);
        function strip(offset:number,height:number,width:number,thick:number,color:number){
          const pos=edge.clone().lerp(end,.5);
          pos.x-=Math.sin(yaw)*offset*across;pos.z-=Math.cos(yaw)*offset*across;pos.y+=height;
          const m=new T.Matrix4().makeRotationY(yaw).multiply(new T.Matrix4().makeRotationZ(Math.atan2(end.y-edge.y,span)));
          shapes.push([m.scale(new T.Vector3(span+.012,thick,width)).setPosition(pos),color]);
        }
        strip(1.02,-.04,2.04,.22,0x9d9688);
        strip(.22,.08,.37,.021,0xe5ab2b);
      }
      if(north&&[1515.7,1536.2,1584.2,1613.3,1644.7].includes(x)){
        const p=point(0,.26,4.7),q=point(0,7.3,4.7);
        post(p,q,.153,.153,metal);
        post(q,point(0,6.12,-4.18),.084,.084,metal);
        post(point(0,5.52,4.7),point(0,6.7,.4),.06,.06,metal);
        for(const off of [0,-3.31])post(point(0,5.9,off),point(0,6.72+off*.134,off),.04,.04,metal);
      }
    }
  }
  // A pair of station canopies around the mapped shelter footprints.
  const canvas=document.createElement('canvas');canvas.width=960;canvas.height=128;
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle='#173d31';ctx.fillRect(0,0,960,128);
  ctx.strokeStyle='#d6b568';ctx.lineWidth=5;ctx.strokeRect(4,4,952,120);
  ctx.fillStyle='#ffe7a8';ctx.font='bold 73px Georgia';ctx.textAlign='center';
  ctx.fillText('COOLIDGE  CORNER',480,89,872);
  const signMap=new T.CanvasTexture(canvas);signMap.colorSpace=T.SRGBColorSpace;
  const signMaterial=new T.MeshBasicMaterial({map:signMap});
  for(const [cx,cy,yaw] of [[1544.7,1948.4,.375],[1633,1983.2,.242]]){
    const frame=new T.Matrix4().makeRotationY(yaw).setPosition(cx,ground(cx,cy),-cy);
    const local=(x:number,y:number,z:number,w:number,h:number,d:number,c:number,tilt=0)=>{
      const m=new T.Matrix4().makeRotationX(tilt).scale(new T.Vector3(w,h,d)).setPosition(x,y,z);
      shapes.push([m.premultiply(frame),c]);
    };
    const beam=0x9b613d,trim=0xedd2a0,base=0x16504a;
    const trimSide=cx===1544.7;
    for(const side of [-1,1]){
      // Trim the track side of the inbound canopy clear of the trolley envelope.
      const cut=trimSide&&side===-1;
      local(0,cut?4.043:3.93,cut?-.827:side*1.11,13.3,.175,cut?1.88:2.49,0x9e402b,side*.38);
      local(0,cut?3.64:3.39,cut?-1.63:side*2.26,13.36,.23,.14,beam);
      local(0,1.05,side*1.58,10.9,1.28,.14,base);
      local(0,2.38,side*1.58,10.9,1.38,.1,0x243c43);
      for(const y of [1.67,2.43,3.09])local(0,y,side*1.65,10.91,.076,.12,trim);
      for(let j=-8;j<=8;j++)local(j*.654,2.36,side*1.65,.073,1.46,.11,trim);
      for(let j=-24;j<=24;j++)local(j*.272,cut?4.153:4.04,cut?-.827:side*1.11,.043,.05,cut?1.85:2.46,0xb75939,side*.38);
      local(5.68*side,1.82,0,.23,3.28,.23,beam);
      local(5.68*side,3.4,trimSide?.275:0,.25,.22,trimSide?3.95:4.5,beam);
      local(5.6*side,1.24,0,.12,1.6,3.12,base);
      local(5.6*side,2.56,0,.12,1.06,3.12,0x253d45);
      for(let j=-3;j<=3;j++)local(5.68*side,2.55,j*.49,.1,1.15,.07,trim);
      const sign=new T.Mesh(new T.PlaneGeometry(3.45,.46),signMaterial);
      sign.position.set(6.25*side,3.22,0).applyMatrix4(frame);
      sign.rotation.y=yaw+side*Math.PI/2;
      group.add(sign);
    }
    local(0,4.42,0,13.42,.2,.23,0xa14932);
  }
  const batch=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshStandardMaterial({roughness:.62}),shapes.length);
  shapes.forEach(([m,c],i)=>{batch.setMatrixAt(i,m);batch.setColorAt(i,new T.Color(c));});
  batch.castShadow=batch.receiveShadow=true;
  group.add(batch);
  return group;
}
