//! Halcyon H1 — 6DOF thruster-powered flight suit.
//!
//! Faithful Rust port of `src/simulation/suit.ts` (see TS file for the
//! design narrative). f64 state throughout; the allocator is the same
//! log-barrier Newton interior-point solver (10 continuation levels of
//! mu, <=4 damped Newton iterations each, Cholesky + Armijo backtracking),
//! transliterated so thrust targets match the TS solver.
//!
//! NOTE: `crate::flight` was still an empty stub when this file was
//! written, so `Command`, `Mode`, `DT`, `G` and `rhoAt` are defined here
//! (identical fields/values to TS `flight.ts`). The integrator will unify
//! them with `crate::flight` when that module lands.

use std::sync::OnceLock;

use crate::math::{clamp, damp, smooth, wrap_angle, Quat, Vec3};
use crate::world::{from_strip, wrap, World, STRIPS};

// ---------------------------------------------------------------------------
// Shared flight constants (TS flight.ts)
// ---------------------------------------------------------------------------

pub use crate::flight::{Command, Mode, DT, G, rho_at};
pub const SUIT_GEAR: f64 = 0.97;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Landing {
    Air,
    Ready,
    Bounce,
    Locked,
}

impl Landing {
    pub fn as_str(self) -> &'static str {
        match self {
            Landing::Air => "air",
            Landing::Ready => "ready",
            Landing::Bounce => "bounce",
            Landing::Locked => "locked",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SuitTelemetry {
    pub thrust: f64,
    pub boost: f64,
    pub charge: f64,
    pub boosting: bool,
    pub g_load: f64,
    pub saturation: f64,
    pub landing: Landing,
    pub idle: bool,
    pub mach: f64,
    pub speed_of_sound: f64,
    pub omega_x: f64,
    pub omega_y: f64,
    pub omega_z: f64,
    pub stabilizer: bool,
    pub stabilizer_recovering: bool,
    pub braking: bool,
    pub gliding: bool,
    pub thruster: [f64; NT],
}

// ---------------------------------------------------------------------------
// Mass properties / gains (TS suit.ts)
// ---------------------------------------------------------------------------

pub const MASS: f64 = 110.0;
const IX: f64 = 18.0; // pitch (body X)
const IY: f64 = 6.0; // yaw (body Y)
const IZ: f64 = 14.0; // roll (body Z)
pub const INERTIA: [f64; 3] = [IX, IY, IZ];
const L: f64 = 0.8; // torque reference length for allocation scaling

const BOOST_MULT: f64 = 10.0;
const BOOST_DRAIN: f64 = 8.0;
const BOOST_RECHARGE: f64 = 10.0;
const V_DRY: f64 = 150.0;
const V_BOOST: f64 = 430.0;
const V_STRAFE: f64 = 24.0;
const A_H: f64 = 12.0;
const A_H_BOOST: f64 = 37.0;
const A_H_BRAKE: f64 = 18.5;
const K_BRAKE: f64 = 2.4;
const A_UP: f64 = 26.0;
const A_DOWN: f64 = 7.5;
const A_FLARE: f64 = 9.6;
const V_CLIMB: f64 = 24.0;
const V_SINK: f64 = 4.2;
const F_CAP_DRY: f64 = 5200.0;
const F_CAP_BOOST: f64 = 30000.0;
const YAW_RATE: f64 = 1.6;
const A_LAT: f64 = 21.0;
const A_STRAFE: f64 = 6.0;
const V_TURN: f64 = A_LAT / YAW_RATE;
const K_F: f64 = 3.2;
const K_R: f64 = 2.2;
const K_HOLD: f64 = 2.6;
const TILT_MAX: f64 = 1.535;
const TILT_LOW: f64 = 0.98;
const TILT_CRUISE: f64 = 1.27;
const IDLE_LEAN: f64 = 1.15;
// Stabilizer guard.
const GUARD_RATE: f64 = 2.6;
const GUARD_TILT: f64 = 1.72;
const GUARD_EXIT_TILT: f64 = 0.52;
const GUARD_EXIT_RATE: f64 = 0.45;
const GUARD_HOLD: f64 = 0.12;
// Manual mode.
const MANUAL_THRUST: f64 = 2800.0;
const MANUAL_BOOST: f64 = 3.0;
const MANUAL_PITCH_RATE: f64 = 1.8;
const MANUAL_ROLL_RATE: f64 = 2.2;
const MANUAL_YAW_RATE: f64 = 1.4;
const MANUAL_RATE_K: f64 = 9.0;
const GE_BONUS: f64 = 0.16;
const GE_RANGE: f64 = 3.0;
// Pose drag areas (CdA, m2): x lateral, y long axis, z frontal.
const DRAG_BASE: [f64; 3] = [0.72, 0.18, 0.72];
const DRAG_CRUISE: [f64; 3] = [0.42, 0.16, 0.22];
const DRAG_BRAKE: [f64; 3] = [0.9, 0.18, 0.9];
const LIFT_AREA: f64 = 0.58;
const LIFT_CL: f64 = 1.42;

#[derive(Clone, Copy, Debug)]
pub struct Thruster {
    pub name: &'static str,
    pub r: [f64; 3],
    pub n: [f64; 3],
    pub max: f64,
    pub tau: f64,
}

// Force directions n are the thrust vectors (exhaust points the other way).
// Order matches telemetry/audio: boots L/R, palms L/R, back L/R, shoulders L/R, hips L/R.
pub const SUIT_THRUSTERS: [Thruster; NT] = [
    Thruster { name: "bootL", r: [-0.16, -0.82, 0.0], n: [0.0, 1.0, 0.0], max: 1300.0, tau: 0.05 },
    Thruster { name: "bootR", r: [0.16, -0.82, 0.0], n: [0.0, 1.0, 0.0], max: 1300.0, tau: 0.05 },
    Thruster { name: "palmL", r: [-0.42, 0.02, -0.2], n: [0.0, 0.8, -0.6], max: 400.0, tau: 0.05 },
    Thruster { name: "palmR", r: [0.42, 0.02, -0.2], n: [0.0, 0.8, -0.6], max: 400.0, tau: 0.05 },
    Thruster { name: "backL", r: [-0.18, 0.1, 0.2], n: [0.0, 0.0, -1.0], max: 600.0, tau: 0.05 },
    Thruster { name: "backR", r: [0.18, 0.1, 0.2], n: [0.0, 0.0, -1.0], max: 600.0, tau: 0.05 },
    Thruster { name: "shldL", r: [-0.28, 0.36, 0.0], n: [-0.349, 0.937, 0.0], max: 900.0, tau: 0.04 },
    Thruster { name: "shldR", r: [0.28, 0.36, 0.0], n: [0.349, 0.937, 0.0], max: 900.0, tau: 0.04 },
    Thruster { name: "hipL", r: [-0.22, -0.32, 0.1], n: [-0.55, 0.0, -0.835], max: 300.0, tau: 0.04 },
    Thruster { name: "hipR", r: [0.22, -0.32, 0.1], n: [0.55, 0.0, -0.835], max: 300.0, tau: 0.04 },
];
pub const NT: usize = 10;
// rows Fx,Fy,Fz,tx/L,ty/L,tz/L.
const W_FORCE: [f64; 6] = [0.9, 1.35, 0.6, 8.0, 8.0, 1.5];
pub const SUIT_DRY_TOTAL: f64 = 7000.0;

// Allocation matrix B (6 rows x 10 thrusters): force rows n_i, torque rows (r x n)/L.
fn make_b() -> [[f64; NT]; 6] {
    let mut b = [[0.0; NT]; 6];
    for i in 0..NT {
        let t = &SUIT_THRUSTERS[i];
        let (r, n) = (t.r, t.n);
        b[0][i] = n[0];
        b[1][i] = n[1];
        b[2][i] = n[2];
        let tx = r[1] * n[2] - r[2] * n[1];
        let ty = r[2] * n[0] - r[0] * n[2];
        let tz = r[0] * n[1] - r[1] * n[0];
        b[3][i] = tx / L;
        b[4][i] = ty / L;
        b[5][i] = tz / L;
    }
    b
}

pub fn b_matrix() -> &'static [[f64; NT]; 6] {
    static B: OnceLock<[[f64; NT]; 6]> = OnceLock::new();
    B.get_or_init(make_b)
}

const P_SCALES: [f64; 4] = [1.0, 0.62, 0.34, 0.12];

/// Weighted regularised pseudo-inverse P (10 x 6) for a force-row weight
/// multiplier. Only used as the allocator-selection token in TS; kept here
/// for parity (`p_matrix(0)` = P_NORMAL, `p_matrix(3)` = P_TORQUE).
fn make_p(force_scale: f64, b: &[[f64; NT]; 6]) -> [[f64; 6]; NT] {
    let mut w = W_FORCE;
    for k in 0..3 {
        w[k] *= force_scale;
    }
    let mut a = [[0.0; NT]; NT];
    let mut rhs = [[0.0; 6]; NT];
    for i in 0..NT {
        for j in 0..NT {
            let mut s = 0.0;
            for k in 0..6 {
                s += b[k][i] * w[k] * w[k] * b[k][j];
            }
            a[i][j] = s;
        }
    }
    for i in 0..NT {
        a[i][i] += 0.02;
    }
    for i in 0..NT {
        for k in 0..6 {
            rhs[i][k] = b[k][i] * w[k] * w[k];
        }
    }
    // Gauss-Jordan inverse of A times RHS.
    for i in 0..NT {
        let mut piv = i;
        for j in (i + 1)..NT {
            if a[j][i].abs() > a[piv][i].abs() {
                piv = j;
            }
        }
        a.swap(i, piv);
        rhs.swap(i, piv);
        let d = a[i][i];
        for k in 0..NT {
            a[i][k] /= d;
        }
        for k in 0..6 {
            rhs[i][k] /= d;
        }
        for j in 0..NT {
            if j == i {
                continue;
            }
            let f = a[j][i];
            if f == 0.0 {
                continue;
            }
            for k in 0..NT {
                let aik = a[i][k];
                a[j][k] -= f * aik;
            }
            for k in 0..6 {
                let rik = rhs[i][k];
                rhs[j][k] -= f * rik;
            }
        }
    }
    rhs
}

pub fn p_matrix(sel: usize) -> &'static [[f64; 6]; NT] {
    static P_SET: OnceLock<[[[f64; 6]; NT]; 4]> = OnceLock::new();
    let set = P_SET.get_or_init(|| {
        let b = b_matrix();
        let mut out = [[[0.0; 6]; NT]; 4];
        for (s, &fs) in P_SCALES.iter().enumerate() {
            out[s] = make_p(fs, b);
        }
        out
    });
    &set[sel.min(3)]
}

// ---------------------------------------------------------------------------
// Allocator: log-barrier Newton solver (transliterated from TS allocate())
//   J(u) = 1/2 sum_k (W_k (w_k - (Bu)_k))^2 + 1/2 LAM sum_i u_i^2,
//   0 <= u_i <= caps_i. Strictly convex; 10 continuation levels of mu
//   (each x0.05), up to 4 damped Newton solves per level, Cholesky +
//   Armijo backtracking. Deterministic, strictly feasible.
// ---------------------------------------------------------------------------

const ALLOC_LAMBDA: f64 = 1e-4;

#[derive(Clone, Copy)]
struct AllocWeights {
    w: [f64; 6],
    h: [[f64; NT]; NT],
}

