import { launch, url, monitor } from './launch.mjs'
import { writeFileSync } from 'node:fs'
const browser = await launch()
const log = []
try {
  console.log('Chromium', browser.version())
  for (const [width, height, setting] of process.env.QUICK
    ? [[1280, 720, 0]]
    : [
        [1280, 720, 0],
        [1280, 720, 1],
        [1440, 900, 2],
      ]) {
    const page = await browser.newPage({ viewport: { width, height } })
    const errors = monitor(page)
    await page.goto(url + '?qa')
    await page.waitForFunction(() => window.sunward, null, { timeout: 30000 })
    if (setting) {
      await page.locator('[data-action="settings"]:visible').first().click()
      for (let i = 0; i < setting; i++) await page.locator('[data-action="quality"]:visible').click()
      await page.keyboard.press('Escape')
    }
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.sunward.read().state === 'flying')
    const result = await page.evaluate(async () => {
      const gl = document.querySelector('#world').getContext('webgl2')
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      const hardware = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'Unknown'
      const raf = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const pixel = new Uint8Array(4)
      // Drain queued draws at the boundaries of the timed run. Measure
      // completed work separately from compositor timestamps and JIT warmup.
      function sync() {
        gl.readPixels(2, 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      }
      const loadMs = performance.now()
      while (performance.now() < loadMs + 9300) await raf()
      sync()
      const frames = [],
        samples = []
      let t0 = performance.now(),
        last = t0
      const first = window.sunward.read()
      let prev = first.issued,
        callbacks = 0
      while (performance.now() - t0 < 15000) {
        await raf()
        callbacks++
        const current = window.sunward.read()
        if (prev === current.issued) continue
        prev = current.issued
        frames.push(current.paintedAt - last)
        last = current.paintedAt
        if (frames.length % 10 === 0) samples.push(current.scale)
      }
      const cpuEnd = performance.now()
      sync()
      const end = performance.now()
      const final = window.sunward.read()
      const sorted = frames.slice().sort((a, b) => a - b)
      const pct = (p) => +sorted[Math.floor(p * (sorted.length - 1))].toFixed(2)
      return {
        hardware,
        width: innerWidth,
        height: innerHeight,
        quality: final.quality,
        glWidth: gl.drawingBufferWidth,
        glHeight: gl.drawingBufferHeight,
        msFromNavigationToFlight: Math.round(loadMs),
        frameCount: frames.length,
        callbacks,
        detail: final.detail,
        flightSeconds: +(final.time - first.time).toFixed(3),
        wallSeconds: +((end - t0) / 1000).toFixed(3),
        drainMs: +(end - cpuEnd).toFixed(2),
        fps: +((1000 * frames.length) / (end - t0)).toFixed(2),
        p50ms: pct(0.5),
        p95ms: pct(0.95),
        p99ms: pct(0.99),
        maxMs: pct(1),
        over33ms: frames.filter((t) => t > 33.34).length,
        scale: final.scale,
        initialScale: first.scale,
        calls: final.calls,
        triangles: final.triangles,
        state: final.state,
        rawFrames: frames.map((v) => +v.toFixed(1)),
        scaleLog: samples,
      }
    })
    log.push({ chromium: browser.version(), ...result, errors })
    console.log({ ...result, rawFrames: undefined, scaleLog: undefined })
    writeFileSync('verification/frame-times.json', JSON.stringify(log, null, 2))
    await page.close()
  }
} finally {
  await browser.close()
}
