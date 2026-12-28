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
