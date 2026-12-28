import { Quaternion, Vector3 } from 'three'
import {
  DT,
  G,
  SUIT,
  rhoAt,
  type Command,
  type Flyer,
  type Mode,
  type SuitTelemetry,
} from './flight'
import { World, strips, fromStrip, wrap } from './world'
import { clamp, damp, smooth, wrapAngle } from './math'

// ---------------------------------------------------------------------------
// Halcyon H1 — 6DOF thruster-powered flight suit.
//
// Mass properties, the ten-thruster table and the weighted least-squares
// control allocator are real physics: the flight-control law only asks for a
// wrench, the allocator distributes it over throttled thrusters with spool
// lags, and the rigid body integrates force, torque, gyroscopic coupling and
// pose-dependent aerodynamics at the fixed 1/120 s tick.
// ---------------------------------------------------------------------------

const MASS = 110 // kg
const IX = 18, // pitch (body X)
  IY = 6, // yaw (body Y)
  IZ = 14 // roll (body Z)
const L = 0.8 // torque reference length for allocation scaling

const BOOST_MULT = 10 // overdrive thrust multiplier while boosting
const BOOST_DRAIN = 8 // seconds of continuous boost
const BOOST_RECHARGE = 10 // seconds to refill
const V_DRY = 150 // dry forward target speed (m/s)
const V_BOOST = 430 // boost target speed (m/s, physics-limited below this)
const V_STRAFE = 35 // strafe target speed (m/s)
const A_H = 12 // normal horizontal accel cap (m/s^2)
const A_H_BOOST = 45 // boost accel cap (m/s^2)
const A_H_BRAKE = 20 // brake accel cap (m/s^2)
const A_UP = 8 // climb accel cap
const A_DOWN = 5.5 // sink accel cap
const YAW_RATE = 1.6 // commanded yaw rate (rad/s)
const TILT_MAX = 1.52 // rad (~87 deg, lets forward thrust tilt near-horizontal)
const IDLE_LEAN = 1.15 // rad free-fall dive lean at full forward demand

type Thruster = {
  name: string
  r: [number, number, number]
  n: [number, number, number]
  max: number
  tau: number
}
// Force directions n are the thrust vectors (exhaust points the other way).
// Order matches telemetry/audio: boots L/R, palms L/R, back L/R, shoulders L/R, hips L/R.
export const SUIT_THRUSTERS: Thruster[] = [
  { name: 'bootL', r: [-0.16, -0.82, 0], n: [0, 1, 0], max: 850, tau: 0.09 },
  { name: 'bootR', r: [0.16, -0.82, 0], n: [0, 1, 0], max: 850, tau: 0.09 },
  { name: 'palmL', r: [-0.42, 0.02, -0.2], n: [0, 0.8, -0.6], max: 400, tau: 0.06 },
  { name: 'palmR', r: [0.42, 0.02, -0.2], n: [0, 0.8, -0.6], max: 400, tau: 0.06 },
  { name: 'backL', r: [-0.18, 0.1, 0.2], n: [0, 0, -1], max: 600, tau: 0.07 },
  { name: 'backR', r: [0.18, 0.1, 0.2], n: [0, 0, -1], max: 600, tau: 0.07 },
  { name: 'shldL', r: [-0.28, 0.36, 0], n: [-0.349, 0.937, 0], max: 200, tau: 0.03 },
  { name: 'shldR', r: [0.28, 0.36, 0], n: [0.349, 0.937, 0], max: 200, tau: 0.03 },
  { name: 'hipL', r: [-0.22, -0.32, 0.1], n: [-0.55, 0, -0.835], max: 300, tau: 0.03 },
  { name: 'hipR', r: [0.22, -0.32, 0.1], n: [0.55, 0, -0.835], max: 300, tau: 0.03 },
]
const NT = SUIT_THRUSTERS.length
const W_FORCE = [1.0, 1.35, 1.05, 1.15, 0.55, 1.05] // rows Fx,Fy,Fz,τx/L,τy/L,τz/L
const SUIT_DRY_TOTAL = SUIT_THRUSTERS.reduce((s, t) => s + t.max, 0)

