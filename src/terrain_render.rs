//! wgpu terrain / sea / sky renderer (whole world, static mesh).
//!
//! - Terrain: one static indexed mesh sampled every 128 m (step 8 of the
//!   16 m world grid) -> 257x257 vertices over +/-16384 m. Vertex colours
//!   (sand / grass / forest / rock / snow) and normals are baked CPU-side
//!   from `World::height`. Positions are stored world-space; the vertex
//!   shader subtracts the camera position (camera-relative rendering), so
//!   large world coordinates never reach the GPU as view-space floats.
//! - Near patch: a dynamic 16 m-resolution patch (129x129 verts, 2048 m
//!   across) centred on the camera XZ snapped to the 16 m grid, drawn over
//!   the far mesh at +0.25 m with an 8 m edge skirt. It is rebuilt only
//!   when the camera has moved >=8 m from the last patch centre, resampling
//!   a cloned copy of the world's heightfield. Patch vertices are stored
//!   relative to the patch origin and a second uniform buffer carries
//!   `camPos - patchOrigin`, so the same terrain shader works unchanged.
//! - Relief: day/dusk WebP maps (TS `day.webp`/`dusk.webp`, embedded from
//!   `src/render/`) decoded + mip-chained CPU-side at construction and mixed
//!   62% (pow-0.88 lifted) into the terrain albedo by the gold factor, so
//!   the vertex colour ramp (greens/snow) still shows through.
//! - Sea: one 48 km quad at y=0. Wave normals come from a CPU-baked
//!   128x128 Phillips-spectrum FFT field (see `sea_normal_texture`, a
//!   documented visual-only deviation from a GPU-compute FFT), sampled at
//!   three scrolling scales and whiteout-blended, with crest foam from the
//!   baked height channel.
//! - Sky: a fullscreen triangle drawn FIRST (depth compare `Always`,
//!   depth write off), golden-hour gradient + sun disc/glow + dither.
//! - Clouds: ~90 camera-facing billboard quads (y 700-1100 m) with a soft
//!   procedural puff texture, toroidally wrapped around the camera inside
//!   the vertex shader, warm sun tint, horizon/vertical distance fades,
//!   depth test on / depth write off, drawn after terrain + sea.
//! - Gold factor: see [`TerrainRenderer::set_gold`].
//!
//! Camera convention for [`Camera`]:
//! - `yaw` (rad): 0 faces -Z; positive yaw turns toward +X, i.e.
//!   forward = (sin yaw * cos pitch, sin pitch, -cos yaw * cos pitch),
//!   matching the TS suit heading (`sin(yaw), 0, -cos(yaw)`).
//! - `pitch` (rad): positive looks up (TS `gamma` sign).
//! - `fov_y`: vertical field of view in RADIANS. Values > 3.5 (impossible
//!   in radians, e.g. 56) are treated as degrees for TS compatibility.
//! - `aspect`: width / height (> 0; <= 0 falls back to 1).
//!
//! The caller MUST call [`TerrainRenderer::resize`] with the exact size of
//! the surface view before [`TerrainRenderer::render`] (the internal depth
//! texture must match the colour attachment size). If no depth texture has
//! been created yet, `render` is a no-op.

use wgpu::util::DeviceExt;

pub struct Camera {
    pub pos: [f32; 3],
    pub yaw: f32,
    pub pitch: f32,
    /// Roll about the view axis (rad), TS `rotateZ` convention: positive
    /// rotates the camera counter-clockwise on screen (right' =
    /// right*cos + up*sin, up' = -right*sin + up*cos). Bank-coupled chase
    /// roll is `-bank * 0.19` (aircraft) — see `camera.rs`.
    pub roll: f32,
    pub fov_y: f32,
    pub aspect: f32,
}

const NEAR: f32 = 1.0;
const FAR: f32 = 100_000.0;
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
/// Golden-hour sun direction (normalised in `new`/`render` uniform fill).
const SUN_DIR: [f32; 3] = [0.706, 0.269, -0.655]; // TS golden-hour sun (sky.ts uSun gold)
/// Default gold factor (see `TerrainRenderer::set_gold`).
const GOLD: f32 = 0.7;
/// Uniform buffer size: mat4 + 7 vec4 = 64 + 112 = 176.
const UNIFORM_SIZE: u64 = 176;

/// Embedded TS relief maps (2048x2048 lossy WebP, torus-baked so the
/// Repeat wrap is seamless).
const RELIEF_DAY_WEBP: &[u8] = include_bytes!("render/day.webp");
const RELIEF_DUSK_WEBP: &[u8] = include_bytes!("render/dusk.webp");
/// Cap on the relief base size; TS ships 2048². Dropped to 1024² only if
/// decode + mip-chain startup proves too slow on wasm (see verification).
const RELIEF_MAX_BASE: u32 = 2048;
/// FFT sea-normal field edge length.
const SEA_N: usize = 128;

// ---- near patch ----
/// Patch cells per side: 128 cells @16 m = 2048 m across.
const PATCH_CELLS: usize = 128;
/// Patch vertices per side (cells + 1); grid-aligned to heightfield nodes.
const PATCH_N: usize = PATCH_CELLS + 1;
/// Half the patch span in metres (patch origin = centre - 1024 m).
const PATCH_HALF_M: f64 = 1024.0;
/// Vertical lift over the far mesh to avoid z-fighting where it overlaps.
const PATCH_Y: f64 = 0.25;
/// Edge skirt drop: outer-ring verts duplicated 8 m below the surface.
const PATCH_SKIRT_DROP: f32 = 8.0;
/// Rebuild when the camera moved at least this far (half a cell) from the
/// last patch centre.
const PATCH_REBUILD_DIST: f64 = 8.0;
const PATCH_MAIN_VERTS: usize = PATCH_N * PATCH_N;
/// Perimeter verts on a 129-side ring: 4*129 - 4 corners counted twice.
const PATCH_RING_VERTS: usize = 4 * PATCH_N - 4;
const PATCH_VERT_COUNT: usize = PATCH_MAIN_VERTS + PATCH_RING_VERTS;

// ---- clouds ----
/// Billboard cloud count (TS tier count is 91; 91 here too).
const CLOUD_COUNT: usize = 91;
/// Cloud puff texture edge length (CPU-generated RGBA8).
const CLOUD_TEX_SIZE: u32 = 256;

const SHADER: &str = r#"
struct Uniforms {
    view_proj: mat4x4<f32>,
    cam_pos: vec4<f32>,
    sun_dir: vec4<f32>,
    cam_right: vec4<f32>,
    cam_up: vec4<f32>,
    cam_fwd: vec4<f32>,
    params: vec4<f32>, // x: tan(fov_y/2), y: aspect, z: time, w: gold
    world_origin: vec4<f32>, // patch origin (0 for far mesh); see terrain_fs
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(1) @binding(0) var relief_day: texture_2d<f32>;
@group(1) @binding(1) var relief_dusk: texture_2d<f32>;
@group(1) @binding(2) var relief_smp: sampler;
@group(1) @binding(3) var sea_normal_tex: texture_2d<f32>;

fn horizon_color(dir: vec3<f32>) -> vec3<f32> {
    let s = clamp(dot(dir, u.sun_dir.xyz), 0.0, 1.0);
    // Deepened ~x0.92 from the TS values, with the daylight blue base
    // saturated a touch (B lifted, R/G lowered); gold/daylight mixes intact.
    let blue = mix(vec3<f32>(0.724, 0.775, 0.815), vec3<f32>(0.920, 0.859, 0.734), pow(s, 5.0) * 0.85);
    let gold = mix(vec3<f32>(0.730, 0.653, 0.601), vec3<f32>(0.920, 0.710, 0.470), pow(s, 3.5));
    return mix(blue, gold, u.params.w);
}

fn apply_haze(col: vec3<f32>, rel: vec3<f32>) -> vec3<f32> {
    let d = length(rel);
    let dir = rel / max(d, 1.0);
    var f = 1.0 - exp(-d * 0.000045);
    // Gentle far ramp to the 0.97 cap by 20 km (was forced 1.0 at 16 km);
    // the 3% remainder keeps distant land from washing out completely.
    f = max(f, smoothstep(12000.0, 20000.0, d) * 0.97);
    return mix(col, horizon_color(dir), clamp(f, 0.0, 0.97));
}

fn dither(p: vec2<f32>) -> f32 {
    return fract(sin(dot(p, vec2<f32>(12.9898, 78.233))) * 43758.5453);
}

// ---- terrain ----
struct TerrainIn {
    @location(0) pos: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) color: vec3<f32>,
}
struct TerrainOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) color: vec3<f32>,
    @location(1) normal: vec3<f32>,
    @location(2) rel: vec3<f32>,
}
@vertex
fn terrain_vs(input: TerrainIn) -> TerrainOut {
    var out: TerrainOut;
    let rel = input.pos - u.cam_pos.xyz;
    out.clip = u.view_proj * vec4<f32>(rel, 1.0);
    out.color = input.color;
    out.normal = input.normal;
    out.rel = rel;
    return out;
}
@fragment
fn terrain_fs(v: TerrainOut) -> @location(0) vec4<f32> {
    let n = normalize(v.normal);
    let sun = u.sun_dir.xyz;
    let diff = max(dot(n, sun), 0.0);
    let hemi = mix(vec3<f32>(0.37, 0.35, 0.29), vec3<f32>(0.43, 0.56, 0.66), n.y * 0.5 + 0.5);
    // Terrain-only sun warmth scaled by 0.75: at gold=0.7 the dusk relief
    // is already ~94% dusk, so full-strength orange sun tint double-warms
    // (muddy brown, greens lost). Sky/sea keep their own gold tints below.
    let sun_col = mix(vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(1.0, 0.72, 0.50), u.params.w * 0.75);
    // World XZ for the relief maps. Far mesh: rel + camPos. Near patch:
    // camPos' = camPos - patchOrigin and world_origin = patchOrigin, so
    // rel + camPos' + world_origin is the same true world position
    // (patch origins are exact multiples of 16 m, exact in f32).
    let world = v.rel + u.cam_pos.xyz + u.world_origin.xyz;
    let uv = (world.xz + vec2<f32>(16384.0)) / 32768.0;
    let day_rgb = textureSample(relief_day, relief_smp, uv).rgb;
    let dusk_rgb = textureSample(relief_dusk, relief_smp, uv).rgb;
    let relief = mix(day_rgb, dusk_rgb, smoothstep(0.25, 0.75, u.params.w));
    // Baked relief is dark: pow-0.88 lift before mixing (snow in the
    // vertex ramp is unaffected and now shows through at 0.62 relief).
    let relief_lifted = pow(relief, vec3<f32>(0.88));
    let albedo = mix(v.color, relief_lifted, 0.62);
    var col = albedo * (hemi * 0.85 + sun_col * diff * 1.05);
    col = apply_haze(col, v.rel);
    col += (dither(v.clip.xy) - 0.5) / 255.0;
    return vec4<f32>(col, 1.0);
}