fn make_alloc_weights(force_scale: f64, b: &[[f64; NT]; 6]) -> AllocWeights {
    let mut w = W_FORCE;
    for k in 0..3 {
        w[k] *= force_scale;
    }
    let mut h = [[0.0; NT]; NT];
    for i in 0..NT {
        for j in 0..NT {
            let mut s = 0.0;
            for k in 0..6 {
                s += b[k][i] * w[k] * w[k] * b[k][j];
            }
            h[i][j] = s;
        }
    }
    for i in 0..NT {
        h[i][i] += ALLOC_LAMBDA;
    }
    AllocWeights { w, h }
}

fn alloc_weights_set() -> &'static [AllocWeights; 4] {
    static SET: OnceLock<[AllocWeights; 4]> = OnceLock::new();
    SET.get_or_init(|| {
        let b = b_matrix();
        let mut out = [make_alloc_weights(1.0, b); 4];
        for (s, &fs) in P_SCALES.iter().enumerate() {
            out[s] = make_alloc_weights(fs, b);
        }
        out
    })
}

fn alloc_barrier(
    caps: &[f64; NT],
    mu: f64,
    x: &[f64; NT],
    h: &[[f64; NT]; NT],
    c: &[f64; NT],
) -> f64 {
    // Barrier objective: 1/2 u'Hu - c'u - mu * sum(ln u_i + ln(cap_i - u_i)).
    let mut j = 0.0;
    for i in 0..NT {
        let mut hx = 0.0;
        for k in 0..NT {
            hx += h[i][k] * x[k];
        }
        j += 0.5 * x[i] * hx - c[i] * x[i];
        if caps[i] > 0.0 {
            let xi = x[i];
            j -= mu * (xi.ln() + (caps[i] - xi).ln());
        }
    }
    j
}

/// Allocate thrusts for wrench `w` (rows Fx,Fy,Fz,tx/L,ty/L,tz/L) under
/// per-thruster caps. `sel` indexes P_SET force scales [1, 0.62, 0.34, 0.12]
/// (0 = normal, 3 = torque priority), mirroring TS passing a P matrix.
/// Returns the nominal-weighted relative residual of the final thrust.
pub fn allocate(w: &[f64; 6], caps: &[f64; NT], out: &mut [f64; NT], sel: usize) -> f64 {
    let b = b_matrix();
    let weights = &alloc_weights_set()[sel.min(3)];
    let (wf, h) = (&weights.w, &weights.h);
    let mut c = [0.0; NT];
    let mut c_scale = 0.0f64;
    for i in 0..NT {
        let mut s = 0.0;
        for k in 0..6 {
            s += b[k][i] * wf[k] * wf[k] * w[k];
        }
        c[i] = s;
        c_scale = c_scale.max(s.abs());
    }
    let scl = c_scale.max(1.0);
    // Feasible interior start: the diagonal Newton guess, held off both bounds.
    let mut u = [0.0; NT];
    for i in 0..NT {
        let cap = if caps[i] > 0.0 { caps[i] } else { 0.0 };
        if cap > 0.0 {
            let guess = c[i] / h[i][i];
            u[i] = clamp(guess, 0.01 * cap, 0.9 * cap);
        }
    }
    let mut trial = [0.0; NT];
    let mut g = [0.0; NT];
    let mut step = [0.0; NT];
    let mut mat = [0.0; NT * NT];
    let mut rhs = [0.0; NT];
    let mu0 = scl * scl * 1e-3;
    for outer in 0..10 {
        let mu = mu0 * 0.05f64.powi(outer);
        for _inner in 0..4 {
            // Gradient and barrier-augmented Hessian (lower triangle).
            for i in 0..NT {
                let cap = if caps[i] > 0.0 { caps[i] } else { 0.0 };
                let mut hx = 0.0;
                for k in 0..NT {
                    hx += h[i][k] * u[k];
                }
                if cap > 0.0 {
                    let ui = u[i];
                    let wi = cap - ui;
                    g[i] = hx - c[i] - mu / ui + mu / wi;
                } else {
                    g[i] = 0.0;
                }
                for jj in 0..=i {
                    let cj = if caps[jj] > 0.0 { caps[jj] } else { 0.0 };
                    let mut hh = h[i][jj];
                    if cj <= 0.0 || cap <= 0.0 {
                        hh = if i == jj { 1.0 } else { 0.0 };
                    } else if i == jj {
                        hh += mu / (u[i] * u[i]) + mu / ((cap - u[i]) * (cap - u[i]));
                    }
                    mat[i * NT + jj] = hh;
                }
                rhs[i] = if cap > 0.0 { -g[i] } else { 0.0 };
            }
            // Cholesky solve of the Newton system (in place, lower triangle).
            for i in 0..NT {
                for jj in 0..=i {
                    let mut s = mat[i * NT + jj];
                    for k in 0..jj {
                        s -= mat[i * NT + k] * mat[jj * NT + k];
                    }
                    if i == jj {
                        mat[i * NT + jj] = s.max(1e-300).sqrt();
                    } else {
                        mat[i * NT + jj] = s / mat[jj * NT + jj];
                    }
                }
            }
            for i in 0..NT {
                let mut s = rhs[i];
                for k in 0..i {
                    s -= mat[i * NT + k] * step[k];
                }
                step[i] = s / mat[i * NT + i];
            }
            for i in (0..NT).rev() {
                let mut s = step[i];
                for k in (i + 1)..NT {
                    s -= mat[k * NT + i] * step[k];
                }
                step[i] = s / mat[i * NT + i];
            }
            let mut gd = 0.0;
            for i in 0..NT {
                gd += g[i] * step[i];
            }
            if !(gd < 0.0) {
                break;
            }
            // Largest step that stays strictly inside the box, then backtrack.
            let mut alpha = 1.0f64;
            for i in 0..NT {
                let cap = if caps[i] > 0.0 { caps[i] } else { 0.0 };
                if cap <= 0.0 {
                    continue;
                }
                if step[i] > 0.0 {
                    alpha = alpha.min(0.99 * (cap - u[i]) / step[i]);
                } else if step[i] < 0.0 {
                    alpha = alpha.min(0.99 * -u[i] / step[i]);
                }
            }
            let f0 = alloc_barrier(caps, mu, &u, h, &c);
            let mut ok = false;
            for _ls in 0..30 {
                for i in 0..NT {
                    let cap = if caps[i] > 0.0 { caps[i] } else { 0.0 };
                    trial[i] = clamp(u[i] + alpha * step[i], 0.0, cap);
                }
                if alloc_barrier(caps, mu, &trial, h, &c) <= f0 + 1e-4 * alpha * gd {
                    ok = true;
                    break;
                }
                alpha *= 0.5;
            }
            if !ok {
                break;
            }
            let mut moved = 0.0f64;
            for i in 0..NT {
                moved = moved.max((trial[i] - u[i]).abs());
                u[i] = trial[i];
            }
            if moved < 1e-10 * scl {
                break;
            }
        }
    }
    let mut alloc_out = [0.0; NT];
    for i in 0..NT {
        let cap = if caps[i] > 0.0 { caps[i] } else { 0.0 };
        let mut v = u[i];
        // Snap values that the barrier has driven to the bounds.
        if v < 1e-7 * (1.0 + cap) {
            v = 0.0;
        } else if v > cap * (1.0 - 1e-9) {
            v = cap;
        }
        alloc_out[i] = clamp(v, 0.0, cap);
        out[i] = alloc_out[i];
    }
    let mut num = 0.0;
    let mut den = 0.0;
    for k in 0..6 {
        let mut s = 0.0;
        for i in 0..NT {
            s += b[k][i] * alloc_out[i];
        }
        // Telemetry residual always uses the nominal weighting.
        let e = (w[k] - s) * W_FORCE[k];
        num += e * e;
        den += (w[k] * W_FORCE[k]).powi(2);
    }
    if den > 1e-12 {
        (num / den).sqrt()
    } else {
        0.0
    }
}

/// Atmosphere helper (speed of sound by ISA temperature lapse).
pub fn speed_of_sound(y: f64) -> f64 {
    let t = 288.15 - 0.0065 * clamp(y, 0.0, 11000.0);
    (1.4 * 287.05 * t).sqrt()
}

/// Rigid-body angular acceleration for the diagonal inertia at a frozen
/// wrench, advanced with midpoint RK2 (torque-free invariants conserved).
pub fn advance_omega(omega: &mut Vec3, tx: f64, ty: f64, tz: f64, dt: f64) {
    let (x, y, z) = (omega.x, omega.y, omega.z);
    let k1x = (tx - (IZ - IY) * y * z) / IX;
    let k1y = (ty - (IX - IZ) * z * x) / IY;
    let k1z = (tz - (IY - IX) * x * y) / IZ;
    let (mx, my, mz) = (x + 0.5 * dt * k1x, y + 0.5 * dt * k1y, z + 0.5 * dt * k1z);
    let k2x = (tx - (IZ - IY) * my * mz) / IX;
    let k2y = (ty - (IX - IZ) * mz * mx) / IY;
    let k2z = (tz - (IY - IX) * mx * my) / IZ;
    *omega = Vec3::new(x + dt * k2x, y + dt * k2y, z + dt * k2z);
}

const AX: Vec3 = Vec3 { x: 1.0, y: 0.0, z: 0.0 };
const AY: Vec3 = Vec3 { x: 0.0, y: 1.0, z: 0.0 };
const AZ: Vec3 = Vec3 { x: 0.0, y: 0.0, z: 1.0 };
// Body collision spheres: x, y, z offsets from the CG and radius (m).
const BODY_SPHERES: [f64; 12] = [0.0, 0.62, 0.0, 0.3, 0.0, 0.15, 0.0, 0.4, 0.0, -0.35, 0.0, 0.34];
const LAND_SINK: f64 = 4.0;
const LAND_GS: f64 = 7.0;
const LAND_TILT: f64 = 18.0 * (std::f64::consts::PI / 180.0);
const LAND_SLOPE: f64 = 15.0 * (std::f64::consts::PI / 180.0);

fn mix_num(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * clamp(t, 0.0, 1.0)
}

pub struct SuitFlight<'w> {
    pub world: &'w World,
    pub pos: Vec3,
    pub vel: Vec3,
    pub previous: Vec3,
    pub orientation: Quat,
    pub prev_orientation: Quat,
    pub speed: f64,
    pub course: f64,
    pub gamma: f64,
    pub bank: f64,
    pub alpha: f64,
    pub slip: f64,
    pub throttle: f64,
    pub engine: f64,
    pub brake: f64,
    pub burner: f64,
    pub time: f64,
    pub last_takeoff: f64,
    pub agl: f64,
    pub load: f64,
    pub ground: bool,
    pub landed: bool,
    pub landing_rate: f64,
    pub landing_offset: f64,
    pub air_time: f64,
    pub crash: String,
    pub stall: bool,
    pub stall_count: u32,
    pub protection: f64,
    pub high_alpha: bool,
    pub roll_input: f64,
    pub mode: Mode,
    pub field: usize,
    pub craft: usize,
    pub suit: SuitTelemetry,
    // Internal state.
    pub omega: Vec3,
    pub yaw: f64,
    pub fwd_in: f64,
    pub strafe_in: f64,
    pub lift_in: f64,
    pub yaw_in: f64,
    pub brake_in: f64,
    pub thrust: [f64; NT], // actual thruster thrust (N)
    pub charge: f64,
    pub boost_vis: f64,
    pub idle: bool,
    pub landing: Landing,
    pub sat: f64,
    pub stabilizer: bool,
    pub guard: bool,
    guard_hold: f64,
    boost_lock: bool,
    anchor_x: f64,
    anchor_z: f64,
    alt_anchor: f64,
    hover_anchor: bool,
    bounce_until: f64,
    prev_des_x: f64,
    prev_des_z: f64,
    has_des: bool,
    glide_blend: f64,
    brake_ramp: f64,
    prev_lean: f64,
    prev_bank: f64,
    has_lean: bool,
    stick_quiet: f64,
    // Pose-drag factors, filtered once per tick.
    pose_sf: f64,
    pose_ab: f64,
    pose_init: bool,
    boosting_active: bool,
    sf_w: Vec3, // specific force (thrust + aero) / mass
    alloc_out: [f64; NT],
    bounced: bool,
}

