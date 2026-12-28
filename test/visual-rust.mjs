// Rust visual QA harness: canary + deterministic scene screenshots.
// Design contract: docs/rust-rebuild/QA_HARNESS.md. Scenes: test/scenes.json.
//
// Run from the skyfly-rust worktree root, e.g.:
//   node test/visual-rust.mjs [--base http://127.0.0.1:8901/] [--only id,id]
// The harness only READS the server at --base; it never starts one.
// Exit codes: 0 pass, 1 canary/pageerror/scene failure, 2 usage/config error.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MIN_SCREENSHOT_BYTES = 20000
const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_BASE = 'http://127.0.0.1:8901/'
const LAUNCH_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--enable-gpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
]

const usage = `Usage: node test/visual-rust.mjs [options]
  --base <url>       Server already serving the worktree root (default ${DEFAULT_BASE})
  --scenes <path>    Scene manifest (default test/scenes.json beside this script)
  --out <dir>        Screenshot/report dir, relative to cwd (default verification-rust)
  --only <id,id>     Run only these scene ids (comma-separated)
  --canary-only      Run only the canary, then exit
  -h, --help         This text`

function parseArgs(argv) {
  const opts = { base: DEFAULT_BASE, scenes: join(HERE, 'scenes.json'), out: 'verification-rust', only: null, canaryOnly: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const [flag, inline] = a.includes('=') ? a.split(/=(.*)/s).slice(0, 2) : [a, undefined]
    const value = () => {
      const v = inline ?? argv[++i]
      if (v === undefined) throw new Error(`missing value for ${flag}\n${usage}`)
      return v
    }
    if (flag === '--base') opts.base = value()
    else if (flag === '--scenes') opts.scenes = value()
    else if (flag === '--out') opts.out = value()
    else if (flag === '--only') opts.only = value().split(',').map((s) => s.trim()).filter(Boolean)
    else if (flag === '--canary-only') opts.canaryOnly = true
    else if (flag === '-h' || flag === '--help') opts.help = true
    else throw new Error(`unknown argument ${a}\n${usage}`)
  }
  return opts
}

// Playwright lives in the main TS tree on this machine, not in this worktree.
async function loadPlaywright() {
  try {
    const require = createRequire('C:/Users/sal/Documents/skyfly/package.json')
    return require('playwright').chromium
  } catch (mainTreeError) {
    try {
      return (await import('playwright')).chromium
    } catch {
      throw new Error(
        `could not load playwright from the main tree (C:/Users/sal/Documents/skyfly) or this worktree: ${mainTreeError.message}`,
      )
    }
  }
}

// Bundled Chromium is not installed everywhere, so mirror test/launch.mjs and
// fall back to an installed Chrome/Chromium. Undefined means Playwright default.
function resolveExecutable() {
  // System Chrome before AGENT_BROWSER_EXECUTABLE_PATH: on this machine the
  // agent Chromium exposes no WebGPU adapter at all (canary fails cleanly),
  // while system Chrome renders via SwiftShader. CHROME_BIN still wins.
  const candidates = [
    process.env.CHROME_BIN,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    process.env.AGENT_BROWSER_EXECUTABLE_PATH,
    resolve('.test-tools/tmp/chromium'),
    resolve('C:/Users/sal/Documents/skyfly/.test-tools/tmp/chromium'),
  ].filter(Boolean)
  for (const c of candidates) {
    try {
      if (!existsSync(c)) continue
      if (statSync(c).isFile()) return c
      const exe = join(c, 'chrome.exe')
      if (existsSync(exe)) return exe
    } catch {
      // keep looking
    }
  }
  return undefined
}

function buildUrl(base, scene) {
  const u = new URL(scene.path ?? '/', base.endsWith('/') ? base : base + '/')
  const parts = []
  for (const [k, v] of Object.entries(scene.params ?? {})) {
    if (v === true) parts.push(encodeURIComponent(k)) // bare flag: ?qa&manual
    else if (v === false || v == null) continue
    else parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)))
  }
  if (parts.length) u.search = parts.join('&')
  return u.href
}

function monitor(page) {
  const seen = { pageerrors: [], consoleErrors: [], fps: [] }
  page.on('pageerror', (err) => {
    seen.pageerrors.push(String(err))
    console.log('[visual-rust] pageerror:', String(err).slice(0, 500))
  })
  page.on('console', (msg) => {
    const text = msg.text()
    const m = text.match(/fps[=:]\s*(\d+(?:\.\d+)?)/i)
    if (m) seen.fps.push(Number(m[1]))
    if (msg.type() === 'error') {
      seen.consoleErrors.push(text.slice(0, 500))
      console.log('[visual-rust] console.error:', text.slice(0, 500))
    }
  })
  return seen
}

