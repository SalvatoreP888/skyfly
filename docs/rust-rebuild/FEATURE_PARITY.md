# Feature parity matrix — TS original → Rust rebuild

Acceptance checklist: every row must be implemented and verified before the Rust build replaces
`main`. Status: ☐ todo · ◐ in progress · ☑ verified (test ref).

Last updated: 2026-12-28 · branch `rust-browser-rebuild` · HEAD `5bb7630` (M4 full game
integration). Recent commits: `5bb7630` M4 integration · `096bd16` QA flight scenes ·
`3824ea6` Rust CI Pages workflow · `fb9cb77` M4a playable integration · `0ca0b88` M2 renderers
+ shell · `a4af1cf` M1 sim core · `592089a` M0 scaffold. Evidence checked against code on this
date (`cargo test --lib` = 50 pass on clean HEAD `5bb7630`; parallel working-tree edits landed
during the update — see Channel Run row); ◐ = shipped but substituted/approximated/untested.

## Craft & flight

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| Swift S4 prop (spec flight.ts:7) | `Flight` coefficients, taxi/fly | sim crate, golden cruise 65.0, rollout 192.5765 m ±0.5% | ☑ `flight::cruise_speeds_after_60s_neutral` (65.0±0.9), `rollout_goldens_strip0_props` (192.5765±0.5%) pass |
| Petrel P7 prop | same | cruise 48.0, rollout 103.7292 m ±0.5% | ☑ same tests (48.0±0.9, 103.7292±0.5%) pass |
| Kestrel J2 jet + afterburner | burner smoothstep, cobra PSM | cruise 103.0, cobra pitch ≥75° bounds | ◐ cruise ☑ same test (103.0±0.9); burner/cobra code ported (`flight.rs` burner, cobra drag plateau) but no dedicated cobra golden test |
| Halcyon H1 suit | 6DOF, allocator, stabilizer/manual, glide band, brake regulation | flagship milestone M3; bands in BENCHMARKS/goldens | ☑ `suit` tests: hover drift ≤0.5 m, cruise 145–152 (ripple <0.5), brake blocks 16–26 m/s², boost Mach 1.05–1.15, climb punch, glide L/D, allocator properties |
| Modes: free / takeoff / approach / course | reset() spawns | identical spawns incl. course start vel 65 | ☑ `flight::Mode` + reset spawns exercised by rollout/stall/course tests |
| Channel Run 14 gates + retry +5 s + best times | course.ts | gate crossing swept-segment logic verbatim | ◐ `course.rs` 1:1 port; gates/normals, stamp, first-gate + retry +5 s tested on clean HEAD — full-run completion test (`course_completion_swift`) landed in the working tree in parallel, green re-run pending (suite mid-edit, does not compile at last check) |
| Stall + recovery, high-alpha protection | flight.ts | hysteresis tables per aero research | ☑ `flight::stall_recovery` (all craft, incl. coefficients sanity test) |
| Ground effect, ceiling 4900–5400, world wrap ±16384 | suit/flight | wrap-shifted previous state | ◐ wrap ☑ `world::wrap_and_grid`/`loads_and_periodic`; ceiling (4900–5400 fade) + ground-effect code present in `flight.rs`/`suit.rs`, no dedicated test yet |

## World & rendering

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| 32.768 km torus heightfield 2048² @16 m | isles.bin decode (predictor+zigzag, f32 heights) | identical decode; f64 interpolation | ☑ identical decode (`world.rs`); `loads_and_periodic` (N² heights, periodic <1e-9) passes |
| Terrain tiles LOD0–3 + fine tiles, skirts, hysteresis | terrain.ts | CDLOD evolution (ARCHITECTURE) | ◐ single static 257² mesh @128 m (`terrain_render.rs`); no LOD tiles/skirts/hysteresis and no near patch (grep `patch` finds only a forest-colour variable) |
| Relief day/dusk maps + grounds RG stamps | day.webp/dusk.webp, grounds.ts | same assets, flipY row order preserved | ☐ not ported — vertex colours instead (deviation accepted for M2) |
| Sea: skyline reflections, foam, glare; LOW_SEA tier | terrain.ts SEA | LEAN+FFT phases | ◐ procedural WGSL sea shader (`terrain_render.rs` `sea_fs`: waves, sky reflection, sun glare); no FFT, no LOW_SEA tier yet |
| Sky dome + LITE, sun/cirrus, gold mode | sky.ts | analytic tier-0 first | ◐ analytic gradient + sun disc/glow (`sky_fs`); gold currently a fixed `GOLD=0.7` constant in renderers, not yet driven by prefs; no LITE/cirrus yet |
| Clouds 91 billboards (40/64/91 by tier) | sky.ts | Tier-0 sprites first | ☐ no cloud code in `src/*.rs` (grep `cloud` = 0 hits) |
| Scenery: bridge, lighthouses, villages, boats, turbines, rings | scenery.ts | batch port; obstacles order preserved | ☑ `scenery_render.rs` (bridge/villages/lighthouses/boats/turbines/course rings) registers obstacles into `world` |
| Woodland billboard trees + wind + thinning | woodland.ts | instancing hybrid phases | ☑ trees ported in `scenery_render.rs` (detail-tier ranges wired) |
| Airfields ×3 (runway paint, hangars, parked planes) | airfields.ts | canvas painters → baked textures or Rust 2D | ◐ vertex-colour runway slabs + markings + hangars (`scenery_render.rs` airfield section); canvas paint not ported |
| Fake ground shadow (aircraft) + suit FX ground glow | scenery/suitFx | slope-gated decal logic | ◐ suit ground blob present (`suit_render.rs` `vs_blob`/`fs_blob`); aircraft fake shadow not found (grep `aircraft_render.rs` = 0 hits) |
| Craft models + liveries (canvas-painted) | aircraft.ts | bake to textures; Phong-core WGSL | ◐ vertex-colour Lambert models (`aircraft_render.rs`: "no liveries yet"); procedural prop-disc texture |
| Cockpit scene (panel 24 Hz repaint, wing clones) | cockpit.ts | second pass clearDepth + draw | ◐ cockpit camera mode ported (`camera.rs` Cockpit eye/FOV + test); no `cockpit_render.rs`, panel scene or wing clones yet |
| Suit model/atlas/pose/FX (10 FX systems) | suit*.ts | M3 flagship | ☑ `suit_render.rs`: 19-joint model, pose-table animator, plume/glow/particles/contrails/collar/ring/aura FX — deviation: canvas atlas → vertex colours baked per piece, FX simplified |
| Quality tiers 0/1/2 (materials, radius, shadows, FX) | main.ts/view.ts | pipeline variants pre-created | ◐ scenery detail ranges + suit detail wired from prefs (`lib.rs` `apply_quality`); terrain/sea tier variants not yet split |
| Adaptive resolution → detail downgrade | main.ts adapt() | same policy | ☐ no adaptive-resolution policy in `src/*.rs` |

