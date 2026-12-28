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
  assert.equal((await read()).craft, 4)
  assert.equal((await read()).kind, 'suit')
  assert.equal(await p.locator('#craftName').textContent(), 'Halcyon W1')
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
  assert.ok(
    typeof s.suit.omegaX === 'number' &&
      typeof s.suit.gLoad === 'number' &&
      typeof s.suit.hover === 'boolean' &&
      typeof s.suit.assist === 'string' &&
      s.suit.stabilizer === true &&
      s.suit.stabilizerRecovering === false,
    'suit QA telemetry complete',
  )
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
  assert.equal(s.suit.hover, true, 'hover helper reads hover hold')
  assert.equal(s.suit.assist, 'hover')
  await capture('suit-hover')

  // Keyboard arrows: Left/Right strafe, then settle back to hover.
  await p.keyboard.down('ArrowRight')
  s = await step(1.4)
  await p.keyboard.up('ArrowRight')
  assert.ok(s.bank > 0.25 && s.suit.hover === false, `arrow strafe bank ${s.bank}`)
  await step(5)
  s = await read()
  assert.ok(Math.abs(s.bank) < 0.03 && s.v < 0.5, 'strafe release settles')
  assert.equal(s.x > hx + 1, true, 'strafed right of hold point')

  // Forward flight, then boost engages and drains the capacitor.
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

  // Brake to a hover.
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
  await step(5)
  await p.keyboard.up('w')
  // Let the fast climb coast to its apex and settle before cutting the lifters.
  for (let i = 0; i < 14 && Math.abs((await read()).vy) > 0.6; i++) await step(0.4)
  s = await read()
  const preFall = s.agl
  assert.ok(preFall > 60, `climbed for free fall agl ${preFall}`)
  assert.ok(Math.abs(s.vy) < 0.6, `climb settled after release vy ${s.vy}`)

  // Free fall by cutting the lifters (X), then recover.
  await p.keyboard.down('x')
  s = await step(1.6)
  assert.ok(s.suit.idle, 'X cuts the lifters into free fall')
  assert.ok(s.vy < -8, `falling vy ${s.vy}`)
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

  // Stabilizer toggle (Z): off = manual thruster-suit, no auto-level or hover;
  // on = the assist levels out and returns to a hover. The HUD chip tracks it.
  await step(0.6)
  await p.keyboard.press('z')
  s = await step(0.05, 60, true)
  assert.equal(s.suit.stabilizer, false)
  assert.equal(s.suit.assist, 'manual')
  assert.equal(s.suit.hover, false)
  const chip = p.locator('#stabChip')
  const chipText = async () => (await chip.textContent()).replace(/\s+/g, ' ').trim()
  assert.equal(await chipText(), 'STAB OFF')
  assert.equal(await chip.evaluate((el) => el.classList.contains('off')), true)
  assert.equal(await p.locator('#notice').textContent(), 'Stabilizer off · Manual control')
  // Manual stick commands body pitch rate and the attitude stays put on release.
  await p.keyboard.down('ArrowUp')
  await p.keyboard.down('w')
  s = await step(0.6)
  assert.ok(s.suit.omegaX < -1 && s.tilt > 0.35, `manual pitch ${s.suit.omegaX} tilt ${s.tilt}`)
  const manualTilt = s.tilt
  await p.keyboard.up('ArrowUp')
  await p.keyboard.up('w')
  s = await step(0.8)
  assert.equal(s.crash, '', 'manual stays airborne')
  const coastTilt = s.tilt
  assert.ok(coastTilt > 0.4, `manual holds attitude ${coastTilt} vs ${manualTilt}`)
  assert.ok(Math.abs(s.suit.omegaX) < 0.05, `manual rate damp ${s.suit.omegaX}`)
  // Still no auto-level after coasting: attitude stays where the pilot left it.
  s = await step(1.0)
  assert.equal(s.crash, '', 'manual coast stays airborne')
  assert.ok(
    Math.abs(s.tilt - coastTilt) < 0.08 && s.tilt > 0.4,
    `manual no auto-level ${s.tilt} vs ${coastTilt}`,
  )
  // Hand control back: the assist levels out and settles to a hover.
  await p.keyboard.press('z')
  s = await step(0.05, 60, true)
  assert.equal(s.suit.stabilizer, true)
  assert.equal(await p.locator('#notice').textContent(), 'Stabilizer on · Assisted flight')
  assert.ok((await chipText()).startsWith('STAB'))
  assert.equal(await chip.evaluate((el) => el.classList.contains('off')), false)
  let recoveredHover = false
  for (let i = 0; i < 20 && !recoveredHover; i++) {
    s = await step(0.5, 60, true)
    assert.equal(s.crash, '', `stabilizer re-engage crash at ${s.time}`)
    recoveredHover = s.suit.hover && s.tilt < 0.06
  }
  assert.ok(
    recoveredHover,
    `re-engaged stabilizer settles: ${JSON.stringify({ tilt: s.tilt, hover: s.suit.hover, v: s.v, vy: s.vy, guard: s.suit.stabilizerRecovering })}`,
  )
  assert.equal(await chipText(), 'STAB ON')
  report.manual = { tilt: manualTilt, agl: s.agl }

  // Ground start -> lift off vertically.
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

  // Pad landing: approach -> sink with S -> soft touchdown.
  await home()
  await p.keyboard.press('ArrowDown') // approach -> Pad landing
  assert.equal(await p.locator('#modeName').textContent(), 'Pad landing')
  await p.keyboard.press('Enter')
  s = await step(0.2)
  assert.ok(!s.ground && s.agl > 15, `approach start agl ${s.agl}`)
  await p.keyboard.down('s')
  let landed = false
  for (let i = 0; i < 48 && !landed; i++) {
    s = await step(0.5)
    assert.equal(s.crash, '', `landing crash at ${JSON.stringify(s)}`)
    landed = s.ground && s.landed
  }
  await p.keyboard.up('s')
  assert.ok(landed, 'soft landing')
  assert.equal(s.suit.landing, 'locked', 'landed state reported')
  assert.ok(s.landing > 0 && s.landing < 1.5, `soft touchdown rate ${s.landing}`)
  report.landing = { rate: s.landing, agl: s.agl }
  await capture('suit-landed')

  // Mouse steering: pointer offset commands forward and strafe.
  await home()
  await p.keyboard.press('ArrowDown') // approach -> course
  await p.keyboard.press('ArrowDown') // course -> free
  assert.equal(await p.locator('#modeName').textContent(), 'Free flight')
  await p.keyboard.press('Enter')
  await step(0.2)
  const m0 = await read()
  await p.mouse.click(683, 384)
  assert.equal((await step(0)).steering, true)
  await p.mouse.move(683 + 240, 384 - 110, { steps: 4 })
  s = await step(2.4)
  assert.ok(s.v > 8, `mouse forward speed ${s.v}`)
  assert.ok(s.x > m0.x + 0.5, `mouse strafe x ${s.x - m0.x}`)
  await p.mouse.move(683, 384, { steps: 4 })
  await step(5.5)
  s = await read()
  assert.ok(s.v < 1 && Math.abs(s.bank) < 0.05, `mouse release settles v=${s.v}`)
  await p.mouse.click(683, 384)
  assert.equal((await step(0)).steering, false)
  report.mouse = { speed: s.v }

  // Real-input supersonic dash on the Channel Run start: Shift + ArrowUp from
  // the 298 m course spawn reaches Mach 1.05+ and shows the OVERSPEED caution.
  await home()
  for (let i = 0; i < 3; i++) await p.keyboard.press('ArrowDown')
  assert.equal(await p.locator('#modeName').textContent(), 'Channel Run')
  await p.keyboard.press('Enter')
  s = await step(0.2)
  assert.equal(s.mode, 'course')
  await p.keyboard.down('ArrowUp')
  await step(3) // settle into the cruise lean before the burn
  await p.keyboard.down('Shift')
  let maxMach = 0,
    sawOverspeed = false,
    overspeedText = ''
  for (let i = 0; i < 30; i++) {
    s = await step(0.35)
    assert.equal(s.crash, '', `supersonic dash crash at ${s.time}`)
    if (s.suit.mach > maxMach) maxMach = s.suit.mach
    if (!sawOverspeed && s.suit.mach > 1.05) {
      await capture('suit-overspeed')
      overspeedText = await p.locator('#notice').textContent()
      sawOverspeed = overspeedText.startsWith('OVERSPEED')
    }
    if (!s.suit.boosting && i > 8) break
  }
  await p.keyboard.up('Shift')
  await p.keyboard.up('ArrowUp')
  assert.ok(maxMach > 1.05 && maxMach < 1.15, `real-input boost max mach ${maxMach}`)
  assert.ok(sawOverspeed && overspeedText.startsWith('OVERSPEED'), `overspeed notice "${overspeedText}"`)
  s = await step(0.4)
  assert.equal(s.suit.boosting, false, 'boost stops on key release')
  assert.ok(s.suit.charge < 0.1, `capacitor drained ${s.suit.charge}`)
  report.supersonic = { maxMach, overspeedText }
  // Gate retry in the suit: B relaunches at the previous gate (same target,
  // fresh 65 m/s trim) and adds the five second penalty.
  assert.ok(s.gate >= 1, `dash crossed a gate (index ${s.gate})`)
  const before = s
  await p.keyboard.press('b')
  s = await step(0.1)
  assert.equal(s.state, 'flying')
  assert.equal(s.gate, before.gate, `retry keeps the target gate (${before.gate} -> ${s.gate})`)
  assert.ok(s.v > 55 && s.v < 75, `retry relaunch speed ${s.v}`)
  assert.ok(
    Math.hypot(s.x - before.x, s.y - before.y, s.z - before.z) > 200,
    'retry relaunched at the previous gate',
  )
  assert.ok(
    s.elapsed > before.elapsed + 4 && s.elapsed < before.elapsed + 6.5,
    `retry penalty applied (${before.elapsed} -> ${s.elapsed})`,
  )
  report.retry = { gate: s.gate, speed: s.v, penalty: s.elapsed - before.elapsed }
  await p.keyboard.press('Escape')
  await click('home')

  // Best-time storage has four slots (existing saves migrate).
  const best = await p.evaluate(
    () => JSON.parse(localStorage.getItem('sunward.aster.v1') || '{}').best || null,
  )
  report.best = best
  assert.ok(best === null || best.length === 5, `best slots ${JSON.stringify(best)}`)

  // Touch: suit controls (ALT label, Boost, Brake) fit small viewports; ALT
  // slider thumb follows the live lift demand; stick and Boost fly the suit.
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
  const tadv = async (seconds, paint = true) =>
    tp.evaluate(
      ([sec, pt]) => {
        window.sunward.advance(sec, 60, pt)
        return window.sunward.read()
      },
      [seconds, paint],
    )
  await tap('craftNext')
  await tap('craftNext')
  await tap('craftNext')
  assert.equal(await tp.evaluate(() => window.sunward.read().craft), 3)
  await tap('fly')
  await tadv(0.3)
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
      const sb = document.getElementById('stab')
      const chip = document.getElementById('stabChip')
      const sr = s.getBoundingClientRect()
      const br = b.getBoundingClientRect()
      const sbr = sb.getBoundingClientRect()
      const hint = document.getElementById('hint')
      const hr = hint.getBoundingClientRect()
      const sl = document.getElementById('slider').getBoundingClientRect()
      const st = document.getElementById('stick').getBoundingClientRect()
      const overlaps = (a, b) =>
        !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom)
      return {
        out,
        stuntVisible: !s.hidden && sr.width > 0,
        stuntLabel: s.textContent,
        overlap: overlaps(sr, br),
        sliderLabel: document.querySelector('#slider span')?.textContent,
        hintText: hint.hidden ? '' : hint.innerText.trim(),
        hintInside:
          hr.left >= -0.5 && hr.right <= innerWidth + 0.5 && hr.top >= -0.5 && hr.bottom <= innerHeight + 0.5,
        hintCoversSlider: !hint.hidden && overlaps(hr, sl),
        noticeCoversStats:
          !document.getElementById('notice').hidden &&
          overlaps(
            document.getElementById('notice').getBoundingClientRect(),
            document.querySelector('.stats').getBoundingClientRect(),
          ),
        thumbTop: document.querySelector('#slider b').style.top,
        aria: document.getElementById('slider').getAttribute('aria-valuenow'),
        chipText: chip.hidden ? '' : chip.textContent.replace(/\s+/g, ' ').trim(),
        stabVisible: !sb.hidden && sbr.width > 0,
        stabLabel: sb.textContent,
        stabInside:
          sbr.left >= -0.5 &&
          sbr.right <= innerWidth + 0.5 &&
          sbr.top >= -0.5 &&
          sbr.bottom <= innerHeight + 0.5,
        stabClear: !overlaps(sbr, sr) && !overlaps(sbr, br) && !overlaps(sbr, sl) && !overlaps(sbr, st),
        stabClass: sb.className,
      }
    })
  const l1 = await layout()
  assert.deepEqual(l1.out, [], 'landscape overflow')
  assert.ok(l1.stuntVisible && !l1.overlap, JSON.stringify(l1))
  assert.equal(l1.stuntLabel, 'Boost')
  assert.equal(l1.sliderLabel, 'ALT')
  assert.equal(l1.aria, '50')
  assert.ok(l1.stabVisible && l1.stabInside && l1.stabClear, `STAB layout ${JSON.stringify(l1)}`)
  assert.equal(l1.stabLabel, 'Stab')
  assert.equal(l1.chipText, 'STAB ON')
  assert.ok(!l1.hintCoversSlider && l1.hintInside, `hint layout ${JSON.stringify(l1)}`)
  assert.ok(!l1.noticeCoversStats, `notice layout ${JSON.stringify(l1)}`)
  assert.ok(!/lift off/i.test(l1.hintText), `free-flight hint copy "${l1.hintText}"`)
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
    assert.ok(!l.hintCoversSlider && l.hintInside, `hint layout at ${w}x${h}: ${JSON.stringify(l)}`)
    assert.ok(!l.noticeCoversStats, `notice layout at ${w}x${h}: ${JSON.stringify(l)}`)
    assert.ok(l.stabVisible && l.stabInside && l.stabClear, `STAB layout at ${w}x${h}: ${JSON.stringify(l)}`)
    if (w === 320) await tp.screenshot({ path: `verification/suit-touch-${w}x${h}.png` })
  }
  // Touch flight at 852x393: ALT slider -> climb with live thumb feedback.
  await tp.setViewportSize({ width: 852, height: 393 })
  const cdp = await tp.context().newCDPSession(tp)
  const send = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts })
  const frames = () =>
    tp.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const railBox = await tp.locator('#slider').boundingBox()
  const stickBox = await tp.locator('#stick').boundingBox()
  const altPt = { id: 1, x: railBox.x + railBox.width / 2, y: railBox.y + railBox.height - 16 }
  await send('touchStart', altPt)
  altPt.y = railBox.y + 10
  await send('touchMove', altPt)
  await frames()
  let ts = await tadv(1.2)
  assert.ok(ts.vy > 2, `ALT slider climbs vy ${ts.vy}`)
  const lUp = await layout()
  assert.ok(Number(lUp.aria) > 80, `ALT slider aria while climbing ${lUp.aria}`)
  assert.ok(lUp.thumbTop !== '', `thumb moved ${lUp.thumbTop}`)
  await tp.screenshot({ path: 'verification/suit-touch-alt.png' })
  // Add the stick pushed forward for flight while the ALT finger is still held.
  const stickPt = { id: 2, x: stickBox.x + stickBox.width / 2, y: stickBox.y + stickBox.height / 2 }
  await send('touchStart', altPt, stickPt)
  stickPt.y = stickBox.y + stickBox.height * 0.12
  await send('touchMove', altPt, stickPt)
  await frames()
  ts = await tadv(2.2, false)
  assert.ok(ts.v > 12, `touch stick forward speed ${ts.v}`)
  await send('touchEnd')
  await frames()
  ts = await tadv(0.5)
  const lRel = await layout()
  assert.ok(Math.abs(Number(lRel.aria) - 50) <= 6, `ALT slider springs back to hover ${lRel.aria}`)
  // Boost button while moving forward.
  await tp.screenshot({ path: 'verification/suit-touch-flight.png' })
  const stBox = await tp.locator('#stunt').boundingBox()
  const boostPt = { id: 3, x: stBox.x + stBox.width / 2, y: stBox.y + stBox.height / 2 }
  stickPt.y = stickBox.y + stickBox.height / 2
  await send('touchStart', stickPt)
  stickPt.y = stickBox.y + stickBox.height * 0.12
  await send('touchMove', stickPt)
  await send('touchStart', stickPt, boostPt)
  await send('touchMove', stickPt, boostPt)
  await frames()
  ts = await tadv(1.4, false)
  assert.ok(ts.suit.boosting && ts.suit.charge < 0.92, `touch boost ${JSON.stringify(ts.suit)}`)
  await send('touchEnd')
  await frames()
  ts = await tadv(0.3, false)
  assert.equal(ts.suit.boosting, false, 'touch boost released')
  // Tap STAB: stabilizer off shows on the button and chip; tap again restores it.
  await tp.locator('#stab').tap()
  ts = await tadv(0.2, true)
  assert.equal(ts.suit.stabilizer, false, 'touch STAB toggles stabilizer off')
  const ltOff = await layout()
  assert.equal(ltOff.chipText, 'STAB OFF')
  assert.ok(ltOff.stabClass.includes('off'), `STAB off class ${ltOff.stabClass}`)
  await tp.locator('#stab').tap()
  ts = await tadv(0.2, true)
  assert.equal(ts.suit.stabilizer, true, 'touch STAB toggles stabilizer back on')
  const ltOn = await layout()
  assert.ok(/^STAB (ON|RECOVER)$/.test(ltOn.chipText), `STAB on chip ${ltOn.chipText}`)
  assert.ok(!ltOn.stabClass.includes('off'), `STAB on class ${ltOn.stabClass}`)
  report.touch = {
    ...l1,
    altAria: lUp.aria,
    bottomAria: lRel.aria,
    touchSpeed: ts.v,
    stab: [ltOff.chipText, ltOn.chipText],
  }
  assert.deepEqual(touchErrors, [])

  assert.deepEqual(errors, [])
  assert.deepEqual(requests, [])
  writeFileSync('verification/suit-browser.json', JSON.stringify({ ...report, errors, touchErrors }, null, 2))
  console.log(
    'PASS suit browser: craft cycle, hover, strafe, forward, boost, brake, visor, freefall recovery, stabilizer manual mode, launch, pad landing, mouse steering, supersonic dash, touch layouts, STAB and flight',
  )
} finally {
  await browser.close()
}