// Best-effort in-page pixel evidence. A WebGPU canvas read back via drawImage
// is often already cleared (nothing preserves it), so an all-black sample is
// INCONCLUSIVE, not a failure; the screenshot size is the hard canary signal.
async function sampleCanvas(page) {
  try {
    return await page.evaluate(async () => {
      try {
        await new Promise((r) => requestAnimationFrame(() => r()))
        const src = document.querySelector('#world') || document.querySelector('canvas')
        if (!src) return { ok: false, reason: 'no canvas element' }
        const w = Math.min(160, src.width || 160)
        const h = Math.max(1, Math.round((w * (src.height || w)) / Math.max(1, src.width || w)))
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        const ctx = c.getContext('2d')
        if (!ctx) return { ok: false, reason: 'no 2d context' }
        ctx.drawImage(src, 0, 0, w, h)
        const d = ctx.getImageData(0, 0, w, h).data
        let sum = 0
        let sumSq = 0
        let nonBlack = 0
        const n = w * h
        for (let i = 0; i < d.length; i += 4) {
          const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
          sum += lum
          sumSq += lum * lum
          if (lum > 8) nonBlack++
        }
        const mean = sum / n
        return {
          ok: true,
          mean: Math.round(mean * 100) / 100,
          variance: Math.round((sumSq / n - mean * mean) * 100) / 100,
          nonBlackFraction: Math.round((nonBlack / n) * 1000) / 1000,
          toDataUrlLength: c.toDataURL().length,
        }
      } catch (e) {
        return { ok: false, reason: String(e) }
      }
    })
  } catch (e) {
    return { ok: false, reason: String(e) }
  }
}

async function probeHook(page) {
  try {
    return await page.evaluate(() => {
      const hook = window.__skyfly || window.sunward
      return hook ? { present: true, read: typeof hook.read === 'function', advance: typeof hook.advance === 'function' } : { present: false }
    })
  } catch {
    return { present: false }
  }
}

async function runAction(page, action, seen) {
  if (action.type === 'key') {
    await page.keyboard.press(action.key)
    console.log(`[visual-rust] key ${action.key}`)
  } else if (action.type === 'wait') {
    await page.waitForTimeout(action.ms ?? 1000)
  } else if (action.type === 'advance') {
    const res = await page.evaluate(
      ({ seconds, hz, paint }) => {
        const hook = window.__skyfly || window.sunward
        if (!hook || typeof hook.advance !== 'function') return { present: false }
        hook.advance(seconds, hz, paint)
        let read = null
        try {
          read = typeof hook.read === 'function' ? hook.read() : null
        } catch {
          read = null
        }
        return { present: true, read }
      },
      { seconds: action.seconds ?? 0, hz: action.hz, paint: action.paint ?? true },
    )
    if (!res.present) {
      console.log('[visual-rust] SKIP advance: no window.__skyfly hook yet (tolerated; screenshot still taken)')
      seen.skippedAdvance = true
    } else {
      console.log('[visual-rust] advance done', res.read ? `state=${res.read.state ?? '?'} time=${res.read.time ?? '?'}` : '')
    }
  } else {
    console.log(`[visual-rust] WARN unknown action type "${action.type}" (ignored)`)
  }
}

async function loadScene(page, base, scene, defaults, seen) {
  const waitFor = { ...(defaults.waitFor ?? {}), ...(scene.waitFor ?? {}) }
  const url = buildUrl(base, scene)
  console.log(`[visual-rust] goto ${url}`)
  await page.goto(url, { waitUntil: 'load', timeout: 60000 })
  if (waitFor.selector) {
    await page.waitForSelector(waitFor.selector, { timeout: waitFor.timeoutMs ?? 30000 })
    console.log(`[visual-rust] ready: ${waitFor.selector}`)
  }
  await page.waitForTimeout(scene.settleMs ?? defaults.settleMs ?? 2000)
  const hook = await probeHook(page)
  console.log(`[visual-rust] __skyfly hook: ${hook.present ? 'present' : 'absent (tolerated)'}`)
  for (const action of scene.actions ?? []) await runAction(page, action, seen)
  return hook
}

