# Skyfly verification

The [playable game](https://salvatorep888.github.io/skyfly/) is built from the root entry point. The original Sunward code remains under `src/` and has a separate build. These results describe the Skyfly rebuild.

## Reproduce

```sh
npm ci
npm run check
npm run measure
npx playwright install chromium
npm run playtest
```

Use `CHROME_BIN` to select a system Chromium installation. To reproduce the software path on Linux, run `CHROME_BIN=/usr/bin/chromium SWIFT_SHADER=1 npm run playtest`.

The recorded environment used Node 24.22.3, npm 11.19.1, TypeScript 5.9.3, Vite 7.3.8, Three.js 0.180.0, Rapier 0.12.0, Playwright 1.66.1 and Chromium 156.0.8078.79. The standalone game and `dist/index.html` matched byte for byte at 7,604,026 bytes. The local SHA-256 digest was `5e5a4be36b184f88ce875b4524a94a7549446fcecb2e32ab7b89c60462216bf0`.

## Simulation and animation

All 104 tests passed across the [weight and reach suite](../test/skyfly/weight.spec.ts), [simulation suite](../test/skyfly/flight.spec.ts), [Momentum suite](../test/skyfly/momentum.spec.ts), [Acro suite](../test/skyfly/acro.spec.ts), [instant replay suite](../test/skyfly/take.spec.ts), [input suite](../test/skyfly/taps.spec.ts) and [controller suite](../test/skyfly/pad.spec.ts). The original Sunward flight and suit suites and the TypeScript check also passed.

- In Acro, each pilot holds a quarter roll, thrusts along the rotated up axis, saves and restores an inverted run, carries velocity through a right turn and yaws while pointing vertically. The tests check the body and camera on the way out of the maneuver and the brake command that restores level hover.
- Both pilots can cancel a launch from the ground, push forward along the roof or brake before reaching hover. The camera switches to chase in about 0.28 seconds of the first flight command. A full orbit sampled every half degree cleared the street. The same test checks the lens against a building and the ground.
- Keyboard taps, stick flicks, boost and roll presses that begin and end between animation frames reach physics for the measured hold duration, bounded by the current frame. Cancellation, focus loss and sampled holds do not repeat an impulse.
- The replay holds 961 poses at 120 Hz, spanning eight seconds. Tests check the oldest and latest samples after wrapping, backward and out-of-range seeks, the end of playback, event order, joint positions, scarf positions and the untouched live pilot.
- Both pilots can coast while looking back, push sideways, retain speed on a downshift, brake deliberately and restart in motion. Tests also check an inverted handling change, chained rolls, flight beyond the assisted limits and continuous head, torso and camera angles during forward and backward loops.
- The 240 ms launch anticipation checks planted feet, hip compression, hammer lift and interrupted launch. Direct strikes against a wall at initial speeds of 47, 450 and 2680 m/s exercise the change from forward flight to an articulated tumble on contact. Glancing and impact absorption settings are checked separately.
- Walking, sprinting, jumping, launch framing, both boot meshes, aiming the palms, banking through a reversal, braking and returning to hover.
- Airbrakes on the back and calves, asymmetric deployment in both turns, spring return during shutdown and braking after a sudden change in heading.
- A new shutdown test releases each pilot in three extended poses at the base of a wall. It checks peak speed, hip movement per tick and the distance between connected joints. When the powered pose overlaps a solid, the solver now starts with the whole rig shifted clear. The visual correction blends in over 120 ms.
- Dhor loses power at five points in the idle animation on the Midtown roof and on Park Avenue. For 390 ticks after each fall begins, the test checks that the collar and both scarf tails clear the ground even at maximum fabric width and ripple. Each of the 16 links per tail keeps its length as the cloth settles.
- Dhor's hammer leads the body into a turn. A wall strike at six points in the animation checks that a trapped hammer cannot throw the elbow out of joint. The tests also cover the grip, the hammer head striking a roof, the two scarf tails keeping their length during a roll and a shutdown, and restoring hammer pull on a retry.
- Projecting the current velocity through obstacles, distinguishing close passes from hard impacts and braking after a bridge warning. The warning uses a straight sweep and approximates a tumbling suit with the powered collision shape.
- Cutting power at speed, staying off through an impact, interrupting a restart, releasing a held climb, hitting a roof and falling over its edge, and slowing more when broadside to the air.
- Passing above and below a bridge, reaching the waterline, bouncing off a shallow strike, remaining unpowered after falling into the river, maintaining spray rate at different refresh rates and keeping separate wakes apart.
- Sweeping through a thin spire at high speed, leaving a wall, recovering inside geometry, climbing toward the powered ceiling, coasting beyond it and descending through thicker air.
- Displaying a reduced-motion dive at three update rates and keeping supports beneath distant tower tops.

### How the pilots change direction

[The same test](../test/skyfly/reversal.ts) ran on [240b521](https://github.com/SalvatoreP888/skyfly/commit/240b521) and the current simulation. At 940 m world height in Street mode, start level and hold forward for 260 ticks. Add right for 48 ticks, then swap right for left for 72 ticks without releasing forward. The clock below starts at the switch. One tick is about 8.33 ms.

| Measured event | [Before](evidence/skyfly-weight-240b521.json) | [Current](evidence/skyfly-weight.json) |
| --- | ---: | ---: |
| Atlas's chest turns left | 317 ms | 158 ms |
| Atlas's hips turn left | 325 ms | 275 ms |
| Atlas's peak yaw difference between chest and hips | 0.64° | 10.22° |
| Dhor's hammer crosses left | 550 ms | 158 ms |
| Dhor starts moving left | 242 ms | 275 ms |
| Dhor's hips turn left | 417 ms | 375 ms |
| Total lateral travel between hammer extremes | 1.03 m | 1.94 m |
| Dhor's elbow flexion, minimum to maximum | Fixed at 10.15° | 7.45° to 53.93° |

Body angles use the projected direction of each segment's long axis. The hammer crossing uses the center of the head relative to the pilot's moving collision center. The velocity crossing is the first tick with a negative lateral velocity. The wrist in the earlier build stayed to the right of the centerline throughout the 600 ms window. It now crosses at 333 ms.

The open-air camera test projects all eight corners of the hammer's collision box every tick during a diagonal reversal, a lateral burst and a rolling climb. It checks five aspect ratios with reduced motion on and off. The standard chase camera eases back and shifts slightly as the hammer nears the edge. Reduced motion reserves extra space based on screen shape. Neither response changes the aim, thrust or flight path. When a wall blocks the camera, collision clearance takes priority.

Instant replay has a separate camera. Before playback, it checks the recorded hands, boots, helmet and hammer against the screen edges. The automatic shot starts pulling back ahead of a wide swing. With reduced motion, it chooses one distance for the whole clip. Tests check that the camera returns to the same shot after a seek and preserves the original playback tick, including any fractional time before the next sound.

A separate [open-air check](evidence/skyfly-replay.csv) sampled 620 ticks from each of ten maneuvers per pilot. It covered reversals, lateral bursts, a shutdown and restart, a rolling climb, vertical thrust, a braking hover, barrel rolls, loops, sharp yaw changes and a mixed turn. Each recording ran in both camera modes at six sizes (1280 × 720, 1024 × 1024, 810 × 1080, 390 × 844, 360 × 900 and 320 × 568). A sample counted as cropped if a joint pivot or any corner of the hammer box projected outside the screen. Of 148,800 samples, 14,707 were cropped with the [earlier replay camera](https://github.com/SalvatoreP888/skyfly/commit/390db58) and zero with the new one. The peak columns give the furthest horizontal or vertical projection from the screen center, with 1 at the edge. The check excludes manual zoom, walls and overlay controls.

Run `npm run measure` for the current timing. Run `npm run record -- weight` for two live turns and four replays. The clip uses Downtown, a slightly different input duration and the normal chase camera before each replay. The replay uses the recorded poses, force cues and hammer light trail. The capture script sets the camera angles and adds captions.

These stills pair the old and new builds at the same instant in the Downtown run. Hold W, press D, then switch from D to A. Atlas is 167 ms into the reversal. Dhor is 208 ms in. Notice which side of his helmet the hammer is on.

| Atlas | Dhor |
| --- | --- |
| ![Atlas leads the turn with his chest and extends his right arm.](atlas-turn.jpg) | ![The hammer crosses to the left while Dhor’s legs are still tracking the earlier turn.](dhor-turn.jpg) |

### Turning under thrust

[Compare the three controllers](evidence/skyfly-handling.json) after a 90° turn at full thrust. [The research notes](SKYFLY_RESEARCH.md#turning-under-thrust) give the starting conditions and the results for both pilots.

The [paired capture](turn.jpg) shows Atlas making a continuous turn with the same keyboard inputs in Momentum and Acro. From the Midtown roof, hold W, add Right Arrow at 1.75 seconds and release Right Arrow at 2.67 seconds. Keep W held until 5.17 seconds and then brake. The screenshot is tick 590, about 4.92 seconds into each flight. The recorded heading is 91.8° in both runs, and the ground tracks are 136.87 m apart. The maps are part of the recording. Reproduce the clip with `npm run record -- turn`.

### Partial thrust

Start in Momentum at 810 m world height, fly straight at full Street thrust for three seconds, then turn the aim 90° right in a single tick. Set the forward input to the percentage below for half a second. The table gives the velocity along the initial course. Higher values mean the pilot carried more of the original motion through the turn.

| Thrust during turn | Atlas before | Atlas now | Dhor before | Dhor now |
| --- | ---: | ---: | ---: | ---: |
| 0% | 46.36 m/s | 46.36 m/s | 46.36 m/s | 46.36 m/s |
| 2% | 11.66 m/s | 45.36 m/s | 19.84 m/s | 45.85 m/s |
| 10% | 11.66 m/s | 41.43 m/s | 19.20 m/s | 43.71 m/s |
| 25% | 11.66 m/s | 33.88 m/s | 18.29 m/s | 37.47 m/s |
| 50% | 11.65 m/s | 23.80 m/s | 18.43 m/s | 30.60 m/s |
| 75% | 11.64 m/s | 16.67 m/s | 18.84 m/s | 25.34 m/s |
| 100% | 11.64 m/s | 11.64 m/s | 19.72 m/s | 21.56 m/s |

The [before measurements](evidence/skyfly-throttle-5270ef8.json) use the current measurement script against [build 5270ef8](https://github.com/SalvatoreP888/skyfly/commit/5270ef8). The [updated results](evidence/skyfly-throttle.json) include the sideways component and a separate acceleration test from hover. The steering correction and acceleration now scale with input. At 10% thrust, the tests also check that the long axis of the hips stays within 0.2 radians of the flight path during a sudden change of aim. The transition to a gliding pose carries through to the hands, jets, hammer and recorded replay.

The [paired flight at 20% and 100% thrust](throttle.jpg) uses the gradual rooftop turn above. Both runs use W. On the right, reducing thrust to 20% as the turn begins leaves the body pointing along the original flight path for longer. At 3.42 seconds, the two runs have the same aim and differ by 44.68 m horizontally. At 4.92 seconds they are 105.36 m apart. Reproduce the clip with `npm run record -- throttle`.

### Momentum

The [new measurements](evidence/skyfly-momentum.json) use four seconds of forward thrust. The test releases the throttle, turns the view by 120°, coasts for one second and then applies the brake for 125 ms. The stopping distance starts at the brake input and ends below 1 m/s. Street and Sonic start at a world height of 810 m and Stratos at 35 km.

| Atlas mode | Entry speed | After 1 s | Forward travel | Drop | Brake distance |
|---|---:|---:|---:|---:|---:|
| Street | 47.00 m/s | 46.01 m/s | 46.36 m | 2.55 m | 10.79 m |
| Sonic | 455.97 m/s | 359.43 m/s | 403.46 m | 2.38 m | 140.93 m |
| Stratos | 2679.57 m/s | 2648.20 m/s | 2663.69 m | 2.53 m | 1129.86 m |

Neither pilot picked up lateral motion from turning the camera. In a five-second loop at Street speed, Atlas finished 5.62 m from the starting position. Dhor finished 9.18 m away. Both results held in each pitch direction. These are simulation results. Flight uses tuned thrust, drag, lift and braking.

### Assisted and power cuts

The [assisted measurement file](evidence/skyfly-flight.json) includes 20 scripted shutdowns across four locations. The largest sampled joint gap in these runs was 2.87 mm. Wrists peaked at 81.72° while releasing the powered pose and stayed within 65.9° after 65 ms. Separate ten-second falls recorded a maximum gap of 2.13 mm. See [the research notes](SKYFLY_RESEARCH.md) for the test conditions and earlier failures.

### Mixed flight and analog input

Run `npm run test:stress` to reproduce the [four seeded runs](evidence/skyfly-stress.json). Each seed covers two pilots, three handling modes, five starts and two viewports. Across 240 flights of 15 seconds each, the [stress test](../test/skyfly/stress.mts) recorded 605 tumbles and 583 restarts. It also switched handling mid-flight, retried approaches and sampled the replay.

The largest distance between connected joint anchors was 7.77 mm in 6,048,000 checks across 432,000 physics ticks. Seed 39538 exposed the earlier failure when Dhor lost power again while recovering against a wall. The simulation checks the pilot and camera for invalid coordinates, the joints for separation and the engines for thrust while powered off. It runs without drawing frames.

Run `npm run test:stress -- --analog` to vary forward thrust, strafe and trigger pressure every half second across a second set of random maneuvers. The [120 additional flights](evidence/skyfly-stress-analog.json) covered another 30 minutes of simulated flight, including 300 tumbles, 294 restarts and 3,024,000 joint checks. The maximum gap in these runs was 7.21 mm.

## Browser results

The [browser suite](../test/skyfly/browser.mjs) passed on the production build. Its [recorded results](evidence/skyfly-browser.json) omit the temporary local origin.

- Keyboard, drag, continuous mouse steering, tap, simultaneous stick and aim, held touch boost, interrupted touches, orientation changes, focus restoration and pause on blur. The assisted touch test crosses Mach 1 with the stick held forward, releases boost to return to Street, then cuts power during another boost.
- Switching handling modes before launch and from pause, including keyboard focus on return. Acro on desktop and touch, including a half roll, retry while inverted, braking to level, dragging the touch roll button to reverse direction and releasing through cancellation.
- A separate check in landscape flies forward, reduces the stick to 15 pixels of travel and drags the other finger 200 pixels to turn 90°. It waits until both moves reach the browser, then processes the swipe in one tick so the timing matches the simulation test. Atlas carries between 32 and 39 m/s down the original path after half a second and coasts on release.
- In the analog input test, Chromium exposes an emulated standard gamepad at index 1. The test skips an unknown mapping, selects Dhor, launches with A held, uses both sticks and a half trigger, rolls inverted, cuts power and restarts. It also checks camera movement, replay scrubbing, automatic pause on disconnect, keyboard thrust steps, a shifted plus sign and the mouse wheel.
- Free look during thrust with the right mouse button, locked mouse, Z and arrows, and a drag starting on the camera button while holding the stick forward. A drag that ends on the camera button leaves the pilot in chase view. A separate check projects the aim and flight path through the current chase camera and compares their screen coordinates to the HUD. It also checks the side and rear indicators while turning through 90 degrees during a coast.
- Selecting a location, switching cameras, cutting and restoring power, switching an obstacle alert from braking to manual restart, a direct collision with the East River bridge followed by a restart, saving and retrying a maneuver, freezing a tumble, framing a shot near street level, pinching to zoom, returning to single-finger orbit and exporting a PNG.
- Both pilot selections, normal flight, power loss, photo mode and instant replay at 12 sizes from 320 × 568 through 1280 × 800. The 72 layout checks cover clipping and overlap for the selected controls and readouts. The launch screen also checks helmet clearance from the handling selector after rotation. Touch was emulated.
- Replay on desktop and touch. Scrubbing from flight through a shutdown changes the visible effects while the original character position stays fixed. Tests also cover automatic camera control, manual orbit, speed selection and pause.
- Dhor's touch coast, manual brake, boost, hammer charge, power cut, retry, reduced motion and switch back to Atlas. In portrait, a diagonal stick reversal moves the hammer across the body. The test projects every vertex of the hand and hammer onto a 390 × 844 screen, checks the swing trail and follows the reversal with a sustained sideways burst. The tests also verify the full hammer mesh during automatic and fixed replays. In Acro, a tap lasting four physics ticks produces a 0.12 radian roll. No boot or palm jets render on Dhor.
- Each served page made one HTTP request. The suite disabled networking after load and observed no console or page errors. A separate run loaded the standalone HTML in memory with networking disabled before parsing, launched, flew, cut power, restarted and paused. Direct file URLs were blocked by the test browser's administrative policy. Run `npm run test:browser -- file` where local HTML is allowed.
- The real animation loop survived a simulated WebGL context loss and restoration. A short sample of 16 submitted frame intervals at a settled Midtown hover measured 267 ms median and 567 ms maximum with software WebGL. The viewport was 860 × 480 and Auto ended the sample at 325 × 181 drawing resolution. This CPU-only path is slow. In a separate comparison on [build 0511467](https://github.com/SalvatoreP888/skyfly/commit/0511467), the median rose from [125 ms in isolation](evidence/skyfly-live.json) to [342 ms with a capture running](evidence/skyfly-concurrent.json). The frame-by-frame videos run at 24 fps independently of live rendering performance.

A [second comparison](evidence/skyfly-weight-render.json) covered four consecutive runs with video capture off. Each run used the same Midtown hover, 860 × 480 viewport and 16 submitted frame intervals. The previous build (`240b521`) ran first and last, with median intervals of 200 and 150 ms. The updated build (`47b91c2`) ran twice in between at 200 and 175 ms. Auto ended at 325 × 181 in the first three runs and 367 × 205 in the last. The short samples and variation in resolution make it difficult to isolate the cost of the animation changes on this CPU renderer.

## What remains unverified

Physical controllers and phones, browser engines other than Chromium and hardware-accelerated frame rates still need device tests. No human playtest has established comfort or enjoyment. For a first session, try a Street turn, a Sonic bridge pass, an interrupted power cut and a saved approach retry.

Momentum applies thrust and drag with a limited steering correction during forward thrust. Assisted seeks a target velocity. Both modes use game-specific acceleration limits. High flight uses a curved visual horizon, local gravity and a flat city coordinate system. Orbital motion and global terrain are outside the model. Dhor's hammer leads the force applied through the grip. A two-link arm and a rotating wrist carry the rigid mallet. The powered swing uses a tuned response to steering, elbow tension and acceleration. Both pilots use a body-sized collision shape while powered. On shutdown the right hand carries the extra mass and collision shapes of the hammer. At first contact the armor absorbs excess speed before the articulated solver resolves the impact. Water supports a powerless pilot at the surface. Buildings, roofs, bridge decks and towers have collision geometry. Traffic, trees, cables and distant terrain are scenery.