// ---- sea (48 km quad, vertices are local offsets around the camera) ----
struct SeaIn {
    @location(0) pos: vec3<f32>,
}
struct SeaOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) world: vec3<f32>,
    @location(1) rel: vec3<f32>,
}
@vertex
fn sea_vs(input: SeaIn) -> SeaOut {
    var out: SeaOut;
    let rel = vec3<f32>(input.pos.x, -u.cam_pos.y, input.pos.z);
    out.world = vec3<f32>(u.cam_pos.x + input.pos.x, 0.0, u.cam_pos.z + input.pos.z);
    out.rel = rel;
    out.clip = u.view_proj * vec4<f32>(rel, 1.0);
    return out;
}
@fragment
fn sea_fs(v: SeaOut) -> @location(0) vec4<f32> {
    let p = v.world.xz;
    let t = u.params.z;
    let dist = length(v.rel);
    // Fade the fine waves out with distance to avoid sparkle/aliasing.
    let detail = mix(1.0, 0.35, clamp(dist * 0.00035, 0.0, 1.0));
    // FFT-baked normal field (128x128 over a 256 m tile, CPU Phillips+IFFT)
    // at three scrolling scales, whiteout-blended: n = (x1+x2, y1+y2, z1*z2).
    let s1 = textureSample(sea_normal_tex, relief_smp,
        p * 0.00390625 + vec2<f32>(t * 0.017, t * 0.009));
    let rp30 = vec2<f32>(p.x * 0.8660254 - p.y * 0.5, p.x * 0.5 + p.y * 0.8660254);
    let s2 = textureSample(sea_normal_tex, relief_smp,
        rp30 * 0.01098901 + vec2<f32>(-t * 0.023, t * 0.031));
    let rp20 = vec2<f32>(p.x * 0.9396926 + p.y * 0.3420201, -p.x * 0.3420201 + p.y * 0.9396926);
    let s3 = textureSample(sea_normal_tex, relief_smp,
        rp20 * 0.02702703 + vec2<f32>(t * 0.051, -t * 0.037));
    var n1 = s1.rgb * 2.0 - 1.0;
    var n2 = s2.rgb * 2.0 - 1.0;
    var n3 = s3.rgb * 2.0 - 1.0;
    n1.y = abs(n1.y); n2.y = abs(n2.y); n3.y = abs(n3.y);
    n1 = normalize(n1); n2 = normalize(n2); n3 = normalize(n3);
    let w2 = 0.75 * detail;
    let w3 = 0.55 * detail;
    var nb = normalize(vec3<f32>(n1.x + n2.x * w2, n1.y + n2.y * w2, n1.z * n2.z));
    nb = normalize(vec3<f32>(nb.x + n3.x * w3, nb.y + n3.y * w3, nb.z * n3.z));
    // Tiny high-frequency sin detail on top of the baked field.
    let gx = sin(p.x * 0.18 + t * 2.1) * 0.020 * detail + sin(p.y * 0.23 - t * 1.7) * 0.014 * detail;
    let gz = sin(p.y * 0.16 - t * 1.9) * 0.020 * detail + sin(p.x * 0.21 + t * 1.4) * 0.014 * detail;
    let n = normalize(nb + vec3<f32>(gx, 0.0, gz));
    let crest_h = s1.a * 0.5 + s2.a * 0.3 + s3.a * 0.2;
    let view_dir = normalize(v.rel);
    let refl_dir = reflect(view_dir, n);
    let cos_i = clamp(dot(-view_dir, n), 0.0, 1.0);
    let refl_amt = clamp(0.095 + 0.68 * pow(1.0 - cos_i, 4.0), 0.0, 0.9);
    // Broad procedural pattern so the deep colour is not one flat fill.
    let pat = 0.5 + 0.5 * sin(p.x * 0.00031 + sin(p.y * 0.00023 + t * 0.05) * 1.7)
        * sin(p.y * 0.00027 - t * 0.04);
    var deep = mix(vec3<f32>(0.032, 0.126, 0.173), vec3<f32>(0.060, 0.240, 0.290), pat);
    deep *= mix(vec3<f32>(1.0), vec3<f32>(0.88, 0.78, 0.74), u.params.w);
    var sky_ref = horizon_color(refl_dir);
    sky_ref = mix(sky_ref, mix(vec3<f32>(0.27, 0.492, 0.665), vec3<f32>(0.563, 0.493, 0.562), u.params.w),
        smoothstep(0.0, 0.62, refl_dir.y));
    var col = mix(deep, sky_ref, refl_amt);
    let sr = max(dot(refl_dir, u.sun_dir.xyz), 0.0);
    let shine = mix(vec3<f32>(1.0, 0.938, 0.782), vec3<f32>(1.0, 0.655, 0.352), u.params.w);
    col += shine * (pow(sr, 240.0) * 1.6 + pow(sr, 24.0) * 0.18);
    // Crest foam from the baked height channel (no shoreline foam: there is
    // no depth texture in this renderer).
    let foam = smoothstep(0.68, 0.92, crest_h) * 0.35 * detail;
    col = mix(col, vec3<f32>(0.92, 0.95, 0.97), foam);
    col = apply_haze(col, v.rel);
    col += (dither(v.clip.xy) - 0.5) / 255.0;
    return vec4<f32>(col, 1.0);
}

// ---- sky (fullscreen triangle, drawn first) ----
struct SkyOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) ndc: vec2<f32>,
}
@vertex
fn sky_vs(@builtin(vertex_index) i: u32) -> SkyOut {
    var pts = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
    let p = pts[i];
    var out: SkyOut;
    out.clip = vec4<f32>(p, 1.0, 1.0);
    out.ndc = p;
    return out;
}
@fragment
fn sky_fs(v: SkyOut) -> @location(0) vec4<f32> {
    let dir = normalize(u.cam_fwd.xyz
        + u.cam_right.xyz * (v.ndc.x * u.params.y * u.params.x)
        + u.cam_up.xyz * (v.ndc.y * u.params.x));
    let sun = u.sun_dir.xyz;
    let gold = u.params.w;
    let hor = horizon_color(dir);
    let mid = mix(vec3<f32>(0.355, 0.562, 0.721), vec3<f32>(0.60, 0.562, 0.596), gold);
    let top = mix(vec3<f32>(0.067, 0.211, 0.383), vec3<f32>(0.153, 0.245, 0.397), gold);
    let y = max(dir.y, 0.0);
    var col = mix(hor, mid, 1.0 - exp(-y * 5.8));
    col = mix(col, top, smoothstep(0.065, 1.0, y));
    // Below the horizon keep a slightly darkened horizon colour; the sea
    // and terrain cover almost all of it.
    col = mix(col, hor * vec3<f32>(0.72, 0.74, 0.78), smoothstep(0.0, 0.25, -dir.y));
    let s = clamp(dot(dir, sun), 0.0, 1.0);
    let glow = mix(vec3<f32>(1.0, 0.91, 0.70), vec3<f32>(1.0, 0.585, 0.231), gold);
    col += glow * (pow(s, 12.0) * 0.15 + pow(s, 74.0) * 0.18 + pow(s, 510.0) * 0.31 + pow(s, 1600.0) * 0.22);
    col = mix(col, vec3<f32>(1.0, 0.999, 0.908), smoothstep(0.99978, 0.99985, s));
    col += (dither(v.clip.xy) - 0.5) / 255.0;
    return vec4<f32>(col, 1.0);
}
"#;

