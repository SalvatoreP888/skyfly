import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { launch, monitor } from '../launch.mjs'

const html = readFileSync(new URL('../../releases/Skyfly.html', import.meta.url))
assert.ok(html.equals(readFileSync(new URL('../../dist/index.html', import.meta.url))))
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(html)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port + '/'
const mode = process.argv[2]
const captures = mode === 'captures'
const report = { size: html.length, results: [], requests: [], errors: [] }
let browser
function button(page, name) {
  return page.locator('button[data-do="' + name + '"]:visible').first()
}
async function boot(width, height, touch = false, live = false) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    deviceScaleFactor: 1,
  })
  page.setDefaultTimeout(30000)
  const errors = monitor(page)
  page.on('console', (m) => {
    if (m.type() === 'warning' && /WebGL: INVALID_|GL_INVALID_|WebGL: OUT_OF_MEMORY/.test(m.text())) {
      errors.push(m.text())
    }
  })
  if (process.env.LOG_INPUT) {
    page.on('console', (m) => {
      if (m.type() === 'log') console.log(m.text())
    })
    await page.addInitScript(() => {
      for (const type of [
        'pointerdown',
        'pointermove',
        'pointerup',
        'pointercancel',
        'lostpointercapture',
        'click',
        'touchend',
        'orientationchange',
        'resize',
      ]) {
        addEventListener(
          type,
          (e) =>
            console.log(
              type,
              e.clientX,
              e.clientY,
              e.target?.closest?.('button')?.dataset.do,
              e.target?.id,
              window.skyfly?.read().screen,
              innerWidth,
              innerHeight,
            ),
          true,
        )
      }
    })
  }
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) report.requests.push(r.url())
  })
  await page.goto(url + '?qa' + (live ? '' : '&manual') + (captures ? '&cinema' : ''))
  await page.waitForFunction(() => window.skyfly || document.querySelector('#loading.error'))
  assert.equal(await page.locator('#loading.error').count(), 0, await page.locator('#loading').textContent())
  await page.waitForSelector('#loading', { state: 'hidden' })
  await page.context().setOffline(true)
  const read = () => page.evaluate(() => skyfly.read())
  const advance = (s = 0, draw = true) => page.evaluate(([s, draw]) => skyfly.advance(s, draw), [s, draw])
  const shot = async (name) => {
    await page.screenshot({
      path: 'verification/skyfly-' + name + '.jpg',
      quality: 94,
      animations: 'disabled',
    })
  }
  const click = async (name) => (touch ? button(page, name).tap() : button(page, name).click())
  const press = (k) => page.keyboard.press(k)
  const down = (k) => page.keyboard.down(k)
  const up = (k) => page.keyboard.up(k)
  const done = async (name) => {
    const info = await read()
    assert.deepEqual(errors, [])
    report.results.push({ name, stats: info.stats })
    console.log('PASS', name, info.stats)
    await page.close()
  }
  return { page, click, read, advance, shot, press, down, up, done }
}

async function analog() {
  const { page: p, advance, press, down, up, click, read, shot, done } = await boot(1010, 630)
  // Exercise the standard mapping independently of the host's hardware.
  await p.evaluate(() => {
    const device = {
      index: 1,
      mapping: '',
      connected: true,
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
      axes: [0, 0, 0, 0],
    }
    window.controller = device
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [null, device] })
  })
  const sample = (buttons = {}, axes = [], seconds = 1 / 60, render = false) =>
    p.evaluate(
      ([buttons, axes, seconds, render]) => {
        const device = window.controller
        device.axes = Array.from({ length: 4 }, (_, i) => axes[i] || 0)
        device.buttons.forEach((b, i) => {
          b.value = buttons[i] || 0
          b.pressed = b.value > 0.5
        })
        return skyfly.advance(seconds, render)
      },
      [buttons, axes, seconds, render],
    )
  const tap = async (idx) => {
    const state = await sample({ [idx]: 1 }, [], 1 / 60, idx === 3)
    await sample()
    return state
  }
  assert.equal((await tap(0)).screen, 'home', 'Ignore unknown layouts')
  await p.evaluate(() => (window.controller.mapping = 'standard'))
  assert.equal((await tap(13)).pilot, 'dhor')
  assert.equal((await tap(14)).location, 4)
  assert.equal((await tap(14)).location, 3)
  assert.equal((await tap(8)).screen, 'controls')
  assert.equal(await button(p, 'pad').getAttribute('aria-pressed'), 'true')
  assert.ok(await p.locator('.chart').getByText('Hold R3 and aim').isVisible())
  await shot('pad-controls')
  assert.equal((await tap(1)).screen, 'home')
  assert.equal((await tap(3)).screen, 'styles')
  await tap(13)
  assert.equal(await p.evaluate(() => document.activeElement.dataset.do), 'choose-momentum')
  assert.equal((await tap(0)).screen, 'home')
  // Keep A down after picking a start point. The press is consumed by launch.
  const half = await sample({ 0: 1 }, [0, -0.7], 1.5, true)
  assert.ok(
    half.screen === 'play' && half.speed > 18 && half.speed < 25 && half.pilot === 'dhor',
    JSON.stringify(half),
  )
  const full = await sample({}, [0, -1], 1.2, true)
  assert.ok(full.speed > 46 && full.speed < 48)
  const glance = await sample({ 11: 1 }, [0, -1, 0.8, 0.12], 0.48, true)
  assert.ok(glance.looking && Math.abs(glance.heading - full.heading) < 1e-6)
  for (let i = 0; i < 4; i++) await sample({}, [0, 0, 0.5], 0.12, true)
  const drift = await sample({}, [0, 0, 0.5], 0.12, true)
  assert.ok(drift.coasting && !drift.looking && drift.heading > full.heading + 0.2, JSON.stringify(drift))
  const stop = await sample({ 0: 1 }, [], 1)
  assert.ok(stop.speed < 1 && !stop.coasting)
  const climb = await sample({ 7: 0.54 }, [], 2)
  assert.ok(Math.abs(climb.v[1] - 13) < 0.1 && climb.altitude > stop.altitude + 20)
  const save = await tap(14)
  const boost = await sample({ 10: 1 }, [0, -1], 1)
  assert.ok(boost.speed > 170)
  assert.ok(Math.abs((await tap(15)).altitude - save.altitude) < 1)
  assert.equal((await tap(3)).view, 'visor')
  assert.equal((await tap(3)).view, 'chase')
  assert.equal((await tap(13)).handling, 'acro')
  await sample({ 5: 1 }, [], 0.875)
  const flip = await sample({}, [], 0.4, true)
  assert.ok(flip.up[1] < -0.99)
  const powerOff = await sample({ 2: 1 }, [], 0.25)
  assert.equal(powerOff.phase, 'off')
  assert.equal((await sample({ 2: 1 }, [], 0.25, true)).phase, 'off')
  await sample()
  assert.equal((await tap(2)).phase, 'fly')
  const level = await sample({ 0: 1 }, [], 1)
  assert.ok(level.up[1] > 0.999 && level.speed < 0.1)
  assert.equal((await tap(8)).screen, 'photo')
  await sample({}, [0, -0.5, 0.6], 0.3, true)
  assert.ok(!(await read()).replay.auto)
  assert.ok(!(await tap(0)).replay.playing)
  const pos = (await read()).replay.position
  assert.ok((await tap(15)).replay.position > pos + 0.22)
  assert.equal((await tap(1)).screen, 'play')
  assert.equal((await tap(9)).screen, 'pause')
  assert.equal((await tap(9)).screen, 'play')
  await sample({}, [0, -1], 0.2)
  await p.evaluate(() => (window.controller.connected = false))
  assert.equal((await advance(0.12, false)).screen, 'pause')
  await click('resume')
  await press('y')
  await press('r')
  // A 50% key stroke is sustained until changed. A lower setting cannot
  // command reverse thrust. The wheel belongs to the orbit camera in photo mode.
  for (let i = 0; i < 5; i++) await press('-')
  await down('w')
  const partial = await advance(2)
  assert.ok(Math.abs(partial.speed - 23.5) < 0.1)
  assert.match(await p.locator('#geartext').textContent(), /50%/)
  await shot('throttle')
  await p.mouse.wheel(0, 200)
  await p.waitForFunction(() => document.querySelector('#toast').textContent.endsWith('30%'))
  assert.ok((await advance(0.3)).speed > 23)
  await down('Shift')
  await press('=')
  await up('Shift')
  assert.ok((await advance(0.2)).speed < 24)
  assert.match(await p.locator('#geartext').textContent(), /40%/)
  await press('0')
  assert.ok((await advance(1)).speed > 46)
  await down('Shift')
  assert.ok((await advance(0.6, false)).speed > 130)
  await up('Shift')
  await up('w')
  await press('g')
  await press('-')
  await press('Escape')
  await advance(0.02)
  assert.doesNotMatch(await p.locator('#geartext').textContent(), /%/)
  await done('variable keyboard thrust, wheel, standard gamepad, analog triggers and disconnect')
}

