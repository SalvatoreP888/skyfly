import * as T from 'three'
import { Sky, AIR } from './sky'
import { clamp } from '../simulation/math'
import { N, World, CELL, gridIndex, worldX, wrap } from '../simulation/world'
import dayURL from './day.webp'
import duskURL from './dusk.webp'

// Static lighting is sampled in map space. The original baker integrates
// eight-angle sky occlusion, ridge shadows and a flow-dependent biome map.
const GROUND_VERTEX =
  AIR +
  `
varying vec3 vPos;
varying vec4 vFog;
varying float vSlope;
void main(){
  vPos=(modelMatrix*vec4(position,1.)).xyz;
  vec3 ray=vPos-cameraPosition;
  float d=length(ray);
  vSlope=1.-normal.y;
  #ifdef ECONOMY
  vec3 air=mix(vec3(.356,.494,.576),vec3(.52,.484,.532),uGold);
  #else
  vec3 air=haze(vec3(0.),ray);
  #endif
  float low=exp(-max(0.,cameraPosition.y+ray.y*.58)/7100.);
  float a=exp(-d*.000102*low*(1.+.7*pow(spot(ray/max(1.,d)),5.)));
  a*=1.-smoothstep(uFar*.62,uFar,d);
  #ifdef ECONOMY
    float amtE=1.-a;
    vec3 horE=mix(vec3(.798,.85,.861),vec3(.793,.71,.653),uGold);
    horE=mix(horE,mix(vec3(.355,.562,.721),vec3(.477,.52,.601),uGold),smoothstep(.71,1.,amtE)*(1.-exp(-max(0.,ray.y/max(1.,d))*5.8)));
    air=mix(air,horE,smoothstep(.2,.95,amtE))*(1.-a);
  #endif
  vFog=vec4(air,a);
  gl_Position=projectionMatrix*viewMatrix*vec4(vPos,1.);
}
`
const LAND = `
uniform sampler2D uRelief,uGrounds;
varying vec3 vPos;
varying vec4 vFog;
varying float vSlope;
void main(){
  vec2 p=vPos.xz;
  vec2 uv=p/32768.+.500244140625;
  vec3 base=texture2D(uRelief,uv).rgb;
  vec4 grain=texture2D(uNoise,(p+vec2(.7,.84)*vPos.y)/138.);
  float grass=grain.a-.49;
  float h=vPos.y+2.1*grass;
  vec3 shore=mix(vec3(.66,.594,.486),vec3(.845,.756,.632),grain.b);
  shore*=mix(vec3(1.),vec3(.92,.75,.60),uGold);
  shore*=.78+.24*smoothstep(.5,3.2,h);
  float bed=smoothstep(1.3,5.3+grain.g*1.6,h)+smoothstep(.021,.105,vSlope);
  base=mix(shore,base,sat(bed));
  float weight=(.93+grain.r*.087+grass*.31+grain.g*.064);
  #ifndef ECONOMY
    float dist=length(cameraPosition-vPos);
    vec4 coarse=texture2D(uNoise,(p+vPos.yy*vec2(.11,.52))/730.);
    float detFade=1.-smoothstep(1200.,3800.,dist);
    float stone=smoothstep(.069,.23,vSlope+.09*grass);
    // Snow caps (bright relief above ~900 m on gentle slopes) suppress stone
    // shading; steep slopes shift toward grey rock colour, not just brightness.
    float snow=smoothstep(.72,.9,dot(base,vec3(.299,.587,.114)))*smoothstep(880.,1150.,vPos.y)*(1.-smoothstep(.1,.28,vSlope));
    stone*=1.-snow;
    vec3 rockCol=mix(vec3(.42,.40,.37),vec3(.56,.51,.45),grain.r);
    base=mix(base,rockCol,stone*.4*detFade);
    base=mix(base,vec3(.93,.95,.99)*(.9+.14*grain.g),snow*.8);
    if(dist<4500.){
      vec4 detail=texture2D(uNoise,(p+vPos.yy*vec2(.06,1.2))/24.);
      vec4 rock=texture2D(uNoise,vec2(p.x+p.y*.73,vPos.y*3.61+p.x*.61-p.y*.36)/338.);
      vec4 cliff=texture2D(uNoise,vec2(p.x-p.y*.617,vPos.y*2.4+p.x*.195+p.y*.146)/119.);
      float ridges=abs(cliff.g*2.-1.)-.265;
      weight+=stone*(.342*ridges+.34*(grain.r-.5)+.319*(rock.b-.5))*detFade;
      weight*=1.+(.32*(coarse.g-.5)+.22*(coarse.a-.5))*(.3+.7*detFade)+(.19*(detail.a-.5)+.117*(detail.r-.5))*detFade;
      weight+=stone*((rock.g-.5)*.56+(rock.a-.5)*.23)*detFade;
    } else {
      weight*=1.+(.32*(coarse.g-.5)+.22*(coarse.a-.5))*.3;
    }
    // Field boundaries follow the airfield valleys on the lowland terraces.
    float meadow=smoothstep(8.,32.,h)*(1.-smoothstep(69.,137.,h))*(1.-smoothstep(.005,.024,vSlope))*(1.-smoothstep(2500.,6000.,dist));
    if(meadow>.01){
      vec2 q=mat2(.92388,.38268,-.38268,.92388)*p/vec2(119.,178.);
      q+=.13*(coarse.ba-.5);
      vec2 plot=floor(q);
      float patchID=texture2D(uNoise,(plot+.5)/256.).r;
      float till=.036*sin(q.x*64.+.74*sin(q.y*15.))*(1.-smoothstep(580.,1800.,dist));
      float row=1.-.18*smoothstep(.467,.505,max(abs(fract(q.x)-.5),abs(fract(q.y)-.5)));
      float blend=meadow*smoothstep(.12,.77,coarse.b);
      base*=mix(vec3(1.),mix(vec3(.652,.76,.72),vec3(1.4,1.146,1.),patchID)*(row+till),.81*blend);
    }
    weight*=shade(p);
  #endif
  vec2 lots=texture2D(uGrounds,p/8192.+.5).rg;
  base=mix(base,mix(vec3(.407,.391,.343),vec3(.376,.312,.256),uGold),lots.g);
  weight*=1.-.82*lots.r;
  gl_FragColor=vec4(base*weight*vFog.a+vFog.rgb+(dith(gl_FragCoord.xy)-.5)/255.,1.);
}
`
const SEA = `
uniform sampler2D uDepth,uPeaks;
varying vec3 vPos;
void main(){
  vec3 ray=vPos-cameraPosition;
  vec3 dir=normalize(ray);
  float d=length(ray);
  vec2 p=vPos.xz;
  float depth=texture2D(uDepth,p/32768.+.500244140625).r*220.-46.;
  vec4 b=texture2D(uNoise,p/2150.);
  vec4 a=texture2D(uNoise,p/646.);
  float bottom=depth*(.28+b.g*1.29)+a.g*4.-1.8;
  vec3 deep=mix(vec3(.032,.126,.173),vec3(.054,.232,.285),b.a);
  vec3 reef=mix(vec3(.066,.29,.296),vec3(.133,.526,.489),smoothstep(.26,.69,a.b*.41+b.g*.59));
  vec3 blue=mix(vec3(.601,.756,.662),reef,smoothstep(-.2,15.,bottom));
  blue=mix(blue,deep,smoothstep(7.,68.,bottom));
  float t=uTime;
  vec2 uv=mat2(.88,.475,-.475,.88)*p;
  vec4 wave=texture2D(uNoise,uv*vec2(.0028,.0091)+vec2(.007,-.019)*t);
  vec4 wave2=texture2D(uNoise,uv*vec2(.009,.029)+vec2(-.009,.025)*t);
  vec4 fine=texture2D(uNoise,p*vec2(.025,.089)+vec2(.011,.071)*t);
  float fineFade=1.-.75*smoothstep(700.,3000.,d);
  vec2 surface=vec2(wave.g+wave2.b-1.,wave.a+wave2.g-1.)+.72*(fine.ag-.5)*fineFade;
  float pattern=wave.g*.46+wave2.a*.26+fine.g*.28;
  vec3 n=normalize(vec3(surface.x*.192,1.,surface.y*.227));
  float reflection=.095+.68*pow(1.-sat(dot(-dir,n)),4.);
  blue*=shade(p)*(.94+.11*a.g);
  blue+=.043*(wave.a-.5)+.055*(fine.g-.5)+.058*smoothstep(.65,.85,pattern);
  blue*=mix(vec3(1.),vec3(.86,.76,.72),uGold);
  vec3 R=reflect(dir,n);
  vec3 reflected=mix(horizon(R),mix(vec3(.27,.492,.665),vec3(.563,.493,.562),uGold),smoothstep(0.,.62,R.y));
  // Estimate the reflected coastline from the coarse relief field. The
  // glossy lobe is deliberately broad and breaks up with the wave normals.
  float shoreHorizon=0.;
  if(R.y<.72 && d<9500.){
    vec2 coastDir=normalize(R.xz);
    float dist=275.;
    for(int i=0;i<7;i++){
      vec2 at=(p+dist*coastDir)/32768.+.5;
      float h=texture2D(uPeaks,at).r*2540.;
      shoreHorizon=max(shoreHorizon,h/dist);
      dist*=1.758;
    }
    float skyline=smoothstep(-.079,.094,shoreHorizon-R.y);
    reflected=mix(reflected,mix(vec3(.18,.249,.235),vec3(.315,.246,.206),uGold),skyline*.73);
  }
  blue=mix(blue,reflected,reflection);
  float band=sin(depth*3.4+wave.g*5.-t*2.1);
  float foam=(1.-smoothstep(-1.,1.9,depth-1.27*wave.a))*.68;
  foam+=smoothstep(.78,.997,band)*(1.-smoothstep(.7,4.,depth))*.44;
  foam=clamp(foam,0.,.78)*(.55+.45*fine.g)*(1.-smoothstep(900.,2600.,d));
  blue=mix(blue,mix(vec3(.894,.944,.936),vec3(1.,.843,.717),uGold),foam);
  float sun=sat(dot(R,uSun));
  float glare=pow(sat(dot(reflect(dir,vec3(0.,1.,0.)),uSun)),26.);
  vec3 shine=mix(vec3(1.,.938,.782),vec3(1.,.655,.352),uGold);
  blue+=shine*(glare*(.148+.25*smoothstep(.55,.76,pattern))+1.85*pow(sun,1210.)+.148*pow(sun,75.));
  blue+=shine*pow(sat(wave.b*fine.r*2.6-.85),6.)*pow(sun,6.)*.8;
  gl_FragColor=vec4(haze(blue,ray)+(dith(gl_FragCoord.xy)-.5)/255.,1.);
}
`
const LOW_SEA = `
uniform sampler2D uDepth,uNoise;
uniform float uTime,uGold,uFar;
uniform vec3 uSun;
varying vec3 vPos;
float dith(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){
  vec3 ray=vPos-cameraPosition;
  float dist=length(ray);
  vec3 dir=ray/max(dist,1.);
  vec2 uv=vPos.xz;
  float depth=texture2D(uDepth,uv/32768.+.500244140625).r*220.-46.;
  vec4 a=texture2D(uNoise,uv/1694.);
  vec4 wave=texture2D(uNoise,uv*vec2(.004,.014)+vec2(.007,-.019)*uTime);
  float wash=depth*(.48+a.a);
  vec3 deep=mix(vec3(.037,.155,.235),vec3(.081,.278,.358),a.g);
  vec3 reef=mix(vec3(.069,.301,.322),vec3(.188,.561,.542),smoothstep(.26,.69,a.b));
  vec3 blue=mix(vec3(.572,.776,.695),reef,smoothstep(-1.,12.,wash));
  blue=mix(blue,deep,smoothstep(8.,68.,wash));
  float crest=smoothstep(.67,.90,wave.g);
  blue*=.93+.106*a.b+wave.a*.061;
  blue+=.098*crest+.06*(wave.b-.5);
  blue=mix(blue,vec3(.94,.99,.98),.55*(.7+.3*wave.a)*(1.-smoothstep(-.75,2.8,depth-1.2*wave.a)));
  vec3 shine=mix(vec3(1.,.959,.799),vec3(1.,.564,.22),uGold);
  float sun=clamp(dot(dir*vec3(1.,-1.,1.),uSun),0.,1.);
  blue*=mix(vec3(1.),vec3(.86,.76,.72),uGold);
  blue+=shine*smoothstep(.9,1.,sun)*(.11+1.2*crest);
  float haze=max(.43*smoothstep(0.,7800.,dist),smoothstep(.53*uFar,uFar,dist));
  float hs=clamp(dot(dir,uSun),0.,1.);
  vec3 sky=mix(vec3(.798,.85,.861),vec3(1.,.934,.798),pow(hs,5.)*.85);
  sky=mix(sky,mix(vec3(.793,.71,.653),vec3(1.,.772,.511),pow(hs,3.5)),uGold);
  sky=mix(sky,mix(vec3(.355,.562,.721),vec3(.477,.52,.601),uGold),smoothstep(.25,1.,max(0.,dir.y))*.45);
  gl_FragColor=vec4(mix(blue,sky,haze)+(dith(gl_FragCoord.xy)-.5)/255.,1.);
}
`

