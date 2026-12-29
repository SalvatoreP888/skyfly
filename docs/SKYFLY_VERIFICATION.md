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

The recorded environment used Node 24.22.3, npm 11.19.1, TypeScript 5.9.3, Vite 7.3.8, Three.js 0.180.0, Rapier 0.12.0, Playwright 1.66.1 and Chromium 156.0.8078.79. The standalone game and `dist/index.html` matched byte for byte at 7,583,712 bytes. The local SHA-256 digest was `6cc2fb95dac2332223c3c8e2b062c23981081dad28f45c28dd561b87e2c75cd1`.

## Simulation and animation

All 80 tests passed across the [simulation suite](../test/skyfly/flight.spec.ts), [Momentum suite](../test/skyfly/momentum.spec.ts), [Acro suite](../test/skyfly/acro.spec.ts), [instant replay suite](../test/skyfly/take.spec.ts) and [input suite](../test/skyfly/taps.spec.ts). The original Sunward flight and suit suites and the TypeScript check also passed.

- In Acro, each pilot holds a quarter roll, thrusts along the rotated up axis, saves and restores an inverted run, carries velocity through a right turn and yaws while pointing vertically. The tests check the body and camera on the way out of the maneuver and the brake command that restores level hover.
- Both pilots can cancel a launch from the ground, push forward along the roof or brake before reaching hover. The camera switches to chase in about 0.28 seconds of the first flight command. A full orbit sampled every half degree cleared the street. The same test checks the lens against a building and the ground.
- Keyboard taps, stick flicks, boost and roll presses that begin and end between animation frames reach physics for the measured hold duration, bounded by the current frame. Cancellation, focus loss and sampled holds do not repeat an impulse.
- The replay holds 961 poses at 120 Hz, spanning eight seconds. Tests check the oldest and latest samples after wrapping, backward and out-of-range seeks, the end of playback, event order, joint positions, scarf positions and the untouched live pilot.
- Both pilots can coast while looking back, push sideways, retain speed on a downshift, brake deliberately and restart in motion. Tests also check an inverted handling change, chained rolls, flight beyond the assisted limits and continuous head, torso and camera angles during forward and backward loops.
- The 240 ms launch anticipation checks planted feet, hip compression, hammer lift and interrupted launch. Direct strikes against a wall at initial speeds of 47, 450 and 2680 m/s exercise the change from forward flight to an articulated tumble on contact. Glancing and impact absorption settings are checked separately.
- Walking, sprinting, jumping, launch framing, both boot meshes, aiming the palms, banking through a reversal, braking and returning to hover.
- Airbrakes on the back and calves, asymmetric deployment in both turns, spring return during shutdown and braking after a sudden change in heading.
- Dhor's hammer leads the body into a turn. A wall strike at six points in the animation checks that a trapped hammer cannot throw the elbow out of joint. The tests also cover the grip, the hammer head striking a roof, the two scarf tails keeping their length during a roll and a shutdown, and restoring hammer pull on a retry.
- Projecting the current velocity through obstacles, distinguishing close passes from hard impacts and braking after a bridge warning. The warning uses a straight sweep and approximates a tumbling suit with the powered collision shape.
- Cutting power at speed, staying off through an impact, interrupting a restart, releasing a held climb, hitting a roof and falling over its edge, and slowing more when broadside to the air.
- Passing above and below a bridge, reaching the waterline, bouncing off a shallow strike, remaining unpowered after falling into the river, maintaining spray rate at different refresh rates and keeping separate wakes apart.
- Sweeping through a thin spire at high speed, leaving a wall, recovering inside geometry, climbing toward the powered ceiling, coasting beyond it and descending through thicker air.
- Displaying a reduced-motion dive at three update rates and keeping supports beneath distant tower tops.

### Turning under thrust

