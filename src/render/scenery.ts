import * as T from 'three'
import {Batch,type P} from './batch'
import {Sky,AIR} from './sky'
import {World,bridge,wrap,strips,toStrip} from '../simulation/world'
import {rng,noise,TAU,smooth,clamp,mix} from '../simulation/math'
import {airfield,makeShadow} from './airfields'
import {Flight} from '../simulation/flight'
import {Course,GATES} from '../simulation/course'

const CREAM=0xf9f4df, RED=0xe44831, INK=0x263f50, SEA=0x488f9e
const VERT=`
attribute vec3 color; varying vec3 vLit;
void main(){
  vec3 at=(modelMatrix*vec4(position,1.)).xyz;
  vec3 n=mat3(modelMatrix)*normal;
  float dotSun=clamp(dot(n,uSun),0.,1.);
  vec3 cool=mix(vec3(.704,.765,.849),vec3(.545,.481,.649),uGold);
  vec3 warm=mix(vec3(.55,.54,.44),vec3(1.09,.68,.325),uGold);
  vec3 rgb=color*(cool*(.87+.16*n.y)+warm*dotSun);
  vLit=haze(rgb,at-cameraPosition);
  gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
}`
const FRAG=`varying vec3 vLit;void main(){gl_FragColor=vec4(vLit,1.);}`

