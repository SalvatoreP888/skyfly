# Powered Flight Suit — Halcyon H1 — Design

## Intent and why

Add a fourth playable flyer to **Sunward · Aster Isles**: **Halcyon H1**, an original powered
flight suit inspired by the idea of a jet-powered armored humanoid (not a copy of any
existing character). It is a true 6-degree-of-freedom rigid body pushed around by ten
independently simulated thrusters (boots, palms, back, shoulders, hips), with precision
hover, vertical take-off and landing, fast superhero-style cruising and soft landings
almost anywhere on the islands.

The three aircraft are winged machines with a coordinated flight-path model. The suit is a
different class of vehicle: no wings, no stall, no runway requirement, and a body that
leans, banks and braces itself in response to real forces. It must feel like a
next-generation prototype: weighty, powerful and grounded in physics, yet immediately fun
on keyboard, mouse, gamepad and touch.

Research inputs (17 focused briefs) converged on: a separate rigid-body simulation, a
physical thruster table with weighted control allocation, a hybrid fly-by-wire law
(hover/altitude hold for neutral input, lean-into-flight for sustained travel), pose-based
aerodynamics, procedural articulated armor, tiered VFX, layered procedural audio, a hybrid
chase/visor camera, and deterministic tests.

## Goals

- A physical 6DOF suit: mass, inertia, momentum, angular velocity (with gyroscopic
  coupling), independent thrusters with spool lag and saturation, pose-dependent drag, body
  lift, ground effect and light turbulence.
- Hybrid assisted control (chosen approach A): pointer/stick commands direction and
  strafe, vertical control lifts and sinks, neutral input auto-hovers and holds altitude,
  sustained input leans into superhero flight; the assist shapes intent, it does not fake
  motion.
- Every stage of flight is distinct and satisfying: standing start, crouch and launch,
  stable hover, rapid acceleration, aggressive banking, high-speed cruise, a supersonic
  boost dash (Mach 1+ with vapour cone and shock ring), hard braking/flare, controlled
  descent, soft landing, and reaching free fall, dives and glides by idling the lifters
  (full-down sink) then recovering.
- Original art direction: a 1.9 m armored humanoid built procedurally in code (teal/bone/
  graphite livery, split visor, chest core, palm/boot/back emitters), articulated by
  force-driven procedural poses, springs and leg IK.
- Thruster VFX, atmospheric effects, layered procedural audio, chase and helmet-visor
  cameras, and a suit-appropriate HUD with a 4th per-craft best-time slot.
- All four existing flight modes work for the suit (Free flight, Ground start, Pad
  landing, Channel Run) and all three aircraft keep their current behaviour exactly.
- Deterministic simulation tests, browser playtests, performance budgets and updated docs.

## Non-goals

- No weapons, combat, damage/health system, repair or fuel economy.
- No walking simulation: on the ground the suit stands, then launches vertically.
- No new islands, race gates, runways or scenery; the existing world/obstacle map is reused.
- No multiplayer, new runtime dependencies, external model/texture/audio files, or network.
- No "Pro"/raw manual control profile (approach B) and no attitude-only mode (approach C).
- No changes to Swift S4, Petrel P7 or Kestrel J2 physics, models, sounds or tests' expectations
  (shared reflection/type changes must be behaviour-neutral).

## Anti-goals (what failure looks like)

- The suit is translated through space by an arcade controller while “physics” is decoration.
- Hover bobs, drifts or jitters; landing is a trigger rather than a controlled arrival.
- It feels weightless at one moment and uncontrollable the next; boost kicks like a teleport.
- Keyboard-only players cannot hover, fly forward and land; touch controls are unusable.
- Adding the suit changes the aircraft or breaks their tests.
- The model looks like a recoloured Iron Man or a floating mannequin with stick limbs.

## Constraints (verified facts about the current codebase)

- Fixed 1/120 s simulation (`FixedClock`/`DT` in `src/simulation/flight.ts`), semi-implicit
  translation, render interpolation via `previous`/`prevOrientation` (`src/render/view.ts`).
- Physics is built for winged aircraft (`Flight` in `flight.ts`: path controller, `alpha`,
  `bank`, `coefficients()`, `taxi`, runway `contact()` with probes using `span`/`tip`/`gear`,
  stall and “Wing strike” labels). It must not be reused for the suit except as reference.
