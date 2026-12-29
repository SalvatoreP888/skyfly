import { Performer } from './pose'
import { strideLength } from './footwork'
import { Ragdoll } from './ragdoll'
import { Vector3 } from 'three'
import { City, SEA, starts, surfaceGravity } from './city'
import { Collision, stand } from './collision'
import { Hammer, type Pilot } from './hammer'
import { Sash } from './sash'
import { Attitude } from './attitude'
import { Inertia } from './inertia'
import { accelerate, coast, defaultHandling, skim, type Handling } from './momentum'
import { clamp, damp, mix, PI, smooth, TAU, wrap } from './math'

export const DT = 1 / 120
export const ceiling = 86000
export const edge = 20000
export const modes = ['Street', 'Sonic', 'Stratos']
export type Phase = 'walk' | 'jump' | 'fly' | 'fall' | 'off'
export type Controls = {
  forward: number
  side: number
  yaw: number
  pitch: number
  rise: boolean
  sink: boolean
  /** Optional trigger travel. Keys and touch buttons request full lift. */
  lift?: number
  boost: boolean
  brake: boolean
  cut: boolean
  roll: number
  mode: number
}
export const neutral = (): Controls => ({
  forward: 0,
  side: 0,
  yaw: 0,
  pitch: 0,
  rise: false,
  sink: false,
  boost: false,
  brake: false,
  cut: false,
  roll: 0,
  mode: -1,
})
export type Approach = {
  attitude?: ReturnType<Attitude['save']>
  coasting: boolean
  glide: number
  carry: boolean
  pilot: Pilot
  hammer: ReturnType<Hammer['save']>
  inertia: Inertia
  p: Vector3
  v: Vector3
  yaw: number
  pitch: number
  bodyYaw: number
  bank: number
  tier: number
  thrust: number
  burn: number
  location: number
}
export type Cue =
  | 'jump'
  | 'charge'
  | 'launch'
  | 'land'
  | 'slam'
  | 'scrape'
  | 'boom'
  | 'cut'
  | 'roll'
  | 'reignite'
  | 'splash'
  | 'brake'
  | 'strain'
  | 'return'
  | 'step'
  | 'skim'

