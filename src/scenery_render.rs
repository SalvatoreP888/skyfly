//! wgpu scenery renderer: baked bridge / villages / airfields / trees /
//! turbines / boats / course rings. Port of TS `src/render/{scenery,
//! airfields, grounds, woodland, batch}.ts` (see module notes inline).
//!
//! Integration (orchestrator wires `lib.rs`):
//! ```ignore
//! pub mod scenery_render;
//! let mut world = World::load_default();
//! let mut scenery = SceneryRenderer::new(&device, &queue, format, &mut world);
//! scenery.resize(&device, config.width, config.height);
//! // per frame, after terrain.render(...), same encoder, before submit:
//! scenery.set_course(Some(course.index)); // None hides rings
//! scenery.render(&mut encoder, &view, &cam, time);
//! ```
//! `new` registers all scenery obstacles into `world` (bridge piers,
//! lighthouses, turbines, buildings, trees, ...) exactly like the TS build.
//!
//! Depth note: `render` uses this renderer's *own* depth texture (call
//! `resize` with the surface size first; it is a no-op until then, like
//! `TerrainRenderer`). For correct occlusion against the terrain depth,
//! prefer [`SceneryRenderer::render_with_depth_view`] with the terrain's
//! depth view (requires the terrain pass to store, not discard, depth).

use crate::course::GATES;
use crate::math::{mix, smooth, Vec3, Rng, TAU};
use crate::terrain_render::Camera;
use crate::world::{from_strip, to_strip, Strip, World, BRIDGE_H, BRIDGE_TOWER, BRIDGE_WIDTH, BRIDGE_X, BRIDGE_Z, STRIPS};
use wgpu::util::DeviceExt;

const NEAR: f32 = 1.0;
const FAR: f32 = 100_000.0;
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
const SUN_DIR: [f32; 3] = [0.706, 0.269, -0.655];
const GOLD: f32 = 0.7;
const UNIFORM_SIZE: u64 = 160;
const MODEL_UNIFORM_SIZE: u64 = 80;

const CREAM: u32 = 0xc7c4b9;
const RED: u32 = 0xad482b;
const INK: u32 = 0x263f50;
const SEA: u32 = 0x488f9e;
const IRON: u32 = 0x435460;
const AF_RED: u32 = 0xe24c32;
const PALE: u32 = 0xedeee2;
const DARK: u32 = 0x294454;

// ---------------------------------------------------------------- shaders

const COMMON_WGSL: &str = r#"
struct Uniforms {
    view_proj: mat4x4<f32>,
    cam_pos: vec4<f32>,
    sun_dir: vec4<f32>,
    cam_right: vec4<f32>,
    cam_up: vec4<f32>,
    cam_fwd: vec4<f32>,
    params: vec4<f32>, // x tan(fov/2), y aspect, z time, w gold
}
@group(0) @binding(0) var<uniform> u: Uniforms;

fn horizon_color(dir: vec3<f32>) -> vec3<f32> {
    let s = clamp(dot(dir, u.sun_dir.xyz), 0.0, 1.0);
    let blue = mix(vec3<f32>(0.798, 0.85, 0.861), vec3<f32>(1.0, 0.934, 0.798), pow(s, 5.0) * 0.85);
    let gold = mix(vec3<f32>(0.793, 0.71, 0.653), vec3<f32>(1.0, 0.772, 0.511), pow(s, 3.5));
    return mix(blue, gold, u.params.w);
}
fn apply_haze(col: vec3<f32>, rel: vec3<f32>) -> vec3<f32> {
    let d = length(rel);
    let dir = rel / max(d, 1.0);
    var f = 1.0 - exp(-d * 0.00008);
    f = max(f, smoothstep(14000.0, 16000.0, d));
    return mix(col, horizon_color(dir), clamp(f, 0.0, 1.0));
}
fn wrap_rel(rel: vec3<f32>) -> vec3<f32> {
    let p = 32768.0;
    return vec3<f32>(rel.x - p * floor(rel.x / p + 0.5), rel.y, rel.z - p * floor(rel.z / p + 0.5));
}
fn lighting(col0: vec3<f32>, n0: vec3<f32>) -> vec3<f32> {
    var n = n0;
    let l = length(n);
    if (l > 0.0001) { n = n0 / l; } else { n = vec3<f32>(0.0, 1.0, 0.0); }
    let diff = max(dot(n, u.sun_dir.xyz), 0.0);
    let hemi = mix(vec3<f32>(0.36, 0.33, 0.28), vec3<f32>(0.42, 0.52, 0.62), n.y * 0.5 + 0.5);
    let sun_col = mix(vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(1.0, 0.72, 0.50), u.params.w);
    return col0 * (hemi * 0.85 + sun_col * diff * 1.05);
}
fn dither(p: vec2<f32>) -> f32 {
    return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}
"#;

const SHADER_STATIC_MAIN: &str = r#"
struct In {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
}
struct Out {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) rel: vec3<f32>,
}
@vertex
fn vs_main(input: In) -> Out {
    var out: Out;
    let rel = wrap_rel(input.pos - u.cam_pos.xyz);
    out.clip = u.view_proj * vec4<f32>(rel, 1.0);
    out.color = input.color;
    out.normal = input.normal;
    out.rel = rel;
    return out;
}
@fragment
fn fs_main(v: Out) -> @location(0) vec4<f32> {
    var col = apply_haze(lighting(v.color, v.normal), v.rel);
    col += (dither(v.clip.xy) - 0.5) / 255.0;
    return vec4<f32>(col, 1.0);
}
"#;

fn shader_static() -> String {
    format!("{COMMON_WGSL}{SHADER_STATIC_MAIN}")
}

const SHADER_TREE_MAIN: &str = r#"
@group(1) @binding(0) var foliage: texture_2d<f32>;
@group(1) @binding(1) var foliage_samp: sampler;
struct TreeIn {
    @location(0) pos: vec3<f32>,
    @location(1) uv: vec2<f32>,
    @location(2) data: vec3<f32>, // x tree height, y bright, z phase
}
struct TreeOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) rel: vec3<f32>,
    @location(2) bright: f32,
}
@vertex
fn vs_tree(input: TreeIn) -> TreeOut {
    var out: TreeOut;
    var at = input.pos;
    let bend = input.uv.y * input.uv.y;
    let ph = input.data.z;
    let hh = input.data.x;
    at.x += (sin(u.params.z * 1.35 + ph) * 0.6 + sin(u.params.z * 2.3 + ph * 1.7) * 0.4) * bend * hh * 0.012;
    at.z += cos(u.params.z * 1.07 + ph * 1.3) * bend * hh * 0.008;
    let rel = wrap_rel(at - u.cam_pos.xyz);
    out.clip = u.view_proj * vec4<f32>(rel, 1.0);
    out.uv = input.uv;
    out.rel = rel;
    out.bright = input.data.y;
    return out;
}
@fragment
fn fs_tree(v: TreeOut) -> @location(0) vec4<f32> {
    let c = textureSample(foliage, foliage_samp, v.uv);
    if (c.a < 0.39) { discard; }
    let rgb = c.rgb / max(c.a, 0.52);
    let gold = u.params.w;
    let light = (0.42 + 0.59 * v.uv.y) * (0.69 + v.bright * 0.44);
    var tint = mix(vec3<f32>(0.847, 0.912, 0.838), vec3<f32>(0.852, 0.649, 0.548), gold);
    tint *= mix(vec3<f32>(0.92, 1.0, 0.88), vec3<f32>(1.07, 0.99, 0.87), fract(v.bright * 7.31));
    var col = apply_haze(rgb * tint * light, v.rel);
    return vec4<f32>(col, 1.0);
}
"#;

fn shader_tree() -> String {
    format!("{COMMON_WGSL}{SHADER_TREE_MAIN}")
}

const SHADER_OBJECT_MAIN: &str = r#"
struct ModelU {
    m: mat4x4<f32>,
    tint: vec4<f32>,
}
@group(1) @binding(0) var<uniform> model: ModelU;
struct ObjIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
}
struct ObjOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) rel: vec3<f32>,
}
@vertex
fn vs_obj(input: ObjIn) -> ObjOut {
    var out: ObjOut;
    let world = (model.m * vec4<f32>(input.pos, 1.0)).xyz;
    let rel = wrap_rel(world - u.cam_pos.xyz);
    out.clip = u.view_proj * vec4<f32>(rel, 1.0);
    let nm = mat3x3<f32>(model.m[0].xyz, model.m[1].xyz, model.m[2].xyz);
    out.normal = nm * input.normal;
    out.color = input.color * model.tint.rgb;
    out.rel = rel;
    return out;
}
@fragment
fn fs_obj(v: ObjOut) -> @location(0) vec4<f32> {
    var col = apply_haze(lighting(v.color, v.normal), v.rel);
    col += (dither(v.clip.xy) - 0.5) / 255.0;
    return vec4<f32>(col, 1.0);
}
@fragment
fn fs_ring(v: ObjOut) -> @location(0) vec4<f32> {
    var col = v.color;
    col += (dither(v.clip.xy) - 0.5) / 255.0;
    return vec4<f32>(col, model.tint.a);
}
"#;

fn shader_object() -> String {
    format!("{COMMON_WGSL}{SHADER_OBJECT_MAIN}")
}

// ---------------------------------------------------------------- CPU math

fn v3(x: f64, y: f64, z: f64) -> Vec3 {
    Vec3::new(x, y, z)
}
fn rot_x(p: Vec3, a: f64) -> Vec3 {
    let (s, c) = a.sin_cos();
    v3(p.x, p.y * c - p.z * s, p.y * s + p.z * c)
}
fn rot_y(p: Vec3, a: f64) -> Vec3 {
    let (s, c) = a.sin_cos();
    v3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c)
}
fn rot_z(p: Vec3, a: f64) -> Vec3 {
    let (s, c) = a.sin_cos();
    v3(p.x * c - p.y * s, p.x * s + p.y * c, p.z)
}
/// three.js Euler 'YXZ': R = Ry * Rx * Rz.
fn euler_yxz(p: Vec3, rx: f64, ry: f64, rz: f64) -> Vec3 {
    rot_y(rot_x(rot_z(p, rz), rx), ry)
}
/// sRGB EOTF: display-referred channel -> linear light.
fn lin(c: f32) -> f32 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
fn hex_rgb(c: u32) -> [f32; 3] {
    [
        lin(((c >> 16) & 0xff) as f32 / 255.0),
        lin(((c >> 8) & 0xff) as f32 / 255.0),
        lin((c & 0xff) as f32 / 255.0),
    ]
}

/// TS noise() / hash() port (crate::math has no noise helper).
fn hash2(x: i32, y: i32) -> f64 {
    let mut h = x.wrapping_mul(0x8da6b343u32 as i32) ^ y.wrapping_mul(0xd8163841u32 as i32);
    let hu = h as u32;
    h = ((hu ^ (hu >> 13)) as i32).wrapping_mul(0x85ebca6bu32 as i32);
    let hu2 = h as u32;
    ((hu2 ^ (hu2 >> 16)) as u32 as f64) / 4294967296.0
}
fn noise(x: f64, y: f64, mask: i32) -> f64 {
    let i = x.floor() as i32;
    let j = y.floor() as i32;
    let u = smooth(0.0, 1.0, x - i as f64);
    let v = smooth(0.0, 1.0, y - j as f64);
    mix(
        mix(hash2(i & mask, j & mask), hash2((i + 1) & mask, j & mask), u),
        mix(hash2(i & mask, (j + 1) & mask), hash2((i + 1) & mask, (j + 1) & mask), u),
        v,
    )
}
/// WGSL hash12() evaluated on CPU (fract = x - floor(x)).
fn hash12(x: f64, y: f64) -> f64 {
    let v = (x * 127.1 + y * 311.7).sin() * 43758.5453;
    v - v.floor()
}

