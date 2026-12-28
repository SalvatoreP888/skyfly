//! Skyfly Rust rebuild — foundation milestone.
//!
//! A wgpu fullscreen-triangle renderer proving the full pipeline:
//! Rust -> wasm-pack -> browser canvas at 60+ fps. The sky gradient
//! mirrors the TS game's gold-hour palette so the scaffold is visually
//! comparable from day one. Architecture decisions live in
//! docs/rust-rebuild/ARCHITECTURE.md.

use std::cell::RefCell;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

pub mod aircraft_render;
pub mod course;
pub mod flight;
pub mod math;
pub mod scenery_render;
pub mod suit;
pub mod suit_render;
pub mod terrain_render;
pub mod world;

const SHADER: &str = r#"
struct Uniforms { resolution: vec2<f32>, time: f32, gold: f32 }
@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    var p = vec2<f32>(0.0);
    if (i == 0u) { p = vec2<f32>(-1.0, -1.0); }
    if (i == 1u) { p = vec2<f32>(3.0, -1.0); }
    if (i == 2u) { p = vec2<f32>(-1.0, 3.0); }
    return vec4<f32>(p, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
    let t = clamp(1.0 - fc.y / u.resolution.y, 0.0, 1.0); // zenith at top
    var horizon = mix(vec3<f32>(0.86, 0.62, 0.42), vec3<f32>(0.98, 0.72, 0.45), u.gold);
    var zenith = mix(vec3<f32>(0.35, 0.55, 0.72), vec3<f32>(0.16, 0.27, 0.45), u.gold);
    var col = mix(horizon, zenith, pow(t, 0.75));
    let sun = vec2<f32>(0.78 * u.resolution.x, 0.18 * u.resolution.y);
    let d = length(fc.xy - sun) / max(u.resolution.x, u.resolution.y);
    col += mix(vec3<f32>(1.0, 0.85, 0.55), vec3<f32>(1.0, 0.6, 0.3), u.gold) * pow(max(1.0 - d, 0.0), 6.0) * 0.55;
    col += vec3<f32>(0.02 * sin(u.time * 0.7 + fc.x / u.resolution.x * 6.0));
    return vec4<f32>(col, 1.0);
}
"#;

struct State {
    device: wgpu::Device,
    queue: wgpu::Queue,
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    terrain: crate::terrain_render::TerrainRenderer,
    scenery: crate::scenery_render::SceneryRenderer,
    aircraft: crate::aircraft_render::AircraftRenderer,
    suit_r: crate::suit_render::SuitRenderer,
    flight: crate::flight::Flight<'static>,
    suit: crate::suit::SuitFlight<'static>,
    ready_sent: bool,
    frames: u64,
    last_log_ms: f64,
}

impl State {
    fn resize(&mut self, w: u32, h: u32) {
        if w == 0 || h == 0 {
            return;
        }
        self.config.width = w;
        self.config.height = h;
        self.surface.configure(&self.device, &self.config);
    }

