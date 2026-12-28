# Sunward · Aster Isles

A civilian flying game built with Three.js and TypeScript. Start above the harbor in the Swift S4, take a Petrel P7 off one of three runways, light the afterburner in the Kestrel J2 jet racer, or strap into the Halcyon H1 powered flight suit - hover, glide thrusters-off, brake with a palms-forward blast, land anywhere and fire a supersonic boost dash - or take the Halcyon W1 wing suit, whose deployable back wings turn a coast into a genuine glide. The 32.768 km square map wraps at the open ocean. Fly freely, practice landings, race the 14 gates of the Channel Run — or hold a high-alpha cobra in the jet.

![The Swift over the harbor in golden light](docs/flight.png)

## Play

Play online at **https://salvatorep888.github.io/skyfly/** (GitHub Pages, rebuilt automatically on every push to `main`), or open the standalone **Sunward.html** in a current desktop browser with WebGL 2. The build also sits at the top of the source archive and works offline. Click **Fly now**, then click the sky once to enable mouse steering. Move right or left to bank, move up or down to pitch, and return to the center to level out. Scroll for power and hold the wheel button to brake. Click again to release the mouse. In the Kestrel J2 jet, full throttle lights the afterburner; hold **Shift** with full power and full climb to hold a high-alpha cobra, then release to recover. In the Halcyon H1 suit, steering with the mouse flies where you point; **W/S** climbs and sinks, **↑/↓** and **←/→** fly and strafe, **Space** brakes, **Shift** (with forward input) fires the supersonic boost dash, **X** cuts the lifters into free fall, and **Z** switches the stabilizer off for manual flight and back on. The full suit bindings are in [PILOT.md](PILOT.md).

[Flight controls and landing tips](PILOT.md) · [Verification notes](docs/VERIFICATION.md)

| Swift S4 cockpit | Petrel P7 in daylight |
| --- | --- |
| ![Forward cockpit with working gauges](docs/cockpit.png) | ![Petrel banking over the channel](docs/petrel.png) |

## Develop locally

Use Node.js 22.12 or newer and npm. The release was built using Node 24. A network connection is needed for the initial dependency installation.

```sh
npm ci
npm run dev
```

Open the local address printed by Vite. The root `index.html` is the development entry point. To make a fresh offline release, run the following commands.

```sh
npm test
npm run build
```

The build type-checks the TypeScript, bundles the game, then embeds the scripts, fonts, textures, height field and third-party notices in `dist/index.html` and `releases/Sunward.html`. Both files are identical. Progress and preferences use local browser storage when available. The game has no account, hosted backend or analytics dependency.

## Put this project on GitHub

The source archive includes a plain project folder and a Git bundle. Use either one. The bundle preserves the commit history. From the unpacked archive directory, clone it into a new working folder.

```sh
git clone Sunward.bundle my-sunward
cd my-sunward
git remote remove origin
git status
```

Create an empty repository in your GitHub account with the visibility you want. Leave the optional initial files unchecked. Substitute your own repository URL in the commands below when you are ready to push.

```sh
git remote add origin https://github.com/YOUR-ACCOUNT/YOUR-REPOSITORY.git
git push -u origin main
```

For a fresh history, use the plain `sunward` folder instead. Run `git init -b main`, `git add .` and `git commit -m "Initial flight game"` there, then add your own remote. No hosting, deployment or publishing step is built into the project.

## Project layout

