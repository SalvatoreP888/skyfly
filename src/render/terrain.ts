import * as T from 'three'
import { Sky, AIR } from './sky'
import { clamp } from '../simulation/math'
import { N, World,CELL,PERIOD,gridIndex,worldX,wrap } from '../simulation/world'

const LAND=`
varying vec3 vPos, vNorm;
void main(){
  vec3 ray=vPos-cameraPosition;
  float d=length(ray);
  vec3 n=normalize(vNorm);
  vec3 face=normalize(cross(dFdx(vPos),dFdy(vPos)));
  n=normalize(mix(n,face,.17));
  float slope=1.-sat(n.y);
  vec2 uv=vPos.xz;
  vec4 large=texture2D(uNoise,uv/4096.);
  vec4 small=texture2D(uNoise,(uv+vec2(.18,.67)*vPos.y)/512.);
  vec4 grit=texture2D(uNoise,(uv+vPos.yy*vec2(.51,.93))/64.);
  float blendValue=large.b*.55+large.a*.27+small.g*.18;
  float h=vPos.y+small.b*9.-4.5;
  // Meadows, pine belts and parcels along inhabited slopes.
  vec3 meadow=mix(vec3(.289,.521,.272),vec3(.785,.819,.338),smoothstep(.19,.80,blendValue));
  vec3 trees=mix(vec3(.049,.247,.219),vec3(.202,.449,.269),small.b*.68+large.g*.32);
  float woodland=smoothstep(.285,.665,large.g*.65+small.a*.22+large.a*.13+.18*smoothstep(45.,270.,h));
  woodland*=smoothstep(8.,38.,h)*(1.-smoothstep(745.,1130.,h+blendValue*152.));
  vec3 land=mix(meadow,trees,woodland);
  float coast=smoothstep(4.,45.,h)*(1.-smoothstep(80.,166.,h))*(1.-smoothstep(.019,.063,slope));
  if(coast>.01){
    vec2 q=mat2(.94,.342,-.342,.94)*uv/vec2(128.,198.);
    vec2 cell=floor(q);
    float plot=texture2D(uNoise,(cell+vec2(.5))/256.).r;
    float border=min(abs(fract(q.x)-.5),abs(fract(q.y)-.5));
    vec3 farmland=mix(vec3(.384,.58,.28),vec3(.825,.748,.38),plot);
    farmland+=.025*sin(dot(q,vec2(110.,0.)))*(1.-smoothstep(650.,2100.,d));
    vec2 e=abs(fract(q)-.5);
    farmland*=1.-.23*smoothstep(.46,.5,max(e.x,e.y));
    land=mix(land,farmland,coast*.63*smoothstep(.36,.62,large.b));
  }
  // Rocky ribs and broken snow line on the northern massif.
  float rock=smoothstep(.075,.31,slope+(small.a-.5)*.24+(large.b-.5)*.18);
  rock=max(rock,smoothstep(680.,1240.,h+large.b*210.));
  float strata=texture2D(uNoise,vec2(uv.x+uv.y,vPos.y*6.)/1050.).g;
  vec3 stone=mix(vec3(.266,.302,.338),vec3(.635,.614,.543),large.a*.38+small.g*.4+strata*.22);
  stone+=.078*(strata-.5);
  land=mix(land,stone,rock);
  float snow=smoothstep(1185.,1370.,h-slope*770.+(large.g-.46)*460.+small.g*150.);
  land=mix(land,mix(vec3(.78,.87,.944),vec3(1.,1.,.977),small.b),snow);
  vec3 sand=mix(vec3(.844,.758,.567),vec3(1.,.937,.752),small.b);
  sand=mix(sand,stone*1.1,smoothstep(.021,.135,slope));
  land=mix(sand,land,smoothstep(2.,6.3+large.a*3.,h));
  float ice=.23*max(0.,1.-2.*slope)*smoothstep(920.,1580.,h);
  float light=sat(dot(n,uSun));
  vec3 cool=mix(vec3(.56,.685,.851),vec3(.44,.405,.65),uGold);
  vec3 warm=mix(vec3(.548,.43,.267),vec3(1.05,.654,.261),uGold);
  vec3 lit=land*(cool*(.75+.25*n.y)+warm*light);
  lit+=ice*vec3(.48,.475,.45);
  lit*=shade(uv);
  lit*=.928+.113*small.g+.056*grit.a;
  lit+=.052*(grit.g-.5)+.034*(grit.r-.5);
  gl_FragColor=vec4(haze(lit,ray),1.);
}
`
const SEA=`
uniform sampler2D uDepth;
varying vec3 vPos;
void main(){
  vec3 ray=vPos-cameraPosition;
  vec3 dir=normalize(ray);
  float d=length(ray);
  vec2 p=vPos.xz;
  vec4 b=texture2D(uNoise,p/2950.);
  vec4 a=texture2D(uNoise,p/725.);
  float depth=texture2D(uDepth,p/32768.+.50048828125).r*220.-46.;
  float variation=(a.a-.49)*.85+(b.b-.42)*.83+(b.g-.48)*.21;
  float wash=depth*(1.+variation*.82);
  vec3 deep=mix(vec3(.029,.266,.47),vec3(.028,.445,.608),b.g*.46+b.b*.54);
  vec3 reef=mix(vec3(.019,.537,.655),vec3(.03,.777,.779),smoothstep(.26,.69,a.b*.41+b.g*.59));
  vec3 blue=mix(vec3(.532,.903,.786),reef,smoothstep(-1.,12.,wash));
  blue=mix(blue,deep,smoothstep(9.,95.,wash));
  float t=uTime;
  vec2 uv=mat2(.93,.38,-.38,.93)*p;
  vec4 wave=texture2D(uNoise,uv*vec2(.0028,.0091)+vec2(.007,-.019)*t);
  vec4 wave2=texture2D(uNoise,uv*vec2(.009,.029)+vec2(-.009,.025)*t);
  vec2 surface=vec2(wave.g+wave2.b-1.,wave.a+wave2.g-1.);
  float pattern=wave.g*.53+wave2.a*.47;
  float reflection=pow(1.-abs(dir.y),4.);
  float spark=smoothstep(.63,.78,pattern);
  float swell=smoothstep(.59,.86,wave.b*.53+wave2.g*.47);
  blue*=shade(p)*(.965+.07*a.g);
  blue+=.105*swell+.122*spark+.052*(wave.a-.5);
  blue*=mix(vec3(1.),vec3(.82,.815,.89),uGold);
  blue=mix(blue,horizon(dir),.37*reflection);
  // White shallows and receding crest lines.
  float band=sin(depth*2.05+wave.g*4.-t*2.1);
  float froth=(1.-smoothstep(-.8,2.4,depth-1.2*wave.a))*.73;
  froth+=smoothstep(.81,.997,band)*(1.-smoothstep(.85,7.,depth))*.46;
  froth=clamp(froth,0.,.93)*(1.-smoothstep(3000.,7200.,d));
  blue=mix(blue,vec3(.937,.997,.974),froth);
  vec3 n=normalize(vec3(surface.x*.23,1.,surface.y*.28));
  float sun=sat(dot(reflect(dir,n),uSun));
  float glare=pow(sat(dot(reflect(dir,vec3(0.,1.,0.)),uSun)),28.);
  vec3 shine=mix(vec3(1.,.968,.76),vec3(1.,.59,.232),uGold);
  blue+=shine*(glare*(.183+.8*spark)+1.65*pow(sun,880.)+.11*pow(sun,55.));
  gl_FragColor=vec4(haze(blue,ray),1.);
}
`

