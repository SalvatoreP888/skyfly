//! Channel Run course: 14 gates, swept crossing, retry/relaunch, stamp.
//! 1:1 port of TS `src/simulation/course.ts`.

use crate::flight::{Flyer, Mode};
use crate::math::{round_half_up, Vec3};
use crate::world::wrap;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gate {
    pub pos: Vec3,
    pub r: f64,
    pub normal: Vec3,
}

// Radius is the usable opening. The course starts at the first crossing,
// leaving time to experiment with power before beginning a timed run.
const RAW: [[f64; 4]; 14] = [
    [810.0, 298.0, 1620.0, 106.0],
    [880.0, 300.0, 903.0, 111.0],
    [1130.0, 265.0, 45.0, 108.0],
    [1400.0, 218.0, -868.0, 102.0],
    [1420.0, 193.0, -1710.0, 99.0],
    [1700.0, 189.0, -2560.0, 96.0],
    [1780.0, 202.0, -3450.0, 79.0],
    [1890.0, 216.0, -4290.0, 105.0],
    [2280.0, 265.0, -5070.0, 106.0],
    [2060.0, 338.0, -5870.0, 118.0],
    [1290.0, 386.0, -6300.0, 125.0],
    [519.0, 395.0, -6010.0, 117.0],
    [232.0, 371.0, -5210.0, 109.0],
    [458.0, 330.0, -4400.0, 108.0],
];

const fn sqrt_newton(x: f64) -> f64 {
    if x == 0.0 {
        return 0.0;
    }
    let mut guess = if x > 1.0 { x * 0.5 } else { 1.0 };
    let mut i = 0;
    while i < 100 {
        guess = (guess + x / guess) * 0.5;
        i += 1;
    }
    guess
}

const fn normalize_xz(x: f64, z: f64) -> (f64, f64) {
    let l = sqrt_newton(x * x + z * z);
    (x / l, z / l)
}

const fn build_gates() -> [Gate; 14] {
    let mut gates = [Gate {
        pos: Vec3::ZERO,
        r: 0.0,
        normal: Vec3::ZERO,
    }; 14];
    let mut i = 0;
    while i < 14 {
        let x = RAW[i][0];
        let y = RAW[i][1];
        let z = RAW[i][2];
        let r = RAW[i][3];
        let (px, pz) = if i == 0 {
            (810.0, 2280.0)
        } else {
            (RAW[i - 1][0], RAW[i - 1][2])
        };
        let (mut nx, mut nz) = normalize_xz(x - px, z - pz);
        if i + 1 < 14 {
            let (tx, tz) = normalize_xz(RAW[i + 1][0] - x, RAW[i + 1][2] - z);
            nx += tx;
            nz += tz;
            let (ux, uz) = normalize_xz(nx, nz);
            nx = ux;
            nz = uz;
        }
        gates[i] = Gate {
            pos: Vec3 { x, y, z },
            r,
            normal: Vec3 { x: nx, y: 0.0, z: nz },
        };
        i += 1;
    }
    gates
}

pub static GATES: [Gate; 14] = build_gates();

