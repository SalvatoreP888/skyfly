// Build a single-file offline Rust game: inline the CSS, web glue, the
// wasm-bindgen glue, and the wasm itself (base64) into one HTML file so it
// runs from file:// or any static folder with zero external requests.
// Usage: node scripts/build-offline-rust.mjs   (pkg/ must already exist;
// regenerate it with wasm-pack first if it is stale.)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => {
  try {
    // Normalize line endings so the exact-string markers below match
    // regardless of CRLF/LF checkout settings.
    return readFileSync(join(root, rel), 'utf8').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  } catch (e) {
    throw Error(`Missing input: ${rel} (${e.code || e.message}). If this is a pkg/ file, regenerate it first: wasm-pack build --target web --release --out-dir pkg`)
  }
}
const count = (s, needle) => s.split(needle).length - 1
const replaceOnce = (s, needle, replacement, where) => {
  const n = count(s, needle)
  if (n !== 1)
    throw Error(`Expected exactly 1 occurrence of ${JSON.stringify(needle)} in ${where}, found ${n}. Inputs may have changed; update scripts/build-offline-rust.mjs.`)
  return s.replace(needle, () => replacement)
}

const html = read('index.html')
const css = read('web/style.css')
const glue = read('web/glue.js')
const rustJs = read('pkg/skyfly_rust.js')
let wasm
try {
  wasm = readFileSync(join(root, 'pkg/skyfly_rust_bg.wasm'))
} catch (e) {
  throw Error(`Missing input: pkg/skyfly_rust_bg.wasm (${e.code || e.message}). Regenerate it first: wasm-pack build --target web --release --out-dir pkg`)
}
if (!wasm.length || wasm[0] !== 0x00 || wasm[1] !== 0x61 || wasm[2] !== 0x73 || wasm[3] !== 0x6d)
  throw Error('pkg/skyfly_rust_bg.wasm does not start with the wasm magic bytes; regenerate pkg/ with wasm-pack.')
if (/<\/style/i.test(css)) throw Error('web/style.css contains </style>; refusing to inline it.')
if (/<\/script/i.test(glue)) throw Error('web/glue.js contains </script>; refusing to inline it.')
if (/<\/script/i.test(rustJs)) throw Error('pkg/skyfly_rust.js contains </script>; refusing to inline it.')

// Transform the wasm-bindgen module for inlining: drop its export statements
// and bind the default init (async function __wbg_init) to __rustInit. The
// page only ever used the default init; initSync stays defined, just unused.
let rustInline = replaceOnce(rustJs, 'export function start() {', 'function start() {', 'pkg/skyfly_rust.js')
rustInline = replaceOnce(
  rustInline,
  'export { initSync, __wbg_init as default };',
  'const __rustInit = __wbg_init',
  'pkg/skyfly_rust.js',
)
if (/^export /m.test(rustInline) || /^import /m.test(rustInline))
  throw Error('pkg/skyfly_rust.js still has a top-level import/export after transform; refusing to inline.')
if (!rustInline.includes('async function __wbg_init(module_or_path)'))
  throw Error('pkg/skyfly_rust.js no longer has async function __wbg_init(module_or_path); the init contract changed.')
if (!rustInline.includes('WebAssembly.instantiate(module, imports)'))
  throw Error('pkg/skyfly_rust.js no longer passes a bare module/bytes value to WebAssembly.instantiate; embedded-bytes init may break.')

// Pull the inline loader script out of index.html so its loader/error and
// ready-flag logic is preserved verbatim, swapping only the dynamic import.
const inlineOpen = '<script type="module">'
if (count(html, inlineOpen) !== 1)
  throw Error(`Expected exactly 1 inline <script type="module"> in index.html, found ${count(html, inlineOpen)}.`)
const inlineStart = html.indexOf(inlineOpen) + inlineOpen.length
const inlineEnd = html.indexOf('</script>', inlineStart)
if (inlineEnd < 0) throw Error('Inline loader script in index.html has no closing </script>.')
const loaderBody = html.slice(inlineStart, inlineEnd)

