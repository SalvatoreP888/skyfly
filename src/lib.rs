//! Skyfly Rust rebuild — playable integration milestone (M4a).
//!
//! Loop: DOM menu (web shell + glue.js input) -> Rust fixed-step sim
//! (120 Hz) -> wgpu render (terrain/scenery/aircraft/suit) -> DOM HUD.
//! QA contract mirrors the TS original: `?qa&manual` exposes
//! `window.__skyfly {read, advance}` (also aliased `window.sunward`).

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

use flight::{Command, Mode};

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
    flying: bool,
    craft: usize,
    menu_mode: usize,
    field: usize,
    cockpit: bool,
    acc: f64,
    last_ms: f64,
    frames: u64,
    last_log_ms: f64,
    ready_sent: bool,
    hud_sent_mode: bool,
}

const CRAFT_NAMES: [&str; 4] = ["Swift S4", "Petrel P7", "Kestrel J2", "Halcyon H1"];
const MODE_NAMES: [&str; 4] = ["Free flight", "Runway start", "Landing practice", "Channel Run"];
const SUIT_MODE_NAMES: [&str; 4] = ["Free flight", "Ground start", "Pad landing", "Channel Run"];

impl State {
    fn resize(&mut self, w: u32, h: u32) {
        if w == 0 || h == 0 {
            return;
        }
        self.config.width = w;
        self.config.height = h;
        self.surface.configure(&self.device, &self.config);
        self.terrain.resize(&self.device, w, h);
        self.scenery.resize(&self.device, w, h);
        self.aircraft.resize(&self.device, w, h);
    }

    fn reset_active(&mut self) {
        let mode = match self.menu_mode {
            1 => Mode::Takeoff,
            2 => Mode::Approach,
            3 => Mode::Course,
            _ => Mode::Free,
        };
        if self.craft == 3 {
            self.suit.reset(mode, 3, self.field);
        } else {
            self.flight.reset(mode, self.craft, self.field);
        }
        self.acc = 0.0;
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
        let dt = ((time_ms - self.last_ms) / 1000.0).clamp(0.0, 0.1);
        self.last_ms = time_ms;
        self.handle_events();

        if self.flying {
            self.acc += dt;
            let cmd = read_command();
            let mut steps = 0;
            while self.acc >= flight::DT && steps < 12 {
                if self.craft == 3 {
                    self.suit.step(&cmd, flight::DT);
                } else {
                    self.flight.step(&cmd);
                }
                self.acc -= flight::DT;
                steps += 1;
            }
            if steps == 12 {
                self.acc = 0.0;
            }
        } else {
            // Menu idle: keep the suit gently hovering for the hero shot.
            for _ in 0..2 {
                self.suit.step(&Command::neutral(), flight::DT);
            }
        }
        self.sync_dom_mode();
        if self.flying {
            self.update_hud();
        } else {
            self.update_menu_texts();
        }

        let frame_tex = match self.surface.get_current_texture() {
            Ok(f) => f,
            Err(wgpu::SurfaceError::Lost) => {
                self.surface.configure(&self.device, &self.config);
                return;
            }
            Err(_) => return,
        };
        let view = frame_tex.texture.create_view(&Default::default());
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
        let t = (time_ms / 1000.0) as f32;
        let cam = self.camera(t);
        self.terrain.render(&mut encoder, &view, &cam, t);
        self.scenery.render(&mut encoder, &view, &cam, t);
        if self.craft != 3 {
            self.aircraft
                .render(&mut encoder, &view, &cam, &self.flight, self.craft.min(2), t);
        }
        if self.craft == 3 || !self.flying {
            self.suit_r.render(&mut encoder, &view, &cam, &self.suit, t, 2);
        }
        self.queue.submit(std::iter::once(encoder.finish()));
        frame_tex.present();

        if !self.ready_sent {
            self.ready_sent = true;
            if let Some(doc) = web_sys::window().unwrap().document() {
                let _ = doc.body().unwrap().set_attribute("data-ready", "true");
                if let Some(loader) = doc.get_element_by_id("loader") {
                    loader.set_attribute("hidden", "").ok();
                }
            }
        }
    }