pub fn stamp(t: f64) -> String {
    let cs = round_half_up(t * 100.0);
    let minutes = (cs / 6000.0).floor();
    let secs = format!("{:05.2}", (cs % 6000.0) / 100.0);
    format!("{}:{}", minutes as i64, secs)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Course {
    pub index: usize,
    pub start: f64,
    pub penalty: f64,
    pub finish: f64,
    pub split: f64,
    pub missed: bool,
}

impl Course {
    pub fn new() -> Self {
        Course {
            index: 0,
            start: 0.0,
            penalty: 0.0,
            finish: 0.0,
            split: 0.0,
            missed: false,
        }
    }

    pub fn target(&self) -> Option<&'static Gate> {
        GATES.get(self.index)
    }

    pub fn complete(&self) -> bool {
        self.index >= GATES.len()
    }

    pub fn reset(&mut self) {
        self.index = 0;
        self.start = 0.0;
        self.penalty = 0.0;
        self.finish = 0.0;
        self.split = 0.0;
        self.missed = false;
    }

    pub fn elapsed<F: Flyer>(&self, f: &F) -> f64 {
        if self.finish != 0.0 {
            self.finish
        } else if self.index > 0 {
            f.time() - self.start + self.penalty
        } else {
            0.0
        }
    }

    pub fn distance<F: Flyer>(&self, f: &F) -> f64 {
        match self.target() {
            None => 0.0,
            Some(g) => {
                let dx = wrap(f.pos().x - g.pos.x);
                let dy = f.pos().y - g.pos.y;
                let dz = wrap(f.pos().z - g.pos.z);
                (dx * dx + dy * dy + dz * dz).sqrt()
            }
        }
    }

    pub fn tick<F: Flyer>(&mut self, f: &F) -> bool {
        let g = match self.target() {
            Some(g) => *g,
            None => return false,
        };
        if !f.crash().is_empty() {
            return false;
        }
        let previous = f.previous();
        let pos = f.pos();
        let a = previous.sub(g.pos).dot(g.normal);
        let b = pos.sub(g.pos).dot(g.normal);
        if a * b <= 0.0 && a != b && (a - b).abs() < 10.0 {
            let crossing = previous.lerp(pos, a / (a - b)).sub(g.pos);
            if crossing.length_squared() < g.r * g.r {
                if self.index == 0 {
                    self.start = f.time();
                }
                self.index += 1;
                self.split = f.time();
                self.missed = false;
                if self.complete() {
                    self.finish = self.elapsed(f);
                }
                return true;
            }
        }
        if b > g.r * 0.5 || self.distance(f) > 1550.0 {
            self.missed = true;
        }
        if b < -g.r && self.distance(f) < 1030.0 {
            self.missed = false;
        }
        false
    }

    pub fn retry<F: Flyer>(&mut self, f: &mut F) {
        if self.index == 0 || self.complete() {
            f.reset(Mode::Course, f.craft(), 0);
            self.reset();
            return;
        }
        let anchor = GATES[self.index - 1].pos;
        let target = self.target().unwrap().pos;
        f.relaunch(anchor, target);
        self.missed = false;
        self.penalty += 5.0;
    }
}

