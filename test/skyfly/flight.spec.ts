import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import RAPIER from '@dimforge/rapier3d-compat'
import { DataTexture, Mesh, Vector3, Vector4 } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { DT, Flight, neutral, ceiling, type Controls, type Cue } from '../../game/sim/flight'
import { City, SEA, starts, ROOF } from '../../game/sim/city'
import { stand } from '../../game/sim/collision'
import { hammerCenter, hammerHalf } from '../../game/sim/hammer'
import { bones, parents, offsets } from '../../game/sim/pose'
import { smooth, wrap } from '../../game/sim/math'
import { Chase } from '../../game/view/camera'
import { Particles } from '../../game/view/effects'
import { Trails } from '../../game/view/trails'
import { skylineBounds } from '../../game/view/skyline'

await RAPIER.init()
const city = new City()
// This suite preserves assisted flight alongside the momentum controller.
const f = new Flight(city, 'assisted')
const events: Cue[] = []
f.cue = (cue) => events.push(cue)
after(() => f.dispose())

function start(i = 0) {
  f.spawn(i, 'atlas')
  events.length = 0
}
function command(intent: Partial<Controls> = {}, seconds = DT) {
  const c = { ...neutral(), ...intent }
  for (let i = 0; i < Math.round(seconds / DT); i++) f.tick(c)
}
function level(mode: number) {
  start(3)
  f.yaw = f.pitch = 0
  f.p.y = mode === 2 ? 35000 : 800
  command({ mode, forward: 1 }, 4.5)
}
function near(actual: number, target: number, tolerance: number) {
  assert.ok(Math.abs(actual - target) < tolerance, actual + ' outside ' + target + ' ± ' + tolerance)
}
function maxGap() {
  const pose = f.body.pose
  let gap = 0
  for (const b of bones) {
    const p = parents[b]
    if (!p) continue
    const expected = offsets[b].clone().applyQuaternion(pose[p].q).add(pose[p].p)
    gap = Math.max(gap, expected.distanceTo(pose[b].p))
  }
  return gap
}

test('seeded world has safe starts, complete spires and four open river spans', () => {
  assert.equal(city.bridge.filter((b) => b.w > 100).length, 4)
  assert.ok(city.towers.length > 8000)
  for (const [i, site] of starts.entries()) {
    start(i)
    const p = f.p.clone()
    f.collision.recover(p)
    near(p.distanceTo(f.p), 0, 0.002)
    command({}, 0.75)
    assert.equal(f.phase, site.airborne ? 'fly' : 'walk', site.name)
    near(f.speed, 0, 0.001)
    near(f.p.y, site.y + stand, 0.002)
    near(maxGap(), 0, 1e-6)
  }
})

test('a distant spire never loses a supporting section at a detail cutoff', () => {
  const bounds = skylineBounds(city.towers)
  assert.equal(bounds.length, city.towers.length)
  const corner = new Vector3()
  for (const [i, b] of city.towers.entries()) {
    if (b.bottom > 0 && b.kind !== 'plant') assert.equal(bounds[i], bounds[i - 1])
    if (b.kind === 'plant' && bounds[i] !== bounds[i - 1]) {
      assert.equal(city.towers[i + 1]?.bottom ?? 0, 0)
      assert.ok(bounds[i].radius < 12)
    }
    // Check even the off-center mechanical room on the launch roof.
    for (const x of [b.x - b.w / 2, b.x + b.w / 2])
      for (const y of [b.bottom, b.top])
        for (const z of [b.z - b.d / 2, b.z + b.d / 2])
          assert.ok(bounds[i].distanceToPoint(corner.set(x, y, z)) < 1e-6, b.kind + ' ' + i)
  }
})

test('every joint stays framed through launch even when boosting at the menu transition', () => {
  const probe = new Vector3()
  for (const aspect of [390 / 844, 4 / 3, 16 / 9]) {
    for (const i of starts.keys()) {
      start(i)
      const chase = new Chase()
      chase.camera.aspect = aspect
      chase.reset(f)
      chase.update(f, 1 / 60, 1, 0)
      if (i === 0) f.ignite()
      for (let frame = 1; frame <= 64; frame++) {
        command({ forward: 1, boost: true }, 1 / 60)
        chase.update(f, 1 / 60, smooth(0, 0.91, 0.91 - frame / 60), frame / 60)
        for (const bone of bones) {
          const { x, y, z } = probe.copy(f.body.pose[bone].p).project(chase.camera)
          assert.ok(
            Math.abs(x) < 0.9 && Math.abs(y) < 0.93 && Math.abs(z) < 1,
            starts[i].name + ' ' + bone + ' ' + frame,
          )
        }
      }
    }
  }
})

