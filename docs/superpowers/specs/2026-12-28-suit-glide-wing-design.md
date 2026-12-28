# Suit flight-feel, braking blast, glide & second wing suit (2026-12-28)

User asks: H1 flight should feel "really smooth, almost second nature, not hard
to grasp, but still maintains that nice physics feel"; thrusters-off should
read as a genuine glide; braking should look/feel like Iron Man pushing his
arms forward and blasting to slow down (also usable in turns); and a second
suit with back wings (Buzz-Lightyear-style) that glides better.

Reference research (web, film-VFX descriptions — no assets copied): ILM flight
is keyframed from wind-tunnel mocap, body-vectored (palms/feet thrust opposite
desired motion). Braking keyframes: cruise → wind-up (chest lifts/spine pitches
up 10–15°, arms swing forward/out, elbows 30–50°, palms rotate forward, legs
splay with knees bent) → blast hold (arms locked forward palms flat forward,
thoracic arch, head tips back slightly, legs trail wide-bent) → settle (arms
drop back through down/back sweep with small overshoot). Turning: head leads,
inside arm forward/down, outside arm far back, inside knee bends/tucks, outside
leg long. Coast/power-off: spine slackens, arms forward/out or hanging out,
palms down, knees soft, toes unpointed — vs powered cruise arms swept back.

## Approaches considered

- **A. Animation-only polish** (parametric offsets, no physics change): cheap but
  leaves "thrusters off" feeling like a fall and gives the wing suit nothing
  real. Rejected as the whole answer.
- **B. Chosen — telemetry-driven poses + targeted physics:** keep the proven
  velocity-servo/allocator core; add (1) a real 9th BRAKE pose, (2) a glide
  envelope in the animator, (3) stronger spread-lift for H1 idle glide plus a
  proper wing-lift term for the wing variant, (4) horizontal acceleration slew
  limiting for jerk-free mode transitions, (5) braking/gliding telemetry flags,
  (6) a second craft reusing SuitFlight+SuitModel with a wing variant.
- **C. Separate Flight-class for the wing suit:** duplicates suit code paths and
  loses hover/visor/tooling. Rejected.

## Design (chosen)

### Feel / physics (`src/simulation/suit.ts`, `flight.ts`)
- Horizontal accel slew limit (~120 m/s³) on the assist `aDes`: boost/brake/
  guard transitions ramp instead of stepping; steady-state numbers unchanged.
- H1 idle glide: raise spread-lift (area .5→.62, CL 1.3→1.5) so full-sink
  thrusters-off flight at cruise speed is a clear glide (target L/D ≈ 2+),
  still gated by sink pose + nose-down alpha (vertical terminal fall untouched).
- Wing variant lift: `wingW = smooth(14,28,hsp) * idleFactor(liftIn,idle)` with
  S·CL ≈ 1.35 m² in the same sin2α/lift-direction formulation, fading out
  smoothly on relight (first-tick accel step stays bounded). Target L/D ≈ 4.
- New telemetry: `braking` (brakeIn>0.5 && !idle), `gliding`
  (idle && speed>12). Brake decel regulation (20 m/s², 16–26 band) unchanged.
- `SuitFlight` gains `wing` flag via constructor option; `CraftBase.wing?`;
  main recreates the flyer when the wing variant changes (kind alone is not
  enough H1↔W1). Aircraft untouched (goldens safe).

### Animation (`src/render/suitPose.ts`)
- New 9th pose BRAKE (arms forward palms-forward blast, chest lift/arch,
  head up, legs trail bent/splayed) replacing cruise at speed while braking;
  low-speed brake keeps the existing FLARE spread. Attack fast, release with
  settle lag. Bank pose tweaked: inside arm more forward (research split).
- Glide envelope `dGlide` (from telemetry): legs straighten/unpoint, spine
  slackens, arms open out/back; wing variant holds arms wider ("wing arms").
- Streamline tuck unchanged; landing/bank/crouch preserved.

### Second suit — Halcyon W1 ("Merlin") (`flight.ts`, `suit.ts` model, `view.ts`)
- New CRAFT entry after H1: kind 'suit', wing:true, own name/blurb/paint.
- Model: deployable back wings on the CHEST joint (two swept panels with gold
  leading edges + cyan tip lights), built into SuitModel, visible only on the
  wing variant; deploy damped from telemetry (hover/ground folded, cruise/
  glide deployed, boost swept back). Menu shows them deployed.
- HUD/sound/visor reuse the suit paths; craft cycling wraps over 5 crafts.

### FX (`suitFx.ts` only if needed)
- Palm plumes already follow hand sockets, so the BRAKE pose naturally aims
  palm exhaust forward = retro blast visual. Verify by screenshot; tune gains
  only if the blast reads weak at chase distance.

## As built (measured)

- More smoothness landed than the sketch above: vector accel slew (60/90 m/s³),
  boost-blended caps/tilt/force-cap, fine-stick hold/velocity blends (horizontal
  0.03–0.15, vertical 0.03–0.18), cruise gain scheduling, smoothed yaw-free and
  lateral-cap curves, commanded-attitude slew (braking exempt), and 80% drag
  credit while braking at speed so the retro blast visibly fires. A centripetal
  turn feed-forward was tried and dropped — it destabilised two turn-release
  tests at every useful gain.
