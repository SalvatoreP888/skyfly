# Racer Jet Design — Kestrel J2

## Intent and why

Add a third aircraft to **Sunward · Aster Isles**: a fast, twitchy single-seat jet racer
(working name **Kestrel J2**) that can deliberately fly post-stall maneuvers — the
headline being the **cobra**: haul the nose up to near-vertical while the jet keeps
moving forward, then release and fly out.

The roster today is a sport prop plane (Swift S4, ~126 kt cruise) and a bush plane
(Petrel P7, ~93 kt cruise). There is no speed monster and no high-energy stunt flying.
The current flight model forbids it: angle of attack is clamped at ~20°, and stall
protection forces the nose down. The jet should feel completely different from the
first second, on every control scheme, **without changing how the existing two
aircraft fly**.

## Goals

- Third selectable aircraft in the menu, with its own best time in the Channel Run.
- Jet flight: ~200 kt cruise, afterburner at full throttle (~280 kt+), high roll/pitch
  rates, high bank limit — fast and twitchy.
- Real high-alpha flight (chosen approach A): holding full pitch at full power pitches
  the nose beyond stall toward vertical while velocity stays forward; releasing
  recovers to normal flight. Related high-alpha moves (high-alpha turns, vertical
  pull-ups) come from the same physics.
- Works on every control scheme — keyboard, mouse, gamepad, touch — with one new
  hold-to-stunt control used only for high-alpha flight (see below).
- Own 3D model (procedural, like the others), cockpit, sound, camera framing, menu
  text, docs.
- Existing two aircraft are unchanged for identical inputs; existing tests pass as-is.
- Typecheck, build, simulation tests and browser tests pass with three aircraft.

## Non-goals

- No new game modes, gates, maps, weapons or multiplayer.
- No new input bindings beyond the single hold-to-stunt control, and no
  control-remapping system.
- No scripted/canned maneuver animations — maneuvers come from physics.
- No new runtime dependencies, audio files or image files.
- No changes to terrain, world data, race course or scenery.
- Not fixing unrelated audit findings (bridge placement, cloud culling, etc.).

## Anti-goals (what failure looks like)

- Cobra is a button that plays a canned animation.
- The jet flies like a slightly faster Swift.
- Adding the jet changes Swift/Petrel behaviour, or breaks their tests.
- The cobra is impossible or unmanageable on gamepad or touch.
- Every cobra ends in an unrecoverable departure; the pilot must be able to fly out.

## Constraints (verified facts about the current code)

- `FLEET` in `src/simulation/flight.ts` is the single aircraft table; `Plane` is derived
  from it (`as const`) and passed into `stallSpeed`, `coefficients`, `trimThrottle`,
  `Flight`, etc.
- Flight is a fixed 1/120 s explicit-Euler step (`DT`, `FixedClock`). `Flight.fly()`
  uses a flight-path controller: pitch input asks for a flight-path angle, `alpha`
  follows through a spring, the current clamp is `[-0.215, 0.36]` rad, a stall break
  triggers at `alpha > p.stall + 0.017` or `ratio < 0.84` with protection timers
  (2.65 s / 1.73 s / 1.08 s). `taxi()` handles ground roll, `contact()` handles
  landings and crash labels, and wingtip probes use `this.craft === 1 ? 0.89 : 0.02`.
- `test/flight.spec.ts` loops over `FLEET.entries()` and asserts for **every** plane:
  coefficient relations; 60 s hands-off holds altitude ±0.5 m and speed ±0.9 m/s around
  `p.cruise`; full-roll turns reach >95% of `p.bank` with load >1.68 g and level out;
  power-off descends; full power climbs (`vel.y > 2`); a power-off full-pull stall
  triggers exactly once and recovers within 8 s of adding power; water dive crashes as
  `Water contact`; bad landings produce `Hard landing` / `Unstable approach`;
  takeoff rotates and clears the strip, then 45 s of climb stays above 25 m AGL with no
  stall; an `approach`-mode start lands hands-off on each of the 3 strips with sink
  < 3.1 m/s and then brakes to a stop before the runway end. Frame-rate equivalence and
  the random fuzz use craft 0/1 only today.
