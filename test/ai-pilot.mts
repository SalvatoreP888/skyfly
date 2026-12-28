// AI pilot: flies the Halcyon H1 through scripted missions using only the
// public Command interface (the same inputs a player produces), scores
// flight-feel metrics (jerk, omega, tilt, overshoot, settle time), and
// reports them so sim tuning can iterate against numbers, not vibes.
// Run: node --import tsx test/ai-pilot.mts [mission ...]
import { SuitFlight } from '../src/simulation/suit'
import { DT, neutral, type Command } from '../src/simulation/flight'
import { strips, wrap } from '../src/simulation/world'
import { clamp, wrapAngle } from '../src/simulation/math'
import { loadWorld } from './world'
import { Vector3 } from 'three'
import { writeFileSync } from 'node:fs'

const world = loadWorld()
const DEG = 180 / Math.PI
// --casual: quantize commands to keyboard-style binary inputs (the average
// player's actual control granularity) for usability testing.
let CASUAL = false

type Goal = { x: number; y: number; z: number; cruise: number; stop?: boolean }

class Pilot {
  goal: Goal | null = null
  finalHover = false
  brakeHard = false
  casual = CASUAL
  cmd: Command = neutral()

  quantize(c: Command): Command {
    if (!this.casual) return c
    const q = (v: number | undefined, t: number) => ((v ?? 0) > t ? 1 : (v ?? 0) < -t ? -1 : 0)
    c.pitch = q(c.pitch, 0.12)
    c.strafe = q(c.strafe, 0.12)
    c.yaw = q(c.yaw, 0.3)
    const lift = c.lift ?? 0
    c.lift = lift > 0.3 ? 1 : lift < -0.3 ? -0.6 : 0
    return c
  }

  compute(f: SuitFlight): Command {
    const cmd = neutral()
    if (this.brakeHard) {
      cmd.brake = true
      this.cmd = cmd
      return cmd
    }
    const g = this.goal
    if (!g) {
      this.cmd = cmd
      return cmd
    }
    const dx = wrap(g.x - f.pos.x)
    const dz = wrap(g.z - f.pos.z)
    const dy = g.y - f.pos.y
    const distXZ = Math.hypot(dx, dz)
    const dist = Math.hypot(distXZ, dy)
    // Desired velocity: cruise toward goal, easing in close (PD arrival).
    // Stop goals follow a braking curve (decel ~6 m/s²) so arrival is slow.
    const vDesMag = g.stop
      ? Math.min(g.cruise, Math.sqrt(2 * 6 * Math.max(dist, 0)) + 1.5)
      : Math.min(g.cruise, Math.max(4, dist * 0.55))
    const inv = distXZ > 0.01 ? vDesMag / distXZ : 0
    const vDesX = dx * inv
    const vDesZ = dz * inv
    const vyDes = clamp(dy * 0.7, -3.5, 16)
    // Heading frame from current yaw.
    const s = Math.sin(f.yaw)
    const c = Math.cos(f.yaw)
    const vHx = s
    const vHz = -c
    const vRx = c
    const vRz = s
    const vFh = f.vel.x * vHx + f.vel.z * vHz
    const vRh = f.vel.x * vRx + f.vel.z * vRz
    const wantF = vDesX * vHx + vDesZ * vHz
    const wantR = vDesX * vRx + vDesZ * vRz
    // Game commands are velocity fractions (dry max 150, strafe max 24);
    // blend in velocity-error feedback so the outer loop stays damped.
    cmd.pitch = clamp(wantF / 150 + (wantF - vFh) * 0.004, -1, 1)
    cmd.strafe = clamp(wantR / 24 + (wantR - vRh) * 0.02, -1, 1)
    // Yaw toward goal; when arrived, hold current heading.
    if (distXZ > 6) {
      const desYaw = Math.atan2(dx, -dz)
      cmd.yaw = clamp(wrapAngle(desYaw - f.yaw) * 1.4, -1, 1)
    }
    // Vertical: lift command maps to climb/sink rate targets in the assist
    // (feed-forward fraction + gentle feedback; stay out of the idle band).
    const ff = vyDes >= 0 ? vyDes / 24 : vyDes / 4.2
    cmd.lift = clamp(ff + (vyDes - f.vel.y) * 0.04, -0.85, 1)
    // Final stop: brake when inside the braking distance for current speed.
    const hsp = Math.hypot(f.vel.x, f.vel.z)
    cmd.brake = this.finalHover && hsp > 7 && dist < (hsp * hsp) / 28 + 12
    this.cmd = this.quantize(cmd)
    return this.cmd
  }
}