impl<'w> SuitFlight<'w> {
    pub fn new(world: &'w World) -> Self {
        SuitFlight {
            world,
            pos: Vec3::ZERO,
            vel: Vec3::ZERO,
            previous: Vec3::ZERO,
            orientation: Quat::IDENTITY,
            prev_orientation: Quat::IDENTITY,
            speed: 0.0,
            course: 0.0,
            gamma: 0.0,
            bank: 0.0,
            alpha: 0.0,
            slip: 0.0,
            throttle: 0.0,
            engine: 0.0,
            brake: 0.0,
            burner: 0.0,
            time: 0.0,
            last_takeoff: -100.0,
            agl: 0.0,
            load: 1.0,
            ground: false,
            landed: false,
            landing_rate: 0.0,
            landing_offset: 0.0,
            air_time: 0.0,
            crash: String::new(),
            stall: false,
            stall_count: 0,
            protection: 0.0,
            high_alpha: false,
            roll_input: 0.0,
            mode: Mode::Free,
            field: 0,
            craft: 3,
            suit: SuitTelemetry {
                thrust: 0.0,
                boost: 0.0,
                charge: 1.0,
                boosting: false,
                g_load: 1.0,
                saturation: 0.0,
                landing: Landing::Air,
                idle: false,
                mach: 0.0,
                speed_of_sound: 340.3,
                omega_x: 0.0,
                omega_y: 0.0,
                omega_z: 0.0,
                stabilizer: true,
                stabilizer_recovering: false,
                braking: false,
                gliding: false,
                thruster: [0.0; NT],
            },
            omega: Vec3::ZERO,
            yaw: 0.0,
            fwd_in: 0.0,
            strafe_in: 0.0,
            lift_in: 0.0,
            yaw_in: 0.0,
            brake_in: 0.0,
            thrust: [0.0; NT],
            charge: 1.0,
            boost_vis: 0.0,
            idle: false,
            landing: Landing::Air,
            sat: 0.0,
            stabilizer: true,
            guard: false,
            guard_hold: 0.0,
            boost_lock: false,
            anchor_x: 0.0,
            anchor_z: 0.0,
            alt_anchor: 0.0,
            hover_anchor: false,
            bounce_until: -1.0,
            prev_des_x: 0.0,
            prev_des_z: 0.0,
            has_des: false,
            glide_blend: 0.0,
            brake_ramp: 0.0,
            prev_lean: 0.0,
            prev_bank: 0.0,
            has_lean: false,
            stick_quiet: 0.0,
            pose_sf: 0.0,
            pose_ab: 0.0,
            pose_init: false,
            boosting_active: false,
            sf_w: Vec3::ZERO,
            alloc_out: [0.0; NT],
            bounced: false,
        }
    }

    pub fn gear(&self) -> f64 {
        SUIT_GEAR
    }

    pub fn heading(&self) -> f64 {
        let fwd = Vec3::new(0.0, 0.0, -1.0).apply_quat(self.orientation);
        fwd.x.atan2(-fwd.z)
    }

    pub fn pitch(&self) -> f64 {
        let fwd = Vec3::new(0.0, 0.0, -1.0).apply_quat(self.orientation);
        clamp(fwd.y, -1.0, 1.0).asin()
    }

    fn heading_vec(&self) -> Vec3 {
        Vec3::new(self.yaw.sin(), 0.0, -self.yaw.cos())
    }
    fn right_vec(&self) -> Vec3 {
        Vec3::new(self.yaw.cos(), 0.0, self.yaw.sin())
    }

    fn prime_trim(&mut self) {
        // Pre-fill thrusters with the wrench the assist would ask for at rest.
        let v_fb = Vec3::new(0.0, MASS * G, 0.0).apply_quat(self.orientation.inverted());
        let w_des = [v_fb.x, v_fb.y, v_fb.z, 0.0, 0.0, 0.0];
        let mut caps = [0.0; NT];
        for i in 0..NT {
            caps[i] = SUIT_THRUSTERS[i].max;
        }
        allocate(&w_des, &caps, &mut self.alloc_out, 0);
        self.thrust = self.alloc_out;
        self.anchor_x = self.pos.x;
        self.anchor_z = self.pos.z;
        self.alt_anchor = self.pos.y;
    }

    pub fn anchor(&mut self) {
        self.anchor_x = self.pos.x;
        self.anchor_z = self.pos.z;
        self.alt_anchor = self.pos.y;
    }

    /// Turn the stabilizer on or off. Switching it back on hands the suit to
    /// the assist wherever the manual pilot left it.
    pub fn set_stabilizer(&mut self, on: bool) {
        if self.stabilizer == on {
            return;
        }
        self.stabilizer = on;
        self.guard = false;
        self.guard_hold = 0.0;
        self.suit.stabilizer = on;
        self.suit.stabilizer_recovering = false;
        self.has_des = false;
        self.has_lean = false;
        if on {
            let fwd = Vec3::new(0.0, 0.0, -1.0).apply_quat(self.orientation);
            if fwd.x.hypot(fwd.z) > 0.2 {
                self.yaw = fwd.x.atan2(-fwd.z);
            }
            self.anchor_x = self.pos.x;
            self.anchor_z = self.pos.z;
            self.alt_anchor = self.pos.y;
            self.hover_anchor = true;
        }
    }

    pub fn toggle_stabilizer(&mut self) {
        let on = !self.stabilizer;
        self.set_stabilizer(on);
    }

    fn update_guard(&mut self, dt: f64) {
        if !self.stabilizer || self.ground {
            self.guard = false;
            self.guard_hold = 0.0;
            return;
        }
        let up_y = Vec3::new(0.0, 1.0, 0.0).apply_quat(self.orientation).y;
        let tilt = clamp(up_y, -1.0, 1.0).acos();
        let rate = self.omega.length();
        if !self.guard {
            if rate > GUARD_RATE || tilt > GUARD_TILT {
                self.guard = true;
                self.guard_hold = 0.0;
            }
        } else if tilt < GUARD_EXIT_TILT && rate < GUARD_EXIT_RATE {
            self.guard_hold += dt;
            if self.guard_hold >= GUARD_HOLD {
                self.guard = false;
            }
        } else {
            self.guard_hold = 0.0;
        }
    }

    // ----- lifecycle ---------------------------------------------------------

    pub fn sync(&mut self) {
        self.previous = self.pos;
        self.prev_orientation = self.orientation;
    }

    pub fn align(&mut self) {
        self.sync()
    }

    pub fn reset(&mut self, mode: Mode, craft: usize, field: usize) {
        self.mode = mode;
        self.craft = craft;
        self.field = field;
        self.time = 0.0;
        self.air_time = 0.0;
        self.crash = String::new();
        self.stall = false;
        self.stall_count = 0;
        self.protection = 0.0;
        self.high_alpha = false;
        self.alpha = 0.0;
        self.slip = 0.0;
        self.gamma = 0.0;
        self.bank = 0.0;
        self.speed = 0.0;
        self.course = 0.0;
        self.throttle = 0.0;
        self.engine = 0.0;
        self.brake = 0.0;
        self.burner = 0.0;
        self.last_takeoff = -100.0;
        self.landed = false;
        self.landing_rate = 0.0;
        self.landing_offset = 0.0;
        self.omega = Vec3::ZERO;
        self.vel = Vec3::ZERO;
        self.sf_w = Vec3::new(0.0, G, 0.0);
        self.orientation = Quat::IDENTITY;
        self.fwd_in = 0.0;
        self.strafe_in = 0.0;
        self.lift_in = 0.0;
        self.yaw_in = 0.0;
        self.brake_in = 0.0;
        self.pose_sf = 0.0;
        self.pose_ab = 0.0;
        self.pose_init = false;
        self.has_des = false;
        self.glide_blend = 0.0;
        self.brake_ramp = 0.0;
        self.has_lean = false;
        self.stick_quiet = 0.0;
        self.roll_input = 0.0;
        self.charge = 1.0;
        self.boost_vis = 0.0;
        self.boost_lock = false;
        self.idle = false;
        self.landing = Landing::Air;
        self.sat = 0.0;
        self.stabilizer = true;
        self.guard = false;
        self.guard_hold = 0.0;
        self.bounce_until = -1.0;
        self.bounced = false;
        self.thrust = [0.0; NT];
        let s = &STRIPS[field];
        if mode == Mode::Takeoff {
            let (ax, az) = from_strip(s, 0.0, s.length / 2.0 - 88.0);
            self.pos = Vec3::new(ax, s.alt + SUIT_GEAR, az);
            self.ground = true;
            self.landed = false;
            self.yaw = s.heading;
            self.orientation = Quat::from_axis_angle(AY, -self.yaw);
            self.agl = 0.0;
            self.landing = Landing::Air;
            self.hover_anchor = true;
        } else {
            self.ground = false;
            if mode == Mode::Course {
                self.pos = Vec3::new(810.0, 298.0, 2280.0);
                self.yaw = 0.0;
                self.speed = 65.0;
                self.vel = Vec3::new(0.0, 0.0, -65.0);
            } else if mode == Mode::Approach {
                let (ax, az) = from_strip(s, 0.0, s.length / 2.0 + 300.0);
                let base = s.alt.max(0.0f64.max(self.world.height(ax, az)));
                self.pos = Vec3::new(ax, base + SUIT_GEAR + 25.0, az);
                self.yaw = s.heading;
                self.speed = 10.0;
                let vh = Vec3::new(self.yaw.sin(), 0.0, -self.yaw.cos());
                self.vel = Vec3::new(vh.x * 10.0, -0.8, vh.z * 10.0);
            } else {
                // Free flight: hover 12 m above the strip.
                self.pos = Vec3::new(s.x, s.alt + SUIT_GEAR + 12.0, s.z);
                self.yaw = s.heading;
            }
            self.orientation = Quat::from_axis_angle(AY, -self.yaw);
            self.speed = self.vel.length();
            self.agl = self.pos.y - SUIT_GEAR - 0.0f64.max(self.world.height(self.pos.x, self.pos.z));
            self.prime_trim();
        }
        self.update_derived();
        self.update_telemetry();
        self.sync();
    }

    pub fn relaunch(&mut self, anchor: Vec3, target: Vec3) {
        let time = self.time;
        let (craft, field) = (self.craft, self.field);
        self.reset(Mode::Course, craft, field);
        self.pos = anchor;
        self.yaw = (target.x - anchor.x).atan2(anchor.z - target.z);
        self.orientation = Quat::from_axis_angle(AY, -self.yaw);
        self.vel = Vec3::new(self.yaw.sin() * 65.0, 0.0, -self.yaw.cos() * 65.0);
        self.time = time;
        self.speed = 65.0;
        self.agl = self.pos.y - SUIT_GEAR - 0.0f64.max(self.world.height(self.pos.x, self.pos.z));
        self.prime_trim();
        self.update_derived();
        self.update_telemetry();
        self.sync();
    }

