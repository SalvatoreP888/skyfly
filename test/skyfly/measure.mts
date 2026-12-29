// Repeatable measures from the research notes, all sampled at the simulation tick.
// The extreme-speed starting poses are deliberate collision stress tests.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import RAPIER from '@dimforge/rapier3d-compat'
import { City, starts } from '../../game/sim/city'
import { Flight, DT, neutral, modes, type Controls } from '../../game/sim/flight'
import { handlingModes } from '../../game/sim/momentum'
import { stand } from '../../game/sim/collision'
import type { Pilot } from '../../game/sim/hammer'
import { bones, offsets, parents } from '../../game/sim/pose'
import { measureReversal } from './reversal'

await RAPIER.init()
const city = new City()
const tick = (flight: Flight, c: Partial<Controls> = {}, n = 1) => {
  const cmd = { ...neutral(), ...c }
  for (let i = 0; i < n; i++) flight.tick(cmd)
}
const seconds = (s: number) => Math.round(s / DT)
const digits = (n: number, d = 2) => {
  assert.ok(Number.isFinite(n))
  return Number(n.toFixed(d))
}
function maneuvers(tier: number) {
  const f = new Flight(city, 'assisted')
  const start = () => {
    f.spawn(3)
    f.p.y = tier === 2 ? 35000 : 800
    f.yaw = f.pitch = 0
    tick(f, { mode: tier, forward: 1 }, seconds(4))
  }
  const turns = [90, 180].map((angle) => {
    start()
    const entry = f.speed
    let slowest = entry,
      aligned = Infinity
    for (let i = 0; i < seconds(3.5); i++) {
      tick(f, { yaw: i ? 0 : (angle * Math.PI) / 180, forward: 1 })
      slowest = Math.min(slowest, f.speed)
      if (f.v.angleTo(f.aim) < Math.PI / 36) aligned = Math.min(aligned, (i + 1) * DT)
    }
    return {
      degrees: angle,
      entryMps: digits(entry),
      minimumMps: digits(slowest),
      withinFiveDegreesS: digits(aligned),
    }
  })
  const stop = [false, true].map((brake) => {
    start()
    const position = f.p.clone()
    let steps = 0
    while (f.speed > 1 && steps++ < seconds(6)) tick(f, { brake })
    assert.ok(f.speed <= 1)
    return {
      intent: brake ? 'brake' : 'release',
      distanceM: digits(position.distanceTo(f.p)),
      timeS: digits(steps * DT),
    }
  })
  f.dispose()
  return { mode: modes[tier], turns, stop }
}
function restart(index: number) {
  const f = new Flight(city, 'assisted')
  f.spawn(index)
  let peak = 0,
    gap = 0
  const pose = f.body.pose
  for (let i = 0; i < seconds(10); i++) {
    tick(f, { cut: i === 0 })
    peak = Math.max(peak, (pose.handL.q.angleTo(pose.foreL.q) * 180) / Math.PI)
    for (const b of bones) {
      const parent = parents[b]
      if (!parent) continue
      const expected = offsets[b].clone().applyQuaternion(pose[parent].q).add(pose[parent].p)
      gap = Math.max(gap, expected.distanceTo(pose[b].p))
    }
  }
  const hip = pose.hip.p.clone()
  tick(f, { cut: true })
  const displacement = hip.distanceTo(pose.hip.p)
  f.dispose()
  return {
    start: starts[index].name,
    peakLeftWristDeg: digits(peak),
    maxJointGapMm: digits(1000 * gap),
    restartHipMovementMm: digits(1000 * displacement),
  }
}
function nearRoad() {
  const f = new Flight(city, 'assisted')
  const rows = [1.2, 1.22, 1.24, 2].map((height) => {
    f.spawn(1)
    f.p.y = height
    f.v.z = -200
    f.phase = 'fly'
    f.body.reset(f)
    tick(f, { cut: true })
    return { hipHeightM: height, speedAfterOneTickMps: digits(f.speed) }
  })
  f.dispose()
  return rows
}

function coastByPose() {
  const f = new Flight(city, 'assisted')
  const rows = [false, true].map((streamlined) => {
    f.spawn(3)
    f.p.set(0, 800, 1000)
    f.yaw = f.pitch = 0
    f.body.reset(f)
    tick(f, { forward: streamlined ? 1 : 0 }, seconds(4))
    // Both cuts have identical launch speed, height and air density.
    f.v.set(0, 0, -200)
    tick(f, { cut: true })
    tick(f, {}, seconds(0.25) - 1)
    const after250 = f.speed
    tick(f, {}, seconds(0.25))
    return {
      pose: streamlined ? 'streamlined' : 'upright',
      speedAfter250msMps: digits(after250),
      speedAfter500msMps: digits(f.speed),
    }
  })
  f.dispose()
  return rows
}

