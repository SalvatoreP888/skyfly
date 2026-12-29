import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import RAPIER from '@dimforge/rapier3d-compat'
import { PerspectiveCamera, Vector3 } from 'three'
import { City } from '../../game/sim/city'
import { DT, Flight, neutral, type Controls } from '../../game/sim/flight'
import { Take, type FlightImage } from '../../game/sim/take'
import { bones } from '../../game/sim/pose'
import { hammerCenter, hammerHalf } from '../../game/sim/hammer'
import { orbitFov, replayFocus, ReplayShot } from '../../game/view/replay'

await RAPIER.init()
const f = new Flight(new City())
const take = new Take()
after(() => f.dispose())
f.cue = (cue, intensity) => take.note(cue, intensity)
function fly(ticks: number, extra: Partial<Controls> = {}) {
  const c = { ...neutral(), ...extra }
  for (let i = 0; i < ticks; i++) {
    f.tick(c)
    take.record(f, 100 + f.time)
  }
}
function state(image: FlightImage) {
  return {
    p: image.p.toArray(),
    v: image.v.toArray(),
    yaw: image.yaw,
    pitch: image.pitch,
    phase: image.phase,
    time: image.time,
    thrust: image.thrust,
    speed: image.speed,
    charge: image.charge,
    burn: image.burn,
    coasting: image.coasting,
    glide: image.glide,
    pose: bones.map((b) => [...image.body.pose[b].q.toArray(), ...image.body.pose[b].p.toArray()]),
    airbrakes: { ...image.body.brakes },
    scarf: image.dhor
      ? image.sash.strands.map((s) =>
          s.map((j) => [...j.p.toArray(), ...j.tangent.toArray(), ...j.across.toArray()]),
        )
      : null,
    hammer: [image.hammer.tension, image.hammer.load, image.hammer.draw],
  }
}
test('instant replay preserves the gliding pose and exhaust between coasting and full thrust', () => {
  f.spawn(3, 'atlas')
  take.clear()
  fly(155, { forward: 1 })
  fly(35, { forward: 0.24, yaw: 0.017 })
  const bank = state(f)
  assert.ok(bank.glide > 0 && bank.glide < 1)
  fly(80)
  assert.ok(take.open())
  take.seek(take.duration - 80 * DT)
  assert.deepEqual(state(take.image), bank)
  take.close()
})
test('eight-second replay wraps in time order and never seeks outside the recorded flight', () => {
  f.spawn(3, 'atlas')
  take.clear()
  assert.equal(take.open(), false)
  fly(185, { forward: 1 })
  const oldest = state(f)
  fly(960, { forward: 1 })
  const newest = state(f)
  assert.equal(take.duration, 8)
  assert.ok(take.open())
  assert.deepEqual(state(take.image), oldest)
  assert.equal(take.clock, 100 + oldest.time)
  take.seek(9)
  assert.equal(take.position, 8)
  assert.deepEqual(state(take.image), newest)
  take.seek(-0.1)
  assert.deepEqual(state(take.image), oldest)
  take.seek(Number.NaN)
  assert.deepEqual(state(take.image), oldest)
  take.close()
})
test('scrubbing a Dhor shutdown preserves every joint and scarf sample without moving the live pilot', () => {
  f.spawn(3, 'dhor')
  take.clear()
  fly(190, { forward: 1 })
  const flying = state(f)
  fly(1, { cut: true })
  fly(60)
  const falling = state(f)
  fly(1, { cut: true })
  fly(80)
  const current = state(f)
  take.open()
  take.seek(250 * DT)
  assert.equal(take.image.phase, 'off')
  assert.equal(take.image.powered, false)
  assert.deepEqual(state(take.image), falling)
  let n = 0
  take.seek(189 * DT, () => n++)
  assert.equal(n, 190)
  assert.deepEqual(state(take.image), flying)
  assert.deepEqual(state(f), current)
  take.close()
  fly(1)
  assert.ok(f.time > current.time && f.powered)
})
test('scrubbing a loaded reversal restores the hammer trail and one accent at the original tick', () => {
  f.spawn(3, 'dhor')
  take.clear()
  fly(240, { forward: 1 })
  fly(48, { forward: 1, side: 1 })
  const right = state(f)
  fly(18, { forward: 1, side: -1 })
  const crossing = state(f)
  assert.ok(f.hammer.load > 0.6 && f.hammer.draw > 0.6)
  fly(78, { forward: 1, side: -1 })
  assert.ok(take.open())
  const at = take.duration - 78 * DT
  take.seek(at)
  assert.deepEqual(state(take.image), crossing)
  take.seek(at - 18 * DT)
  assert.deepEqual(state(take.image), right)
  const strain: number[] = []
  take.running = true
  take.advance(3, (frame, events) => {
    for (const event of events) if (event.key === 'strain') strain.push(frame.time)
  })
  assert.equal(strain.length, 1)
  assert.ok(strain[0] > right.time && strain[0] <= crossing.time)
  take.close()
})
test('planning a replay leaves the clock, sub-tick time, pose and cue order intact', () => {
  f.spawn(3, 'dhor')
  take.clear()
  fly(1020, { forward: 1 })
  fly(48, { forward: 1, side: 1 })
  fly(1, { cut: true })
  fly(28)
  assert.ok(take.open())
  const heard: string[] = []
  const observe = (_: FlightImage, events: ReadonlyArray<{ key: string }>) =>
    heard.push(...events.map((e) => e.key))
  take.seek(take.duration - 29 * DT)
  take.running = true
  take.advance(DT, observe)
  const original = state(take.image)
  const { position, clock } = take
  const shot = new ReplayShot()
  shot.place(take, 390 / 844, true, 0, 0)
  assert.deepEqual(state(take.image), original)
  assert.equal(take.position, position)
  assert.equal(take.clock, clock)
  assert.ok(take.running)
  assert.deepEqual(heard, [])
  take.advance(DT, observe)
  assert.equal(take.image.phase, 'off')
  assert.deepEqual(heard, ['cut'])
  take.close()
})

