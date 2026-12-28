import { Euler, Quaternion, Vector3 } from 'three'
import type { SuitFlight } from '../simulation/suit'
import { clamp, damp, smooth } from '../simulation/math'

// Joint order shared by the animator and the model's rigid hierarchy.
export const N_JOINTS = 19
export const J = {
  HIPS: 0,
  SPINE: 1,
  CHEST: 2,
  NECK: 3,
  HEAD: 4,
  SHOULDER_L: 5,
  UPPER_L: 6,
  FOREARM_L: 7,
  HAND_L: 8,
  SHOULDER_R: 9,
  UPPER_R: 10,
  FOREARM_R: 11,
  HAND_R: 12,
  THIGH_L: 13,
  SHIN_L: 14,
  FOOT_L: 15,
  THIGH_R: 16,
  SHIN_R: 17,
  FOOT_R: 18,
} as const

export const POSE_NAMES = [
  'hover',
  'cruise',
  'bankR',
  'bankL',
  'flare',
  'crouch',
  'takeoff',
  'idle',
  'brake',
] as const
export const POSE_COUNT = POSE_NAMES.length
export const POSE_HOVER = 0
export const POSE_CRUISE = 1
export const POSE_BANK_R = 2
export const POSE_BANK_L = 3
export const POSE_FLARE = 4
export const POSE_CROUCH = 5
export const POSE_TAKEOFF = 6
export const POSE_IDLE = 7
export const POSE_BRAKE = 8

const G0 = 9.80665
const FIXED_H = 1 / 60

type E = number[][]
function mk(): E {
  const e: E = []
  for (let i = 0; i < N_JOINTS; i++) e.push([0, 0, 0])
  return e
}
function set(e: E, joint: number, x: number, y: number, z: number) {
  e[joint][0] = x
  e[joint][1] = y
  e[joint][2] = z
}
// Mirror across the YZ plane: centre joints negate Y/Z, side joints swap sides.
const MIRROR = [0, 1, 2, 3, 4, 9, 10, 11, 12, 5, 6, 7, 8, 16, 17, 18, 13, 14, 15]
function mirror(e: E): E {
  return MIRROR.map((m) => [e[m][0], -e[m][1], -e[m][2]])
}

// --- Pose table (local Euler XYZ radians; +X swings hanging limbs forward,
//     +Z abducts the right arm/leg outward, mirrored on the left). -----------

const HOVER = mk()
set(HOVER, J.HIPS, -0.07, 0, 0)
set(HOVER, J.SPINE, -0.03, 0, 0)
set(HOVER, J.CHEST, 0.04, 0, 0)
set(HOVER, J.NECK, 0.04, 0, 0)
set(HOVER, J.HEAD, 0.02, 0, 0)
set(HOVER, J.SHOULDER_L, 0.03, 0, -0.06)
set(HOVER, J.UPPER_L, 0.12, 0, -0.34)
set(HOVER, J.FOREARM_L, 0.52, 0, -0.05)
set(HOVER, J.HAND_L, -0.12, 0, 0.06)
set(HOVER, J.SHOULDER_R, 0.03, 0, 0.06)
set(HOVER, J.UPPER_R, 0.12, 0, 0.34)
set(HOVER, J.FOREARM_R, 0.52, 0, 0.05)
set(HOVER, J.HAND_R, -0.12, 0, -0.06)
set(HOVER, J.THIGH_L, 0.16, 0, -0.1)
set(HOVER, J.SHIN_L, -0.3, 0, 0)
set(HOVER, J.FOOT_L, 0.14, 0, 0.02)
set(HOVER, J.THIGH_R, 0.16, 0, 0.1)
set(HOVER, J.SHIN_R, -0.3, 0, 0)
set(HOVER, J.FOOT_R, 0.14, 0, -0.02)

// Prone superhero line in the body frame (body +Y points along travel).
const CRUISE = mk()
set(CRUISE, J.HIPS, 0.02, 0, 0)
set(CRUISE, J.SPINE, 0.07, 0, 0)
set(CRUISE, J.CHEST, 0.12, 0, 0)
set(CRUISE, J.NECK, 0.18, 0, 0)
set(CRUISE, J.HEAD, 0.24, 0, 0)
set(CRUISE, J.SHOULDER_L, -0.04, 0, -0.1)
set(CRUISE, J.UPPER_L, -0.52, 0, -0.3)
set(CRUISE, J.FOREARM_L, 0.2, 0, -0.04)
set(CRUISE, J.HAND_L, -0.1, 0, 0.05)
set(CRUISE, J.SHOULDER_R, -0.04, 0, 0.1)
set(CRUISE, J.UPPER_R, -0.52, 0, 0.3)
set(CRUISE, J.FOREARM_R, 0.2, 0, 0.04)
set(CRUISE, J.HAND_R, -0.1, 0, -0.05)
set(CRUISE, J.THIGH_L, -0.12, 0, -0.06)
set(CRUISE, J.SHIN_L, -0.1, 0, 0)
set(CRUISE, J.FOOT_L, -0.62, 0, 0.03)
set(CRUISE, J.THIGH_R, -0.12, 0, 0.06)
set(CRUISE, J.SHIN_R, -0.1, 0, 0)
set(CRUISE, J.FOOT_R, -0.62, 0, -0.03)

// Carving right: outside (left) arm sweeps out, inside arm tucks, head looks in.
const BANK_R = mk()
set(BANK_R, J.HIPS, 0.0, 0.02, 0.05)
set(BANK_R, J.SPINE, 0.02, -0.05, 0.06)
set(BANK_R, J.CHEST, 0.05, -0.08, 0.1)
set(BANK_R, J.NECK, 0.03, -0.16, 0.13)
set(BANK_R, J.HEAD, 0.02, -0.2, 0.15)
set(BANK_R, J.SHOULDER_L, 0.02, 0.06, -0.16)
set(BANK_R, J.UPPER_L, -0.2, 0.15, -0.98)
set(BANK_R, J.FOREARM_L, 0.28, 0, -0.06)
set(BANK_R, J.HAND_L, -0.08, 0, 0.05)
set(BANK_R, J.SHOULDER_R, 0.05, -0.06, 0.1)
set(BANK_R, J.UPPER_R, 0.3, -0.1, 0.3)
set(BANK_R, J.FOREARM_R, 0.95, 0, 0.04)
set(BANK_R, J.HAND_R, -0.1, 0, -0.06)
set(BANK_R, J.THIGH_L, -0.16, 0, -0.14)
set(BANK_R, J.SHIN_L, -0.16, 0, 0)
set(BANK_R, J.FOOT_L, -0.48, 0, 0.05)
set(BANK_R, J.THIGH_R, 0.28, 0, 0.14)
set(BANK_R, J.SHIN_R, -0.56, 0, 0)
set(BANK_R, J.FOOT_R, 0.1, 0, -0.03)