// Allocation matrix B (6 rows × 10 thrusters): force rows n_i, torque rows (r×n)/L.
const B: number[][] = Array.from({ length: 6 }, () => new Array<number>(NT).fill(0))
for (let i = 0; i < NT; i++) {
  const { r, n } = SUIT_THRUSTERS[i]
  B[0][i] = n[0]
  B[1][i] = n[1]
  B[2][i] = n[2]
  const tx = r[1] * n[2] - r[2] * n[1]
  const ty = r[2] * n[0] - r[0] * n[2]
  const tz = r[0] * n[1] - r[1] * n[0]
  B[3][i] = tx / L
  B[4][i] = ty / L
  B[5][i] = tz / L
}
// Weighted regularised pseudo-inverse P (10 × 6) for u ≈ P·w, computed for
// a given force-row weight multiplier (torque rows keep their weights).
function makeP(forceScale: number): number[][] {
  const W = W_FORCE.map((w, k) => (k < 3 ? w * forceScale : w))
  const A: number[][] = Array.from({ length: NT }, () => new Array<number>(NT).fill(0))
  const RHS: number[][] = Array.from({ length: NT }, () => new Array<number>(6).fill(0))
  for (let i = 0; i < NT; i++)
    for (let j = 0; j < NT; j++)
      for (let k = 0; k < 6; k++) A[i][j] += B[k][i] * W[k] * W[k] * B[k][j]
  for (let i = 0; i < NT; i++) A[i][i] += 0.02
  for (let i = 0; i < NT; i++)
    for (let k = 0; k < 6; k++) RHS[i][k] = B[k][i] * W[k] * W[k]
  // Gauss-Jordan inverse of A times RHS.
  for (let i = 0; i < NT; i++) {
    let piv = i
    for (let j = i + 1; j < NT; j++) if (Math.abs(A[j][i]) > Math.abs(A[piv][i])) piv = j
    const t = A[i]; A[i] = A[piv]; A[piv] = t
    const tr = RHS[i]; RHS[i] = RHS[piv]; RHS[piv] = tr
    const d = A[i][i]
    for (let k = 0; k < NT; k++) A[i][k] /= d
    for (let k = 0; k < 6; k++) RHS[i][k] /= d
    for (let j = 0; j < NT; j++) {
      if (j === i) continue
      const f = A[j][i]
      if (!f) continue
      for (let k = 0; k < NT; k++) A[j][k] -= f * A[i][k]
      for (let k = 0; k < 6; k++) RHS[j][k] -= f * RHS[i][k]
    }
  }
  return RHS
}
const P_NORMAL = makeP(1)
// Torque-priority matrix used while the attitude error is large: a far-off
// attitude can make the world force wrench impossible in the current body
// frame, and the allocator must still rotate rather than give up.
const P_TORQUE = makeP(0.12)
const P = P_NORMAL

const allocScratch = new Float64Array(NT)
const allocNext = new Float64Array(NT)
const allocRes = new Float64Array(6)
// Weighted bounded least squares: projected preconditioned iterations with
// clamping. `caps` holds per-thruster upper limits (N). Returns residual ratio.
export function allocate(
  w: ArrayLike<number>,
  caps: ArrayLike<number>,
  out: Float64Array,
  Mat: number[][] = P,
): number {
  for (let i = 0; i < NT; i++) {
    let s = 0
    for (let k = 0; k < 6; k++) s += Mat[i][k] * w[k]
    allocScratch[i] = clamp(s, 0, caps[i])
  }
  for (let it = 0; it < 14; it++) {
    for (let k = 0; k < 6; k++) {
      let s = w[k]
      for (let i = 0; i < NT; i++) s -= B[k][i] * allocScratch[i]
      allocRes[k] = s
    }
    let changed = false
    for (let i = 0; i < NT; i++) {
      let d = 0
      for (let k = 0; k < 6; k++) d += Mat[i][k] * allocRes[k]
      const v = clamp(allocScratch[i] + d, 0, caps[i])
      if (Math.abs(v - allocScratch[i]) > 1e-12) changed = true
      allocNext[i] = v
    }
    for (let i = 0; i < NT; i++) allocScratch[i] = allocNext[i]
    if (!changed) break
  }
  let num = 0,
    den = 0
  for (let k = 0; k < 6; k++) {
    let s = 0
    for (let i = 0; i < NT; i++) s += B[k][i] * allocScratch[i]
    const e = (w[k] - s) * W_FORCE[k]
    num += e * e
    den += (w[k] * W_FORCE[k]) ** 2
  }
  for (let i = 0; i < NT; i++) out[i] = allocScratch[i]
  return den > 1e-12 ? Math.sqrt(num / den) : 0
}

// Atmosphere helper (speed of sound by ISA temperature lapse).
export function speedOfSound(y: number) {
  const T = 288.15 - 0.0065 * clamp(y, 0, 11000)
  return Math.sqrt(1.4 * 287.05 * T)
}

// Scratch objects (module-level, reused) — hot-path allocation free.
const qYaw = new Quaternion(), qLean = new Quaternion(), qBank = new Quaternion()
const qDes = new Quaternion(), qInv = new Quaternion(), qErr = new Quaternion()
const vA = new Vector3(), vB = new Vector3(), vC = new Vector3()
const vFwd = new Vector3(), vRight = new Vector3(), vUp = new Vector3(), vF = new Vector3()
const vFb = new Vector3(), vW = new Vector3(), vDrag = new Vector3()
const vH = new Vector3(), vDes = new Vector3(), vTmp = new Vector3(), vAb = new Vector3()
const wDes = new Float64Array(6), capsScratch = new Float64Array(NT)
const AX = new Vector3(1, 0, 0), AY = new Vector3(0, 1, 0), AZ = new Vector3(0, 0, 1)

type Landing = 'air' | 'ready' | 'bounce' | 'locked'