| Path | What to change |
| --- | --- |
| `src/simulation/flight.ts` | Aircraft specifications, air density, lift, drag, trim, throttle, stall behavior, landing checks and the fixed-step clock |
| `src/simulation/suit.ts` | Halcyon H1 6DOF rigid body, ten-thruster table and allocator, stabilizer-assisted flight (coordinated turns, hover/forward assist, anti-tumble guard), manual mode, free fall, supersonic boost and landing rules |
| `src/render/suit.ts`, `suitFx.ts`, `suitPose.ts` | Halcyon H1 obsidian-and-gold armour model, procedural pose/IK, thruster VFX and cinematic boost aura |
| `src/simulation/world.ts` | Terrain decoding, chart wrapping, runway coordinates, ground interpolation and obstacle queries |
| `src/simulation/course.ts` | Gate locations, swept crossing tests, splits and retry penalties |
| `src/render/aircraft.ts` | Fuselage stations, wing lofts, paint, trim, transparent canopy, landing gear, propeller or jet nozzle and afterburner |
| `src/render/view.ts` and `cockpit.ts` | Camera motion, lighting, cockpit geometry and working gauges |
| `src/render/terrain.ts` and `sky.ts` | Tile detail levels, atmosphere, wave shading and shore reflections |
| `src/render/scenery.ts`, `grounds.ts`, `woodland.ts` and `airfields.ts` | Landmarks, towns, vegetation, street masks and runways |
| `src/ui` and `src/style.css` | Input bindings, HUD, map, menus, touch layout and Web Audio |
| `src/main.ts` | Menus, pause behavior, input dispatch, quality control, simulation and drawing |
| `scripts` | Offline HTML packaging and optional original terrain and cloud generators |
| `test` | Repeatable simulation and Chromium tests |

## Reproduce the checks

```sh
npm run check
npx playwright install chromium
npm run playtest
npm run screenshots
npm run benchmark
```

The Playwright installation downloads a development browser. An existing Chromium executable can be selected with `CHROME_BIN`. Set `HEADED=1` to run in a visible window or `SWIFT_SHADER=1` for a local software-rendering comparison. Outputs are written to `verification/`. The browser tests launch the self-contained build directly. Build it before running any of them.

The optional `?qa` query exposes read-only telemetry. Combining it with `&manual` enables deterministic stepping for the tests. Both paths use the same flight model and collision checks. The mouse route test flies through all 14 gates with Playwright mouse movements. The controller test uses a simulated standard gamepad to fly the Channel Run with both aircraft and the suit. The touch test sends simultaneous contact points through Chromium's input protocol; `test/suit.mjs` exercises the suit's keyboard, mouse-steering, touch, visor, supersonic-dash and stabilizer-toggle paths.

## Simulation and rendering

One physics tick is 1/120 second. Each render callback contributes at most 0.1 seconds, so a stalled tab cannot trigger an unbounded catch-up. The renderer interpolates position and normalized orientation. The coordinate system uses meters, seconds and kilograms, with positive X east, positive Y up and negative Z north.

The model resolves aerodynamic and propulsive forces against the actual velocity vector. A coordinated flight-path controller requests incidence and bank with finite response rates and lift limits. Low-speed protection, rotation assistance and an automatic flare keep it accessible. This is a fictional arcade model for play.

Terrain meshes use a shared elevation field, five sample spacings, frustum culling and a bounded cache for the closest tiles. Forest draw ranges and the adaptive pixel budget keep distant scenery inexpensive. Only the active aircraft casts into the small moving shadow map. A nonblocking fence limits queued frames while input and physics continue.

## Regenerate the scenery

The ordinary build needs only the files already in Git. To change the islands themselves, edit `scripts/relief.cpp`. Run `npm run assets:land` on a system with a C++17 compiler named `g++`, OpenMP and FFmpeg with WebP support. It rebuilds the compressed height field and the two light maps. Match runway changes in both the baker and `src/simulation/world.ts`. The cloud atlas has its own `npm run assets:clouds` command. No external image service or asset download is involved.

## Dependencies and rights

Three.js is distributed under the MIT license. Outfit, Barlow Condensed and IBM Plex Mono are distributed under their bundled font licenses. [Third-party license texts](THIRD_PARTY_NOTICES.txt) are included in the game and the source. The aircraft, island field, interface, scenery and sound synthesis are authored in this project. No public license has been selected for the original game code.
