import * as T from 'three'
import type { FlightImage } from '../sim/take'
import { hammerCenter } from '../sim/hammer'
import { smooth } from '../sim/math'
import type { Rig } from './atmosphere'
import type { Suit } from './suit'

const v = new T.Vector3(),
  axis = new T.Vector3(),
  side = new T.Vector3(),
  up = new T.Vector3()
const center = new T.Vector3(),
  start = new T.Vector3(),
  end = new T.Vector3(),
  point = new T.Vector3()
const view = new T.Vector3(),
  cross = new T.Vector3()

function strips(count: number, rows: number, cols: number) {
  const geo = new T.BufferGeometry()
  const pos = new T.BufferAttribute(new Float32Array(count * rows * cols * 3), 3)
  const uv = new T.BufferAttribute(new Float32Array(count * rows * cols * 2), 2)
  const indices: number[] = []
  for (let k = 0; k < count; k++)
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) {
        const a = (k * rows + i) * cols + j
        uv.setXY(a, j / (cols - 1), i / (rows - 1))
        if (j + 1 < cols && i + 1 < rows) indices.push(a, a + 1, a + cols, a + cols, a + 1, a + cols + 1)
      }
  geo.setIndex(indices)
  geo.setAttribute('position', pos.setUsage(T.DynamicDrawUsage))
  geo.setAttribute('uv', uv)
  return geo
}
const vs = `
  varying vec2 coord;
  varying vec3 wp;
  void main(){
    coord=uv;
    wp=position;
    gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);
  }
`
const additive = { transparent: true, depthWrite: false, blending: T.AdditiveBlending }
const ribbonFS = `
  uniform vec3 accent,sun;
  uniform float night;
  varying vec2 coord;
  varying vec3 wp;
  void main(){
    vec3 n=normalize(cross(dFdx(wp),dFdy(wp)));
    float rim=pow(1.-abs(dot(normalize(cameraPosition-wp),n)),2.);
    float light=.56+.48*abs(dot(sun,n))-.16*night;
    vec2 uv=coord;
    float edge=abs(uv.x-.5)*2.;
    float chevron=uv.y+.042*edge;
    if(chevron>1.) discard;
    float thread=1.-.075*sin(uv.x*154.);
    float band=max(step(.91,edge),step(.912,chevron)*(1.-step(.949,chevron)));
    vec3 dye=accent*(.92+.12*sin(uv.x*6.283));
    vec3 c=mix(dye,vec3(1.,.861,.55),band)*light*thread;
    if((edge>.75&&edge<.81)||(chevron>.876&&chevron<.894))c*=.49;
    gl_FragColor=vec4(c+.13*rim,1.);
  }`
const arcFS = `
  uniform vec3 energy;
  varying vec2 coord;
  void main(){
    float d=abs(coord.x*2.-1.);
    float fall=1.-smoothstep(.27,1.,coord.y);
    float beam=exp(-d*d*56.);
    vec3 c=energy*(beam*.84+.38*exp(-d*4.))+vec3(.77)*beam*beam;
    gl_FragColor=vec4(c*fall,1.);
  }`
const auraVS = `
  varying vec2 coord;
  void main(){
    coord=position.xy*2.;
    vec4 pos=modelViewMatrix*vec4(0.,0.,0.,1.);
    pos.xy+=position.xy;
    pos.z+=.16;
    gl_Position=projectionMatrix*pos;
  }`
const auraFS = `
  uniform vec3 energy;
  uniform float charge;
  varying vec2 coord;
  void main(){
    float r=length(coord);
    float core=exp(-r*5.)+.46*exp(-r*2.)*(1.-smoothstep(.36,.96,r));
    float sparkle=.33*exp(-abs(coord.y)*97.)*max(0.,1.-abs(coord.x));
    gl_FragColor=vec4(energy*(core+sparkle)*charge,1.);
  }`

const bolts = 6,
  steps = 22
function hash(seed: number) {
  const n = Math.sin(seed * 111.12) * 41754.32
  return n - Math.floor(n) - 0.5
}
function noise(seed: number, t: number) {
  const n = Math.floor(t)
  const value = hash(seed + n)
  return value + (hash(seed + n + 1) - value) * smooth(0, 1, t - n)
}

/** World-space fabric, a corona with a luminous core and six articulated
 * arcs. Only the chosen pilot's effects are submitted to the renderer. */
