//! Aircraft renderer: Swift S4 (prop), Petrel P7 (prop) and Kestrel J2 (jet).
//!
//! Geometry mirrors the TS builders in `src/render/aircraft.ts` (fuselage
//! loft stations, wing/fin patch sections, gear/intake Batch pieces) with
//! local Batch-style `box`/`ball`/`rod` merging. Materials are one
//! vertex-colour Lambert + hemisphere + Blinn-specular WGSL material
//! (DoubleSide; per-craft CPU liveries multiplied over the vertex paint,
//! primary paint from `flight::FLEET`).
//!
//! Integration: call [`AircraftRenderer::new`], optionally
//! [`AircraftRenderer::resize`] (same size as the terrain depth target),
//! then [`AircraftRenderer::render`] after the terrain pass in the same
//! encoder. `render` opens its own pass with `LoadOp::Load` on colour, so
//! it draws over whatever was rendered before. Without `resize` it falls
//! back to no-depth pipelines (aircraft always on top, self-occlusion of
//! transparent parts lost) — resize gives correct aircraft self-depth.
//! Depth is the renderer's own (separate from terrain's), so terrain
//! cannot occlude the aircraft; that is an M2 limitation shared with a
//! standalone aircraft pass. Camera-relative modelling: instance position
//! is `flight.pos - cam.pos` with the world period wrapped into
//! [-PERIOD/2, PERIOD/2), matching terrain_render's convention.
//!
//! Fake ground shadow (TS `makeShadow` + `scenery.ts` placement): an
//! ellipse disc sized span×length is drawn flat at terrain height under
//! the aircraft, sun-azimuth offset, fading/sloping/widening with AGL and
//! faded hard over water. It needs terrain heights: call
//! [`AircraftRenderer::set_world`] once (or
//! [`AircraftRenderer::new_with_world`]) to build a cloned heightfield
//! sampler, or [`AircraftRenderer::set_ground_shadow`] each frame with a
//! height sampled by the caller (manual override wins over the sampler).
//! With neither, the shadow is disabled.

use wgpu::util::DeviceExt;

use crate::flight::FLEET;
use crate::math::Quat;
use crate::terrain_render::Camera;

const NEAR: f32 = 1.0;
const FAR: f32 = 100_000.0;
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
const SUN_DIR: [f32; 3] = [0.706, 0.269, -0.655];
const GOLD: f32 = 0.7;
const UNIFORM_BYTES: usize = 160; // view_proj + model + sun + params
const SLOT_SIZE: u32 = 256; // dynamic-offset alignment
const SLOT_BODY: u32 = 0;
const SLOT_PROP: u32 = 1;
const SLOT_DISC: u32 = 2;
const SLOT_BURNER: u32 = 3;
const SLOT_NAV: u32 = 4;
const SLOT_BEACON: u32 = 5;
const SLOT_SHADOW: u32 = 6;
const NUM_SLOTS: u32 = 7;
const TAU32: f32 = std::f32::consts::TAU;
const PI32: f32 = std::f32::consts::PI;

const SHADER: &str = r#"
struct Uniforms {
    view_proj: mat4x4<f32>,
    model: mat4x4<f32>,
    sun_dir: vec4<f32>,
    params: vec4<f32>, // x: time, y: burner/disc-alpha, z: engine, w: nav intensity
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(1) @binding(0) var livery: texture_2d<f32>;
@group(1) @binding(1) var livery_samp: sampler;

struct VcIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
    @location(3) uv: vec2<f32>,
}
struct VcOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) rel: vec3<f32>,
    @location(3) uv: vec2<f32>,
}
@vertex
fn opaque_vs(input: VcIn) -> VcOut {
    var out: VcOut;
    let wp = (u.model * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.color = input.color;
    out.normal = (u.model * vec4<f32>(input.normal, 0.0)).xyz;
    out.rel = wp;
    out.uv = input.uv;
    return out;
}
struct VcFragIn {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) rel: vec3<f32>,
    @location(3) uv: vec2<f32>,
    @builtin(front_facing) front: bool,
}
fn face_normal(n: vec3<f32>, front: bool) -> vec3<f32> {
    let l = max(length(n), 1e-6);
    let n0 = n / l;
    return select(-n0, n0, front);
}
@fragment
fn opaque_fs(v: VcFragIn) -> @location(0) vec4<f32> {
    let n = face_normal(v.normal, v.front);
    let sun = normalize(u.sun_dir.xyz);
    let diff = max(dot(n, sun), 0.0);
    let hemi = mix(vec3<f32>(0.36, 0.33, 0.28), vec3<f32>(0.42, 0.52, 0.62), n.y * 0.5 + 0.5);
    let sun_col = mix(vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(1.0, 0.72, 0.50), u.sun_dir.w);
    let liv = textureSample(livery, livery_samp, v.uv);
    var col = v.color * liv.rgb * (hemi * 0.85 + sun_col * diff * 1.05);
    let rl = max(length(v.rel), 1e-4);
    let view_dir = -v.rel / rl;
    let hv = normalize(sun + view_dir);
    let spec = pow(max(dot(n, hv), 0.0), 60.0) * 0.35 * step(0.001, diff);
    col += vec3<f32>(1.0, 0.92, 0.78) * spec;
    return vec4<f32>(col, 1.0);
}
@fragment
fn nav_fs(v: VcFragIn) -> @location(0) vec4<f32> {
    return vec4<f32>(v.color * 2.4 * u.params.w, 1.0);
}

