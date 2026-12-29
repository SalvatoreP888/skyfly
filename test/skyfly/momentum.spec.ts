import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import RAPIER from '@dimforge/rapier3d-compat'
import { City, SEA } from '../../game/sim/city'
import { stand } from '../../game/sim/collision'
import { DT, Flight, neutral, edge, ceiling, type Controls } from '../../game/sim/flight'
import { Chase } from '../../game/view/camera'
import { hammerCenter } from '../../game/sim/hammer'
import { bones, offsets, parents } from '../../game/sim/pose'
import { TAU, wrap } from '../../game/sim/math'
import type { Pilot } from '../../game/sim/hammer'

await RAPIER.init()
const f = new Flight(new City())
after(() => f.dispose())
const tick = (intent: Partial<Controls> = {}, seconds = DT) => {
  const c = { ...neutral(), ...intent }
  for (let i = 0; i < Math.round(seconds / DT); i++) f.tick(c)
}
const start = (pilot: Pilot = 'atlas') => {
  f.setHandling('momentum')
  f.spawn(3, pilot)
  f.yaw = f.pitch = 0
  f.p.y = 810
  tick()
}
test('Momentum is the default and the automatic rooftop launch ends in a stable hover', () => {
  assert.equal(f.handling, 'momentum')
  f.ignite()
  tick({}, 2)
  assert.ok(f.speed < 0.1 && f.height > 8 && !f.coasting)
})

