// Capture a deterministic flight from the standalone build. The in-game
// audio graph runs against the same clock, even on a software renderer.
import assert from 'node:assert/strict'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { launch, monitor } from '../launch.mjs'
import { captureTurn, recordComparison, turnModes } from './turn.mjs'

const movie = !process.argv.includes('sample')
if (process.argv[2] === 'turn' || process.argv[2] === 'throttle') {
  recordComparison(process.argv[1], movie, process.argv[2])
  process.exit(0)
}
const turn = turnModes.find((mode) => process.argv[2] === 'turn-' + mode)
const shutdown = process.argv.includes('shutdown')
const duo = process.argv.includes('duo')
const handling = process.argv.includes('handling')
const folder = turn
  ? 'verification/track-' + turn + (movie ? '' : '-sample')
  : handling
    ? 'verification/handling' + (movie ? '' : '-sample')
    : duo
      ? 'verification/duo' + (movie ? '' : '-sample')
      : shutdown
        ? 'verification/shutdown' + (movie ? '' : '-sample')
        : movie
          ? 'verification/flight'
          : 'verification/storyboard'
const width = turn ? 704 : movie ? (shutdown ? 960 : 1280) : 848
const height = turn ? 792 : (width * 9) / 16
const fps = 24
const takeEvery = movie ? 1 : turn ? 9 : shutdown || duo || handling ? 6 : 12
const rate = 48000
const html = readFileSync('releases/Skyfly.html')
const server = createServer((_, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(html)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
const track = []
let frames = 0
mkdirSync(folder, { recursive: true })
const begin = Date.now()

try {
  browser = await launch()
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  const errors = monitor(page)
  await page.addInitScript((rate) => {
    window.videoTime = 0
    window.AudioContext = class extends OfflineAudioContext {
      constructor() {
        super(1, 40 * rate, rate)
        window.mix = this
      }
      get state() {
        return 'running'
      }
      get currentTime() {
        return window.videoTime
      }
    }
  }, rate)
  await page.goto('http://127.0.0.1:' + server.address().port + '/?qa&manual&cinema')
  await page.waitForFunction(() => window.skyfly)
  await page.waitForSelector('#loading', { state: 'hidden' })
  await page.context().setOffline(true)
  const key = (k) => page.keyboard.press(k)
  const button = (k) =>
    page
      .locator('[data-do="' + k + '"]:visible')
      .first()
      .evaluate((el) => el.click())
  const down = async (...keys) => {
    for (const k of keys) await page.keyboard.down(k)
  }
  const up = async (...keys) => {
    for (const k of keys) await page.keyboard.up(k)
  }
  async function jump(site, changeLight) {
    await key('Escape')
    if (changeLight) {
      await button('settings')
      await button('light-up')
      await key('Escape')
    }
    await button('locations')
    await button('site-' + site)
  }
  async function fly(count, move) {
    for (let i = 0; i < count; i++) {
      if (move) await move(i, count)
      const render = frames % takeEvery === 0
      const state = await page.evaluate(
        ([fps, frame, render]) => {
          window.videoTime = frame / fps
          const result = skyfly.advance(1 / fps, render)
          window.updateTrack?.(result, frame)
          window.videoTime = (frame + 1) / fps
          return result
        },
        [fps, frames, render],
      )
      track.push(state)
      if (frames % 24 === 0)
        console.log(
          frames,
          Math.round((Date.now() - begin) / 1000) + 's',
          state.screen,
          state.phase,
          state.location,
          state.speed.toFixed(1),
          state.height.toFixed(2),
          state.view,
        )
      if (render) {
        await page.screenshot({
          path: folder + '/' + String(frames).padStart(5, '0') + '.jpg',
          quality: movie ? 95 : 83,
          animations: 'disabled',
        })
      }
      frames++
    }
  }

  if (turn) {
    await captureTurn({ mode: turn, page, button, down, up, fly, track })
  } else if (handling) {
    // Capture-only captions describe the actual keyboard inputs below.
    // Keep the real HUD, but give the captions the space used by hints.
    await page.addStyleTag({
      content: `
      #hint,#keys {display:none!important}
      #instruction {position:fixed; bottom:var(--bottom); left:50%; transform:translateX(-50%); display:flex;
       align-items:center; gap:13px; background:#061422d9; letter-spacing:.016em; font:540 18px Outfit;
       border-left:3px solid var(--accent); padding:11px 21px 11px 16px; border-radius:3px; white-space:nowrap;}
      #instruction kbd{font-size:16px;color:#fff;min-width:31px;height:29px;background:#162739;}
      @media (max-width:1024px){#instruction{font-size:14px;padding:8px 12px;gap:8px}#instruction kbd{font-size:13px}}
    `,
    })
    const label = (keys, action) =>
      page.evaluate(
        ([keys, action]) => {
          const card =
            document.getElementById('instruction') ?? document.body.appendChild(document.createElement('div'))
          card.id = 'instruction'
          card.replaceChildren()
          for (const key of keys) {
            const tag = card.appendChild(document.createElement('kbd'))
            tag.textContent = key
          }
          card.append(action)
        },
        [keys, action],
      )
    await button('start')
    await label(['W'], 'Build speed')
    await down('w')
    await fly(38)
    const heading = track.at(-1).heading
    await label(['Z', '←'], 'Look left under thrust')
    await down('z', 'ArrowLeft')
    await fly(13)
    await up('ArrowLeft')
    await fly(20)
    assert.equal(track.at(-1).looking, true)
    assert.ok(Math.abs(track.at(-1).heading - heading) < 1e-8)
    await up('z')
    await fly(12)
    await label(['Y', 'E'], 'Enter Acro and roll right')
    await key('y')
    await down('e')
    await fly(21)
    await up('e')
    await label(['W'], 'Stay inverted')
    await fly(26)
    const inverted = track.at(-1)
    assert.ok(inverted.up[1] < -0.99 && inverted.v[1] < -15)
    await up('w')
    await key('b')
    await label(['B'], 'Brake and level out')
    await fly(33)
    assert.ok(track.at(-1).up[1] > 0.999 && track.at(-1).speed < 0.5)
    await key('y')
    await key('Escape')
    await button('home')
    await button('dhor')
    await button('settings')
    await button('light-up')
    await key('Escape')
    await button('next')
    await button('next')
    await button('start')
    await label(['W', '↓'], 'Dip toward the river')
    await down('w', 'ArrowDown')
    await fly(4)
    await up('ArrowDown')
    await fly(37)
    await up('w')
    await label([], 'Release thrust to coast')
    await fly(17)
    assert.ok(track.at(-1).v[1] > 5 && track.at(-1).height < 0.3)
    await label([], 'Skip off the surface')
    await fly(53)
    assert.ok(track.at(-1).v[1] > 2 && track.at(-1).height < 0.2)
    await label(['↑', 'Shift'], 'Level out and boost')
    await down('w', 'ArrowUp')
    await fly(4)
    await up('ArrowUp')
    await down('Shift')
    await fly(57)
    await up('w', 'Shift')
    const end = track.at(-1)
    assert.ok(end.phase === 'fly' && end.speed > 410 && end.p[2] < 1584)
  } else if (duo) {
    // All alternate angles come from the in-game replay of the preceding
    // flight. The timeline is the only thing that moves backwards.
    const clip = async (start, count, showControls = false) => {
      const live = track.at(-1)
      await key('j')
      await page.locator('#scrub').evaluate((input, t) => {
        input.value = String(t)
        input.dispatchEvent(new Event('input'))
      }, start)
      await button('playback')
      if (showControls) await fly(18)
      await key('h')
      await fly(count)
      const frame = track.at(-1)
      assert.ok(frame.replay)
      assert.deepEqual(live.p, frame.p)
      assert.equal(live.age, frame.age)
      await key('j')
    }
    await fly(21)
    await button('start')
    await fly(25)
    await down('w')
    await fly(24)
    await key('e')
    await fly(18)
    await down('Shift')
    await fly(38)
    assert.ok(track.at(-1).speed > 395)
    await up('w', 'Shift')
    await down('ArrowLeft')
    await fly(9)
    await up('ArrowLeft')
    await fly(5)
    assert.ok(track.at(-1).coasting && track.at(-1).speed > 330)
    await key('x')
    await fly(17)
    assert.equal(track.at(-1).phase, 'off')
    await key('x')
    await fly(17)
    assert.equal(track.at(-1).phase, 'fly')
    await clip(4.09, 87, true)
    // A full loop, with sustained thrust through both vertical attitudes.
    await jump(3, true)
    await down('w')
    await fly(18)
    const pitch = track.at(-1).pitch
    await down('ArrowUp')
    await fly(118)
    assert.ok(Math.abs(track.at(-1).pitch - pitch) < 0.05)
    await up('w', 'ArrowUp')
    await key('Escape')
    await button('home')
    await button('dhor')
    await fly(20)
    await button('start')
    await fly(23)
    await down('w')
    await fly(27)
    await key('q')
    await fly(21)
    await down('Shift')
    await fly(41)
    assert.equal(track.at(-1).pilot, 'dhor')
    await up('Shift', 'w')
    await key('x')
    await fly(12)
    await key('x')
    await fly(19)
    await clip(1.92, 187)
    await jump(2, true)
    await down('Shift')
    await fly(68)
    assert.ok(track.at(-1).p[2] < 1584 && track.at(-1).phase === 'fly')
    await up('Shift')
    await fly(12)
  } else if (shutdown) {
    // One continuous take. Leave steering and lift neutral until the explicit restart.
    await button('start')
    await fly(25)
    await down('a')
    await fly(6)
    await up('a')
    await key('x')
    await fly(72)
    assert.ok(track.slice(31).every((s) => s.phase === 'off' && s.thrust === 0))
    assert.ok(track.at(-1).height < 0.05)
    await key('x')
    await down('Space')
    await fly(16)
    assert.ok(track.at(-1).phase === 'fly' && track.at(-1).height > 10)
    await up('Space')
    await down('w')
    await fly(28)
    await down('d')
    await fly(20)
    await up('w', 'd')
  } else {
    // Launch, roll, break the sound barrier, cut power, relight and brake.
    await fly(24)
    await button('start')
    await fly(22)
    await down('w')
    await fly(19)
    await key('e')
    await fly(25)
    await down('Shift')
    await fly(44)
    await up('w', 'Shift')
    await key('x')
    await fly(32)
    await key('x')
    await down('w')
    await fly(31)
    await up('w')
    await down('b')
    await fly(23)
    await up('b')
    // Ground start and first person down the avenue.
    await jump(1, true)
    await down('w', 'Shift')
    await fly(22)
    await down('Space')
    await fly(16)
    await up('Space', 'Shift')
    await fly(21)
    await key('v')
    await down('Shift')
    await fly(46)
    await down('Space')
    await fly(18)
    await up('w', 'Shift', 'Space')
    await key('v')
    // Blue hour, skim, pass underneath and turn back toward shore.
    await jump(2, true)
    await down('w', 'c')
    await fly(23)
    await up('c')
    await fly(21)
    await down('Shift')
    await fly(52)
    await key('q')
    await fly(19)
    await up('Shift')
    await down('a')
    await fly(26)
    await up('a', 'w')
    // The stratosphere start points almost straight down over the island.
    await jump(4, true)
    await down('w')
    await fly(45)
    await down('ArrowUp')
    await fly(26)
    await up('ArrowUp')
    await fly(17)
    await up('w')
    // Freeze a bank high over the skyline and rotate the photo camera.
    await jump(3, false)
    await down('w')
    await fly(29)
    await down('d')
    await fly(13)
    await up('w', 'd')
    await key('g')
    await key('h')
    await page.mouse.move(200, height * 0.42)
    await page.mouse.down()
    await fly(53, async (i, n) => {
      const t = i / (n - 1),
        s = t * t * (3 - 2 * t)
      if (i % 3 === 0 && i > 6 && i < 44) await page.mouse.wheel(0, -30)
      await page.mouse.move(200 + 224 * s, height * 0.42 - 33 * s)
    })
    await page.mouse.up()
    await fly(7)
  }
  assert.ok(frames < 40 * fps)
  assert.deepEqual(errors, [])
  writeFileSync(folder + '/positions.json', JSON.stringify(track))
  await page.evaluate(async () => {
    window.samples = (await window.mix.startRendering()).getChannelData(0)
  })
  const buffer = Buffer.alloc(((frames * rate) / fps) * 4)
  for (let start = 0; start < buffer.length; start += 65536) {
    const length = Math.min(65536, buffer.length - start)
    const str = await page.evaluate(
      ([s, l]) => btoa(String.fromCharCode(...new Uint8Array(window.samples.buffer, s, l))),
      [start, length],
    )
    Buffer.from(str, 'base64').copy(buffer, start)
  }
  assert.ok(
    buffer.some((x) => x !== 0),
    'empty sound track',
  )
  writeFileSync(folder + '/mix.f32', buffer)
} finally {
  await browser?.close()
  server.close()
}

if (movie && !turn) {
  const encode = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-v',
      'error',
      '-framerate',
      String(fps),
      '-i',
      folder + '/%05d.jpg',
      '-f',
      'f32le',
      '-ar',
      String(rate),
      '-ac',
      '1',
      '-i',
      folder + '/mix.f32',
      '-t',
      String(frames / fps),
      '-c:v',
      'libx264',
      '-crf',
      shutdown ? '20' : '17',
      '-pix_fmt',
      'yuv420p',
      '-af',
      'loudnorm=I=-17:TP=-2:LRA=11',
      '-ar',
      String(rate),
      '-c:a',
      'aac',
      '-b:a',
      '160k',
      '-movflags',
      '+faststart',
      handling
        ? 'verification/Skyfly-handling.mp4'
        : duo
          ? 'verification/Skyfly-duo.mp4'
          : shutdown
            ? 'verification/Skyfly-shutdown.mp4'
            : 'verification/Skyfly-flight.mp4',
    ],
    { stdio: 'inherit' },
  )
  assert.equal(encode.status, 0, encode.error?.message)
}
console.log('Captured', frames, 'frames over', frames / fps, 'simulation seconds')