// Airbrake flare: upright, chest open, arms spread wide, knees soft.
const FLARE = mk()
set(FLARE, J.HIPS, 0.07, 0, 0)
set(FLARE, J.SPINE, 0.05, 0, 0)
set(FLARE, J.CHEST, 0.08, 0, 0)
set(FLARE, J.NECK, -0.05, 0, 0)
set(FLARE, J.HEAD, -0.1, 0, 0)
set(FLARE, J.SHOULDER_L, 0.05, 0, -0.12)
set(FLARE, J.UPPER_L, 0.3, 0, -1.12)
set(FLARE, J.FOREARM_L, 0.55, 0, -0.1)
set(FLARE, J.HAND_L, -0.35, 0, 0.1)
set(FLARE, J.SHOULDER_R, 0.05, 0, 0.12)
set(FLARE, J.UPPER_R, 0.3, 0, 1.12)
set(FLARE, J.FOREARM_R, 0.55, 0, 0.1)
set(FLARE, J.HAND_R, -0.35, 0, -0.1)
set(FLARE, J.THIGH_L, 0.42, 0, -0.26)
set(FLARE, J.SHIN_L, -0.8, 0, 0)
set(FLARE, J.FOOT_L, 0.38, 0, 0.04)
set(FLARE, J.THIGH_R, 0.42, 0, 0.26)
set(FLARE, J.SHIN_R, -0.8, 0, 0)
set(FLARE, J.FOOT_R, 0.38, 0, -0.04)

// Deep launch crouch; rig drops 0.26 m and leg IK keeps the boots planted.
const CROUCH = mk()
set(CROUCH, J.HIPS, -0.28, 0, 0)
set(CROUCH, J.SPINE, -0.14, 0, 0)
set(CROUCH, J.CHEST, -0.12, 0, 0)
set(CROUCH, J.NECK, 0.24, 0, 0)
set(CROUCH, J.HEAD, 0.22, 0, 0)
set(CROUCH, J.SHOULDER_L, -0.05, 0, -0.1)
set(CROUCH, J.UPPER_L, -0.42, 0, -0.4)
set(CROUCH, J.FOREARM_L, 0.55, 0, -0.06)
set(CROUCH, J.HAND_L, -0.2, 0, 0.05)
set(CROUCH, J.SHOULDER_R, -0.05, 0, 0.1)
set(CROUCH, J.UPPER_R, -0.42, 0, 0.4)
set(CROUCH, J.FOREARM_R, 0.55, 0, 0.06)
set(CROUCH, J.HAND_R, -0.2, 0, -0.05)
set(CROUCH, J.THIGH_L, 0.95, 0, -0.24)
set(CROUCH, J.SHIN_L, -1.65, 0, 0)
set(CROUCH, J.FOOT_L, 0.72, 0, 0.04)
set(CROUCH, J.THIGH_R, 0.95, 0, 0.24)
set(CROUCH, J.SHIN_R, -1.65, 0, 0)
set(CROUCH, J.FOOT_R, 0.72, 0, -0.04)

// Crouch opening into hover as the suit lifts off the pad.
const TAKEOFF = mk()
set(TAKEOFF, J.HIPS, -0.04, 0, 0)
set(TAKEOFF, J.SPINE, 0.02, 0, 0)
set(TAKEOFF, J.CHEST, 0.06, 0, 0)
set(TAKEOFF, J.NECK, 0.02, 0, 0)
set(TAKEOFF, J.HEAD, 0.06, 0, 0)
set(TAKEOFF, J.SHOULDER_L, 0.05, 0, -0.14)
set(TAKEOFF, J.UPPER_L, -0.1, 0, -0.62)
set(TAKEOFF, J.FOREARM_L, 0.32, 0, -0.08)
set(TAKEOFF, J.HAND_L, -0.18, 0, 0.05)
set(TAKEOFF, J.SHOULDER_R, 0.05, 0, 0.14)
set(TAKEOFF, J.UPPER_R, -0.1, 0, 0.62)
set(TAKEOFF, J.FOREARM_R, 0.32, 0, 0.08)
set(TAKEOFF, J.HAND_R, -0.18, 0, -0.05)
set(TAKEOFF, J.THIGH_L, 0.2, 0, -0.1)
set(TAKEOFF, J.SHIN_L, -0.38, 0, 0)
set(TAKEOFF, J.FOOT_L, -0.5, 0, 0.02)
set(TAKEOFF, J.THIGH_R, 0.2, 0, 0.1)
set(TAKEOFF, J.SHIN_R, -0.38, 0, 0)
set(TAKEOFF, J.FOOT_R, -0.5, 0, -0.02)

// Free-fall spread: limbs float out and trail on the airstream.
const IDLE = mk()
set(IDLE, J.HIPS, 0.06, 0, 0)
set(IDLE, J.SPINE, 0.05, 0, 0)
set(IDLE, J.CHEST, 0.08, 0, 0)
set(IDLE, J.NECK, -0.1, 0, 0)
set(IDLE, J.HEAD, -0.16, 0, 0)
set(IDLE, J.SHOULDER_L, 0.02, 0, -0.1)
set(IDLE, J.UPPER_L, 0.1, 0, -1.05)
set(IDLE, J.FOREARM_L, 0.42, 0, -0.1)
set(IDLE, J.HAND_L, -0.15, 0, 0.1)
set(IDLE, J.SHOULDER_R, 0.02, 0, 0.1)
set(IDLE, J.UPPER_R, 0.1, 0, 1.05)
set(IDLE, J.FOREARM_R, 0.42, 0, 0.1)
set(IDLE, J.HAND_R, -0.15, 0, -0.1)
set(IDLE, J.THIGH_L, 0.26, 0, -0.24)
set(IDLE, J.SHIN_L, -0.55, 0, 0)
set(IDLE, J.FOOT_L, -0.15, 0, 0.04)
set(IDLE, J.THIGH_R, 0.26, 0, 0.24)
set(IDLE, J.SHIN_R, -0.55, 0, 0)
set(IDLE, J.FOOT_R, -0.15, 0, -0.04)