## Interface & systems

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| Home menu (craft/mode/airfield pickers, descriptions) | layout/hud | Rust-generated DOM, same CSS contract | ☑ `index.html` pickers + `lib.rs` menu/dialogs; QA scenes drive `#fly`/`#craftPicker` live |
| HUD gauges/tape/radar/objective/bearing/notices/hints | hud.ts/chart.ts | DOM + canvas tape/radar | ☑ `hud.rs` (tape ~35 Hz, radar ±4000 m, objective/bearing/notices/hints) + formatting tests |
| Visor overlay (rush/ring/reticle) + grade layer | style.css/hud.ts | CSS retained | ◐ `#visor` DOM present (`index.html`); rush/ring CSS vars driven via `hud.rs` |
| Touch controls (stick/ALT slider/Stab/Boost/Brake) | input.ts/layout | JS glue input → Command struct | ☑ `web/glue.js` touch input → Command |
| Mouse steering + wheel nudge, pointer lock look | input.ts | same curves (DZ rescale, pow 1.34) | ☑ `web/glue.js` mouse steering/wheel curves |
| Gamepad (radial DZ .06, cubic expo, haptics edges) | input.ts | port constants verbatim | ☑ `web/glue.js` gamepad poll → Command |
| Audio: aircraft + suit synth layers, gate ping | sound.ts/suitSound.ts | WebAudio graph retained, Rust telemetry | ☑ `audio.rs` synth port (engine/suit/gate ping/sting/crash) + native smoke test — deviation: cockpit/visor factors fixed at 1.0 (no visor flag in frame) |
| Settings/persistence `sunward.aster.v1` schema | main.ts/prefs.ts | identical key/schema incl. best[4] | ☑ `prefs.rs` `STORAGE_KEY = "sunward.aster.v1"`; TS-shape parse/round-trip/defaults tests pass |
| Map dialog + pin snap rules, mini radar | chart.ts | canvas draw from Rust state | ◐ `lib.rs` `draw_chart` renders 128² heightfield cells + strip markers/player dot; pin-snap rules not ported (only `clearPin`) |
| QA hooks `?qa&manual` read()/advance() | main.ts | identical field names/semantics | ☑ `lib.rs` exposes `window.__skyfly`/`window.sunward` `{read, advance}`; 12 enabled scenes in `test/scenes.json` |
| Offline single-file launch (releases/Sunward.html) | offline.mjs | optional second artifact (base64 wasm) | ☐ no Rust single-file artifact found in repo |
| GitHub Pages deploy (TS main today) | pages.yml | Rust workflow on this branch first | ◐ `.github/workflows/pages-rust.yml` exists on `rust-browser-rebuild`: push = build/artifact only, manual `workflow_dispatch` publishes; TS site on `main` untouched |

## Golden values (cross-language parity bands)

- Rollout: Swift 192.5765 m, Petrel 103.7292 m, ±0.5%/±1 m (event quantisation dominates).
- Cruise: 65.0 / 48.0 / 103.0 m/s ±0.9; suit cruise 145–152, ripple <0.5 m/s.
- Suit boost Mach [1.05, 1.15] (golden centre 1.079), brake decel blocks [16,26] m/s².
- Hover drift <0.5 m (golden ≈0.0002 m), allocator residual <0.02 (golden 0.0033), KKT <1e-4.
- Determinism: Rust↔Rust bitwise at 12–240 Hz replay; TS↔Rust within tiered tolerances
  (exact: enums/counts/toggles; formula 1e-6 rel; short-traj pos 1e-3–1e-2 m; long/event ±0.5%).