[Compare the three controllers](evidence/skyfly-handling.json) after a 90° turn at full thrust. [The research notes](SKYFLY_RESEARCH.md#turning-under-thrust) give the starting conditions and the results for both pilots.

### Momentum

The [new measurements](evidence/skyfly-momentum.json) use four seconds of forward thrust. The test releases the throttle, turns the view by 120°, coasts for one second and then applies the brake for 125 ms. The stopping distance starts at the brake input and ends below 1 m/s. Street and Sonic start at a world height of 810 m and Stratos at 35 km.

| Atlas mode | Entry speed | After 1 s | Forward travel | Drop | Brake distance |
|---|---:|---:|---:|---:|---:|
| Street | 47.00 m/s | 46.01 m/s | 46.36 m | 2.55 m | 10.79 m |
| Sonic | 455.97 m/s | 359.43 m/s | 403.46 m | 2.38 m | 140.93 m |
| Stratos | 2679.57 m/s | 2648.20 m/s | 2663.69 m | 2.53 m | 1129.86 m |

Neither pilot picked up lateral motion from turning the camera. In a five-second loop at Street speed, Atlas finished 5.62 m from the starting position. Dhor finished 8.85 m away. Both results held in each pitch direction. These are simulation results. Flight uses tuned thrust, drag, lift and braking.

### Assisted and power cuts

The [assisted measurement file](evidence/skyfly-flight.json) includes 20 scripted shutdowns across four locations. The largest sampled joint gap in these runs was 1.18 mm. Wrists peaked at 84.56° while releasing the powered pose and stayed within 65.9° after 65 ms. Separate ten-second falls recorded a maximum gap of 2.13 mm. See [the research notes](SKYFLY_RESEARCH.md) for the test conditions and earlier failures.

## Browser results

The [browser suite](../test/skyfly/browser.mjs) passed on the production build. Its [recorded results](evidence/skyfly-browser.json) omit the temporary local origin.

- Keyboard, drag, continuous mouse steering, tap, simultaneous stick and aim, held touch boost, interrupted touches, orientation changes, focus restoration and pause on blur. The assisted touch test crosses Mach 1 with the stick held forward, releases boost to return to Street, then cuts power during another boost.
- Switching handling modes before launch and from pause, including keyboard focus on return. Acro on desktop and touch, including a half roll, retry while inverted, braking to level, dragging the touch roll button to reverse direction and releasing through cancellation.
- Free look during thrust with the right mouse button, locked mouse, Z and arrows, and a drag starting on the camera button while holding the stick forward. A drag that ends on the camera button leaves the pilot in chase view. A separate check projects the aim and flight path through the current chase camera and compares their screen coordinates to the HUD. It also checks the side and rear indicators while turning through 90 degrees during a coast.
- Selecting a location, switching cameras, cutting and restoring power, switching an obstacle alert from braking to manual restart, a direct collision with the East River bridge followed by a restart, saving and retrying a maneuver, freezing a tumble, framing a shot near street level, pinching to zoom, returning to single-finger orbit and exporting a PNG.
- Both pilot selections, normal flight, power loss, photo mode and instant replay at 12 sizes from 320 × 568 through 1280 × 800. The 72 layout checks cover clipping and overlap for the selected controls and readouts. The launch screen also checks helmet clearance from the handling selector after rotation. Touch was emulated.
- Replay on desktop and touch. Scrubbing from flight through a shutdown changes the visible effects while the original character position stays fixed. Tests also cover automatic camera control, manual orbit, speed selection and pause.
- Dhor's touch coast, manual brake, boost, hammer charge, power cut, retry, reduced motion and switch back to Atlas. No boot or palm jets render on Dhor.
- Each served page made one HTTP request. The suite disabled networking after load and observed no console or page errors. A separate run loaded the standalone HTML in memory with networking disabled before parsing, launched, flew, cut power, restarted and paused. Direct file URLs were blocked by the test browser's administrative policy. Run `npm run test:browser -- file` where local HTML is allowed.
- The real animation loop survived a simulated WebGL context loss and restoration. In an [isolated software WebGL run](evidence/skyfly-live.json), 16 submitted frame intervals at a settled Midtown hover measured 125 ms median and 183 ms maximum. With a simultaneous video capture on the same CPU, [the suite](evidence/skyfly-browser.json) measured 342 ms median and 933 ms maximum. The viewport was 860 × 480 and Auto ended the sample at 325 × 181 drawing resolution. This CPU-only path is slow. The frame-by-frame videos run at 24 fps independently of live rendering performance.

## What remains unverified

Physical phones, browser engines other than Chromium and hardware-accelerated frame rates still need device tests. No human playtest has established comfort or enjoyment. For a first session, try a Street turn, a Sonic bridge pass, an interrupted power cut and a saved approach retry.

Momentum applies thrust and drag with a limited steering correction during forward thrust. Assisted seeks a target velocity. Both modes use game-specific acceleration limits. High flight uses a curved visual horizon, local gravity and a flat city coordinate system. Orbital motion and global terrain are outside the model. Dhor's hammer guides the velocity request, and his body follows with a limited turn rate. Both pilots use a body-sized collision shape while powered. On shutdown the right hand carries the extra mass and collision shapes of the hammer. At first contact the armor absorbs excess speed before the articulated solver resolves the impact. Water supports a powerless pilot at the surface. Buildings, roofs, bridge decks and towers have collision geometry. Traffic, trees, cables and distant terrain are scenery.