type Metrics = {
  name: string
  duration: number
  maxOmega: number
  maxTiltDeg: number
  jerkP95: number
  jerkMax: number
  accelMax: number
  finalDist: number
  settleTime: number
  maxAltDev: number
  crash: string
  extra?: Record<string, number>
}

function fly(f: SuitFlight, pilot: Pilot, seconds: number, opts: { recordAltFrom?: number } = {}): Metrics {
  const m: Metrics = {
    name: '',
    duration: 0,
    maxOmega: 0,
    maxTiltDeg: 0,
    jerkP95: 0,
    jerkMax: 0,
    accelMax: 0,
    finalDist: 0,
    settleTime: -1,
    maxAltDev: 0,
    crash: '',
  }
  const jerks: number[] = []
  const prevVel = new Vector3().copy(f.vel)
  const prevAcc = new Vector3()
  let hasAcc = false
  const q = f.orientation
  const y0 = f.pos.y
  for (let t = 0; t < seconds && !f.crash; t += DT) {
    f.step(pilot.compute(f))
    m.duration = t + DT
    const ax = (f.vel.x - prevVel.x) / DT
    const ay = (f.vel.y - prevVel.y) / DT
    const az = (f.vel.z - prevVel.z) / DT
    const amag = Math.hypot(ax, ay, az)
    if (hasAcc) {
      const j = Math.hypot(ax - prevAcc.x, ay - prevAcc.y, az - prevAcc.z) / DT
      jerks.push(j)
      if (j > m.jerkMax) m.jerkMax = j
    }
    prevAcc.set(ax, ay, az)
    hasAcc = true
    prevVel.copy(f.vel)
    if (amag > m.accelMax) m.accelMax = amag
    const om = f.omega.length()
    if (om > m.maxOmega) m.maxOmega = om
    const tilt = Math.acos(clamp(1 - 2 * (q.x * q.x + q.z * q.z), -1, 1)) * DEG
    if (tilt > m.maxTiltDeg) m.maxTiltDeg = tilt
    if (opts.recordAltFrom !== undefined)
      m.maxAltDev = Math.max(m.maxAltDev, Math.abs(f.pos.y - opts.recordAltFrom))
    void y0
  }
  jerks.sort((a, b) => a - b)
  if (jerks.length) m.jerkP95 = jerks[Math.floor(jerks.length * 0.95)]
  m.crash = f.crash
  return m
}

function place(f: SuitFlight, x: number, y: number, z: number, yaw = 0) {
  f.reset('free')
  f.pos.set(x, y, z)
  f.vel.set(0, 0, 0)
  f.yaw = yaw
  f.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -yaw)
  f.anchor()
  f.sync()
}

function distTo(f: SuitFlight, g: Goal) {
  return Math.hypot(wrap(g.x - f.pos.x), g.y - f.pos.y, wrap(g.z - f.pos.z))
}

// --- Missions ---------------------------------------------------------------

function mHover(): Metrics {
  const f = new SuitFlight(world)
  place(f, 0, 800, 4000)
  const pilot = new Pilot()
  pilot.goal = { x: 0, y: 800, z: 4000, cruise: 30 }
  pilot.finalHover = true
  let maxDrift = 0
  for (let t = 0; t < 20 && !f.crash; t += DT) {
    f.step(pilot.compute(f))
    maxDrift = Math.max(maxDrift, Math.hypot(wrap(f.pos.x), wrap(f.pos.z - 4000) + (f.pos.y - 800) * 0))
    maxDrift = Math.max(maxDrift, Math.abs(f.pos.y - 800))
  }
  return {
    name: 'hover',
    duration: 20,
    maxOmega: f.omega.length(),
    maxTiltDeg: 0,
    jerkP95: 0,
    jerkMax: 0,
    accelMax: 0,
    finalDist: distTo(f, pilot.goal),
    settleTime: -1,
    maxAltDev: maxDrift,
    crash: f.crash,
    extra: { maxDrift },
  }
}