    fn camera(&self, t: f32) -> crate::terrain_render::Camera {
        let aspect = self.config.width as f32 / self.config.height.max(1) as f32;
        if !self.flying {
            // Menu orbit: wide, high hero shot over Port Sol so the
            // orbit never clips the woodland around the airfield.
            let ang = 0.7 + t * 0.03;
            let cx = (ang.cos() * 1500.0) as f32;
            let cz = (ang.sin() * 1500.0) as f32;
            let cy = 620.0 + (t * 0.11).sin() * 90.0;
            let (tx, ty, tz) = (0.0f32, 40.0f32, 0.0f32);
            let (dx, dy, dz) = (tx - cx, ty - cy, tz - cz);
            let dl = (dx * dx + dy * dy + dz * dz).sqrt().max(1.0);
            return crate::terrain_render::Camera {
                pos: [cx, cy, cz],
                yaw: dx.atan2(-dz),
                pitch: (dy / dl).asin(),
                fov_y: 0.86,
                aspect,
            };
        }
        let (pos, yaw, speed) = if self.craft == 3 {
            (self.suit.pos, self.suit.yaw, self.suit.vel.length())
        } else {
            (self.flight.pos, self.flight.course, self.flight.speed)
        };
        let (dist, height) = if self.cockpit {
            (0.4f32, 0.85f32)
        } else if self.craft == 3 {
            (3.4 + speed.min(200.0) as f32 * 0.004, 1.1f32)
        } else {
            (9.0 + speed.min(200.0) as f32 * 0.01, 2.6f32)
        };
        let (sy, cy) = yaw.sin_cos();
        let fx = sy as f32;
        let fz = (-cy) as f32;
        let cam_pos = [
            pos.x as f32 - fx * dist,
            pos.y as f32 + height,
            pos.z as f32 - fz * dist,
        ];
        let (tx, ty, tz) = (pos.x as f32, pos.y as f32 + 0.6, pos.z as f32);
        let (dx, dy, dz) = (tx - cam_pos[0], ty - cam_pos[1], tz - cam_pos[2]);
        let dl = (dx * dx + dy * dy + dz * dz).sqrt().max(1.0);
        crate::terrain_render::Camera {
            pos: cam_pos,
            yaw: dx.atan2(-dz),
            pitch: (dy / dl).asin(),
            fov_y: if self.craft == 3 { 1.0 } else { 0.98 },
            aspect,
        }
    }

    fn handle_events(&mut self) {
        for ev in drain_events() {
            match ev.as_str() {
                "fly" | "enter" if !self.flying => {
                    self.flying = true;
                    self.reset_active();
                }
                "home" | "back" if self.flying => {
                    self.flying = false;
                }
                "camera" => {
                    self.cockpit = !self.cockpit;
                }
                "reset" if self.flying => {
                    self.reset_active();
                }
                "craftNext" if !self.flying => {
                    self.craft = (self.craft + 1) % 4;
                }
                "craftPrev" if !self.flying => {
                    self.craft = (self.craft + 3) % 4;
                }
                "modeNext" if !self.flying => {
                    self.menu_mode = (self.menu_mode + 1) % 4;
                }
                "modePrev" if !self.flying => {
                    self.menu_mode = (self.menu_mode + 3) % 4;
                }
                "fieldNext" if !self.flying => {
                    self.field = (self.field + 1) % 3;
                }
                "fieldPrev" if !self.flying => {
                    self.field = (self.field + 2) % 3;
                }
                "stabilizer" if self.flying && self.craft == 3 => {
                    let on = !self.suit.stabilizer;
                    self.suit.set_stabilizer(on);
                }
                _ => {}
            }
        }
    }

    fn sync_dom_mode(&mut self) {
        if self.hud_sent_mode == self.flying {
            return;
        }
        self.hud_sent_mode = self.flying;
        if let Some(doc) = web_sys::window().unwrap().document() {
            if let Some(home) = doc.get_element_by_id("home") {
                if self.flying {
                    home.set_attribute("hidden", "").ok();
                } else {
                    home.remove_attribute("hidden").ok();
                }
            }
            if let Some(fl) = doc.get_element_by_id("flight") {
                if self.flying {
                    fl.remove_attribute("hidden").ok();
                } else {
                    fl.set_attribute("hidden", "").ok();
                }
            }
        }
    }

    fn update_menu_texts(&self) {
        hud_set_text("craftName", CRAFT_NAMES[self.craft]);
        let mname = if self.craft == 3 {
            SUIT_MODE_NAMES[self.menu_mode]
        } else {
            MODE_NAMES[self.menu_mode]
        };
        hud_set_text("modeName", mname);
        hud_set_text("fieldName", crate::world::STRIPS[self.field].name);
    }