test('walking, sprint and jump are distinct from powered takeoff', () => {
  start(1)
  command({ forward: 1 }, 1)
  near(f.speed, 3.7, 0.05)
  command({ forward: 1, boost: true }, 2)
  near(f.speed, 8.6, 0.05)
  assert.equal(f.phase, 'walk')
  assert.ok(events.filter((e) => e === 'step').length >= 8)
  command({ rise: true })
  command({}, 0.61)
  assert.equal(f.phase, 'jump')
  near(f.height, 1.95, 0.09)
  command({}, 0.94)
  assert.equal(f.phase, 'walk')
  assert.equal(events.filter((e) => e === 'land').length, 1)
  command({ rise: true }, 0.18)
  assert.ok(!f.powered)
  command({ rise: true }, 0.08)
  assert.ok(f.powered)
  assert.equal(events.filter((e) => e === 'launch').length, 1)
})

test('both rendered boot meshes plant on the road without clipping during a stride', async () => {
  const bytes = readFileSync(new URL('../../game/assets/shell.glb', import.meta.url))
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  function geometry(name: 'bootL' | 'bootR') {
    const mesh = scene.getObjectByName(name)
    assert.ok(mesh instanceof Mesh)
    const positions = mesh.geometry.getAttribute('position')
    const v = new Vector3()
    return () => {
      const { p, q } = f.body.pose[name]
      let minY = Infinity
      for (let i = 0; i < positions.count; i++) {
        minY = Math.min(minY, v.fromBufferAttribute(positions, i).applyQuaternion(q).y + p.y - f.ground)
      }
      return minY
    }
  }
  const boots = [geometry('bootL'), geometry('bootR')]
  for (const speed of [0, 1.5, 3.7, 8.6]) {
    start(1)
    const input = { forward: Math.min(speed / 3.7, 1), boost: speed > 3.7 }
    command(input, 1)
    const lows = [Infinity, Infinity],
      highs = [-Infinity, -Infinity]
    for (let i = 0; i < 150; i++) {
      command(input)
      boots.forEach((measure, j) => {
        const y = measure()
        lows[j] = Math.min(lows[j], y)
        highs[j] = Math.max(highs[j], y)
      })
    }
    for (const y of lows) near(y, 0.002, 0.001)
    if (speed) for (const y of highs) assert.ok(y > 0.1)
  }
})

test('retry restores a saved bank after a tumble, with fresh contact and cue state', () => {
  start(2)
  command({ forward: 1, mode: 1 }, 1.65)
  command({ forward: 1, side: -1 }, 0.23)
  const mark = f.saveApproach(2),
    saved = f.time
  assert.ok(mark.v.length() > 345 && Math.abs(mark.bank) > 0.25)
  command({ cut: true })
  command({}, 0.65)
  assert.equal(f.phase, 'off')
  const now = f.time
  f.retry(mark)
  assert.ok(f.time === now && f.time > saved)
  assert.ok(f.powered)
  assert.deepEqual(f.saveApproach(2), mark)
  assert.equal(f.roll, 0)
  assert.ok(f.overWater)
  near(maxGap(), 0, 1e-6)
  events.length = 0
  command({ forward: 1 }, 0.1)
  assert.ok(f.speed > 345 && !events.includes('boom'))
  assert.ok(f.p.distanceTo(mark.p) > 30)
  command({ cut: true })
  assert.equal(f.phase, 'off')
  start(4)
  f.retry(mark)
  assert.deepEqual(f.saveApproach(2), mark)
})

test('walk off a building into free fall, catch it by hand', () => {
  start()
  command({ forward: 1, boost: true }, 1.2)
  assert.equal(f.phase, 'jump')
  command({}, 1.43)
  assert.equal(f.phase, 'fall')
  assert.ok(f.p.y < ROOF - 9)
  command({ rise: true })
  assert.ok(f.powered)
  command({}, 3)
  assert.ok(f.speed < 0.5)
})

test('release holds a hover and descent lands only once', () => {
  start()
  f.ignite()
  command({}, 3)
  assert.ok(f.powered && f.height > 7 && f.height < 12)
  const p = f.p.clone()
  command({}, 6)
  near(f.p.distanceTo(p), 0, 0.001)
  command({ sink: true }, 2)
  assert.equal(f.phase, 'walk')
  near(f.p.y, ROOF + stand, 0.003)
  assert.equal(events.filter((e) => e === 'slam' || e === 'land').length, 1)
})