function mCircuit(): Metrics {
  const f = new SuitFlight(world)
  place(f, 0, 900, 3000)
  const pilot = new Pilot()
  const square: Goal[] = [
    { x: 700, y: 900, z: 3000, cruise: 95 },
    { x: 700, y: 900, z: 3700, cruise: 95 },
    { x: 0, y: 900, z: 3700, cruise: 95 },
    { x: 0, y: 900, z: 3000, cruise: 60, stop: true },
  ]
  let m = fly(f, pilot, 0.1) // warm metrics reset below
  let jerkPeak = 0,
    omegaPeak = 0,
    tiltPeak = 0,
    altDev = 0
  let lagPeak = 0
  const jerkSamples: number[] = []
  const t0 = performance.now()
  for (const g of square) {
    pilot.goal = g
    pilot.finalHover = !!g.stop
    const seg = fly(f, pilot, 40, { recordAltFrom: 900 })
    // fly() runs full duration; instead we need arrival break — handled by
    // re-running legs below via arrival loop.
    void seg
    break
  }
  // Arrival-based legs (fly() above only warmed up 0.1 s).
  for (const g of square) {
    pilot.goal = g
    pilot.finalHover = !!g.stop
    let t = 0
    const prevVel = new Vector3().copy(f.vel)
    const prevAcc = new Vector3()
    let hasAcc = false
    while (t < 45 && !f.crash) {
      f.step(pilot.compute(f))
      t += DT
      const ax = (f.vel.x - prevVel.x) / DT,
        ay = (f.vel.y - prevVel.y) / DT,
        az = (f.vel.z - prevVel.z) / DT
      if (hasAcc) {
        const j = Math.hypot(ax - prevAcc.x, ay - prevAcc.y, az - prevAcc.z) / DT
        if (j > jerkPeak) jerkPeak = j
        if (t > 2) jerkSamples.push(j)
      }
      prevAcc.set(ax, ay, az)
      hasAcc = true
      prevVel.copy(f.vel)
      omegaPeak = Math.max(omegaPeak, f.omega.length())
      const q = f.orientation
      tiltPeak = Math.max(tiltPeak, Math.acos(clamp(1 - 2 * (q.x * q.x + q.z * q.z), -1, 1)) * DEG)
      altDev = Math.max(altDev, Math.abs(f.pos.y - 900))
      const desYaw = Math.atan2(wrap(g.x - f.pos.x), -wrap(g.z - f.pos.z))
      if (distTo(f, g) > 150 && t > 3 && t < 12)
        lagPeak = Math.max(lagPeak, Math.abs(wrapAngle(desYaw - f.yaw)) * DEG)
      if (distTo(f, g) < (g.stop ? 4 : 25) && f.speed < (g.stop ? 1.2 : 55)) break
      if (g.stop && distTo(f, g) < 3 && f.speed < 0.6) break
    }
    if (f.crash) break
  }
  // Settle at final.
  let settle = -1
  for (let t = 0; t < 10 && !f.crash; t += DT) {
    f.step(pilot.compute(f))
    if (settle < 0 && distTo(f, square[3]) < 1.5 && f.speed < 0.5) settle = t
  }
  m.name = 'circuit'
  m.duration = (performance.now() - t0) / 1000
  m.maxOmega = omegaPeak
  m.maxTiltDeg = tiltPeak
  m.jerkMax = jerkPeak
  m.maxAltDev = altDev
  m.finalDist = distTo(f, square[3])
  m.settleTime = settle
  m.crash = f.crash
  jerkSamples.sort((a, b) => a - b)
  m.jerkP95 = jerkSamples.length ? jerkSamples[Math.floor(jerkSamples.length * 0.95)] : 0
  m.extra = { headingLagPeakDeg: lagPeak }
  return m
}

