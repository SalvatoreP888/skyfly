import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { Quaternion, Vector3 } from 'three'
import {
  SuitFlight,
  SUIT_THRUSTERS,
  allocate,
  speedOfSound,
  advanceOmega,
  SUIT_CONSTANTS,
} from '../src/simulation/suit'
import { DT, FixedClock, neutral, type Command } from '../src/simulation/flight'
import { GATES, Course } from '../src/simulation/course'
import { strips, bridge, HALF, wrap } from '../src/simulation/world'
import { DEG, rng, clamp } from '../src/simulation/math'
import { loadWorld } from './world'

const world = loadWorld()
const f = new SuitFlight(world)
const report: Record<string, unknown> = {}
let steps = 0
const near = (a: number, b: number, tol: number, msg = '') =>
  assert.ok(Math.abs(a - b) <= tol, `${msg} expected ${b} ± ${tol}, got ${a}`)

function integrate(cmd: Command) {
  f.step(cmd)
  steps++
  const q = f.orientation
  assert.ok(
    Number.isFinite(f.pos.x + f.pos.y + f.pos.z + f.speed + f.vel.x + f.vel.y + f.vel.z),
    'state finite',
  )
  assert.ok(Number.isFinite(f.omega.x + f.omega.y + f.omega.z), 'omega finite')
  assert.ok(Math.abs(q.length() - 1) < 1e-9, `quat norm ${q.length()}`)
  assert.ok(f.omega.length() <= 6.0001, 'omega bounded')
  for (const v of f.suit.thruster) assert.ok(Number.isFinite(v) && v >= 0 && v <= 1.0001)
  assert.ok(Number.isFinite(f.suit.thrust + f.suit.charge + f.suit.gLoad + f.suit.saturation))
}
function run(seconds: number, part: Partial<Command> = {}) {
  const cmd = { ...neutral(), ...part }
  for (let i = 0; i < Math.round(seconds / DT) && !f.crash; i++) integrate(cmd)
}
const tiltOf = (fl: SuitFlight) => {
  const q = fl.orientation
  return Math.acos(clamp(1 - 2 * (q.x * q.x + q.z * q.z), -1, 1))
}
const tilt = () => tiltOf(f)
function place(x: number, y: number, z: number, yaw = 0) {
  f.reset('free')
  f.pos.set(x, y, z)
  f.vel.set(0, 0, 0)
  f.yaw = yaw
  f.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -yaw)
  f.anchor()
  f.sync()
}

// ---- allocator -------------------------------------------------------------
{
  const caps = new Float64Array(SUIT_THRUSTERS.map((t) => t.max))
  const out = new Float64Array(SUIT_THRUSTERS.length)
  const B = SUIT_CONSTANTS.B
  // Mirrors W_FORCE in suit.ts (force rows Fx, Fy, Fz; torque rows τx/L, τy/L, τz/L).
  const W = [0.9, 1.35, 0.6, 8.0, 8.0, 1.5]
  const LAM = 1e-4
  const rnd = rng(9152)
  // Bounded weighted least squares must satisfy the KKT conditions of the box
  // problem: zero gradient on free thrusters, inward gradient on clamped ones.
  const kkt = (w: ArrayLike<number>, u: Float64Array, cps: ArrayLike<number>, Wf: number[]) => {
    let worst = 0
    for (let i = 0; i < SUIT_THRUSTERS.length; i++) {
      let g = LAM * u[i]
      for (let k = 0; k < 6; k++) {
        let bu = 0
        for (let j = 0; j < SUIT_THRUSTERS.length; j++) bu += B[k][j] * u[j]
        g += B[k][i] * Wf[k] * Wf[k] * (bu - w[k])
      }
      const lo = u[i] <= 1e-6 * (1 + cps[i])
      const hi = u[i] >= cps[i] * (1 - 1e-6)
      const v = lo && !hi ? Math.max(0, -g) : hi && !lo ? Math.max(0, g) : Math.abs(g)
      worst = Math.max(worst, v)
    }
    return worst
  }
  const W_TORQUE = [0.9 * 0.12, 1.35 * 0.12, 0.6 * 0.12, 8.0, 8.0, 1.5]
  let worstRes = 0
  let worstKkt = 0
  for (let t = 0; t < 2500; t++) {
    const w = new Array<number>(6).fill(0)
    const scale = t % 5 === 0 ? 10 : t % 5 === 1 ? 0.37 : 1
    if (t % 2 === 0) {
      // Realisable demand: a wrench produced by random throttle settings.
      for (let j = 0; j < SUIT_THRUSTERS.length; j++) {
        const u = rnd() * SUIT_THRUSTERS[j].max * scale * (t % 4 === 0 ? 1 : 0.9)
        for (let k = 0; k < 6; k++) w[k] += B[k][j] * u
      }
    } else {
      w[0] = (rnd() - 0.5) * 6000 * scale
      w[1] = rnd() * 15000 * scale
      w[2] = (rnd() - 0.5) * 6000 * scale
      w[3] = (rnd() - 0.5) * 800
      w[4] = (rnd() - 0.5) * 400
      w[5] = (rnd() - 0.5) * 800
    }
    const cps = caps.map((c) => c * scale)
    const torque = t % 3 === 0
    const res = allocate(w, cps, out, torque ? SUIT_CONSTANTS.P_TORQUE : SUIT_CONSTANTS.P)
    for (let j = 0; j < SUIT_THRUSTERS.length; j++) {
      assert.ok(out[j] >= -1e-9 && out[j] <= cps[j] + 1e-9, 'allocator bounds')
    }
    const k = kkt(w, out, cps, torque ? W_TORQUE : W)
    worstKkt = Math.max(worstKkt, k / Math.max(1, ...w.map(Math.abs)))
    if (t % 2 === 0) {
      // Reisable demands must be met almost exactly (tiny regularisation only).
      worstRes = Math.max(worstRes, res)
      assert.ok(res < 0.02, `allocator residual ${res} at ${t}`)
    }
    // Determinism: same demand, same answer.
    const again = new Float64Array(SUIT_THRUSTERS.length)
    allocate(w, cps, again, torque ? SUIT_CONSTANTS.P_TORQUE : SUIT_CONSTANTS.P)
    for (let j = 0; j < SUIT_THRUSTERS.length; j++) near(again[j], out[j], 1e-9, 'allocator deterministic')
  }
  assert.ok(worstKkt < 1e-4, `allocator KKT ${worstKkt}`)
  // A torque demand under heavy thrust is met instead of being sacrificed to a
  // small axial force residual (pitch authority during cruise/boost).
  const caps10 = caps.map((c) => c * 10)
  const resT = allocate([0, 8729, -2383, -74 / SUIT_CONSTANTS.L, 0, 0], caps10, out)
  assert.ok(resT < 0.01, `boost wrench residual ${resT}`)
  near(
    out.reduce((s, u, i) => s + B[3][i] * u * SUIT_CONSTANTS.L, 0),
    -74,
    3,
    'boost pitch torque',
  )
  // An impossible demand (pure downward force) cannot be satisfied and returns
  // no thrust rather than a bogus solution.
  const resDown = allocate([0, -9000, 0, 0, 0, 0], caps, out)
  assert.ok(resDown > 0.2, `unreachable residual ${resDown}`)
  assert.ok(
    out.every((u) => u < 0.01),
    'unreachable returns (effectively) zero thrust',
  )
  report.allocator = { worstResidual: worstRes, worstKkt, unreachableResidual: resDown }
}

// ---- hover hold --------------------------------------------------------------
f.reset('free')
{
  const y0 = f.pos.y,
    x0 = f.pos.x,
    z0 = f.pos.z
  let maxDrift = 0,
    maxDy = 0,
    maxTilt = 0
  for (let i = 0; i < 30 / DT && !f.crash; i++) {
    integrate(neutral())
    maxDrift = Math.max(maxDrift, Math.hypot(f.pos.x - x0, f.pos.z - z0))
    maxDy = Math.max(maxDy, Math.abs(f.pos.y - y0))
    maxTilt = Math.max(maxTilt, tilt())
  }
  assert.equal(f.crash, '')
  assert.ok(maxDrift <= 0.5, `hover drift ${maxDrift}`)
  assert.ok(maxDy <= 0.5, `hover dy ${maxDy}`)
  assert.ok(maxTilt < 2 * DEG, `hover tilt ${maxTilt / DEG}`)
  assert.ok(Math.abs(f.vel.y) < 0.05, `hover vy ${f.vel.y}`)
  assert.equal(f.suit.idle, false)
  near(f.suit.gLoad, 1, 0.02, 'hover load factor')
  report.hover = { drift: maxDrift, dy: maxDy, tiltDeg: maxTilt / DEG, gLoad: f.suit.gLoad }
}
// Long hover hold (120 s) and high-altitude hover.
{
  place(0, 2000, 3000)
  let maxHor = 0,
    maxDy = 0,
    maxTilt = 0,
    maxW = 0
  for (let i = 0; i < 120 / DT && !f.crash; i++) {
    integrate(neutral())
    maxHor = Math.max(maxHor, Math.hypot(f.pos.x, f.pos.z - 3000))
    maxDy = Math.max(maxDy, Math.abs(f.pos.y - 2000))
    maxTilt = Math.max(maxTilt, tilt())
    maxW = Math.max(maxW, f.omega.length())
  }
  assert.equal(f.crash, '')
  assert.ok(maxHor < 0.5, `high hover drift ${maxHor}`)
  assert.ok(maxDy < 0.5, `high hover dy ${maxDy}`)
  assert.ok(maxTilt < 2 * DEG, `high hover tilt ${maxTilt / DEG}`)
  assert.ok(maxW < 0.05, `high hover omega ${maxW}`)
  report.hover120 = { maxHor, maxDy, maxTiltDeg: maxTilt / DEG, maxW }
}
// Hover at 150 m (spec-check altitude).
place(0, 150, 3000)
{
  run(20)
  assert.equal(f.crash, '')
  near(f.pos.y, 150, 0.5, '150 m hover')
  assert.ok(Math.hypot(f.pos.x, f.pos.z - 3000) <= 0.5, '150 m hover drift')
}

