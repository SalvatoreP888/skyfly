import * as T from 'three'
import { low } from './low'
import { type City, type Box, HOME } from '../sim/city'
import { random } from '../sim/math'
import { common, type Rig } from './atmosphere'
import { windows, streets } from './textures'
import { Details } from './details'
import { Traffic } from './traffic'
import { skylineBounds } from './skyline'

const attrs = `
attribute vec3 center,extent;
attribute vec4 finish;
`
const vertex =
  attrs +
  `
varying vec3 wp,norm,local;
varying vec3 dimensions;
flat varying vec4 info;
varying vec2 tile;
void main(){
  local=position*extent;
  wp=local+center;
  norm=normal;
  dimensions=extent;
  info=finish;
  vec2 dim=vec2(abs(normal.z)*extent.x+abs(normal.x)*extent.z,extent.y);
  float story=finish.x>11.5?2.7:3.85;
  vec2 count=max(vec2(1.),floor(dim/vec2(3.28,story)+.5));
  float x=local.x*normal.z-local.z*normal.x;
  tile=(vec2(x,local.y)/max(vec2(.01),dim)+.5)*count/8.+floor(finish.z*vec2(5.,11.))*.125;
  gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}`
const fragment =
  common +
  `
uniform highp sampler2DArray walls;
uniform sampler2D streets;
varying vec2 tile;
varying vec3 wp,norm,local,dimensions;
flat varying vec4 info;
vec3 masonry(float f){
  if(f<.5)return vec3(.89,.79,.68);
  if(f<1.5)return vec3(.34,.48,.54);
  if(f<2.5)return vec3(.56,.68,.74);
  if(f<3.5)return vec3(.72,.45,.36);
  if(f<4.5)return vec3(.85,.84,.79);
  if(f<5.5)return vec3(.99,.91,.75);
  if(f<6.5)return vec3(.34,.39,.46);
  if(f<7.5)return vec3(.94,.81,.64);
  if(f<8.5)return vec3(.38,.54,.61);
  if(f<9.5)return vec3(.94,.95,.92);
  if(f<10.5)return vec3(.65,.47,.41);
  if(f<11.5)return vec3(.68,.62,.56);
  return vec3(.57,.56,.57);
}
vec3 glass(vec3 v,float height,float dist,float sunlit,float reflectivity){
  vec3 r=reflect(v,norm);
  vec3 world=dome(r);
  if(dist<2100.)world=cloudColor(world,texture2D(weather,panorama(r)).rgb,glow(r));
  float block=floor(atan(r.x,r.z)*22.+info.z*30.);
  float edge=hash(vec2(block,info.z))*.46-.34+(90.-height)*.001;
  float skyline=smoothstep(edge-.026,edge+.026,r.y);
  vec3 city=shade*(.24+.21*hash(vec2(block,10.)));
  world=mix(city,world,skyline);
  float incidence=pow(1.-abs(dot(v,norm)),3.);
  float sunImage=pow(max(0.,dot(r,sun)),300.);
  return world*(.54+.22*sunlit+.21*incidence)*reflectivity+sunlit*sunImage*disk*1.25;
}
vec3 roof(vec2 p,vec2 margin,float dist,float speck){
  vec3 col=vec3(.425,.427,.429)*info.y;
  float m=min(margin.x,margin.y);
  float panel=smoothstep(.011,.027,min(abs(fract(p.x/4.+.5)-.5),abs(fract(p.y/4.+.5)-.5)));
  float coat=1.-smoothstep(25.,330.,dist);
  float a=textureLod(grain,(floor(p/4.+.5)+.5)/256.,0.).r;
  float line=step(.1,m)*step(m,.43);
  col*=.82+a*.21+speck*.07-coat*(1.-panel)*.26;
  col=mix(col,vec3(.68,.67,.66),line*.8);
  if(info.w==2.){
    vec2 anchor=p-vec2(${HOME.x.toFixed(1)},${HOME.z.toFixed(1)});
    float radius=length(anchor);
    float stop=step(.51,m)*step(m,.74);
    float hazard=step(1.03,m)*step(m,1.27)*step(.42,fract((p.x+p.y)*1.56));
    float rings=step(4.78,radius)*step(radius,4.95)+step(5.12,radius)*step(radius,5.16);
    col*=.77;
    col=mix(col,vec3(.98,.46,.16),(stop+hazard)*(.69+.3*speck));
    col=mix(col,vec3(.84,.83,.77),rings*.76);
  }
  return col;
}
void main(){
  if(wp.y< -3.)discard;
  vec3 eye=wp-cameraPosition;
  float dist=length(eye);
  vec3 view=eye/dist;
  float daylight=lightAt(wp+norm*1.1);
  float lambert=max(0.,dot(norm,sun));
  float height=smoothstep(0.,165.,wp.y);
  float grainVal=noise2(wp.xz*16.+wp.y*5.);
  float ao=(.67+.33*height)*(.91+.09*norm.y);
  vec3 base=vec3(.4);
  vec3 add=vec3(0.);
  float f=info.x;
  vec3 ambient=shade*(.74+.17*norm.y-.08*norm.x);
  vec3 light=direct*daylight*(sqrt(lambert)*1.07+lambert*.18);
  vec3 refl=reflect(view,norm);
  float gloss=pow(max(0.,dot(refl,sun)),45.)*daylight;
  if(f<12.5){
    vec2 margin=dimensions.xz*.5-abs(local.xz);
    if(abs(norm.y)<.5){
      vec3 a=texture(walls,vec3(tile,f)).rgb;
      vec3 mat=masonry(f);
      base=mat*info.y*a.r;
      float w=a.g;
      float vertical=local.y+dimensions.y*.5;
      float boundary=min(vertical,dimensions.y-vertical);
      float edge=abs(norm.x)>.1?margin.y:margin.x;
      float trim=1.-smoothstep(.28,.52,min(boundary,edge));
      float cornice=(1.-step(1.48,boundary))*step(3.,dimensions.y);
      float lower=1.-smoothstep(.0,3.8,wp.y);
      base=mix(base,mat*.52,trim*.87+cornice*.19);
      base=mix(base,vec3(.068,.086,.098),lower*.5);
      w*=1.-trim;
      float canopy=step(2.87,wp.y)*step(wp.y,3.44);
      base+=canopy*mat*.38;
      ao*=.69+.31*smoothstep(.0,8.,vertical);
      float sunlit=daylight*smoothstep(0.,.17,lambert);
      add=glass(view,wp.y,dist,sunlit,1.)*w*(.51+.49*height);
      add+=vec3(1.,.77,.48)*a.b*(.067+night*1.42);
      add+=direct*gloss*.14;
      if(info.w==1.){
        float band=step(0.,local.y)*step(dimensions.y*.5-local.y,1.2);
        vec3 trim=f<7.?vec3(1.,.61,.28):vec3(.75,.86,1.);
        add+=band*trim*(.25+night);
        float column=step(.7,fract(tile.x*4.));
        base+=column*mat*.15;
        add+=trim*(.047+.1*night)*column;
      }else if(info.w==2.){
        float top=dimensions.y*.5-local.y;
        float stripe=step(top,2.15)+step(7.3,top)*step(top,8.7);
        base=mix(base,vec3(1.,.32,.09),stripe);
        add+=vec3(1.,.37,.11)*stripe*(.26+night*.8);
      }
    }else{
      base=roof(wp.xz,margin,dist,grainVal);
      add=direct*(gloss*.27);
    }
  } else if(f<13.5){
    base=texture2D(streets,wp.xz/vec2(156.,96.)+vec2(0.,.5)).rgb;
    if(norm.y<.9)base=vec3(.32);
    if(info.w>.5)base*=.74;
    base*=.8+.29*grainVal;
    ao=.78;
    add=direct*gloss*.33;
    vec2 g=abs(fract(wp.xz/vec2(156.,96.)+vec2(.5,0.))-.5)*vec2(156.,96.);
    add+=vec3(1.,.5,.15)*night*.24*exp(-.12*min(g.x,g.y));
  } else if(f<14.5){
    vec2 mark=local.xz;
    float path=step(abs(mark.x+mark.y*.46),2.25)+step(abs(mark.x-mark.y*.79),1.7);
    base=mix(vec3(.21,.36,.195),vec3(.59,.53,.45),min(1.,path));
    base*=.66+grainVal*.26+.34*noise2(wp.xz*.32);
  } else if(f<15.5){
    base=vec3(.39,.39,.41);
    if(norm.y>.5){
      float a=abs(local.z);
      base+=vec3(.34)*step(.92,fract(a*.22))*step(.6,fract(local.x*.091));
      base+=step(a,.2)*vec3(.55,.32,.11);
    }
  } else {
    base=info.yzw;
    if(f>16.5)add=base*(1.2+night);
    if(f==16.)add=direct*gloss*.16;
  }
  vec3 col=base*(ambient*ao+light)+add;
  if(dist<80.){
    vec3 delta=wp-jet.xyz;
    float energy=jet.w/(1.+dot(delta,delta)*1.64);
    vec3 center=wp-pilot;
    float spot=exp(-dot(center.xz,center.xz)*2.7-max(0.,-center.y-1.)*1.4);
    col=col*(1.-spot*.77)+vec3(.19,.82,1.)*energy;
    float radius=distance(wp.xz,dust.xz);
    col+=vec3(.85,.71,.5)*dust.w*exp(-abs(dust.y-radius)*2.2);
    col+=.038*(grainVal-.5);
  }
  col=aerial(max(vec3(.015),col*1.105-.041),view,dist,wp.y);
  gl_FragColor=vec4(col,1.);
}`