// ---------------------------------------------------------------- Batch

#[derive(Clone, Copy)]
struct Xform {
    m: [[f64; 3]; 3],
    t: Vec3,
}
impl Xform {
    /// three Matrix4().makeRotationY(yaw).scale(s).setPosition(p): M = R * sI.
    fn yaw_scale_pos(yaw: f64, s: f64, p: Vec3) -> Self {
        let (sn, cs) = yaw.sin_cos();
        Xform {
            m: [[cs * s, 0.0, sn * s], [0.0, s, 0.0], [-sn * s, 0.0, cs * s]],
            t: p,
        }
    }
    fn rz(a: f64) -> Self {
        let (s, c) = a.sin_cos();
        Xform { m: [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]], t: Vec3::ZERO }
    }
    fn apply_point(&self, p: Vec3) -> Vec3 {
        self.apply_dir(p).add(self.t)
    }
    fn apply_dir(&self, p: Vec3) -> Vec3 {
        v3(
            self.m[0][0] * p.x + self.m[0][1] * p.y + self.m[0][2] * p.z,
            self.m[1][0] * p.x + self.m[1][1] * p.y + self.m[1][2] * p.z,
            self.m[2][0] * p.x + self.m[2][1] * p.y + self.m[2][2] * p.z,
        )
    }
}

/// Port of the TS Batch: box / ball / rod / tri merged into one indexed
/// pos+normal+color buffer, with an optional world transform.
struct Batch {
    positions: Vec<f32>,
    normals: Vec<f32>,
    colors: Vec<f32>,
    indices: Vec<u32>,
    transform: Option<Xform>,
}
impl Batch {
    fn new() -> Self {
        Batch { positions: Vec::new(), normals: Vec::new(), colors: Vec::new(), indices: Vec::new(), transform: None }
    }
    fn push_vert(&mut self, p: Vec3, n: Vec3, c: [f32; 3]) -> u32 {
        let (pp, nn) = match self.transform {
            Some(xf) => (xf.apply_point(p), xf.apply_dir(n)),
            None => (p, n),
        };
        let nn = nn.normalize();
        let idx = (self.positions.len() / 3) as u32;
        self.positions.extend_from_slice(&[pp.x as f32, pp.y as f32, pp.z as f32]);
        self.normals.extend_from_slice(&[nn.x as f32, nn.y as f32, nn.z as f32]);
        self.colors.extend_from_slice(&c);
        idx
    }
    fn quad(&mut self, a: u32, b: u32, c: u32, d: u32) {
        self.indices.extend_from_slice(&[a, b, c, a, c, d]);
    }
    fn box_col(&mut self, color: u32, x: f64, y: f64, z: f64, w: f64, h: f64, d: f64) {
        self.box_rot(color, x, y, z, w, h, d, 0.0, 0.0, 0.0);
    }
    fn box_rot(&mut self, color: u32, x: f64, y: f64, z: f64, w: f64, h: f64, d: f64, rx: f64, ry: f64, rz: f64) {
        let c = hex_rgb(color);
        let (hx, hy, hz) = (w * 0.5, h * 0.5, d * 0.5);
        let centre = v3(x, y, z);
        let faces: [(Vec3, [Vec3; 4]); 6] = [
            (v3(1.0, 0.0, 0.0), [v3(hx, -hy, hz), v3(hx, -hy, -hz), v3(hx, hy, -hz), v3(hx, hy, hz)]),
            (v3(-1.0, 0.0, 0.0), [v3(-hx, -hy, -hz), v3(-hx, -hy, hz), v3(-hx, hy, hz), v3(-hx, hy, -hz)]),
            (v3(0.0, 1.0, 0.0), [v3(-hx, hy, -hz), v3(hx, hy, -hz), v3(hx, hy, hz), v3(-hx, hy, hz)]),
            (v3(0.0, -1.0, 0.0), [v3(-hx, -hy, hz), v3(hx, -hy, hz), v3(hx, -hy, -hz), v3(-hx, -hy, -hz)]),
            (v3(0.0, 0.0, 1.0), [v3(-hx, -hy, hz), v3(hx, -hy, hz), v3(hx, hy, hz), v3(-hx, hy, hz)]),
            (v3(0.0, 0.0, -1.0), [v3(hx, -hy, -hz), v3(-hx, -hy, -hz), v3(-hx, hy, -hz), v3(hx, hy, -hz)]),
        ];
        for (n, corners) in faces {
            let nn = euler_yxz(n, rx, ry, rz);
            let mut ids = [0u32; 4];
            for (i, corner) in corners.iter().enumerate() {
                let p = euler_yxz(*corner, rx, ry, rz).add(centre);
                ids[i] = self.push_vert(p, nn, c);
            }
            self.quad(ids[0], ids[1], ids[2], ids[3]);
        }
    }
    fn ball(&mut self, color: u32, x: f64, y: f64, z: f64, w: f64, h: f64, d: f64) {
        self.ball_parts(color, x, y, z, w, h, d, 12);
    }
    fn ball_parts(&mut self, color: u32, x: f64, y: f64, z: f64, w: f64, h: f64, d: f64, parts: usize) {
        let c = hex_rgb(color);
        let ws = parts;
        let hs = ((parts as f64 * 0.65).floor() as usize).max(5);
        let centre = v3(x, y, z);
        let mut grid: Vec<u32> = Vec::with_capacity((ws + 1) * (hs + 1));
        for iy in 0..=hs {
            let phi = std::f64::consts::PI * iy as f64 / hs as f64;
            for ix in 0..=ws {
                let theta = TAU * ix as f64 / ws as f64;
                // three.js SphereGeometry point (radius 1)
                let u = v3(-theta.cos() * phi.sin(), phi.cos(), theta.sin() * phi.sin());
                let p = centre.add(v3(u.x * w, u.y * h, u.z * d));
                let n = v3(u.x / w.max(1e-6), u.y / h.max(1e-6), u.z / d.max(1e-6));
                grid.push(self.push_vert(p, n, c));
            }
        }
        for iy in 0..hs {
            for ix in 0..ws {
                let a = grid[iy * (ws + 1) + ix];
                let b = grid[iy * (ws + 1) + ix + 1];
                let cc = grid[(iy + 1) * (ws + 1) + ix];
                let dd = grid[(iy + 1) * (ws + 1) + ix + 1];
                self.quad(a, b, cc, dd);
            }
        }
    }
    fn rod(&mut self, color: u32, p: Vec3, q: Vec3, r: f64, r2: f64, parts: usize) {
        let axis = q.sub(p);
        let len = axis.length();
        if len < 0.00001 {
            return;
        }
        let c = hex_rgb(color);
        let dir = axis.scale(1.0 / len);
        let arb = if dir.y.abs() < 0.9 { Vec3::Y } else { v3(1.0, 0.0, 0.0) };
        let u = arb.cross(dir).normalize();
        let v = dir.cross(u);
        let mut bottom: Vec<u32> = Vec::with_capacity(parts + 1);
        let mut top: Vec<u32> = Vec::with_capacity(parts + 1);
        for i in 0..=parts {
            let a = TAU * i as f64 / parts as f64;
            let radial = u.scale(a.cos()).add(v.scale(a.sin()));
            bottom.push(self.push_vert(p.add(radial.scale(r)), radial, c));
            top.push(self.push_vert(q.add(radial.scale(r2)), radial, c));
        }
        for i in 0..parts {
            self.quad(bottom[i], bottom[i + 1], top[i], top[i + 1]);
        }
        // end caps (three CylinderGeometry is capped)
        let cb = self.push_vert(p, dir.scale(-1.0), c);
        let ct = self.push_vert(q, dir, c);
        let mut capb: Vec<u32> = Vec::with_capacity(parts + 1);
        let mut capt: Vec<u32> = Vec::with_capacity(parts + 1);
        for i in 0..=parts {
            let a = TAU * i as f64 / parts as f64;
            let radial = u.scale(a.cos()).add(v.scale(a.sin()));
            capb.push(self.push_vert(p.add(radial.scale(r)), dir.scale(-1.0), c));
            capt.push(self.push_vert(q.add(radial.scale(r2)), dir, c));
        }
        for i in 0..parts {
            self.indices.extend_from_slice(&[cb, capb[i + 1], capb[i]]);
            self.indices.extend_from_slice(&[ct, capt[i], capt[i + 1]]);
        }
    }
    fn tri(&mut self, color: u32, p: Vec3, q: Vec3, r: Vec3, double: bool) {
        let c = hex_rgb(color);
        let n = q.sub(p).cross(r.sub(p)).normalize();
        let a = self.push_vert(p, n, c);
        let b = self.push_vert(q, n, c);
        let cc = self.push_vert(r, n, c);
        self.indices.extend_from_slice(&[a, b, cc]);
        if double {
            self.indices.extend_from_slice(&[a, cc, b]);
        }
    }
    /// Interleaved pos+normal+color verts and indices.
    fn finish(&self) -> (Vec<f32>, Vec<u32>) {
        let n = self.positions.len() / 3;
        let mut verts = Vec::with_capacity(n * 9);
        for i in 0..n {
            verts.extend_from_slice(&self.positions[i * 3..i * 3 + 3]);
            verts.extend_from_slice(&self.normals[i * 3..i * 3 + 3]);
            verts.extend_from_slice(&self.colors[i * 3..i * 3 + 3]);
        }
        (verts, self.indices.clone())
    }
}

// ------------------------------------------------------- scenery pieces

fn suspension_bridge(world: &mut World, b: &mut Batch) {
    let (x, z, h, tower) = (BRIDGE_X, BRIDGE_Z, BRIDGE_H, BRIDGE_TOWER);
    let width = BRIDGE_WIDTH;
    let rr = width / 2.0;
    let deck = 0x3b5059u32;
    let red = 0x9f402a_u32;
    let cap = 0xf9aa66_u32;
    b.box_col(deck, x, h - 3.9, z, width, 7.8, 25.0);
    b.box_col(0xf1c26c, x, h + 0.053, z, width, 0.108, 0.41);
    for s in [-1.0f64, 1.0] {
        b.box_col(red, x, h - 2.0, z + s * 12.3, width, 6.0, 1.8);
        b.box_col(CREAM, x, h + 0.09, z + s * 10.0, width, 0.21, 0.49);
        for k in [-1.0f64, 1.0] {
            let xx = x + k * 460.0;
            let zz = z + s * 12.2;
            b.box_col(red, xx, tower * 0.5, zz, 20.0, tower, 8.5);
            b.box_col(cap, xx, tower - 3.57, zz, 20.3, 2.9, 8.7);
            b.box_col(INK, xx, 8.5, zz, 33.0, 17.0, 14.9);
            b.box_col(0xde5732, xx, tower - 6.0, z, 15.0, 9.0, 24.0);
            b.box_col(red, xx, h - 14.0, z, 14.0, 13.0, 26.0);
            b.box_col(red, xx, 52.0, z, 13.0, 8.0, 26.0);
        }
        let segs: [(f64, f64, f64, f64, i32); 3] = [
            (-rr, -460.0, h + 3.0, tower, 0),
            (-460.0, 460.0, h + 24.0, tower, 1),
            (460.0, rr, h + 3.0, tower, 2),
        ];
        for (left, right, minh, maxh, mode) in segs {
            let at = |i: f64| -> Vec3 {
                let u = i / 32.0;
                let t = if mode == 0 {
                    u
                } else if mode == 1 {
                    2.0 * u - 1.0
                } else {
                    1.0 - u
                };
                v3(x + mix(left, right, u), mix(minh, maxh - 1.0, t * t), z + s * 12.55)
            };
            for i in 0..32 {
                let a = at(i as f64);
                let q = at((i + 1) as f64);
                b.rod(red, a, q, 1.73, 1.73, 8);
                if i != 0 {
                    b.rod(0xe9976c, a, v3(a.x, h, a.z), 0.566, 0.566, 6);
                }
            }
        }
    }
    for d in [-991.0f64, -820.0, -640.0, 640.0, 820.0, 991.0] {
        b.box_col(0x788783, x + d, (h - 9.0) / 2.0, z, 13.0, h - 6.0, 21.0);
        world.add_obstacle(x + d, z, 10.0, h, "Bridge pier", -2.0);
    }
}

