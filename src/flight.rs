//! Aircraft flight model: 1:1 port of TS `src/simulation/flight.ts`
//! (FLEET specs, Command/Flyer contract, Flight integrator, FixedClock).
//! The integrator uses a coordinated flight-path frame; attitude is the
//! track basis rotated by bank, wing incidence (alpha) and slip.

use crate::math::{clamp, damp, mix, smooth, wrap_angle, Quat, Vec3};
use crate::world::{from_strip, to_strip, wrap, World, STRIPS};

pub const DT: f64 = 1.0 / 120.0;
pub const G: f64 = 9.80665;
pub const DEG: f64 = std::f64::consts::PI / 180.0;

const AX: Vec3 = Vec3 { x: 1.0, y: 0.0, z: 0.0 };
const AY: Vec3 = Vec3 { x: 0.0, y: 1.0, z: 0.0 };
const AZ: Vec3 = Vec3 { x: 0.0, y: 0.0, z: 1.0 };

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CameraSpec {
    pub menu: f64,
    pub chase: f64,
}

/// One FLEET aircraft spec (TS `Plane`). `type_` is the TS `type` field.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Plane {
    pub kind: &'static str,
    pub name: &'static str,
    pub type_: &'static str,
    pub mass: f64,
    pub span: f64,
    pub area: f64,
    pub gear: f64,
    pub cl0: f64,
    pub slope: f64,
    pub stall: f64,
    pub cd0: f64,
    pub induced: f64,
    pub power: f64,
    pub thrust: f64,
    pub roll: f64,
    pub bank: f64,
    pub cruise: f64,
    pub paint: &'static str,
    pub boost: f64,
    pub vector: f64,
    pub alpha_max: f64,
    pub tip: f64,
    pub dial: f64,
    pub camera: CameraSpec,
    pub sound: f64,
}

pub const FLEET: [Plane; 3] = [
    Plane {
        kind: "prop",
        name: "Swift S4",
        type_: "Sport",
        mass: 920.0,
        span: 10.1,
        area: 12.6,
        gear: 1.23,
        cl0: 0.22,
        slope: 5.35,
        stall: 14.8 * DEG,
        cd0: 0.029,
        induced: 0.052,
        power: 126000.0,
        thrust: 3930.0,
        roll: 6.7,
        bank: 68.0 * DEG,
        cruise: 65.0,
        paint: "#e1e4e3",
        boost: 1.0,
        vector: 0.0,
        alpha_max: 0.0,
        tip: 0.02,
        dial: 200.0,
        camera: CameraSpec { menu: 5.32, chase: 5.05 },
        sound: 1.0,
    },
    Plane {
        kind: "prop",
        name: "Petrel P7",
        type_: "Bush plane",
        mass: 754.0,
        span: 11.4,
        area: 17.5,
        gear: 1.39,
        cl0: 0.34,
        slope: 5.45,
        stall: 15.1 * DEG,
        cd0: 0.044,
        induced: 0.048,
        power: 93200.0,
        thrust: 3320.0,
        roll: 5.2,
        bank: 60.0 * DEG,
        cruise: 48.0,
        paint: "#d6d3c5",
        boost: 1.0,
        vector: 0.0,
        alpha_max: 0.0,
        tip: 0.89,
        dial: 200.0,
        camera: CameraSpec { menu: 5.8, chase: 5.7 },
        sound: 0.84,
    },
    Plane {
        kind: "jet",
        name: "Kestrel J2",
        type_: "Jet racer",
        mass: 1100.0,
        span: 8.6,
        area: 13.5,
        gear: 1.3,
        cl0: 0.16,
        slope: 4.6,
        stall: 15.5 * DEG,
        cd0: 0.032,
        induced: 0.06,
        power: 420000.0,
        thrust: 5000.0,
        roll: 9.5,
        bank: 82.0 * DEG,
        cruise: 103.0,
        paint: "#a8332a",
        boost: 1.8,
        vector: 1.0,
        alpha_max: 1.62,
        tip: 0.04,
        dial: 400.0,
        camera: CameraSpec { menu: 6.3, chase: 6.4 },
        sound: 3.2,
    },
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Free,
    Takeoff,
    Approach,
    Course,
}

impl Mode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Mode::Free => "free",
            Mode::Takeoff => "takeoff",
            Mode::Approach => "approach",
            Mode::Course => "course",
        }
    }
}

impl Default for Mode {
    fn default() -> Self {
        Mode::Free
    }
}

/// TS `Command`. Suit channels `lift`/`strafe` are unused by aircraft.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Command {
    pub roll: f64,
    pub pitch: f64,
    pub yaw: f64,
    pub power: f64,
    pub throttle: Option<f64>,
    pub brake: bool,
    pub stunt: bool,
    pub lift: f64,
    pub strafe: f64,
}

impl Command {
    pub fn neutral() -> Self {
        Command {
            roll: 0.0,
            pitch: 0.0,
            yaw: 0.0,
            power: 0.0,
            throttle: None,
            brake: false,
            stunt: false,
            lift: 0.0,
            strafe: 0.0,
        }
    }
}

impl Default for Command {
    fn default() -> Self {
        Command::neutral()
    }
}

pub fn neutral() -> Command {
    Command::neutral()
}

/// Shared contract consumed by course (TS `Flyer`, trimmed to what generic
/// consumers need; aircraft Flight also exposes every field directly).
pub trait Flyer {
    fn pos(&self) -> Vec3;
    fn previous(&self) -> Vec3;
    fn time(&self) -> f64;
    fn crash(&self) -> &'static str;
    fn craft(&self) -> usize;
    fn reset(&mut self, mode: Mode, craft: usize, field: usize);
    fn relaunch(&mut self, anchor: Vec3, target: Vec3);
}

pub fn rho_at(y: f64) -> f64 {
    1.225 * (-y.max(0.0) / 8850.0).exp()
}

