//! Halcyon H1 flight-suit renderer (wgpu port of TS `render/suit.ts`,
//! `suitPose.ts`, `suitFx.ts`).
//!
//! - Body geometry is built once in [`SuitRenderer::new`] per joint (19
//!   joints, `loftY` elliptical lofts + Batch-style box/ball/rod pieces),
//!   vertex-coloured from the TS palette (TEAL/GOLD/GRAPHITE/BRONZE/STEEL…).
//!   The TS canvas atlas is *not* ported in this milestone: colour zones
//!   are baked per piece instead of sampled from a texture.
//! - Posing is a faithful port of `SuitAnimator`: 9 pose tables blended
//!   by weight (hover/cruise/bank/flare/crouch/takeoff/idle/brake),
//!   per-group-spring chasing (arms K45 C10, legs K75 C13.5, head K110
//!   C16 on a fixed 1/60 s sub-step), head-look, streamline/glide/brake
//!   offsets, landing dip, and two-bone leg IK onto `World::height` near
//!   the ground (heights are sampled through `flight.world` each frame,
//!   so no 16 MB height copy is kept here).
//! - FX (simplified but present): merged double-shell thruster plumes and
//!   aperture glow billboards driven by a storage buffer of the 10 socket
//!   pos/quat/shape tuples, ground blob, CPU particle pool (128), CPU
//!   contrail ribbons (4x40), transonic vapour collar, Mach-1 shock ring,
//!   procedural speed streaks and a boost aura. WGSL ports the main TS
//!   plume/glow/trail/collar/ring/streak/aura formulas.
//! - Conventions follow `terrain_render.rs`: camera-relative positions
//!   (camera sits at the rel-space origin, so `cameraPosition` terms use
//!   `-relPos`), row-major math matrices flattened column-major for WGSL,
//!   no depth attachment (the suit pass loads the colour target after the
//!   terrain pass; see module notes in `render`).
//!
//! Deviations / approximations are flagged inline (`// APPROX:`).

use wgpu::util::DeviceExt;

use crate::math::{clamp, damp, smooth, Quat, Vec3};
use crate::suit::SuitFlight;
use crate::terrain_render::Camera;
use crate::world::World;

// ---------------------------------------------------------------------------
// Constants / palette (TS suit.ts)
// ---------------------------------------------------------------------------

pub const N_JOINTS: usize = 19;
const NT: usize = 10;

const J_HIPS: usize = 0;
const J_SPINE: usize = 1;
const J_CHEST: usize = 2;
const J_NECK: usize = 3;
const J_HEAD: usize = 4;
const J_SHOULDER_L: usize = 5;
const J_UPPER_L: usize = 6;
const J_FOREARM_L: usize = 7;
const J_HAND_L: usize = 8;
const J_SHOULDER_R: usize = 9;
const J_UPPER_R: usize = 10;
const J_FOREARM_R: usize = 11;
const J_HAND_R: usize = 12;
const J_THIGH_L: usize = 13;
const J_SHIN_L: usize = 14;
const J_FOOT_L: usize = 15;
const J_THIGH_R: usize = 16;
const J_SHIN_R: usize = 17;
const J_FOOT_R: usize = 18;

const SOLE_OFFSET: f64 = 0.97;
const FOOT_SOLE: f64 = 0.075;
const THIGH_LEN: f64 = 0.44;
const SHIN_LEN: f64 = 0.4;
const G0: f64 = 9.80665;
const SUN_DIR: [f32; 3] = [0.706, 0.269, -0.655];

/// sRGB (display) -> linear-light, per channel. Applied once at the
/// single Batch colour boundary: every PartB piece (patch_grid / box_c /
/// ball / rod / disc_xy) passes its hex colour through `hex()`, so this
/// is the one conversion point for all suit vertex paint. Without it the
/// renderer treated display-referred values as linear light and the
/// sRGB output brightened them again (washed-out cyan).
fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}
fn hex(c: u32) -> [f32; 3] {
    [
        srgb_to_linear(((c >> 16) & 0xff) as f32 / 255.0),
        srgb_to_linear(((c >> 8) & 0xff) as f32 / 255.0),
        srgb_to_linear((c & 0xff) as f32 / 255.0),
    ]
}
const TEAL: u32 = 0x1b666a;
const GOLD: u32 = 0xd9a441;
const BRONZE: u32 = 0x9a6b28;
const GRAPHITE: u32 = 0x0a0f12;
const GRAPH: u32 = 0x1c272b;
const STEEL: u32 = 0x94a6ad;
const ORANGE: u32 = 0xff7a24;
const DARK: u32 = 0x040809;
const PLASMA: u32 = 0x5df4ff;

// Thruster kinds / plume base shape (TS suitFx.ts).
const KIND: [f32; NT] = [0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 2.0, 2.0];
const BASE_LEN: [f64; NT] = [0.95, 0.95, 0.52, 0.52, 1.15, 1.15, 0.62, 0.62, 0.32, 0.32];
const BASE_RAD: [f64; NT] = [0.082, 0.082, 0.048, 0.048, 0.086, 0.086, 0.058, 0.058, 0.042, 0.042];
const TRAIL_SOURCES: [usize; 4] = [4, 5, 0, 1];
const PARTICLE_COUNT: usize = 128;
const TRAIL_COUNT: usize = 4;
const TRAIL_N: usize = 40;
const TRAIL_LIFE: f64 = 1.0;

// ---------------------------------------------------------------------------
// Small f64 quat/vec helpers on top of crate::math (three.js semantics)
// ---------------------------------------------------------------------------

type V3 = Vec3;

fn q_axis(axis: V3, ang: f64) -> Quat {
    Quat::from_axis_angle(axis, ang)
}
fn q_euler_xyz(x: f64, y: f64, z: f64) -> Quat {
    q_axis(Vec3::new(1.0, 0.0, 0.0), x)
        .multiply(q_axis(Vec3::Y, y))
        .multiply(q_axis(Vec3::new(0.0, 0.0, 1.0), z))
}
fn q_euler_yxz(x: f64, y: f64, z: f64) -> Quat {
    q_axis(Vec3::Y, y)
        .multiply(q_axis(Vec3::new(1.0, 0.0, 0.0), x))
        .multiply(q_axis(Vec3::new(0.0, 0.0, 1.0), z))
}
fn q_from_unit_vectors(a: V3, b: V3) -> Quat {
    let d = a.dot(b);
    if d < -0.999999 {
        // 180 degrees: pick any orthogonal axis.
        let axis = if a.x.abs() < 0.9 {
            Vec3::new(1.0, 0.0, 0.0).cross(a)
        } else {
            a.cross(Vec3::new(0.0, 1.0, 0.0))
        }
        .normalize();
        return q_axis(axis, std::f64::consts::PI);
    }
    let axis = a.cross(b);
    Quat::new(axis.x, axis.y, axis.z, 1.0 + d).normalize()
}
fn q_normalize(q: Quat) -> Quat {
    let l = q.length();
    if l > 1e-12 { q.div_scalar(l) } else { Quat::IDENTITY }
}
fn q_slerp(a: Quat, b: Quat, t: f64) -> Quat {
    let mut bb = b;
    let d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
    if d < 0.0 {
        bb = Quat::new(-b.x, -b.y, -b.z, -b.w);
    }
    let d = clamp(d.abs(), -1.0, 1.0);
    if d > 0.9995 {
        // nlerp for near-parallel.
        return q_normalize(Quat::new(
            a.x + (bb.x - a.x) * t,
            a.y + (bb.y - a.y) * t,
            a.z + (bb.z - a.z) * t,
            a.w + (bb.w - a.w) * t,
        ));
    }
    let th = d.acos();
    let s = th.sin();
    let wa = ((1.0 - t) * th).sin() / s;
    let wb = (t * th).sin() / s;
    Quat::new(
        a.x * wa + bb.x * wb,
        a.y * wa + bb.y * wb,
        a.z * wa + bb.z * wb,
        a.w * wa + bb.w * wb,
    )
}
/// Row-major 4x4 from pos + quat (matches terrain_render mat convention).
fn mat_from_pos_quat(pos: V3, q: Quat) -> [[f32; 4]; 4] {
    let (x, y, z, w) = (q.x, q.y, q.z, q.w);
    let m = [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y), pos.x],
        [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x), pos.y],
        [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y), pos.z],
        [0.0, 0.0, 0.0, 1.0],
    ];
    m.map(|r| r.map(|v| v as f32))
}
fn mat_mul(a: &[[f32; 4]; 4], b: &[[f32; 4]; 4]) -> [[f32; 4]; 4] {
    let mut out = [[0.0f32; 4]; 4];
    for i in 0..4 {
        for j in 0..4 {
            for k in 0..4 {
                out[i][j] += a[i][k] * b[k][j];
            }
        }
    }
    out
}
fn put_f32(buf: &mut [u8], off: usize, v: f32) {
    buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
}
fn put_vec4(buf: &mut [u8], off: usize, v: [f32; 4]) {
    for (i, x) in v.iter().enumerate() {
        put_f32(buf, off + i * 4, *x);
    }
}
fn put_mat4x4(buf: &mut [u8], off: usize, m: &[[f32; 4]; 4]) {
    for c in 0..4 {
        for r in 0..4 {
            put_f32(buf, off + (c * 4 + r) * 4, m[r][c]);
        }
    }
}
fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn norm3(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if l > 1e-12 { [v[0] / l, v[1] / l, v[2] / l] } else { v }
}
fn f32s_to_bytes(data: &[f32]) -> Vec<u8> {
    let mut b = Vec::with_capacity(data.len() * 4);
    for v in data {
        b.extend_from_slice(&v.to_le_bytes());
    }
    b
}
fn u32s_to_bytes(data: &[u32]) -> Vec<u8> {
    let mut b = Vec::with_capacity(data.len() * 4);
    for v in data {
        b.extend_from_slice(&v.to_le_bytes());
    }
    b
}
fn make_vbuf(device: &wgpu::Device, label: &'static str, data: &[f32]) -> wgpu::Buffer {
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some(label),
        contents: &f32s_to_bytes(data),
        usage: wgpu::BufferUsages::VERTEX,
    })
}
fn make_ibuf(device: &wgpu::Device, label: &'static str, data: &[u32]) -> wgpu::Buffer {
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some(label),
        contents: &u32s_to_bytes(data),
        usage: wgpu::BufferUsages::INDEX,
    })
}

// ---------------------------------------------------------------------------
// Geometry builder: loftY + Batch pieces (box / ball / rod / patch)
// Vertex = pos3, normal3, colour3 (joint index appended at upload).
// ---------------------------------------------------------------------------