test('fly, hover and brake present both palms to the thrust vector', () => {
  start(2)
  for (const intent of [{}, { forward: 1 }, { brake: true }]) {
    command(intent, intent.brake ? 0.28 : 1.6)
    const pose = f.body.pose
    for (const side of [-1, 1]) {
      const hand = side < 0 ? pose.handL : pose.handR
      const normal = new Vector3(-side, 0, 0).applyQuaternion(hand.q)
      const desired = new Vector3(side * 0.125, -1, 0.06)
        .normalize()
        .applyQuaternion(pose.hip.q)
        .lerp(f.aim, f.braking * 0.96)
        .normalize()
      assert.ok(normal.angleTo(desired) < 0.23)
    }
  }
})

test('all three speed modes bank through reversals without stopping', () => {
  for (const tier of [0, 1, 2])
    for (const yaw of [Math.PI / 2, -Math.PI]) {
      level(tier)
      const entry = f.speed
      assert.ok(entry > [45, 430, 2450][tier])
      let min = entry
      for (let i = 0; i < 335; i++) {
        command({ forward: 1, yaw: i === 0 ? yaw : 0 })
        min = Math.min(min, f.speed)
      }
      assert.ok(min / entry > 0.87, `tier ${tier} minimum speed ${min}`)
      assert.ok(f.v.angleTo(f.aim) < 0.07)
    }
})

test('back and calf panels deploy in sequence and fold without power', async () => {
  const bytes = readFileSync(new URL('../../game/assets/shell.glb', import.meta.url))
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  for (const side of ['L', 'R']) {
    for (const [name, anchor] of [
      ['brakeBack', 'chest'],
      ['brakeLeg', 'shin' + side],
    ]) {
      const panel = scene.getObjectByName(name + side)
      assert.ok(panel instanceof Mesh)
      assert.equal(panel.userData.hinge, anchor)
      assert.ok(panel.position.z > 0.1)
    }
  }
  for (const mode of [0, 1]) {
    level(mode)
    const b = f.body.brakes
    assert.ok(Object.values(b).every((v) => v < 0.01))
    command({ brake: true }, 0.13)
    assert.ok(b.backL > 0.85 && b.backR > 0.85)
    assert.ok(b.legL > 0.5 && b.legL < b.backL)
    near(b.backL, b.backR, 0.001)
    near(b.legL, b.legR, 0.001)
    const previous = b.backL
    command({ cut: true })
    assert.equal(f.thrust, 0)
    assert.ok(b.backL > 0.65 && b.backL < previous)
    command({}, 0.42)
    assert.ok(Object.values(b).every((v) => v < 0.02))
    assert.equal(f.phase, 'off')
  }
})

test('a bank opens only the inside panels and a restart stows them', () => {
  for (const side of [-1, 1]) {
    level(0)
    command({ forward: 1, side }, 0.5)
    const b = f.body.brakes
    assert.ok((b.backR - b.backL) * side > 0.55)
    assert.ok((b.legR - b.legL) * side > 0.49)
    start()
    assert.ok(Object.values(b).every((v) => v === 0))
  }
})

test('deliberate braking takes less distance than coasting to hover', () => {
  for (const tier of [0, 1, 2]) {
    const stops = [false, true].map((brake) => {
      level(tier)
      const here = f.p.clone()
      for (let t = 0; t < 600 && f.speed > 1; t++) command({ brake })
      assert.ok(f.speed <= 1)
      return f.p.distanceTo(here)
    })
    assert.ok(stops[1] < stops[0] * 0.6)
    assert.ok(stops[1] < [10, 120, 740][tier])
  }
  level(0)
  command({ forward: -1 }, 3)
  assert.ok(f.speed < 0.1, 'holding the brake should not reverse')
  command()
  command({ forward: -1 }, 1)
  assert.ok(f.v.z > 10, 'a fresh back input should reverse')
})

test('boost grants Sonic temporarily and sonic crossing rearms after braking', () => {
  level(0)
  command({ boost: true }, 2)
  assert.ok(f.mach > 1.1)
  assert.equal(f.tier, 0)
  assert.equal(f.limit, 456)
  command({ boost: true }, 1)
  assert.equal(events.filter((e) => e === 'boom').length, 1)
  command({ brake: true }, 1.7)
  command({ mode: 1, forward: 1 }, 3)
  assert.equal(events.filter((e) => e === 'boom').length, 2)
})