// ---- symmetry ---------------------------------------------------------------
{
  const strafePeak = (dir: number) => {
    f.reset('free')
    const x0 = f.pos.x
    let peak = 0
    const cmd = { ...neutral(), strafe: dir * 0.6 }
    for (let i = 0; i < Math.round(2 / DT) && !f.crash; i++) {
      integrate(cmd)
      if (dir > 0) peak = Math.max(peak, f.bank)
      else peak = Math.min(peak, f.bank)
    }
    assert.equal(f.crash, '')
    return { peak, dx: f.pos.x - x0 }
  }
  const r1 = strafePeak(1),
    r2 = strafePeak(-1)
  near(r1.peak, -r2.peak, 0.06, 'bank mirror')
  near(r1.dx, -r2.dx, 0.8, 'strafe mirror')
  assert.ok(r1.peak > 0.25 && r2.peak < -0.25, `bank peaks ${r1.peak} ${r2.peak}`)
  // Pure vertical climb: no lateral drift, bounded rates.
  f.reset('free')
  const sx = f.pos.x,
    sz = f.pos.z
  let maxW = 0
  const climb = { ...neutral(), lift: 1 }
  for (let i = 0; i < Math.round(1.5 / DT) && !f.crash; i++) {
    integrate(climb)
    maxW = Math.max(maxW, f.omega.length())
  }
  assert.equal(f.crash, '')
  assert.ok(f.pos.y > 12 && f.vel.y > 2, 'climbs')
  assert.ok(Math.hypot(f.pos.x - sx, f.pos.z - sz) < 0.3, 'vertical symmetry drift')
  assert.ok(maxW < 0.25, `vertical symmetry omega ${maxW}`)
  // Climb release: the altitude hold catches the climb with a small overshoot.
  const yRel = f.pos.y
  let overshoot = 0
  const neutralCmd = neutral()
  for (let i = 0; i < Math.round(6 / DT); i++) {
    integrate(neutralCmd)
    overshoot = Math.max(overshoot, f.pos.y - yRel)
  }
  assert.equal(f.crash, '')
  // A full-rate climb carries real momentum: it coasts to its apex (no sudden
  // stop), holds the higher altitude rather than sinking back, and never balloons.
  assert.ok(overshoot > 10 && overshoot < 42, `climb overshoot ${overshoot}`)
  assert.ok(f.pos.y > yRel + 10, `climb holds apex ${f.pos.y - yRel}`)
  assert.ok(Math.abs(f.vel.y) < 0.6, `climb settles vy ${f.vel.y}`)
  report.climb = { overshoot, vy: f.vel.y }
}

// ---- forward flight, stability, release ---------------------------------------
place(0, 3000, 6000)
{
  // Sustained full forward cruise: 40 s, measured over the final 10 s.
  const go = { ...neutral(), pitch: 1 }
  for (let i = 0; i < Math.round(30 / DT) && !f.crash; i++) integrate(go)
  let vMin = 1e9,
    vMax = -1e9,
    yMin = 1e9,
    yMax = -1e9,
    pMin = 1e9,
    pMax = -1e9,
    wMax = 0,
    satMax = 0
  for (let i = 0; i < Math.round(10 / DT) && !f.crash; i++) {
    integrate(go)
    vMin = Math.min(vMin, f.speed)
    vMax = Math.max(vMax, f.speed)
    yMin = Math.min(yMin, f.pos.y)
    yMax = Math.max(yMax, f.pos.y)
    pMin = Math.min(pMin, f.pitch)
    pMax = Math.max(pMax, f.pitch)
    wMax = Math.max(wMax, f.omega.length())
    satMax = Math.max(satMax, f.suit.saturation)
  }
  assert.equal(f.crash, '')
  assert.ok(f.speed > 145 && f.speed < 152, `cruise speed ${f.speed}`)
  assert.ok(vMax - vMin < 0.5, `cruise speed ripple ${vMax - vMin}`)
  assert.ok(yMax - yMin < 1.5, `cruise altitude ripple ${yMax - yMin}`)
  assert.ok((pMax - pMin) / DEG < 1, `cruise pitch ripple ${(pMax - pMin) / DEG}`)
  assert.ok(wMax < 0.02, `cruise omega ${wMax}`)
  assert.ok(satMax < 0.1, `cruise saturation ${satMax}`)
  assert.ok(f.pitch < -45 * DEG, `lean into flight pitch ${f.pitch / DEG}`)
  assert.ok(f.suit.mach < 0.5, `dry cruise mach ${f.suit.mach}`)
  // Angular impulses in pitch, yaw and roll decay at high speed.
  const decay = (axis: 'x' | 'y' | 'z') => {
    f.omega[axis] += 0.05
    let peakAfter = 0
    for (let i = 0; i < Math.round(4 / DT) && !f.crash; i++) {
      integrate(go)
      if (i > Math.round(3 / DT)) peakAfter = Math.max(peakAfter, Math.abs(f.omega[axis]))
    }
    return peakAfter
  }
  const dx = decay('x'),
    dy = decay('y'),
    dz = decay('z')
  assert.equal(f.crash, '')
  assert.ok(dx < 0.01, `cruise pitch impulse ${dx}`)
  assert.ok(dy < 0.01, `cruise yaw impulse ${dy}`)
  assert.ok(dz < 0.01, `cruise roll impulse ${dz}`)
  report.cruise = { speed: f.speed, vRipple: vMax - vMin, altRipple: yMax - yMin, pitchDeg: f.pitch / DEG }
}
// Forward pulse then release: settles back to a hover without a residual tilt.
place(0, 800, 4000)
{
  run(2, { pitch: 1 })
  const vPeak = f.speed
  run(10)
  assert.equal(f.crash, '')
  assert.ok(f.speed < 0.6, `forward release speed ${f.speed}`)
  assert.ok(tilt() < 2 * DEG, `forward release tilt ${tilt() / DEG}`)
  assert.ok(Math.abs(f.pos.y - 800) < 3, `forward release altitude ${f.pos.y}`)
  report.forwardRelease = { vPeak, speed: f.speed, tiltDeg: tilt() / DEG }
}
// Strafe pulse then release: stops, levels and settles.
place(0, 800, 4000)
{
  run(1.5, { strafe: 1 })
  let maxBank = 0
  for (let i = 0; i < Math.round(8 / DT) && !f.crash; i++) {
    integrate(neutral())
    maxBank = Math.max(maxBank, Math.abs(f.bank))
  }
  assert.equal(f.crash, '')
  assert.ok(f.speed < 0.4, `strafe release speed ${f.speed}`)
  assert.ok(Math.abs(f.bank) < 2 * DEG, `strafe residual bank ${f.bank / DEG}`)
  assert.ok(maxBank < 75 * DEG, `strafe bank overshoot ${maxBank / DEG}`)
  report.strafeRelease = { speed: f.speed, residualBankDeg: f.bank / DEG, maxBankDeg: maxBank / DEG }
}
// Yaw pulse: turns at the commanded rate, residual drift is only the input
// smoothing tail and rates die out.
place(0, 800, 4000)
{
  run(1, { yaw: 1 })
  const yawAfter = f.yaw
  run(5)
  assert.equal(f.crash, '')
  assert.ok(yawAfter > 70 * DEG && yawAfter < 100 * DEG, `yaw pulse ${yawAfter / DEG}`)
  assert.ok(Math.abs(f.yaw - yawAfter) < 12 * DEG, `yaw drift ${(f.yaw - yawAfter) / DEG}`)
  assert.ok(f.omega.length() < 0.02, `yaw omega ${f.omega.length()}`)
  report.yawRelease = { yawAfterDeg: yawAfter / DEG, driftDeg: (f.yaw - yawAfter) / DEG }
}

// ---- vertical commands: climb, powered sink, controlled landings -------------
place(0, 800, 4000)
{
  run(2, { lift: 1 })
  const gain = f.pos.y - 800
  assert.ok(gain > 28 && gain < 46, `climb gain ${gain}`)
  assert.ok(f.vel.y > 18, `climb rate ${f.vel.y}`)
  // Powered sink is a capped rate, not an open-ended acceleration.
  let maxSink = 0
  const sink = { ...neutral(), lift: -0.6 }
  for (let i = 0; i < Math.round(8 / DT) && !f.crash; i++) {
    integrate(sink)
    maxSink = Math.max(maxSink, -f.vel.y)
  }
  assert.equal(f.suit.idle, false, 'partial sink is powered')
  assert.ok(maxSink > 1.5 && maxSink < 4.2, `powered sink rate ${maxSink}`)
  report.sink = { maxSink }
}
// Iron Man climb: repulsor punch off the hover, fast altitude gain, and a clean
// coast to the apex when climb is released.
place(0, 800, 4000)
{
  const y0 = f.pos.y
  let vy05 = 0,
    y10 = 0,
    vy10 = 0,
    gMax = 0,
    t100 = -1
  for (let i = 0; i < Math.round(8 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), lift: 1 })
    const t = (i + 1) * DT
    gMax = Math.max(gMax, f.suit.gLoad)
    if (Math.abs(t - 0.5) < DT / 2) vy05 = f.vel.y
    if (Math.abs(t - 1) < DT / 2) {
      y10 = f.pos.y - y0
      vy10 = f.vel.y
    }
    if (t100 < 0 && f.pos.y - y0 >= 100) t100 = t
  }
  assert.equal(f.crash, '')
  assert.ok(vy05 > 9, `climb punch at 0.5 s ${vy05}`)
  assert.ok(y10 > 9 && vy10 > 18, `climb 1 s y=${y10} vy=${vy10}`)
  assert.ok(gMax > 2.5, `climb g-load ${gMax}`)
  assert.ok(t100 > 0 && t100 < 6, `time to 100 m ${t100}`)
  const yRel = f.pos.y
  for (let i = 0; i < Math.round(6 / DT) && !f.crash; i++) integrate(neutral())
  assert.equal(f.crash, '')
  assert.ok(Math.abs(f.vel.y) < 0.5, `climb release settles vy ${f.vel.y}`)
  assert.ok(f.pos.y > yRel + 15, `climb release keeps apex ${f.pos.y - yRel}`)
  report.climbPunch = {
    vy05,
    y10,
    vy10,
    gMax,
    t100,
    releaseGain: f.pos.y - yRel,
    settleVy: f.vel.y,
  }
}
// Holding full sink (S / −0.6) from altitude must still land softly.
for (const agl0 of [100, 200]) {
  const s = strips[0]
  f.reset('free')
  f.pos.set(s.x, s.alt + f.plane.gear + agl0, s.z)
  f.vel.set(0, 0, 0)
  f.yaw = s.heading
  f.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -f.yaw)
  f.anchor()
  f.sync()
  let t = 0,
    maxSink = 0
  const sink = { ...neutral(), lift: -0.6 }
  while (t < 130 && !f.crash && !f.ground) {
    integrate(sink)
    t += DT
    maxSink = Math.max(maxSink, -f.vel.y)
  }
  assert.equal(f.crash, '', `sink landing ${agl0} m crash`)
  assert.ok(f.ground && f.landed, `sink landing ${agl0} m landed`)
  assert.ok(f.landingRate > 0.05 && f.landingRate <= 1.5, `sink landing rate ${f.landingRate}`)
  assert.ok(maxSink <= 3.5, `sink descent rate ${maxSink}`)
  report[`sinkLanding${agl0}`] = { t, rate: f.landingRate, maxSink }
}