    // ----- derived quantities ------------------------------------------------

    fn update_derived(&mut self) {
        self.speed = self.vel.length();
        let hsp = self.vel.x.hypot(self.vel.z);
        let fwd = Vec3::new(0.0, 0.0, -1.0).apply_quat(self.orientation);
        let heading = fwd.x.atan2(-fwd.z);
        let right_y = Vec3::new(1.0, 0.0, 0.0).apply_quat(self.orientation).y;
        let up_y = Vec3::new(0.0, 1.0, 0.0).apply_quat(self.orientation).y;
        self.bank = (-right_y).atan2(up_y);
        self.gamma = clamp(self.vel.y / self.speed.max(1e-3), -1.0, 1.0).asin();
        self.course = if hsp > 2.0 { self.vel.x.atan2(-self.vel.z) } else { heading };
    }

    fn update_telemetry(&mut self) {
        let mut sum = 0.0;
        for i in 0..NT {
            let fr = clamp(self.thrust[i] / SUIT_THRUSTERS[i].max, 0.0, 1.0);
            self.suit.thruster[i] = fr;
            sum += self.thrust[i];
        }
        self.suit.thrust = clamp(sum / SUIT_DRY_TOTAL, 0.0, 4.0);
        self.engine = clamp(self.suit.thrust, 0.0, 1.0);
        self.throttle = clamp(self.suit.thrust, 0.0, 1.0);
        self.suit.boost = self.boost_vis;
        self.burner = self.boost_vis;
        self.suit.charge = self.charge;
        self.suit.boosting = self.boosting_active;
        self.suit.saturation = self.sat;
        self.suit.idle = self.idle;
        self.suit.landing = self.landing;
        self.suit.omega_x = self.omega.x;
        self.suit.omega_y = self.omega.y;
        self.suit.omega_z = self.omega.z;
        self.suit.stabilizer = self.stabilizer;
        self.suit.stabilizer_recovering = self.guard;
        self.brake = self.brake_in;
        self.suit.braking = self.brake_in > 0.5 && !self.idle && !self.ground;
        self.suit.gliding = self.speed > 12.0 && !self.ground && (self.idle || self.glide_blend > 0.55);
        self.suit.speed_of_sound = speed_of_sound(self.pos.y);
        self.suit.mach = self.speed / self.suit.speed_of_sound;
        // Load factor along the body up-axis from the non-gravity specific force.
        let up = Vec3::new(0.0, 1.0, 0.0).apply_quat(self.orientation);
        self.suit.g_load = clamp(self.sf_w.dot(up) / G, -6.0, 12.0);
        self.load = self.suit.g_load;
    }

    // ----- aerodynamics --------------------------------------------------------

    fn aero_force(&self, q_body: Quat, force: &mut Vec3) {
        *force = Vec3::ZERO;
        if self.speed < 0.01 {
            return;
        }
        let rho = rho_at(self.pos.y);
        // Body-frame velocity.
        let v_a = self.vel.apply_quat(q_body.inverted());
        let vmag = self.speed;
        // Pose weights (filtered once per tick in fly()).
        let sf = self.pose_sf;
        let ab = self.pose_ab;
        let tf = 1.0 + 0.62 * smooth(0.62, 1.05, vmag / speed_of_sound(self.pos.y));
        let q = -0.5 * rho * vmag * tf;
        let mut v_ab = Vec3::ZERO;
        for k in 0..3 {
            let mut c = DRAG_BASE[k] + (DRAG_CRUISE[k] - DRAG_BASE[k]) * sf;
            c += (DRAG_BRAKE[k] - c) * ab;
            v_ab.set_component(k, q * c * v_a.component(k));
        }
        *force = v_ab.apply_quat(q_body);
        // Spread-pose body lift (cl = CL sin 2a), follows the spread pose.
        let spread = smooth(-0.55, -0.95, self.lift_in);
        if spread > 0.001 && vmag > 4.0 {
            let down = -Vec3::new(0.0, 0.0, -1.0).apply_quat(q_body).y;
            if down > 0.04 {
                let alpha = clamp(down, 0.0, 1.0).asin();
                let lift = 0.5 * rho * vmag * vmag * LIFT_AREA * LIFT_CL * (2.0 * alpha).sin() * spread;
                if lift > 0.0 {
                    let vhat = self.vel.scale(1.0 / vmag);
                    let right_b = Vec3::new(1.0, 0.0, 0.0).apply_quat(q_body);
                    let lift_dir = right_b.cross(vhat).normalize();
                    *force = force.add(lift_dir.scale(lift));
                }
            }
        }
    }

    fn aerodynamic(&self, force: &mut Vec3) {
        self.aero_force(self.orientation, force);
    }

    /// Trim attitude map: given a lean/bank candidate, required thrust force
    /// (drag compensated at that candidate, capped) and the lean/bank it asks for.
    fn trim_target(
        &self,
        l: f64,
        b: f64,
        a_des: &Vec3,
        max_tilt: f64,
        fcap: f64,
    ) -> (Vec3, f64, f64) {
        let q_yaw = Quat::from_axis_angle(AY, -self.yaw);
        let q_lean = Quat::from_axis_angle(AX, -l);
        let q_bank = Quat::from_axis_angle(AZ, -b);
        let q_tmp = q_yaw.multiply(q_lean).multiply(q_bank);
        let mut drag_est = Vec3::ZERO;
        self.aero_force(q_tmp, &mut drag_est);
        let mut v_f = Vec3::new(
            a_des.x * MASS - drag_est.x,
            (a_des.y + G) * MASS - drag_est.y,
            a_des.z * MASS - drag_est.z,
        );
        let fmag = v_f.length();
        if fmag > fcap {
            v_f = v_f.scale(fcap / fmag);
        }
        let fy = v_f.y.max(0.2 * MASS * G);
        let hcap = max_tilt.tan() * fy;
        let fh = v_f.x.hypot(v_f.z);
        if fh > hcap {
            let k = hcap / fh;
            v_f.x *= k;
            v_f.z *= k;
        }
        let h_vec = self.heading_vec();
        let right_vec = self.right_vec();
        let trim_l = v_f.dot(h_vec).atan2(fy);
        let trim_b = v_f.dot(right_vec).atan2(fy);
        (v_f, trim_l, trim_b)
    }

    // ----- main tick -----------------------------------------------------------

    pub fn step(&mut self, input: &Command, dt: f64) {
        if !self.crash.is_empty() {
            return;
        }
        self.sync();
        self.time += dt;
        // Smoothed pilot demands.
        self.fwd_in = damp(self.fwd_in, clamp(input.pitch, -1.0, 1.0), 16.0, dt);
        self.strafe_in = damp(self.strafe_in, clamp(input.strafe, -1.0, 1.0), 16.0, dt);
        self.lift_in = damp(self.lift_in, clamp(input.lift, -1.0, 1.0), 16.0, dt);
        self.yaw_in = damp(self.yaw_in, clamp(input.yaw, -1.0, 1.0), 16.0, dt);
        self.brake_in = damp(self.brake_in, if input.brake { 1.0 } else { 0.0 }, 18.0, dt);
        if self.fwd_in.abs().max(self.strafe_in.abs()).max(self.yaw_in.abs()).max(self.lift_in.abs()) > 0.08
            || self.brake_in > 0.3
        {
            self.stick_quiet = 0.0;
        } else {
            self.stick_quiet += dt;
        }
        self.roll_input = self.strafe_in;
        self.update_guard(dt);
        // Boost capacitor with a depleted latch.
        let stunt = input.stunt;
        if self.charge <= 0.001 {
            self.boost_lock = true;
        } else if self.boost_lock && !stunt && self.charge >= 0.2 {
            self.boost_lock = false;
        }
        self.boosting_active = stunt
            && !self.ground
            && !self.guard
            && !self.boost_lock
            && self.charge > 0.0
            && self.lift_in > -0.9
            && if self.stabilizer { self.fwd_in } else { self.lift_in } > 0.15;
        if self.boosting_active {
            self.charge = (self.charge - dt / BOOST_DRAIN).max(0.0);
        } else {
            self.charge = (self.charge + dt / BOOST_RECHARGE).min(1.0);
        }
        self.boost_vis = damp(self.boost_vis, if self.boosting_active { 1.0 } else { 0.0 }, 9.0, dt);

        if self.ground {
            self.ground_step(dt);
        } else {
            self.fly(dt);
        }

        // World seam wrap.
        let x = wrap(self.pos.x);
        let z = wrap(self.pos.z);
        self.previous.x += x - self.pos.x;
        self.previous.z += z - self.pos.z;
        self.pos.x = x;
        self.pos.z = z;

        if !self.ground {
            self.contact();
        }
        self.update_derived();
        self.update_telemetry();
    }

    fn ground_step(&mut self, dt: f64) {
        let w = self.world.height(self.pos.x, self.pos.z);
        let surface = w.max(0.0);
        self.pos.y = surface + SUIT_GEAR;
        self.agl = 0.0;
        self.vel = Vec3::ZERO;
        self.omega = Vec3::ZERO;
        self.yaw = wrap_angle(self.yaw + self.yaw_in * 0.9 * dt);
        self.orientation = Quat::from_axis_angle(AY, -self.yaw);
        self.idle = false;
        self.landing = if self.landed { Landing::Locked } else { Landing::Air };
        self.sf_w = Vec3::new(0.0, G, 0.0);
        if self.lift_in > 0.45 {
            // Vertical launch wrench (upright) through the same allocator.
            let v_fb = Vec3::new(
                0.0,
                MASS * G * (1.02 + 0.35 * (self.lift_in - 0.45).max(0.0)),
                0.0,
            )
            .apply_quat(self.orientation.inverted());
            let w_des = [v_fb.x, v_fb.y, v_fb.z, 0.0, 0.0, 0.0];
            let mut caps = [0.0; NT];
            for i in 0..NT {
                caps[i] = SUIT_THRUSTERS[i].max;
            }
            self.sat = allocate(&w_des, &caps, &mut self.alloc_out, 0);
            let u = self.alloc_out;
            self.spool(&u, dt);
            let b = b_matrix();
            let mut fy = 0.0;
            for i in 0..NT {
                fy += b[1][i] * self.thrust[i];
            }
            if fy > MASS * G {
                self.ground = false;
                self.landed = false;
                self.last_takeoff = self.time;
                self.pos.y += 0.02;
                self.vel.y = 0.4;
                self.anchor_x = self.pos.x;
                self.anchor_z = self.pos.z;
                self.alt_anchor = self.pos.y;
                self.air_time = 0.0;
                self.bounced = false;
            }
        } else {
            self.sat = 0.0;
            self.alloc_out = [0.0; NT];
            let u = [0.0; NT];
            self.spool(&u, dt);
        }
    }

    fn spool(&mut self, u: &[f64; NT], dt: f64) {
        for i in 0..NT {
            let a = 1.0 - (-dt / SUIT_THRUSTERS[i].tau).exp();
            self.thrust[i] += (u[i] - self.thrust[i]) * a;
        }
    }