// Rounded US Standard Atmosphere samples: height in m, sound speed in m/s and relative density.
const air = [
  [0, 340, 1],
  [5000, 321, 0.601],
  [11000, 295, 0.298],
  [20000, 295, 0.0726],
  [35000, 308, 0.00691],
  [47000, 329, 0.00122],
  [51000, 330, 0.00074],
  [60000, 315, 0.000253],
  [71000, 295, 0.0000588],
  [86000, 274, 0.00000568],
]
const temp = new Vector3()
export class Flight {
  readonly collision: Collision
  readonly body = new Performer()
  readonly hammer = new Hammer()
  readonly inertia = new Inertia()
  readonly sash = new Sash()
  pilot: Pilot = 'atlas'
  get dhor() {
    return this.pilot === 'dhor'
  }
  private ragdoll?: Ragdoll
  readonly p = new Vector3()
  readonly v = new Vector3()
  readonly accel = new Vector3()
  readonly aim = new Vector3()
  readonly attitude = new Attitude()
  private oldV = new Vector3()
  private target = new Vector3()
  private steerAxis = new Vector3()
  private steerForce = new Vector3()
  private steerRate = 0
  private turnDirection = 1
  time = 0
  yaw = 0
  pitch = 0
  bodyYaw = 0
  phase: Phase = 'walk'
  tier = 0
  limit = 47
  private jumpHeld = false
  private jumpTime = 0
  private boostLocked = false
  private riseLocked = false
  private blocked = new Vector3()
  density = 1
  soundSpeed = 340
  private lastStep = 0
  private sonic = false
  private airborneTime = 0
  private launching = 0
  private windup = 0
  get preparing() {
    return this.windup > 0
  }
  get compression() {
    return smooth(0, 0.145, 0.24 - this.windup) * smooth(0, 0.08, this.windup)
  }
  get charge() {
    return this.preparing ? smooth(0, 0.24, 0.24 - this.windup) : this.launch
  }
  private lastBrake = false
  private carry = false
  coasting = false
  /** Weight of the gliding pose and idle exhaust during partial thrust. */
  glide = 0
  tumbleOnImpact = true
  crashed = false
  private brakeLock = false
  private wasSinking = false
  private rollTime = 0
  private rollSide = 1
  private hoverDelay = 0
  roll = 0
  bank = 0
  horizontal = 0
  speed = 0
  mach = 0
  thrust = 0
  burn = 0
  stride = 0
  running = 0
  launch = 0
  land = 0
  slam = 0
  impact = 0
  boom = 0
  braking = 0
  ground = 0
  overWater = false
  returning = false
  cue: (event: Cue, strength: number) => void = () => {}
  constructor(
    public readonly city: City,
    public handling: Handling = defaultHandling,
  ) {
    this.collision = new Collision(city)
    this.spawn(0)
  }
  get powered() {
    return this.phase === 'fly'
  }
  get heading() {
    return this.free && Math.cos(this.pitch) < 0 ? wrap(this.yaw + PI) : this.yaw
  }
  private upright() {
    if (Math.cos(this.pitch) < 0) this.yaw = wrap(this.yaw + PI)
    this.pitch = clamp(Math.asin(Math.sin(this.pitch)), -1.552, 1.552)
    this.face()
  }
  get free() {
    return this.handling !== 'assisted'
  }
  get acro() {
    return this.handling === 'acro'
  }
  setHandling(next: Handling) {
    if (next === this.handling) return
    if (next === 'assisted') this.upright()
    this.handling = next
    this.face()
    if (this.acro) {
      this.attitude.reset(this)
      this.rollTime = this.roll = 0
    }
    this.returning = this.coasting = false
    this.glide = 0
    this.carry = this.free && this.speed > 2
    this.steerRate = 0
    this.inertia.reset(this)
  }
  get height() {
    return Math.max(0, this.p.y - stand - this.ground)
  }
  get altitude() {
    return Math.max(0, this.p.y - stand - SEA)
  }
  get moving() {
    return this.phase === 'walk' && this.horizontal > 0.7
  }
  get edgeDistance() {
    const radius = Math.hypot(this.p.x, this.p.z)
    const outward = Math.max(0, (this.p.x * this.v.x + this.p.z * this.v.z) / Math.max(radius, 1))
    return edge - radius - 1.25 * outward
  }
  saveApproach(location: number): Approach {
    return {
      attitude: this.acro ? this.attitude.save() : undefined,
      coasting: this.coasting,
      glide: this.glide,
      carry: this.carry,
      pilot: this.pilot,
      hammer: this.hammer.save(),
      inertia: new Inertia().copy(this.inertia),
      p: this.p.clone(),
      v: this.v.clone(),
      yaw: this.yaw,
      pitch: this.pitch,
      bodyYaw: this.bodyYaw,
      bank: this.bank,
      tier: this.tier,
      thrust: this.thrust,
      burn: this.burn,
      location,
    }
  }
  retry(mark: Approach) {
    this.spawn(mark.location, mark.pilot)
    this.p.copy(mark.p)
    this.v.copy(mark.v)
    this.speed = this.v.length()
    this.horizontal = Math.hypot(this.v.x, this.v.z)
    this.yaw = mark.yaw
    this.bodyYaw = mark.bodyYaw
    this.pitch = mark.pitch
    if (!this.free && Math.abs(this.pitch) > 1.552) this.upright()
    this.bank = mark.bank
    this.tier = mark.tier
    this.burn = mark.burn
    this.thrust = mark.thrust
    this.phase = 'fly'
    this.ground = this.collision.floor(this.p)
    this.overWater = this.ground < SEA + 0.03
    this.air()
    this.mach = this.speed / this.soundSpeed
    this.sonic = this.mach >= 1
    this.limit = this.topSpeed(this.tier)
    this.face()
    this.hammer.restore(mark.hammer)
    if (this.acro) this.attitude.reset(this, mark.attitude)
    this.coasting = this.free && mark.coasting
    this.glide = this.free ? mark.glide : 0
    this.carry = this.free && mark.carry
    if (this.acro === !!mark.attitude) this.inertia.copy(mark.inertia)
    else this.inertia.reset(this)
    this.body.reset(this)
    this.sash.advance(this, DT, true)
  }
  spawn(index: number, pilot: Pilot = this.pilot) {
    this.crashed = false
    this.glide = 0
    this.coasting = this.carry = false
    this.pilot = pilot
    this.hammer.reset()
    this.ragdoll?.dispose()
    this.ragdoll = undefined
    const s = starts[index] ?? starts[0]
    this.p.set(s.x, s.y + stand, s.z)
    this.v.set(0, 0, 0)
    this.accel.set(0, 0, 0)
    this.yaw = this.bodyYaw = s.yaw
    this.pitch = s.pitch
    this.phase = s.airborne ? 'fly' : 'walk'
    this.ground = this.collision.floor(this.p)
    this.overWater = this.ground < SEA + 0.03
    this.tier = index === 4 ? 2 : 0
    this.air()
    this.limit = this.topSpeed(this.tier)
    this.steerRate = 0
    this.turnDirection = 1
    this.speed = this.horizontal = this.mach = this.burn = this.running = this.roll = this.bank = 0
    this.rollTime =
      this.windup =
      this.launching =
      this.launch =
      this.stride =
      this.lastStep =
      this.land =
      this.slam =
      this.impact =
      this.boom =
      this.braking =
        0
    this.airborneTime = this.jumpTime = this.hoverDelay = 0
    this.blocked.setScalar(0)
    this.riseLocked =
      this.boostLocked =
      this.sonic =
      this.jumpHeld =
      this.returning =
      this.lastBrake =
      this.brakeLock =
      this.wasSinking =
        false
    this.thrust = s.airborne ? 0.36 : 0
    this.face()
    if (this.acro) this.attitude.reset(this)
    this.inertia.reset(this)
    this.body.reset(this)
    this.sash.advance(this, DT, true)
  }
  /** The opening shot anticipates takeoff. A flight command skips the wait. */
  prepareLaunch() {
    if (this.phase !== 'walk') return
    this.windup = 0.24
    this.cue('charge', 1)
  }
  ignite() {
    this.windup = 0
    this.crashed = false
    if (!this.powered) this.coasting = this.carry = false
    if (this.ragdoll) {
      this.ragdoll.dispose()
      this.ragdoll = undefined
      this.collision.recover(this.p, this.free ? 0 : 1.5)
      this.body.fromRagdoll(this)
      if (!this.free) this.v.multiplyScalar(0.84)
      else this.carry = this.speed > 3 && this.p.y - this.ground > 2
      if (this.p.y - this.ground < 2) this.v.y = Math.max(this.v.y, 6)
      this.bodyYaw = this.yaw
      this.blocked.setScalar(0)
    }
    if (this.powered) return
    const takeoff = this.phase === 'walk' || (this.phase === 'jump' && this.airborneTime < 0.48)
    if (this.acro && this.phase !== 'off') this.attitude.reset(this)
    this.inertia.reset(this)
    this.phase = 'fly'
    this.launch = 1
    this.land = this.slam = 0
    this.launching = takeoff ? 0.36 : 0
    if (takeoff) this.v.y = Math.max(4, this.v.y)
    this.cue(takeoff ? 'launch' : 'reignite', 1)
  }
  private air() {
    const h = this.altitude
    let i = 1
    while (i < air.length - 1 && air[i][0] < h) i++
    const a = air[i - 1],
      b = air[i],
      s = clamp((h - a[0]) / (b[0] - a[0]))
    this.density = a[2] * Math.pow(b[2] / a[2], s)
    this.soundSpeed = mix(a[1], b[1], s)
  }
  private face() {
    const c = Math.cos(this.pitch)
    this.aim.set(Math.sin(this.yaw) * c, Math.sin(this.pitch), -Math.cos(this.yaw) * c)
  }
  private topSpeed(gear: number) {
    if (gear === 0) return 47
    if (gear === 1) return 456
    // Stratos opens up as the air thins. q = 1/2 rho v², with an arcade
    // target of 320 kPa and a separate limit near the tops of buildings.
    return Math.min(
      mix(470, 2680, smooth(350, 2300, this.altitude)),
      Math.sqrt(640000 / (1.225 * this.density)),
    )
  }
  private freeFall(dt: number, c: Controls) {
    const v = this.v
    const density = this.density
    const drag = density * (this.phase === 'fall' ? 0.0017 : 0.0004) * this.speed
    v.multiplyScalar(1 / (1 + drag * dt))
    v.y -= surfaceGravity(this.p.y) * dt
    const steer = this.phase === 'fall' ? 10 : 6
    const f = c.forward * steer * dt,
      h = c.side * steer * dt
    v.x += f * Math.sin(this.yaw) + h * Math.cos(this.yaw)
    v.z += -f * Math.cos(this.yaw) + h * Math.sin(this.yaw)
  }
  private walk(dt: number, c: Controls) {
    const magnitude = Math.hypot(c.forward, c.side)
    const speed = (c.boost ? 8.6 : 3.7) / Math.max(1, magnitude)
    const f = c.forward * speed,
      s = c.side * speed
    const x = f * Math.sin(this.yaw) + s * Math.cos(this.yaw),
      z = -f * Math.cos(this.yaw) + s * Math.sin(this.yaw)
    this.v.x = damp(this.v.x, x, 13, dt)
    this.v.z = damp(this.v.z, z, 13, dt)
    if (magnitude > 0.1) this.bodyYaw += wrap(Math.atan2(x, -z) - this.bodyYaw) * (1 - Math.exp(-15 * dt))
  }
  private fly(dt: number, c: Controls) {
    const v = this.v
    const vertical = (Number(c.rise) - Number(c.sink)) * (c.lift ?? 1)
    // Back is initially a positive braking command. Holding it will not launch the player backwards.
    if (c.forward < -0.2 && (this.acro || this.speed > 14 || (this.free && this.coasting && this.speed > 1)))
      this.brakeLock = true
    else if (c.forward >= -0.1) this.brakeLock = false
    const braking = c.brake || this.brakeLock
    if (braking && !this.lastBrake && this.speed > 12) this.cue('brake', clamp(this.speed / 110))
    this.lastBrake = braking
    const boosted = c.boost && !this.boostLocked && !braking
    const gear = boosted ? Math.max(1, this.tier) : this.tier
    const maxSpeed = this.topSpeed(gear)
    this.limit = maxSpeed
    const liftSpeed = gear === 0 ? (vertical > 0 ? 26 : 34) : gear === 1 ? 260 : maxSpeed
    let forward = boosted && c.forward >= 0 && vertical === 0 ? 1 : c.forward
    // The automatic rise only lasts while the pilot leaves the jets alone.
    // Keep the physical push off the roof and let the first command steer it.
    if (this.free && this.launching > 0 && (braking || vertical || forward || c.side)) this.launching = 0
    if (this.launching > 0 && forward < 0) forward = 0
    const target = this.target.copy(this.aim).multiplyScalar(forward > 0 ? forward * maxSpeed : forward * 12)
    // Only Assisted couples lateral input to heading at speed.
    const lateral =
      c.side *
      (this.free
        ? mix(24, Math.max(38, maxSpeed * 0.59), smooth(8, 47, this.horizontal))
        : mix(24, 9, smooth(15, 47, this.horizontal)))
    if (this.acro) {
      target.addScaledVector(this.attitude.right, lateral)
      target.addScaledVector(this.attitude.up, vertical * liftSpeed)
    } else {
      target.x += Math.cos(this.yaw) * lateral
      target.z += Math.sin(this.yaw) * lateral
      target.y += vertical * liftSpeed
      if (vertical !== 0 && forward <= 0 && gear > 0) target.y = vertical * liftSpeed
    }
    target.clampLength(0, maxSpeed)
    if (braking) target.set(0, 0, 0)
    const driving = target.lengthSq() > 0.01
    if (this.free) {
      if (braking) this.carry = false
      else if (driving) this.carry = true
    }
    if (this.returning && !braking) {
      const speed = Math.max(50, Math.hypot(target.x, target.z))
      target.x = Math.sin(this.yaw) * speed
      target.z = -Math.cos(this.yaw) * speed
      target.clampLength(0, maxSpeed)
    }
    if (this.launching > 0) {
      target.y = Math.max(20, target.y)
      this.launching -= dt
    }
    if (this.dhor) {
      const verticalPull = this.handling === 'momentum' && Math.abs(target.y) > 0 && !target.x && !target.z
      this.hammer.pull(target, dt)
      if (verticalPull) {
        // A vertical reversal gives the hammer no preferred plane of swing.
        // Wait for it to point the right way instead of adding arbitrary drift.
        target.x = target.z = 0
        if (target.y * vertical < 0) target.y = 0
      }
    }
    if (this.blocked.lengthSq() > 0) {
      const push = target.dot(this.blocked)
      const gap = this.collision.wallDistance(this.p, this.blocked)
      if (push >= 0 || !Number.isFinite(gap)) this.blocked.setScalar(0)
      else
        target.addScaledVector(
          this.blocked,
          Math.max(0, -push - Math.min(7, Math.sqrt(65 * Math.max(0, gap - 0.022)))),
        )
    }
    // Ease out of a dive for a low pass. An explicit descent command always allows landing.
    if (
      !this.free &&
      !c.sink &&
      this.ground > SEA + 0.02 &&
      this.height < 3 &&
      target.y < 0 &&
      this.horizontal > 12
    ) {
      target.y *= smooth(0.7, 3, this.height)
    }
    // Cut power during a climb and inertia can carry the pilot above the
    // powered ceiling. Fly back to it on restart without snapping position.
    if (!this.free && this.p.y > ceiling - 6000) {
      const climbLimit = Math.max(-maxSpeed, (ceiling - this.p.y) * 0.64)
      target.y = Math.min(target.y, climbLimit)
      target.clampLength(0, maxSpeed)
    }
    this.coasting = this.free && this.carry && !driving && this.launching <= 0
    this.glide = 0
    if (this.free && this.launching <= 0 && !braking && (this.coasting || driving)) {
      const effort = clamp(Math.hypot(forward, c.side, vertical))
      this.glide = this.coasting ? 1 : 1 - smooth(0, 1, effort)
      if (this.coasting) coast(this, dt)
      else accelerate(this, target, forward, effort, dt)
      // While coasting, the pilot and the view can face different ways.
      // A loop through vertical must not also turn the hips 180 degrees.
      if (!this.coasting && !this.acro) {
        const slip = this.horizontal > 7 ? Math.sin(Math.atan2(v.x, -v.z) - this.heading) : 0
        const shoulder = this.yaw + slip * (this.dhor ? 0.73 : 0.59)
        let twist = wrap(shoulder - this.bodyYaw)
        if (this.glide > 0 && this.horizontal > 3) {
          // Let a fast, lightly powered pilot keep the long axis of the
          // body downwind while the shoulders reach toward the new aim.
          const course = Math.atan2(v.x, -v.z) + this.yaw - this.heading
          twist = mix(twist, wrap(course - this.bodyYaw), this.glide * smooth(3, 12, this.horizontal))
        }
        this.bodyYaw += twist * (1 - Math.exp(-(this.dhor ? 7 : 10) * dt))
      }
      return
    }
    // An assisted velocity controller requests thrust. The acceleration budget grows with
    // dynamic pressure and mode, while aerodynamic losses fall off with air density.
    const g = surfaceGravity(this.p.y)
    const drag = 0.00042 * this.density * this.speed
    const idle = target.lengthSq() < 0.01
    const fast = Math.max(maxSpeed * (idle ? 0 : 1), this.speed)
    const power = clamp((fast - 47) / 409)
    const rocket = clamp((fast - 455) / 2000)
    const blend = braking ? 9 : idle ? 4.2 : mix(5.6, 2.9, power)
    const force = temp.subVectors(target, v).multiplyScalar(blend)
    force.addScaledVector(v, drag * 0.78)
    let capacity = 66 + power * 186 + rocket * 1100
    if (this.dhor && !idle) capacity *= 0.56 + 0.61 * this.hammer.tension
    if (this.launching > 0) capacity += 45
    capacity = Math.max(capacity, 1.55 * (this.speed - maxSpeed))
    if (idle) capacity = Math.max(capacity, this.speed * (braking ? 4.2 : 1.72))
    if (braking) capacity = Math.max(capacity, 152)
    force.clampLength(0, capacity)
    // At speed, carve along an arc. Subtracting velocity vectors alone takes
    // a shortcut through zero speed when the pilot turns back 180 degrees.
    const aimSpeed = target.length()
    const guidance = smooth(8, 24, this.speed) * smooth(7, 18, aimSpeed)
    if (guidance > 0 && (forward > 0 || this.returning) && !this.blocked.lengthSq()) {
      const axis = this.steerAxis.crossVectors(v, target)
      const angle = Math.atan2(axis.length(), v.dot(target))
      if (axis.lengthSq() < 1e-8) axis.set(0, -this.turnDirection, 0)
      else axis.normalize()
      const maxTurn = (mix(3.9, 2, power) - 0.3 * rocket) * (this.dhor ? 0.84 : 1)
      this.steerRate = Math.min(
        (maxTurn * dt) / 0.075 + this.steerRate,
        maxTurn,
        blend * Math.sin(Math.min(PI / 2, angle)),
      )
      const turn = Math.min(angle, dt * this.steerRate)
      // A small induced loss in a hard turn gives the pilot a reason to roll out.
      const goal = aimSpeed * (1 - 0.085 * (this.steerRate / maxTurn) ** 2)
      const along = clamp((goal - this.speed) * blend + this.speed * drag * 0.78, -capacity, capacity)
      const drive = this.steerForce
        .copy(v)
        .applyAxisAngle(axis, turn)
        .setLength(Math.max(0, this.speed + along * dt))
        .sub(v)
        .multiplyScalar(1 / dt)
      force.lerp(drive, guidance)
    } else this.steerRate = 0
    force.y += g
    const desiredBurn = gear > 0 && !idle && !braking ? 1 : 0
    this.burn = damp(this.burn, desiredBurn, 6, dt)
    const demand = clamp(0.27 + (force.length() / capacity) * 0.55 + this.speed / 170)
    this.thrust = damp(this.thrust, demand, 10, dt)
    v.addScaledVector(force, dt)
    v.y -= g * dt
    v.multiplyScalar(1 / (1 + drag * dt))
    if (idle && v.lengthSq() < 0.0004) v.set(0, 0, 0)
    const stopping = this.speed > 4 && idle
    this.braking = damp(this.braking, stopping ? (braking ? 1 : 0.72) : 0, stopping ? 14 : 5, dt)
    const heading = this.horizontal > 10 ? Math.atan2(v.x, -v.z) : this.yaw
    const direction = wrap(heading - this.yaw)
    this.bodyYaw +=
      wrap(this.yaw + direction * (this.dhor ? 0.7 : 0.43) - this.bodyYaw) *
      (1 - Math.exp(-(this.dhor ? 7 : 10) * dt))
  }
  tick(c: Controls, dt = DT) {
    this.time += dt
    const oldYaw = this.yaw
    const carve =
      this.powered && !this.free
        ? c.side *
          mix(0, 1.54, smooth(8, 34, this.v.dot(this.aim))) *
          mix(1, 0.52, smooth(110, 450, this.speed))
        : 0
    const canLoop = this.free && (this.powered || this.phase === 'off')
    if (this.acro && canLoop) {
      this.attitude.turn(this, c, dt)
    } else {
      let delta = (canLoop && Math.cos(this.pitch) < 0 ? -c.yaw : c.yaw) + carve * dt
      if (this.returning && !c.brake && !c.cut && c.forward >= 0)
        delta = clamp(wrap(Math.atan2(-this.p.x, this.p.z) - this.yaw), -1.65 * dt, 1.65 * dt)
      this.yaw = wrap(this.yaw + delta)
      if (Math.abs(delta) > 0.00001) this.turnDirection = Math.sign(delta)
      this.pitch = canLoop ? wrap(this.pitch + c.pitch) : clamp(this.pitch + c.pitch, -1.552, 1.552)
      this.face()
    }
    if (c.mode >= 0) this.tier = c.mode % 3
    if (!c.boost) this.boostLocked = false
    if (!c.rise) this.riseLocked = false
    const first = c.rise && !this.jumpHeld
    if (this.preparing) {
      this.windup = Math.max(0, this.windup - dt)
      if (c.cut || (this.free && (c.sink || c.brake || c.forward < -0.2))) this.windup = 0
      else if (!this.preparing || c.rise || c.sink || c.forward || c.side || c.boost || c.roll) this.ignite()
    }
    const crash =
      this.free &&
      this.tumbleOnImpact &&
      this.powered &&
      this.launch < 0.8 &&
      this.collision.hardImpact(this.p, this.v, dt, this.dhor)
    // A fall off the quay can end in the river. Leave the choice to light
    // the jets to the pilot, even on a gentle unpowered splashdown.
    const splashdown =
      this.free &&
      (this.phase === 'jump' || this.phase === 'fall') &&
      this.overWater &&
      !first &&
      this.v.y < 0 &&
      this.p.y + (this.v.y - 10 * dt) * dt <= SEA + stand
    if (this.ragdoll && (c.cut || first)) {
      this.ignite()
    } else if ((c.cut || crash || splashdown) && !this.ragdoll) {
      if (this.acro && !this.powered) this.attitude.reset(this)
      this.phase = 'off'
      this.crashed = crash && !c.cut
      this.glide = 0
      this.carry = this.coasting = false
      this.hammer.reset()
      this.inertia.reset(this)
      this.ragdoll = new Ragdoll(
        this.collision,
        this.body.pose,
        this.body.last,
        this.p,
        this.v,
        this.bank,
        dt,
        this.dhor,
      )
      this.returning = false
      this.thrust =
        this.burn =
        this.braking =
        this.launching =
        this.launch =
        this.rollTime =
        this.roll =
        this.bank =
        this.steerRate =
          0
      this.boostLocked = c.boost
      this.riseLocked = c.rise
      this.lastBrake = this.brakeLock = false
      this.cue('cut', 1)
    }
    if (this.ragdoll) {
      this.jumpHeld = c.rise
      this.ground = this.p.y > 600 ? SEA : this.collision.floor(this.p)
      this.overWater = this.p.y <= 600 && this.ground < SEA + 0.03
      this.body.captureRagdoll()
      this.body.brakes.update(this, dt)
      const hit = this.ragdoll.step(dt, this.p, this.v, this.body.pose, this.density)
      if (hit > 0) {
        this.impact = clamp(hit / 34, 0.25, 1)
        this.cue(this.overWater && this.height < 2 ? 'splash' : 'slam', this.impact)
      }
      this.air()
      this.speed = this.v.length()
      this.horizontal = Math.hypot(this.v.x, this.v.z)
      this.mach = this.speed / this.soundSpeed
      this.impact = Math.max(0, this.impact - dt * 1.65)
      this.boom = Math.max(0, this.boom - dt * 1.24)
      this.accel.setScalar(0)
      this.sash.advance(this, dt)
      return
    }
    const jumped = this.phase === 'walk' && first
    if (jumped) {
      this.phase = 'jump'
      this.v.y = 6.25
      this.airborneTime = 0
      this.cue('jump', 1)
    }
    this.jumpTime = c.rise ? this.jumpTime + dt : 0
    this.jumpHeld = c.rise
    if (this.phase === 'fall' || this.phase === 'jump') {
      if (!jumped && !this.riseLocked && (first || this.jumpTime > 0.185)) this.ignite()
      else if (this.phase === 'jump' && this.airborneTime > 1.35) this.phase = 'fall'
    }
    if (c.roll && this.powered && !this.acro && !this.rollTime) {
      this.rollTime = 0.68
      this.rollSide = Math.sign(c.roll)
      this.cue('roll', 1)
    }
    this.oldV.copy(this.v)
    const walking = this.phase === 'walk'
    if (walking) this.walk(dt, c)
    else if (this.powered) this.fly(dt, c)
    else this.freeFall(dt, c)
    if (!this.powered) {
      this.thrust = damp(this.thrust, 0, 11, dt)
      this.burn = damp(this.burn, 0, 8, dt)
      this.braking = damp(this.braking, 0, 9, dt)
    }
    if (!walking) this.airborneTime += dt
    const fromX = this.p.x,
      fromZ = this.p.z
    const contact = this.collision.move(this.p, this.v, dt, walking)
    this.ground = this.p.y > 600 ? SEA : this.collision.floor(this.p)
    this.overWater = this.p.y <= 600 && this.ground < SEA + 0.03
    if (
      walking &&
      !this.overWater &&
      Math.abs(this.p.y - this.ground - stand) < 0.055 &&
      this.p.y > this.ground + 0.8
    ) {
      // A fast horizontal sweep along a street can miss its 25 mm support probe.
      this.p.y = this.ground + stand
      this.v.y = 0
      contact.grounded = true
    }
    if (contact.grounded) {
      if (walking) {
        const distance = Math.hypot(this.p.x - fromX, this.p.z - fromZ)
        this.stride += (distance * TAU) / strideLength(distance / dt)
        if (this.stride >= this.lastStep + PI) {
          this.lastStep += PI
          this.cue('step', clamp(this.horizontal / 6))
        }
      }
      if (!this.overWater && this.height < 0.45 && this.p.y > this.ground + 0.78)
        this.p.y = this.ground + stand
      if (!walking) {
        if (this.powered && !c.sink && this.horizontal > 12 && contact.landing < 22) {
          this.v.y = this.free ? Math.min(3, 0.17 * contact.landing) : 4
          if (this.hoverDelay <= 0) this.cue('skim', 0.5)
          this.hoverDelay = 0.5
        } else {
          this.land = 1
          this.slam = smooth(7, 33, contact.landing)
          this.cue(this.slam > 0.4 ? 'slam' : 'land', clamp(contact.landing / 26, 0.23, 1))
          this.phase = 'walk'
          if (this.free) this.upright()
          this.v.multiplyScalar(0.17).clampLength(0, 7)
          this.rollTime = this.roll = 0
        }
      }
    } else if (walking) {
      this.phase = 'jump'
      this.airborneTime = 0
    }
    if (contact.impact > 0) {
      this.blocked.copy(this.collision.wall)
      this.steerRate = 0
    }
    if (contact.impact > 12 && this.impact < 0.5) {
      this.impact = 1
      this.cue('scrape', clamp(contact.impact / 65, 0.4))
    }
    if (this.free) {
      if (this.overWater && this.p.y <= SEA + stand) {
        if (this.v.y < -3 && !this.wasSinking) this.cue('splash', clamp(-this.v.y / 15, 0.35, 1))
        this.wasSinking = true
        this.p.y = SEA + stand
        skim(this.v, dt)
      } else if (!this.overWater || this.height > 0.12) this.wasSinking = false
    } else if (this.overWater && this.height < 1.5) {
      if (!this.powered || (this.v.y < -6 && !this.wasSinking)) this.cue('splash', 1)
      this.wasSinking = true
      this.phase = 'fly'
      this.p.y = SEA + stand + 1.5
      this.v.y = Math.max(this.v.y, 0)
    } else if (this.height > 2) this.wasSinking = false
    const inward = this.p.x * this.v.x + this.p.z * this.v.z < 0
    if (
      !this.free &&
      !this.returning &&
      this.edgeDistance < 0 &&
      !inward &&
      this.horizontal > 1 &&
      !c.brake
    ) {
      this.returning = true
      this.ignite()
      this.cue('return', 1)
    } else if (
      this.returning &&
      (this.horizontal < 1 ||
        (inward &&
          this.edgeDistance > 200 &&
          Math.abs(wrap(Math.atan2(-this.p.x, this.p.z) - this.yaw)) < 0.08))
    )
      this.returning = false
    this.speed = this.v.length()
    if (!this.powered) {
      this.carry = this.coasting = false
      this.glide = 0
    }
    this.horizontal = Math.hypot(this.v.x, this.v.z)
    this.air()
    this.mach = this.speed / this.soundSpeed
    if (this.mach >= 1 && !this.sonic) {
      this.sonic = true
      this.boom = 1
      this.cue('boom', 1)
    } else if (this.mach < 0.92) this.sonic = false
    this.accel.lerp(
      temp
        .subVectors(this.v, this.oldV)
        .multiplyScalar(1 / dt)
        .clampLength(0, 260),
      1 - Math.exp(-7 * dt),
    )
    const side = this.acro
      ? this.accel.dot(this.attitude.right)
      : Math.cos(this.yaw) * this.accel.x + Math.sin(this.yaw) * this.accel.z
    const turn = (1 - this.glide) * clamp((this.acro ? c.yaw : wrap(this.yaw - oldYaw)) / dt, -2.3, 2.3)
    this.bank = damp(
      this.bank,
      this.powered ? clamp(side * 0.009 + turn * 0.29 + c.side * 0.14, -1.1, 1.1) : 0,
      5.7,
      dt,
    )
    this.rollTime = clamp(this.rollTime - dt, 0, 0.68)
    this.roll = this.rollTime ? this.rollSide * TAU * smooth(0, 0.68, 0.68 - this.rollTime) : 0
    this.running = damp(this.running, walking ? smooth(0.1, 3.6, this.horizontal) : 0, 14, dt)
    this.hoverDelay -= dt
    this.launch = Math.max(0, this.launch - dt * 1.6)
    this.land = Math.max(0, this.land - dt * 2.6)
    this.slam = Math.max(0, this.slam - dt * 1.45)
    this.impact = Math.max(0, this.impact - dt * 1.75)
    this.boom = Math.max(0, this.boom - dt * 1.24)
    this.inertia.step(this, this.oldV, dt)
    this.body.play(this, dt)
    this.sash.advance(this, dt)
  }
  dispose() {
    this.collision.dispose()
    this.ragdoll?.dispose()
  }
}