// ---- brake: regulated deceleration across the speed range ---------------------
// A slow 20 m/s brake only has time to stop before the regulator settles, so it
// is checked for a clean, quick stop; the regulated band is verified from 40 m/s up.
place(0, 1500, 6000)
{
  let guard = 0
  while (f.speed < 20 && guard++ < 30 / DT && !f.crash) f.step({ ...neutral(), pitch: 1 })
  const y0 = f.pos.y
  let t = 0
  const cmd = { ...neutral(), brake: true }
  while (t < 5 && !f.crash && f.speed > 1.5) {
    integrate(cmd)
    t += DT
  }
  assert.equal(f.crash, '')
  assert.ok(f.speed < 1.5 && t < 4, `brake 20 stop ${t}`)
  assert.ok(Math.abs(f.pos.y - y0) < 5, `brake 20 altitude ${f.pos.y - y0}`)
  report.brake20 = { t }
}
for (const target of [40, 75, 110, 150]) {
  place(0, 1500, 6000)
  let guard = 0
  while (f.speed < target && guard++ < 60 / DT && !f.crash) f.step({ ...neutral(), pitch: 1 })
  const v0 = f.speed
  const y0 = f.pos.y
  const cmd = { ...neutral(), brake: true }
  let t = 0,
    blockT = 0,
    blockStart = f.speed,
    settledAt = -1,
    maxBlock = 0,
    minBlock = 1e9,
    maxAltDev = 0,
    maxSat = 0,
    maxTilt = 0
  let stopped = false
  for (let i = 0; i < Math.round(12 / DT) && !f.crash; i++) {
    integrate(cmd)
    t += DT
    maxAltDev = Math.max(maxAltDev, Math.abs(f.pos.y - y0))
    maxSat = Math.max(maxSat, f.suit.saturation)
    maxTilt = Math.max(maxTilt, tilt())
    blockT += DT
    if (blockT >= 0.1 - 1e-9) {
      const d = (blockStart - f.speed) / blockT
      blockStart = f.speed
      blockT = 0
      if (settledAt < 0 && d >= 17) settledAt = t
      // Regulated phase: once the deceleration has built, down to 10 m/s.
      if (settledAt >= 0 && f.speed > 10) {
        maxBlock = Math.max(maxBlock, d)
        minBlock = Math.min(minBlock, d)
      }
    }
    if (f.speed < 1.5) {
      stopped = true
      break
    }
  }
  assert.equal(f.crash, '', `brake ${target} crash`)
  assert.ok(stopped, `brake ${target} stopped`)
  assert.ok(settledAt > 0 && settledAt <= (target <= 40 ? 2.2 : 1.8), `brake ${target} settle ${settledAt}`)
  assert.ok(maxBlock <= 26, `brake ${target} max decel ${maxBlock}`)
  assert.ok(minBlock >= 16, `brake ${target} min decel ${minBlock}`)
  assert.ok(maxAltDev < 6, `brake ${target} alt deviation ${maxAltDev}`)
  assert.ok(maxSat < 0.6, `brake ${target} saturation ${maxSat}`)
  assert.ok(maxTilt < 90 * DEG, `brake ${target} tilt ${maxTilt / DEG}`)
  report[`brake${target}`] = {
    v0,
    t,
    settle: settledAt,
    decel: [minBlock, maxBlock],
    maxAltDev,
    maxTiltDeg: maxTilt / DEG,
  }
}

// ---- dry full forward stays subsonic; boost dash crosses Mach 1 ---------------
place(0, 3200, 3000)
{
  run(25, { pitch: 1 })
  assert.equal(f.crash, '')
  const machDry = f.suit.mach
  assert.ok(f.speed > 145 && f.speed < 153, `dry top ${f.speed}`)
  assert.ok(machDry < 0.5, `dry mach ${machDry}`)
  report.dry = { speed: f.speed, mach: machDry }
}
for (const alt of [2500, 4000]) {
  place(0, alt, 3000)
  run(6, { pitch: 1 }) // cruise entry
  const v0 = f.speed
  let maxMach = 0,
    maxW = 0,
    maxTilt = 0,
    chargMin = 1,
    yMin = 1e9,
    yMax = -1e9
  for (let i = 0; i < Math.round(8 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), pitch: 1, stunt: true })
    maxMach = Math.max(maxMach, f.suit.mach)
    maxW = Math.max(maxW, f.omega.length())
    maxTilt = Math.max(maxTilt, tilt())
    chargMin = Math.min(chargMin, f.suit.charge)
    yMin = Math.min(yMin, f.pos.y)
    yMax = Math.max(yMax, f.pos.y)
  }
  assert.equal(f.crash, '', `boost ${alt} m crash`)
  assert.ok(maxMach >= 1.05 && maxMach <= 1.15, `boost ${alt} m max mach ${maxMach}`)
  assert.ok(chargMin < 0.02, `boost ${alt} m charge drained ${chargMin}`)
  assert.ok(maxW < 1.2, `boost ${alt} m omega ${maxW}`)
  assert.ok(maxTilt < 90 * DEG, `boost ${alt} m tilt ${maxTilt / DEG}`)
  assert.ok(yMax - yMin < 5, `boost ${alt} m altitude band ${yMax - yMin}`)
  // Burn ends: drag slows the suit back to subsonic flight without tumbling.
  let afterW = 0,
    afterTilt = 0
  for (let i = 0; i < Math.round(12 / DT) && !f.crash; i++) {
    integrate(neutral())
    afterW = Math.max(afterW, f.omega.length())
    afterTilt = Math.max(afterTilt, tilt())
  }
  assert.equal(f.crash, '', `post-boost ${alt} m crash`)
  assert.ok(f.suit.mach < 0.55, `post-boost ${alt} m speed mach ${f.suit.mach}`)
  assert.ok(afterW < 2, `post-boost ${alt} m omega ${afterW}`)
  assert.ok(afterTilt < 92 * DEG, `post-boost ${alt} m tilt ${afterTilt / DEG}`)
  assert.ok(Math.abs(f.pos.y - alt) < 60, `post-boost ${alt} m altitude ${f.pos.y}`)
  assert.ok(f.omega.length() < 0.3, `post-boost ${alt} m residual omega ${f.omega.length()}`)
  if (alt === 2500)
    report.boost = {
      v0,
      maxMach,
      maxW,
      afterW,
      afterSpeed: f.speed,
      endAlt: f.pos.y,
    }
}
// Capacitor latch: holding Boost cannot duty-cycle on the recharge; releasing
// and pressing again after a refill burns again; hover Boost does nothing.
place(0, 3200, 3000)
{
  let wasBoosting = false,
    toggles = 0,
    boostingAfterEmpty = 0
  for (let i = 0; i < Math.round(24 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), pitch: 1, stunt: true })
    if (f.suit.boosting !== wasBoosting) {
      toggles++
      wasBoosting = f.suit.boosting
    }
    if (f.time > 8.6 && f.suit.boosting) boostingAfterEmpty++
  }
  assert.equal(f.crash, '')
  assert.equal(toggles, 2, `boost toggles while held ${toggles}`)
  assert.equal(boostingAfterEmpty, 0, 'boost stayed off after depletion')
  near(f.charge, 1, 0.01, 'capacitor recharged while boost held')
  // Release, drain, release, then press again: the second burn engages.
  place(0, 3200, 3000)
  run(6, { pitch: 1 })
  run(8.1, { pitch: 1, stunt: true })
  assert.equal(f.suit.boosting, false)
  assert.ok(f.charge < 0.05, `drained ${f.charge}`)
  run(0.1)
  // Still nearly empty: pressing again must wait for usable charge.
  let engagedEarly = false
  for (let i = 0; i < Math.round(0.5 / DT); i++) {
    integrate({ ...neutral(), pitch: 1, stunt: true })
    if (f.suit.boosting) engagedEarly = true
  }
  assert.ok(f.charge > 0.01)
  assert.ok(!engagedEarly, 'boost re-engaged on a nearly empty capacitor')
  run(12, {}) // release: capacitor refills
  near(f.charge, 1, 0.02, 'capacitor refilled')
  let engaged = false
  for (let i = 0; i < 0.5 / DT; i++) {
    integrate({ ...neutral(), pitch: 1, stunt: true })
    if (f.suit.boosting) engaged = true
  }
  assert.ok(engaged, 'boost re-engages after recharge')
  // No forward demand: holding Boost while hovering does not drain.
  place(0, 2500, 3000)
  run(3, { stunt: true })
  assert.equal(f.suit.boosting, false, 'hover boost does not engage')
  near(f.charge, 1, 0.001, 'hover boost does not drain')
}
// From rest the burn still builds strongly and stays controlled.
place(0, 3200, 3000)
{
  let maxMach = 0,
    maxW = 0
  for (let i = 0; i < Math.round(8 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), pitch: 1, stunt: true })
    maxMach = Math.max(maxMach, f.suit.mach)
    maxW = Math.max(maxW, f.omega.length())
  }
  assert.equal(f.crash, '')
  assert.ok(maxMach > 0.8, `boost from rest mach ${maxMach}`)
  assert.ok(maxW < 2.2, `boost from rest omega ${maxW}`)
  run(6)
  assert.equal(f.crash, '')
  report.boostRest = { maxMach, maxW }
}