// Economy moves landscape colour, lighting and atmospheric scattering to
// vertices. Only the coast boundary and fine surface variation need pixels.
const LOW_LAND_VERT=AIR+`
varying vec3 vPos, vLit, vSand;
void main(){
  vPos=(modelMatrix*vec4(position,1.)).xyz;
  vec3 n=normal;
  float h=vPos.y;
  float slope=1.-sat(n.y);
  vec4 a=texture2D(uNoise,vPos.xz/4096.);
  float blendValue=a.b*.63+a.a*.37;
  vec3 meadow=mix(vec3(.289,.521,.272),vec3(.785,.819,.338),smoothstep(.19,.80,blendValue));
  vec3 trees=mix(vec3(.049,.247,.219),vec3(.202,.449,.269),a.g);
  float woodland=smoothstep(.24,.73,a.g*.69+a.a*.31+.18*smoothstep(45.,270.,h));
  woodland*=smoothstep(8.,38.,h)*(1.-smoothstep(730.,1100.,h+blendValue*152.));
  vec3 land=mix(meadow,trees,woodland);
  float rock=max(smoothstep(.062,.31,slope+(a.b-.5)*.19),smoothstep(630.,1220.,h+a.b*192.));
  vec3 stone=mix(vec3(.29,.315,.35),vec3(.645,.634,.603),a.a);
  land=mix(land,stone,rock);
  land=mix(land,vec3(.95,.976,1.),smoothstep(1120.,1300.,h-slope*640.+(a.g-.46)*460.));
  vec3 sand=mix(vec3(.922,.866,.688),stone*1.1,smoothstep(.021,.135,slope));
  vec3 cool=mix(vec3(.56,.685,.851),vec3(.44,.405,.65),uGold);
  vec3 warm=mix(vec3(.548,.43,.267),vec3(1.05,.654,.261),uGold);
  vec3 light=(cool*(.75+.25*n.y)+warm*sat(dot(n,uSun)))*shade(vPos.xz);
  vec3 ray=vPos-cameraPosition;
  vLit=haze(land*light,ray);
  vSand=haze(sand*light,ray);
  gl_Position=projectionMatrix*viewMatrix*vec4(vPos,1.);
}
`
const LOW_LAND=`
uniform sampler2D uNoise;
varying vec3 vPos,vLit,vSand;
void main(){
  vec4 a=texture2D(uNoise,(vPos.xz+vPos.yy*vec2(.18,.65))/512.);
  vec4 b=texture2D(uNoise,(vPos.xz+vPos.yy*vec2(.62,.917))/90.);
  vec3 c=mix(vSand,vLit,smoothstep(1.5,8.5,vPos.y+8.*(a.b-.5)));
  gl_FragColor=vec4(c*(.868+.20*a.g+.064*b.a)+.057*(a.a-.5)+.036*(b.r-.5),1.);
}
`
const LOW_SEA=`
uniform sampler2D uDepth,uNoise;
uniform float uTime,uGold,uFar;
uniform vec3 uSun;
varying vec3 vPos;
void main(){
  vec3 ray=vPos-cameraPosition;
  float dist=length(ray);
  vec3 dir=ray/max(dist,1.);
  vec2 uv=vPos.xz;
  float depth=texture2D(uDepth,uv/32768.+.50048828125).r*220.-46.;
  vec4 a=texture2D(uNoise,uv/1694.);
  vec4 wave=texture2D(uNoise,uv*vec2(.004,.014)+vec2(.007,-.019)*uTime);
  float wash=depth*(.48+a.a);
  vec3 deep=mix(vec3(.029,.266,.47),vec3(.028,.445,.608),a.g);
  vec3 reef=mix(vec3(.019,.537,.655),vec3(.03,.777,.779),smoothstep(.26,.69,a.b));
  vec3 blue=mix(vec3(.532,.903,.786),reef,smoothstep(-1.,12.,wash));
  blue=mix(blue,deep,smoothstep(9.,95.,wash));
  float crest=smoothstep(.67,.90,wave.g);
  blue*=.93+.106*a.b+wave.a*.061;
  blue+=.098*crest+.06*(wave.b-.5);
  blue=mix(blue,vec3(.94,.99,.98),.78*(1.-smoothstep(-.75,2.8,depth-1.2*wave.a)));
  vec3 shine=mix(vec3(1.,.959,.799),vec3(1.,.564,.22),uGold);
  float sun=clamp(dot(dir*vec3(1.,-1.,1.),uSun),0.,1.);
  blue*=mix(vec3(1.),vec3(.82,.815,.89),uGold);
  blue+=shine*smoothstep(.9,1.,sun)*(.11+1.2*crest);
  float haze=max(.43*smoothstep(0.,7800.,dist),smoothstep(.53*uFar,uFar,dist));
  vec3 sky=mix(vec3(.725,.86,.936),vec3(.80,.692,.728),uGold);
  gl_FragColor=vec4(mix(blue,sky,haze),1.);
}
`