/// Cloud billboards. Separate module (same `Uniforms` layout as `SHADER`)
/// so the opaque pipelines never reference the `@group(1)` texture/sampler.
/// Billboard expansion uses the existing `cam_right` / `cam_up` uniforms.
/// Cloud centres live in world space on the 32768 m torus; the vertex
/// shader wraps `centre - camPos` into +/-16384 m so the nearest toroidal
/// copy of each cloud is always the one drawn around the camera.
const CLOUD_SHADER: &str = r#"
struct Uniforms {
    view_proj: mat4x4<f32>,
    cam_pos: vec4<f32>,
    sun_dir: vec4<f32>,
    cam_right: vec4<f32>,
    cam_up: vec4<f32>,
    cam_fwd: vec4<f32>,
    params: vec4<f32>, // x: tan(fov_y/2), y: aspect, z: time, w: gold
    world_origin: vec4<f32>, // unused here; keeps the shared buffer layout
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(1) @binding(0) var puff_tex: texture_2d<f32>;
@group(1) @binding(1) var puff_smp: sampler;

fn horizon_color(dir: vec3<f32>) -> vec3<f32> {
    let s = clamp(dot(dir, u.sun_dir.xyz), 0.0, 1.0);
    let blue = mix(vec3<f32>(0.798, 0.85, 0.861), vec3<f32>(1.0, 0.934, 0.798), pow(s, 5.0) * 0.85);
    let gold = mix(vec3<f32>(0.793, 0.71, 0.653), vec3<f32>(1.0, 0.772, 0.511), pow(s, 3.5));
    return mix(blue, gold, u.params.w);
}

fn wrap_delta(d: f32) -> f32 {
    return d - 32768.0 * floor((d + 16384.0) / 32768.0);
}

struct CloudIn {
    @location(0) center: vec3<f32>,
    @location(1) corner: vec2<f32>,
    @location(2) size: vec2<f32>,
    @location(3) params: vec2<f32>, // x: uv rotation angle, y: alpha scale
}
struct CloudOut {
    @builtin(position) clip: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) center_rel: vec3<f32>,
    @location(2) fade: f32,
}
@vertex
fn cloud_vs(input: CloudIn) -> CloudOut {
    var out: CloudOut;
    let rel_center = vec3<f32>(
        wrap_delta(input.center.x - u.cam_pos.x),
        input.center.y - u.cam_pos.y,
        wrap_delta(input.center.z - u.cam_pos.z));
    let world_rel = rel_center
        + u.cam_right.xyz * (input.corner.x * input.size.x)
        + u.cam_up.xyz * (input.corner.y * input.size.y);
    out.clip = u.view_proj * vec4<f32>(world_rel, 1.0);
    let ca = cos(input.params.x);
    let sa = sin(input.params.x);
    let rotated = vec2<f32>(
        input.corner.x * ca - input.corner.y * sa,
        input.corner.x * sa + input.corner.y * ca);
    out.uv = rotated * 0.88 + vec2<f32>(0.5, 0.5);
    let dist = length(rel_center);
    var fade = input.params.y;
    // Fade out toward the horizon ring (fully gone by ~16 km).
    fade *= 1.0 - smoothstep(9000.0, 16000.0, dist);
    // Fade out once the camera climbs above the cloud layer.
    fade *= smoothstep(-500.0, -80.0, rel_center.y);
    // Fade in with distance so flying through a billboard never pops.
    fade *= smoothstep(120.0, 700.0, dist);
    out.fade = clamp(fade, 0.0, 1.0);
    out.center_rel = rel_center;
    return out;
}
@fragment
fn cloud_fs(v: CloudOut) -> @location(0) vec4<f32> {
    let tex = textureSample(puff_tex, puff_smp, v.uv);
    let a = tex.a * v.fade;
    if (a < 0.004) {
        discard;
    }
    let dist = length(v.center_rel);
    let view_dir = v.center_rel / max(dist, 1.0);
    let gold = u.params.w;
    // tex.r is the puff luminance baked CPU-side (bright cores / tops).
    let lum = clamp(tex.r, 0.0, 1.0);
    var col = mix(vec3<f32>(0.54, 0.58, 0.66), vec3<f32>(0.98, 0.97, 0.95), lum);
    // Warm forward-scattered sun tint, stronger looking toward the sun.
    let sun_amt = pow(clamp(dot(view_dir, u.sun_dir.xyz), 0.0, 1.0), 3.0);
    let sun_tint = mix(vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(1.0, 0.70, 0.44), gold);
    col = mix(col * 0.82, col * sun_tint * 1.12, clamp(0.30 + 0.70 * sun_amt, 0.0, 1.0));
    // Blend toward the horizon colour with distance (same haze rate as terrain).
    let haze_f = clamp((1.0 - exp(-dist * 0.00008)) * 0.55, 0.0, 0.6);
    col = mix(col, horizon_color(view_dir), haze_f);
    return vec4<f32>(col, a);
}
"#;

pub struct TerrainRenderer {
    queue: wgpu::Queue,
    uniform_buf: wgpu::Buffer,
    bind_group: wgpu::BindGroup,
    sky_pipeline: wgpu::RenderPipeline,
    sea_pipeline: wgpu::RenderPipeline,
    terrain_pipeline: wgpu::RenderPipeline,
    terrain_vertex_buf: wgpu::Buffer,
    terrain_index_buf: wgpu::Buffer,
    terrain_index_count: u32,
    sea_vertex_buf: wgpu::Buffer,
    sea_index_buf: wgpu::Buffer,
    /// Gold factor 0..1 (default [`GOLD`]); see `set_gold`.
    gold: f32,
    // ---- near patch ----
    /// Cloned heightfield used to resample the patch (16.7 MB at 2048^2).
    heights: Vec<f32>,
    /// False if the cloned heights did not match the 2048x2048 world grid.
    patch_enabled: bool,
    patch_uniform_buf: wgpu::Buffer,
    patch_bind_group: wgpu::BindGroup,
    patch_vertex_buf: wgpu::Buffer,
    patch_index_buf: wgpu::Buffer,
    patch_index_count: u32,
    /// World XZ of the patch grid corner (centre - 1024 m), unwrapped.
    patch_origin: [f64; 2],
    /// Snapped centre the current patch was built for (world XZ, unwrapped).
    patch_center: [f64; 2],
    patch_built: bool,
    // ---- clouds ----
    cloud_pipeline: wgpu::RenderPipeline,
    cloud_bind_group: wgpu::BindGroup,
    cloud_vertex_buf: wgpu::Buffer,
    cloud_index_buf: wgpu::Buffer,
    cloud_index_count: u32,
    _cloud_tex: wgpu::Texture,
    /// Relief + FFT sea-normal textures (group(1) of the opaque pipelines).
    relief_bind_group: wgpu::BindGroup,
    _relief_day_tex: wgpu::Texture,
    _relief_dusk_tex: wgpu::Texture,
    _sea_normal_tex: wgpu::Texture,
    _depth_tex: Option<wgpu::Texture>,
    depth_view: Option<wgpu::TextureView>,
    depth_size: (u32, u32),
}

impl TerrainRenderer {
    pub fn new(
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        format: wgpu::TextureFormat,
        world: &crate::world::World,
    ) -> Self {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("terrain-sky-sea"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });

