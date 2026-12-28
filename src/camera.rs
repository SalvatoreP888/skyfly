//! Chase / cockpit / visor camera — pure math port of the TS view camera
//! (`src/render/view.ts`, aircraft + suit branches), producing a
//! [`crate::terrain_render::Camera`]. No GPU / web-sys dependency, so this
//! is unit-testable natively and deterministic for a given dt sequence
//! (no wall clock; shake uses time accumulated from the dt's passed in).
//!
//! Conventions (shared with `terrain_render::Camera`):
//! - yaw: 0 faces -Z, forward = (sin yaw * cos pitch, sin pitch,
//!   -cos yaw * cos pitch). `CamTarget::yaw` is a heading in this
//!   convention (TS suit `yaw` / aircraft `course`, both
//!   `atan2(dx, -dz)`), `pitch` is the flight-path angle (TS `gamma`,
//!   positive up), `bank` is TS `bank`.
//! - roll: `terrain_render::Camera.roll` carries the TS `rotateZ`
//!   coupling (positive = camera counter-clockwise on screen, matching
//!   three.js `rotateZ`): aircraft chase `-bank * 0.19`, suit chase
//!   `-clamp(bank, ±0.5) * 0.105` (TS: `clamp(-bank,±0.5)*0.3*0.35`
//!   capped ±0.31), cockpit/visor full `-bank`. All use the bank damped
//!   at 4.5/s (TS `this.bank`), which also reduces the yaw follow rate
//!   by up to 35% in a hard bank. Menu roll is 0. (Prompted deviation:
//!   TS visor roll is only `clamp(bank,±0.5)*0.12`; here visor carries
//!   the full damped bank like the aircraft cockpit.)
//!
//! TS constants mirrored (view.ts):
//! - yaw follow: aircraft `1-exp(-6.3 dt)`, suit (`4.1`); pitch damp
//!   4.4 / 4.2; bank damp 4.5. All exponential (frame-rate independent).
//! - aircraft chase: trailing pitch `pitch - 0.305`, framed length
//!   `max(12.3, chase / (tan(fov/2) * aspect *
//!   clamp(0.362 / (aspect/1.55)^0.53, 0.306, 0.646)))`, look at the
//!   target then pitch up 0.117; FOV stretch `6° * clamp((speed-37)/65)`.
//! - suit chase: arm `max(2.5, 2.8 + 0.95*smooth(6,120,speed) +
//!   0.25*smooth(120,300,speed) - 0.45*landEase)`, side offset 0.45 m,
//!   height `0.72 - 0.06*smooth(8,40,speed) + 0.35*landEase`, terrain
//!   boom shortening along 3 samples, boom re-extends at damp 2.5;
//!   velocity look-ahead `vel*0.045` clamped to 1.9 m, look point
//!   `y + 0.58 + vel.y*0.045*0.35`; near-ground land-ease hysteresis
//!   (engage <4.5 m AGL & <12 m/s, release >6 m / >=16 m/s, damp 5).
//! - suit FOV feel: `speedFeel` damped to `smooth(100,350,speed)` at
//!   attack 3.5 / release 2.5; boost-entry kick 3° decaying 6°/s;
//!   kick term `min(15°, 12°*speedFeel + 3°*burner + kick)`.
//! - visor (suit cockpit): eye (0, 0.805, -0.06), pitch
//!   `clamp(pitch*0.55, ±0.6)`, FOV `74°/82° + 5°*smooth(60,250,speed)
//!   + 3°*burner`.
//! - aircraft cockpit: eye (0, 0.812, -0.138) in body frame, view along
//!   body attitude pitched by -0.049, FOV 78°/87°.
//!
//! Deviations forced by the shared API / prompt (also noted inline):
//! - `CamTarget` carries no craft kind, quaternion, analog burner, or
//!   mouse-orbit offset. Aircraft-vs-suit chase is selected with
//!   [`ChaseCamera::set_suit_rig`] (default: aircraft); the integrator
//!   MUST call it for the Halcyon suit. Burner is approximated by the
//!   `boosting` bool. The body quaternion for cockpit/visor eye offsets
//!   is reconstructed as YXZ(yaw, pitch, bank) mirroring TS aircraft
//!   `aim()` (no alpha/slip). Orbit/elevation are 0.
//! - FOV bases follow the prompt (chase aircraft 0.98 rad, suit chase
//!   1.05, visor 1.15, cockpit 1.35) rather than the TS degree bases;
//!   the aircraft chase also gets the suit speedFeel/boost kick shape
//!   (speed/boost/mach widening), with total kick capped at +0.25 rad.
//!   Effective speed for the feel terms is
//!   `max(speed, |vel|, mach*343)` so callers that only fill some of
//!   those fields still get the widening.
//! - Aircraft chase length uses the mid-fleet TS `chase` parameter
//!   5.7 (fleet: 5.05 / 5.7 / 6.4) because there is no craft id.
//! - Ground clearance is a uniform `max(0, height) + 1.2 m` push-up in
//!   every mode (prompt), vs TS aircraft-chase-only +1.23 m and suit
//!   +0.45 m (the suit boom-shortening is kept on top of this).
//! - `reset()` snaps `speedFeel` to the current wanted value (TS
//!   zeroes it); a first `update()` without `reset()` also snaps, so
//!   there is never a swoop from the origin.