    fn frame(&mut self, time_ms: f64) {
        self.frames += 1;
        if self.last_log_ms == 0.0 {
            self.last_log_ms = time_ms;
        } else if time_ms - self.last_log_ms >= 1000.0 {
            let fps = self.frames as f64 * 1000.0 / (time_ms - self.last_log_ms);
            web_sys::console::log_1(&format!("skyfly-rust fps={fps:.1}").into());
            self.frames = 0;
            self.last_log_ms = time_ms;
        }
        let frame = match self.surface.get_current_texture() {
            Ok(f) => f,
            Err(wgpu::SurfaceError::Lost) => {
                self.surface.configure(&self.device, &self.config);
                return;
            }
            Err(_) => return,
        };
        let view = frame.texture.create_view(&Default::default());
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
        // Orbiting showcase camera around Port Sol (scaffold vista).
        let t = time_ms / 1000.0;
        let ang = t * 0.05;
        let cx = (ang.cos() * 2600.0) as f32;
        let cz = (ang.sin() * 2600.0) as f32;
        let cy = (520.0 + (t * 0.11).sin() * 120.0) as f32;
        let (tx, ty, tz) = (0.0f32, 120.0f32, 0.0f32);
        let (dx, dy, dz) = (tx - cx, ty - cy, tz - cz);
        let dl = (dx * dx + dy * dy + dz * dz).sqrt();
        let cam = crate::terrain_render::Camera {
            pos: [cx, cy, cz],
            yaw: dx.atan2(-dz),
            pitch: (dy / dl).asin(),
            fov_y: 0.96,
            aspect: self.config.width as f32 / self.config.height.max(1) as f32,
        };
        self.terrain.render(&mut encoder, &view, &cam, t as f32);
        self.scenery.render(&mut encoder, &view, &cam, t as f32);
        // Fixed-step the suit at 120 Hz (two ticks per 60 fps frame).
        for _ in 0..2 {
            self.suit.step(&crate::flight::Command::neutral(), crate::flight::DT);
        }
        self.aircraft
            .render(&mut encoder, &view, &cam, &self.flight, 0, t as f32);
        self.suit_r
            .render(&mut encoder, &view, &cam, &self.suit, t as f32, 2);
        if !self.ready_sent {
            self.ready_sent = true;
            if let Some(doc) = web_sys::window().unwrap().document() {
                let _ = doc.body().unwrap().set_attribute("data-ready", "true");
            }
        }
        self.queue.submit(std::iter::once(encoder.finish()));
        frame.present();
    }
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
    static RAF_CB: RefCell<Option<std::rc::Rc<Closure<dyn FnMut(f64)>>>> = const { RefCell::new(None) };
}

fn request_next_frame() {
    let window = web_sys::window().unwrap();
    let cb = RAF_CB.with(|c| c.borrow().clone());
    if let Some(cb) = cb {
        let _ = window.request_animation_frame((*cb).as_ref().unchecked_ref());
    }
}

fn canvas_size(canvas: &web_sys::HtmlCanvasElement) -> (u32, u32) {
    let dpr = web_sys::window().unwrap().device_pixel_ratio();
    let w = (canvas.client_width() as f64 * dpr) as u32;
    let h = (canvas.client_height() as f64 * dpr) as u32;
    let w = if w == 0 { 1280 } else { w };
    let h = if h == 0 { 720 } else { h };
    canvas.set_width(w);
    canvas.set_height(h);
    (w, h)
}

#[wasm_bindgen(start)]
pub fn start() {
    #[cfg(target_arch = "wasm32")]
    {
        use std::sync::Once;
        static ONCE: Once = Once::new();
        ONCE.call_once(|| {
            std::panic::set_hook(Box::new(|info| {
                web_sys::console::error_1(&format!("PANIC: {info}").into());
            }));
        });
    }
    wasm_bindgen_futures::spawn_local(async {
        if let Err(e) = run().await {
            web_sys::console::error_1(&format!("init failed: {e}").into());
            if let Some(doc) = web_sys::window().unwrap().document() {
                if let Some(el) = doc.get_element_by_id("hud") {
                    el.set_text_content(Some(
                        "WebGPU unavailable in this browser — see console (Chrome/Edge WebGPU required in this milestone)",
                    ));
                }
            }
        }
    });
}

#[cfg(not(target_arch = "wasm32"))]
async fn run() -> Result<(), String> {
    Err("browser entry is wasm-only (native builds run sim tests)".into())
}

