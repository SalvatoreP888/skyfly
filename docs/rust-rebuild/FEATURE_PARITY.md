# Feature parity matrix — TS original → Rust rebuild

Acceptance checklist: every row must be implemented and verified before the Rust build replaces
`main`. Status: ☐ todo · ◐ in progress · ☑ verified (test ref).

## Craft & flight

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| Swift S4 prop (spec flight.ts:7) | `Flight` coefficients, taxi/fly | sim crate, golden cruise 65.0, rollout 192.5765 m ±0.5% | ☐ |
| Petrel P7 prop | same | cruise 48.0, rollout 103.7292 m ±0.5% | ☐ |
| Kestrel J2 jet + afterburner | burner smoothstep, cobra PSM | cruise 103.0, cobra pitch ≥75° bounds | ☐ |
| Halcyon H1 suit | 6DOF, allocator, stabilizer/manual, glide band, brake regulation | flagship milestone M3; bands in BENCHMARKS/goldens | ☐ |
| Modes: free / takeoff / approach / course | reset() spawns | identical spawns incl. course start vel 65 | ☐ |
| Channel Run 14 gates + retry +5 s + best times | course.ts | gate crossing swept-segment logic verbatim | ☐ |
| Stall + recovery, high-alpha protection | flight.ts | hysteresis tables per aero research | ☐ |
| Ground effect, ceiling 4900–5400, world wrap ±16384 | suit/flight | wrap-shifted previous state | ☐ |

## World & rendering

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| 32.768 km torus heightfield 2048² @16 m | isles.bin decode (predictor+zigzag, f32 heights) | identical decode; f64 interpolation | ☐ |
| Terrain tiles LOD0–3 + fine tiles, skirts, hysteresis | terrain.ts | CDLOD evolution (ARCHITECTURE) | ☐ |
| Relief day/dusk maps + grounds RG stamps | day.webp/dusk.webp, grounds.ts | same assets, flipY row order preserved | ☐ |
| Sea: skyline reflections, foam, glare; LOW_SEA tier | terrain.ts SEA | LEAN+FFT phases | ☐ |
| Sky dome + LITE, sun/cirrus, gold mode | sky.ts | analytic tier-0 first | ☐ |
| Clouds 91 billboards (40/64/91 by tier) | sky.ts | Tier-0 sprites first | ☐ |
| Scenery: bridge, lighthouses, villages, boats, turbines, rings | scenery.ts | batch port; obstacles order preserved | ☐ |
| Woodland billboard trees + wind + thinning | woodland.ts | instancing hybrid phases | ☐ |
| Airfields ×3 (runway paint, hangars, parked planes) | airfields.ts | canvas painters → baked textures or Rust 2D | ☐ |
| Fake ground shadow (aircraft) + suit FX ground glow | scenery/suitFx | slope-gated decal logic | ☐ |
| Craft models + liveries (canvas-painted) | aircraft.ts | bake to textures; Phong-core WGSL | ☐ |
| Cockpit scene (panel 24 Hz repaint, wing clones) | cockpit.ts | second pass clearDepth + draw | ☐ |
| Suit model/atlas/pose/FX (10 FX systems) | suit*.ts | M3 flagship | ☐ |
| Quality tiers 0/1/2 (materials, radius, shadows, FX) | main.ts/view.ts | pipeline variants pre-created | ☐ |
| Adaptive resolution → detail downgrade | main.ts adapt() | same policy | ☐ |

## Interface & systems

| Feature | TS source | Rust target | Status |
|---|---|---|---|
| Home menu (craft/mode/airfield pickers, descriptions) | layout/hud | Rust-generated DOM, same CSS contract | ☐ |
| HUD gauges/tape/radar/objective/bearing/notices/hints | hud.ts/chart.ts | DOM + canvas tape/radar | ☐ |
| Visor overlay (rush/ring/reticle) + grade layer | style.css/hud.ts | CSS retained | ☐ |
| Touch controls (stick/ALT slider/Stab/Boost/Brake) | input.ts/layout | JS glue input → Command struct | ☐ |
| Mouse steering + wheel nudge, pointer lock look | input.ts | same curves (DZ rescale, pow 1.34) | ☐ |
| Gamepad (radial DZ .06, cubic expo, haptics edges) | input.ts | port constants verbatim | ☐ |
| Audio: aircraft + suit synth layers, gate ping | sound.ts/suitSound.ts | WebAudio graph retained, Rust telemetry | ☐ |
| Settings/persistence `sunward.aster.v1` schema | main.ts/prefs.ts | identical key/schema incl. best[4] | ☐ |
| Map dialog + pin snap rules, mini radar | chart.ts | canvas draw from Rust state | ☐ |
| QA hooks `?qa&manual` read()/advance() | main.ts | identical field names/semantics | ☐ |
| Offline single-file launch (releases/Sunward.html) | offline.mjs | optional second artifact (base64 wasm) | ☐ |
| GitHub Pages deploy (TS main today) | pages.yml | Rust workflow on this branch first | ☐ |

## Golden values (cross-language parity bands)

- Rollout: Swift 192.5765 m, Petrel 103.7292 m, ±0.5%/±1 m (event quantisation dominates).
- Cruise: 65.0 / 48.0 / 103.0 m/s ±0.9; suit cruise 145–152, ripple <0.5 m/s.
- Suit boost Mach [1.05, 1.15] (golden centre 1.079), brake decel blocks [16,26] m/s².
- Hover drift <0.5 m (golden ≈0.0002 m), allocator residual <0.02 (golden 0.0033), KKT <1e-4.
- Determinism: Rust↔Rust bitwise at 12–240 Hz replay; TS↔Rust within tiered tolerances
  (exact: enums/counts/toggles; formula 1e-6 rel; short-traj pos 1e-3–1e-2 m; long/event ±0.5%).
