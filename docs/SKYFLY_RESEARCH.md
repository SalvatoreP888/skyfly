# Skyfly · Twenty studies in powered flight

**What makes the suit feel powerful?** A pilot should be able to pick a gap between two buildings, arc through it, turn the engines off, keep moving, tumble, and light the suit again before hitting the river. Three things sell that sequence. The world gives a clear sense of scale. The pilot's body anticipates each change of direction. The physics preserves consequences until the player takes action.

**The recommendation** is a hybrid. Use directional thrust to build momentum, gravity and air resistance to shape a coast, and an articulated body for power loss. Keep a velocity controller for deliberate braking and optional assistance. A purely kinematic controller makes hovering easy but can erase momentum. An unassisted rigid body with four independent thrust inputs makes balancing the suit the player's main task. A learned full-body controller would require training data, time to train, and a reliable fallback. A hybrid gives those different jobs to systems we can test separately on the web.

## Who controls the flight path?

Three automatic responses made it hard to choose a path. Releasing the throttle commanded a stop. Moving the view redirected travel. Reaching the outer edge initiated a turn back toward the city.

**Momentum** is now the default for both pilots. Forward thrust corrects sideslip in proportion to the input. Ease off with the mouse wheel or the left stick to carry more speed through a turn. A sideways burst preserves forward motion. Release the throttle and the pilot glides with drag, residual lift and gravity. The winged circle shows the actual path when it diverges from the aim. Press **B** or pull back on the stick to hover. **T** restores the earlier Assisted controller.

### Looking back during a glide

After four seconds of level thrust, release and turn the view 120°. These are Atlas’s results one second later. The two lower speed settings begin at 810 m and Stratos begins at 35 km. Both pilots kept the original heading at all three speeds.

| Setting | Entry | After 1 s | Forward travel | Drop |
| --- | ---: | ---: | ---: | ---: |
| Street | 47.00 m/s | 46.01 m/s | 46.36 m | 2.55 m |
| Sonic | 455.97 m/s | 359.43 m/s | 403.46 m | 2.38 m |
| Stratos | 2,679.57 m/s | 2,648.20 m/s | 2,663.69 m | 2.53 m |

A 125 ms brake tap then stopped Atlas within 10.79 m in Street. A five-second loop ended 5.62 m from the start for Atlas and 9.18 m for Dhor. His hammer leads his body through a wider arc. Hard direct impacts can interrupt either pilot’s flight. Press **J** to inspect the last eight seconds, including every articulated joint during a shutdown.

