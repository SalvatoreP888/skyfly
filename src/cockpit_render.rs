//! First-person cockpit panel + suit visor interior (head-space geometry).
//!
//! Layout mirrors TS `src/render/cockpit.ts`: dark dash/glareshield boxes,
//! a tilted instrument plane (ASI, compass, attitude, altimeter, VSI dials
//! left-to-right as in the TS canvas), side consoles, frame pillars, header
//! with a rear-view mirror, and wing-root slabs at the lower screen edges.
//! The TS 24 Hz canvas repaint becomes per-frame geometry: needles and the
//! compass card are small meshes placed by per-slot model uniforms, and the
//! attitude horizon is a CPU-clipped disc rebuilt each frame (sky/ground
//! clipped to the dial circle, so it never spills over the bezel).
//!
//! Rendering model (per spec): geometry is built in head space
//! (x right, y up, -z forward, eye at origin), panel ~0.66 m ahead and below
//! the eye line. The vertex shader applies this pass's own projection
//! (near 0.05 m) and the per-draw model; the camera *basis* (yaw/pitch
//! plus `cam.roll`) is passed in the uniform and used to bring normals
//! into world space for the shared sun/hemisphere lighting. Panel roll
//! compensation: the world camera now rolls by `cam.roll` (-bank damped,
//! cockpit/visor), and this overlay pass has its own head projection, so
//! the panel's on-screen roll is exactly its head-space model roll.
//! Setting that to 0 (the old `-bank` head roll minus the bank now
//! carried by `cam.roll`) keeps the panel screen-fixed to the airframe
//! while the outside horizon tilts — as in TS, where the panel is a
//! screen-fixed overlay and the world camera takes the body attitude.
//! The attitude disc still counter-rotates by `+bank` inside the dial so
//! its horizon matches the tilted real horizon. The suit visor frame is
//! likewise screen-fixed (head roll 0; camera carries the full roll).
//!
//! Depth: the caller draws the world with its own private depth target, so
//! this pass opens a colour-only pass (no depth attachment, pipelines with
//! no depth-stencil state): depth test disabled, depth write off, drawn
//! after the world so the cockpit always sits on top. Self-occlusion is by
//! painter's order (frame -> panel -> cards -> needles -> lamps), which is
//! stable because head-space layout is fixed relative to the eye.
//! Integration: construct once, then call `render_aircraft` in aircraft
//! cockpit view or `render_suit_visor` in suit visor view, after terrain.

use wgpu::util::DeviceExt;

use crate::terrain_render::Camera;

const NEAR: f32 = 0.05;
const FAR: f32 = 10.0;
const SUN_DIR: [f32; 3] = [0.706, 0.269, -0.655];
const GOLD: f32 = 0.7;
const UNIFORM_BYTES: usize = 224; // proj + model + basis + sun + params
const SLOT_SIZE: u32 = 256; // dynamic-offset alignment
const SLOT_STATIC: u32 = 0;
const SLOT_ATTITUDE: u32 = 1;
const SLOT_COMPASS: u32 = 2;
const SLOT_ASI: u32 = 3;
const SLOT_ALT_LONG: u32 = 4;
const SLOT_ALT_SHORT: u32 = 5;
const SLOT_VSI: u32 = 6;
const SLOT_RPM: u32 = 7;
const SLOT_THROTTLE: u32 = 8;
const SLOT_STALL_LAMP: u32 = 9;
const SLOT_BURNER_LAMP: u32 = 10;
const SLOT_SUIT_FRAME: u32 = 11;
const SLOT_SUIT_PROJECTOR: u32 = 12;
const SLOT_SUIT_GLASS: u32 = 13;
const SLOT_ATT_SYMBOL: u32 = 14;
const NUM_SLOTS: u32 = 16;
const TAU32: f32 = std::f32::consts::TAU;
const PI32: f32 = std::f32::consts::PI;

// Panel placement in head space (mirrors the TS dash plane at z=-0.643,
// tilted up toward the pilot) and dial centres along it.
const PANEL_ORIGIN: [f32; 3] = [0.0, -0.40, -0.66];
const PANEL_TILT: f32 = 0.32; // rad, face normal tipped up toward the eye
const DIAL_V: f32 = 0.035;
const ASI_U: f32 = -0.40;
const COMPASS_U: f32 = -0.225;
const ATT_U: f32 = 0.0;
const ALT_U: f32 = 0.225;
const VSI_U: f32 = 0.40;
const RPM_U: f32 = 0.115; // mini engine gauge in the bottom strip (TS has
const RPM_V: f32 = -0.105; // lamps/throttle bar there; no RPM dial in TS)
const QUAD_U: f32 = 0.44; // throttle quadrant, bottom right
const QUAD_V: f32 = -0.105;
const LAMP_U0: f32 = -0.44; // warning-lamp row, bottom left (6 lamps)
const LAMP_V: f32 = -0.108;
const LAMP_DU: f32 = 0.042;
const ATT_R: f32 = 0.070; // attitude window radius