const glueTag = '<script type="module" src="./web/glue.js"></script>'
const glueStart = html.indexOf(glueTag)
if (count(html, glueTag) !== 1 || glueStart < 0 || glueStart > inlineStart)
  throw Error('Expected the web/glue.js script tag exactly once, before the inline loader script, in index.html.')
const spanEnd = inlineEnd + '</script>'.length
if (html.slice(glueStart + glueTag.length, inlineStart - inlineOpen.length).trim() !== '')
  throw Error('Unexpected content between the glue and loader scripts in index.html; refusing to guess.')

const loaderInline = replaceOnce(
  loaderBody,
  "        const { default: init } = await import('./pkg/skyfly_rust.js')\n        await init()",
  '        const __wasmBin = atob(__WASM_B64)\n' +
    '        const __wasmBytes = new Uint8Array(__wasmBin.length)\n' +
    '        for (let __wasmI = 0; __wasmI < __wasmBin.length; __wasmI++) __wasmBytes[__wasmI] = __wasmBin.charCodeAt(__wasmI)\n' +
    '        await __rustInit({ module_or_path: __wasmBytes })',
  'index.html inline loader',
)

// Passing a Uint8Array as module_or_path makes __wbg_init instantiate from
// bytes (WebAssembly.instantiate) instead of fetching skyfly_rust_bg.wasm
// relative to the js file, so no network/file request happens at all.
const wasmB64 = wasm.toString('base64')
if (!/^[A-Za-z0-9+/=]+$/.test(wasmB64)) throw Error('Unexpected characters in wasm base64 encoding.')
const combined =
  '<script type="module">\n' +
  '// --- web/glue.js (inlined) ---\n' +
  glue +
  '\n// --- pkg/skyfly_rust.js wasm-bindgen glue (exports transformed, see build script) ---\n' +
  rustInline +
  '\n// --- pkg/skyfly_rust_bg.wasm (base64; decoded by the loader below) ---\n' +
  `const __WASM_B64 = '${wasmB64}'\n` +
  '// --- index.html loader (dynamic import replaced with embedded-wasm init) ---\n' +
  loaderInline +
  '</script>'

let out = html.slice(0, glueStart) + combined + html.slice(spanEnd)
out = replaceOnce(out, '<link rel="stylesheet" href="./web/style.css" />', '<style>\n' + css + '\n</style>', 'index.html')
out = replaceOnce(
  out,
  '<!doctype html>\n',
  '<!doctype html>\n<!--\n' +
    '  GENERATED FILE: do not edit by hand.\n' +
    '  Rebuild from the repo root: node scripts/build-offline-rust.mjs\n' +
    '  Inputs: index.html, web/style.css, web/glue.js, pkg/skyfly_rust.js, pkg/skyfly_rust_bg.wasm (embedded as base64).\n' +
    '  If pkg is stale, regenerate it before rebuilding (wasm-pack build, target web, release, out-dir pkg).\n' +
    '-->\n',
  'index.html',
)

for (const gone of ['href="./web/style.css"', 'src="./web/glue.js"', "import('./pkg/skyfly_rust.js')", 'href="./', 'src="./'])
  if (out.includes(gone)) throw Error(`Output still references ${gone}; inlining did not complete.`)
if (count(out, '<script type="module">') !== 1 || count(out, '</script>') !== 1 || count(out, '</style>') !== 1)
  throw Error('Output must contain exactly one inline module script and one inline style block.')
if (!out.includes('__rustInit({ module_or_path: __wasmBytes })') || !out.includes('document.body.dataset.ready'))
  throw Error('Output is missing the embedded-wasm init call or the ready-flag polling logic.')

mkdirSync(join(root, 'releases-rust'), { recursive: true })
writeFileSync(join(root, 'releases-rust/Sunward-Rust.html'), out)
console.log('Standalone Rust build releases-rust/Sunward-Rust.html', Buffer.byteLength(out), 'bytes (wasm', wasm.length, 'bytes, base64', wasmB64.length, ')')