// Shared pos+uv inputs (prop disc vertex, afterburner cone).
struct UvIn {
    @location(0) pos: vec3<f32>,
    @location(1) uv: vec2<f32>,
}
struct DiscOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
}
@vertex
fn disc_vs(input: UvIn) -> DiscOut {
    var out: DiscOut;
    let wp = (u.model * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.uv;
    return out;
}
struct BurnerOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) local: vec3<f32>,
}
@vertex
fn burner_vs(input: UvIn) -> BurnerOut {
    var out: BurnerOut;
    let wp = (u.model * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.uv;
    out.local = input.pos;
    return out;
}
@fragment
fn burner_fs(v: BurnerOut) -> @location(0) vec4<f32> {
    let along = clamp(v.local.z / 2.3, 0.0, 1.0);
    let glow = pow(1.0 - along, 1.5);
    let wave = 0.8 + 0.2 * sin(u.params.x * 53.0 + along * 13.0 + v.uv.x * 6.2832);
    var col = mix(vec3<f32>(1.0, 0.24, 0.04), vec3<f32>(1.0, 0.72, 0.30), glow);
    col = mix(col, vec3<f32>(1.0, 0.95, 0.74), smoothstep(0.72, 1.0, glow) * 0.8);
    col = mix(col, vec3<f32>(0.45, 0.68, 1.0), (1.0 - smoothstep(0.0, 0.3, along)) * 0.55);
    let a = glow * wave * u.params.y;
    return vec4<f32>(col * a * 1.55, a);
}
struct ShadowFragIn {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
}
@fragment
fn shadow_fs(v: ShadowFragIn) -> @location(0) vec4<f32> {
    // Radial falloff from the centred disc uv; params.z softens the edge
    // with height (inner radius shrinks, so the blob feathers out).
    let r = length(v.uv - vec2<f32>(0.5, 0.5)) * 2.0;
    let inner = mix(0.72, 0.22, clamp(u.params.z, 0.0, 1.0));
    let fall = 1.0 - smoothstep(inner, 1.0, r);
    // Slightly darker fuselage spine along the length axis (uv.x = 0.5).
    let spine = exp(-pow((v.uv.x - 0.5) * 6.0, 2.0));
    let a = u.params.y * fall * (0.72 + 0.28 * spine);
    return vec4<f32>(0.0, 0.0, 0.0, a);
}
"#;

const DISC_SHADER: &str = r#"
struct Uniforms {
    view_proj: mat4x4<f32>,
    model: mat4x4<f32>,
    sun_dir: vec4<f32>,
    params: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
struct UvIn {
    @location(0) pos: vec3<f32>,
    @location(1) uv: vec2<f32>,
}
struct DiscOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
}
@vertex
fn disc_vs(input: UvIn) -> DiscOut {
    var out: DiscOut;
    let wp = (u.model * vec4<f32>(input.pos, 1.0)).xyz;
    out.clip = u.view_proj * vec4<f32>(wp, 1.0);
    out.uv = input.uv;
    return out;
}
struct DiscFragIn {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
}
@fragment
fn disc_fs(v: DiscFragIn) -> @location(0) vec4<f32> {
    let t = textureSample(tex, samp, v.uv);
    // Extra 0.85 softening on top of the (already halved) texture alpha:
    // the disc should tint the air, never occlude it like a dark blob.
    return vec4<f32>(t.rgb, t.a * u.params.y * 0.85);
}
"#;

// ---------------- small f32 math (row-major matrices) ----------------

type Mat4 = [[f32; 4]; 4];

fn mat_identity() -> Mat4 {
    [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
fn mat_mul(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut o = [[0.0f32; 4]; 4];
    for i in 0..4 {
        for j in 0..4 {
            o[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j] + a[i][3] * b[3][j];
        }
    }
    o
}
fn mat_translation(p: [f32; 3]) -> Mat4 {
    let mut m = mat_identity();
    m[0][3] = p[0];
    m[1][3] = p[1];
    m[2][3] = p[2];
    m
}
fn mat_scale(s: [f32; 3]) -> Mat4 {
    let mut m = mat_identity();
    m[0][0] = s[0];
    m[1][1] = s[1];
    m[2][2] = s[2];
    m
}
fn mat_rot_x(a: f32) -> Mat4 {
    let (s, c) = a.sin_cos();
    [[1.0, 0.0, 0.0, 0.0], [0.0, c, -s, 0.0], [0.0, s, c, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
fn mat_rot_y(a: f32) -> Mat4 {
    let (s, c) = a.sin_cos();
    [[c, 0.0, s, 0.0], [0.0, 1.0, 0.0, 0.0], [-s, 0.0, c, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
fn mat_rot_z(a: f32) -> Mat4 {
    let (s, c) = a.sin_cos();
    [[c, -s, 0.0, 0.0], [s, c, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
/// Batch.box Euler 'YXZ': R = Ry * Rx * Rz.
fn euler_yxz(rx: f32, ry: f32, rz: f32) -> Mat4 {
    mat_mul(&mat_mul(&mat_rot_y(ry), &mat_rot_x(rx)), &mat_rot_z(rz))
}
fn mat_from_quat(q: Quat) -> Mat4 {
    let l = (q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w).sqrt();
    let (x, y, z, w) = if l > 0.0 {
        (q.x / l, q.y / l, q.z / l, q.w / l)
    } else {
        (0.0, 0.0, 0.0, 1.0)
    };
    let (x, y, z, w) = (x as f32, y as f32, z as f32, w as f32);
    [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w), 0.0],
        [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w), 0.0],
        [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y), 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ]
}
fn apply_point(m: &Mat4, p: [f32; 3]) -> [f32; 3] {
    [
        m[0][0] * p[0] + m[0][1] * p[1] + m[0][2] * p[2] + m[0][3],
        m[1][0] * p[0] + m[1][1] * p[1] + m[1][2] * p[2] + m[1][3],
        m[2][0] * p[0] + m[2][1] * p[1] + m[2][2] * p[2] + m[2][3],
    ]
}
fn apply_mat3(m: &[[f32; 3]; 3], v: [f32; 3]) -> [f32; 3] {
    [
        m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
        m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
        m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
    ]
}
/// Inverse-transpose of the upper 3x3 (normal matrix); identity if singular.
fn normal_matrix(m: &Mat4) -> [[f32; 3]; 3] {
    let (a, b, c) = (m[0][0], m[0][1], m[0][2]);
    let (d, e, f) = (m[1][0], m[1][1], m[1][2]);
    let (g, h, i) = (m[2][0], m[2][1], m[2][2]);
    let cof = [
        [e * i - f * h, -(d * i - f * g), d * h - e * g],
        [-(b * i - c * h), a * i - c * g, -(a * h - b * g)],
        [b * f - c * e, -(a * f - c * d), a * e - b * d],
    ];
    let det = a * cof[0][0] + b * cof[0][1] + c * cof[0][2];
    if det.abs() < 1e-12 {
        return [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    }
    let mut o = cof;
    for r in o.iter_mut() {
        for v in r.iter_mut() {
            *v /= det;
        }
    }
    o
}

fn vadd(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn vsub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn vscale(a: [f32; 3], s: f32) -> [f32; 3] {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn vcross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn vlen(a: [f32; 3]) -> f32 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}
fn vnorm(a: [f32; 3], fallback: [f32; 3]) -> [f32; 3] {
    let l = vlen(a);
    if l > 1e-9 {
        vscale(a, 1.0 / l)
    } else {
        fallback
    }
}
fn mixf(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}
fn clamp01(x: f32) -> f32 {
    x.clamp(0.0, 1.0)
}
fn smoothstepf(a: f32, b: f32, x: f32) -> f32 {
    let t = clamp01((x - a) / (b - a));
    t * t * (3.0 - 2.0 * t)
}

/// sRGB EOTF: display-referred channel -> linear light.
fn lin(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
fn rgb(hex: u32) -> [f32; 3] {
    [
        lin(((hex >> 16) & 0xff) as f32 / 255.0),
        lin(((hex >> 8) & 0xff) as f32 / 255.0),
        lin((hex & 0xff) as f32 / 255.0),
    ]
}
fn parse_paint(s: &str) -> [f32; 3] {
    let h = s.strip_prefix('#').unwrap_or(s);
    let v = u32::from_str_radix(h, 16).unwrap_or(0xffffff);
    rgb(v)
}
fn mixc(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [mixf(a[0], b[0], t), mixf(a[1], b[1], t), mixf(a[2], b[2], t)]
}
fn shade(c: [f32; 3], f: f32) -> [f32; 3] {
    [c[0] * f, c[1] * f, c[2] * f]
}

const NAVY: u32 = 0x112840;
const ALLOY: u32 = 0xaec5c9;
const RUBBER: u32 = 0x16202d;
const WHITE: u32 = 0xb9bcba;

// ---------------- CPU mesh builder (Batch-style merging) ----------------

struct MeshBuilder {
    verts: Vec<f32>, // interleaved pos3, normal3, color3, uv2
    indices: Vec<u32>,
    transform: Mat4, // Batch.transform equivalent (prop blades)
}

const VERT_FLOATS: usize = 11;

impl MeshBuilder {
    fn new() -> Self {
        MeshBuilder { verts: Vec::new(), indices: Vec::new(), transform: mat_identity() }
    }
    fn push_xf(&mut self, xf: &Mat4, p: [f32; 3], n: [f32; 3], c: [f32; 3]) -> u32 {
        let wp = apply_point(xf, p);
        let nm = normal_matrix(xf);
        let wn = vnorm(apply_mat3(&nm, n), n);
        self.verts.extend_from_slice(&[wp[0], wp[1], wp[2], wn[0], wn[1], wn[2], c[0], c[1], c[2], 0.0, 0.0]);
        (self.verts.len() / VERT_FLOATS - 1) as u32
    }
    fn push(&mut self, p: [f32; 3], n: [f32; 3], c: [f32; 3]) -> u32 {
        let xf = self.transform;
        self.push_xf(&xf, p, n, c)
    }
    fn emit_box(&mut self, xf: &Mat4, color: [f32; 3]) {
        const FACES: [([f32; 3], [[f32; 3]; 4]); 6] = [
            ([1.0, 0.0, 0.0], [[0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5]]),
            ([-1.0, 0.0, 0.0], [[-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5], [-0.5, -0.5, -0.5]]),
            ([0.0, 1.0, 0.0], [[-0.5, 0.5, -0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5]]),
            ([0.0, -1.0, 0.0], [[-0.5, -0.5, 0.5], [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5]]),
            ([0.0, 0.0, 1.0], [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]]),
            ([0.0, 0.0, -1.0], [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]]),
        ];
        for (n, corners) in FACES {
            let base = self.push_xf(xf, corners[0], n, color);
            for k in 1..4 {
                self.push_xf(xf, corners[k], n, color);
            }
            self.indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
        }
    }
    fn emit_sphere(&mut self, xf: &Mat4, color: [f32; 3], parts: usize) {
        let stacks = ((parts as f32 * 0.65).floor() as usize).max(5);
        let start = (self.verts.len() / VERT_FLOATS) as u32;
        let cols = parts + 1;
        for iy in 0..=stacks {
            let phi = iy as f32 / stacks as f32 * PI32;
            let (sp, cp) = phi.sin_cos();
            for ix in 0..=parts {
                let th = ix as f32 / parts as f32 * TAU32;
                let (st, ct) = th.sin_cos();
                let dir = [sp * ct, cp, sp * st];
                self.push_xf(xf, dir, dir, color);
            }
        }
        for iy in 0..stacks {
            for ix in 0..parts {
                let a = start + (iy * cols + ix) as u32;
                let b = a + cols as u32;
                self.indices.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
            }
        }
    }
    /// Batch.box: full sizes, Euler YXZ.
    fn add_box(&mut self, hex: u32, center: [f32; 3], size: [f32; 3]) {
        self.add_box_rot(hex, center, size, [0.0, 0.0, 0.0]);
    }
    fn add_box_rot(&mut self, hex: u32, center: [f32; 3], size: [f32; 3], euler: [f32; 3]) {
        let local = mat_mul(
            &mat_mul(&mat_translation(center), &euler_yxz(euler[0], euler[1], euler[2])),
            &mat_scale(size),
        );
        let xf = mat_mul(&self.transform, &local);
        self.emit_box(&xf, rgb(hex));
    }
    fn add_box_c(&mut self, color: [f32; 3], center: [f32; 3], size: [f32; 3]) {
        let local = mat_mul(&mat_translation(center), &mat_scale(size));
        let xf = mat_mul(&self.transform, &local);
        self.emit_box(&xf, color);
    }
    /// Batch.ball: radii are half-extents (unit sphere scaled by w,h,d).
    fn add_ball(&mut self, c: [f32; 3], center: [f32; 3], radii: [f32; 3], parts: usize) {
        let local = mat_mul(&mat_translation(center), &mat_scale(radii));
        let xf = mat_mul(&self.transform, &local);
        self.emit_sphere(&xf, c, parts);
    }
    /// Batch.rod: tapered cylinder p->q, radius r at p, r2 at q, capped.
    fn add_rod(&mut self, c: [f32; 3], p: [f32; 3], q: [f32; 3], r: f32, r2: f32, parts: usize) {
        let axis_raw = vsub(q, p);
        if vlen(axis_raw) < 1e-5 {
            return;
        }
        let axis = vnorm(axis_raw, [0.0, 1.0, 0.0]);
        let refv = if axis[1].abs() < 0.9 { [0.0, 1.0, 0.0] } else { [1.0, 0.0, 0.0] };
        let u = vnorm(vcross(refv, axis), [1.0, 0.0, 0.0]);
        let v = vcross(axis, u);
        let start = (self.verts.len() / VERT_FLOATS) as u32;
        for (center, rad) in [(p, r), (q, r2)] {
            for j in 0..parts {
                let a = j as f32 / parts as f32 * TAU32;
                let (s, co) = a.sin_cos();
                let dir = vadd(vscale(u, co), vscale(v, s));
                self.push(vadd(center, vscale(dir, rad)), dir, c);
            }
        }
        let ring = parts as u32;
        for j in 0..parts {
            let j1 = ((j + 1) % parts) as u32;
            let a = start + j as u32;
            let b = start + ring + j as u32;
            self.indices.extend_from_slice(&[a, b, start + j1, start + j1, b, start + ring + j1]);
        }
        // End caps (flat normals, duplicated rings).
        for (center, rad, nrm, flip) in [(p, r, vscale(axis, -1.0), false), (q, r2, axis, true)] {
            let cap_center = self.push(center, nrm, c);
            let cap_start = (self.verts.len() / VERT_FLOATS) as u32;
            for j in 0..parts {
                let a = j as f32 / parts as f32 * TAU32;
                let (s, co) = a.sin_cos();
                let dir = vadd(vscale(u, co), vscale(v, s));
                self.push(vadd(center, vscale(dir, rad)), nrm, c);
            }
            for j in 0..parts {
                let j1 = ((j + 1) % parts) as u32;
                if flip {
                    self.indices.extend_from_slice(&[cap_center, cap_start + j as u32, cap_start + j1]);
                } else {
                    self.indices.extend_from_slice(&[cap_center, cap_start + j1, cap_start + j as u32]);
                }
            }
        }
    }
    fn finish_into(self) -> (Vec<f32>, Vec<u32>) {
        (self.verts, self.indices)
    }
}

/// TS `patch()` loft: smooth (computeVertexNormals-style) normals, per-vertex
/// colours and livery uvs supplied by `point`, same winding as batch.ts.
fn patch_into<F: FnMut(usize, usize) -> ([f32; 3], [f32; 3], [f32; 2])>(
    b: &mut MeshBuilder,
    rows: usize,
    cols: usize,
    reverse: bool,
    point: &mut F,
) {
    let mut pos: Vec<[f32; 3]> = Vec::with_capacity((rows + 1) * (cols + 1));
    let mut col: Vec<[f32; 3]> = Vec::with_capacity((rows + 1) * (cols + 1));
    let mut uvs: Vec<[f32; 2]> = Vec::with_capacity((rows + 1) * (cols + 1));
    for i in 0..=rows {
        for j in 0..=cols {
            let (p, c, uv) = point(i, j);
            pos.push(p);
            col.push(c);
            uvs.push(uv);
        }
    }
    let mut idx: Vec<u32> = Vec::new();
    for i in 0..rows {
        for j in 0..cols {
            let a = (i * (cols + 1) + j) as u32;
            let bb = a + (cols + 1) as u32;
            if reverse {
                idx.extend_from_slice(&[a, bb, a + 1, bb, bb + 1, a + 1]);
            } else {
                idx.extend_from_slice(&[a, a + 1, bb, bb, a + 1, bb + 1]);
            }
        }
    }
    let mut normals = vec![[0.0f32; 3]; pos.len()];
    for t in idx.chunks_exact(3) {
        let (a, bb, c) = (t[0] as usize, t[1] as usize, t[2] as usize);
        let f = vcross(vsub(pos[bb], pos[a]), vsub(pos[c], pos[a]));
        for k in [a, bb, c] {
            normals[k] = vadd(normals[k], f);
        }
    }
    let base = (b.verts.len() / VERT_FLOATS) as u32;
    for k in 0..pos.len() {
        let n = vnorm(normals[k], [0.0, 1.0, 0.0]);
        b.verts.extend_from_slice(&[pos[k][0], pos[k][1], pos[k][2], n[0], n[1], n[2], col[k][0], col[k][1], col[k][2], uvs[k][0], uvs[k][1]]);
    }
    for ix in idx {
        b.indices.push(base + ix);
    }
}

/// Canopy frame band: 16 short rods along a half-ellipse at station z.
fn add_band(b: &mut MeshBuilder, color: [f32; 3], z: f32, y: f32, rx: f32, ry: f32, w: f32) {
    let at = |t: f32| [(t.cos()) * rx, y + t.sin() * ry, z];
    for j in 0..16 {
        let t0 = j as f32 / 16.0 * PI32;
        let t1 = (j + 1) as f32 / 16.0 * PI32;
        b.add_rod(color, at(t0), at(t1), w, w, 5);
    }
}

// ---------------- palettes / per-craft colours ----------------

#[derive(Clone, Copy)]
struct Palette {
    primary: [f32; 3],
    accent: [f32; 3],
    dark: [f32; 3],
    light: [f32; 3],
}

fn palette_for(craft: usize) -> Palette {
    let primary = parse_paint(FLEET[craft].paint);
    match craft {
        0 => Palette { primary, accent: rgb(0xda602b), dark: rgb(0x162637), light: rgb(0xf1f2ee) },
        1 => Palette { primary, accent: rgb(0xad3a24), dark: rgb(0x1c494a), light: rgb(0xe3e0d7) },
        _ => Palette { primary, accent: rgb(0xe9a13b), dark: rgb(0x14253a), light: rgb(0xf3ead4) },
    }
}

fn prop_fuselage_color(pal: &Palette, cos_t: f32, sin_t: f32, z: f32) -> [f32; 3] {
    let mut c = pal.primary;
    let belly = clamp01((-cos_t - 0.05) / 0.75);
    c = mixc(c, pal.dark, belly * 0.85);
    let side_t = 1.0 - clamp01(cos_t.abs() / 0.28);
    if sin_t.abs() > 0.75 {
        c = mixc(c, pal.accent, side_t * 0.9);
    }
    let cowl = clamp01((-2.4 - z) / 0.8);
    c = mixc(c, pal.dark, cowl * 0.35);
    let top = clamp01(cos_t);
    c = mixc(c, [1.0, 1.0, 1.0], top * 0.10);
    c
}

fn prop_wing_color(pal: &Palette, u: f32, chord: f32, sin_t: f32) -> [f32; 3] {
    let mut c = if sin_t >= 0.0 { pal.light } else { shade(pal.light, 0.78) };
    if chord < 0.10 {
        c = mixc(c, pal.dark, 0.75 * (1.0 - chord / 0.10));
    }
    if u > 0.88 {
        c = pal.dark;
    } else if u > 0.80 {
        c = pal.accent;
    }
    c
}

fn prop_fin_color(pal: &Palette, u: f32) -> [f32; 3] {
    if u < 0.30 {
        pal.primary
    } else if u < 0.38 {
        pal.accent
    } else if u > 0.93 {
        pal.accent
    } else {
        pal.dark
    }
}

fn jet_fuselage_color(pal: &Palette, cos_t: f32, sin_t: f32, z: f32) -> [f32; 3] {
    let navy = rgb(0x14253a);
    let cream = rgb(0xf3ead4);
    let gold = rgb(0xe9a13b);
    let mut c = pal.primary;
    let belly = clamp01((-cos_t - 0.05) / 0.75);
    c = mixc(c, navy, belly * 0.9);
    // Navy aft section (jetBodyMap rear block), strongest low.
    let rear = clamp01((z - 1.9) / 1.5);
    c = mixc(c, navy, rear * (0.35 + 0.5 * belly));
    if sin_t.abs() > 0.8 && z > -2.0 && z < 2.5 {
        let band_t = 1.0 - clamp01(cos_t.abs() / 0.30);
        c = mixc(c, cream, band_t * 0.9);
        let gold_t = clamp01(1.0 - ((cos_t + 0.38).abs() / 0.08));
        c = mixc(c, gold, gold_t * 0.8);
    }
    let top = clamp01(cos_t);
    c = mixc(c, [1.0, 1.0, 1.0], top * 0.08);
    c
}

fn jet_wing_color(pal: &Palette, u: f32, chord: f32, sin_t: f32) -> [f32; 3] {
    let navy = rgb(0x14253a);
    let cream = rgb(0xf3ead4);
    let trailing = rgb(0x7c1f1c);
    let mut c = pal.primary;
    c = mixc(c, trailing, chord * 0.55);
    if sin_t < 0.0 {
        c = shade(c, 0.8);
    }
    if u > 0.90 {
        c = navy;
    } else if u > 0.80 {
        c = cream;
    } else if u < 0.18 && chord < 0.18 {
        c = mixc(c, navy, 0.8);
    }
    c
}

fn jet_fin_color(pal: &Palette, u: f32) -> [f32; 3] {
    let navy = rgb(0x14253a);
    let cream = rgb(0xf3ead4);
    let gold = rgb(0xe9a13b);
    if u > 0.72 {
        navy
    } else if u > 0.62 {
        cream
    } else if u > 0.57 {
        gold
    } else {
        pal.primary
    }
}

// ---------------- GPU uploads ----------------

struct GpuMesh {
    vertex_buf: wgpu::Buffer,
    index_buf: wgpu::Buffer,
    index_count: u32,
}

fn buffer_from_f32s(device: &wgpu::Device, label: &'static str, data: &[f32], usage: wgpu::BufferUsages) -> wgpu::Buffer {
    let mut bytes = Vec::with_capacity(data.len() * 4);
    for v in data {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor { label: Some(label), contents: &bytes, usage })
}
fn buffer_from_u32s(device: &wgpu::Device, label: &'static str, data: &[u32]) -> wgpu::Buffer {
    let mut bytes = Vec::with_capacity(data.len() * 4);
    for v in data {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor { label: Some(label), contents: &bytes, usage: wgpu::BufferUsages::INDEX })
}
fn upload_vc_mesh(device: &wgpu::Device, label: &'static str, verts: &[f32], indices: &[u32]) -> GpuMesh {
    GpuMesh {
        vertex_buf: buffer_from_f32s(device, label, verts, wgpu::BufferUsages::VERTEX),
        index_buf: buffer_from_u32s(device, label, indices),
        index_count: indices.len() as u32,
    }
}
fn upload_uv_mesh(device: &wgpu::Device, label: &'static str, verts: &[f32], indices: &[u32]) -> GpuMesh {
    GpuMesh {
        vertex_buf: buffer_from_f32s(device, label, verts, wgpu::BufferUsages::VERTEX),
        index_buf: buffer_from_u32s(device, label, indices),
        index_count: indices.len() as u32,
    }
}

struct CraftMeshes {
    body: GpuMesh,
    prop_blades: Option<GpuMesh>,
    prop_disc: Option<GpuMesh>,
    burner: Option<GpuMesh>,
    nav: GpuMesh,
    beacon: GpuMesh,
}

/// Disc fan in the XY plane, centred on the origin (pos3 + uv2 per vertex).
fn disc_geometry(radius: f32) -> (Vec<f32>, Vec<u32>) {
    let segs = 48usize;
    let mut verts: Vec<f32> = vec![0.0, 0.0, 0.0, 0.5, 0.5];
    for j in 0..segs {
        let a = j as f32 / segs as f32 * TAU32;
        let (s, c) = a.sin_cos();
        let (x, y) = (radius * c, radius * s);
        verts.extend_from_slice(&[x, y, 0.0, x / (2.0 * radius) + 0.5, y / (2.0 * radius) + 0.5]);
    }
    let mut indices = Vec::new();
    for j in 0..segs {
        let a = 1 + j as u32;
        let b = 1 + ((j + 1) % segs) as u32;
        indices.extend_from_slice(&[0, a, b]);
    }
    (verts, indices)
}

/// Afterburner cone (base r=0.255 at z=0, apex z=2.3) + glowing throat disc.
fn burner_geometry() -> (Vec<f32>, Vec<u32>) {
    let segs = 16usize;
    let mut verts: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    // Cone rings with duplicated seam for uv.x wrap.
    for (z, rad) in [(0.0f32, 0.255f32), (2.3, 0.0)] {
        for j in 0..=segs {
            let a = j as f32 / segs as f32 * TAU32;
            let (s, c) = a.sin_cos();
            verts.extend_from_slice(&[rad * c, rad * s, z, j as f32 / segs as f32, z / 2.3]);
        }
    }
    let cols = (segs + 1) as u32;
    for j in 0..segs as u32 {
        let a = j;
        let b = j + cols;
        indices.extend_from_slice(&[a, b, a + 1, b, b + 1, a + 1]);
    }
    // Throat disc at local z=0.03, radius 0.19 (uv.y=0 -> brightest).
    let base = (verts.len() / 5) as u32;
    verts.extend_from_slice(&[0.0, 0.0, 0.03, 0.5, 0.0]);
    for j in 0..segs {
        let a = j as f32 / segs as f32 * TAU32;
        let (s, c) = a.sin_cos();
        verts.extend_from_slice(&[0.19 * c, 0.19 * s, 0.03, j as f32 / segs as f32, 0.0]);
    }
    for j in 0..segs {
        let a = base + 1 + j as u32;
        let b = base + 1 + ((j + 1) % segs) as u32;
        indices.extend_from_slice(&[base, a, b]);
    }
    (verts, indices)
}

/// Unit ground-shadow disc in the XZ plane (pos3 + uv2 per vertex,
/// uv centred 0.5, radius 1 at the rim). Rings at r=0.55 keep the
/// perspective-correct uv falloff smooth; the model matrix stretches
/// this circle into the span×length ellipse.
fn shadow_geometry() -> (Vec<f32>, Vec<u32>) {
    let segs = 40usize;
    let mut verts: Vec<f32> = vec![0.0, 0.0, 0.0, 0.5, 0.5];
    for rad in [0.55f32, 1.0] {
        for j in 0..segs {
            let a = j as f32 / segs as f32 * TAU32;
            let (s, c) = a.sin_cos();
            let (x, z) = (rad * c, rad * s);
            verts.extend_from_slice(&[x, 0.0, z, x * 0.5 + 0.5, z * 0.5 + 0.5]);
        }
    }
    let mut indices = Vec::new();
    for j in 0..segs {
        let a = 1 + j as u32;
        let b = 1 + ((j + 1) % segs) as u32;
        indices.extend_from_slice(&[0, b, a]);
        let a2 = 1 + segs as u32 + j as u32;
        let b2 = 1 + segs as u32 + ((j + 1) % segs) as u32;
        indices.extend_from_slice(&[a, b2, a2, a, b, b2]);
    }
    (verts, indices)
}

/// Cloned heightfield sampler for the ground shadow (same diagonal
/// interpolation as `World::height`, built from a clone of its heights
/// like `TerrainRenderer` does).
struct ShadowSampler {
    heights: Vec<f32>,
}
impl ShadowSampler {
    fn height(&self, x: f64, z: f64) -> f32 {
        let fx = (x + crate::world::HALF) / crate::world::CELL;
        let fz = (z + crate::world::HALF) / crate::world::CELL;
        let i = fx.floor() as i64;
        let j = fz.floor() as i64;
        let u = fx - i as f64;
        let v = fz - j as f64;
        let h = &self.heights;
        let gi = crate::world::grid_index;
        let b = h[gi(i + 1, j)] as f64;
        let c = h[gi(i, j + 1)] as f64;
        (if u + v <= 1.0 {
            (1.0 - u - v) * h[gi(i, j)] as f64 + u * b + v * c
        } else {
            (u + v - 1.0) * h[gi(i + 1, j + 1)] as f64 + (1.0 - u) * c + (1.0 - v) * b
        }) as f32
    }
}

/// Procedural prop-blur texture (CPU RGBA): radial blade wedges with
/// trailing sweep and rim fade, modelled on TS `spinnerMap`.
fn prop_disc_texture(device: &wgpu::Device, queue: &wgpu::Queue, blades: usize, label: &'static str) -> (wgpu::Texture, wgpu::TextureView) {
    const SIZE: u32 = 256;
    let mut data = vec![0u8; (SIZE * SIZE * 4) as usize];
    let wrap = |a: f32| a - TAU32 * ((a + PI32) / TAU32).floor();
    for y in 0..SIZE {
        for x in 0..SIZE {
            let dx = (x as f32 + 0.5) / SIZE as f32 * 2.0 - 1.0;
            let dy = (y as f32 + 0.5) / SIZE as f32 * 2.0 - 1.0;
            let r = (dx * dx + dy * dy).sqrt();
            let i = ((y * SIZE + x) * 4) as usize;
            if r > 1.0 {
                continue;
            }
            let ang = dy.atan2(dx);
            let mut wedge = 0.0f32;
            for k in 0..blades {
                let center = k as f32 * TAU32 / blades as f32 - PI32 / 2.0;
                let d = wrap(ang - center);
                let sigma = if d < 0.0 { 0.55 } else { 0.30 }; // trailing sweep wider
                let g = (-(d * d) / (sigma * sigma)).exp();
                wedge = wedge.max(g);
            }
            // Softened disc (TS spinnerMap accumulates many ~0.01-alpha
            // rects): wedge alpha roughly halved (0.85 -> 0.38, clamp
            // 0.92 -> 0.45), radial profile clearer at the hub and
            // stronger toward the tips, rim fade kept (TS destination-out
            // gradient over r 0.75..1.0), colour lightened from near-black
            // blue (24,41,55) to a grey-blue so it reads as blur, not a blob.
            let fade_r = 1.0 - smoothstepf(0.75, 1.0, r) * 0.85;
            let core = 0.30 + 0.70 * smoothstepf(0.08, 0.55, r);
            let edge = 1.0 - smoothstepf(0.92, 1.0, r);
            let alpha = ((wedge * 0.38) * fade_r * core + 0.02 * fade_r) * edge;
            let alpha = alpha.clamp(0.0, 0.45);
            let warm = smoothstepf(0.88, 1.0, r) * wedge * 0.35;
            let cr = mixf(96.0, 178.0, warm);
            let cg = mixf(112.0, 188.0, warm);
            let cb = mixf(128.0, 196.0, warm);
            data[i] = cr as u8;
            data[i + 1] = cg as u8;
            data[i + 2] = cb as u8;
            data[i + 3] = (alpha * 255.0) as u8;
        }
    }
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d { width: SIZE, height: SIZE, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8UnormSrgb,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(
        wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
        &data,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(SIZE * 4),
            rows_per_image: Some(SIZE),
        },
        wgpu::Extent3d { width: SIZE, height: SIZE, depth_or_array_layers: 1 },
    );
    let view = tex.create_view(&wgpu::TextureViewDescriptor::default());
    (tex, view)
}

// ---------------- per-craft liveries (CPU-painted, multiplied) ----------------
//
// 512x256 RGBA. Texture x = u around the fuselage (0/1 = belly seam,
// 0.25 = -X side, 0.5 = top, 0.75 = +X side); texture y = v along the
// length (0 = nose, 1 = tail). Data row 0 is uploaded first, so v=0 is
// the first row in memory. The base is WHITE (multiply-neutral) and the
// painted elements use the TS canvas colours (bodyMap / jetBodyMap);
// large bands are lightened toward white to compensate for the multiply
// over the already-painted vertex colours. Texel (0,0) is forced white
// so parts with uv=(0,0) (box/ball/rod detail) sample it unchanged.
// Wing/tailplane/fin/canopy patches sample compressed zones of the top
// strip (u 0.38..0.62): wing panel lines + root walkway there, canopy in
// the blank band v 0.52..0.58.

const LIVERY_W: usize = 512;
const LIVERY_H: usize = 256;

fn hx3(hex: u32) -> [u8; 3] {
    [((hex >> 16) & 0xff) as u8, ((hex >> 8) & 0xff) as u8, (hex & 0xff) as u8]
}
fn mix_white(c: [u8; 3], t: f32) -> [u8; 3] {
    [
        (c[0] as f32 + (255.0 - c[0] as f32) * t) as u8,
        (c[1] as f32 + (255.0 - c[1] as f32) * t) as u8,
        (c[2] as f32 + (255.0 - c[2] as f32) * t) as u8,
    ]
}
fn liv_px(data: &mut [u8], x: i32, y: i32, col: [u8; 3]) {
    if x >= 0 && y >= 0 && (x as usize) < LIVERY_W && (y as usize) < LIVERY_H {
        let i = ((y as usize) * LIVERY_W + x as usize) * 4;
        data[i] = col[0];
        data[i + 1] = col[1];
        data[i + 2] = col[2];
        data[i + 3] = 255;
    }
}
fn liv_rect_uv(data: &mut [u8], u0: f32, u1: f32, v0: f32, v1: f32, col: [u8; 3]) {
    let x0 = (u0 * LIVERY_W as f32).round().clamp(0.0, LIVERY_W as f32) as i32;
    let x1 = (u1 * LIVERY_W as f32).round().clamp(0.0, LIVERY_W as f32) as i32;
    let y0 = (v0 * LIVERY_H as f32).round().clamp(0.0, LIVERY_H as f32) as i32;
    let y1 = (v1 * LIVERY_H as f32).round().clamp(0.0, LIVERY_H as f32) as i32;
    for y in y0..y1 {
        for x in x0..x1 {
            liv_px(data, x, y, col);
        }
    }
}

/// Tiny 3x5 bitmap font (rows top-to-bottom) for the markings used here.
fn glyph3x5(ch: char) -> [[bool; 3]; 5] {
    let b = |s: &str| {
        let mut a = [[false; 3]; 5];
        for (r, line) in s.lines().enumerate() {
            for (c, ch2) in line.chars().enumerate() {
                a[r][c] = ch2 == '#';
            }
        }
        a
    };
    match ch {
        '0' => b("###\n#.#\n#.#\n#.#\n###"),
        '1' => b(".#.\n##.\n.#.\n.#.\n###"),
        '2' => b("###\n..#\n###\n#..\n###"),
        '3' => b("###\n..#\n###\n..#\n###"),
        '4' => b("#.#\n#.#\n###\n..#\n..#"),
        '5' => b("###\n#..\n###\n..#\n###"),
        '6' => b("###\n#..\n###\n#.#\n###"),
        '7' => b("###\n..#\n..#\n.#.\n.#."),
        '8' => b("###\n#.#\n###\n#.#\n###"),
        '9' => b("###\n#.#\n###\n..#\n###"),
        'E' => b("###\n#..\n##.\n#..\n###"),
        'J' => b("..#\n..#\n..#\n#.#\n.#."),
        'K' => b("#.#\n##.\n#..\n##.\n#.#"),
        'L' => b("#..\n#..\n#..\n#..\n###"),
        'N' => b("#.#\n###\n###\n#.#\n#.#"),
        'P' => b("##.\n#.#\n##.\n#..\n#.."),
        'R' => b("##.\n#.#\n##.\n#.#\n#.#"),
        'S' => b(".##\n#..\n.#.\n..#\n##."),
        'T' => b("###\n.#.\n.#.\n.#.\n.#."),
        'W' => b("#.#\n#.#\n#.#\n###\n#.#"),
        _ => b("...\n...\n...\n...\n..."),
    }
}

/// Draw text along the fuselage length (texture v). `plus_x` selects the
/// +X flank (u≈0.75 zone): reading runs toward the nose and glyph tops
/// toward the spine, so the run is unmirrored from that side; the -X
/// flank mirrors both axes. Glyph cells are anisotropically scaled
/// (col_px along v, row_px along u) to offset the texel aspect.
fn liv_text(data: &mut [u8], text: &str, u_center: f32, v_center: f32, col: [u8; 3], plus_x: bool, col_px: i32, row_px: i32) {
    let cu = (u_center * LIVERY_W as f32) as i32;
    let cv = (v_center * LIVERY_H as f32) as i32;
    let adv = 3 * col_px + col_px;
    let total = text.chars().count() as i32 * adv - col_px;
    for (ci, ch) in text.chars().enumerate() {
        let g = glyph3x5(ch);
        for row in 0..5i32 {
            for c in 0..3i32 {
                if !g[row as usize][c as usize] {
                    continue;
                }
                for du in 0..row_px {
                    for dv in 0..col_px {
                        let (px, py) = if plus_x {
                            (
                                cu - 5 * row_px / 2 + row * row_px + du,
                                cv + total / 2 - ci as i32 * adv - c * col_px - dv,
                            )
                        } else {
                            (
                                cu + 5 * row_px / 2 - row * row_px - du - 1,
                                cv - total / 2 + ci as i32 * adv + c * col_px + dv,
                            )
                        };
                        liv_px(data, px, py, col);
                    }
                }
            }
        }
    }
}

fn paint_prop_livery(accent: u32, dark: u32, reg: &str, name: &str, walkway: bool) -> Vec<u8> {
    let mut data = vec![255u8; LIVERY_W * LIVERY_H * 4];
    let accent = hx3(accent);
    let dark = hx3(dark);
    let line = mix_white(hx3(0x1e2937), 0.35);
    // Belly bands (wrapping the underside seam) and nose cowling band.
    let belly = mix_white(dark, 0.30);
    liv_rect_uv(&mut data, 0.0, 0.15, 0.03, 0.97, belly);
    liv_rect_uv(&mut data, 0.85, 1.0, 0.03, 0.97, belly);
    liv_rect_uv(&mut data, 0.0, 1.0, 0.0, 0.07, mix_white(dark, 0.35));
    // Cheatlines with the TS '#928777' pinline above them, tail flash.
    let cheat = mix_white(accent, 0.22);
    for &(u0, u1) in &[(0.195f32, 0.305f32), (0.695, 0.805)] {
        liv_rect_uv(&mut data, u0, u1, 0.07, 0.93, cheat);
        liv_rect_uv(&mut data, u0, u0 + 0.10, 0.93, 0.985, mix_white(accent, 0.10));
    }
    let pin = mix_white(hx3(0x928777), 0.15);
    liv_rect_uv(&mut data, 0.310, 0.322, 0.10, 0.90, pin);
    liv_rect_uv(&mut data, 0.678, 0.690, 0.10, 0.90, pin);
    // Wing-root walkway (TS Swift wingMap pad); hidden under the canopy
    // where the fuselage top samples the same zone.
    if walkway {
        liv_rect_uv(&mut data, 0.476, 0.524, 0.35, 0.46, mix_white(hx3(0x25333b), 0.10));
    }
    // Panel lines: frame stations across the wrap, longerons along it,
    // and spanwise lines inside the wing zone.
    for &vv in &[0.12f32, 0.24, 0.36, 0.48, 0.62, 0.74, 0.86] {
        liv_rect_uv(&mut data, 0.04, 0.96, vv, vv + 0.004, line);
    }
    for &uu in &[0.16f32, 0.34, 0.66, 0.84] {
        liv_rect_uv(&mut data, uu, uu + 0.003, 0.09, 0.91, line);
    }
    for &uu in &[0.44f32, 0.50, 0.56] {
        liv_rect_uv(&mut data, uu, uu + 0.003, 0.30, 0.50, line);
    }
    // Keep the canopy band blank white.
    liv_rect_uv(&mut data, 0.42, 0.58, 0.52, 0.58, [255, 255, 255]);
    // Registration aft, name forward, both flanks, above the cheatline.
    liv_text(&mut data, reg, 0.34, 0.64, dark, false, 2, 6);
    liv_text(&mut data, reg, 0.66, 0.64, dark, true, 2, 6);
    liv_text(&mut data, name, 0.34, 0.30, dark, false, 1, 4);
    liv_text(&mut data, name, 0.66, 0.30, dark, true, 1, 4);
    data[0] = 255;
    data[1] = 255;
    data[2] = 255;
    data[3] = 255;
    data
}

fn paint_jet_livery() -> Vec<u8> {
    let mut data = vec![255u8; LIVERY_W * LIVERY_H * 4];
    let navy = hx3(0x14253a);
    let cream = hx3(0xf3ead4);
    let gold = hx3(0xe9a13b);
    let line = mix_white(hx3(0x16202e), 0.30);
    // Navy belly + aft block + nose cap (TS jetBodyMap).
    let belly = mix_white(navy, 0.25);
    liv_rect_uv(&mut data, 0.0, 0.15, 0.05, 0.95, belly);
    liv_rect_uv(&mut data, 0.85, 1.0, 0.05, 0.95, belly);
    liv_rect_uv(&mut data, 0.0, 1.0, 0.82, 1.0, mix_white(navy, 0.45));
    liv_rect_uv(&mut data, 0.0, 1.0, 0.0, 0.06, mix_white(navy, 0.40));
    // Cream cheat band flanked by gold pinlines; gold tail flash blocks.
    for &(u0, u1) in &[(0.195f32, 0.305f32), (0.695, 0.805)] {
        liv_rect_uv(&mut data, u0, u1, 0.20, 0.80, mix_white(cream, 0.12));
        liv_rect_uv(&mut data, u0 - 0.010, u0, 0.20, 0.80, mix_white(gold, 0.10));
        liv_rect_uv(&mut data, u1, u1 + 0.010, 0.20, 0.80, mix_white(gold, 0.10));
        liv_rect_uv(&mut data, u0 + 0.005, u1 - 0.005, 0.86, 0.96, mix_white(gold, 0.15));
    }
    // Wing-root dark patch (under the canopy on the fuselage top).
    liv_rect_uv(&mut data, 0.478, 0.522, 0.40, 0.47, mix_white(navy, 0.15));
    // Panel lines + inspection-panel outlines on the flanks.
    for &vv in &[0.12f32, 0.24, 0.36, 0.48, 0.62, 0.74, 0.86] {
        liv_rect_uv(&mut data, 0.04, 0.96, vv, vv + 0.004, line);
    }
    for &uu in &[0.13f32, 0.37, 0.63, 0.87] {
        liv_rect_uv(&mut data, uu, uu + 0.003, 0.08, 0.92, line);
    }
    for &uu in &[0.44f32, 0.50, 0.56] {
        liv_rect_uv(&mut data, uu, uu + 0.003, 0.30, 0.50, line);
    }
    let insp = mix_white(hx3(0x16202e), 0.20);
    for &(uc, vc) in &[(0.25f32, 0.38f32), (0.75, 0.38), (0.25, 0.60), (0.75, 0.60)] {
        liv_rect_uv(&mut data, uc - 0.035, uc + 0.035, vc - 0.05, vc - 0.048, insp);
        liv_rect_uv(&mut data, uc - 0.035, uc + 0.035, vc + 0.048, vc + 0.05, insp);
        liv_rect_uv(&mut data, uc - 0.035, uc - 0.033, vc - 0.05, vc + 0.05, insp);
        liv_rect_uv(&mut data, uc + 0.033, uc + 0.035, vc - 0.05, vc + 0.05, insp);
    }
    liv_rect_uv(&mut data, 0.42, 0.58, 0.52, 0.58, [255, 255, 255]);
    // Navy titles on the cream cheat band (TS: cream on red — inverted
    // here so the multiply over the cream vertex band stays legible).
    liv_text(&mut data, "KESTREL", 0.25, 0.48, navy, false, 2, 5);
    liv_text(&mut data, "KESTREL", 0.75, 0.48, navy, true, 2, 5);
    liv_text(&mut data, "N2KJ", 0.25, 0.66, navy, false, 2, 5);
    liv_text(&mut data, "N2KJ", 0.75, 0.66, navy, true, 2, 5);
    data[0] = 255;
    data[1] = 255;
    data[2] = 255;
    data[3] = 255;
    data
}

fn livery_texture(device: &wgpu::Device, queue: &wgpu::Queue, craft: usize) -> (wgpu::Texture, wgpu::TextureView) {
    let (data, label) = match craft {
        0 => (paint_prop_livery(0xda602b, 0x162637, "N412SW", "SWIFT", true), "livery-swift"),
        1 => (paint_prop_livery(0xad3a24, 0x1c494a, "N730PT", "PETREL", false), "livery-petrel"),
        _ => (paint_jet_livery(), "livery-kestrel"),
    };
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d { width: LIVERY_W as u32, height: LIVERY_H as u32, depth_or_array_layers: 1 },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: wgpu::TextureFormat::Rgba8UnormSrgb,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(
        wgpu::TexelCopyTextureInfo { texture: &tex, mip_level: 0, origin: wgpu::Origin3d::ZERO, aspect: wgpu::TextureAspect::All },
        &data,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some((LIVERY_W * 4) as u32),
            rows_per_image: Some(LIVERY_H as u32),
        },
        wgpu::Extent3d { width: LIVERY_W as u32, height: LIVERY_H as u32, depth_or_array_layers: 1 },
    );
    let view = tex.create_view(&wgpu::TextureViewDescriptor::default());
    (tex, view)
}

// ---------------- per-craft geometry builders ----------------

fn build_prop_craft(device: &wgpu::Device, craft: usize) -> CraftMeshes {
    let petrel = craft == 1;
    let pal = palette_for(craft);
    let spec = &FLEET[craft];
    let span = spec.span as f32;
    let gear = spec.gear as f32;
    let navy = rgb(NAVY);
    let alloy = rgb(ALLOY);
    let rubber = rgb(RUBBER);
    let white = rgb(WHITE);

    let mut b = MeshBuilder::new();

    // Fuselage loft: [z, half-width, half-height, centre-y].
    let profile: &[[f32; 4]] = if petrel {
        &[
            [-3.23, 0.08, 0.08, 0.02], [-3.1, 0.35, 0.36, 0.02], [-2.81, 0.49, 0.49, 0.01],
            [-2.5, 0.5, 0.49, 0.01], [-1.3, 0.55, 0.54, 0.01], [-0.57, 0.61, 0.58, 0.01],
            [0.59, 0.6, 0.54, 0.01], [1.07, 0.53, 0.49, 0.025], [2.2, 0.36, 0.32, 0.125],
            [3.6, 0.165, 0.184, 0.25], [4.04, 0.098, 0.134, 0.29], [4.21, 0.006, 0.016, 0.29],
        ]
    } else {
        &[
            [-3.21, 0.05, 0.05, 0.0], [-3.07, 0.37, 0.36, 0.0], [-2.89, 0.44, 0.41, 0.002],
            [-2.55, 0.474, 0.46, -0.013], [-1.34, 0.565, 0.533, -0.03], [-0.81, 0.58, 0.557, -0.033],
            [0.22, 0.578, 0.564, -0.02], [0.97, 0.54, 0.517, 0.025], [1.51, 0.46, 0.434, 0.05],
            [2.82, 0.254, 0.267, 0.132], [3.64, 0.139, 0.16, 0.184], [4.12, 0.091, 0.095, 0.213],
            [4.24, 0.005, 0.01, 0.216],
        ]
    };
    {
        let rows = profile.len() - 1;
        let (z0, z1) = (profile[0][0], profile[profile.len() - 1][0]);
        let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
            let [z, rx, ry, yc] = profile[i];
            // Start the loop at the belly so the u seam sits underside.
            let t = PI32 + j as f32 * TAU32 / 48.0;
            let (s, c) = t.sin_cos();
            (
                [rx * s, yc + ry * c, z],
                prop_fuselage_color(&pal, c, s, z),
                [j as f32 / 48.0, (z - z0) / (z1 - z0)],
            )
        };
        patch_into(&mut b, rows, 48, true, &mut pt);
    }

    let mut nav = MeshBuilder::new();
    let mut beacon = MeshBuilder::new();

    for side in [-1.0f32, 1.0] {
        // Main wing + tailplane patches (exact TS airfoil-loft formulas).
        for tail in [false, true] {
            let sections: [f32; 11] = [0.0, 0.07, 0.15, 0.22, 0.61, 0.83, 0.925, 0.963, 0.982, 0.994, 1.0];
            let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
                let u = sections[i];
                let t = TAU32 * j as f32 / 32.0;
                let (s, c) = t.sin_cos();
                let chord = (1.0 - c) * 0.5;
                let r = if tail { 2.11 } else { span / 2.0 };
                let edge = (1.0 - clamp01((u - 0.935) / 0.066).powi(2)).max(0.0).sqrt();
                let span_c = (if tail {
                    mixf(1.17, 0.62, u)
                } else if petrel {
                    mixf(1.82, 1.37, u)
                } else {
                    mixf(2.14, 1.02, u)
                }) * edge;
                let z = (if tail {
                    3.21 + 0.55 * u
                } else if petrel {
                    -0.16 + 0.23 * u
                } else {
                    -0.22 + 0.35 * u
                }) + (chord - 0.5) * span_c;
                let y = (if tail {
                    (if petrel { 0.31 } else { 0.24 }) + u * 0.095
                } else if petrel {
                    0.93 + u * 0.081
                } else {
                    -0.249 + 0.32 * u
                }) + (0.56 - chord * 0.24) * s * span_c * (if tail { 0.11 } else { 0.145 })
                    + span_c * 0.012 * (chord * PI32).sin();
                // Planar uv compressed into the livery's clean top strip:
                // span across u 0.38..0.62 (root at centre), chord along v.
                let uv = [
                    0.5 + side * 0.12 * u,
                    if tail { 0.62 + 0.20 * (1.0 - chord) } else { 0.30 + 0.20 * (1.0 - chord) },
                ];
                ([u * side * r, y, z], prop_wing_color(&pal, u, chord, s), uv)
            };
            patch_into(&mut b, sections.len() - 1, 32, side < 0.0, &mut pt);
        }
        // Fin.
        let fin_h = if petrel { 1.58 } else { 1.48 };
        let fin_us: [f32; 6] = [0.0, 0.11, 0.22, 0.88, 0.976, 1.0];
        let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
            let u = fin_us[i];
            let c = j as f32 / 16.0;
            let leading = 2.02 + 1.07 * u.sqrt() + 0.42 * u;
            let trailing = 4.01 + 0.21 * u - 0.045 * u.powi(7);
            let y = 0.235 + u * fin_h - (if u == 1.0 { 0.065 * (1.0 - c).powi(4) } else { 0.0 });
            let x = side * (0.004 + (c * PI32).sin().powf(0.64) * (0.098 - 0.069 * u));
            ([x, y, mixf(leading, trailing, c)], prop_fin_color(&pal, u), [0.44 + 0.12 * c, 0.84 + 0.14 * u])
        };
        patch_into(&mut b, 5, 16, side > 0.0, &mut pt);

        // Main gear: struts, tyre, hub (TS bits).
        let gx = side * if petrel { 1.14 } else { 1.01 };
        let gy = -gear + if petrel { 0.295 } else { 0.216 };
        let gz = if petrel { 0.32 } else { 0.26 };
        let wr = if petrel { 0.295 } else { 0.216 };
        b.add_rod(navy, [side * 0.32, -0.255, 0.01], [gx, gy, gz], 0.072, 0.047, 7);
        b.add_rod(alloy, [gx * 0.94, gy + 0.12, gz], [gx, gy, gz], 0.057, 0.057, 7);
        b.add_rod(rubber, [gx - 0.096, gy, gz], [gx + 0.096, gy, gz], wr, wr, 22);
        b.add_rod(rgb(0x66717d), [gx - 0.1, gy, gz], [gx + 0.1, gy, gz], wr * 0.56, wr * 0.56, 20);
        b.add_rod(white, [gx - 0.107, gy, gz], [gx + 0.107, gy, gz], wr * 0.31, wr * 0.31, 18);
        if !petrel {
            b.add_ball(pal.primary, [gx, gy + 0.073, gz + 0.031], [0.156, 0.176, 0.427], 12);
            b.add_ball(navy, [gx, gy + 0.051, gz + 0.028], [0.16, 0.065, 0.44], 12);
        } else {
            b.add_rod(white, [side * 0.49, -0.34, -0.23], [side * 3.52, 0.914, -0.58], 0.045, 0.045, 7);
            b.add_rod(white, [side * 0.49, -0.34, -0.23], [side * 3.52, 0.914, 0.35], 0.042, 0.042, 7);
            b.add_rod(navy, [side * 1.82, 0.23, -0.35], [side * 1.82, 0.94, -0.35], 0.022, 0.022, 7);
        }
        for k in 0..4 {
            let kf = k as f32;
            b.add_rod(
                rubber,
                [side * (0.478 + kf * 0.007), 0.04, -2.54 + kf * 0.105],
                [side * (0.46 + kf * 0.007), -0.168, -2.57 + kf * 0.105],
                0.026, 0.026, 7,
            );
        }
        b.add_rod(rgb(0x464347), [side * 0.316, -0.363, -2.2], [side * 0.328, -0.517, -1.82], 0.065, 0.065, 7);
        b.add_ball(rgb(0x1b2a38), [side * 0.245, -0.082, -2.994], [0.151, 0.089, 0.044], 12);
        b.add_ball(
            rgb(0xe2f2ed),
            [side * 2.58, if petrel { 0.968 } else { -0.084 }, if petrel { -0.86 } else { -0.89 }],
            [0.129, 0.054, 0.057],
            12,
        );
        b.add_rod(rgb(0x213744), [side * 0.518, 0.16, -0.81], [side * 0.54, 0.21, 0.66], 0.045, 0.045, 7);

        // Steady nav light + blinking beacon (separate meshes).
        let nav_pos = [
            side * (span / 2.0 - 0.052),
            if petrel { 1.0 } else { 0.065 },
            if petrel { 0.027 } else { 0.09 },
        ];
        let nav_col = if side < 0.0 { rgb(0xff3834) } else { rgb(0x45ff82) };
        nav.add_ball(nav_col, nav_pos, [0.043, 0.043, 0.043], 7);
        let mut bp = nav_pos;
        bp[2] += 0.139;
        beacon.add_ball(rgb(0xfffee6), bp, [0.065, 0.065, 0.065], 8);

        // Fixed trailing-edge tab (static in M2; TS animates with roll).
        let tab_c = [
            side * span * 0.34,
            if petrel { 0.986 } else { -0.03 },
            if petrel { 0.772 } else { 0.68 },
        ];
        b.add_box_c(
            pal.primary,
            tab_c,
            [if petrel { 2.01 } else { 1.77 }, 0.039, 0.255],
        );
        let _ = side; // tab rotation omitted (fixed, M2)
    }

    // Nose gear, aerial, tail light, cowling/spinner backplate.
    b.add_rod(alloy, [0.0, -0.36, -1.83], [0.0, -gear + 0.186, -1.96], 0.047, 0.047, 7);
    b.add_rod(navy, [0.0, -0.36, -1.835], [0.0, -0.8, -1.9], 0.069, 0.069, 7);
    b.add_rod(rubber, [-0.075, -gear + 0.181, -1.96], [0.075, -gear + 0.181, -1.96], 0.181, 0.181, 18);
    b.add_rod(white, [-0.08, -gear + 0.181, -1.96], [0.08, -gear + 0.181, -1.96], 0.084, 0.084, 7);
    b.add_ball(pal.primary, [0.0, -gear + 0.256, -1.95], [0.123, 0.136, 0.292], 12);
    b.add_rod(rgb(0x374752), [0.0, 0.353, 1.94], [0.0, 0.85, 2.11], 0.019, 0.008, 7);
    b.add_ball(rgb(0xcc3021), [0.0, if petrel { 1.84 } else { 1.733 }, 3.91], [0.041, 0.049, 0.064], 12);
    b.add_rod(navy, [0.0, 0.0, -3.142], [0.0, 0.0, -3.04], 0.287, 0.334, 30);
    b.add_ball(rgb(0x667785), [0.0, 0.0, -3.244], [0.289, 0.289, 0.398], 21);
    b.add_rod(rgb(0xb2b8ba), [0.0, 0.0, -3.251], [0.0, 0.0, -3.218], 0.292, 0.292, 32);

    // Canopy loft (opaque dark glass in M2) + frame bands and sills.
    let ring: &[[f32; 3]] = if petrel {
        &[
            [-1.21, 0.477, 0.104], [-0.662, 0.536, 0.787], [0.704, 0.534, 0.802], [1.25, 0.476, 0.235],
        ]
    } else {
        &[
            [-1.41, 0.42, 0.119], [-1.28, 0.484, 0.298], [-0.887, 0.53, 0.628], [-0.432, 0.555, 0.788],
            [0.05, 0.573, 0.851], [0.48, 0.542, 0.818], [0.931, 0.498, 0.671], [1.292, 0.416, 0.436],
            [1.657, 0.311, 0.195],
        ]
    };
    let canopy_col = rgb(0x182f45);
    {
        let expo = if petrel { 0.45 } else { 0.78 };
        let rows = ring.len() - 1;
        let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
            let [z, x, h] = ring[i];
            let t = j as f32 * PI32 / 26.0;
            let (s, c) = t.sin_cos();
            let px = x * c.signum() * c.abs().powf(expo);
            let py = 0.2 + h * s.max(0.0).powf(expo);
            // Across the dome, along its length — compressed into the
            // livery's blank white band so the glass stays untinted.
            ([px, py, z], canopy_col, [0.44 + 0.12 * (j as f32 / 26.0), 0.53 + 0.04 * (i as f32 / rows as f32)])
        };
        patch_into(&mut b, rows, 26, false, &mut pt);
    }
    let band_idx: [usize; 2] = if petrel { [1, 2] } else { [2, 6] };
    for &bi in &band_idx {
        let [z, x, h] = ring[bi];
        add_band(&mut b, navy, z, 0.2, x + 0.009, h + 0.023, 0.028);
    }
    for side in [-1.0f32, 1.0] {
        for j in 1..ring.len() {
            let [z, x] = [ring[j][0], ring[j][1]];
            let [z0, x0] = [ring[j - 1][0], ring[j - 1][1]];
            b.add_rod(pal.primary, [side * x0, 0.208, z0], [side * x, 0.208, z], 0.033, 0.033, 7);
        }
        if petrel {
            b.add_rod(navy, [side * 0.466, 0.32, -1.23], [side * 0.502, 0.97, -0.639], 0.043, 0.043, 7);
        }
    }

    // Prop blades (built around the prop origin; pitch RotY 0.44 per blade).
    let nblades = if petrel { 2 } else { 3 };
    let mut blades = MeshBuilder::new();
    for i in 0..nblades {
        blades.transform = mat_mul(
            &mat_rot_z(i as f32 * TAU32 / nblades as f32),
            &mat_rot_y(0.44),
        );
        blades.add_ball(navy, [0.0, 0.574, 0.0], [0.073, 0.512, 0.025], 12);
        blades.add_box_c(white, [0.0, 1.019, 0.0], [0.085, 0.04, 0.034]);
        blades.add_box_c(pal.primary, [0.0, 0.956, 0.0], [0.119, 0.055, 0.034]);
    }
    blades.transform = mat_identity();

    let (body_v, body_i) = b.finish_into();
    let (blade_v, blade_i) = blades.finish_into();
    let (nav_v, nav_i) = nav.finish_into();
    let (beacon_v, beacon_i) = beacon.finish_into();
    let (disc_v, disc_i) = disc_geometry(1.135);
    CraftMeshes {
        body: upload_vc_mesh(device, "swift-petrel-body", &body_v, &body_i),
        prop_blades: Some(upload_vc_mesh(device, "prop-blades", &blade_v, &blade_i)),
        prop_disc: Some(upload_uv_mesh(device, "prop-disc", &disc_v, &disc_i)),
        burner: None,
        nav: upload_vc_mesh(device, "nav-lights", &nav_v, &nav_i),
        beacon: upload_vc_mesh(device, "nav-beacon", &beacon_v, &beacon_i),
    }
}

fn build_jet_craft(device: &wgpu::Device) -> CraftMeshes {
    let pal = palette_for(2);
    let spec = &FLEET[2];
    let span = spec.span as f32;
    let gear = spec.gear as f32;
    let r_span = span / 2.0;
    let navy_j = rgb(0x14253a);
    let alloy = rgb(ALLOY);
    let rubber = rgb(RUBBER);

    let mut b = MeshBuilder::new();

    // Fuselage stations: [z, half-width, half-height, centre-y].
    let profile: [[f32; 4]; 14] = [
        [-4.45, 0.015, 0.015, 0.02], [-4.2, 0.09, 0.08, 0.02], [-3.7, 0.2, 0.17, 0.01],
        [-3.1, 0.31, 0.27, 0.0], [-2.45, 0.4, 0.36, 0.0], [-1.75, 0.46, 0.43, 0.01],
        [-0.95, 0.5, 0.48, 0.02], [-0.1, 0.53, 0.5, 0.02], [0.9, 0.54, 0.48, 0.02],
        [1.9, 0.5, 0.42, 0.03], [2.9, 0.4, 0.34, 0.05], [3.7, 0.3, 0.27, 0.07],
        [4.25, 0.235, 0.23, 0.08], [4.36, 0.19, 0.19, 0.08],
    ];
    {
        let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
            let [z, rx, ry, yc] = profile[i];
            // Start the loop at the belly so the u seam sits underside.
            let t = PI32 + j as f32 * TAU32 / 40.0;
            let (s, c) = t.sin_cos();
            (
                [rx * s, yc + ry * c, z],
                jet_fuselage_color(&pal, c, s, z),
                [j as f32 / 40.0, (z + 4.45) / 8.81],
            )
        };
        patch_into(&mut b, profile.len() - 1, 40, true, &mut pt);
    }

    let mut nav = MeshBuilder::new();
    let mut beacon = MeshBuilder::new();

    for side in [-1.0f32, 1.0] {
        // Main wing.
        let wing_sections: [f32; 9] = [0.0, 0.08, 0.2, 0.45, 0.7, 0.88, 0.95, 0.985, 1.0];
        {
            let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
                let u = wing_sections[i];
                let t = TAU32 * j as f32 / 24.0;
                let (s, c) = t.sin_cos();
                let chord = (1.0 - c) * 0.5;
                let edge = (1.0 - clamp01((u - 0.93) / 0.07).powi(2)).max(0.0).sqrt();
                let chord_c = mixf(3.5, 1.05, u) * edge;
                let p = [
                    u * side * r_span,
                    -0.02 + u * 0.1 + (0.56 - chord * 0.24) * s * chord_c * 0.1 + chord_c * 0.01 * (chord * PI32).sin(),
                    mixf(1.05, 2.35, u) + (chord - 0.5) * chord_c,
                ];
                (p, jet_wing_color(&pal, u, chord, s), [0.5 + side * 0.12 * u, 0.30 + 0.20 * (1.0 - chord)])
            };
            patch_into(&mut b, wing_sections.len() - 1, 24, side < 0.0, &mut pt);
        }
        // Tailplane.
        let tail_sections: [f32; 6] = [0.0, 0.2, 0.5, 0.8, 0.95, 1.0];
        {
            let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
                let u = tail_sections[i];
                let t = TAU32 * j as f32 / 24.0;
                let (s, c) = t.sin_cos();
                let chord = (1.0 - c) * 0.5;
                let edge = (1.0 - clamp01((u - 0.9) / 0.1).powi(2)).max(0.0).sqrt();
                let chord_c = mixf(1.7, 0.6, u) * edge;
                let p = [
                    u * side * 2.15,
                    0.1 + u * 0.08 + (0.56 - chord * 0.24) * s * chord_c * 0.09,
                    mixf(3.3, 3.95, u) + (chord - 0.5) * chord_c,
                ];
                (p, jet_wing_color(&pal, u, chord, s), [0.5 + side * 0.12 * u, 0.62 + 0.20 * (1.0 - chord)])
            };
            patch_into(&mut b, tail_sections.len() - 1, 24, side < 0.0, &mut pt);
        }
        // Fin.
        let fin_us: [f32; 6] = [0.0, 0.11, 0.22, 0.88, 0.976, 1.0];
        {
            let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
                let u = fin_us[i];
                let c = j as f32 / 16.0;
                let leading = 2.35 + 1.15 * u.sqrt() + 0.32 * u;
                let trailing = 4.25 + 0.12 * u - 0.05 * u.powi(7);
                let y = 0.3 + u * 1.55 - (if u == 1.0 { 0.065 * (1.0 - c).powi(4) } else { 0.0 });
                let x = side * (0.004 + (c * PI32).sin().powf(0.64) * (0.085 - 0.06 * u));
                ([x, y, mixf(leading, trailing, c)], jet_fin_color(&pal, u), [0.44 + 0.12 * c, 0.84 + 0.14 * u])
            };
            patch_into(&mut b, 5, 16, side > 0.0, &mut pt);
        }
        // Fixed elevon.
        b.add_box_c(shade(pal.primary, 0.8), [side * 2.6, 0.09, 2.62], [1.35, 0.035, 0.2]);

        // Side intakes with alloy lips.
        b.add_box(NAVY, [side * 0.565, 0.02, 0.35], [0.16, 0.36, 1.55]);
        b.add_box(0x0b1016, [side * 0.575, 0.02, -0.42], [0.125, 0.29, 0.06]);
        b.add_rod(alloy, [side * 0.5, 0.2, -0.44], [side * 0.63, 0.2, -0.44], 0.02, 0.02, 7);
        b.add_rod(alloy, [side * 0.63, 0.2, -0.44], [side * 0.63, -0.16, -0.44], 0.02, 0.02, 7);
        b.add_rod(alloy, [side * 0.5, -0.16, -0.44], [side * 0.63, -0.16, -0.44], 0.02, 0.02, 7);
        b.add_rod(alloy, [side * 0.5, -0.16, -0.44], [side * 0.5, 0.2, -0.44], 0.02, 0.02, 7);

        // Main gear.
        let gx = side * 0.98;
        let gy = -gear + 0.2;
        b.add_rod(alloy, [side * 0.38, -0.3, 0.8], [gx, gy, 0.95], 0.06, 0.045, 7);
        b.add_rod(rubber, [gx - 0.09, gy, 0.95], [gx + 0.09, gy, 0.95], 0.2, 0.2, 18);
        b.add_rod(rgb(0xc9d2d6), [gx - 0.095, gy, 0.95], [gx + 0.095, gy, 0.95], 0.1, 0.1, 14);

        // Nav lights.
        let nav_col = if side < 0.0 { rgb(0xff3834) } else { rgb(0x45ff82) };
        nav.add_ball(nav_col, [side * (r_span - 0.09), 0.085, 2.32], [0.045, 0.045, 0.045], 7);
    }

    // Jet pipe, nose gear, pitot, ventral antenna.
    b.add_rod(rgb(0x2a3238), [0.0, 0.08, 3.9], [0.0, 0.08, 4.44], 0.3, 0.25, 24);
    b.add_rod(alloy, [0.0, 0.08, 4.34], [0.0, 0.08, 4.45], 0.275, 0.26, 24);
    b.add_rod(rgb(0x0a0e13), [0.0, 0.08, 4.3], [0.0, 0.08, 4.34], 0.225, 0.225, 20);
    b.add_rod(alloy, [0.0, -0.3, -2.9], [0.0, -gear + 0.16, -3.04], 0.05, 0.038, 7);
    b.add_rod(rubber, [-0.065, -gear + 0.16, -3.04], [0.065, -gear + 0.16, -3.04], 0.16, 0.16, 16);
    b.add_rod(rgb(0xc9d2d6), [-0.07, -gear + 0.16, -3.04], [0.07, -gear + 0.16, -3.04], 0.085, 0.085, 14);
    b.add_rod(alloy, [0.0, 0.02, -4.3], [0.0, 0.02, -4.78], 0.014, 0.005, 7);
    b.add_box(NAVY, [0.0, -0.46, 1.2], [0.03, 0.16, 0.5]);

    // Canopy bubble + frames + spine fairing.
    let ring: [[f32; 3]; 7] = [
        [-2.1, 0.18, 0.1], [-1.85, 0.29, 0.34], [-1.45, 0.35, 0.46], [-0.95, 0.36, 0.5],
        [-0.5, 0.33, 0.45], [-0.12, 0.26, 0.31], [0.12, 0.18, 0.15],
    ];
    let canopy_col = rgb(0x182f45);
    {
        let mut pt = |i: usize, j: usize| -> ([f32; 3], [f32; 3], [f32; 2]) {
            let [z, x, h] = ring[i];
            let t = j as f32 * PI32 / 24.0;
            let (s, c) = t.sin_cos();
            let px = x * c.signum() * c.abs().powf(0.6);
            let py = 0.2 + h * s.max(0.0).powf(0.6);
            ([px, py, z], canopy_col, [0.44 + 0.12 * (j as f32 / 24.0), 0.53 + 0.04 * (i as f32 / (ring.len() - 1) as f32)])
        };
        patch_into(&mut b, ring.len() - 1, 24, false, &mut pt);
    }
    for &bi in &[1usize, 5] {
        let [z, x, h] = ring[bi];
        add_band(&mut b, navy_j, z, 0.2, x + 0.011, h + 0.025, 0.027);
    }
    for side in [-1.0f32, 1.0] {
        for j in 1..ring.len() {
            b.add_rod(
                pal.primary,
                [side * ring[j - 1][1], 0.206, ring[j - 1][0]],
                [side * ring[j][1], 0.206, ring[j][0]],
                0.028, 0.028, 7,
            );
        }
    }
    b.add_ball(pal.primary, [0.0, 0.3, 0.32], [0.22, 0.2, 0.5], 12);

    beacon.add_ball(rgb(0xfffee6), [0.0, 1.9, 4.05], [0.06, 0.06, 0.06], 8);

    let (body_v, body_i) = b.finish_into();
    let (nav_v, nav_i) = nav.finish_into();
    let (beacon_v, beacon_i) = beacon.finish_into();
    let (burner_v, burner_i) = burner_geometry();
    CraftMeshes {
        body: upload_vc_mesh(device, "kestrel-body", &body_v, &body_i),
        prop_blades: None,
        prop_disc: None,
        burner: Some(upload_uv_mesh(device, "afterburner", &burner_v, &burner_i)),
        nav: upload_vc_mesh(device, "jet-nav", &nav_v, &nav_i),
        beacon: upload_vc_mesh(device, "jet-beacon", &beacon_v, &beacon_i),
    }
}

// ---------------- renderer ----------------

pub struct AircraftRenderer {
    queue: wgpu::Queue,
    uniform_buf: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    livery_bind_groups: Vec<wgpu::BindGroup>,
    _livery_textures: Vec<wgpu::Texture>,
    gold: f32,
    disc_bind_groups: Vec<Option<wgpu::BindGroup>>,
    _disc_textures: Vec<wgpu::Texture>,
    opaque_pipe: wgpu::RenderPipeline,
    opaque_nd_pipe: wgpu::RenderPipeline,
    disc_pipe: wgpu::RenderPipeline,
    disc_nd_pipe: wgpu::RenderPipeline,
    burner_pipe: wgpu::RenderPipeline,
    burner_nd_pipe: wgpu::RenderPipeline,
    shadow_pipe: wgpu::RenderPipeline,
    shadow_nd_pipe: wgpu::RenderPipeline,
    shadow_mesh: GpuMesh,
    shadow_sampler: Option<ShadowSampler>,
    shadow_manual: Option<(f32, [f32; 3], f32)>,
    nav_pipe: wgpu::RenderPipeline,
    nav_nd_pipe: wgpu::RenderPipeline,
    crafts: Vec<CraftMeshes>,
    _depth_tex: Option<wgpu::Texture>,
    depth_view: Option<wgpu::TextureView>,
    depth_size: (u32, u32),
}

fn make_pipeline(
    device: &wgpu::Device,
    shader: &wgpu::ShaderModule,
    label: &'static str,
    vs: &'static str,
    fs: &'static str,
    layout: &wgpu::PipelineLayout,
    buffers: &[wgpu::VertexBufferLayout],
    blend: Option<wgpu::BlendState>,
    depth_write: bool,
    with_depth: bool,
    format: wgpu::TextureFormat,
) -> wgpu::RenderPipeline {
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(label),
        layout: Some(layout),
        vertex: wgpu::VertexState {
            module: shader,
            entry_point: Some(vs),
            compilation_options: Default::default(),
            buffers,
        },
        fragment: Some(wgpu::FragmentState {
            module: shader,
            entry_point: Some(fs),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend,
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        primitive: wgpu::PrimitiveState { cull_mode: None, ..Default::default() },
        depth_stencil: if with_depth {
            Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: depth_write,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            })
        } else {
            None
        },
        multisample: wgpu::MultisampleState::default(),
        cache: None,
        multiview: None,
    })
}

