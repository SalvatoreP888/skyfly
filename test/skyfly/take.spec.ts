import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import RAPIER from '@dimforge/rapier3d-compat'
import { City } from '../../game/sim/city'
import { DT, Flight, neutral, type Controls } from '../../game/sim/flight'
import { Take, type FlightImage } from '../../game/sim/take'
import { bones } from '../../game/sim/pose'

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