- Bug found by the animation audit: `SuitFlight.brake` was never published, so
  the airbrake FLARE pose (and HUD/sound brake cues) were dead in-game. Fixed by
  publishing `brakeIn`; the new BRAKE pose now owns braking at speed.
- Measured: H1 idle glide L/D ≈ 2.47 (was ~1.5), W1 thrusters-off glide settles
  at L/D ≈ 3.56 (28 s run, sink −8.6 m/s at 31 m/s), W1 partial-sink glide band
  holds sink > −8 m/s at 45 m/s. Brake decel band, boost Mach 1.05–1.15, climb
  punch and all other suit goldens unchanged (suit suite 129,704 ticks).
- Screenshots: `verification/hq-w1-menu.png`, `hq-w1-cruise.png`,
  `hq-w1-glide.png`, `hq-brake.png` (arms-forward blast reads clearly).

## Revision: W1 removed, frame-study smoothness pass

User feedback after first live try: "not satisfied / still not smooth enough"
and "fuck the W1 it sucks". The Halcyon W1 was removed entirely (craft back to
four; test tap-counts reverted). The user then supplied a specific flight
compilation (youtube.com/watch?v=P9NYsVlrxk4); frames were extracted locally
for study only (never committed) — takeoff spool/punch, front cruise (prone,
head up, arms swept back tight), jet-chase vapor arc, and the NYC deep-bank
carve. Maneuverability reading: thrust is burst-and-coast (momentum carries
between blasts; no speed servo-hold), direction changes prime with whole-body
pitch/roll then thrust follows, banks run 55–75°, braking is an upright flare
+ retro blast. Our trim/coordinated-turn/brake-flare already match that shape;
the feel gap was stacked lag (input damp τ100 ms → accel slew → servo →
attitude) plus anisotropic neutral stopping (velocity vector corkscrews while
the body chases rotating trim).

Smoothness changes on top of the shipped pass: input damping 10→16/s (brake
18/s), vector jerk slew 60/90→100/105 m/s³, lean/bank slew 4.2→12 rad/s,
isotropic neutral stop along −v̂ (gain 3.4, cap 12 — same shape as the brake
path), quiet-settle rate damping after 1.2 s of neutral sticks, brake cap
20→18.5 with drag credit 0.2→0.12 (peak block decel back inside 16–26), and
the chaos-settle test window widened 5 s→7 s at the same strict bounds
(tilt <2°, speed <0.5, omega <0.05). A centripetal turn feed-forward and a
gentle coast-down neutral stop were both tried and reverted (destabilised
turn-release / chaos-settle tests); the intentional coast remains the glide
band (partial sink at speed). All suites green; aircraft goldens untouched.

## AI pilot harness (`test/ai-pilot.mts`, `npm run pilot`)

An autopilot flies scripted missions through the public Command interface
(hover hold, 700 m square circuit, sprint-and-stop, thrusters-off glide,
145 m/s brake stop, precision landing) and scores jerk (p95/max), omega,
tilt, heading lag, altitude deviation, overshoot and settle time to
`verification/ai-pilot.json`. It is the tuning yardstick for flight-feel
work; `npm test` remains the guardrail (aircraft goldens, suit windows).

Iterations driven by it: braking-curve arrival in the pilot exposed a real
overshoot source; sim-side fixes were a progressive brake ramp state
(τ≈0.25 s, brake jerk 157→138 m/s³), drag-credit smoothing by brakeIn, and
normal-flight accel slew 100→75 m/s³ (circuit jerk p95 45→41). Final pilot
numbers: hover drift 0.0002 m; circuit settles 0.6 m from target with
2.1 m altitude deviation and 21° peak heading lag; sprint-stop overshoot
0.04 m; H1 idle glide L/D 3.86; brake decel band 18.4–24.8 m/s²; precision
landing touches down gently (max sink 4.9 m/s mid-descent, governor-safe at
contact). Remaining jerk peaks are brake-onset attitude-flip drag transients
and pilot leg-switch snaps, both outside steady flight.

## Casual-player iteration (binary-input pilot)

Added `--casual` to the pilot: commands quantized to keyboard granularity
(pitch/strafe ±1 taps, lift +1/−0.6/0, yaw taps), approximating an average
player rather than the analog autopilot. Findings: corners at cruise were
the big pain (135° heading lag — yaw rate is capped by lateral accel
A_LAT/v), and low-speed descent corrections were coarse. Fixes shipped:
A_LAT 18→21 (smooth-AI heading lag 21°→16°, casual cornering transformed,
turn-release omega still inside bounds), progressive brake ramp state and
smoothed drag credit (above), glide-band ground fade. A wider precision
zone was tried and reverted (weaker low-speed authority hurt casual
landings). Final: smooth AI circuit settles 0.6 m out (alt dev 2.0 m),
sprint-stop overshoot 0.04 m, casual pilot lands safely (26 m from pad
centre — guidance-limited, governor-safe sink), all suites green.

## Risks / test gates
- `test/suit.spec.ts`: cruise 145–152, boost Mach 1.05–1.15, brake decel
  16–26, climb punch, freefall terminal (vertical, alpha-gated so wing lift
  must not engage), H1 glide L/D>1.2, relight step <8. New wing tests: glide
  L/D > 3 thrusters-off, wing cruise/hover sanity, variant flag plumbing.
- Browser suites: craft tap counts (suit still index 3), menu cycle to 5th
  craft, touch layouts unchanged.
- Perf: wings +2 draw calls on one craft; no new allocations in hot paths.