function suspensionBridge(world:World,b:Batch){
  const {h,width,x,z,tower}=bridge, R=width/2
  const deck=0x3b5059,red=0xd8422d,cap=0xf9aa66
  b.box(deck,x,h-3.9,z,width,7.8,25)
  b.box(0xf1c26c,x,h+.053,z,width,.108,.41)
  for(const s of [-1,1]){
    b.box(red,x,h-2,z+s*12.3,width,6,1.8)
    b.box(CREAM,x,h+.09,z+s*10,width,.21,.49)
    for(const k of [-1,1]){
      const xx=x+k*460,zz=z+s*12.2
      b.box(red,xx,tower*.5,zz,20,tower,8.5)
      b.box(cap,xx,tower-3.57,zz,20.3,2.9,8.7)
      b.box(INK,xx,8.5,zz,33,17,14.9)
      b.box(0xde5732,xx,tower-6,z,15,9,24)
      b.box(red,xx,h-14,z,14,13,26)
      b.box(red,xx,52,z,13,8,26)
    }
    for(const [left,right,minH,maxH,mode] of [[-R,-460,h+3,tower,0],[-460,460,h+24,tower,1],[460,R,h+3,tower,2]]){
      const at=(i:number):P=>{
        const u=i/32,t=mode===0?u:mode===1?2*u-1:1-u
        return [x+mix(left,right,u),mix(minH,maxH-1,t*t),z+s*12.55]
      }
      for(let i=0;i<32;i++){
        const a=at(i),q=at(i+1)
        b.rod(red,a,q,1.73,1.73,6)
        if(i)b.rod(0xe9976c,a,[a[0],h,a[2]],.566,.566,4)
      }
    }
  }
  for(const d of [-991,-820,-640,640,820,991]){
    b.box(0x788783,x+d,(h-9)/2,z,13,h-6,21)
    world.addObstacle(x+d,z,10,h,'Bridge pier')
  }
}
function lighthouse(w:World,b:Batch,x:number,z:number){
  const y=w.height(x,z)
  b.rod(0x888484,[x,y-6,z],[x,y+1,z],18,15,15)
  for(let j=0;j<4;j++){
    b.rod(j%2===0?CREAM:RED,[x,y+1+j*11,z],[x,y+12+j*11,z],8-j,7-j,16)
  }
  b.rod(INK,[x,y+45,z],[x,y+47,z],7,7,16)
  b.rod(0xffdf82,[x,y+47,z],[x,y+53,z],4.8,4.8,16)
  for(let j=0;j<8;j++){
    const u=x+Math.cos(j*TAU/8)*4.9,v=z+Math.sin(j*TAU/8)*4.9
    b.rod(INK,[u,y+47,v],[u,y+53,v],.29,.29,5)
  }
  b.rod(RED,[x,y+53,z],[x,y+58,z],6,.58,16)
  b.rod(INK,[x,y+55,z],[x,y+62,z],.16)
  b.box(CREAM,x+12,y+3,z,10,8,14)
  b.box(RED,x+12,y+7.6,z,12,1.48,16)
  w.addObstacle(x,z,6.1,y+59,'Lighthouse')
}
function turbine(w:World,b:Batch,x:number,z:number,height:number){
  const y=w.height(x,z)
  b.rod(CREAM,[x,y-8,z],[x,y+height,z],3.4,1.5,8)
  b.box(CREAM,x,y+height,z,4.65,4.65,10)
  b.ball(0xf5f5d3,x,y+height,z+5,3)
  w.addObstacle(x,z,3,y+height+2,'Wind turbine')
  w.addObstacle(x,z,10,y+height+27,'Turbine blades',y+height-26)
  return new T.Vector3(x,y+height,z+5.5)
}
function boats(w:World,b:Batch,seed:number,cx:number,cz:number,count:number){
  const r=rng(seed)
  for(let i=0;i<count;i++){
    const x=cx+r()*1640-820,z=cz+r()*1940-970
    if(w.height(x,z)>-7)continue
    const yaw=r()*TAU,size=.58+r()*.79
    b.transform=new T.Matrix4().makeRotationY(yaw).scale(new T.Vector3(size,size,size)).setPosition(x,0,z)
    b.box(INK,0,.7,0,4.75,1.9,14)
    b.box(CREAM,0,1.6,0,4.85,.7,14.5)
    b.tri(CREAM,[-2.4,1.94,-7],[2.4,1.94,-7],[0,1.94,-11.8],true)
    b.box(SEA,0,2.43,.86,3.55,1.23,5.76)
    b.rod(INK,[0,1.91,0],[0,19,0],.123,.123,5)
    b.tri(i%2?0xf5ce56:CREAM,[0,18.8,0],[0,3.2,-8.6],[.83,3.2,-.58],true)
    b.tri(i%3?CREAM:RED,[.14,18.2,.37],[1.45,3.63,.41],[.14,3.35,6.81],true)
    if(i%4===0){
      b.tri(0x91e8df,[-2,.3,3],[-6,.33,24],[-2.69,.31,16],true)
      b.tri(0x91e8df,[2,.32,3],[6,.34,24],[2.69,.33,16],true)
    }
    w.addObstacle(x,z,2.52*size,19*size,'Sailboat')
    b.transform=undefined
  }
}
function village(w:World,b:Batch,cx:number,cz:number,nx:number,nz:number,seed:number){
  const r=rng(seed)
  const roofs=[0xc05e39,0xe0724c,0x875448,0x496775,0xc16d49,0x826157]
  const wall=[0xfff7db,0xf4d3a1,0xcfcac5,0xe2d6b4]
  for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
    if(r()<.26)continue
    const x=cx+(i-nx/2)*30+6*r(),z=cz+(j-nz/2)*29+6*r()
    const y=w.height(x,z)
    if(y<4||y>146||Math.abs(w.height(x+11,z)-y)>4.3||Math.abs(w.height(x,z+11)-y)>4.3)continue
    const a=5+r()*4,d=5+r()*4,h=5+r()*8
    const top=y+h,roof=roofs[Math.floor(r()*roofs.length)]
    b.box(wall[Math.floor(r()*wall.length)],x,y+h/2-2,z,a*2,h+4,d*2)
    const ul:P=[x,top+3,z-d-.62],ur:P=[x,top+3,z+d+.62]
    for(const side of [-1,1]){
      const l:P=[x+side*(a+.66),top,z-d-.62],q:P=[l[0],top,z+d+.62]
      if(side===1){b.tri(roof,ul,ur,l);b.tri(roof,q,l,ur)}
      else {b.tri(roof,ul,l,ur);b.tri(roof,q,ur,l)}
    }
    b.tri(roof,ul,[x-a-.66,top,z-d-.62],[x+a+.66,top,z-d-.62],true)
    b.tri(roof,ur,[x-a-.66,top,z+d+.62],[x+a+.66,top,z+d+.62],true)
    if(r()>.4){
      // Front window strip, only the outward face is visible.
      const zz=z+d+.12,ww=a*.78
      const p:P=[x-ww,top-3.5,zz],q:P=[x+ww,top-1.59,zz]
      b.tri(SEA,p,[x+ww,p[1],zz],q)
      b.tri(SEA,p,q,[x-ww,q[1],zz])
    }
    w.addObstacle(x,z,Math.max(a,d),top+2,'Building')
  }
}
// A single instanced conifer mesh per chart sector. Geometry and instance
// buffers are fixed at load. Only count and visibility change with distance.
function forest(w:World,sky:Sky){
  const random=rng(6472)
  const base=new Batch(false)
  for(let j=0;j<5;j++){
    const at=(j:number,y:number,r:number):P=>[r*Math.cos(TAU*j/5),y,r*Math.sin(TAU*j/5)]
    base.tri(0x367344,at(j,.09,.262),[0,.86,0],at(j+1,.09,.262))
    base.tri(0x548644,at(j,.42,.208),[0,1.08,0],at(j+1,.42,.208))
  }
  base.tri(0x5e5235,[-.036,0,0],[.036,0,0],[0,.26,0],true)
  base.tri(0x5e5235,[0,0,-.036],[0,0,.036],[0,.26,0],true)
  const geo=base.finish()
  const material=new T.ShaderMaterial({uniforms:sky.uniforms,
    vertexShader:AIR+`
      attribute vec4 iTree;attribute vec3 color;varying vec3 vLit;
      void main(){
        vec3 p=(modelMatrix*vec4(iTree.xyz,1.)).xyz;
        float d=length(cameraPosition-p);
        float scale=1.-smoothstep(2600.,5300.,d);
        vec3 at=p+position*iTree.w*scale;
        float ambient=.62+.31*max(0.,dot(normal,uSun))+.15*max(0.,position.y);
        vec3 c=mix(color.brg*vec3(.42,.76,.47),color,fract(iTree.x*.113));
        c*=ambient*mix(vec3(1.),vec3(1.,.83,.87),uGold);
        vLit=haze(c,at-cameraPosition);
        gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
      }`,fragmentShader:FRAG})
  const output:{x:number;z:number;count:number;mesh:T.Mesh<T.InstancedBufferGeometry,T.ShaderMaterial>}[]=[]
  const size=2048
  for(let z=-15360;z<16384;z+=size)for(let x=-15360;x<16384;x+=size){
    const trees=[]
    for(let t=0;t<456;t++){
      const cx=x+size*(random()-.5),cz=z+size*(random()-.5)
      const y=w.height(cx,cz)
      if(y<4||y>1010||noise(cx/427+23,cz/427)<.35||w.hit(cx,y+2,cz,15))continue
      if(strips.some(s=>{const {u,v}=toStrip(s,cx,cz);return u> -350&&u<209&&Math.abs(v)<s.length/2+358||Math.abs(u)<136&&Math.abs(v)<s.length/2+1480})) continue
      const num=Math.floor(1+random()*5)
      for(let j=0;j<num;j++){
        const px=cx+random()*76-38,pz=cz+random()*76-38,alt=w.height(px,pz)
        if(alt<4||Math.abs(w.height(px+10,pz)-alt)>5.6||Math.abs(w.height(px,pz+10)-alt)>5.6||w.hit(px,alt+2,pz,4))continue
        const height=9+random()*16
        trees.push(px-x,alt-1.2,pz-z,height)
        w.addObstacle(px,pz,height*.145,alt+height*.93,'Treetops')
      }
    }
    if(!trees.length)continue
    const buffer=new T.InstancedBufferGeometry()
    buffer.setIndex(geo.getIndex())
    for(const attr of ['position','normal','color'])buffer.setAttribute(attr,geo.getAttribute(attr))
    buffer.setAttribute('iTree',new T.InstancedBufferAttribute(new Float32Array(trees),4))
    buffer.instanceCount=trees.length/4
    buffer.boundingSphere=new T.Sphere(new T.Vector3(0,440,0),1670)
    const mesh=new T.Mesh(buffer,material)
    output.push({x,z,count:buffer.instanceCount,mesh})
  }
  return output
}

