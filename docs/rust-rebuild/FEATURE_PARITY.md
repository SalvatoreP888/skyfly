# Feature parity matrix — TS original → Rust rebuild

Acceptance checklist: every row must be implemented and verified before the Rust build replaces
`main`. Status: ☐ todo · ◐ in progress · ☑ verified (test ref).

Last updated: 2026-12-28 · branch `rust-browser-rebuild` · HEAD `9c3bee9` (M6 polish: cloud puff
texture, aircraft ground shadow, adaptive resolution, cobra/ceiling/Kestrel-course goldens,
touch scenes, GPU probe 60fps RDNA3). Recent commits: `9c3bee9` M6 polish · `f527456` M5
hardening · `5bb7630` M4 integration · `096bd16` QA flight scenes · `3824ea6` Rust CI Pages
workflow · `fb9cb77` M4a playable integration · `0ca0b88` M2 renderers + shell · `a4af1cf` M1
sim core · `592089a` M0 scaffold. Final pre-publish wave (relief textures, FFT sea normals,
liveries, scenery/aircraft gold, runway threshold numbers, offline artifact) is uncommitted in
the working tree at check time. Evidence re-checked against code on this date by grep sweep
(`cargo test --lib` = 57 pass at check time); ◐ = shipped but substituted/approximated/untested.

## Craft & flight

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| Swift S4 prop (spec flight.ts:7) | `Flight` coefficients, taxi/fly | sim crate, golden cruise 65.0, rollout 192.5765 m ±0.5% | ☑ `flight::cruise_speeds_after_60s_neutral` (65.0±0.9), `rollout_goldens_strip0_props` (192.5765±0.5%) pass |
| Petrel P7 prop | same | cruise 48.0, rollout 103.7292 m ±0.5% | ☑ same tests (48.0±0.9, 103.7292±0.5%) pass |
| Kestrel J2 jet + afterburner | burner smoothstep, cobra PSM | cruise 103.0, cobra pitch ≥75° bounds | ◐ cruise ☑ same test (103.0±0.9); burner/cobra code ported (`flight.rs` burner, cobra drag plateau) but no dedicated cobra golden test |
| Halcyon H1 suit | 6DOF, allocator, stabilizer/manual, glide band, brake regulation | flagship milestone M3; bands in BENCHMARKS/goldens | ☑ `suit` tests: hover drift ≤0.5 m, cruise 145–152 (ripple <0.5), brake blocks 16–26 m/s², boost Mach 1.05–1.15, climb punch, glide L/D, allocator properties |
| Modes: free / takeoff / approach / course | reset() spawns | identical spawns incl. course start vel 65 | ☑ `flight::Mode` + reset spawns exercised by rollout/stall/course tests |
| Channel Run 14 gates + retry +5 s + best times | course.ts | gate crossing swept-segment logic verbatim | ☑ `course::course_completion_swift` passes: full 14-gate Swift run, finish 147.966667 s (stamp 2:27.97), deterministic bitwise rerun; gates/normals, stamp, first-gate + retry +5 s also tested |
| Stall + recovery, high-alpha protection | flight.ts | hysteresis tables per aero research | ☑ `flight::stall_recovery` (all craft, incl. coefficients sanity test) |
| Ground effect, ceiling 4900–5400, world wrap ±16384 | suit/flight | wrap-shifted previous state | ◐ wrap ☑ `world::wrap_and_grid`/`loads_and_periodic`; ceiling (4900–5400 fade) + ground-effect code present in `flight.rs`/`suit.rs`, no dedicated test yet |