fn lighthouse(world: &mut World, b: &mut Batch, x: f64, z: f64) {
    let y = world.height(x, z);
    b.rod(0x888484, v3(x, y - 6.0, z), v3(x, y + 1.0, z), 18.0, 15.0, 15);
    for j in 0..4 {
        let jf = j as f64;
        b.rod(
            if j % 2 == 0 { CREAM } else { RED },
            v3(x, y + 1.0 + jf * 11.0, z),
            v3(x, y + 12.0 + jf * 11.0, z),
            8.0 - jf,
            7.0 - jf,
            16,
        );
    }
    b.rod(INK, v3(x, y + 45.0, z), v3(x, y + 47.0, z), 7.0, 7.0, 16);
    b.rod(0xffdf82, v3(x, y + 47.0, z), v3(x, y + 53.0, z), 4.8, 4.8, 16);
    for j in 0..8 {
        let a = (j as f64 * TAU) / 8.0;
        let (u, vv) = (x + a.cos() * 4.9, z + a.sin() * 4.9);
        b.rod(INK, v3(u, y + 47.0, vv), v3(u, y + 53.0, vv), 0.29, 0.29, 5);
    }
    b.rod(RED, v3(x, y + 53.0, z), v3(x, y + 58.0, z), 6.0, 0.58, 16);
    b.rod(INK, v3(x, y + 55.0, z), v3(x, y + 62.0, z), 0.16, 0.16, 7);
    b.box_col(CREAM, x + 12.0, y + 3.0, z, 10.0, 8.0, 14.0);
    b.box_col(RED, x + 12.0, y + 7.6, z, 12.0, 1.48, 16.0);
    world.add_obstacle(x, z, 6.1, y + 59.0, "Lighthouse", -2.0);
}

fn turbine(world: &mut World, b: &mut Batch, x: f64, z: f64, height: f64) -> Vec3 {
    let y = world.height(x, z);
    b.rod(CREAM, v3(x, y - 8.0, z), v3(x, y + height, z), 3.4, 1.5, 8);
    b.box_col(CREAM, x, y + height, z, 4.65, 4.65, 10.0);
    b.ball(0xf5f5d3, x, y + height, z + 5.0, 3.0, 3.0, 3.0);
    world.add_obstacle(x, z, 3.0, y + height + 2.0, "Wind turbine", -2.0);
    world.add_obstacle(x, z, 10.0, y + height + 27.0, "Turbine blades", y + height - 26.0);
    v3(x, y + height, z + 5.5)
}

fn boats(world: &mut World, b: &mut Batch, seed: u32, cx: f64, cz: f64, count: usize) {
    let mut r = Rng::new(seed);
    for i in 0..count {
        let x = cx + r.next_f64() * 1640.0 - 820.0;
        let z = cz + r.next_f64() * 1940.0 - 970.0;
        if world.height(x, z) > -7.0 {
            continue;
        }
        let yaw = r.next_f64() * TAU;
        let size = 0.58 + r.next_f64() * 0.79;
        b.transform = Some(Xform::yaw_scale_pos(yaw, size, v3(x, 0.0, z)));
        b.box_col(INK, 0.0, 0.7, 0.0, 4.75, 1.9, 14.0);
        b.box_col(CREAM, 0.0, 1.6, 0.0, 4.85, 0.7, 14.5);
        b.tri(CREAM, v3(-2.4, 1.94, -7.0), v3(2.4, 1.94, -7.0), v3(0.0, 1.94, -11.8), true);
        b.box_col(SEA, 0.0, 2.43, 0.86, 3.55, 1.23, 5.76);
        b.rod(INK, v3(0.0, 1.91, 0.0), v3(0.0, 19.0, 0.0), 0.123, 0.123, 5);
        b.tri(
            if i % 2 == 1 { 0xf5ce56 } else { CREAM },
            v3(0.0, 18.8, 0.0),
            v3(0.0, 3.2, 8.6),
            v3(0.83, 3.2, 0.58),
            true,
        );
        b.tri(
            if i % 3 != 0 { CREAM } else { RED },
            v3(0.14, 18.2, -0.37),
            v3(1.45, 3.63, -0.41),
            v3(0.14, 3.35, -6.81),
            true,
        );
        if i % 4 == 0 {
            b.tri(0x91e8df, v3(-2.0, 0.3, 3.0), v3(-6.0, 0.33, 24.0), v3(-2.69, 0.31, 16.0), true);
            b.tri(0x91e8df, v3(2.0, 0.32, 3.0), v3(6.0, 0.34, 24.0), v3(2.69, 0.33, 16.0), true);
        }
        world.add_obstacle(x, z, 2.52 * size, 19.0 * size, "Sailboat", -2.0);
        b.transform = None;
    }
}

// ---- cottages / villages (grounds.ts; Grounds texture stamps omitted:
// ---- the Rust terrain shader has no grounds channel, deviation noted)

const ROOFS: [u32; 8] = [0xa75c41, 0x785445, 0x956045, 0x555a5c, 0x68554a, 0x72716b, 0x514948, 0x854832];
const WALLS: [u32; 6] = [0xdad0b6, 0xb6aa91, 0xbac1be, 0xcdbb96, 0xb7aba0, 0x9c8972];

fn cottage(b: &mut Batch, r: &mut Rng, x: f64, y: f64, z: f64, yaw: f64, w: f64, d: f64, h: f64) -> f64 {
    b.transform = Some(Xform::yaw_scale_pos(yaw, 1.0, v3(x, y, z)));
    let roof = ROOFS[(r.next_f64() * ROOFS.len() as f64).floor() as usize];
    let wall = WALLS[(r.next_f64() * WALLS.len() as f64).floor() as usize];
    let start = b.positions.len() / 3;
    b.box_col(wall, 0.0, h / 2.0 - 2.0, 0.0, w * 2.0, h + 4.0, d * 2.0);
    for k in start..(b.positions.len() / 3) {
        if b.positions[k * 3 + 1] as f64 >= y {
            continue;
        }
        b.colors[k * 3] *= 0.39;
        b.colors[k * 3 + 1] *= 0.44;
        b.colors[k * 3 + 2] *= 0.51;
    }
    let ridge = 1.55 + r.next_f64() * 1.77;
    let ul = v3(0.0, h + ridge, -d - 0.53);
    let ur = v3(0.0, h + ridge, d + 0.53);
    for side in [-1.0f64, 1.0] {
        let l = v3(side * (w + 0.61), h, -d - 0.53);
        let q = v3(l.x, h, d + 0.53);
        if side == 1.0 {
            b.tri(roof, ul, ur, l, false);
            b.tri(roof, q, l, ur, false);
        } else {
            b.tri(roof, ul, l, ur, false);
            b.tri(roof, q, ur, l, false);
        }
        let p = v3(side * (w + 0.15), h - 2.45, -d * 0.74);
        let s = v3(p.x, h - 0.68, d * 0.74);
        b.tri(0x243641, p, v3(p.x, s.y, p.z), s, true);
        b.tri(0x243641, p, s, v3(s.x, p.y, s.z), true);
        b.tri(
            wall,
            if side == 1.0 { ur } else { ul },
            v3(-w - 0.42, h, side * (d + 0.52)),
            v3(w + 0.42, h, side * (d + 0.52)),
            true,
        );
        for i in -1..2i32 {
            let zz = side * (d + 0.15);
            let ww = w * 0.163;
            let a = v3(w * i as f64 * 0.61 - ww, h - 2.52, zz);
            let c = v3(w * i as f64 * 0.61 + ww, h - 0.81, zz);
            b.tri(0x344142, a, v3(c.x, a.y, zz), c, true);
            b.tri(0x344142, a, c, v3(a.x, c.y, zz), true);
        }
    }
    if r.next_f64() > 0.64 {
        b.box_col(0x827969, w * 0.52, h + 1.0, d * 0.47, 1.07, 4.4, 0.98);
    }
    b.transform = None;
    h + ridge
}

fn village(world: &mut World, b: &mut Batch, cx: f64, cz: f64, nx: f64, nz: f64, seed: u32) {
    let mut r = Rng::new(seed);
    let theta = (r.next_f64() - 0.5) * 1.12;
    let phase = r.next_f64() * TAU;
    let (s_th, c_th) = theta.sin_cos();
    let curve = |t: f64, k: f64| 19.0 * (0.0134 * t + phase).sin() + 7.0 * (0.0181 * t + phase + k).cos();
    let radius = nx * 12.0;
    let length = nz * 15.0;
    let gx = |u: f64, v: f64| cx + c_th * u + s_th * v;
    let gz = |u: f64, v: f64| cz + c_th * v - s_th * u;
    // streets (TS for-loop with rng in the increment, emulated exactly)
    let mut k = -radius;
    while k <= radius {
        let mut next = -length + r.next_f64() * 13.0;
        let mut v = -length;
        while v <= length {
            let vcur = v;
            v += 3.0;
            let v = vcur;
            let u = k + curve(v, k);
            let (ax, az) = (gx(u, v), gz(u, v));
            let surface = world.height(ax, az);
            if surface < 3.0 || surface > 145.0 {
                continue;
            }
            // grounds.lane(ax, az, 5.5) — texture stamp omitted (no channel)
            if v < next {
                continue;
            }
            next = v + 19.0 + r.next_f64() * 14.0;
            for sign in [-1.0f64, 1.0] {
                if r.next_f64() < 0.29 {
                    continue;
                }
                let width = 3.8 + r.next_f64() * 4.7;
                let depth = 3.41 + r.next_f64() * 4.65;
                let off = sign * (width + 7.0 + r.next_f64() * 6.8);
                let zz = v + (r.next_f64() - 0.5) * 8.0;
                let (x, z) = (gx(u + off, zz), gz(u + off, zz));
                let y = world.height(x, z);
                if y < 5.0
                    || y > 131.0
                    || (world.height(x + 10.0, z) - y).abs() > 3.18
                    || (world.height(x, z + 10.0) - y).abs() > 3.18
                {
                    continue;
                }
                let rad = width.max(depth);
                if !world.hit(x, y + 1.0, z, rad + 1.0).is_empty() || world.airfield(x, z, 84.0).is_some() {
                    continue;
                }
                let h = 3.31 + (r.next_f64() * 2.39).floor() * 2.9 + r.next_f64() * 1.22;
                let yaw = theta + ((curve(v + 3.0, k) - curve(v - 3.0, k)) / 6.0).atan() + (r.next_f64() - 0.5) * 0.32;
                let roof_h = cottage(b, &mut r, x, y, z, yaw, width, depth, h);
                world.add_obstacle(x, z, rad, y + roof_h, "Building", -2.0);
                // grounds.shade / stamp omitted (see module note)
            }
        }
        k += 61.0 + r.next_f64() * 21.0;
    }
    // cross streets: TS only stamps the grounds texture here; no geometry,
    // obstacles or rng consumption, so nothing to port beyond the check.
}