    fn fly(&mut self, dt: f64) {
        let agl = self.pos.y - SUIT_GEAR - 0.0f64.max(self.world.height(self.pos.x, self.pos.z));
        self.agl = agl;
        self.air_time += dt;
        if self.bounce_until > 0.0 && self.time > self.bounce_until {
            self.bounce_until = -1.0;
            if self.landing == Landing::Bounce {
                self.landing = Landing::Air;
            }
        }
        let assist = self.stabilizer;
        let guard = self.guard && assist;
        // Idle free-fall mode.
        self.idle = if assist { self.lift_in <= -0.9 && !guard } else { self.lift_in <= 0.05 };
        // Filtered pose-drag factors (once per tick).
        {
            let hsp0 = self.vel.x.hypot(self.vel.z);
            let sf_t = smooth(7.0, 24.0, hsp0);
            let ab_t = smooth(0.12, 0.72, self.brake_in) * (1.0 - smooth(45.0, 85.0, hsp0));
            if !self.pose_init {
                self.pose_sf = sf_t;
                self.pose_ab = ab_t;
                self.pose_init = true;
            } else {
                self.pose_sf = damp(self.pose_sf, sf_t, 6.0, dt);
                self.pose_ab = damp(self.pose_ab, ab_t, 6.0, dt);
            }
        }
        let mut v_drag = Vec3::ZERO;
        self.aerodynamic(&mut v_drag);
        let hsp = self.vel.x.hypot(self.vel.z);
        // Precision blend near the ground at low speed.
        let precision = (1.0 - smooth(6.0, 14.0, agl)) * (1.0 - smooth(6.0, 16.0, hsp));

        let mut v_f = Vec3::ZERO;
        let mut w_des = [0.0; 6];
        let mut mat_sel = 0usize;
        if assist {
            // Yaw / coordinated turns.
            let mut yaw_rate = 0.0;
            if !guard {
                let free_f = if self.idle { 1.0 } else { smooth(0.1, 0.6, self.brake_in) };
                let cap = (V_TURN / hsp.max(V_TURN)).min(1.0) * (1.0 - free_f) + free_f;
                yaw_rate = self.yaw_in * YAW_RATE * cap * (1.0 - 0.56 * precision);
                self.yaw = wrap_angle(self.yaw + yaw_rate * dt);
            }
            let h_vec = self.heading_vec();
            let right_vec = self.right_vec();
            let v_fh = self.vel.x * h_vec.x + self.vel.z * h_vec.z;
            let v_rh = self.vel.x * right_vec.x + self.vel.z * right_vec.z;
            // Desired acceleration (assist).
            let mut a_des = Vec3::ZERO;
            self.glide_blend = 0.0;
            let mut glide = 0.0;
            let braking = self.brake_in > 0.5 && !guard;
            self.brake_ramp = damp(self.brake_ramp, if braking { 1.0 } else { 0.0 }, 6.0, dt);
            if self.idle {
                // Lifters idle: attitude stabilisers only, gravity rules.
            } else if guard {
                let a_f = clamp(-v_fh * 3.4, -A_H, A_H);
                let a_r = clamp(-v_rh * K_HOLD, -A_LAT, A_LAT);
                a_des = Vec3::new(
                    a_f * h_vec.x + a_r * right_vec.x,
                    clamp(-self.vel.y * 4.6, -A_DOWN, A_UP),
                    a_f * h_vec.z + a_r * right_vec.z,
                );
                self.anchor_x = self.pos.x;
                self.anchor_z = self.pos.z;
                self.alt_anchor = self.pos.y;
                self.hover_anchor = true;
            } else {
                // Partial-thrust glide band.
                glide = smooth(15.0, 35.0, hsp)
                    * smooth(-0.4, -0.85, self.lift_in)
                    * (0.2 + 0.8 * smooth(5.0, 20.0, agl));
                self.glide_blend = glide;
                let cap_f = if braking && !self.boosting_active {
                    A_H_BRAKE
                } else {
                    A_H + (A_H_BOOST - A_H) * self.boost_vis
                };
                let cap_r = A_STRAFE + (A_LAT - A_STRAFE) * smooth(0.0, 0.7, self.yaw_in.abs());
                let v_max = (if self.boosting_active && self.fwd_in > 0.05 { V_BOOST } else { V_DRY })
                    * (1.0 - precision * 0.85);
                let hold_w = if braking {
                    1.0
                } else {
                    1.0 - smooth(
                        0.03,
                        0.15,
                        self.fwd_in.abs().max(self.strafe_in.abs()),
                    )
                };
                let v_des_f = self.fwd_in * v_max;
                let v_des_r = self.strafe_in * V_STRAFE * (1.0 - precision * 0.7);
                let k_f = K_F * (1.0 - 0.55 * smooth(40.0, 150.0, hsp));
                let a_fv = clamp((v_des_f - v_fh) * k_f, -cap_f, cap_f);
                let a_rv = clamp((v_des_r - v_rh) * K_R, -cap_r, cap_r);
                let (mut a_f, mut a_r) = (a_fv, a_rv);
                if hold_w > 0.02 {
                    let (mut a_fh, mut a_rh) = (0.0, 0.0);
                    if hsp > 1.5 {
                        // Stopping: velocity damping only.
                        self.anchor_x = self.pos.x;
                        self.anchor_z = self.pos.z;
                        if braking {
                            let decel = (hsp * K_BRAKE).min(A_H_BRAKE) * self.brake_ramp;
                            a_fh = (-v_fh / hsp) * decel;
                            a_rh = (-v_rh / hsp) * decel;
                        } else {
                            // Isotropic stop along -vhat with coast-default.
                            let coast_w = smooth(1.6, 0.7, self.stick_quiet) * smooth(25.0, 60.0, hsp);
                            let decel = (hsp * (3.4 - 2.9 * coast_w))
                                .min(cap_f * (1.0 - 0.65 * coast_w));
                            a_fh = (-v_fh / hsp) * decel;
                            a_rh = (-v_rh / hsp) * decel;
                        }
                    } else {
                        // Position anchor hold, wrap-aware, in the heading frame.
                        let dx = wrap(self.anchor_x - self.pos.x);
                        let dz = wrap(self.anchor_z - self.pos.z);
                        let d_f = dx * h_vec.x + dz * h_vec.z;
                        let d_r = dx * right_vec.x + dz * right_vec.z;
                        a_fh = clamp(d_f * 1.4 - v_fh * 3.4, -cap_f, cap_f);
                        a_rh = clamp(d_r * 1.4 - v_rh * 3.4, -cap_r, cap_r);
                    }
                    a_f = a_fv + (a_fh - a_fv) * hold_w;
                    a_r = a_rv + (a_rh - a_rv) * hold_w;
                }
                if hold_w <= 0.5 {
                    self.anchor_x = self.pos.x;
                    self.anchor_z = self.pos.z;
                }
                a_des.x = a_f * h_vec.x + a_r * right_vec.x;
                a_des.z = a_f * h_vec.z + a_r * right_vec.z;
                // Vertical channel, blended hold/rate.
                let hold_y = 1.0 - smooth(0.03, 0.18, self.lift_in.abs());
                if hold_y >= 0.5 {
                    if !self.hover_anchor {
                        self.alt_anchor = self.pos.y;
                        self.hover_anchor = true;
                    }
                    // Apex-follow: hold altitude tracks the suit up while rising.
                    if self.vel.y > 0.0 && self.pos.y > self.alt_anchor {
                        self.alt_anchor = self.pos.y;
                    }
                }
                let a_y_hold = clamp((self.alt_anchor - self.pos.y) * 1.6 - self.vel.y * 4.6, -A_DOWN, A_UP);
                let vy_target = if self.lift_in > 0.0 { self.lift_in * V_CLIMB } else { self.lift_in * V_SINK };
                let a_y_rate = clamp((vy_target - self.vel.y) * 3.2, -A_DOWN, A_UP);
                a_des.y = a_y_rate + (a_y_hold - a_y_rate) * hold_y;
                if hold_y < 0.5 {
                    self.hover_anchor = false;
                    self.alt_anchor = self.pos.y;
                }
                // Precision descent governor (sink ceiling).
                if precision > 0.05 && self.lift_in <= 0.05 {
                    let vy_floor = -(0.5 + 0.3 * agl.max(0.0));
                    if self.vel.y < vy_floor {
                        let flare = A_FLARE.min((vy_floor - self.vel.y) * 3.2);
                        a_des.y = a_des.y.max(flare);
                    }
                }
                // Ceiling.
                if self.pos.y > 4900.0 {
                    let cap = mix_num(0.5, -0.6, smooth(4900.0, 5400.0, self.pos.y));
                    if a_des.y > cap * A_UP {
                        a_des.y = cap * A_UP;
                    }
                }
            }

            // Horizontal accel slew (vector form).
            if self.idle {
                self.prev_des_x = a_des.x;
                self.prev_des_z = a_des.z;
                self.has_des = true;
            } else {
                if self.has_des {
                    let jerk = if self.brake_in > 0.5 || self.boosting_active { 105.0 } else { 75.0 };
                    let max_d = jerk * dt;
                    let dx = a_des.x - self.prev_des_x;
                    let dz = a_des.z - self.prev_des_z;
                    let dm = dx.hypot(dz);
                    if dm > max_d {
                        let k = max_d / dm;
                        a_des.x = self.prev_des_x + dx * k;
                        a_des.z = self.prev_des_z + dz * k;
                    }
                }
                self.prev_des_x = a_des.x;
                self.prev_des_z = a_des.z;
                self.has_des = true;
            }

            // Desired thrust force (world), drag compensated in feed-forward.
            v_f = Vec3::ZERO;
            if !self.idle {
                let drag_credit =
                    1.0 - 0.12 * smooth(0.3, 0.9, self.brake_in) * smooth(35.0, 95.0, hsp);
                v_f = Vec3::new(
                    a_des.x * MASS - v_drag.x * drag_credit,
                    (a_des.y + G) * MASS - v_drag.y,
                    a_des.z * MASS - v_drag.z * drag_credit,
                );
                let fcap = F_CAP_DRY + (F_CAP_BOOST - F_CAP_DRY) * self.boost_vis;
                let fmag = v_f.length();
                if fmag > fcap {
                    v_f = v_f.scale(fcap / fmag);
                }
                if glide > 0.001 {
                    v_f = v_f.scale(1.0 - 0.92 * glide);
                }
            }

            // Attitude target.
            let (mut lean, mut bank) = (0.0, 0.0);
            if self.idle {
                lean = self.fwd_in * IDLE_LEAN;
                bank = self.strafe_in * 0.7;
                let lim = 1.2;
                let m = lean.hypot(bank);
                if m > lim {
                    lean *= lim / m;
                    bank *= lim / m;
                }
            } else if guard {
                lean = 0.0;
                bank = 0.0;
            } else if braking && !self.boosting_active {
                let ah_f = a_des.x * h_vec.x + a_des.z * h_vec.z;
                let ah_r = a_des.x * right_vec.x + a_des.z * right_vec.z;
                let a_mag = ah_f.hypot(ah_r);
                let want = a_mag.atan2(G);
                let fast = smooth(35.0, 90.0, hsp);
                let max_tilt = TILT_MAX * (1.0 - 0.72 * precision);
                let mag = max_tilt.min(want + (max_tilt - want) * fast);
                if want > 1e-4 {
                    lean = ah_f.atan2(G) * (mag / want);
                    bank = ah_r.atan2(G) * (mag / want);
                }
            } else {
                // Trim attitude solved against commanded-attitude drag with a
                // warm-started damped 2-D Newton iteration.
                let tilt_base = TILT_LOW + (TILT_CRUISE - TILT_LOW) * smooth(18.0, 70.0, hsp);
                let max_tilt = (tilt_base + (TILT_MAX - tilt_base) * self.boost_vis)
                    * (1.0 - 0.72 * precision);
                let fcap = F_CAP_DRY + (F_CAP_BOOST - F_CAP_DRY) * self.boost_vis;
                let up_rot = Vec3::new(0.0, 1.0, 0.0).apply_quat(self.orientation);
                let u_y = up_rot.y;
                let u_f = up_rot.dot(h_vec);
                let u_r = up_rot.dot(right_vec);
                let mut l = u_f.atan2(u_y);
                let mut b = u_r.atan2(u_y.hypot(u_f));
                let h = 1e-3;
                for _iter in 0..5 {
                    let (vf_t, trim_l, trim_b) = self.trim_target(l, b, &a_des, max_tilt, fcap);
                    v_f = vf_t;
                    let h_l = trim_l - l;
                    let h_b = trim_b - b;
                    if h_l.abs() < 2e-4 && h_b.abs() < 2e-4 {
                        break;
                    }
                    let (g_l, g_b) = (trim_l, trim_b);
                    let (_, tl2, tb2) = self.trim_target(l + h, b, &a_des, max_tilt, fcap);
                    let d_ld_l = (tl2 - g_l) / h;
                    let d_bd_l = (tb2 - g_b) / h;
                    let (_, tl3, tb3) = self.trim_target(l, b + h, &a_des, max_tilt, fcap);
                    let d_ld_b = (tl3 - g_l) / h;
                    let d_bd_b = (tb3 - g_b) / h;
                    let (a, c, d, e) = (d_ld_l - 1.0, d_ld_b, d_bd_l, d_bd_b - 1.0);
                    let det = a * e - c * d;
                    let (mut dl, mut db) = if det.abs() < 1e-7 {
                        (-h_l, -h_b)
                    } else {
                        ((-h_l * e + c * h_b) / det, (-a * h_b + d * h_l) / det)
                    };
                    let mag = dl.hypot(db);
                    if mag > 0.6 {
                        dl *= 0.6 / mag;
                        db *= 0.6 / mag;
                    }
                    l += 0.8 * dl;
                    b += 0.8 * db;
                }
                // Final pass leaves v_f consistent with the solved attitude.
                let (vf_t, _, _) = self.trim_target(l, b, &a_des, max_tilt, fcap);
                v_f = vf_t;
                lean = l;
                bank = b;
            }
            // Glide band: attitude relaxes toward the idle lean.
            if glide > 0.001 && !guard {
                let mut il = self.fwd_in * IDLE_LEAN;
                let mut ib = self.strafe_in * 0.7;
                let im = il.hypot(ib);
                if im > 1.2 {
                    il *= 1.2 / im;
                    ib *= 1.2 / im;
                }
                lean += (il - lean) * glide;
                bank += (ib - bank) * glide;
            }
            // Commanded-attitude slew (braking exempt).
            if self.has_lean && !braking {
                let max_step = (if guard { 10.0 } else { 12.0 }) * dt;
                lean = self.prev_lean + clamp(lean - self.prev_lean, -max_step, max_step);
                bank = self.prev_bank + clamp(bank - self.prev_bank, -max_step, max_step);
            }
            self.prev_lean = lean;
            self.prev_bank = bank;
            self.has_lean = true;
            let q_yaw = Quat::from_axis_angle(AY, -self.yaw);
            let q_lean = Quat::from_axis_angle(AX, -lean);
            let q_bank = Quat::from_axis_angle(AZ, -bank);
            let q_des = q_yaw.multiply(q_lean).multiply(q_bank);
            // Attitude error in body frame (rotation vector).
            let q_inv = self.orientation.inverted();
            let mut q_err = q_inv.multiply(q_des);
            if q_err.w < 0.0 {
                q_err = Quat::new(-q_err.x, -q_err.y, -q_err.z, -q_err.w);
            }
            let vlen = q_err.x.hypot(q_err.y).hypot(q_err.z);
            let ang = 2.0 * vlen.atan2(q_err.w);
            let k_scale = if vlen > 1e-9 { ang / vlen } else { 2.0 };
            let err_x = q_err.x * k_scale;
            let err_y = q_err.y * k_scale;
            let err_z = q_err.z * k_scale;
            let k_ax = if guard { 4.5 } else { 2.8 };
            let k_ay = if guard { 4.5 } else { 2.4 };
            let k_az = if guard { 4.5 } else { 3.4 };
            let (mut wx, mut wy, mut wz) = (err_x * k_ax, err_y * k_ay, err_z * k_az);
            // Feed-forward the heading rotation.
            if yaw_rate != 0.0 {
                let v_c = Vec3::new(0.0, -yaw_rate, 0.0).apply_quat(q_inv);
                wx += v_c.x;
                wy += v_c.y;
                wz += v_c.z;
            }
            let w_max = if guard { 3.2 } else if precision > 0.5 { 0.7 } else { 1.9 };
            let wm = wx.hypot(wy).hypot(wz);
            if wm > w_max {
                let k = w_max / wm;
                wx *= k;
                wy *= k;
                wz *= k;
            }
            // Rate controller (quiet-settle damping near hover).
            let settle_q = !self.idle && self.speed < 3.0 && self.stick_quiet > 1.2;
            let k_rx = if guard { 11.0 } else if settle_q { 10.8 } else { 8.0 };
            let k_ry = if guard { 11.0 } else if settle_q { 10.1 } else { 7.5 };
            let k_rz = if guard { 11.0 } else if settle_q { 11.0 } else { 9.0 };
            let mut ax2 = k_rx * (wx - self.omega.x);
            let mut ay2 = k_ry * (wy - self.omega.y);
            let mut az2 = k_rz * (wz - self.omega.z);
            let lim = if guard { 1.3 } else if precision > 0.5 { 0.35 } else { 1.0 };
            ax2 = clamp(ax2, -14.0 * lim, 9.0 * lim);
            ay2 = clamp(ay2, -12.0 * lim, 12.0 * lim);
            az2 = clamp(az2, -14.0 * lim, 14.0 * lim);
            // tau = I*alpha + omega x (I omega)
            let gx = (IZ - IY) * self.omega.y * self.omega.z;
            let gy = (IX - IZ) * self.omega.z * self.omega.x;
            let gz = (IY - IX) * self.omega.x * self.omega.y;
            let tx = IX * ax2 + gx;
            let ty = IY * ay2 + gy;
            let tz = IZ * az2 + gz;

            // Wrench to body frame & allocate.
            if self.idle {
                v_f = Vec3::ZERO;
            }
            let v_fb = v_f.apply_quat(q_inv);
            let align_w = 1.0 - smooth(0.3, 0.7, ang);
            let along_up = v_fb.y.max(0.0);
            w_des[0] = v_fb.x * align_w;
            w_des[1] = along_up + (v_fb.y - along_up) * align_w;
            w_des[2] = v_fb.z * align_w;
            w_des[3] = tx / L;
            w_des[4] = ty / L;
            w_des[5] = tz / L;
            mat_sel = ((1.0 - align_w) * 3.0).round() as usize;
        } else {
            // Manual mode (stabilizer off): direct rate control + throttle.
            let wxc = -self.fwd_in * MANUAL_PITCH_RATE;
            let wyc = -self.yaw_in * MANUAL_YAW_RATE;
            let wzc = -self.strafe_in * MANUAL_ROLL_RATE;
            let ax2 = clamp(MANUAL_RATE_K * (wxc - self.omega.x), -16.0, 16.0);
            let ay2 = clamp(MANUAL_RATE_K * (wyc - self.omega.y), -14.0, 14.0);
            let az2 = clamp(MANUAL_RATE_K * (wzc - self.omega.z), -16.0, 16.0);
            let gx = (IZ - IY) * self.omega.y * self.omega.z;
            let gy = (IX - IZ) * self.omega.z * self.omega.x;
            let gz = (IY - IX) * self.omega.x * self.omega.y;
            w_des[0] = 0.0;
            w_des[1] = clamp(self.lift_in, 0.0, 1.0)
                * MANUAL_THRUST
                * (if self.boosting_active { MANUAL_BOOST } else { 1.0 });
            w_des[2] = 0.0;
            w_des[3] = (IX * ax2 + gx) / L;
            w_des[4] = (IY * ay2 + gy) / L;
            w_des[5] = (IZ * az2 + gz) / L;
            mat_sel = 0;
        }
        let cap = if self.boosting_active { BOOST_MULT } else { 1.0 };
        let mut caps = [0.0; NT];
        for i in 0..NT {
            caps[i] = SUIT_THRUSTERS[i].max * cap;
        }
        self.sat = allocate(&w_des, &caps, &mut self.alloc_out, mat_sel);
        let alloc_copy = self.alloc_out;
        self.spool(&alloc_copy, dt);

        // Actual wrench from spooled thrusters.
        let b = b_matrix();
        let (mut fbx, mut fby, mut fbz) = (0.0, 0.0, 0.0);
        let (mut tbx, mut tby, mut tbz) = (0.0, 0.0, 0.0);
        for i in 0..NT {
            let t = self.thrust[i];
            fbx += b[0][i] * t;
            fby += b[1][i] * t;
            fbz += b[2][i] * t;
            tbx += b[3][i] * t * L;
            tby += b[4][i] * t * L;
            tbz += b[5][i] * t * L;
        }
        let mut v_w = Vec3::new(fbx, fby, fbz).apply_quat(self.orientation).add(v_drag);
        // Ground effect cushion.
        if agl > 0.0 && agl < GE_RANGE {
            let lift_up = fby.max(0.0)
                * Vec3::new(0.0, 1.0, 0.0).apply_quat(self.orientation).y;
            if lift_up > 0.0 {
                v_w.y += GE_BONUS * (1.0 - smooth(0.0, GE_RANGE, agl)) * lift_up;
            }
        }
        self.sf_w = v_w.scale(1.0 / MASS);
        // Integrate translation (semi-implicit).
        self.vel.x += (v_w.x / MASS) * dt;
        self.vel.y += (v_w.y / MASS - G) * dt;
        self.vel.z += (v_w.z / MASS) * dt;
        if self.pos.y > 5400.0 {
            self.vel.y = self.vel.y.min(0.0);
        }
        self.pos.x += self.vel.x * dt;
        self.pos.y += self.vel.y * dt;
        self.pos.z += self.vel.z * dt;
        // Integrate rotation (body frame): midpoint RK2 at the frozen wrench.
        advance_omega(&mut self.omega, tbx, tby, tbz, dt);
        let wmag = self.omega.length();
        if wmag > 6.0 {
            self.omega = self.omega.scale(6.0 / wmag);
        }
        // Quaternion exponential map.
        let hx = self.omega.x * dt * 0.5;
        let hy = self.omega.y * dt * 0.5;
        let hz = self.omega.z * dt * 0.5;
        let ha = hx.hypot(hy).hypot(hz);
        let s = if ha > 1e-9 { ha.sin() / ha } else { 1.0 };
        let inc = Quat::new(hx * s, hy * s, hz * s, ha.cos());
        self.orientation = self.orientation.multiply(inc).normalize();
        if !(self.vel.x + self.pos.y + self.orientation.w).is_finite() {
            self.crash = "Tumble".to_string();
        }
    }

