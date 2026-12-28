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
    use crate::flight::{Command, Flight};
    use crate::world::World;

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
