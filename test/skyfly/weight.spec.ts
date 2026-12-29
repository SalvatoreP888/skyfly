import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import RAPIER from '@dimforge/rapier3d-compat'
import { Box3, DataTexture, Line3, Quaternion, Vector3 } from 'three'
import { City } from '../../game/sim/city'
import { DT, Flight, neutral, type Controls } from '../../game/sim/flight'
import { hammerCenter, hammerHalf } from '../../game/sim/hammer'
import { handlingModes } from '../../game/sim/momentum'
import { bones, parents, offsets, type Joint, type Pose } from '../../game/sim/pose'
import { Chase } from '../../game/view/camera'
import { Trails } from '../../game/view/trails'
import { measureReversal, straight } from './reversal'

await RAPIER.init()
const f = new Flight(new City())
after(() => f.dispose())
const step = (ticks: number, c: Partial<Controls>) => {
  const input = { ...neutral(), ...c }
  for (let i = 0; i < ticks; i++) f.tick(input)
}
const pose = f.body.pose

test('new pilots start in Momentum and Atlas turns his shoulders before his hips and boots', () => {
  assert.equal(f.handling, 'momentum')
  const { afterSwitchMs: t, peakChestToHipDegrees } = measureReversal(f, 'atlas')
  assert.equal(f.handling, 'momentum')
  assert.ok(t.chestPointsLeft && t.hipsPointLeft && t.bootsSwingRight && t.velocityTurnsLeft)
  assert.ok(t.chestPointsLeft < t.velocityTurnsLeft)
  assert.ok(t.hipsPointLeft - t.chestPointsLeft > 70 && t.hipsPointLeft < 365)
  assert.ok(t.bootsSwingRight - t.chestPointsLeft > 70 && t.bootsSwingRight < 420)
  assert.ok(peakChestToHipDegrees > 7 && peakChestToHipDegrees < 24)
})

test('Dhor gathers the hammer, straightens the elbow and is pulled through a reversal', () => {
  const { afterSwitchMs: t, hammerSweepM, elbowFlexionDegrees: bend } = measureReversal(f, 'dhor')
  assert.equal(f.handling, 'momentum')
  assert.ok(hammerSweepM && hammerSweepM > 1.6 && hammerSweepM < 2.6)
  assert.ok(bend && bend.folded > 42 && bend.extended < 14 && bend.extended > 2)
  assert.ok(t.hammerCrossesLeft && t.wristCrossesLeft && t.hipsPointLeft && t.velocityTurnsLeft)
  assert.ok(t.hammerCrossesLeft + 75 < t.wristCrossesLeft)
  assert.ok(t.hammerCrossesLeft + 65 < t.velocityTurnsLeft && t.velocityTurnsLeft < t.hipsPointLeft)
  assert.ok(t.hipsPointLeft - t.hammerCrossesLeft > 135 && t.hipsPointLeft < 480)
})

test('the whole hammer stays in the chase view during reversals, sideways bursts and rolls in open air', () => {
  const corners = []
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      for (const z of [-1, 1]) corners.push(new Vector3(x, y, z).multiply(hammerHalf).add(hammerCenter))
  const cameras = [1280 / 720, 390 / 844, 360 / 900, 320 / 568, 1].flatMap((aspect) =>
    [false, true].map((reduced) => {
      const chase = new Chase()
      chase.camera.aspect = aspect
      chase.reduced = reduced
      return chase
    }),
  )
  const point = new Vector3()
  for (const move of ['reversal', 'lateral', 'corkscrew']) {
    straight(f, 'dhor')
    for (const chase of cameras) {
      chase.reset(f)
      chase.update(f, 1, 0, f.time)
    }
    for (let i = 0; i < 288; i++) {
      const side = i % 120 < 60 ? 1 : -1
      const twist = move === 'corkscrew'
      step(1, {
        side,
        forward: move === 'lateral' ? 0 : 1,
        yaw: twist ? side * 0.014 : 0,
        pitch: twist ? 0.021 : 0,
        roll: twist && i % 94 === 1 ? 1 : 0,
      })
      for (const chase of cameras) {
        chase.update(f, DT, 0, f.time)
        for (const corner of corners) {
          point.copy(corner).applyQuaternion(pose.handR.q).add(pose.handR.p).project(chase.camera)
          if (!(Math.abs(point.x) < 0.995 && Math.abs(point.y) < 0.995 && point.z > 0 && point.z < 1))
            assert.fail(
              `${move} tick ${i}, aspect ${chase.camera.aspect}, reduced ${chase.reduced}: ${point.toArray()}`,
            )
        }
      }
    }
  }
})

