# Benchmarks — TS baseline and Rust comparison protocol

## TypeScript baseline (measured 2026-12-28, verification/frame-times.json)

Context: Chromium 159.0.8154.113 (Playwright), ANGLE AMD Radeon 8060S (D3D11), Windows.
All runs vsync-capped at 59.87 fps (899 frames / 15.017 s) — tier differences hide under the cap.

| Tier | Viewport → GL | Detail | FPS | p50/p95/p99/max ms | Calls* | Triangles* | Nav→flight |
|---|---|---|---|---|---|---|---|
| Auto | 1280×720 | 2 | 59.87 | 16.7/18.1/18.9/33.6 | 94 | 174,604 | 1,593 ms |
| Economy | 1280×720→1049×590 | 0 | 59.87 | 16.7/18.1/18.7/34.3 | 56 | 66,746 | 1,072 ms |
| High | 1440×900 | 2 | 59.87 | 16.7/18.1/18.7/34.2 | 90 | 173,654 | 977 ms |

\* final-frame snapshot only. Build: single-file 4,645,368 B raw (gzip-9 ≈ 3,136,134 B).

Correctness baselines (headless specs): aircraft 344,408 ticks, quat-norm err 2.2e-16,
rate-identical 12–240 Hz; suit 124,744 ticks, allocator worst residual 0.00331, hover drift
0.0002 m, cruise 150.000 m/s, boost Mach 1.079, brake-from-150 in 8.34 s.

Methodology flaws in TS harness (`test/performance.mjs`): JS issue-time (not GPU completion),
vsync-capped, warmup discards shader-compile hitches, q2 confounds tier with resolution,
no craft/mode/cockpit/burner/gold segments, final-frame-only stats, zero assertions.

## Rust comparison protocol (to implement with M1)

- Uncapped measurement: GPU timestamp queries where available (probe `timestamp-query`;
  never trust Firefox values), CPU sim/encode/submit split via ring-buffer scope timers,
  present-to-present frame deltas. Report p50/p95/p99 + 1% low (1000/mean(worst 1%)) + max.
- Segment matrix: craft × chase/cockpit × burner × gold on/off × {low-altitude, cruise, boost}.
- Cold-start: time-to-first-frame and first-toggle hitches (cockpit, burner, gold, tier switch)
  reported separately from steady state; pipelines pre-created at load.
- Deterministic scripted route (QA advance/read) repeated 3×, median; sustained 5 min runs
  (Apple Silicon thermal behaviour), 60 Hz and 120 Hz displays.
- Budgets (targets, not claims): High tier p99 ≤16.7 ms at 60 Hz (≤8.33 ms at 120 Hz),
  CPU sim+encode ≲2–3 ms, GPU ≲6 ms at 120 Hz budget; wasm gzip size tracked per build in CI.
- Correctness gates: cargo goldens vs TS bands in FEATURE_PARITY.md before any perf claim.

## Rust rebuild (measured 2026-12-28, branch `rust-browser-rebuild` @ `5bb7630`)

Build size: `pkg/skyfly_rust_bg.wasm` = **1,978,694 B raw** (gzip-9 = 1,518,858 B), measured
from the local `pkg/` output. Native tests: **`cargo test --lib` = 50 passed, 0 failed** on
clean HEAD `5bb7630` (14 `src/*.rs` modules; run with `C:\Users\sal\.unsloth\node` prepended to
PATH on this box). Note: parallel working-tree edits (`course.rs`/`lib.rs`) landed afterwards
and left the test build broken (E0063/E0599) at last re-check — re-run before quoting a new count.

Rust-vs-TS golden bands (all PASS in `cargo test --lib`; bands asserted, exact cruise decimals
are not printed by the harness):

| Check | Rust test | Band | Result |
|---|---|---|---|
| Swift rollout (strip 0) | `rollout_goldens_strip0_props` | 192.5765 m ±0.5% | PASS |
| Petrel rollout (strip 0) | `rollout_goldens_strip0_props` | 103.7292 m ±0.5% | PASS |
| Cruise Swift/Petrel/Kestrel | `cruise_speeds_after_60s_neutral` | 65.0 / 48.0 / 103.0 m/s ±0.9 | PASS |
| Suit cruise (pitch 1) | `suit::cruise_pitch1` | 145–152 m/s, ripple <0.5 m/s | PASS |
| Suit boost | `suit::boost_4000m` | Mach 1.05–1.15 | PASS |
| Suit brake | `suit::brake_from_150` | decel blocks 16–26 m/s² | PASS |
| Suit hover | `suit::hover_30s` | drift ≤0.5 m in 30 s | PASS |
| Stall recovery (all craft) | `flight::stall_recovery` | stall entered once, recovered climbing | PASS |
| Determinism 12/60/240 Hz | `fixed_clock_determinism_across_rates` | deep-equal end state | PASS |
| Course first gate + retry | `course::first_gate_crossing_and_retry` | crossing + 5 s penalty | PASS |

Browser verification: Chrome 159.0.8154.113 via `test/visual-rust.mjs`
(`verification-rust/report.json`): 6 scenes pass (scaffold canary + Swift/Petrel/Kestrel cruise +
Halcyon cruise/hover) with zero page errors. **Caveat:** the harness forces WebGPU on SwiftShader
(`--use-angle=swiftshader --enable-unsafe-swiftshader --enable-unsafe-webgpu`, per
`docs/rust-rebuild/QA_HARNESS.md`) — a CPU software rasterizer. Its `fpsLast` values (8.2–21.6,
canary 21.6) are **not representative** of GPU performance. The machine's GPU per the TS baseline
above is an AMD Radeon 8060S; **Rust GPU fps is unmeasured** (the adapter name/backend is logged
to the console by `lib.rs` at startup but is not recorded in any repo log yet).

Build commands (verified locally / in `.github/workflows/pages-rust.yml`):

```powershell
$env:PATH = "C:\Users\sal\.unsloth\node;" + $env:PATH
cargo test --lib
wasm-pack build --target web --release --out-dir pkg
Get-Item pkg\skyfly_rust_bg.wasm   # size check
```
