// GPU fps probe: measures the page's own `skyfly-rust fps=…` console lines
// on a real-GPU attempt first (system Chrome, HEADFUL, no SwiftShader ANGLE),
// falling back to headless SwiftShader only if the headful attempt fails.
// Exit 0 iff the page became ready and at least one fps line was captured.
// The browser is always closed in a finally block, headful window included.
//
// Run from the skyfly-rust worktree root, e.g.:
//   node test/gpu-probe.mjs [--base http://127.0.0.1:8901/]
import { existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const DEFAULT_BASE = 'http://127.0.0.1:8901/'
const SHOT_PATH = join(tmpdir(), 'skyfly-gpu-probe.png')

// No swiftshader angles on purpose: let headful Chrome pick the real GPU.
const REAL_GPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--enable-gpu',
  '--enable-features=Vulkan',
]
const SWIFT_SHADER_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--enable-gpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
]

function parseBase(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--base') return argv[++i] ?? DEFAULT_BASE
    if (a.startsWith('--base=')) return a.slice('--base='.length)
    if (a === '-h' || a === '--help') return null
    throw new Error(`unknown argument ${a}`)
  }
  return DEFAULT_BASE
}

// Playwright lives in the main TS tree on this machine, not in this worktree
// (same resolution as test/visual-rust.mjs).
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

// System Chrome first, mirroring test/visual-rust.mjs.
function resolveExecutable() {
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

function classify(adapterLines, adapterInfo, label) {
  const joined = [...adapterLines, adapterInfo ?? ''].join(' | ')
  if (/swiftshader|llvmpipe|software/i.test(joined)) return 'SwiftShader-only'
  // BrowserWebGpu often reports a blank adapter name; a named non-software
  // adapter, or non-empty WebGPU adapterInfo, is positive real-GPU evidence.
  const named = adapterLines.some((l) => /adapter(?:\[[^\]]*\])?:\s*\S/.test(l.replace(/\(BrowserWebGpu\)\s*$/, '')))
  if (named || (adapterInfo && /"(?:vendor|architecture|device|description)":\s*"(?!")[^"]+"/.test(adapterInfo)))
    return 'real GPU'
  if (adapterLines.length)
    return 'real GPU likely (headful default angles, adapter name blank; not SwiftShader-named)'
  return label === 'headful-default' ? 'unknown (no adapter line captured)' : 'SwiftShader-only'
}

async function attempt(chromium, executablePath, base, { label, headless, args }) {
  console.log(`[gpu-probe] attempt ${label}: headless=${headless} args=${args.join(' ')}`)
  const adapterLines = []
  const fpsLines = []
  const pageerrors = []
  let adapterInfo = null
  let browser
  let ready = false
  try {
    browser = await chromium.launch({ headless, executablePath, args })
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    page.on('console', (msg) => {
      const text = msg.text()
      if (text.includes('adapter')) {
        adapterLines.push(text)
        console.log(`[gpu-probe] console adapter: ${text}`)
      }
      if (text.includes('skyfly-rust fps=')) {
        fpsLines.push(text)
        console.log(`[gpu-probe] console ${text}`)
      }
      if (msg.type() === 'error') console.log(`[gpu-probe] console.error: ${text.slice(0, 500)}`)
    })
    page.on('pageerror', (err) => {
      pageerrors.push(String(err))
      console.log('[gpu-probe] pageerror:', String(err).slice(0, 500))
    })
    const url = new URL('?qa&manual', base.endsWith('/') ? base : base + '/').href
    console.log(`[gpu-probe] goto ${url}`)
    await page.goto(url, { waitUntil: 'load', timeout: 60000 })
    await page.waitForSelector('body[data-ready="true"]', { timeout: 30000, state: 'attached' })
    ready = true
    console.log('[gpu-probe] ready: body[data-ready="true"]')
    // Corroborate the page's own adapter line with the WebGPU adapterInfo
    // (Chrome often blanks the name, so this may legitimately stay empty).
    try {
      const info = await page.evaluate(async () => {
        try {
          if (!navigator.gpu) return { present: false }
          const a = await navigator.gpu.requestAdapter()
          if (!a) return { present: false, reason: 'no adapter' }
          const i = a.info ?? {}
          return { present: true, vendor: i.vendor ?? '', architecture: i.architecture ?? '', device: i.device ?? '', description: i.description ?? '' }
        } catch (e) {
          return { present: false, reason: String(e) }
        }
      })
      adapterInfo = JSON.stringify(info)
      console.log(`[gpu-probe] webgpu adapterInfo: ${adapterInfo}`)
    } catch (e) {
      console.log(`[gpu-probe] webgpu adapterInfo probe failed: ${String(e).slice(0, 300)}`)
    }
    await page.locator('#fly').first().click({ timeout: 15000 })
    console.log('[gpu-probe] clicked #fly; collecting fps for 6s')
    await page.waitForTimeout(6000)
    await page.screenshot({ path: SHOT_PATH })
    console.log(`[gpu-probe] screenshot ${SHOT_PATH}`)
  } catch (e) {
    console.log(`[gpu-probe] attempt ${label} failed: ${String(e).slice(0, 500)}`)
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
  const verdict = classify(adapterLines, adapterInfo, label)
  const ok = ready && fpsLines.length > 0
  console.log(
    `[gpu-probe] attempt ${label} done: ready=${ready} fpsLines=${fpsLines.length} ` +
      `adapterLines=${adapterLines.length} pageerrors=${pageerrors.length} verdict=${verdict} ${ok ? 'OK' : 'NOT-OK'}`,
  )
  return { label, headless, ready, fpsLines, adapterLines, adapterInfo, pageerrors, verdict, ok }
}

async function main() {
  const base = parseBase(process.argv.slice(2))
  if (base === null) {
    console.log('Usage: node test/gpu-probe.mjs [--base <url>]')
    return 0
  }
  const chromium = await loadPlaywright()
  const executablePath = resolveExecutable()
  console.log(`[gpu-probe] base=${base} executable=${executablePath ?? '(playwright default)'}`)

  const first = await attempt(chromium, executablePath, base, {
    label: 'headful-default',
    headless: false,
    args: REAL_GPU_ARGS,
  })
  const result = first.ok
    ? first
    : await attempt(chromium, executablePath, base, {
        label: 'headless-swiftshader',
        headless: true,
        args: SWIFT_SHADER_ARGS,
      })

  if (result.label === 'headless-swiftshader') {
    console.log('[gpu-probe] VERDICT: SwiftShader-only (headful real-GPU attempt failed; fps below is software rendering)')
  } else {
    console.log(`[gpu-probe] VERDICT: ${result.verdict}`)
  }
  for (const line of result.adapterLines) console.log(`[gpu-probe] adapter line: ${line}`)
  if (result.adapterInfo) console.log(`[gpu-probe] webgpu adapterInfo: ${result.adapterInfo}`)
  for (const line of result.fpsLines) console.log(`[gpu-probe] fps line: ${line}`)
  console.log(`[gpu-probe] screenshot ${SHOT_PATH}`)
  console.log(`[gpu-probe] ${result.ok ? 'PASS' : 'FAIL'} (${result.label})`)
  return result.ok ? 0 : 1
}

process.exitCode = await main().catch((e) => {
  console.error('[gpu-probe] fatal:', e)
  return 1
})
