# Fleet graphics overhaul (2026-12-28)

A second art pass, scoped by fanning out eight parallel read-only audits
(suit model, suit animation, suit FX/camera, terrain/sea/sky, scenery,
renderer/performance, aircraft/cockpit, HUD) and integrating the ranked
findings. Visual-only throughout: physics, input, colliders, obstacles and
quality-tier structure are unchanged.

## Suit model & materials (`src/render/suit.ts`)

- `suitCoat` reflections now scale by diffuse luminance, so graphite joints
  stay matte black while gold keeps rich glints; fresnel pow 3.1→4.2, broad
  glint lobe cut, specular darkened. Fixes white-blob blowout on smooth parts.
- Removed smeared "HX-01 / HALCYON LIFT WORKS" stencil text from the repeating
  armour atlas rect (it wrapped whole torso/pelvis lofts); chest and pelvis now
  use the clean armour rect, the belt samples a clean brushed-gold window, and
  the gold seam pinstripe softened (alpha .42→.15).
- Face: deleted the bright steel mouth bar that read as teeth (single recessed
  chin vent + side jaw vents), pushed the gold faceplate fully proud of the
  helmet, pulled eye glows back onto the visor surface, split the brow ball into
  angled plates with a centre notch and gold nose wedge, and centred the visor
  backing on the glass.
- Chest reactor is now a true octagon (8-segment rings/bezel) sunk ~8 mm into
  the chest; pectoral gold plates flattened; lower teal mound removed.
- Backpack: swept booster winglets with gold tips for chase-view silhouette.
  Pauldrons gained rear lamellar fins. Pelvis codpiece replaced with a smaller
  dark plate and framed rectangular buckle; abdomen segments sunk/flattened.
- Limbs: gauntlet glow pushed outboard where visible, elbow glow moved onto the
  forearm surface, rear forearm gold plate added, knee shield flattened and
  sunk, thigh plate sunk to a shallow cap, duplicate shin accent removed, heel
  fin added. Secondary gold pieces switched to deep bronze and most per-limb
  orange marks deleted (palette discipline: two orange hero accents remain).
- All thruster socket positions/coords unchanged.

## Suit animation (`src/render/suitPose.ts`, `suit.ts` leg IK)

- Speed/boost streamline envelope (`dStream`): arms sweep back and close,
  forearms straighten, legs together, shins extend, feet point, chin tucks —
  Mach-1 flight no longer poses identically to 30 m/s flight.
- Landing absorption rigY spring on touchdown (scaled by sink rate, bounce
  re-trigger guard) with counter-flare arms and head nod; landing crouch
  release is faster than attack.
- Head look damped and slew-limited with a small yaw turn-lead; pose weights use
  per-channel attack/release rates; brake flare speed-gated to match the sim's
  airbrake bloom (~45–85 m/s).
- Per-group secondary springs (floaty arms, heavier legs, quick helmet) with
  soft-limit velocity bleed instead of dead stops.
- Differential arm/leg swing from yaw rate, counter-yaw chest, torso lag slaved
  from limb springs, shoulder shrug under g-load, wrist counter-whip, ankle
  whip. Free-fall flutter now scales with airspeed; breathing depth varies with
  state (held at boost, panting after hard touchdowns).
- Menu idle unified on one breathing rhythm with weight shift and a sin³
  "glance" head scan.
- Leg IK: staged thigh/shin/foot fade (foot settles last) and slope-pitched
  feet from toe/heel terrain samples. Planted-foot anchoring left as future work.

## Suit FX & cameras (`src/render/suitFx.ts`, `view.ts`)

- Bug fix: suit FX overlay is hidden in plane flights (frozen plumes previously
  leaked into menu/plane views after switching craft).
- Vapour collar fresnel inverted to a true rim term (halo outlines the body
  instead of a milky slab over the torso).
- Plumes: finer 12×6 shells with differentiated needle/bulge profiles, diamond
  crest and final gain reduced to stop white-sausage blowout at chase distance,
  hip stabilisers desaturated to RCS-puff grey; outer shell collapsed at detail 0
  (zero fill on software renderers). Shock ring promoted to detail 1.
- Socket glows and boost aura fade near the camera (no longer flood the visor);
  aura softened (slow rays, less white, smaller). Menu plume flicker slowed ×0.35.
- Contrails use distance-based sampling with 40 points (smooth Mach-1 ribbons);
  particle pool 64→128, spawned from the boot soles with angular-eroded sprites;
  particles cleared when detail drops. Speed streaks faster/longer and shifted
  into the visible hemisphere. Heat veil follows the forced afterburner floor.
- Camera: terrain boom bisection (28% pops → ~7% glides), cockpit FOV/shake with
  speed, portrait chase FOV +5°, far plane 36000→26000.

## Terrain, sea, sky (`terrain.ts`, `sky.ts`)

- Anisotropic filtering on relief/clouds/grounds textures (grazing-angle
  sharpness); sea-depth texture mipmapped.
- Land detail (rock/cliff/micro) distance-fades and is branch-skipped beyond
  ~4.5 km; snow caps suppress stone shading and steep slopes shift to grey rock
  colour. Far-sea fine sparkle damped, foam faded earlier and broken up, coast
  reflection loop skipped beyond 9.5 km; sun-glitter term added.
- ±1-step dither on sky/sea/land/economy outputs kills gradient banding.
- Economy vertex fog and LOW_SEA horizon now match the full tier's zenith/sun
  colours. Clouds: terrain-clearing placement (no more slicing peaks), golden
  bellies at gold hour, softer alpha curve, drift phase wrapped, economy draw
  ranges (40/64/91 clouds). Lite dome resolution raised.
