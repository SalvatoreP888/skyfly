import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import RAPIER from '@dimforge/rapier3d-compat'
import { City } from '../../game/sim/city'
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