// Retro blast: chest lifts and arches back, both arms thrust forward with
// palms rolled to face the direction of travel (repulsors fire forward to
// bleed speed), legs trail bent. FK-checked: palm exhaust ends forward.
const BRAKE = mk()
set(BRAKE, J.HIPS, 0.1, 0, 0)
set(BRAKE, J.SPINE, 0.14, 0, 0)
set(BRAKE, J.CHEST, 0.18, 0, 0)
set(BRAKE, J.NECK, -0.18, 0, 0)
set(BRAKE, J.HEAD, -0.22, 0, 0)
set(BRAKE, J.SHOULDER_L, 0.12, 0, -0.14)
set(BRAKE, J.UPPER_L, 1.25, 0, -0.3)
set(BRAKE, J.FOREARM_L, 0.32, 0, -0.06)
set(BRAKE, J.HAND_L, 0.12, 0, 0.04)
set(BRAKE, J.SHOULDER_R, 0.12, 0, 0.14)
set(BRAKE, J.UPPER_R, 1.25, 0, 0.3)
set(BRAKE, J.FOREARM_R, 0.32, 0, 0.06)
set(BRAKE, J.HAND_R, 0.12, 0, -0.04)
set(BRAKE, J.THIGH_L, -0.28, 0, -0.1)
set(BRAKE, J.SHIN_L, -0.18, 0, 0)
set(BRAKE, J.FOOT_L, -0.45, 0, 0.02)
set(BRAKE, J.THIGH_R, -0.28, 0, 0.1)
set(BRAKE, J.SHIN_R, -0.18, 0, 0)
set(BRAKE, J.FOOT_R, -0.45, 0, -0.02)

const POSES: E[] = [HOVER, CRUISE, BANK_R, mirror(BANK_R), FLARE, CROUCH, TAKEOFF, IDLE, BRAKE]
// Rig vertical offset per pose (positive lifts the hips; crouch drops them).
const RIG_Y = [0, 0, 0, 0, -0.03, -0.26, 0.02, 0, -0.02]

// Flattened pose quaternions: [pose][joint][xyzw].
const POSE_Q = new Float32Array(POSE_COUNT * N_JOINTS * 4)
{
  const e = new Euler()
  const q = new Quaternion()
  for (let p = 0; p < POSE_COUNT; p++)
    for (let j = 0; j < N_JOINTS; j++) {
      const a = POSES[p][j]
      e.set(a[0], a[1], a[2], 'XYZ')
      q.setFromEuler(e)
      const o = (p * N_JOINTS + j) * 4
      POSE_Q[o] = q.x
      POSE_Q[o + 1] = q.y
      POSE_Q[o + 2] = q.z
      POSE_Q[o + 3] = q.w
    }
}

// Spring channels: armL(x,z), armR(x,z), legL(x,z), legR(x,z), head(x,z).
// Per-group tuning: floaty arms, heavier legs, quick helmet — all stable at
// the fixed 1/60 s sub-step (omega*h <= ~0.18).
const SPRING_LIMIT = [0.32, 0.28, 0.32, 0.28, 0.22, 0.2, 0.22, 0.2, 0.2, 0.18]
const SPRING_K = [45, 45, 45, 45, 75, 75, 75, 75, 110, 110]
const SPRING_C = [10, 10, 10, 10, 13.5, 13.5, 13.5, 13.5, 16, 16] // zeta ~0.75 per group

// Procedural pose evaluator for the Halcyon H1. Pure state machine: evaluates
// once per rendered frame, springs on a fixed 1/60 s sub-step, deterministic.
export class SuitAnimator {
  // Final local joint quaternions (19 * xyzw) after springs, look and flutter.
  readonly q = new Float32Array(N_JOINTS * 4)
  // Pose weights [hover, cruise, bankR, bankL, flare, crouch, takeoff, idle].
  readonly weights = new Float32Array(POSE_COUNT)
  rigY = 0
  ikFade = 0
  // Exposed for audio/debug/drag agreement.
  crouch = 0
  // Composed brake-blast and glide weights (FX palm-flare / glide dim cues).
  brakeW = 0
  glideW = 0
  private dCruise = 0
  private dIdle = 0
  private dFlare = 0
  private dTake = 0
  private dBank = 0
  private dCrouch = 0
  private dBrake = 0
  private dGlide = 0
  private turnW = 0
  private springs = new Float32Array(10)
  private springVel = new Float32Array(10)
  private targets = new Float32Array(10)
  private acc = 0
  private accSm = new Vector3()
  private lastVel = new Vector3()
  private hasVel = false
  private lookYaw = 0
  private lookPitch = 0
  private speedSm = 0
  private boostSm = 0
  private dStream = 0
  private chestYaw = 0
  private prevGrounded = false
  private prevVy = 0
  private landDip = 0
  private landVel = 0
  private landTimer = 0
  private prevBank = 0
  private bankAnt = 0
  private prevDBrake = 0
  private brakeDip = 0
  private prevBoosting = false
  private boostAntT = 0
  private boostAntActive = false
  // Scratch (zero allocations in update/blend).
  private qInv = new Quaternion()
  private vB = new Vector3()
  private v1 = new Vector3()
  private v2 = new Vector3()
  private sf = new Vector3()
  private tmpQ = new Quaternion()
  private tmpQ2 = new Quaternion()
  private tmpE = new Euler()

  constructor() {
    this.reset()
  }