use crate::math::{clamp, clamp01, damp, smooth, wrap_angle, Quat, Vec3};

const DEG: f64 = std::f64::consts::PI / 180.0;
/// TS suit/aircraft speed of sound is altitude dependent (~340 m/s);
/// 343 is only used to fold `mach` into an effective speed.
const SOUND: f64 = 343.0;

const YAW_RATE_AIR: f64 = 6.3; // view.ts aircraft chase
const YAW_RATE_SUIT: f64 = 4.1; // view.ts suit ("~25% slower")
const PITCH_RATE_AIR: f64 = 4.4;
const PITCH_RATE_SUIT: f64 = 4.2;
const BANK_RATE: f64 = 4.5;
const BOOM_RATE: f64 = 2.5; // suit boom re-extension damp
const TRAILING_PITCH: f64 = 0.305; // aircraft: pitch - 0.305
const LOOK_UP: f64 = 0.117; // aircraft rotateX after lookAt
const GROUND_CLEARANCE: f64 = 1.2; // prompt (TS aircraft: 1.23)
const CHASE_PARAM: f64 = 5.7; // mid-fleet TS camera.chase
const MAX_KICK: f64 = 0.25; // prompt cap on chase FOV kick (rad)

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CamMode {
    /// Smoothed chase behind the target (aircraft framing by default,
    /// suit boom when `set_suit_rig(true)` was called).
    Chase,
    /// Aircraft cockpit: body-frame eye offset, body attitude view.
    Cockpit,
    /// Suit helmet visor: eye-socket offset, damped heading view.
    Visor,
}

#[derive(Clone, Copy, Debug)]
pub struct CamTarget {
    pub pos: [f64; 3],
    pub vel: [f64; 3],
    pub yaw: f64,
    pub pitch: f64,
    pub bank: f64,
    pub speed: f64,
    pub mach: f64,
    pub boosting: bool,
    pub mode: CamMode,
}

pub struct ChaseCamera {
    yaw: f64,
    pitch: f64,
    bank: f64,
    /// Chase arm after terrain shortening / extension smoothing (m);
    /// -1 = snap to wanted on next chase update (TS `boom = -1`).
    boom: f64,
    /// Suit-style smoothed speed 0..1 for FOV kick (attack/release damp).
    speed_feel: f64,
    /// Boost-entry FOV impulse (rad): TS 3°, decays 6°/s.
    boost_kick: f64,
    boost_latch: bool,
    /// Suit near-ground camera ease 0..1 (hysteresis state).
    land_ease: f64,
    /// Accumulated dt since reset; only used for the TS shake sines.
    time: f64,
    initialized: bool,
    /// false = aircraft framing (default), true = suit boom framing.
    suit_rig: bool,
}

impl ChaseCamera {
    pub fn new() -> Self {
        ChaseCamera {
            yaw: 0.0,
            pitch: 0.0,
            bank: 0.0,
            boom: -1.0,
            speed_feel: 0.0,
            boost_kick: 0.0,
            boost_latch: false,
            land_ease: 0.0,
            time: 0.0,
            initialized: false,
            suit_rig: false,
        }
    }

    /// Select suit-boom chase framing (Halcyon H1) instead of the
    /// default aircraft framing. `CamTarget` has no craft-kind field,
    /// so the integrator must call this once for the suit. The flag
    /// survives [`reset`](Self::reset).
    pub fn set_suit_rig(&mut self, suit: bool) {
        self.suit_rig = suit;
    }