        let uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("terrain-uniforms"),
            size: UNIFORM_SIZE,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("terrain-uniforms-layout"),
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
            label: Some("terrain-uniforms-bg"),
            layout: &bind_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform_buf.as_entire_binding(),
            }],
        });
        // ---- relief (day/dusk) + FFT sea normals: opaque group(1) ----
        let tex_entry = |binding: u32| wgpu::BindGroupLayoutEntry {
            binding,
            visibility: wgpu::ShaderStages::FRAGMENT,
            ty: wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        };
        let relief_tex_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("relief-sea-layout"),
            entries: &[
                tex_entry(0),
                tex_entry(1),
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
                tex_entry(3),
            ],
        });
        let relief_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("relief-sea-sampler"),
            address_mode_u: wgpu::AddressMode::Repeat,
            address_mode_v: wgpu::AddressMode::Repeat,
            address_mode_w: wgpu::AddressMode::Repeat,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Linear,
            lod_min_clamp: 0.0,
            lod_max_clamp: 32.0,
            compare: None,
            anisotropy_clamp: 1,
            border_color: None,
        });
        let day_tex = upload_rgba_levels(
            device,
            queue,
            "relief-day",
            &relief_levels(RELIEF_DAY_WEBP),
            wgpu::TextureFormat::Rgba8UnormSrgb,
        );
        let dusk_tex = upload_rgba_levels(
            device,
            queue,
            "relief-dusk",
            &relief_levels(RELIEF_DUSK_WEBP),
            wgpu::TextureFormat::Rgba8UnormSrgb,
        );
        let (sea_bytes, sea_w, sea_h) = sea_normal_texture();
        let sea_normal_tex = upload_rgba_levels(
            device,
            queue,
            "sea-normals-fft",
            &[(sea_w, sea_h, sea_bytes)],
            wgpu::TextureFormat::Rgba8Unorm,
        );
        let relief_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("relief-sea-bg"),
            layout: &relief_tex_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(
                        &day_tex.create_view(&wgpu::TextureViewDescriptor::default()),
                    ),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(
                        &dusk_tex.create_view(&wgpu::TextureViewDescriptor::default()),
                    ),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::Sampler(&relief_sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: wgpu::BindingResource::TextureView(
                        &sea_normal_tex.create_view(&wgpu::TextureViewDescriptor::default()),
                    ),
                },
            ],
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("terrain-pipeline-layout"),
            bind_group_layouts: &[&bind_layout, &relief_tex_layout],
            push_constant_ranges: &[],
        });

        let target = [Some(wgpu::ColorTargetState {
            format,
            blend: None,
            write_mask: wgpu::ColorWrites::ALL,
        })];
        let terrain_layout = wgpu::VertexBufferLayout {
            array_stride: 36,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 24, shader_location: 2, format: wgpu::VertexFormat::Float32x3 },
            ],
        };
        let sea_layout = wgpu::VertexBufferLayout {
            array_stride: 12,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
            ],
        };

        let make_pipeline = |label: &'static str,
                             vs: &'static str,
                             fs: &'static str,
                             buffers: &[wgpu::VertexBufferLayout],
                             depth_compare: wgpu::CompareFunction,
                             depth_write: bool|
         -> wgpu::RenderPipeline {
            device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pipeline_layout),
                vertex: wgpu::VertexState {
                    module: &shader,
                    entry_point: Some(vs),
                    compilation_options: Default::default(),
                    buffers,
                },
                fragment: Some(wgpu::FragmentState {
                    module: &shader,
                    entry_point: Some(fs),
                    compilation_options: Default::default(),
                    targets: &target,
                }),
                primitive: wgpu::PrimitiveState {
                    cull_mode: None,
                    ..Default::default()
                },
                depth_stencil: Some(wgpu::DepthStencilState {
                    format: DEPTH_FORMAT,
                    depth_write_enabled: depth_write,
                    depth_compare,
                    stencil: wgpu::StencilState::default(),
                    bias: wgpu::DepthBiasState::default(),
                }),
                multisample: wgpu::MultisampleState::default(),
                cache: None,
                multiview: None,
            })
        };

        let sky_pipeline = make_pipeline("sky", "sky_vs", "sky_fs", &[], wgpu::CompareFunction::Always, false);
        let sea_pipeline = make_pipeline(
            "sea",
            "sea_vs",
            "sea_fs",
            &[sea_layout],
            wgpu::CompareFunction::Less,
            true,
        );
        let terrain_pipeline = make_pipeline(
            "terrain",
            "terrain_vs",
            "terrain_fs",
            &[terrain_layout],
            wgpu::CompareFunction::Less,
            true,
        );

        // ---- clouds: billboard pipeline + puff texture ----
        let cloud_tex_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("cloud-tex-layout"),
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
        let cloud_pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("cloud-pipeline-layout"),
            bind_group_layouts: &[&bind_layout, &cloud_tex_layout],
            push_constant_ranges: &[],
        });
        let cloud_shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("terrain-clouds"),
            source: wgpu::ShaderSource::Wgsl(CLOUD_SHADER.into()),
        });
        let cloud_layout = wgpu::VertexBufferLayout {
            array_stride: 36,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &[
                wgpu::VertexAttribute { offset: 0, shader_location: 0, format: wgpu::VertexFormat::Float32x3 },
                wgpu::VertexAttribute { offset: 12, shader_location: 1, format: wgpu::VertexFormat::Float32x2 },
                wgpu::VertexAttribute { offset: 20, shader_location: 2, format: wgpu::VertexFormat::Float32x2 },
                wgpu::VertexAttribute { offset: 28, shader_location: 3, format: wgpu::VertexFormat::Float32x2 },
            ],
        };
        let cloud_blend = wgpu::BlendState {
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
        let cloud_target = [Some(wgpu::ColorTargetState {
            format,
            blend: Some(cloud_blend),
            write_mask: wgpu::ColorWrites::ALL,
        })];
        let cloud_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("clouds"),
            layout: Some(&cloud_pipeline_layout),
            vertex: wgpu::VertexState {
                module: &cloud_shader,
                entry_point: Some("cloud_vs"),
                compilation_options: Default::default(),
                buffers: &[cloud_layout],
            },
            fragment: Some(wgpu::FragmentState {
                module: &cloud_shader,
                entry_point: Some("cloud_fs"),
                compilation_options: Default::default(),
                targets: &cloud_target,
            }),
            primitive: wgpu::PrimitiveState {
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: Some(wgpu::DepthStencilState {
                format: DEPTH_FORMAT,
                depth_write_enabled: false,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: wgpu::StencilState::default(),
                bias: wgpu::DepthBiasState::default(),
            }),
            multisample: wgpu::MultisampleState::default(),
            cache: None,
            multiview: None,
        });

        let (puff_bytes, puff_w, puff_h) = cloud_puff_texture();
        let cloud_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("cloud-puff"),
            size: wgpu::Extent3d { width: puff_w, height: puff_h, depth_or_array_layers: 1 },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: wgpu::TextureFormat::Rgba8UnormSrgb,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &cloud_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            &puff_bytes,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(puff_w * 4),
                rows_per_image: Some(puff_h),
            },
            wgpu::Extent3d { width: puff_w, height: puff_h, depth_or_array_layers: 1 },
        );
        let cloud_tex_view = cloud_tex.create_view(&wgpu::TextureViewDescriptor::default());
        let cloud_sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("cloud-puff-sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            mipmap_filter: wgpu::FilterMode::Linear,
            lod_min_clamp: 0.0,
            lod_max_clamp: 1.0,
            compare: None,
            anisotropy_clamp: 1,
            border_color: None,
        });
        let cloud_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("cloud-tex-bg"),
            layout: &cloud_tex_layout,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: wgpu::BindingResource::TextureView(&cloud_tex_view) },
                wgpu::BindGroupEntry { binding: 1, resource: wgpu::BindingResource::Sampler(&cloud_sampler) },
            ],
        });
        let (cloud_verts, cloud_indices) = cloud_geometry();
        let cloud_index_count = cloud_indices.len() as u32;
        let cloud_vertex_buf = buffer_from_f32s(device, "cloud-verts", &cloud_verts);
        let cloud_index_buf = buffer_from_u32s(device, "cloud-indices", &cloud_indices);

        // ---- patch uniforms (same layout; cam_pos rewritten per frame) ----
        let patch_uniform_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("terrain-patch-uniforms"),
            size: UNIFORM_SIZE,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let patch_bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("terrain-patch-uniforms-bg"),
            layout: &bind_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: patch_uniform_buf.as_entire_binding(),
            }],
        });

        // ---- terrain mesh: step 8 of the 16 m grid = 128 m cells ----
        const N: usize = 257; // vertices per side, spans -HALF..=+HALF
        const STEP: f64 = 128.0;
        let mut verts: Vec<f32> = Vec::with_capacity(N * N * 9);
        for j in 0..N {
            let z = -crate::world::HALF + j as f64 * STEP;
            for i in 0..N {
                let x = -crate::world::HALF + i as f64 * STEP;
                let h = world.height(x, z);
                // Central-difference gradient at mesh spacing; world.height
                // wraps, so the duplicated seam column/row matches up.
                let dx = (world.height(x + STEP, z) - world.height(x - STEP, z)) / (2.0 * STEP);
                let dz = (world.height(x, z + STEP) - world.height(x, z - STEP)) / (2.0 * STEP);
                let inv = 1.0 / (1.0 + dx * dx + dz * dz).sqrt();
                let (nx, ny, nz) = (-dx * inv, inv, -dz * inv);
                let slope = 1.0 - ny;
                let c = terrain_color(h, slope, x, z);
                verts.extend_from_slice(&[
                    x as f32, h as f32, z as f32,
                    nx as f32, ny as f32, nz as f32,
                    c[0], c[1], c[2],
                ]);
            }
        }
        let mut indices: Vec<u32> = Vec::with_capacity((N - 1) * (N - 1) * 6);
        for j in 0..(N - 1) {
            for i in 0..(N - 1) {
                let k = (j * N + i) as u32;
                let s = N as u32;
                indices.extend_from_slice(&[k, k + s, k + 1, k + 1, k + s, k + s + 1]);
            }
        }
        let terrain_index_count = indices.len() as u32;
        let (terrain_vertex_buf, terrain_index_buf) = (
            buffer_from_f32s(device, "terrain-verts", &verts),
            buffer_from_u32s(device, "terrain-indices", &indices),
        );

        // ---- sea: one 48 km quad, local offsets around the camera ----
        let s: f32 = 24000.0;
        let sea_verts: [f32; 12] = [
            -s, 0.0, -s,
            s, 0.0, -s,
            -s, 0.0, s,
            s, 0.0, s,
        ];
        let sea_indices: [u32; 6] = [0, 2, 1, 1, 2, 3];
        let sea_vertex_buf = buffer_from_f32s(device, "sea-verts", &sea_verts);
        let sea_index_buf = buffer_from_u32s(device, "sea-indices", &sea_indices);

        // ---- near patch: static index buffer + preallocated vertex buf ----
        // Indices never depend on position, so they are built once here;
        // only the vertex buffer is rewritten on rebuild.
        let mut patch_indices: Vec<u32> = Vec::with_capacity(PATCH_CELLS * PATCH_CELLS * 6 + PATCH_RING_VERTS * 6);
        for j in 0..PATCH_CELLS {
            for i in 0..PATCH_CELLS {
                let k = (j * PATCH_N + i) as u32;
                let s = PATCH_N as u32;
                patch_indices.extend_from_slice(&[k, k + s, k + 1, k + 1, k + s, k + s + 1]);
            }
        }
        let ring = patch_ring();
        for r in 0..ring.len() {
            let (ai, aj) = ring[r];
            let (bi, bj) = ring[(r + 1) % ring.len()];
            let top_a = (aj * PATCH_N + ai) as u32;
            let top_b = (bj * PATCH_N + bi) as u32;
            let skirt_a = (PATCH_MAIN_VERTS + r) as u32;
            let skirt_b = (PATCH_MAIN_VERTS + (r + 1) % ring.len()) as u32;
            patch_indices.extend_from_slice(&[top_a, top_b, skirt_a, top_b, skirt_b, skirt_a]);
        }
        let patch_index_count = patch_indices.len() as u32;
        let patch_index_buf = buffer_from_u32s(device, "patch-indices", &patch_indices);
        let patch_vertex_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("patch-verts"),
            size: (PATCH_VERT_COUNT * 9 * 4) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        // Clone the heightfield for patch resampling. `World::heights` is
        // public and always 2048x2048; guard anyway so a malformed world
        // disables the patch instead of panicking in grid_index.
        let patch_enabled = world.heights.len() == crate::world::N * crate::world::N;
        let heights = world.heights.clone();

        Self {
            queue: queue.clone(),
            uniform_buf,
            bind_group,
            sky_pipeline,
            sea_pipeline,
            terrain_pipeline,
            terrain_vertex_buf,
            terrain_index_buf,
            terrain_index_count,
            sea_vertex_buf,
            sea_index_buf,
            gold: GOLD,
            heights,
            patch_enabled,
            patch_uniform_buf,
            patch_bind_group,
            patch_vertex_buf,
            patch_index_buf,
            patch_index_count,
            patch_origin: [0.0, 0.0],
            patch_center: [0.0, 0.0],
            patch_built: false,
            cloud_pipeline,
            cloud_bind_group,
            cloud_vertex_buf,
            cloud_index_buf,
            cloud_index_count,
            _cloud_tex: cloud_tex,
            relief_bind_group,
            _relief_day_tex: day_tex,
            _relief_dusk_tex: dusk_tex,
            _sea_normal_tex: sea_normal_tex,
            _depth_tex: None,
            depth_view: None,
            depth_size: (0, 0),
        }
    }

    /// Sets the golden-hour factor mixed through the sky, sea and terrain
    /// shading (`u.params.w` in the shaders).
    ///
    /// Semantics: the value is passed straight through as the gold mix
    /// factor, clamped to `0..=1`.
    /// - `0.0` = neutral daylight (no golden tint),
    /// - `1.0` = full golden-hour tint,
    /// - `0.7` (the default) = the original baked-in golden-hour look.
    ///
    /// Non-finite values are ignored (the previous factor is kept).
    /// Takes effect on the next [`Self::render`] call.
    pub fn set_gold(&mut self, gold: f32) {
        if gold.is_finite() {
            self.gold = gold.clamp(0.0, 1.0);
        }
    }

    /// Current gold factor (see [`Self::set_gold`]); default `0.7`.
    pub fn gold(&self) -> f32 {
        self.gold
    }

    /// Rebuilds the near patch for the snapped centre `(center_x, center_z)`
    /// (world XZ on the 16 m grid, unwrapped). Resamples `self.heights` at
    /// heightfield nodes (patch verts are grid-aligned, so node heights are
    /// exact), recomputes normals/colours with the same ramp as the far
    /// mesh, adds the skirt ring, and uploads the vertex buffer.
    /// Called from `render` only when the camera moved >=8 m from the last
    /// centre (or on the first frame).
    fn rebuild_patch(&mut self, center_x: f64, center_z: f64) {
        if !self.patch_enabled {
            return;
        }
        let origin_x = center_x - PATCH_HALF_M;
        let origin_z = center_z - PATCH_HALF_M;
        let gi0 = ((origin_x + crate::world::HALF) / crate::world::CELL).round() as i64;
        let gj0 = ((origin_z + crate::world::HALF) / crate::world::CELL).round() as i64;
        let mut verts: Vec<f32> = Vec::with_capacity(PATCH_VERT_COUNT * 9);
        for j in 0..PATCH_N {
            for i in 0..PATCH_N {
                let lx = (-PATCH_HALF_M + i as f64 * crate::world::CELL) as f32;
                let lz = (-PATCH_HALF_M + j as f64 * crate::world::CELL) as f32;
                let v = patch_vertex(&self.heights, gi0 + i as i64, gj0 + j as i64, lx, lz, 0.0);
                verts.extend_from_slice(&v);
            }
        }
        for (i, j) in patch_ring() {
            let lx = (-PATCH_HALF_M + i as f64 * crate::world::CELL) as f32;
            let lz = (-PATCH_HALF_M + j as f64 * crate::world::CELL) as f32;
            let v = patch_vertex(
                &self.heights,
                gi0 + i as i64,
                gj0 + j as i64,
                lx,
                lz,
                PATCH_SKIRT_DROP,
            );
            verts.extend_from_slice(&v);
        }
        debug_assert_eq!(verts.len(), PATCH_VERT_COUNT * 9);
        let mut bytes = Vec::with_capacity(verts.len() * 4);
        for v in &verts {
            bytes.extend_from_slice(&v.to_le_bytes());
        }
        self.queue.write_buffer(&self.patch_vertex_buf, 0, &bytes);
        self.patch_origin = [origin_x, origin_z];
        self.patch_center = [center_x, center_z];
        self.patch_built = true;
    }

    pub fn resize(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        let (w, h) = (width.max(1), height.max(1));
        if self.depth_view.is_some() && self.depth_size == (w, h) {
            return;
        }
        let tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("terrain-depth"),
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
        time: f32,
    ) {
        // Cloned (refcounted) so the &mut self patch rebuild below does not
        // conflict with a borrow of the depth view held across it.
        let Some(depth_view) = self.depth_view.clone() else {
            return; // resize() must be called with the view size first
        };

        // Camera basis: yaw 0 -> -Z, positive yaw toward +X; pitch up > 0.
        let (sy, cy) = cam.yaw.sin_cos();
        let (sp, cp) = cam.pitch.sin_cos();
        let fwd = [sy * cp, sp, -cy * cp];
        let right0 = [cy, 0.0, sy];
        let up0 = cross(right0, fwd);
        // Roll about fwd (TS rotateZ): right' = right*cos(r) + up*sin(r),
        // up' = -right*sin(r) + up*cos(r). r=-bank*0.19 (bank right, >0)
        // rolls the camera clockwise, so the horizon tilts CCW.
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
            cam.fov_y.to_radians() // degrees (TS-style), see module docs
        } else {
            cam.fov_y
        }
        .clamp(0.05, 3.10);
        let aspect = if cam.aspect > 0.0 { cam.aspect } else { 1.0 };
        let tan_half = (0.5 * fov_rad).tan();
        let f = 1.0 / tan_half;

        // Row-major math matrices; flattened column-major for WGSL.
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

        // Near patch: rebuild only when the camera moved >=8 m (half a
        // cell) from the last snapped centre, or on the first frame. The
        // snapped centre is the nearest 16 m grid point to the camera XZ.
        if self.patch_enabled {
            let snap = |c: f64| {
                ((c + crate::world::HALF) / crate::world::CELL).round() * crate::world::CELL
                    - crate::world::HALF
            };
            let cam_x = cam.pos[0] as f64;
            let cam_z = cam.pos[2] as f64;
            let need_rebuild = !self.patch_built
                || (cam_x - self.patch_center[0]).abs() >= PATCH_REBUILD_DIST
                || (cam_z - self.patch_center[1]).abs() >= PATCH_REBUILD_DIST;
            if need_rebuild {
                self.rebuild_patch(snap(cam_x), snap(cam_z));
            }
        }

        let sl = norm3(SUN_DIR);
        let mut data = [0u8; UNIFORM_SIZE as usize];
        fill_uniforms(
            &mut data,
            &view_proj,
            [cam.pos[0], cam.pos[1], cam.pos[2]],
            &sl,
            self.gold,
            right,
            up,
            fwd,
            tan_half,
            aspect,
            time,
            [0.0, 0.0, 0.0],
        );
        self.queue.write_buffer(&self.uniform_buf, 0, &data);

        // Patch uniforms: identical except cam_pos is relative to the patch
        // origin, matching the origin-relative patch vertices. The shared
        // view_proj still applies because (world-origin)-(cam-origin) is
        // exactly (world-cam).
        if self.patch_enabled && self.patch_built {
            let patch_cam = [
                (cam.pos[0] as f64 - self.patch_origin[0]) as f32,
                cam.pos[1],
                (cam.pos[2] as f64 - self.patch_origin[1]) as f32,
            ];
            let mut pdata = [0u8; UNIFORM_SIZE as usize];
            fill_uniforms(
                &mut pdata,
                &view_proj,
                patch_cam,
                &sl,
                self.gold,
                right,
                up,
                fwd,
                tan_half,
                aspect,
                time,
                // Exact multiples of 16 m, exact in f32 (values << 2^24).
                [self.patch_origin[0] as f32, 0.0, self.patch_origin[1] as f32],
            );
            self.queue.write_buffer(&self.patch_uniform_buf, 0, &pdata);
        }

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("terrain-sky-sea"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                resolve_target: None,
                depth_slice: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color { r: 0.80, g: 0.72, b: 0.60, a: 1.0 }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &depth_view,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.0),
                    store: wgpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        });

        // Sky first: fullscreen triangle, Always test, no depth write.
        pass.set_pipeline(&self.sky_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_bind_group(1, &self.relief_bind_group, &[]);
        pass.draw(0..3, 0..1);

        pass.set_pipeline(&self.sea_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_bind_group(1, &self.relief_bind_group, &[]);
        pass.set_vertex_buffer(0, self.sea_vertex_buf.slice(..));
        pass.set_index_buffer(self.sea_index_buf.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..6, 0, 0..1);

        pass.set_pipeline(&self.terrain_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_bind_group(1, &self.relief_bind_group, &[]);
        pass.set_vertex_buffer(0, self.terrain_vertex_buf.slice(..));
        pass.set_index_buffer(self.terrain_index_buf.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..self.terrain_index_count, 0, 0..1);

        // Near 16 m patch over the far mesh (same pipeline, patch uniforms).
        if self.patch_enabled && self.patch_built {
            pass.set_pipeline(&self.terrain_pipeline);
            pass.set_bind_group(0, &self.patch_bind_group, &[]);
            pass.set_bind_group(1, &self.relief_bind_group, &[]);
            pass.set_vertex_buffer(0, self.patch_vertex_buf.slice(..));
            pass.set_index_buffer(self.patch_index_buf.slice(..), wgpu::IndexFormat::Uint32);
            pass.draw_indexed(0..self.patch_index_count, 0, 0..1);
        }

        // Clouds: transparent billboards over terrain+sea, depth test on,
        // depth write off, using the main (world-space camera) uniforms.
        pass.set_pipeline(&self.cloud_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_bind_group(1, &self.cloud_bind_group, &[]);
        pass.set_vertex_buffer(0, self.cloud_vertex_buf.slice(..));
        pass.set_index_buffer(self.cloud_index_buf.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..self.cloud_index_count, 0, 0..1);
    }
}

// ---- CPU helpers ----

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

/// Decodes an embedded relief WebP and builds its mip chain CPU-side by
/// progressive TriangleFilter halving to 1x1. Returns (w, h, RGBA8) per
/// level, level 0 first.
fn relief_levels(bytes: &[u8]) -> Vec<(u32, u32, Vec<u8>)> {
    let decoded = image::load_from_memory(bytes).expect("relief WebP decode");
    let mut cur = decoded.to_rgba8();
    let longest = cur.width().max(cur.height());
    if longest > RELIEF_MAX_BASE {
        let nw = (cur.width() as u64 * RELIEF_MAX_BASE as u64 / longest as u64).max(1) as u32;
        let nh = (cur.height() as u64 * RELIEF_MAX_BASE as u64 / longest as u64).max(1) as u32;
        cur = image::imageops::resize(&cur, nw, nh, image::imageops::FilterType::Triangle);
    }
    let mut levels = Vec::new();
    loop {
        let (w, h) = (cur.width(), cur.height());
        levels.push((w, h, cur.as_raw().clone()));
        if w <= 1 && h <= 1 {
            break;
        }
        let (nw, nh) = ((w / 2).max(1), (h / 2).max(1));
        cur = image::imageops::resize(&cur, nw, nh, image::imageops::FilterType::Triangle);
    }
    levels
}

/// Uploads RGBA8 levels (level 0 first) as one mipmapped texture.
fn upload_rgba_levels(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    label: &'static str,
    levels: &[(u32, u32, Vec<u8>)],
    format: wgpu::TextureFormat,
) -> wgpu::Texture {
    assert!(!levels.is_empty(), "texture needs at least level 0");
    let (w0, h0, _) = &levels[0];
    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d { width: *w0, height: *h0, depth_or_array_layers: 1 },
        mip_level_count: levels.len() as u32,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    for (i, (w, h, bytes)) in levels.iter().enumerate() {
        debug_assert_eq!(bytes.len(), (*w * *h * 4) as usize);
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &tex,
                mip_level: i as u32,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            bytes,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(w * 4),
                rows_per_image: Some(*h),
            },
            wgpu::Extent3d { width: *w, height: *h, depth_or_array_layers: 1 },
        );
    }
    tex
}