  reset() {
    this.dCruise = this.dIdle = this.dFlare = this.dTake = this.dBank = this.dCrouch = 0
    this.dBrake = this.dGlide = this.turnW = 0
    this.brakeW = this.glideW = 0
    this.springs.fill(0)
    this.springVel.fill(0)
    this.acc = 0
    this.accSm.set(0, 0, 0)
    this.hasVel = false
    this.lookYaw = 0
    this.lookPitch = 0
    this.speedSm = 0
    this.boostSm = 0
    this.dStream = 0
    this.chestYaw = 0
    this.prevGrounded = false
    this.prevVy = 0
    this.landDip = 0
    this.landVel = 0
    this.landTimer = 0
    this.prevBank = 0
    this.bankAnt = 0
    this.prevDBrake = 0
    this.brakeDip = 0
    this.prevBoosting = false
    this.boostAntT = 0
    this.boostAntActive = false
    this.rigY = 0
    this.ikFade = 0
    this.crouch = 0
    this.weights.fill(0)
    this.weights[POSE_HOVER] = 1
    this.blend(0)
  }

  // Flight restart / crash: throw away momentum in the secondary springs.
  resetSprings() {
    this.springs.fill(0)
    this.springVel.fill(0)
    this.acc = 0
    this.accSm.set(0, 0, 0)
    this.hasVel = false
    this.speedSm = 0
    this.boostSm = 0
    this.dStream = 0
    this.chestYaw = 0
    this.prevGrounded = false
    this.prevVy = 0
    this.landDip = 0
    this.landVel = 0
    this.landTimer = 0
    this.prevBank = 0
    this.bankAnt = 0
    this.prevDBrake = 0
    this.brakeDip = 0
    this.prevBoosting = false
    this.boostAntT = 0
    this.boostAntActive = false
  }

  // Direction-aware exponential smoothing: poses can snap in fast and relax slowly.
  private dampDir(cur: number, target: number, attack: number, release: number, dt: number) {
    return damp(cur, target, target > cur ? attack : release, dt)
  }

  // Menu showcase: settle into the upright hover pose with a gentle bob.
  updateMenu(dt: number, time: number) {
    const adt = clamp(dt, 0, 0.05)
    this.dCruise = damp(this.dCruise, 0, 8, adt)
    this.dIdle = damp(this.dIdle, 0, 8, adt)
    this.dFlare = damp(this.dFlare, 0, 8, adt)
    this.dTake = damp(this.dTake, 0, 8, adt)
    this.dBank = damp(this.dBank, 0, 8, adt)
    this.dCrouch = damp(this.dCrouch, 0, 8, adt)
    this.dBrake = damp(this.dBrake, 0, 8, adt)
    this.dGlide = damp(this.dGlide, 0, 8, adt)
    this.turnW = damp(this.turnW, 0, 8, adt)
    this.bankAnt = damp(this.bankAnt, 0, 8, adt)
    this.brakeDip = damp(this.brakeDip, 0, 8, adt)
    this.prevBank = this.dBank
    this.prevDBrake = this.dBrake
    this.prevBoosting = false
    this.boostAntActive = false
    this.boostAntT = 0
    this.composeWeights()
    this.brakeW = this.weights[POSE_BRAKE]
    this.glideW = this.dGlide
    this.targets.fill(0)
    this.stepSprings(adt)
    this.lookYaw = 0
    this.lookPitch = 0
    this.ikFade = damp(this.ikFade, 0, 10, adt)
    let ry = 0
    for (let i = 0; i < POSE_COUNT; i++) ry += this.weights[i] * RIG_Y[i]
    this.rigY = ry + Math.sin(time * 1.25) * 0.035
    this.crouch = 0
    this.blend(time)
    // Heroic hover flourishes on one breathing rhythm: floating arms, weight
    // shift, and a slow occasional glance (sin^3 scan).
    const b = Math.sin(time * 0.95)
    const scan = Math.sin(time * 0.45)
    this.addEuler(J.HIPS, 0, 0, 0.018 * Math.sin(time * 0.42))
    this.addEuler(J.UPPER_L, 0.02 * b, 0, -0.05 - 0.035 * b)
    this.addEuler(J.UPPER_R, 0.02 * b, 0, 0.05 + 0.035 * b)
    this.addEuler(J.FOREARM_L, 0.05 * Math.sin(time * 0.95 + 0.4), 0, 0)
    this.addEuler(J.FOREARM_R, 0.05 * Math.sin(time * 0.95 + 1.7), 0, 0)
    this.addEuler(J.SHOULDER_L, 0, 0, -0.02 * b)
    this.addEuler(J.SHOULDER_R, 0, 0, 0.02 * b)
    this.addEuler(J.THIGH_L, 0.02 * b, 0, -0.01 * b)
    this.addEuler(J.THIGH_R, -0.02 * b, 0, 0.01 * b)
    this.addEuler(J.CHEST, 0.02 * b, 0, 0)
    this.addEuler(J.SPINE, 0, 0, 0.012 * b)
    this.addEuler(J.HEAD, 0.01 * b, 0.14 * scan * scan * scan, 0)
  }

  // clearance: metres between the soles and the surface below the root.
  update(f: SuitFlight, dt: number, time: number, clearance: number, grounded: boolean) {
    const adt = clamp(dt, 0, 0.05)
    const s = f.suit
    const o = f.orientation
    this.qInv.copy(o).invert()
    const vel = f.vel
    // Smoothed world acceleration from the kinematic state, then body-frame
    // specific force (a - g) in g units: zero in free fall, +1 up in hover.
    if (adt > 1e-4) {
      if (!this.hasVel) {
        this.lastVel.copy(vel)
        this.accSm.set(0, 0, 0)
        this.hasVel = true
      }
      this.v1.subVectors(vel, this.lastVel).divideScalar(adt)
      const al = this.v1.length()
      if (al > 90) this.v1.multiplyScalar(90 / al)
      this.accSm.lerp(this.v1, 1 - Math.exp(-14 * adt))
      this.lastVel.copy(vel)
    }
    this.sf.copy(this.accSm)
    this.sf.y += G0
    this.sf.applyQuaternion(this.qInv).divideScalar(G0)

    this.vB.copy(vel).applyQuaternion(this.qInv)
    const speed = vel.length()
    const hSpeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z)

    // Roll of the body in the world: negative = right side down (bank right).
    this.v1.set(1, 0, 0).applyQuaternion(o)
    this.v2.set(0, 1, 0).applyQuaternion(o)
    const roll = Math.atan2(this.v1.y, this.v2.y)

