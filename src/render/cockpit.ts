import * as T from 'three'
import {Batch,canvasMap} from './batch'
import {Flight} from '../simulation/flight'
import {clamp, DEG,TAU} from '../simulation/math'

type Ctx=CanvasRenderingContext2D
const pale='#e6f2f7',orange='#ffb234'
function dot(g:Ctx,x:number,y:number,r:number,c:string){
  g.fillStyle=c;g.beginPath();g.arc(x,y,r,0,TAU);g.fill()
}
function text(g:Ctx,t:string,x:number,y:number,size=14,c=pale){
  g.font='600 '+size+'px Outfit';g.fillStyle=c;g.textAlign='center';g.fillText(t,x,y)
}
function hand(g:Ctx,angle:number,v:number,c=pale){
  g.save();g.rotate(angle)
  g.fillStyle=c;g.beginPath();g.moveTo(-4,17);g.lineTo(4,17);g.lineTo(2,-v);g.lineTo(-2,-v);g.fill()
  dot(g,0,0,6,'#bac7c6');dot(g,0,0,3,'#263747')
  g.restore()
}
function dial(g:Ctx,x:number,y:number,r:number){
  g.save();g.translate(x,y);g.scale(r/100,r/100)
  dot(g,0,0,102,'#14202a');dot(g,0,0,98,'#67727a');dot(g,0,0,95,'#263540')
  dot(g,0,0,89,'#0e1823')
}
function ticks(g:Ctx,n:number,major:number,start:number,end:number,step:number){
  for(let i=0;i<=n;i++){
    g.save();g.rotate(start+(end-start)*i/n)
    const bold=i%major===0
    g.fillStyle=pale;g.fillRect(bold?-1.7:-.8,-84,bold?3.4:1.6,bold?11:6)
    if(bold){
      g.translate(0,-60);g.rotate(-start-(end-start)*i/n)
      text(g,String(i*step),0,5,15)
    }
    g.restore()
  }
}
function instruments(g:Ctx,f:Flight){
  g.fillStyle='#263645';g.fillRect(0,0,1280,360)
  g.fillStyle='#1b2937';g.fillRect(0,280,1280,90)
  g.fillStyle='#121f2a';g.fillRect(0,266,1280,12)
  for(const x of [25,243,471,810,1044,1255])for(const y of [26,244]){
    dot(g,x,y,7,'#657786');dot(g,x,y,5,'#364b5c')
    g.fillStyle='#9aabb4';g.fillRect(x-4,y-1,8,2)
  }
  dial(g,134,133,103)
  g.strokeStyle='#5bba9c';g.lineWidth=4;g.beginPath();g.arc(0,0,87,-2.85,-.16);g.stroke()
  ticks(g,40,4,-2.54,2.54,5);text(g,'KNOTS',0,34,12,orange)
  hand(g,-2.54+5.08*clamp(f.speed*1.94384/200),79)
  g.restore()
  dial(g,357,133,101)
  g.save();g.rotate(-f.heading)
  for(let j=0;j<72;j++){
    g.fillStyle=pale;g.fillRect(-1,-83,j%6?1.3:3,j%6?6:11)
    if(j%6===0)text(g,j%18===0?'NESW'[j/18]:String(j/2),0,-51,18,j%18===0?orange:pale)
    g.rotate(TAU/72)
  }
  g.restore()
  g.fillStyle=orange;g.fillRect(-2,-41,4,72);g.fillRect(-34,-12,68,5);g.fillRect(-13,24,26,4)
  g.restore()
  dial(g,640,135,124)
  g.save();g.beginPath();g.arc(0,0,86,0,TAU);g.clip()
  g.rotate(-f.bank);g.translate(0,clamp(f.pitch*135,-98,98))
  g.fillStyle='#4898be';g.fillRect(-120,-222,240,222)
  g.fillStyle='#976446';g.fillRect(-120,0,240,222)
  for(let i=-4;i<=4;i++){
    const w=i===0?200:i%2?26:52
    g.fillStyle=pale;g.fillRect(-w/2,i*15-1,w,2)
  }
  g.restore()
  g.fillStyle=orange;g.fillRect(-67,-3,53,6);g.fillRect(14,-3,53,6);dot(g,0,0,4,orange)
  for(let k=-5;k<=5;k++){g.save();g.rotate(k*Math.PI/12);g.fillStyle=pale;g.fillRect(-1,-85,2,k%2?6:13);g.restore()}
  g.restore()
  dial(g,925,133,101)
  const feet=f.pos.y*3.28084
  ticks(g,49,5,0,TAU*.98,.2)
  text(g,'ALT',0,-22,15);text(g,'FEET',0,33,12,orange)
  hand(g,feet*.0001*TAU,46,orange);hand(g,feet*.001*TAU,79);g.restore()
  dial(g,1147,133,103)
  g.save();g.rotate(-Math.PI/2)
  for(let i=-20;i<=20;i++){
    g.save();g.rotate(i*.135);g.fillStyle=pale;g.fillRect(-1.2,-84,2.4,i%5===0?12:6)
    if(i%5===0){g.translate(0,-56);g.rotate(Math.PI*.5-i*.135);text(g,''+Math.abs(i),0,4,17)}
    g.restore()
  }
  g.restore();text(g,'UP',4,-28,12);text(g,'DOWN',4,34,12)
  hand(g,-Math.PI*.5+clamp(f.vel.y*.266,-2.7,2.7),74)
  g.restore()
  for(let j=0;j<6;j++){
    dot(g,78+j*58,323,16,'#0e1b24');dot(g,78+j*58,323,12,j===4?'#e1543e':'#87949e')
  }
  text(g,f.plane.name.toUpperCase(),640,332,25)
  for(let i=0;i<10;i++){g.fillStyle=f.throttle*10>i?orange:'#526371';g.fillRect(924+27*i,308,21,21)}
}
export class Cockpit{
  scene=new T.Scene()
  camera=new T.PerspectiveCamera(72,1,.026,40)
  panel:T.CanvasTexture
  hood:T.Mesh
  rim:T.Mesh
  last=-1
  constructor(){
    this.scene.add(new T.HemisphereLight(0xe9f4ff,0x829499,2.19))
    const light=new T.DirectionalLight(0xffedc3,1.86)
    light.position.set(.45,.59,-.96);this.scene.add(light)
    const b=new Batch(),dark=0x152431,metal=0x657582
    this.hood=new T.Mesh(new T.SphereGeometry(1,32,20),new T.MeshPhongMaterial({shininess:43,specular:0x495558}))
    this.hood.scale.set(.492,.38,1.71);this.hood.position.set(0,-.87,-1.83)
    this.scene.add(this.hood)
    // The lower dash and cowl are geometry. The panel is one dynamic texture.
    b.box(dark,0,-.534,-.78,1.39,.542,.249)
    b.box(0x213242,0,-.26,-.80,1.39,.074,.34)
    b.rod(0x192836,[-.706,-.24,-.62],[.706,-.24,-.62],.039,.039,15)
    for(const sign of [-1,1]){
      b.rod(dark,[sign*.709,-.36,-.44],[sign*.635,.48,-.728],.04,.031,10)
      b.rod(metal,[sign*.674,-.39,-.461],[sign*.604,.48,-.732],.013,.009)
      b.rod(dark,[sign*.68,-.33,-.634],[sign*.68,-.129,.142],.088,.072)
      b.rod(metal,[sign*.68,-.264,-.634],[sign*.69,-.08,.14],.025,.016)
    }
    this.rim=new T.Mesh(b.finish(),new T.MeshPhongMaterial({vertexColors:true}))
    this.scene.add(this.rim)
    this.panel=canvasMap(1280,360,()=>{})
    this.panel.generateMipmaps=false;this.panel.minFilter=T.LinearFilter;this.panel.anisotropy=1
    const dash=new T.Mesh(new T.PlaneGeometry(1.31,.368),new T.MeshBasicMaterial({map:this.panel}))
    dash.position.set(0,-.464,-.616);dash.rotation.x=-.11
    this.scene.add(dash)
  }
  render(renderer:T.WebGLRenderer,f:Flight,aspect:number,orbit:number,elevation:number,t:number){
    if(t-this.last>1/24||this.last>t||this.last<0){
      instruments(this.panel.image.getContext('2d')!,f)
      this.panel.needsUpdate=true;this.last=t
    }
    this.camera.aspect=aspect
    this.camera.fov=aspect>1?72:82
    this.camera.rotation.set(-.045+elevation,orbit,0,'YXZ')
    this.camera.updateProjectionMatrix()
    ;(this.hood.material as T.MeshPhongMaterial).color.set(f.plane.paint)
    renderer.autoClear=false;renderer.clearDepth()
    renderer.render(this.scene,this.camera);renderer.autoClear=true
  }
}
