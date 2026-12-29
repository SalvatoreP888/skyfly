import * as T from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import shellUrl from '../assets/shell.glb?url'
import dhorUrl from '../assets/dhor.glb?url'
import { bones, poseMap, type Joint } from '../sim/pose'
import type { FlightImage } from '../sim/take'
import { common, type Rig } from './atmosphere'

export const finishes = [
  { name: 'Atlas', shell: 0xe5e1d6, accent: 0xf03910, core: 0x4de5ff },
  { name: 'Carbon', shell: 0x353e47, accent: 0xde7834, core: 0xff983e },
  { name: 'Cobalt', shell: 0x214787, accent: 0xb9cdda, core: 0x7caaff },
  { name: 'Inferno', shell: 0xd2291c, accent: 0x3d3034, core: 0xffcf7f },
]
export const stormFinishes = [
  { name: 'Tempest', shell: 0x244363, accent: 0xe9a147, core: 0x31ffe8 },
  { name: 'Ember', shell: 0x2b212f, accent: 0xd86a2f, core: 0xff9738 },
  { name: 'Glacier', shell: 0xc9dedd, accent: 0x3675a7, core: 0x7ebaff },
  { name: 'Jade', shell: 0x0b5a52, accent: 0xbccc8c, core: 0xd3ff57 },
]
const vertex = `
varying vec3 n,p,v;
varying vec2 spec;
void main(){
  n=normalize(mat3(modelMatrix)*normal);
  p=position;
  v=(modelMatrix*vec4(position,1.)).xyz-cameraPosition;
  spec=uv;
  gl_Position=projectionMatrix*viewMatrix*modelMatrix*vec4(position,1.);
}
`
const fragment =
  common +
  `
varying vec3 n,p,v;
varying vec2 spec;
uniform vec3 paint,accent,energy;
uniform float charge,fade;
void main(){
  if(fade<.999&&hash(floor(gl_FragCoord.xy))>fade) discard;
  vec3 eye=normalize(-v);
  vec3 normal=normalize(n);
  vec3 r=reflect(-eye,normal);
  vec3 pt=cameraPosition+v;
  float m=floor(spec.x*16.+.5);
  float ao=spec.y;
  float incidence=max(.0,dot(eye,normal));
  float edge=pow(1.-incidence,3.2);
  float micro=noise2((p.xy+p.yz*.7)*vec2(1423.,1304.));
  float dirlight=lightAt(pt+sun*1.);
  float scratch=noise2((p.xy+p.zy*1.31)*vec2(116.,2133.));
  float gloss=.67;
  vec3 albedo=vec3(.068,.079,.094);
  if(m==0.){gloss=.12;albedo=vec3(.038,.049,.067)+.017*sin(p.y*890.);}
  if(m==1.){gloss=.43;albedo=vec3(.102,.119,.153);}
  if(m==2.){gloss=.77;albedo=vec3(.28,.301,.31);}
  if(m==3.){gloss=.47;albedo=paint;}
  if(m==4.){gloss=.62;albedo=accent;}
  if(m==5.)albedo=vec3(.95,.58,.016);
  if(m==7.){albedo=vec3(.013,.026,.043);gloss=.99;}
  if(m==8.){albedo=vec3(.022,.026,.032);gloss=.24;}
  if(m==9.)albedo=vec3(.7);
  if(m==11.){albedo=vec3(.72,.42,.17);gloss=.71;}
  if(m==12.){albedo=vec3(.205,.102,.067);gloss=.16;}
  if(m==13.){albedo=energy*(.14+.4*charge);gloss=.76;}
  if(m==14.){albedo=vec3(.105,.139,.174);gloss=.51;}
  if(m==15.){albedo=accent*.84;gloss=.13;}
  if(m==6.||m==10.){
    vec3 led=m==6.?energy:accent;
    gl_FragColor=vec4(mix(vec3(.072,.106,.12),led*1.4+.32,charge),1.);
    return;
  }
  vec3 key=normalize(vec3(-.51,.68,.38));
  float nl=max(0.,dot(normal,sun));
  vec3 top=mix(vec3(.37,.44,.53),vec3(.97,1.02,1.09),normal.y*.5+.5);
  vec3 ambient=top*(.82-.32*night)+vec3(.19)*max(0.,dot(normal,key));
  vec3 light=ambient+direct*dirlight*sqrt(nl)*.74;
  float clear=pow(max(0.,dot(sun,r)),8.+gloss*80.);
  float hot=pow(max(0.,dot(sun,r)),200.);
  vec3 env=dome(r);
  if(r.y>.0)env=cloudColor(env,texture2D(weather,panorama(r)).rgb,glow(r));
  float tower=hash(vec2(floor(atan(r.x,r.z)*23.),1.3));
  float height=tower*.19-.11;
  float b=smoothstep(height-.12,height+.08,r.y);
  vec3 bottom=vec3(.059,.072,.09)+shade*.17*tower;
  env=mix(bottom,env,b);
  vec3 color=albedo*light*(.95+.093*micro)*ao;
  vec3 mirror=env*(gloss*gloss+.075);
  if(m==2.||m==7.) color=mix(color,mirror,.65);
  else color+=mirror*(.38-.23*albedo.r);
  color+=vec3(.59,.74,1.)*pow(max(0.,dot(r,key)),23.)*gloss*.73;
  color+=disk*dirlight*(clear*.86+hot)*gloss;
  float rim=smoothstep(.33,1.,dot(normal,normalize(sun-eye*.53)));
  color+=disk*dirlight*(rim*.33+edge*.91*sqrt(nl));
  color+=edge*(mix(shade,skyTint,.4)*(.37+gloss*.49));
  color*=.49+.51*ao;
  color+=.044*(scratch-.5)+.025*(micro-.5);
  color+=energy*charge*.034*pow(1.-ao,2.);
  color+=disk*(.09*pow(max(0.,dot(normalize(v),sun)),67.));
  color=mix(color,1.04-.23*exp(-(color-.81)*4.2),step(vec3(.81),color));
  gl_FragColor=vec4(color,1.);
}
`

