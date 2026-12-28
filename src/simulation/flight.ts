import { Quaternion, Vector3 } from 'three'
import { clamp, damp, DEG, mix, smooth, wrapAngle } from './math'
import { World, strips, toStrip, wrap, fromStrip } from './world'

export const DT = 1 / 120,
  G = 9.80665
export const FLEET = [
  {
    kind: 'prop' as const,
    name: 'Swift S4',
    type: 'Sport',
    mass: 920,
    span: 10.1,
    area: 12.6,
    gear: 1.23,
    cl0: 0.22,
    slope: 5.35,
    stall: 14.8 * DEG,
    cd0: 0.029,
    induced: 0.052,
    power: 126000,
    thrust: 3930,
    roll: 6.7,
    bank: 68 * DEG,
    cruise: 65,
    paint: '#e1e4e3',
    boost: 1,
    vector: 0,
    alphaMax: 0,
    tip: 0.02,
    dial: 200,
    camera: { menu: 5.32, chase: 5.05 },
    sound: 1,
  },
  {
    kind: 'prop' as const,
    name: 'Petrel P7',
    type: 'Bush plane',
    mass: 754,
    span: 11.4,
    area: 17.5,
    gear: 1.39,
    cl0: 0.34,
    slope: 5.45,
    stall: 15.1 * DEG,
    cd0: 0.044,
    induced: 0.048,
    power: 93200,
    thrust: 3320,
    roll: 5.2,
    bank: 60 * DEG,
    cruise: 48,
    paint: '#d6d3c5',
    boost: 1,
    vector: 0,
    alphaMax: 0,
    tip: 0.89,
    dial: 200,
    camera: { menu: 5.8, chase: 5.7 },
    sound: 0.84,
  },
  {
    kind: 'jet' as const,
    name: 'Kestrel J2',
    type: 'Jet racer',
    mass: 1100,
    span: 8.6,
    area: 13.5,
    gear: 1.3,
    cl0: 0.16,
    slope: 4.6,
    stall: 15.5 * DEG,
    cd0: 0.032,
    induced: 0.06,
    power: 420000,
    thrust: 5000,
    roll: 9.5,
    bank: 82 * DEG,
    cruise: 103,
    paint: '#a8332a',
    boost: 1.8,
    vector: 1,
    alphaMax: 1.62,
    tip: 0.04,
    dial: 400,
    camera: { menu: 6.3, chase: 6.4 },
    sound: 3.2,
  },
] as const
export type Plane = (typeof FLEET)[number]