// ---- free fall / idle gating / recovery ---------------------------------------
f.reset('free')
{
  // Partial sink is a powered descent, not idle.
  run(1.5, { lift: -0.5 })
  assert.equal(f.suit.idle, false)
  assert.ok(f.suit.thrust > 0.05 && f.vel.y < -0.2)
  // Full-down sink idles the main lifters; quadratic drag approaches terminal
  // velocity over ~25 s (tau = vt / g).
  f.reset('free')
  place(0, 4200, 3000)
  run(0.6, { lift: -1 })
  assert.equal(f.suit.idle, true)
  assert.ok(f.vel.y < -2, 'falling')
  assert.ok(Math.abs(f.suit.gLoad) < 0.25, `free fall g-load ${f.suit.gLoad}`)
  run(24.4, { lift: -1 })
  assert.equal(f.crash, '')
  const a = speedOfSound(f.pos.y)
  const rho = 1.225 * Math.exp(-Math.max(f.pos.y, 0) / 8850)
  const vt = Math.sqrt((2 * SUIT_CONSTANTS.mass * 9.80665) / (rho * 0.18))
  assert.ok(f.vel.y < -60 && Math.abs(-f.vel.y - vt) / vt < 0.12, `fall ${f.vel.y} vs ${vt}`)
  const fallV = f.vel.y
  // Recover by pulling climb.
  let t = 0
  while (t < 20 && f.vel.y < -0.5 && !f.crash) {
    integrate({ ...neutral(), lift: 1 })
    t += DT
  }
  assert.equal(f.crash, '')
  assert.ok(f.vel.y > -0.5 && f.pos.y > 150, `recovered t=${t}`)
  // Let it settle into a hold: no lingering oscillation.
  run(5)
  assert.ok(Math.abs(f.vel.y) < 0.5 && f.omega.length() < 0.2, 'recovery settles')
  // Releasing the sink during a fast fall (no climb pull) still recovers: the
  // neutral hover assist arrests the descent.
  place(0, 600, 3000)
  run(4.5, { lift: -1 })
  const fastFall = f.vel.y
  assert.ok(fastFall < -35, `fast fall ${fastFall}`)
  let tRel = 0
  while (tRel < 15 && !f.crash && f.vel.y < -0.5) {
    integrate(neutral())
    tRel += DT
  }
  assert.equal(f.crash, '')
  assert.ok(tRel < 12 && f.vel.y > -0.5, `release recovery t=${tRel}`)
  // Low-altitude recovery: a full-sink fall that has barely started at ~28 m AGL
  // must still arrest well clear of the ground once climb is pulled.
  place(0, 35, 3000)
  run(1.2, { lift: -1 })
  const lowPull = f.agl
  assert.ok(lowPull < 32 && lowPull > 20 && f.vel.y < -8, `low pull altitude ${lowPull} vy ${f.vel.y}`)
  let tLow = 0,
    minAgl = 1e9
  while (tLow < 12 && !f.crash && f.vel.y < -0.5) {
    integrate({ ...neutral(), lift: 1 })
    tLow += DT
    minAgl = Math.min(minAgl, f.agl)
  }
  assert.equal(f.crash, '', 'low recovery crash')
  assert.ok(f.vel.y > -0.5 && f.agl > 5, `low recovery t=${tLow} agl=${f.agl}`)
  assert.ok(minAgl > 5, `low recovery minimum agl ${minAgl}`)
  report.freefall = {
    fallV,
    vt,
    a,
    recoverTime: t,
    releaseRecover: tRel,
    lowPullAgl: lowPull,
    lowMinAgl: minAgl,
    lowRecover: tLow,
  }
}

// ---- idle free fall with dive + spread lift -----------------------------------
place(0, 3000, 3000)
{
  // A dive/glide starts with forward momentum and idles the lifters.
  f.vel.set(0, 0, -30)
  f.sync()
  for (let t = 0; t < 4 / DT && !f.crash; t++) integrate({ ...neutral(), lift: -1, pitch: 0.5 })
  assert.equal(f.crash, '')
  assert.equal(f.suit.idle, true)
  const dive = { vy: f.vel.y, hsp: Math.hypot(f.vel.x, f.vel.z) }
  assert.ok(dive.hsp > 15, `dive keeps forward speed ${dive.hsp}`)
  assert.ok(dive.vy < -15, `dive accelerates downward ${dive.vy}`)
  assert.ok(f.pos.y - SUIT_CONFIG_GEAR() > 100)
  // Steady spread glide: body lift gives a real glide ratio (L/D > 1.2).
  run(10, { lift: -1, pitch: 1 })
  const glide = { vy: f.vel.y, hsp: Math.hypot(f.vel.x, f.vel.z), ld: 0 }
  glide.ld = glide.hsp / Math.max(1e-6, -glide.vy)
  assert.equal(f.crash, '')
  assert.ok(glide.ld > 1.2, `glide ratio ${glide.ld}`)
  // Re-lighting the lifters fades the spread lift smoothly: the first tick of
  // climb demand produces a bounded acceleration step (no discontinuity).
  const v0 = f.vel.clone()
  f.step({ ...neutral(), lift: 0.3, pitch: 1 })
  const firstAccel = Math.hypot(f.vel.x - v0.x, f.vel.y - v0.y, f.vel.z - v0.z) / DT
  assert.ok(firstAccel < 8, `relight acceleration step ${firstAccel}`)
  report.glide = { ...glide, relightAccel: firstAccel }
}

// ---- Halcyon W1 wing suit: deployable wings, true thrusters-off glide --------
{
  const w = new SuitFlight(world, { wing: true })
  assert.equal(w.wing, true)
  assert.equal(f.wing, false)
  assert.equal(w.plane.name, 'Halcyon W1')
  const stepW = (cmd: Command) => {
    w.step(cmd)
    steps++
    assert.ok(Number.isFinite(w.pos.x + w.pos.y + w.vel.y + w.speed), 'wing state finite')
    assert.ok(w.omega.length() <= 6.0001, 'wing omega bounded')
  }
  const runW = (seconds: number, part: Partial<Command> = {}) => {
    const cmd = { ...neutral(), ...part }
    for (let i = 0; i < Math.round(seconds / DT) && !w.crash; i++) stepW(cmd)
  }
  // Hover sanity first: same servo, wings folded at rest.
  w.reset('free')
  const hx = w.pos.x,
    hz = w.pos.z
  runW(6)
  assert.equal(w.crash, '')
  assert.ok(Math.hypot(w.pos.x - hx, w.pos.z - hz) < 1, 'wing hover drift')
  assert.equal(w.suit.wing, 0, 'wings folded in hover')
  // Thrusters-off glide: full sink idles the lifters, wings carry real lift.
  w.reset('free')
  w.pos.set(0, 3000, 3000)
  w.vel.set(0, 0, -40)
  w.yaw = 0
  w.orientation.identity()
  w.anchor()
  w.sync()
  runW(28, { lift: -1, pitch: 1 })
  assert.equal(w.crash, '')
  assert.equal(w.suit.idle, true, 'wing glide idles lifters')
  assert.ok(w.suit.wing > 0.8, `wings deployed in glide ${w.suit.wing}`)
  assert.ok(w.suit.gliding, 'gliding telemetry set')
  const wGlide = { vy: w.vel.y, hsp: Math.hypot(w.vel.x, w.vel.z), ld: 0 }
  wGlide.ld = wGlide.hsp / Math.max(1e-6, -wGlide.vy)
  assert.ok(wGlide.ld > 2.5, `wing glide ratio ${wGlide.ld}`)
  assert.ok(wGlide.vy < 0 && wGlide.vy > -16, `wing glide sink ${wGlide.vy}`)
  assert.ok(wGlide.hsp > 20, `wing glide keeps speed ${wGlide.hsp}`)
  // Partial sink at speed (glide band): thrusters unload but stay lit enough
  // to hold a shallow descent — clearly shallower than the H1 at same input.
  w.reset('free')
  w.pos.set(0, 3000, 3000)
  w.vel.set(0, 0, -45)
  w.yaw = 0
  w.orientation.identity()
  w.anchor()
  w.sync()
  runW(8, { lift: -0.65, pitch: 1 })
  assert.equal(w.crash, '')
  assert.ok(w.vel.y > -8, `partial-sink glide band sink ${w.vel.y}`)
  report.wingGlide = { ...wGlide }
}

// Partial-thrust glide band also helps the H1: partial sink at speed is a
// shallow ballistic glide, not powered descent.
{
  place(0, 3000, 3000)
  f.vel.set(0, 0, -45)
  f.sync()
  run(8, { lift: -0.75, pitch: 1 })
  assert.equal(f.crash, '')
  assert.equal(f.suit.gliding, true, 'H1 glide band telemetry')
  assert.ok(f.vel.y > -14, `H1 partial-sink glide sink ${f.vel.y}`)
}
function SUIT_CONFIG_GEAR() {
  return f.plane.gear
}

