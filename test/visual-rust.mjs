// Rust visual QA harness: canary + deterministic scene screenshots.
// Design contract: docs/rust-rebuild/QA_HARNESS.md. Scenes: test/scenes.json.
//
// Run from the skyfly-rust worktree root, e.g.:
//   node test/visual-rust.mjs [--base http://127.0.0.1:8901/] [--only id,id]
// The harness only READS the server at --base; it never starts one.
// Exit codes: 0 pass, 1 canary/pageerror/scene failure, 2 usage/config error.
//
// A scene may declare `touch:true` and/or `mobile:true` to run in a touch
// browser context (browser.newContext with hasTouch/isMobile + its own
// viewport); scenes without either flag keep the plain desktop newPage.
//
// A scene may declare `steps` (run after any legacy `actions`):
//   {type:'click',selector|action,settleMs?,tap?} Playwright click (or tap
//                                             when tap is true) (+settle wait)
//   {type:'setInput',state:{...}}             merge into __skyflyInputState
//                                             (null allowed); re-applied
//                                             before every advance chunk
//   {type:'pushEvent',name}                   __skyflyInput.pushEvent(name)
//   {type:'advance',seconds,hz?=120,paint?}   __skyfly.advance in <=2s chunks
//   {type:'wait',ms} / {type:'waitReady',selector?,timeoutMs?,ms?}
//   {type:'assert',path,min?,max?,equals?,notEmpty?}
//                                             dot-read of __skyfly.read();
//                                             failure fails the scene
//   {type:'screenshot',name}                  saved under --out
//   {type:'evaluate',fn}                      page.evaluate(fnString)
//   {type:'key',key}                          keyboard press
// Steps fail loudly (missing hook/input, fallback hook, failed assert,
// unknown type) instead of being tolerated like legacy actions.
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

// Touch/mobile scenes get their own browser context (Playwright mobile
// emulation reports a coarse pointer, which the glue uses to show touch UI);
// every other scene keeps the original plain desktop page.
async function openPage(browser, scene, defaults) {
  const viewport = scene.viewport ?? defaults.viewport ?? { width: 1280, height: 720 }
  if (scene.touch === true || scene.mobile === true) {
    const context = await browser.newContext({
      viewport,
      hasTouch: scene.touch === true,
      isMobile: scene.mobile === true,
    })
    const page = await context.newPage()
    return { page, context }
  }
  const page = await browser.newPage({ viewport })
  return { page, context: null }
}

function buildUrl(base, scene) {
  if (scene.url) return new URL(scene.url, base.endsWith('/') ? base : base + '/').href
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
      return hook
        ? { present: true, fallback: window.__skyflyFallback === true, read: typeof hook.read === 'function', advance: typeof hook.advance === 'function' }
        : { present: false }
    })
  } catch {
    return { present: false }
  }
}

function fmtVal(v) {
  if (typeof v === 'number') return String(Math.round(v * 1000) / 1000)
  const s = typeof v === 'string' ? JSON.stringify(v) : (JSON.stringify(v) ?? String(v))
  return s.length > 60 ? s.slice(0, 57) + '...' : s
}

function compactRead(read) {
  if (!read || typeof read !== 'object') return '(no read)'
  const keys = ['state', 'craft', 'kind', 'v', 'x', 'y', 'z', 'vy', 'throttle', 'power', 'time', 'crash']
  return keys.filter((k) => k in read).map((k) => `${k}=${fmtVal(read[k])}`).join(' ')
}

function makeCtx(sceneId, outDir) {
  return { sceneId, outDir, lastInput: null, lastRead: null, asserts: [], screenshots: [] }
}

