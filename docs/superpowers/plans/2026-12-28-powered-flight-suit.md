# Powered Flight Suit — Halcyon H1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the Halcyon H1 powered flight suit as a fourth playable flyer in Sunward · Aster Isles — a 6DOF rigid body driven by ten physical thrusters and a weighted control allocator, an assisted-hybrid fly-by-wire law (hover/altitude hold, lean-into-flight, idle free fall, supersonic boost dash), procedural armor with force-driven animation, tiered VFX, layered audio, chase/visor cameras, suit HUD and modes — while leaving the Swift, Petrel and Kestrel unchanged.

**Architecture:** A separate `SuitFlight` simulation (`src/simulation/suit.ts`) implements a shared `Flyer` contract next to `Flight`; main owns one `Flyer` and swaps on craft change. Aircraft stay in `FLEET` (0–2); a new `SUIT` spec and `CRAFT = [...FLEET, SUIT]` give the UI four selectable craft. Rendering adds a `SuitModel` (rigid 19-joint armor, procedural poses/IK, tiered VFX in `src/render/suit*.ts`), a `'suit'` camera rig in `view.ts`, a DOM visor overlay, suit HUD/controls branches, and a procedural audio layer on the existing AudioContext.

**Tech Stack:** TypeScript 5.9, Three.js 0.180, Vite 7, Node `tsx` assertion scripts (`test/*.spec.ts`), Playwright browser scripts.

**Spec:** `docs/superpowers/specs/2026-12-28-powered-flight-suit-design.md`

## Global Constraints

- Node is not on PATH: prepend `C:\Users\sal\.unsloth\node` for every command and call `npm.cmd`; `CHROME_BIN=C:\Program Files\Google\Chrome\Application\chrome.exe` for Playwright scripts (run from repo root). Build before browser tests.
- Swift S4, Petrel P7 and Kestrel J2 physics, models, sounds and existing test expectations (including prop rollout goldens 192.5765 / 103.7292 m and the jet cobra tests) must stay unchanged; shared refactors are behaviour-neutral.
- One new craft only; no new dependencies, no external model/texture/audio files, fully procedural assets, single-file offline build must keep working (`npm run build`).
- Simulation at fixed 1/120 s (`DT`), deterministic (no randomness, wall-clock or render-frame state in physics), zero hot-loop allocations, `previous`/`prevOrientation` interpolation contract preserved.
- Suit speed envelope: hover 0; cruise ≈65–75 m/s; dry top ≈145–160 m/s; supersonic boost dash reaches Mach 1.05–1.15 (≈340–370 m/s) at 2–4 km within an ≈8 s burn; boost capacitor ≈8 s drain / ≈10 s recharge; full-down sink idles lifters into free fall and recovers.
- Controls: no new mandatory keys; Shift/L3/#stunt contextually becomes **Boost** for the suit; aircraft bindings untouched.
- Performance: physics tick ≤ ~0.1 ms; pose/VFX ≤ ~0.25 ms per rendered frame; no per-frame allocation; tier VFX by `view.detail` (0/1/2); Economy must stay close to current cost.
- Commit after each task; never commit `.opencode/`, `verification/`, `releases/`, `dist/`.

## Review Focus

- **Hover/altitude hold & no drift/bob**: neutral input must hold position and altitude within ~1 m for 30 s (sim test), and visually without jitter.
- **Free-fall gating**: only *full-down* sink (≤ −0.9) idles the main lifters; partial sink stays a powered descent; releasing/climbing recovers above terrain (tests at both sides of the threshold + low-altitude recovery).
- **Boost capacitor & Mach dash**: dry flight never exceeds ~Mach 0.85; a full boost burn from cruise at ~2.5 km crosses local Mach 1; capacitor drains to 0 and recharges; hover stays gentle when boost ends (thrust authority does not break hover caps).
- **Touch/controls fit**: Suit ALT slider, Boost and Brake fit 320×568 / 667×375 / 852×393 without overlap; aircraft controls (including jet Shift stunt) behave exactly as before.
- **Existing craft regressions**: all `flight.spec.ts` aircraft goldens pass, browser takeoff/landing/cobra tests still pass, gamepad/mouse/mobile suites still pass; craft cycling reaches 4 and best-time migration keeps old 3 slots.

