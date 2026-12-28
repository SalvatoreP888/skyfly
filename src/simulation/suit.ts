import { Quaternion, Vector3 } from 'three'
import { DT, G, SUIT, rhoAt, type Command, type Flyer, type Mode, type SuitTelemetry } from './flight'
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
const V_STRAFE = 24 // strafe target speed (m/s)
const A_H = 12 // normal horizontal accel cap (m/s^2)
const A_H_BOOST = 37 // boost accel cap (m/s^2); tuned so an ~8 s cruise burn peaks at Mach ~1.05–1.15
const A_H_BRAKE = 18.5 // regulated brake deceleration target (m/s^2)
const K_BRAKE = 2.4 // brake deceleration ramp (1/s) below the cap
const A_UP = 26 // climb accel cap: rocket off the mark like repulsors (m/s², net)
const A_DOWN = 7.5 // descent / climb-arrest / powered-sink accel cap
const A_FLARE = 9.6 // low-altitude auto-flare accel cap
const V_CLIMB = 24 // climb rate target at full lift (m/s)
const V_SINK = 4.2 // powered-sink rate target at full S (m/s)
const F_CAP_DRY = 5200 // cap on the linear force demand in dry flight (N)
const F_CAP_BOOST = 30000 // cap while boosting (N)
const YAW_RATE = 1.6 // commanded yaw rate at rest (rad/s)
const A_LAT = 21 // lateral / turn acceleration cap (m/s²)
const A_STRAFE = 6 // lateral acceleration cap for pure sideways strafing (m/s²)
const V_TURN = A_LAT / YAW_RATE // above this speed yaw becomes a coordinated banked turn (m/s)
const K_F = 3.2 // forward velocity error gain (1/s)
const K_R = 2.2 // lateral velocity error gain: strafe and turn tracking (1/s)
const K_HOLD = 2.6 // lateral velocity damping gain when stopping / holding (1/s)
const TILT_MAX = 1.535 // rad (~88 deg): lets the boost dash tilt the lifters near-horizontal
const TILT_LOW = 0.98 // rad (~56 deg): comfortable lean cap when slow
const TILT_CRUISE = 1.27 // rad (~73 deg): normal-flight lean cap at cruise (enough for 150 m/s drag)
const IDLE_LEAN = 1.15 // rad free-fall dive lean at full forward demand
// Stabilizer guard: right the suit if rates or tilt ever leave the envelope.
const GUARD_RATE = 2.6 // rad/s body rate that trips the recovery guard
const GUARD_TILT = 1.72 // rad (~98.5°): tilt from upright that trips the guard
const GUARD_EXIT_TILT = 0.52 // rad: calm tilt needed to release the guard
const GUARD_EXIT_RATE = 0.45 // rad/s: calm rate needed to release the guard
const GUARD_HOLD = 0.12 // s the suit must stay calm before the guard releases
// Manual mode (stabilizer off): direct rate control and main-engine throttle.
const MANUAL_THRUST = 2800 // N main-engine thrust at full climb demand (≈2.6 g gross)
const MANUAL_BOOST = 3 // overdrive multiplier on manual thrust
const MANUAL_PITCH_RATE = 1.8 // rad/s commanded body pitch rate at full stick
const MANUAL_ROLL_RATE = 2.2 // rad/s commanded body roll rate at full stick
const MANUAL_YAW_RATE = 1.4 // rad/s commanded body yaw rate at full stick
const MANUAL_RATE_K = 9 // rate error → angular acceleration gain (1/s)
const GE_BONUS = 0.16 // ground-effect lift-thrust bonus at the surface
const GE_RANGE = 3.0 // m AGL over which the ground effect fades out
// Pose drag areas (CdA, m²) per body axis: x lateral, y long axis, z frontal.
// Upright base pose, streamlined cruise pose and spread airbrake pose follow
// the animation's pose weights; the airbrake keeps the long axis streamline so
// a high-speed brake stays inside the regulated deceleration target.
const DRAG_BASE = [0.72, 0.18, 0.72]
const DRAG_CRUISE = [0.42, 0.16, 0.22]
const DRAG_BRAKE = [0.9, 0.18, 0.9]
const LIFT_AREA = 0.58 // spread-pose bluff lifting area (m²)
const LIFT_CL = 1.42 // spread-pose lift coefficient scale (cl = CL sin 2α)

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
  { name: 'bootL', r: [-0.16, -0.82, 0], n: [0, 1, 0], max: 1300, tau: 0.05 },
  { name: 'bootR', r: [0.16, -0.82, 0], n: [0, 1, 0], max: 1300, tau: 0.05 },
  { name: 'palmL', r: [-0.42, 0.02, -0.2], n: [0, 0.8, -0.6], max: 400, tau: 0.05 },
  { name: 'palmR', r: [0.42, 0.02, -0.2], n: [0, 0.8, -0.6], max: 400, tau: 0.05 },
  { name: 'backL', r: [-0.18, 0.1, 0.2], n: [0, 0, -1], max: 600, tau: 0.05 },
  { name: 'backR', r: [0.18, 0.1, 0.2], n: [0, 0, -1], max: 600, tau: 0.05 },
  { name: 'shldL', r: [-0.28, 0.36, 0], n: [-0.349, 0.937, 0], max: 900, tau: 0.04 },
  { name: 'shldR', r: [0.28, 0.36, 0], n: [0.349, 0.937, 0], max: 900, tau: 0.04 },
  { name: 'hipL', r: [-0.22, -0.32, 0.1], n: [-0.55, 0, -0.835], max: 300, tau: 0.04 },
  { name: 'hipR', r: [0.22, -0.32, 0.1], n: [0.55, 0, -0.835], max: 300, tau: 0.04 },
]
const NT = SUIT_THRUSTERS.length
// rows Fx,Fy,Fz,τx/L,τy/L,τz/L. Vertical thrust (Fy) and attitude torque outrank
// lateral force and yaw demand; pitch and yaw torque share top weight (yaw
// authority keeps turns and hover yaw crisp; pitch thrusters, hips/palms, also
// push along body −z, so pitching under cruise thrust is tightly constrained).
const W_FORCE = [0.9, 1.35, 0.6, 8.0, 8.0, 1.5]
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
    for (let j = 0; j < NT; j++) for (let k = 0; k < 6; k++) A[i][j] += B[k][i] * W[k] * W[k] * B[k][j]
  for (let i = 0; i < NT; i++) A[i][i] += 0.02
  for (let i = 0; i < NT; i++) for (let k = 0; k < 6; k++) RHS[i][k] = B[k][i] * W[k] * W[k]
  // Gauss-Jordan inverse of A times RHS.
  for (let i = 0; i < NT; i++) {
    let piv = i
    for (let j = i + 1; j < NT; j++) if (Math.abs(A[j][i]) > Math.abs(A[piv][i])) piv = j
    const t = A[i]
    A[i] = A[piv]
    A[piv] = t
    const tr = RHS[i]
    RHS[i] = RHS[piv]
    RHS[piv] = tr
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
// Blended intermediates: the assist selects by attitude error from this set
// instead of hard-switching NORMAL<->TORQUE (a discrete allocator switch is
// a felt jerk at the boundary).
const P_SET = [P_NORMAL, makeP(0.62), makeP(0.34), P_TORQUE]
const P = P_NORMAL

// The allocator minimises the weighted, regularised least-squares objective
//     J(u) = ½ Σ_k (W_k (w_k − (Bu)_k))² + ½ λ Σ_i u_i²
// subject to box limits 0 ≤ u_i ≤ caps_i. J is strictly convex, so the bounded
// optimum is unique. A clipped pseudo-inverse iteration does not converge to
// that optimum once any thruster clips (P couples pinned and free thrusters),
// and an active-set sweep zig-zags on the degenerate thruster table, so the
// solver is a log-barrier Newton interior-point method: ten continuation
// levels of μ (each ×0.05) with up to four damped Newton solves of the 10×10
// Hessian per level. It is deterministic, returns strictly feasible thrusts and
// lands within ~1e-7 relative KKT error on every demand tested (suit.spec.ts).
const ALLOC_LAMBDA = 1e-4
type AllocWeights = { W: number[]; H: number[][] }
function makeAllocWeights(forceScale: number): AllocWeights {
  const W = W_FORCE.map((w, k) => (k < 3 ? w * forceScale : w))
  const H: number[][] = Array.from({ length: NT }, () => new Array<number>(NT).fill(0))
  for (let i = 0; i < NT; i++)
    for (let j = 0; j < NT; j++) {
      let s = 0
      for (let k = 0; k < 6; k++) s += B[k][i] * W[k] * W[k] * B[k][j]
      H[i][j] = s
    }
  for (let i = 0; i < NT; i++) H[i][i] += ALLOC_LAMBDA
  return { W, H }
}
const ALLOC_WEIGHTS_NORMAL = makeAllocWeights(1)
const ALLOC_WEIGHTS_TORQUE = makeAllocWeights(0.12)
const ALLOC_WEIGHTS_SET = [
  ALLOC_WEIGHTS_NORMAL,
  makeAllocWeights(0.62),
  makeAllocWeights(0.34),
  ALLOC_WEIGHTS_TORQUE,
]

const allocU = new Float64Array(NT)
const allocTrial = new Float64Array(NT)
const allocC = new Float64Array(NT)
const allocG = new Float64Array(NT)
const allocStep = new Float64Array(NT)
const allocMat = new Float64Array(NT * NT)
const allocRhs = new Float64Array(NT)
const allocOut = new Float64Array(NT) // latest commanded thrust (targets)

function allocBarrier(caps: ArrayLike<number>, mu: number, x: Float64Array): number {
  // Barrier objective: ½ uᵀHu − cᵀu − μ Σ (ln u_i + ln(cap_i − u_i)).
  let j = 0
  for (let i = 0; i < NT; i++) {
    let hx = 0
    for (let k = 0; k < NT; k++) hx += ALLOC_H[i][k] * x[k]
    j += 0.5 * x[i] * hx - allocC[i] * x[i]
    if (caps[i] > 0) {
      const xi = x[i]
      j -= mu * (Math.log(xi) + Math.log(caps[i] - xi))
    }
  }
  return j
}
let ALLOC_H = ALLOC_WEIGHTS_NORMAL.H

// Returns the nominal weighted relative residual of the final thrust.
export function allocate(
  w: ArrayLike<number>,
  caps: ArrayLike<number>,
  out: Float64Array,
  Mat: number[][] = P,
): number {
  const sel = P_SET.indexOf(Mat)
  const { W, H } = sel > 0 ? ALLOC_WEIGHTS_SET[sel] : ALLOC_WEIGHTS_NORMAL
  ALLOC_H = H
  let cScale = 0
  for (let i = 0; i < NT; i++) {
    let s = 0
    for (let k = 0; k < 6; k++) s += B[k][i] * W[k] * W[k] * w[k]
    allocC[i] = s
    cScale = Math.max(cScale, Math.abs(s))
  }
  const scl = Math.max(cScale, 1)
  // Feasible interior start: the diagonal Newton guess, held off both bounds.
  for (let i = 0; i < NT; i++) {
    const cap = caps[i] > 0 ? caps[i] : 0
    if (cap > 0) {
      const guess = allocC[i] / H[i][i]
      allocU[i] = clamp(guess, 0.01 * cap, 0.9 * cap)
    } else allocU[i] = 0
  }
  const mu0 = scl * scl * 1e-3
  for (let outer = 0; outer < 10; outer++) {
    const mu = mu0 * Math.pow(0.05, outer)
    for (let inner = 0; inner < 4; inner++) {
      // Gradient and barrier-augmented Hessian.
      for (let i = 0; i < NT; i++) {
        const cap = caps[i] > 0 ? caps[i] : 0
        let hx = 0
        for (let k = 0; k < NT; k++) hx += H[i][k] * allocU[k]
        if (cap > 0) {
          const ui = allocU[i]
          const wi = cap - ui
          allocG[i] = hx - allocC[i] - mu / ui + mu / wi
        } else allocG[i] = 0
        for (let j = 0; j <= i; j++) {
          const cj = caps[j] > 0 ? caps[j] : 0
          let h = H[i][j]
          if (cj <= 0 || cap <= 0) h = i === j ? 1 : 0
          else if (i === j) {
            h += mu / (allocU[i] * allocU[i]) + mu / ((cap - allocU[i]) * (cap - allocU[i]))
          }
          allocMat[i * NT + j] = h
        }
        allocRhs[i] = cap > 0 ? -allocG[i] : 0
      }
      // Cholesky solve of the Newton system.
      for (let i = 0; i < NT; i++)
        for (let j = 0; j <= i; j++) {
          let s = allocMat[i * NT + j]
          for (let k = 0; k < j; k++) s -= allocMat[i * NT + k] * allocMat[j * NT + k]
          if (i === j) allocMat[i * NT + j] = Math.sqrt(Math.max(s, 1e-300))
          else allocMat[i * NT + j] = s / allocMat[j * NT + j]
        }
      for (let i = 0; i < NT; i++) {
        let s = allocRhs[i]
        for (let k = 0; k < i; k++) s -= allocMat[i * NT + k] * allocStep[k]
        allocStep[i] = s / allocMat[i * NT + i]
      }
      for (let i = NT - 1; i >= 0; i--) {
        let s = allocStep[i]
        for (let k = i + 1; k < NT; k++) s -= allocMat[k * NT + i] * allocStep[k]
        allocStep[i] = s / allocMat[i * NT + i]
      }
      let gd = 0
      for (let i = 0; i < NT; i++) gd += allocG[i] * allocStep[i]
      if (!(gd < 0)) break
      // Largest step that stays strictly inside the box, then backtrack.
      let alpha = 1
      for (let i = 0; i < NT; i++) {
        const cap = caps[i] > 0 ? caps[i] : 0
        if (cap <= 0) continue
        if (allocStep[i] > 0) alpha = Math.min(alpha, (0.99 * (cap - allocU[i])) / allocStep[i])
        else if (allocStep[i] < 0) alpha = Math.min(alpha, (0.99 * -allocU[i]) / allocStep[i])
      }
      const f0 = allocBarrier(caps, mu, allocU)
      let ok = false
      for (let ls = 0; ls < 30; ls++) {
        for (let i = 0; i < NT; i++) {
          const cap = caps[i] > 0 ? caps[i] : 0
          allocTrial[i] = clamp(allocU[i] + alpha * allocStep[i], 0, cap)
        }
        if (allocBarrier(caps, mu, allocTrial) <= f0 + 1e-4 * alpha * gd) {
          ok = true
          break
        }
        alpha *= 0.5
      }
      if (!ok) break
      let moved = 0
      for (let i = 0; i < NT; i++) {
        moved = Math.max(moved, Math.abs(allocTrial[i] - allocU[i]))
        allocU[i] = allocTrial[i]
      }
      if (moved < 1e-10 * scl) break
    }
  }
  for (let i = 0; i < NT; i++) {
    const cap = caps[i] > 0 ? caps[i] : 0
    let v = allocU[i]
    // Snap values that the barrier has driven to the bounds.
    if (v < 1e-7 * (1 + cap)) v = 0
    else if (v > cap * (1 - 1e-9)) v = cap
    allocOut[i] = clamp(v, 0, cap)
    out[i] = allocOut[i]
  }
  let num = 0,
    den = 0
  for (let k = 0; k < 6; k++) {
    let s = 0
    for (let i = 0; i < NT; i++) s += B[k][i] * allocOut[i]
    // Telemetry residual always uses the nominal weighting so the HUD warning
    // is comparable between normal and torque-priority solves.
    const e = (w[k] - s) * W_FORCE[k]
    num += e * e
    den += (w[k] * W_FORCE[k]) ** 2
  }
  return den > 1e-12 ? Math.sqrt(num / den) : 0
}

// Atmosphere helper (speed of sound by ISA temperature lapse).
export function speedOfSound(y: number) {
  const T = 288.15 - 0.0065 * clamp(y, 0, 11000)
  return Math.sqrt(1.4 * 287.05 * T)
}

// Rigid-body angular acceleration for the diagonal inertia (IX, IY, IZ) at a
// frozen wrench: ω̇ = I⁻¹(τ − ω × Iω). Advanced with midpoint RK2 and exported
// so tests can verify the torque-free invariants (|Iω| and ½ωᵀIω conserved).
export function advanceOmega(omega: Vector3, tx: number, ty: number, tz: number, dt: number) {
  const x = omega.x,
    y = omega.y,
    z = omega.z
  const k1x = (tx - (IZ - IY) * y * z) / IX
  const k1y = (ty - (IX - IZ) * z * x) / IY
  const k1z = (tz - (IY - IX) * x * y) / IZ
  const mx = x + 0.5 * dt * k1x,
    my = y + 0.5 * dt * k1y,
    mz = z + 0.5 * dt * k1z
  const k2x = (tx - (IZ - IY) * my * mz) / IX
  const k2y = (ty - (IX - IZ) * mz * mx) / IY
  const k2z = (tz - (IY - IX) * mx * my) / IZ
  omega.set(x + dt * k2x, y + dt * k2y, z + dt * k2z)
}

// Scratch objects (module-level, reused) — hot-path allocation free.
const qYaw = new Quaternion(),
  qLean = new Quaternion(),
  qBank = new Quaternion()
const qDes = new Quaternion(),
  qTmp = new Quaternion(),
  qInv = new Quaternion(),
  qErr = new Quaternion()
const vA = new Vector3(),
  vB = new Vector3(),
  vC = new Vector3()
const vFwd = new Vector3(),
  vRight = new Vector3(),
  vUp = new Vector3(),
  vF = new Vector3()
const vFb = new Vector3(),
  vW = new Vector3(),
  vDrag = new Vector3(),
  vDragEst = new Vector3()
const vH = new Vector3(),
  vTmp = new Vector3(),
  vAb = new Vector3()
const wDes = new Float64Array(6),
  capsScratch = new Float64Array(NT)
let trimL = 0,
  trimB = 0
const AX = new Vector3(1, 0, 0),
  AY = new Vector3(0, 1, 0),
  AZ = new Vector3(0, 0, 1)
// Body collision spheres: x, y, z offsets from the CG and radius (m), from
// head to pelvis. Landing envelope limits (m/s, rad).
const BODY_SPHERES = [0, 0.62, 0, 0.3, 0, 0.15, 0, 0.4, 0, -0.35, 0, 0.34]
const LAND_LIMITS = { sink: 4.0, gs: 7.0, tilt: 18 * (Math.PI / 180), slope: 15 * (Math.PI / 180) }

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
    stabilizer: true,
    stabilizerRecovering: false,
    braking: false,
    gliding: false,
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
  // Stabilizer: on = assisted flight + anti-tumble recovery guard, off = manual
  // rate control with direct main-engine throttle. `guard` is the guard state.
  stabilizer = true
  guard = false
  private guardHold = 0
  private boostLock = false
  private anchorX = 0
  private anchorZ = 0
  private altAnchor = 0
  private hoverAnchor = true
  private bounceUntil = -1
  private prevDesX = 0
  private prevDesZ = 0
  private hasDes = false // horizontal accel slew state (assist only)
  private glideBlend = 0 // partial-thrust glide band weight (0 powered .. 1 ballistic)
  private brakeRamp = 0 // brake-engagement ramp 0..1 (progressive blast onset)
  private prevLean = 0
  private prevBank = 0
  private hasLean = false // commanded-attitude slew state
  private stickQuiet = 0 // seconds since any stick demand (settle damping gate)
  // Pose-drag factors, filtered once per tick (CdA changes over ~150 ms
  // instead of one tick when the body flips pose).
  private poseSf = 0
  private poseAb = 0
  private poseInit = false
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
    const s = Math.sin(this.yaw),
      c = Math.cos(this.yaw)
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

  // Turn the stabilizer on or off. Switching it back on hands the suit to the
  // assist wherever the manual pilot left it: the heading frame adopts the
  // body's horizontal nose direction and the hover anchors reset to the current
  // spot, so the assist levels and holds from the present state.
  setStabilizer(on: boolean) {
    if (this.stabilizer === on) return
    this.stabilizer = on
    this.guard = false
    this.guardHold = 0
    this.suit.stabilizer = on
    this.suit.stabilizerRecovering = false
    this.hasDes = false // accel slew restarts from the assist's first demand
    this.hasLean = false
    if (on) {
      vFwd.set(0, 0, -1).applyQuaternion(this.orientation)
      if (Math.hypot(vFwd.x, vFwd.z) > 0.2) this.yaw = Math.atan2(vFwd.x, -vFwd.z)
      this.anchorX = this.pos.x
      this.anchorZ = this.pos.z
      this.altAnchor = this.pos.y
      this.hoverAnchor = true
    }
  }
  toggleStabilizer() {
    this.setStabilizer(!this.stabilizer)
  }

  // Stability guard (stabilizer on only): if the suit ever leaves its normal
  // flight envelope — spinning faster than any commanded manoeuvre or tipped
  // far past the steepest allowed lean — the guard takes over and rights it.
  private updateGuard(dt: number) {
    if (!this.stabilizer || this.ground) {
      this.guard = false
      this.guardHold = 0
      return
    }
    const upY = vUp.set(0, 1, 0).applyQuaternion(this.orientation).y
    const tilt = Math.acos(clamp(upY, -1, 1))
    const rate = this.omega.length()
    if (!this.guard) {
      if (rate > GUARD_RATE || tilt > GUARD_TILT) {
        this.guard = true
        this.guardHold = 0
      }
    } else if (tilt < GUARD_EXIT_TILT && rate < GUARD_EXIT_RATE) {
      this.guardHold += dt
      if (this.guardHold >= GUARD_HOLD) this.guard = false
    } else this.guardHold = 0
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
    this.sfW.set(0, G, 0)
    this.orientation.identity()
    this.fwdIn = this.strafeIn = this.liftIn = this.yawIn = this.brakeIn = 0
    this.poseSf = 0
    this.poseAb = 0
    this.poseInit = false
    this.hasDes = false
    this.glideBlend = 0
    this.brakeRamp = 0
    this.hasLean = false
    this.stickQuiet = 0
    this.rollInput = 0
    this.charge = 1
    this.boostVis = 0
    this.boostLock = false
    this.idle = false
    this.landing = 'air'
    this.sat = 0
    this.stabilizer = true
    this.guard = false
    this.guardHold = 0
    this.bounceUntil = -1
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
    this.bank = Math.atan2(
      -vRight.set(1, 0, 0).applyQuaternion(this.orientation).y,
      vUp.set(0, 1, 0).applyQuaternion(this.orientation).y,
    )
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
    this.engine = clamp(s.thrust, 0, 1)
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
    s.stabilizer = this.stabilizer
    s.stabilizerRecovering = this.guard
    this.brake = this.brakeIn // published Flyer.brake (pose/HUD/sound cue)
    s.braking = this.brakeIn > 0.5 && !this.idle && !this.ground
    s.gliding = this.speed > 12 && !this.ground && (this.idle || this.glideBlend > 0.55)
    s.speedOfSound = speedOfSound(this.pos.y)
    s.mach = this.speed / s.speedOfSound
    // Load factor along the body up-axis from the non-gravity specific force:
    // 1 g in hover, > 1 under thrust/braking, ~0 in free fall.
    s.gLoad = clamp(this.sfW.dot(vUp.set(0, 1, 0).applyQuaternion(this.orientation)) / G, -6, 12)
    this.load = s.gLoad
  }
  private boostingActive = false
  private readonly sfW = new Vector3() // specific force (thrust + aero) / mass

  // ----- aerodynamics -------------------------------------------------------
  // Aerodynamic force for a given body orientation. Used both for the actual
  // body (the real drag acting this tick) and to evaluate the drag of the
  // commanded attitude when solving the normal-flight trim attitude.
  private aeroForce(qBody: Quaternion, force: Vector3) {
    force.set(0, 0, 0)
    if (this.speed < 0.01) return
    const rho = rhoAt(this.pos.y)
    // Body-frame velocity.
    vA.copy(this.vel).applyQuaternion(qInv.copy(qBody).invert())
    const vmag = this.speed
    // Pose weights (filtered once per tick in fly() — see poseSf/poseAb):
    // cruise streamlining rises over 7–24 m/s horizontal speed, the airbrake
    // flare over brake 0.12–0.72. Filtering spreads CdA changes over ~150 ms
    // when the body flips pose instead of spiking drag jerk in one tick.
    const sf = this.poseSf
    const ab = this.poseAb
    const tf = 1 + 0.62 * smooth(0.62, 1.05, vmag / speedOfSound(this.pos.y))
    const q = -0.5 * rho * vmag * tf
    for (let k = 0; k < 3; k++) {
      let c = DRAG_BASE[k] + (DRAG_CRUISE[k] - DRAG_BASE[k]) * sf
      c += (DRAG_BRAKE[k] - c) * ab
      vAb.setComponent(k, q * c * vA.getComponent(k))
    }
    vA.copy(vAb).applyQuaternion(qBody)
    force.copy(vA)
    // Spread-pose body lift: falling with the body tilted nose-down, the torso
    // acts as a bluff lifting surface (cl = CL sin 2α, peak L/D ≈ 1.5) that
    // turns a dive into a forward glide. The weight follows the spread pose
    // (full sink) continuously, so re-lighting the lifters fades it out without
    // a step; upright hover has zero angle of attack and therefore no lift.
    const spread = smooth(-0.55, -0.95, this.liftIn)
    if (spread > 0.001 && vmag > 4) {
      const down = -vFwd.set(0, 0, -1).applyQuaternion(qBody).y
      if (down > 0.04) {
        const alpha = Math.asin(clamp(down, 0, 1))
        const lift = 0.5 * rho * vmag * vmag * LIFT_AREA * LIFT_CL * Math.sin(2 * alpha) * spread
        if (lift > 0) {
          // Lift direction: perpendicular to velocity, in the vertical plane
          // through the heading (forward/up for a forward-leaning body).
          vA.copy(this.vel).multiplyScalar(1 / vmag) // vhat (world)
          // Body right axis: heading-right in the assisted cruise pose, and it
          // follows the body in manual flight where there is no heading frame.
          vB.set(1, 0, 0).applyQuaternion(qBody)
          vAb.crossVectors(vB, vA).normalize()
          force.addScaledVector(vAb, lift)
        }
      }
    }
  }
  private aerodynamic(force: Vector3) {
    this.aeroForce(this.orientation, force)
  }
  // Trim attitude map for normal flight: given a lean/bank candidate, compute
  // the required thrust force (drag compensated at that candidate attitude,
  // capped to the available authority) and the lean/bank it asks for. Writes
  // the force to vF and the angles to trimL/trimB.
  private trimTarget(l: number, b: number, aDes: Vector3, maxTilt: number, fcap: number) {
    qYaw.setFromAxisAngle(AY, -this.yaw)
    qLean.setFromAxisAngle(AX, -l)
    qBank.setFromAxisAngle(AZ, -b)
    qTmp.copy(qYaw).multiply(qLean).multiply(qBank)
    this.aeroForce(qTmp, vDragEst)
    vF.set(aDes.x * MASS - vDragEst.x, (aDes.y + G) * MASS - vDragEst.y, aDes.z * MASS - vDragEst.z)
    // Never ask the thrusters for more force than they can plausibly make:
    // a saturated demand would corrupt attitude control.
    const fmag = vF.length()
    if (fmag > fcap) vF.multiplyScalar(fcap / fmag)
    const fy = Math.max(vF.y, 0.2 * MASS * G)
    const hcap = Math.tan(maxTilt) * fy
    const fh = Math.hypot(vF.x, vF.z)
    if (fh > hcap) {
      const k = hcap / fh
      vF.x *= k
      vF.z *= k
    }
    trimL = Math.atan2(vF.dot(vH), fy)
    trimB = Math.atan2(vF.dot(vRight), fy)
  }

  // ----- main tick -----------------------------------------------------------
  step(input: Command, dt = DT) {
    if (this.crash) return
    this.sync()
    this.time += dt
    // Smoothed pilot demands.
    this.fwdIn = damp(this.fwdIn, clamp(input.pitch ?? 0, -1, 1), 16, dt)
    this.strafeIn = damp(this.strafeIn, clamp(input.strafe ?? 0, -1, 1), 16, dt)
    this.liftIn = damp(this.liftIn, clamp(input.lift ?? 0, -1, 1), 16, dt)
    this.yawIn = damp(this.yawIn, clamp(input.yaw ?? 0, -1, 1), 16, dt)
    this.brakeIn = damp(this.brakeIn, input.brake ? 1 : 0, 18, dt)
    if (
      Math.max(Math.abs(this.fwdIn), Math.abs(this.strafeIn), Math.abs(this.yawIn), Math.abs(this.liftIn)) >
        0.08 ||
      this.brakeIn > 0.3
    )
      this.stickQuiet = 0
    else this.stickQuiet += dt
    this.rollInput = this.strafeIn
    // Stabilizer guard: tripped by wild rates or a far-tipped body, released
    // once the suit has been calm and near upright for a moment.
    this.updateGuard(dt)
    // Boost capacitor with a depleted latch: a burn that empties the capacitor
    // stays off — even while the button is held through the recharge — until
    // the pilot releases it with at least 20 % charge back, so holding Boost
    // cannot duty-cycle on the recharge.
    if (this.charge <= 0.001) this.boostLock = true
    else if (this.boostLock && !input.stunt && this.charge >= 0.2) this.boostLock = false
    // Overdrive only engages under thrust demand — assisted flight needs
    // forward demand, manual mode needs the main engine (climb stick) lit — and
    // never while the stabilizer guard is recovering the suit.
    this.boostingActive =
      !!input.stunt &&
      !this.ground &&
      !this.guard &&
      !this.boostLock &&
      this.charge > 0 &&
      this.liftIn > -0.9 &&
      (this.stabilizer ? this.fwdIn : this.liftIn) > 0.15
    if (this.boostingActive) this.charge = Math.max(0, this.charge - dt / BOOST_DRAIN)
    else this.charge = Math.min(1, this.charge + dt / BOOST_RECHARGE)
    this.boostVis = damp(this.boostVis, this.boostingActive ? 1 : 0, 9, dt)

    if (this.ground) this.groundStep(dt)
    else this.fly(dt)

    // World seam wrap (adjust interpolation endpoints with the position).
    const x = wrap(this.pos.x),
      z = wrap(this.pos.z)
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
    // Yaw on the ground (before the orientation is rebuilt from it).
    this.yaw = wrapAngle(this.yaw + this.yawIn * 0.9 * dt)
    this.orientation.setFromAxisAngle(AY, -this.yaw)
    this.idle = false
    this.landing = this.landed ? 'locked' : 'air'
    this.sfW.set(0, G, 0)
    this.headingVectors()
    if (this.liftIn > 0.45) {
      // Vertical launch wrench (upright) through the same allocator.
      vFb
        .set(0, MASS * G * (1.02 + 0.35 * Math.max(0, this.liftIn - 0.45)), 0)
        .applyQuaternion(qInv.copy(this.orientation).invert())
      wDes[0] = vFb.x
      wDes[1] = vFb.y
      wDes[2] = vFb.z
      wDes[3] = wDes[4] = wDes[5] = 0
      for (let i = 0; i < NT; i++) capsScratch[i] = SUIT_THRUSTERS[i].max
      this.sat = allocate(wDes, capsScratch, allocOut)
      this.spool(allocOut, dt)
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
      this.spool(allocOut.fill(0), dt)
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
    const assist = this.stabilizer
    const guard = this.guard && assist
    // --- idle free-fall mode (set before aero so lift/drag use it this tick) ---
    // Assisted: full-down sink cuts the lifters. Manual: engine off whenever the
    // throttle stick is not commanding thrust (the stable idle pose reads as
    // free fall). The guard relights the lifters to catch a wild suit.
    this.idle = assist ? this.liftIn <= -0.9 && !guard : this.liftIn <= 0.05
    // Filtered pose-drag factors (once per tick; aeroForce reads these for
    // both the real drag and every trim-Newton candidate evaluation).
    {
      const hsp0 = Math.hypot(this.vel.x, this.vel.z)
      const sfT = smooth(7, 24, hsp0)
      const abT = smooth(0.12, 0.72, this.brakeIn) * (1 - smooth(45, 85, hsp0))
      if (!this.poseInit) {
        // First airborne tick after reset/placement: start at the true pose
        // factors so segment openings behave exactly as unfiltered drag did.
        this.poseSf = sfT
        this.poseAb = abT
        this.poseInit = true
      } else {
        this.poseSf = damp(this.poseSf, sfT, 6, dt)
        this.poseAb = damp(this.poseAb, abT, 6, dt)
      }
    }
    // --- aerodynamic forces (used as feed-forward) ---
    this.aerodynamic(vDrag)
    const hsp = Math.hypot(this.vel.x, this.vel.z)
    // Precision blend near the ground at low speed (fades with altitude and speed).
    const precision = (1 - smooth(6, 14, agl)) * (1 - smooth(6, 16, hsp))

    let ax2 = 0,
      ay2 = 0,
      az2 = 0
    let mat: number[][] = P_NORMAL
    if (assist) {
      // --- yaw / coordinated turns ---
      // Yawing rotates the heading frame the assist flies in. At speed the
      // heading may only rotate as fast as the lateral thrust can carry the
      // velocity around (A_LAT / v), so holding yaw carves a smooth banked turn
      // instead of whipping the nose sideways while the suit skids on its old
      // course. Hover, braking and free fall keep the full in-place yaw rate.
      let yawRate = 0
      if (!guard) {
        const freeF = this.idle ? 1 : smooth(0.1, 0.6, this.brakeIn)
        const cap = Math.min(1, V_TURN / Math.max(hsp, V_TURN)) * (1 - freeF) + freeF
        yawRate = this.yawIn * YAW_RATE * cap * (1 - 0.56 * precision)
        this.yaw = wrapAngle(this.yaw + yawRate * dt)
      }
      this.headingVectors()
      // Velocity in the heading frame: forward along the nose heading, lateral right.
      const vFh = this.vel.x * vH.x + this.vel.z * vH.z
      const vRh = this.vel.x * vRight.x + this.vel.z * vRight.z
      // --- desired acceleration (assist) ---
      const aDes = vTmp.set(0, 0, 0)
      this.glideBlend = 0
      let glide = 0
      const braking = this.brakeIn > 0.5 && !guard
      this.brakeRamp = damp(this.brakeRamp, braking ? 1 : 0, 6, dt)
      if (this.idle) {
        // Lifters idle: attitude stabilisers only, gravity rules.
      } else if (guard) {
        // Stabilizer recovery: arrest drift and sink, then right the body.
        const aF = clamp(-vFh * 3.4, -A_H, A_H)
        const aR = clamp(-vRh * K_HOLD, -A_LAT, A_LAT)
        aDes.set(
          aF * vH.x + aR * vRight.x,
          clamp(-this.vel.y * 4.6, -A_DOWN, A_UP),
          aF * vH.z + aR * vRight.z,
        )
        this.anchorX = this.pos.x
        this.anchorZ = this.pos.z
        this.altAnchor = this.pos.y
        this.hoverAnchor = true
      } else {
        // Partial-thrust glide band: sinking part-way off the lifters at speed
        // progressively unloads the thrusters into a ballistic glide the
        // pilot modulates with the sink stick (full-down remains idle).
        glide = smooth(15, 35, hsp) * smooth(-0.4, -0.85, this.liftIn) * (0.2 + 0.8 * smooth(5, 20, agl))
        this.glideBlend = glide
        const capF = braking && !this.boostingActive ? A_H_BRAKE : A_H + (A_H_BOOST - A_H) * this.boostVis
        // Lateral authority: full turn tracking while yawing, gentler for pure strafing.
        const capR = A_STRAFE + (A_LAT - A_STRAFE) * smooth(0, 0.7, Math.abs(this.yawIn))
        const vMax = (this.boostingActive && this.fwdIn > 0.05 ? V_BOOST : V_DRY) * (1 - precision * 0.85)
        // Fine-stick blend: near-neutral the suit holds/damps; off-neutral it
        // tracks stick velocity. Blended over 0.03..0.15 deflection so creep
        // speeds are continuous (braking always takes the hold path — hard stop).
        const holdW = braking
          ? 1
          : 1 - smooth(0.03, 0.15, Math.max(Math.abs(this.fwdIn), Math.abs(this.strafeIn)))
        const vDesF = this.fwdIn * vMax
        const vDesR = this.strafeIn * V_STRAFE * (1 - precision * 0.7)
        const kF = K_F * (1 - 0.55 * smooth(40, 150, hsp))
        const aFv = clamp((vDesF - vFh) * kF, -capF, capF)
        const aRv = clamp((vDesR - vRh) * K_R, -capR, capR)
        let aF = aFv,
          aR = aRv
        if (holdW > 0.02) {
          let aFh = 0,
            aRh = 0
          if (hsp > 1.5) {
            // Stopping: velocity damping only, the hold point follows until nearly still.
            this.anchorX = this.pos.x
            this.anchorZ = this.pos.z
            if (braking) {
              // Regulated stop: target a capped deceleration straight along −v̂;
              // the thrust demand below supplies whatever the airbrake drag does not.
              // Ramp the regulated decel in with brakeIn so brake onset is a
              // progressive blast, not a step (settled value unchanged).
              const decel = Math.min(hsp * K_BRAKE, A_H_BRAKE) * this.brakeRamp
              aFh = (-vFh / hsp) * decel
              aRh = (-vRh / hsp) * decel
            } else {
              // Isotropic stop along −v̂ (same shape as the brake path): with
              // per-axis caps the velocity vector corkscrews as the body
              // chases a rotating trim target for seconds after stopping.
              // Coast-default: for the first ~1.2 s after stick release the
              // stop is gentle (momentum carries, film-style burst-and-coast);
              // the firm capture then engages so the suit still settles.
              const coastW = smooth(1.6, 0.7, this.stickQuiet) * smooth(25, 60, hsp)
              const decel = Math.min(hsp * (3.4 - 2.9 * coastW), capF * (1 - 0.65 * coastW))
              aFh = (-vFh / hsp) * decel
              aRh = (-vRh / hsp) * decel
            }
          } else {
            // Position anchor hold, wrap-aware, in the heading frame.
            const dx = wrap(this.anchorX - this.pos.x)
            const dz = wrap(this.anchorZ - this.pos.z)
            const dF = dx * vH.x + dz * vH.z
            const dR = dx * vRight.x + dz * vRight.z
            aFh = clamp(dF * 1.4 - vFh * 3.4, -capF, capF)
            aRh = clamp(dR * 1.4 - vRh * 3.4, -capR, capR)
          }
          aF = aFv + (aFh - aFv) * holdW
          aR = aRv + (aRh - aRv) * holdW
        }
        if (holdW <= 0.5) {
          // Velocity mode: the hold point trails the suit.
          this.anchorX = this.pos.x
          this.anchorZ = this.pos.z
        }
        aDes.x = aF * vH.x + aR * vRight.x
        aDes.z = aF * vH.z + aR * vRight.z
        // Vertical channel, blended: position-hold near centre stick, rate
        // target off-centre (blend 0.03..0.18 so fine climb/sink is continuous).
        // Climb gets the full repulsor punch; sink stays gentle for landings.
        const holdY = 1 - smooth(0.03, 0.18, Math.abs(this.liftIn))
        if (holdY >= 0.5) {
          if (!this.hoverAnchor) {
            this.altAnchor = this.pos.y
            this.hoverAnchor = true
          }
          // Rising after a climb release: let the hold altitude follow the suit
          // up to its apex so the momentum coasts to a stop instead of bobbing
          // back down to the release altitude.
          if (this.vel.y > 0 && this.pos.y > this.altAnchor) this.altAnchor = this.pos.y
        }
        const aYHold = clamp((this.altAnchor - this.pos.y) * 1.6 - this.vel.y * 4.6, -A_DOWN, A_UP)
        const vyTarget = this.liftIn > 0 ? this.liftIn * V_CLIMB : this.liftIn * V_SINK
        const aYRate = clamp((vyTarget - this.vel.y) * 3.2, -A_DOWN, A_UP)
        aDes.y = aYRate + (aYHold - aYRate) * holdY
        if (holdY < 0.5) {
          this.hoverAnchor = false
          this.altAnchor = this.pos.y
        }
        // Precision descent governor near the ground at low speed: an
        // exponential sink ceiling (allowed sink grows with height) replaces
        // the binary flare — excess sink is arrested progressively so slow
        // landings settle softly while fast passes stay the pilot's problem.
        if (precision > 0.05 && this.liftIn <= 0.05) {
          const vyFloor = -(0.5 + 0.3 * Math.max(0, agl))
          if (this.vel.y < vyFloor) {
            const flare = Math.min(A_FLARE, (vyFloor - this.vel.y) * 3.2)
            aDes.y = Math.max(aDes.y, flare)
          }
        }
        // Ceiling.
        if (this.pos.y > 4900) {
          const cap = mixNum(0.5, -0.6, smooth(4900, 5400, this.pos.y))
          if (aDes.y > cap * A_UP) aDes.y = cap * A_UP
        }
      }

      // Horizontal accel slew (vector form): boost/brake/guard transitions
      // ramp their acceleration demand instead of stepping it. Servo gains
      // and caps are unchanged, so steady-state flight is untouched.
      if (this.idle) {
        this.prevDesX = aDes.x
        this.prevDesZ = aDes.z
        this.hasDes = true
      } else {
        if (this.hasDes) {
          const jerk = this.brakeIn > 0.5 || this.boostingActive ? 105 : 75
          const maxD = jerk * dt
          const dx = aDes.x - this.prevDesX
          const dz = aDes.z - this.prevDesZ
          const dm = Math.hypot(dx, dz)
          if (dm > maxD) {
            const k = maxD / dm
            aDes.x = this.prevDesX + dx * k
            aDes.z = this.prevDesZ + dz * k
          }
        }
        this.prevDesX = aDes.x
        this.prevDesZ = aDes.z
        this.hasDes = true
      }

      // --- desired thrust force (world) ---
      // F_thrust = m*(aDes - g) - F_drag. Drag is compensated in feed-forward so
      // the net acceleration is exactly the commanded aDes (brake included).
      vF.set(0, 0, 0)
      if (!this.idle) {
        // While braking at speed, credit only 80% of aero drag so the retro
        // thrusters visibly fire the missing deceleration (the "blast").
        const dragCredit = 1 - 0.12 * smooth(0.3, 0.9, this.brakeIn) * smooth(35, 95, hsp)
        vF.set(
          aDes.x * MASS - vDrag.x * dragCredit,
          (aDes.y + G) * MASS - vDrag.y,
          aDes.z * MASS - vDrag.z * dragCredit,
        )
        // Never ask the thrusters for more force than they can plausibly make:
        // a saturated demand would corrupt attitude control.
        const fcap = F_CAP_DRY + (F_CAP_BOOST - F_CAP_DRY) * this.boostVis
        const fmag = vF.length()
        if (fmag > fcap) vF.multiplyScalar(fcap / fmag)
        // Glide band: thruster demand fades toward ballistic (attitude
        // stabilisers still fly) — drag and gravity now fly the suit.
        if (glide > 0.001) vF.multiplyScalar(1 - 0.92 * glide)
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
      } else if (guard) {
        // Upright recovery: the stabilizer owns the attitude until it is calm.
        lean = 0
        bank = 0
      } else if (braking && !this.boostingActive) {
        // Brake attitude is aimed from the acceleration command itself. Aiming it
        // from the drag-perturbed force demand would close a positive-feedback
        // loop at high speed (more lean -> more drag -> more lean command).
        // At speed the suit also lies flat with the thrusters reversed (streamlined
        // long axis into the airflow); the upright flare takes over as it slows.
        const ahF = aDes.x * vH.x + aDes.z * vH.z
        const ahR = aDes.x * vRight.x + aDes.z * vRight.z
        const aMag = Math.hypot(ahF, ahR)
        const want = Math.atan2(aMag, G)
        const fast = smooth(35, 90, hsp)
        const maxTilt = TILT_MAX * (1 - 0.72 * precision)
        const mag = Math.min(maxTilt, want + (maxTilt - want) * fast)
        if (want > 1e-4) {
          lean = Math.atan2(ahF, G) * (mag / want)
          bank = Math.atan2(ahR, G) * (mag / want)
        }
      } else {
        // Normal flight: point the lifters along the demanded force, but cap the
        // horizontal part to the allowed lean for the current speed. Capping the
        // horizontal force (rather than scaling the angles) keeps the demanded
        // vertical thrust intact, so a hard lateral stop or a wild re-engage can
        // never tip the suit nearly horizontal with its lifters starved.
        //
        // The trim attitude is solved against the drag of the commanded attitude
        // itself, not the drag at the body's current attitude. Because pose drag
        // grows with speed squared, feeding the instantaneous drag perturbation
        // back into the attitude target closes an underdamped loop at high speed
        // (the suit rocks and skids after every small input). Iterating the
        // equilibrium keeps the full drag-compensation lean while breaking that
        // feedback: the target depends only on velocity, demand and yaw.
        const tiltBase = TILT_LOW + (TILT_CRUISE - TILT_LOW) * smooth(18, 70, hsp)
        const maxTilt = (tiltBase + (TILT_MAX - tiltBase) * this.boostVis) * (1 - 0.72 * precision)
        const fcap = F_CAP_DRY + (F_CAP_BOOST - F_CAP_DRY) * this.boostVis
        // Solve G(l,b) = (l,b) with damped 2-D Newton. Plain fixed-point iteration
        // diverges here: bank alters lateral drag so strongly at speed that the
        // map slope is about -2.7 at 150 m/s and -37 at Mach 1.2 boost. Warm-start
        // from the body's current attitude in the heading frame so the solver
        // tracks the local trim root smoothly even at Mach 1.
        vUp.set(0, 1, 0).applyQuaternion(this.orientation)
        const uY = vUp.y,
          uF = vUp.dot(vH),
          uR = vUp.dot(vRight)
        let l = Math.atan2(uF, uY),
          b = Math.atan2(uR, Math.hypot(uY, uF))
        const h = 1e-3
        for (let iter = 0; iter < 5; iter++) {
          this.trimTarget(l, b, aDes, maxTilt, fcap)
          const hL = trimL - l,
            hB = trimB - b
          if (Math.abs(hL) < 2e-4 && Math.abs(hB) < 2e-4) break
          const gL = trimL,
            gB = trimB
          this.trimTarget(l + h, b, aDes, maxTilt, fcap)
          const dLdL = (trimL - gL) / h,
            dBdL = (trimB - gB) / h
          this.trimTarget(l, b + h, aDes, maxTilt, fcap)
          const dLdB = (trimL - gL) / h,
            dBdB = (trimB - gB) / h
          const a = dLdL - 1,
            c = dLdB,
            d = dBdL,
            e = dBdB - 1
          const det = a * e - c * d
          let dl: number, db: number
          if (Math.abs(det) < 1e-7) {
            dl = -hL
            db = -hB
          } else {
            dl = (-hL * e + c * hB) / det
            db = (-a * hB + d * hL) / det
          }
          const mag = Math.hypot(dl, db)
          if (mag > 0.6) {
            dl *= 0.6 / mag
            db *= 0.6 / mag
          }
          l += 0.8 * dl
          b += 0.8 * db
        }
        // Final pass at the solved attitude leaves vF consistent with qDes.
        this.trimTarget(l, b, aDes, maxTilt, fcap)
        lean = l
        bank = b
      }
      // Glide band: attitude relaxes from trim toward the idle lean as the
      // thrusters unload, so the body settles into the slipstream.
      if (glide > 0.001 && !guard) {
        let il = this.fwdIn * IDLE_LEAN
        let ib = this.strafeIn * 0.7
        const im = Math.hypot(il, ib)
        if (im > 1.2) {
          il *= 1.2 / im
          ib *= 1.2 / im
        }
        lean += (il - lean) * glide
        bank += (ib - bank) * glide
      }
      // Commanded-attitude slew: mode/boost switches ease the target lean/bank
      // over ~0.3 s instead of snapping it (steady trim unchanged). Braking is
      // exempt: its attitude flip must land instantly or the allocator fights
      // a misaligned body (accel slew + brake-input damping smooth it instead).
      if (this.hasLean && !braking) {
        const maxStep = (guard ? 10 : 12) * dt
        lean = this.prevLean + clamp(lean - this.prevLean, -maxStep, maxStep)
        bank = this.prevBank + clamp(bank - this.prevBank, -maxStep, maxStep)
      }
      this.prevLean = lean
      this.prevBank = bank
      this.hasLean = true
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
      // Attitude gains sized to stay well inside the thruster spool lag and
      // torque authority (loop bandwidth ~4 rad/s, damping ratio ~0.7). The
      // recovery guard uses stiffer gains and faster rates to right the suit.
      const kAx = guard ? 4.5 : 2.8,
        kAy = guard ? 4.5 : 2.4,
        kAz = guard ? 4.5 : 3.4
      let wx = errX * kAx,
        wy = errY * kAy,
        wz = errZ * kAz
      // Feed-forward the heading rotation: the target frame turns about +Y at
      // −yawRate, so the body tracks a turning target without steady lag.
      if (yawRate !== 0) {
        vC.set(0, -yawRate, 0).applyQuaternion(qInv)
        wx += vC.x
        wy += vC.y
        wz += vC.z
      }
      // Rotation-rate cap also shrinks with demanded thrust: rotating a large
      // thrust vector fast manufactures jerk (Ω × a_thrust). Budget ~34 m/s³.
      const wMax = guard ? 3.2 : precision > 0.5 ? 0.7 : 1.9
      const wm = Math.hypot(wx, wy, wz)
      if (wm > wMax) {
        const k = wMax / wm
        wx *= k
        wy *= k
        wz *= k
      }
      // Rate controller, with per-axis acceleration limits sized to the available
      // torque authority (pitch nose-down is stronger than nose-up).
      // Quiet-settle damping: only after >1.2 s of neutral sticks at low
      // speed (never during manoeuvring) — kills residual ring at hover.
      const settleQ = !this.idle && this.speed < 3 && this.stickQuiet > 1.2
      const kRx = guard ? 11 : settleQ ? 10.8 : 8.0,
        kRy = guard ? 11 : settleQ ? 10.1 : 7.5,
        kRz = guard ? 11 : settleQ ? 11 : 9.0
      ax2 = kRx * (wx - this.omega.x)
      ay2 = kRy * (wy - this.omega.y)
      az2 = kRz * (wz - this.omega.z)
      const lim = guard ? 1.3 : precision > 0.5 ? 0.35 : 1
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
      // Keep the force demand feasible while the attitude is still slewing: when
      // the body is far from its commanded attitude, push only along the body
      // up-axis (the direction the main lifters can actually deliver) and let the
      // vectoring thrusters blend in the lateral component as the body aligns.
      const alignW = 1 - smooth(0.3, 0.7, ang)
      const alongUp = Math.max(0, vFb.y)
      wDes[0] = vFb.x * alignW
      wDes[1] = alongUp + (vFb.y - alongUp) * alignW
      wDes[2] = vFb.z * alignW
      wDes[3] = tx / L
      wDes[4] = ty / L
      wDes[5] = tz / L
      mat = P_SET[Math.round((1 - alignW) * 3)]
    } else {
      // --- manual mode (stabilizer off) ---------------------------------------
      // Direct control: the stick commands body rotation rates and the climb
      // stick is the main-engine throttle along the suit's long axis. Nothing
      // levels the body, holds altitude or brakes for the pilot. `yaw` is left
      // untouched and is re-adopted from the body when the stabilizer returns.
      const wxc = -this.fwdIn * MANUAL_PITCH_RATE
      const wyc = -this.yawIn * MANUAL_YAW_RATE
      const wzc = -this.strafeIn * MANUAL_ROLL_RATE
      ax2 = clamp(MANUAL_RATE_K * (wxc - this.omega.x), -16, 16)
      ay2 = clamp(MANUAL_RATE_K * (wyc - this.omega.y), -14, 14)
      az2 = clamp(MANUAL_RATE_K * (wzc - this.omega.z), -16, 16)
      const gx = (IZ - IY) * this.omega.y * this.omega.z
      const gy = (IX - IZ) * this.omega.z * this.omega.x
      const gz = (IY - IX) * this.omega.x * this.omega.y
      wDes[0] = 0
      wDes[1] = clamp(this.liftIn, 0, 1) * MANUAL_THRUST * (this.boostingActive ? MANUAL_BOOST : 1)
      wDes[2] = 0
      wDes[3] = (IX * ax2 + gx) / L
      wDes[4] = (IY * ay2 + gy) / L
      wDes[5] = (IZ * az2 + gz) / L
      mat = P_NORMAL
    }
    const cap = this.boostingActive ? BOOST_MULT : 1
    for (let i = 0; i < NT; i++) capsScratch[i] = SUIT_THRUSTERS[i].max * cap
    this.sat = allocate(wDes, capsScratch, allocOut, mat)
    this.spool(allocOut, dt)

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
    // Ground effect: within 2.5 m AGL the downwash cushion adds up to 12 % to
    // the lifters' upward thrust (fades smoothly; form drag is untouched).
    if (agl > 0 && agl < GE_RANGE) {
      const liftUp = Math.max(0, fby) * vUp.set(0, 1, 0).applyQuaternion(this.orientation).y
      if (liftUp > 0) vW.y += GE_BONUS * (1 - smooth(0, GE_RANGE, agl)) * liftUp
    }
    this.sfW.copy(vW).multiplyScalar(1 / MASS) // specific force (non-gravity)
    // integrate translation (semi-implicit)
    this.vel.x += (vW.x / MASS) * dt
    this.vel.y += (vW.y / MASS - G) * dt
    this.vel.z += (vW.z / MASS) * dt
    if (this.pos.y > 5400) this.vel.y = Math.min(this.vel.y, 0)
    this.pos.addScaledVector(this.vel, dt)
    // integrate rotation (body frame): midpoint RK2 at the frozen wrench
    advanceOmega(this.omega, tbx, tby, tbz, dt)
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
    const ox = this.orientation.x,
      oy = this.orientation.y,
      oz = this.orientation.z,
      ow = this.orientation.w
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
    const h = this.world.height(pos.x, pos.z)
    const surface = Math.max(0, h)
    this.agl = pos.y - SUIT.gear - surface
    // Swept body spheres (head, torso, pelvis) against terrain and obstacles.
    // Sub-steps scale with distance travelled so fast runs cannot tunnel.
    const steps = clamp(Math.ceil((this.speed * DT) / 0.45), 1, 12)
    for (let sp = 1; sp <= steps; sp++) {
      const f = sp / steps
      vA.lerpVectors(this.previous, pos, f)
      for (let s = 0; s < BODY_SPHERES.length; s += 4) {
        const ox = BODY_SPHERES[s],
          oy = BODY_SPHERES[s + 1],
          oz = BODY_SPHERES[s + 2],
          r = BODY_SPHERES[s + 3]
        vC.set(ox, oy, oz).applyQuaternion(this.orientation).add(vA)
        const hit = this.world.hit(vC.x, vC.y, vC.z, r)
        if (hit) {
          this.crash = hit
          return
        }
        const hg = this.world.height(vC.x, vC.z)
        if (vC.y - r < Math.max(0, hg)) {
          this.crash = hg <= 0 ? 'Water contact' : 'Terrain contact'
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
      // Landing readiness for HUD/tests: close to the surface, gentle and level
      // and over land that is flat enough to stand on.
      if (this.agl < 6) {
        const upY = vUp.set(0, 1, 0).applyQuaternion(this.orientation).y
        const tiltNow = Math.acos(clamp(upY, -1, 1))
        const gsNow = Math.hypot(this.vel.x, this.vel.z)
        if (
          this.landing === 'air' &&
          this.vel.y > -LAND_LIMITS.sink &&
          gsNow < LAND_LIMITS.gs &&
          tiltNow <= LAND_LIMITS.tilt &&
          this.terrainSlope(pos.x, pos.z) <= LAND_LIMITS.slope
        )
          this.landing = 'ready'
      }
      if (this.agl > 3) this._bounced = false
      return
    }
    // Feet at the surface.
    const slope = this.terrainSlope(pos.x, pos.z)
    const up = vUp.set(0, 1, 0).applyQuaternion(this.orientation)
    const tilt = Math.acos(clamp(up.y, -1, 1))
    const sink = Math.max(0, -this.vel.y)
    const gs = Math.hypot(this.vel.x, this.vel.z)
    const L = LAND_LIMITS
    if (h <= 0.05) {
      this.crash = 'Water contact'
      return
    }
    if (slope <= L.slope && tilt <= L.tilt && sink <= L.sink && gs <= L.gs) {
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
      this.sfW.set(0, G, 0)
      return
    }
    const severe = slope > L.slope || sink > L.sink * 1.3 || gs > L.gs * 1.3 || tilt > L.tilt * 1.3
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
    // Crash: pick the most descriptive label (a tumble only when the attitude
    // or ground speed is well outside the envelope, not for a soft-band retry).
    if (slope > L.slope) this.crash = 'Steep slope'
    else if (tilt > L.tilt * 1.3 || gs > L.gs * 1.3) this.crash = 'Tumble'
    else this.crash = 'Hard landing'
  }
  private terrainSlope(x: number, z: number) {
    const dx = (this.world.height(x + 2, z) - this.world.height(x - 2, z)) / 4
    const dz = (this.world.height(x, z + 2) - this.world.height(x, z - 2)) / 4
    return Math.atan(Math.hypot(dx, dz))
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
  P_TORQUE,
}