// One atomic set-input + advance chunk: merging the patch and advancing in a
// single evaluate keeps glue's rAF compute() from zeroing the input between
// the two (it recomputes roll/pitch/power from held keys every frame).
async function advanceChunk(page, { patch, seconds, hz, paint }) {
  return page.evaluate(
    ({ patch, seconds, hz, paint }) => {
      const safe = (v) => {
        if (v == null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v
        try {
          return JSON.parse(JSON.stringify(v))
        } catch {
          return String(v)
        }
      }
      const sanitize = (r) =>
        r && typeof r === 'object' ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, safe(v)])) : (r ?? null)
      if (patch) {
        const S = window.__skyflyInputState
        if (!S) return { present: false, reason: 'no window.__skyflyInputState' }
        Object.assign(S, patch)
      }
      const hook = window.__skyfly || window.sunward
      if (!hook || typeof hook.advance !== 'function') return { present: false, reason: 'no window.__skyfly.advance' }
      hook.advance(seconds, hz, paint)
      let read = null
      try {
        read = typeof hook.read === 'function' ? hook.read() : null
      } catch {
        read = null
      }
      return { present: true, fallback: window.__skyflyFallback === true, read: sanitize(read) }
    },
    { patch: patch ?? null, seconds, hz, paint },
  )
}

async function applyInput(page, patch) {
  return page.evaluate(
    (p) => {
      const S = window.__skyflyInputState
      if (!S) return { present: false }
      Object.assign(S, p)
      return { present: true }
    },
    patch,
  )
}