    const air = grounded ? 0 : 1
    const pk = Math.max(s.thrust, f.engine)
    this.dCruise = this.dampDir(this.dCruise, smooth(7, 24, hSpeed) * air, 9, 6, adt)
    this.dIdle = this.dampDir(this.dIdle, s.idle && air ? 1 : 0, 5, 4, adt)
    // The airbrake pose only blooms at low speed (as in the sim); at pace the
    // brake gets a partial flare instead of spreading wide open.
    const flareGate = 1 - 0.75 * smooth(45, 85, hSpeed)
    this.dFlare = this.dampDir(this.dFlare, smooth(0.12, 0.72, f.brake) * air * flareGate, 12, 5, adt)
    // Retro blast: arms thrust forward palms-first while braking at speed
    // (below ~12 m/s the spread FLARE pose owns the brake instead).
    this.dBrake = this.dampDir(
      this.dBrake,
      air * smooth(0.2, 0.65, f.brake) * smooth(3, 12, hSpeed) * (s.idle || s.stabilizerRecovering ? 0 : 1),
      12,
      5,
      adt,
    )
    const rise = smooth(0.1, 1.4, vel.y)
    this.dTake = this.dampDir(
      this.dTake,
      air * (1 - smooth(1.8, 6.5, clearance)) * (1 - smooth(4, 10, hSpeed)) * smooth(0.3, 0.72, pk) * rise,
      9,
      7,
      adt,
    )
    // Banking is roll-led, with yaw-rate added so flat heading turns carve too.
    this.dBank = this.dampDir(this.dBank, clamp(roll / 0.55 + s.omegaY * 0.3, -1, 1) * air, 10, 6, adt)
    // Bank counter-roll anticipation: dBank<0 blends BANK_R, whose CHEST z is
    // +0.10, so -bankRate leads that counter-roll (opposite the dBank sign).
    const bankRate = adt > 1e-4 ? clamp((this.dBank - this.prevBank) / adt, -4, 4) : 0
    this.bankAnt = damp(this.bankAnt, clamp(-bankRate * 0.06, -0.14, 0.14), 10, adt)
    this.prevBank = this.dBank
    // Brake-release settle dip: only while dBrake is falling, decays with it.
    this.brakeDip = damp(this.brakeDip, clamp((this.prevDBrake - this.dBrake) * 8, 0, 0.25), 12, adt)
    this.prevDBrake = this.dBrake
    this.dCrouch = this.dampDir(this.dCrouch, grounded ? 0.18 + 0.77 * smooth(0.05, 0.55, pk) : 0, 10, 7, adt)
    // Streamline envelope: arms/legs tuck progressively with speed and overdrive.
    this.speedSm = damp(this.speedSm, speed, 6, adt)
    this.boostSm = damp(this.boostSm, s.boosting ? 1 : 0, 5, adt)
    // Boost open-out pulse: one 0.45 s sine envelope per boost rising edge.
    if (s.boosting && !this.prevBoosting) {
      this.boostAntT = 0
      this.boostAntActive = true
    }
    this.prevBoosting = s.boosting
    if (this.boostAntActive) {
      this.boostAntT += adt
      if (this.boostAntT >= 0.45) {
        this.boostAntT = 0
        this.boostAntActive = false
      }
    }
    const streamT =
      clamp(smooth(24, 140, speed) * 0.72 + clamp(s.boost, 0, 1) * 0.45, 0, 1) * air * (s.idle ? 0.15 : 1)
    this.dStream = damp(this.dStream, streamT, 6, adt)
    this.chestYaw = damp(this.chestYaw, clamp(-s.omegaY * 0.1, -0.18, 0.18), 6, adt)
    // Glide: thrusters idle at speed, or a low-thrust fast coast. Slow bloom.
    const glideT =
      air *
      Math.max(
        s.gliding ? 1 : 0,
        smooth(12, 30, this.speedSm) *
          (1 - smooth(0.08, 0.22, pk)) *
          (1 - this.boostSm) *
          (1 - this.dBrake) *
          (1 - this.dFlare) *
          (1 - smooth(1, 4, vel.y)),
      )
    this.dGlide = this.dampDir(this.dGlide, glideT, 3, 6, adt)
    this.glideW = this.dGlide
    this.turnW = damp(this.turnW, clamp(-s.omegaY * 0.4, -1, 1) * air, 6, adt)

    this.composeWeights()
    const w = this.weights
    this.crouch = w[POSE_CROUCH]
    this.brakeW = w[POSE_BRAKE]

    // Spring targets from body-frame specific force, angular rate, g-load.
    const sfx = this.sf.x
    const sfz = this.sf.z
    const gx = s.omegaX
    const gz = s.omegaZ
    const gl = clamp(s.gLoad - 1, -1.2, 2.5)
    const tg = this.targets
    const armX = clamp(0.15 * sfz - 0.11 * gx - 0.035 * gl + 0.05 * f.brake, -0.32, 0.32)
    const armZ = clamp(-0.14 * sfx + 0.1 * gz, -0.28, 0.28)
    // Yaw counter-swing: in a turn the two sides trail differentially.
    const yawT = clamp(s.omegaY * 0.055, -0.13, 0.13)
    tg[0] = armX
    tg[1] = clamp(armZ - yawT, -0.28, 0.28)
    tg[2] = armX
    tg[3] = clamp(armZ + yawT, -0.28, 0.28)
    const legX = clamp(0.1 * sfz - 0.08 * gx + 0.04 * f.brake, -0.22, 0.22)
    const legZ = clamp(-0.09 * sfx + 0.07 * gz, -0.2, 0.2)
    tg[4] = clamp(legX - yawT * 0.6, -0.22, 0.22)
    tg[5] = legZ
    tg[6] = clamp(legX + yawT * 0.6, -0.22, 0.22)
    tg[7] = legZ
    tg[8] = clamp(-0.11 * sfz - 0.1 * gx - 0.025 * gl, -0.2, 0.2)
    tg[9] = clamp(0.1 * sfx - 0.09 * gz, -0.18, 0.18)
    this.stepSprings(adt)