fn draw_mesh(
    pass: &mut wgpu::RenderPass<'_>,
    pipe: &wgpu::RenderPipeline,
    group: &wgpu::BindGroup,
    slot: u32,
    mesh: &GpuMesh,
    livery: Option<&wgpu::BindGroup>,
) {
    if mesh.index_count == 0 {
        return;
    }
    pass.set_pipeline(pipe);
    pass.set_bind_group(0, group, &[slot * SLOT_SIZE]);
    if let Some(livery) = livery {
        pass.set_bind_group(1, livery, &[]);
    }
    pass.set_vertex_buffer(0, mesh.vertex_buf.slice(..));
    pass.set_index_buffer(mesh.index_buf.slice(..), wgpu::IndexFormat::Uint32);
    pass.draw_indexed(0..mesh.index_count, 0, 0..1);
}

fn view_proj_for(cam: &Camera) -> Mat4 {
    let (sy, cy) = cam.yaw.sin_cos();
    let (sp, cp) = cam.pitch.sin_cos();
    let fwd = [sy * cp, sp, -cy * cp];
    let right0 = [cy, 0.0, sy];
    let up0 = vcross(right0, fwd);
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
    let f = 1.0 / (0.5 * fov_rad).tan();
    let proj: Mat4 = [
        [f / aspect, 0.0, 0.0, 0.0],
        [0.0, f, 0.0, 0.0],
        [0.0, 0.0, FAR / (NEAR - FAR), NEAR * FAR / (NEAR - FAR)],
        [0.0, 0.0, -1.0, 0.0],
    ];
    let view_m: Mat4 = [
        [right[0], right[1], right[2], 0.0],
        [up[0], up[1], up[2], 0.0],
        [-fwd[0], -fwd[1], -fwd[2], 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    mat_mul(&proj, &view_m)
}

fn put_f32(buf: &mut [u8], offset: usize, v: f32) {
    buf[offset..offset + 4].copy_from_slice(&v.to_le_bytes());
}
fn put_vec4(buf: &mut [u8], offset: usize, v: [f32; 4]) {
    for (i, x) in v.iter().enumerate() {
        put_f32(buf, offset + i * 4, *x);
    }
}
fn put_mat4x4(buf: &mut [u8], offset: usize, m: &Mat4) {
    for c in 0..4 {
        for r in 0..4 {
            put_f32(buf, offset + (c * 4 + r) * 4, m[r][c]);
        }
    }
}

impl AircraftRenderer {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("aircraft"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        let disc_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("prop-disc"),
            source: wgpu::ShaderSource::Wgsl(DISC_SHADER.into()),
        });

        let uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("aircraft-uniforms"),
            size: SLOT_SIZE as u64 * NUM_SLOTS as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let min_size = std::num::NonZeroU64::new(UNIFORM_BYTES as u64);
        let uniform_entry = wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: true,
                min_binding_size: min_size,
            },
            count: None,
        };
        let bind_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("aircraft-uniforms-layout"),
            entries: &[uniform_entry.clone()],
        });
        let disc_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("prop-disc-layout"),
            entries: &[
                uniform_entry,
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("aircraft-uniforms-bg"),
            layout: &bind_layout,
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &uniform_buf, offset: 0, size: std::num::NonZeroU64::new(UNIFORM_BYTES as u64) }) }],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("aircraft-pipeline-layout"),
            bind_group_layouts: &[&bind_layout],
            push_constant_ranges: &[],
        });
        let disc_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("prop-disc-pipeline-layout"),
            bind_group_layouts: &[&disc_layout],
            push_constant_ranges: &[],
        });
        let livery_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("livery-layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let vc_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("aircraft-vc-pipeline-layout"),
            bind_group_layouts: &[&bind_layout, &livery_layout],
            push_constant_ranges: &[],
        });

        // Craft geometry (Swift, Petrel, Kestrel) + blur-disc textures.
        let crafts = vec![
            build_prop_craft(device, 0),
            build_prop_craft(device, 1),
            build_jet_craft(device),
        ];
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("prop-disc-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Nearest,
            lod_min_clamp: 0.0,
            lod_max_clamp: 0.0,
            compare: None,
            anisotropy_clamp: 1,
            border_color: None,
        });
        let mut disc_textures: Vec<wgpu::Texture> = Vec::new();
        let mut disc_bind_groups: Vec<Option<wgpu::BindGroup>> = vec![None, None, None];
        for craft in 0..2usize {
            let blades = if craft == 1 { 2 } else { 3 };
            let (tex, view) = prop_disc_texture(device, queue, blades, "prop-blur");
            let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("prop-disc-bg"),
                layout: &disc_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding { buffer: &uniform_buf, offset: 0, size: std::num::NonZeroU64::new(UNIFORM_BYTES as u64) }) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::TextureView(&view) },
                    wgpu::BindGroupEntry { binding: 2, resource: wgpu::BindingResource::Sampler(&sampler) },
                ],
            });
            disc_bind_groups[craft] = Some(bg);
            disc_textures.push(tex);
        }

        // Per-craft livery textures + bind groups (group 1 on the opaque
        // and nav pipelines); selected by craft index at render time.
        let livery_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("livery-sampler"),
            address_mode_u: wgpu::AddressMode::Repeat,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Nearest,
            lod_min_clamp: 0.0,
            lod_max_clamp: 0.0,
            compare: None,
            anisotropy_clamp: 1,
            border_color: None,
        });
        let mut livery_textures: Vec<wgpu::Texture> = Vec::new();
        let mut livery_bind_groups: Vec<wgpu::BindGroup> = Vec::new();
        for craft in 0..3usize {
            let (tex, view) = livery_texture(device, queue, craft);
            let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("livery-bg"),
                layout: &livery_layout,
                entries: &[
                    wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&view) },
                    wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&livery_sampler) },
                ],
            });
            livery_bind_groups.push(bg);
            livery_textures.push(tex);
        }

        let vc_layout = wgpu::VertexBufferLayout {
            array_stride: 44,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 36, shader_location: 3, format: wgpu::VertexFormat::Float32x2 },
            ],
        };
        let uv_layout = wgpu::VertexBufferLayout {
            array_stride: 20,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x2 },
            ],
        };
        let alpha_blend = wgpu::BlendState {
            color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::SrcAlpha, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
            alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha, operation: wgpu::BlendOperation::Add },
        };
        let additive_blend = wgpu::BlendState {
            color: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::One, operation: wgpu::BlendOperation::Add },
            alpha: wgpu::BlendComponent { src_factor: wgpu::BlendFactor::One, dst_factor: wgpu::BlendFactor::One, operation: wgpu::BlendOperation::Add },
        };

        let mk = |label: &'static str, vs: &'static str, fs: &'static str, sh: &wgpu::ShaderModule, layout: &wgpu::PipelineLayout, buffers: &[wgpu::VertexBufferLayout], blend: Option<wgpu::BlendState>, write: bool, with_depth: bool| {
            make_pipeline(device, sh, label, vs, fs, layout, buffers, blend, write, with_depth, format)
        };
        let opaque_pipe = mk("aircraft-opaque", "opaque_vs", "opaque_fs", &shader, &vc_pipeline_layout, &[vc_layout.clone()], None, true, true);
        let opaque_nd_pipe = mk("aircraft-opaque-nd", "opaque_vs", "opaque_fs", &shader, &vc_pipeline_layout, &[vc_layout.clone()], None, true, false);
        let nav_pipe = mk("aircraft-nav", "opaque_vs", "nav_fs", &shader, &vc_pipeline_layout, &[vc_layout.clone()], None, true, true);
        let nav_nd_pipe = mk("aircraft-nav-nd", "opaque_vs", "nav_fs", &shader, &vc_pipeline_layout, &[vc_layout], None, true, false);
        let disc_pipe = mk("prop-disc-pipe", "disc_vs", "disc_fs", &disc_shader, &disc_pipeline_layout, &[uv_layout.clone()], Some(alpha_blend), false, true);
        let disc_nd_pipe = mk("prop-disc-pipe-nd", "disc_vs", "disc_fs", &disc_shader, &disc_pipeline_layout, &[uv_layout.clone()], Some(alpha_blend), false, false);
        let burner_pipe = mk("afterburner", "burner_vs", "burner_fs", &shader, &pipeline_layout, &[uv_layout.clone()], Some(additive_blend), false, true);
        let shadow_pipe = mk("ground-shadow", "disc_vs", "shadow_fs", &shader, &pipeline_layout, &[uv_layout.clone()], Some(alpha_blend), false, true);
        let shadow_nd_pipe = mk("ground-shadow-nd", "disc_vs", "shadow_fs", &shader, &pipeline_layout, &[uv_layout.clone()], Some(alpha_blend), false, false);
        let burner_nd_pipe = mk("afterburner-nd", "burner_vs", "burner_fs", &shader, &pipeline_layout, &[uv_layout], Some(additive_blend), false, false);
        let (shadow_v, shadow_i) = shadow_geometry();

        Self {
            queue: queue.clone(),
            uniform_buf,
            bind_group,
            livery_bind_groups,
            _livery_textures: livery_textures,
            gold: GOLD,
            disc_bind_groups,
            _disc_textures: disc_textures,
            opaque_pipe,
            opaque_nd_pipe,
            disc_pipe,
            disc_nd_pipe,
            burner_pipe,
            burner_nd_pipe,
            shadow_pipe,
            shadow_nd_pipe,
            shadow_mesh: upload_uv_mesh(device, "ground-shadow", &shadow_v, &shadow_i),
            shadow_sampler: None,
            shadow_manual: None,
            nav_pipe,
            nav_nd_pipe,
            crafts,
            _depth_tex: None,
            depth_view: None,
            depth_size: (0, 0),
        }
    }

    /// [`Self::new`] plus a built shadow sampler from `world` (clones its
    /// heightfield once, like `TerrainRenderer::new`).
    pub fn new_with_world(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        format: wgpu::TextureFormat,
        world: &crate::world::World,
    ) -> Self {
        let mut r = Self::new(device, queue, format);
        r.set_world(world);
        r
    }

    /// Set the golden-hour factor written into `sun_dir.w` each frame
    /// (0 = neutral daylight tint, 1 = full golden). Clamped to 0..=1;
    /// non-finite values are ignored. Defaults to [`GOLD`].
    pub fn set_gold(&mut self, gold: f32) {
        if gold.is_finite() {
            self.gold = gold.clamp(0.0, 1.0);
        }
    }

    /// Build (or rebuild) the ground-shadow heightfield sampler from a
    /// world, for renderers created with [`Self::new`]. Call once at
    /// startup; the shadow stays disabled until this (or
    /// [`Self::set_ground_shadow`]) has been called.
    #[allow(dead_code)]
    pub fn set_world(&mut self, world: &crate::world::World) {
        self.shadow_sampler = if world.heights.len() == crate::world::N * crate::world::N {
            Some(ShadowSampler { heights: world.heights.clone() })
        } else {
            None
        };
    }

    /// Manual ground-shadow override: the caller samples terrain height
    /// (and slope/water state is inferred from its sign) each frame and
    /// hands over `height` under the aircraft, the direction *toward*
    /// the sun, and a 0..=1 strength multiplier. Wins over the
    /// [`Self::set_world`] sampler while set; call every frame, or
    /// [`Self::clear_ground_shadow`] to fall back to the sampler.
    #[allow(dead_code)]
    pub fn set_ground_shadow(&mut self, height: f32, sun_dir: [f32; 3], strength: f32) {
        self.shadow_manual = Some((height, sun_dir, strength.clamp(0.0, 1.0)));
    }

    #[allow(dead_code)]
    pub fn clear_ground_shadow(&mut self) {
        self.shadow_manual = None;
    }

    /// Fake-shadow placement for this frame: (model, alpha, softness),
    /// or None when disabled / faded out. Mirrors TS `scenery.ts`:
    /// sun-azimuth offset at 0.45×AGL, flat on max(h,0)+0.3, opacity
    /// 0.42·(1−smooth(1,115,AGL)), widen 1+AGL·0.004, bank-squeezed span;
    /// plus a soft slope gate (TS hard gate samples ±3 m, <2 m) and a
    /// strong fade over water (height ≤ 0).
    fn ground_shadow(
        &self,
        flight: &crate::flight::Flight,
        craft: usize,
        cam: &Camera,
    ) -> Option<(Mat4, f32, f32)> {
        let gear = FLEET[craft].gear as f32;
        let (sx, sz, hc_raw, sun, strength, agl, slope_factor) =
            if let Some((h, sun, strength)) = self.shadow_manual {
                let agl = (flight.pos.y as f32 - h.max(0.0) - gear).max(0.0);
                let sl = vlen(sun).max(1e-6);
                let sun = [sun[0] / sl, sun[1] / sl, sun[2] / sl];
                let sx = flight.pos.x - sun[0] as f64 * agl as f64 * 0.45;
                let sz = flight.pos.z - sun[2] as f64 * agl as f64 * 0.45;
                (sx, sz, h, sun, strength, agl, 1.0f32)
            } else if let Some(s) = &self.shadow_sampler {
                let agl = (flight.agl.max(0.0)) as f32;
                if agl >= 115.0 {
                    return None;
                }
                let sl = vlen(SUN_DIR).max(1e-6);
                let sun = [SUN_DIR[0] / sl, SUN_DIR[1] / sl, SUN_DIR[2] / sl];
                let sx = flight.pos.x - sun[0] as f64 * agl as f64 * 0.45;
                let sz = flight.pos.z - sun[2] as f64 * agl as f64 * 0.45;
                let hc_raw = s.height(sx, sz);
                let hc = hc_raw.max(0.0);
                // TS slope gate samples at +3x, +3z, (−3,−3); softened
                // here: full below ~0.65 gradient, gone by ~1.05.
                let h_at = |x: f64, z: f64| s.height(x, z).max(0.0);
                let grad = ((h_at(sx + 3.0, sz) - hc).abs()
                    .max((h_at(sx, sz + 3.0) - hc).abs())
                    .max((h_at(sx - 3.0, sz - 3.0) - hc).abs())
                    / 3.0) as f32;
                let slope_factor = 1.0 - smoothstepf(0.65, 1.05, grad);
                (sx, sz, hc_raw, sun, 1.0f32, agl, slope_factor)
            } else {
                return None;
            };
        let mut alpha = 0.42 * (1.0 - smoothstepf(1.0, 115.0, agl)) * strength * slope_factor;
        // Over water the flat decal would sit on the sea plane: keep
        // only a faint trace, easing in across the shoreline.
        if hc_raw <= 0.0 {
            alpha *= 0.12;
        } else {
            alpha *= 0.12 + 0.88 * smoothstepf(0.0, 4.0, hc_raw);
        }
        if alpha <= 0.003 {
            return None;
        }
        let soft = clamp01(agl / 115.0);
        let widen = 1.0 + agl * 0.004;
        let bank_x = (flight.bank.cos() as f32).clamp(0.3, 1.0);
        let span = FLEET[craft].span as f32;
        let length = if craft == 2 { 9.6 } else { 8.6 };
        // Low sun stretches the blob along its length axis as it fades.
        let elong = 1.0 + soft * 0.35 * (1.0 - sun[1].clamp(0.0, 1.0));
        let period = crate::world::PERIOD;
        let mut rel = [
            sx - cam.pos[0] as f64,
            (hc_raw.max(0.0) + 0.3) as f64 - cam.pos[1] as f64,
            sz - cam.pos[2] as f64,
        ];
        rel[0] -= period * (rel[0] / period).round();
        rel[2] -= period * (rel[2] / period).round();
        let model = mat_mul(
            &mat_translation([rel[0] as f32, rel[1] as f32, rel[2] as f32]),
            &mat_mul(
                &mat_rot_y(-flight.course as f32),
                &mat_scale([
                    span * 0.5 * bank_x * widen,
                    1.0,
                    length * 0.5 * widen * elong,
                ]),
            ),
        );
        Some((model, alpha, soft))
    }

    /// Create/resize the internal depth target. Call with the colour
    /// attachment size (alongside `TerrainRenderer::resize`) for correct
    /// aircraft self-occlusion; without it `render` uses no-depth pipelines.
    pub fn resize(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        let (w, h) = (width.max(1), height.max(1));
        if self.depth_view.is_some() && self.depth_size == (w, h) {
            return;
        }
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("aircraft-depth"),
            size: wgpu::Extent3d { width: w, height: h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: DEPTH_FORMAT,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        self.depth_view = Some(tex.create_view(&wgpu::TextureViewDescriptor::default()));
        self._depth_tex = Some(tex);
        self.depth_size = (w, h);
    }

    pub fn render(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        cam: &Camera,
        flight: &crate::flight::Flight,
        craft: usize,
        time: f32,
    ) {
        let craft = craft.min(2);
        let is_jet = craft == 2;
        let engine = flight.engine as f32;
        let burner = (flight.burner as f32).clamp(0.0, 1.0);
        let view_proj = view_proj_for(cam);

        // Camera-relative position, wrapped into the world period.
        let period = crate::world::PERIOD;
        let mut rel = [
            flight.pos.x - cam.pos[0] as f64,
            flight.pos.y - cam.pos[1] as f64,
            flight.pos.z - cam.pos[2] as f64,
        ];
        rel[0] -= period * (rel[0] / period).round();
        rel[2] -= period * (rel[2] / period).round();
        let rel32 = [rel[0] as f32, rel[1] as f32, rel[2] as f32];
        let rot = mat_from_quat(flight.orientation);
        let base = mat_mul(&mat_translation(rel32), &rot);

        // Prop angle/disc visibility and burner scale mirror TS Aircraft::update.
        let prop_angle = time * if engine > 0.08 { 17.0 } else { 4.6 } + engine * 1.5;
        let disc_visible = !is_jet && engine > 0.2;
        let blades_visible = !is_jet && !disc_visible;
        let pulse = 0.9 + 0.1 * (time * 41.0).sin() + 0.05 * (time * 97.0).sin();
        let burner_w = 0.96 + burner * 0.3;
        let burner_l = (0.75 + burner * 1.45) * pulse;

        let model_prop = mat_mul(&base, &mat_mul(&mat_translation([0.0, 0.0, -3.154]), &mat_rot_z(prop_angle)));
        let model_disc = mat_mul(&base, &mat_translation([0.0, 0.0, -3.154]));
        let model_burner = mat_mul(
            &base,
            &mat_mul(
                &mat_translation([0.0, 0.08, 4.33]),
                &mat_scale([burner_w, burner_w, burner_l]),
            ),
        );

        let shadow = self.ground_shadow(flight, craft, cam);

        let sun = [SUN_DIR[0], SUN_DIR[1], SUN_DIR[2], self.gold];
        let write_slot = |slot: u32, model: &Mat4, params: [f32; 4]| {
            let mut data = [0u8; UNIFORM_BYTES];
            put_mat4x4(&mut data, 0, &view_proj);
            put_mat4x4(&mut data, 64, model);
            put_vec4(&mut data, 128, sun);
            put_vec4(&mut data, 144, params);
            self.queue.write_buffer(&self.uniform_buf, slot as u64 * SLOT_SIZE as u64, &data);
        };
        write_slot(SLOT_BODY, &base, [time, 0.0, engine, 1.0]);
        write_slot(SLOT_PROP, &model_prop, [time, 0.0, engine, 1.0]);
        write_slot(SLOT_DISC, &model_disc, [time, 0.84, engine, 1.0]);
        write_slot(SLOT_BURNER, &model_burner, [time, burner, engine, 1.0]);
        write_slot(SLOT_NAV, &base, [time, 0.0, engine, 1.0]);
        write_slot(SLOT_BEACON, &base, [time, 0.0, engine, 1.6]);
        if let Some((model, alpha, soft)) = &shadow {
            write_slot(SLOT_SHADOW, model, [time, *alpha, *soft, 0.0]);
        }

        let has_depth = self.depth_view.is_some();
        let (body_pipe, nav_pipe, disc_pipe, burner_pipe) = if has_depth {
            (&self.opaque_pipe, &self.nav_pipe, &self.disc_pipe, &self.burner_pipe)
        } else {
            (&self.opaque_nd_pipe, &self.nav_nd_pipe, &self.disc_nd_pipe, &self.burner_nd_pipe)
        };
        // Clone pipeline references out of the tuple borrows for the pass.
        let body_pipe = body_pipe.clone();
        let nav_pipe = nav_pipe.clone();
        let disc_pipe = disc_pipe.clone();
        let burner_pipe = burner_pipe.clone();
        let shadow_pipe = if has_depth { self.shadow_pipe.clone() } else { self.shadow_nd_pipe.clone() };

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("aircraft"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations { load: wgpu::LoadOp::Load, store: wgpu::StoreOp::Store },
            })],
            depth_stencil_attachment: match self.depth_view.as_ref() {
                Some(dv) => Some(wgpu::RenderPassDepthStencilAttachment {
                    view: dv,
                    depth_ops: Some(wgpu::Operations { load: wgpu::LoadOp::Clear(1.0), store: wgpu::StoreOp::Store }),
                    stencil_ops: None,
                }),
                None => None,
            },
            timestamp_writes: None,
            occlusion_query_set: None,
        });

        // Ground shadow first (depth-write off): the body then draws
        // over it in this pass's own depth buffer.
        if shadow.is_some() {
            draw_mesh(&mut pass, &shadow_pipe, &self.bind_group, SLOT_SHADOW, &self.shadow_mesh, None);
        }

        let meshes = &self.crafts[craft];
        let livery = &self.livery_bind_groups[craft];
        draw_mesh(&mut pass, &body_pipe, &self.bind_group, SLOT_BODY, &meshes.body, Some(livery));
        if blades_visible {
            if let Some(blades) = &meshes.prop_blades {
                draw_mesh(&mut pass, &body_pipe, &self.bind_group, SLOT_PROP, blades, Some(livery));
            }
        }
        draw_mesh(&mut pass, &nav_pipe, &self.bind_group, SLOT_NAV, &meshes.nav, Some(livery));
        // Beacon strobe: TS windows t%1.47 < 0.06 and (t+0.14)%1.47 < 0.042.
        let blink = time.rem_euclid(1.47) < 0.06 || (time + 0.14).rem_euclid(1.47) < 0.042;
        if blink {
            draw_mesh(&mut pass, &nav_pipe, &self.bind_group, SLOT_BEACON, &meshes.beacon, Some(livery));
        }
        if disc_visible {
            if let (Some(disc), Some(bg)) = (&meshes.prop_disc, &self.disc_bind_groups[craft]) {
                draw_mesh(&mut pass, &disc_pipe, bg, SLOT_DISC, disc, None);
            }
        }
        if is_jet && burner > 0.02 {
            if let Some(burner_mesh) = &meshes.burner {
                draw_mesh(&mut pass, &burner_pipe, &self.bind_group, SLOT_BURNER, burner_mesh, None);
            }
        }
    }
}