#[derive(Default)]
struct PartB {
    v: Vec<[f32; 9]>,
    idx: Vec<u32>,
}
impl PartB {
    fn vert(&mut self, p: [f32; 3], n: [f32; 3], c: [f32; 3]) -> u32 {
        let id = self.v.len() as u32;
        self.v.push([p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2]]);
        id
    }
    /// Patch grid `(rows+1) x (cols+1)` positions with computed smooth
    /// normals (three `patch` + `computeVertexNormals` equivalent).
    fn patch_grid(
        &mut self,
        grid: &[[f64; 3]],
        rows: usize,
        cols: usize,
        colour: u32,
        reverse: bool,
        weld_seam: bool,
    ) {
        debug_assert_eq!(grid.len(), (rows + 1) * (cols + 1));
        let col = hex(colour);
        let stride = cols + 1;
        let mut tris: Vec<[u32; 3]> = Vec::new();
        for i in 0..rows {
            for j in 0..cols {
                let a = (i * stride + j) as u32;
                let b = a + stride as u32;
                if reverse {
                    tris.push([a, b, a + 1]);
                    tris.push([b, b + 1, a + 1]);
                } else {
                    tris.push([a, a + 1, b]);
                    tris.push([b, a + 1, b + 1]);
                }
            }
        }
        let mut nor = vec![[0f32; 3]; grid.len()];
        let gp = |k: u32| -> [f32; 3] {
            let p = grid[k as usize];
            [p[0] as f32, p[1] as f32, p[2] as f32]
        };
        for t in &tris {
            let (pa, pb, pc) = (gp(t[0]), gp(t[1]), gp(t[2]));
            // three.js: n = (C-B) x (A-B)
            let cb = [pc[0] - pb[0], pc[1] - pb[1], pc[2] - pb[2]];
            let ab = [pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]];
            let n = cross3(cb, ab);
            for k in t {
                let e = &mut nor[*k as usize];
                e[0] += n[0];
                e[1] += n[1];
                e[2] += n[2];
            }
        }
        for n in nor.iter_mut() {
            *n = norm3(*n);
            if n.iter().all(|x| x.abs() < 1e-12) {
                *n = [0.0, 1.0, 0.0];
            }
        }
        if weld_seam {
            for i in 0..=rows {
                let a = i * stride;
                let b = a + cols;
                let s = norm3([
                    nor[a][0] + nor[b][0],
                    nor[a][1] + nor[b][1],
                    nor[a][2] + nor[b][2],
                ]);
                nor[a] = s;
                nor[b] = s;
            }
        }
        let base = self.v.len() as u32;
        for (k, p) in grid.iter().enumerate() {
            self.vert(
                [p[0] as f32, p[1] as f32, p[2] as f32],
                nor[k],
                col,
            );
        }
        for t in tris {
            self.idx.extend_from_slice(&[base + t[0], base + t[1], base + t[2]]);
        }
    }
    /// Elliptical loft around +Y. Rings: `[y, rx, rz, cx, cz]` bottom->top.
    fn loft_y(&mut self, rings: &[[f64; 5]], cols: usize, colour: u32) {
        let rows = rings.len() - 1;
        let mut grid: Vec<[f64; 3]> = Vec::with_capacity((rows + 1) * (cols + 1));
        for r in rings {
            for j in 0..=cols {
                let t = (j as f64 / cols as f64) * std::f64::consts::TAU;
                grid.push([r[3] + r[1] * t.sin(), r[0], r[4] + r[2] * t.cos()]);
            }
        }
        self.patch_grid(&grid, rows, cols, colour, false, true);
    }
    /// Loft with per-axis radius multipliers (proportions pass). Ring
    /// format is `[y, rx, rz, cx, cz]`; only rx/rz are scaled, so joint
    /// positions, ring heights and centres (pose/IK) are untouched.
    fn loft_y_s(&mut self, rings: &[[f64; 5]], cols: usize, colour: u32, sx: f64, sz: f64) {
        let scaled: Vec<[f64; 5]> = rings
            .iter()
            .map(|r| [r[0], r[1] * sx, r[2] * sz, r[3], r[4]])
            .collect();
        self.loft_y(&scaled, cols, colour);
    }
    fn box_c(
        &mut self,
        colour: u32,
        x: f64,
        y: f64,
        z: f64,
        w: f64,
        h: f64,
        d: f64,
        rx: f64,
        ry: f64,
        rz: f64,
    ) {
        let q = q_euler_yxz(rx, ry, rz);
        let col = hex(colour);
        // faces: (normal axis+sign, 4 corners CCW-ish; cull is off)
        let faces: [([f64; 3], [[f64; 3]; 4]); 6] = [
            ([0.0, 1.0, 0.0], [[-0.5, 0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]]),
            ([0.0, -1.0, 0.0], [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [-0.5, -0.5, -0.5]]),
            ([1.0, 0.0, 0.0], [[0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5]]),
            ([-1.0, 0.0, 0.0], [[-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5], [-0.5, -0.5, -0.5]]),
            ([0.0, 0.0, 1.0], [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]]),
            ([0.0, 0.0, -1.0], [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]]),
        ];
        for (nrm, quad) in faces {
            let nv = Vec3::new(nrm[0], nrm[1], nrm[2]).apply_quat(q);
            let base = self.v.len() as u32;
            for c in quad {
                let lp = Vec3::new(c[0] * w, c[1] * h, c[2] * d).apply_quat(q);
                self.vert(
                    [
                        (lp.x + x) as f32,
                        (lp.y + y) as f32,
                        (lp.z + z) as f32,
                    ],
                    [nv.x as f32, nv.y as f32, nv.z as f32],
                    col,
                );
            }
            self.idx.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }
    }
    fn ball(
        &mut self,
        colour: u32,
        x: f64,
        y: f64,
        z: f64,
        w: f64,
        h: f64,
        d: f64,
        parts: usize,
    ) {
        let col = hex(colour);
        let wseg = parts.max(5);
        let hseg = ((parts as f64) * 0.65).floor().max(5.0) as usize;
        let base = self.v.len() as u32;
        for i in 0..=hseg {
            let phi = (i as f64 / hseg as f64) * std::f64::consts::PI;
            for j in 0..=wseg {
                let th = (j as f64 / wseg as f64) * std::f64::consts::TAU;
                let (sp, cp) = phi.sin_cos();
                let (st, ct) = th.sin_cos();
                let dir = [sp * st, cp, sp * ct];
                // ellipsoid normal = dir / radii, normalised
                let n = norm3([
                    (dir[0] / w.max(1e-6)) as f32,
                    (dir[1] / h.max(1e-6)) as f32,
                    (dir[2] / d.max(1e-6)) as f32,
                ]);
                self.vert(
                    [
                        (x + dir[0] * w) as f32,
                        (y + dir[1] * h) as f32,
                        (z + dir[2] * d) as f32,
                    ],
                    n,
                    col,
                );
            }
        }
        let stride = (wseg + 1) as u32;
        for i in 0..hseg as u32 {
            for j in 0..wseg as u32 {
                let a = base + i * stride + j;
                let b = a + stride;
                // reverse=true winding so computed-facing matches explicit normals
                self.idx.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
            }
        }
    }
    fn rod(
        &mut self,
        colour: u32,
        p: [f64; 3],
        q: [f64; 3],
        r: f64,
        r2: f64,
        sides: usize,
    ) {
        let col = hex(colour);
        let pa = Vec3::new(p[0], p[1], p[2]);
        let qa = Vec3::new(q[0], q[1], q[2]);
        let axis = qa.sub(pa);
        let len = axis.length();
        if len < 1e-5 {
            return;
        }
        let dir = axis.scale(1.0 / len);
        // orthonormal basis around dir
        let refv = if dir.y.abs() < 0.9 { Vec3::Y } else { Vec3::new(1.0, 0.0, 0.0) };
        let u = dir.cross(refv).normalize();
        let v = dir.cross(u).normalize();
        let base = self.v.len() as u32;
        for j in 0..=sides {
            let t = (j as f64 / sides as f64) * std::f64::consts::TAU;
            let ring = u.scale(t.cos()).add(v.scale(t.sin()));
            let pn = ring.scale(r).add(pa);
            let qn = ring.scale(r2).add(qa);
            self.vert([pn.x as f32, pn.y as f32, pn.z as f32], [ring.x as f32, ring.y as f32, ring.z as f32], col);
            self.vert([qn.x as f32, qn.y as f32, qn.z as f32], [ring.x as f32, ring.y as f32, ring.z as f32], col);
        }
        let stride = 2u32;
        for j in 0..sides as u32 {
            let a = base + j * stride;
            let b = a + stride;
            self.idx.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
        }
        // end caps (fans)
        let c0 = self.vert([pa.x as f32, pa.y as f32, pa.z as f32], [-dir.x as f32, -dir.y as f32, -dir.z as f32], col);
        let c1 = self.vert([qa.x as f32, qa.y as f32, qa.z as f32], [dir.x as f32, dir.y as f32, dir.z as f32], col);
        for j in 0..sides as u32 {
            let a = base + j * stride;
            self.idx.extend_from_slice(&[c0, a + 1, a]);
            self.idx.extend_from_slice(&[c1, a + stride + 1, a + stride]);
        }
    }
    /// Disc (fan) in the XY plane at z, facing -Z (core/caps discs).
    fn disc_xy(&mut self, centre: [f64; 3], radius: f64, colour: u32, segs: usize, inner: f64) {
        let col = hex(colour);
        let nrm = [0.0f32, 0.0, -1.0];
        let base = self.v.len() as u32;
        if inner <= 0.0 {
            self.vert([centre[0] as f32, centre[1] as f32, centre[2] as f32], nrm, col);
            for j in 0..=segs {
                let t = (j as f64 / segs as f64) * std::f64::consts::TAU;
                self.vert(
                    [
                        (centre[0] + radius * t.cos()) as f32,
                        (centre[1] + radius * t.sin()) as f32,
                        centre[2] as f32,
                    ],
                    nrm,
                    col,
                );
            }
            for j in 0..segs as u32 {
                self.idx.extend_from_slice(&[base, base + 1 + j, base + 2 + j]);
            }
        } else {
            for j in 0..=segs {
                let t = (j as f64 / segs as f64) * std::f64::consts::TAU;
                self.vert(
                    [
                        (centre[0] + inner * t.cos()) as f32,
                        (centre[1] + inner * t.sin()) as f32,
                        centre[2] as f32,
                    ],
                    nrm,
                    col,
                );
                self.vert(
                    [
                        (centre[0] + radius * t.cos()) as f32,
                        (centre[1] + radius * t.sin()) as f32,
                        centre[2] as f32,
                    ],
                    nrm,
                    col,
                );
            }
            for j in 0..segs as u32 {
                let a = base + j * 2;
                self.idx.extend_from_slice(&[a, a + 2, a + 1, a + 2, a + 3, a + 1]);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Pose tables (TS suitPose.ts) — local Euler XYZ radians per joint
// ---------------------------------------------------------------------------

const P_HOVER: usize = 0;
const P_CRUISE: usize = 1;
const P_BANK_R: usize = 2;
const P_BANK_L: usize = 3;
const P_FLARE: usize = 4;
const P_CROUCH: usize = 5;
const P_TAKEOFF: usize = 6;
const P_IDLE: usize = 7;
const P_BRAKE: usize = 8;
const RIG_Y: [f64; 9] = [0.0, 0.0, 0.0, 0.0, -0.03, -0.26, 0.02, 0.0, -0.02];
const POSE_COUNT: usize = 9;

fn build_pose_eulers() -> [[[f64; 3]; N_JOINTS]; POSE_COUNT] {
    let mut poses = [[[0.0; 3]; N_JOINTS]; POSE_COUNT];
    let mut set = |p: usize, j: usize, x: f64, y: f64, z: f64| {
        poses[p][j] = [x, y, z];
    };
    // HOVER
    set(P_HOVER, J_HIPS, -0.07, 0.0, 0.0); set(P_HOVER, J_SPINE, -0.03, 0.0, 0.0); set(P_HOVER, J_CHEST, 0.04, 0.0, 0.0); set(P_HOVER, J_NECK, 0.04, 0.0, 0.0); set(P_HOVER, J_HEAD, 0.02, 0.0, 0.0);
    set(P_HOVER, J_SHOULDER_L, 0.03, 0.0, -0.06); set(P_HOVER, J_UPPER_L, 0.12, 0.0, -0.34); set(P_HOVER, J_FOREARM_L, 0.52, 0.0, -0.05); set(P_HOVER, J_HAND_L, -0.12, 0.0, 0.06);
    set(P_HOVER, J_SHOULDER_R, 0.03, 0.0, 0.06); set(P_HOVER, J_UPPER_R, 0.12, 0.0, 0.34); set(P_HOVER, J_FOREARM_R, 0.52, 0.0, 0.05); set(P_HOVER, J_HAND_R, -0.12, 0.0, -0.06);
    set(P_HOVER, J_THIGH_L, 0.16, 0.0, -0.1); set(P_HOVER, J_SHIN_L, -0.3, 0.0, 0.0); set(P_HOVER, J_FOOT_L, 0.14, 0.0, 0.02);
    set(P_HOVER, J_THIGH_R, 0.16, 0.0, 0.1); set(P_HOVER, J_SHIN_R, -0.3, 0.0, 0.0); set(P_HOVER, J_FOOT_R, 0.14, 0.0, -0.02);
    // CRUISE
    set(P_CRUISE, J_HIPS, 0.02, 0.0, 0.0); set(P_CRUISE, J_SPINE, 0.07, 0.0, 0.0); set(P_CRUISE, J_CHEST, 0.12, 0.0, 0.0); set(P_CRUISE, J_NECK, 0.18, 0.0, 0.0); set(P_CRUISE, J_HEAD, 0.24, 0.0, 0.0);
    set(P_CRUISE, J_SHOULDER_L, -0.04, 0.0, -0.1); set(P_CRUISE, J_UPPER_L, -0.52, 0.0, -0.3); set(P_CRUISE, J_FOREARM_L, 0.2, 0.0, -0.04); set(P_CRUISE, J_HAND_L, -0.1, 0.0, 0.05);
    set(P_CRUISE, J_SHOULDER_R, -0.04, 0.0, 0.1); set(P_CRUISE, J_UPPER_R, -0.52, 0.0, 0.3); set(P_CRUISE, J_FOREARM_R, 0.2, 0.0, 0.04); set(P_CRUISE, J_HAND_R, -0.1, 0.0, -0.05);
    set(P_CRUISE, J_THIGH_L, -0.12, 0.0, -0.06); set(P_CRUISE, J_SHIN_L, -0.1, 0.0, 0.0); set(P_CRUISE, J_FOOT_L, -0.62, 0.0, 0.03);
    set(P_CRUISE, J_THIGH_R, -0.12, 0.0, 0.06); set(P_CRUISE, J_SHIN_R, -0.1, 0.0, 0.0); set(P_CRUISE, J_FOOT_R, -0.62, 0.0, -0.03);
    // BANK_R
    set(P_BANK_R, J_HIPS, 0.0, 0.02, 0.05); set(P_BANK_R, J_SPINE, 0.02, -0.05, 0.06); set(P_BANK_R, J_CHEST, 0.05, -0.08, 0.1); set(P_BANK_R, J_NECK, 0.03, -0.16, 0.13); set(P_BANK_R, J_HEAD, 0.02, -0.2, 0.15);
    set(P_BANK_R, J_SHOULDER_L, 0.02, 0.06, -0.16); set(P_BANK_R, J_UPPER_L, -0.2, 0.15, -0.98); set(P_BANK_R, J_FOREARM_L, 0.28, 0.0, -0.06); set(P_BANK_R, J_HAND_L, -0.08, 0.0, 0.05);
    set(P_BANK_R, J_SHOULDER_R, 0.05, -0.06, 0.1); set(P_BANK_R, J_UPPER_R, 0.3, -0.1, 0.3); set(P_BANK_R, J_FOREARM_R, 0.95, 0.0, 0.04); set(P_BANK_R, J_HAND_R, -0.1, 0.0, -0.06);
    set(P_BANK_R, J_THIGH_L, -0.16, 0.0, -0.14); set(P_BANK_R, J_SHIN_L, -0.16, 0.0, 0.0); set(P_BANK_R, J_FOOT_L, -0.48, 0.0, 0.05);
    set(P_BANK_R, J_THIGH_R, 0.28, 0.0, 0.14); set(P_BANK_R, J_SHIN_R, -0.56, 0.0, 0.0); set(P_BANK_R, J_FOOT_R, 0.1, 0.0, -0.03);
    // FLARE
    set(P_FLARE, J_HIPS, 0.07, 0.0, 0.0); set(P_FLARE, J_SPINE, 0.05, 0.0, 0.0); set(P_FLARE, J_CHEST, 0.08, 0.0, 0.0); set(P_FLARE, J_NECK, -0.05, 0.0, 0.0); set(P_FLARE, J_HEAD, -0.1, 0.0, 0.0);
    set(P_FLARE, J_SHOULDER_L, 0.05, 0.0, -0.12); set(P_FLARE, J_UPPER_L, 0.3, 0.0, -1.12); set(P_FLARE, J_FOREARM_L, 0.55, 0.0, -0.1); set(P_FLARE, J_HAND_L, -0.35, 0.0, 0.1);
    set(P_FLARE, J_SHOULDER_R, 0.05, 0.0, 0.12); set(P_FLARE, J_UPPER_R, 0.3, 0.0, 1.12); set(P_FLARE, J_FOREARM_R, 0.55, 0.0, 0.1); set(P_FLARE, J_HAND_R, -0.35, 0.0, -0.1);
    set(P_FLARE, J_THIGH_L, 0.42, 0.0, -0.26); set(P_FLARE, J_SHIN_L, -0.8, 0.0, 0.0); set(P_FLARE, J_FOOT_L, 0.38, 0.0, 0.04);
    set(P_FLARE, J_THIGH_R, 0.42, 0.0, 0.26); set(P_FLARE, J_SHIN_R, -0.8, 0.0, 0.0); set(P_FLARE, J_FOOT_R, 0.38, 0.0, -0.04);
    // CROUCH
    set(P_CROUCH, J_HIPS, -0.28, 0.0, 0.0); set(P_CROUCH, J_SPINE, -0.14, 0.0, 0.0); set(P_CROUCH, J_CHEST, -0.12, 0.0, 0.0); set(P_CROUCH, J_NECK, 0.24, 0.0, 0.0); set(P_CROUCH, J_HEAD, 0.22, 0.0, 0.0);
    set(P_CROUCH, J_SHOULDER_L, -0.05, 0.0, -0.1); set(P_CROUCH, J_UPPER_L, -0.42, 0.0, -0.4); set(P_CROUCH, J_FOREARM_L, 0.55, 0.0, -0.06); set(P_CROUCH, J_HAND_L, -0.2, 0.0, 0.05);
    set(P_CROUCH, J_SHOULDER_R, -0.05, 0.0, 0.1); set(P_CROUCH, J_UPPER_R, -0.42, 0.0, 0.4); set(P_CROUCH, J_FOREARM_R, 0.55, 0.0, 0.06); set(P_CROUCH, J_HAND_R, -0.2, 0.0, -0.05);
    set(P_CROUCH, J_THIGH_L, 0.95, 0.0, -0.24); set(P_CROUCH, J_SHIN_L, -1.65, 0.0, 0.0); set(P_CROUCH, J_FOOT_L, 0.72, 0.0, 0.04);
    set(P_CROUCH, J_THIGH_R, 0.95, 0.0, 0.24); set(P_CROUCH, J_SHIN_R, -1.65, 0.0, 0.0); set(P_CROUCH, J_FOOT_R, 0.72, 0.0, -0.04);
    // TAKEOFF
    set(P_TAKEOFF, J_HIPS, -0.04, 0.0, 0.0); set(P_TAKEOFF, J_SPINE, 0.02, 0.0, 0.0); set(P_TAKEOFF, J_CHEST, 0.06, 0.0, 0.0); set(P_TAKEOFF, J_NECK, 0.02, 0.0, 0.0); set(P_TAKEOFF, J_HEAD, 0.06, 0.0, 0.0);
    set(P_TAKEOFF, J_SHOULDER_L, 0.05, 0.0, -0.14); set(P_TAKEOFF, J_UPPER_L, -0.1, 0.0, -0.62); set(P_TAKEOFF, J_FOREARM_L, 0.32, 0.0, -0.08); set(P_TAKEOFF, J_HAND_L, -0.18, 0.0, 0.05);
    set(P_TAKEOFF, J_SHOULDER_R, 0.05, 0.0, 0.14); set(P_TAKEOFF, J_UPPER_R, -0.1, 0.0, 0.62); set(P_TAKEOFF, J_FOREARM_R, 0.32, 0.0, 0.08); set(P_TAKEOFF, J_HAND_R, -0.18, 0.0, -0.05);
    set(P_TAKEOFF, J_THIGH_L, 0.2, 0.0, -0.1); set(P_TAKEOFF, J_SHIN_L, -0.38, 0.0, 0.0); set(P_TAKEOFF, J_FOOT_L, -0.5, 0.0, 0.02);
    set(P_TAKEOFF, J_THIGH_R, 0.2, 0.0, 0.1); set(P_TAKEOFF, J_SHIN_R, -0.38, 0.0, 0.0); set(P_TAKEOFF, J_FOOT_R, -0.5, 0.0, -0.02);
    // IDLE (free-fall spread)
    set(P_IDLE, J_HIPS, 0.06, 0.0, 0.0); set(P_IDLE, J_SPINE, 0.05, 0.0, 0.0); set(P_IDLE, J_CHEST, 0.08, 0.0, 0.0); set(P_IDLE, J_NECK, -0.1, 0.0, 0.0); set(P_IDLE, J_HEAD, -0.16, 0.0, 0.0);
    set(P_IDLE, J_SHOULDER_L, 0.02, 0.0, -0.1); set(P_IDLE, J_UPPER_L, 0.1, 0.0, -1.05); set(P_IDLE, J_FOREARM_L, 0.42, 0.0, -0.1); set(P_IDLE, J_HAND_L, -0.15, 0.0, 0.1);
    set(P_IDLE, J_SHOULDER_R, 0.02, 0.0, 0.1); set(P_IDLE, J_UPPER_R, 0.1, 0.0, 1.05); set(P_IDLE, J_FOREARM_R, 0.42, 0.0, 0.1); set(P_IDLE, J_HAND_R, -0.15, 0.0, -0.1);
    set(P_IDLE, J_THIGH_L, 0.26, 0.0, -0.24); set(P_IDLE, J_SHIN_L, -0.55, 0.0, 0.0); set(P_IDLE, J_FOOT_L, -0.15, 0.0, 0.04);
    set(P_IDLE, J_THIGH_R, 0.26, 0.0, 0.24); set(P_IDLE, J_SHIN_R, -0.55, 0.0, 0.0); set(P_IDLE, J_FOOT_R, -0.15, 0.0, -0.04);
    // BRAKE (retro blast, palms forward)
    set(P_BRAKE, J_HIPS, 0.1, 0.0, 0.0); set(P_BRAKE, J_SPINE, 0.14, 0.0, 0.0); set(P_BRAKE, J_CHEST, 0.18, 0.0, 0.0); set(P_BRAKE, J_NECK, -0.18, 0.0, 0.0); set(P_BRAKE, J_HEAD, -0.22, 0.0, 0.0);
    set(P_BRAKE, J_SHOULDER_L, 0.12, 0.0, -0.14); set(P_BRAKE, J_UPPER_L, 1.25, 0.0, -0.3); set(P_BRAKE, J_FOREARM_L, 0.32, 0.0, -0.06); set(P_BRAKE, J_HAND_L, 0.12, 0.0, 0.04);
    set(P_BRAKE, J_SHOULDER_R, 0.12, 0.0, 0.14); set(P_BRAKE, J_UPPER_R, 1.25, 0.0, 0.3); set(P_BRAKE, J_FOREARM_R, 0.32, 0.0, 0.06); set(P_BRAKE, J_HAND_R, 0.12, 0.0, -0.04);
    set(P_BRAKE, J_THIGH_L, -0.28, 0.0, -0.1); set(P_BRAKE, J_SHIN_L, -0.18, 0.0, 0.0); set(P_BRAKE, J_FOOT_L, -0.45, 0.0, 0.02);
    set(P_BRAKE, J_THIGH_R, -0.28, 0.0, 0.1); set(P_BRAKE, J_SHIN_R, -0.18, 0.0, 0.0); set(P_BRAKE, J_FOOT_R, -0.45, 0.0, -0.02);
    // BANK_L = mirror(BANK_R) across YZ plane
    const MIRROR: [usize; N_JOINTS] = [0, 1, 2, 3, 4, 9, 10, 11, 12, 5, 6, 7, 8, 16, 17, 18, 13, 14, 15];
    for j in 0..N_JOINTS {
        let e = poses[P_BANK_R][MIRROR[j]];
        poses[P_BANK_L][j] = [e[0], -e[1], -e[2]];
    }
    poses
}

const SPRING_LIMIT: [f64; 10] = [0.32, 0.28, 0.32, 0.28, 0.22, 0.2, 0.22, 0.2, 0.2, 0.18];
const SPRING_K: [f64; 10] = [45.0, 45.0, 45.0, 45.0, 75.0, 75.0, 75.0, 75.0, 110.0, 110.0];
const SPRING_C: [f64; 10] = [10.0, 10.0, 10.0, 10.0, 13.5, 13.5, 13.5, 13.5, 16.0, 16.0];
const FIXED_H: f64 = 1.0 / 60.0;

fn damp_dir(cur: f64, target: f64, attack: f64, release: f64, dt: f64) -> f64 {
    damp(cur, target, if target > cur { attack } else { release }, dt)
}

/// Port of `SuitAnimator` (suitPose.ts). All angles f64 radians.
struct Animator {
    pose_q: [[Quat; N_JOINTS]; POSE_COUNT],
    q: [Quat; N_JOINTS],
    weights: [f64; POSE_COUNT],
    rig_y: f64,
    ik_fade: f64,
    crouch: f64,
    brake_w: f64,
    glide_w: f64,
    d_cruise: f64,
    d_idle: f64,
    d_flare: f64,
    d_take: f64,
    d_bank: f64,
    d_crouch: f64,
    d_brake: f64,
    d_glide: f64,
    turn_w: f64,
    springs: [f64; 10],
    spring_vel: [f64; 10],
    targets: [f64; 10],
    acc: f64,
    acc_sm: V3,
    last_vel: V3,
    has_vel: bool,
    look_yaw: f64,
    look_pitch: f64,
    speed_sm: f64,
    boost_sm: f64,
    d_stream: f64,
    chest_yaw: f64,
    prev_grounded: bool,
    prev_vy: f64,
    land_dip: f64,
    land_vel: f64,
    land_timer: f64,
    prev_bank: f64,
    bank_ant: f64,
    prev_d_brake: f64,
    brake_dip: f64,
    prev_boosting: bool,
    boost_ant_t: f64,
    boost_ant_active: bool,
    sf: V3,
    vb: V3,
    /// Extra visual root pitch (rad, positive = lean forward/prone) on top
    /// of `flight.orientation`; damped in the fixed-step spring loop.
    body_pitch: f64,
    body_pitch_tgt: f64,
}
impl Animator {
    fn new() -> Self {
        let eulers = build_pose_eulers();
        let mut pose_q = [[Quat::IDENTITY; N_JOINTS]; POSE_COUNT];
        for p in 0..POSE_COUNT {
            for j in 0..N_JOINTS {
                let e = eulers[p][j];
                pose_q[p][j] = q_euler_xyz(e[0], e[1], e[2]);
            }
        }
        let mut a = Animator {
            pose_q,
            q: [Quat::IDENTITY; N_JOINTS],
            weights: [0.0; POSE_COUNT],
            rig_y: 0.0,
            ik_fade: 0.0,
            crouch: 0.0,
            brake_w: 0.0,
            glide_w: 0.0,
            d_cruise: 0.0, d_idle: 0.0, d_flare: 0.0, d_take: 0.0, d_bank: 0.0,
            d_crouch: 0.0, d_brake: 0.0, d_glide: 0.0, turn_w: 0.0,
            springs: [0.0; 10], spring_vel: [0.0; 10], targets: [0.0; 10],
            acc: 0.0, acc_sm: Vec3::ZERO, last_vel: Vec3::ZERO, has_vel: false,
            look_yaw: 0.0, look_pitch: 0.0, speed_sm: 0.0, boost_sm: 0.0,
            d_stream: 0.0, chest_yaw: 0.0, prev_grounded: false, prev_vy: 0.0,
            land_dip: 0.0, land_vel: 0.0, land_timer: 0.0, prev_bank: 0.0,
            bank_ant: 0.0, prev_d_brake: 0.0, brake_dip: 0.0, prev_boosting: false,
            boost_ant_t: 0.0, boost_ant_active: false, sf: Vec3::ZERO, vb: Vec3::ZERO,
            body_pitch: 0.0, body_pitch_tgt: 0.0,
        };
        a.weights[P_HOVER] = 1.0;
        a.blend(0.0);
        a
    }
    #[allow(dead_code)]
    fn reset_springs(&mut self) {
        self.springs = [0.0; 10];
        self.spring_vel = [0.0; 10];
        self.acc = 0.0;
        self.acc_sm = Vec3::ZERO;
        self.has_vel = false;
        self.speed_sm = 0.0;
        self.boost_sm = 0.0;
        self.d_stream = 0.0;
        self.chest_yaw = 0.0;
        self.prev_grounded = false;
        self.prev_vy = 0.0;
        self.land_dip = 0.0; self.land_vel = 0.0; self.land_timer = 0.0;
        self.prev_bank = 0.0; self.bank_ant = 0.0;
        self.prev_d_brake = 0.0; self.brake_dip = 0.0;
        self.prev_boosting = false; self.boost_ant_t = 0.0; self.boost_ant_active = false;
        self.body_pitch = 0.0; self.body_pitch_tgt = 0.0;
    }
    fn compose_weights(&mut self) {
        let (mut wh, mut wc, mut wf, mut wb, mut wt, mut wi) = (1.0, 0.0, 0.0, 0.0, 0.0, 0.0);
        let mut wbr = 0.0;
        let mut wbl = 0.0;
        let mut k = 1.0 - self.d_cruise;
        wh *= k; wc = self.d_cruise;
        k = 1.0 - self.d_idle;
        wh *= k; wc *= k; wi = self.d_idle;
        k = 1.0 - self.d_flare;
        wh *= k; wc *= k; wi *= k; wf = self.d_flare;
        k = 1.0 - self.d_brake;
        wh *= k; wc *= k; wi *= k; wf *= k; wb = self.d_brake;
        k = 1.0 - self.d_take;
        wh *= k; wc *= k; wi *= k; wf *= k; wb *= k; wt = self.d_take;
        let b_mag = smooth(0.2, 0.9, self.d_bank.abs()) * (1.0 - 0.5 * wi) * (1.0 - 0.4 * wf) * (1.0 - 0.45 * wb);
        k = 1.0 - b_mag;
        wh *= k; wc *= k; wi *= k; wf *= k; wb *= k; wt *= k;
        if self.d_bank < 0.0 { wbr = b_mag; } else { wbl = b_mag; }
        let cr = self.d_crouch;
        k = 1.0 - cr;
        self.weights[P_HOVER] = wh * k;
        self.weights[P_CRUISE] = wc * k;
        self.weights[P_BANK_R] = wbr * k;
        self.weights[P_BANK_L] = wbl * k;
        self.weights[P_FLARE] = wf * k;
        self.weights[P_CROUCH] = cr;
        self.weights[P_TAKEOFF] = wt * k;
        self.weights[P_IDLE] = wi * k;
        self.weights[P_BRAKE] = wb * k;
    }
    fn step_springs(&mut self, dt: f64) {
        self.acc += dt;
        let mut steps = 0;
        while self.acc >= FIXED_H && steps < 4 {
            for i in 0..10 {
                let lim = SPRING_LIMIT[i];
                let (x, v) = (self.springs[i], self.spring_vel[i]);
                let a = (self.targets[i] - x) * SPRING_K[i] - v * SPRING_C[i];
                let mut nv = v + a * FIXED_H;
                let mut nx = x + nv * FIXED_H;
                if nx > lim {
                    nx = lim;
                    if nv > 0.0 { nv *= 0.25; }
                } else if nx < -lim {
                    nx = -lim;
                    if nv < 0.0 { nv *= 0.25; }
                }
                self.springs[i] = nx;
                self.spring_vel[i] = nv;
            }
            // Cruise body pitch damped on the same fixed 1/60 step.
            self.body_pitch = damp(self.body_pitch, self.body_pitch_tgt, 5.0, FIXED_H);
            self.acc -= FIXED_H;
            steps += 1;
        }
        if self.acc > FIXED_H { self.acc = 0.0; }
    }
    fn add_euler(&mut self, j: usize, x: f64, y: f64, z: f64) {
        if x == 0.0 && y == 0.0 && z == 0.0 { return; }
        let dq = q_euler_xyz(x, y, z);
        self.q[j] = q_normalize(self.q[j].multiply(dq));
    }
    fn update(&mut self, f: &SuitFlight, dt: f64, time: f64, clearance: f64, grounded: bool) {
        let adt = clamp(dt, 0.0, 0.05);
        let s = &f.suit;
        let o = f.orientation;
        let q_inv = o.inverted();
        let vel = f.vel;
        if adt > 1e-4 {
            if !self.has_vel {
                self.last_vel = vel;
                self.acc_sm = Vec3::ZERO;
                self.has_vel = true;
            }
            let mut a1 = vel.sub(self.last_vel).scale(1.0 / adt);
            let al = a1.length();
            if al > 90.0 { a1 = a1.scale(90.0 / al); }
            self.acc_sm = self.acc_sm.lerp(a1, 1.0 - (-14.0 * adt).exp());
            self.last_vel = vel;
        }
        let mut sf = self.acc_sm;
        sf.y += G0;
        sf = sf.apply_quat(q_inv).scale(1.0 / G0);
        self.sf = sf;
        self.vb = vel.apply_quat(q_inv);
        let vb = self.vb;
        let speed = vel.length();
        let h_speed = (vel.x * vel.x + vel.z * vel.z).sqrt();
        let right_y = Vec3::new(1.0, 0.0, 0.0).apply_quat(o);
        let up_y = Vec3::new(0.0, 1.0, 0.0).apply_quat(o);
        let roll = right_y.y.atan2(up_y.y);

        let air = if grounded { 0.0 } else { 1.0 };
        let pk = s.thrust.max(f.engine);
        self.d_cruise = damp_dir(self.d_cruise, smooth(7.0, 24.0, h_speed) * air, 9.0, 6.0, adt);
        self.d_idle = damp_dir(self.d_idle, if s.idle && air > 0.0 { 1.0 } else { 0.0 }, 5.0, 4.0, adt);
        let flare_gate = 1.0 - 0.75 * smooth(45.0, 85.0, h_speed);
        self.d_flare = damp_dir(self.d_flare, smooth(0.12, 0.72, f.brake) * air * flare_gate, 12.0, 5.0, adt);
        self.d_brake = damp_dir(
            self.d_brake,
            air * smooth(0.2, 0.65, f.brake) * smooth(3.0, 12.0, h_speed) * (if s.idle || s.stabilizer_recovering { 0.0 } else { 1.0 }),
            12.0, 5.0, adt,
        );
        let rise = smooth(0.1, 1.4, vel.y);
        self.d_take = damp_dir(
            self.d_take,
            air * (1.0 - smooth(1.8, 6.5, clearance)) * (1.0 - smooth(4.0, 10.0, h_speed)) * smooth(0.3, 0.72, pk) * rise,
            9.0, 7.0, adt,
        );
        self.d_bank = damp_dir(self.d_bank, clamp(roll / 0.55 + s.omega_y * 0.3, -1.0, 1.0) * air, 10.0, 6.0, adt);
        let bank_rate = if adt > 1e-4 { clamp((self.d_bank - self.prev_bank) / adt, -4.0, 4.0) } else { 0.0 };
        self.bank_ant = damp(self.bank_ant, clamp(-bank_rate * 0.06, -0.14, 0.14), 10.0, adt);
        self.prev_bank = self.d_bank;
        self.brake_dip = damp(self.brake_dip, clamp((self.prev_d_brake - self.d_brake) * 8.0, 0.0, 0.25), 12.0, adt);
        self.prev_d_brake = self.d_brake;
        self.d_crouch = damp_dir(self.d_crouch, if grounded { 0.18 + 0.77 * smooth(0.05, 0.55, pk) } else { 0.0 }, 10.0, 7.0, adt);
        self.speed_sm = damp(self.speed_sm, speed, 6.0, adt);
        self.boost_sm = damp(self.boost_sm, if s.boosting { 1.0 } else { 0.0 }, 5.0, adt);
        if s.boosting && !self.prev_boosting {
            self.boost_ant_t = 0.0;
            self.boost_ant_active = true;
        }
        self.prev_boosting = s.boosting;
        if self.boost_ant_active {
            self.boost_ant_t += adt;
            if self.boost_ant_t >= 0.45 {
                self.boost_ant_t = 0.0;
                self.boost_ant_active = false;
            }
        }
        let stream_t = clamp(smooth(24.0, 140.0, speed) * 0.72 + clamp(s.boost, 0.0, 1.0) * 0.45, 0.0, 1.0) * air * (if s.idle { 0.15 } else { 1.0 });
        self.d_stream = damp(self.d_stream, stream_t, 6.0, adt);
        self.chest_yaw = damp(self.chest_yaw, clamp(-s.omega_y * 0.1, -0.18, 0.18), 6.0, adt);
        let glide_t = air * (s.gliding as i32 as f64).max(
            smooth(12.0, 30.0, self.speed_sm)
                * (1.0 - smooth(0.08, 0.22, pk))
                * (1.0 - self.boost_sm)
                * (1.0 - self.d_brake)
                * (1.0 - self.d_flare)
                * (1.0 - smooth(1.0, 4.0, vel.y)),
        );
        self.d_glide = damp_dir(self.d_glide, glide_t, 3.0, 6.0, adt);
        self.glide_w = self.d_glide;
        self.turn_w = damp(self.turn_w, clamp(-s.omega_y * 0.4, -1.0, 1.0) * air, 6.0, adt);

        self.compose_weights();
        let w = self.weights;
        self.crouch = w[P_CROUCH];
        self.brake_w = w[P_BRAKE];

        // Spring targets from body-frame specific force / angular rate / g-load.
        let (sfx, sfz, gx, gz) = (sf.x, sf.z, s.omega_x, s.omega_z);
        let gl = clamp(s.g_load - 1.0, -1.2, 2.5);
        let arm_x = clamp(0.15 * sfz - 0.11 * gx - 0.035 * gl + 0.05 * f.brake, -0.32, 0.32);
        let arm_z = clamp(-0.14 * sfx + 0.1 * gz, -0.28, 0.28);
        let yaw_t = clamp(s.omega_y * 0.055, -0.13, 0.13);
        let leg_x = clamp(0.1 * sfz - 0.08 * gx + 0.04 * f.brake, -0.22, 0.22);
        let leg_z = clamp(-0.09 * sfx + 0.07 * gz, -0.2, 0.2);
        let tg = &mut self.targets;
        tg[0] = arm_x;
        tg[1] = clamp(arm_z - yaw_t, -0.28, 0.28);
        tg[2] = arm_x;
        tg[3] = clamp(arm_z + yaw_t, -0.28, 0.28);
        tg[4] = clamp(leg_x - yaw_t * 0.6, -0.22, 0.22);
        tg[5] = leg_z;
        tg[6] = clamp(leg_x + yaw_t * 0.6, -0.22, 0.22);
        tg[7] = leg_z;
        tg[8] = clamp(-0.11 * sfz - 0.1 * gx - 0.025 * gl, -0.2, 0.2);
        tg[9] = clamp(0.1 * sfx - 0.09 * gz, -0.18, 0.18);
        // Cruise body pitch: desired TOTAL lean from vertical grows with
        // speed (0 below ~10 m/s -> 1.18 rad / 68deg at >=120 m/s), follows
        // gamma partially (climb uprights the lean-from-vertical a little,
        // dive proned more: body axis tracks velocity), halves in manual
        // (stabilizer off) mode, and fades out grounded / below ~3 m AGL
        // so leg IK ground contact is untouched. The render root adds only
        // the top-up over the lean already in flight.orientation (sim lean,
        // RotX(-lean)), clamped >= 0 so we never un-pitch the sim pose.
        let up_w = Vec3::new(0.0, 1.0, 0.0).apply_quat(o);
        let (syaw, cyaw) = f.yaw.sin_cos();
        let existing_lean = up_w.dot(Vec3::new(syaw, 0.0, -cyaw)).atan2(up_w.y);
        let speed_lean = 1.18 * smooth(10.0, 120.0, speed);
        let gamma_lean = -clamp(f.gamma, -0.7, 0.7) * 0.35;
        let mut desired_lean = (speed_lean + gamma_lean).clamp(0.0, 1.35);
        if !f.stabilizer {
            desired_lean *= 0.5;
        }
        let ground_fade = if grounded { 0.0 } else { smooth(1.0, 3.0, clearance) };
        desired_lean *= ground_fade;
        self.body_pitch_tgt = (desired_lean - existing_lean).clamp(0.0, 1.35);
        self.step_springs(adt);

        // Head look toward the airstream (damped + slew-limited) with turn lead.
        let idle_w = w[P_IDLE];
        let look_base = smooth(3.0, 18.0, speed) * (1.0 - 0.75 * idle_w);
        let hb = (vb.x * vb.x + vb.z * vb.z).sqrt();
        let want_yaw = clamp((-vb.x).atan2(-vb.z), -0.5, 0.5) * 0.33 * look_base
            + clamp(s.omega_y, -2.0, 2.0) * 0.045 * look_base;
        let want_pitch = clamp((vb.y).atan2(hb + 0.01), -0.32, 0.46) * 0.3 * look_base;
        let (py, pp) = (self.look_yaw, self.look_pitch);
        self.look_yaw = damp(self.look_yaw, clamp(want_yaw, -0.55, 0.55), 10.0, adt);
        self.look_pitch = damp(self.look_pitch, clamp(want_pitch, -0.4, 0.5), 10.0, adt);
        let max_step = 2.6 * adt;
        self.look_yaw = py + clamp(self.look_yaw - py, -max_step, max_step);
        self.look_pitch = pp + clamp(self.look_pitch - pp, -max_step, max_step);

        let want_ik = (1.0 - smooth(2.2, 4.6, clearance)) * (1.0 - smooth(7.0, 13.0, speed)) * (1.0 - 0.85 * idle_w);
        self.ik_fade = damp(self.ik_fade, if grounded { want_ik.max(0.92) } else { want_ik }, 12.0, adt);

        let mut ry: f64 = w.iter().zip(RIG_Y.iter()).map(|(a, b)| a * b).sum();
        ry += (time * 1.55).sin() * 0.01 * (w[P_HOVER] + 0.5 * w[P_TAKEOFF]);
        if grounded && !self.prev_grounded && self.prev_vy < -1.1 && self.land_timer <= 0.0 {
            let impact = clamp(-self.prev_vy, 1.1, 9.0);
            self.land_vel -= 0.45 + impact * 0.4;
            self.land_timer = 0.45;
        }
        self.land_timer = (self.land_timer - adt).max(0.0);
        self.land_vel += (-self.land_dip * 120.0 - self.land_vel * 11.0) * adt;
        self.land_dip = clamp(self.land_dip + self.land_vel * adt, -0.14, 0.04);
        ry += self.land_dip;
        self.prev_grounded = grounded;
        self.prev_vy = vel.y;
        self.rig_y = ry;
        self.blend(time);
    }
    fn blend(&mut self, time: f64) {
        let w = self.weights;
        for j in 0..N_JOINTS {
            let (mut ax, mut ay, mut az, mut aw, mut has) = (0.0, 0.0, 0.0, 0.0, false);
            for p in 0..POSE_COUNT {
                let wp = w[p];
                if wp < 1e-4 { continue; }
                let mut qq = self.pose_q[p][j];
                if has {
                    let d = qq.x * ax + qq.y * ay + qq.z * az + qq.w * aw;
                    if d < 0.0 { qq = Quat::new(-qq.x, -qq.y, -qq.z, -qq.w); }
                }
                ax += wp * qq.x; ay += wp * qq.y; az += wp * qq.z; aw += wp * qq.w;
                has = true;
            }
            self.q[j] = q_normalize(Quat::new(ax, ay, az, aw));
        }
        let sp = self.springs;
        let idle = w[P_IDLE];
        let leg_w = 1.0 - self.ik_fade * 0.92;
        let tuck = self.d_stream
            * (1.0 - idle * 0.7)
            * (1.0 - w[P_FLARE] * 0.55)
            * (1.0 - self.crouch * 0.7)
            * (1.0 - self.brake_w * 0.85)
            * (1.0 - self.glide_w * 0.8);
        let flutter = idle * (0.35 + 0.65 * smooth(8.0, 55.0, self.speed_sm));
        let brake_dip = self.brake_dip;
        let boost_env = (if self.boost_ant_active {
            (std::f64::consts::PI * (self.boost_ant_t / 0.45).min(1.0)).sin()
        } else { 0.0 }) * (1.0 - self.brake_w);
        let boost_arm = boost_env * (1.0 - idle);
        let t = time;
        self.add_euler(J_UPPER_L, sp[0] + flutter * 0.06 * (t * 1.3 + 0.4).sin() - 0.2 * tuck - brake_dip * 0.5, 0.0, sp[1] + flutter * (-0.07 + 0.05 * (t * 1.8).sin()) + 0.22 * tuck - 0.35 * boost_arm);
        self.add_euler(J_UPPER_R, sp[2] + flutter * 0.06 * (t * 1.3 + 2.1).sin() - 0.2 * tuck - brake_dip * 0.5, 0.0, sp[3] + flutter * (0.07 + 0.05 * (t * 1.8 + 1.1).sin()) - 0.22 * tuck + 0.35 * boost_arm);
        self.add_euler(J_FOREARM_L, sp[0] * 0.35 + flutter * 0.08 * (t * 2.1 + 0.7).sin() - 0.18 * tuck + 0.15 * boost_env - brake_dip * 0.3, 0.0, sp[1] * 0.25);
        self.add_euler(J_FOREARM_R, sp[2] * 0.35 + flutter * 0.08 * (t * 2.1 + 2.8).sin() - 0.18 * tuck + 0.15 * boost_env - brake_dip * 0.3, 0.0, sp[3] * 0.25);
        self.add_euler(J_HAND_L, -sp[0] * 0.42 + flutter * 0.07 * (t * 2.6 + 1.2).sin(), 0.0, -sp[1] * 0.3);
        self.add_euler(J_HAND_R, -sp[2] * 0.42 + flutter * 0.07 * (t * 2.6 + 2.9).sin(), 0.0, -sp[3] * 0.3);
        self.add_euler(J_THIGH_L, (sp[4] + flutter * 0.05 * (t * 1.5 + 0.2).sin()) * leg_w, 0.0, (sp[5] + 0.07 * tuck) * leg_w);
        self.add_euler(J_THIGH_R, (sp[6] + flutter * 0.05 * (t * 1.5 + 1.9).sin()) * leg_w, 0.0, (sp[7] - 0.07 * tuck) * leg_w);
        self.add_euler(J_SHIN_L, (-sp[4] * 0.45 - flutter * 0.06 * (t * 1.5 + 0.9).sin() + 0.12 * tuck) * leg_w, 0.0, 0.0);
        self.add_euler(J_SHIN_R, (-sp[6] * 0.45 - flutter * 0.06 * (t * 1.5 + 2.6).sin() + 0.12 * tuck) * leg_w, 0.0, 0.0);
        self.add_euler(J_FOOT_L, (-sp[4] * 0.45 - 0.3 * tuck) * leg_w, 0.0, 0.0);
        self.add_euler(J_FOOT_R, (-sp[6] * 0.45 - 0.3 * tuck) * leg_w, 0.0, 0.0);
        let gw = self.glide_w;
        let tw = self.turn_w * (1.0 - 0.5 * self.brake_w) * (1.0 - 0.6 * gw);
        if gw > 0.001 || tw.abs() > 0.001 {
            let arm_out = gw * (0.25 * (1.0 - idle) - 0.15 * idle);
            self.add_euler(J_UPPER_L, -0.35 * gw - 0.3 * tw, 0.0, -0.2 * tw - arm_out);
            self.add_euler(J_UPPER_R, -0.35 * gw + 0.35 * tw, 0.0, -0.1 * tw + arm_out);
            self.add_euler(J_FOREARM_L, 0.18 * gw - 0.15 * tw, 0.0, 0.0);
            self.add_euler(J_FOREARM_R, 0.18 * gw + 0.3 * tw, 0.0, 0.0);
            self.add_euler(J_HAND_L, 0.1 * gw, 0.0, 0.0);
            self.add_euler(J_HAND_R, 0.1 * gw, 0.0, 0.0);
            self.add_euler(J_THIGH_L, (-0.08 * gw - 0.08 * tw) * leg_w, 0.0, -0.04 * gw * leg_w);
            self.add_euler(J_THIGH_R, (-0.08 * gw + 0.2 * tw) * leg_w, 0.0, 0.04 * gw * leg_w);
            self.add_euler(J_SHIN_L, 0.1 * gw * leg_w, 0.0, 0.0);
            self.add_euler(J_SHIN_R, (0.1 * gw - 0.25 * tw) * leg_w, 0.0, 0.0);
            self.add_euler(J_FOOT_L, 0.35 * gw * leg_w, 0.0, 0.0);
            self.add_euler(J_FOOT_R, 0.35 * gw * leg_w, 0.0, 0.0);
            self.add_euler(J_SPINE, -0.06 * gw, 0.0, 0.0);
            self.add_euler(J_CHEST, -0.08 * gw, 0.0, 0.0);
            self.add_euler(J_NECK, -0.1 * gw, 0.0, 0.0);
            self.add_euler(J_SHOULDER_L, 0.0, 0.0, 0.04 * gw);
            self.add_euler(J_SHOULDER_R, 0.0, 0.0, -0.04 * gw);
        }
        let shrug = clamp((self.sf.y - 1.0) * 0.05, -0.05, 0.12) + tuck * 0.05;
        self.add_euler(J_SHOULDER_L, 0.0, 0.0, -shrug);
        self.add_euler(J_SHOULDER_R, 0.0, 0.0, shrug);
        let chest_pitch = (sp[0] + sp[2]) * 0.11 + tuck * 0.03;
        let chest_roll = (sp[1] + sp[3]) * 0.09;
        self.add_euler(J_CHEST, chest_pitch - 0.08 * boost_env, self.chest_yaw, chest_roll + self.bank_ant);
        self.add_euler(J_SPINE, chest_pitch * 0.5, self.chest_yaw * 0.5, chest_roll * 0.5 + self.bank_ant * 0.5);
        let land_flare = clamp(-self.land_dip * 1.4, 0.0, 0.18);
        if land_flare > 0.001 {
            self.add_euler(J_UPPER_L, 0.0, 0.0, -land_flare);
            self.add_euler(J_UPPER_R, 0.0, 0.0, land_flare);
            self.add_euler(J_FOREARM_L, -land_flare * 0.5, 0.0, 0.0);
            self.add_euler(J_FOREARM_R, -land_flare * 0.5, 0.0, 0.0);
            self.add_euler(J_HEAD, land_flare * 0.6, 0.0, 0.0);
        }
        if tuck > 0.001 { self.add_euler(J_HEAD, 0.08 * tuck, 0.0, 0.0); }
        let breath_amp = 0.012 * (1.15 - 0.5 * clamp(self.speed_sm / 140.0, 0.0, 1.0) - 0.35 * self.boost_sm) - self.land_dip * 0.04;
        self.add_euler(J_CHEST, breath_amp * (t * 1.35).sin() * (w[P_HOVER] + 0.4), 0.0, 0.0);
        self.add_euler(J_NECK, self.look_pitch * 0.4 + sp[8] * 0.35, self.look_yaw * 0.4, sp[9] * 0.35);
        self.add_euler(J_HEAD, self.look_pitch * 0.6 + sp[8] * 0.65, self.look_yaw * 0.6, sp[9] * 0.65);
    }
}

/// Two-bone leg IK in hips space (port of `solveLegIK`).
fn solve_leg_ik(hip: V3, target: V3, pole: V3, foot_hips: Quat) -> (Quat, Quat, Quat) {
    let down = Vec3::new(0.0, -1.0, 0.0);
    let mut d = target.sub(hip);
    let mut dist = d.length();
    if dist < 1e-4 {
        d = Vec3::new(0.0, -1.0, 0.0);
        dist = 1e-4;
    }
    d = d.scale(1.0 / dist);
    let max_d = (THIGH_LEN + SHIN_LEN) * 0.992;
    let reach = clamp(dist, 0.24, max_d);
    let cos_a = clamp(
        (THIGH_LEN * THIGH_LEN + reach * reach - SHIN_LEN * SHIN_LEN) / (2.0 * THIGH_LEN * reach),
        -1.0, 1.0,
    );
    let a = cos_a.acos();
    let mut bend = pole.sub(d.scale(pole.dot(d)));
    if bend.length_squared() < 1e-6 {
        bend = Vec3::new(0.0, 0.0, -1.0).sub(d.scale(Vec3::new(0.0, 0.0, -1.0).dot(d)));
        if bend.length_squared() < 1e-6 {
            bend = Vec3::new(1.0, 0.0, 0.0).sub(d.scale(Vec3::new(1.0, 0.0, 0.0).dot(d)));
        }
    }
    bend = bend.normalize();
    let thigh_dir = d.scale(a.cos()).add(bend.scale(a.sin()));
    let knee = hip.add(thigh_dir.scale(THIGH_LEN));
    let ankle = hip.add(d.scale(reach));
    let shin_dir = ankle.sub(knee).normalize();
    let q_thigh = q_from_unit_vectors(down, thigh_dir);
    let q_shin_w = q_from_unit_vectors(down, shin_dir);
    let q_shin = q_thigh.inverted().multiply(q_shin_w);
    let q_foot = q_shin_w.inverted().multiply(foot_hips);
    (q_thigh, q_shin, q_foot)
}

// ---------------------------------------------------------------------------
// Suit geometry (port of buildSuitGeometry; atlas colours -> vertex colours)
// ---------------------------------------------------------------------------

struct BuiltSuit {
    joints: Vec<PartB>,
    glows: Vec<(usize, PartB)>,
    core: PartB,
    caps: PartB,
    visor: PartB,
}

fn build_suit_geometry() -> BuiltSuit {
    let mut parts: Vec<PartB> = (0..N_JOINTS).map(|_| PartB::default()).collect();
    let mut glow_map: [(usize, PartB); 8] = [
        (usize::MAX, PartB::default()), (usize::MAX, PartB::default()), (usize::MAX, PartB::default()),
        (usize::MAX, PartB::default()), (usize::MAX, PartB::default()), (usize::MAX, PartB::default()),
        (usize::MAX, PartB::default()), (usize::MAX, PartB::default()),
    ];
    fn glow_part<'a>(parts_g: &'a mut [(usize, PartB); 8], j: usize) -> &'a mut PartB {
        for slot in parts_g.iter_mut() {
            if slot.0 == j { return &mut slot.1; }
            if slot.0 == usize::MAX { slot.0 = j; return &mut slot.1; }
        }
        unreachable!()
    }

    // HIPS / pelvis + belt + tassets
    {
        let q = &mut parts[J_HIPS];
        q.loft_y(&[
            [-0.168, 0.045, 0.05, 0.0, 0.0], [-0.148, 0.09, 0.082, 0.0, 0.0],
            [-0.1, 0.126, 0.1, 0.0, 0.003], [-0.035, 0.143, 0.106, 0.0, 0.005],
            [0.04, 0.145, 0.103, 0.0, 0.004], [0.1, 0.136, 0.095, 0.0, 0.002],
            [0.135, 0.12, 0.087, 0.0, 0.0],
        ], 20, TEAL);
        q.loft_y(&[
            [0.08, 0.149, 0.104, 0.0, 0.002], [0.102, 0.15, 0.105, 0.0, 0.002],
            [0.127, 0.137, 0.096, 0.0, 0.001], [0.142, 0.121, 0.088, 0.0, 0.0],
        ], 20, GOLD);
        q.ball(GRAPH, 0.0, -0.058, -0.082, 0.042, 0.062, 0.022, 12);
        q.box_c(GOLD, 0.0, -0.028, -0.103, 0.052, 0.013, 0.014, 0.0, 0.12, 0.0);
        q.box_c(GOLD, 0.0, 0.105, -0.104, 0.05, 0.026, 0.014, 0.0, 0.0, 0.0);
        q.ball(GRAPH, 0.0, 0.015, 0.09, 0.1, 0.09, 0.048, 12);
        q.box_c(GOLD, 0.0, 0.075, 0.096, 0.082, 0.022, 0.018, 0.0, 0.0, 0.0);
        q.box_c(TEAL, 0.0, 0.03, 0.092, 0.066, 0.032, 0.022, -0.15, 0.0, 0.0);
        for s in [-1.0, 1.0] {
            q.ball(GRAPHITE, s * 0.1, -0.052, 0.0, 0.064, 0.064, 0.068, 10);
            q.ball(TEAL, s * 0.132, -0.012, 0.002, 0.034, 0.088, 0.09, 10);
            q.ball(GOLD, s * 0.154, 0.02, -0.004, 0.016, 0.062, 0.07, 10);
            q.ball(GRAPH, s * 0.15, -0.066, 0.012, 0.028, 0.058, 0.068, 10);
            q.rod(GRAPH, [s * 0.14, -0.02, 0.08], [s * 0.163, -0.022, 0.112], 0.036, 0.044, 10);
            q.rod(STEEL, [s * 0.16, -0.022, 0.108], [s * 0.171, -0.023, 0.124], 0.046, 0.04, 10);
            q.rod(GRAPH, [s * 0.1, -0.03, 0.0], [s * 0.1, 0.02, 0.0], 0.064, 0.072, 12);
            q.rod(GOLD, [s * 0.1, 0.016, 0.0], [s * 0.1, 0.032, 0.0], 0.074, 0.078, 12);
        }
        let gb = glow_part(&mut glow_map, J_HIPS);
        gb.box_c(PLASMA, 0.0, 0.105, -0.113, 0.026, 0.011, 0.01, 0.0, 0.0, 0.0);
        gb.box_c(0xd8fdff, 0.0, 0.105, -0.117, 0.012, 0.006, 0.008, 0.0, 0.0, 0.0);
    }
    // SPINE / segmented abdomen
    {
        let q = &mut parts[J_SPINE];
        q.ball(GRAPHITE, 0.0, 0.06, 0.004, 0.11, 0.1, 0.086, 12);
        for i in 0..3 {
            let y = [0.012, 0.05, 0.088][i];
            q.ball(TEAL, 0.0, y, -0.05, 0.106 - i as f64 * 0.008, 0.018, 0.032, 10);
        }
        for s in [-1.0, 1.0] {
            q.ball(TEAL, s * 0.1, 0.06, -0.012, 0.03, 0.078, 0.07, 9);
            q.box_c(GOLD, s * 0.118, 0.062, -0.024, 0.012, 0.058, 0.04, 0.0, 0.0, s * 0.2);
        }
        q.ball(GRAPH, 0.0, 0.06, 0.086, 0.06, 0.1, 0.034, 10);
        for y in [0.022, 0.062, 0.102] {
            q.box_c(TEAL, 0.0, y, 0.096, 0.068, 0.022, 0.018, 0.0, 0.0, 0.0);
        }
    }
    // CHEST / torso, reactor housing, twin vectoring boosters
    {
        let q = &mut parts[J_CHEST];
        // Proportions: slimmer torso/chest (core + backpack boosters untouched).
        q.loft_y_s(&[
            [0.0, 0.112, 0.09, 0.0, 0.0], [0.035, 0.142, 0.106, 0.0, -0.003],
            [0.085, 0.178, 0.124, 0.0, -0.008], [0.15, 0.21, 0.138, 0.0, -0.012],
            [0.215, 0.228, 0.146, 0.0, -0.012], [0.275, 0.224, 0.138, 0.0, -0.006],
            [0.322, 0.176, 0.112, 0.0, 0.003], [0.352, 0.104, 0.086, 0.0, 0.012],
        ], 22, TEAL, 0.88, 0.90);
        for s in [-1.0, 1.0] {
            q.ball(GOLD, s * 0.086, 0.262, -0.124, 0.092, 0.042, 0.024, 12);
            q.box_c(TEAL, s * 0.104, 0.168, -0.128, 0.09, 0.045, 0.016, 0.1, 0.0, -s * 0.18);
            q.ball(TEAL, s * 0.205, 0.235, 0.004, 0.062, 0.072, 0.08, 10);
            q.box_c(GOLD, s * 0.155, 0.318, 0.0, 0.082, 0.026, 0.125, 0.0, 0.0, -s * 0.26);
            q.box_c(GRAPH, s * 0.212, 0.14, 0.0, 0.026, 0.095, 0.078, 0.0, 0.0, 0.0);
            q.box_c(STEEL, s * 0.222, 0.173, 0.0, 0.012, 0.02, 0.058, 0.0, 0.0, 0.0);
        }
        q.ball(TEAL, 0.0, 0.348, 0.014, 0.11, 0.044, 0.094, 12);
        q.box_c(GOLD, 0.0, 0.342, -0.079, 0.092, 0.036, 0.03, 0.42, 0.0, 0.0);
        q.box_c(GRAPH, 0.0, 0.337, -0.102, 0.05, 0.024, 0.02, 0.42, 0.0, 0.0);
        q.rod(GRAPH, [0.0, 0.205, -0.1], [0.0, 0.205, -0.144], 0.09, 0.079, 8);
        q.rod(GOLD, [0.0, 0.205, -0.142], [0.0, 0.205, -0.162], 0.079, 0.071, 8);
        q.rod(DARK, [0.0, 0.205, -0.158], [0.0, 0.205, -0.17], 0.065, 0.06, 8);
        q.ball(GRAPH, 0.0, 0.215, 0.13, 0.146, 0.135, 0.066, 12);
        q.box_c(GRAPH, 0.0, 0.205, 0.192, 0.05, 0.21, 0.028, 0.0, 0.0, 0.0);
        for y in [0.15, 0.19, 0.23, 0.27] {
            q.box_c(BRONZE, 0.0, y, 0.206, 0.036, 0.016, 0.012, 0.0, 0.0, 0.0);
        }
        q.box_c(GOLD, 0.0, 0.305, 0.168, 0.042, 0.085, 0.018, -0.22, 0.0, 0.0);
        for s in [-1.0, 1.0] {
            q.rod(GRAPH, [s * 0.078, 0.228, 0.125], [s * 0.098, 0.228, 0.198], 0.056, 0.072, 14);
            q.rod(STEEL, [s * 0.098, 0.228, 0.196], [s * 0.101, 0.228, 0.214], 0.076, 0.072, 14);
            q.rod(GOLD, [s * 0.1, 0.228, 0.212], [s * 0.105, 0.228, 0.236], 0.076, 0.072, 16);
            q.rod(GRAPHITE, [s * 0.104, 0.228, 0.23], [s * 0.105, 0.228, 0.243], 0.066, 0.06, 16);
            q.ball(TEAL, s * 0.148, 0.21, 0.132, 0.05, 0.135, 0.072, 10);
            q.box_c(GOLD, s * 0.172, 0.26, 0.136, 0.016, 0.082, 0.08, -0.12, 0.0, s * 0.12);
            q.box_c(ORANGE, s * 0.18, 0.175, 0.15, 0.008, 0.024, 0.034, 0.0, 0.0, 0.0);
            q.box_c(GRAPH, s * 0.21, 0.245, 0.165, 0.16, 0.013, 0.07, -0.12, -s * 0.4, s * 0.06);
            q.box_c(GOLD, s * 0.278, 0.255, 0.142, 0.045, 0.015, 0.05, -0.12, -s * 0.4, s * 0.06);
        }
        q.box_c(GRAPH, 0.0, 0.108, 0.132, 0.17, 0.036, 0.058, 0.0, 0.0, 0.0);
        q.box_c(GOLD, 0.0, 0.108, 0.164, 0.1, 0.014, 0.012, 0.0, 0.0, 0.0);
        q.box_c(ORANGE, 0.0, 0.108, 0.174, 0.045, 0.01, 0.008, 0.0, 0.0, 0.0);
        let gb = glow_part(&mut glow_map, J_CHEST);
        for s in [-1.0, 1.0] {
            gb.rod(0x1b5f6a, [s * 0.105, 0.228, 0.244], [s * 0.1055, 0.228, 0.247], 0.019, 0.015, 14);
            gb.rod(0x63ccd8, [s * 0.1055, 0.228, 0.247], [s * 0.1055, 0.228, 0.249], 0.007, 0.006, 12);
            gb.box_c(PLASMA, s * 0.078, 0.318, -0.094, 0.018, 0.008, 0.01, 0.35, 0.0, 0.0);
        }
        gb.box_c(0x1b5f6a, 0.0, 0.176, 0.206, 0.01, 0.064, 0.008, 0.0, 0.0, 0.0);
    }
    // HEAD / gold-masked helmet
    {
        let q = &mut parts[J_HEAD];
        // Proportions: helmet reads too small — radii x1.18 (faceplate /
        // visor / brow / ear pieces below follow the same scale so they
        // stay proud of the enlarged shell).
        q.loft_y_s(&[
            [0.0, 0.05, 0.058, 0.0, 0.012], [0.028, 0.078, 0.09, 0.0, 0.009],
            [0.068, 0.094, 0.104, 0.0, 0.008], [0.112, 0.102, 0.112, 0.0, 0.008],
            [0.156, 0.1, 0.112, 0.0, 0.009], [0.195, 0.088, 0.102, 0.0, 0.012],
            [0.225, 0.056, 0.07, 0.0, 0.014], [0.24, 0.02, 0.026, 0.0, 0.016],
        ], 20, TEAL, 1.18, 1.18);
        // Gold faceplate patch (faceMask)
        {
            let rows: [[f64; 3]; 7] = [
                [0.022, 0.073, 0.097], [0.05, 0.09, 0.103], [0.082, 0.102, 0.107],
                [0.112, 0.106, 0.111], [0.142, 0.109, 0.115], [0.172, 0.106, 0.115],
                [0.2, 0.092, 0.112],
            ];
            let cols = 12usize;
            let mut grid: Vec<[f64; 3]> = Vec::new();
            for r in rows {
                for j in 0..=cols {
                    let u = j as f64 / cols as f64;
                    let a = (u - 0.5) * 2.0 * 1.12;
                    let ridge = a.cos().max(0.0).powi(3);
                    // Faceplate patch radii follow the x1.18 helmet scale.
                    grid.push([
                        r[1] * 1.18 * a.sin(),
                        r[0],
                        0.012 - r[2] * 1.18 * a.cos() - 0.007 * ridge,
                    ]);
                }
            }
            q.patch_grid(&grid, rows.len() - 1, cols, GOLD, true, false);
        }
        // Brow / nose / ear / mouth / back pieces: centres rescaled x1.18
        // about the helmet axis (x=0, z~0.01) to stay on the larger shell.
        for s in [-1.0, 1.0] {
            q.box_c(GOLD, s * 0.054, 0.176, -0.108, 0.078, 0.016, 0.022, -0.18, s * 0.22, -s * 0.14);
        }
        q.box_c(GOLD, 0.0, 0.207, -0.097, 0.026, 0.03, 0.022, -0.45, 0.0, 0.0);
        q.box_c(GOLD, 0.0, 0.118, -0.122, 0.02, 0.04, 0.014, -0.1, 0.0, 0.0);
        q.ball(GRAPHITE, 0.0, 0.134, -0.035, 0.09, 0.032, 0.055, 10);
        for s in [-1.0, 1.0] {
            q.ball(GRAPH, s * 0.113, 0.13, 0.01, 0.02, 0.048, 0.052, 10);
            q.box_c(GOLD, s * 0.125, 0.152, 0.038, 0.014, 0.05, 0.088, -0.28, 0.0, s * 0.08);
            q.box_c(TEAL, s * 0.127, 0.118, 0.024, 0.016, 0.034, 0.054, 0.05, 0.0, 0.0);
            q.ball(STEEL, s * 0.104, 0.083, -0.014, 0.02, 0.033, 0.038, 10);
        }
        q.box_c(GRAPHITE, 0.0, 0.056, -0.112, 0.04, 0.01, 0.01, 0.22, 0.0, 0.0);
        for s in [-1.0, 1.0] {
            q.box_c(GRAPH, s * 0.061, 0.062, -0.105, 0.018, 0.008, 0.01, 0.15, 0.0, s * 0.3);
        }
        q.box_c(GOLD, 0.0, 0.23, 0.03, 0.024, 0.018, 0.12, -0.32, 0.0, 0.0);
        q.box_c(TEAL, 0.0, 0.196, 0.099, 0.038, 0.05, 0.08, -0.55, 0.0, 0.0);
        q.box_c(GOLD, 0.0, 0.14, 0.131, 0.032, 0.075, 0.018, 0.1, 0.0, 0.0);
        q.ball(GRAPHITE, 0.0, -0.012, 0.006, 0.06, 0.03, 0.058, 12);
        q.rod(GOLD, [0.0, -0.022, 0.008], [0.0, 0.0, 0.008], 0.058, 0.061, 14);
        let gb = glow_part(&mut glow_map, J_HEAD);
        for s in [-1.0, 1.0] {
            // Eye strips follow the x1.18 faceplate scale.
            gb.box_c(PLASMA, s * 0.055, 0.136, -0.123, 0.044, 0.011, 0.007, 0.0, 0.0, s * 0.24);
            gb.box_c(0xd8fdff, s * 0.055, 0.136, -0.126, 0.03, 0.005, 0.004, 0.0, 0.0, s * 0.24);
        }
    }
    // ARMS
    for s in [-1.0, 1.0] {
        let l = s < 0.0;
        let sh_j = if l { J_SHOULDER_L } else { J_SHOULDER_R };
        let cx = s * 0.024;
        let cz = 0.005;
        {
            let q = &mut parts[sh_j];
            // Proportions: pauldron slimmer x0.85.
            q.loft_y_s(&[
                [-0.095, 0.056, 0.07, cx, cz], [-0.058, 0.086, 0.1, cx, cz],
                [-0.008, 0.106, 0.124, cx, cz], [0.045, 0.108, 0.126, cx, cz],
                [0.095, 0.088, 0.106, cx, cz], [0.128, 0.052, 0.068, cx, cz],
                [0.146, 0.018, 0.026, cx, cz],
            ], 16, TEAL, 0.85, 0.85);
            q.ball(GOLD, cx + s * 0.02, 0.118, cz, 0.068, 0.032, 0.092, 12);
            q.ball(TEAL, s * 0.086, 0.022, cz, 0.04, 0.078, 0.088, 10);
            q.box_c(ORANGE, s * 0.132, 0.02, cz, 0.008, 0.03, 0.014, 0.0, 0.0, 0.0);
            q.box_c(TEAL, s * 0.1, 0.1, 0.07, 0.028, 0.085, 0.05, -0.45, 0.0, s * 0.15);
            q.box_c(GOLD, s * 0.115, 0.135, 0.085, 0.02, 0.04, 0.035, -0.45, 0.0, s * 0.15);
            q.rod(GOLD, [cx, -0.096, cz], [cx, -0.076, cz], 0.088, 0.098, 16);
            q.ball(GRAPHITE, 0.0, -0.03, 0.0, 0.058, 0.058, 0.058, 10);
            q.rod(GRAPH, [s * 0.076, -0.06, 0.052], [s * 0.086, -0.096, 0.06], 0.032, 0.04, 10);
            q.rod(STEEL, [s * 0.084, -0.091, 0.058], [s * 0.088, -0.104, 0.062], 0.042, 0.037, 10);
        }
        {
            let q = &mut parts[if l { J_UPPER_L } else { J_UPPER_R }];
            q.loft_y(&[
                [-0.3, 0.042, 0.044, 0.0, 0.0], [-0.25, 0.05, 0.054, 0.0, 0.0],
                [-0.16, 0.062, 0.064, 0.0, 0.0], [-0.06, 0.068, 0.07, 0.0, 0.0],
                [0.01, 0.058, 0.06, 0.0, 0.0],
            ], 12, TEAL);
            q.ball(GRAPHITE, 0.0, -0.292, 0.0, 0.046, 0.048, 0.048, 10);
            q.ball(GRAPHITE, 0.0, 0.0, 0.0, 0.056, 0.056, 0.056, 10);
            q.ball(TEAL, s * 0.034, -0.145, 0.002, 0.032, 0.082, 0.058, 9);
            q.ball(GOLD, s * 0.05, -0.17, -0.006, 0.018, 0.07, 0.042, 10);
            q.rod(GOLD, [0.0, -0.105, 0.0], [0.0, -0.082, 0.0], 0.066, 0.069, 12);
            q.box_c(GRAPH, 0.0, -0.15, 0.056, 0.04, 0.085, 0.018, 0.0, 0.0, 0.0);
        }
        {
            let fj = if l { J_FOREARM_L } else { J_FOREARM_R };
            let q = &mut parts[fj];
            // Proportions: gauntlet/forearm slimmer x0.88.
            q.loft_y_s(&[
                [-0.26, 0.046, 0.048, 0.0, 0.0], [-0.22, 0.062, 0.064, 0.0, 0.004],
                [-0.15, 0.078, 0.082, 0.0, 0.006], [-0.075, 0.074, 0.078, 0.0, 0.004],
                [-0.012, 0.06, 0.062, 0.0, 0.0], [0.018, 0.042, 0.044, 0.0, 0.0],
            ], 14, TEAL, 0.88, 0.88);
            q.ball(GRAPHITE, 0.0, 0.0, 0.0, 0.048, 0.048, 0.048, 10);
            q.ball(GOLD, s * 0.055, -0.145, -0.006, 0.034, 0.105, 0.058, 12);
            q.box_c(TEAL, 0.0, -0.15, -0.076, 0.055, 0.11, 0.024, 0.04, 0.0, 0.0);
            q.rod(GOLD, [0.0, -0.246, 0.0], [0.0, -0.222, 0.0], 0.054, 0.062, 12);
            q.box_c(GRAPH, s * 0.032, -0.13, 0.06, 0.036, 0.08, 0.022, 0.0, 0.0, 0.0);
            q.box_c(GOLD, 0.0, -0.02, -0.058, 0.044, 0.04, 0.02, 0.1, 0.0, 0.0);
            q.box_c(GOLD, 0.0, -0.14, 0.082, 0.03, 0.11, 0.016, 0.06, 0.0, 0.0);
            let gb = glow_part(&mut glow_map, fj);
            gb.box_c(PLASMA, s * 0.093, -0.16, -0.004, 0.008, 0.09, 0.012, 0.0, 0.0, 0.0);
            gb.ball(PLASMA, 0.0, -0.062, 0.082, 0.019, 0.019, 0.008, 10);
            gb.ball(0xd8fdff, 0.0, -0.062, 0.088, 0.009, 0.009, 0.005, 8);
        }
        {
            let q = &mut parts[if l { J_HAND_L } else { J_HAND_R }];
            q.ball(GRAPHITE, 0.0, -0.044, 0.0, 0.038, 0.05, 0.046, 10);
            q.box_c(TEAL, 0.0, -0.045, -0.032, 0.062, 0.058, 0.022, 0.08, 0.0, 0.0);
            q.box_c(GOLD, 0.0, -0.056, -0.043, 0.056, 0.034, 0.014, 0.08, 0.0, 0.0);
            q.rod(GRAPH, [0.0, -0.02, 0.006], [0.0, -0.052, 0.03], 0.034, 0.04, 10);
            for k in 0..4 {
                let x = (k as f64 - 1.5) * 0.0175;
                q.box_c(GRAPHITE, x, -0.113, -0.01, 0.015, 0.052, 0.028, 0.3, 0.0, 0.0);
                q.box_c(TEAL, x, -0.09, -0.028, 0.014, 0.02, 0.016, 0.2, 0.0, 0.0);
            }
            q.box_c(GRAPHITE, -s * 0.044, -0.058, -0.014, 0.021, 0.048, 0.026, 0.3, 0.0, -s * 0.45);
            q.box_c(GOLD, -s * 0.054, -0.09, -0.026, 0.016, 0.026, 0.02, 0.45, 0.0, -s * 0.45);
        }
    }
    // LEGS
    for s in [-1.0, 1.0] {
        let l = s < 0.0;
        {
            let q = &mut parts[if l { J_THIGH_L } else { J_THIGH_R }];
            // Proportions: thigh slimmer x0.8 (boots unchanged).
            q.loft_y_s(&[
                [-0.445, 0.05, 0.054, 0.0, 0.0], [-0.38, 0.062, 0.068, 0.0, 0.0],
                [-0.27, 0.082, 0.09, 0.0, 0.004], [-0.165, 0.094, 0.102, 0.0, 0.006],
                [-0.075, 0.098, 0.108, 0.0, 0.004], [0.0, 0.08, 0.09, 0.0, 0.0],
                [0.04, 0.046, 0.05, 0.0, 0.0],
            ], 14, TEAL, 0.8, 0.8);
            q.ball(TEAL, 0.0, -0.16, -0.06, 0.074, 0.15, 0.044, 12);
            q.ball(BRONZE, s * 0.078, -0.15, -0.002, 0.028, 0.115, 0.062, 12);
            q.box_c(GOLD, 0.0, -0.12, -0.112, 0.07, 0.014, 0.012, 0.08, 0.0, 0.0);
            q.ball(GRAPHITE, 0.0, -0.438, 0.0, 0.06, 0.06, 0.064, 10);
            q.ball(GOLD, 0.0, -0.434, -0.058, 0.05, 0.05, 0.018, 10);
            q.rod(GRAPH, [0.0, -0.02, 0.0], [0.0, 0.045, 0.0], 0.066, 0.07, 12);
            q.rod(GOLD, [0.0, 0.0, 0.0], [0.0, 0.024, 0.0], 0.082, 0.086, 12);
            q.box_c(GRAPH, 0.0, -0.3, 0.088, 0.05, 0.09, 0.018, 0.0, 0.0, 0.0);
        }
        {
            let sj = if l { J_SHIN_L } else { J_SHIN_R };
            let q = &mut parts[sj];
            // Proportions: shin slimmer x0.8 (boots unchanged).
            q.loft_y_s(&[
                [-0.402, 0.042, 0.048, 0.0, 0.0], [-0.34, 0.05, 0.06, 0.0, 0.004],
                [-0.235, 0.066, 0.08, 0.0, 0.008], [-0.12, 0.082, 0.098, 0.0, 0.008],
                [-0.035, 0.074, 0.086, 0.0, 0.004], [0.02, 0.046, 0.05, 0.0, 0.0],
            ], 14, TEAL, 0.8, 0.8);
            q.ball(TEAL, 0.0, -0.18, -0.062, 0.052, 0.155, 0.04, 12);
            q.ball(BRONZE, s * 0.06, -0.18, 0.006, 0.022, 0.105, 0.055, 10);
            q.ball(GRAPH, 0.0, -0.2, 0.066, 0.05, 0.12, 0.036, 10);
            q.ball(GRAPHITE, 0.0, -0.398, 0.0, 0.046, 0.048, 0.05, 10);
            q.rod(GOLD, [0.0, -0.4, 0.0], [0.0, -0.368, 0.0], 0.052, 0.062, 12);
            q.rod(GRAPH, [0.0, -0.04, 0.0], [0.0, -0.008, 0.0], 0.075, 0.069, 12);
            q.rod(GOLD, [0.0, -0.018, 0.0], [0.0, -0.006, 0.0], 0.073, 0.067, 12);
            let gb = glow_part(&mut glow_map, sj);
            gb.box_c(PLASMA, s * 0.03, -0.17, -0.096, 0.008, 0.08, 0.008, 0.0, 0.0, 0.0);
        }
        {
            let q = &mut parts[if l { J_FOOT_L } else { J_FOOT_R }];
            q.rod(TEAL, [0.0, 0.008, 0.0], [0.0, 0.036, 0.0], 0.058, 0.05, 12);
            q.ball(TEAL, 0.0, -0.018, -0.022, 0.058, 0.048, 0.088, 12);
            q.ball(GOLD, 0.0, -0.034, -0.108, 0.052, 0.032, 0.062, 12);
            q.ball(GOLD, 0.0, -0.034, 0.042, 0.05, 0.04, 0.048, 10);
            q.ball(GRAPHITE, 0.0, -0.036, 0.054, 0.048, 0.036, 0.04, 10);
            q.box_c(GRAPHITE, 0.0, -0.062, -0.04, 0.108, 0.024, 0.25, 0.0, 0.0, 0.0);
            q.ball(GRAPHITE, 0.0, -0.056, -0.04, 0.057, 0.018, 0.128, 10);
            q.rod(GRAPH, [0.0, -0.06, -0.015], [0.0, -0.074, -0.015], 0.048, 0.054, 12);
            q.rod(STEEL, [0.0, -0.071, -0.015], [0.0, -0.076, -0.015], 0.056, 0.05, 12);
            q.box_c(BRONZE, 0.0, -0.008, -0.035, 0.074, 0.014, 0.028, 0.22, 0.0, 0.0);
            q.box_c(BRONZE, 0.0, -0.01, 0.064, 0.03, 0.045, 0.028, 0.35, 0.0, 0.0);
            q.box_c(GRAPH, 0.0, -0.045, 0.075, 0.03, 0.07, 0.05, -0.3, 0.0, 0.0);
        }
    }

    // Core (arc-reactor disc, chest joint space, facing -Z)
    let mut core = PartB::default();
    {
        let c = [0.0, 0.205, -0.171];
        core.disc_xy(c, 0.062, 0x02080a, 8, 0.0);
        core.disc_xy(c, 0.062, 0x1a85ad, 8, 0.052);
        core.disc_xy(c, 0.049, 0x6be0fa, 8, 0.044);
        core.disc_xy(c, 0.034, 0x02070a, 8, 0.0);
        for i in 0..8 {
            let a = i as f64 * std::f64::consts::TAU / 8.0;
            core.box_c(
                0x47bde0, -0.036 * a.sin(), 0.205 + 0.036 * a.cos(), -0.171,
                0.006, 0.016, 0.002, 0.0, 0.0, a,
            );
        }
        core.disc_xy(c, 0.014, 0xb8f2ff, 16, 0.0);
        for s in [-1.0, 1.0] {
            core.box_c(0x66d6f7, s * 0.011, 0.206, -0.171, 0.008, 0.022, 0.002, 0.0, 0.0, 0.0);
        }
    }
    // Nozzle caps (dark recessed faces at the twin back boosters)
    let mut caps = PartB::default();
    for s in [-1.0, 1.0] {
        caps.disc_xy([s * 0.1055, 0.228, 0.244], 0.061, 0x030508, 16, 0.0);
        caps.disc_xy([s * 0.1055, 0.228, 0.244], 0.03, 0x080e12, 16, 0.0);
    }
    // Visor band (head joint space)
    let mut visor = PartB::default();
    {
        let rows = 3usize;
        let cols = 12usize;
        let mut grid: Vec<[f64; 3]> = Vec::new();
        for i in 0..=rows {
            let v = i as f64 / rows as f64;
            for j in 0..=cols {
                let uu = (j as f64 / cols as f64 - 0.5) * 2.0;
                let a = uu * 0.94;
                let half_h = 0.024 * (1.0 - 0.34 * uu * uu);
                let y = 0.135 + (v - 0.5) * 2.0 * half_h - 0.005 * uu.abs().powf(1.6);
                // Visor radii follow the x1.18 helmet/faceplate scale.
                let z = 0.008 - 0.138 * a.cos() - 0.003 * (1.0 - uu.abs());
                grid.push([0.125 * a.sin(), y, z]);
            }
        }
        visor.patch_grid(&grid, rows, cols, DARK, false, false);
    }
    let glows: Vec<(usize, PartB)> = glow_map
        .into_iter()
        .filter(|(j, _)| *j != usize::MAX)
        .collect();
    BuiltSuit { joints: parts, glows, core, caps, visor }
}

/// Upload a PartB with a constant joint index baked into every vertex.
#[derive(Clone)]
struct JointMesh {
    vbuf: wgpu::Buffer,
    ibuf: wgpu::Buffer,
    count: u32,
}
fn upload_part(device: &wgpu::Device, label: &'static str, part: &PartB, joint: usize) -> Option<JointMesh> {
    if part.v.is_empty() || part.idx.is_empty() {
        return None;
    }
    let mut data: Vec<f32> = Vec::with_capacity(part.v.len() * 10);
    for v in &part.v {
        data.extend_from_slice(v);
        data.push(joint as f32);
    }
    Some(JointMesh {
        vbuf: make_vbuf(device, label, &data),
        ibuf: make_ibuf(device, label, &part.idx),
        count: part.idx.len() as u32,
    })
}

// ---------------------------------------------------------------------------
// Rig hierarchy / sockets (TS buildRig + buildSockets)
// ---------------------------------------------------------------------------

const PARENT: [i32; N_JOINTS] = [
    -1, 0, 1, 2, 3,
    2, 5, 6, 7,
    2, 9, 10, 11,
    0, 13, 14,
    0, 16, 17,
];
const JOINT_POS: [[f64; 3]; N_JOINTS] = [
    [0.0, 0.0, 0.0],        // HIPS (rig offset applied separately)
    [0.0, 0.12, 0.005],     // SPINE
    [0.0, 0.15, -0.005],    // CHEST
    [0.0, 0.345, 0.01],     // NECK
    [0.0, 0.075, 0.0],      // HEAD
    [-0.225, 0.23, 0.005],  // SHOULDER_L
    [0.01, -0.015, 0.0],    // UPPER_L (s*-0.01 for s=-1)
    [0.0, -0.29, 0.0],      // FOREARM_L
    [0.0, -0.26, 0.0],      // HAND_L
    [0.225, 0.23, 0.005],   // SHOULDER_R
    [-0.01, -0.015, 0.0],   // UPPER_R
    [0.0, -0.29, 0.0],      // FOREARM_R
    [0.0, -0.26, 0.0],      // HAND_R
    [-0.1, -0.055, 0.0],    // THIGH_L
    [0.0, -0.44, 0.0],      // SHIN_L
    [0.0, -0.4, 0.0],       // FOOT_L
    [0.1, -0.055, 0.0],     // THIGH_R
    [0.0, -0.44, 0.0],      // SHIN_R
    [0.0, -0.4, 0.0],       // FOOT_R
];
/// Socket: (parent joint, local pos, exhaust dir). Thruster order 0..9.
const SOCKETS: [(usize, [f64; 3], [f64; 3]); NT] = [
    (J_FOOT_L, [0.0, -0.076, -0.015], [0.0, -1.0, 0.0]),
    (J_FOOT_R, [0.0, -0.076, -0.015], [0.0, -1.0, 0.0]),
    (J_HAND_L, [0.0, -0.062, 0.044], [0.0, -0.8, 0.6]),
    (J_HAND_R, [0.0, -0.062, 0.044], [0.0, -0.8, 0.6]),
    (J_CHEST, [-0.106, 0.228, 0.248], [-0.1, 0.0, 1.0]),
    (J_CHEST, [0.106, 0.228, 0.248], [0.1, 0.0, 1.0]),
    (J_SHOULDER_L, [-0.088, -0.104, 0.062], [-0.35, -0.94, 0.0]),
    (J_SHOULDER_R, [0.088, -0.104, 0.062], [0.35, -0.94, 0.0]),
    (J_HIPS, [-0.171, -0.023, 0.124], [-0.6, -0.04, 0.8]),
    (J_HIPS, [0.171, -0.023, 0.124], [0.6, -0.04, 0.8]),
];

fn compute_fk(
    root_pos: V3,
    root_quat: Quat,
    rig_y: f64,
    locals: &[Quat; N_JOINTS],
) -> ([V3; N_JOINTS], [Quat; N_JOINTS]) {
    let mut wpos = [Vec3::ZERO; N_JOINTS];
    let mut wquat = [Quat::IDENTITY; N_JOINTS];
    for j in 0..N_JOINTS {
        let p = PARENT[j];
        let lp = Vec3::new(JOINT_POS[j][0], JOINT_POS[j][1], JOINT_POS[j][2]);
        if p < 0 {
            wpos[j] = root_pos.add(Vec3::new(0.0, rig_y, 0.0).apply_quat(root_quat));
            wquat[j] = root_quat.multiply(locals[j]);
        } else {
            let pu = p as usize;
            wpos[j] = wpos[pu].add(lp.apply_quat(wquat[pu]));
            wquat[j] = wquat[pu].multiply(locals[j]);
        }
    }
    (wpos, wquat)
}

/// Leg IK overlay (suit.ts applyLegIK), modifying thigh/shin/foot locals.
fn apply_leg_ik(
    locals: &mut [Quat; N_JOINTS],
    fk_q: &[Quat; N_JOINTS],
    hips_pos: V3,
    hips_quat: Quat,
    root_pos: V3,
    root_quat: Quat,
    world: &World,
    fade: f64,
) {
    let fwd = Vec3::new(0.0, 0.0, -1.0).apply_quat(root_quat);
    let heading = (-fwd.x).atan2(-fwd.z);
    let yaw_q = q_axis(Vec3::Y, heading);
    let hips_inv = hips_quat.inverted();
    let fade_t = fade;
    let fade_s = fade.powf(1.35);
    let fade_f = fade * fade * (3.0 - 2.0 * fade);
    for li in 0..2 {
        let s = if li == 0 { -1.0 } else { 1.0 };
        let (it, is, ifoot) = if li == 0 {
            (J_THIGH_L, J_SHIN_L, J_FOOT_L)
        } else {
            (J_THIGH_R, J_SHIN_R, J_FOOT_R)
        };
        let off = Vec3::new(s * 0.118, 0.0, 0.012).apply_quat(root_quat);
        let (wx, wz) = (root_pos.x + off.x, root_pos.z + off.z);
        let gh = world.height(wx, wz).max(0.0);
        let toe_h = world.height(wx + fwd.x * 0.16, wz + fwd.z * 0.16).max(0.0);
        let heel_h = world.height(wx - fwd.x * 0.12, wz - fwd.z * 0.12).max(0.0);
        let slope_pitch = clamp((toe_h - heel_h).atan2(0.28), -0.35, 0.35);
        let target_w = Vec3::new(wx, gh + FOOT_SOLE, wz);
        let target_local = target_w.sub(hips_pos).apply_quat(hips_inv);
        let pole = Vec3::new(s * 0.16, 0.02, -1.0).normalize();
        let slope_q = q_axis(Vec3::new(1.0, 0.0, 0.0), slope_pitch);
        let foot_hips = hips_inv.multiply(yaw_q).multiply(slope_q);
        let hip_local = Vec3::new(JOINT_POS[it][0], JOINT_POS[it][1], JOINT_POS[it][2]);
        let (qk_t, qk_s, qk_f) = solve_leg_ik(hip_local, target_local, pole, foot_hips);
        locals[it] = q_slerp(fk_q[it], qk_t, fade_t);
        locals[is] = q_slerp(fk_q[is], qk_s, fade_s);
        locals[ifoot] = q_slerp(fk_q[ifoot], qk_f, fade_f);
    }
}

// ---------------------------------------------------------------------------
// FX static geometry templates (TS suitFx.ts builders)
// ---------------------------------------------------------------------------

struct SimpleMesh {
    vbuf: wgpu::Buffer,
    ibuf: wgpu::Buffer,
    count: u32,
}

fn build_plume_mesh(device: &wgpu::Device) -> SimpleMesh {
    let (rseg, lseg) = (12usize, 6usize);
    let mut verts: Vec<f32> = Vec::new();
    let mut idx: Vec<u32> = Vec::new();
    let mut base = 0u32;
    for i in 0..NT {
        for shell in 0..2usize {
            for li in 0..=lseg {
                let z = li as f32 / lseg as f32;
                for r in 0..=rseg {
                    let t = (r as f32 / rseg as f32) * std::f32::consts::TAU;
                    verts.extend_from_slice(&[t.cos(), t.sin(), z, i as f32, shell as f32, KIND[i]]);
                }
            }
            for li in 0..lseg as u32 {
                for r in 0..rseg as u32 {
                    let a = base + li * (rseg as u32 + 1) + r;
                    let b = a + rseg as u32 + 1;
                    idx.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
                }
            }
            base += ((lseg + 1) * (rseg + 1)) as u32;
        }
    }
    SimpleMesh { vbuf: make_vbuf(device, "plume-verts", &verts), ibuf: make_ibuf(device, "plume-idx", &idx), count: idx.len() as u32 }
}
fn build_socket_glow_mesh(device: &wgpu::Device) -> SimpleMesh {
    let mut verts: Vec<f32> = Vec::new();
    let mut idx: Vec<u32> = Vec::new();
    for i in 0..NT {
        let b = (i * 4) as u32;
        verts.extend_from_slice(&[-1.0, -1.0, 0.0, i as f32, KIND[i], 1.0, -1.0, 0.0, i as f32, KIND[i], 1.0, 1.0, 0.0, i as f32, KIND[i], -1.0, 1.0, 0.0, i as f32, KIND[i]]);
        idx.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
    }
    SimpleMesh { vbuf: make_vbuf(device, "socketglow-verts", &verts), ibuf: make_ibuf(device, "socketglow-idx", &idx), count: idx.len() as u32 }
}
fn quad_mesh(device: &wgpu::Device, label: &'static str, xz: bool) -> SimpleMesh {
    let verts: [f32; 12] = if xz {
        [-1.0, 0.0, -1.0, 1.0, 0.0, -1.0, 1.0, 0.0, 1.0, -1.0, 0.0, 1.0]
    } else {
        [-1.0, -1.0, 0.0, 1.0, -1.0, 0.0, 1.0, 1.0, 0.0, -1.0, 1.0, 0.0]
    };
    let idx: [u32; 6] = [0, 1, 2, 0, 2, 3];
    SimpleMesh { vbuf: make_vbuf(device, label, &verts), ibuf: make_ibuf(device, label, &idx), count: 6 }
}
fn build_collar_mesh(device: &wgpu::Device) -> SimpleMesh {
    let seg = 18usize;
    let rings = [0.96f32, 0.66, 0.28, -0.1, -0.52, -1.05];
    let radii = [0.03f32, 0.15, 0.29, 0.44, 0.55, 0.63];
    let rows = rings.len();
    let mut verts: Vec<f32> = Vec::new();
    let mut idx: Vec<u32> = Vec::new();
    for i in 0..rows {
        for j in 0..=seg {
            let a = (j as f32 / seg as f32) * std::f32::consts::TAU;
            let (ca, sa) = (a.cos(), a.sin());
            // pos3, normal3 (radial), uv2
            verts.extend_from_slice(&[
                ca * radii[i], rings[i], sa * radii[i] * 0.94,
                ca, 0.15, sa, j as f32 / seg as f32, i as f32 / (rows - 1) as f32,
            ]);
        }
    }
    for i in 0..rows - 1 {
        for j in 0..seg {
            let a = (i * (seg + 1) + j) as u32;
            let b = a + (seg + 1) as u32;
            idx.extend_from_slice(&[a, a + 1, b, b, a + 1, b + 1]);
        }
    }
    SimpleMesh { vbuf: make_vbuf(device, "collar-verts", &verts), ibuf: make_ibuf(device, "collar-idx", &idx), count: idx.len() as u32 }
}
fn build_streak_mesh(device: &wgpu::Device) -> SimpleMesh {
    let n = 24usize;
    let mut verts: Vec<f32> = Vec::new();
    let mut idx: Vec<u32> = Vec::new();
    for i in 0..n {
        let ang = i as f64 * 2.39996;
        let rad = 2.9 + 4.4 * (((i as f64) * 0.618 + 0.23) % 1.0);
        let (ox, oy) = ((ang.cos() * rad) as f32, (ang.sin() * rad) as f32);
        let seed = ((i as f32) * 0.37 + 0.11) % 1.0;
        let b = (i * 4) as u32;
        for p in [[0.0f32, -1.0], [0.0, 1.0], [1.0, 1.0], [1.0, -1.0]] {
            verts.extend_from_slice(&[p[0], p[1], 0.0, seed, ox, oy]);
        }
        idx.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
    }
    SimpleMesh { vbuf: make_vbuf(device, "streak-verts", &verts), ibuf: make_ibuf(device, "streak-idx", &idx), count: idx.len() as u32 }
}
fn quad_indices(per: usize, quads: usize) -> Vec<u32> {
    let mut idx = Vec::with_capacity(quads * 6);
    for i in 0..quads {
        let b = (i * per) as u32;
        idx.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
    }
    idx
}

// ---------------------------------------------------------------------------
// Shaders. All positions are camera-relative: the camera is at the origin
// of rel space, so view vectors are `normalize(-relPos)` and camera basis
// vectors come from the globals uniform (as in terrain_render.rs).
// Globals layout (288 bytes):
//   view_proj 0 | cam_pos 64 | sun 80 | right 96 | up 112 | fwd 128
//   params 144 (time, detail, warm, glowPulse)
//   fx_a 160 (blobOpacity, trailStrength, vap, ringOpacity)
//   fx_b 176 (blobCentreRel.xyz, blobRadius)
//   fx_c 192 (ringCentreRel.xyz, ringScale)
//   fx_d 208 (auraCentreRel.xyz, auraSize)
//   fx_e 224 (auraAmt, streakStrength, streakSpeed, -)
//   fx_f 240 (streakOriginRel.xyz, -)
//   fx_g 256 (velDir.xyz, -)
//   fx_h 272 (blobColour.rgb, -)
// ---------------------------------------------------------------------------
const GLOBALS_SNIPPET: &str = r#"
struct Globals {
    view_proj: mat4x4<f32>,
    cam_pos: vec4<f32>,
    sun_dir: vec4<f32>,
    cam_right: vec4<f32>,
    cam_up: vec4<f32>,
    cam_fwd: vec4<f32>,
    params: vec4<f32>,
    fx_a: vec4<f32>,
    fx_b: vec4<f32>,
    fx_c: vec4<f32>,
    fx_d: vec4<f32>,
    fx_e: vec4<f32>,
    fx_f: vec4<f32>,
    fx_g: vec4<f32>,
    fx_h: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: Globals;
"#;

const SHADER_BODY: &str = r#"
struct JointsU { m: array<mat4x4<f32>, 20> }
@group(1) @binding(0) var<uniform> joints_u: JointsU;
struct VIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
    @location(3) joint: f32,
}
struct VOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) world: vec3<f32>,
}
@vertex
fn vs_body(input: VIn) -> VOut {
    var out: VOut;
    let m = joints_u.m[u32(input.joint + 0.5)];
    let wp = (m * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.color = input.color;
    out.normal = (m * vec4<f32>(input.normal, 0.0)).xyz;
    out.world = wp;
    return out;
}
@fragment
fn fs_body(v: VOut) -> @location(0) vec4<f32> {
    // Simplified port of suitCoat: hemi+sun diffuse, environment dome
    // reflection and sun glints scaled by surface luminance.
    let n = normalize(v.normal);
    let view_dir = normalize(-v.world);
    let sun = u.sun_dir.xyz;
    let diff = max(dot(n, sun), 0.0);
    let hemi = mix(vec3<f32>(0.36, 0.33, 0.28), vec3<f32>(0.42, 0.52, 0.62), n.y * 0.5 + 0.5);
    let sun_col = mix(vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(1.0, 0.72, 0.50), u.sun_dir.w);
    var col = v.color * (hemi * 0.62 + sun_col * diff * 1.0);
    let r = reflect(-view_dir, n);
    let fres = pow(1.0 - clamp(dot(n, view_dir), 0.0, 1.0), 5.0);
    var dome = mix(vec3<f32>(0.36, 0.5, 0.62), vec3<f32>(0.052, 0.15, 0.33), smoothstep(0.02, 1.0, r.y));
    dome = mix(dome, vec3<f32>(0.86, 0.52, 0.27), u.sun_dir.w * (1.0 - smoothstep(0.08, 0.7, r.y)));
    var env = mix(vec3<f32>(0.012, 0.05, 0.055), dome, smoothstep(-0.12, 0.08, r.y));
    let lum = clamp(dot(v.color, vec3<f32>(0.299, 0.587, 0.114)) * 1.6, 0.0, 1.0);
    let env_k = 0.3 + 0.7 * lum;
    col = mix(col * 0.92, env, (0.02 + 0.16 * fres) * env_k);
    let s = clamp(dot(r, sun), 0.0, 1.0);
    let glint = mix(vec3<f32>(1.0, 0.93, 0.79), vec3<f32>(1.0, 0.67, 0.29), u.sun_dir.w);
    col += glint * (0.95 * pow(s, 210.0) + 0.065 * pow(s, 28.0)) * env_k;
    col += vec3<f32>(0.028, 0.096, 0.112) * fres * (0.35 + 0.65 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0)) * env_k;
    return vec4<f32>(col, 1.0);
}
@vertex
fn vs_glowbasic(input: VIn) -> VOut {
    var out: VOut;
    let m = joints_u.m[u32(input.joint + 0.5)];
    let wp = (m * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.color = input.color;
    out.normal = (m * vec4<f32>(input.normal, 0.0)).xyz;
    out.world = wp;
    return out;
}
@fragment
fn fs_glowbasic(v: VOut) -> @location(0) vec4<f32> {
    // Additive emissive layer; params.w carries the CPU glow pulse/flare.
    return vec4<f32>(v.color * u.params.w, 0.0);
}
@vertex
fn vs_visor(input: VIn) -> VOut {
    var out: VOut;
    let m = joints_u.m[u32(input.joint + 0.5)];
    let wp = (m * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.color = input.color;
    out.normal = (m * vec4<f32>(input.normal, 0.0)).xyz;
    out.world = wp;
    return out;
}
@fragment
fn fs_visor(v: VOut) -> @location(0) vec4<f32> {
    // Dark glossy visor glass (canopy tint of suit.ts, simplified).
    let n = normalize(v.normal);
    let view_dir = normalize(-v.world);
    let r = reflect(-view_dir, n);
    let fres = pow(1.0 - clamp(dot(n, view_dir), 0.0, 1.0), 3.0);
    var env = mix(vec3<f32>(0.006, 0.022, 0.03), vec3<f32>(0.02, 0.115, 0.14), smoothstep(-0.2, 0.9, r.y));
    env += vec3<f32>(0.32, 0.68, 0.75) * fres * 0.55;
    let s = clamp(dot(r, u.sun_dir.xyz), 0.0, 1.0);
    let glint = mix(vec3<f32>(1.0, 0.93, 0.79), vec3<f32>(1.0, 0.67, 0.29), u.sun_dir.w);
    env += glint * (pow(s, 180.0) * 1.4 + pow(s, 24.0) * 0.10);
    return vec4<f32>(env, 1.0);
}
// ---- transonic collar (body/root-local, joint slot 19 = root) ----
struct CollarIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) uv: vec2<f32>,
}
struct CollarOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) world: vec3<f32>,
}
@vertex
fn vs_collar(input: CollarIn) -> CollarOut {
    var out: CollarOut;
    let m = joints_u.m[19];
    let wp = (m * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.uv;
    out.normal = (m * vec4<f32>(input.normal, 0.0)).xyz;
    out.world = wp;
    return out;
}
@fragment
fn fs_collar(v: CollarOut) -> @location(0) vec4<f32> {
    let time = u.params.x;
    let along = v.uv.y;
    let ang = v.uv.x * 6.2832;
    let n = 0.5 + 0.5 * sin(ang * 5.0 + time * 9.0 + along * 11.0) * sin(ang * 3.0 - time * 6.0 + along * 7.0);
    let shape = smoothstep(0.0, 0.3, along) * (1.0 - smoothstep(0.45, 1.0, along));
    let vd = normalize(-v.world);
    let rim = 1.0 - abs(dot(normalize(v.normal), vd));
    let a = shape * (0.16 + 0.38 * n) * (0.16 + 0.84 * pow(rim, 1.5)) * u.fx_a.z * 0.65;
    if (a < 0.006) { discard; }
    return vec4<f32>(0.86, 0.93, 1.0, a);
}
"#;

const SHADER_SOCKETS: &str = r#"
struct Socket { pos: vec4<f32>, quat: vec4<f32>, shape: vec4<f32> }
struct SocketsU { items: array<Socket, 10> }
@group(1) @binding(0) var<uniform> socks_u: SocketsU;
fn qrot(q: vec4<f32>, v: vec3<f32>) -> vec3<f32> {
    return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}
struct PlumeIn {
    @location(0) pos: vec3<f32>,
    @location(1) index: f32,
    @location(2) shell: f32,
    @location(3) kind: f32,
}
struct PlumeOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) fade: f32,
    @location(2) power: f32,
    @location(3) kind: f32,
    @location(4) shell: f32,
    @location(5) seed: f32,
    @location(6) gain: f32,
}
@vertex
fn vs_plume(input: PlumeIn) -> PlumeOut {
    var out: PlumeOut;
    let i = u32(input.index + 0.5);
    let sh = socks_u.items[i].shape;
    let q = socks_u.items[i].quat;
    let z = input.pos.z;
    var prof = 0.42 + 0.58 * smoothstep(0.0, 0.10, z);
    if (input.shell > 0.5) {
        prof *= 1.55 * (0.72 + 0.38 * sin(3.14159 * z)) * pow(max(1.0 - z, 0.0), 0.35);
    } else {
        prof *= pow(max(1.0 - z, 0.0), 0.55);
    }
    let radial = qrot(q, vec3<f32>(input.pos.x, input.pos.y, 0.0));
    let axis = qrot(q, vec3<f32>(0.0, 0.0, 1.0));
    var wp = socks_u.items[i].pos.xyz + axis * (z * sh.x * 0.75 * select(1.0, 0.86, input.shell > 0.5)) + radial * (sh.y * prof);
    if (input.shell > 0.5 && u.params.y < 0.5) { wp = socks_u.items[i].pos.xyz; }
    let vd = normalize(-wp);
    let edge = abs(dot(normalize(radial), vd));
    var fade = pow(clamp(1.0 - edge * 0.92, 0.0, 1.0), 2.1);
    fade *= smoothstep(0.6, 2.2, length(wp));
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = vec2<f32>(atan2(input.pos.y, input.pos.x) / 6.28318 + 0.5, z);
    out.fade = fade;
    out.power = sh.w;
    out.kind = input.kind;
    out.shell = input.shell;
    out.seed = input.index * 1.7;
    out.gain = sh.z;
    return out;
}
@fragment
fn fs_plume(v: PlumeOut) -> @location(0) vec4<f32> {
    let time = u.params.x;
    let detail = u.params.y;
    let warm_all = u.params.z;
    let along = v.uv.y;
    let p = smoothstep(0.015, 0.22, v.power);
    let glow = pow(max(1.0 - along, 0.0), select(1.15, 1.9, v.shell > 0.5));
    let wave = 0.84 + 0.16 * sin(time * 43.0 + along * 15.0 + v.uv.x * 12.566 + v.seed * 3.1)
        * (0.6 + 0.4 * sin(time * 17.0 + v.seed));
    var warm = u.params.z * 0.2;
    if (v.kind < 0.5) { warm = warm_all * 0.78; }
    else if (v.kind < 1.5) { warm = warm_all; }
    let inner = mix(vec3<f32>(0.62, 0.93, 1.0), vec3<f32>(1.0, 0.64, 0.24), warm);
    let outer = mix(vec3<f32>(0.18, 0.52, 1.0), vec3<f32>(1.0, 0.22, 0.04), warm);
    var col = select(inner, outer, v.shell > 0.5);
    if (v.kind > 1.5) { col = mix(col, vec3<f32>(0.5, 0.62, 0.68), 0.4); }
    var dia = 1.0;
    if (detail > 1.5 && v.shell < 0.5) {
        let d0 = 0.5 + 0.5 * cos(along * 34.0 - 1.2 + sin(time * 31.0 + v.seed) * 0.35);
        dia = mix(1.0, pow(d0, 4.0) * 1.3 + 0.35, smoothstep(0.25, 0.8, v.power) * (0.55 + 0.45 * warm));
    }
    var gain = 1.02;
    if (v.shell > 0.5) {
        if (detail < 0.5) { gain = 0.0; } else { gain = 0.46; }
    }
    gain *= v.gain;
    // Foot sockets (indices 0/1 -> seed 0 / 1.7): gentler plume so the
    // boots don't blow out into white discs; cyan identity kept.
    if (v.seed < 2.0) { gain *= 0.5; }
    let a = glow * wave * v.fade * gain * p * dia;
    if (a < 0.004) { discard; }
    let hot = mix(vec3<f32>(1.0, 0.98, 0.92), vec3<f32>(1.0, 0.9, 0.68), warm);
    col = mix(col, hot, smoothstep(0.2, 0.0, along) * 0.55);
    return vec4<f32>(col * a * (1.18 - 0.08 * warm), a);
}
struct GlowIn {
    @location(0) pos: vec3<f32>,
    @location(1) index: f32,
    @location(2) kind: f32,
}
struct GlowOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) a: f32,
    @location(2) kind: f32,
}
@vertex
fn vs_socketglow(input: GlowIn) -> GlowOut {
    var out: GlowOut;
    let time = u.params.x;
    let warm_all = u.params.z;
    let i = u32(input.index + 0.5);
    let p = socks_u.items[i].shape.w;
    var is_boost = 0.15;
    if (input.kind > 0.5 && input.kind < 1.5) { is_boost = 1.0; }
    else if (input.kind < 0.5) { is_boost = 0.72; }
    var size = 0.062 + 0.16 * sqrt(max(p, 0.0));
    size *= 1.0 + 0.34 * warm_all * is_boost;
    if (input.kind > 1.5) { size *= 0.72; }
    size *= 0.7;
    size *= 0.93 + 0.07 * sin(time * 37.0 + input.index * 2.3);
    let c = socks_u.items[i].pos.xyz;
    let wp = c + (u.cam_right.xyz * input.pos.x + u.cam_up.xyz * input.pos.y) * size;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.pos.xy;
    var aval = smoothstep(0.015, 0.25, p) * (0.3 + 0.58 * p) * (1.0 + 0.38 * warm_all * is_boost);
    aval *= smoothstep(0.2, 1.0, length(c));
    aval *= 0.75;
    // Foot sockets (indices 0/1): smaller, dimmer glow discs at the boots.
    if (input.index < 1.5) { aval *= 0.65; }
    out.a = aval;
    out.kind = input.kind;
    return out;
}
@fragment
fn fs_socketglow(v: GlowOut) -> @location(0) vec4<f32> {
    let d = length(v.uv);
    let a = pow(max(1.0 - d, 0.0), 2.1) * v.a;
    if (a < 0.004) { discard; }
    var warm = u.params.z * 0.2;
    if (v.kind < 0.5) { warm = u.params.z * 0.78; }
    else if (v.kind < 1.5) { warm = u.params.z; }
    let core = mix(vec3<f32>(0.84, 0.99, 1.0), vec3<f32>(1.0, 0.88, 0.64), warm);
    let rim = mix(vec3<f32>(0.26, 0.64, 1.0), vec3<f32>(1.0, 0.38, 0.1), warm);
    let col = mix(core, rim, smoothstep(0.0, 0.75, d));
    return vec4<f32>(col * a * 1.35, a);
}
"#;