async function desktop() {
  const { page: p, click, read, advance, shot, press, down, up, done } = await boot(1140, 680)
  const savedHandling = () =>
    p.evaluate(() => JSON.parse(localStorage.getItem('skyfly.controls.v1')).handling)
  assert.equal((await read()).screen, 'home')
  assert.equal((await read()).handling, 'momentum')
  await shot('title')
  await click('styles')
  assert.equal(await button(p, 'choose-momentum').getAttribute('aria-pressed'), 'true')
  await click('choose-acro')
  assert.equal((await read()).handling, 'acro')
  assert.equal(await savedHandling(), 'acro')
  assert.equal(await p.evaluate(() => document.activeElement.id), 'handling-picker')
  assert.equal(await button(p, 'styles').innerText(), 'Acro')
  await press('Enter')
  await click('choose-momentum')
  assert.equal(await savedHandling(), 'momentum')
  await click('settings')
  await click('paint-up')
  await press('Escape')
  assert.equal(await p.evaluate(() => document.activeElement.dataset.do), 'settings')
  await click('paint-0')
  await click('audio')
  assert.equal(await button(p, 'audio').getAttribute('aria-pressed'), 'false')
  await click('audio')
  await click('prev')
  await advance()
  assert.equal((await read()).location, 4)
  await click('next')
  await click('start')
  const hover = await advance(2)
  assert.equal(hover.phase, 'fly')
  assert.equal(hover.handling, 'momentum')
  assert.ok(hover.height >= 8 && hover.speed < 0.1)
  await down('w')
  const cruise = await advance(1.8)
  assert.ok(cruise.speed > 46)
  await press('k')
  await press('e')
  assert.ok((await advance(0.27)).roll > 1)
  await advance(0.62, false)
  await down('Shift')
  const boost = await advance(1.43)
  assert.ok(boost.speed > 345)
  await shot('boost')
  await up('Shift')
  await press('x')
  const off = await advance(0.2)
  assert.equal(off.phase, 'off')
  assert.equal(off.thrust, 0)
  await shot('off')
  await up('w')
  await press('j')
  const recorded = await advance(1.4)
  assert.equal(recorded.screen, 'photo')
  assert.equal(recorded.replay.playing, true)
  assert.equal(recorded.replay.position, 0.7)
  assert.ok(recorded.replay.auto)
  assert.equal(recorded.age, off.age)
  await press('Space')
  assert.equal((await advance(0.4, false)).replay.position, 0.7)
  await click('rate')
  assert.equal((await read()).replay.rate, 1)
  const scrub = p.locator('#scrub')
  const r = await scrub.boundingBox()
  await p.mouse.click(r.x + r.width * 0.8, r.y + r.height * 0.5)
  const sought = await advance(0)
  assert.ok(sought.replay.position > sought.replay.duration * 0.74 && !sought.replay.playing)
  await shot('replay')
  await p.mouse.move(355, 304)
  await p.mouse.down()
  await p.mouse.move(525, 367, { steps: 5 })
  await p.mouse.up()
  assert.equal((await advance(0)).replay.auto, false)
  await click('director')
  await click('playback')
  const ended = await advance(5)
  assert.ok(!ended.replay.playing && ended.replay.position === ended.replay.duration)
  assert.equal(ended.replay.phase, 'off')
  assert.deepEqual(ended.p, off.p)
  assert.deepEqual(ended.v, off.v)
  await press('j')
  assert.equal((await read()).replay, null)
  await press('g')
  assert.equal((await advance()).screen, 'photo')
  const camera = () => p.evaluate(() => skyfly.view.chase.camera.position.toArray())
  const eye = await camera()
  await p.mouse.move(350, 335)
  await p.mouse.down()
  await p.mouse.move(568, 397, { steps: 5 })
  await p.mouse.up()
  const frozen = await advance(1.5)
  assert.equal(frozen.age, off.age)
  assert.deepEqual(frozen.p, off.p)
  assert.notDeepEqual(await camera(), eye)
  await press('h')
  assert.equal(await p.locator('#photo.clean').count(), 1)
  await press('h')
  const [picture] = await Promise.all([p.waitForEvent('download'), click('capture')])
  assert.match(picture.suggestedFilename(), /^Skyfly-\d+\.png$/)
  const file = 'verification/skyfly-photo.png'
  await picture.saveAs(file)
  const image = readFileSync(file)
  assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(image.readUInt32BE(16), 1140)
  assert.ok(image.length > 50000)
  await press('Escape')
  assert.equal((await read()).screen, 'play')
  await down('x')
  await down('x')
  assert.equal((await advance(0.45)).phase, 'fly')
  await up('x')
  await click('view')
  assert.equal((await advance(0.12)).view, 'visor')
  await shot('visor')
  await down('Space')
  const upFlight = await advance(0.4)
  assert.equal(upFlight.view, 'visor', 'Space must not activate a mouse-clicked button again')
  await up('Space')
  await press('v')
  const before = (await advance(0.21)).heading
  await p.mouse.move(360, 310)
  await p.mouse.down()
  await p.mouse.move(560, 310, { steps: 4 })
  await p.mouse.up()
  const after = await advance(4 / 120)
  assert.ok(Math.abs(after.heading - before - 0.9) < 1e-7)
  await click('tier')
  const sonic = await advance(0.07, false)
  assert.equal(sonic.tier, 1)
  await press('3')
  assert.equal((await advance(0.07, false)).tier, 2)
  await down('w')
  await press('l')
  const restored = await read()
  for (const k of ['p', 'v', 'heading', 'pitch', 'tier', 'bank', 'location']) {
    assert.deepEqual(restored[k], cruise[k], k)
  }
  assert.ok(restored.age > cruise.age)
  assert.ok((await advance(0.15, false)).speed > 46, 'held throttle survives a retry')
  // The camera can swing around the pilot while steering and thrust stay fixed.
  await p.mouse.move(550, 330)
  await p.mouse.down({ button: 'right' })
  await p.mouse.move(737, 301, { steps: 3 })
  const glanced = await advance(0.18)
  assert.ok(glanced.looking && glanced.speed > 46 && !glanced.coasting)
  assert.ok(Math.abs(glanced.heading - cruise.heading) < 1e-12)
  assert.ok(Math.abs(glanced.pitch - cruise.pitch) < 1e-12)
  assert.equal(await p.locator('#aim').isVisible(), false)
  await shot('glance')
  await p.mouse.up({ button: 'right' })
  await down('z')
  await down('ArrowLeft')
  const glanceKey = await advance(0.36)
  assert.ok(glanceKey.looking)
  assert.ok(Math.abs(glanceKey.heading - cruise.heading) < 1e-12)
  await up('ArrowLeft')
  await up('z')
  await press('l')
  assert.equal((await advance(0.15)).looking, false)
  assert.equal(await p.locator('#aim').isVisible(), true)
  await up('w')
  await down('ArrowRight')
  const drifting = await advance(0.19)
  await up('ArrowRight')
  assert.ok(drifting.coasting && drifting.speed > 45 && drifting.heading > cruise.heading + 0.3)
  assert.ok(Math.abs(drifting.v[0] - cruise.v[0]) < 0.02, 'looking to the side leaves velocity alone')
  assert.ok(await p.locator('#vector').isVisible())
  // Compare each marker against a distant point on its world-space ray,
  // with the banked, lagging chase camera in its actual rendered position.
  const errors = await p.evaluate(() => {
    const { flight, view } = skyfly
    const camera = view.chase.camera
    return [
      ['aim', flight.aim],
      ['vector', flight.v],
    ].map(([id, direction]) => {
      const pt = camera.position.clone().addScaledVector(direction, 100000).project(camera)
      const rect = document.getElementById(id).getBoundingClientRect()
      return Math.hypot(
        ((pt.x + 1) * innerWidth) / 2 - rect.x - rect.width / 2,
        ((1 - pt.y) * innerHeight) / 2 - rect.y - rect.height / 2,
      )
    })
  })
  assert.ok(
    errors.every((error) => error < 0.1),
    'HUD projection in pixels ' + errors,
  )
  await shot('drift')
  await down('ArrowRight')
  await advance(0.52)
  const vector = p.locator('#vector')
  assert.equal(await vector.getAttribute('data-edge'), 'side')
  const side = await vector.boundingBox()
  assert.ok(side.x < 300)
  await advance(0.53)
  await up('ArrowRight')
  await advance(0.24)
  assert.equal(await vector.getAttribute('data-edge'), 'rear')
  assert.ok((await vector.boundingBox()).x < 300, 'drift cue stays on the same side past 90 degrees')
  await shot('rear-course')
  await press('l')
  await advance(0.12)
  assert.ok(!(await vector.isVisible()))
  await press('h')
  const paused = await read()
  assert.equal(paused.screen, 'controls')
  await advance(1, false)
  assert.equal((await read()).age, paused.age)
  await press('Escape')
  await button(p, 'pause').focus()
  await press('Space')
  assert.equal((await read()).screen, 'pause')
  await click('settings')
  await click('reduced-up')
  await press('Escape')
  assert.equal(await p.evaluate(() => document.activeElement.dataset.do), 'settings')
  await click('locations')
  await click('site-1')
  assert.equal((await advance(0.1)).phase, 'walk')
  await press('g')
  await advance()
  for (let i = 0; i < 18; i++) await press('ArrowDown')
  assert.equal((await advance()).screen, 'photo')
  const low = await p.evaluate(() => {
    const { flight, view } = skyfly
    const eye = view.chase.camera.position
    return [eye.y - flight.ground, eye.distanceTo(flight.p)]
  })
  assert.ok(low[0] >= 0.2 && low[0] < 0.3 && low[1] > 3, 'ground orbit ' + low)
  await shot('ground-orbit')
  await press('ArrowUp')
  await advance()
  assert.ok((await camera())[1] > low[0] + 0.15, 'a drag away from the floor lifts the camera immediately')
  await press('g')
  await press('Space')
  assert.equal((await advance(0.38)).phase, 'jump')
  await advance(1.5, false)
  await down('Space')
  assert.equal((await advance(0.72)).phase, 'fly')
  await up('Space')
  await down('w')
  await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  assert.equal((await read()).screen, 'pause')
  await up('w')
  await click('resume')
  const coast = await advance(0.1, false)
  assert.ok(coast.coasting && coast.v[1] > 12 && Math.abs(coast.v[2]) < 0.01, 'no stuck W after blur')
  await press('b')
  assert.equal((await advance(1 / 120, false)).coasting, false, 'a tap between frames still brakes')
  assert.ok((await advance(2.5, false)).speed < 1)
  // Continuous mouse steering works without a pressed button. Releasing
  // the mouse, pausing, or losing focus must not leave a stale turn.
  await p.mouse.move(320, 320)
  const oldAim = await read()
  await press('m')
  await p.waitForFunction(() => document.pointerLockElement?.id === 'world')
  await p.mouse.move(420, 280)
  const steered = await advance(4 / 120, false)
  assert.ok(Math.abs(steered.heading - oldAim.heading - 0.45) < 1e-6)
  assert.ok(Math.abs(steered.pitch - oldAim.pitch - 0.1404) < 1e-6)
  await p.mouse.down({ button: 'right' })
  await p.mouse.move(514, 332)
  const glanceLocked = await advance(0.2)
  assert.ok(glanceLocked.looking)
  assert.ok(Math.abs(glanceLocked.heading - steered.heading) < 1e-12)
  assert.ok(Math.abs(glanceLocked.pitch - steered.pitch) < 1e-12)
  await p.mouse.up({ button: 'right' })
  await press('m')
  await p.waitForFunction(() => !document.pointerLockElement)
  await p.mouse.move(380, 320)
  assert.equal((await advance(0.05, false)).heading, steered.heading)
  await press('m')
  await p.waitForFunction(() => document.pointerLockElement?.id === 'world')
  await press('p')
  await p.waitForFunction(() => !document.pointerLockElement)
  await click('locations')
  await click('site-2')
  await press('t')
  assert.equal((await read()).handling, 'assisted')
  await down('Space')
  await advance(0.84, false)
  await up('Space')
  await advance(1.5, false)
  await down('Shift')
  await advance(1.72)
  assert.match(await p.locator('#reminder.urgent:visible').innerText(), /B to brake/)
  await shot('obstacle')
  await press('x')
  await advance(0.1)
  assert.match(await p.locator('#reminder.urgent:visible').innerText(), /X to restart/)
  await up('Shift')
  await press('t')
  await press('r')
  await down('Space')
  await advance(1, false)
  await up('Space')
  await down('b')
  await advance(0.25, false)
  await up('b')
  await advance(1.05, false)
  await down('Shift')
  const strike = await advance(2.9)
  await up('Shift')
  assert.ok(strike.crashed && strike.phase === 'off' && strike.thrust === 0)
  assert.match(await p.locator('#reminder').textContent(), /Crashed/)
  await shot('impact')
  await press('x')
  assert.equal((await advance(0.3)).phase, 'fly')
  await press('p')
  await click('locations')
  await click('site-3')
  // Each press is down and up between renders. None may be dropped or
  // leak into the following input packet.
  const tap = async (key) => {
    await press(key)
    return advance(1 / 120, false)
  }
  assert.ok((await tap('w')).v[2] < -0.5)
  assert.ok((await tap('d')).v[0] > 0.38)
  const angle = (await read()).heading
  assert.ok((await tap('ArrowLeft')).heading < angle - 0.01)
  assert.ok((await tap('c')).v[1] < -0.5)
  assert.ok((await tap('Shift')).v[2] < -2)
  assert.ok((await advance(1 / 120, false)).coasting)
  await press('r')
  await press('y')
  assert.equal((await read()).handling, 'acro')
  await down('w')
  await down('q')
  await advance(0.875)
  await up('q')
  const inverted = await advance(0.75)
  assert.ok(inverted.up[1] < -0.99 && inverted.v[1] < -12)
  await press('k')
  await up('w')
  await press('b')
  const level = await advance(1.6)
  assert.ok(level.speed < 0.2 && level.up[1] > 0.999)
  await press('l')
  assert.deepEqual((await read()).up, inverted.up)
  await press('y')
  assert.equal((await read()).handling, 'momentum')
  await press('p')
  await click('styles')
  await click('choose-assisted')
  assert.equal((await read()).screen, 'pause')
  assert.equal((await read()).handling, 'assisted')
  await click('styles')
  await click('choose-momentum')
  await click('settings')
  await click('absorb-up')
  assert.equal(await p.evaluate(() => skyfly.flight.tumbleOnImpact), false)
  await click('back')
  await click('home')
  assert.equal((await read()).screen, 'home')
  await click('settings')
  await click('reduced-up')
  await click('back')
  await click('start')
  await down('w')
  const lowLaunch = await advance(0.35)
  assert.ok(lowLaunch.height < 1 && lowLaunch.speed > 22)
  assert.equal(await p.locator('#aim').isVisible(), true, 'input takes over the launch camera')
  await shot('roof-exit')
  await up('w')
  await done('desktop flight and menus')
}

