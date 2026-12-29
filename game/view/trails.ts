import * as T from 'three'
import type { FlightImage } from '../sim/take'
import { SEA } from '../sim/city'
import { hammerCenter } from '../sim/hammer'
import { clamp, smooth } from '../sim/math'
import type { Rig } from './atmosphere'

const capacity = 80
const normal = new T.Vector3()
const center = new T.Vector3()
const air = new T.Vector3()

/** Sample on the physics clock, then draw a pair of strips in one pass.
 * Old water samples spread out from their original path after a turn. */
export class Trails {
  private samples = Array.from({ length: capacity }, () => ({
    time: -1e5,
    left: new T.Vector3(),
    right: new T.Vector3(),
    out: new T.Vector3(),
    weight: 0,
    spread: 0,
  }))
  private last = 0
  readonly mesh: T.Mesh<T.BufferGeometry, T.ShaderMaterial>
  private readonly life: number
  private readonly water: boolean
  private readonly hammer: boolean
  constructor(
    u: Pick<Rig, 'grain' | 'night' | 'clock'>,
    type: 'water' | 'vapor' | 'hammer',
    energy?: T.IUniform<T.Color>,
  ) {
    const water = type === 'water'
    this.water = water
    this.hammer = type === 'hammer'
    this.life = water ? 1.92 : this.hammer ? 0.145 : 0.187
    const geometry = new T.BufferGeometry()
    geometry.setAttribute(
      'position',
      new T.BufferAttribute(new Float32Array(12 * capacity), 3).setUsage(T.DynamicDrawUsage),
    )
    geometry.setAttribute(
      'ribbon',
      new T.BufferAttribute(new Float32Array(12 * capacity), 3).setUsage(T.DynamicDrawUsage),
    )
    const index = []
    for (let i = 0; i < capacity - 1; i++) {
      for (const k of [i * 4, i * 4 + 2]) index.push(k, k + 1, k + 4, k + 1, k + 5, k + 4)
    }
    geometry.setIndex(index)
    const material = new T.ShaderMaterial({
      uniforms: {
        grain: u.grain,
        night: u.night,
        clock: u.clock,
        energy: energy ?? { value: new T.Color() },
      },
      vertexShader: `
        attribute vec3 ribbon;
        varying vec3 trail;
        varying vec3 point;
        void main(){
          trail=ribbon;
          point=position;
          gl_Position=projectionMatrix*viewMatrix*vec4(position,1.);
        }`,
      defines: water ? { SPRAY: 1 } : this.hammer ? { SWING: 1 } : {},
      fragmentShader: `
        uniform float night,clock;
        uniform vec3 energy;
        uniform sampler2D grain;
        varying vec3 trail;
        varying vec3 point;
        void main(){
          float roll=1.-abs(trail.x);
          float opacity=roll*trail.z;
          #ifdef SPRAY
          vec2 uv=point.xz*.005;
          float noise=.55*texture2D(grain,uv+clock*.003).r+.45*texture2D(grain,uv*5.).g;
          opacity*=smoothstep(.08,.74,noise)*(.77+.26*sin(noise*9.+roll*7.));
          vec3 tint=mix(vec3(.43,.74,.81),vec3(.92,1.,1.),noise)*(.99-.44*night);
          #elif defined(SWING)
          opacity*=.24+.64*pow(roll,4.);
          vec3 tint=energy+vec3(.22)*pow(roll,7.);
          #else
          opacity*=.67*smoothstep(.5,1.7,length(cameraPosition-point));
          vec3 tint=vec3(.74,.91,1.);
          #endif
          gl_FragColor=vec4(tint,opacity);
        }`,
      side: T.DoubleSide,
      depthWrite: false,
      transparent: true,
      forceSinglePass: true,
      blending: water ? T.NormalBlending : T.AdditiveBlending,
    })
    this.mesh = new T.Mesh(geometry, material)
    this.mesh.renderOrder = 3
    this.mesh.frustumCulled = false
    this.mesh.visible = false
  }
  clear() {
    this.mesh.visible = false
    this.last = 0
    for (const slot of this.samples) {
      slot.time = -1e5
      slot.weight = 0
    }
  }
  sample(f: FlightImage) {
    const last = this.samples[this.last]
    if (this.water && f.time - last.time < 0.024) return
    let weight = 0
    if (this.water) {
      if (f.powered && f.overWater) weight = smooth(8, 32, f.horizontal) * (1 - smooth(1.8, 6, f.height))
    } else if (this.hammer) {
      if (f.powered) weight = smooth(0.31, 0.89, Math.max(f.hammer.draw, f.hammer.load)) * f.hammer.tension
    } else if (f.powered && f.speed > 19) {
      const lateral = air.copy(f.accel).cross(f.v).length() / f.speed
      weight = clamp(smooth(15, 99, lateral) * 0.96 + Math.abs(Math.sin(f.roll * 0.5)) * 0.76)
      weight *= smooth(18, 46, f.speed) * clamp(Math.sqrt(f.density) * 1.8)
    }
    if (weight < 0.001 && last.weight < 0.001) return
    // Preserve the zero-opacity end cap of a previous run. A new cap at
    // the start of this run prevents interpolation across the empty gap.
    const gap = f.time - last.time > (this.water ? 0.042 : 0.013)
    this.last = (this.last + (gap ? 2 : 1)) % capacity
    const slot = this.samples[this.last]
    slot.time = f.time
    slot.weight = weight
    if (this.water) {
      slot.out.set(-f.v.z, 0, f.v.x).normalize()
      slot.left
        .copy(f.p)
        .addScaledVector(f.v, 1.56 / Math.max(1, f.horizontal))
        .setY(SEA + 0.055)
      slot.right.copy(slot.left)
      slot.spread = clamp(f.horizontal * 0.17, 3.5, 14)
    } else if (this.hammer) {
      // Keep both ends of the sweep relative to the flying pilot. A
      // world-space trail at speed would draw a line over the whole suit.
      const hand = f.body.pose.handR
      center.copy(hammerCenter).applyQuaternion(hand.q).add(hand.p).sub(f.p)
      slot.out.set(1, 0, 0).applyQuaternion(hand.q)
      slot.left.copy(center).addScaledVector(slot.out, -0.3)
      slot.right.copy(center).addScaledVector(slot.out, 0.3)
    } else {
      const pose = f.body.pose
      slot.out.set(1, 0, 0).applyQuaternion(pose.chest.q)
      slot.left.copy(pose.armL.p).addScaledVector(slot.out, -0.098)
      slot.right.copy(pose.armR.p).addScaledVector(slot.out, 0.098)
    }
    if (gap) {
      const cap = this.samples[(this.last + capacity - 1) % capacity]
      cap.time = slot.time
      cap.left.copy(slot.left)
      cap.right.copy(slot.right)
      cap.out.copy(slot.out)
      cap.spread = slot.spread
      cap.weight = 0
    }
  }
  update(f: FlightImage, visible: boolean) {
    this.mesh.visible = false
    if (!visible || f.time - this.samples[this.last].time > this.life) return
    const geo = this.mesh.geometry,
      { position, ribbon } = geo.attributes
    if (this.hammer) air.copy(f.v).clampLength(0, 5)
    let count = 0
    for (let i = 0; i < capacity; i++) {
      const slot = this.samples[(this.last + capacity - i) % capacity]
      const age = f.time - slot.time
      if (age > this.life) break
      const fade = age / this.life
      let a = slot.weight * (1 - fade) ** 1.45
      if (this.water) a *= smooth(0, 0.026, age)
      if (!this.water && !this.hammer) a *= 1 - smooth(3, 14, slot.left.distanceTo(f.p))
      for (const sign of [-1, 1]) {
        center.copy(sign < 0 ? slot.left : slot.right)
        if (this.water) center.addScaledVector(slot.out, sign * (0.39 + slot.spread * age))
        if (this.hammer) center.add(f.p).addScaledVector(air, -age)
        const width = this.water ? 0.82 + age * 1.83 : this.hammer ? 0.083 - 0.052 * fade : 0.065 + age * 0.8
        normal.copy(slot.out).multiplyScalar(width)
        for (const k of [-1, 1]) {
          position.setXYZ(count, center.x + normal.x * k, center.y + normal.y * k, center.z + normal.z * k)
          ribbon.setXYZ(count, k, fade, a)
          count++
        }
      }
    }
    if (count < 8) return
    this.mesh.visible = true
    geo.setDrawRange(0, (count / 4 - 1) * 12)
    position.needsUpdate = ribbon.needsUpdate = true
  }
}
