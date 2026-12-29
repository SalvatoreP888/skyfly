import * as T from 'three'
import { clamp, mix, random, smooth, TAU } from '../sim/math'
import type { FlightImage } from '../sim/take'
import type { Cue } from '../sim/flight'
import type { Joint } from '../sim/pose'
import type { Rig } from './atmosphere'
import type { Suit } from './suit'
import { Trails } from './trails'

const emitters: [Joint, number, number, number, number][] = [
  ['bootL', 0, -0.128, 0.003, 0.063],
  ['bootR', 0, -0.128, 0.003, 0.063],
  ['handL', 0.065, -0.059, 0, 0.038],
  ['handR', -0.065, -0.059, 0, 0.038],
  ['chest', -0.112, 0.105, 0.177, 0.051],
  ['chest', 0.112, 0.105, 0.177, 0.051],
]
const transparent = { transparent: true, depthWrite: false, blending: T.AdditiveBlending }
const source = new T.Vector3(),
  dir = new T.Vector3(),
  tmp = new T.Vector3(),
  vel = new T.Vector3(),
  side = new T.Vector3()
function jets(u: Rig, suit: Suit) {
  const geo = new T.InstancedBufferGeometry()
  const plane = new T.PlaneGeometry(2, 1, 1, 8)
  geo.index = plane.index
  geo.attributes = plane.attributes
  for (const att of ['origin', 'axis', 'power']) {
    geo.setAttribute(
      att,
      new T.InstancedBufferAttribute(new Float32Array(emitters.length * 3), 3).setUsage(T.DynamicDrawUsage),
    )
  }
  geo.instanceCount = emitters.length
  const uniforms = { t: u.clock, hue: suit.uniforms.energy, grain: u.grain }
  const mat = new T.ShaderMaterial({
    uniforms,
    ...transparent,
    side: T.DoubleSide,
    forceSinglePass: true,
    vertexShader: `
    attribute vec3 origin,axis,power;
    varying vec3 cell;
    void main(){
      vec3 tangent=cross(axis,normalize(cameraPosition-origin));
      vec3 perp=length(tangent)>.001?normalize(tangent):vec3(viewMatrix[0].x,viewMatrix[1].x,viewMatrix[2].x);
      vec3 p=origin+axis*uv.y*power.x+perp*position.x*power.y*(2.8+uv.y*3.);
      cell=vec3(position.x,uv.y,power.z);
      gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
    }`,
    fragmentShader: `
    uniform float t;
    uniform sampler2D grain;
    uniform vec3 hue;
    varying vec3 cell;
    void main(){
      float y=cell.y;
      float n=texture2D(grain,vec2(cell.x*.027,y*.079-t*1.64)).r;
      float x=abs(cell.x+.23*(n-.5)*y);
      float w=1.-y;
      float core=exp(-x*6.7/(.43+.56*w));
      float jet=(1.01+sin(y*38.-1.)*.19)*core*2.7;
      vec3 plume=hue*(.38*exp(-x*3.)+jet)+vec3(.9,1.,1.)*pow(core,2.)*w;
      plume*=w*cell.z*(.83+n*.34);
      gl_FragColor=vec4(plume,1.);
    }`,
  })
  const halo = new T.ShaderMaterial({
    uniforms,
    ...transparent,
    vertexShader: `
    attribute vec3 origin,power;
    varying vec2 vUv;
    varying float intensity;
    void main(){
      vec4 o=viewMatrix*vec4(origin,1.);
      o.xy+=position.xy*vec2(1.,1.44)*power.y*6.;
      o.z+=.068;
      intensity=power.z;
      vUv=position.xy*vec2(1.,2.);
      gl_Position=projectionMatrix*o;
    }`,
    fragmentShader: `
    uniform vec3 hue;
    varying vec2 vUv;
    varying float intensity;
    void main(){
      float rad=length(vUv);
      float a=max(0.,1.-rad);
      float beam=exp(-abs(vUv.y)*53.)*.27*a;
      gl_FragColor=vec4((hue*(a*a*a*.94+beam)+vec3(1.)*exp(-rad*17.)*1.14)*intensity,1.);
    }`,
  })
  const flame = new T.Mesh(geo, mat),
    glow = new T.Mesh(geo, halo)
  flame.frustumCulled = glow.frustumCulled = false
  glow.renderOrder = 12
  flame.renderOrder = 11
  const a = geo.attributes
  function update(f: FlightImage, visible: boolean, reduced: boolean) {
    flame.visible = glow.visible = visible && (f.powered || f.preparing) && !f.dhor
    if (!flame.visible) return
    const cruise = smooth(12, 38, mix(f.v.dot(f.aim), f.speed, f.glide))
    const charge = f.thrust
    const flaps = f.body.brakes
    const turn = reduced ? 0 : (flaps.backR - flaps.backL) * (1 - f.glide)
    const jet = f.preparing ? f.charge * 0.12 : mix(1, 0.15 + 0.85 * smooth(0.12, 0.54, charge), f.glide)
    for (let i = 0; i < emitters.length; i++) {
      const [name, x, y, z, w] = emitters[i]
      const joint = f.body.pose[name]
      source.set(x, y, z).applyQuaternion(joint.q).add(joint.p)
      const sign = i % 2 ? 1 : -1
      const offset = i < 2 ? 0.066 : i < 4 ? 0.16 : 0.07
      dir
        .set(sign * offset, -1, 0.16)
        .normalize()
        .applyQuaternion(joint.q)
      if (i < 2) dir.lerp(tmp.set(0.063 * sign, -1, 0.03).applyQuaternion(f.body.pose.hip.q), 0.81)
      if (i >= 2 && i < 4) {
        dir.set(-sign, 0, 0).applyQuaternion(joint.q)
      }
      if (cruise > 0.01 && (i < 2 || i > 3)) dir.lerp(vel.copy(f.v).normalize().negate(), cruise * 0.56)
      dir.normalize()
      const flick = reduced ? 1 : 0.966 + 0.034 * Math.sin(f.time * 44 + i)
      let length = (0.46 + 0.44 * charge + 0.64 * cruise + 0.8 * f.burn) * flick
      if (i >= 4) length *= 0.44
      if (i === 2 || i === 3) length *= 0.77
      // The outside jets fire harder as the inside brakes deploy.
      const bias = 1 - turn * sign * (i < 2 ? 0.26 : 0.58)
      length *= bias
      const amplitude =
        (0.48 + charge * 0.52 + 0.42 * f.burn + 0.35 * f.launch) * (i > 3 ? 0.66 : 1) * Math.sqrt(bias)
      a.origin.setXYZ(i, source.x, source.y, source.z)
      a.axis.setXYZ(i, dir.x, dir.y, dir.z)
      a.power.setXYZ(i, length * jet, w, amplitude * (f.preparing ? f.charge : Math.sqrt(jet)))
    }
    a.origin.needsUpdate = a.axis.needsUpdate = a.power.needsUpdate = true
  }
  return { flame, glow, update }
}
export class Particles {
  readonly root = new T.Group()
  readonly points: T.Points
  private r = random(84)
  private particles = Array.from({ length: 310 }, () => ({
    p: new T.Vector3(),
    v: new T.Vector3(),
    age: 0,
    life: 0,
    type: 0,
    size: 0,
  }))
  private head = 0
  private carry = 0
  private previous = new T.Vector3()
  private near = false
  private shock = 0
  private center = new T.Vector3()
  private radius = 0
  constructor(private u: Pick<Rig, 'grain' | 'dust'>) {
    const geo = new T.BufferGeometry(),
      n = this.particles.length
    geo.setAttribute('position', new T.BufferAttribute(new Float32Array(3 * n), 3))
    geo.setAttribute('state', new T.BufferAttribute(new Float32Array(3 * n), 3))
    this.points = new T.Points(
      geo,
      new T.ShaderMaterial({
        uniforms: { height: { value: 1 }, grain: u.grain },
        transparent: true,
        depthWrite: false,
        vertexShader: `
      uniform float height;
      attribute vec3 state;
      varying vec2 flag;
      void main(){
        vec4 p=viewMatrix*vec4(position,1.);
        gl_Position=projectionMatrix*p;
        gl_PointSize=clamp(state.x*height/max(.01,-p.z),1.,160.);
        flag=state.yz;
      }`,
        fragmentShader: `
      uniform sampler2D grain;
      varying vec2 flag;
      void main(){
        vec2 p=gl_PointCoord-.5;
        float a=smoothstep(.0,.5,max(0.,.5-length(p)))*flag.x;
        float kind=flag.y;
        vec3 col=kind>.5?vec3(.78,.91,1.):vec3(.67,.59,.49);
        if(kind>1.5)col=vec3(1.,.68,.21);
        else a*=.59*(.67+texture2D(grain,gl_PointCoord*.042).r*.46);
        gl_FragColor=vec4(col,a);
      }`,
      }),
    )
    this.points.frustumCulled = false
    this.points.renderOrder = 4
    this.root.add(this.points)
  }
  private emit(pos: T.Vector3, speed: number, kind: number, radius: number, count: number) {
    const r = this.r
    for (let i = 0; i < count; i++) {
      const a = r() * TAU
      const particle = this.particles[this.head++ % this.particles.length]
      particle.v.set(Math.cos(a), r() * (kind === 2 ? 1.24 : 0.45), Math.sin(a))
      particle.p.copy(pos).addScaledVector(particle.v, radius * r())
      particle.v.multiplyScalar(speed * (0.31 + r() * 0.7))
      particle.age = 0
      particle.life = 0.33 + 0.85 * r()
      particle.size =
        kind === 2 ? 0.049 + r() * 0.045 : radius * (kind === 1 ? 0.075 + r() ** 2 * 0.48 : 0.33 + r() * 0.47)
      particle.type = kind
    }
  }
  pulse(f: FlightImage, cue: Cue, intensity: number) {
    if (cue === 'launch' || cue === 'land' || cue === 'slam' || cue === 'splash') {
      this.center.copy(f.p)
      this.center.y = f.ground + 0.14
      this.radius = 0
      this.shock = 0.86 * intensity
      this.emit(this.center, 8 + 12 * intensity, f.overWater ? 1 : 0, 1.21, 21 + 56 * intensity)
    }
    if (cue === 'scrape' || cue === 'slam') this.emit(f.p, 9, 2, 0.33, 54)
  }
  reset() {
    for (const p of this.particles) p.life = 0
    this.shock = 0
    this.near = false
    this.carry = 0
  }
  update(f: FlightImage, dt: number, height: number) {
    const a = this.points.geometry.attributes
    if (f.powered && f.height < 5) {
      const water = f.overWater
      const wake = f.horizontal > 11 && water
      const rate = wake ? 240 : 60
      if (!this.near) this.previous.copy(f.p)
      this.near = true
      const amount = dt * rate
      this.carry += amount
      while (this.carry >= 1) {
        this.carry--
        tmp.lerpVectors(this.previous, f.p, 1 - this.carry / Math.max(0.001, amount)).setY(f.ground + 0.04)
        this.emit(tmp, wake ? 17 : 6, water ? 1 : 0, wake ? 1.48 : 0.94, 1)
      }
      this.previous.copy(f.p)
    } else this.near = false
    this.radius += dt * 15
    this.shock = Math.max(0, this.shock - 1.48 * dt)
    this.u.dust.value.set(this.center.x, this.radius, this.center.z, this.shock)
    let k = 0
    for (const p of this.particles) {
      p.age += dt
      if (p.age >= p.life || p.p.y < -3.01) continue
      const t = p.age / p.life
      p.v.y -= dt * (p.type === 2 ? 18 : p.type === 1 ? 9 : 0.57)
      p.p.addScaledVector(p.v, dt)
      p.v.multiplyScalar(Math.exp(-dt * 1.98))
      a.position.setXYZ(k, p.p.x, p.p.y, p.p.z)
      a.state.setXYZ(k, p.size * (1 + t * 1.04), clamp((1 - t) * 1.36), p.type)
      k++
    }
    a.position.needsUpdate = a.state.needsUpdate = true
    this.points.geometry.setDrawRange(0, k)
    this.points.visible = k > 0
    ;(this.points.material as T.ShaderMaterial).uniforms.height.value = height
  }
}

