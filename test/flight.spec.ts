import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import {
  Flight,
  FixedClock,
  FLEET,
  DT,
  neutral,
  coefficients,
  rhoAt,
  stallSpeed,
  type Command,
} from '../src/simulation/flight'
import { GATES, stamp, Course } from '../src/simulation/course'
import { strips, toStrip, bridge, HALF, PERIOD, wrap } from '../src/simulation/world'
import { DEG, rng } from '../src/simulation/math'
import { loadWorld } from './world'
import { bestTimes } from '../src/prefs'

const world = loadWorld()
const f = new Flight(world)
const report: Record<string, unknown> = {}
const near = (actual: number, expected: number, tolerance = 1e-7) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `Expected ${expected} ± ${tolerance}, got ${actual}`)
const num = (v: number) => Number(v.toFixed(4))
let steps = 0,
  error = 0
function integrate(cmd: Command) {
  f.step(cmd)
  steps++
  error = Math.max(error, Math.abs(f.orientation.length() - 1))
  assert.ok(Number.isFinite(f.pos.y + f.speed + f.load + f.bank + f.heading + f.orientation.w))
  assert.ok(f.speed >= 0 && f.throttle >= 0 && f.throttle <= 1)
}
function run(seconds: number, part: Partial<Command> = {}) {
  const cmd = { ...neutral(), ...part }
  for (let i = 0; i < Math.round(seconds / DT) && !f.crash; i++) integrate(cmd)
}
function clear() {
  assert.equal(
    f.crash,
    '',
    `${f.plane.name} ${f.mode} ${strips[f.field].name} ${f.crash} at t=${num(f.time)}`,
  )
}
near(DT, 1 / 120)
near(rhoAt(0), 1.225)
assert.ok(rhoAt(4500) < rhoAt(0) * 0.66)
near(wrap(HALF + 1), 1 - HALF)
near(world.height(419, 13), world.height(419 + PERIOD, 13 - PERIOD))
assert.equal(world.hit(bridge.x, bridge.h, bridge.z, 1), 'Bridge deck')
assert.equal(world.hit(bridge.x, bridge.h + 50, bridge.z, 1), '')
assert.equal(world.hit(bridge.x, bridge.h - 28, bridge.z, 1), '')
for (const s of strips) near(world.height(s.x, s.z), s.alt)
assert.equal(stamp(59.999), '1:00.00')
assert.deepEqual(bestTimes([61.2, 64.9], 3), [61.2, 64.9, 0])
assert.deepEqual(bestTimes([61.2], 3), [61.2, 0, 0])
assert.deepEqual(bestTimes(undefined, 3), [0, 0, 0])
assert.deepEqual(bestTimes('oops', 3), [0, 0, 0])
assert.deepEqual(bestTimes([-4, NaN, '12'], 3), [0, 0, 12])
const free = []
const fields = []
for (const [craft, p] of FLEET.entries()) {
  const zero = coefficients(p, 0),
    normal = coefficients(p, 0.146),
    peak = coefficients(p, p.stall),
    stalled = coefficients(p, p.stall + 0.163)
  assert.ok(normal.cl > zero.cl && normal.cd > zero.cd && normal.cl < peak.cl && peak.cl > stalled.cl * 2)
  assert.ok(stalled.cd > peak.cd && coefficients(p, 0.146, 1).cd > normal.cd)
  assert.ok(stallSpeed(p, rhoAt(4000)) > stallSpeed(p) * 1.24)
  f.reset('free', craft)
  const initialHeight = f.pos.y
  run(60)
  clear()
  near(f.pos.y, initialHeight, 0.5)
  near(f.speed, p.cruise, 0.9)
  const cruise = num(f.speed)
  const turns = []
  for (const side of [-1, 1]) {
    f.reset('free', craft)
    run(2, { roll: side })
    clear()
    assert.ok(side * f.course > 0.3 && side * f.bank > p.bank * 0.95 && f.load > 1.68)
    turns.push({ bank: num(f.bank / DEG), course: num(f.course / DEG), load: num(f.load) })
    run(2)
    clear()
    near(f.bank, 0, 0.002)
  }
  near(turns[0].course, -turns[1].course, 0.005)
  f.reset('free', craft)
  run(9, { throttle: 0 })
  clear()
  assert.ok(f.speed < p.cruise && f.vel.y < 0)
  f.reset('free', craft)
  run(10, { throttle: 1 })
  clear()
  assert.ok(f.vel.y > 2)
  f.reset('free', craft)
  const pull = { ...neutral(), pitch: 1, throttle: 0 }
  while (f.time < 20 && !f.stall && !f.crash) integrate(pull)
  clear()
  assert.ok(f.stall && f.stallCount === 1)
  const stall = { time: num(f.time), v: num(f.speed), alt: num(f.pos.y) }
  let loss = 0
  const recover = { ...neutral(), throttle: 1 }
  while (f.time < stall.time + 8) {
    integrate(recover)
    clear()
    loss = Math.max(loss, stall.alt - f.pos.y)
  }
  assert.ok(!f.stall && f.stallCount === 1 && f.speed > f.stallLimit * 1.32 && f.vel.y > 0)
  free.push({
    plane: p.name,
    cruise,
    turns,
    stall,
    altitudeLost: num(loss),
    recoverySpeed: num(f.speed),
    recoveryVy: num(f.vel.y),
  })
  f.reset('free', craft)
  run(15, { pitch: -1 })
  assert.equal(f.crash, 'Water contact')
  f.reset('free', craft)
  clear()
  // The angle of the descent and bank at contact matter independently.
  f.reset('approach', craft)
  f.pos.set(0, strips[0].alt + p.gear + 0.012, 488)
  f.vel.y = -8
  run(DT)
  assert.equal(f.crash, 'Hard landing')
  f.reset('approach', craft)
  f.pos.set(0, strips[0].alt + p.gear + 0.006, 483)
  f.bank = 0.316
  f.vel.y = -2
  run(DT)
  assert.ok(['Unstable approach', 'Wing strike'].includes(f.crash))
  f.reset('takeoff', craft)
  run(3.2, { throttle: 0.62 })
  run(0.72, { yaw: 0.7 })
  clear()
  assert.ok(f.ground && f.course > 0.1)
  for (const [field, s] of strips.entries()) {
    f.reset('takeoff', craft, field)
    const input = { ...neutral(), throttle: 1 }
    const start = toStrip(s, f.pos.x, f.pos.z).v
    while (f.time < 20 && f.ground && !f.crash) integrate(input)
    clear()
    assert.ok(!f.ground)
    const distance = start - toStrip(s, f.pos.x, f.pos.z).v
    const takeoff = { s: num(f.time), m: num(distance), v: num(f.speed) }
    assert.ok(distance > 30 && distance < s.length - 200)
    run(45, { throttle: 1 })
    clear()
    assert.ok(!f.ground && f.agl > 25 && Number(f.stallCount) === 0)
    f.reset('approach', craft, field)
    const neutralStick = neutral()
    while (f.time < 76 && !f.ground && !f.crash) integrate(neutralStick)
    clear()
    assert.ok(f.landed && f.ground && f.landingRate > 0 && f.landingRate < 3.1)
    const touchdown = {
      s: num(f.time),
      v: num(f.speed),
      sinkMps: num(f.landingRate),
      offset: num(f.landingOffset),
    }
    const landing = toStrip(s, f.pos.x, f.pos.z).v
    run(10, { brake: true })
    clear()
    near(f.speed, 0, 0.04)
    const stop = toStrip(s, f.pos.x, f.pos.z).v
    assert.ok(stop > -s.length / 2 && stop < landing && f.landed)
    const rollout = landing - stop
    // The prop aircraft keep their original touchdown and rollout behaviour.
    if (field === 0 && p.vector === 0)
      near(rollout, p.name === 'Swift S4' ? 192.5765 : 103.7292, 0.01)
    fields.push({ plane: p.name, airstrip: s.name, takeoff, touchdown, rolloutM: num(rollout) })
  }
}
report.freeFlight = free
report.runways = fields
// Afterburner gives the jet a clearly higher level speed than dry cruise.
const jet = FLEET.findIndex((p) => p.vector > 0)
assert.ok(jet >= 0, 'a high-alpha aircraft exists')
const jetSpec = FLEET[jet]
f.reset('free', jet)
run(22, { throttle: 1 })
clear()
assert.ok(f.burner > 0.95 && f.speed > jetSpec.cruise * 1.25)