## Interfaces (shared contracts for parallel workstreams)

```ts
// src/simulation/flight.ts (additions; aircraft specs keep all existing fields + kind)
export type CraftKind = 'prop' | 'jet' | 'suit'
export interface CraftBase {
  kind: CraftKind; name: string; type: string; paint: string; gear: number
  sound: number; dial: number; camera: { menu: number; chase: number; rig?: 'suit' }
}
export const FLEET /* existing 3 aircraft, each with kind: 'prop'|'jet' */
export const SUIT = {
  kind: 'suit', name: 'Halcyon H1', type: 'Powered suit', paint: '#1f6f6b', gear: 0.97,
  sound: 1.4, dial: 0, camera: { menu: 1.05, chase: 1.85, rig: 'suit' },
  blurb: 'Thruster suit · 6DOF hover + supersonic boost',
} as const
export const CRAFT = [...FLEET, SUIT] as const   // UI / main cycle 0..3
// Command gains optional: lift?: number (+1 climb … -1 sink; <= -0.9 held = idle free fall),
// strafe?: number (+1 right). Suit reads pitch = forward demand (+1 forward), yaw, brake,
// stunt/boost. neutral() includes lift: 0, strafe: 0. Aircraft sample() mapping unchanged.
export interface SuitTelemetry {
  thrust: number; boost: number; charge: number; boosting: boolean; gLoad: number
  saturation: number; landing: 'air' | 'ready' | 'bounce' | 'locked'; idle: boolean
  mach: number; speedOfSound: number; omegaX: number; omegaY: number; omegaZ: number
  thruster: number[]   // 10 fractions 0..1 (boots L/R, palms L/R, back L/R, shoulders L/R, hips L/R)
}
export interface Flyer { /* flight.ts */ pos, vel, previous, orientation, prevOrientation,
  speed, course, gamma, bank, alpha, slip, throttle, engine, burner, ground, landed,
  landingRate, landingOffset, agl, airTime, crash, stall, stallCount, protection, highAlpha,
  time, mode, field, craft, world, plane: CraftBase, heading, pitch, rollInput, suit?: SuitTelemetry,
  reset(mode, craft?, field?), step(cmd, dt?), sync(), align(), relaunch(anchor, target) }
// Flight implements Flyer (relaunch = existing retry teleport; plane returns FLEET[craft]).
// SuitFlight implements Flyer (suit telemetry; plane returns SUIT; craft === 3).
```

```ts
// src/render/suit.ts (new; owned by render workstream)
export class SuitModel {
  readonly root: T.Group
  constructor(sky: Sky, world: World)
  update(f: SuitFlight, dt: number, time: number, menu: boolean, detail: number): void
}
// root is body frame (view sets interpolated position/quaternion); model drives internal rig,
// poses/IK/springs, thruster sockets, VFX (suitFx.ts). Passes menu=true shows hover hero pose.

// src/ui/sound.ts / src/ui/suitSound.ts (audio workstream)
// EngineAudio.update(f: Flyer, cockpit: boolean) branches to SuitAudio when f.suit exists;
// SuitAudio.update(f: Flyer, cockpit), init(), event('land'|'bounce'|'water', strength), dispose().

// src/ui/input.ts (UI workstream)
// Controls.kind: CraftKind (set by main when the flight/preview craft changes).
// Suit mapping: lift from W/S/F, triggers, touch ALT slider (spring to 0 on release);
// strafe from A/D / left-stick X / mouse lateral; forward from arrows/left-stick Y/mouse;
// yaw Q/E or LB/RB or touch stick X; boost from Shift/L3/#stunt; brake Space/A/middle/touch Brake.
// HUD new ids (layout.ts): #gload, #suitBoost (wrapper), #boost, #boostFill; #stunt text becomes
// "Boost" for suit; #visor overlay div (hidden; shown via body.visor class for suit first-person).
```

## Parallel workstreams (disjoint file ownership)