- `FLEET` is `as const`; tests and render code iterate it and assume aero fields, craft
  indices and fixed-wing per-plane loops (`test/flight.spec.ts`, `test/browser.mjs` craft
  loops, `test/gamepad.mjs`). `prefs.best` is one slot per FLEET entry; `bestTimes()` pads
  old saves (3 slots become 4 by appending the suit's zero at index 3 — never reorder FLEET).
- Consumers read a common flight shape: `main.ts`, `course.ts` (`Course.tick/retry`, which
  calls `trimThrottle`, `plane.gear`, sets `course`/`vel`), `view.ts`, `hud.ts`, `sound.ts`,
  `scenery.ts` (shadow/gear), `cockpit.ts` (wings, dial, hood), QA `read()` in `main.ts`.
- Inputs: `Command` (roll, pitch, yaw, power, throttle, brake, stunt) sampled by `Controls`
  from keyboard, pointer-position mouse steering, standard gamepad and touch
  (stick + throttle slider + Brake/Stunt buttons). `Shift`/L3/Stunt is the jet's stunt
  control today. `invert` applies to aircraft pitch input.
- Rendering: procedural meshes via `patch()` lofts / `Batch` rods-balls-boxes / canvas maps
  (`src/render/batch.ts`), `finishCoat` MeshPhong with sky reflection injection and
  `economyCoat` ShaderMaterial fallback swapped by `swapMaterials` (only opaque Phong
  meshes), 512² shadow map casting only for the active craft, adaptive resolution/detail
  in `main.ts` (`view.detail` 0/1/2), SwiftShader software rendering is the measured floor.
- Web Audio only (oscillator + filtered noise in `src/ui/sound.ts`), no audio files.
- Local environment: Node 24.18.0 + npm at `C:\Users\sal\.unsloth\node` (not on PATH; call
  `npm.cmd`), `CHROME_BIN` may point at installed Chrome for Playwright. Build outputs
  (`dist/`, `releases/`, `verification/`) are gitignored.

## Approaches considered

- **A. Assisted hybrid (chosen).** Velocity/direction command with auto-hover and altitude
  hold for neutral input; lean-into-flight fly-by-wire; physical thrusters and allocator
  underneath; attitude is an output of the controller, not a raw stick axis. Accessible on
  every input device while retaining inertia, momentum and saturation. Trade-off: the
  hover/forward blend and gains need careful tuning and tests.
- **B. Dual-profile (Assisted + Pro).** Everything in A plus a switchable attitude-first
  “Pro” profile (stick commands body tilt/rates directly). More depth for sim fans; doubles
  tuning, UI, documentation and test surface, and punishes keyboard/touch. Rejected for v1.
- **C. Attitude-first fly-by-wire only.** Stick tilts, thrust follows the body, manual hover.
  Most “experimental prototype” authenticity; hardest and slowest to feel good, risking the
  cinematic, exhilarating experience that is the point. Rejected.

## How it gets built (decided)

### 1. Simulation architecture

- New `SuitFlight` in `src/simulation/suit.ts`, a self-contained 6DOF rigid-body simulation
  with the same lifecycle contract as `Flight` (`reset(mode, craft, field)`, `step(cmd, dt)`,
  `sync()`, `align()`, exposed world state, `previous`/`prevOrientation` for interpolation).
- Introduce a shared `Flyer` contract (fields/methods the app already reads: `pos`, `vel`,
  `previous`, `orientation`, `prevOrientation`, `speed`, `course`, `gamma`, `bank`, `alpha`,
  `slip`, `throttle`, `engine`, `burner`, `ground`, `landed`, `landingRate`,
  `landingOffset`, `agl`, `airTime`, `crash`, `stall`, `stallCount`, `protection`,
  `highAlpha`, `time`, `mode`, `field`, `craft`, `world`, `plane`, `heading`, `pitch`,
  `rollInput`, `reset`, `step`, `align`, `sync`, plus a `relaunch()` hook for course retry).
  `Flight` implements it unchanged; `SuitFlight` implements suit-appropriate equivalents
  (e.g. `stall`/`highAlpha` always false, `heading`/`pitch` derived from the quaternion).
- `FLEET` gains an explicit discriminant on every entry — `kind: 'prop' | 'jet' | 'suit'` —
  and is typed so aircraft fields stay narrow for aircraft helpers (`stallSpeed`, etc.)
  while the suit entry carries shared presentation fields (`name`, `type`, `paint`,
  `camera { menu, chase, rig }`, `dial`, `sound`, display text) and suit-specific values.
  Existing three entries gain only `kind` and behaviour-neutral metadata.
- `main.ts` owns `let sim: Flyer` created through a small factory by `plane.kind`; the fixed
  120 Hz loop, state machine, input sampling, `hud.update`, `view.render`, `sound.update`
  and course logic consume `Flyer`. Aircraft code paths must behave identically.
- `course.ts` works on `Flyer`; `retry()` delegates the reposition to `flyer.relaunch(anchor,
  target)` (aircraft use today's teleport logic inside `flight.ts`; suit anchors at the
  previous gate facing the next at cruise speed, level).

### 2. Rigid-body physics (SuitFlight)

- State: world position `pos`, velocity `vel`, unit quaternion `orientation` (body→world),
  body angular velocity `omega`, plus derived `speed`, specific load and body-frame airspeed
  for HUD/audio. World convention matches the game: +Y up, forward −Z, +X right, SI units.
- Mass ~100–120 kg; diagonal body inertia about the centre of mass of roughly
  (pitch, yaw, roll) ≈ (18, 6, 14) kg·m² — values tunable ±30 %; inertia tensor fixed
  (dynamic centre of mass is out of scope for v1).
- Per 1/120 s tick: gather pilot demand → flight-control law → desired wrench → thruster
  allocation (with spool lags, bounds and saturation) → total body force/torque +
  aerodynamic force + gravity → integrate.
  - Translation: semi-implicit Euler (velocity then position), wrap-aware.
  - Rotation: Euler's equations with the gyroscopic term `ω × Iω`; integrate `ω` with RK4
    (or midpoint) at frozen wrench; advance the quaternion with the half-angle exponential
    map and normalize every tick. Clamp `|ω|` (≈6 rad/s) and speed; reject non-finite state.
  - No randomness or wall-clock reads inside physics. Deterministic tick-indexed results.
  - Zero hot-loop allocations (module-level scratch vectors/quaternions).

### 3. Thrusters and control allocation

- Ten thrusters, defined as data: force direction `n_i` (body, opposite exhaust), arm
  `r_i` from the centre of mass, max thrust `f_max,i`, spool time constant and group
  (boots, palms, back, shoulders, hips; left/right each). Starting table:
  - boots L/R: r=(±0.16, −0.82, 0), n=(0, 1, 0), 850 N each
  - palms L/R: r=(±0.42, 0, −0.16), n=(0, 0.8, −0.6), 400 N each
  - back L/R: r=(±0.18, 0.24, 0.16), n=(0, 0, −1), 600 N each
  - shoulders L/R: r=(±0.28, 0.36, 0), n=(±0.35, 0.94, 0), 200 N each
  - hips L/R: r=(±0.22, −0.28, 0.08), n=(±0.60, 0, −0.80), 150 N each
  (total ≈4,400 N, thrust-to-weight ≈3.7; values tunable within sensible bounds).
- Wrench mapping `[F; τ] = Σ [n_i; r_i × n_i] f_i`. Allocation is a bounded, weighted
  least-squares solve at 120 Hz: precomputed pseudo-inverse (or cached 6×6 inverse) plus
  2–4 active-set clamp/redistribute passes respecting rate/force limits, with higher weight
  on vertical thrust and attitude torque than lateral/yaw demand; return achieved and
  unallocated wrench. Never simply clamp a mixed command. Expose per-thruster commanded/
  actual thrust fraction and saturation for HUD, VFX, audio and tests.
- Thrusters respond through first-order spool lags (per group ≈0.02–0.2 s) and can be
  throttled smoothly from 0 to 100 %; all effects (VFX/audio) are driven by the physical
  thrust outputs, not by input.
- **Boost = supersonic overdrive** (owner choice): the context button (existing `stunt`
  input channel — Shift / L3 / touch button relabelled “Boost” while the suit is active)
  engages a high-authority overdrive on the forward-capable thrusters (particularly the
  back pair, on the order of 10–15 kN of forward thrust class) so a full burn from cruise
  reaches the speed envelope below and crosses Mach 1 with the transonic cues. While
  boosting, the flight law's acceleration caps rise (roughly 25–35 m/s²) and the suit
  visibly/audibly transforms; when the burn ends, drag decelerates the suit back to
  subsonic flight. A regenerating **boost capacitor** (≈8 s of continuous boost, recharges
  in ≈10 s when not boosting) gives boost a rhythm without ever stranding the pilot:
  normal flight thrust is unlimited and stays subsonic. Implementation note: the
  overdrive engages only under forward demand, draining to empty latches it off even if
  the button stays held, and it re-arms once the pilot releases Boost with ≥20 % charge.
  `burner` reports boost state; thrust tables (dry vs boost) are tuned by the builder to
  hit the envelope.
- An emergency brake isn't a separate thruster: Brake commands a hard deceleration target
  and the allocator reaches it with reverse-tilted lifters within their limits.

### Speed envelope (targets)

- Hover 0 m/s; comfortable cruise ≈ 65–75 m/s (~135 kt); dry top speed ≈ 145–160 m/s
  (~290–310 kt) near sea level; Channel Run start/retry trim ≈ 60–70 m/s.
- **Supersonic boost dash**: with a full capacitor, a boost burn from cruise reaches
  Mach 1.05–1.15 (≈ 340–370 m/s, ~680–720 kt) at 2–4 km altitude within the ~8 s burn,
  crossing the sound barrier; when the capacitor drains, drag slows the suit back to
  subsonic flight. Normal (non-boost) flight cannot exceed ~Mach 0.8–0.85.
- These speeds anchor: the menu blurb (“hover · supersonic boost”), the HUD OVERSPEED
  caution (beyond ~Mach 1.05–1.1 or equivalent dynamic pressure), camera FOV/buffet
  curves, aerodynamic drag tuning, audio and simulation test thresholds. Exact tunables
  belong to the builder within these targets (boost multipliers/table, capacitor drain
  and recharge, transonic drag factor).

### Free fall, dives and glides (design call)

- Under Approach A there is no raw mode button (a switchable stabilizer/manual mode was
  added later — see the addendum and `2026-12-28-suit-stabilizer-design.md`), but
  controlled free fall and aerial recovery are player-reachable with no extra binding:
  **holding the sink demand fully
  down** (keyboard **X** — keyboard **S** is a binary 60 % powered sink, gamepad LT,
  touch altitude slider fully down) **cuts the main lifters to idle** while the small
  stabiliser thrusters keep attitude tidy.
- Gravity then takes over: vertical speed accelerates toward aerodynamic terminal
  velocity, the body falls in a limbs-floating free-fall pose, and forward/strafe demand
  tilts the body into a head-first dive or spread-eagle glide where body lift applies.
- Pulling climb (or releasing full-down sink) reignites the thrusters: the assist
  arrests the descent and recovers to hover; the recovery envelope must safely catch a
  full-sink fall from low altitude. Partial sink remains a powered, controlled descent.
- Free fall does not count as a crash; landing checks still apply if terrain arrives
  before recovery.

### 4. Flight-control law (Approach A)

- Cascade each tick: pilot demand → hover/forward guidance → desired acceleration →
  desired force and attitude → quaternion attitude and rate control → desired torque →
  allocation. Gravity and drag are compensated in feed-forward so the pilot feels the
  suit holding itself against them while still sensing inertia through tilt, lag and
  thruster saturation.
- **Hover assist**: with neutral horizontal demand the controller holds a position anchor
  (wrap-aware) and zero horizontal velocity; neutral vertical demand holds altitude.
  Centered stick lets the suit settle within about 1 s rather than drifting; precision
  mode near the ground (below ~12 m AGL and slow) tightens tilt/speed/sink limits and
  softens touchdown.
- **Forward flight**: sustained horizontal demand raises a forward-flight weight (blend
  over roughly 8–24 m/s) that lets the body lean into travel (pitch/forward tilt, bank up
  to ~70° into turns, auto-level when the stick returns to centre). The blend is
  continuous (no mode switch pop); the same inner attitude/rate loop and allocator run
  throughout. The assist never overrides physics: all motion comes from thruster forces
  and aerodynamics.
- **Vertical command**: `lift` in [−1, 1] (climb/sink demand) with acceleration caps,
  smoothed; neutral holds altitude. **Brake**: deceleration cap (~20–24 m/s²) with a
  flare pose, settling into hover; works in any direction. **Yaw**: explicit yaw demand.
- **Ground start / launch**: grounded stand; climb demand above threshold spools thrusters
  through a brief crouch (≈0.4 s) and lifts off once thrust exceeds weight; releasing
  early aborts back to standing. **Landing**: safe when sink, speed, tilt and terrain
  slope are inside the envelope (below); a soft-fail band gives one forgiving bounce
  (short grace period) and a second bad contact or hard exceed crashes. No walking.
- Suggested tunables (builder tunes within these targets): horizontal position gain ≈1.4
  /s, velocity gain ≈3.4 /s, altitude gains ≈1.6 / 4.2 /s, acceleration caps ≈12 m/s²
  (brake ~20+, boost ~24), attitude gain ≈6 /s, rate gain ≈12 /s, max body rates ≈1.8
  rad/s roll/pitch (≈1.0 yaw), precision rates much lower.
- **Boost physics**: thrust up-ratings act through the allocator; the surge builds over
  ≈0.5–1 s (thruster spool + acceleration) while camera/FOV/sound/VFX react immediately.

### 5. Aerodynamics and atmosphere

- Keep the existing `rhoAt(y)` for aircraft untouched. The suit uses air density plus an
  atmosphere helper for temperature/speed-of-sound if needed. World wrap applies to
  positions; no wind in v1 (optional light deterministic turbulence ≤2 m/s may be added
  later; physics stays deterministic either way).
- **Pose-dependent drag tensor**: three body-axis drag areas (CdA) for the streamlined
  cruise pose, upright hover pose and spread airbrake pose (roughly long 0.15–0.25 m²,
  frontal 0.7–1.0 m², lateral 0.7–1.05 m²), blended by the same pose weights the
  animation uses, applied per axis:
  `F_drag = −½ ρ |v| Σ_i (CdA)_i (v̂·e_i) e_i`. Guard near-zero airspeed.
- **Body lift** for spread/flat poses (bluff plate, peak L/D ≈1.5–2): gives dives and
  spread-eagle a controllable glide; no wing-like lift in upright hover.
- **Ground effect**: within ~2–2.5 m AGL, mild hover-thrust bonus (≤10–15 %, fading) and
  softer lift normal; never affects form drag.
- **Compressibility**: above Mach ~0.6 multiply drag by `1 + k·smooth(0.62, 1.05, M)`
  with k≈0.6–1.0 (transonic drag rise, peaking around Mach 1.0–1.1), giving the drag
  wall the supersonic boost dash must push through and a matching vapour/shock visual
  cue. Speed of sound comes from the atmosphere helper (`a = √(γRT)`); below Mach ~0.6
  it has no effect. Dry flight stays subsonic; only overdrive boost crosses Mach 1.
- **Buffeting**: high dynamic pressure or near-shock speed drives restrained camera
  shake/buffet audio (render side only; never fed back into physics).
- Reuse the 4,900 m soft ceiling / 4,500–5,400 m hard cap behaviour.

### 6. Flight modes, contact rules and world interaction

Mode keys stay `free | takeoff | approach | course`; the suit shows per-craft labels:
- **Free flight**: airborne hover start (12 m AGL over Port Sol, zero speed).
- **Runway start → “Ground start”**: standing at the selected airfield threshold, thrust off;
  lift-off vertically (field picker keeps choosing the airfield).
- **Landing practice → “Pad landing”**: hover approach start ~300 m before the selected
  runway threshold at ~25 m AGL, 10 m/s forward, slight sink.
- **Channel Run**: existing course spawn and 14 gates; start at ~60–70 m/s forward with
  hover trim, clock starts at gate 1; retry returns to the previous gate facing the next
  at ~60–70 m/s with the +5 s penalty; separate best-time slot at index 3.

Contact and crash rules:
- Body collision: swept spheres along the suit (head, torso, pelvis) against
  `world.height` and `world.hit` (bridge, trees, boats etc. keep their labels), with
  sub-steps at speed to avoid tunnelling.
- Safe landing anywhere on land: terrain slope ≤ ~15°, body tilt ≤ ~18°, sink ≤ ~4 m/s,
  ground speed ≤ ~7 m/s, both feet near the surface. The suit lands, stands and can
  re-launch. Soft-fail (up to ~1.3× limits): one bounce with a short grace window; a
  second bad contact crashes. Beyond that: `Hard landing`, `Tumble`, `Steep slope`.
- Water: hovering over water is fine; touching the surface (`y ≤ 0`) is `Water contact`.
- High-speed terrain/obstacle impact: existing `world.hit` label or `Terrain contact`.
- The suit hovers, dives and skims low; there is no “stall”, “wing strike” or protected
  runway-only landing logic. HUD warnings only where meaningful (low altitude when
  descending toward terrain, ceiling, overspeed, thruster saturation).
- UI copy: menu craft type “Powered suit”, description/blurb, suit icon in the craft
  picker; mode labels adapted per craft; crash-dialog suggestions chosen by `plane.kind`.
  Per-craft best times use the existing 4-length array (3 old slots → 4 with zero).

### 7. Suit model and procedural animation

- 1.9 m armored humanoid **Halcyon H1**, procedural geometry using the project's
  `patch`/`Batch`/`canvasMap` toolchain: lofted shells, plates, joint caps, vents.
  Origin at the hip/CG: sole ≈ −0.97 m, crown ≈ +0.93 m, eye ≈ +0.812 m, matching the
  game's cockpit eye offset convention. Forward −Z, +Y up.
- Original design language: teal/verdigris armor (`#1f6f6b`), bone panels (`#e7dcc3`),
  graphite undersuit (`#11171a`), cyan-white emissive core/palm/sole/back glow
  (`#b8fbff`), hairline orange service marks. Split visor (not a faceplate), recessed
  chest core, twin canted back nozzles, pauldrons, gauntlets, greaves, boot thrusters.
  Avoid red/gold Iron Man trade dress.
- Rig: ~19 joint groups (hips, spine, chest, neck, head, shoulders/upper arms/forearms/
  hands, thighs/shins/feet) plus emitter socket anchors (palms, soles, back). Rigid armor
  shells parented to joints (no SkinnedMesh; reuses `finishCoat`/`economyCoat`/shadow
  swap pipeline). Merge geometry per joint/material aggressively: target ≤ ~14k triangles
  and keep added draw calls modest (aim ≤16 high detail, fewer in economy mode);
  glass visor uses `canopyGlass`, emissive parts use a basic glow material, both excluded
  from economy swaps.
- Animation is procedural, evaluated once per rendered frame from the interpolated body
  state (never per simulation tick):
  - Pose table: Hover (upright, relaxed limbs), Cruise (prone superhero, arms swept),
    Bank (asymmetric lean/counter-lean, outside arm out), Flare (upright, hands spread),
    Crouch (deep flex for launch), Takeoff (crouch opening to hover). Ordered slerp/
    blend weights from body-frame velocity, tilt/bank, AGL, engine and brake, damped.
  - Secondary spring-damper motion on limbs/head driven by body-frame specific force,
    angular rate and acceleration (limbs trail under acceleration, float in free fall),
    clamped angles, fixed-step updated so it stays deterministic.
  - Two-bone leg IK for ground contact/landing and crouch (foot targets on terrain,
    pole forward/outward), fading above low speed/height; optional arm brace in flare;
    head look toward motion. The same pose weights drive the drag tensor, so the
    silhouette and aerodynamics agree.
- `view.ts` gains a suit model path (new `src/render/suit.ts` or equivalent) built for the
  fourth FLEET entry, excluded from `cockpit.attachWings`, updating with interpolated
  state + `view.detail` + suit telemetry (thrust fractions, boost, speed, AGL).

### 8. Visual effects (tiered by `view.detail`)

- Thruster exhaust: additive shader plumes on palm/boot/back sockets, shaped by actual
  thrust fraction (length/opacity/flicker), white-blue for repulsors, warmer for boost;
  shock-diamond detail at High. Palette/shell counts scale with detail.
- Aperture glow + fake illumination: additive halo sprites/points at emitters and a
  ground glow patch below the suit (no real extra lights; optionally a subtle emissive
  illumination term on the suit shader). Always on, cheap.
- Ground interaction: pooled billboard dust/snow/water-spray particles when hovering
  near ground with downward thrust (one draw call, capped pool; zero at Economy).
- High-speed cues: vapour/condensation contrails or ribbons, near-sonic vapour collar
  building through Mach 0.85–1.0, a shock ring/collar pop on crossing Mach 1 (reachable
  on every full boost burn), sustained shock-collar shimmer through the supersonic dash,
  peripheral speed streaks (HUD/canvas or camera-space), restrained heat-shimmer veil
  (procedural, High only; no extra render targets). Buffet shake from dynamic pressure
  rising steeply through the transonic band.
- All geometry, materials and particle pools are prebuilt once and warmed up; no
  per-frame allocations; falls back gracefully to single-shell plumes/glow/ground patch
  in Economy (detail 0). Budget: +8–16 draw calls, ≤ ~2k VFX triangles, particle pool
  ≤ 128 (64 at detail 1), zero new render targets.

### 9. Cameras

- New suit camera rig (`camera.rig: 'suit'`) in `view.ts`:
  - Chase: shoulder boom anchored at the chest, yaw follows the suit's heading +
    user orbit (not velocity direction, so strafing/reverse stay readable); arm ≈3.4–7.2 m
    growing with speed; height bias eases lower with speed; critically damped springs;
    small velocity look-ahead; roll lean ≤ ~6° off near ground; FOV 56° base growing with
    speed/boost kick (cap ≈78° during the supersonic dash); reduces arm/FOV near hover;
    strengthening speed-mapped FOV above Mach 0.7; near-ground landing ease
    (slightly higher/closer with rear-quarter bias) with hysteresis; arm shortens
    instantly on terrain collision and re-extends slowly.
  - Menu: cinematic hero shot of the suit in a hovering 3/4 pose using the existing
    menu branch with suit camera values (smaller distances than aircraft minima).
  - Visor / first-person: same toggle as aircraft cockpit view (C). Camera at the eye
    with wider FOV, suit body hidden; overlay scene following `cockpit.ts`'s depth-clear
    pattern draws the helmet visor frame, subtle visor tint/reflections and corner
    thruster glow; the DOM HUD remains the instrument source with a centring reticle /
    flight-path marker in visor mode. Instant or very short (<0.25 s) transition; safe
    clipping by keeping the world body invisible in visor view.
- Existing camera code for aircraft is untouched; `camera.rig` (or kind) selects the path.

### 10. Audio

- Extend the procedural audio system (`src/ui/sound.ts`, same AudioContext, no files):
  - Four emitter voices (palm L/R, boot L/R) driven by thrust fractions: detuned
    oscillators + filtered noise, gain/filter opening with thrust, stereo panning;
    white-blue “repulsor” character at hover, rising to a scream with boost.
  - Shared noise bed for wind (by airspeed), buffeting (load/boost), and a boost roar
    layer; relay/emitter stereo motion when thrusting sideways.
  - Ground/water proximity layer and pooled one-shots: landing thud, touchdown, bounce,
    water spray/splash, subtle servo/armor articulation ticks on mode changes; gate ping
    reused from existing code.
  - Smooth parameter changes via `setTargetAtTime`-style ramps, updated ~25 Hz from a
    pure mapping of suit state; no leaks (reuse nodes, dispose on demand), respect mute
    and cockpit attenuation. Volume stays below clipping; boost and landing transients
    are the loudest moments.

### 11. HUD, menus, input and telemetry

- **HUD** (existing DOM HUD extended for the suit): total speed (kt / km/h setting),
  altitude AGL primary plus MSL, VSI, throttle/power readout replaced by thrust/boost
  indicator (BOOST bar from the capacitor + lit state), G-load, assist/hover state,
  landing-readiness state near the ground, heading tape (from quaternion), objective/
  race timer, minimap/bearing, warnings (LOW ALTITUDE when descending with terrain
  ahead, CEILING, OVERSPEED, THRUSTER SATURATED). A small attitude/vector canvas
  (horizon + velocity marker + thrust vector) may be added if it fits the HUD cleanly.
  No stall/airbrake copy for the suit.
- **Menus/labels**: craft selector title “Craft” (or keep “Aircraft” — builder's choice),
  suit icon in `src/ui/icons.ts`, `type: 'Powered suit'` and blurb describing hover/boost,
  per-craft mode labels, crash copy by kind. Best times: 4th slot, old saves migrate.
- **Controls (`Command` additions + `Controls`)**: new optional channels `lift` (vertical
  climb/sink demand, −1..1) and `strafe` (lateral demand) plus reuse of the existing
  `stunt` channel as Boost for the suit and `yaw`/`brake`. Mapping for suit:
  - Keyboard + mouse: with mouse steering on, pointer offset commands forward/strafe
    (lateral pointer = strafe, up/down = forward/back); with steering off, ↑/↓ forward/
    back, ←/→ or A/D strafe; Q/E yaw; W/S (and F = full climb) climb/sink — keyboard S
    is a binary 60 % powered sink and **X** is full-down sink (lifter idle free fall);
    Space or middle-drag/mouse wheel? → Brake (Space, middle-drag); Shift = Boost. Aircraft
    controls are unchanged; the suit ignores the aircraft `invert` preference for its
    forward axis (up always means forward/climb).
  - Gamepad: left stick = forward/strafe, right stick = look, RT/LT = climb/sink,
    LB/RB = yaw, L3 (hold) = Boost, A = Brake, Y camera, X restart, D-pad up map,
    Start pause; menu navigation unchanged.
  - Touch: left stick Y forward/back, stick X yaw (auto-lean in turns), a vertical
    ALT slider (the throttle slider relabelled, spring-centred hover) for climb/sink,
    the context button relabelled **Boost**, Brake button; the `#stunt` slot is reused
    and only shown for the suit (hidden on aircraft as today, where it stays the jet's
    Stunt). Controls must fit 320×568 and 667×375 layouts without overlap/overflow.
  - Help text (`layout.ts`) and `PILOT.md` gain suit-specific bindings; HUD hints
    (“Suit online: hold lift to take off…”, etc.).
- **QA telemetry** (`main.ts` read()): keep all existing fields; add `kind`, and suit
  state (`lift`/vertical speed, `boost`/charge, `thrust`/thruster saturation, `gLoad`,
  `assist`, `landing` state, `omega`, plus `best` snapshot) for browser tests.
- In `main.ts` `begin()`/`reset` swap or reset the active flyer; `action` handlers use
  `sim`; the aircraft-only cockpit toggle path branches to the suit visor camera.

### 12. Tests, validation and docs

- **Simulation tests** (`test/suit.spec.ts` added to `npm test`, same zero-framework
  assert style): state/quaternion invariants on every tick; hover hold at 150 m and
  2,000 m (drift/altitude bounds); mirrored-roll symmetry; pure vertical lift symmetry;
  allocator bounds/priority/saturation over thousands of seeded wrench demands; torque/
  inertia conservation checks; hover→forward→brake→hover transitions with speed/altitude
  bounds; **supersonic boost dash** (from cruise at ~2.5 km, forward + boost with a full
  capacitor crosses local Mach 1 within one ~8 s burn — speed above the local speed of
  sound — capacitor drains to 0 and recharges; dry flight stays below ~Mach 0.85);
  **idle free fall** (holding full-down sink idles the main lifters; vertical speed
  approaches analytic terminal velocity; releasing/climbing recovers to hover above a
  safe altitude); landing envelope edges just inside/outside each limit; bounce then
  crash; grounded stability; water/obstacle/terrain crashes; world-wrap; retry; 11-rate
  determinism (12–240 Hz identical results); 28-seed fuzz for finiteness/bounds.
  Existing `flight.spec.ts` gets kind filtering so aircraft loops ignore the suit and
  its prop rollout goldens/values stay unchanged.
- **Browser tests**: new `test/suit.mjs` Playwright run(s) through real inputs: select
  4th craft, craft cycle reaches 4; ground start → lift off → hover → forward → boost →
  brake → land; visor toggle; touch layout shows ALT/Boost/Brake fitting the smallest
  viewports; best-time array has 4 slots; screenshots for visual review. Update
  `test/browser.mjs`, `gamepad.mjs`, `mobile.mjs`, `ui.mjs` craft-count assumptions
  (4 crafts; menu cycling; field picker/labels) while keeping the three aircraft loops
  and cobra checks working.
- **Performance**: verify budgets (physics tick ≤ ~0.1 ms; pose/IK/VFX ≤ ~0.25 ms per
  rendered frame; draw calls/tris as above; particles capped; detail-0 complete). Extend
  `test/performance.mjs` to optionally measure the suit or at least record its draw
  calls/tri counts; confirm no per-frame allocations by construction.
- **Docs**: `README.md` (roster, project layout, controls), `PILOT.md` (suit controls,
  modes, landing technique, boost), `docs/VERIFICATION.md` note that recorded evidence
  predates the suit (do not invent numbers), and a short engineering-decisions section
  in the design/README as needed.

## Left to the builder

- Exact gain values, acceleration/rate caps, inertia/mass numbers and thruster table
  within the ranges above; tuning must satisfy the stated behavioural targets and tests.
- Exact CdA table, body-lift coefficients, Mach factor constant, ground-effect curve.
- Model proportions/detail breakdown, palette shades, emissive details, exact draw-call
  and triangle split; how geometry is merged per joint while keeping economy swaps.
- Pose angles/spring constants/IK details, particle/VFX tuning, shader code, audio
  synthesis parameters, camera spring constants/FOV curves.
- Exact boost capacitor drain/recharge rates and boost thrust multipliers/tables (must
  reach Mach 1.05–1.15 within one burn at 2–4 km while keeping hover controllable), the
  transonic drag factor, free-fall idle logic and recovery envelope, and HUD layout
  details; whether a small attitude canvas is included; gamepad/button label wording.
- Test threshold tuning within the stated expectations; which optional VFX tiers are
  built first (priority order is given).

## Risks and watch-outs

- Tuning the hybrid controller is the heart of the project: hover must feel locked and
  weighty, forward flight fast and lean-happy, transitions seamless, and all 11-rate
  determinism tests must pass — avoid render-frame-dependent state in physics.
- Keeping aircraft behaviour bit-identical while introducing `Flyer`/`kind` requires care
  in `main.ts`, `course.ts`, `view.ts`, `hud.ts`, `scenery.ts`, `cockpit.ts`; `flyer`
  fields read by each consumer must exist and be meaningful for the suit.
- `FLEET` typing (`as const` literal union) will need a careful discriminated-union or
  separate suit spec so aircraft helpers stay strictly typed.
- Collision at high speed can tunnel the 16 m terrain grid: sweep/sub-step and use the
  seam-aware `wrap()` everywhere.
- Quaternion double-cover (q and −q), gyroscopic stability, and clamp/enforce limits.
- Rendering cost on SwiftShader: extra draw calls, transparent additive VFX and particles
  are fill-bound — detail tiers must genuinely cut cost (Economy must stay close to
  today's budget).
- Touch controls must remain usable at 320×568 with two-thumb flying, and all new keys
  must not collide with existing aircraft bindings (Shift stays contextual).
- Supersonic boost needs forward thrust around the 10–15 kN class during the burn to
  overcome transonic drag, while dry flight and hover use the modest physical table;
  apply the overdrive through the allocator for boost only and keep command acceleration
  caps in the flight law so hover stays gentle. Free fall must not accidentally trigger
  near ground on a normal partial-sink descent (only full-down sink idles the lifters).
- Time budget: model animation, VFX and audio are each substantial; build the physics
  spine and tests first, then render/animation, then VFX/audio/camera, then polish.

## Definition of done

- [ ] Fourth craft selectable and persistent (best-time slot 4, existing slots intact).
- [ ] Suit hover is stable (no bob/drift), controls feel weighty and responsive on
      keyboard, mouse, gamepad and touch; forward flight, banking, brake, low-altitude
      skim and landing all work and are distinct; holding full sink idles the lifters
      into free fall / dive / glide and recovers.
- [ ] A full boost burn from cruise crosses Mach 1 (vapour cone, shock ring, buffet,
      FOV) and the boost capacitor drains and recharges; dry flight stays subsonic.
- [ ] Thrusters, allocator, spool lags, gyroscopic dynamics, pose drag tensor, ground
      effect and transonic drag are real physics; no arcade translation shortcuts.
- [ ] Original armored model renders with articulated force-driven poses/IK, thruster
      VFX tiers, ground interaction, transonic/high-speed cues; no propeller or aircraft
      cockpit artefacts.
- [ ] Chase and visor cameras, HUD readouts/warnings, procedural audio layers and help
      text are complete and polished.
- [ ] All flight modes work with the suit; crash/bounce/landing rules hold; Channel Run
      and retry work; docs updated.
- [ ] Existing simulation and browser tests pass unchanged for all three aircraft; new
      suit simulation + browser tests pass; typecheck and build pass; performance
      budgets respected.

## Addendum (2026-12-28): stabilizer, coordinated turns and manual mode

Delivered after v1 in response to flight-feel feedback ("turning can feel rough"). The
stabilizer remains on by default; **Z** / **D-pad Down** / touch **STAB** switches it
off for a direct-rate manual thruster-suit and back on. Yaw at speed now carves a
coordinated banked turn (heading rate capped by lateral thrust), normal-flight tilt is
capped by speed, and a recovery guard rights the suit if it is ever knocked past its
envelope. State shows as `STAB ON` / `STAB OFF` / `STAB RECOVER` on the HUD. Full details,
tunables and measurements: `2026-12-28-suit-stabilizer-design.md`.

## Addendum 2 (2026-12-28): visual & cinematic overhaul

The suit was redesigned as an obsidian-teal and brushed-gold hero suit with a
gold faceplate, plasma eyes, octagonal arc reactor, sculpted pauldrons,
gauntlets, leg armour and twin back boosters. Thruster VFX (previously hidden
by a warm-up visibility bug) now render from plumes, afterburners, boost aura,
trails, vapour collar, shock ring and supersonic streaks; the chase camera is
closer and more kinetic, and the visor gains speed-rush lines. Details:
`2026-12-28-suit-visual-overhaul.md`.

## Addendum 3 (2026-12-28): fleet-wide graphics overhaul

An eight-agent audit (suit model/animation/FX, terrain/sea/sky, scenery,
renderer, aircraft/cockpit, HUD) produced a second visual pass: luminance-scaled
suit reflections and face/chest/backpack/limb fixes, speed-streamline and
landing-absorption animation, plume/collar/trail/camera FX fixes (including
suit FX leaking into plane mode), anisotropic terrain, distance-faded land
detail, dithered skies, terrain-clearing golden-bellied clouds, swaying trees,
corrected sails, an inverted-afterburner fix, mipmapped cockpit panel, a
whole-frame cinematic grade, and pre-compiled economy shaders. Deliberately no
global tonemapping/post chain. Details: `2026-12-28-graphics-fleet-overhaul.md`.