export class Scenery{
  groups:{object:T.Object3D;x:number;z:number;range:number}[]=[]
  rotors:T.Mesh[]=[]
  trees:ReturnType<typeof forest>
  shadow=makeShadow()
  rings:T.Group[]=[]
  constructor(readonly scene:T.Scene,readonly w:World,sky:Sky){
    const mat=new T.ShaderMaterial({uniforms:sky.uniforms,vertexShader:AIR+VERT,fragmentShader:FRAG})
    for(const s of strips)this.add(airfield(s,w,sky,mat),s.x,s.z,9200)
    const main=new Batch(false)
    suspensionBridge(w,main)
    lighthouse(w,main,819,140)
    lighthouse(w,main,282,-1253)
    lighthouse(w,main,3573,1062)
    for(const [cx,cz,nx,nz,seed] of [[443,719,12,14,423],[382,-717,11,15,918],[2093,109,16,12,114],[765,39,7,9,31],[-701,1750,17,11,543]]){
      const b=new Batch(false)
      village(w,b,cx,cz,nx,nz,seed)
      this.add(new T.Mesh(b.finish().translate(-cx,0,-cz),mat),cx,cz,6200)
    }
    boats(w,main,9284,1280,811,32)
    boats(w,main,8276,1676,-2088,19)
    boats(w,main,268,3196,372,18)
    const blades=new Batch(false)
    for(let j=0;j<3;j++){
      blades.transform=new T.Matrix4().makeRotationZ(j*TAU/3)
      blades.rod(CREAM,[0,1,0],[.89,30,0],1.52,.75,5)
      blades.rod(RED,[.89,30,0],[1.27,35,0],.75,.32,5)
    }
    const prop=blades.finish()
    for(let i=0;i<8;i++){
      const at=turbine(w,main,-737-84*i,1298-i*170,79+8*Math.sin(i))
      const rotor=new T.Mesh(prop,mat)
      rotor.position.copy(at)
      this.rotors.push(rotor);this.add(rotor,at.x,at.z,6200)
    }
    this.add(new T.Mesh(main.finish(),mat),0,0,11800)
    for(const [cx,cz] of [[7600,-6810],[-5330,7780],[6320,5080],[-8140,1540],[8360,-4710],[-3080,7280]]){
      const outer=new Batch(false)
      village(w,outer,cx,cz,22,17,Math.abs(cx))
      boats(w,outer,Math.abs(cz),cx+710,cz+530,19)
      const model=outer.finish().translate(-cx,0,-cz)
      this.add(new T.Mesh(model,mat),cx,cz,6600)
    }
    this.trees=forest(w,sky)
    for(const t of this.trees)scene.add(t.mesh)
    scene.add(this.shadow)
    const ringGeo=new T.TorusGeometry(1,.036,7,80)
    const bright=new T.MeshBasicMaterial({color:0xffb225})
    const rim=new T.MeshBasicMaterial({color:0xfff6da})
    const trace=new T.MeshBasicMaterial({color:0xfbe9af,transparent:true,opacity:.49,depthWrite:false})
    const stripe=new T.TorusGeometry(1,.038,6,7,Math.PI*.095)
    for(let i=0;i<3;i++){
      const g=new T.Group()
      g.add(new T.Mesh(ringGeo,i===0?bright:trace))
      if(!i)for(let j=0;j<8;j++){
        const m=new T.Mesh(stripe,rim)
        m.rotation.z=j*Math.PI*.25-.15;g.add(m)
      }
      this.rings.push(g);scene.add(g)
    }
  }
  add(object:T.Object3D,x:number,z:number,range:number){
    this.groups.push({object,x,z,range});this.scene.add(object)
  }
  update(cam:T.Camera,t:number,f:Flight,c:Course,menu:boolean,detail:number){
    const {x,z}=cam.position
    for(const item of this.groups){
      const dx=wrap(item.x-x),dz=wrap(item.z-z)
      const limit=detail===0?Math.min(item.range,7000):item.range
      item.object.visible=dx*dx+dz*dz<limit*limit
      item.object.position.x=dx+x;item.object.position.z=dz+z
    }
    for(let i=0;i<this.rotors.length;i++)this.rotors[i].rotation.z=1.3*i+t*.57
    for(const o of this.trees){
      const dx=wrap(o.x-x),dz=wrap(o.z-z),dist=Math.hypot(dx,dz)
      o.mesh.visible=dist<(detail===0?3270:detail===1?4720:6160)
      if(!o.mesh.visible)continue
      o.mesh.position.set(dx+x,0,dz+z)
      o.mesh.geometry.instanceCount=dist<2290?o.count:Math.ceil(o.count*(detail===0?.30:detail===1?.54:.73))
    }
    for(let i=0;i<this.rings.length;i++){
      const g=this.rings[i],target=GATES[c.index+i]
      g.visible=!!target&&!menu&&f.mode==='course'
      if(!g.visible)continue
      g.position.copy(target.pos);g.scale.setScalar(target.r)
      g.rotation.y=Math.atan2(target.normal.x,target.normal.z)
    }
    this.shadow.visible=!menu&&f.agl<115&&(f.world.airfield(f.pos.x,f.pos.z,100)!==undefined||f.world.height(f.pos.x,f.pos.z)<0)
    if(this.shadow.visible){
      this.shadow.position.set(f.pos.x-f.agl*.3,f.pos.y-f.agl-f.plane.gear+.092,f.pos.z+f.agl*.31)
      this.shadow.rotation.y=-f.course
      this.shadow.material.opacity=.42*(1-smooth(1,115,f.agl))
      this.shadow.scale.x=clamp(Math.cos(f.bank),.3,1)
    }
  }
}
