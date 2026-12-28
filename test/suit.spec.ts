import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { Vector3 } from 'three'
import {
  SuitFlight,
  SUIT_THRUSTERS,
  allocate,
  speedOfSound,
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
const tilt = (fl: SuitFlight) => {
  const q = fl.orientation
  return Math.acos(clamp(1 - 2 * (q.x * q.x + q.z * q.z), -1, 1))
}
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
  const rnd = rng(9152)
  let worst = 0
  for (let i = 0; i < 600; i++) {
    const u = SUIT_THRUSTERS.map((t) => rnd() * t.max * 0.85)
    const w = new Array<number>(6).fill(0)
    for (let k = 0; k < 6; k++) for (let j = 0; j < u.length; j++) w[k] += B[k][j] * u[j]
    const res = allocate(w, caps, out)
    for (let j = 0; j < u.length; j++) assert.ok(out[j] >= -1e-9 && out[j] <= caps[j] + 1e-9)
    worst = Math.max(worst, res)
    assert.ok(res < 0.06, `allocator residual ${res}`)
  }
  // An impossible demand (pure downward force) cannot be satisfied.
  const resDown = allocate([0, -9000, 0, 0, 0, 0], caps, out)
  assert.ok(resDown > 0.2, `unreachable residual ${resDown}`)
  report.allocator = { worstResidual: worst, unreachableResidual: resDown }
}

// ---- hover hold --------------------------------------------------------------
f.reset('free')
{
  const y0 = f.pos.y,
    x0 = f.pos.x,
    z0 = f.pos.z
  run(30)
  assert.equal(f.crash, '')
  const dy = f.pos.y - y0,
    drift = Math.hypot(f.pos.x - x0, f.pos.z - z0)
  assert.ok(Math.abs(dy) <= 1.0, `hover dy ${dy}`)
  assert.ok(drift <= 1.0, `hover drift ${drift}`)
  assert.ok(tilt(f) < 3 * DEG, `hover tilt ${tilt(f) / DEG}`)
  assert.ok(Math.abs(f.vel.y) < 0.1, `hover vy ${f.vel.y}`)
  assert.equal(f.suit.idle, false)
  report.hover = { dy, drift, tiltDeg: tilt(f) / DEG }
}
// High altitude hover.
place(0, 2000, 3000)
{
  run(20)
  assert.equal(f.crash, '')
  near(f.pos.y, 2000, 1.5, 'high hover')
  assert.ok(Math.hypot(f.pos.x, f.pos.z - 3000) <= 1.5)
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
  // Pure vertical climb: no lateral drift.
  f.reset('free')
  const sx = f.pos.x,
    sz = f.pos.z
  run(1.5, { lift: 1 })
  assert.equal(f.crash, '')
  assert.ok(f.pos.y > 12 && f.vel.y > 2, 'climbs')
  assert.ok(Math.hypot(f.pos.x - sx, f.pos.z - sz) < 0.3, 'vertical symmetry drift')
  assert.ok(f.omega.length() < 0.25, 'vertical symmetry omega')
}

// ---- forward flight then hard brake -------------------------------------------
f.reset('free')
{
  const y0 = f.pos.y
  run(6, { pitch: 1 })
  assert.equal(f.crash, '')
  assert.ok(f.speed > 40, `forward speed ${f.speed}`)
  assert.ok(Math.abs(f.pos.y - y0) < 15, `forward altitude ${f.pos.y - y0}`)
  const vTop = f.speed
  run(0.5, { pitch: 1, brake: true })
  const vMid = f.speed
  assert.ok((vTop - vMid) / 0.5 > 6, 'brake decelerates')
  run(5, { brake: true })
  assert.equal(f.crash, '')
  assert.ok(f.speed < 2, `brake stop ${f.speed}`)
  run(1.5)
  assert.equal(f.crash, '')
  report.transition = { vTop, afterBrake: f.speed }
}

// ---- dry full forward stays subsonic, boost dash crosses Mach 1 ---------------
place(0, 3200, 3000)
{
  run(25, { pitch: 1 })
  assert.equal(f.crash, '')
  const machDry = f.suit.mach
  assert.ok(f.speed > 110, `dry top ${f.speed}`)
  assert.ok(machDry < 0.85, `dry mach ${machDry}`)
  report.dry = { speed: f.speed, mach: machDry }
}
place(0, 3200, 3000)
{
  let maxMach = 0,
    chargeMin = 1
  for (let t = 0; t < 8.2 && !f.crash; t += DT) {
    integrate({ ...neutral(), pitch: 1, stunt: true })
    maxMach = Math.max(maxMach, f.suit.mach)
    chargeMin = Math.min(chargeMin, f.suit.charge)
  }
  assert.equal(f.crash, '')
  assert.ok(maxMach > 1.0, `max mach ${maxMach}`)
  assert.ok(chargeMin < 0.05, `charge drained ${chargeMin}`)
  // Boost ends: drag slows the suit back to subsonic flight without crashing.
  run(6)
  assert.equal(f.crash, '')
  assert.ok(f.speed < 0.6 * speedOfSound(f.pos.y), `post-boost speed ${f.speed}`)
  report.boost = { maxMach, chargeMin, post: f.speed }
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
  run(24.4, { lift: -1 })
  assert.equal(f.crash, '')
  const a = speedOfSound(f.pos.y)
  const rho = 1.225 * Math.exp(-Math.max(f.pos.y, 0) / 8850)
  const vt = Math.sqrt((2 * SUIT_CONSTANTS.mass * 9.80665) / (rho * 0.18))
  assert.ok(f.vel.y < -60 && Math.abs(-f.vel.y - vt) / vt < 0.12, `fall ${f.vel.y} vs ${vt}`)
  const fallV = f.vel.y
  // Recover by pulling climb (full-sink fall from low altitude must also recover).
  let t = 0
  while (t < 20 && f.vel.y < -0.5 && !f.crash) {
    integrate({ ...neutral(), lift: 1 })
    t += DT
  }
  assert.equal(f.crash, '')
  assert.ok(f.vel.y > -0.5 && f.pos.y > 150, `recovered t=${t}`)
  // Low-altitude recovery: a full-sink fall from 120 m AGL arrests before ground.
  place(0, 120, 3000)
  run(1.2, { lift: -1 })
  let tLow = 0
  while (tLow < 12 && f.vel.y < -0.5 && !f.crash) {
    integrate({ ...neutral(), lift: 1 })
    tLow += DT
  }
  assert.equal(f.crash, '', 'low recovery crash')
  assert.ok(f.vel.y > -0.5 && f.pos.y > 5, `low recovery t=${tLow} y=${f.pos.y}`)
  report.freefall = { fallV, vt, a, recoverTime: t, lowRecover: tLow }
}

