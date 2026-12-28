import { launch, url, monitor } from './launch.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const browser = await launch()
const results = []
try {
  const p = await browser.newPage({
    viewport: { width: 852, height: 393 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  })
  const errors = monitor(p)
  await p.goto(url + '?qa&manual')
  await p.waitForFunction(() => window.sunward, null, { timeout: 30000 })
  const click = (act) =>
    p
      .locator('button[data-action="' + act + '"]:visible')
      .first()
      .tap({ timeout: 7000 })
  const snap = async (name) => {
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    const dims = await p.evaluate(() => {
      const screen = [innerWidth, innerHeight],
        out = []
      for (const el of document.querySelectorAll('button,[id=stick],[id=slider],h1')) {
        if (!el.getClientRects().length || el.closest('[inert]')) continue
        const r = el.getBoundingClientRect()
        if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5)
          out.push([el.innerText || el.id || el.title, [r.x, r.y, r.width, r.height].map(Math.round)])
      }
      return { screen, out }
    })
    console.log(name, dims)
    results.push({ name, ...dims })
    await p.screenshot({ path: 'verification/' + name + '.png' })
  }
  const advance = (s) =>
    p.evaluate((v) => {
      window.sunward.advance(v)
      return window.sunward.read()
    }, s)
  const cdp = await p.context().newCDPSession(p)
  const send = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
  await snap('phone-main')
  await click('modeNext')
  await snap('phone-takeoff')
  await click('fly')
  await snap('phone-ground')
  const rail = await p.locator('#slider').boundingBox()
  const stick = await p.locator('#stick').boundingBox()
  const thrust = { id: 1, x: rail.x + rail.width / 2, y: rail.y + rail.height - 14 }
  const thumb = { id: 2, x: stick.x + stick.width / 2, y: stick.y + stick.height / 2 }
  await send('touchStart', thrust)
  thrust.y = rail.y + 6
  await send('touchMove', thrust)
  const climb = await advance(13)
  assert.ok(climb.power > 0.99 && !climb.ground && climb.vy > 0)
  await send('touchStart', thrust, thumb)
  thumb.x += stick.width * 0.33
  thumb.y -= stick.height * 0.08
  await send('touchMove', thrust, thumb)
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const bank = await advance(1.6)
  console.log('Multitouch', bank.bank, bank.power, bank.course, bank.y)
  assert.ok(bank.bank > 0.55 && bank.course > 0.07)
  await snap('phone-flight')
  await send('touchEnd')
  const released = await advance(2.1)
  assert.ok(Math.abs(released.bank) < 0.018)
  await click('camera')
  assert.ok((await advance(0.13)).cockpit)
  await snap('phone-cockpit')
  await click('pause')
  await snap('phone-pause')
  await click('controls')
  await snap('phone-guide')
  await click('back')
  await click('home')
  await p.setViewportSize({ width: 390, height: 844 })
  await snap('portrait-main')
  await click('modePrev')
  await snap('portrait-free')
  await click('fly')
  await advance(0.1)
  await snap('portrait-flight')
  await click('map')
  await snap('portrait-map')
  await click('back')
  await click('pause')
  await click('home')
  await p.setViewportSize({ width: 1024, height: 768 })
  await click('craftNext')
  await snap('tablet-main')
  await click('fly')
  await advance(1)
  await snap('tablet-flight')
  await click('pause')
  await click('home')
  await p.setViewportSize({ width: 768, height: 1024 })
  await snap('tablet-portrait')
  await p.setViewportSize({ width: 667, height: 375 })
  await click('modeNext')
  await click('modeNext')
  await snap('small-phone')
  await p.setViewportSize({ width: 320, height: 568 })
  await snap('small-portrait')
  // The jet shows its Stunt control on touch screens; it stays inside the
  // viewport at the smallest sizes and is hidden on the prop aircraft.
  const controlBox = () =>
    p.evaluate(() => {
      const el = document.getElementById('stunt'),
        r = el.getBoundingClientRect()
      return {
        hidden: el.hidden,
        inside:
          r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= -0.5 && r.bottom <= innerHeight + 0.5,
      }
    })
  await click('craftNext')
  await click('fly')
  await advance(0.2)
  const jetStunt = await controlBox()
  assert.ok(!jetStunt.hidden && jetStunt.inside, JSON.stringify(jetStunt))
  await snap('small-jet-flight')
  await p.setViewportSize({ width: 667, height: 375 })
  await advance(0.2)
  const jetStuntWide = await controlBox()
  assert.ok(!jetStuntWide.hidden && jetStuntWide.inside, JSON.stringify(jetStuntWide))
  await snap('small-jet-landscape')
  await click('pause')
  await click('home')
  await click('craftNext') // craft 3: the Halcyon H1 suit
  await click('fly')
  await advance(0.2)
  const suitStunt = await controlBox()
  assert.ok(!suitStunt.hidden && suitStunt.inside, JSON.stringify(suitStunt))
  assert.equal((await p.locator('#stunt').textContent()).trim(), 'Boost')
  await snap('small-suit-flight')
  await click('pause')
  await click('home')
  await click('craftNext') // craft 4: the Halcyon W1 wing suit also shows Boost
  await click('fly')
  await advance(0.2)
  assert.ok(!(await controlBox()).hidden)
  await click('pause')
  await click('home')
  await click('craftNext') // wraps back to the Swift
  await click('fly')
  await advance(0.2)
  assert.equal((await controlBox()).hidden, true)
  await snap('small-prop-flight')
  writeFileSync(
    'verification/touch-results.json',
    JSON.stringify({ results, climb, bank, released, errors }, null, 2),
  )
  assert.deepEqual(
    results.flatMap((r) => r.out),
    [],
  )
  assert.equal(errors.length, 0)
} finally {
  await browser.close()
}