    /// Snap all smoothed state onto the target (no swoop on the next
    /// update). Mirrors TS `View::reset`.
    pub fn reset(&mut self, t: &CamTarget) {
        self.yaw = t.yaw;
        self.pitch = t.pitch;
        self.bank = t.bank;
        self.boom = -1.0;
        self.speed_feel = smooth(100.0, 350.0, effective_speed(t));
        self.boost_kick = 0.0;
        self.boost_latch = t.boosting;
        self.land_ease = 0.0;
        self.time = 0.0;
        self.initialized = true;
    }

    pub fn update(
        &mut self,
        dt: f64,
        t: &CamTarget,
        world: &crate::world::World,
        aspect: f32,
    ) -> crate::terrain_render::Camera {
        let dt = if dt.is_finite() && dt > 0.0 { dt } else { 0.0 };
        let aspect = if aspect.is_finite() && aspect > 0.0 {
            aspect as f64
        } else {
            1.0
        };
        let p = Vec3::new(t.pos[0], t.pos[1], t.pos[2]);
        let vel = Vec3::new(t.vel[0], t.vel[1], t.vel[2]);
        let speed = effective_speed(t);
        let boosting = t.boosting;

        if !self.initialized {
            // First use without an explicit reset: snap, never swoop.
            self.reset(t);
        } else {
            self.time += dt;
            // Bank first (TS damp 4.5): it only modulates the yaw lag.
            self.bank = damp(self.bank, t.bank, BANK_RATE, dt);
            let yaw_rate_base = if self.suit_rig {
                YAW_RATE_SUIT
            } else {
                YAW_RATE_AIR
            };
            let yaw_rate = yaw_rate_base * (1.0 - 0.35 * clamp01(self.bank.abs()));
            self.yaw += wrap_angle(t.yaw - self.yaw) * (1.0 - (-yaw_rate * dt).exp());
            let pitch_rate = if self.suit_rig {
                PITCH_RATE_SUIT
            } else {
                PITCH_RATE_AIR
            };
            self.pitch = damp(self.pitch, t.pitch, pitch_rate, dt);
            if self.suit_rig {
                // Suit near-ground ease with hysteresis (view.ts).
                let agl = p.y - world.height(p.x, p.z).max(0.0) - 0.97;
                let wanted =
                    if self.land_ease > 0.5 {
                        agl < 6.0 && speed < 16.0
                    } else {
                        agl < 4.5 && speed < 12.0
                    };
                self.land_ease = damp(self.land_ease, if wanted { 1.0 } else { 0.0 }, 5.0, dt);
            }
            // Suit FOV feel state (also drives the unified aircraft kick).
            let feel_wanted = smooth(100.0, 350.0, speed);
            let feel_rate = if feel_wanted > self.speed_feel {
                3.5
            } else {
                2.5
            };
            self.speed_feel = damp(self.speed_feel, feel_wanted, feel_rate, dt);
            if boosting && !self.boost_latch {
                self.boost_kick = 3.0 * DEG;
            }
            self.boost_latch = boosting;
            self.boost_kick = (self.boost_kick - dt * 6.0 * DEG).max(0.0);
        }

        let (mut pos, yaw_out, pitch_out, fov_y) = match t.mode {
            CamMode::Chase => self.chase(dt, p, vel, speed, boosting, world, aspect),
            CamMode::Cockpit => {
                // Aircraft cockpit: eye (0, 0.812, -0.138) in body frame,
                // view along body attitude, pitched -0.049 (view.ts).
                let q = body_quat(t.yaw, t.pitch, t.bank);
                let pos = p.add(Vec3::new(0.0, 0.812, -0.138).apply_quat(q));
                let fov = if aspect > 1.0 { 1.35 } else { 1.47 };
                (pos, t.yaw, t.pitch - 0.049, fov)
            }
            CamMode::Visor => {
                // Suit helmet visor: eye socket (0, 0.805, -0.06), view
                // along the damped heading, pitch at 0.55x clamped ±0.6.
                let q = body_quat(t.yaw, t.pitch, t.bank);
                let mut pos = p.add(Vec3::new(0.0, 0.805, -0.06).apply_quat(q));
                let burner = if boosting { 1.0 } else { 0.0 };
                let cshake = 0.6 * (0.004 + 0.014 * burner) * smooth(30.0, 280.0, speed);
                if cshake > 0.0001 {
                    pos.x += (self.time * 47.3).sin() * cshake
                        + 0.5 * (self.time * 71.9).sin() * cshake;
                    pos.y += (self.time * 53.9).cos() * cshake
                        + 0.5 * (self.time * 83.1).sin() * cshake;
                }
                let base = if aspect > 1.0 { 1.15 } else { 1.30 };
                let fov = base
                    + 5.0 * DEG * smooth(60.0, 250.0, speed)
                    + 3.0 * DEG * burner;
                (
                    pos,
                    self.yaw,
                    clamp(self.pitch * 0.55, -0.6, 0.6),
                    fov,
                )
            }
        };

        // Uniform ground clearance push-up (prompt: height + 1.2 m);
        // chase branches already pushed before look-at, this covers
        // cockpit/visor and is a no-op otherwise.
        push_ground_up(&mut pos, world);

        // Camera roll (TS rotateZ sign: negative = clockwise on screen
        // for a right bank, horizon tilts CCW). Uses the damped bank.
        let roll = match t.mode {
            CamMode::Chase => {
                if self.suit_rig {
                    -clamp(self.bank, -0.5, 0.5) * 0.105
                } else {
                    -self.bank * 0.19
                }
            }
            CamMode::Cockpit | CamMode::Visor => -self.bank,
        };

        crate::terrain_render::Camera {
            pos: [pos.x as f32, pos.y as f32, pos.z as f32],
            yaw: yaw_out as f32,
            pitch: pitch_out.clamp(-1.53, 1.53) as f32,
            roll: roll as f32,
            fov_y: fov_y as f32,
            aspect: aspect as f32,
        }
    }