const TILE = 128,
  SIZE = CELL * TILE
type Tile = {
  cx: number
  cz: number
  i: number
  j: number
  mesh: T.Mesh
  levels: T.BufferGeometry[]
  fine?: T.BufferGeometry
  hi?: boolean
  lod?: number
}
export class Terrain {
  tiles: Tile[] = []
  surface: T.Mesh
  material: T.ShaderMaterial
  low: T.ShaderMaterial
  water: T.ShaderMaterial
  lowWater: T.ShaderMaterial
  depth: T.DataTexture
  drawRadius = 14600
  private cache = new Set<Tile>()
  static async load() {
    const loader = new T.TextureLoader()
    const images = await Promise.all([loader.loadAsync(dayURL), loader.loadAsync(duskURL)])
    for (const map of images) {
      map.flipY = false
      map.wrapS = map.wrapT = T.RepeatWrapping
      map.anisotropy = 8
    }
    return images
  }
  constructor(
    public world: World,
    scene: T.Scene,
    readonly sky: Sky,
    readonly maps: T.Texture[],
    grounds: T.Texture,
  ) {
    const data = new Uint8Array(N * N)
    for (let i = 0; i < N * N; i++) data[i] = Math.round(255 * clamp((46 - world.heights[i]) / 220))
    this.depth = new T.DataTexture(data, N, N, T.RedFormat)
    this.depth.wrapS = this.depth.wrapT = T.RepeatWrapping
    this.depth.magFilter = T.LinearFilter
    this.depth.minFilter = T.LinearMipmapLinearFilter
    this.depth.generateMipmaps = true
    this.depth.needsUpdate = true
    const vert = `varying vec3 vPos,vNorm;
      void main(){
        vPos=(modelMatrix*vec4(position,1.)).xyz;
        vNorm=normal;
        gl_Position=projectionMatrix*viewMatrix*vec4(vPos,1.);
      }`
    const uniforms = { ...sky.uniforms, uRelief: { value: maps[0] }, uGrounds: { value: grounds } }
    this.material = new T.ShaderMaterial({
      uniforms,
      vertexShader: GROUND_VERTEX,
      fragmentShader: AIR + LAND,
    })
    this.low = new T.ShaderMaterial({
      uniforms,
      defines: { ECONOMY: 1 },
      vertexShader: GROUND_VERTEX,
      fragmentShader: AIR + LAND,
    })
    const peaks = new Uint8Array(256 * 256)
    for (let j = 0; j < 256; j++)
      for (let i = 0; i < 256; i++) {
        let summit = 0
        for (let u = 1; u < 8; u += 3)
          for (let v = 1; v < 8; v += 3)
            summit = Math.max(summit, world.heights[gridIndex(i * 8 + u, j * 8 + v)])
        peaks[i + j * 256] = Math.round(255 * clamp(summit / 2540))
      }
    const skyline = new T.DataTexture(peaks, 256, 256, T.RedFormat)
    skyline.wrapS = skyline.wrapT = T.RepeatWrapping
    skyline.minFilter = skyline.magFilter = T.LinearFilter
    skyline.needsUpdate = true
    this.water = new T.ShaderMaterial({
      uniforms: { ...sky.uniforms, uDepth: { value: this.depth }, uPeaks: { value: skyline } },
      vertexShader: vert,
      fragmentShader: AIR + SEA,
    })
    this.lowWater = new T.ShaderMaterial({
      uniforms: this.water.uniforms,
      vertexShader: vert,
      fragmentShader: LOW_SEA,
    })
    this.surface = new T.Mesh(new T.PlaneGeometry(48000, 48000, 4, 4).rotateX(-Math.PI / 2), this.water)
    this.surface.renderOrder = 5
    scene.add(this.surface)
    for (let j = 0; j < N; j += TILE)
      for (let i = 0; i < N; i += TILE) {
        const levels = [this.tile(i, j, 2)]
        if (!levels[0].getIndex()!.count) {
          levels[0].dispose()
          continue
        }
        levels.push(this.tile(i, j, 4), this.tile(i, j, 8), this.tile(i, j, 16))
        const mesh = new T.Mesh(levels[2], this.material)
        mesh.renderOrder = 4
        this.tiles.push({ i, j, cx: worldX(i) + SIZE / 2, cz: worldX(j) + SIZE / 2, mesh, levels })
        scene.add(mesh)
      }
  }
  private tile(i0: number, j0: number, step: number) {
    const h = this.world.heights
    const geo = new T.BufferGeometry(),
      indices: number[] = [],
      xyz: number[] = [],
      nrm: number[] = []
    const s = TILE / step + 1
    for (let j = 0; j <= TILE; j += step)
      for (let i = 0; i <= TILE; i += step) {
        const x = i + i0,
          z = j + j0,
          y = h[gridIndex(x, z)]
        xyz.push((i - TILE / 2) * CELL, y, (j - TILE / 2) * CELL)
        const nx = (h[gridIndex(x - 1, z)] - h[gridIndex(x + 1, z)]) / (CELL * 2)
        const nz = (h[gridIndex(x, z - 1)] - h[gridIndex(x, z + 1)]) / (CELL * 2)
        const inv = 1 / Math.sqrt(1 + nx * nx + nz * nz)
        nrm.push(nx * inv, inv, nz * inv)
      }
    for (let j = 0; j < s - 1; j++)
      for (let i = 0; i < s - 1; i++) {
        const k = j * s + i
        if (
          Math.max(xyz[3 * k + 1], xyz[3 * (k + 1) + 1], xyz[3 * (k + s) + 1], xyz[3 * (k + s + 1) + 1]) <
          -0.1
        )
          continue
        indices.push(k, k + s, k + 1, k + s, k + s + 1, k + 1)
      }
    // Vertical edge skirts hide the transitions to coarser meshes.
    if (indices.length)
      for (let i = 0; i < s - 1; i++) {
        for (const [a, b] of [
          [i + 1, i],
          [s * i, s * (i + 1)],
          [s * (s - 1) + i, s * (s - 1) + i + 1],
          [(i + 2) * s - 1, (i + 1) * s - 1],
        ]) {
          if (Math.max(xyz[3 * a + 1], xyz[3 * b + 1]) < -0.1) continue
          const p = xyz.length / 3
          for (const n of [a, b]) {
            xyz.push(xyz[3 * n], xyz[3 * n + 1] - 200, xyz[3 * n + 2])
            nrm.push(nrm[3 * n], nrm[3 * n + 1], nrm[3 * n + 2])
          }
          indices.push(a, b, p, b, p + 1, p, b, a, p, p + 1, b, p)
        }
      }
    geo.setAttribute('position', new T.Float32BufferAttribute(xyz, 3))
    geo.setAttribute('normal', new T.Float32BufferAttribute(nrm, 3))
    geo.setIndex(indices)
    geo.computeBoundingSphere()
    return geo
  }
  update(camera: T.Camera, detail: number) {
    const { x, y, z } = camera.position
    const close = y - Math.max(0, this.world.height(x, z)) < 143
    this.surface.position.set(x, 0, z)
    this.material.uniforms.uRelief.value = this.maps[this.sky.uniforms.uGold.value]
    this.surface.material = detail === 0 ? this.lowWater : this.water
    this.drawRadius = detail === 0 ? 9700 : detail === 1 ? 13500 : 16500
    let builtFine = false
    for (const t of this.tiles) {
      const dx = wrap(t.cx - x),
        dz = wrap(t.cz - z),
        r = Math.hypot(dx, dz)
      t.mesh.visible = r < this.drawRadius + 1460
      if (!t.mesh.visible) continue
      t.mesh.position.set(dx + x, 0, dz + z)
      t.mesh.material = detail === 0 ? this.low : this.material
      // Fine-geometry LOD with hysteresis and a one-per-frame build budget.
      const fineR = detail === 2 ? 1890 : close ? 1540 : detail === 1 ? 1050 : 0
      if (fineR > 0) {
        if (!t.hi && r < fineR - 250) t.hi = true
        else if (t.hi && r > fineR + 250) t.hi = false
      } else t.hi = false
      if (t.hi) {
        if (!t.fine && !builtFine) {
          t.fine = this.tile(t.i, t.j, 1)
          this.cache.add(t)
          builtFine = true
        }
        if (t.fine) {
          t.mesh.geometry = t.fine
          continue
        }
      }
      const th = detail === 0 ? [close ? 1910 : 1030, 2820, 5720] : [3970, 7710, 13400]
      let lod = t.lod ?? (r < th[0] ? 0 : r < th[1] ? 1 : r < th[2] ? 2 : 3)
      while (lod > 0 && r < th[lod - 1] - 300) lod--
      while (lod < 3 && r > th[lod] + 300) lod++
      t.lod = lod
      t.mesh.geometry = t.levels[lod]
    }
    if (this.cache.size > 20)
      for (const t of this.cache) {
        if (Math.hypot(wrap(t.cx - x), wrap(t.cz - z)) > 3400) {
          t.fine?.dispose()
          t.fine = undefined
          t.hi = false
          this.cache.delete(t)
        }
      }
  }
}