pub fn stall_speed(p: &Plane, rho: f64) -> f64 {
    ((2.0 * p.mass * G) / (rho * p.area * (p.cl0 + p.slope * p.stall))).sqrt()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Coefficients {
    pub cl: f64,
    pub cd: f64,
}

pub fn coefficients(p: &Plane, alpha: f64, brake: f64) -> Coefficients {
    let pre = p.cl0 + p.slope * clamp(alpha, -0.22, p.stall);
    let separation = smooth(p.stall, p.stall + 0.13, alpha.abs());
    let cl = pre * (1.0 - 0.68 * separation);
    Coefficients {
        cl,
        cd: p.cd0 + p.induced * cl * cl + 0.29 * separation + 0.058 * brake,
    }
}

fn engine_force(p: &Plane, speed: f64, rho: f64) -> f64 {
    p.thrust.min(p.power / (speed + 4.0).max(12.0)) * (rho / 1.225).powf(0.81)
}

// High-alpha flight for vectored jets: lift collapses quickly past stall and
// drag settles at a moderate plateau so a cobra bleeds speed instead of
// climbing away. Prop planes never reach this path.
fn high_alpha_coefficients(p: &Plane, alpha: f64, brake: f64) -> Coefficients {
    let a = alpha.abs();
    Coefficients {
        cl: (p.cl0 + p.slope * p.stall) * 0.1 * (1.0 - smooth(p.stall, p.stall + 0.35, a)),
        cd: p.cd0 + 0.29 + 0.22 * smooth(p.stall, p.stall + 0.5, a) + 0.058 * brake,
    }
}

pub fn trim_throttle(p: &Plane, speed: f64, y: f64) -> f64 {
    let rho = rho_at(y);
    let qs = 0.5 * rho * speed * speed * p.area;
    let cl = (G * p.mass) / qs;
    clamp((qs * (p.cd0 + p.induced * cl * cl)) / engine_force(p, speed, rho), 0.0, 1.0)
}

pub struct Flight<'a> {
    pub world: &'a World,
    pub pos: Vec3,
    pub vel: Vec3,
    pub orientation: Quat,
    pub previous: Vec3,
    pub prev_orientation: Quat,
    pub speed: f64,
    pub course: f64,
    pub gamma: f64,
    pub bank: f64,
    pub alpha: f64,
    pub slip: f64,
    pub roll_rate: f64,
    pub pitch_rate: f64,
    pub slip_rate: f64,
    pub yaw_rate: f64,
    pub throttle: f64,
    pub engine: f64,
    pub brake: f64,
    pub time: f64,
    pub agl: f64,
    pub load: f64,
    pub ground: bool,
    pub landed: bool,
    pub landing_rate: f64,
    pub landing_offset: f64,
    pub air_time: f64,
    pub crash: &'static str,
    pub stall: bool,
    pub stall_count: usize,
    pub protection: f64,
    pub burner: f64,
    pub high_alpha: bool,
    pub stunt: bool,
    pub last_takeoff: f64,
    pub roll_input: f64,
    pub pitch_input: f64,
    pub yaw_input: f64,
    pub mode: Mode,
    pub field: usize,
    pub craft: usize,
}

impl<'a> Flight<'a> {
    pub fn new(world: &'a World) -> Self {
        let mut f = Flight {
            world,
            pos: Vec3::ZERO,
            vel: Vec3::ZERO,
            orientation: Quat::IDENTITY,
            previous: Vec3::ZERO,
            prev_orientation: Quat::IDENTITY,
            speed: 0.0,
            course: 0.0,
            gamma: 0.0,
            bank: 0.0,
            alpha: 0.0,
            slip: 0.0,
            roll_rate: 0.0,
            pitch_rate: 0.0,
            slip_rate: 0.0,
            yaw_rate: 0.0,
            throttle: 0.0,
            engine: 0.0,
            brake: 0.0,
            time: 0.0,
            agl: 0.0,
            load: 1.0,
            ground: false,
            landed: false,
            landing_rate: 0.0,
            landing_offset: 0.0,
            air_time: 0.0,
            crash: "",
            stall: false,
            stall_count: 0,
            protection: 0.0,
            burner: 0.0,
            high_alpha: false,
            stunt: false,
            last_takeoff: -100.0,
            roll_input: 0.0,
            pitch_input: 0.0,
            yaw_input: 0.0,
            mode: Mode::Free,
            field: 0,
            craft: 0,
        };
        f.reset(Mode::Free, 0, 0);
        f
    }