export class Suit {
  readonly root = new T.Group()
  readonly uniforms = {
    paint: { value: new T.Color() },
    accent: { value: new T.Color() },
    energy: { value: new T.Color() },
    charge: { value: 1 },
    fade: { value: 1 },
  }
  readonly meshes: Record<Joint, T.Mesh>
  private panels: {
    parent: T.Mesh
    mesh: T.Mesh
    shadow: T.Mesh
    key: 'backL' | 'backR' | 'legL' | 'legR'
    sign: number
  }[] = []
  private shadow = new T.Group()
  private project = new T.Matrix4()
  private constructor(
    private u: Rig,
    object: T.Group,
    private dhor: boolean,
  ) {
    const material = new T.ShaderMaterial({
      uniforms: { ...u, ...this.uniforms },
      vertexShader: vertex,
      fragmentShader: fragment,
    })
    const shade = new T.MeshBasicMaterial({
      color: 0x070d18,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      side: T.DoubleSide,
      stencilWrite: true,
      stencilFunc: T.EqualStencilFunc,
      stencilRef: 0,
      stencilZPass: T.IncrementStencilOp,
    })
    shade.forceSinglePass = true
    this.meshes = poseMap((name) => {
      const m = object.getObjectByName(name) as T.Mesh
      m.material = material
      m.renderOrder = -5
      this.root.add(m)
      const s = new T.Mesh(m.geometry, shade)
      s.frustumCulled = false
      s.matrixAutoUpdate = false
      s.renderOrder = -4
      this.shadow.add(s)
      return m
    })
    if (!dhor)
      for (const key of ['backL', 'backR', 'legL', 'legR'] as const) {
        const mesh = object.getObjectByName('brake' + key[0].toUpperCase() + key.slice(1)) as T.Mesh
        const parent = this.meshes[mesh.userData.hinge as Joint]
        // Both mesh positions are still in the bind pose here.
        mesh.position.sub(parent.position)
        mesh.material = material
        mesh.renderOrder = -5
        parent.add(mesh)
        const shadow = new T.Mesh(mesh.geometry, shade)
        shadow.frustumCulled = false
        shadow.matrixAutoUpdate = false
        shadow.renderOrder = -4
        this.shadow.add(shadow)
        this.panels.push({ parent, mesh, shadow, key, sign: key.endsWith('R') ? 1 : -1 })
      }
    this.root.add(this.shadow)
    this.paint(0)
  }
  static async load(u: Rig, dhor = false) {
    const data = await new GLTFLoader().loadAsync(dhor ? dhorUrl : shellUrl)
    return new Suit(u, data.scene, dhor)
  }
  paint(index: number) {
    const palette = this.dhor ? stormFinishes : finishes
    const paint = palette[index] ?? palette[0]
    this.uniforms.paint.value.setHex(paint.shell).convertLinearToSRGB()
    this.uniforms.accent.value.setHex(paint.accent).convertLinearToSRGB()
    this.uniforms.energy.value.setHex(paint.core).convertLinearToSRGB()
  }
  update(f: FlightImage, visibility: number) {
    const visible = visibility > 0.02
    this.uniforms.charge.value = f.phase === 'off' ? 0 : 1
    this.uniforms.fade.value = visibility
    this.shadow.visible = f.height < 10 && !f.overWater
    this.u.pilot.value.copy(f.p)
    this.u.jet.value.set(f.p.x, f.p.y - 0.64, f.p.z, f.dhor ? 0 : f.thrust)
    if (this.shadow.visible) {
      const s = this.u.sun.value,
        k = 1 / Math.max(0.4, s.y)
      const h = f.ground + 0.024
      this.project.set(1, -s.x * k, 0, h * s.x * k, 0, 0, 0, h, 0, -s.z * k, 1, h * s.z * k, 0, 0, 0, 1)
      const shade = (this.shadow.children[0] as T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>).material
      shade.opacity = (1 - f.height * 0.1) * (0.49 - 0.31 * this.u.night.value)
    }
    for (let i = 0; i < bones.length; i++) {
      const b = bones[i],
        mesh = this.meshes[b],
        bone = f.body.pose[b]
      mesh.visible = visible
      mesh.position.copy(bone.p)
      mesh.quaternion.copy(bone.q)
      mesh.updateMatrix()
      if (this.shadow.visible) {
        const sh = this.shadow.children[i]
        sh.matrix.multiplyMatrices(this.project, mesh.matrix)
        sh.matrixWorldNeedsUpdate = true
      }
    }
    for (const { parent, mesh, shadow, key, sign } of this.panels) {
      const opening = f.body.brakes[key]
      mesh.rotation.set(-1.21 * opening, sign * 0.86 * opening, sign * 0.16 * opening, 'YXZ')
      if (this.shadow.visible) {
        mesh.updateMatrix()
        shadow.matrix.multiplyMatrices(this.project, parent.matrix).multiply(mesh.matrix)
        shadow.matrixWorldNeedsUpdate = true
      }
    }
  }
}