// ---- FFT sea normals (CPU-baked Phillips spectrum) ----

#[derive(Clone, Copy)]
struct Cplx {
    re: f64,
    im: f64,
}

impl Cplx {
    const ZERO: Self = Self { re: 0.0, im: 0.0 };
    const ONE: Self = Self { re: 1.0, im: 0.0 };
    fn add(self, o: Self) -> Self {
        Self { re: self.re + o.re, im: self.im + o.im }
    }
    fn sub(self, o: Self) -> Self {
        Self { re: self.re - o.re, im: self.im - o.im }
    }
    fn mul(self, o: Self) -> Self {
        Self { re: self.re * o.re - self.im * o.im, im: self.re * o.im + self.im * o.re }
    }
}

/// Iterative radix-2 FFT (bit-reversal + butterflies). Inverse uses the
/// + exponent and 1/n scaling.
fn fft1d(a: &mut [Cplx], inverse: bool) {
    let n = a.len();
    if n <= 1 {
        return;
    }
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            a.swap(i, j);
        }
    }
    let mut len = 2usize;
    while len <= n {
        let ang = 2.0 * std::f64::consts::PI / len as f64 * if inverse { 1.0 } else { -1.0 };
        let wlen = Cplx { re: ang.cos(), im: ang.sin() };
        let half = len / 2;
        for i in (0..n).step_by(len) {
            let mut w = Cplx::ONE;
            for k in 0..half {
                let u = a[i + k];
                let v = a[i + k + half].mul(w);
                a[i + k] = u.add(v);
                a[i + k + half] = u.sub(v);
                w = w.mul(wlen);
            }
        }
        len *= 2;
    }
    if inverse {
        let s = 1.0 / n as f64;
        for x in a.iter_mut() {
            x.re *= s;
            x.im *= s;
        }
    }
}