async function touch() {
  const { page: p, click, advance, read, shot, done } = await boot(390, 844, true)
  assert.ok((await read()).mobile)
  await shot('portrait')
  await click('styles')
  await p.waitForTimeout(240)
  await shot('style-portrait')
  await click('choose-acro')
  assert.equal((await read()).handling, 'acro')
  await click('styles')
  await click('choose-momentum')
  await click('settings')
  await click('handling-up')
  assert.equal((await read()).handling, 'assisted')
  await click('back')
  const cdp = await p.context().newCDPSession(p)
  async function touch(type, ...touchPoints) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touch' + type, touchPoints })
  }
  await click('next')
  await click('start')
  const at = await advance(0.12)
  assert.equal(at.phase, 'walk')
  const rise = await button(p, 'rise').boundingBox()
  const finger = { id: 1, x: rise.x + rise.width * 0.5, y: rise.y + rise.height * 0.5 }
  await touch('Start', finger)
  const climb = await advance(1.5)
  assert.equal(climb.phase, 'fly')
  assert.ok(climb.height > 20)
  await touch('End')
  const stick = { id: 2, x: 73, y: 728 },
    look = { id: 3, x: 215, y: 370 }
  await touch('Start', stick)
  await touch('Start', stick, look)
  stick.y -= 62
  look.x += 80
  await touch('Move', stick, look)
  const turned = await advance(4 / 120, false)
  assert.ok(Math.abs(turned.heading - at.heading - 0.628) < 0.015, String(turned.heading))
  assert.ok((await advance(1.6)).speed > 45)
  await shot('touch-flight')
  await touch('Cancel')
  assert.ok((await advance(2.6)).speed < 0.2)
  assert.equal(await p.locator('#stick.engaged').count(), 0)
  const rect = await button(p, 'power').boundingBox()
  const power = { id: 4, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  await touch('Start', power)
  await touch('Move', { ...power, y: power.y + 85 })
  await touch('End')
  assert.equal((await advance(0.09, false)).phase, 'fly', 'sliding off cancels a tap')
  await touch('Start', stick)
  await touch('Start', stick, power)
  await touch('End')
  assert.equal((await advance(1 / 30)).phase, 'off')
  assert.equal((await advance(0.15, false)).phase, 'off')
  await click('power')
  assert.equal((await advance(0.2)).phase, 'fly')
  await click('roll')
  assert.ok((await advance(0.28)).roll > 1)
  await click('tier')
  assert.equal((await advance(0.04, false)).tier, 1)
  await click('view')
  assert.equal((await advance(0.06)).view, 'visor')
  await click('view')
  await touch('Start', stick)
  stick.y -= 46
  await touch('Move', stick)
  await advance(0.35, false)
  await p.setViewportSize({ width: 844, height: 390 })
  await p.evaluate(() => window.dispatchEvent(new Event('orientationchange')))
  await touch('End')
  await advance(3.2)
  assert.ok((await read()).speed < 1)
  await shot('landscape')
  await click('pause')
  if (process.env.LOG_INPUT) {
    console.log(await read())
    await shot('debug')
  }
  assert.equal((await read()).screen, 'pause')
  await click('photo')
  assert.equal((await advance()).screen, 'photo')
  const orbit = () =>
    p.evaluate(() => {
      const { flight, view } = skyfly
      const offset = view.chase.camera.position.clone().sub(flight.body.pose.hip.p)
      return { length: offset.length(), azimuth: Math.atan2(offset.x, offset.z) }
    })
  const wide = await orbit()
  const a = { id: 8, x: 320, y: 165 },
    b = { id: 9, x: 480, y: 165 }
  await touch('Start', a)
  await touch('Start', a, b)
  a.x -= 65
  b.x += 65
  await touch('Move', a, b)
  await advance()
  const close = await orbit()
  assert.ok(close.length < wide.length * 0.65, 'pinch to zoom')
  assert.ok(Math.abs(close.azimuth - wide.azimuth) < 1e-5, 'zoom preserves the angle')
  await touch('End', a)
  b.x += 44
  await touch('Move', b)
  await touch('End')
  await advance()
  assert.ok(
    Math.abs((await orbit()).azimuth - close.azimuth + 0.396) < 0.012,
    'seamless return to one-finger orbit',
  )
  assert.equal(await p.locator('#photo.clean').count(), 0)
  await click('back')
  assert.equal((await read()).screen, 'pause')
  await click('save')
  const mark = await read()
  await click('power')
  assert.equal((await advance(0.12, false)).phase, 'off')
  await click('pause')
  await click('retry')
  assert.equal((await read()).phase, 'fly')
  assert.deepEqual((await read()).p, mark.p)
  await click('pause')
  await click('settings')
  await click('volume-down')
  await click('back')
  const active = await p.evaluate(() => {
    const el = document.activeElement,
      r = el.getBoundingClientRect()
    return { cmd: el.dataset.do, visible: r.top >= 0 && r.bottom <= innerHeight }
  })
  assert.deepEqual(active, { cmd: 'settings', visible: true })
  await click('locations')
  await click('site-2')
  assert.equal((await advance(0.1)).location, 2)
  await button(p, 'sink').evaluate((button) => button.click())
  assert.ok((await advance(0.6)).height < 16)
  await shot('river')
  const boostRect = await button(p, 'boost').boundingBox()
  const boost = { id: 5, x: boostRect.x + boostRect.width / 2, y: boostRect.y + boostRect.height / 2 }
  const left = { id: 6, x: 75, y: 300 }
  await touch('Start', left)
  left.y -= 65
  await touch('Move', left)
  await touch('Start', left, boost)
  const fast = await advance(1.65)
  assert.ok(fast.speed > 340 && fast.tier === 0, 'hold boost while steering')
  await shot('touch-boost')
  // touchEnd with a point releases that contact and keeps the other active.
  await touch('End', boost)
  assert.equal(await p.locator('#stick.engaged').count(), 1)
  assert.equal(await p.locator('[data-do=boost].pressed').count(), 0)
  const slow = await advance(3.8, false)
  assert.ok(Math.abs(slow.speed - 47) < 1, 'releasing boost retains forward stick input')
  await touch('Start', left, boost)
  await touch('Cancel')
  assert.ok((await advance(2.5, false)).speed < 0.2)
  assert.equal(await p.locator('#actions .pressed').count(), 0)
  await touch('Start', boost)
  await advance(0.35, false)
  const powerRect = await button(p, 'power').boundingBox()
  const cut = { id: 7, x: powerRect.x + 20, y: powerRect.y + 20 }
  await touch('Start', boost, cut)
  await touch('End', cut)
  const powerless = await advance(0.4, false)
  assert.equal(powerless.phase, 'off')
  assert.equal(powerless.thrust, 0)
  await touch('End')
  await click('pause')
  await click('styles')
  await click('choose-momentum')
  await click('locations')
  await click('site-3')
  // Hold forward while dragging the aim 90 degrees on the other side
  // of the screen. 15 px of travel requests (15 - 6) / 42 thrust.
  const feather = { id: 8, x: 72, y: 303 }
  const aim = { id: 9, x: 390, y: 168 }
  await touch('Start', feather)
  feather.y -= 60
  await touch('Move', feather)
  await p.waitForFunction(
    () => parseFloat(document.querySelector('#stick').style.getPropertyValue('--y')) < -30,
  )
  const entry = await advance(3, false)
  await touch('Start', feather, aim)
  // Chromium can coalesce the next pair of pointer moves until its
  // next animation frame. Wait for delivery before advancing physics.
  await p.evaluate(() => {
    const moves = (window.turnPointers = new Set())
    function track(e) {
      if (e.pointerType !== 'touch') return
      moves.add(e.pointerId)
      if (moves.size === 2) window.removeEventListener('pointermove', track)
    }
    window.addEventListener('pointermove', track)
  })
  feather.y += 45
  aim.x += 200
  await touch('Move', feather, aim)
  await p.waitForFunction(() => window.turnPointers.size === 2)
  // Match the measurement suite's one-tick change of aim. A single
  // 0.5 s advance would distribute the swipe over all 60 ticks.
  await advance(1 / 120, false)
  const exit = await advance(59 / 120)
  const original = (entry.v[0] * exit.v[0] + entry.v[2] * exit.v[2]) / Math.hypot(entry.v[0], entry.v[2])
  assert.ok(
    exit.heading - entry.heading > 1.54 && exit.heading - entry.heading < 1.59,
    JSON.stringify({ entry, exit, original }),
  )
  assert.ok(original > 32 && original < 39 && !exit.coasting, JSON.stringify({ original, exit }))
  await touch('End')
  assert.ok((await advance(0.04, false)).coasting)
  await done('portrait and landscape, simultaneous touch, cancellation and click-only controls')
}

