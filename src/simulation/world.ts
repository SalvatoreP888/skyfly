import { clamp, mix, noise, smooth } from './math'

// Right handed, SI metres. +X east, +Y altitude MSL, -Z north. The ocean
// margin lets a flight cross the chart's boundary without an end wall.
export const N=1024, CELL=32, PERIOD=N*CELL, HALF=PERIOD/2
export const wrap=(x:number)=>x-PERIOD*Math.floor((x+HALF)/PERIOD)
export const gridIndex=(x:number,z:number)=>(x&(N-1))+((z&(N-1))*N)
export const worldX=(i:number)=>i*CELL-HALF
export const strips=[
  {name:'Port Sol', x:0,z:0,length:1720,width:48,alt:22,heading:0,number:36},
  {name:'Gull Point', x:7560,z:-6432,length:1400,width:42,alt:42,heading:Math.PI/2,number:9},
  {name:'South Cay', x:-4900,z:8080,length:1140,width:36,alt:12,heading:0,number:36}
]
export type Airfield=typeof strips[number]
export function toStrip(s:Airfield,x:number,z:number) {
  const dx=wrap(x-s.x),dz=wrap(z-s.z)
  return s.heading===0 ? {u:dx,v:dz}:{u:dz,v:-dx}
}
export function fromStrip(s:Airfield,u:number,v:number) {
  return s.heading===0 ? {x:s.x+u,z:s.z+v}:{x:s.x-v,z:s.z+u}
}
export const bridge={x:1780,z:-3450,width:2280,h:115,tower:262}
export const landmarks:[string,number,number][]=[
  ['Sol Bridge',bridge.x,bridge.z],['Crown Peak',-3990,-7420],['The Needles',3820,1420],
  ['Mirage Bay',6050,5990],['Drift Key',-9610,2160],['West Ridge',-9660,-5630],
  ['Windward',-1400,-520],['Cape Aurora',8590,-9730]
]

// Each ellipse is a ridge or a shelf. Distortion breaks up the shoreline.
// The same final height field drives triangle rendering, maps and contacts.
const islands=[
  // Port Sol, hooked around a small lagoon
  [-1770, -100,2420,2600,610,.35],[-285, -300,1020,1750,98,-.15],
  [-2020,-2780,2400,1850,670,-.75],[-640,-3480,1960,1090,370,.14],
  [530,-3440,575,540,125,.23],[-4150,840,1260,1000,330,.13],
  // Central mountain range
  [-3860,-7490,3420,3850,2290,-.6],[-1080,-7630,2180,2840,1050,.31],
  [-5950,-9510,2600,2750,1530,-.2],[-8010,-5730,2690,1460,1250,.28],
  [-10290,-4760,1480,2540,600,.44],[-9600,1960,2800,3320,1090,.34],
  [-6800,2910,1330,540,210,.55],[-6200,2260,370,410,188,.25],
  // North eastern coast and an east-west strip
  [4940,-4140,2050,2730,1100,-.67],[3120,-3410,790,690,195,.06],
  [8400,-3820,2440,1980,625,.36],[8000,-6420,2450,1290,340,-.12],
  [8770,-9460,2580,2380,1810,.28],[5900,-10450,1400,1200,460,0],
  [10890,-730,1230,2190,580,.72],[8340,-620,1150,610,144,-.7],
  [4200,-460,790,910,355,.4],[3550,1080,630,860,320,-.2],
  [3010,1400,180,210,135,0],[3830,2120,230,310,148,0],
  [2530,1060,240,380,130,.4],[2040,128,640,440,104,.25],
  [1780,-1570,190,240,74,.29],[2770,-1180,455,390,164,.16],
  [3070,-7290,860,1670,470,.4],[1180,-10340,1200,980,320,.2],
  // Tropical south islands and outliers
  [-4650,8080,1110,1770,180,.03],[-3350,6980,1800,1110,405,.11],
  [-3620,9740,1730,840,290,.4],[800,8890,950,1810,310,.62],
  [6190,6590,2890,2100,940,.39],[4480,5050,1380,1490,460,.21],
  [8740,5380,1060,1920,620,-.39],[9680,8570,1680,1150,566,-.86],
  [3220,6700,430,1260,98,-.4],[6440,3700,1480,520,145,-.72],
  [-10600,9460,2290,2580,675,.03],[-12230,-9520,1290,920,580,.35],
  [11480,11500,1100,740,304,.18],[900,4060,770,480,135,-.65]
]