| WS | Owner | Files | Depends on |
|---|---|---|---|
| Core | coordinator | `src/simulation/{flight,suit,course}.ts`, `test/flight.spec.ts`, `test/suit.spec.ts`, `src/prefs.ts` | — |
| Render | A (subagent) | new `src/render/suit.ts`, `suitPose.ts`, `suitFx.ts`; `aircraft.ts` (export helpers only) | Interfaces; integrates in WS Int |
| UI | B (subagent) | `src/ui/{input,hud,layout,icons}.ts`, `src/style.css` | Interfaces |
| Audio | C (subagent) | `src/ui/sound.ts`, new `src/ui/suitSound.ts` | Interfaces |
| Integration | coordinator | `src/main.ts`, `src/render/{view,cockpit,scenery}.ts`, `src/render/aircraft.ts` wiring | WS Core + Render + UI + Audio |
| QA/refine | reviewers + coordinator | `test/{suit,browser,gamepad,mobile,ui}.mjs`, docs | Integration |

---

### Task 0: Baseline

- [ ] Prep PATH/`npm.cmd`/`CHROME_BIN`; run `npm test` → expect
      `PASS 344408 ticks · 11 equivalent frame rates · 9 takeoffs and landings`; `npm run build`
      succeeds (~4.50 MB standalone). Record baseline files/counts.

### Task 1: Flyer contract, `kind`, `SUIT`/`CRAFT`, course relaunch (behaviour-neutral)

**Files:** `src/simulation/flight.ts`, `src/simulation/course.ts`, `src/main.ts`, `src/render/view.ts`,
`src/render/cockpit.ts`, `src/render/scenery.ts`, `src/ui/{hud,sound,input}.ts` (type references),
`test/flight.spec.ts`.

- [ ] **Step 1:** In `flight.ts`: add `kind: 'prop'` to Swift/Petrel, `kind: 'jet'` to Kestrel;
      export `CraftKind`, `CraftBase`, `SUIT`, `CRAFT`, `Flyer` (as in Interfaces); make
      `Flight implements Flyer`; add `relaunch(anchor, target)` on Flight containing the current
      retry teleport from `course.ts` (reset, pos=anchor, course toward target, velocity, trim
      throttle, agl, align) — identical numeric behaviour.
- [ ] **Step 2:** `course.ts`: `Course.tick/retry/elapsed` accept `Flyer`; `retry(f)` calls
      `f.relaunch(GATES[this.index-1].pos, this.target.pos)` then keeps `missed=false;
      penalty += 5` (time preserved).
- [ ] **Step 3:** Type consumers as `Flyer` where they read flight state (`main.ts` variable,
      `view.render/reset`, `hud.update/menu` signature, `sound.update`, `scenery.update`,
      `cockpit.render` takes `Flight` narrowed — view passes only aircraft). `main.ts` uses
      `CRAFT.length` and `bestTimes(..., CRAFT.length)` (prefs best now 4 defaults; 3-slot saves
      pad to 4). No suit entry is selectable yet.
- [ ] **Step 4:** Verify `npm test` and `npm run typecheck` pass with identical numbers; commit
      `refactor: introduce Flyer contract and craft list for a fourth flyer`.

### Task 2: SuitFlight simulation + `test/suit.spec.ts` (coordinator)

**Files:** `src/simulation/suit.ts` (new), `test/suit.spec.ts` (new), `test/flight.spec.ts`
(add `"test": "node --import tsx test/flight.spec.ts && node --import tsx test/suit.spec.ts"` to
`package.json`; keep FLEET aircraft loops untouched), `src/simulation/flight.ts` (export SUIT
integration only if needed), `src/main.ts` factory (`createFlyer(world, craft)` builds
`SuitFlight` for `CRAFT[craft].kind === 'suit'`, swaps on craft change in `begin()`; `begin`
uses the same reset signature; `prefs.best[craft]`).

- [ ] **2a Rigid body & allocator (TDD):** constants (m≈110 kg, inertia diag ~ (18, 6, 14) kg·m²,
      10-thruster table from spec), `SuitBody`/`SuitFlight` state, quaternion exponential-map
      integration with RK4/midpoint gyroscopic ω update, semi-implicit translation, limits,
      deterministic; `allocate(desiredWrench)` bounded weighted least squares + 2–4 active-set
      redistribution passes with spool-lag states. Tests: invariants per tick; allocator
      bounds/priority/symmetry over seeded wrench demands; hover symmetry; torque-free
      conservation; terminal velocity; 11-rate determinism (12–240 Hz exact deepEqual); fuzz.