async function dhor() {
  const { page: p, click, read, advance, shot, done } = await boot(390, 844, true)
  await click('dhor')
  await advance(0.22)
  assert.equal((await read()).pilot, 'dhor')
  assert.equal(await button(p, 'dhor').getAttribute('aria-pressed'), 'true')
  assert.equal(await p.locator('#livery-name').textContent(), 'Tempest')
  await shot('dhor-portrait')
  await click('next')
  await click('next')
  await click('start')
  await advance(1.3)
  const boost = await button(p, 'boost').boundingBox()
  const cdp = await p.context().newCDPSession(p)
  const finger = { id: 1, x: boost.x + boost.width / 2, y: boost.y + boost.height / 2 }
  const touch = async (type, points, timestamp) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touch' + type, touchPoints: points, timestamp })
    // Chrome can coalesce a second finger's movement until the next frame.
    if (type === 'Move')
      await p.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
  }
  const stick = { id: 2, x: 71, y: 707 }
  await touch('Start', [stick])
  await touch('Move', [{ ...stick, y: 641 }])
  const drive = await advance(1.5, false)
  assert.equal(drive.handling, 'momentum')
  const camera = await button(p, 'view').boundingBox()
  const glance = { id: 3, x: camera.x + camera.width / 2, y: camera.y + camera.height / 2 }
  const throttle = { ...stick, y: 641 }
  await touch('Start', [throttle, glance])
  await touch('Move', [throttle, { ...glance, x: glance.x - 106, y: glance.y + 16 }])
  const looking = await advance(0.19)
  assert.ok(looking.looking && !looking.coasting && looking.speed > 45)
  assert.ok(Math.abs(looking.heading - drive.heading) < 1e-12)
  assert.ok(Math.abs(looking.pitch - drive.pitch) < 1e-12)
  await shot('dhor-glance')
  // Even when the thumb returns to the icon, ending a drag shouldn't also switch to visor.
  await touch('Move', [throttle, glance])
  await touch('End', [])
  for (let i = 0; i < 4; i++) await advance(0.1)
  const drift = await advance(0.1)
  assert.equal(drift.looking, false)
  assert.equal(drift.view, 'chase')
  assert.ok(drift.coasting && drift.speed > 45 && drift.p[1] < drive.p[1])
  await touch('Start', [stick])
  await touch('Move', [{ ...stick, y: 769 }])
  await advance(0.14, false)
  await touch('End', [])
  const stopped = await advance(1.9, false)
  assert.ok(!stopped.coasting && stopped.speed < 0.1)
  // A diagonal thumb movement should start a visible hammer sweep. Check
  // the actual mesh here, including the grip, pommel and both end caps.
  const swing = () =>
    p.evaluate(() => {
      const { flight: f, view } = skyfly
      const grip = f.body.pose.handR
      const offset = grip.p.clone().set(0, -0.089, -0.56).applyQuaternion(grip.q).add(grip.p).sub(f.p)
      const mesh = view.dhor.meshes.handR
      const vertices = mesh.geometry.attributes.position
      const point = grip.p.clone()
      let framed = mesh.visible && vertices.count > 0
      for (let i = 0; framed && i < vertices.count; i++) {
        point.fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld).project(view.chase.camera)
        framed = Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && point.z > 0 && point.z < 1
      }
      return {
        lateral: offset.x * Math.cos(f.yaw) + offset.z * Math.sin(f.yaw),
        framed,
        trail: view.effects.swing.mesh.visible,
      }
    })
  await touch('Start', [stick])
  await touch('Move', [throttle])
  await advance(1.6, false)
  await touch('Move', [{ ...stick, x: stick.x + 52, y: stick.y - 52 }])
  await advance(0.25)
  const right = await swing()
  assert.ok(right.lateral > 0.83 && right.framed && right.trail, JSON.stringify(right))
  await touch('Move', [{ ...stick, x: stick.x - 52, y: stick.y - 52 }])
  await advance(0.5)
  const left = await swing()
  assert.ok(left.lateral < 0 && left.framed, JSON.stringify(left))
  await shot('dhor-reverse')
  await touch('Move', [{ ...stick, x: stick.x + 66 }])
  await advance(0.34)
  const sweep = await swing()
  assert.ok(sweep.lateral > 1 && sweep.framed, JSON.stringify(sweep))
  await shot('dhor-lateral')
  await touch('End', [])
  await click('pause')
  await click('restart')
  await advance(1.3, false)
  await touch('Start', [finger])
  const rushing = await advance(1.72)
  assert.ok(rushing.speed > 350)
  await shot('dhor-river')
  const effects = () =>
    p.evaluate(() => {
      const view = skyfly.view
      return [
        view.suit.root.visible,
        view.dhor.root.visible,
        view.effects.exhaust.flame.visible,
        view.storm.arc.visible,
        view.storm.glow.visible,
      ]
    })
  assert.deepEqual(await effects(), [false, true, false, true, true])
  await touch('End', [])
  await click('pause')
  await click('save')
  await click('power')
  const fall = await advance(0.5)
  assert.equal(fall.phase, 'off')
  assert.equal(fall.thrust, 0)
  assert.deepEqual(await effects(), [false, true, false, false, false])
  await shot('dhor-cut')
  await click('pause')
  await click('replay')
  const replay = await advance(3.1)
  assert.equal(replay.replay.phase, 'fly')
  assert.ok(replay.replay.auto && (await swing()).framed, 'automatic replay frames the hammer')
  assert.equal(replay.phase, 'off')
  assert.deepEqual(replay.p, fall.p)
  assert.deepEqual(await effects(), [false, true, false, true, true])
  await shot('dhor-replay')
  await click('playback')
  const slider = await p.locator('#scrub').boundingBox()
  await p.touchscreen.tap(slider.x + slider.width * 0.93, slider.y + slider.height * 0.5)
  const nearEnd = await advance(0.1)
  assert.equal(nearEnd.replay.phase, 'off')
  assert.equal(nearEnd.replay.playing, false)
  assert.deepEqual(await effects(), [false, true, false, false, false])
  await click('back')
  assert.equal((await read()).screen, 'pause')
  await click('resume')
  await click('power')
  assert.equal((await advance(0.65)).phase, 'fly')
  await click('pause')
  await click('retry')
  assert.deepEqual((await read()).p, rushing.p)
  await click('pause')
  await click('settings')
  await click('reduced-up')
  await click('back')
  await click('resume')
  await advance(0.05)
  assert.deepEqual(await effects(), [false, true, false, false, true])
  assert.equal((await swing()).trail, false)
  await click('pause')
  await click('replay')
  const fixed = await advance(0)
  assert.ok(!fixed.replay.auto && (await swing()).framed, 'reduced motion frames the hammer without orbiting')
  const lens = () => p.evaluate(() => skyfly.view.chase.camera.quaternion.toArray())
  const orientation = await lens()
  await advance(0.08)
  const moved = await lens()
  assert.ok(moved.every((v, i) => Math.abs(v - orientation[i]) < 1e-8))
  await click('back')
  await click('settings')
  await click('handling-down')
  assert.equal((await read()).handling, 'acro')
  await click('back')
  await click('locations')
  await click('site-3')
  const roll = await button(p, 'roll').boundingBox()
  const rollTouch = { id: 4, x: roll.x + roll.width / 2, y: roll.y + roll.height / 2 }
  await touch('Start', [rollTouch])
  await advance(0.44, false)
  await touch('End', [])
  const banked = await advance(0.6)
  assert.ok(banked.up[0] > 0.98, 'holding roll leaves the suit banked')
  await touch('Start', [rollTouch])
  await touch('Move', [{ ...rollTouch, x: rollTouch.x - 36 }])
  await advance(0.44, false)
  await touch('Cancel', [])
  const leveled = await advance(0.6)
  assert.ok(leveled.up[1] > 0.99, 'sliding left rolls the opposite way and cancellation releases it')
  await touch('Start', [stick])
  await touch('Move', [{ ...stick, y: 641 }])
  await touch('Cancel', [])
  assert.ok((await advance(1 / 120, false)).speed < 0.01, 'cancelled stick does not create thrust')
  await touch('Start', [stick])
  await touch('Move', [{ ...stick, y: 641 }])
  await touch('End', [])
  assert.ok((await advance(1 / 120, false)).speed > 0.2, 'quick flick reaches the sim')
  const coast = await advance(1 / 120, false)
  assert.ok(coast.coasting)
  // Set the event times explicitly. Slow graphics or time spent in the
  // driver between commands must not turn this 33 ms tap into a long hold.
  const release = Date.now() / 1000
  await touch('Start', [rollTouch], release - 4 / 120)
  await touch('End', [], release)
  const flick = await advance(0.42, false)
  const rollAngle = Math.acos(coast.up.reduce((dot, v, i) => dot + v * flick.up[i], 0))
  assert.ok(
    flick.up[0] > coast.up[0] && Math.abs(rollAngle - 0.12) < 0.005,
    'four ticks of roll, got ' + rollAngle,
  )
  await click('pause')
  await click('home')
  await click('atlas')
  assert.equal((await advance(0.1)).pilot, 'atlas')
  assert.equal(await button(p, 'atlas').getAttribute('aria-pressed'), 'true')
  await done('Dhor selection, hammer sweep and framing, touch boost, shutdown, retry and reduced motion')
}

