# Halcyon H1 stabilizer, coordinated turns and manual mode (2026-12-28)

Follow-up to `2026-12-28-powered-flight-suit-design.md`. Responds to two
pilot reports: normal assisted flight is much better, "turning can feel rough",
and "I want to improve it further" plus a request to switch the built-in
stabilizer off.

## Goals

- Turns should feel like flying, not skidding: the suit should carve a banked
  turn whose path follows the nose, and should settle straight when yaw is
  released.
- Strafe and lateral stops should be gentle: no large bank slams or long skids.
- The stabilizer stays on by default and gains an anti-tumble recovery guard
  that rights the suit if it is ever knocked outside its normal envelope.
- The stabilizer can be switched off in flight (Z / D-pad Down / touch STAB)
  for a raw manual thruster-suit, and switched back on to hand control to the
  assist.

## Turning and lateral control (stabilizer on)

- Yaw now rotates the heading frame the assist flies in. When the suit is
  actually flying (not hovering, braking or free-falling), the heading rate is
  capped by the lateral thrust available:
  `yawRate = yawIn * YAW_RATE * min(1, V_TURN / hsp)` with `A_LAT = 18 m/s²`,
  `YAW_RATE = 1.6 rad/s`, `V_TURN = A_LAT / YAW_RATE ≈ 11.25 m/s`. At 30 m/s
  the nose swings at ~0.6 rad/s instead of 1.6 rad/s, so it cannot outrun the
  velocity vector. Hover yaw, brake and free-fall keep the full in-place rate.
- Horizontal velocity is controlled in the heading frame: forward speed error
  along the nose (`K_F = 3.2 /s`) and lateral error to the right
  (`K_R = 2.2 /s`; `K_HOLD = 2.6 /s` for stop/hold). Strafing is capped at
  `A_STRAFE = 6 m/s²` (target `V_STRAFE = 24 m/s`); yawing unlocks the full
  `A_LAT = 18 m/s²` for turn tracking. Previously world-axis component clamps
  caused the course to lag the nose by up to 118° during a fast yaw and skid
  for seconds.
- The rate controller receives the heading frame's rotation as feed-forward
  (`q⁻¹ · (0, −yawRate, 0)`), so the body tracks the turning target without a
  steady lag. The allocator's yaw-torque weight now matches pitch (8.0 instead
  of 1.5), which cut hover-yaw body lag from ~20° to under 8° and gives yaw
  tracking real authority; the allocator residual/KKT tests still pass.
- Normal-flight attitude points the lifters along the demanded force, but the
  horizontal part of that demand is capped to the allowed lean for the current
  speed (`TILT_LOW = 0.98 rad` at low speed, `TILT_CRUISE = 1.27 rad` at cruise;
  full `TILT_MAX = 1.535 rad` only while boosting; precision mode scales it
  down near the ground). Capping the force (not just the angle) keeps the
  demanded vertical thrust intact, so a hard lateral stop or a wild re-engage
  cannot tip the suit near-horizontal with starved lifters. This replaced the
  old "scale the angles to max tilt" rule that let tiny vertical thrust produce
  huge bank angles and a bank limit cycle.
- Braking keeps its dedicated streamlined attitude from the acceleration
  command. Idle free-fall keeps the reduced attitude-stabiliser-only branch.

Measured (simulation suite): a 1.5 s yaw at 42 m/s turns 39.7° with at most
11.0° course lag and 56.7° peak bank; at 72 m/s it turns 21.8° with 5.4° lag.
Course returns to within 0.2° of the nose 1.5 s after release and bank settles
to 2.9°. Left and right turns are mirror-symmetric (39.72° / 56.75° bank both
ways). Hover yaw still turns ~137° in 1.5 s. A strafe pulse peaks at 32° bank
and settles after release with 32° peak bank, 12.3 m total drift and 1.94 rad/s
peak body rate.

## Anti-tumble recovery guard (stabilizer on)

- Trips when body rate exceeds `GUARD_RATE = 2.6 rad/s` or tilt from upright
  exceeds `GUARD_TILT = 1.72 rad` (~98.5°) in flight. Normal assisted flying
  never reaches these limits (tilt cap ≤ 88°, rate command ≤ 1.9 rad/s).
- While active (`suit.stabilizerRecovering = true`, HUD chip `STAB RECOVER`,
  notice "Stabilizer recovering · Hands off"): the guard ignores pilot
  attitude demands, stops horizontal drift (`−3.4 /s`) and descent
  (`−4.6 /s`), levels the body upright with stiffer gains (attitude 4.5,
  rate 11, rate cap 3.2 rad/s), and blocks Boost. Any stick input is
  overridden until recovery finishes.
- Releases after tilt < 0.52 rad (~30°) and rate < 0.45 rad/s continuously for
  0.12 s; the normal assist then resumes from the recovered state with a fresh
  hover anchor.
