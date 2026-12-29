import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import RAPIER from '@dimforge/rapier3d-compat'
import { Vector3 } from 'three'
import { City } from '../../game/sim/city'
import { DT, Flight, neutral, type Controls } from '../../game/sim/flight'
import type { Pilot } from '../../game/sim/hammer'
import { Chase } from '../../game/view/camera'

await RAPIER.init()
const f = new Flight(new City(), 'acro')
after(() => f.dispose())
const camera = new Chase()
const reset = (pilot: Pilot) => {
  f.setHandling('acro')
  f.spawn(3, pilot)
  f.p.y = 950
  f.yaw = f.pitch = 0
  f.attitude.reset(f)
  f.body.reset(f)
  camera.reset(f)
  camera.update(f, DT, 0, f.time)
}
function fly(controls: Partial<Controls>, seconds = DT) {
  const input = { ...neutral(), ...controls }
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    f.tick(input)
    camera.update(f, DT, 0, f.time)
  }
}
const cameraUp = () => new Vector3(0, 1, 0).applyQuaternion(camera.camera.quaternion)

for (const pilot of ['atlas', 'dhor'] as const) {
  test(pilot + ' holds an arbitrary roll and thrusts along the rotated local axes', () => {
    reset(pilot)
    fly({ roll: 1 }, 0.44)
    fly({}, 0.55)
    assert.ok(f.attitude.up.x > 0.999 && cameraUp().x > 0.98)
    const bank = f.attitude.rotation.clone()
    fly({}, 1.25)
    assert.ok(f.attitude.rotation.angleTo(bank) < 1e-6 && f.speed < 0.1)
    fly({ rise: true }, 0.48)
    assert.ok(f.v.x > 22 && f.v.y < -3 && Math.abs(f.v.z) < 0.01)
    fly({ forward: -1 }, 0.13)
    fly({}, 1.3)
    assert.ok(f.attitude.up.y > 0.9999 && f.speed < 0.2)
  })
  test(pilot + ' holds inverted flight through a save and retry, then levels on command', () => {
    reset(pilot)
    fly({ forward: 1 }, 2)
    fly({ forward: 1, roll: -1 }, 0.875)
    fly({}, 0.6)
    assert.ok(f.attitude.up.y < -0.9999 && cameraUp().y < -0.97)
    const mark = f.saveApproach(3)
    fly({ cut: true })
    fly({}, 0.6)
    assert.equal(f.phase, 'off')
    f.retry(mark)
    camera.reset(f)
    fly({}, 0.1)
    assert.ok(f.attitude.up.y < -0.9999 && cameraUp().y < -0.97 && f.coasting)
    fly({ brake: true })
    fly({}, 1.6)
    assert.ok(f.attitude.up.y > 0.999 && cameraUp().y > 0.99 && f.speed < 0.2)
  })
  test(pilot + ' retains side velocity and feels gravity even with forward thrust held', () => {
    reset(pilot)
    fly({ forward: 1 }, 2)
    assert.ok(f.v.y < -18.9 && f.v.z < -46)
    const initial = f.v.z
    fly({ yaw: Math.PI / 2, forward: 1 })
    fly({ forward: 1 }, 0.48)
    assert.ok(f.aim.x > 0.9999 && f.v.x > 22 && f.v.y < -22)
    assert.ok(f.v.z < initial * 0.975, 'aiming across the path should leave previous velocity intact')
  })
  test(pilot + ' can yaw at the pole and loop out without flipping the camera or the body', () => {
    reset(pilot)
    fly({ forward: 1 }, 1)
    const cam = camera.camera.quaternion.clone()
    const hip = f.body.pose.hip.q.clone()
    for (let i = 0; i < 540; i++) {
      const right = i >= 180 && i < 360
      const step = Math.PI / 360
      fly({ forward: 1, pitch: right ? 0 : step, yaw: right ? step : 0 })
      assert.ok(cam.angleTo(camera.camera.quaternion) < 0.03)
      assert.ok(hip.angleTo(f.body.pose.hip.q) < 0.04)
      cam.copy(camera.camera.quaternion)
      hip.copy(f.body.pose.hip.q)
      if (i === 179) assert.ok(f.aim.y > 0.99999)
      if (i === 359) assert.ok(f.aim.x > 0.99999)
    }
    assert.ok(f.aim.z > 0.99999 && f.attitude.up.x < -0.99999)
    const aim = f.aim.clone()
    f.setHandling('momentum')
    for (let i = 0; i < 150; i++) {
      fly({})
      assert.ok(cam.angleTo(camera.camera.quaternion) < 0.07)
      cam.copy(camera.camera.quaternion)
    }
    assert.ok(f.aim.distanceTo(aim) < 1e-6 && cameraUp().y > 0.98)
  })
}