async function live() {
  const { page: p, click, read, down, up, shot, done } = await boot(860, 480, false, true)
  await click('start')
  await p.waitForFunction(() => skyfly.read().height > 6)
  await down('w')
  await p.waitForFunction(() => skyfly.read().speed > 41)
  await up('w')
  await p.waitForFunction(() => skyfly.read().coasting)
  await down('b')
  await p.waitForFunction(() => skyfly.read().speed < 1)
  await up('b')
  const state = await read()
  assert.ok(state.stats.frames > 4)
  await shot('live')
  report.render = await p.evaluate(async () => {
    const intervals = []
    let frame = skyfly.read().stats.frames,
      previous = 0
    while (intervals.length < 16) {
      const t = await new Promise(requestAnimationFrame)
      const next = skyfly.read().stats.frames
      if (next === frame) continue
      if (previous) intervals.push(t - previous)
      frame = next
      previous = t
    }
    intervals.sort((a, b) => a - b)
    const { software, width, height } = skyfly.read().stats
    return {
      software,
      width,
      height,
      samples: intervals.length,
      medianMs: Math.round((intervals[7] + intervals[8]) / 2),
      maxMs: Math.round(intervals.at(-1)),
    }
  })
  console.log('Submitted frame intervals', report.render)
  const lost = await p.evaluate(() => {
    const gl = document.querySelector('#world').getContext('webgl2')
    window.contextLoss = gl.getExtension('WEBGL_lose_context')
    if (!window.contextLoss) return false
    contextLoss.loseContext()
    return true
  })
  if (lost) {
    await p.waitForFunction(() => skyfly.read().lost)
    assert.equal((await read()).screen, 'pause')
    await p.evaluate(() => contextLoss.restoreContext())
    await p.waitForFunction(() => !skyfly.read().lost)
    await click('resume')
    await p.waitForFunction((frames) => skyfly.read().stats.frames > frames + 2, state.stats.frames)
    await shot('restored')
  }
  await done('real animation loop' + (lost ? ', graphics context restored' : ''))
}