export type CraftKind = 'prop' | 'jet' | 'suit'
// Presentation fields shared by every flyable craft (aircraft specs carry more).
export interface CraftBase {
  kind: CraftKind
  name: string
  type: string
  paint: string
  gear: number
  sound: number
  dial: number
  camera: { menu: number; chase: number; rig?: 'suit' }
  // Wing-suit variant (second suit craft): deploys back wings for real glide lift.
  wing?: boolean
}
// Fourth craft: the powered flight suit. Its simulation lives in suit.ts.
export const SUIT = {
  kind: 'suit' as const,
  name: 'Halcyon H1',
  type: 'Powered suit',
  paint: '#1f6f6b',
  gear: 0.97,
  sound: 1.4,
  dial: 0,
  camera: { menu: 1.05, chase: 1.85, rig: 'suit' as const },
  blurb: 'Thruster suit · 6DOF hover + supersonic boost',
} as const
// Fifth craft: the wing suit — same repulsors, deployable back wings that turn
// a thrusters-off coast into a genuine glide.
export const SUIT2 = {
  kind: 'suit' as const,
  name: 'Halcyon W1',
  type: 'Wing suit',
  paint: '#2b6f6a',
  gear: 0.97,
  sound: 1.2,
  dial: 0,
  camera: { menu: 1.05, chase: 1.85, rig: 'suit' as const },
  wing: true as const,
  blurb: 'Wing suit · deployable wings · thrusters-off glide',
} as const
export const CRAFT = [...FLEET, SUIT, SUIT2] as const
export type Craft = (typeof CRAFT)[number]
export interface SuitTelemetry {
  thrust: number
  boost: number
  charge: number
  boosting: boolean
  gLoad: number
  saturation: number
  landing: 'air' | 'ready' | 'bounce' | 'locked'
  idle: boolean
  mach: number
  speedOfSound: number
  omegaX: number
  omegaY: number
  omegaZ: number
  // Stabilizer on (assisted flight + anti-tumble guard) or off (manual control);
  // stabilizerRecovering is true while the guard is actively righting the suit.
  stabilizer: boolean
  stabilizerRecovering: boolean
  // Braking with the lifters lit (arms-forward blast pose/FX cue) and a true
  // thrusters-off glide in progress (lifters idle at speed).
  braking: boolean
  gliding: boolean
  // Wing deploy 0..1 (wing suit only; 0 on the H1). Drives lift/drag and the
  // model's wing pivots.
  wing: number
  thruster: number[]
}
export type Mode = 'free' | 'takeoff' | 'approach' | 'course'
export interface Command {
  roll: number
  pitch: number
  yaw: number
  power: number
  throttle?: number
  brake: boolean
  stunt?: boolean
  // Suit channels: +1 climb / -1 sink (full-down <= -0.9 holds the lifters idle),
  // +1 strafe right. Aircraft leave these at zero.
  lift?: number
  strafe?: number
}
// Shared contract consumed by main/view/hud/course. Flight (aircraft) and SuitFlight
// (suit.ts) implement it; aircraft behaviour is unchanged.
export interface Flyer {
  readonly world: World
  readonly plane: CraftBase
  pos: Vector3
  vel: Vector3
  previous: Vector3
  orientation: Quaternion
  prevOrientation: Quaternion
  speed: number
  course: number
  gamma: number
  bank: number
  alpha: number
  slip: number
  throttle: number
  engine: number
  brake: number
  burner: number
  time: number
  lastTakeoff: number
  agl: number
  load: number
  ground: boolean
  landed: boolean
  landingRate: number
  landingOffset: number
  airTime: number
  crash: string
  stall: boolean
  stallCount: number
  protection: number
  highAlpha: boolean
  rollInput: number
  mode: Mode
  field: number
  craft: number
  readonly heading: number
  readonly pitch: number
  readonly suit?: SuitTelemetry
  reset(mode: Mode, craft?: number, field?: number): void
  step(input: Command, dt?: number): void
  sync(): void
  align(): void
  relaunch(anchor: Vector3, target: Vector3): void
}
export const neutral = (): Command => ({
  roll: 0,
  pitch: 0,
  yaw: 0,
  power: 0,
  brake: false,
  stunt: false,
  lift: 0,
  strafe: 0,
})
const AX = new Vector3(1, 0, 0),
  AY = new Vector3(0, 1, 0),
  AZ = new Vector3(0, 0, 1)
const q = new Quaternion(),
  airflow = new Vector3(),
  lift = new Vector3(),
  nose = new Vector3(),
  right = new Vector3()
const accel = new Vector3(),
  tip = new Vector3()
export function rhoAt(y: number) {
  return 1.225 * Math.exp(-Math.max(y, 0) / 8850)
}
export function stallSpeed(p: Plane, rho = 1.225) {
  return Math.sqrt((2 * p.mass * G) / (rho * p.area * (p.cl0 + p.slope * p.stall)))
}
export function coefficients(p: Plane, alpha: number, brake = 0) {
  const pre = p.cl0 + p.slope * clamp(alpha, -0.22, p.stall)
  const separation = smooth(p.stall, p.stall + 0.13, Math.abs(alpha))
  const cl = pre * (1 - 0.68 * separation)
  return { cl, cd: p.cd0 + p.induced * cl * cl + 0.29 * separation + 0.058 * brake }
}
const engineForce = (p: Plane, speed: number, rho: number) =>
  Math.min(p.thrust, p.power / Math.max(12, speed + 4)) * Math.pow(rho / 1.225, 0.81)