test('outside hand opens and inside knee tucks on both sides, then the legs settle', () => {
  for (const sign of [-1, 1]) {
    straight(f, 'atlas')
    step(10, { forward: 1, side: sign })
    const { lead, hips, trail } = f.inertia
    assert.ok(lead.x * sign > 0.7 && hips.x * sign > 0.23 && trail.x * sign < 0.16)
    const near = sign === 1 ? 'R' : 'L'
    const far = sign === 1 ? 'L' : 'R'
    const inside = pose[`hand${near}`].p
    const outside = pose[`hand${far}`].p
    assert.ok(Math.abs(outside.x - f.p.x) > Math.abs(inside.x - f.p.x) + 0.22)
    step(16, { forward: 1, side: sign })
    const knee = (id: 'L' | 'R') => pose[`thigh${id}`].q.angleTo(pose[`shin${id}`].q)
    assert.ok(knee(near) > knee(far) + 0.22)
    step(260, { forward: 1 })
    assert.ok(Math.abs(lead.x) + Math.abs(hips.x) + Math.abs(trail.x) < 0.1)
    assert.ok(f.inertia.shift.length() < 0.01)
  }
})

test('climbing and diving load the shoulder, belt and boots in sequence', () => {
  for (const pilot of ['atlas', 'dhor'] as const) {
    straight(f, pilot)
    step(45, { forward: 1, rise: true })
    const { lead, hips, trail } = f.inertia
    assert.ok(lead.y > 0.1 && hips.y > 0.2 && trail.y > 0.3)
    let opposite = 0
    for (let i = 0; i < 38; i++) {
      step(1, { forward: 1, sink: true })
      if (lead.y < -0.22 && trail.y > 0.2) opposite++
    }
    assert.ok(opposite >= 4)
    assert.ok(hips.y < -0.45)
  }
})

test('the lead braking palm turns first and the second catches it without a wrist flip', () => {
  straight(f, 'atlas')
  const palm = (s: number) =>
    new Vector3(-s, 0, 0).applyQuaternion(s < 0 ? pose.handL.q : pose.handR.q).dot(f.aim)
  step(14, { brake: true })
  assert.ok(palm(1) > palm(-1) + 0.2)
  assert.ok(pose.handL.p.z > pose.handR.p.z + 0.16)
  step(20, { brake: true })
  assert.ok(palm(1) > 0.95 && palm(-1) > 0.95)
  assert.ok(f.speed < 10)
})

test('a saved mid-swing approach restores the line of pull, velocity and spring rates', () => {
  straight(f, 'dhor')
  step(24, { forward: 1, side: 1 })
  step(10, { forward: 1, side: -1 })
  const mark = f.saveApproach(3)
  assert.ok(mark.hammer.draw > mark.hammer.load && mark.hammer.heading.x < mark.hammer.tow.x)
  const advance = () => {
    step(13, { forward: 1, side: -1 })
    return [
      f.v,
      f.hammer.heading,
      f.hammer.tow,
      f.inertia.lead,
      f.inertia.hips,
      f.inertia.trail,
      f.inertia.shift,
    ].map((v) => v.clone())
  }
  const expected = advance()
  step(70, { forward: 1, side: 1 })
  f.retry(mark)
  assert.deepEqual(f.hammer.save(), mark.hammer)
  advance().forEach((v, i) => assert.ok(v.distanceTo(expected[i]) < 1e-7))
})

test('releasing a swing stops steering and power loss clears every stored load', () => {
  straight(f, 'dhor')
  step(13, { forward: 1, side: 1 })
  assert.ok(f.hammer.draw > 0.3 && f.hammer.load > 0.3)
  const v = f.v.clone()
  step(14, {})
  assert.ok(f.coasting && f.v.x <= v.x && Math.abs(f.v.x / f.v.z - v.x / v.z) < 1e-6)
  step(1, { cut: true })
  assert.equal(f.phase, 'off')
  assert.equal(f.hammer.load + f.hammer.tension + f.hammer.draw + f.inertia.impact, 0)
  assert.equal(f.inertia.shift.length() + f.inertia.lead.length() + f.inertia.trail.length(), 0)
  step(40, { yaw: DT, forward: 1 })
  step(1, { cut: true })
  assert.ok(f.powered && f.coasting)
  assert.equal(f.hammer.tension, 0)
  assert.ok(f.inertia.shift.length() < 0.01)
  step(1, { forward: 1 })
  assert.ok(f.hammer.heading.dot(f.aim) > 0.999 && f.hammer.tow.dot(f.aim) > 0.999)
})