// Test the standalone document with networking disabled before parsing.
// Use only visible controls and labels. No query flags or QA globals.
async function offlineFile() {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } })
  const errors = monitor(page)
  const network = []
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) network.push(request.url())
  })
  await page.context().setOffline(true)
  // Managed browsers can disallow file URLs. Test the same standalone
  // bytes in memory here. Opt into a local file launch where supported.
  const file = mode === 'file'
  if (file) await page.goto(new URL('../../releases/Skyfly.html', import.meta.url).href)
  else await page.setContent(html.toString('utf8'))
  await page.waitForSelector('#loading', { state: 'hidden' })
  assert.equal(await page.evaluate(() => 'skyfly' in window), false)
  await button(page, 'start').click()
  await page.keyboard.down('w')
  await page.waitForFunction(() => Number(document.querySelector('#velocity').textContent) >= 90)
  await page.keyboard.up('w')
  await page.keyboard.press('x')
  await page.getByRole('button', { name: 'Restart power (X)' }).waitFor()
  await page.keyboard.press('x')
  await page.getByRole('button', { name: 'Cut power (X)' }).waitFor()
  await page.keyboard.press('Escape')
  await button(page, 'resume').waitFor()
  assert.deepEqual(network, [])
  assert.deepEqual(errors, [])
  report.download = {
    source: file ? 'file' : 'memory',
    offline: true,
    httpRequests: network.length,
    powerCycle: true,
  }
  console.log('PASS standalone document, offline launch, power cycle and pause')
  await page.close()
}

