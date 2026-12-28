//! World: 2048x2048 heightfield @16 m over a 32768 m torus, strips,
//! bridge, spatial-hash obstacles. Port of TS world.ts with identical
//! decode arithmetic (f32-rounded heights, f64 interpolation).

use std::collections::HashMap;
use std::io::Read;

pub const N: usize = 2048;
pub const CELL: f64 = 16.0;
pub const PERIOD: f64 = N as f64 * CELL; // 32768
pub const HALF: f64 = PERIOD / 2.0;

#[inline]
pub fn wrap(x: f64) -> f64 {
    x - PERIOD * ((x + HALF) / PERIOD).floor()
}

#[inline]
pub fn grid_index(i: i64, j: i64) -> usize {
    ((i.rem_euclid(N as i64)) + (j.rem_euclid(N as i64)) * N as i64) as usize
}

#[inline]
pub fn world_x(i: i64) -> f64 {
    i as f64 * CELL - HALF
}

#[derive(Clone, Copy, Debug)]
pub struct Strip {
    pub name: &'static str,
    pub x: f64,
    pub z: f64,
    pub length: f64,
    pub width: f64,
    pub alt: f64,
    pub heading: f64,
    pub number: u32,
}

pub const STRIPS: [Strip; 3] = [
    Strip { name: "Port Sol", x: 0.0, z: 0.0, length: 1720.0, width: 48.0, alt: 22.0, heading: 0.0, number: 36 },
    Strip { name: "Gull Point", x: 7560.0, z: -6432.0, length: 1400.0, width: 42.0, alt: 42.0, heading: std::f64::consts::FRAC_PI_2, number: 9 },
    Strip { name: "South Cay", x: -4900.0, z: 8080.0, length: 1140.0, width: 36.0, alt: 12.0, heading: 0.0, number: 36 },
];

pub fn to_strip(s: &Strip, x: f64, z: f64) -> (f64, f64) {
    let dx = wrap(x - s.x);
    let dz = wrap(z - s.z);
    if s.heading == 0.0 {
        (dx, dz)
    } else {
        (dz, -dx)
    }
}

pub fn from_strip(s: &Strip, u: f64, v: f64) -> (f64, f64) {
    if s.heading == 0.0 {
        (s.x + u, s.z + v)
    } else {
        (s.x - v, s.z + u)
    }
}

pub const BRIDGE_X: f64 = 1780.0;
pub const BRIDGE_Z: f64 = -3450.0;
pub const BRIDGE_WIDTH: f64 = 2630.0;
pub const BRIDGE_H: f64 = 115.0;
pub const BRIDGE_TOWER: f64 = 262.0;

pub const LANDMARKS: [(&str, f64, f64); 8] = [
    ("Sol Bridge", BRIDGE_X, BRIDGE_Z),
    ("Crown Peak", -3990.0, -7420.0),
    ("The Needles", 3820.0, 1420.0),
    ("Mirage Bay", 6050.0, 5990.0),
    ("Drift Key", -9610.0, 2160.0),
    ("West Ridge", -9660.0, -5630.0),
    ("Windward", -1400.0, -520.0),
    ("Cape Aurora", 8590.0, -9730.0),
];

#[derive(Clone, Copy, Debug)]
pub struct Obstacle {
    pub x: f64,
    pub z: f64,
    pub radius: f64,
    pub top: f64,
    pub bottom: f64,
    pub label: &'static str,
}

pub struct World {
    pub heights: Vec<f32>,
    obstacles: Vec<Obstacle>,
    grid: HashMap<i32, Vec<usize>>,
}

const ISLES_BIN: &[u8] = include_bytes!("../src/simulation/isles.bin");

impl World {
    pub fn load_default() -> World {
        let mut dec = flate2::read::ZlibDecoder::new(ISLES_BIN);
        let mut data = Vec::new();
        dec.read_to_end(&mut data).expect("isles.bin inflate");
        World::decode(&data)
    }

    pub fn decode(data: &[u8]) -> World {
        let mut heights = vec![0f32; N * N];
        let mut at = 0usize;
        for j in 0..N as i64 {
            for i in 0..N as i64 {
                let k = (i + j * N as i64) as usize;
                let mut code = data[at] as i64;
                at += 1;
                if code & 128 != 0 {
                    code = (code & 127) | ((data[at] as i64) << 7);
                    at += 1;
                    if code & 16384 != 0 {
                        code = (code & 16383) | ((data[at] as i64) << 14);
                        at += 1;
                    }
                }
                let delta = ((code >> 1) as i64) ^ (-(code & 1));
                let predicted = (if i > 0 { heights[k - 1] as f64 } else { 0.0 })
                    + (if j > 0 { heights[k - N] as f64 } else { 0.0 })
                    - (if i > 0 && j > 0 { heights[k - N - 1] as f64 } else { 0.0 });
                heights[k] = (predicted + delta as f64 * 0.25) as f32;
            }
        }
        assert_eq!(at, data.len(), "terrain data truncated/extra");
        World { heights, obstacles: Vec::new(), grid: HashMap::new() }
    }