test('pulling back after a sudden about-face stops drift without reversing', () => {
  level(0)
  command({ yaw: Math.PI, forward: -1 })
  assert.ok(f.v.dot(f.aim) < -40)
  command({ forward: -1 }, 1.4)
  assert.ok(f.speed < 0.1)
  command()
  command({ forward: -1 }, 1)
  assert.ok(f.v.dot(f.aim) < -10)
})

test('look ahead distinguishes hard impacts from close passes and gentle landings', () => {
  const ahead = (p: number[], v: number[], off = false) =>
    f.collision.threat(new Vector3().fromArray(p), new Vector3().fromArray(v), off)
  assert.equal(ahead([0, 115, 948], [-47, 0, 0]), 'obstacle')
  assert.equal(ahead([0, 115, 948], [-11, 0, -120]), undefined)
  assert.equal(ahead([0, 115, 948], [0, 0, -450]), undefined)
  assert.equal(ahead([1500, 41, 1830], [0, 0, -450]), 'obstacle')
  for (const y of [18, 38, 50]) assert.equal(ahead([1500, y, 1830], [0, 0, -450]), undefined)
  assert.equal(ahead([1500, 18, 1584], [0, 47, 0]), 'obstacle')
  assert.equal(ahead([1500, 91, 1584], [0, -47, 0]), 'dive')
  assert.equal(ahead([1500, 18, 1584], [0, -47, 0]), 'dive')
  assert.equal(ahead([1500, 40, 1700], [0, -24, 0]), undefined)
  assert.equal(ahead([1500, 40, 1700], [0, -24, 0], true), 'dive')
})

test('the bridge warning leaves time to brake and never intervenes for the pilot', () => {
  for (const brake of [true, false]) {
    start(2)
    command({ rise: true }, 0.84)
    command({}, 1.5)
    command({ boost: true }, 1.64)
    assert.equal(f.collision.threat(f.p, f.v, false), 'obstacle')
    command({ boost: true }, 0.33)
    command({ boost: !brake, brake }, 1.9)
    assert.equal(events.includes('scrape'), !brake)
    if (brake) assert.ok(f.speed < 1 && f.p.z > 1600)
  }
})

test('East River permits underpass, climb over and water skim', () => {
  for (const [intent, duration, target] of [
    [{}, 0, 18],
    [{ rise: true }, 2, 59],
    [{ sink: true }, 1, SEA + 1.5],
  ] as const) {
    start(2)
    command({ ...intent, forward: 1 }, duration)
    let ticks = 0
    while (f.p.z > 1584 && ticks++ < 2100) command({ forward: 1 })
    assert.ok(ticks < 2100)
    assert.ok(f.powered)
    near(f.p.y - stand, target, 2.1)
    assert.ok(!events.includes('scrape'))
    if (target < 0) assert.equal(events.filter((e) => e === 'splash').length, 1)
  }
})

test('a single cut keeps the suit powerless, even with climb already held', () => {
  start(3)
  command({ rise: true, boost: true }, 0.6)
  command({ cut: true, rise: true, boost: true })
  command({ rise: true, boost: true, roll: 1, forward: 1 }, 2)
  assert.equal(f.phase, 'off')
  assert.equal(f.thrust + f.bank + f.burn + f.roll, 0)
  assert.deepEqual(events, ['cut'])
  command()
  command({ rise: true })
  assert.ok(f.powered)
  assert.equal(events.at(-1), 'reignite')
})

test('a low-power cut preserves momentum until actual limb contact', () => {
  for (const y of [1.2, 1.22, 1.24, 2]) {
    start(1)
    f.p.y = y
    f.v.z = -200
    f.phase = 'fly'
    f.body.reset(f)
    command({ cut: true })
    near(f.speed, 199.58, 0.25)
    assert.deepEqual(events, ['cut'])
  }
})

test('an upright power cut presents more drag than a streamlined one', () => {
  const [open, tucked] = [false, true].map((streamlined) => {
    start(3)
    f.p.set(0, 800, 1000)
    f.yaw = f.pitch = 0
    f.body.reset(f)
    command({ forward: streamlined ? 1 : 0 }, 4)
    f.v.set(0, 0, -200)
    command({ cut: true })
    command({}, 0.25 - DT)
    assert.equal(f.phase, 'off')
    assert.equal(f.thrust, 0)
    return f.speed
  })
  assert.ok(open > 175 && tucked < 197)
  assert.ok(tucked > open + 5, [open, tucked].join())
})