    fn chase(
        &mut self,
        dt: f64,
        p: Vec3,
        vel: Vec3,
        speed: f64,
        boosting: bool,
        world: &crate::world::World,
        aspect: f64,
    ) -> (Vec3, f64, f64, f64) {
        let fov_y = self.chase_fov(speed, boosting, aspect);
        if self.suit_rig {
            let mut pos = self.suit_chase_pos(dt, p, speed, boosting, world);
            push_ground_up(&mut pos, world);
            // TS suit look point: target + clamped vel*0.045, raised
            // 0.58 m with the vertical look-ahead scaled by 0.35.
            let ahead = clamped_look_ahead(vel);
            let look = Vec3::new(p.x + ahead.x, p.y + 0.58 + ahead.y * 0.35, p.z + ahead.z);
            let (yaw, pitch) = yaw_pitch_to(pos, look, self.yaw, self.pitch);
            (pos, yaw, pitch, fov_y)
        } else {
            // TS aircraft framing length, with suit-style boom smoothing
            // (shorten instantly, re-extend at damp 2.5).
            let wanted = aircraft_length(aspect, fov_y);
            if self.boom <= 0.0 || wanted < self.boom {
                self.boom = wanted;
            } else {
                self.boom = damp(self.boom, wanted, BOOM_RATE, dt);
            }
            let trail_pitch = self.pitch - TRAILING_PITCH;
            let mut pos = p.sub(forward(self.yaw, trail_pitch).scale(self.boom));
            push_ground_up(&mut pos, world);
            // Look at the target (+ clamped velocity look-ahead), then
            // pitch up 0.117 like TS aircraft `lookAt` + `rotateX`.
            let look = p.add(clamped_look_ahead(vel));
            let (yaw, pitch) = yaw_pitch_to(pos, look, self.yaw, self.pitch);
            (pos, yaw, pitch + LOOK_UP, fov_y)
        }
    }

    fn chase_fov(&self, speed: f64, boosting: bool, aspect: f64) -> f64 {
        let (base, mut kick) = if self.suit_rig {
            // TS suit: 54° (+5° portrait) — prompt base 1.05 rad.
            let base = 1.05 + if aspect < 0.8 { 5.0 * DEG } else { 0.0 };
            (base, 12.0 * DEG * self.speed_feel)
        } else {
            // Prompt aircraft base 0.98 rad (TS: 52.5° + stretch below).
            (0.98, 12.0 * DEG * self.speed_feel)
        };
        if boosting {
            kick += 3.0 * DEG;
        }
        kick += self.boost_kick;
        if !self.suit_rig {
            // TS aircraft stretch, applied on top of the suit-feel term.
            kick += 6.0 * DEG * clamp((speed - 37.0) / 65.0, 0.0, 1.0);
        }
        base + kick.min(MAX_KICK)
    }

