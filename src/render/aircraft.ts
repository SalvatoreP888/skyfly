import * as T from 'three'
import { Batch, canvasMap, patch, type P } from './batch'
import { FLEET, Flight } from '../simulation/flight'
import { clamp, mix, TAU } from '../simulation/math'
import type { Sky } from './sky'

const NAVY=0x112840, ALLOY=0xaec5c9, RUBBER=0x16202d, WHITE=0xfff8df
const INK='#112947', MILK='#fff9e8'
function logo(g:CanvasRenderingContext2D,x:number,y:number,r:number,color:string){
  g.save();g.translate(x,y);g.scale(r,r);g.fillStyle=color
  g.beginPath();g.arc(0,0,1,Math.PI,2*Math.PI);g.fill()
  for(let i=0;i<3;i++)g.fillRect(-1+i*.13,.09+i*.21,2-i*.26,.12)
  g.restore()
}
function poly(g:CanvasRenderingContext2D,c:string,...v:number[]){
  g.fillStyle=c;g.beginPath()
  for(let i=0;i<v.length;i+=2)g.lineTo(v[i],v[i+1])
  g.closePath();g.fill()
}
function bodyMap(paint:string,id:number){
  return canvasMap(1536,768,g=>{
    g.fillStyle=paint;g.fillRect(0,0,1536,768)
    for(const side of [0,1]){
      g.save()
      if(side){g.translate(0,768);g.scale(1,-1)}
      poly(g,INK,0,282,540,227,980,177,1536,133,1536,392,0,392)
      poly(g,MILK,0,217,535,201,1160,152,1536,118,1536,163,920,211,450,244,0,255)
      poly(g,paint,0,275,700,230,1330,192,815,237,0,290)
      poly(g,MILK,845,248,1360,185,1490,181,1120,229)
      if(id)poly(g,MILK,0,76,720,93,1360,47,1536,18,1536,0,0,0)
      g.strokeStyle='rgba(30,49,65,.33)';g.lineWidth=1.7
      for(const x of [64,219,379,791,1012,1230,1380]){
        g.beginPath();g.moveTo(x,0);g.lineTo(x+8,385);g.stroke()
        g.fillStyle='rgba(40,42,56,.36)'
        for(let y=0;y<384;y+=16)g.fillRect(x+5+y/48,y,2.8,2.8)
      }
      g.fillStyle=INK;g.fillRect(0,0,29,386);g.fillRect(39,0,6,386)
      g.save();g.translate(1030,131)
      if(!side)g.scale(-1,1);else g.scale(1,-1)
      g.font='900 italic 50px Barlow, sans-serif'
      g.textAlign='center';g.fillText(id?'SW–07':'SW–04',0,side?31:0)
      g.restore();g.restore()
    }
  })
}
function wingMap(paint:string,id:number,tail=false){
  return canvasMap(2048,384,g=>{
    g.fillStyle=paint;g.fillRect(0,0,2048,384)
    if(id&&!tail){g.fillStyle=MILK;g.fillRect(235,0,1578,384)}
    for(const flip of [false,true]){
      g.save();if(flip){g.translate(2048,0);g.scale(-1,1)}
      poly(g,INK,0,0,116,0,394,384,0,384)
      poly(g,MILK,0,0,45,0,314,384,212,384,0,94)
      poly(g,paint,0,66,246,384,0,384)
      poly(g,INK,205,0,223,0,500,384,477,384)
      poly(g,INK,0,0,1025,0,1025,14,0,24)
      if(!tail){
        g.fillStyle='rgba(3,21,38,.58)';g.fillRect(65,285,815,3);g.fillRect(68,285,3,99);g.fillRect(508,285,3,99)
        g.fillRect(874,285,3,99)
        g.fillStyle='rgba(19,35,59,.23)'
        for(let x=115;x<961;x+=130){
          g.fillRect(x,10,1.5,275)
          for(let j=23;j<284;j+=17)g.fillRect(x+4,j,2,2)
        }
        for(let j=48;j<896;j+=14)g.fillRect(j,277,2.2,2.2)
        g.fillStyle='rgba(0,0,0,.12)';g.fillRect(814,0,211,384)
      }
      g.restore()
    }
    if(!tail){
      g.fillStyle=INK;g.font='italic 900 155px Barlow, sans-serif';g.textAlign='center'
      g.fillText(id?'SW–07':'SW–04',573,221,403)
      logo(g,1485,162,108,INK)
      g.fillStyle=INK
      for(const x of [745,1305]){
        g.beginPath();g.ellipse(x,169,28,34,0,0,TAU);g.fill()
        g.fillStyle='#64737a';g.fillRect(x-16,165,32,6);g.fillStyle=INK
      }
    }
  })
}
function finMap(paint:string,id:number,mirror:boolean){
  return canvasMap(512,512,g=>{
    g.fillStyle=paint;g.fillRect(0,0,512,512)
    poly(g,INK,0,44,512,44,512,397,0,490)
    poly(g,MILK,0,388,512,315,512,367,0,460)
    g.fillStyle=paint;g.fillRect(0,49,512,10)
    g.save();g.translate(251,280)
    if(mirror)g.scale(-1,1)
    g.fillStyle=MILK;g.font='italic 900 244px Barlow, sans-serif';g.textAlign='center'
    g.fillText(id?'07':'04',0,0,292);g.restore()
    g.fillStyle='rgba(0,0,0,.4)';g.fillRect(381,32,4,450)
  })
}
function band(b:Batch,c:number,z:number,y:number,rx:number,ry:number,w:number,start=0,end=Math.PI){
  const at=(t:number):P=>[Math.cos(t)*rx,y+Math.sin(t)*ry,z]
  for(let j=0;j<16;j++)b.rod(c,at(mix(start,end,j/16)),at(mix(start,end,(j+1)/16)),w,w,5)
}
const skin=(map:T.Texture)=>new T.MeshPhongMaterial({map,shininess:64,specular:0x67634f,side:T.DoubleSide})
const solid=()=>new T.MeshPhongMaterial({vertexColors:true,shininess:46,specular:0x404751})
const spinnerMap=()=>canvasMap(256,256,g=>{
  g.translate(128,128)
  for(let i=0;i<4;i++){
    for(let p=0;p<100;p++){
      g.rotate(.009)
      g.fillStyle='rgba(24,41,55,'+(.0005+.013*p/100)+')'
      g.fillRect(-9,-117,18,115)
      g.fillStyle='rgba(255,245,187,'+(.009*p/100)+')';g.fillRect(-9,-122,18,11)
    }
    g.rotate(Math.PI/2-.90)
  }
  g.lineWidth=4;g.strokeStyle='#fff8c72e';g.beginPath();g.arc(0,0,120,0,TAU);g.stroke()
})