function shutdowns() {
  const f = new Flight(city, 'assisted')
  const rows = []
  for (const index of [0, 1, 2, 3]) {
    for (const setup of ['drop', 'lateral', 'dash', 'turn', 'climb']) {
      f.spawn(index)
      if (setup !== 'drop' && !f.powered) f.ignite()
      let hits = 0
      f.cue = (event) => {
        if (event === 'slam' || event === 'splash') hits++
      }
      if (setup === 'lateral') {
        tick(f, {}, 121)
        tick(f, { side: 1 }, 34)
      }
      if (setup === 'turn') tick(f, { forward: 1, side: 0.7 }, 245)
      if (setup === 'dash') tick(f, { forward: 1, boost: true }, 245)
      if (setup === 'climb') tick(f, { rise: true }, 300)
      let peak = 0,
        settled = 0,
        gap = 0
      const pose = f.body.pose
      for (let t = 0; t < (index === 3 ? 1100 : 740); t++) {
        tick(f, { cut: t === 0 })
        assert.equal(f.phase, 'off')
        assert.equal(f.thrust, 0)
        const wrist = Math.max(pose.handL.q.angleTo(pose.foreL.q), pose.handR.q.angleTo(pose.foreR.q))
        peak = Math.max(peak, wrist)
        if ((t + 1) * DT >= 0.065) settled = Math.max(settled, wrist)
        for (const b of bones) {
          const parent = parents[b]
          if (!parent) continue
          const expected = offsets[b].clone().applyQuaternion(pose[parent].q).add(pose[parent].p)
          gap = Math.max(gap, expected.distanceTo(pose[b].p))
        }
      }
      rows.push({
        start: starts[index].name,
        setup,
        impactCues: hits,
        peakWristDeg: digits((peak * 180) / Math.PI),
        peakWristAfter65msDeg: digits((settled * 180) / Math.PI),
        maxJointGapMm: digits(gap * 1000),
      })
    }
  }
  f.dispose()
  return rows
}

function bridge(tier: number) {
  const f = new Flight(city, 'assisted')
  f.spawn(2)
  const begin = f.time
  while (f.p.z > 1584 && f.time - begin < 25) tick(f, { forward: 1, mode: tier })
  assert.ok(f.p.z <= 1584)
  const row = {
    mode: modes[tier],
    bridgeTimeS: digits(f.time - begin),
    clearanceToDeckM: digits(40 - f.p.y - stand),
  }
  f.dispose()
  return row
}

function ascent() {
  const f = new Flight(city, 'assisted')
  f.spawn(0)
  f.ignite()
  const start = f.time
  while (f.p.y < 85000 && f.time - start < 65) tick(f, { mode: 2, rise: true })
  assert.ok(f.p.y >= 85000)
  const climb = f.time - start
  tick(f, { rise: true }, seconds(15))
  const top = f.time
  let peak = 0
  while (f.powered && f.time - top < 65) {
    tick(f, { sink: true })
    peak = Math.max(peak, 0.5 * 1.225 * f.density * f.speed * f.speed)
  }
  assert.equal(f.phase, 'walk')
  const row = {
    climbTo85KmS: digits(climb),
    returnToRoofS: digits(f.time - top),
    peakDescentKPa: digits(peak / 1000),
  }
  f.dispose()
  return row
}
const results = {
  tickHz: 1 / DT,
  towerParts: city.towers.length,
  handling: [0, 1, 2].map(maneuvers),
  unpowered: [0, 1, 2].map(restart),
  roadCutAt200Mps: nearRoad(),
  poseCutAt200Mps: coastByPose(),
  shutdowns: shutdowns(),
  eastRiver: [0, 1].map(bridge),
  vertical: ascent(),
}
mkdirSync('verification', { recursive: true })
writeFileSync('verification/skyfly-measures.json', JSON.stringify(results, null, 2) + '\n')
console.log(results)