- Craft-indexed code that must become aircraft-driven:
  - `src/render/aircraft.ts` — geometry branches on `id`, propeller groups `this.prop`,
    `blades`, `disk`, and `update()` spins the prop for every aircraft.
  - `src/render/view.ts` — `this.fleet = [new Aircraft(0, sky), new Aircraft(1, sky)]`
    and camera-distance ternaries on `craft`.
  - `src/render/cockpit.ts` — `attachWings()` assumes a draw-range skip of `2*32*6`
    indices, wings visible when `i === f.craft`, airspeed dial clamped at 200 kt.
  - `src/ui/sound.ts` — engine pitch scale `f.craft ? 0.84 : 1`.
  - `src/simulation/flight.ts` — probe offset `this.craft === 1 ? 0.89 : 0.02`.
  - `src/main.ts` — `prefs.best = [0, 0]` (two slots), `best[craft]`.
  - `src/ui/hud.ts` — `menu()` prints `p.type`, cruise, best time; craft selector in
    `src/ui/layout.ts` already cycles through `FLEET.length`.
  - Tests: `test/browser.mjs` loops `for (let craft = 0; craft < 2; craft++)`;
    `test/gamepad.mjs` loops `for (const craft of [0, 1])`.
  - Docs: `README.md` (says two aircraft), `PILOT.md`, `docs/VERIFICATION.md`.
- Full throttle is the natural afterburner trigger: every control scheme already reaches
  throttle 1 (W/S, mouse wheel, gamepad triggers, touch slider, `F`).
- Input path: `Controls` (`src/ui/input.ts`) turns keys, pointer, gamepad and touch into
  a `Command` (`src/simulation/flight.ts`: roll, pitch, yaw, power, throttle, brake).
  The stunt control adds an optional `stunt?: boolean` (default false) to `Command`
  and `neutral()`. There is no remapping system and none is added.