// Cobra: hold stunt + full back + full throttle from cruise.
f.reset('free', jet)
const hoist = { ...neutral(), pitch: 1, throttle: 1, stunt: true }
let peakPitch = -1,
  peakAlpha = 0,
  held = 0
const startAlt = f.pos.y
while (held < 1.6 && !f.crash) {
  integrate(hoist)
  held += DT
  peakPitch = Math.max(peakPitch, f.pitch)
  peakAlpha = Math.max(peakAlpha, f.alpha)
}
clear()
assert.ok(f.highAlpha, 'still in high-alpha while held')
assert.ok(peakPitch >= 75 * DEG, `pitch ${peakPitch / DEG}`)
assert.ok(peakAlpha > jetSpec.stall + 0.5)
assert.ok(Math.abs(f.pos.y - startAlt) < 150)
assert.ok(f.speed < jetSpec.cruise * 0.8, 'cobra bleeds speed')
const release = { ...neutral(), throttle: 1 }
let maxLoad = 0,
  maxAlphaStep = 0
for (let i = 0; i < 6 / DT && !f.crash; i++) {
  const before = f.alpha
  integrate(release)
  maxAlphaStep = Math.max(maxAlphaStep, Math.abs(f.alpha - before))
  maxLoad = Math.max(maxLoad, f.load)
  if (!f.highAlpha && !f.stall && f.protection <= 0 && f.alpha < jetSpec.stall && i > 20) break
}
clear()
assert.ok(!f.highAlpha && !f.stall && f.alpha < jetSpec.stall)
assert.ok(f.speed > f.stallLimit)
assert.ok(maxAlphaStep < 0.12, `release alpha step ${maxAlphaStep}`)
assert.ok(maxLoad < 5, `release load ${maxLoad}`)