fn fft2d_inverse(data: &mut [Cplx], n: usize) {
    let mut line = vec![Cplx::ZERO; n];
    for row in 0..n {
        line.copy_from_slice(&data[row * n..(row + 1) * n]);
        fft1d(&mut line, true);
        data[row * n..(row + 1) * n].copy_from_slice(&line);
    }
    for col in 0..n {
        for row in 0..n {
            line[row] = data[row * n + col];
        }
        fft1d(&mut line, true);
        for row in 0..n {
            data[row * n + col] = line[row];
        }
    }
}

fn gauss(rng: &mut Lcg) -> f64 {
    let u1 = (1.0 - rng.next_f32()).max(1e-12) as f64;
    let u2 = rng.next_f32() as f64;
    (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
}

/// CPU-baked wave-normal field: 128x128 Phillips spectrum (two directional
/// components) realised by an iterative radix-2 IFFT, gradients from
/// periodic central differences, packed as RGBA8 (normal xyz remapped to
/// 0..1, height in alpha). Visual-only deviation from a GPU-compute FFT;
/// the field is static and the shader scrolls/blends scales for motion.
/// Rgba8Unorm (not half float) keeps WebGL2 filtering universally safe.
fn sea_normal_texture() -> (Vec<u8>, u32, u32) {
    let n = SEA_N;
    let tile_m = 256.0f64;
    let dx = tile_m / n as f64;
    let dk = 2.0 * std::f64::consts::PI / tile_m;
    // Two wind directions (kx, kz): main swell and a chopped cross-swell.
    let wind1 = (0.35f64.cos(), 0.35f64.sin());
    let wind2 = ((-0.75f64).cos(), (-0.75f64).sin());
    let phillips = |k: f64, l0: f64, khx: f64, khz: f64, wind: (f64, f64)| -> f64 {
        let d = khx * wind.0 + khz * wind.1;
        let dir = 0.12 + 0.88 * d * d; // symmetric in +-k (Hermitian-safe)
        let t = 1.0 / (k * l0);
        (-t * t).exp() / (k * k * k * k) * dir
    };
    let mut rng = Lcg(0x5EA5_F17D);
    let mut spec = vec![Cplx::ZERO; n * n];
    for uz in 0..n {
        for ux in 0..n {
            if (ux == 0 && uz == 0) || ux == n / 2 || uz == n / 2 {
                continue; // DC + Nyquist lines stay zero (self-conjugate)
            }
            let (cu, cv) = ((n - ux) % n, (n - uz) % n);
            if (uz, ux) >= (cv, cu) {
                continue; // canonical half only; partner gets the conjugate
            }
            let sx = if ux < n / 2 { ux as i64 } else { ux as i64 - n as i64 } as f64;
            let sz = if uz < n / 2 { uz as i64 } else { uz as i64 - n as i64 } as f64;
            let (kx, kz) = (sx * dk, sz * dk);
            let k = (kx * kx + kz * kz).sqrt();
            if k <= 0.0 {
                continue;
            }
            let (khx, khz) = (kx / k, kz / k);
            let a1 = phillips(k, 18.0, khx, khz, wind1).sqrt();
            let a2 = 0.55 * phillips(k, 8.0, khx, khz, wind2).sqrt();
            let h = Cplx {
                re: a1 * gauss(&mut rng) + a2 * gauss(&mut rng),
                im: a1 * gauss(&mut rng) + a2 * gauss(&mut rng),
            };
            spec[uz * n + ux] = h;
            spec[cv * n + cu] = Cplx { re: h.re, im: -h.im };
        }
    }
    fft2d_inverse(&mut spec, n);
    let mut heights: Vec<f32> = spec.iter().map(|c| c.re as f32).collect();
    let at = |i: usize, j: usize| heights[(j % n) * n + (i % n)];
    let mut gx = vec![0.0f32; n * n];
    let mut gz = vec![0.0f32; n * n];
    let mut ss = 0.0f64;
    for j in 0..n {
        for i in 0..n {
            let ddx = ((at(i + 1, j) - at(i.wrapping_sub(1), j)) / (2.0 * dx as f32)) as f64;
            let ddz = ((at(i, j + 1) - at(i, j.wrapping_sub(1))) / (2.0 * dx as f32)) as f64;
            gx[j * n + i] = ddx as f32;
            gz[j * n + i] = ddz as f32;
            ss += ddx * ddx + ddz * ddz;
        }
    }
    // Normalise to a target RMS gradient so the packed slopes are sane
    // regardless of the arbitrary Phillips amplitude.
    let rms = (ss / (n * n) as f64).sqrt();
    let scale = if rms > 1e-12 { 0.32 / rms } else { 0.0 };
    for v in heights.iter_mut() {
        *v *= scale as f32;
    }
    let sigma_h = (heights.iter().map(|v| (*v as f64) * (*v as f64)).sum::<f64>() / (n * n) as f64).sqrt();
    let mut out = vec![0u8; n * n * 4];
    for j in 0..n {
        for i in 0..n {
            let k = j * n + i;
            let (nx, ny, nz) = {
                let (x, y, z) = (-gx[k] as f64 * scale, 1.0f64, -gz[k] as f64 * scale);
                let inv = 1.0 / (x * x + y * y + z * z).sqrt();
                (x * inv, y * inv, z * inv)
            };
            let hn = if sigma_h > 1e-12 {
                (0.5 + 0.5 * heights[k] as f64 / (2.5 * sigma_h)).clamp(0.0, 1.0)
            } else {
                0.5
            };
            let o = k * 4;
            out[o] = ((nx * 0.5 + 0.5) * 255.0).round().clamp(0.0, 255.0) as u8;
            out[o + 1] = ((ny * 0.5 + 0.5) * 255.0).round().clamp(0.0, 255.0) as u8;
            out[o + 2] = ((nz * 0.5 + 0.5) * 255.0).round().clamp(0.0, 255.0) as u8;
            out[o + 3] = (hn * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }
    (out, n as u32, n as u32)
}

fn put_f32(buf: &mut [u8], offset: usize, v: f32) {
    buf[offset..offset + 4].copy_from_slice(&v.to_le_bytes());
}

fn put_vec4(buf: &mut [u8], offset: usize, v: [f32; 4]) {
    for (i, x) in v.iter().enumerate() {
        put_f32(buf, offset + i * 4, *x);
    }
}

/// Writes a row-major math matrix as WGSL expects it: column-major.
fn put_mat4x4(buf: &mut [u8], offset: usize, m: &[[f32; 4]; 4]) {
    for c in 0..4 {
        for r in 0..4 {
            put_f32(buf, offset + (c * 4 + r) * 4, m[r][c]);
        }
    }
}

/// Fills one `UNIFORM_SIZE` uniform blob. `cam_pos` is whatever the
/// consuming pipeline expects: world camera for sky/sea/terrain/clouds,
/// camera-minus-patch-origin for the near patch.
#[allow(clippy::too_many_arguments)]
fn fill_uniforms(
    data: &mut [u8],
    view_proj: &[[f32; 4]; 4],
    cam_pos: [f32; 3],
    sun: &[f32; 3],
    gold: f32,
    right: [f32; 3],
    up: [f32; 3],
    fwd: [f32; 3],
    tan_half: f32,
    aspect: f32,
    time: f32,
    world_origin: [f32; 3],
) {
    put_mat4x4(data, 0, view_proj);
    put_vec4(data, 64, [cam_pos[0], cam_pos[1], cam_pos[2], 0.0]);
    put_vec4(data, 80, [sun[0], sun[1], sun[2], gold]);
    put_vec4(data, 96, [right[0], right[1], right[2], 0.0]);
    put_vec4(data, 112, [up[0], up[1], up[2], 0.0]);
    put_vec4(data, 128, [fwd[0], fwd[1], fwd[2], 0.0]);
    put_vec4(data, 144, [tan_half, aspect, time, gold]);
    put_vec4(data, 160, [world_origin[0], world_origin[1], world_origin[2], 0.0]);
}

/// Perimeter grid coords of the patch in ring order (clockwise from the
/// -Z edge), used for both the skirt vertices and the skirt indices.
fn patch_ring() -> Vec<(usize, usize)> {
    let mut ring = Vec::with_capacity(PATCH_RING_VERTS);
    for i in 0..PATCH_N {
        ring.push((i, 0));
    }
    for j in 1..PATCH_N {
        ring.push((PATCH_N - 1, j));
    }
    for i in (0..PATCH_N - 1).rev() {
        ring.push((i, PATCH_N - 1));
    }
    for j in (1..PATCH_N - 1).rev() {
        ring.push((0, j));
    }
    debug_assert_eq!(ring.len(), PATCH_RING_VERTS);
    ring
}

/// One patch vertex sampled from the cloned heightfield at grid node
/// `(gi, gj)`. `(lx, lz)` are origin-relative coords; `y_drop` lowers the
/// vertex (skirt ring). Colours/normals reuse the far-mesh logic exactly:
/// central differences at 16 m spacing, then `terrain_color`. The colour
/// position args are wrapped to +/-16384 m to match the far mesh at the
/// seam overhang. Toroidal index wrapping handles the world edge.
fn patch_vertex(heights: &[f32], gi: i64, gj: i64, lx: f32, lz: f32, y_drop: f32) -> [f32; 9] {
    let h = |i: i64, j: i64| heights[crate::world::grid_index(i, j)] as f64;
    let hc = h(gi, gj);
    let dx = (h(gi + 1, gj) - h(gi - 1, gj)) / (2.0 * crate::world::CELL);
    let dz = (h(gi, gj + 1) - h(gi, gj - 1)) / (2.0 * crate::world::CELL);
    let inv = 1.0 / (1.0 + dx * dx + dz * dz).sqrt();
    let (nx, ny, nz) = (-dx * inv, inv, -dz * inv);
    let slope = 1.0 - ny;
    let wx = crate::world::wrap(crate::world::world_x(gi));
    let wz = crate::world::wrap(crate::world::world_x(gj));
    let c = terrain_color(hc, slope, wx, wz);
    [
        lx,
        (hc + PATCH_Y - y_drop as f64) as f32,
        lz,
        nx as f32,
        ny as f32,
        nz as f32,
        c[0],
        c[1],
        c[2],
    ]
}

/// Tiny deterministic LCG so cloud placement / puff blobs are identical
/// on every run and platform (no rand dependency).
struct Lcg(u32);

impl Lcg {
    fn next_f32(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.0 >> 8) as f32 / 16777216.0
    }
    fn range(&mut self, a: f32, b: f32) -> f32 {
        a + (b - a) * self.next_f32()
    }
}

/// Cloud billboard geometry: [`CLOUD_COUNT`] expanded quads (no instancing,
/// 364 verts total). Cloud centres are deterministic pseudo-random in a
/// +/-14000 m ring at y 700-1100 m. Per-vertex data: centre (world),
/// corner (-0.5..0.5), size (m), (uv rotation angle, alpha scale).
/// The scale parameter s in 300..900 m gives quad size s*1.45 x s*0.78
/// (taller, less squashed than the old 1.9 x 0.72 pancake quad).
fn cloud_geometry() -> (Vec<f32>, Vec<u32>) {
    let mut rng = Lcg(0xC10D_5EED);
    let mut verts: Vec<f32> = Vec::with_capacity(CLOUD_COUNT * 4 * 9);
    let mut indices: Vec<u32> = Vec::with_capacity(CLOUD_COUNT * 6);
    const CORNERS: [[f32; 2]; 4] = [
        [-0.5, -0.5],
        [0.5, -0.5],
        [-0.5, 0.5],
        [0.5, 0.5],
    ];
    for _ in 0..CLOUD_COUNT {
        let ang = rng.range(0.0, std::f32::consts::TAU);
        // sqrt() = uniform over the disc; 1200 m inner radius keeps the
        // densest band off the exact camera column.
        let r = 1200.0 + 12800.0 * rng.next_f32().sqrt();
        let cx = ang.cos() * r;
        let cz = ang.sin() * r;
        let cy = rng.range(700.0, 1100.0);
        let s = rng.range(300.0, 900.0);
        let size = [s * 1.45, s * 0.78];
        // Small tilts only. (Iteration: the old +pi flip put half the
        // clouds dome-down, which reads as a flat disc/jellyfish; the
        // draw is kept so cloud placement/sizes stay identical.)
        let rot = rng.range(-0.18, 0.18);
        let _was_flip = rng.next_f32();
        let alpha = rng.range(0.55, 1.0);
        let base = verts.len() / 9;
        for corner in CORNERS {
            verts.extend_from_slice(&[cx, cy, cz, corner[0], corner[1], size[0], size[1], rot, alpha]);
        }
        let b = base as u32;
        indices.extend_from_slice(&[b, b + 2, b + 1, b + 1, b + 2, b + 3]);
    }
    (verts, indices)
}

/// CPU-generated soft puff texture. 22 overlapping gaussians (a flatter,
/// darker-shaded base band low in the frame, a spine of near-circular
/// blobs, turrets and crown bumps rising in a taller cumulus dome
/// profile, small edge wisps) are summed into a density field, then
/// multiplicatively eroded by value noise so the silhouette breaks into
/// lobes instead of closing into a smooth ellipse.
/// Alpha peaks at 0.75 in the core with a power-curve falloff and is 0 at
/// the borders. R=G=B carries luminance (sRGB-encoded linear, matching the
/// `Rgba8UnormSrgb` sampled by `cloud_fs`, which reads only `tex.r`):
/// bright sun-facing tops, darker bellies. Deterministic (seeded LCG and
/// integer-hash noise). Texture v=1 is the billboard top.
fn cloud_puff_texture() -> (Vec<u8>, u32, u32) {
    let size = CLOUD_TEX_SIZE as usize;
    struct Blob {
        cx: f32,
        cy: f32,
        sx: f32,
        sy: f32,
        w: f32,
    }
    fn hash2(ix: u32, iy: u32, seed: u32) -> f32 {
        let mut h = ix.wrapping_mul(0x8DA6_B343)
            ^ iy.wrapping_mul(0xD816_3841)
            ^ seed.wrapping_mul(0xCB1A_B31F);
        h = (h ^ (h >> 13)).wrapping_mul(0x85EB_CA6B);
        h ^= h >> 16;
        h as f32 / 4294967296.0
    }
    fn vnoise(u: f32, v: f32, freq: f32, seed: u32) -> f32 {
        let x = u * freq;
        let y = v * freq;
        let ix = x.floor() as u32;
        let iy = y.floor() as u32;
        let mut fx = x - ix as f32;
        let mut fy = y - iy as f32;
        fx = fx * fx * (3.0 - 2.0 * fx);
        fy = fy * fy * (3.0 - 2.0 * fy);
        let a = hash2(ix, iy, seed);
        let b = hash2(ix + 1, iy, seed);
        let c = hash2(ix, iy + 1, seed);
        let d = hash2(ix + 1, iy + 1, seed);
        a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy
    }

    let mut rng = Lcg(777);
    let mut blobs: Vec<Blob> = Vec::with_capacity(22);
    // Flat-ish base band: wide, low underside mass (shaded dark in the
    // luminance pass below) so the cloud sits on a flatter cumulus base.
    blobs.push(Blob { cx: 0.50, cy: 0.34, sx: 0.34, sy: 0.07, w: 0.38 });
    // Spine: near-circular lobes centre-bottom (more circular than the
    // old elliptical squash, so saddles between lobes stay visible).
    for i in 0..7 {
        let u = 0.22 + 0.56 * i as f32 / 6.0 + rng.range(-0.025, 0.025);
        let cu = (1.0 - (u - 0.5).abs() * 1.4).max(0.0);
        let sx = rng.range(0.08, 0.13) * (0.9 + 0.25 * cu);
        let cy = 0.40 + rng.range(-0.05, 0.05);
        let sy = sx * rng.range(1.0, 1.35);
        let w = rng.range(0.55, 0.95);
        blobs.push(Blob { cx: u, cy, sx, sy, w });
    }
    // Turrets: taller lobes rising well off the spine in a dome profile
    // (higher centres, taller-than-wide radii), highest near the centre.
    for i in 0..7 {
        let u = 0.26 + 0.48 * i as f32 / 6.0 + rng.range(-0.02, 0.02);
        let peak = (1.0 - (u - 0.5).abs() * 1.7).max(0.15);
        let sx = rng.range(0.06, 0.105);
        let cy = 0.57 + rng.range(0.02, 0.28) * peak;
        let sy = sx * rng.range(1.05, 1.45);
        let w = rng.range(0.55, 0.88);
        blobs.push(Blob { cx: u, cy, sx, sy, w });
    }
    // Edge wisps: faint lobes extending the silhouette at both ends.
    for side in 0..2 {
        for _ in 0..2 {
            let u = if side == 0 { rng.range(0.12, 0.20) } else { rng.range(0.80, 0.88) };
            let sx = rng.range(0.07, 0.12);
            let cy = rng.range(0.34, 0.52);
            let sy = sx * rng.range(0.65, 0.95);
            let w = rng.range(0.16, 0.32);
            blobs.push(Blob { cx: u, cy, sx, sy, w });
        }
    }
    // Crown bumps: the top of the dome.
    for _ in 0..3 {
        let sx = rng.range(0.05, 0.085);
        let cx = rng.range(0.36, 0.64);
        let cy = rng.range(0.66, 0.78);
        let sy = sx * rng.range(1.05, 1.4);
        let w = rng.range(0.38, 0.58);
        blobs.push(Blob { cx, cy, sx, sy, w });
    }

    // Sun direction in texture space (u right, v up): from the top-right
    // and toward the viewer, so sun-facing slopes of each lobe light up.
    let sl = (0.50f32 * 0.50 + 0.62 * 0.62 + 0.60 * 0.60).sqrt();
    let sun = [0.50 / sl, 0.62 / sl, 0.60 / sl];

    let mut out = vec![0u8; size * size * 4];
    for py in 0..size {
        let v = (py as f32 + 0.5) / size as f32;
        for px in 0..size {
            let u = (px as f32 + 0.5) / size as f32;
            let mut sum = 0.0f32;
            let mut gu = 0.0f32;
            let mut gv = 0.0f32;
            let mut lit_num = 0.0f32;
            for b in &blobs {
                let du = (u - b.cx) / b.sx;
                let dv = (v - b.cy) / b.sy;
                let d2 = du * du + dv * dv;
                if d2 > 12.0 {
                    continue;
                }
                let t = b.w * (-d2).exp();
                sum += t;
                gu += t * (-2.0 * du / b.sx);
                gv += t * (-2.0 * dv / b.sy);
                // Per-lobe ellipsoid normal (centre faces viewer).
                let (nnx, nny, nnz) = (du * 0.85, dv * 0.85, 1.0);
                let nl2 = (nnx * nnx + nny * nny + nnz * nnz).sqrt();
                lit_num += t * ((nnx / nl2) * sun[0] + (nny / nl2) * sun[1] + (nnz / nl2) * sun[2]).max(0.0);
            }
            // Multiplicative noise erosion (zero where there is no puff):
            // stronger contrast + a fine octave so the silhouette breaks
            // into lobes/wisps instead of a smooth ellipse outline.
            let n = 0.50 * vnoise(u, v, 9.0, 11) + 0.34 * vnoise(u, v, 19.0, 27)
                + 0.16 * vnoise(u, v, 37.0, 43);
            let eff = sum * (0.55 + 0.82 * n);
            // Transparent border only (no elliptical silhouette imposed).
            let bd = u.min(1.0 - u).min(v).min(1.0 - v);
            let bt = (bd / 0.07).clamp(0.0, 1.0);
            let border = bt * bt * (3.0 - 2.0 * bt);
            let core = 1.0 - (-eff * 2.6).exp();
            let alpha = 0.75 * core.powf(1.05) * border;
            // Luminance: density + top gradient + sun slope, fine mottling.
            let dens = 1.0 - (-eff * 0.9).exp();
            let (nx, ny, nz) = (-gu * 0.42, -gv * 0.42, 1.0);
            let nl = (nx * nx + ny * ny + nz * nz).sqrt();
            let lit_g = ((nx / nl) * sun[0] + (ny / nl) * sun[1] + (nz / nl) * sun[2]).clamp(0.0, 1.0);
            let lit_a = if sum > 1e-6 { lit_num / sum } else { 0.6 };
            let lit = 0.5 * lit_g + 0.5 * lit_a;
            // Stronger top-light gradient + a darker flat base band at
            // the bottom, so tops read bright and bellies read shaded.
            let top_t = ((v - 0.30) / 0.44).clamp(0.0, 1.0);
            let base_t = smoothstep(0.24, 0.40, v as f64) as f32;
            let nf = 0.65 * vnoise(u, v, 23.0, 53) + 0.35 * vnoise(u, v, 11.0, 71);
            let lum = ((0.30 + 0.66 * dens)
                * (0.58 + 0.54 * top_t)
                * (0.72 + 0.28 * base_t)
                * (0.56 + 0.72 * lit)
                * (0.88 + 0.24 * nf))
            .clamp(0.0, 1.0);
            let enc = if lum <= 0.0031308 {
                12.92 * lum
            } else {
                1.055 * lum.powf(1.0 / 2.4) - 0.055
            };
            let at = (py * size + px) * 4;
            let g = (enc * 255.0).round().clamp(0.0, 255.0) as u8;
            out[at] = g;
            out[at + 1] = g;
            out[at + 2] = g;
            out[at + 3] = (alpha * 255.0).round().clamp(0.0, 255.0) as u8;
        }
    }
    (out, CLOUD_TEX_SIZE, CLOUD_TEX_SIZE)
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

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn norm3(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if l > 0.0 {
        [v[0] / l, v[1] / l, v[2] / l]
    } else {
        v
    }
}

fn smoothstep(a: f64, b: f64, x: f64) -> f64 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn mix3(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

/// Vertex colour by height/slope. Palette is display-referred, matching the
/// TS relief/shore constants where they exist (sand, rock, snow).
fn terrain_color(h: f64, slope: f64, x: f64, z: f64) -> [f32; 3] {
    const WET: [f64; 3] = [0.400, 0.380, 0.300];
    const SAND: [f64; 3] = [0.845, 0.756, 0.632];
    const GRASS: [f64; 3] = [0.430, 0.530, 0.300];
    const FOREST: [f64; 3] = [0.160, 0.300, 0.180];
    const DRY: [f64; 3] = [0.570, 0.510, 0.350];
    const ROCK: [f64; 3] = [0.490, 0.450, 0.400];
    const SNOW: [f64; 3] = [0.930, 0.950, 0.990];

    let mut col = mix3(WET, SAND, smoothstep(-7.0, 0.5, h));
    col = mix3(col, GRASS, smoothstep(1.0, 7.0, h));

    // Large-scale patches of dark forest on gentle low/mid ground.
    let patch = (x * 0.0006).sin() * (z * 0.0005).cos();
    let forest_t = smoothstep(30.0, 110.0, h)
        * (1.0 - smoothstep(360.0, 540.0, h))
        * smoothstep(0.02, 0.40, patch)
        * (1.0 - smoothstep(0.05, 0.18, slope));
    col = mix3(col, FOREST, forest_t * 0.85);

    col = mix3(col, DRY, smoothstep(430.0, 720.0, h) * 0.8);

    let rock_t = smoothstep(0.07, 0.30, slope);
    col = mix3(col, ROCK, rock_t * 0.92);

    // Snow: high and gentle (TS: ~880-1150 m, slope fade 0.10-0.28).
    let snow_t = smoothstep(880.0, 1150.0, h) * (1.0 - smoothstep(0.10, 0.28, slope));
    col = mix3(col, SNOW, snow_t * 0.92);

    // Subtle large-scale brightness variation so flat areas don't band.
    let grain = 0.5 + 0.5 * (x * 0.004 + (z * 0.003).sin() * 2.0).sin();
    let var = 0.93 + 0.14 * grain;
    [
        (col[0] * var).clamp(0.0, 1.0) as f32,
        (col[1] * var).clamp(0.0, 1.0) as f32,
        (col[2] * var).clamp(0.0, 1.0) as f32,
    ]
}