    pub fn plane(&self) -> &'static Plane {
        &FLEET[self.craft]
    }

    pub fn heading(&self) -> f64 {
        wrap_angle(
            self.course
                + (self.bank.sin() * self.alpha.sin()
                    + self.bank.cos() * self.slip.sin())
                .atan2(self.alpha.cos() * self.slip.cos()),
        )
    }

    pub fn stall_limit(&self) -> f64 {
        stall_speed(self.plane(), rho_at(self.pos.y))
    }

    pub fn pitch(&self) -> f64 {
        (self.alpha.cos() * self.gamma.sin()
            + self.alpha.sin() * self.bank.cos() * self.gamma.cos())
            .clamp(-1.0, 1.0)
            .asin()
    }

    pub fn reset(&mut self, mode: Mode, craft: usize, field: usize) {
        self.craft = craft;
        self.mode = mode;
        self.field = field;
        let p = self.plane();
        let s = &STRIPS[field];
        self.time = 0.0;
        self.air_time = 0.0;
        self.roll_rate = 0.0;
        self.pitch_rate = 0.0;
        self.yaw_rate = 0.0;
        self.slip_rate = 0.0;
        self.slip = 0.0;
        self.roll_input = 0.0;
        self.pitch_input = 0.0;
        self.yaw_input = 0.0;
        self.bank = 0.0;
        self.gamma = 0.0;
        self.protection = 0.0;
        self.brake = 0.0;
        self.stall_count = 0;
        self.landing_rate = 0.0;
        self.landing_offset = 0.0;
        self.burner = 0.0;
        self.ground = false;
        self.landed = false;
        self.stall = false;
        self.high_alpha = false;
        self.stunt = false;
        self.last_takeoff = -100.0;
        self.crash = "";
        self.course = 0.0;
        self.pos = Vec3::new(810.0, 298.0, 2280.0);
        if mode == Mode::Free {
            self.pos = Vec3::new(1140.0, 483.0, 1890.0);
        }
        self.speed = p.cruise;
        if mode == Mode::Takeoff {
            let a = from_strip(s, 0.0, s.length / 2.0 - 88.0);
            self.pos = Vec3::new(a.0, s.alt + p.gear, a.1);
            self.course = s.heading;
            self.speed = 0.0;
            self.ground = true;
        } else if mode == Mode::Approach {
            let a = from_strip(s, 0.0, s.length / 2.0 + 1370.0);
            self.pos = Vec3::new(a.0, s.alt + p.gear + 85.0, a.1);
            self.course = s.heading;
            self.speed = stall_speed(p, 1.225) * 1.39;
            self.gamma = -0.055;
        }
        let qs = 0.5 * rho_at(self.pos.y) * self.speed * self.speed * p.area;
        self.alpha = if self.ground {
            0.0
        } else {
            ((p.mass * G * self.gamma.cos()) / qs - p.cl0) / p.slope
        };
        self.throttle = if self.ground {
            0.0
        } else if mode == Mode::Approach {
            0.17
        } else {
            trim_throttle(p, self.speed, self.pos.y)
        };
        self.engine = self.throttle;
        self.vel = Vec3::new(
            self.course.sin() * self.gamma.cos(),
            self.gamma.sin(),
            -self.course.cos() * self.gamma.cos(),
        )
        .scale(self.speed);
        self.aim();
        self.agl = self.pos.y - self.world.height(self.pos.x, self.pos.z).max(0.0) - p.gear;
        self.sync();
    }

    pub fn sync(&mut self) {
        self.previous = self.pos;
        self.prev_orientation = self.orientation;
    }

    pub fn align(&mut self) {
        self.aim();
        self.sync();
    }

    // Course retry: restart at the previous gate facing the next at cruise trim.
    pub fn relaunch(&mut self, anchor: Vec3, target: Vec3) {
        let time = self.time;
        self.reset(Mode::Course, self.craft, 0);
        self.pos = anchor;
        self.course = (target.x - anchor.x).atan2(anchor.z - target.z);
        self.vel = Vec3::new(
            self.course.sin() * self.speed,
            0.0,
            -self.course.cos() * self.speed,
        );
        self.engine = trim_throttle(self.plane(), self.speed, self.pos.y);
        self.throttle = self.engine;
        self.time = time;
        self.agl = self.pos.y - self.plane().gear
            - self.world.height(self.pos.x, self.pos.z).max(0.0);
        self.align();
    }

    fn aim(&mut self) {
        self.orientation = Quat::from_axis_angle(AY, -self.course)
            .multiply(Quat::from_axis_angle(AX, self.gamma))
            .multiply(Quat::from_axis_angle(AZ, -self.bank))
            .multiply(Quat::from_axis_angle(AX, self.alpha))
            .multiply(Quat::from_axis_angle(AY, -self.slip))
            .normalize();
    }

    pub fn step(&mut self, input: &Command) {
        self.step_dt(input, DT);
    }

    pub fn step_dt(&mut self, input: &Command, dt: f64) {
        if !self.crash.is_empty() {
            return;
        }
        self.sync();
        let p = self.plane();
        self.time += dt;
        self.throttle = clamp(
            input
                .throttle
                .unwrap_or(self.throttle + input.power * 0.48 * dt),
            0.0,
            1.0,
        );
        self.engine = damp(self.engine, self.throttle, 3.8, dt);
        self.stunt = input.stunt;
        self.burner = if p.boost > 1.0 {
            smooth(0.86, 1.0, self.engine)
        } else {
            0.0
        };
        self.brake = damp(self.brake, if input.brake { 1.0 } else { 0.0 }, 12.0, dt);
        self.roll_input = damp(self.roll_input, clamp(input.roll, -1.0, 1.0), 13.0, dt);
        self.pitch_input = damp(self.pitch_input, clamp(input.pitch, -1.0, 1.0), 10.0, dt);
        self.yaw_input = damp(self.yaw_input, clamp(input.yaw, -1.0, 1.0), 11.0, dt);
        let rho = rho_at(self.pos.y);
        let thrust =
            self.engine * engine_force(p, self.speed, rho) * (1.0 + (p.boost - 1.0) * self.burner);
        let qs = 0.5 * rho * self.speed * self.speed * p.area;
        let vs = stall_speed(p, rho);
        if self.ground {
            self.taxi(qs, vs, thrust, dt);
        } else {
            self.fly(qs, vs, thrust, dt);
        }
        // Keep coordinates small and adjust both interpolation endpoints on wrap.
        let x = wrap(self.pos.x);
        let z = wrap(self.pos.z);
        self.previous.x += x - self.pos.x;
        self.previous.z += z - self.pos.z;
        self.pos.x = x;
        self.pos.z = z;
        self.aim();
        self.contact();
    }

    fn taxi(&mut self, qs: f64, vs: f64, thrust: f64, dt: f64) {
        let p = self.plane();
        let runway = self.world.airfield(self.pos.x, self.pos.z, 4.0).is_some();
        let steer = clamp(self.yaw_input + self.roll_input, -1.0, 1.0);
        self.yaw_rate = damp(
            self.yaw_rate,
            steer * 0.79f64.min((self.speed * 0.115).min(5.4 / (1.0f64.max(self.speed)))),
            7.0,
            dt,
        );
        self.course = wrap_angle(self.course + self.yaw_rate * dt);
        self.bank = 0.0;
        self.slip = 0.0;
        self.gamma = 0.0;
        self.load = 0.0;
        self.roll_rate = 0.0;
        self.pitch_rate = 0.0;
        self.slip_rate = 0.0;
        let rotate = smooth(0.76, 1.05, self.speed / vs);
        let assist = smooth(1.16, 1.32, self.speed / vs) * smooth(0.55, 0.86, self.engine);
        let target = rotate * clamp(self.pitch_input + assist, 0.0, 1.0) * 0.209 * (1.0 - self.brake);
        self.alpha = damp(self.alpha, target, 5.0, dt);
        let c = coefficients(p, self.alpha, 0.0);
        let rolling = (if runway { 0.022 } else { 0.085 }) + 0.55 * self.brake;
        let a = (thrust * (1.0 - 0.9 * self.brake) - qs * c.cd) / p.mass - G * rolling;
        self.speed = (self.speed + dt * a).max(0.0);
        self.vel = Vec3::new(
            self.course.sin() * self.speed,
            0.0,
            -self.course.cos() * self.speed,
        );
        self.pos = self.pos.add(self.vel.scale(dt));
        if qs * c.cl + thrust * self.alpha.sin() > p.mass * G * 1.008 && self.speed > vs * 1.02 {
            self.ground = false;
            self.landed = false;
            self.last_takeoff = self.time;
            self.pos.y += 0.035;
            self.vel.y = 0.4;
            self.air_time = 0.0;
        }
    }

    fn fly(&mut self, qs: f64, vs: f64, thrust: f64, dt: f64) {
        let p = self.plane();
        let v = self.speed;
        let ratio = v / vs;
        self.air_time += dt;
        self.protection = (self.protection - dt).max(0.0);
        // High-alpha jets can leave controlled flight on purpose while the stunt
        // control holds the nose up; letting go drops into a gentle stall recovery.
        if self.high_alpha && (!self.stunt || self.pitch_input < 0.35 || ratio < 0.8) {
            self.high_alpha = false;
            self.stall = true;
            self.protection = 2.65;
        }
        let recovering = self.stall || self.protection > 0.0;
        if !self.high_alpha
            && p.vector > 0.0
            && !recovering
            && self.stunt
            && self.pitch_input > 0.8
            && self.burner > 0.5
            && ratio > 1.2
        {
            self.high_alpha = true;
        }
        let max_bank = p.bank * (0.45 + 0.55 * smooth(0.83, 1.33, ratio));
        let target_bank = if recovering { 0.0 } else { self.roll_input * max_bank };
        let roll_stiff = p.roll * (0.69 + 0.31 * smooth(0.9, 1.5, ratio));
        self.roll_rate +=
            ((target_bank - self.bank) * roll_stiff * roll_stiff - 1.78 * roll_stiff * self.roll_rate) * dt;
        self.bank += self.roll_rate * dt;
        let target_slip = self.yaw_input * 0.13 * (if recovering { 0.1 } else { 1.0 });
        self.slip_rate += ((target_slip - self.slip) * 40.0 - 11.0 * self.slip_rate) * dt;
        self.slip += self.slip_rate * dt;

        // A pitch command asks for a climb path. Auto-trim requests sufficient
        // lift to close the path error, subject to the same CL limit as the pilot.
        let target: f64;
        if self.high_alpha {
            target = p.alpha_max * smooth(0.3, 1.0, self.pitch_input);
        } else {
            let below_power = 1.0 - smooth(0.12, 0.39, self.engine);
            let pilot = if self.pitch_input > 0.0 && self.agl < 80.0 && self.time - self.last_takeoff < 15.0 {
                self.pitch_input * mix(0.1, 1.0, smooth(1.22, 1.78, ratio))
            } else {
                self.pitch_input
            };
            let climb_out = self.time - self.last_takeoff;
            let departure = if climb_out < 9.0 {
                0.135 * (1.0 - smooth(4.0, 9.0, climb_out))
            } else {
                0.0
            };
            let glide = -0.061 * below_power - 0.063 * self.brake;
            let flare = if self.agl < 8.0
                && self.world.airfield(self.pos.x, self.pos.z, 165.0).is_some()
            {
                1.0 - smooth(0.0, 8.0, self.agl)
            } else {
                0.0
            };
            let mut path = mix(glide, glide.max(-0.032), flare)
                + departure.max(0.069 * smooth(0.78, 1.0, self.engine));
            if pilot >= 0.0 {
                path = mix(path, 0.52, pilot);
            } else {
                path = mix(path, -0.94, -pilot);
            }
            // Limited thrust at low speed produces a natural glide. A deliberate,
            // sustained pull can still stall the wing and trigger a nose drop.
            let guard = (1.0 - smooth(0.97, 1.24, ratio)) * (1.0 - smooth(0.45, 0.87, pilot));
            path = mix(path, path.min(-0.215), guard);
            if recovering {
                path = -0.38;
            }
            if self.pos.y > 4900.0 {
                path = path.min(mix(0.5, -0.23, smooth(4900.0, 5400.0, self.pos.y)));
            }
            let ng = self.gamma.cos() * G;
            let force = (p.mass * (ng + (path - self.gamma) * v * 0.94))
                / (0.32f64.max(self.bank.cos()));
            let requested =
                clamp(force, -1.6 * p.mass * G, 3.75 * p.mass * G) - thrust * self.alpha.sin();
            let mut t = (requested / qs.max(1.0) - p.cl0) / p.slope;
            let critical = mix(
                p.stall - 0.014,
                p.stall + 0.073,
                smooth(0.55, 0.92, pilot) * (1.0 - smooth(1.07, 1.38, ratio)),
            );
            t = clamp(t, -0.19, critical);
            if self.stall {
                t = -0.045;
            }
            target = t;
        }
        let stiffness = p.roll + 1.65;
        self.pitch_rate +=
            ((target - self.alpha) * stiffness * stiffness - 1.84 * stiffness * self.pitch_rate) * dt;
        // Let a jet unwind from high-alpha attitudes smoothly: the stall recovery
        // target lowers alpha without the clamp snapping it back in one tick.
        let ceiling = if self.high_alpha {
            p.alpha_max
        } else {
            0.36f64.max(self.alpha)
        };
        self.alpha = clamp(self.alpha + self.pitch_rate * dt, -0.215, ceiling);
        if !self.high_alpha {
            if !self.stall && self.protection <= 0.0 && (self.alpha > p.stall + 0.017 || ratio < 0.84) {
                self.stall = true;
                self.stall_count += 1;
                self.protection = 2.65;
            }
            if self.stall && self.protection < 1.73 && ratio > 1.04 {
                self.stall = false;
                self.protection = 1.08;
            }
        }
        self.aim();
        let airflow = self.vel.normalize();
        let nose = Vec3::new(0.0, 0.0, -1.0).apply_quat(self.orientation);
        let right = AX.apply_quat(self.orientation);
        let lift = right.cross(airflow).normalize();
        // Resolve actual airflow in the moving body frame, so slip and angle of
        // attack both change the aerodynamic forces.
        let tip_up = AY.apply_quat(self.orientation);
        let aoa = (-airflow.dot(tip_up)).atan2(airflow.dot(nose));
        let side = airflow.dot(right);
        let c = if self.high_alpha {
            high_alpha_coefficients(p, aoa, self.brake)
        } else {
            coefficients(p, aoa, self.brake)
        };
        let effect = 1.0 - smooth(0.4, p.span * 0.9, self.agl.max(0.0));
        let drag = qs * (c.cd - 0.33 * effect * p.induced * c.cl * c.cl + 0.34 * side * side);
        self.load = (qs * c.cl) / (p.mass * G);
        let accel = Vec3::new(0.0, -G, 0.0)
            .add(lift.scale((qs * c.cl) / p.mass))
            .add(airflow.scale(-drag / p.mass))
            .add(right.scale((-side * qs * 0.91) / p.mass))
            .add(nose.scale(thrust / p.mass));
        self.vel = self.vel.add(accel.scale(dt));
        self.pos = self.pos.add(self.vel.scale(dt));
        self.speed = self.vel.length();
        let next = self.vel.x.atan2(-self.vel.z);
        self.yaw_rate = wrap_angle(next - self.course) / dt;
        self.course = next;
        self.gamma = (self.vel.y / self.speed.max(0.001)).clamp(-1.0, 1.0).asin();
    }

    fn contact(&mut self) {
        let p = self.plane();
        let pos = self.pos;
        let h = self.world.height(pos.x, pos.z);
        self.agl = pos.y - h.max(0.0) - p.gear;
        if self.agl < 310.0 {
            // Probe the fuselage and both tips, not just the center of gravity.
            for scale in [0.0, -0.46, 0.46] {
                let tip = Vec3::new(
                    scale * p.span,
                    if scale == 0.0 { 0.0 } else { p.tip },
                    if scale == 0.0 { -0.64 } else { 0.0 },
                )
                .apply_quat(self.orientation)
                .add(pos);
                let hit = self
                    .world
                    .hit(tip.x, tip.y, tip.z, if scale == 0.0 { 0.78 } else { 0.27 });
                if !hit.is_empty() {
                    self.crash = hit;
                    return;
                }
                if scale != 0.0
                    && tip.y <= self.world.height(tip.x, tip.z).max(0.0) + 0.08
                {
                    self.crash = "Wing strike";
                    return;
                }
            }
        }
        if !self.ground && self.agl > 0.0 {
            return;
        }
        let runway_idx = self.world.airfield(pos.x, pos.z, 2.0);
        if self.ground {
            if h < 0.0 {
                self.crash = "Water contact";
                return;
            }
            if (pos.y - h - p.gear).abs() > 0.24 {
                self.crash = "Rough ground";
                return;
            }
            self.pos.y = h + p.gear;
            self.agl = 0.0;
            return;
        }
        let runway = match runway_idx {
            Some(i) => &STRIPS[i],
            None => {
                self.crash = if h <= 0.0 { "Water contact" } else { "Terrain contact" };
                return;
            }
        };
        let heading_error = (self.course - runway.heading).sin().asin();
        let pitch = self.pitch();
        if self.vel.y < -5.4 || pitch < -0.12 || pitch > 0.32 {
            self.crash = "Hard landing";
            return;
        }
        if self.bank.abs() > 0.27
            || heading_error.abs() > 0.32
            || self.speed > self.stall_limit() * 2.15
        {
            self.crash = "Unstable approach";
            return;
        }
        self.landing_rate = self.vel.y.abs();
        self.landing_offset = to_strip(runway, pos.x, pos.z).0.abs();
        self.ground = true;
        self.air_time = 0.0;
        self.stall = false;
        self.protection = 0.0;
        self.landed = true;
        self.vel.y = 0.0;
        self.gamma = 0.0;
        self.bank = 0.0;
        self.slip = 0.0;
        self.yaw_rate = 0.0;
        if p.vector > 0.0 {
            // Vectored jets unload the wing and leave high-alpha flight on touchdown,
            // so residual flare incidence cannot bounce a fast landing back into the air.
            // Prop aircraft keep their original rollout behaviour.
            self.alpha = 0.0;
            self.high_alpha = false;
            self.stunt = false;
        }
        self.pos.y = h + p.gear;
        self.agl = 0.0;
        self.aim();
    }
}