// ---- idle free fall with dive + glide lift -------------------------------------
place(0, 3000, 3000)
{
  // A dive/glide starts with forward momentum (from flight) and idles the lifters.
  f.vel.set(0, 0, -30)
  f.sync()
  for (let t = 0; t < 4 && !f.crash; t += DT) integrate({ ...neutral(), lift: -1, pitch: 0.5 })
  assert.equal(f.crash, '')
  assert.equal(f.suit.idle, true)
  const dive = { vy: f.vel.y, hsp: Math.hypot(f.vel.x, f.vel.z) }
  assert.ok(dive.hsp > 15, `dive keeps forward speed ${dive.hsp}`)
  assert.ok(dive.vy < -15, `dive accelerates downward ${dive.vy}`)
  assert.ok(f.pos.y - SUIT_CONFIG_GEAR() > 100)
  report.dive = dive
}
function SUIT_CONFIG_GEAR() {
  return f.plane.gear
}

// ---- landing envelope, bounce, crash labels -----------------------------------
{
  const s = strips[0]
  // Powered sink lands softly on the runway.
  f.reset('free')
  f.pos.set(s.x, s.alt + f.plane.gear + 1.2, s.z)
  f.vel.set(0, 0, 0)
  f.yaw = s.heading
  f.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -f.yaw)
  f.anchor()
  f.sync()
  run(4, { lift: -0.5 })
  assert.equal(f.crash, '')
  assert.ok(f.ground && f.landed, 'soft landing')
  assert.ok(f.landingRate <= 4 && f.landingRate > 0.05)
  // Grounded: neutral stays; climb relaunches.
  run(1)
  assert.ok(f.ground && Math.abs(f.vel.y) < 0.01)
  run(2, { lift: 1 })
  assert.equal(f.crash, '')
  assert.ok(!f.ground && f.agl > 0.3, 'relaunch')
  report.landing = { rate: f.landingRate, relaunched: f.agl }
}
{
  const s = strips[0]
  // Hard-impact band -> single bounce (no crash), then second impact crashes.
  f.reset('free')
  f.pos.set(s.x, s.alt + f.plane.gear + 0.02, s.z)
  f.vel.set(0, -4.5, 0)
  f.yaw = s.heading
  f.orientation.setFromAxisAngle(new Vector3(0, 1, 0), -f.yaw)
  f.anchor()
  f.sync()
  f.step({ ...neutral(), lift: -1 })
  assert.equal(f.crash, '')
  assert.equal(f.landing, 'bounce')
  // A second bad contact before recovering crashes (only one bounce).
  f.vel.set(0, -4.6, 0)
  f.pos.y = s.alt + f.plane.gear + 0.02
  f.sync()
  f.step({ ...neutral(), lift: -1 })
  assert.equal(f.crash, 'Hard landing', `second contact crash ${f.crash}`)
}
{
  const s = strips[0]
  // Excess tilt at contact -> crash.
  f.reset('free')
  f.pos.set(s.x, s.alt + f.plane.gear + 0.02, s.z)
  f.vel.set(0, -1.5, 0)
  f.orientation.setFromAxisAngle(new Vector3(1, 0, 0), 0.45)
  f.anchor()
  f.sync()
  for (let i = 0; i < 8 && !f.crash && !f.ground; i++) integrate({ ...neutral(), lift: -1 })
  assert.equal(f.crash, 'Tumble', `tilt crash ${f.crash}`)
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
  ])
  for (let seed = 0; seed < 18; seed++) {
    f.reset('free')
    // Half the seeds start high to exercise boost/dash/freefall without instant ground contact.
    if (seed % 2) place(0, 2000 + rnd() * 1500, (rnd() - 0.5) * 8000)
    for (let k = 0; k < 20 && !f.crash; k++) {
      const part: Partial<Command> = {
        pitch: rnd() * 2 - 1,
        strafe: rnd() * 2 - 1,
        yaw: rnd() * 1.2 - 0.6,
        lift: rnd() < 0.25 ? -1 : rnd() * 2 - 1,
        brake: rnd() < 0.2,
        stunt: rnd() < 0.25,
      }
      run(0.25, part)
    }
    assert.ok(labels.has(f.crash), `seed ${seed} crash "${f.crash}"`)
  }
}

report.ticksChecked = steps
mkdirSync('verification', { recursive: true })
writeFileSync('verification/suit.json', JSON.stringify(report, null, 2) + '\n')
console.log(`PASS suit: ${steps} ticks · hover drift ${report.hover && (report.hover as { drift: number }).drift} · allocator worst ${(report.allocator as { worstResidual: number }).worstResidual}`)
console.log(report)
void wrap