// ---- ground effect -------------------------------------------------------------
{
  const s = strips[0]
  const hoverThrust = (agl0: number) => {
    f.reset('free')
    f.pos.set(s.x, s.alt + f.plane.gear + agl0, s.z)
    f.vel.set(0, 0, 0)
    f.yaw = s.heading
    f.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -f.yaw)
    f.anchor()
    f.sync()
    run(2.5)
    assert.equal(f.crash, '')
    let sum = 0
    for (let i = 0; i < 10; i++) sum += f.thrust[i]
    return sum
  }
  const low = hoverThrust(0.8)
  const mid = hoverThrust(3.6)
  const high = hoverThrust(50)
  assert.ok(low < high * 0.95, `ground effect low ${low} vs high ${high}`)
  assert.ok(low > high * 0.86, `ground effect bounded ${low} vs high ${high}`)
  near(mid, high, high * 0.01, 'ground effect faded by 3.6 m')
  report.groundEffect = { low, mid, high, ratio: low / high }
}

// ---- landing envelope, bounce, crash labels -----------------------------------
{
  const s = strips[0]
  const atRunway = (y: number, vel: Vector3, eulerX = 0) => {
    f.reset('free')
    f.pos.set(s.x, s.alt + f.plane.gear + y, s.z)
    f.vel.copy(vel)
    f.yaw = s.heading
    f.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -f.yaw)
    if (eulerX) f.orientation.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), eulerX))
    f.anchor()
    f.sync()
  }
  // Powered sink lands softly on the runway.
  atRunway(1.2, new Vector3(0, 0, 0))
  run(4, { lift: -0.5 })
  assert.equal(f.crash, '')
  assert.ok(f.ground && f.landed, 'soft landing')
  assert.ok(f.landingRate <= 4 && f.landingRate > 0.05)
  // Grounded: neutral stays; climb relaunches.
  run(1)
  assert.ok(f.ground && Math.abs(f.vel.y) < 0.01)
  assert.equal(f.landing, 'locked')
  run(2, { lift: 1 })
  assert.equal(f.crash, '')
  assert.ok(!f.ground && f.agl > 0.3, 'relaunch')
  report.landing = { rate: f.landingRate, relaunched: f.agl }
  // Edge, just inside each limit: sink 3.9, gs 6.8, tilt 17° -> lands.
  atRunway(0.03, new Vector3(0, -3.9, 0))
  f.step(neutral())
  assert.equal(f.crash, '')
  assert.ok(f.ground && f.landed && Math.abs(f.landingRate - 3.9) < 0.05, 'sink edge inside')
  atRunway(0.03, new Vector3(0, -1, 6.8))
  for (let i = 0; i < 12 && !f.crash && !f.ground; i++) integrate(neutral())
  assert.equal(f.crash, '')
  assert.ok(f.ground && f.landed, 'ground speed edge inside')
  atRunway(0.03, new Vector3(0, -1, 0), 17 * DEG)
  for (let i = 0; i < 12 && !f.crash && !f.ground; i++) integrate(neutral())
  assert.equal(f.crash, '')
  assert.ok(f.ground && f.landed, 'tilt edge inside')
  // Soft-fail band -> one bounce, then a second contact crashes.
  atRunway(0.03, new Vector3(0, -4.5, 0))
  f.step({ ...neutral(), lift: -1 })
  assert.equal(f.crash, '')
  assert.equal(f.landing, 'bounce')
  assert.ok(f.vel.y > 0.5, 'bounce lifts off')
  // Second bad contact before recovering crashes (only one bounce).
  f.vel.set(0, -4.6, 0)
  f.pos.y = s.alt + f.plane.gear + 0.02
  f.sync()
  f.step({ ...neutral(), lift: -1 })
  assert.equal(f.crash, 'Hard landing', `second contact crash ${f.crash}`)
  // A retry inside the soft-fail band after bouncing above 3 m re-arms the bounce.
  atRunway(0.03, new Vector3(0, -4.5, 0))
  f.step({ ...neutral(), lift: -1 })
  assert.equal(f.landing, 'bounce')
  run(1.5, { lift: 1 })
  assert.equal(f.crash, '')
  assert.ok(f.agl > 3, `recovered agl ${f.agl}`)
  assert.notEqual(f.landing, 'bounce', 'bounce grace expired')
  // come back down softly: re-armed bounce or soft landing both allowed; must not crash
  let tRe = 0
  while (tRe < 60 && !f.crash && !f.ground && f.landing !== 'bounce') {
    integrate({ ...neutral(), lift: -0.6 })
    tRe += DT
  }
  assert.equal(f.crash, '', 're-armed landing')
  assert.ok(f.ground || f.landing === 'bounce', `re-armed contact handled agl=${f.agl}`)
  // Ground-speed soft band: second contact with 8.5 m/s ground speed -> Hard landing.
  atRunway(0.03, new Vector3(0, -1, 8.5))
  for (let i = 0; i < 12 && !f.crash && f.landing !== 'bounce' && !f.ground; i++) integrate(neutral())
  assert.equal(f.crash, '')
  assert.equal(f.landing, 'bounce', 'gs soft band bounces')
  f.vel.set(0, -1, 8.5)
  f.pos.y = s.alt + f.plane.gear + 0.02
  f.sync()
  for (let i = 0; i < 12 && !f.crash && !f.ground && f.landing === 'bounce'; i++) integrate(neutral())
  assert.equal(f.crash, 'Hard landing', `second gs contact ${f.crash}`)
  // Excess tilt at contact -> Tumble.
  atRunway(0.03, new Vector3(0, -1.5, 0), 26 * DEG)
  for (let i = 0; i < 8 && !f.crash && !f.ground; i++) integrate({ ...neutral(), lift: -1 })
  assert.equal(f.crash, 'Tumble', `tilt crash ${f.crash}`)
  // Exceeding the hard band directly -> Hard landing.
  atRunway(0.03, new Vector3(0, -5.6, 0))
  f.step(neutral())
  assert.equal(f.crash, 'Hard landing', `hard sink ${f.crash}`)
  // Landing readiness: level and gentle at 3 m AGL reads ready; a 40° nose-down
  // pass at the same height does not.
  atRunway(3, new Vector3(0, -0.5, 0))
  f.step(neutral())
  assert.equal(f.landing, 'ready', 'landing ready when level')
  atRunway(3, new Vector3(0, -0.5, 0), -40 * DEG)
  f.step(neutral())
  assert.notEqual(f.landing, 'ready', 'steep nose-down is not landing ready')
}
{
  // Water contact (hovering above water is fine, touching is a crash).
  const rnd = rng(4410)
  let sx = 0,
    sz = 0
  for (let i = 0; i < 4000; i++) {
    sx = (rnd() * 2 - 1) * (HALF - 100)
    sz = (rnd() * 2 - 1) * (HALF - 100)
    if (world.height(sx, sz) < -5) break
  }
  assert.ok(world.height(sx, sz) < -5, 'found sea point')
  f.reset('free')
  f.pos.set(sx, f.plane.gear + 6, sz)
  f.vel.set(0, 0, 0)
  f.orientation.identity()
  f.yaw = 0
  f.anchor()
  f.sync()
  run(1)
  assert.equal(f.crash, '', 'hover above water is safe')
  f.pos.y = f.plane.gear + 0.02
  f.vel.set(0, -1, 0)
  f.step(neutral())
  assert.equal(f.crash, 'Water contact')
}
{
  // Obstacle collision reports the world hit label.
  f.reset('free')
  f.pos.set(bridge.x, bridge.h + 0.8, bridge.z)
  f.vel.set(0, 0, 0)
  f.orientation.identity()
  f.yaw = 0
  f.anchor()
  f.sync()
  f.step(neutral())
  assert.equal(f.crash, 'Bridge deck', `obstacle ${f.crash}`)
}
{
  // Steep slope crash.
  const rnd = rng(7721)
  let sx = 0,
    sz = 0,
    ok = false
  for (let i = 0; i < 6000; i++) {
    const x = (rnd() * 2 - 1) * (HALF - 200)
    const z = (rnd() * 2 - 1) * (HALF - 200)
    const h = world.height(x, z)
    if (h < 30) continue
    const dx = (world.height(x + 2, z) - world.height(x - 2, z)) / 4
    const dz = (world.height(x, z + 2) - world.height(x, z - 2)) / 4
    if (Math.atan(Math.hypot(dx, dz)) > 0.34) {
      sx = x
      sz = z
      ok = true
      break
    }
  }
  assert.ok(ok, 'found steep slope')
  f.reset('free')
  f.pos.set(sx, world.height(sx, sz) + f.plane.gear + 0.02, sz)
  f.vel.set(0, -1, 0)
  f.orientation.identity()
  f.yaw = 0
  f.anchor()
  f.sync()
  for (let i = 0; i < 8 && !f.crash && !f.ground; i++) integrate({ ...neutral(), lift: -1 })
  assert.ok(f.crash === 'Steep slope' || f.crash === 'Terrain contact', `slope crash ${f.crash}`)
}

// ---- torque-free rotation invariants (Euler's equations, midpoint RK2) --------
{
  const om = new Vector3(1.2, 0.8, -1.5)
  const I = SUIT_CONSTANTS.inertia
  const energy = (w: Vector3) => 0.5 * (I[0] * w.x * w.x + I[1] * w.y * w.y + I[2] * w.z * w.z)
  const h2 = (w: Vector3) => (I[0] * w.x) ** 2 + (I[1] * w.y) ** 2 + (I[2] * w.z) ** 2
  const e0 = energy(om),
    h0 = h2(om)
  for (let i = 0; i < 600; i++) advanceOmega(om, 0, 0, 0, DT)
  const eDrift = Math.abs(energy(om) - e0) / e0
  const hDrift = Math.abs(h2(om) - h0) / h0
  assert.ok(eDrift < 1e-4, `torque-free energy drift ${eDrift}`)
  assert.ok(hDrift < 1e-4, `torque-free momentum drift ${hDrift}`)
  // A constant torque along a principal axis integrates exactly-ish: ω = τ/I t.
  const om2 = new Vector3()
  for (let i = 0; i < 120; i++) advanceOmega(om2, I[0] * 2, 0, 0, DT)
  near(om2.x, 2, 0.001, 'constant torque spin-up')
  report.rotation = { eDrift, hDrift }
}