export class SuitFlight implements Flyer {
  readonly world: World
  readonly pos = new Vector3()
  readonly vel = new Vector3()
  readonly previous = new Vector3()
  readonly orientation = new Quaternion()
  readonly prevOrientation = new Quaternion()
  speed = 0
  course = 0
  gamma = 0
  bank = 0
  alpha = 0
  slip = 0
  throttle = 0
  engine = 0
  brake = 0
  burner = 0
  time = 0
  lastTakeoff = -100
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
  highAlpha = false
  rollInput = 0
  mode: Mode = 'free'
  field = 0
  craft = 3
  readonly suit: SuitTelemetry = {
    thrust: 0,
    boost: 0,
    charge: 1,
    boosting: false,
    gLoad: 1,
    saturation: 0,
    landing: 'air',
    idle: false,
    mach: 0,
    speedOfSound: 340.3,
    omegaX: 0,
    omegaY: 0,
    omegaZ: 0,
    thruster: new Array<number>(NT).fill(0),
  }
  // Internal state.
  omega = new Vector3()
  yaw = 0
  fwdIn = 0
  strafeIn = 0
  liftIn = 0
  yawIn = 0
  brakeIn = 0
  readonly thrust = new Float64Array(NT) // actual thruster thrust (N)
  charge = 1
  boostVis = 0
  idle = false
  landing: Landing = 'air'
  sat = 0
  private anchorX = 0
  private anchorZ = 0
  private altAnchor = 0
  private hoverAnchor = true
  private bounceUntil = -1
  private lastTime = -1
  get plane() {
    return SUIT
  }
  get heading() {
    vFwd.set(0, 0, -1).applyQuaternion(this.orientation)
    return Math.atan2(vFwd.x, -vFwd.z)
  }
  get pitch() {
    vFwd.set(0, 0, -1).applyQuaternion(this.orientation)
    return Math.asin(clamp(vFwd.y, -1, 1))
  }
  constructor(world: World) {
    this.world = world
  }

  // ----- helpers -----------------------------------------------------------
  private headingVectors() {
    const s = Math.sin(this.yaw), c = Math.cos(this.yaw)
    vH.set(s, 0, -c) // forward on the horizontal plane
    vRight.set(c, 0, s)
  }
  private primeTrim() {
    // Pre-fill thrusters with the wrench the assist would ask for at rest.
    this.headingVectors()
    vFb.set(0, MASS * G, 0).applyQuaternion(qInv.copy(this.orientation).invert())
    wDes[0] = vFb.x
    wDes[1] = vFb.y
    wDes[2] = vFb.z
    wDes[3] = wDes[4] = wDes[5] = 0
    for (let i = 0; i < NT; i++) capsScratch[i] = SUIT_THRUSTERS[i].max
    allocate(wDes, capsScratch, this.thrust)
    this.anchorX = this.pos.x
    this.anchorZ = this.pos.z
    this.altAnchor = this.pos.y
  }

  anchor() {
    this.anchorX = this.pos.x
    this.anchorZ = this.pos.z
    this.altAnchor = this.pos.y
  }

  // ----- lifecycle ----------------------------------------------------------
  sync() {
    this.previous.copy(this.pos)
    this.prevOrientation.copy(this.orientation)
  }
  align() {
    this.sync()
  }
  reset(mode: Mode, craft = 3, field = 0) {
    this.mode = mode
    this.craft = craft
    this.field = field
    this.time = 0
    this.airTime = 0
    this.crash = ''
    this.stall = false
    this.stallCount = 0
    this.protection = 0
    this.highAlpha = false
    this.alpha = this.slip = this.gamma = 0
    this.bank = 0
    this.speed = 0
    this.course = 0
    this.throttle = this.engine = this.brake = this.burner = 0
    this.lastTakeoff = -100
    this.landed = false
    this.landingRate = this.landingOffset = 0
    this.omega.set(0, 0, 0)
    this.vel.set(0, 0, 0)
    this.orientation.identity()
    this.fwdIn = this.strafeIn = this.liftIn = this.yawIn = this.brakeIn = 0
    this.rollInput = 0
    this.charge = 1
    this.boostVis = 0
    this.idle = false
    this.landing = 'air'
    this.sat = 0
    this.bounceUntil = -1
    this.lastTime = 0
    this._bounced = false
    this.thrust.fill(0)
    const s = strips[field]
    if (mode === 'takeoff') {
      const a = fromStrip(s, 0, s.length / 2 - 88)
      this.pos.set(a.x, s.alt + SUIT.gear, a.z)
      this.ground = true
      this.landed = false
      this.yaw = s.heading
      this.orientation.setFromAxisAngle(AY, -this.yaw)
      this.agl = 0
      this.landing = 'air'
      this.hoverAnchor = true
    } else {
      this.ground = false
      if (mode === 'course') {
        this.pos.set(810, 298, 2280)
        this.yaw = 0
        this.speed = 65
        this.vel.set(0, 0, -65)
      } else if (mode === 'approach') {
        const a = fromStrip(s, 0, s.length / 2 + 300)
        const base = Math.max(s.alt, Math.max(0, this.world.height(a.x, a.z)))
        this.pos.set(a.x, base + SUIT.gear + 25, a.z)
        this.yaw = s.heading
        this.speed = 10
        vH.set(Math.sin(this.yaw), 0, -Math.cos(this.yaw))
        this.vel.set(vH.x * 10, -0.8, vH.z * 10)
      } else {
        // Free flight: hover 12 m above Port Sol.
        this.pos.set(s.x, s.alt + SUIT.gear + 12, s.z)
        this.yaw = s.heading
      }
      this.orientation.setFromAxisAngle(AY, -this.yaw)
      this.speed = this.vel.length()
      this.agl = this.pos.y - SUIT.gear - Math.max(0, this.world.height(this.pos.x, this.pos.z))
      this.primeTrim()
    }
    this.updateDerived()
    this.updateTelemetry()
    this.sync()
  }