// Keep the original assisted benchmarks available for comparison.
function momentum(pilot: Pilot) {
  const f = new Flight(city)
  const coast = [0, 1, 2].map((tier) => {
    f.spawn(3, pilot)
    f.p.y = tier === 2 ? 35000 : 810
    f.yaw = f.pitch = 0
    tick(f, { mode: tier, forward: 1 }, seconds(4))
    const p = f.p.clone()
    const entryMps = digits(f.speed)
    tick(f, { yaw: (2 * Math.PI) / 3 })
    tick(f, {}, seconds(1) - 1)
    assert.ok(f.coasting && Math.abs(f.v.x) < 0.001)
    const data = {
      mode: modes[tier],
      entryMps,
      afterOneSecondMps: digits(f.speed),
      forwardM: digits(p.z - f.p.z),
      lateralM: digits(f.p.x - p.x),
      dropM: digits(p.y - f.p.y),
    }
    p.copy(f.p)
    let steps = 0
    while (f.speed > 1 && steps < seconds(6)) {
      tick(f, { brake: steps < seconds(0.125) })
      steps++
    }
    assert.ok(f.speed <= 1)
    return { ...data, brakeTapStopM: digits(p.distanceTo(f.p)), brakeTapStopS: digits(steps * DT) }
  })
  const loops = [-1, 1].map((direction) => {
    f.spawn(3, pilot)
    f.p.y = 1400
    f.yaw = f.pitch = 0
    tick(f, { forward: 1 }, seconds(2))
    const p = f.p.clone()
    let min = f.speed,
      max = f.speed
    for (let i = 0; i < seconds(5); i++) {
      tick(f, { pitch: (direction * 2 * Math.PI) / seconds(5), forward: 1 })
      min = Math.min(min, f.speed)
      max = Math.max(max, f.speed)
    }
    return {
      pitchDegrees: direction * 360,
      minimumMps: digits(min),
      maximumMps: digits(max),
      endpointErrorM: digits(p.distanceTo(f.p)),
    }
  })
  f.dispose()
  return { pilot, coast, loops }
}
const freeResults = {
  tickHz: 1 / DT,
  yawAfterReleaseDegrees: 120,
  brakePulseSeconds: 0.125,
  loopSeconds: 5,
  pilots: [momentum('atlas'), momentum('dhor')],
}
writeFileSync('verification/skyfly-momentum.json', JSON.stringify(freeResults, null, 2) + '\n')

// Rotate the thrust command while the throttle stays open. Resolve the
// remaining velocity against the original three axes in the world.
const crossThrust = handlingModes.flatMap((handling) =>
  (['atlas', 'dhor'] as const).map((pilot) => {
    const f = new Flight(city, handling)
    f.spawn(3, pilot)
    f.p.y = 810
    f.yaw = f.pitch = f.bodyYaw = 0
    if (f.acro) f.attitude.reset(f)
    tick(f, { forward: 1 }, seconds(2))
    const entryForwardMps = digits(-f.v.z)
    tick(f, { forward: 1, yaw: Math.PI / 2 })
    tick(f, { forward: 1 }, seconds(0.5) - 1)
    assert.ok(f.powered && f.v.x > 0)
    const row = {
      pilot,
      handling,
      entryForwardMps,
      forwardMps: digits(-f.v.z),
      rightMps: digits(f.v.x),
      downMps: digits(-f.v.y),
    }
    f.dispose()
    return row
  }),
)
writeFileSync(
  'verification/skyfly-handling.json',
  JSON.stringify(
    {
      tickHz: 1 / DT,
      initialWorldHeightM: 810,
      secondsBeforeTurn: 2,
      yawDegrees: 90,
      secondsAfterTurn: 0.5,
      crossThrust,
    },
    null,
    2,
  ) + '\n',
)

// Approach a right turn at Street speed and vary pressure without changing
// the heading. Measure the original travel and the new sideways component.
const throttle = (['atlas', 'dhor'] as const).map((pilot) => {
  const f = new Flight(city, 'momentum')
  function setup() {
    f.spawn(3, pilot)
    f.p.y = 810
    f.yaw = f.pitch = f.bodyYaw = 0
    tick(f)
  }
  const rows = [0, 0.02, 0.1, 0.25, 0.5, 0.75, 1].map((forward) => {
    setup()
    tick(f, { forward }, seconds(0.2))
    const startMps = digits(-f.v.z)
    tick(f, { forward }, seconds(2.8))
    const steadyMps = digits(-f.v.z)
    setup()
    tick(f, { forward: 1 }, seconds(3))
    tick(f, { forward, yaw: Math.PI / 2 })
    tick(f, { forward }, seconds(0.5) - 1)
    return {
      forward,
      startMps,
      steadyMps,
      entryAxisMps: digits(-f.v.z),
      rightMps: digits(f.v.x),
      downMps: digits(-f.v.y),
    }
  })
  f.dispose()
  return { pilot, rows }
})
writeFileSync(
  'verification/skyfly-throttle.json',
  JSON.stringify(
    {
      tickHz: 1 / DT,
      handling: 'momentum',
      initialWorldHeightM: 810,
      accelerationSampleSeconds: 0.2,
      steadySampleSeconds: 3,
      secondsBeforeTurn: 3,
      yawDegrees: 90,
      secondsAfterTurn: 0.5,
      throttle,
    },
    null,
    2,
  ) + '\n',
)

const defaultFlight = new Flight(city)
const weight = {
  tickHz: 1 / DT,
  handling: defaultFlight.handling,
  forwardTicks: 260,
  forwardRightTicks: 48,
  forwardLeftTicks: 72,
  reversals: [measureReversal(defaultFlight, 'atlas'), measureReversal(defaultFlight, 'dhor')],
}
defaultFlight.dispose()
writeFileSync('verification/skyfly-weight.json', JSON.stringify(weight, null, 2) + '\n')