const SHADER_WORLD: &str = r#"
struct BlobIn { @location(0) pos: vec3<f32> }
struct BlobOut { @builtin(position) clip: vec4<f32>, @location(0) p: vec2<f32> }
@vertex
fn vs_blob(input: BlobIn) -> BlobOut {
    var out: BlobOut;
    let wp = u.fx_b.xyz + vec3<f32>(input.pos.x, 0.0, input.pos.z) * u.fx_b.w;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.p = input.pos.xz;
    return out;
}
@fragment
fn fs_blob(v: BlobOut) -> @location(0) vec4<f32> {
    let d = length(v.p);
    let k = max(1.0 - d, 0.0);
    let a = k * k * (0.62 + 0.38 * smoothstep(0.65, 0.0, d)) * u.fx_a.x;
    if (a < 0.004) { discard; }
    return vec4<f32>(u.fx_h.xyz * a, a);
}
struct PartIn {
    @location(0) pos: vec3<f32>,
    @location(1) corner: vec2<f32>,
    @location(2) data: vec3<f32>,
}
struct PartOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) a: f32,
    @location(2) kind: f32,
}
@vertex
fn vs_particle(input: PartIn) -> PartOut {
    var out: PartOut;
    let wp = input.pos + (u.cam_right.xyz * input.corner.x + u.cam_up.xyz * input.corner.y) * input.data.x;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.corner;
    out.a = input.data.y;
    out.kind = input.data.z;
    return out;
}
@fragment
fn fs_particle(v: PartOut) -> @location(0) vec4<f32> {
    let d = length(v.uv);
    if (d > 1.0) { discard; }
    var a = smoothstep(1.0, 0.15, d) * v.a;
    a *= 0.78 + 0.22 * sin(atan2(v.uv.y, v.uv.x) * 3.0 + v.kind * 7.0);
    if (a < 0.008) { discard; }
    var col = mix(vec3<f32>(0.80, 0.74, 0.64), vec3<f32>(0.93, 0.97, 1.0), v.kind);
    col *= 0.82 + 0.18 * smoothstep(1.0, 0.2, d);
    return vec4<f32>(col, a);
}
struct TrailIn {
    @location(0) pos: vec3<f32>,
    @location(1) tan: vec3<f32>,
    @location(2) age: f32,
    @location(3) side: f32,
}
struct TrailOut { @builtin(position) clip: vec4<f32>, @location(0) a: f32 }
@vertex
fn vs_trail(input: TrailIn) -> TrailOut {
    var out: TrailOut;
    var side = cross(input.tan, -input.pos);
    let sl = length(side);
    if (sl > 1e-5) { side = side / sl; } else { side = vec3<f32>(1.0, 0.0, 0.0); }
    let wdt = mix(0.028, 0.12, input.age) * (0.65 + 0.55 * u.fx_a.y);
    let wp = input.pos + side * wdt * input.side;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.a = smoothstep(0.0, 0.06, input.age) * pow(max(1.0 - input.age, 0.0), 1.25);
    return out;
}
@fragment
fn fs_trail(v: TrailOut) -> @location(0) vec4<f32> {
    let a = v.a * u.fx_a.y * 0.5;
    if (a < 0.004) { discard; }
    let col = mix(vec3<f32>(0.82, 0.93, 1.0), vec3<f32>(1.0, 0.74, 0.42), u.params.z * 0.75);
    return vec4<f32>(col, a);
}
struct QuadIn { @location(0) pos: vec3<f32> }
struct QuadOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) fade: f32,
}
fn quad_basis_dir(dir: vec3<f32>) -> vec3<f32> {
    let r = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(dir.y) > 0.95);
    return normalize(cross(dir, r));
}
@vertex
fn vs_ring(input: QuadIn) -> QuadOut {
    var out: QuadOut;
    let dir = u.fx_g.xyz;
    let e1 = quad_basis_dir(dir);
    let e2 = normalize(cross(dir, e1));
    let wp = u.fx_c.xyz + (e1 * input.pos.x + e2 * input.pos.y) * u.fx_c.w;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.pos.xy * 0.5 + 0.5;
    out.fade = 1.0;
    return out;
}
@fragment
fn fs_ring(v: QuadOut) -> @location(0) vec4<f32> {
    let p = v.uv * 2.0 - 1.0;
    let r = length(p);
    let band = smoothstep(0.66, 0.81, r) * (1.0 - smoothstep(0.83, 0.98, r));
    let shimmer = 0.82 + 0.18 * sin(atan2(p.y, p.x) * 9.0 + u.params.x * 24.0);
    let haze = (1.0 - smoothstep(0.2, 0.86, r)) * 0.02;
    let a = (band * shimmer + haze) * u.fx_a.w;
    if (a < 0.004) { discard; }
    return vec4<f32>(vec3<f32>(0.82, 0.94, 1.0) * a * 1.35, a);
}
@vertex
fn vs_aura(input: QuadIn) -> QuadOut {
    var out: QuadOut;
    let wp = u.fx_d.xyz + (u.cam_right.xyz * input.pos.x + u.cam_up.xyz * input.pos.y) * u.fx_d.w;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.pos.xy * 0.5 + 0.5;
    out.fade = smoothstep(0.6, 2.2, length(u.fx_d.xyz));
    return out;
}
@fragment
fn fs_aura(v: QuadOut) -> @location(0) vec4<f32> {
    let time = u.params.x;
    let p = v.uv * 2.0 - 1.0;
    let r = length(p);
    let halo = pow(max(1.0 - r, 0.0), 2.0);
    let ring = smoothstep(0.18, 0.42, r) * (1.0 - smoothstep(0.48, 0.78, r));
    let rays = pow(0.5 + 0.5 * sin(atan2(p.y, p.x) * 9.0 + time * 1.5), 5.0);
    let streak = rays * smoothstep(0.18, 0.42, r) * (1.0 - smoothstep(0.62, 0.95, r));
    let a = (halo * 0.42 + ring * 0.11 + streak * 0.07 * halo) * u.fx_e.x * v.fade;
    if (a < 0.004) { discard; }
    let col0 = mix(vec3<f32>(0.3, 0.78, 1.0), vec3<f32>(1.0, 0.5, 0.18), u.params.z);
    let col = mix(col0, vec3<f32>(1.0, 0.96, 0.88), halo * 0.3);
    return vec4<f32>(col * a * 1.2, a);
}
struct StreakIn {
    @location(0) pos: vec3<f32>,
    @location(1) seed: f32,
    @location(2) off: vec2<f32>,
}
struct StreakOut { @builtin(position) clip: vec4<f32>, @location(0) a: f32 }
@vertex
fn vs_streak(input: StreakIn) -> StreakOut {
    var out: StreakOut;
    let origin = u.fx_f.xyz;
    let dir = u.fx_g.xyz;
    let time = u.params.x;
    let speed = u.fx_e.z;
    let up_ref = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0), abs(dir.y) > 0.95);
    let e1 = normalize(cross(dir, up_ref));
    let e2 = cross(dir, e1);
    let sp = fract(input.seed + time * (0.35 + speed * 0.0075));
    let along = mix(1.0, -1.0, sp);
    let radial = e1 * input.off.x + e2 * input.off.y;
    let seg = 1.8 + 1.8 * fract(input.seed * 7.3) + speed * 0.01;
    let center = origin + dir * (along * 24.0 + 8.0) + radial;
    var side = cross(dir, -center);
    let sl = length(side);
    if (sl > 1e-5) { side = side / sl; } else { side = e1; }
    let wp = center + dir * ((input.pos.x - 0.5) * seg) + side * (input.pos.y * 0.016);
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.a = u.fx_e.y * smoothstep(0.0, 0.12, sp) * (1.0 - smoothstep(0.88, 1.0, sp)) * sin(3.14159 * input.pos.x);
    return out;
}
@fragment
fn fs_streak(v: StreakOut) -> @location(0) vec4<f32> {
    let a = v.a * 0.55;
    if (a < 0.004) { discard; }
    return vec4<f32>(vec3<f32>(0.84, 0.94, 1.0) * a, a);
}
"#;