  relaunch(anchor: Vector3, target: Vector3) {
    const time = this.time
    this.reset('course', this.craft, this.field)
    this.pos.copy(anchor)
    this.yaw = Math.atan2(target.x - anchor.x, anchor.z - target.z)
    this.orientation.setFromAxisAngle(AY, -this.yaw)
    this.vel.set(Math.sin(this.yaw) * 65, 0, -Math.cos(this.yaw) * 65)
    this.time = time
    this.lastTime = time
    this.speed = 65
    this.agl = this.pos.y - SUIT.gear - Math.max(0, this.world.height(this.pos.x, this.pos.z))
    this.primeTrim()
    this.updateDerived()
    this.updateTelemetry()
    this.sync()
  }

  // ----- derived quantities -------------------------------------------------
  private updateDerived() {
    this.speed = this.vel.length()
    const hsp = Math.hypot(this.vel.x, this.vel.z)
    vFwd.set(0, 0, -1).applyQuaternion(this.orientation)
    const heading = Math.atan2(vFwd.x, -vFwd.z)
    this.bank = Math.atan2(-vRight.set(1, 0, 0).applyQuaternion(this.orientation).y, vUp.set(0, 1, 0).applyQuaternion(this.orientation).y)
    this.gamma = Math.asin(clamp(this.vel.y / Math.max(this.speed, 1e-3), -1, 1))
    this.course = hsp > 2 ? Math.atan2(this.vel.x, -this.vel.z) : heading
  }

  private updateTelemetry() {
    const s = this.suit
    let sum = 0
    for (let i = 0; i < NT; i++) {
      const fr = clamp(this.thrust[i] / SUIT_THRUSTERS[i].max, 0, 1)
      s.thruster[i] = fr
      sum += this.thrust[i]
    }
    s.thrust = clamp(sum / SUIT_DRY_TOTAL, 0, 4)
    this.engine = s.thrust
    this.throttle = clamp(s.thrust, 0, 1)
    s.boost = this.boostVis
    this.burner = this.boostVis
    s.charge = this.charge
    s.boosting = this.boostingActive
    s.saturation = this.sat
    s.idle = this.idle
    s.landing = this.landing
    s.omegaX = this.omega.x
    s.omegaY = this.omega.y
    s.omegaZ = this.omega.z
    s.speedOfSound = speedOfSound(this.pos.y)
    s.mach = this.speed / s.speedOfSound
    const aRaw = (this.vel.y - this.prevVelY) / Math.max(this.lastDt, 1e-6)
    s.gLoad = clamp(1 + aRaw / G, -6, 12)
    this.load = s.gLoad
  }
  private boostingActive = false
  private prevVelY = 0
  private lastDt = DT

  // ----- aerodynamics -------------------------------------------------------
  private aerodynamic(force: Vector3) {
    force.set(0, 0, 0)
    if (this.speed < 0.01) return
    const rho = rhoAt(this.pos.y)
    // Body-frame velocity.
    vA.copy(this.vel).applyQuaternion(qInv.copy(this.orientation).invert())
    const vmag = this.speed
    // Pose blend: cruise streamlining from forward speed along the heading
    // (pose, not attitude: a leaned body still streams along its long axis);
    // airbrake from brake.
    const vf = this.vel.x * Math.sin(this.yaw) - this.vel.z * Math.cos(this.yaw)
    const sf = smooth(8, 30, vf)
    const ab = clamp(this.brakeIn, 0, 1)
    const base = [0.72, 0.18, 0.72]
    const cruise = [0.42, 0.2, 0.2]
    const airbrake = [1.05, 0.95, 1.0]
    const mach = vmag / speedOfSound(this.pos.y)
    const tf = 1 + 0.75 * smooth(0.62, 1.05, mach)
    const comp = [vA.x, vA.y, vA.z]
    for (let k = 0; k < 3; k++) {
      let c = base[k] + (cruise[k] - base[k]) * sf
      c += (airbrake[k] - c) * ab
      const f = -0.5 * rho * vmag * c * tf * comp[k]
      if (k === 0) vAb.x = f
      else if (k === 1) vAb.y = f
      else vAb.z = f
    }
    vA.copy(vAb).applyQuaternion(this.orientation)
    force.copy(vA)
    // Idle glide lift: a belly-down body at an angle of attack to its fall
    // develops body lift perpendicular to the airflow (flattens dives and
    // gives a controllable forward glide when leaned into the fall).
    if (this.idle && vmag > 6 && this.vel.y < 2) {
      const down = clamp(-vFwd.set(0, 0, -1).applyQuaternion(this.orientation).y, 0, 1)
      const alpha = Math.asin(down)
      const cl = 0.9 * Math.sin(2 * alpha)
      const lift = 0.5 * rho * vmag * vmag * 0.34 * cl
      if (lift > 0) {
        // Lift direction: perpendicular to velocity in the vertical plane,
        // oriented forward/up for a forward-leaning body.
        vA.copy(this.vel).multiplyScalar(1 / vmag) // vhat (world)
        vB.set(Math.cos(this.yaw), 0, Math.sin(this.yaw)) // heading right
        vAb.crossVectors(vB, vA).normalize()
        force.addScaledVector(vAb, lift)
      }
    }
  }