    fn suit_chase_pos(
        &mut self,
        dt: f64,
        p: Vec3,
        speed: f64,
        boosting: bool,
        world: &crate::world::World,
    ) -> Vec3 {
        let ease = self.land_ease;
        let arm_wanted = (2.8 + 0.95 * smooth(6.0, 120.0, speed)
            + 0.25 * smooth(120.0, 300.0, speed)
            - 0.45 * ease)
            .max(2.5);
        let height = 0.72 - 0.06 * smooth(8.0, 40.0, speed) + 0.35 * ease;
        let (sy, cy) = self.yaw.sin_cos();
        let (fx, fz) = (sy, -cy); // forward, horizontal
        let (rx, rz) = (cy, sy); // right, horizontal
        let side = 0.45;
        let cam_y = p.y + height;

        // Terrain clearance along the boom (view.ts `fits` + bisection).
        let fits = |a: f64| suit_fits(world, p, cam_y, fx, fz, rx, rz, side, a);
        let mut clear_arm = arm_wanted * 0.72f64.powi(6);
        let mut blocked_arm = arm_wanted;
        for k in 0..=6 {
            let a = arm_wanted * 0.72f64.powi(k);
            if fits(a) {
                clear_arm = a;
                break;
            }
            blocked_arm = a;
            clear_arm = a * 0.72;
        }
        for _ in 0..2 {
            let mid = (clear_arm * blocked_arm).sqrt();
            if fits(mid) {
                clear_arm = mid;
            } else {
                blocked_arm = mid;
            }
        }
        if self.boom <= 0.0 || clear_arm < self.boom {
            self.boom = clear_arm;
        } else {
            // Re-extend slowly (TS: damp 2.5).
            self.boom = damp(self.boom, clear_arm.min(arm_wanted), BOOM_RATE, dt);
        }
        let arm = self.boom.min(arm_wanted);
        let mut pos = Vec3::new(
            p.x - fx * arm + rx * side,
            cam_y,
            p.z - fz * arm + rz * side,
        );
        // Subtle engine / supersonic shake (view.ts suit chase); the
        // analog TS burner is approximated by the `boosting` bool.
        let burner = if boosting { 1.0 } else { 0.0 };
        let shake = (0.004 + 0.014 * burner) * smooth(30.0, 280.0, speed)
            + 0.002 * smooth(200.0, 340.0, speed);
        if shake > 0.0001 {
            pos.x += (self.time * 47.3).sin() * shake
                + 0.5 * (self.time * 71.9).sin() * shake;
            pos.y += (self.time * 53.9).cos() * shake
                + 0.5 * (self.time * 83.1).sin() * shake;
        }
        pos
    }

}

/// Ground-clearance push-up: `max(0, height) + 1.2 m` (prompt; TS
/// aircraft chase used +1.23 m at the camera xz).
fn push_ground_up(pos: &mut Vec3, world: &crate::world::World) {
    let ground = world.height(pos.x, pos.z).max(0.0) + GROUND_CLEARANCE;
    if pos.y < ground {
        pos.y = ground;
    }
}

fn effective_speed(t: &CamTarget) -> f64 {
    let vel = Vec3::new(t.vel[0], t.vel[1], t.vel[2]);
    t.speed
        .max(vel.length())
        .max(t.mach.max(0.0) * SOUND)
}

fn forward(yaw: f64, pitch: f64) -> Vec3 {
    let (sy, cy) = yaw.sin_cos();
    let (sp, cp) = pitch.sin_cos();
    Vec3::new(sy * cp, sp, -cy * cp)
}

fn yaw_pitch_to(from: Vec3, to: Vec3, fallback_yaw: f64, fallback_pitch: f64) -> (f64, f64) {
    let d = to.sub(from);
    let l = d.length();
    if l < 1e-9 {
        return (fallback_yaw, fallback_pitch);
    }
    (d.x.atan2(-d.z), (d.y / l).clamp(-1.0, 1.0).asin())
}

/// `vel * 0.045` clamped to 1.9 m (view.ts suit look-ahead magnitude).
fn clamped_look_ahead(vel: Vec3) -> Vec3 {
    let v = vel.scale(0.045);
    let l = v.length();
    if l > 1.9 {
        v.scale(1.9 / l)
    } else {
        v
    }
}

/// Body quaternion reconstructed from yaw/pitch/bank exactly as TS
/// aircraft `aim()`: Y(-yaw) * X(pitch) * Z(-bank) (alpha/slip terms
/// have no counterpart in `CamTarget`).
fn body_quat(yaw: f64, pitch: f64, bank: f64) -> Quat {
    let qy = Quat::from_axis_angle(Vec3::Y, -yaw);
    let qx = Quat::from_axis_angle(Vec3::new(1.0, 0.0, 0.0), pitch);
    let qz = Quat::from_axis_angle(Vec3::new(0.0, 0.0, 1.0), -bank);
    qy.multiply(qx).multiply(qz)
}