    // ----- landing / crash detection -------------------------------------------

    fn contact(&mut self) {
        let pos = self.pos;
        let h = self.world.height(pos.x, pos.z);
        let surface = h.max(0.0);
        self.agl = pos.y - SUIT_GEAR - surface;
        // Swept body spheres against terrain and obstacles.
        let steps = clamp((self.speed * DT / 0.45).ceil(), 1.0, 12.0) as i32;
        for sp in 1..=steps {
            let f = sp as f64 / steps as f64;
            let interp = self.previous.lerp(pos, f);
            for s in (0..BODY_SPHERES.len()).step_by(4) {
                let (ox, oy, oz, r) = (
                    BODY_SPHERES[s],
                    BODY_SPHERES[s + 1],
                    BODY_SPHERES[s + 2],
                    BODY_SPHERES[s + 3],
                );
                let vc = Vec3::new(ox, oy, oz).apply_quat(self.orientation).add(interp);
                let hit = self.world.hit(vc.x, vc.y, vc.z, r);
                if !hit.is_empty() {
                    self.crash = hit.to_string();
                    return;
                }
                let hg = self.world.height(vc.x, vc.z);
                if vc.y - r < hg.max(0.0) {
                    self.crash = if hg <= 0.0 { "Water contact" } else { "Terrain contact" }.to_string();
                    return;
                }
            }
        }
        // Water surface contact.
        if h <= 0.05 && pos.y - SUIT_GEAR <= 0.05 {
            self.crash = "Water contact".to_string();
            return;
        }
        if self.agl > 0.0 {
            if self.agl < 6.0 {
                let up_y = Vec3::new(0.0, 1.0, 0.0).apply_quat(self.orientation).y;
                let tilt_now = clamp(up_y, -1.0, 1.0).acos();
                let gs_now = self.vel.x.hypot(self.vel.z);
                if self.landing == Landing::Air
                    && self.vel.y > -LAND_SINK
                    && gs_now < LAND_GS
                    && tilt_now <= LAND_TILT
                    && self.terrain_slope(pos.x, pos.z) <= LAND_SLOPE
                {
                    self.landing = Landing::Ready;
                }
            }
            if self.agl > 3.0 {
                self.bounced = false;
            }
            return;
        }
        // Feet at the surface.
        let slope = self.terrain_slope(pos.x, pos.z);
        let up = Vec3::new(0.0, 1.0, 0.0).apply_quat(self.orientation);
        let tilt = clamp(up.y, -1.0, 1.0).acos();
        let sink = (-self.vel.y).max(0.0);
        let gs = self.vel.x.hypot(self.vel.z);
        if h <= 0.05 {
            self.crash = "Water contact".to_string();
            return;
        }
        if slope <= LAND_SLOPE && tilt <= LAND_TILT && sink <= LAND_SINK && gs <= LAND_GS {
            // Safe landing: stand on the terrain.
            self.landing_rate = sink;
            self.landed = true;
            self.ground = true;
            self.vel = Vec3::ZERO;
            self.omega = Vec3::ZERO;
            self.pos.y = h + SUIT_GEAR;
            self.agl = 0.0;
            self.orientation = Quat::from_axis_angle(AY, -self.yaw);
            self.air_time = 0.0;
            self.idle = false;
            self.landing = Landing::Locked;
            self.hover_anchor = true;
            self.anchor_x = self.pos.x;
            self.anchor_z = self.pos.z;
            self.alt_anchor = self.pos.y;
            self.sf_w = Vec3::new(0.0, G, 0.0);
            return;
        }
        let severe = slope > LAND_SLOPE
            || sink > LAND_SINK * 1.3
            || gs > LAND_GS * 1.3
            || tilt > LAND_TILT * 1.3;
        if !severe && !self.bounced {
            // Soft-fail band: one forgiving bounce.
            self.bounced = true;
            self.bounce_until = self.time + 0.5;
            self.landing = Landing::Bounce;
            self.vel.y = (0.4 * self.vel.y.abs() + 0.5).min(1.5);
            self.vel.x *= 0.5;
            self.vel.z *= 0.5;
            self.omega = self.omega.scale(0.5);
            self.pos.y = surface + SUIT_GEAR + 0.04;
            self.agl = 0.04;
            self.hover_anchor = true;
            self.anchor_x = self.pos.x;
            self.anchor_z = self.pos.z;
            self.alt_anchor = self.pos.y;
            return;
        }
        if slope > LAND_SLOPE {
            self.crash = "Steep slope".to_string();
        } else if tilt > LAND_TILT * 1.3 || gs > LAND_GS * 1.3 {
            self.crash = "Tumble".to_string();
        } else {
            self.crash = "Hard landing".to_string();
        }
    }