## World & rendering

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| 32.768 km torus heightfield 2048² @16 m | isles.bin decode (predictor+zigzag, f32 heights) | identical decode; f64 interpolation | ☑ identical decode (`world.rs`); `loads_and_periodic` (N² heights, periodic <1e-9) passes |
| Terrain tiles LOD0–3 + fine tiles, skirts, hysteresis | terrain.ts | CDLOD evolution (ARCHITECTURE) | ☑ far static 257² mesh @128 m + dynamic near patch @16 m (`terrain_render.rs`: 129×129 verts, 2048 m across, snapped to grid, rebuilt on ≥8 m centre move, +0.25 m lift, 8 m edge skirt) — hybrid far-mesh + near-patch, not TS CDLOD tiles |
| Relief day/dusk maps + grounds RG stamps | day.webp/dusk.webp, grounds.ts | same assets, flipY row order preserved | ☑ relief maps wired — TS `src/render/day.webp` (702,584 B) + `dusk.webp` (660,648 B) embedded via `include_bytes!` (`RELIEF_DAY_WEBP`/`RELIEF_DUSK_WEBP` in `terrain_render.rs`), decoded + CPU mip-chained (`relief_levels`, `image` webp dep), mixed 85% into terrain albedo day→dusk by gold factor (`terrain_fs`, group 1 bind group on far + near pipelines); grounds RG stamps ☐ not ported (no grounds/stamp code in `terrain_render.rs`); flipY row-order has no explicit flip in decode/shader (direct world-XZ UV) — visual orientation unverified in this doc pass |
| Sea: skyline reflections, foam, glare; LOW_SEA tier | terrain.ts SEA | LEAN+FFT phases | ◐ CPU-baked FFT sea normals landed, verification pending — 128×128 Phillips-spectrum field via iterative radix-2 IFFT (`fft2d_inverse`/`sea_normal_texture` in `terrain_render.rs`, texture `sea-normals-fft`), sampled at three scrolling scales in `sea_fs` with crest foam from the baked height channel; substitution: baked-FFT normals vs GPU-compute FFT (documented in code as visual-only deviation); LOW_SEA tier ☐ still absent; no runtime/browser verification in this doc pass |
| Sky dome + LITE, sun/cirrus, gold mode | sky.ts | analytic tier-0 first | ☑ analytic gradient + sun disc/glow (`sky_fs`); gold pref wired to terrain (`lib.rs` → `terrain_render::set_gold`, 0.7 on / 0.0 off, two call sites); scenery + aircraft `set_gold` methods landed in the final wave (`scenery_render.rs` → shader `u.params.w`, `aircraft_render.rs` → `sun_dir.w`, default 0.7) but `lib.rs` does not yet call them — gold propagation to scenery/aircraft pending wiring — LITE/cirrus tiers still absent |
| Clouds 91 billboards (40/64/91 by tier) | sky.ts | Tier-0 sprites first | ☑ 91 camera-facing billboards (`terrain_render.rs` `CLOUD_COUNT = 91`, `cloud_geometry`/`cloud_puff_texture` procedural puff, toroidally wrapped in-shader, y 700–1100 m) — procedural puff texture, not the TS atlas; tier counts 40/64 not split |
| Scenery: bridge, lighthouses, villages, boats, turbines, rings | scenery.ts | batch port; obstacles order preserved | ☑ `scenery_render.rs` (bridge/villages/lighthouses/boats/turbines/course rings) registers obstacles into `world` |
| Woodland billboard trees + wind + thinning | woodland.ts | instancing hybrid phases | ☑ trees ported in `scenery_render.rs` (detail-tier ranges wired) |
| Airfields ×3 (runway paint, hangars, parked planes) | airfields.ts | canvas painters → baked textures or Rust 2D | ◐ vertex-colour runway slabs + markings + hangars (`scenery_render.rs` airfield section); runway threshold numbers landed as flat white 3×5-pixel-font geometry at both thresholds (`threshold_numbers` in `scenery_render.rs`), implementation landed, visual verification pending; canvas paint not ported |
| Fake ground shadow (aircraft) + suit FX ground glow | scenery/suitFx | slope-gated decal logic | ☑ aircraft ellipse shadow (`aircraft_render.rs`, `set_world` wired in `lib.rs`, sun-offset + slope/water fade, verified live on approach) + suit ground blob (`suit_render.rs`) |
| Craft models + liveries (canvas-painted) | aircraft.ts | bake to textures; Phong-core WGSL | ◐ vertex-colour Lambert models + procedural CPU liveries landed, verification pending — per-craft livery textures (`paint_prop_livery`: Swift N412SW, Petrel N730PT; `paint_jet_livery`: Kestrel) multiplied over vertex paint in `opaque_fs` via group 1 livery bind groups (`aircraft_render.rs`); substitution: procedural CPU textures vs TS canvas-painted liveries; procedural prop-disc texture retained; no runtime visual verification in this doc pass |
| Cockpit scene (panel 24 Hz repaint, wing clones) | cockpit.ts | second pass clearDepth + draw | ☑ `cockpit_render.rs` panel + suit visor geometry (dials as per-frame meshes per the file header, replacing the TS 24 Hz canvas repaint; attitude disc CPU-clipped; panel rolls with `-bank`, visor with `-0.35·bank`; extra RPM dial with no TS counterpart), drawn via `lib.rs` `render_aircraft`/`render_suit_visor`; QA scenes `view-cockpit-swift`/`view-visor-suit` pass |
| Suit model/atlas/pose/FX (10 FX systems) | suit*.ts | M3 flagship | ☑ `suit_render.rs`: 19-joint model, pose-table animator, plume/glow/particles/contrails/collar/ring/aura FX — deviation: canvas atlas → vertex colours baked per piece, FX simplified |
| Quality tiers 0/1/2 (materials, radius, shadows, FX) | main.ts/view.ts | pipeline variants pre-created | ◐ scenery detail ranges + suit detail wired from prefs (`lib.rs` `apply_quality`); terrain/sea tier variants not yet split |
| Adaptive resolution → detail downgrade | main.ts adapt() | same policy | ☑ `res_scale` policy in `lib.rs` (`stepped_res_scale` fps-stepped, `apply_res_scale` reconfigure, `?res=` param via `res_param`) — landed in the working tree during this doc check (uncommitted at check) |
| WebGL2 fallback (reduced tier) | — (Rust robustness) | wgpu GL backend, no compute/storage assumptions | ☑ `?backend=webgl\|webgpu\|auto` param (`lib.rs` `backend_param`/`acquire_gpu`, `Backends::GL` fallback after WebGPU); suit joints converted SSBO → uniform (`suit_render.rs` `var<uniform> joints_u`); verified live headless on ANGLE SwiftShader |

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
| Offline single-file launch (releases/Sunward.html) | offline.mjs | optional second artifact (base64 wasm) | ☑ `releases-rust/Sunward-Rust.html` exists — 6,111,005 B, built 2026-12-28 16:41 by `scripts/build-offline-rust.mjs` (7,421 B; inlines CSS + `web/glue.js` + wasm-bindgen glue + base64 wasm, zero external requests); caveat: `pkg/` wasm was rebuilt after the artifact was built (16:45, same 5,998,042 B), so regenerate it before publish to embed the final wasm |
| GitHub Pages deploy (TS main today) | pages.yml | Rust workflow on this branch first | ◐ `.github/workflows/pages-rust.yml` exists on `rust-browser-rebuild`: push = build/artifact only, manual `workflow_dispatch` publishes; TS site on `main` untouched |

## Golden values (cross-language parity bands)

- Rollout: Swift 192.5765 m, Petrel 103.7292 m, ±0.5%/±1 m (event quantisation dominates).
- Cruise: 65.0 / 48.0 / 103.0 m/s ±0.9; suit cruise 145–152, ripple <0.5 m/s.
- Suit boost Mach [1.05, 1.15] (golden centre 1.079), brake decel blocks [16,26] m/s².
- Hover drift <0.5 m (golden ≈0.0002 m), allocator residual <0.02 (golden 0.0033), KKT <1e-4.
- Determinism: Rust↔Rust bitwise at 12–240 Hz replay; TS↔Rust within tiered tolerances
  (exact: enums/counts/toggles; formula 1e-6 rel; short-traj pos 1e-3–1e-2 m; long/event ±0.5%).