/// TS aircraft chase length: `max(12.3, chase / (tan(fov/2) * aspect *
/// clamp(0.362 / (aspect/1.55)^0.53, 0.306, 0.646)))`.
fn aircraft_length(aspect: f64, fov_y: f64) -> f64 {
    let width_factor = clamp(0.362 / (aspect / 1.55).powf(0.53), 0.306, 0.646);
    let denom = (fov_y * 0.5).tan() * aspect * width_factor;
    (CHASE_PARAM / denom).max(12.3)
}

/// TS suit boom probe: camera end must sit >= ground+0.5 and the three
/// chest->camera samples must stay >= ground+0.35 (sea level floored).
fn suit_fits(
    world: &crate::world::World,
    p: Vec3,
    cam_y: f64,
    fx: f64,
    fz: f64,
    rx: f64,
    rz: f64,
    side: f64,
    a: f64,
) -> bool {
    let cx = p.x - fx * a + rx * side;
    let cz = p.z - fz * a + rz * side;
    if cam_y <= world.height(cx, cz).max(0.0) + 0.5 {
        return false;
    }
    for j in 1..=3 {
        let t = j as f64 / 3.0;
        let sx = p.x + (cx - p.x) * t;
        let sz = p.z + (cz - p.z) * t;
        let sy = p.y + 0.6 + (cam_y - p.y - 0.6) * t;
        if sy < world.height(sx, sz).max(0.0) + 0.35 {
            return false;
        }
    }
    true
}