for (const pilot of ['atlas', 'dhor'] as const) {
  test(pilot + ' can feather a turn without full steering correction or reverse thrust', () => {
    let previous = 48,
      previousSide = -1,
      previousStart = -1
    for (const forward of [0, 0.02, 0.1, 0.25, 0.5, 0.75, 1]) {
      start(pilot)
      tick({ forward }, 0.2)
      assert.ok(f.speed > previousStart)
      previousStart = f.speed
      tick({ forward }, 2.8)
      assert.ok(Math.abs(f.speed - forward * 47) < 0.02)
      assert.ok(Math.abs(f.p.y - 810) < 0.001)
      start(pilot)
      tick({ forward: 1 }, 3)
      tick({ forward, yaw: Math.PI / 2 })
      tick({ forward }, 0.5 - DT)
      assert.ok(-f.v.z < previous && f.v.x > previousSide, JSON.stringify({ forward, velocity: f.v }))
      if (forward <= 0.02) assert.ok(-f.v.z > 45 && f.v.x < 1)
      previous = -f.v.z
      previousSide = f.v.x
    }
    start(pilot)
    tick({ forward: 1 }, 3)
    tick({ forward: 0.1 }, 0.5)
    assert.ok(f.speed > 46 && f.braking === 0)
  })

  test(pilot + ' trigger pressure varies climb rate and respects a rolled lift axis', () => {
    start(pilot)
    tick({ rise: true, lift: 0.25 }, 3)
    assert.ok(Math.abs(f.v.y - 6.5) < 0.02)
    start(pilot)
    f.setHandling('acro')
    tick({ roll: 1 }, Math.PI / 7.2)
    tick({}, 0.5)
    tick({ rise: true, lift: 0.5 }, 1)
    assert.ok(f.v.x > 11 && f.v.x < 14 && f.v.y < -8)
  })

  test(pilot + ' stays stretched along the glide under light cross-thrust', () => {
    for (const yaw of [Math.PI / 2, -Math.PI / 2, Math.PI]) {
      start(pilot)
      tick({ forward: 1 }, 3)
      const longAxis = f.v.clone()
      for (let i = 0; i < 60; i++) {
        tick({ forward: 0.1, yaw: i === 0 ? yaw : 0 })
        longAxis.set(0, 1, 0).applyQuaternion(f.body.pose.hip.q)
        assert.ok(longAxis.angleTo(f.v) < 0.2)
      }
      const { handL, handR } = f.body.pose
      assert.ok(handL.p.distanceTo(handR.p) > 1.32)
      assert.ok(f.thrust < 0.22 && f.glide > 0.95 && !f.coasting)
      const saved = f.saveApproach(3)
      tick({ forward: 1 }, 0.6)
      assert.equal(f.glide, 0)
      f.retry(saved)
      assert.equal(f.glide, saved.glide)
    }
  })

  test(pilot + ' can stay on the roof, launch low or brake during the automatic rise', () => {
    for (const kind of ['momentum', 'acro'] as const) {
      f.setHandling(kind)
      for (const action of [{ sink: true }, { brake: true }, { forward: -1 }]) {
        f.spawn(0, pilot)
        f.prepareLaunch()
        tick({}, 0.1)
        tick(action)
        tick({}, 0.6)
        assert.equal(f.phase, 'walk')
        assert.ok(f.height < 0.01 && !f.preparing)
      }
      f.spawn(0, pilot)
      f.prepareLaunch()
      tick({ forward: 1 }, 0.35)
      assert.ok(f.powered && f.v.z < -22 && Math.abs(f.v.y) < 1)
      assert.ok(f.height > 0.45 && f.height < 1)
      f.spawn(0, pilot)
      f.prepareLaunch()
      tick({}, 0.315)
      assert.ok(f.v.y > 9)
      tick({ brake: true }, 0.08)
      assert.ok(f.v.y < 5)
      tick({}, 1.6)
      assert.ok(f.powered && f.speed < 0.1 && f.height < 3)
    }
    f.setHandling('momentum')
  })

  test(pilot + ' can skim all the way down, skip off the river, then thrust out of the water', () => {
    f.spawn(2, pilot)
    f.yaw = 0
    f.p.y = SEA + stand + 2.25
    tick({ forward: 1 }, 1.95)
    f.v.y = -7
    tick({}, 0.2)
    assert.ok(f.height > 0 && f.height < 1, 'no invisible shelf above the waterline')
    assert.ok(f.v.y < -7 && f.coasting)
    for (let i = 0; i < 30 && f.v.y < 0; i++) tick()
    assert.equal(f.height, 0)
    assert.ok(f.v.y > 3 && f.v.y < 4 && f.powered)
    assert.ok(f.v.z < -41 && f.v.z > -44 && Math.abs(f.v.x) < 0.001)
    tick({}, 0.65)
    assert.ok(f.height > 1 && f.height < 1.45 && f.coasting)
    tick({ sink: true }, 1.6)
    assert.ok(f.powered && f.height < 0.001 && f.v.y === 0)
    tick({ rise: true }, 0.5)
    assert.ok(f.height > 4)
  })
  test(pilot + ' stays powerless on a hard dive or a fall into the water until restarted', () => {
    for (const falling of [false, true]) {
      f.spawn(2, pilot)
      f.p.y = SEA + stand + (falling ? 2 : 6)
      if (falling) f.phase = 'fall'
      f.v.y = falling ? -7 : -52
      f.body.reset(f)
      tick({}, 2)
      assert.equal(f.phase, 'off')
      assert.equal(f.crashed, !falling)
      assert.ok(f.overWater && f.height === 0 && f.thrust === 0)
      tick({ rise: true }, 0.15)
      assert.ok(f.powered && f.v.y > 10 && f.height > 1)
    }
  })
  test(pilot + ' can look over a shoulder under thrust and recenter through a roll without steering', () => {
    start(pilot)
    tick({ forward: 1 }, 2)
    const chase = new Chase()
    const fixed = new Chase()
    for (const camera of [chase, fixed]) {
      camera.reset(f)
      camera.update(f, DT, 0, f.time)
    }
    const original = f.v.clone().normalize()
    const heading = f.heading
    chase.glance.turn((2 * Math.PI) / 3, 0.17)
    const advance = (n: number) => {
      for (let i = 0; i < n; i++) {
        tick({ forward: 1, roll: 1 })
        chase.update(f, DT, 0, f.time)
        fixed.update(f, DT, 0, f.time)
      }
    }
    advance(32)
    assert.ok(chase.glance.active)
    assert.ok(chase.camera.quaternion.angleTo(fixed.camera.quaternion) > 2)
    assert.ok(chase.camera.position.distanceTo(fixed.camera.position) > 4)
    assert.ok(original.dot(f.v.clone().normalize()) > 0.99999)
    assert.equal(heading, f.heading)
    chase.glance.release()
    advance(60)
    assert.ok(!chase.glance.active)
    assert.ok(chase.camera.quaternion.angleTo(fixed.camera.quaternion) < 1e-6)
    assert.ok(chase.camera.position.distanceTo(fixed.camera.position) < 1e-6)
  })
  test(pilot + ' braces on planted boots, can skip the windup or cut it short', () => {
    f.spawn(0, pilot)
    const { bootR, bootL, hip, handR } = f.body.pose
    const l = bootL.p.clone(),
      r = bootR.p.clone(),
      y = hip.p.y
    const hammerY = () => hammerCenter.clone().applyQuaternion(handR.q).add(handR.p).y
    const h = hammerY()
    f.prepareLaunch()
    tick({}, 0.2)
    assert.ok(f.preparing && hip.p.y < y - 0.2)
    assert.ok(l.distanceTo(bootL.p) < 0.001 && r.distanceTo(bootR.p) < 0.001)
    if (f.dhor) assert.ok(hammerY() > h + 0.9)
    tick({ cut: true })
    tick({}, 0.42)
    assert.equal(f.phase, 'off')
    assert.ok(!f.preparing)
    f.spawn(0, pilot)
    f.prepareLaunch()
    tick({ forward: 1 })
    assert.ok(f.powered && !f.preparing)
    f.spawn(0, pilot)
    f.prepareLaunch()
    tick({}, 2)
    assert.ok(f.powered && f.height > 8 && f.speed < 0.1)
  })
  test(pilot + ' tumbles on a direct hit, stays in control on a graze and can opt out', () => {
    const approach = (speed: number) => {
      start(pilot)
      f.p.set(0, 115, 948)
      f.yaw = f.bodyYaw = -Math.PI / 2
      f.pitch = 0
      f.v.set(-speed, 0, 0)
      f.aim.copy(f.v).normalize()
      f.speed = f.horizontal = speed
      f.body.reset(f)
    }
    for (const speed of [47, 450, 2680]) {
      approach(speed)
      let gap = 0
      for (let i = 0; i < 80; i++) {
        tick({ forward: 1 })
        const pose = f.body.pose
        for (const b of bones) {
          const parent = parents[b]
          if (!parent) continue
          const anchor = offsets[b].clone().applyQuaternion(pose[parent].q).add(pose[parent].p)
          gap = Math.max(gap, pose[b].p.distanceTo(anchor))
        }
      }
      assert.ok(f.crashed && f.phase === 'off' && f.thrust === 0)
      assert.ok(gap < 0.004 && f.p.x > -13, 'joint gap ' + gap + ' at ' + speed)
      tick({ cut: true })
      assert.ok(f.powered && !f.crashed)
    }
    approach(5)
    f.p.x = -12.55
    f.v.z = -220
    assert.ok(!f.collision.hardImpact(f.p, f.v, DT, f.dhor))
    approach(300)
    f.tumbleOnImpact = false
    tick({ forward: 1 }, 0.3)
    assert.ok(f.powered && !f.crashed && f.p.x > -13)
    f.tumbleOnImpact = true
  })
  test(pilot + ' can look behind while coasting, save the drift and brake deliberately', () => {
    start(pilot)
    tick({ forward: 1 }, 3)
    const before = f.p.clone(),
      velocity = f.v.clone(),
      yaw = f.bodyYaw
    tick({ yaw: (2 * Math.PI) / 3 })
    tick({}, 1 - DT)
    assert.ok(f.coasting && f.speed > 45 && f.speed < velocity.length())
    assert.ok(before.z - f.p.z > 46 && before.y - f.p.y > 2.4 && before.y - f.p.y < 2.6)
    assert.ok(Math.abs(f.p.x - before.x) < 0.001 && f.aim.dot(f.v) < -20 && f.bodyYaw === yaw)
    const mark = f.saveApproach(3)
    tick({ brake: true }, 0.125)
    tick({}, 1.8)
    assert.ok(f.speed < 0.15 && !f.coasting && f.p.distanceTo(mark.p) < 12)
    f.retry(mark)
    assert.ok(f.coasting && f.v.equals(mark.v))
    tick({ forward: -1 }, 0.125)
    tick({}, 1.8)
    assert.ok(!f.coasting && f.speed < 0.15)
  })
  test(pilot + ' carries speed through a mode change and can push sideways without steering the view', () => {
    start(pilot)
    tick({ boost: true }, 3.8)
    assert.ok(f.speed > 445)
    tick({ forward: 1, mode: 0 }, 0.15)
    assert.ok(f.speed > 410 && f.limit === 47)
    tick({ side: 1 }, 0.38)
    assert.ok(f.heading === 0 && f.v.x > 12 && f.v.z < -380)
    tick({ rise: true }, 0.5)
    assert.ok(f.v.x > 10 && f.v.y > 14 && f.v.z < -320)
  })
  test(pilot + ' reverses by counterthrust, with no automatic U-turn', () => {
    start(pilot)
    tick({ forward: 1 }, 1.9)
    tick({ forward: 1, yaw: Math.PI })
    tick({ forward: 1 }, 0.2)
    assert.ok(f.v.z < -26)
    tick({ forward: 1 }, 2.15)
    assert.ok(f.v.z > 45)
  })
  test(
    pilot + ' pitch, gaze, torso and chase camera remain continuous through loops in both directions',
    () => {
      for (const sign of [1, -1]) {
        start(pilot)
        tick({ forward: 1 }, 2)
        const camera = new Chase()
        camera.reset(f)
        camera.update(f, 1, 0, f.time)
        const position = f.p.clone()
        const last = [camera.camera.quaternion, f.body.pose.hip.q, f.body.pose.head.q].map((q) => q.clone())
        const steps = 600
        for (let i = 1; i <= steps; i++) {
          tick({ forward: 1, pitch: (sign * TAU) / steps })
          camera.update(f, DT, 0, f.time)
          const now = [camera.camera.quaternion, f.body.pose.hip.q, f.body.pose.head.q]
          for (const [j, q] of now.entries()) {
            assert.ok(last[j].angleTo(q) < 0.025, 'discontinuity on joint ' + j + ' at step ' + i)
            last[j].copy(q)
          }
          if (i === steps / 2) assert.ok(f.v.z > 38 && f.aim.z > 0.999)
        }
        assert.ok(f.p.distanceTo(position) < 10 && Math.abs(f.pitch) < 0.001)
      }
    },
  )
  test(
    pilot + ' crosses the old limits without forced turns, then reverses a vertical climb in place',
    () => {
      start(pilot)
      f.p.z = -edge + 5
      tick({ forward: 1 }, 2)
      assert.ok(f.p.z < -edge - 60 && !f.returning && f.heading === 0)
      start(pilot)
      f.p.y = ceiling - 500
      const where = f.p.clone()
      tick({ mode: 2, rise: true }, 3)
      assert.ok(f.p.y > ceiling + 3500 && f.v.y > 2400)
      tick({ sink: true }, 6)
      assert.ok(f.v.y < -2400 && Math.abs(f.p.z - where.z) < 0.001 && Math.abs(f.p.x - where.x) < 0.001)
    },
  )
  test(pilot + ' can roll repeatedly, cut power in a roll and relight into the same drift', () => {
    start(pilot)
    tick({ forward: 1 }, 2)
    let count = 0
    f.cue = (msg) => {
      if (msg === 'roll') count++
    }
    tick({ roll: 1 }, 1.74)
    assert.equal(count, 3)
    tick({ cut: true })
    tick({ boost: true, roll: -1 }, 0.6)
    assert.equal(f.phase, 'off')
    assert.ok(f.thrust === 0 && f.roll === 0)
    const v = f.v.clone()
    tick({ cut: true })
    assert.ok(f.powered && f.coasting && f.v.distanceTo(v) < 0.3)
  })
}
test('pinning the hammer against a wall does not pull the elbow apart or launch the pilot', () => {
  for (const time of [0, 45.552, 81.50833333334427, 197.392, 372.008, 387.192]) {
    f.time = time
    f.spawn(3, 'dhor')
    f.yaw = f.bodyYaw = -Math.PI / 2
    f.pitch = 0
    f.p.set(0, 115, 948)
    f.v.set(-2680, 0, 0)
    f.speed = f.horizontal = f.v.length()
    f.aim.copy(f.v).normalize()
    f.body.reset(f)
    let gap = 0,
      peak = 0
    for (let i = 0; i < 36; i++) {
      tick({ forward: 1 })
      const pose = f.body.pose
      const elbow = offsets.foreR.clone().applyQuaternion(pose.armR.q).add(pose.armR.p)
      gap = Math.max(gap, elbow.distanceTo(pose.foreR.p))
      peak = Math.max(peak, f.speed)
    }
    assert.ok(f.crashed && gap < 0.002 && peak < 27, JSON.stringify({ time, gap, peak }))
  }
})
test('changing to Assisted while inverted preserves the aim vector, including on retry', () => {
  start()
  tick({ pitch: 2.4, yaw: 0.22, forward: 1 })
  const aim = f.aim.clone()
  const mark = f.saveApproach(3)
  f.setHandling('assisted')
  assert.ok(Math.abs(f.pitch) < Math.PI / 2 && f.aim.distanceTo(aim) < 0.0001)
  const yaw = f.yaw
  tick({ pitch: 0.75 }, 1)
  f.retry(mark)
  assert.ok(Math.abs(wrap(f.yaw - yaw)) < 0.00001 && aim.distanceTo(f.aim) < 0.00001)
  tick({}, 2.5)
  assert.ok(f.speed < 0.1 && !f.coasting)
})