export class Batch {
  centers: number[] = []
  extents: number[] = []
  params: number[] = []
  add(b: Box, f: number, a = 0, b1 = 0, c = 0) {
    this.centers.push(b.x, (b.top + b.bottom) / 2, b.z)
    this.extents.push(b.w, b.top - b.bottom, b.d)
    this.params.push(f, a, b1, c)
  }
  plain(x: number, y: number, z: number, w: number, h: number, d: number, color: number, bright = false) {
    const t = new T.Color(color).convertLinearToSRGB()
    this.add({ x, z, w, d, bottom: y - h / 2, top: y + h / 2 }, bright ? 17 : 16, t.r, t.g, t.b)
  }
  geometry() {
    const box = new T.BoxGeometry(1, 1, 1)
    const geo = new T.InstancedBufferGeometry()
    geo.index = box.index
    geo.attributes = box.attributes
    geo.setAttribute('center', new T.InstancedBufferAttribute(new Float32Array(this.centers), 3))
    geo.setAttribute('extent', new T.InstancedBufferAttribute(new Float32Array(this.extents), 3))
    geo.setAttribute('finish', new T.InstancedBufferAttribute(new Float32Array(this.params), 4))
    geo.instanceCount = this.centers.length / 3
    return geo
  }
}
export class Metropolis {
  readonly root = new T.Group()
  private streets: Details
  private traffic: Traffic
  private depthScene = new T.Scene()
  private shadow?: T.WebGLRenderTarget
  private solid: T.ShaderMaterial
  private low: T.ShaderMaterial
  private lowCity: T.ShaderMaterial
  private source: T.InstancedBufferGeometry
  private view: T.Mesh<T.InstancedBufferGeometry, T.ShaderMaterial>
  private frustum = new T.Frustum()
  private matrix = new T.Matrix4()
  private bounds: T.Sphere[]
  private readonly buckets = new Int32Array(144)
  private readonly next: Int32Array
  private details = new Map<string, { center: T.Vector3; mesh: T.Mesh }>()
  constructor(
    public u: Rig,
    city: City,
  ) {
    this.streets = new Details(this.root, u, city)
    this.traffic = new Traffic(this.root, u, city)
    this.solid = new T.ShaderMaterial({
      uniforms: { ...u, walls: { value: windows() }, streets: { value: streets() } },
      vertexShader: vertex,
      fragmentShader: fragment,
    })
    this.low = new T.ShaderMaterial({
      uniforms: this.solid.uniforms,
      vertexShader: vertex,
      fragmentShader: low,
    })
    this.lowCity = new T.ShaderMaterial({
      uniforms: this.solid.uniforms,
      vertexShader: vertex,
      fragmentShader: low,
      defines: { LOCAL_CITY: 1 },
    })
    const main = new Batch()
    const groups = new Map<string, Batch>()
    const r = random(525)
    for (const t of city.towers) {
      main.add(t, t.facade, t.tint, r(), t.kind === 'crown' ? 1 : t.kind === 'home' ? 2 : 0)
      if (t.kind === 'home' || t.kind === 'base' || t.kind === 'needle') continue
      const id = Math.floor(t.x / 430) + ':' + Math.floor(t.z / 430)
      if (!groups.has(id)) groups.set(id, new Batch())
      const chunk = groups.get(id)!
      const gray = t.tint > 0.9 ? 0xb5b6b5 : 0x686e78
      const y = t.top
      if (t.kind === 'plant') {
        const count = Math.min(4, Math.floor(t.w / 4))
        for (let j = 0; j < count; j++) {
          const x = t.x + (j - 0.5 * (count - 1)) * 3.6
          chunk.plain(x, y + 0.48, t.z, 3, 0.94, 2.8, gray)
          chunk.plain(x, y + 0.98, t.z, 2.2, 0.08, 2.2, 0x383d43)
        }
      } else if (t.w > 12 && t.d > 15) {
        const k = r() < 0.42 ? 2 : 1
        for (let j = 0; j < k; j++) {
          const x = t.x + (r() - 0.5) * t.w * 0.67,
            z = t.z + (r() - 0.5) * t.d * 0.64
          chunk.plain(x, y + 0.45, z, 4.6, 0.89, 3.4, gray)
          chunk.plain(x + 0.44, y + 0.93, z, 2.64, 0.12, 2.2, 0x42454b)
        }
        if (t.top > 115) {
          for (const s of [-1, 1]) {
            chunk.plain(t.x + s * (t.w * 0.5 - 0.15), y + 0.27, t.z, 0.32, 0.58, t.d, gray)
            chunk.plain(t.x, y + 0.27, t.z + s * (t.d * 0.5 - 0.15), t.w, 0.58, 0.32, gray)
          }
        }
      }
    }
    for (const l of city.land) main.add(l, 13, 0, 0, l.w === 1870 ? 1 : 0)
    for (const l of city.lots)
      if (l.green) main.add({ x: l.x, z: l.z, w: 134, d: 82, bottom: 0, top: 0.075 }, 14)
    for (const b of city.bridge) main.add(b, 15)
    for (const t of city.spires) main.plain(t.x, t.top + 0.52, t.z, 1.08, 1.06, 1.08, 0xff3411, true)
    for (const x of [-14, -75])
      for (const z of [925, 995]) {
        main.plain(x, 246.22, z, 0.36, 0.44, 0.36, 0x34363e)
        main.plain(x, 246.52, z, 0.31, 0.19, 0.31, 0xff4626, true)
      }
    const geom = main.geometry()
    this.source = geom
    this.next = new Int32Array(geom.instanceCount)
    const streaming = main.geometry()
    const { center, extent } = geom.attributes
    this.bounds = skylineBounds(city.towers)
    for (let i = this.bounds.length; i < geom.instanceCount; i++) {
      this.bounds.push(
        new T.Sphere(
          new T.Vector3().fromBufferAttribute(center, i),
          Math.hypot(extent.getX(i), extent.getY(i), extent.getZ(i)) / 2,
        ),
      )
    }
    for (const key of ['center', 'extent', 'finish'])
      (streaming.getAttribute(key) as T.InstancedBufferAttribute).setUsage(T.DynamicDrawUsage)
    const buildings = (this.view = new T.Mesh(streaming, this.solid))
    buildings.frustumCulled = false
    this.root.add(buildings)
    for (const [id, batch] of groups) {
      const [x, z] = id.split(':').map(Number)
      const m = new T.Mesh(batch.geometry(), this.solid)
      const center = new T.Vector3((x + 0.5) * 430, 135, (z + 0.5) * 430)
      m.geometry.boundingSphere = new T.Sphere(center, 500)
      this.root.add(m)
      this.details.set(id, { center, mesh: m })
    }
    const shadowMesh = new T.Mesh(
      geom,
      new T.ShaderMaterial({
        vertexShader:
          attrs + `void main(){gl_Position=projectionMatrix*viewMatrix*vec4(position*extent+center,1.);}`,
        fragmentShader: `void main(){gl_FragColor=vec4(1.);}`,
        side: T.BackSide,
        colorWrite: false,
      }),
    )
    shadowMesh.frustumCulled = false
    this.depthScene.add(shadowMesh)
  }
  // Old GL handles are invalid after a loss. Drop the depth target without
  // attempting to delete those handles from the replacement context.
  forgetShadow() {
    this.shadow = undefined
    this.u.shadowTex.value = null
  }
  // The city doesn't move. Re-render this depth map only on a sun preset or context change.
  bake(renderer: T.WebGLRenderer, size: number) {
    this.shadow?.dispose()
    const rt = new T.WebGLRenderTarget(size, size / 2, {
      depthTexture: new T.DepthTexture(size, size / 2, T.UnsignedIntType),
    })
    this.shadow = rt
    const cam = new T.OrthographicCamera(-2550, 2550, 1275, -1275, 1, 12500)
    cam.position.copy(this.u.sun.value).multiplyScalar(6200)
    cam.position.y += 140
    cam.lookAt(0, 140, 0)
    cam.updateMatrixWorld()
    this.u.shadowMatrix.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    this.u.shadowTex.value = rt.depthTexture
    this.u.lightStep.value = 1 / size
    renderer.setRenderTarget(rt)
    renderer.render(this.depthScene, cam)
    renderer.setRenderTarget(null)
  }
  update(p: T.Vector3, cam?: T.PerspectiveCamera) {
    this.root.visible = p.y < 9700
    if (!this.root.visible) return
    const light = this.u.quality.value < 0.45
    this.view.material = light ? (p.y < 1800 ? this.lowCity : this.low) : this.solid
    if (cam) {
      this.frustum.setFromProjectionMatrix(
        this.matrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
      )
      this.streets.update(p, this.frustum, light)
      this.traffic.update(p, this.frustum, light)
      const geo = this.view.geometry,
        fixed = this.source.attributes
      const a = geo.attributes
      let count = 0
      const reach = Math.max(light ? 2100 : 5800, p.y + 3700 * (light ? 0.6 : 1))
      // Traverse in roughly front-to-back order, so the GPU can reject
      // hidden windows before running the facade shader. Reuse the lists.
      const { buckets, next } = this
      buckets.fill(-1)
      for (let i = 0; i < this.bounds.length; i++) {
        const s = this.bounds[i]
        if (!this.frustum.intersectsSphere(s)) continue
        const d = s.center.distanceToSquared(p)
        if (d > (reach + s.radius) ** 2) continue
        if (s.radius < 12 && d > (light ? 480 : 1430) ** 2) continue
        const bin = Math.min(buckets.length - 1, Math.floor(Math.sqrt(d) / 84))
        next[i] = buckets[bin]
        buckets[bin] = i
      }
      for (const first of buckets)
        for (let i = first; i >= 0; i = next[i]) {
          a.center.setXYZ(count, fixed.center.getX(i), fixed.center.getY(i), fixed.center.getZ(i))
          a.extent.setXYZ(count, fixed.extent.getX(i), fixed.extent.getY(i), fixed.extent.getZ(i))
          a.finish.setXYZW(
            count,
            fixed.finish.getX(i),
            fixed.finish.getY(i),
            fixed.finish.getZ(i),
            fixed.finish.getW(i),
          )
          count++
        }
      geo.instanceCount = count
      for (const key of ['center', 'extent', 'finish']) {
        const attr = geo.getAttribute(key) as T.InstancedBufferAttribute
        attr.clearUpdateRanges()
        attr.addUpdateRange(0, count * attr.itemSize)
        attr.needsUpdate = true
      }
    }
    const radius = this.u.quality.value > 0.7 ? 1090 : 630
    for (const c of this.details.values()) {
      c.mesh.visible = !light && p.distanceToSquared(c.center) < radius * radius
    }
  }
}