const SHADER: &str = r#"
struct Uniforms {
    proj: mat4x4<f32>,   // head-space perspective (near 0.05)
    model: mat4x4<f32>,  // roll * placement * local (head space)
    basis: mat4x4<f32>,  // camera basis columns (right, up, -fwd), for world normals
    sun_dir: vec4<f32>,  // xyz world sun, w gold factor
    params: vec4<f32>,   // x time, y emissive multiplier, z alpha multiplier, w unused
}
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VcIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
    @location(3) emissive: f32,
    @location(4) alpha: f32,
}
struct VcOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) wn: vec3<f32>,
    @location(2) head_rel: vec3<f32>,
    @location(3) head_n: vec3<f32>,
    @location(4) misc: vec2<f32>, // emissive, alpha
}
@vertex
fn vs(input: VcIn) -> VcOut {
    var out: VcOut;
    let hp = u.model * vec4<f32>(input.pos, 1.0);
    out.clip = u.proj * hp;
    out.head_rel = hp.xyz;
    let hn = (u.model * vec4<f32>(input.normal, 0.0)).xyz;
    out.head_n = hn;
    out.wn = (u.basis * vec4<f32>(hn, 0.0)).xyz;
    out.color = input.color;
    out.misc = vec2<f32>(input.emissive, input.alpha);
    return out;
}
struct VcFragIn {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) wn: vec3<f32>,
    @location(2) head_rel: vec3<f32>,
    @location(3) head_n: vec3<f32>,
    @location(4) misc: vec2<f32>,
    @builtin(front_facing) front: bool,
}
fn face_n(n: vec3<f32>, front: bool) -> vec3<f32> {
    let l = max(length(n), 1e-6);
    let n0 = n / l;
    return select(-n0, n0, front);
}
@fragment
fn opaque_fs(v: VcFragIn) -> @location(0) vec4<f32> {
    let n = face_n(v.wn, v.front);
    let sun = normalize(u.sun_dir.xyz);
    let diff = max(dot(n, sun), 0.0);
    let hemi = mix(vec3<f32>(0.36, 0.33, 0.28), vec3<f32>(0.42, 0.52, 0.62), n.y * 0.5 + 0.5);
    let sun_col = mix(vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(1.0, 0.72, 0.50), u.sun_dir.w);
    var col = v.color * (hemi * 0.9 + sun_col * diff * 1.05);
    let view_w = normalize((u.basis * vec4<f32>(-normalize(v.head_rel), 0.0)).xyz);
    let hv = normalize(sun + view_w);
    let spec = pow(max(dot(n, hv), 0.0), 48.0) * 0.22 * step(0.001, diff);
    col += vec3<f32>(1.0, 0.92, 0.78) * spec;
    col += v.color * v.misc.x * u.params.y * 1.5;
    return vec4<f32>(col, v.misc.y * u.params.z);
}
// Suit visor glass: faint fresnel sheen, stronger toward the rim.
@fragment
fn glass_fs(v: VcFragIn) -> @location(0) vec4<f32> {
    let nh = normalize(v.head_n);
    let view_h = -normalize(v.head_rel);
    let ndv = abs(dot(nh, view_h));
    let fres = pow(1.0 - ndv, 2.0);
    let band = smoothstep(0.30, 0.0, abs(v.head_rel.x * 0.7 + v.head_rel.y - 0.04)) * 0.12;
    let a = clamp(u.params.z * v.misc.y * (0.08 + 0.55 * fres) + band * v.misc.y, 0.0, 0.55);
    let col = mix(vec3<f32>(0.45, 0.62, 0.68), vec3<f32>(0.75, 0.90, 0.95), fres)
        + v.color * v.misc.x * 0.15;
    return vec4<f32>(col, a);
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
fn mat_rot_z(a: f32) -> Mat4 {
    let (s, c) = a.sin_cos();
    [[c, -s, 0.0, 0.0], [s, c, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
fn mat_rot_y(a: f32) -> Mat4 {
    let (s, c) = a.sin_cos();
    [[c, 0.0, s, 0.0], [0.0, 1.0, 0.0, 0.0], [-s, 0.0, c, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
/// Panel placement: columns are (right, panel-up, panel-normal), origin on
/// the dash. Panel-up tips away from the pilot, normal faces the pilot.
fn panel_matrix() -> Mat4 {
    let (s, c) = PANEL_TILT.sin_cos();
    [
        [1.0, 0.0, 0.0, PANEL_ORIGIN[0]],
        [0.0, c, s, PANEL_ORIGIN[1]],
        [0.0, -s, c, PANEL_ORIGIN[2]],
        [0.0, 0.0, 0.0, 1.0],
    ]
}
fn panel_place(pm: &Mat4, u: f32, v: f32, w: f32) -> Mat4 {
    mat_mul(pm, &mat_translation([u, v, w]))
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
fn clamp01(x: f32) -> f32 {
    x.clamp(0.0, 1.0)
}

// ---------------- CPU mesh builder ----------------
// Vertex format: pos3, normal3, color3, emissive1, alpha1 (11 floats).

struct Builder {
    verts: Vec<f32>,
    indices: Vec<u32>,
}

impl Builder {
    fn new() -> Self {
        Builder { verts: Vec::new(), indices: Vec::new() }
    }
    fn push(&mut self, p: [f32; 3], n: [f32; 3], c: [f32; 3], e: f32, a: f32) -> u32 {
        self.verts.extend_from_slice(&[p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], e, a]);
        (self.verts.len() / 11 - 1) as u32
    }
    fn push_xf(&mut self, xf: &Mat4, p: [f32; 3], n: [f32; 3], c: [f32; 3], e: f32, a: f32) -> u32 {
        let wp = [
            xf[0][0] * p[0] + xf[0][1] * p[1] + xf[0][2] * p[2] + xf[0][3],
            xf[1][0] * p[0] + xf[1][1] * p[1] + xf[1][2] * p[2] + xf[1][3],
            xf[2][0] * p[0] + xf[2][1] * p[1] + xf[2][2] * p[2] + xf[2][3],
        ];
        let nm = normal_matrix(xf);
        let wn = vnorm(apply_mat3(&nm, n), n);
        self.push(wp, wn, c, e, a)
    }
    fn quad(&mut self, pts: [[f32; 3]; 4], n: [f32; 3], c: [f32; 3], e: f32, a: f32) {
        let b = self.push(pts[0], n, c, e, a);
        for k in 1..4 {
            self.push(pts[k], n, c, e, a);
        }
        self.indices.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
    }
    /// Unit cube (faces at +/-0.5) placed by xf = translate*rotate*scale.
    fn box_xf(&mut self, xf: &Mat4, c: [f32; 3], e: f32, a: f32) {
        const FACES: [([f32; 3], [[f32; 3]; 4]); 6] = [
            ([1.0, 0.0, 0.0], [[0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5], [0.5, -0.5, 0.5]]),
            ([-1.0, 0.0, 0.0], [[-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5], [-0.5, -0.5, -0.5]]),
            ([0.0, 1.0, 0.0], [[-0.5, 0.5, -0.5], [-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5]]),
            ([0.0, -1.0, 0.0], [[-0.5, -0.5, 0.5], [-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5]]),
            ([0.0, 0.0, 1.0], [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]]),
            ([0.0, 0.0, -1.0], [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]]),
        ];
        for (n, corners) in FACES {
            let b = self.push_xf(xf, corners[0], n, c, e, a);
            for k in 1..4 {
                self.push_xf(xf, corners[k], n, c, e, a);
            }
            self.indices.extend_from_slice(&[b, b + 1, b + 2, b, b + 2, b + 3]);
        }
    }
    fn add_box(&mut self, center: [f32; 3], size: [f32; 3], c: [f32; 3], e: f32, a: f32) {
        let xf = mat_mul(&mat_translation(center), &mat_scale(size));
        self.box_xf(&xf, c, e, a);
    }
    /// Flat fan disc in the local XY plane (normal +Z), placed by xf.
    fn disc_xf(&mut self, xf: &Mat4, r: f32, c: [f32; 3], e: f32, a: f32, segs: usize) {
        let n = [0.0, 0.0, 1.0];
        let center = self.push_xf(xf, [0.0, 0.0, 0.0], n, c, e, a);
        let start = (self.verts.len() / 11) as u32;
        for j in 0..segs {
            let ang = j as f32 / segs as f32 * TAU32;
            let (s, co) = ang.sin_cos();
            self.push_xf(xf, [r * co, r * s, 0.0], n, c, e, a);
        }
        for j in 0..segs {
            let p = start + j as u32;
            let q = start + ((j + 1) % segs) as u32;
            self.indices.extend_from_slice(&[center, p, q]);
        }
    }
    /// Box on the instrument plane: centre/size in panel (u,v,w), rot in plane.
    fn panel_box(&mut self, pm: &Mat4, center: [f32; 3], size: [f32; 3], rot: f32, c: [f32; 3], e: f32, a: f32) {
        let xf = mat_mul(
            &mat_mul(pm, &mat_translation(center)),
            &mat_mul(&mat_rot_z(rot), &mat_scale(size)),
        );
        self.box_xf(&xf, c, e, a);
    }
    fn panel_disc(&mut self, pm: &Mat4, center: [f32; 2], w: f32, r: f32, c: [f32; 3], e: f32, a: f32) {
        let xf = panel_place(pm, center[0], center[1], w);
        self.disc_xf(&xf, r, c, e, a, 28);
    }
    /// Tapered rod between two head-space points (no end caps; ends tuck
    /// inside neighbouring geometry).
    fn rod(&mut self, p: [f32; 3], q: [f32; 3], r: f32, c: [f32; 3], e: f32, a: f32, sides: usize) {
        let axis_raw = vsub(q, p);
        if vlen(axis_raw) < 1e-5 {
            return;
        }
        let axis = vnorm(axis_raw, [0.0, 1.0, 0.0]);
        let refv = if axis[1].abs() < 0.9 { [0.0, 1.0, 0.0] } else { [1.0, 0.0, 0.0] };
        let u = vnorm(vcross(refv, axis), [1.0, 0.0, 0.0]);
        let v = vcross(axis, u);
        let start = (self.verts.len() / 11) as u32;
        for center in [p, q] {
            for j in 0..sides {
                let ang = j as f32 / sides as f32 * TAU32;
                let (s, co) = ang.sin_cos();
                let dir = vadd(vscale(u, co), vscale(v, s));
                self.push(vadd(center, vscale(dir, r)), dir, c, e, a);
            }
        }
        let ring = sides as u32;
        for j in 0..sides {
            let j1 = ((j + 1) % sides) as u32;
            let x = start + j as u32;
            let y = start + ring + j as u32;
            self.indices.extend_from_slice(&[x, y, start + j1, start + j1, y, start + ring + j1]);
        }
    }
    fn finish(self) -> (Vec<f32>, Vec<u32>) {
        (self.verts, self.indices)
    }
}

/// Dial ticks along a canvas-style arc: angle measured clockwise from "up"
/// in panel uv, dir = (sin a, cos a); box rotated by -a puts its +Y radial.
fn arc_ticks(
    b: &mut Builder,
    pm: &Mat4,
    center: [f32; 2],
    radius: f32,
    start: f32,
    end: f32,
    n: usize,
    major_every: usize,
) {
    let cream = rgb(0xe6f2f7);
    for i in 0..n {
        let a = start + (end - start) * i as f32 / n as f32;
        let major = major_every > 0 && i % major_every == 0;
        let dir = [a.sin(), a.cos()];
        let len = radius * if major { 0.22 } else { 0.13 };
        let c = [
            center[0] + dir[0] * radius,
            center[1] + dir[1] * radius,
            0.011,
        ];
        b.panel_box(
            pm,
            c,
            [radius * 0.045, len, 0.003],
            -a,
            cream,
            if major { 0.55 } else { 0.35 },
            1.0,
        );
    }
}

// ---------------- static aircraft geometry ----------------

fn build_aircraft_static() -> (Vec<f32>, Vec<u32>) {
    let pm = panel_matrix();
    let mut b = Builder::new();
    let dark = rgb(0x1a1d22);
    let face_plate = rgb(0x20262e);
    let bezel = rgb(0x39414a);
    let cream_screw = rgb(0x77828c);

    // Instrument slab + face plate + brow/bottom strips.
    b.panel_box(&pm, [0.0, 0.0, -0.018], [1.06, 0.30, 0.036], 0.0, dark, 0.0, 1.0);
    b.panel_box(&pm, [0.0, 0.0, 0.002], [1.02, 0.26, 0.006], 0.0, face_plate, 0.04, 1.0);
    b.panel_box(&pm, [0.0, 0.132, 0.006], [1.02, 0.036, 0.005], 0.0, rgb(0x11151a), 0.0, 1.0);
    b.panel_box(&pm, [0.0, -0.128, 0.006], [1.02, 0.044, 0.005], 0.0, rgb(0x14181d), 0.0, 1.0);
    for sx in [-0.49f32, -0.25, 0.0, 0.25, 0.49] {
        for sy in [-0.125f32, 0.125] {
            b.panel_disc(&pm, [sx, sy], 0.009, 0.007, cream_screw, 0.25, 1.0);
        }
    }

    // Five TS dials: bezel disc then smaller face disc (painter's order).
    let dials: [([f32; 2], u32); 5] = [
        ([ASI_U, DIAL_V], 0x14202a),
        ([COMPASS_U, DIAL_V], 0x101820),
        ([ATT_U, DIAL_V], 0x0d1319),
        ([ALT_U, DIAL_V], 0x10161d),
        ([VSI_U, DIAL_V], 0x10161d),
    ];
    for (center, col) in dials {
        b.panel_disc(&pm, center, 0.006, 0.084, bezel, 0.05, 1.0);
        b.panel_disc(&pm, center, 0.009, 0.075, rgb(col), 0.06, 1.0);
    }
    // Compass outer ring under the rotating card.
    b.panel_disc(&pm, [COMPASS_U, DIAL_V], 0.010, 0.071, rgb(0x1b2632), 0.08, 1.0);

    // Fixed ticks (12 per dial, as specified; TS draws 40-72 finer ones).
    arc_ticks(&mut b, &pm, [ASI_U, DIAL_V], 0.062, -2.54, 2.54, 12, 3);
    arc_ticks(&mut b, &pm, [ALT_U, DIAL_V], 0.062, 0.0, TAU32, 12, 3);
    arc_ticks(&mut b, &pm, [VSI_U, DIAL_V], 0.062, -PI32 / 2.0 - 2.4, -PI32 / 2.0 + 2.4, 10, 5);

    // Mini engine (RPM) gauge in the bottom strip.
    b.panel_disc(&pm, [RPM_U, RPM_V], 0.006, 0.039, bezel, 0.05, 1.0);
    b.panel_disc(&pm, [RPM_U, RPM_V], 0.009, 0.033, rgb(0x10161d), 0.06, 1.0);
    arc_ticks(&mut b, &pm, [RPM_U, RPM_V], 0.026, -2.4, 2.4, 8, 4);

    // Warning-lamp housings (lit discs are separate slots, painter-last).
    for i in 0..6 {
        let u = LAMP_U0 + i as f32 * LAMP_DU;
        b.panel_disc(&pm, [u, LAMP_V], 0.007, 0.0165, rgb(0x0a0e13), 0.0, 1.0);
        b.panel_disc(&pm, [u, LAMP_V], 0.009, 0.013, rgb(0x1e242c), 0.05, 1.0);
    }

    // Throttle quadrant plate, slot groove and detent ticks.
    b.panel_box(&pm, [QUAD_U, QUAD_V, 0.006], [0.075, 0.105, 0.010], 0.0, rgb(0x141920), 0.0, 1.0);
    b.panel_box(&pm, [QUAD_U, QUAD_V, 0.012], [0.013, 0.078, 0.004], 0.0, rgb(0x07090c), 0.0, 1.0);
    for i in 0..5 {
        let v = QUAD_V + (i as f32 - 2.0) * 0.018;
        b.panel_box(&pm, [QUAD_U + 0.026, v, 0.012], [0.012, 0.003, 0.003], 0.0, rgb(0xe6f2f7), 0.4, 1.0);
    }
    b.panel_box(&pm, [QUAD_U, QUAD_V + 0.045, 0.012], [0.020, 0.004, 0.003], 0.0, rgb(0xffb234), 0.5, 1.0);

    // Brass nameplate (TS paints the craft name; geometry-only here).
    b.panel_box(&pm, [-0.02, -0.132, 0.008], [0.18, 0.014, 0.003], 0.0, rgb(0x6f5a2e), 0.2, 1.0);

    // ---- head-space airframe pieces (same builder, direct head coords) ----
    // Glareshield slab across the top of the dash + its front lip rods.
    b.add_box([0.0, -0.225, -0.74], [1.28, 0.055, 0.42], rgb(0x10141a), 0.0, 1.0);
    b.rod([-0.64, -0.252, -0.54], [0.64, -0.252, -0.54], 0.020, rgb(0x1c222a), 0.0, 1.0, 10);
    b.rod([-0.64, -0.238, -0.545], [0.64, -0.238, -0.545], 0.006, rgb(0x6b7680), 0.1, 1.0, 6);
    // Lower cowl below the panel.
    b.add_box([0.0, -0.76, -0.60], [1.55, 0.44, 0.55], rgb(0x0c1218), 0.0, 1.0);
    // Side consoles with a row of switch blocks on top.
    for side in [-1.0f32, 1.0] {
        b.add_box([side * 0.80, -0.55, -0.52], [0.44, 0.40, 0.70], rgb(0x11161d), 0.0, 1.0);
        for k in 0..4 {
            let z = -0.74 + k as f32 * 0.13;
            let col = if k == 0 { rgb(0xb24627) } else { rgb(0x39424d) };
            b.add_box([side * 0.68, -0.345, z], [0.06, 0.012, 0.05], col, 0.05, 1.0);
        }
        // Frame pillars: main spar, bright inner edge, lower side frame.
        let dark_p = rgb(0x141a21);
        b.rod(
            [side * 0.60, -0.42, -0.66],
            [side * 0.54, 0.52, -0.86],
            0.038,
            dark_p,
            0.0,
            1.0,
            10,
        );
        b.rod(
            [side * 0.565, -0.42, -0.665],
            [side * 0.505, 0.52, -0.865],
            0.010,
            rgb(0x5f6a72),
            0.1,
            1.0,
            6,
        );
        b.rod(
            [side * 0.62, -0.42, -0.66],
            [side * 0.70, -0.20, -0.32],
            0.050,
            dark_p,
            0.0,
            1.0,
            10,
        );
        // Wing-root slab + high-wing strut bar (TS attachWings stand-ins,
        // generic light paint since this mesh is built once for all craft).
        let wing_xf = mat_mul(
            &mat_mul(
                &mat_translation([side * 1.05, -0.50, -0.55]),
                &mat_mul(&mat_rot_y(-side * 0.18), &mat_rot_z(-side * 0.07)),
            ),
            &mat_scale([1.15, 0.035, 0.42]),
        );
        b.box_xf(&wing_xf, rgb(0x8f9aa0), 0.0, 1.0);
        b.rod(
            [side * 0.55, -0.40, -0.45],
            [side * 1.45, -0.18, -0.60],
            0.018,
            rgb(0xb6b9b1),
            0.0,
            1.0,
            7,
        );
    }
    // Windshield header + rear-view mirror (frame, glass, sheen stripe).
    b.add_box([0.0, 0.55, -0.88], [1.25, 0.075, 0.07], rgb(0x10141a), 0.0, 1.0);
    b.rod([0.0, 0.51, -0.88], [0.0, 0.47, -0.80], 0.012, rgb(0x141a21), 0.0, 1.0, 6);
    b.add_box([0.0, 0.435, -0.79], [0.36, 0.075, 0.018], rgb(0x0a0d11), 0.0, 1.0);
    b.add_box([0.0, 0.435, -0.778], [0.32, 0.055, 0.006], rgb(0x33454f), 0.25, 1.0);
    let sheen = mat_mul(
        &mat_mul(&mat_translation([-0.06, 0.435, -0.773]), &mat_rot_z(0.5)),
        &mat_scale([0.05, 0.045, 0.003]),
    );
    b.box_xf(&sheen, rgb(0x7d99a6), 0.4, 1.0);

    b.finish()
}

/// Fixed attitude aircraft symbol + compass lubber marker. Built once in
/// panel/head coords (baked through the panel matrix) and drawn after the
/// moving attitude disc / compass card, at face height.
fn build_attitude_symbol() -> (Vec<f32>, Vec<u32>) {
    let pm = panel_matrix();
    let mut b = Builder::new();
    let orange = rgb(0xffb234);
    for side in [-1.0f32, 1.0] {
        b.panel_box(
            &pm,
            [ATT_U + side * 0.047, DIAL_V, 0.014],
            [0.058, 0.006, 0.003],
            0.0,
            orange,
            0.9,
            1.0,
        );
    }
    b.panel_disc(&pm, [ATT_U, DIAL_V], 0.016, 0.0075, orange, 0.9, 1.0);
    // Compass lubber line at the top of the compass dial.
    b.panel_box(
        &pm,
        [COMPASS_U, DIAL_V + 0.063, 0.013],
        [0.005, 0.020, 0.003],
        0.0,
        orange,
        0.9,
        1.0,
    );
    b.finish()
}

/// Needle mesh in dial-local coords: origin at the hub, +Y toward the tip.
fn needle_mesh(len: f32, width: f32, color: [f32; 3]) -> (Vec<f32>, Vec<u32>) {
    let mut b = Builder::new();
    let tail = len * 0.18;
    b.add_box([0.0, (len - tail) * 0.5, 0.003], [width, len + tail, 0.004], color, 0.85, 1.0);
    b.add_box([0.0, -tail * 0.7, 0.003], [width * 1.8, tail * 0.55, 0.004], color, 0.85, 1.0);
    let hub = mat_translation([0.0, 0.0, 0.006]);
    b.disc_xf(&hub, width * 1.7, rgb(0x20262e), 0.3, 1.0, 14);
    let dot = mat_translation([0.0, 0.0, 0.009]);
    b.disc_xf(&dot, width * 0.85, color, 0.9, 1.0, 10);
    b.finish()
}

/// Rotating compass card: face discs + 12 tick boxes (cardinals longer,
/// north orange). Local origin at the dial centre, +Y = north.
fn build_compass_card() -> (Vec<f32>, Vec<u32>) {
    let mut b = Builder::new();
    let z0 = mat_translation([0.0, 0.0, 0.001]);
    b.disc_xf(&z0, 0.069, rgb(0x16212d), 0.08, 1.0, 36);
    let z1 = mat_translation([0.0, 0.0, 0.002]);
    b.disc_xf(&z1, 0.060, rgb(0x0e141c), 0.08, 1.0, 36);
    let cream = rgb(0xe6f2f7);
    for i in 0..12 {
        let a = i as f32 * TAU32 / 12.0;
        let cardinal = i % 3 == 0;
        let dir = [a.sin(), a.cos()];
        let xf = mat_mul(
            &mat_translation([dir[0] * 0.052, dir[1] * 0.052, 0.004]),
            &mat_mul(
                &mat_rot_z(-a),
                &mat_scale([if cardinal { 0.007 } else { 0.004 }, if cardinal { 0.016 } else { 0.010 }, 0.003]),
            ),
        );
        let col = if i == 0 { rgb(0xffb234) } else { cream };
        b.box_xf(&xf, col, if cardinal { 0.55 } else { 0.35 }, 1.0);
    }
    b.finish()
}

fn lamp_mesh(color: [f32; 3]) -> (Vec<f32>, Vec<u32>) {
    let mut b = Builder::new();
    let xf = mat_translation([0.0, 0.0, 0.002]);
    b.disc_xf(&xf, 0.0135, color, 1.0, 1.0, 20);
    b.finish()
}

fn build_throttle_lever() -> (Vec<f32>, Vec<u32>) {
    let mut b = Builder::new();
    b.add_box([0.0, 0.0, 0.008], [0.008, 0.030, 0.008], rgb(0x9aa4ac), 0.2, 1.0);
    b.add_box([0.0, 0.004, 0.016], [0.016, 0.020, 0.014], rgb(0x1c1f24), 0.05, 1.0);
    b.add_box([0.0, 0.010, 0.024], [0.008, 0.006, 0.004], rgb(0xb24627), 0.3, 1.0);
    b.finish()
}

// ---------------- attitude horizon (rebuilt per frame, CPU-clipped) ----------------

fn clip_halfplane(poly: &[[f32; 2]], centre: [f32; 2], up: [f32; 2], sign: f32) -> Vec<[f32; 2]> {
    // Sutherland-Hodgman against sign * dot(p-centre, up) >= 0.
    let val = |p: &[f32; 2]| sign * ((p[0] - centre[0]) * up[0] + (p[1] - centre[1]) * up[1]);
    let mut out: Vec<[f32; 2]> = Vec::with_capacity(poly.len() + 2);
    if poly.is_empty() {
        return out;
    }
    let mut prev = poly[poly.len() - 1];
    let mut prev_v = val(&prev);
    for &cur in poly.iter() {
        let cur_v = val(&cur);
        if cur_v >= 0.0 {
            if prev_v < 0.0 {
                let t = prev_v / (prev_v - cur_v);
                out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
            }
            out.push(cur);
        } else if prev_v >= 0.0 {
            let t = prev_v / (prev_v - cur_v);
            out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]);
        }
        prev = cur;
        prev_v = cur_v;
    }
    out
}

/// Half-width of segment `centre + right*t, |t|<=hw` clipped to circle R.
fn clip_segment(centre: [f32; 2], right: [f32; 2], hw: f32, r: f32) -> Option<(f32, f32)> {
    let bq = 2.0 * (centre[0] * right[0] + centre[1] * right[1]);
    let cq = centre[0] * centre[0] + centre[1] * centre[1] - r * r;
    let disc = bq * bq - 4.0 * cq;
    if disc < 0.0 {
        return None;
    }
    let sq = disc.sqrt();
    let lo = ((-bq - sq) * 0.5).max(-hw);
    let hi = ((-bq + sq) * 0.5).min(hw);
    if hi <= lo {
        None
    } else {
        Some((lo, hi))
    }
}

/// Attitude disc in dial-local panel coords (x right, y up, z out of face).
/// The horizon disc is rotated by +bank relative to the (now screen-fixed)
/// panel, matching the bank-tilted real horizon the rolled cockpit camera
/// shows, and shifted down by pitch along its own down axis, exactly like
/// the TS canvas rotate/translate, but clipped to the circular window so
/// it never spills onto the bezel.
fn build_attitude_geometry(bank: f32, pitch: f32) -> (Vec<f32>, Vec<u32>) {
    let mut verts: Vec<f32> = Vec::with_capacity(160 * 11);
    let mut indices: Vec<u32> = Vec::with_capacity(384);
    let (sb, cb) = bank.sin_cos();
    let up = [-sb, cb]; // disc up in panel coords (Rz(+bank) applied to +Y)
    let right = [cb, sb]; // disc right
    let shift = (pitch * 1.35 * ATT_R).clamp(-0.85 * ATT_R, 0.85 * ATT_R);
    // Disc centre: shifted down along disc-up when nose-up (pitch > 0).
    let centre = [-up[0] * shift, -up[1] * shift];

    let push2 = |verts: &mut Vec<f32>, p: [f32; 2], c: [f32; 3], e: f32| {
        verts.extend_from_slice(&[p[0], p[1], 0.0, 0.0, 0.0, 1.0, c[0], c[1], c[2], e, 1.0]);
    };
    let fan = |verts: &mut Vec<f32>, indices: &mut Vec<u32>, poly: &[[f32; 2]], c: [f32; 3], e: f32| {
        if poly.len() < 3 {
            return;
        }
        let base = (verts.len() / 11) as u32;
        for p in poly {
            push2(verts, *p, c, e);
        }
        for i in 1..poly.len() - 1 {
            indices.extend_from_slice(&[base, base + i as u32, base + (i + 1) as u32]);
        }
    };
    let seg = |verts: &mut Vec<f32>, indices: &mut Vec<u32>, a: [f32; 2], b: [f32; 2], half_thick: f32, c: [f32; 3], e: f32| {
        let base = (verts.len() / 11) as u32;
        for p in [
            [a[0] - up[0] * half_thick, a[1] - up[1] * half_thick],
            [a[0] + up[0] * half_thick, a[1] + up[1] * half_thick],
            [b[0] + up[0] * half_thick, b[1] + up[1] * half_thick],
            [b[0] - up[0] * half_thick, b[1] - up[1] * half_thick],
        ] {
            push2(verts, p, c, e);
        }
        indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    };

    // Circle polygon clipped to sky (above horizon line) and ground halves.
    let n = 36usize;
    let mut circle: Vec<[f32; 2]> = Vec::with_capacity(n);
    for j in 0..n {
        let a = j as f32 / n as f32 * TAU32;
        let (s, c) = a.sin_cos();
        circle.push([ATT_R * c, ATT_R * s]);
    }
    let sky = clip_halfplane(&circle, centre, up, 1.0);
    let ground = clip_halfplane(&circle, centre, up, -1.0);
    fan(&mut verts, &mut indices, &sky, rgb(0x4898be), 0.05);
    fan(&mut verts, &mut indices, &ground, rgb(0x976446), 0.05);

    // Horizon line (thick, full width) and the pitch ladder (±10°, ±20°).
    let cream = rgb(0xe6f2f7);
    if let Some((lo, hi)) = clip_segment(centre, right, ATT_R, ATT_R) {
        let a = [centre[0] + right[0] * lo, centre[1] + right[1] * lo];
        let b = [centre[0] + right[0] * hi, centre[1] + right[1] * hi];
        seg(&mut verts, &mut indices, a, b, 0.0018, cream, 0.5);
    }
    for (d, hw) in [(0.018f32, 0.045f32), (-0.018, 0.045), (0.036, 0.028), (-0.036, 0.028)] {
        let lc = [centre[0] + up[0] * d, centre[1] + up[1] * d];
        if let Some((lo, hi)) = clip_segment(lc, right, hw, ATT_R) {
            let a = [lc[0] + right[0] * lo, lc[1] + right[1] * lo];
            let b = [lc[0] + right[0] * hi, lc[1] + right[1] * hi];
            seg(&mut verts, &mut indices, a, b, 0.0012, cream, 0.45);
        }
    }
    (verts, indices)
}

// ---------------- suit visor geometry (head coords, eye at origin) ----------------

fn build_suit_frame() -> (Vec<f32>, Vec<u32>) {
    let mut b = Builder::new();
    let dark = rgb(0x161a20);
    let gold = rgb(0xc9973f);
    // Brow bar + gold trim + close top pad.
    b.add_box([0.0, 0.150, -0.27], [0.66, 0.060, 0.07], dark, 0.0, 1.0);
    b.add_box([0.0, 0.116, -0.262], [0.62, 0.014, 0.03], gold, 0.35, 1.0);
    b.add_box([0.0, 0.188, -0.24], [0.60, 0.040, 0.05], rgb(0x101318), 0.0, 1.0);
    // Projector housing notch (diamond window, lit diamond is a later slot).
    let hous = mat_mul(
        &mat_mul(&mat_translation([0.0, 0.098, -0.295]), &mat_rot_z(PI32 / 4.0)),
        &mat_scale([0.055, 0.055, 0.025]),
    );
    b.box_xf(&hous, rgb(0x0d1015), 0.0, 1.0);
    // Temple bars + inner seals, cheek pads, chin bar.
    for side in [-1.0f32, 1.0] {
        b.add_box([side * 0.315, 0.0, -0.265], [0.07, 0.36, 0.07], dark, 0.0, 1.0);
        b.add_box([side * 0.272, 0.0, -0.250], [0.03, 0.32, 0.04], rgb(0x232a33), 0.0, 1.0);
        let cheek = mat_mul(
            &mat_mul(&mat_translation([side * 0.26, -0.145, -0.255]), &mat_rot_z(-side * 0.12)),
            &mat_scale([0.16, 0.085, 0.06]),
        );
        b.box_xf(&cheek, rgb(0x1a1f26), 0.0, 1.0);
        // Corner screws + lower indicator housings.
        b.add_box([side * 0.30, 0.165, -0.230], [0.012, 0.012, 0.008], rgb(0x77828c), 0.3, 1.0);
        b.add_box([side * 0.20, -0.155, -0.260], [0.04, 0.018, 0.02], rgb(0x0d1015), 0.0, 1.0);
    }
    b.add_box([0.0, -0.185, -0.245], [0.56, 0.075, 0.07], rgb(0x14181e), 0.0, 1.0);
    b.add_box([0.0, -0.143, -0.238], [0.50, 0.010, 0.02], gold, 0.3, 1.0);
    // Chin vents + mic boom.
    for vx in [-0.06f32, 0.0, 0.06] {
        b.add_box([vx, -0.188, -0.205], [0.035, 0.008, 0.005], rgb(0x39424d), 0.1, 1.0);
    }
    b.rod([0.10, -0.17, -0.25], [0.16, -0.10, -0.27], 0.008, rgb(0x101318), 0.0, 1.0, 6);
    b.add_box([0.17, -0.095, -0.27], [0.03, 0.02, 0.02], rgb(0x14181e), 0.0, 1.0);
    b.finish()
}

fn build_suit_projector() -> (Vec<f32>, Vec<u32>) {
    let mut b = Builder::new();
    let cyan = rgb(0x54e0ff);
    let diamond = mat_mul(
        &mat_mul(&mat_translation([0.0, 0.098, -0.285]), &mat_rot_z(PI32 / 4.0)),
        &mat_scale([0.026, 0.026, 0.012]),
    );
    b.box_xf(&diamond, cyan, 1.0, 1.0);
    let core = mat_mul(
        &mat_mul(&mat_translation([0.0, 0.098, -0.277]), &mat_rot_z(PI32 / 4.0)),
        &mat_scale([0.010, 0.010, 0.006]),
    );
    b.box_xf(&core, rgb(0xe8fbff), 1.0, 1.0);
    b.finish()
}

fn build_suit_glass() -> (Vec<f32>, Vec<u32>) {
    let mut b = Builder::new();
    let n = [0.0, 0.0, 1.0];
    let tint = rgb(0x9fd4e0);
    b.quad(
        [
            [-0.36, -0.21, -0.34],
            [0.36, -0.21, -0.34],
            [0.36, 0.21, -0.34],
            [-0.36, 0.21, -0.34],
        ],
        n,
        tint,
        0.04,
        1.0,
    );
    // Diagonal sheen strip across the upper-left of the visor.
    let (s, c) = 0.55f32.sin_cos();
    let u = [c, s];
    let v = [-s, c];
    let ctr = [-0.08f32, 0.05];
    let corner = |su: f32, sv: f32| [ctr[0] + u[0] * su * 0.17 + v[0] * sv * 0.028, ctr[1] + u[1] * su * 0.17 + v[1] * sv * 0.028, -0.335];
    b.quad(
        [corner(-1.0, -1.0), corner(1.0, -1.0), corner(1.0, 1.0), corner(-1.0, 1.0)],
        n,
        tint,
        0.10,
        0.45,
    );
    b.finish()
}

// ---------------- GPU uploads ----------------

struct GpuMesh {
    vertex_buf: wgpu::Buffer,
    index_buf: wgpu::Buffer,
    index_count: u32,
}

fn upload_mesh(device: &wgpu::Device, label: &'static str, verts: &[f32], indices: &[u32]) -> GpuMesh {
    let mut vbytes = Vec::with_capacity(verts.len() * 4);
    for v in verts {
        vbytes.extend_from_slice(&v.to_le_bytes());
    }
    let mut ibytes = Vec::with_capacity(indices.len() * 4);
    for i in indices {
        ibytes.extend_from_slice(&i.to_le_bytes());
    }
    GpuMesh {
        vertex_buf: device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some(label),
            contents: &vbytes,
            usage: wgpu::BufferUsages::VERTEX,
        }),
        index_buf: device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some(label),
            contents: &ibytes,
            usage: wgpu::BufferUsages::INDEX,
        }),
        index_count: indices.len() as u32,
    }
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