// ---------------------------------------------------------------------------
// Renderer
// ---------------------------------------------------------------------------

const GLOBALS_SIZE: u64 = 288;
const JOINTS_SIZE: u64 = 20 * 64;
const SOCKETS_SIZE: u64 = 10 * 48;

fn additive_blend() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::One, operation: wgpu::BlendOperation::Add },
        alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::One, operation: wgpu::BlendOperation::Add },
    }
}
fn alpha_blend() -> wgpu::BlendState {
    wgpu::BlendState {
        color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::SrcAlpha, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
        alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
    }
}
fn make_pipeline(
    device: &wgpu::Device,
    label: &'static str,
    module: &wgpu::ShaderModule,
    vs: &'static str,
    fs: &'static str,
    layout: &wgpu::PipelineLayout,
    buffers: &[wgpu::VertexBufferLayout],
    blend: Option<wgpu::BlendState>,
    format: wgpu::TextureFormat,
) -> wgpu::RenderPipeline {
    let target = [Some(wgpu::ColorTargetState {
        format,
        blend,
        write_mask: wgpu::ColorWrites::ALL,
    })];
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(label),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module,
            entry_point: Some(vs),
            compilation_options: Default::default(),
            buffers,
        },
        fragment: Some(wgpu::FragmentState {
            module,
            entry_point: Some(fs),
            compilation_options: Default::default(),
            targets: &target,
        }),
        primitive: wgpu::PrimitiveState {
            topology: wgpu::PrimitiveTopology::TriangleList,
            cull_mode: None,
            ..Default::default()
        },
        depth_stencil: None,
        multisample: wgpu::MultisampleState::default(),
        cache: None,
        multiview: None,
    })
}