// ---- modes: ground start / launch / abort, approach, course, relaunch --------
f.reset('takeoff', 3, 0)
{
  assert.ok(f.ground && f.agl === 0)
  run(0.1, { lift: 1 })
  run(1.5)
  assert.ok(f.ground, 'launch abort stays on ground')
  run(2, { lift: 1 })
  assert.equal(f.crash, '')
  assert.ok(!f.ground && f.agl > 0.3, `ground start launch agl ${f.agl}`)
  report.takeoff = { agl: f.agl, airTime: f.airTime }
}
f.reset('approach', 3, 1)
{
  assert.ok(!f.ground && Math.abs(f.agl - 25) < 1.5, `approach agl ${f.agl}`)
  assert.ok(f.speed > 8 && f.speed < 14, `approach speed ${f.speed}`)
  run(2, { pitch: 0.4, lift: -0.35 })
  assert.equal(f.crash, '')
}
{
  const course = new Course()
  f.reset('course', 3, 0)
  const c = neutral()
  let t = 0
  while (!course.index && t < 12 && !f.crash) {
    integrate({ ...c, pitch: 1 })
    course.tick(f)
    t += DT
  }
  assert.equal(f.crash, '')
  assert.equal(course.index, 1, `course gate at t=${t}`)
  const elapsed = course.elapsed(f)
  course.retry(f)
  near(course.elapsed(f), elapsed + 5, 0.001)
  assert.ok(f.pos.distanceTo(GATES[0].pos) < 0.01, 'relaunch to previous gate')
  assert.ok(f.speed > 55 && f.speed < 75, `relaunch speed ${f.speed}`)
}
// World seam: braking into a hover hold across the wrap boundary.
{
  place(HALF - 25, 800, 0)
  f.vel.set(25, 0, 0)
  f.sync()
  run(4)
  assert.equal(f.crash, '')
  assert.ok(f.pos.x < 0, `crossed the seam x=${f.pos.x}`)
  const x0 = f.pos.x,
    z0 = f.pos.z,
    y0 = f.pos.y
  let drift = 0
  for (let i = 0; i < Math.round(6 / DT); i++) {
    integrate(neutral())
    drift = Math.max(drift, Math.hypot(wrap(f.pos.x - x0), wrap(f.pos.z - z0)))
  }
  assert.equal(f.crash, '')
  assert.ok(drift < 0.5, `seam hold drift ${drift}`)
  assert.ok(Math.abs(f.pos.y - y0) < 0.5, `seam hold altitude ${f.pos.y - y0}`)
  assert.ok(f.pos.x > -HALF && f.pos.x < HALF)
}
place(600, 500, -HALF + 0.6)
{
  f.vel.set(0, 0, -20)
  f.sync()
  run(0.25, { pitch: 1 })
  assert.equal(f.crash, '')
  assert.ok(f.pos.z > HALF - 10, `wrap z=${f.pos.z}`)
  assert.ok(f.pos.distanceTo(f.previous) < 0.5, `wrap interpolation ${f.pos.distanceTo(f.previous)}`)
}
// Ceiling.
place(0, 4950, 3000)
{
  run(3, { lift: 1 })
  assert.equal(f.crash, '')
  assert.ok(f.pos.y < 5450, `ceiling ${f.pos.y}`)
}
{
  // Above the hard cap, climb is refused.
  f.pos.set(0, 5395, 3000)
  f.vel.set(0, 20, 0)
  f.anchor()
  run(1, { lift: 1 })
  assert.ok(f.pos.y < 5410, `hard ceiling ${f.pos.y}`)
}

