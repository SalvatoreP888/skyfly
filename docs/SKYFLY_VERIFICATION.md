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

The recorded environment used Node 24.22.3, npm 11.19.1, TypeScript 5.9.3, Vite 7.3.8, Three.js 0.180.0, Rapier 0.12.0, Playwright 1.66.1 and Chromium 156.0.8078.79. The standalone game and `dist/index.html` matched byte for byte at 7,554,154 bytes. The local SHA-256 digest was `cc1a2bd4ae4584bdd666f4b5a1939f7910c6c5903348d7103da0176b86c66f1e`.

## Simulation and animation

All 38 [Skyfly tests](../test/skyfly/flight.spec.ts) passed. The original Sunward flight and suit suites and the TypeScript check also passed.

- Walking, sprinting, jumping, launch framing, both boot meshes, aiming the palms, banking through a reversal, braking and returning to hover.
- Airbrakes on the back and calves, asymmetric deployment in both turns, spring return during shutdown and braking after a sudden change in heading.
- Dhor's hammer leads the body into a turn. The tests also cover the grip, the hammer head striking a roof, the two scarf tails keeping their length during a roll and a shutdown, and restoring hammer pull on a retry.
- Projecting the current velocity through obstacles, distinguishing close passes from hard impacts and braking after a bridge warning. The warning uses a straight sweep and approximates a tumbling suit with the powered collision shape.
- Cutting power at speed, staying off through an impact, interrupting a restart, releasing a held climb, hitting a roof and falling over its edge, and slowing more when broadside to the air.
- Passing above and below a bridge, skimming water, maintaining spray rate at different refresh rates and keeping separate wakes apart.
- Sweeping through a thin spire at high speed, leaving a wall, recovering inside geometry, climbing toward the powered ceiling, coasting beyond it and descending through thicker air.
- Displaying a reduced-motion dive at three update rates and keeping supports beneath distant tower tops.

The [measurement file](evidence/skyfly-flight.json) includes 20 scripted shutdowns across four locations. The largest sampled joint gap in these runs was 1.18 mm. Wrists peaked at 84.56° while releasing the powered pose and stayed within 65.9° after 65 ms. Separate ten-second falls recorded a maximum gap of 2.13 mm. See [the research notes](SKYFLY_RESEARCH.md) for the test conditions and earlier failures.

## Browser results

The [browser suite](../test/skyfly/browser.mjs) passed on the production build. Its [recorded results](evidence/skyfly-browser.json) omit the temporary local origin.

- Keyboard, drag, continuous mouse steering, tap, simultaneous stick and aim, held touch boost, interrupted touches, orientation changes, focus restoration and pause on blur. The touch test crosses Mach 1 with the stick held forward, releases boost to return to Street, then cuts power during another boost.
- Selecting a location, switching cameras, cutting and restoring power, switching an obstacle alert from braking to manual restart, saving and retrying a maneuver, freezing a tumble, orbiting and exporting a PNG.
- Both pilot selections, normal flight, power loss and photo mode at 12 sizes from 320 × 568 through 1280 × 800. The 60 layout checks cover clipping and overlap for the selected controls and readouts. Touch was emulated.
- Dhor's touch boost, hammer charge, power cut, retry, reduced motion and switch back to Atlas. No boot or palm jets render on Dhor.
- Each served page made one HTTP request. The suite disabled networking after load and observed no console or page errors. A separate run loaded the standalone HTML in memory with networking disabled before parsing, launched, flew, cut power, restarted and paused. Direct file URLs were blocked by the test browser's administrative policy. Run `npm run test:browser -- file` where local HTML is allowed.
- The real animation loop survived a simulated WebGL context loss and restoration. A short sample of 16 submitted frame intervals at a settled Midtown hover measured 83 ms median and 200 ms maximum with software WebGL. The viewport was 860 × 480 and Auto ended the sample at 367 × 205 drawing resolution. This CPU-only path is slow. The frame-by-frame videos run at 24 fps independently of live rendering performance.

## What remains unverified

Physical phones, browser engines other than Chromium and hardware-accelerated frame rates still need device tests. No human playtest has established comfort or enjoyment. For a first session, try a Street turn, a Sonic bridge pass, an interrupted power cut and a saved approach retry.

Powered flight uses assistance and game-specific acceleration limits. Dhor's hammer guides the velocity request, and his body follows with a limited turn rate. Both pilots use a body-sized collision shape while powered. On shutdown the right hand carries the extra mass and collision shapes of the hammer. At first contact the armor absorbs excess speed before the articulated solver resolves the impact. Water supports a powerless pilot at the surface. Buildings, roofs, bridge decks and towers have collision geometry. Traffic, trees, cables and distant terrain are scenery.
