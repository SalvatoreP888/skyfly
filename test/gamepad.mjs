import { launch, url, monitor } from './launch.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const browser = await launch()
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = monitor(p)
  // Exercise standard browser Gamepad mapping without a physical controller.
  await p.addInitScript(() => {
    const buttons = Array.from({ length: 17 }, () => ({ value: 0, pressed: false }))
    const pad = {
      id: 'Test controller',
      index: 0,
      buttons,
      axes: [0, 0, 0, 0],
      mapping: 'standard',
      connected: true,
    }
    Object.defineProperty(navigator, 'getGamepads', { value: () => [pad] })
    window.control = pad
  })
  await p.goto(url + '?qa&manual')
  await p.waitForFunction(() => window.sunward)
  const press = (i) =>
    p.evaluate((i) => {
      const b = window.control.buttons[i]
      b.pressed = true
      b.value = 1
      window.sunward.advance(1 / 60, 60, false)
      b.pressed = false
      b.value = 0
      window.sunward.advance(1 / 60, 60, false)
      return window.sunward.read()
    }, i)
  const results = []
  assert.equal((await press(0)).state, 'flying')
  const response = await p.evaluate(() => {
    const game = window.sunward,
      pad = window.control
    pad.axes[0] = 0.79
    pad.axes[1] = -0.48
    pad.axes[2] = 0.71
    pad.buttons[7].value = 0.84
    game.advance(1.6)
    const right = game.read()
    pad.axes.fill(0)
    pad.buttons[7].value = 0
    game.advance(2)
    return { right, neutral: game.read() }
  })
  assert.ok(
    response.right.bank > 0.59 &&
      response.right.vy > 2 &&
      response.right.power > 0.94 &&
      response.right.look < -0.5,
  )
  assert.ok(Math.abs(response.neutral.bank) < 0.005)
  assert.equal((await press(3)).cockpit, true)
  assert.equal((await press(3)).cockpit, false)
  assert.equal((await press(9)).state, 'pause')
  assert.equal((await press(1)).state, 'home')
  assert.equal((await press(12)).selection, 'course')
  // The craft selector cycles through all four craft and back.
  assert.equal((await press(15)).craft, 1)
  assert.equal((await press(15)).craft, 2)
  assert.equal((await press(15)).craft, 3)
  assert.equal((await press(15)).craft, 4)
  assert.equal((await press(15)).craft, 0)
  for (const craft of [0, 1, 3]) {
    while ((await press(15)).craft !== craft) {} // D-pad right cycles to the target craft
    const start = await press(0)
    assert.equal(start.mode, 'course')
    if (craft === 3) {
      // D-pad down toggles the suit stabilizer off (manual) and back on.
      const off = await press(13)
      assert.equal(off.suit.stabilizer, false, 'D-pad down disengages the stabilizer')
      assert.equal(off.suit.assist, 'manual')
      const on = await press(13)
      assert.equal(on.suit.stabilizer, true, 'D-pad down re-engages the stabilizer')
    }
    await p.evaluate(() => window.sunward.advance(2))
    if (!craft) await p.screenshot({ path: 'verification/channel-start.png' })
    const result = await p.evaluate((isSuit) => {
      const sim = window.sunward
      const pad = window.control
      const log = []
      const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
      const axis = (x) => Math.sign(x) * (0.118 + 0.882 * Math.pow(Math.min(1, Math.abs(x)), 1 / 1.34))
      const angle = (r) => Math.atan2(Math.sin(r), Math.cos(r))
      let previous = -1,
        least = 1e9,
        closest = 1e9
      for (let i = 0; i < 3700; i++) {
        const s = sim.read()
        if (previous !== s.gate) {
          log.push({
            gates: s.gate,
            t: +s.time.toFixed(2),
            x: +s.x.toFixed(1),
            y: +s.y.toFixed(1),
            z: +s.z.toFixed(1),
            nearest: previous < 0 ? null : +closest.toFixed(1),
          })
          previous = s.gate
          closest = 1e9
        }
        if (s.state !== 'flying' || s.complete || !s.target || s.crash) break
        const [x, y, z] = s.target,
          dx = x - s.x,
          dz = z - s.z,
          dy = y - s.y
        const d = Math.hypot(dx, dz)
        least = Math.min(least, s.agl)
        closest = Math.min(closest, Math.hypot(d, dy))
        if (isSuit) {
          // Suit pad mapping: left stick forward/strafe, LB/RB yaw, LT/RT sink/climb.
          const headingError = angle(Math.atan2(dx, -dz) - s.heading)
          const yaw = clamp(2.2 * headingError, -1, 1)
          pad.buttons[5].value = Math.max(0, yaw)
          pad.buttons[5].pressed = yaw > 0.5
          pad.buttons[4].value = Math.max(0, -yaw)
          pad.buttons[4].pressed = yaw < -0.5
          pad.axes[1] = -clamp(1 - Math.abs(headingError) * 0.8, 0.3, 1)
          pad.axes[0] = 0
          const lift = clamp((y - s.y) * 0.12, -0.58, 1)
          pad.buttons[7].value = Math.max(0, lift)
          pad.buttons[7].pressed = lift > 0.5
          pad.buttons[6].value = Math.max(0, -lift)
          pad.buttons[6].pressed = lift < -0.5
        } else {
          // Route follower supplies only stick positions a player could use.
          // The test never writes aircraft attitude, position or velocity.
          const courseError = angle(Math.atan2(dx, -dz) - s.course)
          const pitch = Math.atan2(dy, Math.max(d, 90))
          pad.axes[0] = axis(1.42 * courseError)
          pad.axes[1] = -axis(pitch / (pitch > 0 ? 0.52 : 0.94))
        }
        sim.advance(0.1, 60, false)
      }
      pad.axes.fill(0)
      for (const b of pad.buttons) {
        b.value = 0
        b.pressed = false
      }
      sim.advance(0)
      return { final: sim.read(), log, minGroundClearance: least }
    }, craft === 3)
    console.log({
      craft,
      gates: result.final.gate,
      elapsed: result.final.elapsed,
      state: result.final.state,
      crash: result.final.crash,
      log: result.log,
      minGroundClearance: result.minGroundClearance,
    })
    results.push(result)
    if (!craft) await p.screenshot({ path: 'verification/channel-finish.png' })
    if (craft === 3) await p.screenshot({ path: 'verification/channel-suit-finish.png' })
    if (result.final.state === 'finish') await press(0)
    if (result.final.state === 'crash') {
      await press(1)
    } else {
      await press(9)
      await press(1)
    }
  }
  const record = await p.evaluate(() => JSON.parse(localStorage.getItem('sunward.aster.v1') || '{}').best)
  await press(0)
  await p.evaluate(() => (window.control.connected = false))
  await p.waitForFunction(() => window.sunward.read().state === 'pause')
  const disconnected = await p.evaluate(() => window.sunward.read().state)
  writeFileSync(
    'verification/controller.json',
    JSON.stringify({ browser: browser.version(), response, results, record, disconnected, errors }, null, 2),
  )
  assert.deepEqual(errors, [])
  assert.equal(results.length, 3)
  assert.equal(record.length, 5)
  for (const [i, result] of results.entries()) {
    const slot = [0, 1, 3][i]
    assert.ok(result.final.complete && result.final.gate === 14 && result.final.state === 'finish')
    assert.equal(record[slot], result.final.elapsed)
  }
  console.log(
    'PASS controller courses for both aircraft and the suit (5 best-time slots), suit stabilizer D-pad toggle and automatic disconnect pause',
  )
} finally {
  await browser.close()
}