- [ ] **2b Flight control + aerodynamics (TDD):** hover/altitude position anchor + integrators
      (wrap-aware), forward-flight blend (8–24 m/s) with lean/bank ≤70°, yaw, brake decel cap,
      precision mode near ground, pose-blended CdA drag tensor + body lift + ground effect +
      transonic factor using atmosphere speed of sound; boost overdrive table + capacitor.
      Tests: hover hold 150 m/2,000 m (≤1 m/30 s); hover→forward→brake→hover bounds; mirrored
      roll/strafe symmetry; dry top ~145–160 m/s; boost burn from cruise at ~2.5 km crosses
      local Mach 1 within 8 s; capacitor drains/recharges; no NaN under saturation.
- [ ] **2c Free fall, contact, landings, modes (TDD):** full-down sink (≤ −0.9) idles main
      lifters with stabiliser attitude hold; partial sink = powered descent; release/climb
      recovers above terrain; landing envelope (slope ≤15°, tilt ≤18°, sink ≤4 m/s, gs ≤7 m/s),
      bounce grace then crash, `Water contact`, `world.hit` labels, `Terrain contact`, ceiling
      4,900/5,400 m, wrap, swept sphere sub-steps; modes: free (12 m AGL hover), takeoff (stand
      at field threshold + vertical launch, abort), approach (25 m AGL, 10 m/s, slight sink),
      course spawn (~65 m/s) and `relaunch()` (~65 m/s toward next gate); grounded stability.
      Tests: terminal velocity match on free fall, recovery, landing edges inside/outside by
      2–5 %, bounce→crash, water/obstacle/terrain, wrap, retry +5 s.
- [ ] **2d Wire `CRAFT`/`SUIT` preset values** (camera/sound/blurb) and run `npm test` +
      `npm run typecheck`; commit `feat: add SuitFlight 6DOF simulation with tests`.

### Task 3 (parallel subagent A): Suit model, procedural animation, VFX

**Files (owned):** new `src/render/suit.ts`, `src/render/suitPose.ts`, `src/render/suitFx.ts`;
`src/render/aircraft.ts` (export-only edits allowed: e.g. `finishCoat`, `canopyGlass`,
`economyCoat`, `solid`, colours — no behaviour change).

- [ ] **Step 1:** Build `SuitModel` per spec §7: ~1.9 m armored humanoid, origin at hip (sole
      −0.97, crown +0.93, eye ≈ +0.78 at z≈0), 19 joint groups + palm/sole/back sockets, merged
      shells/materials (coat atlas via `canvasMap` + `finishCoat`, solid vertex-color Batch
      parts, glass visor `canopyGlass`, emissive MeshBasicMaterial cyan-white), original
      teal/bone/graphite palette, split visor, chest core, twin back nozzles, pauldrons,
      gauntlets, greaves, boot thrusters. Target ≤ ~14k tris, merge aggressively. Root is body
      frame; `frustumCulled = false` on skinned-style child bounds as needed; works with
      `swapMaterials`-style economy swaps (opaque MeshPhong only).
- [ ] **Step 2:** `suitPose.ts`: pose table (Hover, Cruise, Bank L/R, Flare, Crouch, Takeoff),
      ordered slerp blend from body-frame velocity, bank/tilt, AGL, engine, brake, idle/fall,
      boost; spring-damper secondary joints driven by body-frame specific force/angular
      acceleration (deterministic, fixed-step updated, clamp ≤ ~15°); two-bone leg IK to
      terrain when grounded/low (clamp reach, pole forward), head look toward velocity; freefall
      limbs-float pose; sockets exposed for VFX; `reset()` for flight restarts.
- [ ] **Step 3:** `suitFx.ts`: tiered by `detail`: always single merged plume mesh +
      aperture glow Points + ground glow blob (fake illumination, no PointLight); detail ≥1
      adds pooled dust/water-spray billboard particles (≤64) and double plume shells; High
      adds shock diamonds, contrails ribbons, transonic vapour collar + Mach-1 shock ring,
      peripheral speed streaks (camera/HUD-side optional) and light heat-shimmer veil — no new
      render targets; all prebuilt/pooled, zero per-frame allocation.