// ---- airfields (airfields.ts; runway = vertex-colour slab + markings)

fn af_obstacle(world: &mut World, s: &Strip, u: f64, v: f64, radius: f64, h: f64) {
    let (x, z) = from_strip(s, u, v);
    world.add_obstacle(x, z, radius, s.alt + h, "Airfield building", -2.0);
}

fn hangar(b: &mut Batch, world: &mut World, s: &Strip, x: f64, z: f64, color: u32) {
    b.box_col(PALE, x, 6.0, z, 38.0, 12.0, 49.0);
    b.box_col(color, x, 11.0, z, 38.5, 2.0, 49.4);
    b.box_col(IRON, x + 19.2, 4.79, z, 0.67, 9.57, 44.0);
    for k in -8..9 {
        b.box_col(0x70878a, x + 19.6, 4.89, z + k as f64 * 2.56, 0.49, 9.78, 2.46);
    }
    b.box_col(DARK, x - 19.2, 7.18, z, 0.33, 2.0, 31.0);
    for side in [-1.0f64, 1.0] {
        b.box_rot(0x879ba2, x, 13.38, z + side * 12.58, 40.0, 0.84, 25.81, side * 0.13, 0.0, 0.0);
        b.box_col(DARK, x, 7.18, z + side * 24.7, 31.0, 2.0, 0.33);
    }
    for dz in [-15.0f64, 0.0, 15.0] {
        af_obstacle(world, s, x, z + dz, 17.7, 14.0);
    }
}

/// Runway threshold designation numbers as flat white geometry (the Rust
/// port of the TS canvas numbers in airfields.ts `asphalt()`).
///
/// Local batch coords: x = across the runway (strip u), z = along the
/// runway (strip v); the batch transform already yaws by `-s.heading`.
/// `strip.number` is painted at the +z threshold — the end the flight
/// modes approach/take off from (`from_strip(s, 0, +length/2 + …)`, course
/// = heading) — and the reciprocal at the -z threshold, each rotated
/// 180° from the other so it reads upright to a pilot approaching that
/// threshold: digit tops point toward the runway centre, reading
/// direction is the approaching pilot's right. No obstacles are added.
fn threshold_numbers(b: &mut Batch, s: &Strip) {
    // 3x5 pixel font, rows top (digit-up) to bottom.
    fn pattern(d: u32) -> [[bool; 3]; 5] {
        match d {
            0 => [[1, 1, 1], [1, 0, 1], [1, 0, 1], [1, 0, 1], [1, 1, 1]],
            1 => [[0, 1, 0], [1, 1, 0], [0, 1, 0], [0, 1, 0], [1, 1, 1]],
            2 => [[1, 1, 1], [0, 0, 1], [1, 1, 1], [1, 0, 0], [1, 1, 1]],
            3 => [[1, 1, 1], [0, 0, 1], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
            4 => [[1, 0, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1], [0, 0, 1]],
            5 => [[1, 1, 1], [1, 0, 0], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
            6 => [[1, 1, 1], [1, 0, 0], [1, 1, 1], [1, 0, 1], [1, 1, 1]],
            7 => [[1, 1, 1], [0, 0, 1], [0, 0, 1], [0, 1, 0], [0, 1, 0]],
            8 => [[1, 1, 1], [1, 0, 1], [1, 1, 1], [1, 0, 1], [1, 1, 1]],
            _ => [[1, 1, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1], [1, 1, 1]], // 9
        }
        .map(|row| row.map(|v| v == 1))
    }
    // Digit 5.4m wide (3 x 1.8m cells); two digits + 1.2m gap = 12m group.
    // Height along the runway is elongated to 16.2m (5 x 3.24m cells),
    // matching the TS canvas proportions: `scale(-0.63, -1.35)` on a 26px
    // font squeezed to 26 units wide gives ~16m-wide, ~24m-tall glyphs
    // (a ~3:1 per-digit aspect), which survives the grazing-angle
    // foreshortening on approach that flattens a square 9m digit.
    const CELL_X: f64 = 1.8;
    const CELL_Z: f64 = 3.24;
    const GAP: f64 = 1.2;
    let half_len = s.length * 0.5;
    let reciprocal = (s.number + 18 - 1) % 36 + 1;
    for (end, code) in [(1.0f64, s.number), (-1.0f64, reciprocal)] {
        // Centre 61m in from the threshold edge (TS `translate(0, 61)`),
        // just beyond the piano keys, which end 40.5m from the edge.
        let cz = end * (half_len - 61.0);
        for (di, dig) in [code / 10, code % 10].iter().enumerate() {
            let pat = pattern(*dig);
            for row in 0..5 {
                for col in 0..3 {
                    if !pat[row][col] {
                        continue;
                    }
                    // Reader's right / up, in local coords (see doc):
                    // +z end: right = +x, up = -z; -z end: right = -x, up = +z.
                    let right = end * ((di as f64 - 0.5) * (3.0 * CELL_X + GAP) + (col as f64 - 1.0) * CELL_X);
                    let up = (2.0 - row as f64) * CELL_Z;
                    b.box_col(0xfffdf1, right, 0.10, cz - end * up, CELL_X, 0.04, CELL_Z);
                }
            }
        }
    }
}

fn airfield_batch(world: &mut World, s: &Strip) -> Batch {
    let mut b = Batch::new();
    b.transform = Some(Xform::yaw_scale_pos(-s.heading, 1.0, v3(s.x, s.alt, s.z)));
    let r = s.width * 0.5;
    let half_len = s.length * 0.5;
    // runway slab, top at local +0.04, plus vertex-colour markings
    b.box_col(0x505763, 0.0, -0.18, 0.0, s.width, 0.44, s.length);
    for side in [-1.0f64, 1.0] {
        b.box_col(0xf8f5e5, side * (s.width / 2.0 - 2.18), 0.055, 0.0, 0.7, 0.03, s.length);
    }
    let dash_count = (((s.length - 235.0) / 46.0).floor()).max(0.0) as i32;
    for i in 0..dash_count {
        let zc = (i as f64 - (dash_count as f64 - 1.0) / 2.0) * 46.0;
        b.box_col(0xf8f5e5, 0.0, 0.055, zc, 1.15, 0.03, 24.0);
    }
    for end in [-1.0f64, 1.0] {
        b.box_col(0xfffdf1, 0.0, 0.055, end * (half_len - 6.0), s.width - 3.4, 0.03, 1.49);
        for sign in [-1.0f64, 1.0] {
            for kk in 0..6 {
                let xc = sign * (2.37 + (kk as f64 * (s.width - 8.0)) / 12.0);
                b.box_col(0xfffdf1, xc, 0.055, end * (half_len - 26.0), 1.63, 0.03, 29.0);
            }
        }
    }
    threshold_numbers(&mut b, s);
    // taxiways / apron
    b.box_col(0x636d72, -80.0, -0.13, 0.0, 23.0, 0.44, s.length - 140.0);
    b.box_col(0x88928f, -166.0, -0.105, 0.0, 165.0, 0.49, s.length * 0.452);
    b.box_col(0xebb847, -80.0, 0.1, 0.0, 0.3, 0.06, s.length - 139.0);
    for v in [half_len - 81.0, -half_len + 81.0, 0.0] {
        b.box_col(0x636d72, (-82.0 - r) / 2.0, -0.131, v, 82.0 - r, 0.442, 21.0);
        b.box_col(0xffc034, (-80.0 - r) / 2.0, 0.1, v, 80.0 - r, 0.06, 0.36);
        b.box_col(0xffc034, -r - 18.0, 0.1, v, 0.41, 0.06, 18.0);
        b.box_col(0xffc034, -r - 19.0, 0.1, v, 0.41, 0.06, 18.0);
        b.box_col(0xf7b036, -r - 18.0, 0.63, v + 14.0, 3.7, 1.26, 1.0);
        b.box_col(0x393929, -r - 18.0, 0.68, v + 14.62, 3.38, 0.85, 0.08);
    }
    for side in [-1.0f64, 1.0] {
        for i in 0..33 {
            let x = side * (r + 1.09);
            let z = ((2.0 * i as f64) / 32.0 - 1.0) * half_len;
            b.rod(IRON, v3(x, 0.0, z), v3(x, 0.45, z), 0.087, 0.087, 5);
            b.box_col(0xffface, x, 0.47, z, 0.31, 0.25, 0.31);
        }
        for kk in -6..=6i32 {
            if kk == 0 {
                continue;
            }
            b.box_col(0x9fffbb, kk as f64 * (r - 1.0) / 6.0, 0.25, side * (half_len + 1.2), 0.71, 0.32, 0.39);
        }
        for j in 0..4 {
            b.box_col(
                if j < 2 { 0xf6f0c5 } else { 0xeb453a },
                side * (r + 11.0 + j as f64 * 4.0),
                0.61,
                side * (half_len - 181.0),
                1.84,
                1.24,
                1.1,
            );
        }
    }
    for i in 0..5 {
        hangar(&mut b, world, s, -237.0, -185.0 + i as f64 * 76.0, if i % 2 == 1 { 0x3d8286 } else { 0xeb7040 });
    }
    for z in [-288.0f64, -223.0, 157.0, 233.0] {
        if z.abs() > s.length * 0.22 {
            continue;
        }
        let x = -141.0f64;
        let tint: u32 = if (z.abs() as i32) % 2 != 0 { 0xf8cc53 } else { 0x9fc4d8 };
        b.box_col(0xf8cc53, x, 0.068, z, 30.0, 0.025, 0.31);
        b.box_col(tint, x, 1.3, z, 9.1, 1.22, 1.32);
        b.box_col(tint, x + 0.8, 1.65, z, 1.59, 0.24, 12.5);
        b.box_col(AF_RED, x - 3.0, 1.77, z, 1.26, 0.19, 4.3);
        b.box_col(AF_RED, x - 3.0, 2.58, z, 1.17, 1.7, 0.24);
        b.box_col(DARK, x + 1.0, 2.09, z, 2.0, 0.61, 1.19);
        b.box_col(IRON, x + 4.85, 1.3, z, 0.16, 2.3, 0.22);
        b.ball(AF_RED, x + 4.85, 1.3, z, 0.28, 0.28, 0.28);
        for d in [-1.0f64, 1.0] {
            b.box_col(IRON, x + 0.2, 0.413, z + d, 0.65, 0.826, 0.45);
            b.rod(IRON, v3(x + 0.8, 1.2, z + d * 0.8), v3(x + 0.8, 1.62, z + d * 4.4), 0.045, 0.045, 5);
        }
        af_obstacle(world, s, x, z, 5.0, 3.2);
    }
    // tower + terminal
    let (tx, tz) = (-177.0f64, 66.0f64);
    b.box_col(PALE, tx, 12.0, tz, 11.0, 24.0, 11.0);
    b.box_col(IRON, tx, 24.0, tz, 19.0, 2.33, 19.0);
    b.box_col(0x377d94, tx, 27.8, tz, 16.0, 6.2, 16.0);
    b.box_col(PALE, tx, 31.2, tz, 19.0, 1.28, 19.0);
    for kk in [-8.0f64, -4.0, 0.0, 4.0, 8.0] {
        for f in [-1.0f64, 1.0] {
            b.box_col(DARK, tx + kk, 27.75, tz + f * 8.0, 0.43, 6.0, 0.42);
            b.box_col(DARK, tx + f * 8.0, 27.75, tz + kk, 0.43, 6.0, 0.42);
        }
    }
    b.rod(IRON, v3(tx, 30.0, tz), v3(tx, 43.0, tz), 0.36, 0.12, 7);
    b.ball(AF_RED, tx, 43.0, tz, 0.63, 0.63, 0.63);
    b.box_col(0xd5d3ba, tx, 4.0, tz + 63.0, 33.0, 8.0, 83.0);
    b.box_col(0x649298, tx, 6.0, tz + 63.0, 34.0, 3.0, 84.0);
    b.box_col(PALE, tx, 8.27, tz + 63.0, 36.0, 0.71, 86.0);
    b.box_col(DARK, tx + 16.7, 2.6, tz + 63.0, 0.35, 5.2, 4.5);
    b.box_col(IRON, tx + 18.2, 5.6, tz + 63.0, 3.2, 0.35, 14.0);
    for kk in [-30.0f64, -20.0, -10.0, 0.0, 10.0, 20.0, 30.0] {
        b.box_col(DARK, tx + 16.7, 5.0, tz + 63.0 + kk, 0.3, 1.6, 3.2);
    }
    af_obstacle(world, s, tx, tz, 9.2, 37.0);
    for i in 0..5 {
        af_obstacle(world, s, tx, tz + 26.0 + i as f64 * 18.0, 16.0, 8.6);
    }
    // windsock pole + sock segments
    let (sx, sz) = (59.0f64, half_len - 211.0);
    b.rod(PALE, v3(sx, 0.0, sz), v3(sx, 9.0, sz), 0.134, 0.098, 7);
    for kk in 0..7 {
        let kf = kk as f64;
        b.rod(
            if kk % 2 == 1 { PALE } else { AF_RED },
            v3(sx + kf * 0.67, 9.0 - 0.09 * kf, sz),
            v3(sx + (kf + 1.0) * 0.67, 9.0 - 0.09 * (kf + 1.0), sz),
            0.69 - kf * 0.066,
            0.69 - (kf + 1.0) * 0.066,
            12,
        );
    }
    af_obstacle(world, s, sx, sz, 0.61, 9.6);
    for i in 0..2 {
        let x = -182.0 + i as f64 * 18.0;
        let z = -119.0f64;
        b.rod(PALE, v3(x, 0.0, z), v3(x, 12.0, z), 7.0, 7.0, 16);
        b.rod(AF_RED, v3(x, 9.0, z), v3(x, 11.0, z), 7.08, 7.08, 16);
        af_obstacle(world, s, x, z, 7.0, 12.0);
    }
    b.box_col(0xf8c344, -104.0, 1.34, 88.0, 2.8, 2.5, 6.0);
    b.box_col(0x2e5064, -104.0, 1.74, 89.0, 2.86, 0.91, 3.0);
    b.transform = None;
    b
}

// ------------------------------------------------------------- tree crown
// CPU RGBA painter approximating woodland.ts crowns() on a 1024x384 atlas.

struct Painter {
    w: i32,
    h: i32,
    data: Vec<u8>,
}
impl Painter {
    fn new(w: i32, h: i32) -> Self {
        Painter { w, h, data: vec![0u8; (w * h * 4) as usize] }
    }
    fn set_px(&mut self, x: i32, y: i32, rgb: [u8; 3]) {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return;
        }
        let k = ((x + y * self.w) * 4) as usize;
        self.data[k..k + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
    }
    fn disc(&mut self, cx: f64, cy: f64, rx: f64, ry: f64, rgb: [u8; 3]) {
        let (rx, ry) = (rx.max(0.6), ry.max(0.6));
        let x0 = (cx - rx).floor() as i32;
        let x1 = (cx + rx).ceil() as i32;
        let y0 = (cy - ry).floor() as i32;
        let y1 = (cy + ry).ceil() as i32;
        for y in y0..=y1 {
            for x in x0..=x1 {
                let dx = (x as f64 + 0.5 - cx) / rx;
                let dy = (y as f64 + 0.5 - cy) / ry;
                if dx * dx + dy * dy <= 1.0 {
                    self.set_px(x, y, rgb);
                }
            }
        }
    }
    fn line(&mut self, x0: f64, y0: f64, x1: f64, y1: f64, width: f64, rgb: [u8; 3]) {
        let dist = ((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)).sqrt();
        let steps = ((dist * 1.5).ceil() as i32).max(1);
        let rad = (width * 0.5).max(0.6);
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            self.disc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, rad, rad, rgb);
        }
    }
    fn triangle(&mut self, a: [f64; 2], b: [f64; 2], c: [f64; 2], rgb: [u8; 3]) {
        let x0 = a[0].min(b[0]).min(c[0]).floor() as i32;
        let x1 = a[0].max(b[0]).max(c[0]).ceil() as i32;
        let y0 = a[1].min(b[1]).min(c[1]).floor() as i32;
        let y1 = a[1].max(b[1]).max(c[1]).ceil() as i32;
        let cross = |p: [f64; 2], q: [f64; 2], r: [f64; 2]| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        for y in y0..=y1 {
            for x in x0..=x1 {
                let p = [x as f64 + 0.5, y as f64 + 0.5];
                let d1 = cross(a, b, p);
                let d2 = cross(b, c, p);
                let d3 = cross(c, a, p);
                let pos = d1 >= 0.0 && d2 >= 0.0 && d3 >= 0.0;
                let neg = d1 <= 0.0 && d2 <= 0.0 && d3 <= 0.0;
                if pos || neg {
                    self.set_px(x, y, rgb);
                }
            }
        }
    }
}