    fn update_hud(&self) {
        let (speed, alt, vsi) = if self.craft == 3 {
            (
                self.suit.vel.length(),
                self.suit.pos.y - 0.97,
                self.suit.vel.y,
            )
        } else {
            (self.flight.speed, self.flight.pos.y, self.flight.vel.y)
        };
        hud_set_text("speed", &format!("{}", (speed * 1.94384).round() as i64));
        hud_set_text("altitude", &format!("{}", (alt * 3.28084).round() as i64));
        hud_set_text(
            "vsi",
            &format!("{}{} FPM", if vsi >= 0.0 { "+" } else { "" }, (vsi * 196.85 / 10.0).round() as i64 * 10),
        );
        if self.craft == 3 {
            hud_set_text("stabChipText", if self.suit.stabilizer { "ON" } else { "OFF" });
        }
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

fn js_get(obj: &JsValue, key: &str) -> JsValue {
    js_sys::Reflect::get(obj, &JsValue::from_str(key)).unwrap_or(JsValue::NULL)
}

fn read_command() -> Command {
    let window = web_sys::window().unwrap();
    let state = js_get(window.as_ref(), "__skyflyInputState");
    if state.is_null() || state.is_undefined() {
        return Command::neutral();
    }
    let f = |k: &str| js_get(&state, k).as_f64().unwrap_or(0.0);
    let b = |k: &str| js_get(&state, k).as_bool().unwrap_or(false);
    let throttle_v = js_get(&state, "throttle");
    Command {
        roll: f("roll"),
        pitch: f("pitch"),
        yaw: f("yaw"),
        power: f("power"),
        throttle: throttle_v.as_f64(),
        brake: b("brake"),
        stunt: b("stunt"),
        lift: f("lift"),
        strafe: f("strafe"),
    }
}

fn drain_events() -> Vec<String> {
    let window = web_sys::window().unwrap();
    let input = js_get(window.as_ref(), "__skyflyInput");
    if input.is_null() || input.is_undefined() {
        return Vec::new();
    }
    let take = js_get(&input, "takeEvents");
    let f = match take.dyn_ref::<js_sys::Function>() {
        Some(f) => f.clone(),
        None => {
            let ev = js_get(&input, "events");
            return js_array_strings(&ev);
        }
    };
    let arr = match f.call0(&input) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    js_array_strings(&arr)
}

fn js_array_strings(v: &JsValue) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = v.dyn_ref::<js_sys::Array>() {
        for i in 0..arr.length() {
            if let Some(s) = arr.get(i).as_string() {
                out.push(s);
            }
        }
    }
    out
}

fn hud_set_text(id: &str, text: &str) {
    let window = web_sys::window().unwrap();
    let hud = js_get(window.as_ref(), "__skyflyHud");
    if hud.is_null() || hud.is_undefined() {
        return;
    }
    if let Some(f) = js_get(&hud, "setText").dyn_ref::<js_sys::Function>() {
        let _ = f.call2(&hud, &JsValue::from_str(id), &JsValue::from_str(text));
    }
}

fn install_qa_bridge() {
    let window = web_sys::window().unwrap();
    let obj = js_sys::Object::new();
    let read_fn = Closure::wrap(Box::new(move || -> JsValue { qa_read() }) as Box<dyn FnMut() -> JsValue>);
    let adv_fn = Closure::wrap(
        Box::new(move |secs: f64, hz: f64, paint: bool| qa_advance(secs, hz, paint)) as Box<dyn FnMut(f64, f64, bool)>,
    );
    js_sys::Reflect::set(&obj, &JsValue::from_str("read"), read_fn.as_ref().unchecked_ref()).ok();
    js_sys::Reflect::set(&obj, &JsValue::from_str("advance"), adv_fn.as_ref().unchecked_ref()).ok();
    read_fn.forget();
    adv_fn.forget();
    js_sys::Reflect::set(window.as_ref(), &JsValue::from_str("__skyfly"), &obj).ok();
    js_sys::Reflect::set(window.as_ref(), &JsValue::from_str("sunward"), &obj).ok();
    js_sys::Reflect::set(window.as_ref(), &JsValue::from_str("__skyflyFallback"), &JsValue::FALSE).ok();
}

fn qa_read() -> JsValue {
    let obj = js_sys::Object::new();
    let set = |o: &js_sys::Object, k: &str, v: JsValue| {
        js_sys::Reflect::set(o, &JsValue::from_str(k), &v).ok();
    };
    STATE.with(|s| {
        let borrowed = s.borrow();
        if let Some(st) = borrowed.as_ref() {
            set(&obj, "state", JsValue::from_str(if st.flying { "flying" } else { "home" }));
            set(&obj, "craft", JsValue::from_f64(st.craft as f64));
            set(&obj, "crafts", JsValue::from_f64(4.0));
            set(&obj, "kind", JsValue::from_str(if st.craft == 3 { "suit" } else { "plane" }));
            let (pos, vel, speed) = if st.craft == 3 {
                (st.suit.pos, st.suit.vel, st.suit.vel.length())
            } else {
                (st.flight.pos, st.flight.vel, st.flight.speed)
            };
            set(&obj, "v", JsValue::from_f64(speed));
            set(&obj, "x", JsValue::from_f64(pos.x));
            set(&obj, "y", JsValue::from_f64(pos.y));
            set(&obj, "z", JsValue::from_f64(pos.z));
            set(&obj, "vy", JsValue::from_f64(vel.y));
            set(&obj, "crash", JsValue::from_str(if st.craft == 3 { &st.suit.crash } else { st.flight.crash }));
            set(&obj, "throttle", JsValue::from_f64(if st.craft == 3 { st.suit.throttle } else { st.flight.throttle }));
            if st.craft == 3 {
                let so = js_sys::Object::new();
                let t = &st.suit.suit;
                set(&so, "thrust", JsValue::from_f64(t.thrust));
                set(&so, "boost", JsValue::from_f64(t.boost));
                set(&so, "charge", JsValue::from_f64(t.charge));
                set(&so, "boosting", JsValue::from_bool(t.boosting));
                set(&so, "idle", JsValue::from_bool(t.idle));
                set(&so, "mach", JsValue::from_f64(t.mach));
                set(&so, "braking", JsValue::from_bool(t.braking));
                set(&so, "gliding", JsValue::from_bool(t.gliding));
                set(&so, "stabilizer", JsValue::from_bool(t.stabilizer));
                set(&obj, "suit", so.into());
            }
        }
    });
    obj.into()
}

fn qa_advance(secs: f64, _hz: f64, _paint: bool) {
    let cmd = read_command();
    let ticks = ((secs / flight::DT).round() as i64).clamp(0, 120 * 60);
    STATE.with(|s| {
        if let Some(st) = s.borrow_mut().as_mut() {
            for _ in 0..ticks {
                if st.craft == 3 {
                    st.suit.step(&cmd, flight::DT);
                } else {
                    st.flight.step(&cmd);
                }
            }
        }
    });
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
    let mut scenery =
        crate::scenery_render::SceneryRenderer::new(&device, &queue, format, &mut world);
    let world_ref: &'static crate::world::World = Box::leak(Box::new(world));
    let mut terrain =
        crate::terrain_render::TerrainRenderer::new(&device, &queue, format, world_ref);
    terrain.resize(&device, config.width, config.height);
    scenery.resize(&device, config.width, config.height);
    let aircraft = crate::aircraft_render::AircraftRenderer::new(&device, &queue, format);
    let suit_r = crate::suit_render::SuitRenderer::new(&device, &queue, format, world_ref);
    let mut flight = crate::flight::Flight::new(world_ref);
    flight.reset(Mode::Takeoff, 0, 0);
    let mut suit = crate::suit::SuitFlight::new(world_ref);
    suit.reset(Mode::Free, 3, 0);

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
            flying: false,
            craft: 0,
            menu_mode: 0,
            field: 0,
            cockpit: false,
            acc: 0.0,
            last_ms: 0.0,
            frames: 0,
            last_log_ms: 0.0,
            ready_sent: false,
            hud_sent_mode: false,
        });
    });
    install_qa_bridge();

    let on_resize = Closure::wrap(Box::new(move || {
        let doc = web_sys::window().unwrap().document().unwrap();
        if let Some(el) = doc.get_element_by_id("world") {
            if let Ok(c) = el.dyn_into::<web_sys::HtmlCanvasElement>() {
                let (w, h) = canvas_size(&c);
                STATE.with(|s| {
                    if let Some(st) = s.borrow_mut().as_mut() {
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
    web_sys::console::log_1(&"skyfly-rust running".into());
    Ok(())
}