const local = (p: Pose, b: Joint) => p[parents[b]!].q.clone().invert().multiply(p[b].q)
test('compound banks, rolls and braking keep the helmet clear and joints connected', () => {
  const hammer = new Box3(hammerHalf.clone().negate(), hammerHalf)
  const helmet = new Vector3(),
    point = new Vector3(),
    line = new Line3()
  const tip = new Vector3(),
    q = new Quaternion()
  for (const mode of handlingModes)
    for (const pilot of ['atlas', 'dhor'] as const) {
      f.setHandling(mode)
      straight(f, pilot)
      for (let i = 0; i < 430; i++) {
        const sign = i % 92 < 46 ? 1 : -1
        const brake = i % 77 > 57
        step(1, {
          forward: brake ? 0 : 1,
          side: sign,
          brake,
          yaw: 0.023 * sign,
          pitch: i % 146 < 73 ? 0.016 : -0.016,
          roll: i % 108 === 37 ? sign : 0,
        })
        helmet.set(0, 0.148, -0.01).applyQuaternion(pose.head.q).add(pose.head.p)
        for (const id of ['L', 'R'] as const) {
          const hand = pose[`hand${id}`]
          line.set(pose[`arm${id}`].p, pose[`fore${id}`].p)
          assert.ok(line.closestPointToPoint(helmet, true, point).distanceTo(helmet) > 0.241)
          line.set(pose[`fore${id}`].p, hand.p)
          assert.ok(line.closestPointToPoint(helmet, true, point).distanceTo(helmet) > 0.237)
          if (id === 'R' && f.dhor) {
            tip.subVectors(helmet, hand.p).applyQuaternion(q.copy(hand.q).invert()).sub(hammerCenter)
            assert.ok(hammer.distanceToPoint(tip) > 0.19)
          }
          if (!f.dhor) {
            const joint = ('hand' + id) as Joint
            assert.ok(local(pose, joint).angleTo(local(f.body.last, joint)) <= 15 * DT + 1e-6)
          }
        }
        assert.ok(local(pose, 'head').angleTo(local(f.body.last, 'head')) < 10 * DT)
        for (const b of bones) {
          const parent = parents[b]
          if (!parent) continue
          const anchor = point.copy(offsets[b]).applyQuaternion(pose[parent].q).add(pose[parent].p)
          assert.ok(anchor.distanceTo(pose[b].p) < 1e-6)
        }
      }
    }
  f.setHandling('momentum')
})

test('the hammer trail follows the mallet through a fast turn and disappears on release', () => {
  straight(f, 'dhor')
  const trail = new Trails(
    { grain: { value: new DataTexture() }, night: { value: 0 }, clock: { value: 0 } },
    'hammer',
  )
  const run = (ticks: number, side: number) => {
    for (let i = 0; i < ticks; i++) {
      step(1, { forward: 1, side })
      trail.sample(f)
    }
    trail.update(f, true)
  }
  run(30, 0)
  assert.ok(!trail.mesh.visible)
  run(16, 1)
  assert.ok(trail.mesh.visible)
  const { position, ribbon } = trail.mesh.geometry.attributes
  const center = hammerCenter.clone().applyQuaternion(pose.handR.q).add(pose.handR.p)
  const average = new Vector3()
  for (let i = 0; i < 4; i++) average.add(new Vector3().fromBufferAttribute(position, i))
  assert.ok(average.multiplyScalar(0.25).distanceTo(center) < 0.001)
  assert.ok(ribbon.getZ(0) > 0.01)
  trail.update(f, false)
  assert.equal(trail.mesh.visible, false)
  run(110, 0)
  assert.ok(!trail.mesh.visible)
  trail.mesh.geometry.dispose()
  trail.mesh.material.dispose()
})