/// Head-space projection + camera basis matrix (columns right/up/-fwd).
/// Yaw/pitch only: yaw 0 faces -Z, positive yaw toward +X, pitch up > 0,
/// fov_y in radians (values > 3.5 treated as degrees, like terrain_render).
fn head_setup(cam: &Camera) -> (Mat4, Mat4) {
    let (sy, cy) = cam.yaw.sin_cos();
    let (sp, cp) = cam.pitch.sin_cos();
    let fwd = [sy * cp, sp, -cy * cp];
    let right0 = [cy, 0.0, sy];
    let up0 = vcross(right0, fwd);
    // Lighting basis carries the same camera roll as the world passes.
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
    let basis: Mat4 = [
        [right[0], up[0], -fwd[0], 0.0],
        [right[1], up[1], -fwd[1], 0.0],
        [right[2], up[2], -fwd[2], 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    (proj, basis)
}

fn draw_mesh(
    pass: &mut wgpu::RenderPass<'_>,
    pipe: &wgpu::RenderPipeline,
    group: &wgpu::BindGroup,
    slot: u32,
    mesh: &GpuMesh,
) {
    if mesh.index_count == 0 {
        return;
    }
    pass.set_pipeline(pipe);
    pass.set_bind_group(0, group, &[slot * SLOT_SIZE]);
    pass.set_vertex_buffer(0, mesh.vertex_buf.slice(..));
    pass.set_index_buffer(mesh.index_buf.slice(..), wgpu::IndexFormat::Uint32);
    pass.draw_indexed(0..mesh.index_count, 0, 0..1);
}

// ---------------- renderer ----------------

pub struct CockpitRenderer {
    queue: wgpu::Queue,
    uniform_buf: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    opaque_pipe: wgpu::RenderPipeline,
    glass_pipe: wgpu::RenderPipeline,
    static_mesh: GpuMesh,
    compass_mesh: GpuMesh,
    symbol_mesh: GpuMesh,
    asi_needle: GpuMesh,
    alt_long: GpuMesh,
    alt_short: GpuMesh,
    vsi_needle: GpuMesh,
    rpm_needle: GpuMesh,
    throttle_lever: GpuMesh,
    stall_lamp: GpuMesh,
    burner_lamp: GpuMesh,
    suit_frame: GpuMesh,
    suit_projector: GpuMesh,
    suit_glass: GpuMesh,
    attitude_vbuf: wgpu::Buffer,
    attitude_ibuf: wgpu::Buffer,
    attitude_index_count: u32,
}

impl CockpitRenderer {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("cockpit"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });
        let uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("cockpit-uniforms"),
            size: SLOT_SIZE as u64 * NUM_SLOTS as u64,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let min_size = std::num::NonZeroU64::new(UNIFORM_BYTES as u64);
        let bind_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("cockpit-uniforms-layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: true,
                    min_binding_size: min_size,
                },
                count: None,
            }],
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("cockpit-uniforms-bg"),
            layout: &bind_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::Buffer(wgpu::BufferBinding {
                    buffer: &uniform_buf,
                    offset: 0,
                    size: min_size,
                }),
            }],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("cockpit-pipeline-layout"),
            bind_group_layouts: &[&bind_layout],
            push_constant_ranges: &[],
        });
        let vc_layout = wgpu::VertexBufferLayout {
            array_stride: 44,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 36, shader_location: 3, format: wgpu::VertexFormat::Float32 },
                wgpu::VertexAttribute { offset: 40, shader_location: 4, format: wgpu::VertexFormat::Float32 },
            ],
        };
        let alpha_blend = wgpu::BlendState {
            color: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::SrcAlpha,
                dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                operation: wgpu::BlendOperation::Add,
            },
            alpha: wgpu::BlendComponent {
                src_factor: wgpu::BlendFactor::One,
                dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
                operation: wgpu::BlendOperation::Add,
            },
        };
        // No depth-stencil state at all: no depth attachment in the pass,
        // depth test disabled, nothing written (see module docs).
        let mk_pipe = |label: &'static str, fs: &'static str, blend: Option<wgpu::BlendState>| {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some("vs"),
                    compilation_options: Default::default(),
                    buffers: &[vc_layout.clone()],
                },
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some(fs),
                    compilation_options: Default::default(),
                    targets: &[Some(wgpu::ColorTargetState {
                        format,
                        blend,
                        write_mask: wgpu::ColorWrites::ALL,
                    })],
                }),
                primitive: wgpu::PrimitiveState { cull_mode: None, ..Default::default() },
                depth_stencil: None,
                multisample: wgpu::MultisampleState::default(),
                cache: None,
                multiview: None,
            })
        };
        let opaque_pipe = mk_pipe("cockpit-opaque", "opaque_fs", None);
        let glass_pipe = mk_pipe("cockpit-glass", "glass_fs", Some(alpha_blend));

        let cream = rgb(0xe6f2f7);
        let orange = rgb(0xffb234);
        let (sv, si) = build_aircraft_static();
        let (cv, ci) = build_compass_card();
        let (yv, yi) = build_attitude_symbol();
        let (av, ai) = needle_mesh(0.058, 0.005, cream);
        let (alv, ali) = needle_mesh(0.062, 0.005, cream);
        let (asv, asi) = needle_mesh(0.040, 0.005, orange);
        let (vv, vi) = needle_mesh(0.058, 0.005, cream);
        let (rv, ri) = needle_mesh(0.024, 0.004, orange);
        let (tv, ti) = build_throttle_lever();
        let (stv, sti) = lamp_mesh(rgb(0xe1543e));
        let (blv, bli) = lamp_mesh(rgb(0xe8862e));
        let (sfv, sfi) = build_suit_frame();
        let (spv, spi) = build_suit_projector();
        let (sgv, sgi) = build_suit_glass();

        // Dynamic attitude buffers (rewritten per frame, small and cheap).
        let attitude_vbuf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("cockpit-attitude-verts"),
            size: 192 * 44,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let attitude_ibuf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("cockpit-attitude-indices"),
            size: 768 * 4,
            usage: wgpu::BufferUsages::INDEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        Self {
            queue: queue.clone(),
            uniform_buf,
            bind_group,
            opaque_pipe,
            glass_pipe,
            static_mesh: upload_mesh(device, "cockpit-static", &sv, &si),
            compass_mesh: upload_mesh(device, "cockpit-compass", &cv, &ci),
            symbol_mesh: upload_mesh(device, "cockpit-symbol", &yv, &yi),
            asi_needle: upload_mesh(device, "cockpit-asi-needle", &av, &ai),
            alt_long: upload_mesh(device, "cockpit-alt-long", &alv, &ali),
            alt_short: upload_mesh(device, "cockpit-alt-short", &asv, &asi),
            vsi_needle: upload_mesh(device, "cockpit-vsi-needle", &vv, &vi),
            rpm_needle: upload_mesh(device, "cockpit-rpm-needle", &rv, &ri),
            throttle_lever: upload_mesh(device, "cockpit-throttle", &tv, &ti),
            stall_lamp: upload_mesh(device, "cockpit-stall-lamp", &stv, &sti),
            burner_lamp: upload_mesh(device, "cockpit-burner-lamp", &blv, &bli),
            suit_frame: upload_mesh(device, "suit-frame", &sfv, &sfi),
            suit_projector: upload_mesh(device, "suit-projector", &spv, &spi),
            suit_glass: upload_mesh(device, "suit-glass", &sgv, &sgi),
            attitude_vbuf,
            attitude_ibuf,
            attitude_index_count: 0,
        }
    }

    fn write_slot(&self, slot: u32, proj: &Mat4, basis: &Mat4, model: &Mat4, params: [f32; 4]) {
        let mut data = [0u8; UNIFORM_BYTES];
        put_mat4x4(&mut data, 0, proj);
        put_mat4x4(&mut data, 64, model);
        put_mat4x4(&mut data, 128, basis);
        put_vec4(&mut data, 192, [SUN_DIR[0], SUN_DIR[1], SUN_DIR[2], GOLD]);
        put_vec4(&mut data, 208, params);
        self.queue.write_buffer(&self.uniform_buf, slot as u64 * SLOT_SIZE as u64, &data);
    }

    pub fn render_aircraft(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        cam: &Camera,
        f: &crate::flight::Flight,
        time: f32,
    ) {
        let (proj, basis) = head_setup(cam);
        let pm = panel_matrix();
        let bank = f.bank as f32;
        // Panel fixed to the airframe: the world camera now carries the
        // bank (`cam.roll` = -bank damped, cockpit mode), and this pass
        // uses its own head projection, so on-screen panel roll = this
        // head-space roll. Compensated value = old head roll (-bank)
        // minus the roll now carried by the camera (-bank) = 0: gauges
        // stay level on screen while the horizon outside tilts by bank.
        let roll = mat_rot_z(0.0);
        let place = |u: f32, v: f32, w: f32, local: &Mat4| -> Mat4 {
            mat_mul(&roll, &mat_mul(&panel_place(&pm, u, v, w), local))
        };
        let base = [time, 1.0, 1.0, 0.0];

        // ---- instrument values (TS instruments() mappings) ----
        let plane = f.plane();
        let max_kt = if plane.dial > 0.0 { plane.dial } else { 200.0 };
        let asi_frac = clamp01((f.speed * 1.94384 / max_kt) as f32);
        let asi_canvas = -2.54 + 5.08 * asi_frac;
        let feet = (f.pos.y * 3.28084) as f32;
        let alt_long_canvas = (feet * 0.001 * TAU32).rem_euclid(TAU32);
        let alt_short_canvas = (feet * 0.0001 * TAU32).rem_euclid(TAU32);
        let vsi_canvas = -PI32 / 2.0 + (f.vel.y as f32 * 0.266).clamp(-2.7, 2.7);
        let rpm_canvas = -2.4 + 4.8 * clamp01(f.engine as f32);
        let heading = f.course as f32;
        let pitch = f.pitch() as f32;
        let throttle = clamp01(f.throttle as f32);

        // ---- rebuild the clipped attitude disc ----
        let (averts, aindices) = build_attitude_geometry(bank, pitch);
        let mut vbytes = Vec::with_capacity(averts.len() * 4);
        for v in &averts {
            vbytes.extend_from_slice(&v.to_le_bytes());
        }
        let mut ibytes = Vec::with_capacity(aindices.len() * 4);
        for i in &aindices {
            ibytes.extend_from_slice(&i.to_le_bytes());
        }
        self.queue.write_buffer(&self.attitude_vbuf, 0, &vbytes);
        self.queue.write_buffer(&self.attitude_ibuf, 0, &ibytes);
        self.attitude_index_count = aindices.len() as u32;

        // ---- uniform slots ----
        self.write_slot(SLOT_STATIC, &proj, &basis, &roll, base);
        self.write_slot(
            SLOT_COMPASS,
            &proj,
            &basis,
            &place(COMPASS_U, DIAL_V, 0.011, &mat_rot_z(heading)),
            base,
        );
        self.write_slot(
            SLOT_ATTITUDE,
            &proj,
            &basis,
            &place(ATT_U, DIAL_V, 0.010, &mat_identity()),
            base,
        );
        self.write_slot(SLOT_ATT_SYMBOL, &proj, &basis, &roll, base);
        let needle = |slot: u32, u: f32, v: f32, len: f32, canvas: f32| {
            let m = place(u, v, 0.011, &mat_rot_z(-canvas));
            let _ = len;
            self.write_slot(slot, &proj, &basis, &m, base);
        };
        needle(SLOT_ASI, ASI_U, DIAL_V, 0.058, asi_canvas);
        needle(SLOT_ALT_LONG, ALT_U, DIAL_V, 0.062, alt_long_canvas);
        needle(SLOT_ALT_SHORT, ALT_U, DIAL_V, 0.040, alt_short_canvas);
        needle(SLOT_VSI, VSI_U, DIAL_V, 0.058, vsi_canvas);
        needle(SLOT_RPM, RPM_U, RPM_V, 0.024, rpm_canvas);
        // Throttle lever travels along the quadrant slot with f.throttle.
        let lever_t = mat_translation([0.0, (throttle - 0.5) * 0.052, 0.0]);
        self.write_slot(
            SLOT_THROTTLE,
            &proj,
            &basis,
            &place(QUAD_U, QUAD_V, 0.013, &lever_t),
            base,
        );
        // Warning lamps: stall blinks when stalled, burner lamp follows AB.
        let stall_i = if f.stall {
            (2.2 + (time * 18.0).sin() * 0.8).max(0.4)
        } else {
            0.05
        };
        self.write_slot(
            SLOT_STALL_LAMP,
            &proj,
            &basis,
            &place(LAMP_U0, LAMP_V, 0.010, &mat_identity()),
            [time, stall_i, 1.0, 0.0],
        );
        let burner_i = 0.08 + clamp01(f.burner as f32) * 2.4;
        self.write_slot(
            SLOT_BURNER_LAMP,
            &proj,
            &basis,
            &place(LAMP_U0 + 4.0 * LAMP_DU, LAMP_V, 0.010, &mat_identity()),
            [time, burner_i, 1.0, 0.0],
        );

        // ---- pass: colour only (no depth attachment), painter's order ----
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("cockpit-aircraft"),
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
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_STATIC, &self.static_mesh);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_COMPASS, &self.compass_mesh);
        // Attitude disc (dynamic buffers) between face and fixed symbol.
        if self.attitude_index_count > 0 {
            pass.set_pipeline(&self.opaque_pipe);
            pass.set_bind_group(0, &self.bind_group, &[SLOT_ATTITUDE * SLOT_SIZE]);
            pass.set_vertex_buffer(0, self.attitude_vbuf.slice(..));
            pass.set_index_buffer(self.attitude_ibuf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.attitude_index_count, 0, 0..1);
        }
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_ATT_SYMBOL, &self.symbol_mesh);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_ASI, &self.asi_needle);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_ALT_LONG, &self.alt_long);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_ALT_SHORT, &self.alt_short);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_VSI, &self.vsi_needle);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_RPM, &self.rpm_needle);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_THROTTLE, &self.throttle_lever);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_STALL_LAMP, &self.stall_lamp);
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_BURNER_LAMP, &self.burner_lamp);
    }

    pub fn render_suit_visor(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        cam: &Camera,
        s: &crate::suit::SuitFlight,
        time: f32,
    ) {
        let (proj, basis) = head_setup(cam);
        // Helmet/visor frame is fixed to the head: the visor camera now
        // carries the full damped bank (`cam.roll` = -bank), and this
        // overlay's on-screen roll is exactly its head-space roll, so the
        // compensated head roll is 0 (old -0.35*bank roll removed; the
        // frame stays static on screen while the world tilts by bank).
        let roll = mat_rot_z(0.0);
        let base = [time, 1.0, 1.0, 0.0];

        // Projector brightness from telemetry: mach/boost raise it, a nearly
        // empty boost charge dims it; gamma gives the projector a slight
        // vertical lag inside the helmet.
        let mach = (s.suit.mach as f32).clamp(0.0, 2.0);
        let pulse = if s.suit.boosting {
            1.6 + 0.7 * (time * 11.0).sin()
        } else {
            1.0
        };
        let dim = if s.suit.charge < 0.15 { 0.45 } else { 1.0 };
        let proj_i = ((1.1 + mach * 0.8) * pulse * dim + (s.suit.saturation as f32).clamp(0.0, 1.0) * 0.5).clamp(0.2, 3.5);
        let lag = mat_translation([0.0, -(s.gamma as f32).clamp(-1.0, 1.0) * 0.015, 0.0]);
        let proj_model = mat_mul(&roll, &lag);
        let glass_a = 0.5 + clamp01(s.suit.boost as f32) * 0.5;

        self.write_slot(SLOT_SUIT_FRAME, &proj, &basis, &roll, base);
        self.write_slot(SLOT_SUIT_PROJECTOR, &proj, &basis, &proj_model, [time, proj_i, 1.0, 0.0]);
        self.write_slot(SLOT_SUIT_GLASS, &proj, &basis, &roll, [time, 1.0, glass_a, 0.0]);

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("cockpit-suit-visor"),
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
        draw_mesh(&mut pass, &self.opaque_pipe, &self.bind_group, SLOT_SUIT_FRAME, &self.suit_frame);
        draw_mesh(
            &mut pass,
            &self.opaque_pipe,
            &self.bind_group,
            SLOT_SUIT_PROJECTOR,
            &self.suit_projector,
        );
        draw_mesh(&mut pass, &self.glass_pipe, &self.bind_group, SLOT_SUIT_GLASS, &self.suit_glass);
    }
}