test('articulated impacts stay connected, stay down and blend out on request', () => {
  for (const i of [0, 1, 2, 3]) {
    start(i)
    if (i === 3) command({ forward: 1 }, 1.6)
    const entry = f.v.clone()
    command({ cut: true })
    assert.ok(f.v.distanceTo(entry) < 4)
    let worst = 0
    const duration = i === 3 ? 3 : 8
    for (let j = 0; j < 120 * duration; j++) {
      command()
      worst = Math.max(worst, maxGap())
    }
    assert.ok(worst < 0.06, 'joint gap ' + worst)
    assert.equal(f.phase, 'off')
    if (i === 2) {
      near(f.p.y, SEA + 0.2, 0.34)
      assert.ok(events.includes('splash'))
    }
    if (i < 2) assert.ok(f.p.y < starts[i].y + stand)
    const previous = f.body.pose.hip.p.clone()
    command({ cut: true })
    assert.ok(f.powered)
    assert.ok(previous.distanceTo(f.body.pose.hip.p) < 0.1 + f.speed * DT)
    command({}, 2.6)
    near(f.speed, 0, 0.1)
  }
})

test('side impacts limit joint rotation after release from the powered pose', () => {
  for (const i of [1, 2]) {
    start(i)
    if (!f.powered) f.ignite()
    command({}, 121 * DT)
    command({ side: 1 }, 34 * DT)
    command({ cut: true })
    let wrist = 0,
      gap = 0
    for (let t = 0; t < 476; t++) {
      command()
      const p = f.body.pose
      if ((t + 2) * DT >= 0.065)
        wrist = Math.max(wrist, p.foreL.q.angleTo(p.handL.q), p.foreR.q.angleTo(p.handR.q))
      gap = Math.max(gap, maxGap())
    }
    assert.ok(wrist <= 1.151, 'wrist rotation ' + wrist)
    assert.ok(gap < 0.008, 'joint separation ' + gap)
    assert.ok(events.includes(i === 1 ? 'slam' : 'splash'))
  }
})

test('a slide off a roof resumes aerodynamic free fall until a second impact', () => {
  start()
  f.phase = 'fly'
  f.p.set(-20, ROOF + 2.4, 937)
  f.v.set(22, -10, 0)
  f.body.reset(f)
  command({ cut: true })
  command({}, 1)
  assert.deepEqual(events, ['cut', 'slam'])
  assert.ok(f.p.y < ROOF && f.height > 180)
  const afterBounce = f.v.x
  command({}, 5)
  assert.ok(f.v.x < 0.86 * afterBounce && f.v.x > 8)
  assert.ok(f.v.y < -38 && f.v.y > -53)
  assert.equal(f.thrust, 0)
  command({}, 4)
  assert.ok(events.filter((e) => e === 'slam').length >= 2)
  assert.equal(f.phase, 'off')
  assert.ok(f.height < 0.3)
})

test('roll, cut, recover and cut again without a detached joint or invalid pose', () => {
  level(1)
  for (let t = 0; t < 6; t++) {
    command({ roll: t % 2 ? 1 : -1, forward: 1 })
    command({ forward: 1 }, 0.27)
    assert.ok(Math.abs(f.roll) > 0.6)
    command({ cut: true })
    command({}, 0.27)
    assert.ok(maxGap() < 0.1)
    command({ cut: true })
    command({ forward: 1 }, 0.11)
    near(maxGap(), 0, 1e-6)
  }
  assert.equal(events.filter((e) => e === 'cut').length, 6)
  assert.equal(events.filter((e) => e === 'reignite').length, 6)
})

test('a 22 m vertical step hits a needle even from above the culling threshold', () => {
  const top = city.spires.reduce((a, b) => (a.top > b.top ? a : b))
  const p = new Vector3(top.x, 545.01, top.z),
    v = new Vector3(0, -2680, 0)
  const hit = f.collision.move(p, v, DT, false)
  assert.ok(hit.grounded)
  near(p.y, top.top + stand, 0.001)
  near(v.y, 0, 0.001)
})

test('Dhor leads with a gripped hammer, including when the pilot changes direction', async () => {
  const bytes = readFileSync(new URL('../../game/assets/dhor.glb', import.meta.url))
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  for (const name of bones) assert.ok(scene.getObjectByName(name) instanceof Mesh)
  const geometry = (scene.getObjectByName('handR') as Mesh).geometry
  geometry.computeBoundingBox()
  near(geometry.boundingBox!.min.z, hammerCenter.z - hammerHalf.z, 0.016)
  const head = () => {
    const hand = f.body.pose.handR
    return hammerCenter.clone().applyQuaternion(hand.q).add(hand.p)
  }
  f.spawn(2, 'dhor')
  command({ forward: 1 }, 0.22)
  assert.ok(head().sub(f.p).dot(f.aim) > 0.52)
  command({ forward: 1 }, 1.4)
  assert.ok(head().sub(f.p).dot(f.aim) > 1.28)
  command({ yaw: Math.PI / 2, forward: 1 })
  command({ forward: 1 }, 0.15)
  assert.ok(f.hammer.heading.dot(f.aim) > 0.99)
  assert.ok(f.v.clone().normalize().dot(f.aim) < 0.72)
  const mark = f.saveApproach(2)
  start()
  f.retry(mark)
  assert.equal(f.pilot, 'dhor')
  assert.equal(f.hammer.tension, mark.hammer.tension)
  assert.deepEqual(f.hammer.heading, mark.hammer.heading)
  assert.ok(f.hammer.tension > 0.99)
})

