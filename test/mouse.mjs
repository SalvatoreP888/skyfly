import { launch, url, monitor } from './launch.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
const browser = await launch()
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const errors = monitor(p)
  await p.goto(url + '?qa&manual')
  await p.waitForFunction(() => window.sunward)
  await p.keyboard.press('Enter')
  const step = async (seconds, hz = 60) =>
    p.evaluate(
      ([s, h]) => {
        window.sunward.advance(s, h)
        return window.sunward.read()
      },
      [seconds, hz],
    )
  const start = await step(0.2)
  await p.mouse.click(640, 360)
  assert.equal((await step(0)).steering, true)
  await p.mouse.move(938, 344, { steps: 4 })
  const right = await step(1.85)
  assert.ok(right.bank > 0.78 && right.course > 0.2)
  await p.mouse.move(640, 360, { steps: 4 })
  const level = await step(2)
  assert.ok(Math.abs(level.bank) < 0.01)
  await p.mouse.move(326, 283, { steps: 4 })
  const left = await step(2.2)
  assert.ok(left.bank < -0.8 && left.course < level.course && left.vy > 0)
  await p.mouse.wheel(0, -120)
  await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  const power = await step(0.25, 144)
  assert.ok(power.power > start.power)
  await p.mouse.click(326, 283)
  const release = await step(2.2)
  assert.ok(!release.steering && Math.abs(release.bank) < 0.01)
  await p.mouse.move(601, 361)
  await p.mouse.down({ button: 'right' })
  await p.mouse.move(830, 363, { steps: 4 })
  const look = await step(0.43)
  assert.ok(look.look > 0.6)
  await p.mouse.up({ button: 'right' })
  await p.mouse.move(641, 363)
  await p.mouse.down()
  await p.mouse.move(741, 363, { steps: 3 })
  const drag = await step(1.1)
  assert.ok(drag.bank > 0.6)
  await p.mouse.up()
  const dragEnd = await step(2)
  assert.ok(!dragEnd.steering && Math.abs(dragEnd.bank) < 0.01)
  await p.keyboard.press('r')
  await p.keyboard.press('t')
  await p.mouse.move(890, 360)
  assert.ok((await step(1.4)).bank > 0.6)
  await p.keyboard.press('m')
  assert.equal((await step(0)).state, 'map')
  await p.keyboard.press('Escape')
  const resumed = await step(1.8)
  assert.ok(resumed.steering && Math.abs(resumed.bank) < 0.01)
  await p.keyboard.press('r')
  assert.ok((await step(0.1)).steering)
  await p.keyboard.down('ArrowLeft')
  const keyboard = await step(1.5)
  await p.keyboard.up('ArrowLeft')
  assert.ok(!keyboard.steering && keyboard.bank < -0.8)
  await step(2)
  assert.equal(await p.locator('#mouse').isVisible(), false)
  assert.ok(!(await p.locator('#hint').innerText()).includes('Wheel for power'))
  assert.deepEqual(errors, [])
  const report = {
    browser: browser.version(),
    rightBankDeg: (right.bank * 180) / Math.PI,
    rightTrackDeg: (right.course * 180) / Math.PI,
    levelBankDeg: (level.bank * 180) / Math.PI,
    leftBankDeg: (left.bank * 180) / Math.PI,
    leftClimbMps: left.vy,
    wheelPowerDelta: power.power - start.power,
    releaseBankDeg: (release.bank * 180) / Math.PI,
    lookRad: look.look,
    dragBankDeg: (drag.bank * 180) / Math.PI,
    recenteredAfterMap: resumed.steering && Math.abs(resumed.bank) < 0.01,
    switchedToKeyboard: !keyboard.steering && keyboard.bank < -0.8,
    errors,
  }
  console.log(report)
  writeFileSync('verification/mouse.json', JSON.stringify(report, null, 2))
} finally {
  await browser.close()
}