    // Head look toward the airstream (slightly), damped and slew-limited so
    // velocity jitter never reaches the helmet, with a small turn lead.
    const idle = w[POSE_IDLE]
    const lookBase = smooth(3, 18, speed) * (1 - 0.75 * idle)
    const hb = Math.sqrt(this.vB.x * this.vB.x + this.vB.z * this.vB.z)
    const wantYaw =
      clamp(Math.atan2(-this.vB.x, -this.vB.z), -0.5, 0.5) * 0.33 * lookBase +
      clamp(s.omegaY, -2, 2) * 0.045 * lookBase
    const wantPitch = clamp(Math.atan2(this.vB.y, hb + 0.01), -0.32, 0.46) * 0.3 * lookBase
    const prevYaw = this.lookYaw
    const prevPitch = this.lookPitch
    this.lookYaw = damp(this.lookYaw, clamp(wantYaw, -0.55, 0.55), 10, adt)
    this.lookPitch = damp(this.lookPitch, clamp(wantPitch, -0.4, 0.5), 10, adt)
    const maxStep = 2.6 * adt
    this.lookYaw = prevYaw + clamp(this.lookYaw - prevYaw, -maxStep, maxStep)
    this.lookPitch = prevPitch + clamp(this.lookPitch - prevPitch, -maxStep, maxStep)

    // Two-bone leg IK fade: full on the ground, gone above ~4 m or fast.
    const wantIk = (1 - smooth(2.2, 4.6, clearance)) * (1 - smooth(7, 13, speed)) * (1 - 0.85 * idle)
    this.ikFade = damp(this.ikFade, grounded ? Math.max(wantIk, 0.92) : wantIk, 12, adt)

