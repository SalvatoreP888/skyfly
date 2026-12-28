# Rust visual QA harness

How the Rust/wgpu build gets smoke-verified in a real browser today, and the
determinism contract it will tighten into pixel/state baselines once the QA
hooks land. Companion: `test/scenes.json` (scene manifest). Parity target:
`FEATURE_PARITY.md` (QA hooks row); architecture: `ARCHITECTURE.md`.

## What exists today

| Piece | Role |
|---|---|
| `test/visual-rust.mjs` | Playwright driver: canary, then one screenshot per enabled scene |
| `test/scenes.json` | Scene manifest (id, params, viewport, wait-for, actions, screenshot) |
| `verification-rust/` | Output dir (created by the run): `canary.png`, one PNG per scene, `report.json` |

Run it from the worktree root against a server that is **already running**
(the harness never starts one; it only reads `--base`):

```
node test/visual-rust.mjs --base http://127.0.0.1:8901/
node test/visual-rust.mjs --only scaffold-orbit
node test/visual-rust.mjs --canary-only
```

Options: `--base <url>` (default `http://127.0.0.1:8901/`), `--scenes <path>`,
`--out <dir>` (default `verification-rust`), `--only <id,id>`, `--canary-only`,
`-h`. Exit codes: `0` pass, `1` canary/pageerror/scene failure, `2` usage or
manifest error. `CHROME_BIN` / `HEADED=1` are honoured like `test/launch.mjs`.

Playwright is loaded from the main TS tree
(`C:/Users/sal/Documents/skyfly/package.json` via `createRequire`), falling
back to a bare `playwright` import in this worktree. The browser executable
resolves in order: `CHROME_BIN`, system Chrome, `AGENT_BROWSER_EXECUTABLE_PATH`,
a vendored `.test-tools/tmp/chromium`, then Playwright's bundled Chromium.
(System Chrome outranks the agent Chromium on this box: the latter exposes no
WebGPU adapter, so its canary fails — correctly — with a 13 KB blank frame.)
Launch always uses the WebGPU-on-SwiftShader flags
(`--use-angle=swiftshader --enable-unsafe-swiftshader --enable-unsafe-webgpu
--ignore-gpu-blocklist --enable-gpu --enable-features=Vulkan
--use-vulkan=swiftshader`) so CI and dev boxes exercise the same software path.

### Canary (runs first, gates everything)

1. Load the first enabled scene, wait for `body[data-ready="true"]`, settle 2 s.
2. Screenshot to `verification-rust/canary.png`; the file must be **> 20 KB**
   (a black/blank canvas compresses to a few KB; a rendered sky/terrain frame
   does not).
3. Best-effort in-page evidence: draw `#world` into a 2D canvas after a rAF
   and report mean luminance, variance, and non-black fraction. This is
   **inconclusive when black**: a WebGPU canvas is usually already cleared by
   the time `drawImage` reads it, so the sample logs a warning and the
   screenshot size stays the hard signal. A future hardening step is decoding
   the screenshot PNG in Node (or a `__skyfly` frame hash) — deliberately not
   hand-rolled here yet.
4. Any `pageerror`, a ready-timeout, or a small screenshot fails the run
   before scenes start. Console `error`s are logged and recorded but do not
   fail it (SwiftShader emits noisy non-fatal errors); fps is scraped from
   `skyfly-rust fps=…` console lines when present and reported, never gated
   (software-render fps says nothing about perf budgets — `BENCHMARKS.md`).

### Scene loop

Per enabled scene: fresh page at the scene viewport → `goto` with params
(`true` values become bare flags, so `?qa&manual` matches the TS contract) →
wait for the scene's `waitFor` selector → `settleMs` (default 2000) → actions
→ screenshot to `verification-rust/<scene.screenshot>`. Actions today:
`{type:'key',key}`, `{type:'wait',ms}`, `{type:'advance',seconds,hz,paint}`.
A pageerror during a scene fails that scene and the run; a small screenshot
only warns (a legitimate near-uniform sky frame can be small).

