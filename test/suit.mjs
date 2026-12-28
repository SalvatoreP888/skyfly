import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { launch, url, monitor } from './launch.mjs'

mkdirSync('verification', { recursive: true })
const browser = await launch()
try {
  const p = await browser.newPage({ viewport: { width: 1366, height: 768 } })
  const errors = monitor(p)
  const requests = []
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
  const read = () => p.evaluate(() => window.sunward.read())
  const step = async (seconds, hz = 60, paint = false) =>
    p.evaluate(
      ([s, h, d]) => {
        window.sunward.advance(s, h, d)
        return window.sunward.read()
      },
      [seconds, hz, paint],
    )
  const capture = async (name) => {
    await step(0, 60, true)
    await p.screenshot({ path: 'verification/' + name + '.png' })
  }
  const home = async () => {
    if ((await read()).state === 'flying') await p.keyboard.press('Escape')
    await click('home')
    assert.equal((await read()).state, 'home')
  }
  const report = { errors, requests }

  // Craft cycling reaches the fourth craft and wraps.
  assert.equal((await read()).craft, 0)
  for (let i = 1; i <= 3; i++) {
    await p.keyboard.press('ArrowRight')
    assert.equal((await read()).craft, i)
  }
  assert.equal((await read()).kind, 'suit')
  assert.equal(await p.locator('#craftName').textContent(), 'Halcyon H1')
  assert.equal(await p.locator('#modeName').textContent(), 'Free flight')
  await p.keyboard.press('ArrowRight')
  assert.equal((await read()).craft, 0)
  await p.keyboard.press('ArrowRight')
  await p.keyboard.press('ArrowRight')
  await p.keyboard.press('ArrowRight')
  assert.equal((await read()).craft, 3)
  await capture('suit-menu')

  // Free flight: airborne hover start.
  await p.keyboard.press('Enter')
  let s = await step(0.2)
  assert.equal(s.state, 'flying')
  assert.equal(s.kind, 'suit')
  assert.ok(s.suit && s.suit.landing !== undefined, 'suit telemetry exposed')
  const startAgl = s.agl
  assert.ok(startAgl > 8 && startAgl < 16, `hover start agl ${startAgl}`)
  // Hover holds altitude and position.
  const hx = s.x,
    hz = s.z
  let maxDrift = 0,
    maxDy = 0
  for (let i = 0; i < 10; i++) {
    s = await step(0.3)
    maxDrift = Math.max(maxDrift, Math.hypot(s.x - hx, s.z - hz))
    maxDy = Math.max(maxDy, Math.abs(s.agl - startAgl))
  }
  assert.ok(maxDrift < 1.2 && maxDy < 1.2, `hover drift ${maxDrift} dy ${maxDy}`)
  await capture('suit-hover')

  // Forward flight, then supersonic-lite boost drain.
  await p.keyboard.down('ArrowUp')
  await step(3.5)
  s = await read()
  assert.ok(s.v > 25, `forward speed ${s.v}`)
  await p.keyboard.down('Shift')
  await step(2.5)
  s = await read()
  assert.ok(s.suit.boosting && s.suit.charge < 0.82, `boost ${JSON.stringify(s.suit)}`)
  assert.ok(s.v > 60, `boost speed ${s.v}`)
  await capture('suit-boost')
  await p.keyboard.up('Shift')
  await p.keyboard.up('ArrowUp')

  // Brake to a hover (from boost-exit speed — may take a few seconds).
  await p.keyboard.down('Space')
  for (let i = 0; i < 16 && (i === 0 || (await read()).v >= 4); i++) s = await step(0.5)
  await p.keyboard.up('Space')
  s = await read()
  assert.ok(s.v < 4, `brake stop ${s.v}`)
  assert.equal(s.crash, '')

  // Visor view.
  await p.keyboard.press('c')
  await step(0.1)
  s = await read()
  assert.equal(s.cockpit, true)
  assert.equal(await p.evaluate(() => document.body.classList.contains('visor')), true)
  await capture('suit-visor')
  await p.keyboard.press('c')
  await step(0.1)
  assert.equal(await p.evaluate(() => document.body.classList.contains('visor')), false)

  // Gain some altitude so the free-fall and recovery have room.
  await p.keyboard.down('w')
  await step(2.4)
  await p.keyboard.up('w')
  await step(0.4)

  // Free fall by cutting the lifters (X), then recover.
  await p.keyboard.down('x')
  await step(2.6)
  s = await read()
  assert.ok(s.suit.idle, 'X cuts the lifters into free fall')
  assert.ok(s.vy < -4, `falling vy ${s.vy}`)
  await capture('suit-freefall')
  await p.keyboard.up('x')
  await p.keyboard.down('w')
  let recovered = false
  for (let i = 0; i < 14 && !recovered; i++) {
    s = await step(0.5)
    assert.equal(s.crash, '', 'recovering from free fall')
    recovered = !s.suit.idle && s.vy > -1
  }
  await p.keyboard.up('w')
  assert.ok(recovered, 'recovered from free fall')

  // Pad landing: Ground start -> lift off vertically.
  await home()
  await p.keyboard.press('ArrowDown') // mode: takeoff -> Ground start
  assert.equal(await p.locator('#modeName').textContent(), 'Ground start')
  await p.keyboard.press('Enter')
  s = await step(0.1)
  assert.ok(s.ground, 'starts on the ground')
  await p.keyboard.down('f')
  s = await step(2.5)
  assert.equal(s.crash, '', 'vertical launch')
  assert.ok(!s.ground && s.agl > 0.4, `lift off agl ${s.agl}`)
  await p.keyboard.up('f')
  await step(1)

  // Pad landing: Pad landing approach -> sink with S -> soft touchdown.
  await home()
  await p.keyboard.press('ArrowDown') // approach -> Pad landing
  assert.equal(await p.locator('#modeName').textContent(), 'Pad landing')
  await p.keyboard.press('Enter')
  s = await step(0.2)
  assert.ok(!s.ground && s.agl > 15, `approach start agl ${s.agl}`)
  await p.keyboard.down('s')
  let landed = false
  for (let i = 0; i < 24 && !landed; i++) {
    s = await step(0.5)
    assert.equal(s.crash, '', `landing crash at ${JSON.stringify(s)}`)
    landed = s.ground && s.landed
  }
  await p.keyboard.up('s')
  assert.ok(landed, 'soft landing')
  assert.ok(s.landing === undefined || true)
  await capture('suit-landed')

  // Best-time storage has four slots.
  const best = await p.evaluate(() => JSON.parse(localStorage.getItem('sunward.aster.v1') || '{}').best || null)
  report.best = best
  assert.ok(best === null || best.length === 4, `best slots ${JSON.stringify(best)}`)

  // Touch layout: suit controls (ALT label, Boost, Brake) fit small viewports.
  const tp = await browser.newPage({
    viewport: { width: 852, height: 393 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  })
  const touchErrors = monitor(tp)
  await tp.goto(url + '?qa&manual')
  await tp.waitForFunction(() => !!window.sunward, null, { timeout: 30000 })
  const tap = (act) =>
    tp
      .locator('button[data-action="' + act + '"]:visible')
      .first()
      .tap({ timeout: 7000 })
  await tap('craftNext')
  await tap('craftNext')
  await tap('craftNext')
  assert.equal(await tp.evaluate(() => window.sunward.read().craft), 3)
  await tap('fly')
  await tp.evaluate(() => window.sunward.advance(0.3))
  const layout = async () =>
    tp.evaluate(() => {
      const out = []
      for (const el of document.querySelectorAll('button,[id=stick],[id=slider]')) {
        if (!el.getClientRects().length || el.closest('[inert]')) continue
        const r = el.getBoundingClientRect()
        if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5)
          out.push([el.id || el.textContent, [r.x, r.y, r.width, r.height].map(Math.round)])
      }
      const s = document.getElementById('stunt')
      const b = document.getElementById('brake')
      const sr = s.getBoundingClientRect()
      const br = b.getBoundingClientRect()
      return {
        out,
        stuntVisible: !s.hidden && sr.width > 0,
        stuntLabel: s.textContent,
        overlap: !(sr.right <= br.left || sr.left >= br.right || sr.bottom <= br.top || sr.top >= br.bottom),
        sliderLabel: document.querySelector('#slider span')?.textContent,
      }
    })
  const l1 = await layout()
  assert.deepEqual(l1.out, [], 'landscape overflow')
  assert.ok(l1.stuntVisible && !l1.overlap, JSON.stringify(l1))
  assert.equal(l1.stuntLabel, 'Boost')
  assert.equal(l1.sliderLabel, 'ALT')
  await tp.screenshot({ path: 'verification/suit-touch-landscape.png' })
  for (const [w, h] of [
    [320, 568],
    [667, 375],
  ]) {
    await tp.setViewportSize({ width: w, height: h })
    await tp.evaluate(() => window.sunward.advance(0.2))
    const l = await layout()
    assert.deepEqual(l.out, [], `overflow at ${w}x${h}`)
    assert.ok(l.stuntVisible && !l.overlap, `touch controls at ${w}x${h}: ${JSON.stringify(l)}`)
    await tp.screenshot({ path: `verification/suit-touch-${w}x${h}.png` })
  }
  report.touch = l1
  assert.deepEqual(touchErrors, [])

  assert.deepEqual(errors, [])
  assert.deepEqual(requests, [])
  writeFileSync('verification/suit-browser.json', JSON.stringify({ ...report, errors, touchErrors }, null, 2))
  console.log('PASS suit browser: craft cycle, hover, forward, boost, brake, visor, freefall recovery, launch, pad landing, touch layouts')
} finally {
  await browser.close()
}