- [ ] **Step 4:** Self-check: `npm run typecheck` passes for new files; document public
      exports (`SuitModel`, `EYE` offset) for integration. Commit
      `feat: add procedural Halcyon H1 suit model, animation and VFX`.

### Task 4 (parallel subagent B): Controls, HUD, layout, icons, visor overlay

**Files (owned):** `src/ui/{input,hud,layout,icons}.ts`, `src/style.css`.

- [ ] **Step 1 Input:** `Controls.kind: CraftKind`; sample suit mapping per Interfaces
      (lift/strafe/forward/yaw/boost/brake; touch ALT slider springs to 0; #stunt text
      "Boost" when suit; keep jet aircraft Shift stunt and all aircraft mappings unchanged;
      `clear()` resets lift/strafe; `invert` ignored for suit forward; help text rows for suit
      added to `controls[]` in `layout.ts`).
- [ ] **Step 2 HUD (`hud.ts`):** branch on `f.plane.kind === 'suit'`: speed, altitude AGL
      (`alt`), VSI, G-load (`#gload`), thrust % (`throttle`), boost bar (`#suitBoost`,
      `#boost`, `#boostFill`, shown for suit only), status/warnings via notice: `FREE FALL ·
      CLIMB TO RECOVER`, `LOW ALTITUDE · PULL UP` (sinking near terrain, hysteresis), `CEILING`,
      `OVERSPEED`, `THRUSTERS SATURATED`, landing ready/locked hint; suppress stall/airbrake/
      wing warnings for suit; heading tape from `f.heading`; minimap unchanged. Menu description
      for suit uses `SUIT.blurb` / type; `icon('suit')` glyph; craft selector title "Craft";
      `#stunt` visibility: suit → show (Boost), jet → show (Stunt), props → hidden (`plane.kind`/
      `plane.vector`); touch label ALT for the slider while suit active (restore THR otherwise).
- [ ] **Step 3 Visor overlay & CSS (`layout.ts`, `style.css`):** add `<div id="visor" hidden>`
      overlay with helmet-frame/brow curve, subtle tint/vignette, reticle + velocity marker
      lines; shown when body has `.visor` class (set by main/view when suit first-person).
      Style `#gload`, `#suitBoost`, `#boostFill`; ensure touch Suit controls fit
      320×568 / 667×375 / 852×393 (`#slider`, `#stunt`, `#brake` no overlap/overflow).
      Reduced-motion respect; no new aria-live spam.
- [ ] **Step 4:** `npm run typecheck` (may fail only on integration wiring not yet done — report
      instead); commit `feat: suit controls, HUD, visor overlay and labels`.

### Task 5 (parallel subagent C): Suit audio

**Files (owned):** `src/ui/sound.ts`, new `src/ui/suitSound.ts`.

- [ ] **Step 1:** `SuitAudio` on the passed AudioContext: 4 emitter voices (palm L/R, boot L/R)
      from `f.suit.thruster`, shared noise for wind/buffet/boost roar, ground/water proximity,
      pooled one-shots (`land`, `bounce`, `water`), boost overdrive layer; `update(f, cockpit)`
      ~25 Hz accumulator, smooth param ramps, no node leaks, clamp params, guard NaN; pilots
      mute via existing `enabled`/master. `EngineAudio.update(f, cockpit)` branches to suit
      path when `f.suit` exists (methods kept for aircraft unchanged). Add an event hook call
      from main (`sound.event?.(...)`) on suit touchdown/bounce/water.
- [ ] **Step 2:** `npm run typecheck`; commit `feat: procedural suit thruster audio`.

### Task 6: Integration wiring (coordinator)

**Files:** `src/main.ts`, `src/render/view.ts`, `src/render/cockpit.ts`, `src/render/scenery.ts`,
`src/simulation/flight.ts` (only if interfaces need adjusting), `src/ui/sound.ts` (hook), tests.