// High-alpha flight for vectored jets: lift collapses quickly past stall and
// drag settles at a moderate plateau so a cobra bleeds speed instead of
// climbing away. Prop planes never reach this path.
function highAlphaCoefficients(p: Plane, alpha: number, brake = 0) {
  const a = Math.abs(alpha)
  return {
    cl: (p.cl0 + p.slope * p.stall) * 0.1 * (1 - smooth(p.stall, p.stall + 0.35, a)),
    cd: p.cd0 + 0.29 + 0.22 * smooth(p.stall, p.stall + 0.5, a) + 0.058 * brake,
  }
}
export function trimThrottle(p: Plane, speed: number, y: number) {
  const rho = rhoAt(y),
    qs = 0.5 * rho * speed * speed * p.area,
    cl = (G * p.mass) / qs
  return clamp((qs * (p.cd0 + p.induced * cl * cl)) / engineForce(p, speed, rho))
}

// The integrator uses a coordinated flight-path frame. Attitude is the track
// basis rotated by bank, wing incidence and slip. Angle of attack and bank
// have their own second-order inertia. Only the physical forces change velocity.
export class Flight implements Flyer {
  pos = new Vector3()
  vel = new Vector3()
  orientation = new Quaternion()
  previous = new Vector3()
  prevOrientation = new Quaternion()
  speed = 0
  course = 0
  gamma = 0
  bank = 0
  alpha = 0
  slip = 0
  rollRate = 0
  pitchRate = 0
  slipRate = 0
  yawRate = 0
  throttle = 0
  engine = 0
  brake = 0
  time = 0
  agl = 0
  load = 1
  ground = false
  landed = false
  landingRate = 0
  landingOffset = 0
  airTime = 0
  crash = ''
  stall = false
  stallCount = 0
  protection = 0
  burner = 0
  highAlpha = false
  stunt = false
  lastTakeoff = -100
  rollInput = 0
  pitchInput = 0
  yawInput = 0
  mode: Mode = 'free'
  field = 0
  craft = 0
  get plane(): Plane {
    return FLEET[this.craft]
  }
  get heading() {
    return wrapAngle(
      this.course +
        Math.atan2(
          Math.sin(this.bank) * Math.sin(this.alpha) + Math.cos(this.bank) * Math.sin(this.slip),
          Math.cos(this.alpha) * Math.cos(this.slip),
        ),
    )
  }
  get stallLimit() {
    return stallSpeed(this.plane, rhoAt(this.pos.y))
  }
  get pitch() {
    return Math.asin(
      clamp(
        Math.cos(this.alpha) * Math.sin(this.gamma) +
          Math.sin(this.alpha) * Math.cos(this.bank) * Math.cos(this.gamma),
        -1,
        1,
      ),
    )
  }
  constructor(readonly world: World) {
    this.reset('free')
  }
  reset(mode: Mode, craft = 0, field = 0) {
    this.craft = craft
    this.mode = mode
    this.field = field
    const p = this.plane,
      s = strips[field]
    this.time = this.airTime = this.rollRate = this.pitchRate = this.yawRate = this.slipRate = this.slip = 0
    this.rollInput =
      this.pitchInput =
      this.yawInput =
      this.bank =
      this.gamma =
      this.protection =
      this.brake =
        0
    this.stallCount = this.landingRate = this.landingOffset = this.burner = 0
    this.ground = this.landed = this.stall = this.highAlpha = this.stunt = false
    this.lastTakeoff = -100
    this.crash = ''
    this.course = 0
    this.pos.set(810, 298, 2280)
    if (mode === 'free') this.pos.set(1140, 483, 1890)
    this.speed = p.cruise
    if (mode === 'takeoff') {
      const a = fromStrip(s, 0, s.length / 2 - 88)
      this.pos.set(a.x, s.alt + p.gear, a.z)
      this.course = s.heading
      this.speed = 0
      this.ground = true
    } else if (mode === 'approach') {
      const a = fromStrip(s, 0, s.length / 2 + 1370)
      this.pos.set(a.x, s.alt + p.gear + 85, a.z)
      this.course = s.heading
      this.speed = stallSpeed(p) * 1.39
      this.gamma = -0.055
    }
    const qs = 0.5 * rhoAt(this.pos.y) * this.speed ** 2 * p.area
    this.alpha = this.ground ? 0 : ((p.mass * G * Math.cos(this.gamma)) / qs - p.cl0) / p.slope
    this.throttle = this.engine = this.ground
      ? 0
      : mode === 'approach'
        ? 0.17
        : trimThrottle(p, this.speed, this.pos.y)
    this.vel
      .set(
        Math.sin(this.course) * Math.cos(this.gamma),
        Math.sin(this.gamma),
        -Math.cos(this.course) * Math.cos(this.gamma),
      )
      .multiplyScalar(this.speed)
    this.aim()
    this.agl = this.pos.y - Math.max(0, this.world.height(this.pos.x, this.pos.z)) - p.gear
    this.sync()
  }
  sync() {
    this.previous.copy(this.pos)
    this.prevOrientation.copy(this.orientation)
  }
  align() {
    this.aim()
    this.sync()
  }
  // Course retry: restart at the previous gate facing the next at cruise trim.
  relaunch(anchor: Vector3, target: Vector3) {
    const time = this.time
    this.reset('course', this.craft)
    this.pos.copy(anchor)
    this.course = Math.atan2(target.x - anchor.x, anchor.z - target.z)
    this.vel.set(Math.sin(this.course) * this.speed, 0, -Math.cos(this.course) * this.speed)
    this.engine = this.throttle = trimThrottle(this.plane, this.speed, this.pos.y)
    this.time = time
    this.agl = this.pos.y - this.plane.gear - Math.max(0, this.world.height(this.pos.x, this.pos.z))
    this.align()
  }
  private aim() {
    this.orientation
      .setFromAxisAngle(AY, -this.course)
      .multiply(q.setFromAxisAngle(AX, this.gamma))
      .multiply(q.setFromAxisAngle(AZ, -this.bank))
      .multiply(q.setFromAxisAngle(AX, this.alpha))
      .multiply(q.setFromAxisAngle(AY, -this.slip))
      .normalize()
  }
  step(input: Command, dt = DT) {
    if (this.crash) return
    this.sync()
    const p = this.plane
    this.time += dt
    this.throttle = clamp(input.throttle ?? this.throttle + input.power * 0.48 * dt)
    this.engine = damp(this.engine, this.throttle, 3.8, dt)
    this.stunt = !!input.stunt
    this.burner = p.boost > 1 ? smooth(0.86, 1, this.engine) : 0
    this.brake = damp(this.brake, input.brake ? 1 : 0, 12, dt)
    this.rollInput = damp(this.rollInput, clamp(input.roll, -1, 1), 13, dt)
    this.pitchInput = damp(this.pitchInput, clamp(input.pitch, -1, 1), 10, dt)
    this.yawInput = damp(this.yawInput, clamp(input.yaw, -1, 1), 11, dt)
    const rho = rhoAt(this.pos.y),
      thrust = this.engine * engineForce(p, this.speed, rho) * (1 + (p.boost - 1) * this.burner)
    const qs = 0.5 * rho * this.speed * this.speed * p.area,
      vs = stallSpeed(p, rho)
    if (this.ground) this.taxi(qs, vs, thrust, dt)
    else this.fly(qs, vs, thrust, dt)
    // Keep coordinates small and adjust both interpolation endpoints on wrap.
    const x = wrap(this.pos.x),
      z = wrap(this.pos.z)
    this.previous.x += x - this.pos.x
    this.previous.z += z - this.pos.z
    this.pos.x = x
    this.pos.z = z
    this.aim()
    this.contact()
  }
  private taxi(qs: number, vs: number, thrust: number, dt: number) {
    const p = this.plane,
      runway = this.world.airfield(this.pos.x, this.pos.z, 4)
    const steer = clamp(this.yawInput + this.rollInput, -1, 1)
    this.yawRate = damp(
      this.yawRate,
      steer * Math.min(0.79, this.speed * 0.115, 5.4 / Math.max(1, this.speed)),
      7,
      dt,
    )
    this.course = wrapAngle(this.course + this.yawRate * dt)
    this.bank = this.slip = this.gamma = this.load = this.rollRate = this.pitchRate = this.slipRate = 0
    const rotate = smooth(0.76, 1.05, this.speed / vs)
    const assist = smooth(1.16, 1.32, this.speed / vs) * smooth(0.55, 0.86, this.engine)
    const target = rotate * clamp(this.pitchInput + assist, 0, 1) * 0.209 * (1 - this.brake)
    this.alpha = damp(this.alpha, target, 5, dt)
    const { cl, cd } = coefficients(p, this.alpha)
    const rolling = (runway ? 0.022 : 0.085) + 0.55 * this.brake
    const a = (thrust * (1 - 0.9 * this.brake) - qs * cd) / p.mass - G * rolling
    this.speed = Math.max(0, this.speed + dt * a)
    this.vel.set(Math.sin(this.course) * this.speed, 0, -Math.cos(this.course) * this.speed)
    this.pos.addScaledVector(this.vel, dt)
    if (qs * cl + thrust * Math.sin(this.alpha) > p.mass * G * 1.008 && this.speed > vs * 1.02) {
      this.ground = false
      this.landed = false
      this.lastTakeoff = this.time
      this.pos.y += 0.035
      this.vel.y = 0.4
      this.airTime = 0
    }
  }
  private fly(qs: number, vs: number, thrust: number, dt: number) {
    const p = this.plane,
      v = this.speed,
      ratio = v / vs
    this.airTime += dt
    this.protection = Math.max(0, this.protection - dt)
    // High-alpha jets can leave controlled flight on purpose while the stunt
    // control holds the nose up; letting go drops into a gentle stall recovery.
    if (this.highAlpha && (!this.stunt || this.pitchInput < 0.35 || ratio < 0.8)) {
      this.highAlpha = false
      this.stall = true
      this.protection = 2.65
    }
    const recovering = this.stall || this.protection > 0
    if (
      !this.highAlpha &&
      p.vector > 0 &&
      !recovering &&
      this.stunt &&
      this.pitchInput > 0.8 &&
      this.burner > 0.5 &&
      ratio > 1.2
    )
      this.highAlpha = true
    const maxBank = p.bank * (0.45 + 0.55 * smooth(0.83, 1.33, ratio))
    const targetBank = recovering ? 0 : this.rollInput * maxBank
    const rollStiff = p.roll * (0.69 + 0.31 * smooth(0.9, 1.5, ratio))
    this.rollRate += ((targetBank - this.bank) * rollStiff ** 2 - 1.78 * rollStiff * this.rollRate) * dt
    this.bank += this.rollRate * dt
    const targetSlip = this.yawInput * 0.13 * (recovering ? 0.1 : 1)
    this.slipRate += ((targetSlip - this.slip) * 40 - 11 * this.slipRate) * dt
    this.slip += this.slipRate * dt

    // A pitch command asks for a climb path. Auto-trim requests sufficient
    // lift to close the path error, subject to the same CL limit as the pilot.
    let target: number
    if (this.highAlpha) {
      target = p.alphaMax * smooth(0.3, 1, this.pitchInput)
    } else {
      const belowPower = 1 - smooth(0.12, 0.39, this.engine)
      const pilot =
        this.pitchInput > 0 && this.agl < 80 && this.time - this.lastTakeoff < 15
          ? this.pitchInput * mix(0.1, 1, smooth(1.22, 1.78, ratio))
          : this.pitchInput
      const climbOut = this.time - this.lastTakeoff
      const departure = climbOut < 9 ? 0.135 * (1 - smooth(4, 9, climbOut)) : 0
      const glide = -0.061 * belowPower - 0.063 * this.brake
      const flare =
        this.agl < 8 && this.world.airfield(this.pos.x, this.pos.z, 165) ? 1 - smooth(0, 8, this.agl) : 0
      let path =
        mix(glide, Math.max(glide, -0.032), flare) + Math.max(departure, 0.069 * smooth(0.78, 1, this.engine))
      if (pilot >= 0) path = mix(path, 0.52, pilot)
      else path = mix(path, -0.94, -pilot)
      // Limited thrust at low speed produces a natural glide. A deliberate,
      // sustained pull can still stall the wing and trigger a nose drop.
      const guard = (1 - smooth(0.97, 1.24, ratio)) * (1 - smooth(0.45, 0.87, pilot))
      path = mix(path, Math.min(path, -0.215), guard)
      if (recovering) path = -0.38
      if (this.pos.y > 4900) path = Math.min(path, mix(0.5, -0.23, smooth(4900, 5400, this.pos.y)))
      const ng = Math.cos(this.gamma) * G
      const force = (p.mass * (ng + (path - this.gamma) * v * 0.94)) / Math.max(0.32, Math.cos(this.bank))
      const requested = clamp(force, -1.6 * p.mass * G, 3.75 * p.mass * G) - thrust * Math.sin(this.alpha)
      target = (requested / Math.max(1, qs) - p.cl0) / p.slope
      const critical = mix(
        p.stall - 0.014,
        p.stall + 0.073,
        smooth(0.55, 0.92, pilot) * (1 - smooth(1.07, 1.38, ratio)),
      )
      target = clamp(target, -0.19, critical)
      if (this.stall) target = -0.045
    }
    const stiffness = p.roll + 1.65
    this.pitchRate += ((target - this.alpha) * stiffness ** 2 - 1.84 * stiffness * this.pitchRate) * dt
    // Let a jet unwind from high-alpha attitudes smoothly: the stall recovery
    // target lowers alpha without the clamp snapping it back in one tick.
    const ceiling = this.highAlpha ? p.alphaMax : Math.max(0.36, this.alpha)
    this.alpha = clamp(this.alpha + this.pitchRate * dt, -0.215, ceiling)
    if (!this.highAlpha) {
      if (!this.stall && this.protection <= 0 && (this.alpha > p.stall + 0.017 || ratio < 0.84)) {
        this.stall = true
        this.stallCount++
        this.protection = 2.65
      }
      if (this.stall && this.protection < 1.73 && ratio > 1.04) {
        this.stall = false
        this.protection = 1.08
      }
    }
    this.aim()
    airflow.copy(this.vel).normalize()
    nose.set(0, 0, -1).applyQuaternion(this.orientation)
    right.set(1, 0, 0).applyQuaternion(this.orientation)
    lift.crossVectors(right, airflow).normalize()
    // Resolve actual airflow in the moving body frame, so slip and angle of
    // attack both change the aerodynamic forces.
    tip.set(0, 1, 0).applyQuaternion(this.orientation)
    const aoa = Math.atan2(-airflow.dot(tip), airflow.dot(nose))
    const side = airflow.dot(right)
    const { cl, cd } = this.highAlpha
      ? highAlphaCoefficients(p, aoa, this.brake)
      : coefficients(p, aoa, this.brake)
    const effect = 1 - smooth(0.4, p.span * 0.9, Math.max(0, this.agl))
    const drag = qs * (cd - 0.33 * effect * p.induced * cl * cl + 0.34 * side * side)
    this.load = (qs * cl) / (p.mass * G)
    accel
      .set(0, -G, 0)
      .addScaledVector(lift, (qs * cl) / p.mass)
      .addScaledVector(airflow, -drag / p.mass)
      .addScaledVector(right, (-side * qs * 0.91) / p.mass)
      .addScaledVector(nose, thrust / p.mass)
    this.vel.addScaledVector(accel, dt)
    this.pos.addScaledVector(this.vel, dt)
    this.speed = this.vel.length()
    const next = Math.atan2(this.vel.x, -this.vel.z)
    this.yawRate = wrapAngle(next - this.course) / dt
    this.course = next
    this.gamma = Math.asin(clamp(this.vel.y / Math.max(this.speed, 0.001), -1, 1))
  }
  private contact() {
    const p = this.plane,
      pos = this.pos,
      h = this.world.height(pos.x, pos.z)
    this.agl = pos.y - Math.max(0, h) - p.gear
    if (this.agl < 310) {
      // Probe the fuselage and both tips, not just the center of gravity.
      for (const scale of [0, -0.46, 0.46]) {
        tip
          .set(scale * p.span, scale === 0 ? 0 : p.tip, scale === 0 ? -0.64 : 0)
          .applyQuaternion(this.orientation)
          .add(pos)
        const hit = this.world.hit(tip.x, tip.y, tip.z, scale === 0 ? 0.78 : 0.27)
        if (hit) {
          this.crash = hit
          return
        }
        if (scale && tip.y <= Math.max(0, this.world.height(tip.x, tip.z)) + 0.08) {
          this.crash = 'Wing strike'
          return
        }
      }
    }
    if (!this.ground && this.agl > 0) return
    const runway = this.world.airfield(pos.x, pos.z, 2)
    if (this.ground) {
      if (h < 0) {
        this.crash = 'Water contact'
        return
      }
      if (Math.abs(pos.y - h - p.gear) > 0.24) {
        this.crash = 'Rough ground'
        return
      }
      pos.y = h + p.gear
      this.agl = 0
      return
    }
    if (!runway) {
      this.crash = h <= 0 ? 'Water contact' : 'Terrain contact'
      return
    }
    const headingError = Math.asin(Math.sin(this.course - runway.heading))
    if (this.vel.y < -5.4 || this.pitch < -0.12 || this.pitch > 0.32) {
      this.crash = 'Hard landing'
      return
    }
    if (Math.abs(this.bank) > 0.27 || Math.abs(headingError) > 0.32 || this.speed > this.stallLimit * 2.15) {
      this.crash = 'Unstable approach'
      return
    }
    this.landingRate = Math.abs(this.vel.y)
    this.landingOffset = Math.abs(toStrip(runway, pos.x, pos.z).u)
    this.ground = true
    this.airTime = 0
    this.stall = false
    this.protection = 0
    this.landed = true
    this.vel.y = 0
    this.gamma = this.bank = this.slip = this.yawRate = 0
    if (p.vector > 0) {
      // Vectored jets unload the wing and leave high-alpha flight on touchdown,
      // so residual flare incidence cannot bounce a fast landing back into the air.
      // Prop aircraft keep their original rollout behaviour.
      this.alpha = 0
      this.highAlpha = false
      this.stunt = false
    }
    pos.y = h + p.gear
    this.agl = 0
    this.aim()
  }
}

// Physics clock is independent of rAF. Drop wall time on long stalls, never
// insert a large physics step. Fixed integer ticks keep tests reproducible.
export class FixedClock {
  accumulator = 0
  step(frameSeconds: number, integrate: () => void) {
    this.accumulator += clamp(frameSeconds, 0, 0.1)
    while (this.accumulator + 1e-12 >= DT) {
      integrate()
      this.accumulator = Math.max(0, this.accumulator - DT)
    }
    return clamp(this.accumulator / DT)
  }
}