- Local environment: Node is **not** on `PATH`; a usable Node v24.18.0 with npm sits at
  `C:\Users\sal\.unsloth\node\`. `node_modules` is not installed yet (`npm ci` needed).
  Browser tests need Chromium (`npx playwright install chromium` or `CHROME_BIN`).
  Tests write to gitignored `verification/`; build writes gitignored `dist/` and
  `releases/`.

## Approaches considered

- **A. Real post-stall flight regime (chosen).** Add optional, data-driven aircraft
  capabilities (afterburner, high-alpha authority) to `FLEET` and extend `Flight.fly()`
  with a high-alpha mode. The cobra emerges from the physics: it is flown, not
  triggered, and related moves come free. Trade-off: the most careful work in the flight
  model and tuning, and it must be proven that Swift and Petrel are unchanged.
- **B. Scripted stunt key.** Normal fast jet plus one key playing a canned cobra.
  Cheap and reliable, but fake; "and so on" maneuvers would not exist. Rejected.
- **C. Arcade stunt jet.** Remove clamps and crank stats without a real post-stall
  regime. Less work, but the jet would feel floaty and odd at low speed rather than
  post-stall. Rejected.

## How it gets built (decided)

### Aircraft data and capabilities

- The jet is `FLEET[2]`: name **Kestrel J2**, type **Jet racer** (name and type are
  proposals the owner can change).
- New capabilities are optional data on the aircraft entry; planes that do not declare
  them take the existing code paths with identical results. Capability data covers:
  - afterburner thrust multiplier engaged near full throttle;
  - high-alpha authority: alpha ceiling around 90°+ (~1.6 rad), thrust vectoring,
    entry/exit thresholds;
  - display/tuning data as needed: airspeed gauge maximum (400 kt for the jet, 200 kt
    for the others), camera framing values.
- Twitchiness comes from aircraft stats (roll/pitch stiffness, bank limit ~85°, roll
  inertia) rather than new mechanisms where possible.
- `prefs.best` grows to `FLEET.length` slots. Old two-slot values must migrate by
  padding zeros under the existing `sunward.aster.v1` storage key (never lose a stored
  best time).

### Stunt control

- One new hold control arms high-alpha flight. Keyboard: **Shift** (either key) held;
  mouse steering uses the same Shift key. Gamepad: one spare hold button (the builder
  picks an unused button in the standard mapping, e.g. a stick click). Touch: a small
  hold **Stunt** button next to Brake in the touch layout.
- Holding it without a full-back pull at full power does nothing. Without it, full back
  at full power is an ordinary, fast climb — never a cobra.
- Add it to the controls help panel and `PILOT.md`; keep the touch layouts fitting small
  screens (the mobile check asserts visible controls stay in the viewport).

### Flight behaviour (targets; exact numbers are the builder's to tune)

- Hands-off cruise ≈ 200 kt (~103 m/s), stable at altitude like the other planes.
- Afterburner: at full throttle the jet's thrust is multiplied (~1.5–1.8×) for a
  noticeably higher top speed (~280 kt+), with visible, audible and HUD feedback.
- Twitchy: noticeably faster roll and pitch response than the Swift, higher bank and
  load limits, while still precise enough to fly the Channel Run gates.
- **Cobra / high-alpha mode:**
  - Entry: airborne, the stunt control held, strong full-back pitch input (about
    ≥ 0.85), afterburner near full throttle, and speed above a minimum enabling
    threshold.
  - While held: alpha target follows pitch input up to the high-alpha ceiling
    (~1.6 rad); the normal stall trigger and forced nose-down protection are suspended;
    high-alpha lift/drag is governed by the jet's capability data (the shared
    `coefficients()` normal-flight curve stays untouched, but the jet may supply its
    own post-stall lift/drag treatment so a 90° nose-up attitude does not still produce
    multi-g lift); thrust vectoring supplies nose-up control so the nose holds near
    vertical while the jet keeps moving forward on momentum and thrust.
  - Without the stunt control held, full back at full power must not enter high-alpha
    mode; it is a normal (energetic) climb.
  - Observable result: from level cruise at full throttle, pulling full back brings
    pitch attitude through at least ~75° within roughly 1.5 s, horizontal speed is
    still substantial, and altitude changes modestly (no runaway climb). Holding ~1–2 s
    bleeds speed visibly.
  - Exit: releasing pitch (below about 0.4) **or** speed dropping below a low
    threshold ends high-alpha mode; a short mandatory nose-drop recovery like the
    existing stall protection brings alpha back below stall; the pilot can re-enter
    after recovery. From release, the jet is back in normal, controllable, non-stall
    flight within about 4 s and does not crash by default.
  - Power-off pull must still stall like the other planes: the existing test (full pull
    with throttle 0 stalls exactly once and recovers within 8 s of adding power) must
    pass for the jet untouched.
  - Takeoff, climb and hands-off landing must pass the existing per-plane checks on all
    three airfields (South Cay is the shortest at 1,140 m), including the brake-stop
    before the runway end. Choose stall speed, thrust and braking so this holds.

### 3D model (`src/render/aircraft.ts`)

- Built procedurally with the existing helpers (`patch`, `Batch`, `canvasMap`,
  `finishCoat`) so shading and the economy material swap still work.
- Single-seat jet racer silhouette, roughly 9–10 m long: pointed nose, bubble canopy,
  swept low wings (~9 m span), swept tailplane, single swept vertical fin, tricycle
  gear, jet tailpipe. **No propeller, blades or prop disk.**
- Afterburner visual: an exhaust plume/glow (additive cone and/or sprite) that appears
  and flickers only while the jet's afterburner is on.
- Distinct livery from the white Swift and cream Petrel — proposal: vermilion/crimson
  body with cream stripe and dark navy trim.
- `Aircraft` must support prop-less aircraft; `update()` receives what it needs for the
  afterburner state and never spins a prop on the jet. Triangle budget in line with the
  existing planes (~10k), no per-frame allocations.

### Cockpit (`src/render/cockpit.ts`)

- Reuses the 3D cockpit scene; cloned wings match the jet's wing geometry and row skip.
- Panel reuses the five-dial layout: airspeed dial scale comes from aircraft data
  (400 kt for the jet), altimeter/heading/attitude/VSI unchanged; throttle bar plus an
  afterburner indicator lit while boost is active. Panel shows the jet's name.
- The pre-existing portrait-phone cockpit crop is out of scope, but nothing may make
  it worse.

### Camera, HUD, menu, sound

- Per-craft constants in `view.ts` (menu framing distance, chase distance) become
  per-aircraft data or a small render table so the larger, faster jet is framed well.
- HUD: existing numbers work automatically; add afterburner feedback (e.g. a boost
  tag/indicator by the throttle). Menu description keeps using `p.type` and cruise
  speed. Craft stepper cycles through all three planes; per-craft best time works after
  prefs migration.
- Controls/help screens keep their current keys (no new binding). `PILOT.md` gains a
  short jet section: full throttle = afterburner; pull full back at full power to hold
  the nose up (cobra), release to recover.
- Sound: a jet engine profile on the existing synth graph (different tone, e.g.
  turbine whine) plus an afterburner roar layer when boost is on; parameterized per
  aircraft; no audio files.

### Tests and docs

- Make the existing spec pass with the jet included in the `FLEET` loop; extend the
  fuzz loop to cover all aircraft.
- New simulation tests: cobra entry/exit sequence with the stunt flag set (pitch
  reaches ≥ ~75°, alpha beyond stall, still airborne; release recovers to normal
  flight without crashing); full pull at full power *without* stunt does not enter
  high-alpha mode; afterburner gives a higher steady speed than dry power; power-off
  full pull still stalls.
- Browser tests: craft selection reaches 3 planes; takeoff/landing loop covers the jet
  (or at least selection + takeoff/landing where fast enough); update any hard-coded
  "2 aircraft" expectations (`browser.mjs`, `gamepad.mjs`, screenshot scripts).
- Docs: `README.md` roster sentence, `PILOT.md` jet section, relevant notes in
  `docs/VERIFICATION.md` (do not invent new evidence numbers). No new dependencies.

## Left to the builder

- Exact aerodynamic numbers (mass, area, power/thrust, cd0, induced, stall alpha,
  cruise, boost multiplier, high-alpha thresholds, spring rates) within the targets
  above, verified by the tests.
- Exact visual proportions, livery palette and afterburner effect implementation.
- Exact sound parameters.
- How to represent capability fields in `FLEET` (nested object vs flat optional fields)
  and how to generalize the per-craft branches (prefer data-driven over growing ternary
  chains; keep the diff clean and minimal but do not over-refactor existing planes).
- Which spare gamepad button arms stunt, the touch Stunt button's placement and
  styling, the layout of the afterburner indicator in HUD/cockpit, and whether to add
  screenshots.

## Risks and watch-outs

- Tuning the jet so the existing per-plane tests pass can be fiddly: hands-off cruise
  ±0.5 m and ±0.9 m/s, roll test bank/load thresholds, power-off stall-and-recover,
  landing on and stopping within South Cay's 1,140 m. Start with stall speed close to
  the Swift's and strong thrust/brakes.
- High-alpha mode must interact cleanly with existing stall timers, `stallCount` and
  `protection`; the power-off pull test is the guard against breaking normal stalling.
- Growing `prefs.best` changes a persisted value; migrate without losing old times.
- `FLEET as const` typing may need care so optional capability objects typecheck
  cleanly.
- Performance: one extra ~10k-triangle aircraft at boot is fine; keep the afterburner
  effect cheap; economy mode must still work for the jet.
- The new stunt binding must not collide with existing inputs or browser shortcuts,
  and the touch Stunt button must fit the small-screen layouts without overflow
  (`test/mobile.mjs` checks visible controls stay in the viewport).
- Validation environment: use `C:\Users\sal\.unsloth\node\` (v24.18.0 + npm) since Node
  is not on PATH; `npm ci` before tests; browser tests need Chromium.

## Definition of done

- [ ] Menu cycles three aircraft; Kestrel J2 selectable; per-aircraft best time persists
      and old best times survive migration.
- [ ] Jet feels fast and twitchy; afterburner at full throttle gives visible, audible
      and HUD feedback; the cobra is armed by the hold-to-stunt control and can be
      flown with keyboard, mouse, gamepad and touch; climbing at full power without it
      stays a normal climb.
- [ ] Swift and Petrel outcomes are unchanged; existing simulation tests pass unmodified.
- [ ] Jet passes per-plane takeoff/landing/climb checks on all three airfields; new
      cobra and afterburner tests pass; typecheck and build pass.
- [ ] Jet model (no propeller, afterburner flame), cockpit, sound, camera framing and
      menu text are done; docs updated; no new dependencies.
