# Halcyon H1 visual & cinematic overhaul (2026-12-28)

Post-launch art pass on the fourth flyer in response to "improve the cinematic
feel and look of it; improve the suit design, make it look really cool".

## Art direction: Obsidian Aurora

The original teal/bone suit read as a friendly prototype: large white ceramic
ovals on the thighs and shins, a round frog-like helmet, flat painted teal
armour and two dark discs on the back. The overhaul moves it to a premium
superhero flight suit that still belongs to Sunward's gold-hour world:

- **Obsidian petrol armour** — deep blue-black teal metallic shells with
  brushed streaks, liquid sheen bands, carbon micro-weave, dark panel seams
  with cool catch-lights and thin gold pinstripes.
- **Brushed anodised gold** — sculpted faceplate, brow, pectoral plates,
  pauldron caps, belt, gauntlets, cuisses, knee shields, greave crests and
  boot toes. Gold catches the low sun and reads instantly against the dark
  teal.
- **Pearl ceramic inlay** — atlas region reserved for fine cream accents.
- **Plasma cyan glow** — octagonal arc reactor with concentric rings, radial
  energy bars and a white-hot centre; slanted eye slits; gauntlet and shin
  light strips; belt jewel; collar pips; recessed back-booster emitters.
  All emissive parts share a pulsing additive layer that flares with thrust
  and Boost.

## What changed

### `src/render/suit.ts`
- New atlas regions and paint pass (`R_ARMOR`, `R_GOLD`, `R_IVORY`, `R_NEUT`,
  `R_TAG`, `R_MARK`) plus matching vertex palette (`TEAL`, `GOLD`, `GRAPHITE`,
  `GRAPH`, `STEEL`, `ORANGE`, `PLASMA`).
- `suitCoat()` material: metallic clearcoat derived from the sky shader with
  stronger environment reflection, Fresnel sheen, cool rim response and sharp
  sun glints. Economy playback still uses `economyCoat` with the same atlas.
- Sculpted geometry:
  - Helmet: sleeker cranium, curved **gold faceplate** (custom patch wrapping
    ±64°), dark wrap-around visor glass with backing, brow ridge, swept-back
    gold ear fins, crown stripe and rear fin, neck ring.
  - Torso: broader V-taper chest, gold pectoral plates, sculpted collar,
    ceramic/teal abdominal segments, slimmer gold belt with dark buckle and
    teal codpiece plate (removes the old "gold briefs" read).
  - Backpack: twin canted vectoring boosters with steel heat collars, thick
    gold rims, matte graphite nozzle wells (opaque cap layer so reflections do
    not turn them into headlights) and cyan ember discs.
  - Arms: layered pauldrons with gold caps and thruster nozzles, slim biceps
    with gold bands, heavier gauntlets with gold outer shields and palm
    repulsor glows, gold-backed hands.
  - Legs: tapered thighs with front teal plates and gold outer cuisses, gold
    knee shields over dark joints, ridged greaves with gold crest and cyan
    side strips, gold-cuffed ankles, and layered teal/gold/graphite boots.
- Emissive meshes added per joint (head eyes, chest nozzles/vents, hips gem,
  forearms/mitt repulsors, shins); the reactor uses an opaque basic material
  so ring geometry stays crisp instead of clipping to white, while the glow
  layer stays additive.
- Update loop pulses reactor/eye/nozzle brightness and flares them with
  thrust/Boost.

### `src/render/suitFx.ts`
- **Fixed invisible effects**: `warm()` hid the whole FX group (including the
  group itself) and never restored `world.visible`, so plumes, ground glow,
  dust, trails, vapour collar, shock ring, heat veil and speed streaks were
  never drawn. Warm-up now restores the group visibility.
- **World-space overlay** moved directly into the scene (`SuitModel.overlay`)
  so socket-world FX no longer rely on a one-frame-stale inverse root matrix.
- Bigger, clearer thruster signature: boot/palm/shoulder repulsors now use the
  main repulsor family, twin back nozzles are forced to afterburner power
  during Boost, plume length/radius/gain scale with overdrive, colours ramp
  from cyan-white to gold-orange, and plume fade near the camera prevents
  near-plane whiteout.
- New camera-facing **boost aura** halo (soft bloom + radial rays, deterministic
  time-driven), stronger additive socket glows, warmer/brighter trails (enabled
  from detail 1), earlier speed streaks and a stronger ground glow.

### `src/render/view.ts`
- Hero menu framing for the suit (2.62 m minimum distance, full figure incl.
  boots in frame) instead of clipping the feet.
- Suit chase camera pulled closer and lower (2.8 m base arm, max ~4.0 m at
  speed; FOV 54 → 73.5° with speed and boost kick), smaller velocity
  look-ahead, stronger bank roll, and deterministic engine/airframe shake
  during Boost and supersonic flight.

### `src/ui`, `src/style.css`
- Visor overlay gains a radial **rush line** layer inside the lens driven by
  speed and tinted warm during Boost (`#visor .rush`, `rushOn`/`boostOn`).
  Respects reduced-motion (global disable rule).

### Unchanged
- Flight physics, colliders, controls, telemetry, aircraft visuals, HUD layout
  grammar, and all existing tests. Economy/detail 0 still has the full suit
  geometry and glow layer; detail 1+ unlocks trails; detail 2 adds vapour
  collar, shock ring, heat veil and supersonic streaks.

## Verification

- `npm test`: flight 344,408 ticks; suit 123,628 ticks; hover drift 0.0002 m;
  allocator worst residual 0.0033; 11-rate determinism, guard/manual/turn/
  high-speed/climb tests all pass.
- Browser suites: `suit.mjs` (menu, hover, strafe, forward, boost, brake,
  visor, freefall, manual stabilizer, launch, pad landing, mouse steering,
  supersonic dash, touch layouts + STAB), `gamepad.mjs`, `browser.mjs`,
  `live.mjs`, `mouse.mjs`, `mouse-route.mjs`, `mobile.mjs`, `ui.mjs` and
  `performance.mjs` all pass.
- Performance on the Radeon 8060S test box, Auto/High detail: 59.9 fps,
  p95 18.9 ms, p99 20.2 ms, 100 draw calls, ~181k triangles.
- Reference captures (High detail): `verification/hq-menu.png`,
  `hq-hover.png`, `hq-climb.png`, `hq-cruise.png`, `hq-boost.png`,
  `hq-visor.png`; test captures `verification/suit-*.png`.