async function readPath(page, path) {
  return page.evaluate(
    (p) => {
      const safe = (v) => {
        if (v == null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v
        try {
          return JSON.parse(JSON.stringify(v))
        } catch {
          return String(v)
        }
      }
      const hook = window.__skyfly || window.sunward
      if (!hook || typeof hook.read !== 'function') return { found: false, reason: 'no window.__skyfly.read' }
      let cur
      try {
        cur = hook.read()
      } catch (e) {
        return { found: false, reason: String(e) }
      }
      for (const seg of p.split('.')) {
        if (cur == null || (typeof cur !== 'object' && typeof cur !== 'function') || !(seg in cur)) return { found: false }
        cur = cur[seg]
      }
      return { found: true, fallback: window.__skyflyFallback === true, value: safe(cur) }
    },
    path,
  )
}

async function runStep(page, step, ctx, seen) {
  const id = ctx.sceneId
  const type = step.type
  if (type === 'click') {
    const selector = step.selector ?? (step.action ? `[data-action="${step.action}"]` : null)
    if (!selector) throw new Error(`scene ${id}: click step needs selector or action`)
    if (step.tap === true) await page.locator(selector).first().tap({ timeout: step.timeoutMs ?? 15000 })
    else await page.locator(selector).first().click({ timeout: step.timeoutMs ?? 15000 })
    console.log(`[visual-rust] step ${id} ${step.tap === true ? 'tap' : 'click'} ${selector}`)
    await page.waitForTimeout(step.settleMs ?? 250)
  } else if (type === 'setInput') {
    const patch = step.state ?? step.patch ?? {}
    ctx.lastInput = { ...(ctx.lastInput ?? {}), ...patch }
    const res = await applyInput(page, patch)
    if (!res.present) throw new Error(`scene ${id}: setInput failed: no window.__skyflyInputState`)
    console.log(`[visual-rust] step ${id} setInput ${JSON.stringify(patch)}`)
  } else if (type === 'pushEvent') {
    const name = step.name ?? step.event
    if (!name) throw new Error(`scene ${id}: pushEvent step needs name`)
    const ok = await page.evaluate(
      (n) => {
        const api = window.__skyflyInput
        if (!api || typeof api.pushEvent !== 'function') return false
        api.pushEvent(n)
        return true
      },
      name,
    )
    if (!ok) throw new Error(`scene ${id}: pushEvent failed: no window.__skyflyInput.pushEvent`)
    console.log(`[visual-rust] step ${id} pushEvent ${name}`)
    await page.waitForTimeout(step.settleMs ?? 150)
  } else if (type === 'advance') {
    let remaining = Number(step.seconds ?? 0)
    const hz = step.hz ?? 120
    let total = 0
    while (remaining > 1e-9) {
      const chunk = Math.min(2, remaining)
      const res = await advanceChunk(page, { patch: ctx.lastInput, seconds: chunk, hz, paint: step.paint ?? true })
      if (!res.present) throw new Error(`scene ${id}: advance failed: ${res.reason ?? 'no __skyfly hook'}`)
      if (res.fallback) throw new Error(`scene ${id}: advance hit the synthetic fallback __skyfly (Rust hook not installed)`)
      total += chunk
      remaining -= chunk
      ctx.lastRead = res.read
      console.log(`[visual-rust] step ${id} advance +${chunk}s (t=${fmtVal(total)}): ${compactRead(res.read)}`)
    }
    if (total === 0) console.log(`[visual-rust] step ${id} advance 0s (no-op)`)
  } else if (type === 'wait') {
    await page.waitForTimeout(step.ms ?? 1000)
  } else if (type === 'waitReady') {
    const selector = step.selector ?? 'body[data-ready="true"]'
    await page.waitForSelector(selector, { timeout: step.timeoutMs ?? 30000, state: step.state ?? 'attached' })
    console.log(`[visual-rust] step ${id} waitReady ${selector}`)
    if (step.ms) await page.waitForTimeout(step.ms)
  } else if (type === 'assert') {
    const path = step.path
    if (!path) throw new Error(`scene ${id}: assert step needs path`)
    const hasMin = 'min' in step
    const hasMax = 'max' in step
    const hasEq = 'equals' in step
    const hasNe = 'notEmpty' in step
    if (!hasMin && !hasMax && !hasEq && !hasNe) throw new Error(`scene ${id}: assert ${path} needs one of min/max/equals/notEmpty`)
    const res = await readPath(page, path)
    const value = res.found ? res.value : undefined
    let pass = res.found
    const detail = []
    if (hasMin) {
      const ok = typeof value === 'number' && value >= step.min
      pass = pass && ok
      detail.push(`min=${fmtVal(step.min)} ${ok ? 'ok' : 'FAIL'}`)
    }
    if (hasMax) {
      const ok = typeof value === 'number' && value <= step.max
      pass = pass && ok
      detail.push(`max=${fmtVal(step.max)} ${ok ? 'ok' : 'FAIL'}`)
    }
    if (hasEq) {
      const ok = Object.is(value, step.equals) || JSON.stringify(value) === JSON.stringify(step.equals)
      pass = pass && ok
      detail.push(`equals=${fmtVal(step.equals)} ${ok ? 'ok' : 'FAIL'}`)
    }
    if (hasNe) {
      const nonEmpty =
        value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0) &&
        !(value && typeof value === 'object' && Object.keys(value).length === 0)
      const ok = step.notEmpty ? nonEmpty : !nonEmpty
      pass = pass && ok
      detail.push(`notEmpty=${step.notEmpty} ${ok ? 'ok' : 'FAIL'}`)
    }
    ctx.asserts.push({
      path,
      value: value ?? null,
      pass,
      ...(hasMin ? { min: step.min } : {}),
      ...(hasMax ? { max: step.max } : {}),
      ...(hasEq ? { equals: step.equals } : {}),
      ...(hasNe ? { notEmpty: step.notEmpty } : {}),
    })
    console.log(
      `[visual-rust] assert ${id} ${path}=${fmtVal(value)} ${pass ? 'OK' : 'FAIL'}` +
        `${detail.length ? ` (${detail.join(', ')})` : ''}${res.found ? '' : ` [${res.reason ?? 'path not found'}]`}`,
    )
    if (!pass) throw new Error(`assert failed: scene ${id} ${path}=${fmtVal(value)} (${detail.join(', ') || res.reason || 'not found'})`)
  } else if (type === 'screenshot') {
    const name = basename(step.name ?? `${id}.png`)
    const shot = join(ctx.outDir, name)
    const buf = await page.screenshot({ path: shot })
    ctx.screenshots.push({ path: shot, bytes: buf.length })
    console.log(`[visual-rust] step ${id} screenshot ${shot} (${buf.length} bytes)`)
    if (buf.length <= MIN_SCREENSHOT_BYTES) console.log(`[visual-rust] WARN ${id} screenshot small (${buf.length} bytes)`)
  } else if (type === 'evaluate') {
    if (!step.fn) throw new Error(`scene ${id}: evaluate step needs fn`)
    const result = await page.evaluate(step.fn)
    console.log(`[visual-rust] step ${id} evaluate -> ${fmtVal(result)}`)
  } else if (type === 'key') {
    await page.keyboard.press(step.key)
    console.log(`[visual-rust] step ${id} key ${step.key}`)
  } else {
    throw new Error(`scene ${id}: unknown step type "${type}"`)
  }
}

