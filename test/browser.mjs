import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { launch, url, monitor } from './launch.mjs'

mkdirSync('verification', { recursive: true })
const browser = await launch()
try {
  const p = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const errors = monitor(p),
    requests = [],
    report = { browser: browser.version(), errors, requests, fields: [] }
  p.on('request', (r) => {
    if (/^https?:/i.test(r.url())) requests.push(r.url())
  })
  await p.context().setOffline(true)
  await p.goto(url + '?qa&manual')
  await p.waitForFunction(() => !!window.sunward, null, { timeout: 30000 })
  const click = (act) =>
    p
      .locator('button[data-action="' + act + '"]:visible')
      .first()
      .click({ timeout: 6000 })
  const step = async (seconds, hz = 60, paint = false) =>
    p.evaluate(
      ([s, h, d]) => {
        window.sunward.advance(s, h, d)
        return window.sunward.read()
      },
      [seconds, hz, paint],
    )
  const key = (k) => p.keyboard.press(k)
  const capture = async (name) => {
    await step(0, 60, true)
    await p.screenshot({ path: 'verification/' + name + '.png' })
  }
  const read = () => p.evaluate(() => window.sunward.read())
  const home = async () => {
    if ((await read()).state === 'flying') await key('Escape')
    await click('home')
    assert.equal((await read()).state, 'home')
  }
  assert.equal((await read()).state, 'home')
  await key('Enter')
  const steady = await step(1)
  assert.ok(steady.state === 'flying' && steady.mode === 'free' && steady.v > 55)
  await p.keyboard.down('ArrowRight')
  const right = await step(2)
  await p.keyboard.up('ArrowRight')
  assert.ok(right.course > 0.4 && right.bank > 1.0)
  const level = await step(2)
  assert.ok(Math.abs(level.bank) < 0.01)
  await key('Escape')
  const paused = await step(10)
  assert.equal(paused.time, level.time)
  assert.equal(paused.state, 'pause')
  await click('settings')
  await click('units')
  await click('invert')
  await click('back')
  await click('resume')
  await key('r')
  await p.keyboard.down('ArrowUp')
  assert.ok((await step(0.9)).vy < -0.5)
  await p.keyboard.up('ArrowUp')
  await key('Escape')
  await click('settings')
  await click('invert')
  await click('units')
  await click('back')
  await click('resume')
  await key('c')
  assert.equal((await read()).cockpit, true)
  await key('c')
  await key('m')
  const rect = await p.locator('#chart').boundingBox()
  await p.mouse.click(rect.x + rect.width * 0.731, rect.y + rect.height * 0.304)
  const map = await read()
  assert.equal(map.pin.name, 'Gull Point')
  await click('clearPin')
  assert.ok(!(await read()).pin)
  await key('Escape')
  assert.equal((await read()).state, 'flying')
  await key('h')
  assert.equal(await p.locator('#instruments').isVisible(), false)
  await key('h')
  assert.ok(await p.locator('#instruments').isVisible())
  await key('v')
  await key('v')
  await key('r')
  await p.keyboard.down('s')
  await p.keyboard.down('ArrowUp')
  let stall
  for (let i = 0; i < 155; i++) {
    stall = await step(0.1)
    if (stall.stall) break
  }
  assert.ok(stall.stall)
  await capture('stall')
  await p.keyboard.up('ArrowUp')
  await p.keyboard.up('s')
  await key('f')
  const recovered = await step(8, 144)
  assert.ok(!recovered.stall && recovered.power === 1 && recovered.vy > 0 && recovered.stalls === 1)
  await key('r')
  await p.keyboard.down('ArrowDown')
  const crash = await step(16)
  await p.keyboard.up('ArrowDown')
  assert.equal(crash.state, 'crash')
  assert.equal(crash.crash, 'Water contact')
  await capture('crash')
  await key('r')
  const reset = await read()
  assert.equal(reset.crash, '')
  assert.equal(reset.time, 0)
  assert.equal(reset.state, 'flying')
  report.keyboard = {
    steady,
    bank: right.bank,
    track: right.course,
    levelBank: level.bank,
    pausedAt: paused.time,
    waypoint: map.pin,
    stall: stall.v,
    recovery: recovered.v,
    crash: crash.crash,
    reset: reset.state,
  }
  await home()
  // Measure fixed-step equivalence through the actual browser input pipeline.
  const samples = []
  for (const hz of [30, 60, 90, 120, 144, 240]) {
    await key('Enter')
    await key('f')
    await p.keyboard.down('ArrowLeft')
    await step(2, hz)
    await p.keyboard.up('ArrowLeft')
    const s = await step(2, hz)
    const v = [s.x, s.y, s.z, s.course, s.bank, s.v, s.power, s.quat]
    if (samples.length) assert.deepEqual(v, samples[0].v)
    assert.equal(s.power, 1)
    samples.push({ hz, v })
    await home()
  }
  report.frameRates = samples
  await key('ArrowDown')
  for (let craft = 0; craft < 3; craft++) {
    if (craft) await key('ArrowRight')
    for (let field = 0; field < 3; field++) {
      const before = await read()
      assert.ok(before.selection === 'takeoff' && before.craft === craft && before.field === field)
      await key('Enter')
      await key('f')
      const departure = await step(17, 144)
      assert.ok(
        departure.power === 1 && departure.state === 'flying' && !departure.ground && departure.agl > 15,
        JSON.stringify(departure),
      )
      const climb = await step(31)
      assert.equal(climb.crash, '')
      await home()
      await key('ArrowDown')
      await key('Enter')
      if (!craft && !field) await capture('final-approach')
      const touchdown = await step(craft ? 50 : 37.5)
      assert.ok(
        touchdown.landed && touchdown.ground && touchdown.state === 'flying',
        JSON.stringify(touchdown),
      )
      await p.keyboard.down('Space')
      // The jet touches down faster and needs a little longer to brake to rest.
      const stop = await step(craft === 2 ? 11.5 : 9)
      await p.keyboard.up('Space')
      assert.ok(stop.landed && stop.ground && stop.v < 0.3 && stop.crash === '')
      if (!craft && !field) await capture('touchdown')
      report.fields.push({
        craft,
        field,
        departureAGL: departure.agl,
        climbAGL: climb.agl,
        sink: touchdown.landing,
        stop: stop.v,
      })
      await home()
      await key('ArrowUp')
      await click('fieldNext')
    }
  }
  // Jet cobra through real keyboard input: Shift + full back at full throttle.
  await key('ArrowUp')
  await key('Enter')
  await key('f')
  await p.keyboard.down('Shift')
  await p.keyboard.down('ArrowUp')
  const hoisted = await step(1.4, 60, true)
  await p.keyboard.up('ArrowUp')
  await p.keyboard.up('Shift')
  await p.keyboard.up('f')
  assert.ok(hoisted.highAlpha && hoisted.alpha > 1 && hoisted.craft === 2, JSON.stringify(hoisted))
  await capture('cobra')
  const jetRecovered = await step(6, 60, true)
  assert.ok(
    !jetRecovered.highAlpha && jetRecovered.crash === '' && jetRecovered.state === 'flying',
    JSON.stringify(jetRecovered),
  )
  report.jet = { hoisted, recovered: jetRecovered }
  await home()
  await key('ArrowRight')
  assert.equal((await read()).craft, 3)
  await key('ArrowRight')
  assert.equal((await read()).craft, 4)
  await key('ArrowRight')
  assert.equal((await read()).craft, 0)
  await key('ArrowDown')
  await key('ArrowDown')
  await key('ArrowDown')
  await key('Enter')
  const gate = await step(17)
  assert.equal(gate.gate, 1)
  await key('b')
  const retry = await read()
  assert.equal(retry.gate, gate.gate)
  assert.ok(Math.abs(retry.elapsed - gate.elapsed - 5) < 0.001)
  report.retryPenalty = retry.elapsed - gate.elapsed
  await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  assert.equal((await read()).state, 'pause')
  await click('resume')
  const canLose = await p.evaluate(() => {
    const gl = document.querySelector('#world').getContext('webgl2')
    window.loss = gl.getExtension('WEBGL_lose_context')
    if (!window.loss) return false
    window.loss.loseContext()
    return true
  })
  if (canLose) {
    await p.waitForFunction(() => window.sunward.read().blocked)
    await p.evaluate(() => window.loss.restoreContext())
    await p.waitForFunction(() => !window.sunward.read().blocked)
    assert.equal((await read()).state, 'pause')
    await click('resume')
    assert.ok((await step(0.6, 60, true)).calls > 10)
  }
  report.contextRestored = canLose
  writeFileSync('verification/browser.json', JSON.stringify(report, null, 2))
  assert.deepEqual(errors, [])
  assert.deepEqual(requests, [])
  console.log(
    'PASS offline, inputs, stall recovery, crash reset, pause, map, settings, 6 render rates, 9 runway combinations, jet cobra, gate retry, WebGL restore',
  )
  console.log(report.fields)
} finally {
  await browser.close()
}