fn crown_canvas() -> Vec<u8> {
    let mut g = Painter::new(1024, 384);
    let mut r = Rng::new(14552);
    let col = |v: f64| -> u8 { v.floor().clamp(0.0, 255.0) as u8 };
    for i in 0..4 {
        let (ox, oy) = (128.0 + i as f64 * 256.0, 374.0f64);
        let pine = i < 2;
        let trunk: [u8; 3] = [60, 54, 39];
        g.triangle([ox - 6.0, oy], [ox, oy - 295.0], [ox + 6.0, oy], trunk);
        let nbranch = if pine { 95 } else { 89 };
        for j in 0..nbranch {
            let t = j as f64 / nbranch as f64;
            let y = if pine { -66.0 - t * 288.0 } else { -138.0 - t * 177.0 };
            let side: f64 = if j % 2 == 1 { 1.0 } else { -1.0 };
            let length = if pine {
                (if i != 0 { 98.0 } else { 76.0 }) * (1.0 - t * 0.89) * (0.49 + r.next_f64() * 0.54)
            } else {
                87.0 * (1.0 - (2.0 * t - 1.0) * (2.0 * t - 1.0)).max(0.0).sqrt() * (0.41 + r.next_f64() * 0.65)
            };
            let rise = if pine {
                length * (-0.18 + r.next_f64() * 0.46)
            } else {
                -13.0 - r.next_f64() * 34.0
            };
            let bx = side * length;
            let lw = 1.0 + r.next_f64() * 2.1;
            let branch_col: [u8; 3] = [48, 51, 35];
            g.line(ox, oy + y, ox + bx, oy + y + rise, lw, branch_col);
            let lit = (if bx < 0.0 { 0.73 } else { 0.95 }) + r.next_f64() * 0.22 + t * 0.15;
            for _m in 0..19 {
                let u = r.next_f64();
                let yy = y + u * rise + (r.next_f64() - 0.5) * (if pine { 23.0 } else { 48.0 });
                let level = lit * (0.67 + r.next_f64() * 0.63);
                let (ab, bb) = if pine {
                    (if i != 0 { 46.0 } else { 34.0 }, if i != 0 { 74.0 } else { 61.0 })
                } else if i == 2 {
                    (53.0, 88.0)
                } else {
                    (77.0, 91.0)
                };
                let rgb: [u8; 3] = [col(ab * level), col(bb * level), col((if pine { 43.0 } else { 51.0 }) * level)];
                let xx = bx * u;
                if pine {
                    let p2x = ox + xx + side * (9.0 + r.next_f64() * 11.0);
                    let p3y = oy + yy + 6.0 + r.next_f64() * 16.0;
                    g.triangle([ox + xx - side * 8.0, oy + yy - 10.0], [p2x, oy + yy + 4.0], [ox + xx, p3y], rgb);
                    for _needle in 0..5 {
                        let nx = ox + xx + side * (4.0 + r.next_f64() * 28.0);
                        let ny = oy + yy + 3.0 + r.next_f64() * 13.0;
                        g.line(ox + xx, oy + yy, nx, ny, 1.67, rgb);
                    }
                } else {
                    for _leaf in 0..6 {
                        let dxp = xx + (r.next_f64() - 0.5) * 21.0;
                        let dyp = yy + (r.next_f64() - 0.5) * 21.0;
                        let rx = 2.0 + r.next_f64() * 6.0;
                        let ry = 2.0 + r.next_f64() * 5.0;
                        let _rot = r.next_f64() * TAU; // consumed to keep TS rng order; rotation approximated axis-aligned
                        g.disc(ox + dxp, oy + dyp, rx, ry, rgb);
                    }
                }
            }
        }
    }
    g.data
}

fn downsample(src: &[u8], w: u32, h: u32, nw: u32, nh: u32) -> Vec<u8> {
    let mut out = vec![0u8; (nw * nh * 4) as usize];
    for dy in 0..nh {
        let y0 = (dy * h / nh.max(1)) as usize;
        let y1 = (((dy + 1) * h / nh.max(1)) as usize).max(y0 + 1).min(h as usize);
        for dx in 0..nw {
            let x0 = (dx * w / nw.max(1)) as usize;
            let x1 = (((dx + 1) * w / nw.max(1)) as usize).max(x0 + 1).min(w as usize);
            let mut sum = [0u32; 4];
            let mut cnt = 0u32;
            for yy in y0..y1 {
                for xx in x0..x1 {
                    let k = (xx + yy * w as usize) * 4;
                    for ch in 0..4 {
                        sum[ch] += src[k + ch] as u32;
                    }
                    cnt += 1;
                }
            }
            let o = ((dx + dy * nw) * 4) as usize;
            for ch in 0..4 {
                out[o + ch] = (sum[ch] / cnt.max(1)) as u8;
            }
        }
    }
    out
}

/// Flipped (bottom row first, so uv.y = height fraction) mip chain.
fn crown_mips() -> Vec<(u32, u32, Vec<u8>)> {
    let (w, h) = (1024u32, 384u32);
    let canvas = crown_canvas();
    let mut flipped = vec![0u8; canvas.len()];
    for y in 0..h {
        let src_row = ((h - 1 - y) * w * 4) as usize;
        let dst_row = (y * w * 4) as usize;
        flipped[dst_row..dst_row + (w * 4) as usize].copy_from_slice(&canvas[src_row..src_row + (w * 4) as usize]);
    }
    let mut levels = vec![(w, h, flipped)];
    loop {
        let (pw, ph, prev) = levels.last().unwrap().clone();
        if pw == 1 && ph == 1 {
            break;
        }
        let (nw, nh) = ((pw / 2).max(1), (ph / 2).max(1));
        let data = downsample(&prev, pw, ph, nw, nh);
        levels.push((nw, nh, data));
        if levels.len() >= 12 {
            break;
        }
    }
    levels
}