test('the hammer head sweeps before the wrist and stays attached in a rooftop fall', () => {
  f.spawn(0, 'dhor')
  const q = f.body.pose.handR.q.clone().identity()
  const a = new Vector3(-21, ROOF + 3, 930)
  near(f.collision.sweepHammer(a, q, new Vector3(0, -450, 0), DT), (3 - hammerHalf.y) / 450, 0.0001)
  f.ignite()
  command({}, 1.6)
  command({ cut: true })
  let peak = 0
  for (let tick = 0; tick < 420; ++tick) {
    command()
    assert.equal(f.phase, 'off')
    assert.equal(f.thrust, 0)
    assert.equal(f.hammer.tension, 0)
    peak = Math.max(peak, maxGap())
  }
  assert.ok(peak < 0.01)
  assert.ok(f.height < 0.35)
  command({ cut: true })
  command({ rise: true }, 0.6)
  assert.equal(f.pilot, 'dhor')
  assert.ok(f.powered && f.height > 6)
})

test('Dhor can boost under the bridge, roll and cut while the scarf keeps its length', () => {
  f.spawn(2, 'dhor')
  command({ boost: true }, 2.4)
  assert.ok(f.mach > 1 && f.height > 10 && f.p.z < 1584)
  command({ forward: 1, roll: 1 }, 0.27)
  command({ cut: true })
  command({}, 0.5)
  assert.equal(f.phase, 'off')
  for (const [k, tail] of f.sash.strands.entries()) {
    const collar = new Vector3(-0.171 + k * 0.016, 0.49, 0.218 - k * 0.004)
      .applyQuaternion(f.body.pose.chest.q)
      .add(f.body.pose.chest.p)
    near(tail[0].p.distanceTo(collar), 0, 0.0001)
    for (let i = 1; i < tail.length; ++i)
      near(tail[i].p.distanceTo(tail[i - 1].p), (k === 0 ? 1.39 : 1.14) / 16, 0.00001)
  }
})

test("Dhor's scarf settles above the street and roof without stretching either tail", () => {
  const pilot = new Flight(city)
  try {
    for (const site of [0, 1])
      for (const delay of [0, 60, 180, 240, 342]) {
        pilot.time = 0
        pilot.spawn(site, 'dhor')
        const rest = neutral()
        for (let i = 0; i < delay; i++) pilot.tick(rest)
        for (let i = 0; i < 390; i++) {
          rest.cut = i === 0
          pilot.tick(rest)
          for (const [k, tail] of pilot.sash.strands.entries())
            for (const [j, link] of tail.entries()) {
              // Even at maximum ribbon width and ripple, both outer edges
              // must clear the plane. Also test the collar when lying face up.
              const low = link.p.y - Math.abs(link.across.y) * 0.075 - 0.021
              if (low < pilot.ground)
                assert.fail(JSON.stringify({ site, delay, i, k, j, low, ground: pilot.ground }))
              if (j) near(link.p.distanceTo(tail[j - 1].p), (k === 0 ? 1.39 : 1.14) / 16, 1e-6)
            }
        }
      }
  } finally {
    pilot.dispose()
  }
})

test('a low camera arm clears the avenue through a full orbit but stops at walls and floors', () => {
  const eye = new Vector3(0, 1.0708508540788622, 974)
  const end = new Vector3(0.3920387263457453, 0.2349997842051087, 977.920478344575)
  assert.equal(f.collision.cameraFraction(eye, end), 1)
  for (let i = 0; i < 720; i++) {
    const angle = (i * Math.PI) / 360
    end.set(4 * Math.sin(angle), 0.235, 974 + 4 * Math.cos(angle))
    assert.equal(f.collision.cameraFraction(eye, end), 1)
  }
  end.copy(eye).setY(-2)
  near(f.collision.cameraFraction(eye, end), (eye.y - 0.185) / (eye.y + 2) - 0.025, 0.0001)
  eye.set(0, 115, 948)
  end.copy(eye).setX(-22)
  near(f.collision.cameraFraction(eye, end), 0.5575, 0.0001)
})