  // ----- main tick -----------------------------------------------------------
  step(input: Command, dt = DT) {
    if (this.crash) return
    if (this.time < this.lastTime - 1e-6) this.lastTime = this.time // safety
    this.sync()
    this.lastDt = dt
    this.time += dt
    this.prevVelY = this.vel.y
    // Smoothed pilot demands.
    this.fwdIn = damp(this.fwdIn, clamp(input.pitch ?? 0, -1, 1), 10, dt)
    this.strafeIn = damp(this.strafeIn, clamp(input.strafe ?? 0, -1, 1), 10, dt)
    this.liftIn = damp(this.liftIn, clamp(input.lift ?? 0, -1, 1), 10, dt)
    this.yawIn = damp(this.yawIn, clamp(input.yaw ?? 0, -1, 1), 10, dt)
    this.brakeIn = damp(this.brakeIn, input.brake ? 1 : 0, 12, dt)
    this.rollInput = this.strafeIn
    // Boost capacitor.
    this.boostingActive =
      !!input.stunt && !this.ground && this.charge > 0.04 && this.liftIn > -0.9
    if (this.boostingActive) this.charge = Math.max(0, this.charge - dt / BOOST_DRAIN)
    else this.charge = Math.min(1, this.charge + (dt / BOOST_RECHARGE) * (this.charge < 1 ? 1 : 0))
    this.boostVis = damp(this.boostVis, this.boostingActive ? 1 : 0, 9, dt)

    if (this.ground) this.groundStep(dt)
    else this.fly(dt)

    // World seam wrap (adjust interpolation endpoints with the position).
    const x = wrap(this.pos.x), z = wrap(this.pos.z)
    this.previous.x += x - this.pos.x
    this.previous.z += z - this.pos.z
    this.pos.x = x
    this.pos.z = z

    if (!this.ground) this.contact()
    this.updateDerived()
    this.updateTelemetry()
  }

  // Grounded state: stand, wait for climb demand, spool up and lift off.
  private groundStep(dt: number) {
    const w = this.world.height(this.pos.x, this.pos.z)
    const surface = Math.max(0, w)
    this.pos.y = surface + SUIT.gear
    this.agl = 0
    this.vel.set(0, 0, 0)
    this.omega.set(0, 0, 0)
    this.orientation.setFromAxisAngle(AY, -this.yaw)
    this.idle = false
    this.landing = this.landed ? 'locked' : 'air'
    // Yaw on the ground.
    this.yaw = wrapAngle(this.yaw + this.yawIn * 0.9 * dt)
    this.headingVectors()
    if (this.liftIn > 0.45) {
      // Vertical launch wrench (upright) through the same allocator.
      vFb.set(0, MASS * G * (1.02 + 0.35 * Math.max(0, this.liftIn - 0.45)), 0).applyQuaternion(
        qInv.copy(this.orientation).invert(),
      )
      wDes[0] = vFb.x
      wDes[1] = vFb.y
      wDes[2] = vFb.z
      wDes[3] = wDes[4] = wDes[5] = 0
      for (let i = 0; i < NT; i++) capsScratch[i] = SUIT_THRUSTERS[i].max
      this.sat = allocate(wDes, capsScratch, allocScratch)
      this.spool(allocScratch, dt)
      let fy = 0
      for (let i = 0; i < NT; i++) fy += B[1][i] * this.thrust[i]
      if (fy > MASS * G) {
        this.ground = false
        this.landed = false
        this.lastTakeoff = this.time
        this.pos.y += 0.02
        this.vel.y = 0.4
        this.anchorX = this.pos.x
        this.anchorZ = this.pos.z
        this.altAnchor = this.pos.y
        this.airTime = 0
        this._bounced = false
      }
    } else {
      // Idle on the ground: thrusters wind down.
      this.sat = 0
      this.spool(allocScratch.fill(0), dt)
    }
  }

  private spool(u: Float64Array, dt: number) {
    for (let i = 0; i < NT; i++) {
      const a = 1 - Math.exp(-dt / SUIT_THRUSTERS[i].tau)
      this.thrust[i] += (u[i] - this.thrust[i]) * a
    }
  }