// ---- stabilizer: coordinated turns, strafe feel, guard, manual mode ------------
const wrapDeg = (a: number, b: number) => {
  let d = (a - b) / DEG
  while (d > 180) d -= 360
  while (d < -180) d += 360
  return d
}
// Coordinated turns at cruising speed: the heading rotates only as fast as the
// lateral thrust can carry the velocity around (course follows with a small
// lag), bank is assertive but bounded, and releasing yaw settles straight ahead.
{
  const turnRun = (pre: number, dir: number) => {
    place(0, 800, 4000)
    run(pre, { pitch: 1 })
    const yaw0 = f.yaw
    let maxLag = 0,
      maxBank = 0,
      maxW = 0,
      maxSat = 0
    for (let i = 0; i < Math.round(1.5 / DT) && !f.crash; i++) {
      integrate({ ...neutral(), pitch: 1, yaw: dir })
      maxLag = Math.max(maxLag, Math.abs(wrapDeg(f.course, f.yaw)))
      maxBank = Math.max(maxBank, Math.abs(f.bank))
      maxW = Math.max(maxW, f.omega.length())
      maxSat = Math.max(maxSat, f.suit.saturation)
    }
    const turned = Math.abs(wrapDeg(f.yaw, yaw0))
    const vTurn = f.speed
    run(1.5, { pitch: 1 })
    return {
      turned,
      maxLag,
      maxBank,
      maxW,
      maxSat,
      vTurn,
      releaseLag: Math.abs(wrapDeg(f.course, f.yaw)),
      releaseBank: Math.abs(f.bank),
      releaseW: f.omega.length(),
    }
  }
  const hi = turnRun(2.5, 1)
  assert.equal(f.crash, '')
  assert.ok(hi.turned > 30 && hi.turned < 52, `turn heading ${hi.turned}`)
  assert.ok(hi.maxLag < 18, `turn course lag ${hi.maxLag}`)
  assert.ok(hi.maxBank > 35 * DEG && hi.maxBank < 72 * DEG, `turn bank ${hi.maxBank / DEG}`)
  assert.ok(hi.maxW < 2.25, `turn omega ${hi.maxW}`)
  assert.ok(hi.maxSat < 0.6, `turn saturation ${hi.maxSat}`)
  assert.ok(hi.vTurn > 32, `turn keeps speed ${hi.vTurn}`)
  assert.ok(hi.releaseLag < 5, `turn release lag ${hi.releaseLag}`)
  assert.ok(hi.releaseBank < 8 * DEG, `turn release bank ${hi.releaseBank / DEG}`)
  assert.ok(hi.releaseW < 0.35, `turn release omega ${hi.releaseW}`)
  const fast = turnRun(5, 1)
  assert.equal(f.crash, '')
  assert.ok(fast.turned > 12 && fast.turned < 30, `fast turn heading ${fast.turned}`)
  assert.ok(fast.maxLag < 12, `fast turn lag ${fast.maxLag}`)
  assert.ok(
    fast.maxBank < 68 * DEG && fast.maxW < 2.25,
    `fast turn bank ${fast.maxBank / DEG} omega ${fast.maxW}`,
  )
  assert.ok(
    fast.releaseLag < 4 && fast.releaseBank < 6 * DEG,
    `fast turn release ${fast.releaseLag} ${fast.releaseBank / DEG}`,
  )
  // Left and right turns mirror each other.
  const right = turnRun(2.5, 1)
  const left = turnRun(2.5, -1)
  assert.equal(f.crash, '')
  near(left.turned, right.turned, 2.5, 'turn mirror heading')
  near(left.maxBank, right.maxBank, 3 * DEG, 'turn mirror bank')
  near(left.maxLag, right.maxLag, 2, 'turn mirror lag')
  report.turns = { hi, fast, left: { turned: left.turned, maxBank: left.maxBank, maxLag: left.maxLag } }
}
// Hover yaw in place keeps the full in-place rate and settles without drift.
{
  place(0, 800, 4000)
  run(1.5, { yaw: 1 })
  const yawAfter = f.yaw
  assert.ok(yawAfter > 120 * DEG && yawAfter < 145 * DEG, `hover yaw ${yawAfter / DEG}`)
  assert.ok(Math.abs(f.bank) < 6 * DEG && f.speed < 0.6, `hover yaw stays put ${f.bank / DEG} ${f.speed}`)
  run(1)
  const drift = Math.abs(wrapDeg(f.yaw, yawAfter))
  assert.ok(drift < 10, `hover yaw release drift ${drift}`)
}
// Strafe pulse and release: the bank swing stays gentle and the suit stops close.
{
  place(0, 800, 4000)
  let maxBankHold = 0,
    maxWHold = 0
  for (let i = 0; i < Math.round(1.5 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), strafe: 1 })
    maxBankHold = Math.max(maxBankHold, Math.abs(f.bank))
    maxWHold = Math.max(maxWHold, f.omega.length())
  }
  const vHold = f.speed
  const wEndHold = f.omega.length()
  const xRel = f.pos.x
  let maxBankRel = 0,
    maxWRel = 0,
    drift = 0
  for (let i = 0; i < Math.round(4 / DT) && !f.crash; i++) {
    integrate(neutral())
    maxBankRel = Math.max(maxBankRel, Math.abs(f.bank))
    maxWRel = Math.max(maxWRel, f.omega.length())
    drift = Math.max(drift, Math.hypot(f.pos.x - xRel, f.pos.z - 4000))
  }
  assert.equal(f.crash, '')
  assert.ok(maxBankHold > 20 * DEG && maxBankHold < 45 * DEG, `strafe hold bank ${maxBankHold / DEG}`)
  assert.ok(maxWHold < 1.7 && wEndHold < 0.15, `strafe hold omega ${maxWHold} ${wEndHold}`)
  assert.ok(maxBankRel < 55 * DEG, `strafe release bank ${maxBankRel / DEG}`)
  assert.ok(maxWRel < 2.2, `strafe release omega ${maxWRel}`)
  assert.ok(drift < 25, `strafe release drift ${drift}`)
  assert.ok(f.speed < 0.4 && Math.abs(f.bank) < 2 * DEG, `strafe settles ${f.speed} ${f.bank / DEG}`)
  report.strafeFeel = {
    bankHoldDeg: maxBankHold / DEG,
    releaseBankDeg: maxBankRel / DEG,
    maxWHold,
    maxWRel,
    drift,
    vHold,
  }
}
// The recovery guard rights a wild tumble and hands back a station-keeping hover.
{
  place(0, 1500, 4000)
  f.orientation.setFromAxisAngle(new Vector3(1, 0, 0), 2.4)
  f.orientation.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.6))
  f.omega.set(4.5, -2.5, 3.0)
  f.sync()
  const tiltStart = tilt()
  let guardTicks = 0,
    exitT = -1
  for (let i = 0; i < Math.round(8 / DT) && !f.crash; i++) {
    integrate(neutral())
    if (f.suit.stabilizerRecovering) guardTicks++
    else if (guardTicks > 0 && exitT < 0) exitT = f.time
  }
  assert.equal(f.crash, '')
  assert.ok(tiltStart > 120 * DEG, `injected tilt ${tiltStart / DEG}`)
  assert.ok(guardTicks > Math.round(0.5 / DT), `guard ticks ${guardTicks}`)
  assert.ok(exitT > 0 && exitT < 3, `guard exit ${exitT}`)
  assert.equal(f.suit.stabilizer, true)
  assert.equal(f.suit.stabilizerRecovering, false)
  assert.ok(tilt() < 2 * DEG, `guard final tilt ${tilt() / DEG}`)
  assert.ok(f.speed < 0.5 && Math.abs(f.vel.y) < 0.5, `guard final speed ${f.speed} vy ${f.vel.y}`)
  assert.ok(f.omega.length() < 0.05, `guard final omega ${f.omega.length()}`)
  assert.ok(Math.abs(f.pos.y - 1500) < 15, `guard altitude ${f.pos.y}`)
  report.guard = { guardTicks, exitT, tiltStartDeg: tiltStart / DEG, dy: f.pos.y - 1500 }
}
// 60 s of chaotic full-deflection flying stays inside the assisted envelope and
// never needs the recovery guard; releasing the stick returns to a hover.
{
  const rnd = rng(424242)
  place(0, 3000, 4000)
  let maxW = 0,
    maxTilt = 0,
    guardTicks = 0
  for (let seg = 0; seg < 360 && !f.crash; seg++) {
    const cmd = {
      ...neutral(),
      pitch: rnd() < 0.5 ? rnd() * 2 - 1 : 0,
      strafe: rnd() < 0.5 ? rnd() * 2 - 1 : 0,
      yaw: rnd() < 0.4 ? rnd() * 2 - 1 : 0,
      lift: rnd() < 0.2 ? -1 : rnd() < 0.3 ? 0 : rnd() * 2 - 1,
      brake: rnd() < 0.15,
      stunt: rnd() < 0.25,
    }
    const dur = 0.05 + rnd() * 0.25
    for (let i = 0; i < Math.round(dur / DT) && !f.crash; i++) {
      integrate(cmd)
      maxW = Math.max(maxW, f.omega.length())
      maxTilt = Math.max(maxTilt, tilt())
      if (f.suit.stabilizerRecovering) guardTicks++
    }
  }
  assert.equal(f.crash, '')
  assert.ok(maxW < 2.45, `chaos omega ${maxW}`)
  assert.ok(maxTilt < 92 * DEG, `chaos tilt ${maxTilt / DEG}`)
  assert.equal(guardTicks, 0, 'guard stays idle during assisted chaos')
  run(5)
  assert.ok(
    tilt() < 2 * DEG && f.speed < 0.5 && Math.abs(f.vel.y) < 0.5 && f.omega.length() < 0.05,
    `chaos settles ${tilt() / DEG} ${f.speed} ${f.vel.y} ${f.omega.length()}`,
  )
  report.chaos = { maxW, maxTiltDeg: maxTilt / DEG, guardTicks }
}
// Manual mode (stabilizer off): direct body rates, main-engine throttle, gravity.
{
  place(0, 1200, 4000)
  f.setStabilizer(false)
  assert.equal(f.suit.stabilizer, false, 'telemetry toggles immediately')
  // Tilted, engine off: falls freely and keeps its attitude (no auto-level).
  f.orientation.setFromAxisAngle(new Vector3(1, 0, 0), 0.7)
  f.sync()
  const tilt0 = tilt()
  run(2)
  assert.equal(f.crash, '')
  assert.ok(Math.abs(tilt() - tilt0) < 3 * DEG, `manual holds tilt ${tilt() / DEG}`)
  assert.ok(f.vel.y < -15, `manual free fall vy ${f.vel.y}`)
  assert.ok(f.suit.idle && f.suit.thrust < 0.01, 'engine off when stick neutral')
  assert.ok(Math.hypot(f.vel.x, f.vel.z) < 1, `manual drift ${Math.hypot(f.vel.x, f.vel.z)}`)

  // Upright, full main engine: direct thrust along body +y, cuts on release.
  place(0, 800, 4000)
  f.setStabilizer(false)
  run(1, { lift: 1 })
  const vy1 = f.vel.y
  assert.ok(vy1 > 8 && vy1 < 20, `manual climb vy ${vy1}`)
  assert.ok(!f.suit.idle && f.suit.thrust > 0.35, `manual thrust ${f.suit.thrust}`)
  assert.ok(f.pos.y > 804, `manual climbs ${f.pos.y}`)
  run(0.6)
  assert.ok(f.vel.y < vy1 - 2 && f.suit.thrust < 0.05, `engine cut after release ${f.vel.y} vs ${vy1}`)

  // Pitch / roll / yaw sticks hold commanded body rates and stop on release;
  // attitude stays where the pilot left it.
  place(0, 1500, 4000)
  f.setStabilizer(false)
  run(0.6, { pitch: 1, lift: 0.6 })
  near(f.omega.x, -1.8, 0.25, 'manual pitch rate')
  const pitchHeld = f.pitch
  run(0.35, { pitch: 1, lift: 0.6 })
  near(f.omega.x, -1.8, 0.25, 'manual pitch rate hold')
  assert.ok(Math.abs(f.pitch - pitchHeld) > 0.3, 'manual pitch keeps rotating')
  run(0.6, { lift: 0.6 })
  assert.ok(f.omega.length() < 0.05, `manual rate damp ${f.omega.length()}`)
  assert.ok(Math.abs(f.pitch) > 50 * DEG, `manual attitude holds ${f.pitch / DEG}`)
  place(0, 1500, 4000)
  f.setStabilizer(false)
  run(0.6, { strafe: 1, lift: 0.6 })
  near(f.omega.z, -2.2, 0.25, 'manual roll rate')
  run(0.5, { lift: 0.6 })
  assert.ok(Math.abs(f.omega.z) < 0.05 && Math.abs(f.bank) > 30 * DEG, `manual bank holds ${f.bank / DEG}`)
  run(0.6, { yaw: 1, lift: 0.6 })
  near(f.omega.y, -1.4, 0.2, 'manual yaw rate')

  // Manual overdrive needs throttle; throttle + Boost multiplies main thrust.
  place(0, 1500, 4000)
  f.setStabilizer(false)
  run(0.5, { stunt: true })
  assert.equal(f.suit.boosting, false, 'manual boost needs throttle')
  assert.equal(f.suit.charge, 1)
  place(0, 1500, 4000)
  f.setStabilizer(false)
  run(0.5, { lift: 1, stunt: true })
  assert.ok(f.suit.boosting && f.suit.charge < 0.97, 'manual boost engages with throttle')
  assert.ok(f.vel.y > 20, `manual boost vy ${f.vel.y}`)

  // Turning the stabilizer back on adopts the body heading and settles: pure yaw
  // first, then a tilted, fast manual state with the guard taking over.
  place(0, 1500, 4000)
  f.setStabilizer(false)
  run(0.9, { yaw: 1, lift: 0.5 })
  const bodyHeading = f.heading
  assert.ok(f.yaw === 0 && Math.abs(bodyHeading) > 30 * DEG, `manual body yaw ${bodyHeading / DEG}`)
  const vFwd = new Vector3(0, 0, -1).applyQuaternion(f.orientation)
  const expectYaw = Math.atan2(vFwd.x, -vFwd.z)
  f.setStabilizer(true)
  assert.equal(f.suit.stabilizer, true)
  near(wrapDeg(f.yaw, expectYaw), 0, 1, 're-enable adopts body heading')
  run(4)
  assert.equal(f.crash, '')
  assert.ok(
    tilt() < 2 * DEG &&
      f.speed < 0.5 &&
      Math.abs(f.vel.y) < 0.5 &&
      f.omega.length() < 0.05 &&
      !f.suit.stabilizerRecovering,
    `re-enable settles ${tilt() / DEG} ${f.speed} ${f.vel.y}`,
  )
  place(0, 1500, 4000)
  f.setStabilizer(false)
  run(0.8, { pitch: 1, strafe: 0.5, lift: 0.7 })
  const tiltM = tilt()
  assert.ok(tiltM > 45 * DEG, `manual extreme tilt ${tiltM / DEG}`)
  f.setStabilizer(true)
  run(8)
  assert.equal(f.crash, '')
  assert.ok(
    tilt() < 2 * DEG &&
      f.speed < 0.5 &&
      Math.abs(f.vel.y) < 0.5 &&
      f.omega.length() < 0.05 &&
      !f.suit.stabilizerRecovering,
    `tilted re-enable settles ${tilt() / DEG} ${f.speed} ${f.vel.y} ${f.omega.length()}`,
  )
  // A fresh flight always starts with the stabilizer on.
  place(0, 1500, 4000)
  assert.equal(f.suit.stabilizer, true, 'reset re-enables the stabilizer')
  report.manual = { vy1, tiltM: tiltM / DEG }
}
// Toggling the stabilizer mid-flight is tick-deterministic across frame rates.
{
  const atRate = (hz: number) => {
    const clock = new FixedClock()
    place(0, 1500, 4000)
    let tick = 0
    const c = neutral()
    for (let frame = 0; frame < hz * 8; frame++) {
      clock.step(1 / hz, () => {
        if (tick === 90) f.setStabilizer(false)
        if (tick === 330) f.setStabilizer(true)
        c.pitch = tick < 90 ? 0.8 : tick < 240 ? 1 : tick < 330 ? 0.3 : 0
        c.strafe = tick >= 160 && tick < 250 ? 0.7 : 0
        c.yaw = tick >= 360 && tick < 420 ? 0.8 : 0
        c.lift = tick >= 90 && tick < 330 ? (tick < 220 ? 1 : 0.35) : 0
        c.stunt = tick >= 120 && tick < 180
        f.step(c)
        tick++
      })
    }
    return {
      tick,
      pos: f.pos.toArray(),
      vel: f.vel.toArray(),
      q: f.orientation.toArray(),
      w: f.omega.toArray(),
      yaw: f.yaw,
      charge: f.charge,
      stab: f.suit.stabilizer,
      guard: f.suit.stabilizerRecovering,
      crash: f.crash,
    }
  }
  const base = atRate(60)
  assert.equal(base.crash, '')
  assert.equal(base.stab, true)
  for (const hz of [30, 120]) assert.deepEqual(atRate(hz), base, `toggle determinism rate ${hz}`)
  report.toggleDeterminism = { rates: [30, 60, 120], ticks: base.tick }
}