test('wall sweep retains tangential speed and recovery clears centered geometry', () => {
  const p = new Vector3(0, 115, 948),
    v = new Vector3(-2680, 0, -30)
  const hit = f.collision.move(p, v, DT, false)
  assert.ok(hit.impact > 2600)
  near(v.z, -30, 0.01)
  assert.ok(p.x > -13)
  for (const [x, y, z] of [
    [53, 410, 288],
    [53, 2, 288],
    [-21, 214, 930],
    [0, -5, 44],
    [0, -4, 8500],
  ]) {
    p.set(x, y, z)
    const previous = p.clone()
    f.collision.recover(p)
    assert.ok(p.distanceTo(previous) > 1)
    assert.ok(p.y >= f.collision.floor(p) + stand - 0.002)
    const recovered = p.clone()
    f.collision.recover(p)
    near(p.distanceTo(recovered), 0, 0.001)
  }
})

test('holding into a wall settles close to it and pressing away escapes', () => {
  start(1)
  f.p.set(0, 115, 948)
  f.phase = 'fly'
  f.pitch = 0
  f.yaw = -Math.PI / 2
  f.v.x = -300
  command({ forward: 1 }, 3)
  assert.ok(f.p.x < -12 && f.p.x > -13, f.p.toArray().join())
  assert.ok(f.speed < 0.4)
  assert.equal(events.filter((e) => e === 'scrape').length, 1)
  command({ yaw: Math.PI, forward: 1 })
  command({ forward: 1 }, 0.38)
  assert.ok(f.v.x > 15)
})

test('cutting power mid-recovery where a street meets a wall preserves the whole skeleton', () => {
  for (const pilot of ['atlas', 'dhor'] as const)
    for (const pitch of [0, -0.72, 0.42]) {
      f.time = 54.59166666666421
      f.spawn(1, pilot)
      // At the end of a collision the controller can be almost stopped
      // while the animation still carries the extended flying silhouette.
      f.p.set(-33.264, stand, 612.1564)
      f.phase = 'fly'
      f.yaw = f.bodyYaw = 0
      f.pitch = pitch
      f.aim.set(0, Math.sin(pitch), -Math.cos(pitch))
      f.v.copy(f.aim).multiplyScalar(47)
      f.speed = 47
      f.horizontal = -f.v.z
      f.body.reset(f)
      f.v.set(-0.1, 0, 0)
      f.speed = f.horizontal = 0.1
      const hip = f.body.pose.hip.p.clone()
      let peak = 0,
        step = 0,
        gap = 0
      for (let i = 0; i < 40; i++) {
        command({ cut: i === 0 })
        assert.equal(f.phase, 'off')
        peak = Math.max(peak, f.speed)
        step = Math.max(step, hip.distanceTo(f.p))
        hip.copy(f.p)
        gap = Math.max(gap, maxGap())
      }
      assert.ok(peak < 5 && gap < 0.002 && step < 0.145, JSON.stringify({ pilot, pitch, peak, gap, step }))
    }
})

test('Stratos climbs to near space and slows on re-entry', () => {
  start()
  f.ignite()
  command({ mode: 2, rise: true }, 46)
  assert.ok(f.p.y > 85000 && f.p.y <= ceiling)
  assert.ok(f.density < 1e-5)
  let peak = 0
  for (let i = 0; f.powered && i < 6600; i++) {
    command({ sink: true })
    peak = Math.max(peak, 0.5 * 1.225 * f.density * f.speed * f.speed)
  }
  assert.ok(peak > 200000 && peak < 410000, 'peak q ' + peak)
  near(f.p.y, ROOF + stand, 0.01)
  assert.equal(f.phase, 'walk')
})

test('an unpowered climb can coast beyond the ceiling and restart without teleporting', () => {
  start(4)
  command({ rise: true }, 18)
  assert.ok(f.p.y < ceiling && f.v.y > 2500)
  command({ cut: true })
  command({}, 5)
  assert.ok(f.p.y > ceiling + 5000 && f.phase === 'off')
  const here = f.p.clone()
  command({ cut: true })
  assert.ok(f.p.distanceTo(here) < 24 && f.v.y > 1500)
  assert.ok(f.powered)
  command({}, 18)
  near(f.p.y, ceiling, 5)
  assert.ok(f.speed < 2)
})