export class Storm {
  readonly root = new T.Group()
  private tails: T.Mesh<T.BufferGeometry, T.ShaderMaterial>
  private arc: T.Mesh<T.BufferGeometry, T.ShaderMaterial>
  private glow: T.Mesh<T.BufferGeometry, T.ShaderMaterial>
  private charge = { value: 0 }
  constructor(u: Rig, suit: Suit, rows: number) {
    const { accent, energy } = suit.uniforms
    this.tails = new T.Mesh(
      strips(2, rows, 4),
      new T.ShaderMaterial({
        uniforms: { accent, sun: u.sun, night: u.night },
        side: T.DoubleSide,
        vertexShader: vs,
        fragmentShader: ribbonFS,
      }),
    )
    this.arc = new T.Mesh(
      strips(bolts, steps, 2),
      new T.ShaderMaterial({
        ...additive,
        uniforms: { energy },
        side: T.DoubleSide,
        forceSinglePass: true,
        vertexShader: vs,
        fragmentShader: arcFS,
      }),
    )
    this.glow = new T.Mesh(
      new T.PlaneGeometry(1, 1),
      new T.ShaderMaterial({
        ...additive,
        uniforms: { energy, charge: this.charge },
        vertexShader: auraVS,
        fragmentShader: auraFS,
      }),
    )
    this.arc.frustumCulled = this.glow.frustumCulled = this.tails.frustumCulled = false
    this.arc.renderOrder = 11
    this.glow.renderOrder = 12
    this.root.add(this.tails, this.arc, this.glow)
  }
  update(f: FlightImage, cam: T.PerspectiveCamera, visible: boolean, reduced: boolean) {
    this.root.visible = f.dhor && visible
    if (!this.root.visible) return
    const pos = this.tails.geometry.attributes.position
    let id = 0
    for (const [k, tail] of f.sash.strands.entries()) {
      for (const [i, joint] of tail.entries()) {
        const t = i / (tail.length - 1)
        const width = (k === 0 ? 0.075 : 0.052) * (0.53 + smooth(0, 0.21, t) * 0.47) * (1 - t * t * 0.36)
        cross.crossVectors(joint.tangent, joint.across).normalize()
        for (let j = 0; j < 4; j++) {
          const d = (2 * j) / 3 - 1
          v.copy(joint.p).addScaledVector(joint.across, width * d)
          v.addScaledVector(cross, width * (0.16 * Math.sin(d * 4 + t * 7) + d * d * 0.12))
          pos.setXYZ(id++, v.x, v.y, v.z)
        }
      }
    }
    pos.needsUpdate = true
    this.glow.visible = f.phase !== 'off'
    this.arc.visible = (f.powered || f.charge > 0.52) && !reduced
    if (!this.glow.visible) return
    const hand = f.body.pose.handR
    center.copy(hammerCenter).applyQuaternion(hand.q).add(hand.p)
    this.glow.position.copy(center)
    this.charge.value = f.powered
      ? reduced
        ? 0.61
        : 0.94 +
          f.burn * 0.32 +
          0.4 * f.launch +
          0.55 * f.hammer.load -
          f.glide * 0.42 * (1 - f.hammer.tension)
      : 0.27 + 0.7 * f.charge
    if (!this.arc.visible) return
    const t = f.time * 8.1
    const weight = f.hammer.tension * (1 + 0.24 * f.hammer.load)
    const positions = this.arc.geometry.attributes.position
    side.set(1, 0, 0).applyQuaternion(hand.q)
    up.set(0, 1, 0).applyQuaternion(hand.q)
    axis.copy(f.v).normalize()
    id = 0
    for (let k = 0; k < bolts; k++) {
      const sign = k % 2 === 0 ? -1 : 1
      const along = k < 2
      const fraction = along ? 0.305 : k < 4 ? 0.26 : 0.155
      start
        .copy(center)
        .addScaledVector(side, sign * fraction)
        .addScaledVector(up, k < 4 ? -0.084 : 0.144)
      if (along) {
        end
          .copy(hand.p)
          .lerp(f.body.pose.foreR.p, 0.93 * f.hammer.load)
          .addScaledVector(side, 0.12 * sign)
          .addScaledVector(up, -0.15)
      } else {
        const l = (0.43 + weight * (1.21 + f.burn * 0.91)) * (0.72 + noise(k, t * 0.54) * 0.81)
        end.copy(start).addScaledVector(axis, -l)
        end.addScaledVector(side, sign * (0.17 + 0.2 * weight))
        end.addScaledVector(up, k < 4 ? -0.27 : 0.36)
      }
      v.subVectors(end, start).normalize()
      view.subVectors(cam.position, center)
      cross.crossVectors(v, view).normalize()
      const width = along ? 0.03 + 0.018 * f.hammer.load : 0.046 + 0.024 * f.burn
      for (let i = 0; i < steps; i++) {
        const a = i / (steps - 1),
          seed = k * 43 + i * 7
        const wave = Math.sin(a * Math.PI)
        point.lerpVectors(start, end, a)
        point.addScaledVector(side, wave * (noise(seed, t) * 0.153 + sign * 0.092))
        point.addScaledVector(up, wave * (noise(seed + 81, t) * 0.108 + 0.085 * Math.cos(t + k + a * 5)))
        const spread = width * (1 - a * 0.58)
        point.addScaledVector(cross, spread)
        positions.setXYZ(id++, point.x, point.y, point.z)
        point.addScaledVector(cross, -spread * 2)
        positions.setXYZ(id++, point.x, point.y, point.z)
      }
    }
    positions.needsUpdate = true
  }
}