function mSprintStop(): Metrics {
  const f = new SuitFlight(world)
  place(f, 0, 900, 3000)
  const pilot = new Pilot()
  // Sprint 1400 m ahead, then stop on the point.
  pilot.goal = { x: 0, y: 900, z: 1600, cruise: 150 }
  let topSpeed = 0
  for (let t = 0; t < 30 && !f.crash; t += DT) {
    f.step(pilot.compute(f))
    topSpeed = Math.max(topSpeed, f.speed)
    if (distTo(f, pilot.goal) < 780) break
  }
  // Now final stop hard on the point (brake assist will engage).
  const goal: Goal = { x: 0, y: 900, z: 1600, cruise: 40, stop: true }
  pilot.goal = goal
  pilot.finalHover = true
  let overshoot = 0
  let settle = -1
  let jerkPeak = 0
  const prevVel = new Vector3().copy(f.vel)
  const prevAcc = new Vector3()
  let hasAcc = false
  for (let t = 0; t < 20 && !f.crash; t += DT) {
    f.step(pilot.compute(f))
    const ax = (f.vel.x - prevVel.x) / DT,
      ay = (f.vel.y - prevVel.y) / DT,
      az = (f.vel.z - prevVel.z) / DT
    if (hasAcc) jerkPeak = Math.max(jerkPeak, Math.hypot(ax - prevAcc.x, ay - prevAcc.y, az - prevAcc.z) / DT)
    prevAcc.set(ax, ay, az)
    hasAcc = true
    prevVel.copy(f.vel)
    // overshoot: metres past the goal after first crossing (approach is -Z)
    const along = wrap(f.pos.z - 1600)
    if (along < 0) overshoot = Math.max(overshoot, -along)
    if (settle < 0 && distTo(f, goal) < 1.5 && f.speed < 0.5) settle = t
  }
  return {
    name: 'sprintStop',
    duration: 0,
    maxOmega: 0,
    maxTiltDeg: 0,
    jerkP95: 0,
    jerkMax: jerkPeak,
    accelMax: 0,
    finalDist: distTo(f, goal),
    settleTime: settle,
    maxAltDev: 0,
    crash: f.crash,
    extra: { topSpeed, overshootPastGoal: overshoot },
  }
}

function mGlide(): Metrics {
  const f = new SuitFlight(world)
  place(f, 0, 3000, 3000)
  f.vel.set(0, 0, -55)
  f.sync()
  const cmd0 = { ...neutral(), lift: -1, pitch: 0.7 }
  const skip = Math.round(6 / DT)
  let samples = 0,
    hspSum = 0,
    vySum = 0
  let wing = 0
  for (let i = 0; i < Math.round(22 / DT) && !f.crash; i++) {
    f.step(cmd0)
    if (i > skip && i % 12 === 0) {
      samples++
      hspSum += Math.hypot(f.vel.x, f.vel.z)
      vySum += f.vel.y
    }
    wing = f.suit.gliding ? 1 : wing
  }
  const vy = samples ? vySum / samples : 0
  const hsp = samples ? hspSum / samples : 0
  return {
    name: 'glide',
    duration: 22,
    maxOmega: 0,
    maxTiltDeg: 0,
    jerkP95: 0,
    jerkMax: 0,
    accelMax: 0,
    finalDist: 0,
    settleTime: -1,
    maxAltDev: 0,
    crash: f.crash,
    extra: { ld: hsp / Math.max(0.001, -vy), meanVy: vy, meanHsp: hsp, gliding: wing },
  }
}

