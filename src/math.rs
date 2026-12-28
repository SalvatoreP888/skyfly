//! Math helpers ported with three.js semantics (see TS math.ts / Vector3 /
//! Quaternion): Hamilton product order, conjugate-only inverse, zero-safe
//! normalize — matching rounding behaviour matters for golden parity.

pub const TAU: f64 = std::f64::consts::TAU;

#[inline]
pub fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

#[inline]
pub fn clamp01(x: f64) -> f64 {
    clamp(x, 0.0, 1.0)
}

#[inline]
pub fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// smoothstep with clamped t; reversed edges (a > b) work like TS.
#[inline]
pub fn smooth(a: f64, b: f64, x: f64) -> f64 {
    let t = clamp01((x - a) / (b - a));
    t * t * (3.0 - 2.0 * t)
}

/// JS Math.round is round-half-up (floor(x + 0.5)), also for negatives.
#[inline]
pub fn round_half_up(x: f64) -> f64 {
    (x + 0.5).floor()
}

#[inline]
pub fn wrap_angle(a: f64) -> f64 {
    a - TAU * round_half_up(a / TAU)
}

#[inline]
pub fn damp(x: f64, y: f64, s: f64, dt: f64) -> f64 {
    mix(x, y, 1.0 - (-s * dt).exp())
}

/// LCG identical to TS rng(): seed = imul(seed,1664525)+1013904223 (i32 wrap).
pub struct Rng(pub u32);
impl Rng {
    pub fn new(seed: u32) -> Self {
        Rng(seed)
    }
    pub fn next_f64(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.0 as f64) / 4294967296.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    pub const ZERO: Self = Vec3 { x: 0.0, y: 0.0, z: 0.0 };
    pub const Y: Self = Vec3 { x: 0.0, y: 1.0, z: 0.0 };