test('automatic and fixed replays frame the entire sweep across resizes and seeks', () => {
  const point = new Vector3(),
    focus = new Vector3()
  const corners = []
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      for (const z of [-1, 1]) corners.push(new Vector3(x, y, z).multiply(hammerHalf).add(hammerCenter))
  for (const pilot of ['atlas', 'dhor'] as const) {
    f.spawn(3, pilot)
    f.p.y = 940
    take.clear()
    fly(215, { forward: 1 })
    for (const side of [1, -1, 1, -1]) fly(70, { side })
    fly(125, { brake: true })
    assert.ok(take.open())
    const shot = new ReplayShot()
    for (const moving of [true, false])
      for (const aspect of [16 / 9, 390 / 844, 1]) {
        const cam = new PerspectiveCamera(orbitFov, aspect, 0.055, 32000)
        const update = (tick: number) => {
          take.seek(tick * DT)
          shot.place(take, aspect, moving, 1.2, 0.15)
        }
        update(0)
        let previous = shot.range
        for (let i = 0; i < 620; i++) {
          update(i)
          if (moving) assert.ok(Math.abs(shot.range - previous) < 0.045)
          else assert.equal(shot.range, previous)
          previous = shot.range
          replayFocus(take.image, focus)
          cam.position.setFromSphericalCoords(shot.range, Math.PI / 2 - shot.pitch, shot.yaw).add(focus)
          cam.lookAt(focus)
          cam.updateMatrixWorld()
          const pose = take.image.body.pose
          const check = (world: Vector3) => {
            point.copy(world).project(cam)
            assert.ok(Math.max(Math.abs(point.x), Math.abs(point.y)) < 0.98 && point.z > 0 && point.z < 1)
          }
          for (const b of bones) check(pose[b].p)
          if (pilot === 'dhor')
            for (const corner of corners)
              check(point.copy(corner).applyQuaternion(pose.handR.q).add(pose.handR.p))
        }
        const last = [shot.range, shot.yaw, shot.pitch]
        update(36)
        update(619)
        assert.deepEqual([shot.range, shot.yaw, shot.pitch], last)
      }
    take.close()
  }
})

test('replay speed and pause keep cue timing exact and stop on the latest frame', () => {
  f.spawn(0, 'atlas')
  take.clear()
  f.prepareLaunch()
  fly(120)
  fly(1, { cut: true })
  fly(8)
  take.open()
  const heard: string[] = []
  const observe = (_: FlightImage, events: ReadonlyArray<{ key: string }>) =>
    heard.push(...events.map((e) => e.key))
  take.advance(1, observe)
  assert.equal(take.position, 0.5)
  assert.deepEqual(heard, ['launch'])
  take.cycleRate()
  take.running = false
  take.advance(1, observe)
  assert.equal(take.position, 0.5)
  take.running = true
  take.advance(2, observe)
  assert.equal(take.running, false)
  assert.equal(take.position, take.duration)
  assert.ok(heard.includes('cut'))
  take.close()
  take.clear()
  assert.equal(take.available, false)
})