// Re-enter, then exit by easing the pull while the stunt control stays held.
run(0.5, { pitch: 1, throttle: 1, stunt: true })
clear()
assert.ok(f.highAlpha, 're-entered high-alpha')
run(0.6, { throttle: 1, stunt: true })
assert.ok(!f.highAlpha, 'easing the pull exits high-alpha')
run(5, { throttle: 1 })
clear()
assert.ok(!f.highAlpha && !f.stall)

// Without the stunt control, full back at full power is a normal climb.
f.reset('free', jet)
const pull = { ...neutral(), pitch: 1, throttle: 1 }
let plainPeak = -1
for (let t = 0; t < 2 && !f.crash; t += DT) {
  integrate(pull)
  assert.ok(!f.highAlpha, 'no accidental cobra')
  plainPeak = Math.max(plainPeak, f.pitch)
}
clear()
assert.ok(plainPeak < 60 * DEG)
// Schedule the same input changes at specific simulation ticks. Rendering
// can call step with no tick, one tick or multiple ticks per callback.
const atRate = (hz: number) => {
  const clock = new FixedClock()
  let ticks = 0
  f.reset('free')
  const c = neutral()
  for (let frame = 0; frame < hz * 30; frame++) {
    const alpha = clock.step(1 / hz, () => {
      c.roll = ticks < 240 ? 0.62 : ticks < 600 ? -0.38 : 0
      c.pitch = ticks < 360 ? 0.28 : ticks < 590 ? -0.18 : 0
      c.power = ticks < 90 ? 0.21 : ticks < 180 ? -0.21 : 0
      c.yaw = ticks >= 212 && ticks < 232 ? 0.36 : 0
      integrate(c)
      ticks++
    })
    assert.ok(alpha >= 0 && alpha <= 1)
  }
  clear()
  return { ticks, pos: f.pos.toArray(), vel: f.vel.toArray(), orientation: f.orientation.toArray() }
}
const baseline = atRate(60),
  rates = [12, 24, 30, 50, 60, 75, 90, 120, 144, 165, 240]
for (const rate of rates) assert.deepEqual(atRate(rate), baseline)
assert.equal(baseline.ticks, 3600)
const clock = new FixedClock()
let ticks = 0
clock.step(5, () => ticks++)
assert.equal(ticks, 12)
clock.step(-1, () => ticks++)
assert.equal(ticks, 12)
report.timeStep = { identicalAtHz: rates, baseline, longPauseTicks: ticks }
f.reset('free')
f.pos.z = -HALF + 0.12
f.sync()
run(DT)
clear()
assert.ok(f.pos.z > HALF - 1 && f.pos.distanceTo(f.previous) < 0.9)
// A gate crossing is tested on the swept segment between step endpoints.
const course = new Course()
f.reset('course')
const c = neutral()
while (!course.index && f.time < 14) {
  integrate(c)
  course.tick(f)
}
assert.equal(course.index, 1)
const t = course.elapsed(f)
course.retry(f)
near(course.elapsed(f), t + 5)
assert.equal(f.pos.distanceTo(GATES[0].pos), 0)
report.gateCenterClearances = GATES.map((g) => {
  const p = g.pos,
    clearance = p.y - Math.max(world.height(p.x, p.z), 0)
  assert.ok(clearance > 0)
  return num(clearance)
})
const random = rng(27154)
for (let i = 0; i < 28; i++) {
  f.reset('free', i % FLEET.length)
  for (let k = 0; k < 53 && !f.crash; k++) {
    run(0.85, {
      roll: random() * 2 - 1,
      pitch: random() * 1.8 - 0.81,
      yaw: random() * 0.4 - 0.2,
      throttle: random(),
    })
  }
}
assert.ok(error < 1e-12)
report.ticksChecked = steps
report.maxQuaternionNormError = error
mkdirSync('verification', { recursive: true })
writeFileSync('verification/physics.json', JSON.stringify(report, null, 2) + '\n')
console.log(
  `PASS ${steps} ticks · ${rates.length} equivalent frame rates · ${fields.length} takeoffs and landings`,
)
console.log({ maxQuaternionNormError: error, free, fields })