export class Effects {
  readonly root = new T.Group()
  private exhaust: ReturnType<typeof jets>
  private particles: Particles
  private shock: T.Mesh<T.ConeGeometry, T.ShaderMaterial>
  private lines: T.LineSegments<T.BufferGeometry, T.LineBasicMaterial>
  private seeds: T.Vector3[] = []
  private wake: Trails
  private vapor: Trails
  private swing: Trails
  private inverse = new T.Quaternion()
  constructor(u: Rig, suit: Suit, dhor: Suit) {
    this.wake = new Trails(u, 'water')
    this.vapor = new Trails(u, 'vapor')
    this.swing = new Trails(u, 'hammer', dhor.uniforms.energy)
    this.root.add(this.wake.mesh, this.vapor.mesh, this.swing.mesh)
    this.exhaust = jets(u, suit)
    this.particles = new Particles(u)
    this.shock = new T.Mesh(
      new T.ConeGeometry(1.3, 2.26, 36, 1, true),
      new T.ShaderMaterial({
        uniforms: { t: u.clock, grain: u.grain, factor: { value: 0 } },
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        vertexShader: `varying vec2 c;void main(){c=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: `varying vec2 c;uniform float factor,t;uniform sampler2D grain;
      void main(){
        float n=texture2D(grain,vec2(c.x*.24,c.y*.05+t*.46)).r;
        float a=smoothstep(0.,.2,c.y)*(1.-smoothstep(.27,.82,c.y));
        gl_FragColor=vec4(.88,.93,1.,(n*.5+.23)*factor*a);
      }`,
      }),
    )
    const r = random(483)
    for (let j = 0; j < 94; j++) {
      this.seeds.push(new T.Vector3(r() * 24 - 12, r() * 24 - 12, r() * 24 - 12))
    }
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(this.seeds.length * 6), 3))
    this.lines = new T.LineSegments(g, new T.LineBasicMaterial({ ...transparent, color: 0x9ddafa }))
    this.lines.frustumCulled = false
    this.root.add(this.shock, this.lines, this.exhaust.flame, this.exhaust.glow, this.particles.root)
  }
  cue(f: FlightImage, c: Cue, p: number) {
    this.particles.pulse(f, c, p)
  }
  reset() {
    this.particles.reset()
    this.wake.clear()
    this.vapor.clear()
    this.swing.clear()
  }
  sample(f: FlightImage) {
    this.wake.sample(f)
    this.vapor.sample(f)
    if (f.dhor) this.swing.sample(f)
  }
  update(
    f: FlightImage,
    cam: T.PerspectiveCamera,
    dt: number,
    third: boolean,
    height: number,
    reduced: boolean,
  ) {
    this.wake.update(f, !reduced)
    this.vapor.update(f, third && !reduced)
    this.swing.update(f, f.dhor && f.powered && third && !reduced)
    this.exhaust.update(f, third, reduced)
    this.particles.update(f, dt, height)
    const rate = clamp(Math.log1p(f.speed / 42) / 2.47, 0, 1.32)
    const speed = rate * smooth(18, 55, f.speed) * Math.min(1, Math.sqrt(f.density) * 2.15)
    const sonic = clamp((1 - Math.abs(f.mach - 1) * 6.3) * 0.46 + f.boom * 0.82) * Math.min(1, f.density * 2)
    this.shock.visible = third && sonic > 0.02 && !reduced && f.phase !== 'off'
    if (this.shock.visible) {
      this.shock.quaternion.setFromUnitVectors(tmp.set(0, 1, 0), vel.copy(f.v).normalize())
      this.shock.material.uniforms.factor.value = sonic
      this.shock.position.copy(f.p).addScaledVector(vel, -0.41)
      this.shock.scale.setScalar(1 + (1 - f.boom) * 1.62)
    }
    this.lines.visible = !reduced && speed > 0.001
    if (!this.lines.visible) return
    const travel = vel.copy(f.v).normalize()
    const forward = clamp(f.accel.dot(travel) / 135)
    this.lines.material.opacity = speed * (0.31 + 0.12 * forward)
    const att = this.lines.geometry.attributes.position
    this.inverse.copy(cam.quaternion).invert()
    const drift = -dt * rate * 85
    let count = 0
    for (let i = 0; i < this.seeds.length; i++) {
      const seed = this.seeds[i]
      seed.addScaledVector(travel, drift)
      seed.x -= 24 * Math.floor((seed.x + 12) / 24)
      seed.y -= 24 * Math.floor((seed.y + 12) / 24)
      seed.z -= 24 * Math.floor((seed.z + 12) / 24)
      side.copy(seed).applyQuaternion(this.inverse)
      if (side.z > -0.35 || side.x * side.x + side.y * side.y < side.z * side.z * 0.067) continue
      side.copy(seed).add(cam.position)
      att.setXYZ(count++, side.x, side.y, side.z)
      side.addScaledVector(travel, 0.21 + speed * 1.27 + 0.75 * forward)
      att.setXYZ(count++, side.x, side.y, side.z)
    }
    this.lines.geometry.setDrawRange(0, count)
    att.needsUpdate = true
  }
}