  private fly(dt: number) {
    const agl = this.pos.y - SUIT.gear - Math.max(0, this.world.height(this.pos.x, this.pos.z))
    this.agl = agl
    this.airTime += dt
    if (this.bounceUntil > 0 && this.time > this.bounceUntil) {
      this.bounceUntil = -1
      if (this.landing === 'bounce') this.landing = 'air'
    }
    this.headingVectors()
    // Yaw.
    this.yaw = wrapAngle(this.yaw + this.yawIn * YAW_RATE * dt)

    // --- aerodynamic forces (used as feed-forward) ---
    this.aerodynamic(vDrag)

    // --- idle free-fall mode ---
    this.idle = this.liftIn <= -0.9 && !this.ground
    const hsp = Math.hypot(this.vel.x, this.vel.z)

    // Precision blend near the ground at low speed (fades with altitude and speed).
    const precision = (1 - smooth(6, 14, agl)) * (1 - smooth(6, 16, hsp))
    // --- desired acceleration (assist) ---
    const aDes = vTmp.set(0, 0, 0)
    if (this.idle) {
      // Lifters idle: attitude stabilisers only, gravity rules.
    } else {
      const hCap = this.boostingActive
        ? A_H_BOOST
        : this.brakeIn > 0.5
          ? A_H_BRAKE
          : A_H
      const vMax = (this.boostingActive && this.fwdIn > 0.05 ? V_BOOST : V_DRY) *
        (1 - precision * 0.85)
      // Brake overrides horizontal stick demand: it is always a hard stop.
      const neutralH =
        this.brakeIn > 0.5 || (Math.abs(this.fwdIn) < 0.05 && Math.abs(this.strafeIn) < 0.05)
      let ax = 0, az = 0
      if (neutralH) {
        if (hsp > 1.5) {
          // Stopping: velocity damping only, the hold point follows until nearly still.
          this.anchorX = this.pos.x
          this.anchorZ = this.pos.z
          ax = clamp(-this.vel.x * 3.4, -hCap, hCap)
          az = clamp(-this.vel.z * 3.4, -hCap, hCap)
        } else {
          // Position anchor hold, wrap-aware.
          const dx = wrap(this.anchorX - this.pos.x)
          const dz = wrap(this.anchorZ - this.pos.z)
          ax = clamp(dx * 1.4 - this.vel.x * 3.4, -hCap, hCap)
          az = clamp(dz * 1.4 - this.vel.z * 3.4, -hCap, hCap)
        }
      } else {
        // Velocity/direction command.
        this.anchorX = this.pos.x
        this.anchorZ = this.pos.z
        vDes
          .copy(vH)
          .multiplyScalar(this.fwdIn * vMax)
          .addScaledVector(vRight, this.strafeIn * V_STRAFE * (1 - precision * 0.7))
        ax = clamp((vDes.x - this.vel.x) * 3.2, -hCap, hCap)
        az = clamp((vDes.z - this.vel.z) * 3.2, -hCap, hCap)
      }
      aDes.x = ax
      aDes.z = az
      // Vertical channel.
      if (Math.abs(this.liftIn) < 0.08) {
        if (!this.hoverAnchor) {
          this.altAnchor = this.pos.y
          this.hoverAnchor = true
        }
        aDes.y = clamp((this.altAnchor - this.pos.y) * 1.6 - this.vel.y * 4.2, -A_DOWN, A_UP)
      } else {
        this.hoverAnchor = false
        this.altAnchor = this.pos.y
        const capUp = A_UP * (1 - precision * 0.5)
        const capDown = A_DOWN * (1 - precision * 0.75)
        aDes.y = this.liftIn > 0 ? this.liftIn * capUp : this.liftIn * capDown
      }
      // Precision descent governor near the ground at low speed: caps the sink
      // rate along a gentle curve and auto-flares so slow landings settle
      // softly while fast passes stay the pilot's responsibility.
      if (precision > 0.05 && this.liftIn <= 0.05) {
        const vyFloor = -(0.55 + 0.28 * Math.max(0, agl))
        if (this.vel.y < vyFloor) {
          const assist = Math.min(A_UP * 1.2, (vyFloor - this.vel.y) * 4.5)
          aDes.y = Math.max(aDes.y, assist)
        }
      }
      // Ceiling.
      if (this.pos.y > 4900) {
        const cap = mixNum(0.5, -0.6, smooth(4900, 5400, this.pos.y))
        if (aDes.y > cap * A_UP) aDes.y = cap * A_UP
      }
    }

    // --- desired thrust force (world) ---
    // F_thrust = m*(aDes - g) - F_drag
    vF.set(0, 0, 0)
    if (!this.idle) {
      vF.set(aDes.x * MASS - vDrag.x, (aDes.y + G) * MASS - vDrag.y, aDes.z * MASS - vDrag.z)
      if (this.brakeIn > 0.5 && hsp > 1.5) {
        // Brake: direct backward thrust (airbrake drag adds on top; do not cancel it).
        const k = 1200 / hsp
        vF.x = -this.vel.x * k
        vF.z = -this.vel.z * k
      }
      // Ceiling hard cap: no upward force past 5400 m (and clamp y later).
    }
    // --- attitude target ---
    let lean = 0,
      bank = 0
    if (this.idle) {
      lean = this.fwdIn * IDLE_LEAN
      bank = this.strafeIn * 0.7
      const lim = 1.2
      const m = Math.hypot(lean, bank)
      if (m > lim) {
        lean *= lim / m
        bank *= lim / m
      }
    } else {
      const ff = vF.dot(vH),
        fr = vF.dot(vRight)
      const fy = Math.max(vF.y, 0.2 * MASS * G)
      lean = Math.atan2(ff, fy)
      bank = Math.atan2(fr, fy)
      const maxTilt = TILT_MAX * (1 - 0.72 * precision)
      const mt = Math.hypot(lean, bank)
      if (mt > maxTilt) {
        lean *= maxTilt / mt
        bank *= maxTilt / mt
      }
    }
    qYaw.setFromAxisAngle(AY, -this.yaw)
    qLean.setFromAxisAngle(AX, -lean)
    qBank.setFromAxisAngle(AZ, -bank)
    qDes.copy(qYaw).multiply(qLean).multiply(qBank)
    // Attitude error in body frame.
    qInv.copy(this.orientation).invert()
    qErr.copy(qInv).multiply(qDes)
    if (qErr.w < 0) qErr.set(-qErr.x, -qErr.y, -qErr.z, -qErr.w)
    const vlen = Math.hypot(qErr.x, qErr.y, qErr.z)
    const ang = 2 * Math.atan2(vlen, qErr.w)
    const kScale = vlen > 1e-9 ? ang / vlen : 2
    const errX = qErr.x * kScale,
      errY = qErr.y * kScale,
      errZ = qErr.z * kScale
    let wx = errX * 4.6,
      wy = errY * 4.6,
      wz = errZ * 6
    const wMax = precision > 0.5 ? 0.8 : 1.7
    const wm = Math.hypot(wx, wy, wz)
    if (wm > wMax) {
      const k = wMax / wm
      wx *= k
      wy *= k
      wz *= k
    }
    // Rate controller, with per-axis acceleration limits sized to the available
    // torque authority (pitch nose-down is stronger than nose-up).
    let ax2 = 10 * (wx - this.omega.x),
      ay2 = 8 * (wy - this.omega.y),
      az2 = 12 * (wz - this.omega.z)
    const lim = precision > 0.5 ? 0.35 : 1
    ax2 = clamp(ax2, -14 * lim, 9 * lim)
    ay2 = clamp(ay2, -12 * lim, 12 * lim)
    az2 = clamp(az2, -14 * lim, 14 * lim)
    // τ = I α + ω × (I ω)
    const gx = (IZ - IY) * this.omega.y * this.omega.z
    const gy = (IX - IZ) * this.omega.z * this.omega.x
    const gz = (IY - IX) * this.omega.x * this.omega.y
    const tx = IX * ax2 + gx,
      ty = IY * ay2 + gy,
      tz = IZ * az2 + gz

    // --- wrench to body frame & allocate ---
    if (this.idle) vF.set(0, 0, 0)
    vFb.copy(vF).applyQuaternion(qInv)
    wDes[0] = vFb.x
    wDes[1] = vFb.y
    wDes[2] = vFb.z
    wDes[3] = tx / L
    wDes[4] = ty / L
    wDes[5] = tz / L
    const cap = this.boostingActive ? BOOST_MULT : 1
    for (let i = 0; i < NT; i++) capsScratch[i] = SUIT_THRUSTERS[i].max * cap
    this.sat = allocate(wDes, capsScratch, allocScratch, ang > 0.45 ? P_TORQUE : P_NORMAL)
    this.spool(allocScratch, dt)

    // --- actual wrench from spooled thrusters ---
    let fbx = 0,
      fby = 0,
      fbz = 0,
      tbx = 0,
      tby = 0,
      tbz = 0
    for (let i = 0; i < NT; i++) {
      const t = this.thrust[i]
      fbx += B[0][i] * t
      fby += B[1][i] * t
      fbz += B[2][i] * t
      tbx += B[3][i] * t * L
      tby += B[4][i] * t * L
      tbz += B[5][i] * t * L
    }
    vW.set(fbx, fby, fbz).applyQuaternion(this.orientation).add(vDrag)
    // integrate translation (semi-implicit)
    this.vel.x += (vW.x / MASS) * dt
    this.vel.y += (vW.y / MASS - G) * dt
    this.vel.z += (vW.z / MASS) * dt
    if (this.pos.y > 5400) this.vel.y = Math.min(this.vel.y, 0)
    this.pos.addScaledVector(this.vel, dt)
    // integrate rotation (body frame)
    this.omega.x += ((tbx - gx) / IX) * dt
    this.omega.y += ((tby - gy) / IY) * dt
    this.omega.z += ((tbz - gz) / IZ) * dt
    const wmag = this.omega.length()
    if (wmag > 6) this.omega.multiplyScalar(6 / wmag)
    // quaternion exponential map
    const hx = this.omega.x * dt * 0.5,
      hy = this.omega.y * dt * 0.5,
      hz = this.omega.z * dt * 0.5
    const ha = Math.hypot(hx, hy, hz)
    const s = ha > 1e-9 ? Math.sin(ha) / ha : 1
    vA.set(hx * s, hy * s, hz * s) // vector part of incremental quaternion (w=cos ha)
    vB.copy(vA)
    const qw = Math.cos(ha)
    const ox = this.orientation.x, oy = this.orientation.y, oz = this.orientation.z, ow = this.orientation.w
    this.orientation.set(
      ow * vB.x + ox * qw + oy * vB.z - oz * vB.y,
      ow * vB.y - ox * vB.z + oy * qw + oz * vB.x,
      ow * vB.z + ox * vB.y - oy * vB.x + oz * qw,
      ow * qw - ox * vB.x - oy * vB.y - oz * vB.z,
    )
    this.orientation.normalize()
    if (!Number.isFinite(this.vel.x + this.pos.y + this.orientation.w)) {
      this.crash = 'Tumble'
    }
  }