export class Aircraft{
  root=new T.Group()
  outside=new T.Group()
  prop=new T.Group()
  blades=new T.Group()
  disk:T.Mesh
  nav=new T.Group()
  controls:T.Mesh[]=[]
  constructor(readonly id:number,sky:Sky){
    const spec=FLEET[id],paint=spec.paint,primary=parseInt(paint.slice(1),16)
    const bits=new Batch()
    // z, half-width, half-height, centre. Engine cowling to tail cone.
    const profile=id?
      [[-3.23,.08,.08,.02],[-3.10,.35,.36,.02],[-2.81,.49,.49,.01],[-2.5,.50,.49,.01],
       [-1.3,.55,.54,.01],[-.57,.61,.58,.01],[.59,.60,.54,.01],[1.07,.53,.49,.025],
       [2.2,.36,.32,.125],[3.6,.165,.184,.25],[4.04,.098,.134,.29],[4.21,.006,.016,.29]]:
      [[-3.21,.05,.05,0],[-3.07,.37,.36,0],[-2.89,.44,.41,.002],[-2.55,.474,.46,-.013],
       [-1.34,.565,.533,-.03],[-.81,.58,.557,-.033],[.22,.578,.564,-.02],[.97,.54,.517,.025],
       [1.51,.46,.434,.05],[2.82,.254,.267,.132],[3.64,.139,.16,.184],[4.12,.091,.095,.213],[4.24,.005,.01,.216]]
    const body=patch(profile.length-1,48,(i,j)=>{
      const [z,rx,ry,y]=profile[i],t=j*TAU/48
      return [rx*Math.sin(t),y+ry*Math.cos(t),z,(z+3.21)/7.45,1-j/48]
    },true)
    this.root.add(new T.Mesh(body,skin(bodyMap(paint,id))),this.outside,this.nav)
    const wingMaterial=skin(wingMap(paint,id))
    const stabilizer=skin(wingMap(paint,id,true))
    for(const side of [-1,1]){
      for(const tail of [false,true]){
        const sections=[0,.07,.15,.22,.61,.83,.925,.963,.982,.994,1]
        const geo=patch(sections.length-1,32,(i,j)=>{
          const u=sections[i], t=TAU*j/32, chord=(1-Math.cos(t))*.5
          const r=tail?2.11:spec.span/2
          const edge=Math.sqrt(1-clamp((u-.935)/.066)**2)
          const span=(tail?mix(1.17,.62,u):id?mix(1.82,1.37,u):mix(2.14,1.02,u))*edge
          const z=(tail?3.21+.55*u:id?-.16+.23*u:-.22+.35*u)+(chord-.5)*span
          const y=(tail?(id?.31:.24)+u*.095:id?.93+u*.081:-.249+.32*u)
                    +(.56-chord*.24)*Math.sin(t)*span*(tail?.11:.145)+span*.012*Math.sin(chord*Math.PI)
          return [u*side*r,y,z,.5+u*side*.5,1-chord]
        },side<0)
        this.root.add(new T.Mesh(geo,tail?stabilizer:wingMaterial))
      }
      const finH=id?1.58:1.48
      const fin=patch(5,16,(i,j)=>{
        const u=[0,.11,.22,.88,.976,1][i],c=j/16
        const leading=2.02+1.07*Math.sqrt(u)+.42*u
        const trailing=4.01+.21*u-.045*u**7
        const y=.235+u*finH-(u===1?.065*(1-c)**4:0)
        return [side*(.004+Math.sin(c*Math.PI)**.64*(.098-.069*u)),y,mix(leading,trailing,c),c,u]
      },side>0)
      this.root.add(new T.Mesh(fin,skin(finMap(paint,id,side>0))))
      // Main struts and tyres. High wing version uses exposed wheels.
      const X=side*(id?1.14:1.01),Y=-spec.gear+(id?.295:.216)
      const Z=id?.32:.26
      bits.rod(NAVY,[side*.32,-.255,.01],[X,Y,Z],.072,.047)
      bits.rod(ALLOY,[X*.94,Y+.12,Z],[X,Y,Z],.057)
      const r=id?.295:.216
      bits.rod(RUBBER,[X-.096,Y,Z],[X+.096,Y,Z],r,r,22)
      bits.rod(0x66717d,[X-.10,Y,Z],[X+.10,Y,Z],r*.56,r*.56,20)
      bits.rod(WHITE,[X-.107,Y,Z],[X+.107,Y,Z],r*.31,r*.31,18)
      if(!id){
        bits.ball(primary,X,Y+.073,Z+.031,.156,.176,.427)
        bits.ball(NAVY,X,Y+.051,Z+.028,.16,.065,.44)
      }else{
        bits.rod(WHITE,[side*.49,-.34,-.23],[side*3.52,.914,-.58],.045)
        bits.rod(WHITE,[side*.49,-.34,-.23],[side*3.52,.914,.35],.042)
        bits.rod(NAVY,[side*1.82,.23,-.35],[side*1.82,.94,-.35],.022)
      }
      for(let k=0;k<4;k++)bits.rod(RUBBER,[side*(.478+k*.007),.04,-2.54+k*.105],[side*(.46+k*.007),-.168,-2.57+k*.105],.026)
      bits.rod(0x464347,[side*.316,-.363,-2.20],[side*.328,-.517,-1.82],.065)
      bits.ball(0x1b2a38,side*.245,-.082,-2.994,.151,.089,.044)
      bits.ball(0xe2f2ed,side*2.58,id?.968:-.084,id?-.86:-.89,.129,.054,.057)
      bits.rod(0x213744,[side*.518,.16,-.81],[side*.54,.21,.66],.045)
      const light=new T.Mesh(new T.SphereGeometry(.067,7,5),new T.MeshBasicMaterial({color:side<0?0xff3834:0x45ff82}))
      light.position.set(side*(spec.span/2-.052),id?1:.065,id?.027:.09)
      this.root.add(light)
      const blink=new T.Mesh(new T.SphereGeometry(.085,8,5),new T.MeshBasicMaterial({color:0xfffee6}))
      blink.position.copy(light.position);blink.position.z+=.139
      this.nav.add(blink)
      // Small animated trailing edge panels.
      const tab=new T.Mesh(new T.BoxGeometry(id?2.01:1.77,.039,.255),new T.MeshPhongMaterial({color:primary}))
      tab.position.set(side*spec.span*.34,id?.986:-.03,id?.772:.68)
      tab.rotation.set(0,id?0:side*.048,side*(id?.015:.065))
      this.root.add(tab);this.controls.push(tab)
    }
    bits.rod(ALLOY,[0,-.36,-1.83],[0,-spec.gear+.186,-1.96],.047)
    bits.rod(NAVY,[0,-.36,-1.835],[0,-.80,-1.90],.069)
    bits.rod(RUBBER,[-.075,-spec.gear+.181,-1.96],[.075,-spec.gear+.181,-1.96],.181,.181,18)
    bits.rod(WHITE,[-.08,-spec.gear+.181,-1.96],[.08,-spec.gear+.181,-1.96],.084)
    bits.ball(primary,0,-spec.gear+.256,-1.95,.123,.136,.292)
    bits.rod(0x374752,[0,.353,1.94],[0,.85,2.11],.019,.008)
    bits.ball(0xcc3021,0,id?1.84:1.733,3.91,.041,.049,.064)
    bits.rod(NAVY,[0,0,-3.142],[0,0,-3.04],.287,.334,30)
    bits.ball(primary,0,0,-3.244,.289,.289,.398,21)
    bits.rod(WHITE,[0,0,-3.251],[0,0,-3.218],.292,.292,32)
    this.root.add(new T.Mesh(bits.finish(),solid()))
    const blade=new Batch()
    for(let i=0;i<(id?2:3);i++){
      blade.transform=new T.Matrix4().makeRotationZ(i*TAU/(id?2:3))
      blade.ball(NAVY,0,.574,0,.073,.512,.025,12)
      blade.box(WHITE,0,1.019,0,.085,.04,.034)
      blade.box(primary,0,.956,0,.119,.055,.034)
    }
    this.blades.add(new T.Mesh(blade.finish(),solid()))
    this.disk=new T.Mesh(new T.PlaneGeometry(2.27,2.27),new T.MeshBasicMaterial({
      map:spinnerMap(),transparent:true,depthWrite:false,side:T.DoubleSide,opacity:.84}))
    this.prop.position.z=-3.154;this.prop.add(this.blades,this.disk);this.root.add(this.prop)
    this.cabin(sky,primary)
  }
  private cabin(sky:Sky,primary:number){
    const b=new Batch()
    const ring=this.id?[[-1.21,.477,.104],[-.662,.536,.787],[.704,.534,.802],[1.25,.476,.235]]:
      [[-1.41,.42,.119],[-1.28,.484,.298],[-.887,.53,.628],[-.432,.555,.788],[.05,.573,.851],
       [.48,.542,.818],[.931,.498,.671],[1.292,.416,.436],[1.657,.311,.195]]
    const cabin=patch(ring.length-1,26,(i,j)=>{
      const [z,x,h]=ring[i],t=j*Math.PI/26
      const expo=this.id?.45:.78
      return [x*Math.sign(Math.cos(t))*Math.abs(Math.cos(t))**expo,.20+h*Math.max(0,Math.sin(t))**expo,z,0,0]
    })
    const glass=new T.ShaderMaterial({
      uniforms:sky.uniforms,side:T.DoubleSide,transparent:true,depthWrite:false,
      vertexShader:`varying vec3 wp,wn;void main(){
        wp=(modelMatrix*vec4(position,1.)).xyz;wn=mat3(modelMatrix)*normal;
        gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
      }`,
      fragmentShader:`varying vec3 wp,wn;uniform vec3 uSun;uniform float uGold;
      void main(){
        vec3 N=normalize(wn),D=normalize(wp-cameraPosition),R=reflect(D,N);
        float fres=pow(1.-abs(dot(N,D)),3.);
        vec3 color=mix(vec3(.033,.098,.154),vec3(.123,.434,.591),smoothstep(-.15,.75,R.y));
        color+=vec3(.45,.54,.6)*smoothstep(.94,1.,1.-abs(R.y-.07));
        color+=vec3(1.,.916,.71)*pow(max(0.,dot(R,uSun)),96.);
        color=mix(color,vec3(.97,.64,.323),uGold*.32*max(0.,R.y));
        gl_FragColor=vec4(color+.19*fres,.53+.35*fres);
      }`
    })
    this.outside.add(new T.Mesh(cabin,glass))
    for(const [z,x,h] of (this.id?[ring[1],ring[2]]:[ring[2],ring[6]])){
      band(b,NAVY,z,.20,x+.009,h+.023,.028)
    }
    for(const side of [-1,1]){
      for(let j=1;j<ring.length;j++){
        const [z,x]=ring[j], [z0,x0]=ring[j-1]
        b.rod(primary,[side*x0,.208,z0],[side*x,.208,z],.033)
      }
      if(this.id)b.rod(NAVY,[side*.466,.32,-1.23],[side*.502,.97,-.639],.043)
    }
    b.ball(0x152739,0,.555,.03,.416,.171,.875)
    b.ball(0x171e2f,0,.61,.446,.298,.311,.123)
    b.ball(0xa9421c,0,.579,-.058,.297,.204,.19)
    b.ball(WHITE,0,.773,-.109,.149,.178,.168)
    b.ball(0x172d40,0,.791,-.201,.159,.093,.122)
    b.box(primary,0,.925,-.111,.045,.036,.132)
    for(const s of [-1,1])b.ball(NAVY,s*.14,.765,-.101,.045,.082,.06)
    this.outside.add(new T.Mesh(b.finish(),solid()))
  }
  update(t:number,power:number,roll:number){
    this.prop.rotation.z=t*(6+power*16)
    this.disk.visible=power>.08;this.blades.visible=!this.disk.visible
    this.nav.visible=t%1.47<.06||(t+.14)%1.47<.042
    for(let i=0;i<2;i++)this.controls[i].rotation.x=roll*(i?.32:-.32)
  }
}