async function layouts() {
  const { page: p, click, press, advance, done } = await boot(390, 844, true)
  const sizes = [
    [320, 568],
    [375, 667],
    [390, 844],
    [430, 932],
    [540, 720],
    [768, 1024],
    [1024, 768],
    [568, 320],
    [650, 345],
    [844, 390],
    [915, 412],
    [1280, 800],
  ]
  const scan = async (screen) => {
    const title = (await p.evaluate(() => skyfly.read().screen)) === 'home'
    for (const [width, height] of sizes) {
      await p.setViewportSize({ width, height })
      if (title) {
        await p.waitForFunction(() => skyfly.view.chase.camera.aspect === innerWidth / innerHeight)
        await advance(0)
      }
      const issues = await p.evaluate((title) => {
        const selectors =
          'button,.place,#heading,.metrics,#hint,#reminder,#toast,#stick,.eyebrow,h1,#scrub,#timecode,#duration'
        const visible = Array.from(document.querySelectorAll(selectors))
          .map((el) => ({
            name: el.dataset.do || el.id || el.className || el.tagName,
            r: el.getBoundingClientRect(),
          }))
          .filter(({ r }) => r.width && r.height)
        const issues = []
        if (title) {
          const { view, flight } = skyfly
          const crest = flight.body.pose.head.p.clone()
          crest.y += 0.325
          crest.project(view.chase.camera)
          const x = ((1 + crest.x) * innerWidth) / 2
          const y = ((1 - crest.y) * innerHeight) / 2
          const picker = document.getElementById('handling-picker').getBoundingClientRect()
          if (y < 0 || (x > picker.left - 20 && x < picker.right + 20 && y < picker.bottom + 3))
            issues.push('helmet against handling selector at ' + x + ', ' + y)
        }
        visible.forEach(({ name, r }, i) => {
          if (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) {
            issues.push(name + ' clipped')
          }
          for (let j = i + 1; j < visible.length; j++) {
            const { name: other, r: s } = visible[j]
            const x = Math.min(r.right, s.right) - Math.max(r.left, s.left)
            const y = Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top)
            if (x > 4 && y > 4) issues.push(name + ' overlaps ' + other)
          }
        })
        return issues
      }, title)
      assert.deepEqual(issues, [], screen + ' at ' + width + ' x ' + height)
    }
  }
  await scan('home')
  await click('dhor')
  await scan('Dhor pilot selection')
  await click('atlas')
  await click('start')
  await advance(0.95)
  await scan('flight')
  await click('power')
  assert.equal((await advance(0.1)).phase, 'off')
  await scan('power off')
  await press('g')
  assert.equal((await advance()).screen, 'photo')
  await scan('photo mode')
  await press('g')
  await press('j')
  assert.ok((await advance(0.2)).replay)
  await scan('instant replay')
  await done('touch controls and readouts in ' + sizes.length * 6 + ' layouts')
}