- Terrain LOD: per-tile hysteresis, one fine-tile build per frame, larger cache.

## Scenery & vegetation (`scenery.ts`, `woodland.ts`, `grounds.ts`, `airfields.ts`)

- Trees: wind sway, mirrored/jittered variants (8 effective), hash-based species
  with a smooth altitude treeline (no banding/stripes, no hard 137 m species
  line), anisotropy, distance fade ending exactly at each tier's cutoff with
  gradual thinning (no forest-edge circle or vanish wave).
- Grounds atlas: stamps clamped inside the texture border, windows pulled out
  to 0.15 m so they no longer z-fight.
- Sailboat sails corrected (they were rigged bow/aft backwards); turbine rotors
  ranged like towers and spin at individual speeds; bridge/lighthouse/turbine
  contact shadows stamped; bridge cables denser.
- Course rings: denser torus, distinct gate-3 preview opacity, rotating rim
  stripes and a pulsing next-gate colour.
- Aircraft ground shadow: sun-azimuth offset, altitude widening, gentle-slope
  gate, shown over flat land (suit excluded — it has its own FX glow).
- Airfields: wider runway markings, stepped pavement slab heights (no shimmer),
  hangar west window bands, parked planes with props/struts/varied colours,
  terminal entrance face, shadow-blur fallback.

## Aircraft & cockpit (`aircraft.ts`, `cockpit.ts`)

- `finishCoat` soft shoulder for sunlit whites plus suit-halfway env response
  (panel lines survive on wing tops); jet wash aligned to dark belly, large
  access panels and exhaust soot added to the jet livery.
- Afterburner gradient fixed (was inverted: brightest at the tip, invisible at
  the nozzle) by driving it from cone position; glowing nozzle throat added.
- Prop blur disc: correct blade count per craft, disc no longer rotates (no
  strobing), rim faded, smoother blades→disc swap; blades pitched; hub whites
  toned to alloy grey.
- Canopy: more transparent, fresnel-led, gold-aware glints, back faces dimmed.
- Cockpit panel mipmapped + anisotropy 4 (legible gauges at phone size), red
  dot tied to actual burner state, softer dial glass, and wing clones now follow
  the economy-tier material swap with correct detail plumbing.

## HUD & menus (`hud.ts`, `layout.ts`, `style.css`, `input.ts`)

- Whole-frame cinematic grade layer (vignette + speed/boost warmth) under all
  cameras, driven by the same `--rush` variable as the visor.
- Visor rush rebuilt: two sparse spoke layers pushing outward with speed-scaled
  tempo (quantised 0.1 steps), warm rim glow while boosting, dimmed under
  reduced motion.
- Suit ALT slider gains a gold hover-centre detent; portrait hint offset derived
  from `--sliderH` instead of magic numbers. STAB chip is a state pill, touch
  STAB button taller with `aria-pressed`, stick/slider show grab states and
  STEER/FLY labels.
- Notices/hints animate in on content change; danger state gets border + weight;
  objective is a dark pill with gold edge; bearing marker labels its target
  ("G3 · 450 m") with an unwrapped smooth arrow; menu entrance staggered;
  loader bar animates `scaleX`; explicit z-index stacking contract.

## Renderer safeguards (`view.ts`, `main.ts`, `pacing.ts`)

- Colour pipeline locked explicitly (`NoToneMapping` + sRGB) — deliberately no
  global ACES/PMREM (the display-referred world shaders bypass tonemapping, so
  a global pass would only darken the craft) and no EffectComposer (single-file
  inliner + custom materials make it poor value here). Soft shoulders live in
  the craft coats instead.
- Economy-tier shader variants and the cockpit scene are pre-compiled at boot
  (under the loader) so first downgrade/afterburner/cockpit toggles never hitch.
- Shadow map 1024² on hardware / 512² software, box widened ±6.3→±7.4 m.
- Auto quality degrades resolution first and only drops detail at the
  resolution floor (no more material cliff mid-flight). Software-renderer
  detection broadened (lavapipe / Microsoft Basic Render Driver).

## Deliberate non-changes / future work

- No post-processing chain, no PMREM/IBL migration, no instanced-forest rewrite
  (both measured as poor risk/value for the software/mobile tiers).
- Deferred: mid-tier terrain/sea shaders, planted-foot IK anchoring, expanded
  spring channels, velocity-aligned vapour collar, facing-aware socket glow,
  animated day↔gold crossfade (needs dual relief sampling), touch minimap,
  relief-map mask channel regeneration.

## Verification

- `npm test`: flight 344,408 ticks; suit 123,628 ticks; hover drift 0.0002 m;
  allocator worst residual 0.0033; 11-rate determinism green.
- Browser suites all pass: `suit`, `gamepad`, `browser`, `live`, `mouse-route`,
  `mouse`, `mobile`, `ui`, `performance`. (Two integration bugs were caught by
  the suites and fixed before commit: notice/stats overlap at 667×375 from the
  taller STAB pill, and a `sat()` compile error in the standalone LOW_SEA
  shader.)
- Performance (Radeon 8060S, test harness): 60.0 fps, p95 18.1 ms, 94 draw
  calls, ~175k triangles (cloud draw-range trims). Standalone build 4,633,975
  bytes.
- Reference captures: `verification/hq-*.png`, `verification/suit-*.png`,
  `verification/ui-*.png` (regenerated).