impl<'a> Flyer for Flight<'a> {
    fn pos(&self) -> Vec3 {
        self.pos
    }
    fn previous(&self) -> Vec3 {
        self.previous
    }
    fn time(&self) -> f64 {
        self.time
    }
    fn crash(&self) -> &'static str {
        self.crash
    }
    fn craft(&self) -> usize {
        self.craft
    }
    fn reset(&mut self, mode: Mode, craft: usize, field: usize) {
        Flight::reset(self, mode, craft, field);
    }
    fn relaunch(&mut self, anchor: Vec3, target: Vec3) {
        Flight::relaunch(self, anchor, target);
    }
}

// Physics clock is independent of rAF. Drop wall time on long stalls, never
// insert a large physics step. Fixed integer ticks keep tests reproducible.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FixedClock {
    pub accumulator: f64,
}

impl FixedClock {
    pub fn new() -> Self {
        FixedClock { accumulator: 0.0 }
    }

    pub fn step<F: FnMut()>(&mut self, frame_seconds: f64, mut integrate: F) -> f64 {
        self.accumulator += clamp(frame_seconds, 0.0, 0.1);
        while self.accumulator + 1e-12 >= DT {
            integrate();
            self.accumulator = (self.accumulator - DT).max(0.0);
        }
        clamp(self.accumulator / DT, 0.0, 1.0)
    }
}