/// Slow wide menu orbit over Port Sol (0, ~40, 0), radius ~1500 m,
/// altitude ~620 m. Mirrors the existing Rust `lib.rs` menu camera
/// (the prompt's spec), looking at (0, 40, 0); TS `view.ts` instead
/// holds a near-fixed hero camera, so the orbit itself is the Rust
/// simplification, kept here. FOV 49° landscape / 61° portrait (TS).
pub fn menu_camera(t: f32, aspect: f32) -> crate::terrain_render::Camera {
    let aspect = if aspect.is_finite() && aspect > 0.0 {
        aspect
    } else {
        1.0
    };
    let ang = 0.7 + t * 0.03;
    let cx = ang.cos() * 1500.0;
    let cz = ang.sin() * 1500.0;
    let cy = 620.0 + (t * 0.11).sin() * 90.0;
    let (dx, dy, dz) = (0.0f32 - cx, 40.0f32 - cy, 0.0f32 - cz);
    let dl = (dx * dx + dy * dy + dz * dz).sqrt().max(1.0);
    crate::terrain_render::Camera {
        pos: [cx, cy, cz],
        yaw: dx.atan2(-dz),
        pitch: (dy / dl).asin(),
        roll: 0.0,
        fov_y: if aspect < 0.93 { 61.0 * DEG as f32 } else { 0.86 },
        aspect,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::OnceLock;

    fn test_world() -> &'static crate::world::World {
        static WORLD: OnceLock<crate::world::World> = OnceLock::new();
        WORLD.get_or_init(crate::world::World::load_default)
    }

    fn tgt(pos: [f64; 3], yaw: f64, pitch: f64, speed: f64, mode: CamMode) -> CamTarget {
        CamTarget {
            pos,
            vel: [0.0, 0.0, -speed],
            yaw,
            pitch,
            bank: 0.0,
            speed,
            mach: speed / SOUND,
            boosting: false,
            mode,
        }
    }

    fn run(
        cam: &mut ChaseCamera,
        t: &CamTarget,
        dt: f64,
        secs: f64,
        aspect: f32,
    ) -> crate::terrain_render::Camera {
        let world = test_world();
        let steps = (secs / dt).round() as usize;
        let mut out = cam.update(dt, t, world, aspect);
        for _ in 1..steps {
            out = cam.update(dt, t, world, aspect);
        }
        out
    }

    fn dist(a: [f32; 3], b: [f64; 3]) -> f64 {
        let dx = a[0] as f64 - b[0];
        let dy = a[1] as f64 - b[1];
        let dz = a[2] as f64 - b[2];
        (dx * dx + dy * dy + dz * dz).sqrt()
    }

    /// Horizontal behind/lateral offsets of the camera wrt the target
    /// heading (yaw): behind > 0 means the camera is behind the target.
    fn behind_lateral(cam_pos: [f32; 3], t: &CamTarget) -> (f64, f64) {
        let dx = cam_pos[0] as f64 - t.pos[0];
        let dz = cam_pos[2] as f64 - t.pos[2];
        let (sy, cy) = t.yaw.sin_cos();
        let behind = -(dx * sy + dz * (-cy));
        let lateral = dx * cy + dz * sy;
        (behind, lateral)
    }

    #[test]
    fn steady_target_converges_at_60_and_240_hz() {
        let t0 = tgt([0.0, 500.0, 0.0], 0.0, 0.0, 0.0, CamMode::Chase);
        let t1 = tgt([0.0, 500.0, 0.0], 1.0, 0.15, 0.0, CamMode::Chase);
        let mut finals = Vec::new();
        for dt in [1.0 / 60.0, 1.0 / 240.0] {
            let mut cam = ChaseCamera::new();
            cam.reset(&t0);
            let out = run(&mut cam, &t1, dt, 3.0, 16.0 / 9.0);
            let (behind, lateral) = behind_lateral(out.pos, &t1);
            assert!(behind > 5.0, "camera not behind target: behind={behind}");
            assert!(lateral.abs() < 1.0, "lateral offset {lateral}");
            assert!(out.pos[1] as f64 > 500.0, "camera should sit above");
            finals.push(out.pos);
        }
        let gap = dist(finals[0], [finals[1][0] as f64, finals[1][1] as f64, finals[1][2] as f64]);
        assert!(gap < 0.05, "60Hz vs 240Hz final gap {gap} m");
    }

    #[test]
    fn ground_clearance_pushes_camera_up() {
        let world = test_world();
        let h0 = world.height(0.0, 0.0);
        // Target artificially below terrain so the chase boom would
        // end underground without the clearance push-up.
        let t = tgt([0.0, h0 - 20.0, 0.0], 0.0, 0.0, 0.0, CamMode::Chase);
        let mut cam = ChaseCamera::new();
        cam.reset(&t);
        let out = run(&mut cam, &t, 1.0 / 60.0, 1.0, 16.0 / 9.0);
        let h_cam = world.height(out.pos[0] as f64, out.pos[2] as f64);
        assert!(
            out.pos[1] as f64 >= h_cam + 1.0,
            "cam y {} below terrain {} + 1.0",
            out.pos[1],
            h_cam
        );
    }

    #[test]
    fn fov_increases_with_speed() {
        let lo_t = tgt([0.0, 500.0, 0.0], 0.0, 0.0, 0.0, CamMode::Chase);
        let hi_t = tgt([0.0, 500.0, 0.0], 0.0, 0.0, 300.0, CamMode::Chase);
        let mut lo = ChaseCamera::new();
        lo.reset(&lo_t);
        let lo_out = run(&mut lo, &lo_t, 1.0 / 60.0, 0.5, 16.0 / 9.0);
        let mut hi = ChaseCamera::new();
        hi.reset(&hi_t);
        let hi_out = run(&mut hi, &hi_t, 1.0 / 60.0, 0.5, 16.0 / 9.0);
        assert!((lo_out.fov_y - 0.98).abs() < 0.01, "low fov {}", lo_out.fov_y);
        assert!(
            hi_out.fov_y > lo_out.fov_y + 0.05,
            "fov {} (300 m/s) vs {} (still)",
            hi_out.fov_y,
            lo_out.fov_y
        );
    }

    #[test]
    fn reset_snaps_without_swoop() {
        let a = tgt([0.0, 500.0, 0.0], 0.0, 0.0, 0.0, CamMode::Chase);
        let b = tgt([1000.0, 600.0, 2000.0], 2.0, 0.1, 0.0, CamMode::Chase);
        let world = test_world();
        let mut cam = ChaseCamera::new();
        cam.reset(&a);
        let _ = run(&mut cam, &a, 1.0 / 60.0, 1.0, 16.0 / 9.0);
        cam.reset(&b);
        let out = cam.update(1.0 / 60.0, &b, world, 16.0 / 9.0);
        assert!(dist(out.pos, a.pos) > 500.0, "camera still near old target");
        let (behind, lateral) = behind_lateral(out.pos, &b);
        assert!(behind > 5.0, "not behind new target: {behind}");
        assert!(lateral.abs() < 1.0, "lateral {lateral}");
    }

    #[test]
    fn cockpit_and_visor_modes() {
        let world = test_world();
        let aspect = 16.0f32 / 9.0;
        // Cockpit: eye sits on the target, ~1.35 rad landscape.
        let tc = tgt([0.0, 500.0, 0.0], 0.3, 0.1, 40.0, CamMode::Cockpit);
        let mut cam = ChaseCamera::new();
        cam.reset(&tc);
        let out = cam.update(1.0 / 60.0, &tc, world, aspect);
        assert!(dist(out.pos, tc.pos) < 2.0, "cockpit eye off target");
        assert!((out.fov_y - 1.35).abs() < 0.02, "cockpit fov {}", out.fov_y);
        // Visor: eye on target, base 1.15 rad widening with speed.
        let tv0 = tgt([0.0, 500.0, 0.0], 0.3, 0.1, 0.0, CamMode::Visor);
        let mut cam = ChaseCamera::new();
        cam.reset(&tv0);
        let out0 = run(&mut cam, &tv0, 1.0 / 60.0, 0.5, aspect);
        assert!((out0.fov_y - 1.15).abs() < 0.02, "visor fov {}", out0.fov_y);
        assert!(dist(out0.pos, tv0.pos) < 2.0, "visor eye off target");
        let tv1 = tgt([0.0, 500.0, 0.0], 0.3, 0.1, 250.0, CamMode::Visor);
        let out1 = run(&mut cam, &tv1, 1.0 / 60.0, 1.0, aspect);
        assert!(out1.fov_y > out0.fov_y + 0.04, "visor fov {} -> {}", out0.fov_y, out1.fov_y);
    }

    #[test]
    fn suit_rig_chase_is_close_behind() {
        let t = tgt([0.0, 500.0, 0.0], 0.0, 0.0, 0.0, CamMode::Chase);
        let mut cam = ChaseCamera::new();
        cam.set_suit_rig(true);
        cam.reset(&t);
        let out = run(&mut cam, &t, 1.0 / 60.0, 1.0, 16.0 / 9.0);
        let d = dist(out.pos, t.pos);
        assert!((2.0..5.0).contains(&d), "suit chase distance {d}");
        assert!(out.pos[2] as f64 > 2.0, "suit cam not behind");
        assert!((out.pos[0] - 0.45).abs() < 0.2, "suit side offset {}", out.pos[0]);
        assert!((out.fov_y - 1.05).abs() < 0.01, "suit fov {}", out.fov_y);
    }

    #[test]
    fn bank_drives_camera_roll() {
        let world = test_world();
        let aspect = 16.0f32 / 9.0;
        let mut banked = |bank: f64, mode: CamMode, suit: bool| {
            let mut t = tgt([0.0, 500.0, 0.0], 0.3, 0.1, 60.0, mode);
            t.bank = bank;
            let mut cam = ChaseCamera::new();
            cam.set_suit_rig(suit);
            cam.reset(&t);
            run(&mut cam, &t, 1.0 / 60.0, 1.0, aspect).roll
        };
        // Aircraft chase: -bank*0.19 (right bank >0 => negative roll).
        let r = banked(1.0, CamMode::Chase, false);
        assert!((r + 0.19).abs() < 0.02, "aircraft chase roll {r}");
        // Suit chase: -clamp(bank,±0.5)*0.105.
        let r = banked(1.0, CamMode::Chase, true);
        assert!((r + 0.0525).abs() < 0.01, "suit chase roll {r}");
        let r = banked(-1.0, CamMode::Chase, true);
        assert!((r - 0.0525).abs() < 0.01, "suit chase left roll {r}");
        // Cockpit / visor: full -bank (damped; steady here).
        let r = banked(0.8, CamMode::Cockpit, false);
        assert!((r + 0.8).abs() < 0.02, "cockpit roll {r}");
        let r = banked(-0.6, CamMode::Visor, true);
        assert!((r - 0.6).abs() < 0.02, "visor roll {r}");
        // Level flight and menu: no roll.
        let r = banked(0.0, CamMode::Chase, false);
        assert!(r.abs() < 1e-6, "level roll {r}");
        assert!(menu_camera(3.0, aspect).roll.abs() < 1e-6);
        let _ = world;
    }

    #[test]
    fn menu_camera_orbits_port_sol() {
        for t in [0.0f32, 37.0, 250.0] {
            let c = menu_camera(t, 16.0 / 9.0);
            let r2 = (c.pos[0] * c.pos[0] + c.pos[2] * c.pos[2]) as f64;
            assert!((r2 - 1500.0 * 1500.0).abs() < 1.0, "radius^2 {r2}");
            assert!((530.0..710.0).contains(&c.pos[1]), "alt {}", c.pos[1]);
            assert!(c.pitch < 0.0, "menu cam should look down at Port Sol");
            assert!((c.fov_y - 0.86).abs() < 0.01, "menu fov {}", c.fov_y);
        }
    }
}