    /// Exact diagonal interpolation (same triangulation as TS).
    pub fn height(&self, x: f64, z: f64) -> f64 {
        let fx = (x + HALF) / CELL;
        let fz = (z + HALF) / CELL;
        let i = fx.floor() as i64;
        let j = fz.floor() as i64;
        let u = fx - i as f64;
        let v = fz - j as f64;
        let h = &self.heights;
        let b = h[grid_index(i + 1, j)] as f64;
        let c = h[grid_index(i, j + 1)] as f64;
        if u + v <= 1.0 {
            (1.0 - u - v) * h[grid_index(i, j)] as f64 + u * b + v * c
        } else {
            (u + v - 1.0) * h[grid_index(i + 1, j + 1)] as f64 + (1.0 - u) * c + (1.0 - v) * b
        }
    }

    pub fn airfield(&self, x: f64, z: f64, margin: f64) -> Option<usize> {
        for (idx, s) in STRIPS.iter().enumerate() {
            let (u, v) = to_strip(s, x, z);
            if u.abs() <= s.width / 2.0 + margin && v.abs() <= s.length / 2.0 + margin {
                return Some(idx);
            }
        }
        None
    }

    pub fn add_obstacle(&mut self, x: f64, z: f64, radius: f64, top: f64, label: &'static str, bottom: f64) {
        let idx = self.obstacles.len();
        self.obstacles.push(Obstacle { x, z, radius, top, bottom, label });
        let j0 = ((z - radius - 6.0) / 256.0).floor() as i64;
        let j1 = ((z + radius + 6.0) / 256.0).floor() as i64;
        let i0 = ((x - radius - 6.0) / 256.0).floor() as i64;
        let i1 = ((x + radius + 6.0) / 256.0).floor() as i64;
        for j in j0..=j1 {
            for i in i0..=i1 {
                let key = ((i & 127) + 128 * (j & 127)) as i32;
                self.grid.entry(key).or_default().push(idx);
            }
        }
    }

    /// Returns crash label or "" (TS-compatible strings).
    pub fn hit(&self, x: f64, y: f64, z: f64, r: f64) -> &'static str {
        let key = ((x / 256.0).floor() as i64 & 127) as i32
            + 128 * ((z / 256.0).floor() as i64 & 127) as i32;
        if let Some(list) = self.grid.get(&key) {
            for &oi in list {
                let o = &self.obstacles[oi];
                if y + r < o.bottom || y - r > o.top {
                    continue;
                }
                let dx = wrap(x - o.x);
                let dz = wrap(z - o.z);
                if dx * dx + dz * dz < (r + o.radius) * (r + o.radius) {
                    return o.label;
                }
            }
        }
        let dx = wrap(x - BRIDGE_X).abs();
        let dz = wrap(z - BRIDGE_Z).abs();
        if dx < BRIDGE_WIDTH / 2.0 + r && dz < 14.0 + r {
            if y >= BRIDGE_H - 8.0 - r && y <= BRIDGE_H + 2.0 + r {
                return "Bridge deck";
            }
            if (dx - 460.0).abs() < 13.0 + r
                && y < BRIDGE_TOWER + r
                && (dz > 8.0 - r || y < BRIDGE_H || y > BRIDGE_TOWER - 12.0)
            {
                return "Bridge tower";
            }
            if dz > 9.0 - r
                && y > BRIDGE_H
                && y < BRIDGE_H + 16.0
                    + (BRIDGE_TOWER - BRIDGE_H - 18.0)
                        * crate::math::clamp(1.0 - (dx - 460.0).abs() / 490.0, 0.0, 1.0).powi(2)
            {
                return "Bridge cables";
            }
        }
        ""
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrap_and_grid() {
        assert!((wrap(-HALF - 5.0) - (HALF - 5.0)).abs() < 1e-9);
        assert!((wrap(0.0)).abs() < 1e-12);
        assert_eq!(grid_index(-1, 0), grid_index(2047, 0));
        assert_eq!(grid_index(0, -1), grid_index(0, 2047));
    }

    #[test]
    fn loads_and_periodic() {
        let w = World::load_default();
        assert_eq!(w.heights.len(), N * N);
        let h1 = w.height(1234.5, -5678.25);
        let h2 = w.height(1234.5 + PERIOD, -5678.25);
        assert!((h1 - h2).abs() < 1e-9, "{h1} vs {h2}");
        // Port Sol strip altitude is 22 m; terrain there should be near it.
        let hs = w.height(0.0, 0.0);
        assert!((hs - 22.0).abs() < 6.0, "Port Sol height {hs}");
    }

    #[test]
    fn strips_and_bridge() {
        let w = World::load_default();
        assert_eq!(w.airfield(0.0, 0.0, 0.0), Some(0));
        assert_eq!(w.airfield(7560.0, -6432.0, 0.0), Some(1));
        assert_eq!(w.hit(BRIDGE_X, BRIDGE_H - 3.0, BRIDGE_Z, 1.0), "Bridge deck");
        assert_eq!(w.hit(0.0, 5000.0, 20000.0, 1.0), "");
        let (x, z) = from_strip(&STRIPS[1], 100.0, -200.0);
        let (u, v) = to_strip(&STRIPS[1], x, z);
        assert!((u - 100.0).abs() < 1e-9 && (v + 200.0).abs() < 1e-9);
    }

    #[test]
    fn obstacle_hit() {
        let mut w2 = World::load_default();
        w2.add_obstacle(1000.0, 1000.0, 10.0, 200.0, "Test obstacle", -2.0);
        assert_eq!(w2.hit(1005.0, 100.0, 1000.0, 2.0), "Test obstacle");
        assert_eq!(w2.hit(1005.0, 500.0, 1000.0, 2.0), "");
    }
}