impl Default for FixedClock {
    fn default() -> Self {
        FixedClock::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{to_strip, World, STRIPS};

    fn step_checked(f: &mut Flight, cmd: &Command) {
        f.step(cmd);
        let err = (f.orientation.length() - 1.0).abs();
        assert!(err < 1e-9, "quat norm error {err}");
        assert!(f.pos.y.is_finite() && f.speed.is_finite() && f.load.is_finite());
        assert!(f.speed >= 0.0 && f.throttle >= 0.0 && f.throttle <= 1.0);
    }

    fn run_ticks(f: &mut Flight, cmd: &Command, ticks: usize) {
        for _ in 0..ticks {
            if !f.crash.is_empty() {
                break;
            }
            step_checked(f, cmd);
        }
    }

    fn cmd_with(throttle: Option<f64>) -> Command {
        let mut c = Command::neutral();
        c.throttle = throttle;
        c
    }

    #[test]
    fn cruise_speeds_after_60s_neutral() {
        let world = World::load_default();
        let mut f = Flight::new(&world);
        for (craft, p) in FLEET.iter().enumerate() {
            f.reset(Mode::Free, craft, 0);
            let initial_height = f.pos.y;
            run_ticks(&mut f, &Command::neutral(), (60.0 / DT).round() as usize);
            assert!(f.crash.is_empty(), "{} crashed: {}", p.name, f.crash);
            assert!(
                (f.pos.y - initial_height).abs() <= 0.5,
                "{} altitude drift {}",
                p.name,
                f.pos.y - initial_height
            );
            assert!(
                (f.speed - p.cruise).abs() <= 0.9,
                "{} cruise {} expected {}",
                p.name,
                f.speed,
                p.cruise
            );
        }
    }

    #[test]
    fn rollout_goldens_strip0_props() {
        // flight.spec.ts runway scenario (field 0, prop aircraft), verbatim inputs:
        // takeoff at full power, 45 s climb, approach on neutral stick, brake out.
        let world = World::load_default();
        let mut f = Flight::new(&world);
        for craft in 0..2usize {
            let p = &FLEET[craft];
            let s = &STRIPS[0];
            assert_eq!(p.vector, 0.0);
            f.reset(Mode::Takeoff, craft, 0);
            let input = cmd_with(Some(1.0));
            let start = to_strip(s, f.pos.x, f.pos.z).1;
            while f.time < 20.0 && f.ground && f.crash.is_empty() {
                step_checked(&mut f, &input);
            }
            assert!(f.crash.is_empty(), "{} takeoff crash {}", p.name, f.crash);
            assert!(!f.ground, "{} never lifted off", p.name);
            let distance = start - to_strip(s, f.pos.x, f.pos.z).1;
            assert!(
                distance > 30.0 && distance < s.length - 200.0,
                "{} takeoff distance {distance}",
                p.name
            );
            run_ticks(&mut f, &input, (45.0 / DT).round() as usize);
            assert!(f.crash.is_empty(), "{} climb crash {}", p.name, f.crash);
            assert!(!f.ground && f.agl > 25.0 && f.stall_count == 0, "{}", p.name);

            f.reset(Mode::Approach, craft, 0);
            let neutral_stick = Command::neutral();
            while f.time < 76.0 && !f.ground && f.crash.is_empty() {
                step_checked(&mut f, &neutral_stick);
            }
            assert!(f.crash.is_empty(), "{} approach crash {}", p.name, f.crash);
            assert!(f.landed && f.ground, "{} did not land", p.name);
            assert!(
                f.landing_rate > 0.0 && f.landing_rate < 3.1,
                "{} landing rate {}",
                p.name,
                f.landing_rate
            );
            let landing = to_strip(s, f.pos.x, f.pos.z).1;
            let mut brake_cmd = Command::neutral();
            brake_cmd.brake = true;
            run_ticks(&mut f, &brake_cmd, (10.0 / DT).round() as usize);
            assert!(f.crash.is_empty(), "{} rollout crash {}", p.name, f.crash);
            assert!(f.speed < 0.04, "{} still rolling at {}", p.name, f.speed);
            let stop = to_strip(s, f.pos.x, f.pos.z).1;
            assert!(stop > -s.length / 2.0 && stop < landing && f.landed, "{}", p.name);
            let rollout = landing - stop;
            let expected = if p.name == "Swift S4" { 192.5765 } else { 103.7292 };
            assert!(
                (rollout - expected).abs() <= expected * 0.005,
                "{} rollout {rollout} expected {expected} ±0.5%",
                p.name
            );
        }
    }

    #[test]
    fn stall_recovery() {
        // flight.spec.ts: full pull at zero throttle until stall, then recover
        // on neutral + full throttle for 8 s.
        let world = World::load_default();
        let mut f = Flight::new(&world);
        for (craft, p) in FLEET.iter().enumerate() {
            f.reset(Mode::Free, craft, 0);
            let mut pull = Command::neutral();
            pull.pitch = 1.0;
            pull.throttle = Some(0.0);
            while f.time < 20.0 && !f.stall && f.crash.is_empty() {
                step_checked(&mut f, &pull);
            }
            assert!(f.crash.is_empty(), "{} {}", p.name, f.crash);
            assert!(f.stall && f.stall_count == 1, "{} stall not entered", p.name);
            let stall_time = f.time;
            let stall_alt = f.pos.y;
            let mut recover = Command::neutral();
            recover.throttle = Some(1.0);
            let mut loss = 0.0f64;
            while f.time < stall_time + 8.0 {
                step_checked(&mut f, &recover);
                assert!(f.crash.is_empty(), "{} recovery crash {}", p.name, f.crash);
                loss = loss.max(stall_alt - f.pos.y);
            }
            let _ = loss;
            assert!(
                !f.stall && f.stall_count == 1 && f.speed > f.stall_limit() * 1.32 && f.vel.y > 0.0,
                "{} recovery: stall={} count={} speed={} stall_limit={} vy={}",
                p.name,
                f.stall,
                f.stall_count,
                f.speed,
                f.stall_limit(),
                f.vel.y
            );
        }
    }

    #[test]
    fn fixed_clock_determinism_across_rates() {
        // flight.spec.ts atRate script, rates 12/60/240 Hz must be deep-equal.
        let world = World::load_default();
        #[derive(PartialEq, Debug)]
        struct State {
            ticks: usize,
            pos: [f64; 3],
            vel: [f64; 3],
            orientation: [f64; 4],
        }
        fn at_rate(world: &World, hz: f64) -> State {
            let mut f = Flight::new(world);
            let mut clock = FixedClock::new();
            let mut ticks = 0usize;
            let mut c = Command::neutral();
            let frames = (hz * 30.0) as usize;
            for _ in 0..frames {
                let alpha = clock.step(1.0 / hz, || {
                    c.roll = if ticks < 240 { 0.62 } else if ticks < 600 { -0.38 } else { 0.0 };
                    c.pitch = if ticks < 360 { 0.28 } else if ticks < 590 { -0.18 } else { 0.0 };
                    c.power = if ticks < 90 { 0.21 } else if ticks < 180 { -0.21 } else { 0.0 };
                    c.yaw = if ticks >= 212 && ticks < 232 { 0.36 } else { 0.0 };
                    f.step(&c);
                    let err = (f.orientation.length() - 1.0).abs();
                    assert!(err < 1e-9, "quat norm error {err}");
                    ticks += 1;
                });
                assert!(alpha >= 0.0 && alpha <= 1.0);
            }
            assert!(f.crash.is_empty(), "crash {}", f.crash);
            State {
                ticks,
                pos: [f.pos.x, f.pos.y, f.pos.z],
                vel: [f.vel.x, f.vel.y, f.vel.z],
                orientation: [f.orientation.x, f.orientation.y, f.orientation.z, f.orientation.w],
            }
        }
        let baseline = at_rate(&world, 60.0);
        assert_eq!(baseline.ticks, 3600);
        for hz in [12.0, 240.0] {
            assert_eq!(at_rate(&world, hz), baseline, "rate {hz}");
        }
        // Long stall: 5 s frame clamped to 0.1 s = 12 ticks; negative = none.
        let mut clock = FixedClock::new();
        let mut ticks = 0usize;
        clock.step(5.0, || ticks += 1);
        assert_eq!(ticks, 12);
        clock.step(-1.0, || ticks += 1);
        assert_eq!(ticks, 12);
    }

    #[test]
    fn coefficients_and_stall_speed_sanity() {
        for p in FLEET.iter() {
            let zero = coefficients(p, 0.0, 0.0);
            let normal = coefficients(p, 0.146, 0.0);
            let peak = coefficients(p, p.stall, 0.0);
            let stalled = coefficients(p, p.stall + 0.163, 0.0);
            assert!(normal.cl > zero.cl && normal.cd > zero.cd);
            assert!(normal.cl < peak.cl && peak.cl > stalled.cl * 2.0);
            assert!(stalled.cd > peak.cd && coefficients(p, 0.146, 1.0).cd > normal.cd);
            assert!(stall_speed(p, rho_at(4000.0)) > stall_speed(p, 1.225) * 1.24);
        }
        assert!((rho_at(0.0) - 1.225).abs() < 1e-12);
        assert!(rho_at(4500.0) < rho_at(0.0) * 0.66);
    }

    #[test]
    fn kestrel_cobra_bounds() {
        // Kestrel J2 (craft 2, vectored jet): accelerate level at full throttle
        // (afterburner lights), then hold the cobra (stunt + full nose-up pitch).
        // TS flight.spec.ts goldens: peak pitch >= 75deg, peak alpha well past
        // stall, speed bleeds below 0.8 * cruise while held, clean recovery.
        let world = World::load_default();
        let mut f = Flight::new(&world);
        f.reset(Mode::Free, 2, 0);
        assert_eq!(FLEET[2].vector, 1.0, "craft 2 must be the vectored jet");

        // Phase A: 10 s level full-throttle acceleration so the afterburner is
        // lit and the jet is well above the cobra entry speed ratio (>1.2 * stall).
        let mut accel = Command::neutral();
        accel.throttle = Some(1.0);
        while f.time < 10.0 && f.crash.is_empty() {
            step_checked(&mut f, &accel);
        }
        assert!(f.crash.is_empty(), "acceleration crash {}", f.crash);
        assert!(
            f.burner > 0.5,
            "burner not lit after 10s full throttle: burner={} engine={} speed={}",
            f.burner,
            f.engine,
            f.speed
        );
        let pre_cobra_speed = f.speed;

        // Phase B: hold stunt + full pitch until 3 s of cobra (high-alpha)
        // time has accumulated, capped at 10 s of hoist sim time.
        let mut hoist = Command::neutral();
        hoist.throttle = Some(1.0);
        hoist.pitch = 1.0;
        hoist.stunt = true;
        let hoist_start = f.time;
        let mut engaged = false;
        let mut entry_speed = 0.0f64;
        let mut entry_time = 0.0f64;
        let mut cobra_duration = 0.0f64;
        let mut was_high = false;
        let mut max_alpha = f.alpha;
        let mut max_pitch_deg = f.pitch().to_degrees();
        let mut min_speed_while_cobra = f64::INFINITY;
        let mut min_speed_phase = f.speed;
        while cobra_duration < 3.0 && f.time < hoist_start + 10.0 && f.crash.is_empty() {
            step_checked(&mut f, &hoist);
            max_alpha = max_alpha.max(f.alpha);
            max_pitch_deg = max_pitch_deg.max(f.pitch().to_degrees());
            min_speed_phase = min_speed_phase.min(f.speed);
            if f.high_alpha {
                if !was_high && !engaged {
                    engaged = true;
                    entry_speed = f.speed;
                    entry_time = f.time;
                }
                cobra_duration += DT;
                min_speed_while_cobra = min_speed_while_cobra.min(f.speed);
            }
            was_high = f.high_alpha;
        }
        assert!(f.crash.is_empty(), "cobra crash {}", f.crash);
        eprintln!(
            "kestrel_cobra_bounds: pre_cobra_speed={:.1} entry_speed={:.1} entry_t={:.3} \
             cobra_duration={:.3} max_alpha={:.4}rad ({:.1}deg) max_pitch={:.1}deg \
             min_speed_while_cobra={:.1} min_speed_phase={:.1} end_speed={:.1} end_alt={:.1} \
             high_alpha_end={} stall={}",
            pre_cobra_speed,
            entry_speed,
            entry_time,
            cobra_duration,
            max_alpha,
            max_alpha.to_degrees(),
            max_pitch_deg,
            min_speed_while_cobra,
            min_speed_phase,
            f.speed,
            f.pos.y,
            f.high_alpha,
            f.stall
        );
        assert!(
            engaged,
            "cobra never engaged: pre_speed={pre_cobra_speed} burner={} pitch_input={} stall={} speed={}",
            f.burner,
            f.pitch_input,
            f.stall,
            f.speed
        );
        assert!(
            cobra_duration >= 3.0,
            "cobra held only {cobra_duration}s before release window ended"
        );
        assert!(
            max_alpha >= 75.0 * DEG,
            "max alpha {max_alpha} rad ({:.1}deg) < 75deg",
            max_alpha.to_degrees()
        );
        assert!(
            max_pitch_deg >= 75.0,
            "max pitch {max_pitch_deg}deg < 75deg (TS golden)"
        );
        assert!(
            min_speed_while_cobra < entry_speed,
            "no speed decay in cobra: entry {entry_speed} min {min_speed_while_cobra}"
        );
        assert!(
            min_speed_while_cobra < FLEET[2].cruise * 0.8,
            "cobra did not bleed speed below 0.8*cruise: min {} entry {} cruise {}",
            min_speed_while_cobra,
            entry_speed,
            FLEET[2].cruise
        );

        // Phase C: release stunt + pitch (keep full throttle); within 5 s the
        // jet must be back to alpha < 0.3 rad at speed > 40 m/s, no crash.
        let mut release = Command::neutral();
        release.throttle = Some(1.0);
        let release_start = f.time;
        let mut recovered_at: Option<f64> = None;
        while f.time < release_start + 5.0 && f.crash.is_empty() {
            step_checked(&mut f, &release);
            if recovered_at.is_none() && f.alpha < 0.3 && f.speed > 40.0 {
                recovered_at = Some(f.time - release_start);
            }
        }
        eprintln!(
            "kestrel_cobra_bounds recovery: recovered_at={:?} alpha={:.4} speed={:.1} \
             high_alpha={} stall={} alt={:.1} crash={:?}",
            recovered_at.map(|t| format!("{t:.3}s")),
            f.alpha,
            f.speed,
            f.high_alpha,
            f.stall,
            f.pos.y,
            f.crash
        );
        assert!(f.crash.is_empty(), "recovery crash {}", f.crash);
        assert!(
            recovered_at.is_some(),
            "no recovery within 5s: alpha={} speed={} high_alpha={} stall={}",
            f.alpha,
            f.speed,
            f.high_alpha,
            f.stall
        );
        assert!(
            f.alpha < 0.3 && f.speed > 40.0,
            "end of recovery window: alpha={} speed={}",
            f.alpha,
            f.speed
        );
    }

    #[test]
    fn jet_ceiling_band() {
        // Kestrel J2 sustained climb at full throttle, pitch 0.35: the pitch
        // input mixes the path angle toward +0.52 rad, so the jet holds a
        // steady climb until the 4900-5400 m ceiling band caps the path.
        // TS bounds: ceiling ~4900-5400; assert max altitude in [4500, 5600).
        let world = World::load_default();
        let mut f = Flight::new(&world);
        f.reset(Mode::Free, 2, 0);
        let mut cmd = Command::neutral();
        cmd.throttle = Some(1.0);
        cmd.pitch = 0.35;
        let mut max_alt = f.pos.y;
        let mut alt60: Option<f64> = None;
        let mut alt120: Option<f64> = None;
        while f.time < 180.0 && f.crash.is_empty() {
            step_checked(&mut f, &cmd);
            max_alt = max_alt.max(f.pos.y);
            if alt60.is_none() && f.time >= 60.0 {
                alt60 = Some(f.pos.y);
            }
            if alt120.is_none() && f.time >= 120.0 {
                alt120 = Some(f.pos.y);
            }
        }
        assert!(f.crash.is_empty(), "ceiling climb crash {}", f.crash);
        eprintln!(
            "jet_ceiling_band: pitch=0.35 alt60={:?} alt120={:?} alt180={:.1} max_alt={:.1} \
             speed={:.1} gamma={:.3} burner={:.3} stall={}",
            alt60.map(|a| format!("{a:.1}")),
            alt120.map(|a| format!("{a:.1}")),
            f.pos.y,
            max_alt,
            f.speed,
            f.gamma,
            f.burner,
            f.stall
        );
        assert!(
            max_alt >= 4500.0 && max_alt < 5600.0,
            "max altitude {max_alt} outside [4500, 5600): alt60={alt60:?} alt120={alt120:?} alt180={}",
            f.pos.y
        );
    }
}
