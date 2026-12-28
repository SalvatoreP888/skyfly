import { launch, url, monitor } from './launch.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

// This run uses the browser's live animation clock. No manual stepping.
const browser = await launch()
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = monitor(p)
  await p.context().setOffline(true)
  await p.goto(url + '?qa')
  await p.waitForFunction(() => window.sunward, null, { timeout: 35000 })
  const read = () => p.evaluate(() => window.sunward.read())
  const until = async (pred) => {
    await p.waitForFunction(pred, null, { timeout: 26000 })
    return read()
  }
  await p.keyboard.press('Enter')
  const start = await until(() => window.sunward.read().time > 8.5)
  await p.mouse.click(640, 360)
  await p.mouse.move(906, 350, { steps: 3 })
  const turn = await until(() => window.sunward.read().bank > 0.7 && window.sunward.read().course > 0.076)
  await p.mouse.move(640, 360, { steps: 2 })
  const level = await until(() => Math.abs(window.sunward.read().bank) < 0.01)
  await p.mouse.wheel(0, -120)
  const powered = await until(() => window.sunward.read().power > 0.63)
  await p.mouse.click(640, 360)
  await p.keyboard.press('Escape')
  const paused = await until(() => window.sunward.read().state === 'pause')
  await p.evaluate(
    () =>
      new Promise((resolve) => {
        let frames = 0
        const sample = () => {
          if (++frames >= 12) resolve()
          else requestAnimationFrame(sample)
        }
        requestAnimationFrame(sample)
      }),
  )
  assert.equal((await read()).time, paused.time)
  await p.keyboard.press('r')
  await p.keyboard.down('ArrowDown')
  const crash = await until(() => window.sunward.read().state === 'crash')
  await p.keyboard.up('ArrowDown')
  assert.equal(crash.crash, 'Water contact')
  await p.keyboard.press('r')
  const restored = await until(
    () => window.sunward.read().state === 'flying' && window.sunward.read().time > 0.28,
  )
  assert.ok(restored.y > 480 && restored.issued > start.issued + 35)
  assert.deepEqual(errors, [])
  const report = { browser: browser.version(), start, turn, level, powered, paused, crash, restored, errors }
  writeFileSync('verification/live.json', JSON.stringify(report, null, 2))
  console.log('PASS real-time mouse steering, centering, power, pause, dive, impact and restart', {
    bankDeg: (turn.bank * 180) / Math.PI,
    levelDeg: (level.bank * 180) / Math.PI,
    impactTime: crash.time,
  })
} finally {
  await browser.close()
}