  // --- landing / crash detection ----------------------------------------------
  private contact() {
    const pos = this.pos
    const hAt = (x: number, z: number) => this.world.height(x, z)
    const h = hAt(pos.x, pos.z)
    const surface = Math.max(0, h)
    this.agl = pos.y - SUIT.gear - surface
    // Obstacle / body sphere collision (checks a mid sample at high speed to reduce tunnelling).
    const spheres: [number, number, number, number][] = [
      [0, 0.62, 0, 0.3],
      [0, 0.15, 0, 0.4],
      [0, -0.35, 0, 0.34],
    ]
    const steps = this.speed > 60 ? 3 : 1
    for (let sp = 1; sp <= steps; sp++) {
      vA.lerpVectors(this.previous, pos, sp / steps)
      // orientation blends between previous and current
      vB.set(0, 0, 0)
      for (const [ox, oy, oz, r] of spheres) {
        vC.set(ox, oy, oz).applyQuaternion(this.orientation).add(vA)
        const hit = this.world.hit(vC.x, vC.y, vC.z, r)
        if (hit) {
          this.crash = hit
          return
        }
        const ground = Math.max(0, hAt(vC.x, vC.z))
        if (vC.y - r < ground) {
          this.crash = h <= 0.05 && ground <= 0 ? 'Water contact' : 'Terrain contact'
          return
        }
      }
    }
    // Water surface contact (hovering above is fine).
    if (h <= 0.05 && pos.y - SUIT.gear <= 0.05) {
      this.crash = 'Water contact'
      return
    }
    if (this.agl > 0) {
      // Landing readiness for HUD/tests when close and gentle.
      if (this.agl < 6 && this.vel.y > -4 && Math.hypot(this.vel.x, this.vel.z) < 7 && this.bank < 0.32)
        if (this.landing === 'air') this.landing = 'ready'
      if (this.agl > 3) this._bounced = false
      return
    }
    // Feet at the surface.
    const slope = (() => {
      const dx = (hAt(pos.x + 2, pos.z) - hAt(pos.x - 2, pos.z)) / 4
      const dz = (hAt(pos.x, pos.z + 2) - hAt(pos.x, pos.z - 2)) / 4
      return Math.atan(Math.hypot(dx, dz))
    })()
    const up = vUp.set(0, 1, 0).applyQuaternion(this.orientation)
    const tilt = Math.acos(clamp(up.y, -1, 1))
    const sink = Math.max(0, -this.vel.y)
    const gs = Math.hypot(this.vel.x, this.vel.z)
    const LIM = { sink: 4.0, gs: 7.0, tilt: 18 * (Math.PI / 180), slope: 15 * (Math.PI / 180) }
    const hard = (v: number, lim: number) => v > lim * 1.3
    if (h <= 0.05) {
      this.crash = 'Water contact'
      return
    }
    if (
      slope <= LIM.slope &&
      tilt <= LIM.tilt &&
      sink <= LIM.sink &&
      gs <= LIM.gs
    ) {
      // Safe landing: stand on the terrain.
      this.landingRate = sink
      this.landed = true
      this.ground = true
      this.vel.set(0, 0, 0)
      this.omega.set(0, 0, 0)
      pos.y = h + SUIT.gear
      this.agl = 0
      this.orientation.setFromAxisAngle(AY, -this.yaw)
      this.airTime = 0
      this.idle = false
      this.landing = 'locked'
      this.hoverAnchor = true
      this.anchorX = pos.x
      this.anchorZ = pos.z
      this.altAnchor = pos.y
      return
    }
    const severe =
      slope > LIM.slope || hard(sink, LIM.sink) || hard(gs, LIM.gs) || hard(tilt, LIM.tilt)
    if (!severe && !this._bounced) {
      // Soft-fail band: one forgiving bounce; recovering above 3 m AGL re-arms it.
      this._bounced = true
      this.bounceUntil = this.time + 0.5
      this.landing = 'bounce'
      this.vel.y = Math.min(1.5, 0.4 * Math.abs(this.vel.y) + 0.5)
      this.vel.x *= 0.5
      this.vel.z *= 0.5
      this.omega.multiplyScalar(0.5)
      pos.y = surface + SUIT.gear + 0.04
      this.agl = 0.04
      this.hoverAnchor = true
      this.anchorX = pos.x
      this.anchorZ = pos.z
      this.altAnchor = pos.y
      return
    }
    // Crash: pick the most descriptive label.
    if (slope > LIM.slope) this.crash = 'Steep slope'
    else if (tilt > LIM.tilt && !hard(sink, LIM.sink)) this.crash = 'Tumble'
    else if (gs > LIM.gs && sink <= LIM.sink) this.crash = 'Tumble'
    else this.crash = 'Hard landing'
  }
  private _bounced = false
}

function mixNum(a: number, b: number, t: number) {
  return a + (b - a) * clamp(t)
}
// Re-export commonly used helpers for tests.
export const SUIT_CONSTANTS = {
  mass: MASS,
  inertia: [IX, IY, IZ] as const,
  boostMult: BOOST_MULT,
  dryTotal: SUIT_DRY_TOTAL,
  L,
  B,
  P,
}