async function capture() {
  const { page, click, advance, shot, press, down, up, done } = await boot(1500, 884)
  await shot('menu')
  await click('styles')
  await page.waitForTimeout(250)
  await shot('style-menu')
  await click('back')
  await click('dhor')
  await advance(0.3)
  await shot('dhor')
  await click('start')
  await advance(2)
  await down('w')
  await advance(1.65)
  await advance(0.12)
  await shot('dhor-flight')
  await up('w')
  await press('g')
  await press('h')
  await page.evaluate(() => {
    Object.assign(skyfly.view.orbit, { yaw: 2.12, pitch: 0.27, range: 3.8 })
  })
  await advance(0)
  await shot('dhor-hammer')
  await press('g')
  await down('w')
  await press('q')
  await advance(0.96, false)
  await down('Shift')
  await advance(1.36, false)
  await up('w')
  await up('Shift')
  await press('x')
  await advance(0.65, false)
  await press('x')
  await advance(0.82, false)
  await press('j')
  await advance(6.68)
  await shot('replay-hammer')
  await advance(3.08)
  await shot('replay-city')
  await press('j')
  await click('pause')
  await click('home')
  await click('atlas')
  await click('start')
  await advance(2)
  await down('w')
  await advance(1.9)
  await advance(0.1)
  await shot('cruise')
  await down('Shift')
  await advance(1.4)
  await advance(0.22)
  await shot('boost')
  await up('w')
  await up('Shift')
  await press('x')
  await advance(0.82)
  await shot('off')
  await click('pause')
  await click('locations')
  await click('site-2')
  await advance(0.36)
  await down('w')
  await advance(1.25)
  await advance(0.3)
  await shot('bridge')
  await up('w')
  await click('pause')
  await click('locations')
  await click('site-0')
  await advance(1.7)
  await press('y')
  await down('w')
  await advance(1.26, false)
  await down('e')
  await advance(0.875)
  await up('e')
  await advance(0.33)
  await advance(0.22)
  assert.ok((await advance(0.11)).up[1] < -0.99)
  await shot('acro')
  await up('w')
  await press('y')
  await click('pause')
  await click('locations')
  await click('site-4')
  await down('w')
  await advance(2)
  await advance(0.18)
  await shot('dive')
  await up('w')
  await press('Escape')
  await click('settings')
  await page.waitForTimeout(260)
  await shot('settings')
  await done('cinematic screenshots')
}

try {
  browser = await launch()
  report.browser = browser.version()
  if (!mode || mode === 'desktop') await desktop()
  if (!mode || mode === 'touch') await touch()
  if (!mode || mode === 'dhor') await dhor()
  if (!mode || mode === 'analog') await analog()
  if (!mode || mode === 'layouts') await layouts()
  if (!mode || mode === 'live') await live()
  if (!mode || mode === 'offline' || mode === 'file') await offlineFile()
  if (captures) await capture()
  assert.ok(report.results.length || report.download, 'unknown suite')
  assert.equal(report.requests.length, report.results.length, 'expected only one document per page')
  writeFileSync('verification/skyfly-' + (mode || 'all') + '.json', JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  server.close()
}