// --------------------------------------------------------------- forest

struct CpuTreeChunk {
    verts: Vec<f32>, // pos3 uv2 (height,bright,phase) per vert
    indices: Vec<u32>,
    cx: f64,
    cz: f64,
    total: u32,
}

fn build_forest(world: &mut World) -> Vec<CpuTreeChunk> {
    let mut random = Rng::new(6472);
    let mut chunks: Vec<CpuTreeChunk> = Vec::new();
    let size = 2048.0f64;
    let mut cz0 = -15360.0f64;
    while cz0 < 16384.0 {
        let mut cx0 = -15360.0f64;
        while cx0 < 16384.0 {
            let mut chunk = CpuTreeChunk { verts: Vec::new(), indices: Vec::new(), cx: cx0, cz: cz0, total: 0 };
            for _t in 0..1570 {
                let cx = cx0 + size * (random.next_f64() - 0.5);
                let cz = cz0 + size * (random.next_f64() - 0.5);
                let y = world.height(cx, cz);
                if y < 3.0 || y > 1050.0 || noise(cx / 347.0 + 23.0, cz / 347.0, 0x7fffffff) < 0.27 || !world.hit(cx, y + 2.0, cz, 4.0).is_empty() {
                    continue;
                }
                let excluded = STRIPS.iter().any(|s| {
                    let (u, v) = to_strip(s, cx, cz);
                    (u > -348.0 && u < 160.0 && v.abs() < s.length / 2.0 + 267.0)
                        || (u.abs() < 119.0 && v.abs() < s.length / 2.0 + 1460.0)
                });
                if excluded {
                    continue;
                }
                let num = (2.0 + random.next_f64() * 8.0).floor() as usize;
                for _j in 0..num {
                    let px = cx + random.next_f64() * 92.0 - 46.0;
                    let pz = cz + random.next_f64() * 92.0 - 46.0;
                    let alt = world.height(px, pz);
                    if alt < 3.0
                        || (world.height(px + 10.0, pz) - alt).abs() > 6.8
                        || (world.height(px, pz + 10.0) - alt).abs() > 6.8
                        || !world.hit(px, alt + 2.0, pz, 2.1).is_empty()
                    {
                        continue;
                    }
                    let h = 8.0 + random.next_f64() * 17.0;
                    // atlas cell / variation from position hash (no rng draw:
                    // keeps the TS placement rng sequence intact)
                    let base_y = alt - 1.75;
                    let cellx = (px * 1.7).floor();
                    let celly = (pz * 1.7).floor();
                    let variety = hash12(cellx, celly);
                    let bright = hash12(cellx + 19.19, celly + 19.19);
                    let flip = hash12(cellx + 7.7, celly + 7.7) >= 0.5;
                    let w_jit = 0.9 + 0.2 * hash12(cellx + 3.1, celly + 3.1);
                    let h_jit = 0.92 + 0.16 * hash12(cellx + 11.3, celly + 11.3);
                    let cells = mix(4.0, 2.0, smooth(90.0, 230.0, base_y));
                    let id = ((variety * cells).floor() as i32).min(3).max(0);
                    let visual_h = h * h_jit;
                    let half_w = visual_h * (if id < 2 { 0.74 } else { 0.85 }) * w_jit * 0.5;
                    let yaw = hash12(px, pz) * TAU;
                    let ax1 = (yaw.cos(), yaw.sin());
                    let axes = [ax1, (-ax1.1, ax1.0)];
                    let (u_left, u_right) = {
                        let base = id as f32 * 0.25;
                        if flip {
                            (base + 0.987 * 0.25, base + 0.013 * 0.25)
                        } else {
                            (base + 0.013 * 0.25, base + 0.987 * 0.25)
                        }
                    };
                    let phase = px * 0.37 + pz * 0.51; // world phase (TS: chunk-local)
                    for (ax, az) in axes {
                        let start = (chunk.verts.len() / 8) as u32;
                        let corners: [(f64, f64, f32, f32); 4] = [
                            (-half_w, 0.0, u_left, 0.0),
                            (half_w, 0.0, u_right, 0.0),
                            (-half_w, visual_h, u_left, 1.0),
                            (half_w, visual_h, u_right, 1.0),
                        ];
                        for (off, hfrac, u, vf) in corners {
                            chunk.verts.extend_from_slice(&[
                                (px + ax * off) as f32,
                                (base_y + hfrac) as f32,
                                (pz + az * off) as f32,
                                u,
                                vf,
                                visual_h as f32,
                                bright as f32,
                                phase as f32,
                            ]);
                        }
                        chunk.indices.extend_from_slice(&[start, start + 2, start + 1, start + 2, start + 3, start + 1]);
                    }
                    chunk.total += 1;
                    world.add_obstacle(px, pz, h * 0.132, alt + h * 0.88, "Treetops", -2.0);
                }
            }
            if chunk.total > 0 {
                chunks.push(chunk);
            }
            cx0 += size;
        }
        cz0 += size;
    }
    chunks
}

// ----------------------------------------------------------------- rings

fn torus_verts(arc: f64, tubular: usize, radial: usize, tube: f32) -> (Vec<f32>, Vec<u32>) {
    let closed = (arc - TAU).abs() < 1e-6;
    let nt = if closed { tubular } else { tubular + 1 };
    let mut verts: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    for i in 0..nt {
        let u = arc * i as f64 / tubular as f64;
        let (cu, su) = (u.cos() as f32, u.sin() as f32);
        for j in 0..radial {
            let v = TAU * j as f64 / radial as f64;
            let (cv, sv) = (v.cos() as f32, v.sin() as f32);
            let dir = [cv * cu, cv * su, sv];
            let pos = [cu + dir[0] * tube, su + dir[1] * tube, dir[2] * tube];
            verts.extend_from_slice(&[pos[0], pos[1], pos[2], dir[0], dir[1], dir[2], 1.0, 1.0, 1.0]);
        }
    }
    let iu = |i: usize| -> usize {
        if closed {
            i % tubular
        } else {
            i
        }
    };
    let it_end = if closed { tubular } else { tubular };
    for i in 0..it_end {
        let i2 = if closed { (i + 1) % tubular } else { i + 1 };
        if !closed && i + 1 >= nt {
            break;
        }
        for j in 0..radial {
            let j2 = (j + 1) % radial;
            let a = (iu(i) * radial + j) as u32;
            let b = (i2 * radial + j) as u32;
            let c = (iu(i) * radial + j2) as u32;
            let d = (i2 * radial + j2) as u32;
            indices.extend_from_slice(&[a, b, c, b, d, c]);
        }
    }
    (verts, indices)
}

fn stripe_verts() -> (Vec<f32>, Vec<u32>) {
    let (base_v, base_i) = torus_verts(std::f64::consts::PI * 0.095, 10, 8, 0.038);
    let mut verts: Vec<f32> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    for j in 0..8 {
        let ang = (j as f64 * std::f64::consts::PI * 0.25 - 0.15) as f32;
        let (s, c) = ang.sin_cos();
        let offset = (verts.len() / 9) as u32;
        for chunk in base_v.chunks_exact(9) {
            let (x, y) = (chunk[0], chunk[1]);
            let (nx, ny) = (chunk[3], chunk[4]);
            verts.extend_from_slice(&[
                x * c - y * s,
                x * s + y * c,
                chunk[2],
                nx * c - ny * s,
                nx * s + ny * c,
                chunk[5],
                chunk[6],
                chunk[7],
                chunk[8],
            ]);
        }
        indices.extend(base_i.iter().map(|i| i + offset));
    }
    (verts, indices)
}

// ------------------------------------------------------------ GPU helpers