[Reproduce the trials](https://github.com/SalvatoreP888/skyfly/blob/main/test/skyfly/measure.mts) · [Recorded results](https://github.com/SalvatoreP888/skyfly/blob/main/docs/evidence/skyfly-momentum.json). These trials measure motion. Comfort and enjoyment still need human playtesting.

## Turning under thrust

A pilot turns right to face a side street while holding full thrust. Should the suit pull them into the turn, or let them slide past the opening? A small change in the controller makes the difference visible.

Start in Street mode at 810 m, pointing horizontally. Hold full thrust for two seconds. Rotate the aim 90° right in a single simulation tick and keep thrusting. The table gives the components of velocity half a second later. Forward refers to the original direction. All values are in metres per second.

| Pilot | Handling | Forward at entry | Forward | Right | Down |
| --- | --- | ---: | ---: | ---: | ---: |
| Atlas | Assisted | 46.96 | 8.20 | 44.76 | 0.00 |
| Atlas | Momentum | 47.00 | 11.64 | 33.88 | 0.00 |
| Atlas | Acro | 47.00 | 46.43 | 33.78 | 23.85 |
| Dhor | Assisted | 46.96 | 10.96 | 43.30 | 0.00 |
| Dhor | Momentum | 47.00 | 21.56 | 39.98 | 0.00 |
| Dhor | Acro | 47.00 | 51.05 | 37.07 | 23.84 |

**Momentum** corrects sideslip. In [a second trial](https://github.com/SalvatoreP888/skyfly/blob/main/docs/SKYFLY_VERIFICATION.md#partial-thrust) Atlas entered at 47 m/s. Half a second after turning, he retained 45.36 m/s along the original course at 2% thrust and 11.64 m/s at full thrust. **Acro** leaves the correction to the pilot. Gravity acts throughout the Acro run. Dhor’s hammer continues pulling while it swings.

### Trying it over the city

Press **Y** at altitude to enter Acro. Roll with **Q** or **E**, release halfway, and keep flying upside down. On touch, select Acro in Handling and hold the roll button. Drag left to reverse it. The orientation persists until you steer again. Brake to level out. The suit follows three local axes, so the up control pushes sideways during a quarter roll.

To inspect the scenery while keeping the thrust axis fixed, use right drag or drag from the camera button. [Read the measurements](https://github.com/SalvatoreP888/skyfly/blob/main/docs/evidence/skyfly-handling.json) or [inspect the rotation code](https://github.com/SalvatoreP888/skyfly/blob/main/game/sim/attitude.ts).

## How to read the evidence

Twenty investigations covered implementation examples, simulations, academic leads and proposed playtests. The measurements below describe specific development snapshots, including bugs found **before** fixes. Several probes intentionally inject extreme speeds. They aren't measurements of a real jet suit, physical phone performance, or player enjoyment.

**Inspected** links point to code or material examined in the studies. **Reading leads** identify background material known through prior work or secondary sources. These leads remain unverified. Proposed tests and numerical tuning targets are design judgments. All timing measurements come from the game or the named test material.

## What to build around

| Approach | Where it helps | Decision for Skyfly |
| --- | --- | --- |
| Kinematic pose and inverse kinematics | Immediate response, deliberate silhouettes, planted boots | Drive the suit while powered or walking. Give the chest, hands, hips and feet different roles. |
| Physical joints with angular drives | Reactions to external forces while pursuing a target pose | Use passive joints after shutdown. An active drive fighting the tumble would undermine the power switch. |
| Motion matching and inertial blending | Find a good next movement from examples and preserve velocity across the transition | Borrow the transition principle. A searchable library needs representative hover, flight, brake, landing and interrupted recovery data. |
| Learned imitation and skill selection | Recover from many initial poses with trained skills | Consider for a future ground recovery. Selection starts only after the player requests power. |
| Acceleration-limited velocity control | Hover, climb, strafe and stop accurately | Keep gravity and drag in the integration. Apply an assisted thrust command at each fixed step. |
| Turn-rate guidance | Preserve momentum through a fast change of direction | Steer along an arc while throttling independently. Prioritize an explicit brake. |

These choices draw on the [two-body active ragdoll design](https://github.com/sergioabreu-g/active-ragdolls), [Holden's trajectory query and contact locks](https://github.com/orangeduck/Motion-Matching/blob/main/controller.cpp), its [position and orientation springs](https://github.com/orangeduck/Motion-Matching/blob/main/spring.h) and [Peng et al., section 10.2](https://doi.org/10.1145/3197517.3201311). The latter reports a composite policy selecting recovery skills after falls. The player-controlled trigger here is a game design decision.

For a future collection of paired poses, [La Forge's benchmark notes](https://github.com/ubisoft/ubisoft-laforge-animation-dataset#evaluation-metrics) distinguish orientation error, position error and frequency content. The present checks use joint separation, surface clearance, launch framing and displacement on restart. No training set or third-party movement clips are bundled.

## Assisted flight measurements

Run `npm run measure` for all three handling modes. This comparison uses Assisted. Turn the commanded heading by 180° after four seconds of level flight. Separately, start from the same speed and measure distance until velocity falls below 1 m/s. Street and Sonic start at 800 m world height, Stratos at 35 km.

| Flight mode | Entry speed | Slowest in reversal | Release to stop | Brake to stop |
| --- | ---: | ---: | ---: | ---: |
| Street | 46.97 m/s | 43.10 m/s | 17.41 m | 7.38 m |
| Sonic | 450.00 m/s | 413.32 m/s | 236.18 m | 97.89 m |
| Stratos | 2,677.96 m/s | 2,453.89 m/s | 1,521.74 m | 611.33 m |

The road test retained 199.55 m/s one tick after a 200 m/s cut at each of four hip heights. In three ten-second shutdowns the largest measured gap between joint anchors was 2.13 mm. On restarting, the first visible hip displacement was 47.48 mm on the roof and 8.29 mm on the river. Twenty more cuts tested four starts and five maneuvers. Both wrists stayed within 65.9° of the forearms after the first 65 ms. These tests sampled each physics tick.

On the bridge approach, both Street and Sonic passed underneath at constant height, 14.58 and 2.45 seconds after leaving hover. The vertical test reached 85 km in 42.95 seconds and returned from the powered ceiling to the roof in 41.65 seconds. The descent peaked at 358.2 kPa. All times are simulation time.

## The body

### 01 · Make the first frame of recovery continuous

An early restart moved the hip 82 cm in one tick on the roof and 2.35 m on water. Collision clearance was moving the visible body. First find a safe position for the upright collision volume, then measure the offset back to the last displayed hip. Decay that offset while carrying the joints' recent angular motion into the new pose. A second cut during recovery must start from the body actually on screen.

With hundreds of authored motions, an animation database and motion matching would be worth evaluating. For a small procedural rig, use the preceding two poses and compare position, angular velocity and joint separation on either side of a switch.

[Holden’s analysis of damping](https://theorangeduck.com/page/spring-roll-call) shows how a spring can pass the target before settling. Atlas’s legs use a damping ratio of 0.59 to follow through, while his shoulders use 0.78 for a quicker stop. At 120 Hz, each step updates velocity before position, the semi-implicit Euler method in [Fiedler’s integration comparison](https://gafferongames.com/post/integration_basics/). The values are tuning choices for Skyfly.

Also inspected [Three.js quaternion interpolation](https://github.com/mrdoob/three.js/blob/r180/src/math/Quaternion.js). Reading lead on [anticipation and follow-through](https://doi.org/10.1145/37401.37407).

### 02 · Give shutdown its own physics

At Park Avenue an early 200 m/s horizontal power cut at hip height 1.22 m immediately reduced speed to 24 m/s, with no contact. At 1.24 m the same cut retained 199.37 m/s. A generous collision search box had been treated as proof of impact. Use the box to find candidates and sweep each moving limb before switching to contact physics. Keep bulk motion separate from small joint coordinates at high speeds.

One passive fall showed 178° of wrist rotation against a 48° soft target. The rebuild anticipates joint limit violations, applies opposing angular impulses and adds a hard stop for wrists trapped under the torso. The stop eases in as the hands release their powered pose. Sliding off a roof restores free fall with the remaining momentum. The pilot decides when to restart. A future grounded recovery could choose prone or supine bracing from the chest direction.

Inspected [Jolt swing/twist limits](https://github.com/jrouwe/JoltPhysics/blob/master/Jolt/Physics/Constraints/ConstraintPart/SwingTwistConstraintPart.h), [MuJoCo humanoid constraints](https://github.com/google-deepmind/mujoco/blob/main/model/humanoid/humanoid.xml) and [DeepMimic, section 10.2](https://doi.org/10.1145/3197517.3201311).

### 06 · Make the hands explain the maneuver

The first plume pointed along the fingers, sometimes 67–71° away from the palm normal in hover. A synthetic full brake at 70 m/s pushed the discrepancy above 150°. Orient the wrist toward the desired thrust axis. Derive the first few centimeters of the plume from the actual palm. Airflow can bend it farther downstream.

In the original [right-to-left reversal](https://github.com/SalvatoreP888/skyfly/blob/main/docs/SKYFLY_VERIFICATION.md#how-the-pilots-change-direction), Atlas's chest and hips switched direction only one physics tick apart. The new rig measures acceleration in the pilot's control frame. Separate damped springs drive the shoulders, belt and boots. The chest now turns 14 ticks ahead of the hips. The outside arm opens as the inside knee bends. During a hard stop the right palm leads the left. Both wrists stay inside a limited range of motion, including when the desired jet direction reverses.

Dhor's hammer used to trail the change in velocity by 308 ms while the elbow stayed at 10°. The head now sweeps toward the thrust request first. The pulling direction follows it at a lower angular speed. As the elbow extends the grip takes the load. In the new reversal the mallet crosses the centerline about 117 ms before his velocity turns left. The arm solver includes the shaft beyond the wrist in its reach and checks the upper arm and forearm against the helmet.

Inspected the rig, its pivot file and the plume shader. Reading leads include [USPA freefall instruction](https://www.uspa.org/SIM/4) and [Gravity Industries' arm-directed jets](https://gravity.co/). A turbine and a fictional palm nozzle have different axes.

### 11 · Measure a reference without guessing at depth

Use actual frame presentation times. An FFprobe trial on a variable-rate sample returned 0, 40, 200 and 320 ms. Dividing frame number by a nominal frame rate would misplace those events. Split at edits. Mark last contact, first clearance, maximum extension, settled glide, brake onset and maximum flare. Record uncertain frames as ranges.

Track visible joints relative to the pelvis, normalize by projected torso length, and log horizon roll separately. A single shot cannot uniquely determine depth or twist. Validate a new animation on intermediate silhouettes that were left out during tuning. The [flight references on Tenor](https://tenor.com/search/ironman-flying-gifs) include a side-on pass with a shallow arch through the torso and a bank with uneven hand positions. Those silhouettes informed the trim and brake poses. The timings above come from the simulation. Skyfly uses its own meshes and joint rotations.

Inspected FFprobe timing output. Reading leads include [monocular pose ambiguity](https://openaccess.thecvf.com/content_CVPR_2019/html/Li_Generating_Multiple_Hypotheses_for_3D_Human_Pose_Estimation_With_Mixture_CVPR_2019_paper.html) and [Gleicher on motion retargeting](https://doi.org/10.1145/280814.280820).

### 12 · Plant the boots before selling the launch

A vertex probe of the original walk cycle found up to 56 mm of ground penetration at 3.7 m/s and 77 mm at 8.6 m/s. The lowest part of the boot is about 128 mm below the ankle. Include the mesh in clearance tests. Advance stride with distance traveled. Keep the foot on the floor during stance and let it move on the return swing. For a two-link leg, solve knee position by the cosine law with a forward bend constraint. Release the planted foot when crossing a roof edge.

Inspected [Johansen's locomotion system](https://github.com/runevision/LocomotionSystem) and [Ozz two-bone IK](https://github.com/guillaumeblanc/ozz-animation/blob/master/src/animation/runtime/ik_two_bone_job.cc). Reading leads include [running biomechanics](https://doi.org/10.1016/S0966-6362%2897%2900038-6) and [footskate cleanup](https://research.cs.wisc.edu/graphics/Gallery/kovar.vol/Cleanup/).

## Steering, contact and camera

### 03 · Separate turning from braking

In a level turn at 800 m, a single velocity-error controller dropped Street speed from 47 to 33 m/s on a 90° command. A 180° command drove it below 1 m/s. The acceleration vector took the shortest route through velocity space, which passed through a stop. A pilot trying to carve a turn sees a stall.

Use vector control in hover and while landing. At speed, steer the direction of velocity with a bounded turn rate, then change its magnitude with the throttle. Give braking priority. Compare heading error, minimum speed, turning radius and stopping distance on the same routes. A separate constant-speed prototype suggested minimum radii of about 12 m in Street and 225 m in Sonic. Streets and open water call for different tactics.

Inspected [ArduPilot L1 guidance](https://github.com/ArduPilot/ardupilot/blob/master/libraries/AP_L1_Control/AP_L1_Control.cpp), [PX4 smoothing](https://github.com/PX4/PX4-Autopilot/blob/main/src/lib/motion_planning/VelocitySmoothing.cpp) and [Ruckig](https://github.com/pantor/ruckig). Academic leads include [Park et al.](https://doi.org/10.2514/6.2004-4900) and [Berscheid and Kröger](https://arxiv.org/abs/2105.04830).

### 04 · Keep the pilot in charge of the horizon

A right turn in a nearly vertical dive caused 46°/s of apparent camera roll with reduced motion enabled. Yaw becomes twist near the vertical. The chase framing angle also pushed an 82° dive past straight down. Limit the framing tilt, measure twist around local camera Z and compensate near vertical. Unwind gently on leveling. Let the character roll farther than the camera.

On narrow screens, a hard sideways thrust could swing the hammer out of frame. Project a sphere enclosing the hammer head against the four edges of the camera view. Ease the camera back and across when the hammer approaches an edge. With reduced motion, reserve that extra space in advance. Sweep the camera arm for obstructions after adjusting the shot.

Inspected [Godot's spring arm](https://github.com/godotengine/godot-docs/blob/master/tutorials/3d/spring_arm.rst) and [W3C guidance on motion](https://github.com/w3c/wcag/blob/main/understanding/21/animation-from-interactions.html). Secondary leads on [stable references](https://doi.org/10.1109/VR.2018.8446210) and [peripheral masking](https://doi.org/10.1109/3DUI.2016.7460053) concern VR. Their comfort thresholds need independent browser testing.

### 13 · Test the entire path through the city

At 2,680 m/s the suit can travel 22.3 m per 120 Hz tick. A vertical stress test starting at (67, 545.01, 2688) passed through a 522.787 m needle because the broad phase only checked the starting height. Cull using both ends of the sweep. Resolve wall-normal speed while keeping tangential motion. Check the actual distance to a wall after rebound. Suppressing thrust for five meters left the suit hanging 2.83 m away.

Test recovery at the exact center of a collider. The sign of zero gives no escape direction. Use full bounds, a deterministic tie break, and another clearance check after water recovery.

Inspected [Wang et al. on continuous collision tests](https://continuous-collision-detection.github.io/tight_inclusion/CCD-benchmark-paper-350ppi.pdf), [Jolt's virtual character](https://github.com/jrouwe/JoltPhysics/blob/master/Jolt/Physics/Character/CharacterVirtual.cpp) and [Rapier's controller](https://github.com/dimforge/rapier/blob/v0.17.2/src/control/character_controller.rs).

### 17 · Make the sky change how the suit flies

Use local sound speed for Mach, a logarithmic interpolation of relative density and altitude-dependent gravity. A candidate speed envelope based on dynamic pressure, q = ½ρv², reduced peak pressure in a scripted descent from 2,359 to 358 kPa. Climbing from the roof to 85 km took 43.1 seconds versus 36.1 seconds. That trade buys more warning on re-entry. The 320 kPa target in that trial is a game-tuning choice. Human acceleration limits would make these trajectories impossible.

Predict the edge of the playable area using outward velocity. Turn gradually while keeping brake and pitch available. Cutting power must still work during a return.

Inspected [US Standard Atmosphere implementation](https://github.com/nollety/ussa1976) and [OpenSteer prediction](https://github.com/meshula/OpenSteer/blob/master/include/OpenSteer/SteerLibrary.h). Reading leads include [Sutton and Graves on heating](https://ntrs.nasa.gov/citations/19720003329) and [NASA on dynamic pressure](https://www.grc.nasa.gov/www/k-12/BGP/dynpress.html).

## Reading speed and place

### 05 · Let pilots learn the map by sight

Both stepped towers are visible from the launch roof. Give each a different crown and trim pattern. Mark the home roof so it can be found on the return. A Street pilot covers a 96 m block in about two seconds. Show a turn one block early. Test the route from Park Avenue to the west bridge, then ask pilots to find their way back without text.

All four bridges have roughly 18 m of width through the towers, with vertical openings centered at 56, 92 and 123 m. A scripted turn begun 32 m early cleared the lower openings with a precise heading correction. Releasing after a fixed 122 ticks clipped the second towers. The beams, lamps and daylight beyond the bridge should make that difference visible.

Inspected the generated city and ran Rapier routes. Reading leads include [Lynch's city legibility](https://mitpress.mit.edu/9780262620017/the-image-of-the-city/), [Janzen and van Turennout on objects at decision points](https://doi.org/10.1038/nn1257) and [level design metrics](https://book.leveldesignbook.com/process/blockout/metrics).

### 07 · Give speed a physical scale

Features close to the observer move through the image quickly. Regular windows, lane dashes, lamps and bridge hangers provide a scale across speeds. A streak field that expands from screen center during a sideways pass tells the wrong story. Move particles opposite relative velocity. Keep the center free so players can see looming obstacles. At high altitude the atmosphere should thin, leaving the cloud deck and instruments to convey motion.

In the initial effect both 300 and 456 m/s produced identical streak speed and opacity. Compare silent, unlabeled clips at those speeds in both views. Can pilots tell which is faster? Repeat at 35 and 47 m/s at street level.

Inspected the simulator's camera and effects. Reading leads include [Larish and Flach on visual speed](https://doi.org/10.1037/0096-1523.16.2.295) and [Lee on time to contact](https://doi.org/10.1068/p050437).

### 08 · Make the power switch audible

Give propulsion, airflow and surface proximity separate sound sources. Tie the motor to thrust and wind to speed times the square root of relative density. That quantity scales with the square root of dynamic pressure. Drop the motor quickly on cut and let wind continue. On crossing Mach 1, a brief crack, second impact and low thump give feedback. Rearm below Mach 0.92 to prevent repeated triggering around the threshold. This is cinematic feedback for the pilot. A real observer hears a passing shock.

Inspected [Three.js audio smoothing](https://github.com/mrdoob/three.js/blob/r180/src/audio/Audio.js) and both local sound systems. Reading leads include [Lighthill on aerodynamic sound](https://doi.org/10.1098/rspa.1952.0060) and [Web Audio activation](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Best_practices).

### 09 · Connect the roof to near space

At 86 km over a sphere of radius 6,371 km the horizon dips 9.36° and lies about 1,050 km away. Match ground and sky at the tangent. With altitude h, radius R, q = h(2R + h) and b = −direction.y × (R + h), the near ground distance is q/(b + √(b² − q)) when b ≥ √q. This form avoids subtracting two large, nearly equal numbers near sea level.

Use a separate cloud shell to prevent a flat cloud plane projecting into space. Integrate local haze through the air between camera and surface. Preserve recognizable rivers as detailed geometry gives way to distant ground color. Check horizontal and straight-down views at cloud height, 23, 78 and 86 km.

Inspected [Bruneton's atmospheric functions](https://github.com/ebruneton/precomputed_atmospheric_scattering/blob/master/atmosphere/functions.glsl) and [Hillaire's 2020 atmosphere shaders](https://github.com/sebh/UnrealEngineSkyAtmosphere/tree/master/Resources).

### 14 · Remove details before removing silhouettes

In an early headless test, selecting and packing city boxes took 0.25–0.47 ms per static update. That cost excludes actual drawing. The initial low-detail pass retained 27 Park Avenue towers whose visible bases it had discarded. Keep base support and crown shapes together. Cull small roof details first. Budget pixels separately and change resolution slowly to avoid oscillation.

Measure full frame intervals and missed refreshes during the same turns and impacts on real hardware. The 95th percentile helps expose stutters that an average conceals.

Inspected [Cesium screen error](https://github.com/CesiumGS/cesium/blob/main/packages/engine/Source/Scene/Cesium3DTile.js), [Three.js level-of-detail switching](https://github.com/mrdoob/three.js/blob/r180/src/objects/LOD.js) and [Khronos render-pass guidance](https://github.com/KhronosGroup/Vulkan-Samples/blob/main/samples/performance/render_passes/README.adoc).

### 16 · Keep the spray identical at different refresh rates

A 42 m/s water skim emitted 210, 420 or 840 particles per second at 30, 60 or 120 updates per second. Use fractional births per elapsed second and interpolate along the path. Test for stable density at all three rates. Keep the wake on the water so it traces the turn even when the pilot has moved on.

Separate condensation from the sonic event. Loaded turns can show short shoulder wisps. Reduce their strength in thin air and clear them on respawn. A true exhaust contrail model needs atmospheric and engine data.

Inspected [Godot trail rendering](https://github.com/godotengine/godot-docs/blob/master/tutorials/3d/particles/trails.rst), [Three.js refraction](https://github.com/mrdoob/three.js/blob/r180/examples/jsm/shaders/WaterRefractionShader.js) and [pycontrails](https://github.com/contrailcirrus/pycontrails/blob/main/pycontrails/models/sac.py). Academic lead from that implementation is [Schumann on exhaust condensation](https://doi.org/10.1127/metz/5/1996/4).

## Control and replay

### 10 · Treat a tap, swipe and held stick differently

At 120 physics steps per second, replaying one frame's cut command on four ticks switched off, on, off, on. Reusing a 90° swipe across every step yielded 360°, 180° and 90° at 30, 60 and 120 fps. Queue individual taps, distribute angular displacement once and sample held controls on every step. Associate roles with pointer IDs. Cancel on blur, rotation, pointer cancellation and lost capture.

Inspected [Luanti touch controls](https://github.com/luanti-org/luanti/blob/master/src/gui/touchcontrols.cpp), [Roblox thumb zones](https://github.com/Roblox/creator-docs/blob/main/content/en-us/ui/position-and-size.md#thumb-zones) and [W3C pointer cancellation](https://github.com/w3c/wcag/blob/main/understanding/21/pointer-cancellation.html). Reading leads on [thumb target size](https://doi.org/10.1145/1152215.1152260) and [reach](https://doi.org/10.1145/2556288.2557354) concern one-handed use. Two-thumb play needs device trials.

### 15 · Give the pilot time to act

At 80 m/s down with 40 m clearance there is roughly half a second left. The original warning missed this case. Use time to contact, ignore gentle touchdowns and prioritize the action that can help. With power off, restart takes precedence over braking. Delay clearing the warning to limit chatter. Scale the speed meter by the currently available speed ceiling. Use different thresholds to enter and leave Mach display.

Inspected the HUD and flight controller. Reading leads include [FAA display guidance](https://www.faa.gov/documentLibrary/media/Advisory_Circular/AC_25-11B.pdf), [flightcrew alerting](https://www.law.cornell.edu/cfr/text/14/25.1322) and [W3C contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html). Game thresholds require their own tests.

### 18 · Make every input safe to release

An isolated 720 × 320 Chromium test found that Space on the focused Pause button triggered rise. Closing Settings could lose focus or leave a control above the visible panel. Keep gameplay focused on the canvas. Preserve native button behavior and return keyboard focus to each opener. Test click-only rise and descent, hold release, interrupted touches and small-height scrolling.

Reading leads include [ARIA button behavior](https://www.w3.org/WAI/ARIA/apg/patterns/button/), [modal focus](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/), [single-character shortcuts](https://www.w3.org/WAI/WCAG22/Understanding/character-key-shortcuts.html) and [Xbox input guidance](https://learn.microsoft.com/en-us/gaming/accessibility/xbox-accessibility-guidelines/107). This is a usability study, with no conformance claim.

### 19 · Find out whether it is fun

A proposed 15-minute test compares two versions with one difference, such as braking assistance. Recruit eight pilots per input type, half new to flight games. Counterbalance order. Give 45 seconds of practice in each. Stop for discomfort. Ask for consent before recording.

1. Turn at a marked street corner and hover over a crossing for two seconds.
2. Break Mach 1 above water, brake over a distant marker, then face the city.
3. Ask when they felt powerful and when they lost control. Record ease and enjoyment separately. Offer a choice to stop or freely fly either build for 90 seconds.

Pair ratings with collisions, error at the first stable hover, time to brake and frame intervals. A crash can be fun. A clean run can be boring. Voluntary replay adds evidence, and no human outcome is available yet.

Reading leads include [Ryan, Rigby and Przybylski on game motivation](https://doi.org/10.1007/s11031-006-9051-8), the [Intrinsic Motivation Inventory](https://selfdeterminationtheory.org/intrinsic-motivation-inventory/) and the [Single Ease Question](https://measuringu.com/seq10/).

### 20 · Give players a reason to try the same bridge twice

Scripted runs from East River placed the first bridge center 14.58 seconds away in Street and 2.45 seconds away in Sonic. Both straight runs passed underneath. Holding climb for two seconds in Street cleared the road by about 16 m. Descending for one second produced a splash and 1.5 m skim. One start point supports three decisions.

Show the openings from a distance. Let a curving wake record the pass. Offer an instant return to a favorite approach and let people freeze a mid-roll shot. Leave the sandbox free of compulsory objectives. Test whether pilots voluntarily repeat a route, change their approach or prefer to explore.

Inspected [Veloren's glide state](https://github.com/veloren/veloren/blob/master/common/src/states/glide.rs) and [FlightGear's modeled thermals](https://github.com/FlightGear/flightgear/blob/next/src/AIModel/AIThermal.cxx). Reading leads include [Superflight](https://store.steampowered.com/app/732430/Superflight/) and the game motivation study above. Neither predicts retention in Skyfly.

## What jet-powered robots teach us

The [iRonCub 3 authors](https://github.com/ami-iit/paper_gorbani_mohamed_2025_ironcub3#abstract) distinguish simulated trajectory tracking from physical liftoff. That distinction matters for Skyfly. A real flying humanoid can teach us how posture and thrust interact. The game’s speed and maneuver limits are fictional.

### A body changes its drag as it tumbles

Paolino et al. describe wind tunnel measurements, airflow simulations and learned models in their [research summary](https://github.com/ami-iit/paper_paolino_2024_nature_learning-aerodynamics-control#abstract). Their [published model for a cylindrical segment](https://github.com/ami-iit/paper_paolino_2024_nature_learning-aerodynamics-control/blob/main/aerodynamic-controllers/whole-body-aerodynamics-flight/src/Classes/aeroModel.m#L64-L81) blends end-on and broadside drag with the cube of the sine of the angle to the flow.

Skyfly uses that angular relationship. Every unpowered tick, each of 15 segments contributes according to its orientation and side area. The resulting drag scales with density and speed squared. The suit uses game-specific coefficients and ignores shielding between limbs.

| Posture at cutoff | Entry | After 0.25 s | After 0.50 s |
| --- | ---: | ---: | ---: |
| Upright | 200 m/s | 182.27 m/s | 169.25 m/s |
| Streamlined | 200 m/s | 189.63 m/s | 178.57 m/s |

These are simulated hip speeds at 800 m world height. The test holds hover or forward for four seconds, sets identical horizontal speed and cuts power. Each body is free to rotate. See `poseCutAt200Mps` in the measurements.

### Where assistance should end

The [Gorbani et al. conference poster](https://github.com/ami-iit/paper_gorbani_2025_humanoids_multi-rate-mpc-ironcub/blob/main/misc/poster/posterHumanoids.pdf) describes a MuJoCo experiment with 200 Hz joint commands and 10 Hz jet commands. The authors report smaller tracking oscillations than with a single rate. In Skyfly the player can steer immediately while the body, engine sound and plume settle at different speeds. The game advances physics at 120 Hz.

Nava and Pucci’s [fault detector](https://github.com/ami-iit/paper_nava_2023_icra_fault-control-ironcub/blob/main/software/momentumBasedFailureControl/src/fault_detection/turbinesFailureDetector.m) looks for a sustained discrepancy in turbine speed. Their [controller](https://github.com/ami-iit/paper_nava_2023_icra_fault-control-ironcub/blob/main/software/momentumBasedFailureControl/src/control/flyingMomentumControl.m#L354-L368) changes its priorities after a failure. An intentional shutdown has a different goal. **X** removes thrust on the next simulation tick and blocks automatic recovery.

## Learning motion from examples

### What can a single clip tell us?

[Peng et al., SFV](https://doi.org/10.1145/3272127.3275014) reconstruct motion from video and train a physical character to imitate it. Missed limb extension spoiled some skills. Global displacement was difficult to estimate with a moving camera. For a tracking shot, mark the chest angle, wrist spread and timing of each motion. Measure speed separately against the environment when distance and camera movement are known.

[Starke et al., Codebook Matching](https://doi.org/10.1145/3658209), section 7.2, show how identical upper-body signals can produce different plausible leg poses. [MaskedMimic](https://doi.org/10.1145/3687951) can use sparse joint targets, a path or steering input. Its authors still report jitter and problems with difficult acrobatics. In a game, hidden knees must respect ground clearance even when they appear convincing from behind.

### Which pose comes next?

[DeepPhase](https://github.com/sebastianstarke/AI4Animation/blob/master/Media/SIGGRAPH_2022/Paper.pdf) learns separate rhythms for parts of the body. It can help align two movements. It still needs guidance on which skill to perform. In Skyfly, distance traveled drives the step cycle and the player decides when to interrupt it with a launch.

[Peng and van de Panne](https://doi.org/10.1145/3099564.3099567) compared four ways to specify actions in simulated two-dimensional gaits. Local feedback around joint targets often improved learning. A useful experiment for this rig is to give powered joints target angles and disable their drives on cutoff. Current powered poses are procedural. The ragdoll uses passive joint stops.

### When is a recovery successful?

[AMP](https://doi.org/10.1145/3450626.3459670) learns a movement style while pursuing a task. Its authors report that a policy can favor only a few examples. [ASE](https://doi.org/10.1145/3528223.3530110), section 10.7, reports recovery across 500 disturbance trials. Its success criterion used root and head height. The authors also observed implausibly energetic spins and flips.

**A better test for this game** starts the recovery clock when the pilot requests power. Track time to clear the surface, time to face the intended direction, and the largest visible jump at ignition. Watch a random sample from the side. A fast recovery that snaps the body through a railing should fail.

The papers above were inspected directly. None tested this game, its flight envelope or its controls. Skyfly ships without trained policies or motion-capture libraries.