    let ry = 0
    for (let i = 0; i < POSE_COUNT; i++) ry += w[i] * RIG_Y[i]
    ry += Math.sin(time * 1.55) * 0.01 * (w[POSE_HOVER] + 0.5 * w[POSE_TAKEOFF])
    // Landing absorption: a springy hip dip on touchdown, scaled by impact
    // sink rate, with a short re-trigger guard for bounces.
    if (grounded && !this.prevGrounded && this.prevVy < -1.1 && this.landTimer <= 0) {
      const impact = clamp(-this.prevVy, 1.1, 9)
      this.landVel -= 0.45 + impact * 0.4
      this.landTimer = 0.45
    }
    this.landTimer = Math.max(0, this.landTimer - adt)
    this.landVel += (-this.landDip * 120 - this.landVel * 11) * adt
    this.landDip = clamp(this.landDip + this.landVel * adt, -0.14, 0.04)
    ry += this.landDip
    this.prevGrounded = grounded
    this.prevVy = vel.y
    this.rigY = ry
    this.blend(time)
  }

  private composeWeights() {
    const w = this.weights
    let wh = 1
    let wc = 0
    let wbr = 0
    let wbl = 0
    let wf = 0
    let wt = 0
    let wi = 0
    // Cruise replaces hover.
    let k = 1 - this.dCruise
    wh *= k
    wc = this.dCruise
    // Free fall replaces everything before it.
    k = 1 - this.dIdle
    wh *= k
    wc *= k
    wi = this.dIdle
    // Brake flare replaces everything before it.
    k = 1 - this.dFlare
    wh *= k
    wc *= k
    wi *= k
    wf = this.dFlare
    // Retro-blast brake replaces cruise/flare (arms forward at speed).
    k = 1 - this.dBrake
    wh *= k
    wc *= k
    wi *= k
    wf *= k
    let wb = this.dBrake
    // Takeoff opening replaces everything before it.
    k = 1 - this.dTake
    wh *= k
    wc *= k
    wi *= k
    wf *= k
    wb *= k
    wt = this.dTake
    // Bank is an asymmetric overlay trimmed by float/brake poses.
    const bMag = smooth(0.2, 0.9, Math.abs(this.dBank)) * (1 - 0.5 * wi) * (1 - 0.4 * wf) * (1 - 0.45 * wb)
    k = 1 - bMag
    wh *= k
    wc *= k
    wi *= k
    wf *= k
    wb *= k
    wt *= k
    if (this.dBank < 0) wbr = bMag
    else wbl = bMag
    // Grounded crouch/ready stance replaces everything before it.
    const cr = this.dCrouch
    k = 1 - cr
    w[POSE_HOVER] = wh * k
    w[POSE_CRUISE] = wc * k
    w[POSE_BANK_R] = wbr * k
    w[POSE_BANK_L] = wbl * k
    w[POSE_FLARE] = wf * k
    w[POSE_CROUCH] = cr
    w[POSE_TAKEOFF] = wt * k
    w[POSE_IDLE] = wi * k
    w[POSE_BRAKE] = wb * k
  }

  private stepSprings(dt: number) {
    this.acc += dt
    let steps = 0
    while (this.acc >= FIXED_H && steps < 4) {
      for (let i = 0; i < 10; i++) {
        const lim = SPRING_LIMIT[i]
        const x = this.springs[i]
        const v = this.springVel[i]
        const a = (this.targets[i] - x) * SPRING_K[i] - v * SPRING_C[i]
        let nv = v + a * FIXED_H
        let nx = x + nv * FIXED_H
        if (nx > lim) {
          nx = lim
          if (nv > 0) nv *= 0.25
        } else if (nx < -lim) {
          nx = -lim
          if (nv < 0) nv *= 0.25
        }
        this.springs[i] = nx
        this.springVel[i] = nv
      }
      this.acc -= FIXED_H
      steps++
    }
    if (this.acc > FIXED_H) this.acc = 0
  }

  // Ordered weight blend (normalised quaternion average, shortest path) plus
  // spring, look, breathing and free-fall flutter offsets.
  private blend(time: number) {
    const q = this.q
    const w = this.weights
    for (let j = 0; j < N_JOINTS; j++) {
      let ax = 0
      let ay = 0
      let az = 0
      let aw = 0
      let has = false
      for (let p = 0; p < POSE_COUNT; p++) {
        const wp = w[p]
        if (wp < 1e-4) continue
        const o = (p * N_JOINTS + j) * 4
        let qx = POSE_Q[o]
        let qy = POSE_Q[o + 1]
        let qz = POSE_Q[o + 2]
        let qw = POSE_Q[o + 3]
        if (has) {
          const d = qx * ax + qy * ay + qz * az + qw * aw
          if (d < 0) {
            qx = -qx
            qy = -qy
            qz = -qz
            qw = -qw
          }
        }
        ax += wp * qx
        ay += wp * qy
        az += wp * qz
        aw += wp * qw
        has = true
      }
      const il = 1 / (Math.sqrt(ax * ax + ay * ay + az * az + aw * aw) || 1)
      q[j * 4] = ax * il
      q[j * 4 + 1] = ay * il
      q[j * 4 + 2] = az * il
      q[j * 4 + 3] = aw * il
    }
    const sp = this.springs
    const idle = w[POSE_IDLE]
    const legW = 1 - this.ikFade * 0.92
    // Streamline tuck grows with speed/overdrive; free-fall flutter strengthens
    // with airspeed so the limbs trail and stir in the slipstream.
    const tuck =
      this.dStream *
      (1 - idle * 0.7) *
      (1 - w[POSE_FLARE] * 0.55) *
      (1 - this.crouch * 0.7) *
      (1 - this.brakeW * 0.85) *
      (1 - this.glideW * 0.8)
    const flutter = idle * (0.35 + 0.65 * smooth(8, 55, this.speedSm))
    const brakeDip = this.brakeDip
    const boostEnv =
      (this.boostAntActive ? Math.sin(Math.PI * Math.min(this.boostAntT / 0.45, 1)) : 0) * (1 - this.brakeW)
    const boostArm = boostEnv * (1 - idle)
    // Arms trail/brace and float in free fall.
    this.addEuler(
      J.UPPER_L,
      sp[0] + flutter * 0.06 * Math.sin(time * 1.3 + 0.4) - 0.2 * tuck - brakeDip * 0.5,
      0,
      sp[1] + flutter * (-0.07 + 0.05 * Math.sin(time * 1.8)) + 0.22 * tuck - 0.35 * boostArm,
    )
    this.addEuler(
      J.UPPER_R,
      sp[2] + flutter * 0.06 * Math.sin(time * 1.3 + 2.1) - 0.2 * tuck - brakeDip * 0.5,
      0,
      sp[3] + flutter * (0.07 + 0.05 * Math.sin(time * 1.8 + 1.1)) - 0.22 * tuck + 0.35 * boostArm,
    )
    this.addEuler(
      J.FOREARM_L,
      sp[0] * 0.35 +
        flutter * 0.08 * Math.sin(time * 2.1 + 0.7) -
        0.18 * tuck +
        0.15 * boostEnv -
        brakeDip * 0.3,
      0,
      sp[1] * 0.25,
    )
    this.addEuler(
      J.FOREARM_R,
      sp[2] * 0.35 +
        flutter * 0.08 * Math.sin(time * 2.1 + 2.8) -
        0.18 * tuck +
        0.15 * boostEnv -
        brakeDip * 0.3,
      0,
      sp[3] * 0.25,
    )
    // Wrist lag slaved from the arm springs (counter-whip) + idle flutter.
    this.addEuler(J.HAND_L, -sp[0] * 0.42 + flutter * 0.07 * Math.sin(time * 2.6 + 1.2), 0, -sp[1] * 0.3)
    this.addEuler(J.HAND_R, -sp[2] * 0.42 + flutter * 0.07 * Math.sin(time * 2.6 + 2.9), 0, -sp[3] * 0.3)
    this.addEuler(
      J.THIGH_L,
      (sp[4] + flutter * 0.05 * Math.sin(time * 1.5 + 0.2)) * legW,
      0,
      (sp[5] + 0.07 * tuck) * legW,
    )
    this.addEuler(
      J.THIGH_R,
      (sp[6] + flutter * 0.05 * Math.sin(time * 1.5 + 1.9)) * legW,
      0,
      (sp[7] - 0.07 * tuck) * legW,
    )
    this.addEuler(
      J.SHIN_L,
      (-sp[4] * 0.45 - flutter * 0.06 * Math.sin(time * 1.5 + 0.9) + 0.12 * tuck) * legW,
      0,
      0,
    )
    this.addEuler(
      J.SHIN_R,
      (-sp[6] * 0.45 - flutter * 0.06 * Math.sin(time * 1.5 + 2.6) + 0.12 * tuck) * legW,
      0,
      0,
    )
    // Ankle whip + toe point at speed (IK overrides feet near the ground).
    this.addEuler(J.FOOT_L, (-sp[4] * 0.45 - 0.3 * tuck) * legW, 0, 0)
    this.addEuler(J.FOOT_R, (-sp[6] * 0.45 - 0.3 * tuck) * legW, 0, 0)
    // Glide relaxation + turn differential (outside arm sweeps back/out,
    // inside arm punches forward/down with a tucked knee).
    const gw = this.glideW
    const tw = this.turnW * (1 - 0.5 * this.brakeW) * (1 - 0.6 * gw)
    if (gw > 0.001 || Math.abs(tw) > 0.001) {
      const armOut = gw * (0.25 * (1 - idle) - 0.15 * idle)
      this.addEuler(J.UPPER_L, -0.35 * gw - 0.3 * tw, 0, -0.2 * tw - armOut)
      this.addEuler(J.UPPER_R, -0.35 * gw + 0.35 * tw, 0, -0.1 * tw + armOut)
      this.addEuler(J.FOREARM_L, 0.18 * gw - 0.15 * tw, 0, 0)
      this.addEuler(J.FOREARM_R, 0.18 * gw + 0.3 * tw, 0, 0)
      this.addEuler(J.HAND_L, 0.1 * gw, 0, 0)
      this.addEuler(J.HAND_R, 0.1 * gw, 0, 0)
      this.addEuler(J.THIGH_L, (-0.08 * gw - 0.08 * tw) * legW, 0, -0.04 * gw * legW)
      this.addEuler(J.THIGH_R, (-0.08 * gw + 0.2 * tw) * legW, 0, 0.04 * gw * legW)
      this.addEuler(J.SHIN_L, 0.1 * gw * legW, 0, 0)
      this.addEuler(J.SHIN_R, (0.1 * gw - 0.25 * tw) * legW, 0, 0)
      this.addEuler(J.FOOT_L, 0.35 * gw * legW, 0, 0)
      this.addEuler(J.FOOT_R, 0.35 * gw * legW, 0, 0)
      this.addEuler(J.SPINE, -0.06 * gw, 0, 0)
      this.addEuler(J.CHEST, -0.08 * gw, 0, 0)
      this.addEuler(J.NECK, -0.1 * gw, 0, 0)
      this.addEuler(J.SHOULDER_L, 0, 0, 0.04 * gw)
      this.addEuler(J.SHOULDER_R, 0, 0, -0.04 * gw)
    }
    // Shoulder shrug under load, torso slaved lag + counter-yaw, landing flare.
    const shrug = clamp((this.sf.y - 1) * 0.05, -0.05, 0.12) + tuck * 0.05
    this.addEuler(J.SHOULDER_L, 0, 0, -shrug)
    this.addEuler(J.SHOULDER_R, 0, 0, shrug)
    const chestPitch = (sp[0] + sp[2]) * 0.11 + tuck * 0.03
    const chestRoll = (sp[1] + sp[3]) * 0.09
    this.addEuler(J.CHEST, chestPitch - 0.08 * boostEnv, this.chestYaw, chestRoll + this.bankAnt)
    this.addEuler(J.SPINE, chestPitch * 0.5, this.chestYaw * 0.5, chestRoll * 0.5 + this.bankAnt * 0.5)
    const landFlare = clamp(-this.landDip * 1.4, 0, 0.18)
    if (landFlare > 0.001) {
      this.addEuler(J.UPPER_L, 0, 0, -landFlare)
      this.addEuler(J.UPPER_R, 0, 0, landFlare)
      this.addEuler(J.FOREARM_L, -landFlare * 0.5, 0, 0)
      this.addEuler(J.FOREARM_R, -landFlare * 0.5, 0, 0)
      this.addEuler(J.HEAD, landFlare * 0.6, 0, 0)
    }
    if (tuck > 0.001) this.addEuler(J.HEAD, 0.08 * tuck, 0, 0)
    // Chest breathing: deeper at rest, held at speed/boost, panting after a
    // hard touchdown (landDip is negative while compressed).
    const breathAmp =
      0.012 * (1.15 - 0.5 * clamp(this.speedSm / 140, 0, 1) - 0.35 * this.boostSm) - this.landDip * 0.04
    this.addEuler(J.CHEST, breathAmp * Math.sin(time * 1.35) * (w[POSE_HOVER] + 0.4), 0, 0)
    // Head look + spring lag (split across neck and head).
    this.addEuler(J.NECK, this.lookPitch * 0.4 + sp[8] * 0.35, this.lookYaw * 0.4, sp[9] * 0.35)
    this.addEuler(J.HEAD, this.lookPitch * 0.6 + sp[8] * 0.65, this.lookYaw * 0.6, sp[9] * 0.65)
  }

  private addEuler(joint: number, x: number, y: number, z: number) {
    if (x === 0 && y === 0 && z === 0) return
    this.tmpE.set(x, y, z, 'XYZ')
    this.tmpQ.setFromEuler(this.tmpE)
    const o = joint * 4
    this.tmpQ2.set(this.q[o], this.q[o + 1], this.q[o + 2], this.q[o + 3])
    this.tmpQ2.multiply(this.tmpQ)
    this.q[o] = this.tmpQ2.x
    this.q[o + 1] = this.tmpQ2.y
    this.q[o + 2] = this.tmpQ2.z
    this.q[o + 3] = this.tmpQ2.w
  }
}

