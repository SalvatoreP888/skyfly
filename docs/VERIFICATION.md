# Release verification

The release was built from commit `734ad56` with Node 24.24.0, npm 11.21.3, TypeScript 5.9.3, Three.js 0.180.0 and Vite 7.3.8. Tests used Playwright 1.66.1 with headless Chromium 158.0.8127.0 on Linux.

- The standalone file is 4,491,083 bytes. Its SHA-256 digest is `18ef2f9af56e776f70bce0f0d4b7c182ab855562fb4e66bceb5044d8247bda4c`.
- The browser opened the file directly with the network disabled. The main browser test logged zero HTTP or HTTPS requests. The completed checks logged no script or graphics errors.
- A separate check opened the Vite development entry on loopback. Clicking Fly now and steering left and up produced a 48.08° left bank and a 4.21 m/s climb. The browser made no requests beyond the local server.
- [The harbor screenshot](flight.png) is a 1600 × 960 browser capture with High selected. It uses the flight camera, HUD and golden-hour lighting. The [capture script](../test/ui.mjs) also exercises the menu, runway, cockpit, map, pause and second aircraft.

> **Note added after the Kestrel J2 jet and Halcyon H1 suit:** the figures on this page were recorded before the third aircraft (the Kestrel J2 jet racer with afterburner and high-alpha cobra) and the fourth flyer (the Halcyon H1 powered flight suit) were added. The simulation and browser suites were extended and re-run with the jet and suit; the recorded numbers and evidence files here were not regenerated.

## Flight model

The simulation ran 298,380 checked physics ticks. With identical tick-indexed input over 30 seconds, position, velocity and orientation matched exactly at 12, 24, 30, 50, 60, 75, 90, 120, 144, 165 and 240 simulated render updates per second. Each run performed 3,600 fixed steps. A five-second interruption was capped at 12 steps. The largest quaternion length error was 2.22 × 10⁻¹⁶.

| Test | Swift S4 | Petrel P7 |
| --- | ---: | ---: |
| Cruise speed after 60 seconds | 65.01 m/s | 48.00 m/s |
| Full-power ground roll | 161–163 m | 82–83 m |
| Sink rate on assisted final | 1.71 m/s | 1.20–1.21 m/s |
| Braking distance | 192–193 m | 103–104 m |
| Height lost after stall onset | 17.03 m | 12.76 m |

Both aircraft took off, climbed out, touched down and stopped within each runway at Port Sol, Gull Point and South Cay. The landing tests began in Landing practice with neutral pitch, then applied brakes after touchdown. The stall tests held full climb at idle, then released pitch and applied full power. Both aircraft recovered to a positive climb within eight seconds. Separate tests covered hard and unstable landings, water impact, bridge clearance, taxi steering and continuity across the chart edge.

[Physics results](evidence/physics.json) · [Simulation tests](../test/flight.spec.ts)

## Browser playtests

Most browser tests use a controlled clock for repeatable inputs. The live test and frame timing runs use the browser's animation clock. Browser tests never rewrite the aircraft's position or velocity.

- **Mouse.** Playwright moved the pointer right and left and measured 55.25° and −59.46° banks. The right turn changed course by 18.07°. Centering reduced bank magnitude below 0.001°. One wheel detent added five percentage points of power. Tests covered drag steering, right-drag camera, map recentering and keyboard takeover.
- **Mouse-only flight.** The test selected the runway with the mouse, scrolled up to full power and climbed to 37.83 m above ground in 18 seconds. On a separate landing it stopped using only the middle mouse button. The Swift finished all 14 gates in 3:01.68 using 760 cursor movements chosen from telemetry at quarter-second intervals. This is an automated route check.
- **Real-time flight.** The live test measured a 46.68° bank, leveled the aircraft, increased power with the wheel and verified pause. A deliberate dive hit water 8.183 seconds after restart. A second restart returned to airborne flight.
- **Keyboard and menus.** Final flight state matched at six controlled browser rates from 30 to 240 Hz. Both planes completed takeoffs and landings at all three airfields. Tests also covered stall recovery, crash reset, pin placement and clearing, camera switching, settings, gate retry, blur pause and WebGL context restoration.
- **Controller.** A simulated standard Gamepad API controller flew all 14 gates in both planes. Recorded times were 3:01.63 and 4:00.92. Disconnecting paused the flight.
- **Touch.** Chromium sent simultaneous stick and throttle touches. The test measured full power, a 66.10° bank and a return to level. It checked 16 screen states across six viewport sizes from 320 × 568 to 1024 × 768, including portrait and landscape.

[Mouse](evidence/mouse.json) · [Mouse-only route](evidence/mouse-route.json) · [Live run](evidence/live.json) · [Browser](evidence/browser.json) · [Gamepad](evidence/controller.json) · [Touch](evidence/touch-results.json)

## Frame timing

The test computer provided ANGLE SwiftShader, which renders on the CPU. The results measure the software fallback. Hardware GPU performance, the 60 FPS target, Safari, physical iPhones and iPads, and a physical controller remain unverified.

| Setting | Viewport | WebGL buffer | Frames | FPS | Median | 95th percentile | 99th percentile |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Auto | 1280 × 720 | 685 × 385 | 418 | 27.74 | 33.5 ms | 50.6 ms | 68.7 ms |
| Economy | 1280 × 720 | 1049 × 590 | 302 | 20.03 | 50.0 ms | 67.1 ms | 69.8 ms |
| High | 1440 × 900 | 1440 × 900 | 69 | 4.52 | 216.2 ms | 267.5 ms | 346.1 ms |

Each run warmed up in free flight for 9.3 seconds and sampled at least 15 seconds of flight. The benchmark drains queued work at the beginning and end with a one-pixel read. FPS counts new scene submissions divided by elapsed wall time including the final drain. Percentiles measure intervals between new submissions. The raw data records callback counts separately because the flight model can advance while the renderer waits for earlier frames. Display latency was not measured.

On slower machines, leave Graphics on Auto. The software fallback uses its lowest pixel budget as soon as flight begins. High intentionally fixes the resolution and scene detail for capture. To check your own hardware, enable **Settings → Show frame rate** or run `npm run benchmark` with a hardware-accelerated browser.

[Raw frame timings](evidence/frame-times.json) · [Benchmark code](../test/performance.mjs) · [Setup and reproduction](../README.md#reproduce-the-checks)