async function canary(browser, base, firstScene, defaults, outDir, report) {
  console.log('[visual-rust] CANARY: loading first enabled scene, checking the canvas really renders')
  const page = await browser.newPage({ viewport: firstScene.viewport ?? defaults.viewport ?? { width: 1280, height: 720 } })
  const seen = monitor(page)
  try {
    await loadScene(page, base, firstScene, defaults, seen)
    const shot = join(outDir, 'canary.png')
    const buf = await page.screenshot({ path: shot })
    const sample = await sampleCanvas(page)
    const sizeOk = buf.length > MIN_SCREENSHOT_BYTES
    const sampleOk = sample.ok && (sample.mean > 1 || sample.nonBlackFraction > 0.01)
    console.log(`[visual-rust] canary screenshot ${shot} (${buf.length} bytes, need >${MIN_SCREENSHOT_BYTES})`)
    console.log(`[visual-rust] canary in-page sample ${JSON.stringify(sample)}`)
    if (sample.ok && !sampleOk)
      console.log('[visual-rust] canary WARN: in-page sample black/uniform; WebGPU readback is usually cleared, so this alone does not fail (see QA_HARNESS.md)')
    if (seen.fps.length) console.log(`[visual-rust] canary fps last=${seen.fps[seen.fps.length - 1]}`)
    const pass = sizeOk && seen.pageerrors.length === 0
    report.canary = { pass, screenshot: shot, bytes: buf.length, sample, pageerrors: seen.pageerrors, fpsLast: seen.fps.at(-1) ?? null }
    console.log(`[visual-rust] CANARY ${pass ? 'PASS' : 'FAIL'}`)
    return pass
  } catch (e) {
    report.canary = { pass: false, error: String(e), pageerrors: seen.pageerrors }
    console.log('[visual-rust] CANARY FAIL:', String(e).slice(0, 500))
    return false
  } finally {
    await page.close().catch(() => {})
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log(usage)
    return 0
  }
  let manifest
  try {
    manifest = JSON.parse(readFileSync(opts.scenes, 'utf8'))
  } catch (e) {
    console.error(`[visual-rust] cannot read scenes manifest ${opts.scenes}: ${e.message}`)
    return 2
  }
  const defaults = manifest.defaults ?? {}
  const scenes = manifest.scenes ?? []
  const ids = new Set()
  for (const s of scenes) {
    if (!s.id || ids.has(s.id)) {
      console.error(`[visual-rust] manifest: missing or duplicate scene id "${s.id}"`)
      return 2
    }
    ids.add(s.id)
  }
  const selected = scenes.filter((s) => !opts.only || opts.only.includes(s.id))
  if (opts.only) {
    for (const id of opts.only) if (!ids.has(id)) console.error(`[visual-rust] WARN --only id not in manifest: ${id}`)
  }
  const enabled = selected.filter((s) => s.enabled !== false)
  const report = { base: opts.base, outDir: opts.out, scenes: [], canary: null }
  mkdirSync(opts.out, { recursive: true })

  const chromium = await loadPlaywright()
  const executablePath = resolveExecutable()
  console.log(`[visual-rust] base=${opts.base} executable=${executablePath ?? '(playwright default)'}`)
  const browser = await chromium.launch({ headless: process.env.HEADED !== '1', executablePath, args: LAUNCH_ARGS })
  report.browser = browser.version()
  let failed = false
  try {
    const first = enabled[0] ?? scenes.find((s) => s.enabled !== false)
    if (!first) {
      console.error('[visual-rust] no enabled scenes in manifest; nothing to canary against')
      return 2
    }
    const canaryPass = await canary(browser, opts.base, first, defaults, opts.out, report)
    if (!canaryPass) failed = true
    else if (!opts.canaryOnly) {
      for (const scene of selected) {
        if (scene.enabled === false) {
          console.log(`[visual-rust] SKIP scene ${scene.id} (enabled:false, planned)`)
          report.scenes.push({ id: scene.id, status: 'skipped-disabled' })
          continue
        }
        const started = Date.now()
        const page = await browser.newPage({ viewport: scene.viewport ?? defaults.viewport ?? { width: 1280, height: 720 } })
        const seen = monitor(page)
        const entry = { id: scene.id, status: 'pass' }
        try {
          await loadScene(page, opts.base, scene, defaults, seen)
          const shot = join(opts.out, basename(scene.screenshot ?? scene.id + '.png'))
          const buf = await page.screenshot({ path: shot })
          entry.screenshot = shot
          entry.bytes = buf.length
          entry.fpsLast = seen.fps.at(-1) ?? null
          entry.pageerrors = seen.pageerrors
          if (seen.skippedAdvance) entry.note = 'advance skipped: no __skyfly hook'
          if (buf.length <= MIN_SCREENSHOT_BYTES) console.log(`[visual-rust] WARN ${scene.id} screenshot small (${buf.length} bytes)`)
          if (seen.pageerrors.length) {
            entry.status = 'fail'
            failed = true
          }
          console.log(
            `[visual-rust] scene ${scene.id}: ${entry.status.toUpperCase()} ${shot} (${buf.length} bytes, fps=${entry.fpsLast ?? 'n/a'}, ${Date.now() - started}ms)`,
          )
        } catch (e) {
          entry.status = 'fail'
          entry.error = String(e).slice(0, 500)
          entry.pageerrors = seen.pageerrors
          failed = true
          console.log(`[visual-rust] scene ${scene.id}: FAIL ${entry.error}`)
        } finally {
          report.scenes.push(entry)
          await page.close().catch(() => {})
        }
      }
    }
  } finally {
    await browser.close().catch(() => {})
    writeFileSync(join(opts.out, 'report.json'), JSON.stringify(report, null, 2))
  }
  console.log(`[visual-rust] ${failed ? 'FAIL' : 'PASS'} (report: ${join(opts.out, 'report.json')})`)
  return failed ? 1 : 0
}

process.exitCode = await main().catch((e) => {
  console.error('[visual-rust] fatal:', e)
  return 2
})