- Resets on landing/ground contact.
- Measured: an injected 127° tilt with 5.96 rad/s spin is righted in 1.85 s
  (221 guard ticks), settles to a < 2° hover within 8 s, losing 9.3 m of
  altitude; 60 s of chaotic stick banging stays below 1.95 rad/s and 68.7°
  tilt and never needs the guard.

## Manual mode (stabilizer off)

- Toggle in flight. `SuitFlight.setStabilizer(on)` / `toggleStabilizer()`;
  `SuitTelemetry.stabilizer` and `.stabilizerRecovering` report state.
- `yaw` frame is left untouched while off; the body's own quaternion carries
  heading. Switching back on adopts the body's horizontal nose direction
  (`atan2(fwd.x, −fwd.z)` when > 0.2) and anchors hover at the current spot
  and altitude, so the assist levels and holds from wherever the pilot is.
- Stick commands body angular rates directly through a rate loop with rate
  damping when centred (`MANUAL_RATE_K = 9`): pitch 1.8 rad/s, roll 2.2 rad/s,
  yaw 1.4 rad/s. No auto-level, no hover hold, no brake assistance.
- The climb stick is the main-engine throttle along body +y: 0 at neutral/below
  (engine off, `idle` true), `MANUAL_THRUST = 2800 N` at full climb
  (≈2.6 g gross, 12.5 m/s climb speed after 1 s), ×`MANUAL_BOOST = 3` with
  Boost held and throttle above 0.15 (`boosting` telemetry, capacitor rules
  unchanged). Gravity, drag, gyroscopic coupling, ground effect and spread
  aero still apply; only the assist is off.
- On reset the stabilizer always starts on.
- Measured: neutral manual falls with no auto-level (attitude held within 3°
  over 2 s); tilt holds on release after a rate command; 1 s full throttle
  reaches 12.5 m/s climb; re-enabling from a 69° tilted manual state levels,
  stops and returns to hover; toggling is tick-deterministic across 30/60/120
  Hz.

## Controls and HUD

- Keyboard: **Z** toggles (inside flight, suit only).
- Gamepad: **D-pad Down** in flight (suit only); still mode selection in menu.
- Touch: small **STAB** button above Boost, clear of the ALT slider, Boost,
  Brake and stick on 320×568, 667×375 and 852×393. Tap toggles; the button
  turns amber when off.
- HUD chip in the substats row: `STAB ON` (default), `STAB OFF` (manual),
  `STAB RECOVER` (guard active), with the touch button matching. Free-fall
  notice only appears with the stabilizer on (in manual, low throttle is normal
  coasting). Toggle notices: "Stabilizer off · Manual control" /
  "Stabilizer on · Assisted flight".
- Help panel (all three input tabs), PILOT.md, README.md updated.
- QA telemetry adds `suit.stabilizer`, `suit.stabilizerRecovering`,
  `suit.assist === 'manual'`, and top-level `tilt` (radians).

## High-speed wobble fix (follow-up)

**Symptom.** At cruise and boost speeds (roughly 100 m/s and above) the suit
rocked and skidded after small inputs: a 0.5 rad/s roll impulse at 150 m/s took
several seconds to die and then re-grew; a 0.4 s yaw pulse left the bank
ringing through 15 sign reversals over 8 s; a steady high-speed turn chattered
in bank, and releasing yaw at Mach ~0.9 made the bank jump 6° → 25° → 10°.

**Root cause.** In normal flight the attitude target (`lean`, `bank`) was
computed from the thrust force demand `F = m(aDes − g) − drag(current body
attitude)`. Because pose drag grows with speed², this closed an algebraic
feedback loop from the body's current attitude back into the commanded
attitude. The map from a candidate bank to the bank it asks for has slope
−2.7 at 150 m/s and −37 at Mach 1.2 boost, so the tracking loop became
underdamped (and any post-boost trim solver starting from upright diverges).
The brake branch already avoided this by aiming from `aDes`; normal flight
did not.

**Fix (`SuitFlight.trimTarget` + Newton trim).** In normal flight the attitude
is now the self-consistent trim `(lean, bank) = G(lean, bank)`, where `G`
evaluates drag at the candidate commanded attitude (`aeroForce` accepts any
orientation), clamps force to the available authority and tilt limit, and
decomposes `F = m(aDes − g) − drag(candidate)` in the heading frame. A damped
2-D Newton solver (finite-difference Jacobian, ≤ 5 iterations, 0.6 rad step
limit, warm-started from the body's current attitude so it follows the local
trim root at Mach 1) finds the root, and the final evaluation leaves the force
demand consistent with the commanded attitude. The target then depends only on
velocity, demand and yaw — not on the instantaneous attitude perturbation — so
the drag loop is broken while the full drag-compensation lean is kept.