// --- Two-bone leg IK math (in the parent-of-thigh / hips joint space). -----

export const THIGH_LEN = 0.44
export const SHIN_LEN = 0.4
export const FOOT_SOLE = 0.075
const DOWN = new Vector3(0, -1, 0)
const ikD = new Vector3()
const ikBend = new Vector3()
const ikThighDir = new Vector3()
const ikShinDir = new Vector3()
const ikKnee = new Vector3()
const ikAnkle = new Vector3()
const ikQThigh = new Quaternion()
const ikQShin = new Quaternion()

export interface LegIKResult {
  thigh: Quaternion
  shin: Quaternion
  foot: Quaternion
}
// Solves thigh local quat (in hips space), shin local quat (relative to thigh)
// and foot local quat (relative to shin). `target` is the ankle position in
// hips space, `pole` a hips-space hint for the knee direction, `footHips` the
// desired foot orientation in hips space. Knee bends toward the pole.
export function solveLegIK(
  hip: Vector3,
  target: Vector3,
  pole: Vector3,
  footHips: Quaternion,
  out: LegIKResult,
) {
  ikD.subVectors(target, hip)
  let dist = ikD.length()
  if (dist < 1e-4) {
    ikD.set(0, -1, 0)
    dist = 1e-4
  }
  ikD.divideScalar(dist)
  const maxD = (THIGH_LEN + SHIN_LEN) * 0.992
  const reach = clamp(dist, 0.24, maxD)
  const cosA = clamp(
    (THIGH_LEN * THIGH_LEN + reach * reach - SHIN_LEN * SHIN_LEN) / (2 * THIGH_LEN * reach),
    -1,
    1,
  )
  const a = Math.acos(cosA)
  ikBend.copy(pole).addScaledVector(ikD, -pole.dot(ikD))
  if (ikBend.lengthSq() < 1e-6) {
    ikBend.set(0, 0, -1)
    ikBend.addScaledVector(ikD, -ikBend.dot(ikD))
    if (ikBend.lengthSq() < 1e-6) {
      ikBend.set(1, 0, 0)
      ikBend.addScaledVector(ikD, -ikBend.dot(ikD))
    }
  }
  ikBend.normalize()
  ikThighDir.copy(ikD).multiplyScalar(Math.cos(a)).addScaledVector(ikBend, Math.sin(a))
  ikKnee.copy(hip).addScaledVector(ikThighDir, THIGH_LEN)
  ikAnkle.copy(hip).addScaledVector(ikD, reach)
  ikShinDir.subVectors(ikAnkle, ikKnee).normalize()
  ikQThigh.setFromUnitVectors(DOWN, ikThighDir)
  ikQShin.setFromUnitVectors(DOWN, ikShinDir)
  out.thigh.copy(ikQThigh)
  out.shin.copy(ikQThigh).invert().multiply(ikQShin)
  out.foot.copy(ikQShin).invert().multiply(footHips)
}