fn buffer_from_f32s(device: &wgpu::Device, label: &'static str, data: &[f32]) -> wgpu::Buffer {
    let mut bytes = Vec::with_capacity(data.len() * 4);
    for v in data {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some(label),
        contents: &bytes,
        usage: wgpu::BufferUsages::VERTEX,
    })
}
fn buffer_from_u32s(device: &wgpu::Device, label: &'static str, data: &[u32]) -> wgpu::Buffer {
    let mut bytes = Vec::with_capacity(data.len() * 4);
    for v in data {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some(label),
        contents: &bytes,
        usage: wgpu::BufferUsages::INDEX,
    })
}
fn put_f32(buf: &mut [u8], offset: usize, v: f32) {
    buf[offset..offset + 4].copy_from_slice(&v.to_le_bytes());
}
fn put_vec4(buf: &mut [u8], offset: usize, v: [f32; 4]) {
    for (i, x) in v.iter().enumerate() {
        put_f32(buf, offset + i * 4, *x);
    }
}
fn put_mat4x4(buf: &mut [u8], offset: usize, m: &[[f32; 4]; 4]) {
    for c in 0..4 {
        for r in 0..4 {
            put_f32(buf, offset + (c * 4 + r) * 4, m[r][c]);
        }
    }
}
fn mat_mul(a: &[[f32; 4]; 4], b: &[[f32; 4]; 4]) -> [[f32; 4]; 4] {
    let mut out = [[0.0f32; 4]; 4];
    for i in 0..4 {
        for j in 0..4 {
            let mut s = 0.0;
            for k in 0..4 {
                s += a[i][k] * b[k][j];
            }
            out[i][j] = s;
        }
    }
    out
}
fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn norm3(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if l > 0.0 {
        [v[0] / l, v[1] / l, v[2] / l]
    } else {
        v
    }
}
fn mat_translation(p: [f32; 3]) -> [[f32; 4]; 4] {
    [[1.0, 0.0, 0.0, p[0]], [0.0, 1.0, 0.0, p[1]], [0.0, 0.0, 1.0, p[2]], [0.0, 0.0, 0.0, 1.0]]
}
fn mat_rot_y(a: f32) -> [[f32; 4]; 4] {
    let (s, c) = a.sin_cos();
    [[c, 0.0, s, 0.0], [0.0, 1.0, 0.0, 0.0], [-s, 0.0, c, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
fn mat_rot_z(a: f32) -> [[f32; 4]; 4] {
    let (s, c) = a.sin_cos();
    [[c, -s, 0.0, 0.0], [s, c, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]]
}
fn mat_scale_uniform(s: f32) -> [[f32; 4]; 4] {
    [[s, 0.0, 0.0, 0.0], [0.0, s, 0.0, 0.0], [0.0, 0.0, s, 0.0], [0.0, 0.0, 0.0, 1.0]]
}

fn make_pipeline(
    device: &wgpu::Device,
    layout: &wgpu::PipelineLayout,
    shader: &wgpu::ShaderModule,
    label: &'static str,
    vs: &'static str,
    fs: &'static str,
    buffers: &[wgpu::VertexBufferLayout],
    format: wgpu::TextureFormat,
    blend: Option<wgpu::BlendState>,
    depth_write: bool,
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
        primitive: wgpu::PrimitiveState {
            cull_mode: None,
            ..Default::default()
        },
        depth_stencil: Some(wgpu::DepthStencilState {
            format: DEPTH_FORMAT,
            depth_write_enabled: depth_write,
            depth_compare: wgpu::CompareFunction::Less,
            stencil: wgpu::StencilState::default(),
            bias: wgpu::DepthBiasState::default(),
        }),
        multisample: wgpu::MultisampleState::default(),
        cache: None,
        multiview: None,
    })
}

struct StaticMesh {
    vertex_buf: wgpu::Buffer,
    index_buf: wgpu::Buffer,
    index_count: u32,
    cx: f64,
    cz: f64,
    range: f64,
}
struct TreeChunk {
    vertex_buf: wgpu::Buffer,
    index_buf: wgpu::Buffer,
    total_trees: u32,
    cx: f64,
    cz: f64,
}
struct ObjectDraw {
    buf: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
}
fn write_model(queue: &wgpu::Queue, draw: &ObjectDraw, m: &[[f32; 4]; 4], tint: [f32; 4]) {
    let mut data = [0u8; MODEL_UNIFORM_SIZE as usize];
    put_mat4x4(&mut data, 0, m);
    put_vec4(&mut data, 64, tint);
    queue.write_buffer(&draw.buf, 0, &data);
}

// -------------------------------------------------------------- renderer

pub struct SceneryRenderer {
    queue: wgpu::Queue,
    uniform_buf: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    opaque_pipeline: wgpu::RenderPipeline,
    tree_pipeline: wgpu::RenderPipeline,
    tree_bind_group: wgpu::BindGroup,
    rotor_pipeline: wgpu::RenderPipeline,
    ring_pipeline: wgpu::RenderPipeline,
    meshes: Vec<StaticMesh>,
    tree_chunks: Vec<TreeChunk>,
    rotor_vertex_buf: wgpu::Buffer,
    rotor_index_buf: wgpu::Buffer,
    rotor_index_count: u32,
    rotor_hubs: Vec<Vec3>,
    rotor_draws: Vec<ObjectDraw>,
    ring_vertex_buf: wgpu::Buffer,
    ring_index_buf: wgpu::Buffer,
    ring_index_count: u32,
    stripe_vertex_buf: wgpu::Buffer,
    stripe_index_buf: wgpu::Buffer,
    stripe_index_count: u32,
    ring_draws: Vec<ObjectDraw>, // 3 full rings
    stripe_draw: ObjectDraw,
    gold: f32,
    course: Option<usize>,
    detail: u32,
    tree_far: f64,
    tree_ret: f64,
    _depth_tex: Option<wgpu::Texture>,
    depth_view: Option<wgpu::TextureView>,
    depth_size: (u32, u32),
    _tree_texture: wgpu::Texture,
    _tree_sampler: wgpu::Sampler,
}

impl SceneryRenderer {
    pub fn new(device: &wgpu::Device, queue: &wgpu::Queue, format: wgpu::TextureFormat, world: &mut World) -> Self {
        // ---- layouts / pipelines (shared camera uniform layout) ----
        let uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("scenery-uniforms"),
            size: UNIFORM_SIZE,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let camera_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("scenery-camera-layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("scenery-camera-bg"),
            layout: &camera_layout,
            entries: &[wgpu::BindGroupEntry { binding: 0, resource: uniform_buf.as_entire_binding() }],
        });
        let model_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("scenery-model-layout"),
            entries: &[wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX | wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: None,
                },
                count: None,
            }],
        });
        let tex_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("scenery-tree-tex-layout"),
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
        let mk_layout = |label: &'static str, layouts: &[&wgpu::BindGroupLayout]| {
            device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some(label),
                bind_group_layouts: layouts,
                push_constant_ranges: &[],
            })
        };
        let static_pl_layout = mk_layout("scenery-static-pl", &[&camera_layout]);
        let tree_pl_layout = mk_layout("scenery-tree-pl", &[&camera_layout, &tex_layout]);
        let obj_pl_layout = mk_layout("scenery-obj-pl", &[&camera_layout, &model_layout]);

        let static_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("scenery-static"),
            source: wgpu::ShaderSource::Wgsl(std::borrow::Cow::Owned(shader_static())),
        });
        let tree_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("scenery-tree"),
            source: wgpu::ShaderSource::Wgsl(std::borrow::Cow::Owned(shader_tree())),
        });
        let obj_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("scenery-object"),
            source: wgpu::ShaderSource::Wgsl(std::borrow::Cow::Owned(shader_object())),
        });

        let solid_layout = wgpu::VertexBufferLayout {
            array_stride: 36,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
            ],
        };
        let tree_layout = wgpu::VertexBufferLayout {
            array_stride: 32,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x2 },
                wgpu::VertexAttribute { offset: 20, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
            ],
        };

        let solid_layouts = [solid_layout];
        let opaque_pipeline = make_pipeline(
            device, &static_pl_layout, &static_shader, "scenery-opaque", "vs_main", "fs_main", &solid_layouts, format, None, true,
        );
        let tree_pipeline = make_pipeline(
            device, &tree_pl_layout, &tree_shader, "scenery-trees", "vs_tree", "fs_tree", &[tree_layout], format, None, true,
        );
        let rotor_pipeline = make_pipeline(
            device, &obj_pl_layout, &obj_shader, "scenery-rotors", "vs_obj", "fs_obj", &solid_layouts, format, None, true,
        );
        let ring_blend = wgpu::BlendState {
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
        let ring_pipeline = make_pipeline(
            device, &obj_pl_layout, &obj_shader, "scenery-rings", "vs_obj", "fs_ring", &solid_layouts, format, Some(ring_blend), false,
        );

        // ---- tree crown texture (CPU mips) ----
        let levels = crown_mips();
        let (tw, th) = (levels[0].0, levels[0].1);
        let tree_texture = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("tree-crowns"),
            size: wgpu::Extent3d { width: tw, height: th, depth_or_array_layers: 1 },
            mip_level_count: levels.len() as u32,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        for (lvl, (lw, lh, data)) in levels.iter().enumerate() {
            queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &tree_texture,
                    mip_level: lvl as u32,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                data,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(lw * 4),
                    rows_per_image: Some(*lh),
                },
                wgpu::Extent3d { width: *lw, height: *lh, depth_or_array_layers: 1 },
            );
        }
        let tree_view = tree_texture.create_view(&wgpu::TextureViewDescriptor::default());
        let tree_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("tree-crowns-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Linear,
            lod_min_clamp: 0.0,
            lod_max_clamp: 12.0,
            compare: None,
            anisotropy_clamp: 1,
            border_color: None,
        });
        let tree_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("scenery-tree-bg"),
            layout: &tex_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&tree_view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&tree_sampler) },
            ],
        });

        // ---- baked geometry (registers obstacles, TS order) ----
        let mut meshes: Vec<StaticMesh> = Vec::new();
        let push_mesh = |meshes: &mut Vec<StaticMesh>, batch: &Batch, label: &'static str, cx: f64, cz: f64, range: f64| {
            let (verts, indices) = batch.finish();
            if verts.is_empty() || indices.is_empty() {
                return;
            }
            let index_count = indices.len() as u32;
            meshes.push(StaticMesh {
                vertex_buf: buffer_from_f32s(device, label, &verts),
                index_buf: buffer_from_u32s(device, label, &indices),
                index_count,
                cx,
                cz,
                range,
            });
        };

        for s in STRIPS.iter() {
            let batch = airfield_batch(world, s);
            push_mesh(&mut meshes, &batch, "airfield", s.x, s.z, 9200.0);
        }

        let mut main = Batch::new();
        suspension_bridge(world, &mut main);
        lighthouse(world, &mut main, 763.0, 132.0);
        lighthouse(world, &mut main, 434.0, -1293.0);
        lighthouse(world, &mut main, 2896.0, 930.0);

        for (cx, cz, nx, nz, seed) in [
            (443.0f64, 719.0f64, 12.0f64, 14.0f64, 423u32),
            (382.0, -717.0, 11.0, 15.0, 918),
            (2093.0, 109.0, 16.0, 12.0, 114),
            (765.0, 39.0, 7.0, 9.0, 31),
            (-701.0, 1750.0, 17.0, 11.0, 543),
        ] {
            let mut b = Batch::new();
            village(world, &mut b, cx, cz, nx, nz, seed);
            push_mesh(&mut meshes, &b, "village", cx, cz, 6200.0);
        }

        boats(world, &mut main, 9284, 1280.0, 811.0, 11);
        boats(world, &mut main, 8276, 1676.0, -2088.0, 7);
        boats(world, &mut main, 268, 3196.0, 372.0, 7);

        // rotor blades geometry (shared, spun per-turbine by model uniform)
        let mut blades = Batch::new();
        for j in 0..3 {
            blades.transform = Some(Xform::rz(j as f64 * TAU / 3.0));
            blades.rod(CREAM, v3(0.0, 1.0, 0.0), v3(0.89, 30.0, 0.0), 1.52, 0.75, 5);
            blades.rod(RED, v3(0.89, 30.0, 0.0), v3(1.27, 35.0, 0.0), 0.75, 0.32, 5);
        }
        blades.transform = None;
        let (rotor_verts, rotor_indices) = blades.finish();
        let rotor_index_count = rotor_indices.len() as u32;
        let rotor_vertex_buf = buffer_from_f32s(device, "rotor-verts", &rotor_verts);
        let rotor_index_buf = buffer_from_u32s(device, "rotor-indices", &rotor_indices);

        let mut rotor_hubs: Vec<Vec3> = Vec::new();
        for i in 0..8i32 {
            let hub = turbine(
                world,
                &mut main,
                -737.0 - 84.0 * i as f64,
                1298.0 - i as f64 * 170.0,
                79.0 + 8.0 * (i as f64).sin(),
                // grounds.shade omitted
            );
            rotor_hubs.push(hub);
        }
        push_mesh(&mut meshes, &main, "main-scenery", 0.0, 0.0, 11800.0);

        for (cx, cz) in [
            (7600.0f64, -6810.0f64),
            (-5330.0, 7780.0),
            (6320.0, 5080.0),
            (-8140.0, 1540.0),
            (8360.0, -4710.0),
            (-3080.0, 7280.0),
        ] {
            let mut b = Batch::new();
            village(world, &mut b, cx, cz, 22.0, 17.0, cx.abs() as u32);
            boats(world, &mut b, cz.abs() as u32, cx + 710.0, cz + 530.0, 8);
            push_mesh(&mut meshes, &b, "outer-village", cx, cz, 6600.0);
        }

        // trees last (their hit() checks see every obstacle above, as in TS)
        let cpu_chunks = build_forest(world);
        let mut tree_chunks: Vec<TreeChunk> = Vec::with_capacity(cpu_chunks.len());
        for chunk in &cpu_chunks {
            tree_chunks.push(TreeChunk {
                vertex_buf: buffer_from_f32s(device, "tree-chunk-verts", &chunk.verts),
                index_buf: buffer_from_u32s(device, "tree-chunk-indices", &chunk.indices),
                total_trees: chunk.total,
                cx: chunk.cx,
                cz: chunk.cz,
            });
        }

        // ---- per-object model uniforms (rotors + rings) ----
        let make_draw = |label: &'static str| -> ObjectDraw {
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some(label),
                size: MODEL_UNIFORM_SIZE,
                usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
                mapped_at_creation: false,
            });
            let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some(label),
                layout: &model_layout,
                entries: &[wgpu::BindGroupEntry { binding: 0, resource: buf.as_entire_binding() }],
            });
            ObjectDraw { buf, bind_group }
        };
        let rotor_draws: Vec<ObjectDraw> = rotor_hubs.iter().map(|_| make_draw("rotor-model")).collect();
        let ring_draws: Vec<ObjectDraw> = (0..3).map(|_| make_draw("ring-model")).collect();
        let stripe_draw = make_draw("ring-stripe-model");

        let (ring_verts, ring_indices) = torus_verts(TAU, 128, 10, 0.036);
        let ring_index_count = ring_indices.len() as u32;
        let ring_vertex_buf = buffer_from_f32s(device, "ring-verts", &ring_verts);
        let ring_index_buf = buffer_from_u32s(device, "ring-indices", &ring_indices);
        let (stripe_v, stripe_i) = stripe_verts();
        let stripe_index_count = stripe_i.len() as u32;
        let stripe_vertex_buf = buffer_from_f32s(device, "stripe-verts", &stripe_v);
        let stripe_index_buf = buffer_from_u32s(device, "stripe-indices", &stripe_i);

        Self {
            queue: queue.clone(),
            uniform_buf,
            bind_group,
            opaque_pipeline,
            tree_pipeline,
            tree_bind_group,
            rotor_pipeline,
            ring_pipeline,
            meshes,
            tree_chunks,
            rotor_vertex_buf,
            rotor_index_buf,
            rotor_index_count,
            rotor_hubs,
            rotor_draws,
            ring_vertex_buf,
            ring_index_buf,
            ring_index_count,
            stripe_vertex_buf,
            stripe_index_buf,
            stripe_index_count,
            ring_draws,
            stripe_draw,
            gold: GOLD,
            course: None,
            detail: 2,
            tree_far: 5650.0,
            tree_ret: 0.82,
            _depth_tex: None,
            depth_view: None,
            depth_size: (0, 0),
            _tree_texture: tree_texture,
            _tree_sampler: tree_sampler,
        }
    }

    pub fn resize(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        let (w, h) = (width.max(1), height.max(1));
        if self.depth_view.is_some() && self.depth_size == (w, h) {
            return;
        }
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("scenery-depth"),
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

    /// Own depth view (only meaningful between `resize` calls). Prefer
    /// [`Self::render_with_depth_view`] with the terrain depth for correct
    /// terrain occlusion.
    pub fn depth_view(&self) -> Option<&wgpu::TextureView> {
        self.depth_view.as_ref()
    }

    /// Show the 3 course rings centred on gates `index`, `index+1`,
    /// `index+2` (gate i+2 is the faint far ring), or hide all with `None`.
    /// The caller decides menu/mode visibility, as TS `Scenery.update` does.
    pub fn set_course(&mut self, index: Option<usize>) {
        self.course = index;
    }
    pub fn set_course_visible(&mut self, visible: bool, index: usize) {
        self.course = if visible { Some(index) } else { None };
    }

    /// Sets the golden-hour factor (`u.params.w` in the shaders), clamped
    /// to `0..=1` (default [`GOLD`] = 0.7). Non-finite values are ignored,
    /// matching `TerrainRenderer::set_gold`. Takes effect on the next
    /// [`Self::render`] call.
    pub fn set_gold(&mut self, gold: f32) {
        if gold.is_finite() {
            self.gold = gold.clamp(0.0, 1.0);
        }
    }

    /// Current gold factor (see [`Self::set_gold`]); default `0.7`.
    pub fn gold(&self) -> f32 {
        self.gold
    }
    pub fn course_index(&self) -> Option<usize> {
        self.course
    }

    /// TS detail tiers: 0 = low (3270 m trees, 7000 m mesh cap),
    /// 1 = medium, 2 = full (default).
    pub fn set_detail(&mut self, detail: u32) {
        self.detail = detail;
        let (far, ret) = match detail {
            0 => (3270.0, 0.25),
            1 => (4720.0, 0.58),
            _ => (5650.0, 0.82),
        };
        self.tree_far = far;
        self.tree_ret = ret;
    }

    pub fn render(&mut self, encoder: &mut wgpu::CommandEncoder, view: &wgpu::TextureView, cam: &Camera, time: f32) {
        let Some(depth) = self.depth_view.as_ref() else {
            return; // resize() must be called with the view size first
        };
        self.draw(encoder, view, depth, wgpu::LoadOp::Clear(1.0), wgpu::StoreOp::Discard, cam, time);
    }

    /// Draw after the terrain pass sharing its depth buffer (depth values
    /// are loaded, not cleared; this renderer stores them back). Requires
    /// the terrain pass to use StoreOp::Store for depth.
    pub fn render_with_depth_view(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        depth_view: &wgpu::TextureView,
        cam: &Camera,
        time: f32,
    ) {
        self.draw(encoder, view, depth_view, wgpu::LoadOp::Load, wgpu::StoreOp::Store, cam, time);
    }

    fn draw(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        view: &wgpu::TextureView,
        depth_view: &wgpu::TextureView,
        depth_load: wgpu::LoadOp<f32>,
        depth_store: wgpu::StoreOp,
        cam: &Camera,
        time: f32,
    ) {
        // camera uniform, same layout/convention as terrain_render.rs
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
        let fov_rad = if cam.fov_y > 3.5 {
            cam.fov_y.to_radians()
        } else {
            cam.fov_y
        }
        .clamp(0.05, 3.10);
        let aspect = if cam.aspect > 0.0 { cam.aspect } else { 1.0 };
        let tan_half = (0.5 * fov_rad).tan();
        let f = 1.0 / tan_half;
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
        let sl = norm3(SUN_DIR);
        let mut data = [0u8; UNIFORM_SIZE as usize];
        put_mat4x4(&mut data, 0, &view_proj);
        put_vec4(&mut data, 64, [cam.pos[0], cam.pos[1], cam.pos[2], 0.0]);
        put_vec4(&mut data, 80, [sl[0], sl[1], sl[2], self.gold]);
        put_vec4(&mut data, 96, [right[0], right[1], right[2], 0.0]);
        put_vec4(&mut data, 112, [up[0], up[1], up[2], 0.0]);
        put_vec4(&mut data, 128, [fwd[0], fwd[1], fwd[2], 0.0]);
        put_vec4(&mut data, 144, [tan_half, aspect, time, self.gold]);
        self.queue.write_buffer(&self.uniform_buf, 0, &data);

        // rotor model uniforms: rotation.z = 1.3*i + t*(0.5+(i%4)*0.07)
        for (i, hub) in self.rotor_hubs.iter().enumerate() {
            let angle = 1.3 * i as f32 + time * (0.5 + (i % 4) as f32 * 0.07);
            let m = mat_mul(
                &mat_translation([hub.x as f32, hub.y as f32, hub.z as f32]),
                &mat_rot_z(angle),
            );
            write_model(&self.queue, &self.rotor_draws[i], &m, [1.0, 1.0, 1.0, 1.0]);
        }

        // ring model uniforms (only gates that exist are written/drawn)
        let mut ring_gates: [Option<usize>; 3] = [None, None, None];
        if let Some(idx) = self.course {
            for i in 0..3 {
                let gi = idx + i;
                let Some(gate) = GATES.get(gi) else { continue };
                ring_gates[i] = Some(gi);
                let yaw = (gate.normal.x).atan2(gate.normal.z) as f32;
                let base = mat_mul(
                    &mat_translation([gate.pos.x as f32, gate.pos.y as f32, gate.pos.z as f32]),
                    &mat_rot_y(yaw),
                );
                let m = mat_mul(&base, &mat_scale_uniform(gate.r as f32));
                let tint: [f32; 4] = match i {
                    0 => {
                        let p = 0.92 + 0.12 * (time * 3.2).sin();
                        [p, 0.698 * p, 0.145 * p, 1.0]
                    }
                    1 => [0.984, 0.914, 0.686, 0.49],
                    _ => [0.984, 0.914, 0.686, 0.26],
                };
                write_model(&self.queue, &self.ring_draws[i], &m, tint);
                if i == 0 {
                    let ms = mat_mul(&base, &mat_mul(&mat_rot_z(time * 0.35), &mat_scale_uniform(gate.r as f32)));
                    write_model(&self.queue, &self.stripe_draw, &ms, [1.0, 0.965, 0.855, 1.0]);
                }
            }
        }

        let wrap_d = |cx: f64, cz: f64| -> f64 {
            let dx = crate::world::wrap(cx - cam.pos[0] as f64);
            let dz = crate::world::wrap(cz - cam.pos[2] as f64);
            (dx * dx + dz * dz).sqrt()
        };

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("scenery"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Load,
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: depth_view,
                depth_ops: Some(wgpu::Operations {
                    load: depth_load,
                    store: depth_store,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });

        // opaque static meshes (range-culled like TS groups)
        pass.set_pipeline(&self.opaque_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        for mesh in &self.meshes {
            let limit = if self.detail == 0 { mesh.range.min(7000.0) } else { mesh.range };
            if wrap_d(mesh.cx, mesh.cz) >= limit {
                continue;
            }
            pass.set_vertex_buffer(0, mesh.vertex_buf.slice(..));
            pass.set_index_buffer(mesh.index_buf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..mesh.index_count, 0, 0..1);
        }

        // trees: chunk culling + distance thinning (TS drawRange behaviour)
        pass.set_pipeline(&self.tree_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_bind_group(1, &self.tree_bind_group, &[]);
        for chunk in &self.tree_chunks {
            let dist = wrap_d(chunk.cx, chunk.cz);
            if dist >= self.tree_far {
                continue;
            }
            let ret = if dist < 1680.0 {
                1.0
            } else {
                1.0 - (1.0 - self.tree_ret) * smooth(1680.0, self.tree_far, dist)
            };
            let keep = ((chunk.total_trees as f64 * ret).ceil() as u32).min(chunk.total_trees);
            if keep == 0 {
                continue;
            }
            pass.set_vertex_buffer(0, chunk.vertex_buf.slice(..));
            pass.set_index_buffer(chunk.index_buf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..keep * 12, 0, 0..1);
        }

        // turbine rotors (opaque, depth write on)
        pass.set_pipeline(&self.rotor_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        let rotor_limit = if self.detail == 0 { 7000.0 } else { 11800.0 };
        for (i, hub) in self.rotor_hubs.iter().enumerate() {
            if wrap_d(hub.x, hub.z) >= rotor_limit {
                continue;
            }
            pass.set_bind_group(1, &self.rotor_draws[i].bind_group, &[]);
            pass.set_vertex_buffer(0, self.rotor_vertex_buf.slice(..));
            pass.set_index_buffer(self.rotor_index_buf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.rotor_index_count, 0, 0..1);
        }

        // course rings (transparent, depth write off)
        if self.course.is_some() {
            pass.set_pipeline(&self.ring_pipeline);
            pass.set_bind_group(0, &self.bind_group, &[]);
            for (i, slot) in ring_gates.iter().enumerate() {
                if slot.is_none() {
                    continue;
                }
                pass.set_bind_group(1, &self.ring_draws[i].bind_group, &[]);
                pass.set_vertex_buffer(0, self.ring_vertex_buf.slice(..));
                pass.set_index_buffer(self.ring_index_buf.slice(..), wgpu::IndexFormat::Uint32);
                pass.draw_indexed(0..self.ring_index_count, 0, 0..1);
                if i == 0 {
                    pass.set_bind_group(1, &self.stripe_draw.bind_group, &[]);
                    pass.set_vertex_buffer(0, self.stripe_vertex_buf.slice(..));
                    pass.set_index_buffer(self.stripe_index_buf.slice(..), wgpu::IndexFormat::Uint32);
                    pass.draw_indexed(0..self.stripe_index_count, 0, 0..1);
                }
            }
        }
    }
}