**`window.__skyfly` is not installed yet, and the harness tolerates that.**
It probes for the hook (falling back to the TS name `window.sunward`): absent
hook ⇒ `advance` actions log `SKIP` and the screenshot is still taken. The
only enabled scene, `scaffold-orbit`, needs no hook. The four planned craft
scenes (Swift S4, Petrel P7, Kestrel J2, Halcyon H1) sit in the manifest with
`enabled:false`; the harness logs them as skipped-disabled and never loads them.

Honest limit: today's scaffold camera orbits off wall-clock time
(`src/lib.rs` frame time), so `scaffold-orbit.png` is smoke evidence, **not**
a deterministic baseline. Do not pixel-diff it strictly until manual mode
freezes time (next section).

## Determinism contract for the future `__skyfly` hooks

Mirror the TS contract (`src/main.ts`, `window.sunward`) under the Rust name
`window.__skyfly` (the harness accepts either name):

- **Params**: `?qa` installs the hook; `?qa&manual` additionally freezes the
  wall clock — the RAF loop must not advance sim or camera time on its own.
  Scenes also carry `?seed=<int>`, `?craft=<id>`, `?mode=<id>` (already in the
  planned manifest entries).
- **`advance(seconds, hz = 60, paint = true)`**: exactly
  `round(seconds * hz)` fixed steps of `1/hz`, polling input each step, then
  a single paint when `paint` is set — TS `advance` verbatim. No teleport, no
  velocity setter, no collision bypass; deterministic stepping through the
  real sim only.
- **`read()`**: a pure snapshot (never mutates), same field names/semantics as
  TS `sunward.read()` where they exist (`state`, `craft`, `time`, …).
- **Seeded scenes**: sim RNG is the ported TS LCG (`1664525/1013904223`) seeded
  from `?seed`; no wall-clock, `Math.random`, or HashMap iteration anywhere in
  the tick. A screenshot must be a function of (seed, params, action list)
  only — that is what makes baselines meaningful.
- **Ready semantics**: `body[data-ready="true"]` must be set only after the
  adapter/device/surface exist and the first frame has been submitted. In
  `?qa&manual` mode the hook must be installed *before* ready is flagged, so
  the harness's single wait guarantees `__skyfly` is callable. ⚠ Today the
  scaffold does **not** meet this: `index.html` flags ready as soon as the
  wasm module's `init()` returns, while the async GPU init is still in flight
  (observed live: ready fired, then `adapter: NotFound` arrived during the
  settle window in a WebGPU-less browser). The canary's settle + screenshot
  size + pixel sample catch that failure anyway; when the hooks land, move
  the ready flag behind real device readiness.
- **Fixed presentation**: same viewport and device scale factor (1) for a
  given baseline; SwiftShader flags pinned in the launch args above.

## Thresholds plan (no pixel diffing implemented yet)

The harness today captures and asserts liveness only — no baseline comparison
code exists, and none of the numbers below are wired up yet.

- **Rust-vs-Rust (strict, CI-gating)**: once scenes run in manual+seeded mode,
  compare against committed baselines with the pinned SwiftShader/Chromium
  (browser version is recorded in `report.json`). `read()` state: exact for
  enums/counts/toggles, tight bands for floats per `FEATURE_PARITY.md`
  goldens (formula `1e-6` rel; short-trajectory position `1e-3–1e-2` m).
  Screenshots: near-exact — e.g. mean absolute pixel diff `0`, or at most a
  tiny fraction (<0.1%) of pixels differing by >2 LSB, tuned once real
  baselines exist. Any diff beyond threshold fails CI.
- **TS-vs-Rust (loose, report-only)**: capture the same-named view from the TS
  build (existing `test/ui.mjs` / `test/browser.mjs` flows) and from Rust,
  then emit a side-by-side/statistics report for human parity review. Never
  gates: palette, terrain, and renderer differences are expected mid-rebuild.

## Updating baselines (once enabled)

1. Run the harness; inspect `verification-rust/<scene>.png`, the diff (when
   diffing lands), and `report.json` (fps, pageerrors, browser version).
2. If the new look is correct, copy the PNGs into
   `verification-rust/baseline/` and commit them **in the same change** as the
   code that caused the diff, saying why the visual changed.
3. Re-run until green. Never update a baseline to make a red run pass without
   looking at the image — that defeats the harness.