**Measured.**
- 150 m/s roll impulse (0.5 rad/s): residual |ωz| after 1.25 s dropped from
  ~0.05–0.06 rad/s growing again to ≤ 0.019 rad/s (≤ 0.0004 after 2 s), bank
  residual ≤ 0.19°, one clean damped return.
- 150 m/s yaw pulse (0.4 s) then release: from 15 bank sign reversals over 8 s
  and ~0.5° sustained rocking to 0 reversals, settling within ~2 s; residual
  bank ≤ 0.002° and ω ≤ 0.001 rad/s in the last second. Peak rate 0.89 rad/s
  and bank 13.5° on release.
- Boost turn at 240–285 m/s and release at ~290–318 m/s: bank eases monotonically
  (peak 8.8°), release max rate 0.24 rad/s, bank settles to ~1° by 318 m/s
  (Mach 0.96); trim solver residual ≤ 0.03° throughout.
- Existing turn/strafe/guard/cruise/boost metrics are unchanged within noise
  (e.g. 42 m/s turn 39.65°, 11.0° lag, 56.8° bank; hover drift 0.0002 m;
  allocator residual 0.0033).

## Iron Man climb (follow-up)

**Request.** "Takes too long to gain altitude; I want to feel like Iron Man."
The assisted vertical channel previously topped out at `V_CLIMB = 9 m/s` with
an `A_UP = 8 m/s²` acceleration cap (0.8 g net, ~10 m in the first 2 s), and a
full lift-off stayed capped by `F_CAP_DRY = 3200 N`.

**Change.**
- `A_UP = 26 m/s²` (2.65 g net, ~3.65 g gross on the boosters at the start of
  a climb), `V_CLIMB = 24 m/s` at full climb demand, and `F_CAP_DRY = 5200 N`
  so the vertical demand is not clipped before the thrusters can deliver it.
  The rate gain (`3.2 /s`) and input smoothing stay as before.
- Neutral altitude hold follows the apex while still rising after a climb
  release (`altAnchor` tracks `pos.y` when `vy > 0`), so releasing full climb
  coasts to a stop and holds the higher altitude instead of bobbing back down
  to the release point. Downward arrest remains `A_DOWN = 7.5 m/s²` (a lower
  cap there avoids a vertical-flow drag/attitude coupling above ~10 m/s
  vertical; `-G` was tried and rejected after it produced a growing nose-up
  transient after fast climb release).
- Low-altitude auto-flare keeps its own `A_FLARE = 9.6 m/s²` cap instead of
  scaling with `A_UP`, so landing behaviour is unchanged. Powered sink stays
  `V_SINK = 4.2 m/s` at `A_DOWN = 7.5 m/s²`.
- Ground lift-off, hover, precision landing, brakes, cruise and Boost are
  otherwise unchanged.

**Measured.**
- From hover, full climb: 11.5 m/s after 0.5 s, 21.6 m/s and +11.3 m after 1 s,
  +34.7 m after 2 s, 24.0 m/s steady, 100 m in 4.73 s, peak 3.65 g.
  (Before: 9 m/s cap, ~10 m in 2 s.)
- Release after 2 s of full climb: coasts 38.6 m to its apex in ~3.2 s, holds
  the new altitude with vertical speed 0.00002 m/s (no bob back down).
- Ground start: lift-off at ~0.2 s, +9.3 m at 1 s, +32.4 m at 2 s.
- Free-fall recovery from terminal velocity: 14.04 s → 4.35 s; releasing full
  sink recovers in 1.62 s (was 5.13 s); low-altitude pull-up keeps 25.5 m
  clearance (was 20.4 m).
- Landing rates unchanged (powered sink lands at ~0.56 m/s); hover drift
  0.0002 m; all turn, high-speed, guard, chaos, fuzz and determinism checks
  unchanged.

## Tests

- `test/suit.spec.ts`: new sections for coordinated turns (lag, bank, rate,
  saturation, release, left/right mirror), hover yaw, strafe feel, guard
  recovery, 60 s assisted chaos, manual mode (fall, tilt hold, throttle,
  rates, boost gating, re-engage from yawed and tilted states, reset),
  toggle determinism across frame rates, high-speed stability (roll
  impulse decay at 150 m/s, yaw pulse release crossing/settle bounds, and a
  Mach ~0.96 boost turn/release), and Iron Man climb (punch at 0.5 s, altitude
  and speed at 1 s, peak g-load, time to 100 m, apex hold on release). Existing
  hover/cruise/boost/brake/landing/glide/fuzz thresholds remain and pass
  (123.6k ticks, hover drift 0.0002 m, allocator worst residual 0.0033).
- `test/suit.mjs`: real keyboard Z toggle (chip STAB OFF/ON, notice, manual
  pitch rate and attitude hold, re-engage to hover), touch STAB layout and tap
  on/off, plus existing suite.
- `test/gamepad.mjs`: D-pad Down toggles the suit stabilizer off/on before the
  suit Channel Run.