function mBrake(): Metrics {
  const f = new SuitFlight(world)
  place(f, 0, 1200, 3000)
  const pilot = new Pilot()
  pilot.goal = { x: 0, y: 1200, z: 1000, cruise: 150 }
  for (let t = 0; t < 30 && !f.crash && f.speed < 145; t += DT) f.step(pilot.compute(f))
  const v0 = f.speed
  const y0 = f.pos.y
  pilot.brakeHard = true
  let jerkPeak = 0
  const prevVel = new Vector3().copy(f.vel)
  const prevAcc = new Vector3()
  let hasAcc = false
  let decelMin = 1e9,
    decelMax = 0
  let blockStart = f.speed,
    blockT = 0,
    settled = false
  let tStop = -1
  for (let t = 0; t < 16 && !f.crash; t += DT) {
    f.step(pilot.compute(f))
    const ax = (f.vel.x - prevVel.x) / DT,
      ay = (f.vel.y - prevVel.y) / DT,
      az = (f.vel.z - prevVel.z) / DT
    if (hasAcc) jerkPeak = Math.max(jerkPeak, Math.hypot(ax - prevAcc.x, ay - prevAcc.y, az - prevAcc.z) / DT)
    prevAcc.set(ax, ay, az)
    hasAcc = true
    prevVel.copy(f.vel)
    blockT += DT
    if (blockT >= 0.1 - 1e-9) {
      const d = (blockStart - f.speed) / blockT
      blockStart = f.speed
      blockT = 0
      if (!settled && d >= 15) settled = true
      else if (settled && f.speed > 10) {
        decelMin = Math.min(decelMin, d)
        decelMax = Math.max(decelMax, d)
      }
    }
    if (f.speed < 1) {
      tStop = t
      break
    }
  }
  return {
    name: 'brake',
    duration: 0,
    maxOmega: 0,
    maxTiltDeg: 0,
    jerkP95: 0,
    jerkMax: jerkPeak,
    accelMax: 0,
    finalDist: 0,
    settleTime: tStop,
    maxAltDev: Math.abs(f.pos.y - y0),
    crash: f.crash,
    extra: { v0, decelMin: decelMin === 1e9 ? 0 : decelMin, decelMax },
  }
}

function mLand(): Metrics {
  const f = new SuitFlight(world)
  const s0 = strips[0]
  const groundY = s0.alt
  place(f, s0.x + 250, groundY + 150, s0.z + 200)
  const pilot = new Pilot()
  pilot.goal = { x: s0.x, y: groundY + 18, z: s0.z, cruise: 60 }
  for (let t = 0; t < 20 && !f.crash && f.pos.y > groundY + 25; t += DT) f.step(pilot.compute(f))
  // Descend onto the spot: aim slightly below the surface so the assist
  // keeps sinking gently until contact stands the suit down.
  const goal: Goal = { x: s0.x, y: groundY - 1.0, z: s0.z, cruise: 18, stop: true }
  pilot.goal = goal
  pilot.finalHover = false
  let maxSink = 0
  let settle = -1
  for (let t = 0; t < 90 && !f.crash; t += DT) {
    f.step(pilot.compute(f))
    maxSink = Math.max(maxSink, -f.vel.y)
    if (settle < 0 && f.ground) settle = t
    if (f.ground && f.landed) break
  }
  return {
    name: 'land',
    duration: 0,
    maxOmega: 0,
    maxTiltDeg: 0,
    jerkP95: 0,
    jerkMax: 0,
    accelMax: 0,
    finalDist: Math.hypot(wrap(f.pos.x - s0.x), wrap(f.pos.z - s0.z)),
    settleTime: settle,
    maxAltDev: 0,
    crash: f.crash,
    extra: { grounded: f.ground ? 1 : 0, landed: f.landed ? 1 : 0, maxSink },
  }
}

const missions: Record<string, () => Metrics> = {
  hover: mHover,
  circuit: mCircuit,
  sprintStop: mSprintStop,
  glide: mGlide,
  brake: mBrake,
  land: mLand,
}

CASUAL = process.argv.includes('--casual')
const want = process.argv.slice(2).filter((a) => missions[a])
if (CASUAL) console.log('(casual keyboard-quantized inputs)')
const names = want.length ? want : Object.keys(missions)
const results: Metrics[] = []
for (const n of names) {
  const m = missions[n]()
  results.push(m)
  const fmt = (v: number, d = 2) => v.toFixed(d)
  console.log(
    `${m.name.padEnd(11)} crash=${m.crash || '-'} finalDist=${fmt(m.finalDist, 1)}m settle=${m.settleTime >= 0 ? fmt(m.settleTime, 1) + 's' : '-'} ` +
      `jerkMax=${fmt(m.jerkMax, 0)} maxOmega=${fmt(m.maxOmega)} maxTilt=${fmt(m.maxTiltDeg, 0)}° altDev=${fmt(m.maxAltDev, 1)}` +
      (m.extra ? ` extra=${JSON.stringify(m.extra)}` : ''),
  )
}
writeFileSync('verification/ai-pilot.json', JSON.stringify(results, null, 2))
console.log('wrote verification/ai-pilot.json')