impl Default for Course {
    fn default() -> Self {
        Course::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flight::{Command, Flight, DT};
    use crate::math::{clamp, smooth, wrap_angle};
    use crate::world::{wrap, World};

    #[test]
    fn stamp_format() {
        assert_eq!(stamp(59.999), "1:00.00");
        assert_eq!(stamp(0.0), "0:00.00");
        assert_eq!(stamp(61.2), "1:01.20");
        assert_eq!(stamp(125.07), "2:05.07");
    }

    #[test]
    fn gates_layout_and_normals() {
        assert_eq!(GATES.len(), 14);
        assert_eq!(GATES[0].pos, Vec3::new(810.0, 298.0, 1620.0));
        assert_eq!(GATES[0].r, 106.0);
        assert_eq!(GATES[13].pos, Vec3::new(458.0, 330.0, -4400.0));
        for g in GATES.iter() {
            let len = g.normal.length();
            assert!((len - 1.0).abs() < 1e-9, "normal length {len}");
            assert_eq!(g.normal.y, 0.0);
        }
        // First gate normal bisects spawn->gate and gate->next directions.
        // Spawn offset (810,2280)->(810,1620) is (0,-660): direction (0,-1).
        let n0 = GATES[0].normal;
        assert!(n0.x.abs() < 1.0 && n0.z < 0.0, "{n0:?}");
    }

    // --- Full-course autopilot (native, ported sim) -------------------------
    // Sign conventions verified in flight.rs fly()/aim() and TS flight.spec.ts:
    //  * positive roll input -> positive bank (target_bank = roll*max_bank)
    //    -> lift tilted right -> course (atan2(vx,-vz)) increases.
    //  * pitch input does not set alpha directly: fly() mixes a base path
    //    angle toward +0.52 (pitch>=0) or -0.94 (pitch<0), then solves for
    //    the alpha that achieves that flight-path angle `path`. So the
    //    autopilot inverts that mix for its desired gamma instead of
    //    feeding a raw PD pitch (which would be very asymmetric).

    const BANK_LIMIT: f64 = 0.85; // rad (~49 deg)
    const HEADING_GAIN: f64 = 4.0; // rad bank per rad heading error
    const GAMMA_LIMIT: f64 = 0.35; // rad (~20 deg)

    fn course_autopilot_cmd(f: &Flight, course: &Course) -> Command {
        let mut cmd = Command::neutral();
        cmd.throttle = Some(1.0);
        cmd.stunt = false;
        cmd.brake = false;
        let Some(gate) = course.target() else {
            return cmd;
        };
        // 3D pursuit of the gate centre (wrap-aware in x/z).
        let dx = wrap(gate.pos.x - f.pos.x);
        let dz = wrap(gate.pos.z - f.pos.z);
        let dy = gate.pos.y - f.pos.y;
        let horiz = (dx * dx + dz * dz).sqrt();
        let desired_course = dx.atan2(-dz);
        let heading_err = wrap_angle(desired_course - f.course);
        let p = f.plane();
        let ratio = f.speed / f.stall_limit();
        let max_bank = p.bank * (0.45 + 0.55 * smooth(0.83, 1.33, ratio));
        let desired_bank = clamp(heading_err * HEADING_GAIN, -BANK_LIMIT, BANK_LIMIT);
        cmd.roll = clamp(desired_bank / max_bank, -1.0, 1.0);

        let desired_gamma = clamp(dy.atan2(horiz.max(1.0)), -GAMMA_LIMIT, GAMMA_LIMIT);
        // Base path angle in fly() at full throttle, no brake, well after
        // "takeoff" (last_takeoff=-100 in course reset): 0.069*smooth(engine).
        let base = 0.069 * smooth(0.78, 1.0, f.engine);
        let pilot = if desired_gamma >= base {
            (desired_gamma - base) / (0.52 - base)
        } else {
            -(base - desired_gamma) / (base + 0.94)
        };
        cmd.pitch = clamp(pilot, -1.0, 1.0);
        cmd
    }

    struct CourseRun {
        complete: bool,
        finish: f64,
        elapsed: f64,
        splits: Vec<f64>,
        gate_order: Vec<usize>,
        index: usize,
        crash: &'static str,
        time: f64,
        pos: Vec3,
        speed: f64,
        start: f64,
    }

    fn fly_course_once(world: &World) -> CourseRun {
        let mut f = Flight::new(world);
        f.reset(Mode::Course, 0, 0);
        let mut course = Course::new();
        let mut splits = Vec::new();
        let mut gate_order = Vec::new();
        let max_ticks = (240.0 / DT).round() as usize; // 28800
        for _ in 0..max_ticks {
            if course.complete() || !f.crash.is_empty() {
                break;
            }
            let cmd = course_autopilot_cmd(&f, &course);
            f.step(&cmd);
            if course.tick(&f) {
                splits.push(f.time);
                gate_order.push(course.index);
                let gp = GATES[course.index - 1].pos;
                let (cdx, cdy, cdz) = (wrap(f.pos.x - gp.x), f.pos.y - gp.y, wrap(f.pos.z - gp.z));
                eprintln!(
                    "gate {:2} t={:7.3} pos=({:7.1},{:6.1},{:7.1}) v={:5.1} bank={:6.1}deg gamma={:6.3} dist~{:.1}/{:.0} missed={}",
                    course.index - 1,
                    f.time,
                    f.pos.x,
                    f.pos.y,
                    f.pos.z,
                    f.speed,
                    f.bank.to_degrees(),
                    f.gamma,
                    (cdx * cdx + cdy * cdy + cdz * cdz).sqrt(),
                    GATES[course.index - 1].r,
                    course.missed
                );
            }
        }
        let elapsed = course.elapsed(&f);
        CourseRun {
            complete: course.complete(),
            finish: course.finish,
            elapsed,
            splits,
            gate_order,
            index: course.index,
            crash: f.crash,
            time: f.time,
            pos: f.pos,
            speed: f.speed,
            start: course.start,
        }
    }

    #[test]
    fn course_completion_swift() {
        let world = World::load_default();
        let run1 = fly_course_once(&world);
        eprintln!(
            "course_completion_swift: index={} crash={:?} time={:.3} finish={:.6} elapsed={:.6} start={:.6} pos={:?} speed={:.1} splits={:?}",
            run1.index, run1.crash, run1.time, run1.finish, run1.elapsed, run1.start, run1.pos, run1.speed, run1.splits
        );
        assert!(
            run1.crash.is_empty(),
            "Swift crashed {:?} at t={} index={} pos={:?} splits={:?}",
            run1.crash,
            run1.time,
            run1.index,
            run1.pos,
            run1.splits
        );
        assert!(
            run1.index == GATES.len(),
            "timeout/incomplete: index={} time={} pos={:?} target={:?} splits={:?}",
            run1.index,
            run1.time,
            run1.pos,
            GATES.get(run1.index),
            run1.splits
        );
        assert!(run1.complete, "course.complete() is false");
        assert!(
            run1.finish > 0.0 && run1.finish < 240.0,
            "finish {}",
            run1.finish
        );
        assert_eq!(
            run1.elapsed.to_bits(),
            run1.finish.to_bits(),
            "elapsed {} finish {}",
            run1.elapsed,
            run1.finish
        );
        assert_eq!(
            run1.gate_order,
            (1..=GATES.len()).collect::<Vec<_>>(),
            "gate order {:?}",
            run1.gate_order
        );
        assert_eq!(run1.splits.len(), GATES.len());
        for w in run1.splits.windows(2) {
            assert!(
                w[1] > w[0],
                "splits not strictly increasing: {:?}",
                run1.splits
            );
        }
        assert!(
            (run1.finish - (run1.splits[GATES.len() - 1] - run1.splits[0])).abs() < 1e-9,
            "finish {} vs last-first {}",
            run1.finish,
            run1.splits[GATES.len() - 1] - run1.splits[0]
        );

        // Determinism: identical controller from scratch -> bitwise finish.
        let run2 = fly_course_once(&world);
        assert!(
            run2.crash.is_empty(),
            "rerun crashed {:?} index={} pos={:?}",
            run2.crash,
            run2.index,
            run2.pos
        );
        assert_eq!(
            run1.finish.to_bits(),
            run2.finish.to_bits(),
            "finish not deterministic {} vs {}",
            run1.finish,
            run2.finish
        );
        assert_eq!(run1.splits, run2.splits, "splits not deterministic");
        eprintln!(
            "course_completion_swift finish={:.6} stamp={}",
            run1.finish,
            stamp(run1.finish)
        );
    }

    // --- Kestrel J2 course autopilot ---------------------------------------
    // Same pursuit pattern as course_autopilot_cmd (inverted gamma mix, bank
    // from heading error with fly()'s max_bank formula read from the jet's own
    // spec), retuned for the jet: full throttle with stunt held (afterburner
    // regime, speed ~135-140 m/s vs the Swift's ~80). Observed tuning: the
    // Swift gains (bank 0.85, gain 4.0) orbit gate 9 (closest approach 273 m);
    // gentler gains (bank 1.0, gain 2.0) overshoot into a wing strike. Bank
    // 1.3 / gain 6.0 centres every gate but still orbits gate 11 (closest
    // approach 120.9 m vs r=117), so the aim point anticipates the gate's
    // bisector normal inside 500 m (see kestrel_autopilot_cmd). cmd.pitch
    // stays well below the 0.8 cobra-entry threshold (desired_gamma clamped;
    // observed max pilot ~0.11), so holding stunt never engages high-alpha.

    const KESTREL_BANK_LIMIT: f64 = 1.3; // rad (~74 deg)
    const KESTREL_HEADING_GAIN: f64 = 6.0; // rad bank per rad heading error
    const KESTREL_GAMMA_LIMIT: f64 = 0.35; // rad (~20 deg)

    fn kestrel_autopilot_cmd(f: &Flight, course: &Course) -> Command {
        let mut cmd = Command::neutral();
        cmd.throttle = Some(1.0);
        cmd.stunt = true; // burner regime held for the whole run
        cmd.brake = false;
        let Some(gate) = course.target() else {
            return cmd;
        };
        let dx = wrap(gate.pos.x - f.pos.x);
        let dz = wrap(gate.pos.z - f.pos.z);
        let dy = gate.pos.y - f.pos.y;
        let horiz = (dx * dx + dz * dz).sqrt();
        // Aim-point anticipation: pure pursuit of the gate centre orbits the
        // gate at jet speeds when the turn radius exceeds the remaining
        // distance (observed at gates 9 and 11). Within 500 m, shift the aim
        // point beyond the gate along its bisector normal (up to 400 m) so
        // the jet turns onto the next leg instead of circling the centre.
        // Far from the gate (lead = 0) this is exactly the Swift pursuit.
        let lead = (500.0 - horiz).clamp(0.0, 400.0);
        let aim_dx = dx + gate.normal.x * lead;
        let aim_dz = dz + gate.normal.z * lead;
        let desired_course = aim_dx.atan2(-aim_dz);
        let heading_err = wrap_angle(desired_course - f.course);
        let p = f.plane();
        let ratio = f.speed / f.stall_limit();
        let max_bank = p.bank * (0.45 + 0.55 * smooth(0.83, 1.33, ratio));
        let desired_bank = clamp(
            heading_err * KESTREL_HEADING_GAIN,
            -KESTREL_BANK_LIMIT,
            KESTREL_BANK_LIMIT,
        );
        cmd.roll = clamp(desired_bank / max_bank, -1.0, 1.0);

        let desired_gamma = clamp(
            dy.atan2(horiz.max(1.0)),
            -KESTREL_GAMMA_LIMIT,
            KESTREL_GAMMA_LIMIT,
        );
        let base = 0.069 * smooth(0.78, 1.0, f.engine);
        let pilot = if desired_gamma >= base {
            (desired_gamma - base) / (0.52 - base)
        } else {
            -(base - desired_gamma) / (base + 0.94)
        };
        cmd.pitch = clamp(pilot, -1.0, 1.0);
        cmd
    }

    struct KestrelRun {
        complete: bool,
        finish: f64,
        elapsed: f64,
        splits: Vec<f64>,
        gate_order: Vec<usize>,
        index: usize,
        crash: &'static str,
        time: f64,
        pos: Vec3,
        speed: f64,
        start: f64,
        crossing_dists: Vec<f64>,
        worst_margin: f64,
        min_dist_to_target: f64,
        ever_high_alpha: bool,
        max_pitch_input: f64,
    }

    fn fly_course_kestrel_once(world: &World) -> KestrelRun {
        let mut f = Flight::new(world);
        f.reset(Mode::Course, 2, 0);
        let mut course = Course::new();
        let mut splits = Vec::new();
        let mut gate_order = Vec::new();
        let mut crossing_dists = Vec::new();
        let mut worst_margin = f64::INFINITY;
        let mut min_dist_to_target = f64::INFINITY;
        let mut ever_high_alpha = false;
        let mut max_pitch_input = 0.0f64;
        let max_ticks = (240.0 / DT).round() as usize; // 28800
        for _ in 0..max_ticks {
            if course.complete() || !f.crash.is_empty() {
                break;
            }
            let cmd = kestrel_autopilot_cmd(&f, &course);
            max_pitch_input = max_pitch_input.max(cmd.pitch);
            f.step(&cmd);
            ever_high_alpha = ever_high_alpha || f.high_alpha;
            if course.tick(&f) {
                splits.push(f.time);
                gate_order.push(course.index);
                // Recompute the swept crossing point (same segment math as
                // Course::tick) to report how far inside the gate opening
                // the crossing was. f.previous() still holds the pre-step pos.
                let gi = course.index - 1;
                let gp = GATES[gi].pos;
                let previous = f.previous();
                let pos = f.pos();
                let a = previous.sub(gp).dot(GATES[gi].normal);
                let b = pos.sub(gp).dot(GATES[gi].normal);
                let crossing_len = if (a - b).abs() > 1e-12 {
                    previous.lerp(pos, a / (a - b)).sub(gp).length()
                } else {
                    f64::INFINITY
                };
                crossing_dists.push(crossing_len);
                worst_margin = worst_margin.min(GATES[gi].r - crossing_len);
                eprintln!(
                    "kestrel gate {:2} t={:7.3} pos=({:7.1},{:6.1},{:7.1}) v={:5.1} bank={:6.1}deg gamma={:6.3} crossing={:6.1}/{:.0} margin={:6.1} burner={:.2} high_alpha={}",
                    gi,
                    f.time,
                    f.pos.x,
                    f.pos.y,
                    f.pos.z,
                    f.speed,
                    f.bank.to_degrees(),
                    f.gamma,
                    crossing_len,
                    GATES[gi].r,
                    GATES[gi].r - crossing_len,
                    f.burner,
                    f.high_alpha
                );
                min_dist_to_target = f64::INFINITY;
            } else if let Some(g) = course.target() {
                let dx = wrap(f.pos.x - g.pos.x);
                let dy = f.pos.y - g.pos.y;
                let dz = wrap(f.pos.z - g.pos.z);
                let d = (dx * dx + dy * dy + dz * dz).sqrt();
                min_dist_to_target = min_dist_to_target.min(d);
            }
        }
        let elapsed = course.elapsed(&f);
        KestrelRun {
            complete: course.complete(),
            finish: course.finish,
            elapsed,
            splits,
            gate_order,
            index: course.index,
            crash: f.crash,
            time: f.time,
            pos: f.pos,
            speed: f.speed,
            start: course.start,
            crossing_dists,
            worst_margin,
            min_dist_to_target,
            ever_high_alpha,
            max_pitch_input,
        }
    }

    #[test]
    fn course_completion_kestrel() {
        let world = World::load_default();
        let run1 = fly_course_kestrel_once(&world);
        eprintln!(
            "course_completion_kestrel: index={} crash={:?} time={:.3} finish={:.6} elapsed={:.6} start={:.6} pos={:?} speed={:.1} splits={:?} worst_margin={:.1} min_dist_to_target={:.1} ever_high_alpha={} max_pitch_input={:.3} crossing_dists={:?}",
            run1.index,
            run1.crash,
            run1.time,
            run1.finish,
            run1.elapsed,
            run1.start,
            run1.pos,
            run1.speed,
            run1.splits,
            run1.worst_margin,
            run1.min_dist_to_target,
            run1.ever_high_alpha,
            run1.max_pitch_input,
            run1.crossing_dists
        );
        assert!(
            run1.crash.is_empty(),
            "Kestrel crashed {:?} at t={} index={} pos={:?} splits={:?} min_dist_to_target={} target={:?}",
            run1.crash,
            run1.time,
            run1.index,
            run1.pos,
            run1.splits,
            run1.min_dist_to_target,
            GATES.get(run1.index)
        );
        assert!(
            !run1.ever_high_alpha,
            "cobra engaged during course run (max_pitch_input={})",
            run1.max_pitch_input
        );
        assert!(
            run1.index == GATES.len(),
            "timeout/incomplete: index={} time={} pos={:?} speed={} min_dist_to_target={:.1} target={:?} splits={:?} crossing_dists={:?}",
            run1.index,
            run1.time,
            run1.pos,
            run1.speed,
            run1.min_dist_to_target,
            GATES.get(run1.index),
            run1.splits,
            run1.crossing_dists
        );
        assert!(run1.complete, "course.complete() is false");
        assert!(
            run1.finish > 60.0 && run1.finish < 240.0,
            "finish {} outside (60, 240)",
            run1.finish
        );
        assert_eq!(
            run1.elapsed.to_bits(),
            run1.finish.to_bits(),
            "elapsed {} finish {}",
            run1.elapsed,
            run1.finish
        );
        assert_eq!(
            run1.gate_order,
            (1..=GATES.len()).collect::<Vec<_>>(),
            "gate order {:?}",
            run1.gate_order
        );
        assert_eq!(run1.splits.len(), GATES.len());
        for w in run1.splits.windows(2) {
            assert!(
                w[1] > w[0],
                "splits not strictly increasing: {:?}",
                run1.splits
            );
        }

        // Determinism: identical controller from scratch -> bitwise finish.
        let run2 = fly_course_kestrel_once(&world);
        assert!(
            run2.crash.is_empty() && run2.complete,
            "rerun incomplete: index={} crash={:?} pos={:?}",
            run2.index,
            run2.crash,
            run2.pos
        );
        assert_eq!(
            run1.finish.to_bits(),
            run2.finish.to_bits(),
            "finish not deterministic {} vs {}",
            run1.finish,
            run2.finish
        );
        assert_eq!(run1.splits, run2.splits, "splits not deterministic");
        eprintln!(
            "course_completion_kestrel finish={:.6} stamp={} worst_margin={:.1}",
            run1.finish,
            stamp(run1.finish),
            run1.worst_margin
        );
    }

    #[test]
    fn first_gate_crossing_and_retry() {
        let world = World::load_default();
        let mut f = Flight::new(&world);
        f.reset(Mode::Course, 0, 0);
        let mut course = Course::new();
        let c = Command::neutral();
        while course.index == 0 && f.time < 14.0 {
            f.step(&c);
            course.tick(&f);
        }
        assert_eq!(course.index, 1);
        assert!(f.crash().is_empty());
        let t = course.elapsed(&f);
        course.retry(&mut f);
        assert!(
            (course.elapsed(&f) - (t + 5.0)).abs() < 1e-7,
            "elapsed {} vs {}",
            course.elapsed(&f),
            t + 5.0
        );
        assert_eq!(f.pos, GATES[0].pos);
        assert_eq!(course.penalty, 5.0);
    }
}