#[cfg(target_arch = "wasm32")]
async fn run() -> Result<(), String> {
    let window = web_sys::window().unwrap();
    let document = window.document().unwrap();
    let canvas = document
        .get_element_by_id("world")
        .ok_or("missing #world canvas")?
        .dyn_into::<web_sys::HtmlCanvasElement>()
        .map_err(|_| "canvas cast failed")?;

    let instance = wgpu::Instance::default();
    let surface = instance
        .create_surface(wgpu::SurfaceTarget::Canvas(canvas.clone()))
        .map_err(|e| format!("surface: {e:?}"))?;
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: Some(&surface),
            force_fallback_adapter: false,
        })
        .await
        .map_err(|e| format!("adapter: {e:?}"))?;
    let info = adapter.get_info();
    web_sys::console::log_1(&format!("adapter: {} ({:?})", info.name, info.backend).into());

    let (device, queue) = adapter
        .request_device(
            &wgpu::DeviceDescriptor {
                label: None,
                required_features: wgpu::Features::empty(),
                required_limits: wgpu::Limits::default(),
                trace: wgpu::Trace::Off,
                memory_hints: wgpu::MemoryHints::Performance,
            },
        )
        .await
        .map_err(|e| format!("device: {e:?}"))?;

    let caps = surface.get_capabilities(&adapter);
    let format = caps
        .formats
        .iter()
        .copied()
        .find(|f| f.is_srgb())
        .unwrap_or(caps.formats[0]);
    let (w, h) = canvas_size(&canvas);
    let config = wgpu::SurfaceConfiguration {
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
        format,
        width: w,
        height: h,
        present_mode: wgpu::PresentMode::Fifo,
        desired_maximum_frame_latency: 2,
        alpha_mode: caps.alpha_modes[0],
        view_formats: vec![],
    };
    surface.configure(&device, &config);

    let mut world = crate::world::World::load_default();
    let mut scenery = crate::scenery_render::SceneryRenderer::new(&device, &queue, format, &mut world);
    let world_ref: &'static crate::world::World = Box::leak(Box::new(world));
    let mut terrain = crate::terrain_render::TerrainRenderer::new(&device, &queue, format, world_ref);
    terrain.resize(&device, config.width, config.height);
    scenery.resize(&device, config.width, config.height);
    let aircraft = crate::aircraft_render::AircraftRenderer::new(&device, &queue, format);
    let suit_r = crate::suit_render::SuitRenderer::new(&device, &queue, format, world_ref);
    let mut flight = crate::flight::Flight::new(world_ref);
    flight.reset(crate::flight::Mode::Takeoff, 0, 0);
    let mut suit = crate::suit::SuitFlight::new(world_ref);
    suit.reset(crate::flight::Mode::Free, 3, 0);

    STATE.with(|s| {
        *s.borrow_mut() = Some(State {
            device,
            queue,
            surface,
            config,
            terrain,
            scenery,
            aircraft,
            suit_r,
            flight,
            suit,
            ready_sent: false,
            frames: 0,
            last_log_ms: 0.0,
        });
    });

    let on_resize = Closure::wrap(Box::new(move || {
        let doc = web_sys::window().unwrap().document().unwrap();
        if let Some(el) = doc.get_element_by_id("world") {
            if let Ok(c) = el.dyn_into::<web_sys::HtmlCanvasElement>() {
                let (w, h) = canvas_size(&c);
                STATE.with(|s| {
                    if let Some(st) = s.borrow_mut().as_mut() {
                        st.terrain.resize(&st.device, w, h);
                        st.scenery.resize(&st.device, w, h);
                        st.aircraft.resize(&st.device, w, h);
                        st.resize(w, h);
                    }
                });
            }
        }
    }) as Box<dyn FnMut()>);
    window
        .add_event_listener_with_callback("resize", on_resize.as_ref().unchecked_ref())
        .unwrap();
    on_resize.forget();

    let cb = Closure::wrap(Box::new(move |time_ms: f64| {
        request_next_frame();
        STATE.with(|s| {
            if let Some(st) = s.borrow_mut().as_mut() {
                st.frame(time_ms);
            }
        });
    }) as Box<dyn FnMut(f64)>);
    let cb_rc = std::rc::Rc::new(cb);
    RAF_CB.with(|c| *c.borrow_mut() = Some(cb_rc.clone()));
    let _ = window.request_animation_frame((*cb_rc).as_ref().unchecked_ref());
    std::mem::forget(cb_rc);
    web_sys::console::log_1(&"skyfly-rust scaffold running".into());
    Ok(())
}