pub struct SuitRenderer {
    queue: wgpu::Queue,
    globals_buf: wgpu::Buffer,
    joints_buf: wgpu::Buffer,
    sockets_buf: wgpu::Buffer,
    bg_globals: wgpu::BindGroup,
    bg_joints: wgpu::BindGroup,
    bg_sockets: wgpu::BindGroup,
    body_pipeline: wgpu::RenderPipeline,
    glow_pipeline: wgpu::RenderPipeline,
    visor_pipeline: wgpu::RenderPipeline,
    collar_pipeline: wgpu::RenderPipeline,
    plume_pipeline: wgpu::RenderPipeline,
    socketglow_pipeline: wgpu::RenderPipeline,
    blob_pipeline: wgpu::RenderPipeline,
    particle_pipeline: wgpu::RenderPipeline,
    trail_pipeline: wgpu::RenderPipeline,
    ring_pipeline: wgpu::RenderPipeline,
    aura_pipeline: wgpu::RenderPipeline,
    streak_pipeline: wgpu::RenderPipeline,
    body_meshes: Vec<Option<JointMesh>>,
    glow_meshes: Vec<JointMesh>,
    core_mesh: Option<JointMesh>,
    caps_mesh: Option<JointMesh>,
    visor_mesh: Option<JointMesh>,
    plume_mesh: SimpleMesh,
    socketglow_mesh: SimpleMesh,
    blob_mesh: SimpleMesh,
    quad_mesh: SimpleMesh,
    collar_mesh: SimpleMesh,
    streak_mesh: SimpleMesh,
    particle_buf: wgpu::Buffer,
    particle_idx: wgpu::Buffer,
    trail_buf: wgpu::Buffer,
    trail_idx: wgpu::Buffer,
    anim: Animator,
    last_time: Option<f32>,
    // FX CPU state (ported from SuitFx)
    p_pos: [[f64; 3]; PARTICLE_COUNT],
    p_vel: [[f64; 3]; PARTICLE_COUNT],
    p_life: [f64; PARTICLE_COUNT],
    p_max: [f64; PARTICLE_COUNT],
    p_size: [f64; PARTICLE_COUNT],
    p_kind: [f64; PARTICLE_COUNT],
    p_head: usize,
    rand_state: u32,
    emit_acc: f64,
    t_pos: [[f64; 3]; TRAIL_COUNT * TRAIL_N],
    t_birth: [f64; TRAIL_COUNT * TRAIL_N],
    t_count: [usize; TRAIL_COUNT],
    trail_timer: f64,
    trail_strength: f64,
    prev_mach: f64,
    shock_t: f64,
    sock_pos: [[f64; 3]; NT],
}