test('boundary gradually turns toward town and still permits a power cut', () => {
  level(2)
  let radius = 0,
    largest = 0
  for (let i = 0; i < 1420; i++) {
    const before = f.yaw
    command({ forward: 1 })
    radius = Math.max(radius, Math.hypot(f.p.x, f.p.z))
    largest = Math.max(largest, Math.abs(wrap(f.yaw - before)))
  }
  assert.ok(radius < 20000 && radius > 16400)
  assert.ok(largest <= 1.65 * DT + 1e-6)
  assert.ok(events.includes('return'))
  for (let i = 0; i < 2400 && !f.returning; i++) command({ forward: 1 })
  assert.ok(f.returning)
  command({ cut: true })
  assert.equal(f.phase, 'off')
})

test('reduced-motion dive has fixed FOV and no incidental twist at 30/60/120 Hz', () => {
  for (const hz of [30, 60, 120])
    for (const first of [true, false]) {
      start(4)
      const camera = new Chase()
      camera.first = first
      camera.reduced = true
      camera.reset(f)
      const prev = camera.camera.quaternion.clone()
      let fov = 0,
        worst = 0
      for (let i = 0; i < 5 * hz; i++) {
        command({ forward: 1, side: i >= 4 * hz ? 1 : 0 }, 1 / hz)
        camera.update(f, 1 / hz, 0, f.time)
        const q = camera.camera.quaternion
        if (i === 0) fov = camera.camera.fov
        near(camera.camera.fov, fov, 0.000001)
        if (i >= 4 * hz) {
          const dq = prev.invert().multiply(q)
          worst = Math.max(worst, Math.abs(wrap(2 * Math.atan2(dq.z, dq.w))) * hz)
        }
        prev.copy(q)
      }
      assert.ok(worst < 0.01, String(worst))
    }
})

test('a sideways power cut tumbles, contacts the roof, and stays down until manually restarted', () => {
  start()
  f.ignite()
  command({}, 25 / 24)
  command({ side: -1 }, 6 / 24)
  assert.ok(f.v.x < -15)
  command({ cut: true })
  const startX = f.p.x
  for (let i = 0; i < 359; i++) {
    command()
    assert.equal(f.phase, 'off')
    assert.equal(f.thrust, 0)
    assert.ok(f.p.y > ROOF - 0.1)
  }
  assert.ok(f.p.x < startX - 25)
  assert.ok(f.height < 0.05)
  assert.ok(events.includes('slam'))
  command({ cut: true, rise: true })
  command({ rise: true }, 0.65)
  assert.ok(f.powered && f.height > 10)
})

test('spray birth rate is stable at 30, 60, and 120 rendered frames per second', () => {
  const light = { grain: { value: new DataTexture() }, dust: { value: new Vector4() } }
  for (const hz of [30, 60, 120]) {
    start(2)
    const spray = new Particles(light)
    f.p.y = SEA + stand + 1.5
    f.horizontal = 42
    // Sample before the first droplet can hit the water or expire.
    for (let i = 0; i < hz / 15; i++) {
      f.p.z -= 42 / hz
      spray.update(f, 1 / hz, 720)
    }
    assert.equal(spray.points.geometry.drawRange.count, 16)
    spray.reset()
    f.horizontal = 0
    for (let i = 0; i < hz / 15; i++) spray.update(f, 1 / hz, 720)
    assert.equal(spray.points.geometry.drawRange.count, 4)
  }
})

test('separate river skims have transparent endpoints instead of a streak across the gap', () => {
  start(2)
  const wake = new Trails(
    { grain: { value: new DataTexture() }, night: { value: 0 }, clock: { value: 0 } },
    'water',
  )
  const sample = (lift: number, frames: number) => {
    f.p.y = SEA + stand + lift
    for (let i = 0; i < frames; i++) {
      f.time += DT
      f.p.z -= 42 * DT
      wake.sample(f)
    }
  }
  f.v.set(0, 0, -42)
  f.horizontal = 42
  sample(1.5, 16)
  sample(10, 36)
  sample(1.5, 14)
  wake.update(f, true)
  const { attributes, drawRange } = wake.mesh.geometry
  let gaps = 0
  for (let i = 0; i < drawRange.count / 12; i++) {
    const a = 4 * i,
      b = a + 4
    if (Math.abs(attributes.position.getZ(a) - attributes.position.getZ(b)) < 5) continue
    gaps++
    assert.equal(attributes.ribbon.getZ(a), 0)
    assert.equal(attributes.ribbon.getZ(b), 0)
  }
  assert.equal(gaps, 1)
  wake.clear()
  wake.update(f, true)
  assert.equal(wake.mesh.visible, false)
})