    #[inline]
    pub fn new(x: f64, y: f64, z: f64) -> Self {
        Vec3 { x, y, z }
    }
    #[inline]
    pub fn add(self, o: Vec3) -> Vec3 {
        Vec3 { x: self.x + o.x, y: self.y + o.y, z: self.z + o.z }
    }
    #[inline]
    pub fn sub(self, o: Vec3) -> Vec3 {
        Vec3 { x: self.x - o.x, y: self.y - o.y, z: self.z - o.z }
    }
    #[inline]
    pub fn neg(self) -> Vec3 {
        Vec3 { x: -self.x, y: -self.y, z: -self.z }
    }
    #[inline]
    pub fn scale(self, s: f64) -> Vec3 {
        Vec3 { x: self.x * s, y: self.y * s, z: self.z * s }
    }
    #[inline]
    pub fn div_scalar(self, s: f64) -> Vec3 {
        Vec3 { x: self.x / s, y: self.y / s, z: self.z / s }
    }
    #[inline]
    pub fn dot(self, o: Vec3) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    #[inline]
    pub fn cross(self, o: Vec3) -> Vec3 {
        Vec3 {
            x: self.y * o.z - self.z * o.y,
            y: self.z * o.x - self.x * o.z,
            z: self.x * o.y - self.y * o.x,
        }
    }
    #[inline]
    pub fn length_squared(self) -> f64 {
        self.dot(self)
    }
    #[inline]
    pub fn length(self) -> f64 {
        self.length_squared().sqrt()
    }
    /// three.js: divideScalar(length || 1) — zero vector stays zero.
    #[inline]
    pub fn normalize(self) -> Vec3 {
        let l = self.length();
        if l == 0.0 {
            self
        } else {
            self.div_scalar(l)
        }
    }
    /// three.js Quaternion.applyQuaternion: t = 2(qvec x v); v + qw*t + qvec x t.
    /// Assumes unit q; no renormalization.
    #[inline]
    pub fn apply_quat(self, q: Quat) -> Vec3 {
        let qv = Vec3 { x: q.x, y: q.y, z: q.z };
        let t = qv.cross(self).scale(2.0);
        self.add(t.scale(q.w)).add(qv.cross(t))
    }
    #[inline]
    pub fn component(self, i: usize) -> f64 {
        match i {
            0 => self.x,
            1 => self.y,
            _ => self.z,
        }
    }
    #[inline]
    pub fn set_component(&mut self, i: usize, v: f64) {
        match i {
            0 => self.x = v,
            1 => self.y = v,
            _ => self.z = v,
        }
    }
    #[inline]
    pub fn lerp(self, o: Vec3, t: f64) -> Vec3 {
        Vec3 {
            x: mix(self.x, o.x, t),
            y: mix(self.y, o.y, t),
            z: mix(self.z, o.z, t),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quat {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub w: f64,
}

impl Quat {
    pub const IDENTITY: Self = Quat { x: 0.0, y: 0.0, z: 0.0, w: 1.0 };

    #[inline]
    pub fn new(x: f64, y: f64, z: f64, w: f64) -> Self {
        Quat { x, y, z, w }
    }
    /// Axis is NOT normalized (three.js semantics; callers pass unit axes).
    #[inline]
    pub fn from_axis_angle(axis: Vec3, angle: f64) -> Quat {
        let s = (angle * 0.5).sin();
        Quat { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: (angle * 0.5).cos() }
    }
    /// Hamilton product self * o (o is applied first to vectors).
    #[inline]
    pub fn multiply(self, o: Quat) -> Quat {
        Quat {
            x: self.w * o.x + self.x * o.w + self.y * o.z - self.z * o.y,
            y: self.w * o.y - self.x * o.z + self.y * o.w + self.z * o.x,
            z: self.w * o.z + self.x * o.y - self.y * o.x + self.z * o.w,
            w: self.w * o.w - self.x * o.x - self.y * o.y - self.z * o.z,
        }
    }
    #[inline]
    pub fn multiply_assign(&mut self, o: Quat) {
        *self = self.multiply(o);
    }
    /// three.js invert() = conjugate only (NOT conjugate/|q|^2).
    #[inline]
    pub fn inverted(self) -> Quat {
        Quat { x: -self.x, y: -self.y, z: -self.z, w: self.w }
    }
    #[inline]
    pub fn length(self) -> f64 {
        (self.x * self.x + self.y * self.y + self.z * self.z + self.w * self.w).sqrt()
    }
    #[inline]
    pub fn normalize(self) -> Quat {
        self.div_scalar(self.length())
    }
    #[inline]
    pub fn div_scalar(self, s: f64) -> Quat {
        Quat { x: self.x / s, y: self.y / s, z: self.z / s, w: self.w / s }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rng_matches_ts_lcg() {
        // TS: seed=(imul(seed,1664525)+1013904223)|0; out=(seed>>>0)/2^32
        let mut r = Rng::new(9152);
        let first = r.next_f64();
        // compute expected by hand in u32 wrapping
        let mut s: u32 = 9152u32.wrapping_mul(1664525).wrapping_add(1013904223);
        let expect = (s as f64) / 4294967296.0;
        assert_eq!(first, expect);
        s = s.wrapping_mul(1664525).wrapping_add(1013904223);
        assert_eq!(r.next_f64(), (s as f64) / 4294967296.0);
    }

    #[test]
    fn quat_apply_matches_three_formula() {
        let q = Quat::from_axis_angle(Vec3::Y, std::f64::consts::FRAC_PI_2);
        let v = Vec3::new(1.0, 0.0, 0.0).apply_quat(q);
        // Rotating +X by +90deg about +Y (right-handed) gives -Z... three uses
        // the same formula; check against rotation matrix R_y(90): x->(0,0,-1)? 
        // R_y(theta): x' = x cos + z sin; z' = -x sin + z cos. (1,0,0)->(0,0,-1).
        assert!(v.x.abs() < 1e-12 && (v.z + 1.0).abs() < 1e-12, "{v:?}");
    }

    #[test]
    fn smooth_reversed_edges() {
        assert_eq!(smooth(-0.55, -0.95, -0.95), 1.0);
        assert_eq!(smooth(-0.55, -0.95, -0.55), 0.0);
        assert!((smooth(-0.55, -0.95, -0.75) - 0.5).abs() < 1e-12);
    }

    #[test]
    fn normalize_zero_stays_zero() {
        assert_eq!(Vec3::ZERO.normalize(), Vec3::ZERO);
    }
}