    fn terrain_slope(&self, x: f64, z: f64) -> f64 {
        let dx = (self.world.height(x + 2.0, z) - self.world.height(x - 2.0, z)) / 4.0;
        let dz = (self.world.height(x, z + 2.0) - self.world.height(x, z - 2.0)) / 4.0;
        dx.hypot(dz).atan()
    }
}

/// Mirrors TS `SUIT_CONSTANTS` (mass/inertia/boost/dry total plus B and P).
pub struct SuitConstants {
    pub mass: f64,
    pub inertia: [f64; 3],
    pub boost_mult: f64,
    pub dry_total: f64,
    pub l: f64,
}

pub fn suit_constants() -> SuitConstants {
    SuitConstants {
        mass: MASS,
        inertia: INERTIA,
        boost_mult: BOOST_MULT,
        dry_total: SUIT_DRY_TOTAL,
        l: L,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::math::Rng;

    const DEG: f64 = std::f64::consts::PI / 180.0;

    fn test_world() -> &'static World {
        static W: OnceLock<World> = OnceLock::new();
        W.get_or_init(World::load_default)
    }

    fn flight() -> SuitFlight<'static> {
        SuitFlight::new(test_world())
    }

    fn cmd(pitch: f64, lift: f64, strafe: f64, yaw: f64, brake: bool, stunt: bool) -> Command {
        Command {
            pitch,
            lift,
            strafe,
            yaw,
            brake,
            stunt,
            ..Command::neutral()
        }
    }

    fn integrate(f: &mut SuitFlight, c: &Command) {
        f.step(c, DT);
        assert!(
            (f.pos.x + f.pos.y + f.pos.z + f.speed + f.vel.x + f.vel.y + f.vel.z).is_finite(),
            "state finite"
        );
        assert!((f.omega.x + f.omega.y + f.omega.z).is_finite(), "omega finite");
        assert!((f.orientation.length() - 1.0).abs() < 1e-9, "quat norm {}", f.orientation.length());
        assert!(f.omega.length() <= 6.0001, "omega bounded {}", f.omega.length());
        for &v in &f.suit.thruster {
            assert!(v.is_finite() && v >= 0.0 && v <= 1.0001, "thruster fraction {v}");
        }
        assert!((f.suit.thrust + f.suit.charge + f.suit.g_load + f.suit.saturation).is_finite());
    }

    fn run(f: &mut SuitFlight, seconds: f64, c: &Command) {
        let n = (seconds / DT).round() as i64;
        for _ in 0..n {
            if !f.crash.is_empty() {
                break;
            }
            integrate(f, c);
        }
    }

    fn ticks(f: &mut SuitFlight, n: i64, c: &Command) {
        for _ in 0..n {
            if !f.crash.is_empty() {
                break;
            }
            integrate(f, c);
        }
    }

    fn tilt_of(f: &SuitFlight) -> f64 {
        let q = f.orientation;
        clamp(1.0 - 2.0 * (q.x * q.x + q.z * q.z), -1.0, 1.0).acos()
    }

    fn place(f: &mut SuitFlight, x: f64, y: f64, z: f64) {
        f.reset(Mode::Free, 3, 0);
        f.pos = Vec3::new(x, y, z);
        f.vel = Vec3::ZERO;
        f.yaw = 0.0;
        f.orientation = Quat::from_axis_angle(AY, 0.0);
        f.anchor();
        f.sync();
    }

    #[test]
    fn hover_30s() {
        let mut f = flight();
        f.reset(Mode::Free, 3, 0);
        let (x0, y0, z0) = (f.pos.x, f.pos.y, f.pos.z);
        let (mut max_drift, mut max_dy, mut max_tilt) = (0.0f64, 0.0f64, 0.0f64);
        let n = (30.0 / DT) as i64;
        for _ in 0..n {
            if !f.crash.is_empty() {
                break;
            }
            integrate(&mut f, &Command::neutral());
            max_drift = max_drift.max((f.pos.x - x0).hypot(f.pos.z - z0));
            max_dy = max_dy.max((f.pos.y - y0).abs());
            max_tilt = max_tilt.max(tilt_of(&f));
        }
        assert!(f.crash.is_empty(), "crash {}", f.crash);
        assert!(max_drift <= 0.5, "hover drift {max_drift}");
        assert!(max_dy <= 0.5, "hover dy {max_dy}");
        assert!(max_tilt < 2.0 * DEG, "hover tilt {}", max_tilt / DEG);
        assert!(f.vel.y.abs() < 0.05, "hover vy {}", f.vel.y);
        assert!(!f.suit.idle);
        assert!((f.suit.g_load - 1.0).abs() <= 0.02, "hover gLoad {}", f.suit.g_load);
    }

    #[test]
    fn cruise_pitch1() {
        let mut f = flight();
        place(&mut f, 0.0, 3000.0, 6000.0);
        let go = cmd(1.0, 0.0, 0.0, 0.0, false, false);
        ticks(&mut f, (15.0 / DT) as i64, &go);
        let (mut v_min, mut v_max) = (1e9f64, -1e9f64);
        let n = (10.0 / DT) as i64;
        for _ in 0..n {
            if !f.crash.is_empty() {
                break;
            }
            integrate(&mut f, &go);
            v_min = v_min.min(f.speed);
            v_max = v_max.max(f.speed);
        }
        assert!(f.crash.is_empty(), "crash {}", f.crash);
        assert!(f.speed > 145.0 && f.speed < 152.0, "cruise speed {}", f.speed);
        assert!(v_max - v_min < 0.5, "cruise ripple {}", v_max - v_min);
    }

    #[test]
    fn brake_from_150() {
        let mut f = flight();
        place(&mut f, 0.0, 1500.0, 6000.0);
        let go = cmd(1.0, 0.0, 0.0, 0.0, false, false);
        let mut guard = 0;
        while f.speed < 150.0 && guard < (60.0 / DT) as i64 && f.crash.is_empty() {
            f.step(&go, DT);
            guard += 1;
        }
        assert!(f.speed >= 150.0, "reached 150: {}", f.speed);
        let brake_cmd = cmd(0.0, 0.0, 0.0, 0.0, true, false);
        let (mut t, mut block_t) = (0.0, 0.0);
        let mut block_start = f.speed;
        let mut settled_at = -1.0f64;
        let (mut max_block, mut min_block) = (0.0f64, 1e9f64);
        let mut stopped = false;
        let n = (12.0 / DT) as i64;
        for _ in 0..n {
            if !f.crash.is_empty() {
                break;
            }
            integrate(&mut f, &brake_cmd);
            t += DT;
            block_t += DT;
            if block_t >= 0.1 - 1e-9 {
                let d = (block_start - f.speed) / block_t;
                block_start = f.speed;
                block_t = 0.0;
                if settled_at < 0.0 && d >= 17.0 {
                    settled_at = t;
                }
                if settled_at >= 0.0 && f.speed > 10.0 {
                    max_block = max_block.max(d);
                    min_block = min_block.min(d);
                }
            }
            if f.speed < 1.5 {
                stopped = true;
                break;
            }
        }
        assert!(f.crash.is_empty(), "brake crash {}", f.crash);
        assert!(stopped, "brake stopped");
        assert!(settled_at > 0.0 && settled_at <= 1.8, "brake settle {settled_at}");
        assert!(max_block <= 26.0, "brake max decel {max_block}");
        assert!(min_block >= 16.0, "brake min decel {min_block}");
    }

    #[test]
    fn boost_4000m() {
        let mut f = flight();
        place(&mut f, 0.0, 4000.0, 3000.0);
        run(&mut f, 6.0, &cmd(1.0, 0.0, 0.0, 0.0, false, false));
        let boost_cmd = cmd(1.0, 0.0, 0.0, 0.0, false, true);
        let mut max_mach = 0.0f64;
        let n = (8.0 / DT) as i64;
        for _ in 0..n {
            if !f.crash.is_empty() {
                break;
            }
            integrate(&mut f, &boost_cmd);
            max_mach = max_mach.max(f.suit.mach);
        }
        assert!(f.crash.is_empty(), "boost crash {}", f.crash);
        assert!(
            (1.05..=1.15).contains(&max_mach),
            "boost maxMach {max_mach} (want 1.05..1.15)"
        );
    }

    #[test]
    fn climb_punch() {
        let mut f = flight();
        place(&mut f, 0.0, 800.0, 4000.0);
        let climb = cmd(0.0, 1.0, 0.0, 0.0, false, false);
        ticks(&mut f, (0.5 / DT).round() as i64, &climb);
        assert!(f.crash.is_empty(), "crash {}", f.crash);
        assert!(f.vel.y > 9.0, "climb punch vy(0.5s) {}", f.vel.y);
    }

    #[test]
    fn glide_ld() {
        let mut f = flight();
        place(&mut f, 0.0, 3000.0, 3000.0);
        f.vel = Vec3::new(0.0, 0.0, -30.0);
        f.sync();
        let dive = cmd(0.5, -1.0, 0.0, 0.0, false, false);
        ticks(&mut f, (4.0 / DT) as i64, &dive);
        assert!(f.crash.is_empty(), "crash {}", f.crash);
        assert!(f.suit.idle, "dive idles lifters");
        assert!(f.vel.z.hypot(f.vel.x) > 15.0, "dive keeps speed");
        assert!(f.vel.y < -15.0, "dive vy {}", f.vel.y);
        let glide_cmd = cmd(1.0, -1.0, 0.0, 0.0, false, false);
        ticks(&mut f, (10.0 / DT) as i64, &glide_cmd);
        assert!(f.crash.is_empty(), "crash {}", f.crash);
        let hsp = f.vel.x.hypot(f.vel.z);
        let ld = hsp / (-f.vel.y).max(1e-6);
        assert!(ld > 1.2, "glide L/D {ld} (hsp {hsp}, vy {})", f.vel.y);
    }

    #[test]
    fn allocator_properties() {
        let b = b_matrix();
        let caps_base: [f64; NT] = SUIT_THRUSTERS.map(|t| t.max);
        let wf = W_FORCE;
        let lam = ALLOC_LAMBDA;
        let kkt = |w: &[f64; 6], u: &[f64; NT], cps: &[f64; NT], wf: &[f64; 6]| -> f64 {
            let mut worst = 0.0f64;
            for i in 0..NT {
                let mut g = lam * u[i];
                for k in 0..6 {
                    let mut bu = 0.0;
                    for j in 0..NT {
                        bu += b[k][j] * u[j];
                    }
                    g += b[k][i] * wf[k] * wf[k] * (bu - w[k]);
                }
                let lo = u[i] <= 1e-6 * (1.0 + cps[i]);
                let hi = u[i] >= cps[i] * (1.0 - 1e-6);
                let v = if lo && !hi {
                    (-g).max(0.0)
                } else if hi && !lo {
                    g.max(0.0)
                } else {
                    g.abs()
                };
                worst = worst.max(v);
            }
            worst
        };
        let w_torque = [0.9 * 0.12, 1.35 * 0.12, 0.6 * 0.12, 8.0, 8.0, 1.5];
        let mut rnd = Rng::new(9152);
        let (mut worst_res, mut worst_kkt) = (0.0f64, 0.0f64);
        let mut out = [0.0; NT];
        for t in 0..2500i32 {
            let mut w = [0.0; 6];
            let scale = if t % 5 == 0 {
                10.0
            } else if t % 5 == 1 {
                0.37
            } else {
                1.0
            };
            if t % 2 == 0 {
                // Realisable demand from random throttle settings.
                for j in 0..NT {
                    let u = rnd.next_f64() * SUIT_THRUSTERS[j].max * scale * (if t % 4 == 0 { 1.0 } else { 0.9 });
                    for k in 0..6 {
                        w[k] += b[k][j] * u;
                    }
                }
            } else {
                w[0] = (rnd.next_f64() - 0.5) * 6000.0 * scale;
                w[1] = rnd.next_f64() * 15000.0 * scale;
                w[2] = (rnd.next_f64() - 0.5) * 6000.0 * scale;
                w[3] = (rnd.next_f64() - 0.5) * 800.0;
                w[4] = (rnd.next_f64() - 0.5) * 400.0;
                w[5] = (rnd.next_f64() - 0.5) * 800.0;
            }
            let mut cps = [0.0; NT];
            for i in 0..NT {
                cps[i] = caps_base[i] * scale;
            }
            let torque = t % 3 == 0;
            let sel = if torque { 3 } else { 0 };
            let res = allocate(&w, &cps, &mut out, sel);
            for j in 0..NT {
                assert!(out[j] >= -1e-9 && out[j] <= cps[j] + 1e-9, "bounds t={t} j={j} u={}", out[j]);
            }
            let k = kkt(&w, &out, &cps, if torque { &w_torque } else { &wf });
            let wmax = w.iter().fold(1.0f64, |m, &v| m.max(v.abs()));
            worst_kkt = worst_kkt.max(k / wmax);
            if t % 2 == 0 {
                worst_res = worst_res.max(res);
                assert!(res < 0.02, "residual {res} at {t}");
            }
            // Determinism: same demand, same answer.
            let mut again = [0.0; NT];
            allocate(&w, &cps, &mut again, sel);
            for j in 0..NT {
                assert!((again[j] - out[j]).abs() <= 1e-9, "deterministic t={t} j={j}");
            }
        }
        assert!(worst_kkt < 1e-4, "KKT {worst_kkt}");
        // Boost wrench: pitch torque met under heavy thrust.
        let mut caps10 = [0.0; NT];
        for i in 0..NT {
            caps10[i] = caps_base[i] * 10.0;
        }
        let res_t = allocate(&[0.0, 8729.0, -2383.0, -74.0 / L, 0.0, 0.0], &caps10, &mut out, 0);
        assert!(res_t < 0.01, "boost wrench residual {res_t}");
        let mut tx = 0.0;
        for i in 0..NT {
            tx += b[3][i] * out[i] * L;
        }
        assert!((tx + 74.0).abs() <= 3.0, "boost pitch torque {tx}");
        // Unreachable demand: big residual, (effectively) zero thrust.
        let res_down = allocate(&[0.0, -9000.0, 0.0, 0.0, 0.0, 0.0], &caps_base, &mut out, 0);
        assert!(res_down > 0.2, "unreachable residual {res_down}");
        assert!(out.iter().all(|&u| u < 0.01), "unreachable returns zero thrust");
    }

    #[test]
    fn omega_invariants() {
        let mut om = Vec3::new(1.2, 0.8, -1.5);
        let energy = |w: Vec3| 0.5 * (IX * w.x * w.x + IY * w.y * w.y + IZ * w.z * w.z);
        let h2 = |w: Vec3| (IX * w.x).powi(2) + (IY * w.y).powi(2) + (IZ * w.z).powi(2);
        let (e0, h0) = (energy(om), h2(om));
        for _ in 0..600 {
            advance_omega(&mut om, 0.0, 0.0, 0.0, DT);
        }
        assert!((energy(om) - e0).abs() / e0 < 1e-4, "energy drift");
        assert!((h2(om) - h0).abs() / h0 < 1e-4, "momentum drift");
        let mut om2 = Vec3::ZERO;
        for _ in 0..120 {
            advance_omega(&mut om2, IX * 2.0, 0.0, 0.0, DT);
        }
        assert!((om2.x - 2.0).abs() <= 0.001, "constant torque spin-up {}", om2.x);
    }

    #[test]
    fn takeoff_launch() {
        let mut f = flight();
        f.reset(Mode::Takeoff, 3, 0);
        assert!(f.ground && f.agl == 0.0);
        run(&mut f, 0.1, &cmd(0.0, 1.0, 0.0, 0.0, false, false));
        run(&mut f, 1.5, &Command::neutral());
        assert!(f.ground, "launch abort stays on ground");
        run(&mut f, 2.0, &cmd(0.0, 1.0, 0.0, 0.0, false, false));
        assert!(f.crash.is_empty(), "crash {}", f.crash);
        assert!(!f.ground && f.agl > 0.3, "launched agl {}", f.agl);
    }

    fn script_cmd(tick: i64) -> Command {
        let mut c = Command::neutral();
        c.pitch = if tick < 180 { 0.7 } else if tick < 300 { 0.2 } else { 0.0 };
        c.strafe = (if (120..240).contains(&tick) { 0.5 } else { 0.0 });
        c.lift = (if (300..420).contains(&tick) {
            0.4
        } else if (480..560).contains(&tick) {
            -0.7
        } else {
            0.0
        });
        c.yaw = if (200..260).contains(&tick) { 0.6 } else { 0.0 };
        c.brake = (420..460).contains(&tick);
        c.stunt = ((300..360).contains(&tick));
        c
    }

    #[test]
    fn determinism_1200_ticks() {
        let run_once = || {
            let mut f = flight();
            f.reset(Mode::Free, 3, 0);
            for tick in 0..1200i64 {
                let c = script_cmd(tick);
                f.step(&c, DT);
            }
            f
        };
        let a = run_once();
        let b = run_once();
        assert!(a.crash.is_empty(), "crash {}", a.crash);
        let bits = |x: f64| x.to_bits();
        assert_eq!(bits(a.pos.x), bits(b.pos.x));
        assert_eq!(bits(a.pos.y), bits(b.pos.y));
        assert_eq!(bits(a.pos.z), bits(b.pos.z));
        assert_eq!(bits(a.vel.x), bits(b.vel.x));
        assert_eq!(bits(a.vel.y), bits(b.vel.y));
        assert_eq!(bits(a.vel.z), bits(b.vel.z));
        assert_eq!(bits(a.orientation.x), bits(b.orientation.x));
        assert_eq!(bits(a.orientation.y), bits(b.orientation.y));
        assert_eq!(bits(a.orientation.z), bits(b.orientation.z));
        assert_eq!(bits(a.orientation.w), bits(b.orientation.w));
        assert_eq!(bits(a.omega.x), bits(b.omega.x));
        assert_eq!(bits(a.omega.y), bits(b.omega.y));
        assert_eq!(bits(a.omega.z), bits(b.omega.z));
        assert_eq!(bits(a.yaw), bits(b.yaw));
        assert_eq!(bits(a.charge), bits(b.charge));
        for i in 0..NT {
            assert_eq!(bits(a.thrust[i]), bits(b.thrust[i]), "thrust {i}");
            assert_eq!(bits(a.suit.thruster[i]), bits(b.suit.thruster[i]), "thruster {i}");
        }
    }
}