// ---- high-speed stability: trim solved against commanded-attitude drag -------
// At speed, pose drag is large. The normal-flight attitude target is solved as
// the self-consistent trim of the commanded attitude (not from the drag of the
// body's instantaneous attitude), so perturbations cannot drive a drag/attitude
// feedback loop that rocks and skids the suit at cruise and boost speeds.
{
  // Full roll-rate impulse at 150 m/s cruise dies out quickly without a limit cycle.
  place(0, 3000, 4000)
  run(16, { pitch: 1 })
  assert.ok(f.speed > 149 && f.speed < 151, `high-speed cruise ${f.speed}`)
  f.omega.z += 0.5
  let maxWAfter = 0,
    maxBankAfter = 0
  for (let i = 0; i < Math.round(2.5 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), pitch: 1 })
    if (f.time > 17.25) {
      maxWAfter = Math.max(maxWAfter, Math.abs(f.omega.z))
      maxBankAfter = Math.max(maxBankAfter, Math.abs(f.bank))
    }
  }
  assert.equal(f.crash, '')
  assert.ok(maxWAfter < 0.04, `high-speed roll damping ${maxWAfter}`)
  assert.ok(maxBankAfter < 0.6 * DEG, `high-speed roll residual bank ${maxBankAfter / DEG}`)
  report.highSpeedRoll = { maxWAfter, maxBankAfterDeg: maxBankAfter / DEG }
}
{
  // Yaw pulse and release at 150 m/s: at most one clean bank reversal, then a
  // still cruise (the old drag feedback rocked for several seconds).
  place(0, 3000, 4000)
  run(16, { pitch: 1 })
  run(0.4, { pitch: 1, yaw: 1 })
  const t0 = f.time
  let cross = 0,
    last = 0,
    maxBankRel = 0,
    maxOmRel = 0,
    lastBank = 0,
    lastW = 0
  for (let i = 0; i < Math.round(4 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), pitch: 1 })
    const b = f.bank / DEG
    maxBankRel = Math.max(maxBankRel, Math.abs(b))
    maxOmRel = Math.max(maxOmRel, f.omega.length())
    const s = Math.abs(b) < 0.15 ? 0 : Math.sign(b)
    if (s && last && s !== last) cross++
    if (s) last = s
    if (f.time > t0 + 3) {
      lastBank = Math.max(lastBank, Math.abs(b))
      lastW = Math.max(lastW, f.omega.length())
    }
  }
  assert.equal(f.crash, '')
  assert.ok(cross <= 2, `high-speed yaw release bank crossings ${cross}`)
  assert.ok(maxOmRel < 1.3, `high-speed yaw release omega ${maxOmRel}`)
  assert.ok(maxBankRel < 20, `high-speed yaw release bank ${maxBankRel}`)
  assert.ok(lastBank < 0.25, `high-speed yaw release residual bank ${lastBank}`)
  assert.ok(lastW < 0.05, `high-speed yaw release residual omega ${lastW}`)
  report.highSpeedYaw = { cross, maxOmRel, maxBankRel, lastBank, lastW }
}
{
  // A boost burn into a supersonic turn and release stays smooth and bounded.
  place(0, 2500, 4000)
  run(2.5, { pitch: 1 })
  run(5.5, { pitch: 1, stunt: true })
  let maxWTurn = 0,
    maxBankTurn = 0
  for (let i = 0; i < Math.round(1.5 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), pitch: 1, stunt: true, yaw: 1 })
    maxWTurn = Math.max(maxWTurn, f.omega.length())
    maxBankTurn = Math.max(maxBankTurn, Math.abs(f.bank))
  }
  let maxWRel = 0,
    maxBankRel = 0
  for (let i = 0; i < Math.round(1 / DT) && !f.crash; i++) {
    integrate({ ...neutral(), pitch: 1, stunt: true })
    maxWRel = Math.max(maxWRel, f.omega.length())
    maxBankRel = Math.max(maxBankRel, Math.abs(f.bank))
  }
  assert.equal(f.crash, '')
  assert.ok(f.suit.mach > 0.85, `boost speed mach ${f.suit.mach}`)
  assert.ok(maxWTurn < 0.9 && maxBankTurn < 12 * DEG, `boost turn ${maxWTurn} ${maxBankTurn / DEG}`)
  assert.ok(maxWRel < 0.6 && maxBankRel < 10 * DEG, `boost release ${maxWRel} ${maxBankRel / DEG}`)
  assert.ok(
    Math.abs(f.bank) < 2 * DEG && f.omega.length() < 0.15,
    `boost release settle ${f.bank / DEG} ${f.omega.length()}`,
  )
  report.highSpeedBoost = {
    mach: f.suit.mach,
    maxWTurn,
    maxBankTurnDeg: maxBankTurn / DEG,
    maxWRel,
    maxBankRelDeg: maxBankRel / DEG,
  }
}

// ---- determinism across frame rates -------------------------------------------
{
  const rates = [12, 24, 30, 50, 60, 75, 90, 120, 144, 165, 240]
  const script = (tick: number, c: Command) => {
    c.pitch = tick < 180 ? 0.7 : tick < 300 ? 0.2 : 0
    c.strafe = tick >= 120 && tick < 240 ? 0.5 : 0
    c.lift = tick >= 300 && tick < 420 ? 0.4 : tick >= 480 && tick < 560 ? -0.7 : 0
    c.yaw = tick >= 200 && tick < 260 ? 0.6 : 0
    c.brake = tick >= 420 && tick < 460
    c.stunt = tick >= 300 && tick < 360
  }
  const atRate = (hz: number) => {
    const clock = new FixedClock()
    f.reset('free')
    let tick = 0
    const c = neutral()
    const total = hz * 10
    for (let frame = 0; frame < total; frame++) {
      clock.step(1 / hz, () => {
        script(tick, c)
        f.step(c)
        tick++
      })
    }
    return {
      tick,
      pos: f.pos.toArray(),
      vel: f.vel.toArray(),
      q: f.orientation.toArray(),
      w: f.omega.toArray(),
      yaw: f.yaw,
      charge: f.charge,
      thr: Array.from(f.suit.thruster),
      crash: f.crash,
    }
  }
  const base = atRate(60)
  assert.equal(base.tick, 1200)
  assert.equal(base.crash, '')
  for (const hz of rates) assert.deepEqual(atRate(hz), base, `rate ${hz}`)
  report.determinism = { rates, ticks: base.tick }
}

// ---- fuzz --------------------------------------------------------------------
{
  const rnd = rng(27154)
  const labels = new Set([
    '',
    'Hard landing',
    'Tumble',
    'Steep slope',
    'Water contact',
    'Terrain contact',
    'Bridge deck',
    'Bridge cables',
    'Bridge tower',
    'Bridge pier',
    'Turbine blades',
    'Wind turbine',
    'Lighthouse',
    'Treetops',
    'Building',
    'Airfield building',
    'Sailboat',
  ])
  for (let seed = 0; seed < 28; seed++) {
    f.reset('free')
    // Half the seeds start high to exercise boost/dash/freefall without instant ground contact.
    if (seed % 2) place(0, 2000 + rnd() * 1500, (rnd() - 0.5) * 8000)
    let maxW = 0
    for (let k = 0; k < 20 && !f.crash; k++) {
      const part: Partial<Command> = {
        pitch: rnd() * 2 - 1,
        strafe: rnd() * 2 - 1,
        yaw: rnd() * 1.2 - 0.6,
        lift: rnd() < 0.25 ? -1 : rnd() * 2 - 1,
        brake: rnd() < 0.2,
        stunt: rnd() < 0.25,
      }
      const cmd = { ...neutral(), ...part }
      for (let i = 0; i < Math.round(0.25 / DT) && !f.crash; i++) {
        integrate(cmd)
        maxW = Math.max(maxW, f.omega.length())
      }
    }
    assert.ok(labels.has(f.crash), `seed ${seed} crash "${f.crash}"`)
    assert.ok(maxW <= 6.0001, `seed ${seed} omega ${maxW}`)
  }
  report.fuzzSeeds = 28
}

report.ticksChecked = steps
mkdirSync('verification', { recursive: true })
writeFileSync('verification/suit.json', JSON.stringify(report, null, 2) + '\n')
console.log(
  `PASS suit: ${steps} ticks · hover drift ${report.hover && (report.hover as { drift: number }).drift} · allocator worst ${(report.allocator as { worstResidual: number }).worstResidual}`,
)
console.log(JSON.stringify(report, null, 1))