const TILE=64, SIZE=CELL*TILE
type Tile={cx:number;cz:number;mesh:T.Mesh;levels:T.BufferGeometry[]}
export class Terrain{
  tiles:Tile[]=[]
  surface:T.Mesh
  material:T.ShaderMaterial
  low:T.ShaderMaterial
  water:T.ShaderMaterial
  lowWater:T.ShaderMaterial
  depth:T.DataTexture
  drawRadius=14600
  constructor(public world:World,scene:T.Scene,sky:Sky){
    const data=new Uint8Array(N*N)
    for(let i=0;i<N*N;i++)data[i]=Math.round(255*clamp((46-world.heights[i])/220))
    this.depth=new T.DataTexture(data,N,N,T.RedFormat)
    this.depth.wrapS=this.depth.wrapT=T.RepeatWrapping;this.depth.magFilter=T.LinearFilter
    this.depth.minFilter=T.LinearFilter;this.depth.needsUpdate=true
    const vert=`varying vec3 vPos,vNorm;
      void main(){
        vPos=(modelMatrix*vec4(position,1.)).xyz;
        vNorm=normal;
        gl_Position=projectionMatrix*viewMatrix*vec4(vPos,1.);
      }`
    this.material=new T.ShaderMaterial({uniforms:sky.uniforms,vertexShader:vert,fragmentShader:AIR+LAND})
    this.low=new T.ShaderMaterial({uniforms:sky.uniforms,vertexShader:LOW_LAND_VERT,fragmentShader:LOW_LAND})
    this.water=new T.ShaderMaterial({uniforms:{...sky.uniforms,uDepth:{value:this.depth}},vertexShader:vert,fragmentShader:AIR+SEA})
    this.lowWater=new T.ShaderMaterial({uniforms:this.water.uniforms,vertexShader:vert,fragmentShader:LOW_SEA})
    this.surface=new T.Mesh(new T.PlaneGeometry(48000,48000,4,4).rotateX(-Math.PI/2),this.water)
    this.surface.renderOrder=5;scene.add(this.surface)
    for(let j=0;j<N;j+=TILE)for(let i=0;i<N;i+=TILE){
      const levels=[this.tile(i,j,1)]
      if(!levels[0].getIndex()!.count){levels[0].dispose();continue}
      levels.push(this.tile(i,j,2),this.tile(i,j,4),this.tile(i,j,8))
      const mesh=new T.Mesh(levels[2],this.material)
      mesh.renderOrder=4
      this.tiles.push({cx:worldX(i)+SIZE/2,cz:worldX(j)+SIZE/2,mesh,levels})
      scene.add(mesh)
    }
  }
  private tile(i0:number,j0:number,step:number){
    const h=this.world.heights
    const geo=new T.BufferGeometry(),indices:number[]=[], xyz:number[]=[],nrm:number[]=[]
    const s=TILE/step+1
    for(let j=0;j<=TILE;j+=step)for(let i=0;i<=TILE;i+=step){
      const x=i+i0,z=j+j0,y=h[gridIndex(x,z)]
      xyz.push((i-TILE/2)*CELL,y,(j-TILE/2)*CELL)
      const nx=(h[gridIndex(x-1,z)]-h[gridIndex(x+1,z)])/(CELL*2)
      const nz=(h[gridIndex(x,z-1)]-h[gridIndex(x,z+1)])/(CELL*2)
      const inv=1/Math.sqrt(1+nx*nx+nz*nz)
      nrm.push(nx*inv,inv,nz*inv)
    }
    for(let j=0;j<s-1;j++)for(let i=0;i<s-1;i++){
      const k=j*s+i
      if(Math.max(xyz[3*k+1],xyz[3*(k+1)+1],xyz[3*(k+s)+1],xyz[3*(k+s+1)+1])<-.1)continue
      indices.push(k,k+s,k+1,k+s,k+s+1,k+1)
    }
    // Vertical edge skirts hide the transitions to coarser meshes.
    if(indices.length)for(let i=0;i<s-1;i++){
      for(const [a,b] of [[i+1,i],[s*i,s*(i+1)],[s*(s-1)+i,s*(s-1)+i+1],[(i+2)*s-1,(i+1)*s-1]]){
        if(Math.max(xyz[3*a+1],xyz[3*b+1])<-.1)continue
        const p=xyz.length/3
        for(const n of [a,b]){
          xyz.push(xyz[3*n],xyz[3*n+1]-200,xyz[3*n+2])
          nrm.push(nrm[3*n],nrm[3*n+1],nrm[3*n+2])
        }
        indices.push(a,b,p,b,p+1,p,b,a,p,p+1,b,p)
      }
    }
    geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3))
    geo.setAttribute('normal',new T.Float32BufferAttribute(nrm,3))
    geo.setIndex(indices);geo.computeBoundingSphere()
    return geo
  }
  update(camera:T.Camera,detail:number){
    const {x,z}=camera.position
    this.surface.position.set(x,0,z)
    this.surface.material=detail===0?this.lowWater:this.water
    this.drawRadius=detail===0?9700:detail===1?13500:16500
    for(const t of this.tiles){
      const dx=wrap(t.cx-x),dz=wrap(t.cz-z),r=Math.hypot(dx,dz)
      t.mesh.visible=r<this.drawRadius+1460
      if(!t.mesh.visible)continue
      t.mesh.position.set(dx+x,0,dz+z)
      t.mesh.material=detail===0?this.low:this.material
      const lod=detail?(r<3500?0:r<6350?1:r<11900?2:3):(r<1690?0:r<3560?1:r<7350?2:3)
      t.mesh.geometry=t.levels[lod]
    }
  }
}
