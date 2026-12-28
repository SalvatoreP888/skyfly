import { launch, url, monitor } from './launch.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

// Mouse-only flight. The helper reads telemetry to choose a cursor position.
// Playwright sends ordinary mouse events. No key presses, direct flight
// commands, injected DOM events or changes to the aircraft state.
const browser = await launch()
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = monitor(p)
  await p.context().setOffline(true)
  await p.goto(url + '?qa&manual')
  await p.waitForFunction(() => window.sunward)
  const click = (name) =>
    p
      .locator('button[data-action="' + name + '"]:visible')
      .first()
      .click()
  const step = (seconds = 0, paint = false) =>
    p.evaluate(
      ([s, draw]) => {
        window.sunward.advance(s, 60, draw)
        return window.sunward.read()
      },
      [seconds, paint],
    )
  const launchFromMenu = async () => {
    await click('fly')
    await p.mouse.click(640, 360)
    assert.ok((await step()).steering)
  }
  const home = async () => {
    await click('pause')
    await click('home')
    assert.equal((await step()).state, 'home')
  }
  const report = { browser: browser.version(), errors }
  await click('modeNext')
  await launchFromMenu()
  assert.equal((await step()).mode, 'takeoff')
  for (let i = 0; i < 22; i++) await p.mouse.wheel(0, -120)
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const takeoff = await step(18, true)
  assert.ok(takeoff.power === 1 && !takeoff.ground && takeoff.agl > 18 && !takeoff.crash)
  report.departure = { power: takeoff.power, agl: takeoff.agl, speed: takeoff.v }
  await home()
  await click('modeNext')
  await launchFromMenu()
  const wheels = await step(37.5, true)
  assert.ok(wheels.landed && wheels.ground && wheels.v > 40)
  await p.mouse.down({ button: 'middle' })
  const parked = await step(10, true)
  await p.mouse.up({ button: 'middle' })
  assert.ok(parked.landed && parked.ground && parked.v < 0.3 && !parked.crash)
  report.landing = { sink: wheels.landing, touchdownSpeed: wheels.v, brakedSpeed: parked.v }
  await home()
  await click('modeNext')
  await launchFromMenu()
  let s = await step(2)
  assert.equal(s.mode, 'course')
  const angle = (v) => Math.atan2(Math.sin(v), Math.cos(v))
  const offset = (v, extent) =>
    Math.sign(v) * (14 + (extent - 14) * Math.pow(Math.min(1, Math.abs(v)), 1 / 1.34))
  const crossings = []
  let moves = 0,
    minimum = Infinity
  while (moves < 1300 && s.state === 'flying' && !s.complete && s.target) {
    assert.ok(s.steering)
    const [x, y, z] = s.target
    const dx = x - s.x,
      dy = y - s.y,
      dz = z - s.z
    const yawError = angle(Math.atan2(dx, -dz) - s.course)
    const slope = Math.atan2(dy, Math.max(90, Math.hypot(dx, dz)))
    const xMouse = 640 + offset(1.42 * yawError, 1280 * 0.27)
    const yMouse = 360 - offset(slope / (slope > 0 ? 0.52 : 0.94), 720 * 0.32)
    await p.mouse.move(xMouse, yMouse)
    moves++
    const prior = s.gate
    s = await step(0.25, moves % 60 === 0)
    minimum = Math.min(s.agl, minimum)
    if (s.gate !== prior) crossings.push({ gate: s.gate, time: s.time, elapsed: s.elapsed })
    if (moves === 114) {
      await step(0, true)
      await p.screenshot({ path: 'verification/mouse-course.png' })
    }
  }
  report.race = { moves, crossings, elapsed: s.elapsed, state: s.state, crash: s.crash, minimum }
  writeFileSync('verification/mouse-route.json', JSON.stringify(report, null, 2))
  console.log('Mouse flight', {
    departure: report.departure,
    landing: report.landing,
    moves,
    gates: s.gate,
    state: s.state,
    crash: s.crash,
    elapsed: s.elapsed,
  })
  assert.deepEqual(errors, [])
  assert.equal(crossings.length, 14)
  assert.ok(s.complete && s.state === 'finish' && !s.crash)
  console.log('PASS mouse-only takeoff, touchdown, wheel brake and entire Channel Run')
} finally {
  await browser.close()
}