- [ ] **Step 1 (`main.ts`):** `createFlyer(world, craft)` swap in `begin()`; `craft` cycles 0..3
      over `CRAFT`; `pickMode()` unchanged; field picker logic; suit labels/blurbs; `hud.menu`
      updated; cockpit toggle → visor for suit (`body.visor` class + `view` visor flag);
      crash dialog suggestions by kind; `settings` unchanged; `input.kind = CRAFT[craft].kind`
      whenever craft/preview changes and on `begin()`; audio events on landing/bounce/water;
      QA `read()` adds `kind`, `crafts: CRAFT.length`, `suit: f.suit ? {...} : null`,
      `best: [...prefs.best]`.
- [ ] **Step 2 (`view.ts`):** build `this.fleet` models array mixing `Aircraft` and `SuitModel`
      (suit at index 3, constructed with sky+world); in `render`: branch `camera.rig === 'suit'`
      for menu framing (smaller minimum, hero hover pose), chase boom (suit-yaw, speed-scaled
      arm/FOV incl. Mach dash cap ≈78°, ground collision, hover/landing framing), visor
      first-person (eye offset from model, suit root hidden, near plane, DOM `.visor`), pass
      `detail`/state to `model.update`; don't call `cockpit.attachWings`/`cockpit.render` for
      the suit; existing aircraft paths untouched. `f.plane.gear` works for suit via spec.
- [ ] **Step 3 (`scenery.ts`, `cockpit.ts`):** adapt shadow/gear reads to `Flyer` without
      altering aircraft behaviour; cockpit only receives aircraft `Flight` casts.
- [ ] **Step 4:** `npm run typecheck`, `npm test`, `npm run build`; manual visual smoke via
      Playwright script (select craft 4, screenshot menu, hover, cruise, boost dash, visor,
      landing) and read screenshots; fix integration issues; commit
      `feat: integrate Halcyon H1 suit as fourth flyer`.

### Task 7: Browser tests, screenshots and refinement

- [ ] **Step 1:** Add `test/suit.mjs` (Playwright, `?qa&manual`, offline): craft cycle 0→1→2→3→0;
      ground start → lift off (hold F/climb) → hover (altitude steady) → forward flight → boost
      (charge drains, `suit.boosting`, speed climbs; optional full Mach dash from altitude check)
      → brake/hover → land (state `landed`, crash '') ; visor toggle (`.visor` class, `cockpit`
      flag); free-fall (hold full sink → `suit.idle` true, vy negative large; release/climb
      recovers) ; touch layout check at 320×568 & 667×375 (ALT/Boost/Brake fit, no overlap);
      screenshots `verification/suit-*.png`.
- [ ] **Step 2:** Update `test/browser.mjs` (craft count loops stay aircraft 0–2, craft
      cycle assertions to 4, jet cobra check still works after cycling), `test/gamepad.mjs`
      (cycle 0→1→2→3→0; aircraft course runs unchanged), `test/mobile.mjs` (craft cycling now
      4; suit touch controls appear only on suit; existing screenshots still pass),
      `test/ui.mjs` (optional suit capture), `test/mouse.mjs` / `mouse-route.mjs` unchanged
      (Swift-only) but rerun.
- [ ] **Step 3:** Performance: run `node test/performance.mjs` optionally or measure draw
      calls/tri counts for the suit (`read().calls/triangles`); verify Economy detail 0
      (plume/glow/ground blob only) and budgets; fix regressions.
- [ ] **Step 4:** Commit tests/screens script changes.

### Task 8: Independent review & refinement cycles

- [ ] Dispatch 3 fresh reviewers in parallel on the branch: (a) physics/control/feel correctness
      against the spec & Review Focus; (b) visual/model/animation/VFX/audio/camera quality &
      performance (with screenshots); (c) integration/regression/test quality. Fix all
      Critical/Important findings (TDD where applicable), re-run full suites, repeat a second
      review round if substantive issues remain; ledger deferred minors.

### Task 9: Docs & final regression

- [ ] Update `README.md` (roster, layout, controls), `PILOT.md` (suit controls, hover, free
      fall, boost dash, landing), `docs/VERIFICATION.md` note that recorded evidence predates
      the suit. Run full `npm test`, `npm run typecheck`, `npm run build`, all Playwright
      suites, confirm aircraft goldens unchanged; final commit; delete plan workspace; report
      with rulings/deferred minors.
