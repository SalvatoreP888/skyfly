//! wgpu terrain / sea / sky renderer (whole world, static mesh).
//!
//! - Terrain: one static indexed mesh sampled every 128 m (step 8 of the
//!   16 m world grid) -> 257x257 vertices over +/-16384 m. Vertex colours
//!   (sand / grass / forest / rock / snow) and normals are baked CPU-side
//!   from `World::height`. Positions are stored world-space; the vertex
//!   shader subtracts the camera position (camera-relative rendering), so
//!   large world coordinates never reach the GPU as view-space floats.
//! - Sea: one 48 km quad at y=0, procedurally wave-perturbed in the
//!   fragment shader (no textures).
//! - Sky: a fullscreen triangle drawn FIRST (depth compare `Always`,
//!   depth write off), golden-hour gradient + sun disc/glow + dither.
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
    pub fov_y: f32,
    pub aspect: f32,
}

const NEAR: f32 = 1.0;
const FAR: f32 = 100_000.0;
const DEPTH_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Depth32Float;
/// Golden-hour sun direction (normalised in `new`/`render` uniform fill).
const SUN_DIR: [f32; 3] = [0.706, 0.269, -0.655]; // TS golden-hour sun (sky.ts uSun gold)
const GOLD: f32 = 0.7;
/// Uniform buffer size: mat4 + 5 vec4 = 64 + 80 = 144, round up a little.
const UNIFORM_SIZE: u64 = 160;

const SHADER: &str = r#"
struct Uniforms {
    view_proj: mat4x4<f32>,
    cam_pos: vec4<f32>,
    sun_dir: vec4<f32>,
    cam_right: vec4<f32>,
    cam_up: vec4<f32>,
    cam_fwd: vec4<f32>,
    params: vec4<f32>, // x: tan(fov_y/2), y: aspect, z: time, w: gold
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
    f = max(f, smoothstep(14000.0, 16000.0, d)); // forced fully hazed by 16 km
    return mix(col, horizon_color(dir), clamp(f, 0.0, 1.0));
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
    let hemi = mix(vec3<f32>(0.36, 0.33, 0.28), vec3<f32>(0.42, 0.52, 0.62), n.y * 0.5 + 0.5);
    let sun_col = mix(vec3<f32>(1.0, 0.95, 0.88), vec3<f32>(1.0, 0.72, 0.50), u.params.w);
    var col = v.color * (hemi * 0.85 + sun_col * diff * 1.05);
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
    var gx = (sin(p.x * 0.018 + t * 1.2) * 0.10
        + sin((p.x + p.y) * 0.0075 - t * 0.8) * 0.07
        + sin(p.y * 0.041 + t * 1.9) * 0.035) * detail;
    var gz = (sin(p.y * 0.015 - t * 1.05) * 0.10
        + sin((p.x - p.y) * 0.0063 + t * 0.65) * 0.07
        + sin(p.x * 0.033 - t * 1.6) * 0.035) * detail;
    let n = normalize(vec3<f32>(gx, 1.0, gz));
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
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("terrain-pipeline-layout"),
            bind_group_layouts: &[&bind_layout],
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
            _depth_tex: None,
            depth_view: None,
            depth_size: (0, 0),
        }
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
        let Some(depth_view) = self.depth_view.as_ref() else {
            return; // resize() must be called with the view size first
        };

        // Camera basis: yaw 0 -> -Z, positive yaw toward +X; pitch up > 0.
        let (sy, cy) = cam.yaw.sin_cos();
        let (sp, cp) = cam.pitch.sin_cos();
        let fwd = [sy * cp, sp, -cy * cp];
        let right = [cy, 0.0, sy];
        let up = cross(right, fwd);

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

        let sl = norm3(SUN_DIR);
        let mut data = [0u8; UNIFORM_SIZE as usize];
        put_mat4x4(&mut data, 0, &view_proj);
        put_vec4(&mut data, 64, [cam.pos[0], cam.pos[1], cam.pos[2], 0.0]);
        put_vec4(&mut data, 80, [sl[0], sl[1], sl[2], GOLD]);
        put_vec4(&mut data, 96, [right[0], right[1], right[2], 0.0]);
        put_vec4(&mut data, 112, [up[0], up[1], up[2], 0.0]);
        put_vec4(&mut data, 128, [fwd[0], fwd[1], fwd[2], 0.0]);
        put_vec4(&mut data, 144, [tan_half, aspect, time, GOLD]);
        self.queue.write_buffer(&self.uniform_buf, 0, &data);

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
                view: depth_view,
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
        pass.draw(0..3, 0..1);

        pass.set_pipeline(&self.sea_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_vertex_buffer(0, self.sea_vertex_buf.slice(..));
        pass.set_index_buffer(self.sea_index_buf.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..6, 0, 0..1);

        pass.set_pipeline(&self.terrain_pipeline);
        pass.set_bind_group(0, &self.bind_group, &[]);
        pass.set_vertex_buffer(0, self.terrain_vertex_buf.slice(..));
        pass.set_index_buffer(self.terrain_index_buf.slice(..), wgpu::IndexFormat::Uint32);
        pass.draw_indexed(0..self.terrain_index_count, 0, 0..1);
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