impl SuitRenderer {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat, world: &World) -> Self {
        // NOTE: heights are re-sampled every frame via `flight.world`
        // (the same World), so nothing needs to be retained from here.
        let _ = world;
        let built = build_suit_geometry();
        let mut body_meshes: Vec<Option<JointMesh>> = Vec::with_capacity(N_JOINTS);
        for j in 0..N_JOINTS {
            body_meshes.push(upload_part(device, "suit-body", &built.joints[j], j));
        }
        let glow_meshes: Vec<JointMesh> = built
            .glows
            .iter()
            .filter_map(|(j, p)| upload_part(device, "suit-glow", p, *j))
            .collect();
        let core_mesh = upload_part(device, "suit-core", &built.core, J_CHEST);
        let caps_mesh = upload_part(device, "suit-caps", &built.caps, J_CHEST);
        let visor_mesh = upload_part(device, "suit-visor", &built.visor, J_HEAD);

        // ---- buffers / bind groups ----
        let globals_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("suit-globals"),
            size: GLOBALS_SIZE,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let joints_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("suit-joint-mats"),
            size: JOINTS_SIZE,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let sockets_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("suit-sockets"),
            size: SOCKETS_SIZE,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let make_layout = |label: &'static str, entries: &[wgpu::BindGroupLayoutEntry]| {
            device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
                label: Some(label),
                entries,
            })
        };
        let globals_layout = make_layout("suit-globals-layout", &[wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Uniform, has_dynamic_offset: false, min_binding_size: None },
            count: None,
        }]);
        // Uniform (not storage) buffers: WebGL2 has no vertex storage buffers.
        let uniform_entry = |size: u64| wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::VERTEX,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: std::num::NonZeroU64::new(size),
            },
            count: None,
        };
        let joints_layout = make_layout("suit-joints-layout", &[uniform_entry(JOINTS_SIZE)]);
        let sockets_layout = make_layout("suit-sockets-layout", &[uniform_entry(SOCKETS_SIZE)]);
        let bg_globals = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("suit-globals-bg"),
            layout: &globals_layout,
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: globals_buf.as_entire_binding() }],
        });
        let bg_joints = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("suit-joints-bg"),
            layout: &joints_layout,
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: joints_buf.as_entire_binding() }],
        });
        let bg_sockets = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("suit-sockets-bg"),
            layout: &sockets_layout,
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: sockets_buf.as_entire_binding() }],
        });
        let pl_body = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("suit-pipeline-body"),
            bind_group_layouts: &[&globals_layout, &joints_layout],
            push_constant_ranges: &[],
        });
        let pl_sockets = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("suit-pipeline-sockets"),
            bind_group_layouts: &[&globals_layout, &sockets_layout],
            push_constant_ranges: &[],
        });
        let pl_world = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("suit-pipeline-world"),
            bind_group_layouts: &[&globals_layout],
            push_constant_ranges: &[],
        });

        let shader_body = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("suit-body-shader"),
            source: wgpu::ShaderSource::Wgsl(format!("{}{}", GLOBALS_SNIPPET, SHADER_BODY).into()),
        });
        let shader_sockets = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("suit-sockets-shader"),
            source: wgpu::ShaderSource::Wgsl(format!("{}{}", GLOBALS_SNIPPET, SHADER_SOCKETS).into()),
        });
        let shader_world = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("suit-worldfx-shader"),
            source: wgpu::ShaderSource::Wgsl(format!("{}{}", GLOBALS_SNIPPET, SHADER_WORLD).into()),
        });

        // vertex layouts
        let body_layout = wgpu::VertexBufferLayout {
            array_stride: 40,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 36, shader_location: 3, format: wgpu::VertexFormat::Float32 },
            ],
        };
        let collar_layout = wgpu::VertexBufferLayout {
            array_stride: 32,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32x2 },
            ],
        };
        let plume_layout = wgpu::VertexBufferLayout {
            array_stride: 24,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32 },
                wgpu::VertexAttribute { offset: 16, shader_location: 2, format: wgpu::VertexFormat::Float32 },
                wgpu::VertexAttribute { offset: 20, shader_location: 3, format: wgpu::VertexFormat::Float32 },
            ],
        };
        let socketglow_layout = wgpu::VertexBufferLayout {
            array_stride: 20,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32 },
                wgpu::VertexAttribute { offset: 16, shader_location: 2, format: wgpu::VertexFormat::Float32 },
            ],
        };
        let quad_layout = wgpu::VertexBufferLayout {
            array_stride: 12,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 }],
        };
        let particle_layout = wgpu::VertexBufferLayout {
            array_stride: 32,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x2 },
                wgpu::VertexAttribute { offset: 20, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
            ],
        };
        let trail_layout = wgpu::VertexBufferLayout {
            array_stride: 32,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32 },
                wgpu::VertexAttribute { offset: 28, shader_location: 3, format: wgpu::VertexFormat::Float32 },
            ],
        };
        let streak_layout = wgpu::VertexBufferLayout {
            array_stride: 24,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32 },
                wgpu::VertexAttribute { offset: 16, shader_location: 2, format: wgpu::VertexFormat::Float32x2 },
            ],
        };

        let body_pipeline = make_pipeline(device, "suit-body", &shader_body, "vs_body", "fs_body", &pl_body, &[body_layout.clone()], None, format);
        let glow_pipeline = make_pipeline(device, "suit-glowbasic", &shader_body, "vs_glowbasic", "fs_glowbasic", &pl_body, &[body_layout.clone()], Some(additive_blend()), format);
        let visor_pipeline = make_pipeline(device, "suit-visor", &shader_body, "vs_visor", "fs_visor", &pl_body, &[body_layout.clone()], None, format);
        let collar_pipeline = make_pipeline(device, "suit-collar", &shader_body, "vs_collar", "fs_collar", &pl_body, &[collar_layout], Some(alpha_blend()), format);
        let plume_pipeline = make_pipeline(device, "suit-plume", &shader_sockets, "vs_plume", "fs_plume", &pl_sockets, &[plume_layout], Some(additive_blend()), format);
        let socketglow_pipeline = make_pipeline(device, "suit-socketglow", &shader_sockets, "vs_socketglow", "fs_socketglow", &pl_sockets, &[socketglow_layout], Some(additive_blend()), format);
        let blob_pipeline = make_pipeline(device, "suit-blob", &shader_world, "vs_blob", "fs_blob", &pl_world, &[quad_layout.clone()], Some(additive_blend()), format);
        let particle_pipeline = make_pipeline(device, "suit-particles", &shader_world, "vs_particle", "fs_particle", &pl_world, &[particle_layout], Some(alpha_blend()), format);
        let trail_pipeline = make_pipeline(device, "suit-trails", &shader_world, "vs_trail", "fs_trail", &pl_world, &[trail_layout], Some(alpha_blend()), format);
        let ring_pipeline = make_pipeline(device, "suit-ring", &shader_world, "vs_ring", "fs_ring", &pl_world, &[quad_layout.clone()], Some(additive_blend()), format);
        let aura_pipeline = make_pipeline(device, "suit-aura", &shader_world, "vs_aura", "fs_aura", &pl_world, &[quad_layout.clone()], Some(additive_blend()), format);
        let streak_pipeline = make_pipeline(device, "suit-streaks", &shader_world, "vs_streak", "fs_streak", &pl_world, &[streak_layout], Some(additive_blend()), format);

        // dynamic particle / trail buffers (created uninitialised, rewritten per frame)
        let dyn_buffer = |label: &'static str, size: u64| {
            device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size,
                usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            })
        };
        let particle_buf = dyn_buffer("suit-particle-verts", (PARTICLE_COUNT * 4 * 8 * 4) as u64);
        let particle_idx = make_ibuf(device, "suit-particle-idx", &quad_indices(4, PARTICLE_COUNT));
        let trail_buf = dyn_buffer("suit-trail-verts", (TRAIL_COUNT * TRAIL_N * 2 * 8 * 4) as u64);
        let mut trail_idx_data: Vec<u32> = Vec::new();
        for t in 0..TRAIL_COUNT {
            let base = (t * TRAIL_N) as u32;
            for k in 0..(TRAIL_N - 1) {
                let a = (base + k as u32) * 2;
                trail_idx_data.extend_from_slice(&[a, a + 1, a + 2, a + 2, a + 1, a + 3]);
            }
        }
        let trail_idx = make_ibuf(device, "suit-trail-idx", &trail_idx_data);

        Self {
            queue: queue.clone(),
            globals_buf,
            joints_buf,
            sockets_buf,
            bg_globals,
            bg_joints,
            bg_sockets,
            body_pipeline,
            glow_pipeline,
            visor_pipeline,
            collar_pipeline,
            plume_pipeline,
            socketglow_pipeline,
            blob_pipeline,
            particle_pipeline,
            trail_pipeline,
            ring_pipeline,
            aura_pipeline,
            streak_pipeline,
            body_meshes,
            glow_meshes,
            core_mesh,
            caps_mesh,
            visor_mesh,
            plume_mesh: build_plume_mesh(device),
            socketglow_mesh: build_socket_glow_mesh(device),
            blob_mesh: quad_mesh(device, "suit-blob", true),
            quad_mesh: quad_mesh(device, "suit-quad", false),
            collar_mesh: build_collar_mesh(device),
            streak_mesh: build_streak_mesh(device),
            particle_buf,
            particle_idx,
            trail_buf,
            trail_idx,
            anim: Animator::new(),
            last_time: None,
            p_pos: [[0.0; 3]; PARTICLE_COUNT],
            p_vel: [[0.0; 3]; PARTICLE_COUNT],
            p_life: [0.0; PARTICLE_COUNT],
            p_max: [1.0; PARTICLE_COUNT],
            p_size: [0.0; PARTICLE_COUNT],
            p_kind: [0.0; PARTICLE_COUNT],
            p_head: 0,
            rand_state: 0x9e3779b9,
            emit_acc: 0.0,
            t_pos: [[0.0; 3]; TRAIL_COUNT * TRAIL_N],
            t_birth: [-1e9; TRAIL_COUNT * TRAIL_N],
            t_count: [0; TRAIL_COUNT],
            trail_timer: 0.0,
            trail_strength: 0.0,
            prev_mach: 0.0,
            shock_t: -1.0,
            sock_pos: [[0.0; 3]; NT],
        }
    }

    fn fx_rand(&mut self) -> f64 {
        self.rand_state = self.rand_state.wrapping_mul(1664525).wrapping_add(1013904223);
        self.rand_state as f64 / 4294967296.0
    }

    /// Reset the whole animator + FX pools (flight restart / teleport).
    pub fn reset(&mut self) {
        self.anim = Animator::new();
        self.p_life = [0.0; PARTICLE_COUNT];
        self.p_head = 0;
        self.emit_acc = 0.0;
        self.t_count = [0; TRAIL_COUNT];
        self.t_birth = [-1e9; TRAIL_COUNT * TRAIL_N];
        self.trail_timer = 0.0;
        self.trail_strength = 0.0;
        self.shock_t = -1.0;
        self.prev_mach = 0.0;
        self.rand_state = 0x9e3779b9;
        self.last_time = None;
    }

    pub fn render(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        cam: &Camera,
        flight: &SuitFlight,
        time: f32,
        detail: u8,
    ) {
        // ----- timing / restart detection -----
        let dt: f64 = match self.last_time {
            None => 1.0 / 60.0,
            Some(prev) => {
                if time < prev - 1e-4 {
                    self.reset();
                    0.0
                } else {
                    clamp((time - prev) as f64, 0.0, 0.05)
                }
            }
        };
        self.last_time = Some(time);
        let time64 = time as f64;
        let world = flight.world;
        let raw_h = world.height(flight.pos.x, flight.pos.z);
        let ground_y = raw_h.max(0.0);
        let water = raw_h <= 0.05;
        let clearance = (flight.pos.y - ground_y - SOLE_OFFSET).max(0.0);
        let grounded = flight.ground || flight.landed || (clearance < 0.06 && flight.speed < 1.5);

        // ----- pose animation -----
        self.anim.update(flight, dt, time64, clearance, grounded);
        let mut power = [0.0f64; NT];
        for i in 0..NT {
            power[i] = clamp(flight.suit.thruster[i], 0.0, 1.0);
        }
        if self.anim.brake_w > 0.01 {
            let g = clamp(0.85 * self.anim.brake_w, 0.0, 1.0);
            power[2] = power[2].max(g);
            power[3] = power[3].max(g);
        }
        if self.anim.glide_w > 0.01 {
            let k = 1.0 - 0.6 * self.anim.glide_w;
            for p in power.iter_mut() { *p *= k; }
        }
        let warm = smooth(0.3, 0.85, flight.suit.boost);
        // leg IK overlay on FK locals
        // Cruise body pitch: rotate the whole suit about the body right
        // axis (RotX(-pitch), the sim lean convention) BEFORE the joint
        // matrices/FK, preserving yaw/bank from flight.orientation.
        let root_quat = flight
            .orientation
            .multiply(q_axis(Vec3::new(1.0, 0.0, 0.0), -self.anim.body_pitch));
        let mut locals = self.anim.q;
        let (mut wpos, mut wquat) = compute_fk(flight.pos, root_quat, self.anim.rig_y, &locals);
        if self.anim.ik_fade > 0.002 {
            apply_leg_ik(
                &mut locals, &self.anim.q,
                wpos[J_HIPS], wquat[J_HIPS],
                flight.pos, root_quat,
                world, self.anim.ik_fade,
            );
            let (p2, q2) = compute_fk(flight.pos, root_quat, self.anim.rig_y, &locals);
            wpos = p2;
            wquat = q2;
        }
        // thruster sockets in world space
        let mut sock_quat = [Quat::IDENTITY; NT];
        for i in 0..NT {
            let (j, lp, dir) = SOCKETS[i];
            let sp = wpos[j].add(Vec3::new(lp[0], lp[1], lp[2]).apply_quat(wquat[j]));
            self.sock_pos[i] = [sp.x, sp.y, sp.z];
            let dn = Vec3::new(dir[0], dir[1], dir[2]).normalize();
            sock_quat[i] = wquat[j].multiply(q_from_unit_vectors(Vec3::new(0.0, 0.0, 1.0), dn));
        }
        // plume shapes (suitFx update scaling)
        let mut shapes = [[0.0f64; 4]; NT];
        let mut any_power = false;
        for i in 0..NT {
            let mut p = power[i];
            if i == 4 || i == 5 {
                p = p.max(0.9 * warm);
            }
            p = clamp(p, 0.0, 1.0);
            if p > 0.012 { any_power = true; }
            let sp = p.sqrt();
            let mut len = BASE_LEN[i] * (0.2 + 0.86 * sp);
            let mut rad = BASE_RAD[i] * (0.55 + 0.46 * sp);
            let mut gain: f64;
            match KIND[i] as i32 {
                1 => {
                    len *= 1.0 + 0.78 * warm * smooth(0.15, 0.85, p);
                    rad *= 1.0 + 0.24 * warm;
                    gain = 0.95 + 0.35 * warm;
                }
                0 => {
                    len *= 1.0 + 0.55 * warm * smooth(0.2, 0.9, p);
                    rad *= 1.0 + 0.16 * warm;
                    gain = (if i == 6 || i == 7 { 0.72 } else { 0.86 }) + 0.22 * warm;
                }
                _ => {
                    len *= 1.0 + 0.2 * warm;
                    gain = 0.6;
                }
            }
            shapes[i] = [len, rad, gain, p];
        }
        // ground blob
        let down = clamp(
            (power[0] + power[1]) * 0.46 + (power[2] + power[3]) * 0.14
                + (power[6] + power[7]) * 0.14 + (power[8] + power[9]) * 0.06,
            0.0, 1.4,
        );
        let gfade = 1.0 - smooth(0.8, 15.0, clearance);
        let blob_op = gfade * (0.09 + 0.42 * down) * (0.78 + 0.32 * warm);
        let blob_rad = (0.85 + 1.25 * down + 0.9 * warm) * (1.15 - 0.3 * gfade);

        // ----- particles (detail >= 1, CPU pool) -----
        let mut particles_alive = false;
        if detail >= 1 {
            let emit_on = clearance < 5.6 && down > 0.08;
            if emit_on {
                self.emit_acc += dt * (10.0 + 46.0 * down) * (1.0 - smooth(2.2, 5.6, clearance));
                let mut spawned = 0;
                while self.emit_acc >= 1.0 && spawned < 10 {
                    self.emit_acc -= 1.0;
                    spawned += 1;
                    let i = self.p_head;
                    self.p_head = (self.p_head + 1) & (PARTICLE_COUNT - 1);
                    let (r1, r2, r3, r4) = (self.fx_rand(), self.fx_rand(), self.fx_rand(), self.fx_rand());
                    let ang = r1 * std::f64::consts::TAU;
                    let boot = if r1 > 0.5 { self.sock_pos[0] } else { self.sock_pos[1] };
                    let rad = (0.08 + 0.42 * r2) * (if water { 1.35 } else { 1.0 }) * (0.7 + 0.4 * down);
                    let (sx, sz) = (boot[0] + ang.cos() * rad, boot[2] + ang.sin() * rad);
                    let sy = if water { 0.03 + 0.06 * r3 } else { world.height(sx, sz).max(0.0) + 0.04 + 0.04 * r3 };
                    self.p_pos[i] = [sx, sy, sz];
                    let sp = if water { 2.4 + 3.6 * r3 } else { 1.2 + 2.2 * r3 };
                    self.p_vel[i] = [
                        ang.cos() * sp + flight.vel.x * 0.22,
                        if water { 1.4 + 3.0 * r4 } else { 0.5 + 1.5 * r4 },
                        ang.sin() * sp + flight.vel.z * 0.22,
                    ];
                    let plife = if water { 0.45 + 0.55 * r4 } else { 0.6 + 0.7 * r4 };
                    self.p_life[i] = plife;
                    self.p_max[i] = plife;
                    self.p_size[i] = if water { 0.07 + 0.1 * r2 } else { 0.1 + 0.12 * r2 };
                    self.p_kind[i] = if water { 1.0 } else { 0.0 };
                }
                if self.emit_acc > 2.0 { self.emit_acc = 0.0; }
            } else {
                self.emit_acc = 0.0;
            }
            let mut verts = vec![0.0f32; PARTICLE_COUNT * 4 * 8];
            let corners = [[-1.0f32, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]];
            for i in 0..PARTICLE_COUNT {
                let mut life = self.p_life[i];
                if life > 0.0 {
                    life -= dt;
                    self.p_life[i] = life;
                    if life > 0.0 {
                        let wp_kind = self.p_kind[i] > 0.5;
                        self.p_vel[i][1] -= (if wp_kind { 5.2 } else { 1.6 }) * dt;
                        let drag = 1.0 - 2.0 * dt;
                        for c in self.p_vel[i].iter_mut() { *c *= drag; }
                        let mut np = [
                            self.p_pos[i][0] + self.p_vel[i][0] * dt,
                            self.p_pos[i][1] + self.p_vel[i][1] * dt,
                            self.p_pos[i][2] + self.p_vel[i][2] * dt,
                        ];
                        if !wp_kind {
                            let gy = world.height(np[0], np[2]).max(0.0) + 0.02;
                            if np[1] < gy {
                                np[1] = gy;
                                self.p_vel[i][1] = 0.0;
                                self.p_vel[i][0] *= 0.7;
                                self.p_vel[i][2] *= 0.7;
                            }
                        } else if np[1] < 0.02 {
                            np[1] = 0.02;
                            self.p_vel[i][1] = 0.0;
                        }
                        self.p_pos[i] = np;
                    }
                }
                let (mut alpha, mut size) = (0.0f64, 0.0f64);
                if life > 0.0 {
                    particles_alive = true;
                    let tt = life / self.p_max[i].max(1e-6);
                    let age = 1.0 - tt;
                    size = self.p_size[i] * (0.7 + 1.15 * age) * (if self.p_kind[i] > 0.5 { 1.15 } else { 1.0 });
                    alpha = (age * 6.0).min(1.0).sqrt() * tt.powf(1.1) * (if self.p_kind[i] > 0.5 { 0.56 } else { 0.38 });
                }
                for (k, cor) in corners.iter().enumerate() {
                    let v = (i * 4 + k) * 8;
                    verts[v] = (self.p_pos[i][0] - cam.pos[0] as f64) as f32;
                    verts[v + 1] = (self.p_pos[i][1] - cam.pos[1] as f64) as f32;
                    verts[v + 2] = (self.p_pos[i][2] - cam.pos[2] as f64) as f32;
                    verts[v + 3] = cor[0];
                    verts[v + 4] = cor[1];
                    verts[v + 5] = size as f32;
                    verts[v + 6] = alpha as f32;
                    verts[v + 7] = self.p_kind[i] as f32;
                }
            }
            if particles_alive {
                self.queue.write_buffer(&self.particle_buf, 0, &f32s_to_bytes(&verts));
            }
        } else {
            self.p_life = [0.0; PARTICLE_COUNT];
        }

        // velocity direction (world)
        let speed = flight.speed;
        let dir_w = if speed > 1.0 {
            flight.vel.scale(1.0 / speed)
        } else {
            Vec3::new(0.0, 0.0, -1.0).apply_quat(flight.orientation)
        };

        // ----- contrails (detail >= 1) -----
        let mut trails_visible = false;
        if detail >= 1 {
            let want_trail = speed > 55.0 || warm > 0.25;
            self.trail_strength = smooth(55.0, 125.0, speed) * 0.92 + 0.22 * warm;
            if want_trail {
                let trail_dt = clamp(2.2 / speed.max(20.0), 0.008, 0.03);
                self.trail_timer += dt;
                if self.trail_timer >= trail_dt {
                    self.trail_timer %= trail_dt;
                    for t in 0..TRAIL_COUNT {
                        let base = t * TRAIL_N;
                        let cnt = (self.t_count[t] + 1).min(TRAIL_N);
                        for k in (1..cnt).rev() {
                            self.t_pos[base + k] = self.t_pos[base + k - 1];
                            self.t_birth[base + k] = self.t_birth[base + k - 1];
                        }
                        self.t_pos[base] = self.sock_pos[TRAIL_SOURCES[t]];
                        self.t_birth[base] = time64;
                        self.t_count[t] = cnt;
                    }
                }
            } else {
                self.trail_timer = 0.0;
            }
            let mut verts = vec![0.0f32; TRAIL_COUNT * TRAIL_N * 2 * 8];
            let mut any_trail = false;
            for t in 0..TRAIL_COUNT {
                let base = t * TRAIL_N;
                let mut cnt = self.t_count[t];
                if cnt > 0 && time64 - self.t_birth[base + cnt - 1] >= TRAIL_LIFE {
                    self.t_count[t] = 0;
                    cnt = 0;
                }
                let mut last_tan = dir_w;
                for k in 0..TRAIL_N {
                    let v = (base + k) * 2;
                    if k < cnt {
                        let pos = self.t_pos[base + k];
                        let age = clamp((time64 - self.t_birth[base + k]) / TRAIL_LIFE, 0.0, 1.0);
                        if age < 1.0 { any_trail = true; }
                        if k < cnt - 1 {
                            let nxt = self.t_pos[base + k + 1];
                            let d = Vec3::new(pos[0] - nxt[0], pos[1] - nxt[1], pos[2] - nxt[2]);
                            let l = d.length();
                            if l > 1e-5 { last_tan = d.scale(1.0 / l); }
                        }
                        for s in 0..2 {
                            let o = (v + s) * 8;
                            verts[o] = (pos[0] - cam.pos[0] as f64) as f32;
                            verts[o + 1] = (pos[1] - cam.pos[1] as f64) as f32;
                            verts[o + 2] = (pos[2] - cam.pos[2] as f64) as f32;
                            verts[o + 3] = last_tan.x as f32;
                            verts[o + 4] = last_tan.y as f32;
                            verts[o + 5] = last_tan.z as f32;
                            verts[o + 6] = age as f32;
                            verts[o + 7] = if s == 0 { -1.0 } else { 1.0 };
                        }
                    } else {
                        for s in 0..2 {
                            let o = (v + s) * 8;
                            verts[o + 3] = dir_w.x as f32;
                            verts[o + 4] = dir_w.y as f32;
                            verts[o + 5] = dir_w.z as f32;
                            verts[o + 6] = 1.0;
                            verts[o + 7] = if s == 0 { -1.0 } else { 1.0 };
                        }
                    }
                }
            }
            trails_visible = any_trail && self.trail_strength > 0.01;
            if trails_visible {
                self.queue.write_buffer(&self.trail_buf, 0, &f32s_to_bytes(&verts));
            }
        } else {
            self.t_count = [0; TRAIL_COUNT];
            self.trail_timer = 0.0;
        }

        // ----- transonic collar / shock ring / aura / streaks -----
        let mach = flight.suit.mach;
        let high = detail >= 2;
        let mut vap = 0.0;
        if high {
            vap = smooth(0.84, 0.995, mach);
            if mach > 1.0 {
                vap = vap.max(0.72 + 0.1 * (time64 * 27.0).sin());
            }
        }
        let (mut ring_a, mut ring_scale) = (0.0f64, 1.0f64);
        if detail >= 1 {
            if self.prev_mach < 1.0 && mach >= 1.0 { self.shock_t = 0.0; }
            let mut pop_a = 0.0;
            let mut pop_scale = 0.0;
            if self.shock_t >= 0.0 {
                self.shock_t += dt;
                let prog = self.shock_t / 0.8;
                if prog >= 1.0 {
                    self.shock_t = -1.0;
                } else {
                    pop_a = (1.0 - prog).powf(1.6) * 0.85;
                    pop_scale = 2.0 + 4.0 * prog;
                }
            }
            let sus_a = if mach > 1.02 { 0.085 + 0.03 * (time64 * 31.0).sin() } else { 0.0 };
            if pop_a > 0.0 {
                ring_a = pop_a + sus_a;
                ring_scale = pop_scale;
            } else if sus_a > 0.0 {
                ring_a = sus_a;
                ring_scale = 1.9 + 0.06 * (time64 * 29.0).sin();
            }
        } else {
            self.shock_t = -1.0;
        }
        self.prev_mach = mach;
        let aura_amt = if detail >= 1 {
            clamp(warm * (0.42 + 0.25 * smooth(50.0, 240.0, speed)), 0.0, 0.5)
        } else { 0.0 };
        let aura_size = 2.5 + 0.5 * warm + 0.3 * smooth(120.0, 320.0, speed);
        let streak_amt = if high {
            clamp(smooth(75.0, 150.0, speed) * 0.62 + warm * 0.42 * smooth(45.0, 100.0, speed), 0.0, 1.0)
        } else { 0.0 };

        // ----- camera matrices (terrain_render.rs convention) -----
        let (sy, cy) = cam.yaw.sin_cos();
        let (sp, cp) = cam.pitch.sin_cos();
        let fwd = [sy * cp, sp, -cy * cp];
        let right0 = [cy, 0.0, sy];
        let up0 = cross3(right0, fwd);
        let (sr, cr) = cam.roll.sin_cos();
        let right = [
            right0[0] * cr + up0[0] * sr,
            right0[1] * cr + up0[1] * sr,
            right0[2] * cr + up0[2] * sr,
        ];
        let up = [
            -right0[0] * sr + up0[0] * cr,
            -right0[1] * sr + up0[1] * cr,
            -right0[2] * sr + up0[2] * cr,
        ];
        let fov_rad = if cam.fov_y > 3.5 { cam.fov_y.to_radians() } else { cam.fov_y }.clamp(0.05, 3.10);
        let aspect = if cam.aspect > 0.0 { cam.aspect } else { 1.0 };
        let tan_half = (0.5 * fov_rad).tan();
        let f = 1.0 / tan_half;
        const NEAR: f32 = 1.0;
        const FAR: f32 = 100_000.0;
        let proj: [[f32; 4]; 4] = [
            [f / aspect, 0.0, 0.0, 0.0],
            [0.0, f, 0.0, 0.0],
            [0.0, 0.0, FAR / (NEAR - FAR), NEAR * FAR / (NEAR - FAR)],
            [0.0, 0.0, -1.0, 0.0],
        ];
        let view_m: [[f32; 4]; 4] = [
            [right[0], right[1], right[2], 0.0],
            [up[0], up[1], up[2], 0.0],
            [-fwd[0], -fwd[1], -fwd[2], 0.0],
            [0.0, 0.0, 0.0, 1.0],
        ];
        let view_proj = mat_mul(&proj, &view_m);
        let cam_pos64 = Vec3::new(cam.pos[0] as f64, cam.pos[1] as f64, cam.pos[2] as f64);
        let rel = |p: V3| -> [f32; 4] {
            let d = p.sub(cam_pos64);
            [d.x as f32, d.y as f32, d.z as f32, 0.0]
        };

        // ----- joint matrices + sockets storage -----
        let mut joint_bytes = vec![0u8; JOINTS_SIZE as usize];
        for j in 0..N_JOINTS {
            let m = mat_from_pos_quat(wpos[j].sub(cam_pos64), wquat[j]);
            put_mat4x4(&mut joint_bytes, j * 64, &m);
        }
        let root_m = mat_from_pos_quat(flight.pos.sub(cam_pos64), root_quat);
        put_mat4x4(&mut joint_bytes, 19 * 64, &root_m);
        self.queue.write_buffer(&self.joints_buf, 0, &joint_bytes);

        let mut sock_bytes = vec![0u8; SOCKETS_SIZE as usize];
        for i in 0..NT {
            let off = i * 48;
            let pr = rel(Vec3::new(self.sock_pos[i][0], self.sock_pos[i][1], self.sock_pos[i][2]));
            put_vec4(&mut sock_bytes, off, pr);
            let q = sock_quat[i];
            put_vec4(&mut sock_bytes, off + 16, [q.x as f32, q.y as f32, q.z as f32, q.w as f32]);
            put_vec4(&mut sock_bytes, off + 32, [shapes[i][0] as f32, shapes[i][1] as f32, shapes[i][2] as f32, shapes[i][3] as f32]);
        }
        self.queue.write_buffer(&self.sockets_buf, 0, &sock_bytes);

        // ----- globals uniform -----
        let glow_scalar = clamp(flight.suit.boost + flight.suit.thrust * 0.22, 0.0, 1.5);
        let pulse = 0.93 + 0.07 * (time64 * (3.1 + 2.4 * glow_scalar)).sin();
        let glow_pulse = (pulse * (0.9 + 0.15 * glow_scalar)) as f32;
        let sl = norm3(SUN_DIR);
        let mut g = vec![0u8; GLOBALS_SIZE as usize];
        put_mat4x4(&mut g, 0, &view_proj);
        put_vec4(&mut g, 64, [cam.pos[0], cam.pos[1], cam.pos[2], 0.0]);
        put_vec4(&mut g, 80, [sl[0], sl[1], sl[2], 0.7]);
        put_vec4(&mut g, 96, [right[0], right[1], right[2], 0.0]);
        put_vec4(&mut g, 112, [up[0], up[1], up[2], 0.0]);
        put_vec4(&mut g, 128, [fwd[0], fwd[1], fwd[2], 0.0]);
        put_vec4(&mut g, 144, [time, detail as f32, warm as f32, glow_pulse]);
        let blob_vis = blob_op > 0.008;
        put_vec4(&mut g, 160, [
            if blob_vis { blob_op as f32 } else { 0.0 },
            self.trail_strength as f32,
            (vap * 0.78) as f32,
            ring_a as f32,
        ]);
        let bc = rel(Vec3::new(flight.pos.x, ground_y + 0.12, flight.pos.z));
        put_vec4(&mut g, 176, [bc[0], bc[1], bc[2], blob_rad as f32]);
        let rc_w = flight.pos.add(dir_w.scale(0.85));
        let rc = rel(rc_w);
        put_vec4(&mut g, 192, [rc[0], rc[1], rc[2], ring_scale as f32]);
        let ac = rel(flight.pos);
        put_vec4(&mut g, 208, [ac[0], ac[1], ac[2], aura_size as f32]);
        put_vec4(&mut g, 224, [aura_amt as f32, streak_amt as f32, speed as f32, 0.0]);
        put_vec4(&mut g, 240, [ac[0], ac[1], ac[2], 0.0]);
        put_vec4(&mut g, 256, [dir_w.x as f32, dir_w.y as f32, dir_w.z as f32, 0.0]);
        put_vec4(&mut g, 272, [
            (0.35 + 0.6 * warm) as f32,
            (0.72 - 0.2 * warm) as f32,
            (0.95 - 0.65 * warm) as f32,
            0.0,
        ]);
        self.queue.write_buffer(&self.globals_buf, 0, &g);

        // ----- draw (own pass after terrain; colour load, no depth) -----
        // APPROX: no depth attachment is available through this signature,
        // so the suit is drawn over the loaded terrain colour. Occlusion
        // by terrain between camera and suit is not reproduced.
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("suit"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Load,
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        // opaque body + nozzle caps
        pass.set_pipeline(&self.body_pipeline);
        pass.set_bind_group(0, &self.bg_globals, &[]);
        pass.set_bind_group(1, &self.bg_joints, &[]);
        for mesh in self.body_meshes.iter().flatten() {
            pass.set_vertex_buffer(0, mesh.vbuf.slice(..));
            pass.set_index_buffer(mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..mesh.count, 0, 0..1);
        }
        if let Some(mesh) = &self.caps_mesh {
            pass.set_vertex_buffer(0, mesh.vbuf.slice(..));
            pass.set_index_buffer(mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..mesh.count, 0, 0..1);
        }
        // visor glass
        if let Some(mesh) = &self.visor_mesh {
            pass.set_pipeline(&self.visor_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_bind_group(1, &self.bg_joints, &[]);
            pass.set_vertex_buffer(0, mesh.vbuf.slice(..));
            pass.set_index_buffer(mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..mesh.count, 0, 0..1);
        }
        // emissive core + glow layers (additive)
        pass.set_pipeline(&self.glow_pipeline);
        pass.set_bind_group(0, &self.bg_globals, &[]);
        pass.set_bind_group(1, &self.bg_joints, &[]);
        if let Some(mesh) = &self.core_mesh {
            pass.set_vertex_buffer(0, mesh.vbuf.slice(..));
            pass.set_index_buffer(mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..mesh.count, 0, 0..1);
        }
        for mesh in &self.glow_meshes {
            pass.set_vertex_buffer(0, mesh.vbuf.slice(..));
            pass.set_index_buffer(mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..mesh.count, 0, 0..1);
        }
        // ground blob
        if blob_vis {
            pass.set_pipeline(&self.blob_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_vertex_buffer(0, self.blob_mesh.vbuf.slice(..));
            pass.set_index_buffer(self.blob_mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.blob_mesh.count, 0, 0..1);
        }
        // boost aura
        if aura_amt > 0.02 {
            pass.set_pipeline(&self.aura_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_vertex_buffer(0, self.quad_mesh.vbuf.slice(..));
            pass.set_index_buffer(self.quad_mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.quad_mesh.count, 0, 0..1);
        }
        // contrails
        if trails_visible {
            pass.set_pipeline(&self.trail_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_vertex_buffer(0, self.trail_buf.slice(..));
            pass.set_index_buffer(self.trail_idx.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..(TRAIL_COUNT * (TRAIL_N - 1) * 6) as u32, 0, 0..1);
        }
        // speed streaks
        if streak_amt > 0.02 && speed > 5.0 {
            pass.set_pipeline(&self.streak_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_vertex_buffer(0, self.streak_mesh.vbuf.slice(..));
            pass.set_index_buffer(self.streak_mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.streak_mesh.count, 0, 0..1);
        }
        // transonic collar
        if vap > 0.012 {
            pass.set_pipeline(&self.collar_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_bind_group(1, &self.bg_joints, &[]);
            pass.set_vertex_buffer(0, self.collar_mesh.vbuf.slice(..));
            pass.set_index_buffer(self.collar_mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.collar_mesh.count, 0, 0..1);
        }
        // shock ring
        if ring_a > 0.008 {
            pass.set_pipeline(&self.ring_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_vertex_buffer(0, self.quad_mesh.vbuf.slice(..));
            pass.set_index_buffer(self.quad_mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.quad_mesh.count, 0, 0..1);
        }
        // particles
        if particles_alive {
            pass.set_pipeline(&self.particle_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_vertex_buffer(0, self.particle_buf.slice(..));
            pass.set_index_buffer(self.particle_idx.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..(PARTICLE_COUNT * 6) as u32, 0, 0..1);
        }
        // plumes + aperture glows (storage-buffer sockets)
        if any_power {
            pass.set_pipeline(&self.plume_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_bind_group(1, &self.bg_sockets, &[]);
            pass.set_vertex_buffer(0, self.plume_mesh.vbuf.slice(..));
            pass.set_index_buffer(self.plume_mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.plume_mesh.count, 0, 0..1);
            pass.set_pipeline(&self.socketglow_pipeline);
            pass.set_bind_group(0, &self.bg_globals, &[]);
            pass.set_bind_group(1, &self.bg_sockets, &[]);
            pass.set_vertex_buffer(0, self.socketglow_mesh.vbuf.slice(..));
            pass.set_index_buffer(self.socketglow_mesh.ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.socketglow_mesh.count, 0, 0..1);
        }
    }
}