async function runSteps(page, steps, ctx, seen) {
  for (const step of steps ?? []) await runStep(page, step, ctx, seen)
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

async function loadScene(page, base, scene, defaults, seen, ctx) {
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
  console.log(
    `[visual-rust] __skyfly hook: ${hook.present ? (hook.fallback ? 'present (synthetic fallback)' : 'present') : 'absent (tolerated)'}`,
  )
  for (const action of scene.actions ?? []) await runAction(page, action, seen)
  if (scene.steps?.length) await runSteps(page, scene.steps, ctx ?? makeCtx(scene.id, 'verification-rust'), seen)
  return hook
}

async function canary(browser, base, firstScene, defaults, outDir, report) {
  console.log('[visual-rust] CANARY: loading first enabled scene, checking the canvas really renders')
  const { page, context } = await openPage(browser, firstScene, defaults)
  const seen = monitor(page)
  try {
    await loadScene(page, base, firstScene, defaults, seen, makeCtx(firstScene.id, outDir))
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
    if (context) await context.close().catch(() => {})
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
        const { page, context } = await openPage(browser, scene, defaults)
        const seen = monitor(page)
        const ctx = makeCtx(scene.id, opts.out)
        const entry = { id: scene.id, status: 'pass' }
        try {
          await loadScene(page, opts.base, scene, defaults, seen, ctx)
          let shot
          let shotBytes
          if (ctx.screenshots.length) {
            const last = ctx.screenshots[ctx.screenshots.length - 1]
            shot = last.path
            shotBytes = last.bytes
            entry.screenshots = ctx.screenshots
          } else {
            shot = join(opts.out, basename(scene.screenshot ?? scene.id + '.png'))
            const buf = await page.screenshot({ path: shot })
            shotBytes = buf.length
          }
          entry.screenshot = shot
          entry.bytes = shotBytes
          entry.asserts = ctx.asserts
          entry.lastRead = ctx.lastRead
          entry.fpsLast = seen.fps.at(-1) ?? null
          entry.pageerrors = seen.pageerrors
          if (seen.skippedAdvance) entry.note = 'advance skipped: no __skyfly hook'
          if (shotBytes <= MIN_SCREENSHOT_BYTES) console.log(`[visual-rust] WARN ${scene.id} screenshot small (${shotBytes} bytes)`)
          if (seen.pageerrors.length) {
            entry.status = 'fail'
            failed = true
          }
          console.log(
            `[visual-rust] scene ${scene.id}: ${entry.status.toUpperCase()} ${shot} (${shotBytes} bytes, fps=${entry.fpsLast ?? 'n/a'}, ${Date.now() - started}ms)`,
          )
        } catch (e) {
          entry.status = 'fail'
          entry.error = String(e).slice(0, 500)
          entry.asserts = ctx.asserts
          entry.lastRead = ctx.lastRead
          entry.pageerrors = seen.pageerrors
          failed = true
          console.log(`[visual-rust] scene ${scene.id}: FAIL ${entry.error}`)
        } finally {
          report.scenes.push(entry)
          await page.close().catch(() => {})
          if (context) await context.close().catch(() => {})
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