export class World {
  readonly heights = new Float32Array(N*N)
  constructor(){
    const h=this.heights
    h.fill(-198)
    for(const [cx,cz,rx,rz,peak,angle] of islands){
      const c=Math.cos(angle),s=Math.sin(angle)
      const ex=Math.sqrt((rx*c)**2+(rz*s)**2)*1.54, ez=Math.sqrt((rx*s)**2+(rz*c)**2)*1.54
      const warp=Math.min(rx,rz)*.44
      for(let j=Math.floor((cz-ez+HALF)/CELL);j<=(cz+ez+HALF)/CELL;j++){
        const z=worldX(j)
        for(let i=Math.floor((cx-ex+HALF)/CELL);i<=(cx+ex+HALF)/CELL;i++){
          const x=worldX(i)
          const a=x-cx+warp*((noise(x/874,z/874)-.5)+.42*(noise(x/234,z/234)-.5))
          const b=z-cz+warp*((noise(x/811+66,z/811)-.5)+.4*(noise(x/186+33,z/186)-.5))
          const d2=((a*c+b*s)/rx)**2 + ((b*c-a*s)/rz)**2
          if(d2>1.98) continue
          const d=1-Math.sqrt(d2)
          const shelf=(Math.min(220,peak*.65)+40)*Math.min(0,d)
          const val = d<0 ? shelf : peak*d*(.32+.68*d)
          const k=gridIndex(i,j)
          h[k]=Math.max(h[k],val)
        }
      }
    }
    for(let j=0;j<N;j++)for(let i=0;i<N;i++){
      const k=gridIndex(i,j),x=worldX(i),z=worldX(j)
      let y=h[k]
      if(y< -140) continue
      const n1=noise(x/437+2,z/437),n2=noise(x/181,z/181+7),n3=noise(x/83,z/83)
      const rug=.62*(1-Math.abs(n1*2-1))+.28*n2+.1*n3
      const fractal=noise(x/1040,z/1040)
      // Narrow rock spines, rolling lowland and submerged shoals.
      y=y*(.70+.50*rug+.24*fractal) + (rug-.47)*(19+Math.min(295,Math.abs(y)*1.18))
      y+= (n3-.5)*5 + (fractal-.5)*17
      if(y>0)y*=1-.38*(1-smooth(0,80,y))*smooth(.3,.69,n1)
      for(const f of strips){
        const {u,v}=toStrip(f,x,z)
        if(Math.abs(v)>f.length/2+2650||Math.abs(u)>840) continue
        const side=Math.max(-u-310,u-164,0),end=Math.max(0,Math.abs(v)-f.length/2-90)
        const dist=Math.sqrt(side*side+end*end)
        const flatten=1-smooth(0, (u<0?380:245),dist)
        y=mix(y,f.alt,flatten)
        if(end>0){
          const cut=(1-smooth(135,450,Math.abs(u)))*(1-smooth(1750,2480,end))
          y=mix(y,Math.min(y,f.alt+end*.018),cut)
        }
      }
      h[k]=y
    }
  }
  // Interpolate on the exact diagonal of the full-resolution tile, including
  // the edge between neighboring tiles. Ground effects use this at 120 Hz.
  height(x:number,z:number){
    const fx=(x+HALF)/CELL,fz=(z+HALF)/CELL,i=Math.floor(fx),j=Math.floor(fz)
    const u=fx-i,v=fz-j,h=this.heights
    const b=h[gridIndex(i+1,j)],c=h[gridIndex(i,j+1)]
    return u+v<=1 ? (1-u-v)*h[gridIndex(i,j)]+u*b+v*c
                  : (u+v-1)*h[gridIndex(i+1,j+1)]+(1-u)*c+(1-v)*b
  }
  airfield(x:number,z:number,margin=0){
    for (const f of strips) {
      const {u,v}=toStrip(f,x,z)
      if(Math.abs(u)<=f.width/2+margin&&Math.abs(v)<=f.length/2+margin) return f
    }
  }
  // Static obstacle footprints share the geometry descriptors used by the view.
  private obstacles=new Map<number,{x:number;z:number;radius:number;top:number;bottom:number;label:string}[]>()
  addObstacle(x:number,z:number,radius:number,top:number,label:string,bottom=-2) {
    const o={x,z,radius,top,label,bottom}
    for(let j=Math.floor((z-radius-6)/256);j<=Math.floor((z+radius+6)/256);j++)
      for(let i=Math.floor((x-radius-6)/256);i<=Math.floor((x+radius+6)/256);i++){
        const key=(i&127)+128*(j&127)
        if(!this.obstacles.has(key))this.obstacles.set(key,[])
        this.obstacles.get(key)!.push(o)
      }
  }
  hit(x:number,y:number,z:number,r:number) {
    const list=this.obstacles.get((Math.floor(x/256)&127)+128*(Math.floor(z/256)&127))
    if(list)for(const o of list){
      if(y+r<o.bottom||y-r>o.top)continue
      if(wrap(x-o.x)**2+wrap(z-o.z)**2<(r+o.radius)**2)return o.label
    }
    const dx=Math.abs(wrap(x-bridge.x)),dz=Math.abs(wrap(z-bridge.z))
    if (dx<bridge.width/2+r && dz<14+r){
      if(y>=bridge.h-8-r && y<=bridge.h+2+r)return 'Bridge deck'
      if(Math.abs(dx-460)<13+r && y<bridge.tower+r && (dz>8-r||y<bridge.h||y>bridge.tower-12))
        return 'Bridge tower'
      if(dz>9-r&&y>bridge.h&&y<bridge.h+16+(bridge.tower-bridge.h-18)*(clamp(1-Math.abs(dx-460)/490)**2))return 'Bridge cables'
    }
    return ''
  }
}
