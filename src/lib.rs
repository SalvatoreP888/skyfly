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
pub mod audio;
pub mod camera;
pub mod cockpit_render;
pub mod course;
pub mod flight;
pub mod hud;
pub mod math;
pub mod prefs;
pub mod scenery_render;
pub mod suit;
pub mod suit_render;
pub mod terrain_render;
pub mod world;

/// Course needs the TS `Flyer` contract; the suit tracks the same fields.
/// `crash()` only gates emptiness in course logic, so map to a static label.
impl flight::Flyer for suit::SuitFlight<'_> {
    fn pos(&self) -> math::Vec3 {
        self.pos
    }
    fn previous(&self) -> math::Vec3 {
        self.previous
    }
    fn time(&self) -> f64 {
        self.time
    }
    fn crash(&self) -> &'static str {
        if self.crash.is_empty() {
            ""
        } else {
            "crash"
        }
    }
    fn craft(&self) -> usize {
        self.craft
    }
    fn reset(&mut self, mode: Mode, craft: usize, field: usize) {
        suit::SuitFlight::reset(self, mode, craft, field)
    }
    fn relaunch(&mut self, anchor: math::Vec3, target: math::Vec3) {
        suit::SuitFlight::relaunch(self, anchor, target)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Dialog {
    None,
    Pause,
    Crash,
    Finish,
    Settings,
    Controls,
    Map,
}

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
    cockpit_r: crate::cockpit_render::CockpitRenderer,
    flight: crate::flight::Flight<'static>,
    suit: crate::suit::SuitFlight<'static>,
    world: &'static crate::world::World,
    prefs: crate::prefs::Prefs,
    audio: crate::audio::AudioEngine,
    chase: crate::camera::ChaseCamera,
    course: crate::course::Course,
    flying: bool,
    craft: usize,
    menu_mode: usize,
    field: usize,
    dialog: Dialog,
    cam_view: u8, // 0 chase, 1 cockpit (aircraft), 2 visor (suit)
    brake_now: bool,
    crashed_shown: bool,
    finished_shown: bool,
    suit_detail: u8,
    acc: f64,
    last_ms: f64,
    frames: u64,
    last_log_ms: f64,
    // Adaptive resolution: backing-store scale relative to client*dpr
    // (1.0 = full). `res_locked` is the `?res=` QA override (no adaptation).
    // The 1s fps-log window (`frames`/`last_log_ms` in `frame()`) doubles as
    // the adaptation window, so there are no separate res_* counters.
    res_scale: f32,
    res_locked: bool,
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

    /// Recompute the backing size from the live CSS client size at the
    /// current `res_scale`, then reconfigure surface + renderers. This is
    /// the single path used both by OS-window resize and by adaptation, so
    /// the two never fight: a window resize always re-applies `res_scale`.
    fn apply_res_scale(&mut self) {
        let window = web_sys::window().unwrap();
        let doc = match window.document() {
            Some(d) => d,
            None => return,
        };
        let canvas = match doc.get_element_by_id("world") {
            Some(el) => match el.dyn_into::<web_sys::HtmlCanvasElement>() {
                Ok(c) => c,
                Err(_) => return,
            },
            None => return,
        };
        let (w, h) = canvas_size(&canvas, self.res_scale);
        self.resize(w, h);
    }

    /// One adaptation step for a completed 1s fps window. Policy (simplified
    /// from TS `adapt()` in main.ts, which smooths frame time over ~2.35s,
    /// downgrades x0.88/x0.75 below ~44fps and upgrades +0.11 above ~58fps,
    /// Auto quality only): here, per 1s window, fps<45 -> -0.10 (floor
    /// 0.55), fps>57 -> +0.05 (cautious upgrade, cap 1.0). Adaptation is off
    /// when `?res=` locked the scale, and off at High quality
    /// (`prefs.quality == 2`); note TS gates adapt() to Auto (0) only, so
    /// Economy also adapts here — a deliberate deviation per task spec.
    fn adapt_resolution(&mut self, fps_now: f64) {
        let new = stepped_res_scale(self.res_scale, fps_now, self.prefs.quality, self.res_locked);
        if (new - self.res_scale).abs() < f32::EPSILON {
            return;
        }
        self.res_scale = new;
        web_sys::console::log_1(
            &format!("skyfly-rust res_scale={new:.2} (fps={fps_now:.1})").into(),
        );
        self.apply_res_scale();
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
        self.course.reset();
        if self.menu_mode == 3 {
            self.scenery.set_course(Some(0));
        } else {
            self.scenery.set_course(None);
        }
        self.crashed_shown = false;
        self.finished_shown = false;
        self.chase.set_suit_rig(self.craft == 3);
        let t = self.cam_target();
        self.chase.reset(&t);
        glue_set_kind(match self.craft {
            2 => "jet",
            3 => "suit",
            _ => "prop",
        });
        self.show_dialog(Dialog::None);
    }

    fn cam_target(&self) -> crate::camera::CamTarget {
        if self.craft == 3 {
            let s = &self.suit;
            crate::camera::CamTarget {
                pos: [s.pos.x, s.pos.y, s.pos.z],
                vel: [s.vel.x, s.vel.y, s.vel.z],
                yaw: s.yaw,
                pitch: s.gamma,
                bank: s.bank,
                speed: s.speed,
                mach: s.suit.mach,
                boosting: s.suit.boosting,
                mode: match self.cam_view {
                    2 => crate::camera::CamMode::Visor,
                    1 => crate::camera::CamMode::Cockpit,
                    _ => crate::camera::CamMode::Chase,
                },
            }
        } else {
            let f = &self.flight;
            let hsp = (f.vel.x * f.vel.x + f.vel.z * f.vel.z).sqrt();
            crate::camera::CamTarget {
                pos: [f.pos.x, f.pos.y, f.pos.z],
                vel: [f.vel.x, f.vel.y, f.vel.z],
                yaw: f.course,
                pitch: (f.vel.y).atan2(hsp.max(0.01)),
                bank: f.bank,
                speed: f.speed,
                mach: f.speed / 343.0,
                boosting: f.burner > 0.02,
                mode: if self.cam_view == 1 {
                    crate::camera::CamMode::Cockpit
                } else {
                    crate::camera::CamMode::Chase
                },
            }
        }
    }

    fn apply_quality(&mut self) {
        match self.prefs.quality {
            1 => {
                self.scenery.set_detail(3270);
                self.suit_detail = 0;
            }
            2 => {
                self.scenery.set_detail(5650);
                self.suit_detail = 2;
            }
            _ => {
                self.scenery.set_detail(4720);
                self.suit_detail = 1;
            }
        }
    }

    fn sync_settings_texts(&self) {
        hud_set_text(
            "settingQuality",
            match self.prefs.quality {
                1 => "Economy",
                2 => "High",
                _ => "Auto",
            },
        );
        hud_set_text("settingLight", if self.prefs.gold { "Golden hour" } else { "Daylight" });
        hud_set_text("settingSound", if self.prefs.sound { "On" } else { "Off" });
        hud_set_text("settingInvert", if self.prefs.invert { "Down to climb" } else { "Up to climb" });
        hud_set_text(
            "settingUnits",
            if self.prefs.metric { "km/h \u{b7} metres" } else { "Knots / feet" },
        );
        hud_set_text("settingFps", if self.prefs.fps { "On" } else { "Off" });
        set_hidden("fps", !self.prefs.fps);
    }

    fn show_dialog(&mut self, d: Dialog) {
        self.dialog = d;
        set_hidden("panel", d == Dialog::None);
        set_hidden("dialogPause", d != Dialog::Pause);
        set_hidden("dialogCrash", d != Dialog::Crash);
        set_hidden("dialogFinish", d != Dialog::Finish);
        set_hidden("dialogSettings", d != Dialog::Settings);
        set_hidden("dialogControls", d != Dialog::Controls);
        set_hidden("dialogMap", d != Dialog::Map);
        match d {
            Dialog::Pause => {
                let mname = if self.craft == 3 {
                    SUIT_MODE_NAMES[self.menu_mode]
                } else {
                    MODE_NAMES[self.menu_mode]
                };
                hud_set_text(
                    "pauseSummary",
                    &format!("{} \u{b7} {}", CRAFT_NAMES[self.craft], mname),
                );
                set_hidden("pauseRetry", !(self.menu_mode == 3 && self.course.index > 0));
            }
            Dialog::Crash => {
                set_hidden("crashRetry", self.menu_mode != 3);
            }
            Dialog::Settings => self.sync_settings_texts(),
            Dialog::Map => self.draw_chart(),
            _ => {}
        }
    }

    fn go_home(&mut self) {
        self.flying = false;
        self.scenery.set_course(None);
        self.show_dialog(Dialog::None);
    }

    fn draw_chart(&self) {
        let window = web_sys::window().unwrap();
        let doc = match window.document() {
            Some(d) => d,
            None => return,
        };
        let el = match doc.get_element_by_id("chart") {
            Some(e) => e,
            None => return,
        };
        let canvas = match el.dyn_into::<web_sys::HtmlCanvasElement>() {
            Ok(c) => c,
            Err(_) => return,
        };
        let ctx = js_call1(&canvas.into(), "getContext", &JsValue::from_str("2d"));
        if ctx.is_null() || ctx.is_undefined() {
            return;
        }
        let set_fill = |c: &str| {
            js_sys::Reflect::set(&ctx, &JsValue::from_str("fillStyle"), &JsValue::from_str(c)).ok();
        };
        let n = 128u32;
        let cell = 1024.0 / n as f64;
        for iz in 0..n {
            for ix in 0..n {
                let wx = -16384.0 + (ix as f64 + 0.5) * (32768.0 / n as f64);
                let wz = -16384.0 + (iz as f64 + 0.5) * (32768.0 / n as f64);
                let h = self.world.height(wx, wz);
                set_fill(if h < 0.0 {
                    "#24506e"
                } else if h < 25.0 {
                    "#8a9a6a"
                } else if h < 300.0 {
                    "#5d7a52"
                } else if h < 900.0 {
                    "#7d7466"
                } else {
                    "#e8e4da"
                });
                js_call4(&ctx, "fillRect", ix as f64 * cell, iz as f64 * cell, cell + 0.5, cell + 0.5);
            }
        }
        // Strip markers + player dot.
        let to_px = |wx: f64, wz: f64| ((wx + 16384.0) / 32768.0 * 1024.0, (wz + 16384.0) / 32768.0 * 1024.0);
        set_fill("#ffffff");
        for st in crate::world::STRIPS.iter() {
            let (px, pz) = to_px(st.x, st.z);
            js_call4(&ctx, "fillRect", px - 3.0, pz - 3.0, 6.0, 6.0);
        }
        let (pos, _yaw) = if self.craft == 3 {
            (self.suit.pos, self.suit.yaw)
        } else {
            (self.flight.pos, self.flight.course)
        };
        let (px, pz) = to_px(crate::world::wrap(pos.x), crate::world::wrap(pos.z));
        set_fill("#ffb84d");
        js_call4(&ctx, "fillRect", px - 4.0, pz - 4.0, 8.0, 8.0);
        if self.menu_mode == 3 {
            if let Some(g) = self.course.target() {
                set_fill("#ff5d5d");
                let (gx, gz) = to_px(g.pos.x, g.pos.z);
                js_call4(&ctx, "fillRect", gx - 5.0, gz - 5.0, 10.0, 10.0);
            }
        }
    }

    fn on_gate_passed(&mut self) {
        self.audio.gate_ping();
        if self.course.complete() {
            self.scenery.set_course(None);
        } else {
            self.scenery.set_course(Some(self.course.index));
        }
        let t = if self.craft == 3 { self.suit.time } else { self.flight.time };
        crate::hud::notice(
            &format!("Gate {} \u{b7} {}", self.course.index, crate::course::stamp(t)),
            false,
            1800.0,
        );
    }

    fn check_crash_finish(&mut self) {
        let crashed = if self.craft == 3 {
            !self.suit.crash.is_empty()
        } else {
            !self.flight.crash.is_empty()
        };
        if crashed && !self.crashed_shown {
            self.crashed_shown = true;
            let label = if self.craft == 3 {
                self.suit.crash.clone()
            } else {
                self.flight.crash.to_string()
            };
            hud_set_text("crashReason", &label);
            let suggestion = if label.to_lowercase().contains("water") {
                "Touch down gently on a runway \u{2014} water ends the flight."
            } else if label.contains("stall") {
                "Ease off the climb and add power to recover."
            } else if label.contains("tree") || label.contains("Tower") || label.contains("pier") {
                "Keep clear of towers, trees and the bridge."
            } else {
                "Ease off, add power, and try again."
            };
            hud_set_text("crashSuggestion", suggestion);
            self.audio.crash();
            self.show_dialog(Dialog::Crash);
            return;
        }
        if self.menu_mode == 3 && self.course.complete() && !self.finished_shown {
            self.finished_shown = true;
            let secs = self.course.finish;
            if self.prefs.record_best(self.craft, secs) {
                self.prefs.save();
            }
            let best = self.prefs.best[self.craft];
            hud_set_text(
                "finishSummary",
                &format!(
                    "14 gates \u{b7} {} \u{b7} Best {}",
                    crate::course::stamp(secs),
                    crate::course::stamp(best)
                ),
            );
            self.audio.sting();
            self.show_dialog(Dialog::Finish);
        }
    }

    fn frame(&mut self, time_ms: f64) {
        self.frames += 1;
        let mut fps_now = 0.0f64;
        if self.last_log_ms == 0.0 {
            self.last_log_ms = time_ms;
        } else if time_ms - self.last_log_ms >= 1000.0 {
            fps_now = self.frames as f64 * 1000.0 / (time_ms - self.last_log_ms);
            web_sys::console::log_1(&format!("skyfly-rust fps={fps_now:.1}").into());
            self.frames = 0;
            self.last_log_ms = time_ms;
            // Adapt on the same completed 1s window as the fps log.
            self.adapt_resolution(fps_now);
        }
        let dt = ((time_ms - self.last_ms) / 1000.0).clamp(0.0, 0.1);
        self.last_ms = time_ms;
        self.handle_events();
        let frozen = self.dialog != Dialog::None;

        if self.flying && !frozen {
            self.acc += dt;
            let cmd = read_command();
            self.brake_now = cmd.brake;
            let mut steps = 0;
            while self.acc >= flight::DT && steps < 12 {
                if self.craft == 3 {
                    self.suit.step(&cmd, flight::DT);
                } else {
                    self.flight.step(&cmd);
                }
                self.acc -= flight::DT;
                steps += 1;
                if self.menu_mode == 3 && !self.course.complete() {
                    let passed = if self.craft == 3 {
                        self.course.tick(&self.suit)
                    } else {
                        self.course.tick(&self.flight)
                    };
                    if passed {
                        self.on_gate_passed();
                    }
                }
            }
            if steps == 12 {
                self.acc = 0.0;
            }
            self.check_crash_finish();
        } else if !self.flying {
            // Menu idle: keep the suit gently hovering for the hero shot.
            for _ in 0..2 {
                self.suit.step(&Command::neutral(), flight::DT);
            }
        }
        self.sync_dom_mode();
        set_hidden("visor", !(self.flying && self.craft == 3 && self.cam_view == 2));
        if self.flying {
            self.update_hud_full();
        } else {
            self.update_menu_texts();
        }
        if self.prefs.fps && fps_now > 0.0 {
            hud_set_text("fps", &format!("{fps_now:.0} fps"));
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
        let aspect = self.config.width as f32 / self.config.height.max(1) as f32;
        let cam = if self.flying {
            let target = self.cam_target();
            let cdt = if frozen { 0.0 } else { dt };
            self.chase.update(cdt, &target, self.world, aspect)
        } else {
            crate::camera::menu_camera(t, aspect)
        };
        self.terrain.render(&mut encoder, &view, &cam, t);
        self.scenery.render(&mut encoder, &view, &cam, t);
        if self.craft != 3 && self.cam_view == 0 {
            self.aircraft
                .render(&mut encoder, &view, &cam, &self.flight, self.craft.min(2), t);
        }
        if (self.craft == 3 && self.cam_view != 2) || !self.flying {
            self.suit_r
                .render(&mut encoder, &view, &cam, &self.suit, t, self.suit_detail);
        }
        if self.flying && self.craft != 3 && self.cam_view == 1 {
            self.cockpit_r.render_aircraft(&mut encoder, &view, &cam, &self.flight, t);
        }
        if self.flying && self.craft == 3 && self.cam_view == 2 {
            self.cockpit_r.render_suit_visor(&mut encoder, &view, &cam, &self.suit, t);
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

    fn handle_events(&mut self) {
        let events = drain_events();
        if events.is_empty() {
            return;
        }
        self.audio.unlock();
        for ev in events {
            match ev.as_str() {
                "fly" | "enter" if !self.flying => {
                    self.flying = true;
                    self.audio.ui_click();
                    self.reset_active();
                }
                "enter" | "resume" if self.dialog == Dialog::Finish => {
                    self.show_dialog(Dialog::None);
                }
                "resume" if self.dialog != Dialog::None => {
                    self.show_dialog(Dialog::None);
                }
                "pause" => {
                    if self.dialog == Dialog::Pause {
                        self.show_dialog(Dialog::None);
                    } else if self.flying && self.dialog == Dialog::None {
                        self.show_dialog(Dialog::Pause);
                    }
                }
                "back" => match self.dialog {
                    Dialog::Pause | Dialog::Settings | Dialog::Controls | Dialog::Map | Dialog::Finish => {
                        self.show_dialog(Dialog::None);
                    }
                    Dialog::Crash => self.go_home(),
                    Dialog::None if self.flying => self.show_dialog(Dialog::Pause),
                    _ => {}
                },
                "home" if self.flying => self.go_home(),
                "camera" if self.flying => {
                    self.cam_view = if self.craft == 3 {
                        if self.cam_view == 0 { 2 } else { 0 }
                    } else if self.cam_view == 0 {
                        1
                    } else {
                        0
                    };
                    let t = self.cam_target();
                    self.chase.reset(&t);
                }
                "reset" if self.flying => {
                    self.reset_active();
                }
                "retry" if self.flying && self.menu_mode == 3 => {
                    if self.craft == 3 {
                        self.course.retry(&mut self.suit);
                    } else {
                        self.course.retry(&mut self.flight);
                    }
                    self.crashed_shown = false;
                    self.show_dialog(Dialog::None);
                    let t = self.cam_target();
                    self.chase.reset(&t);
                }
                "settings" => self.show_dialog(Dialog::Settings),
                "controls" => self.show_dialog(Dialog::Controls),
                "map" if self.flying => self.show_dialog(Dialog::Map),
                "hud" if self.flying => {
                    if let Some(el) = web_sys::window()
                        .unwrap()
                        .document()
                        .and_then(|d| d.get_element_by_id("instruments"))
                    {
                        let hidden = el.has_attribute("hidden");
                        if hidden {
                            el.remove_attribute("hidden").ok();
                        } else {
                            el.set_attribute("hidden", "").ok();
                        }
                    }
                }
                "quality" => {
                    self.prefs.quality = (self.prefs.quality + 1) % 3;
                    self.apply_quality();
                    self.prefs.save();
                    self.sync_settings_texts();
                }
                "light" => {
                    self.prefs.gold = !self.prefs.gold;
                    let g = if self.prefs.gold { 0.7 } else { 0.0 };
                    self.terrain.set_gold(g);
                    self.scenery.set_gold(g);
                    self.aircraft.set_gold(g);
                    self.prefs.save();
                    self.sync_settings_texts();
                }
                "sound" => {
                    self.prefs.sound = !self.prefs.sound;
                    self.audio.set_muted(!self.prefs.sound);
                    self.prefs.save();
                    self.sync_settings_texts();
                }
                "invert" => {
                    self.prefs.invert = !self.prefs.invert;
                    glue_set_invert(self.prefs.invert);
                    self.prefs.save();
                    self.sync_settings_texts();
                }
                "units" => {
                    self.prefs.metric = !self.prefs.metric;
                    self.prefs.save();
                    self.sync_settings_texts();
                }
                "fps" => {
                    self.prefs.fps = !self.prefs.fps;
                    self.prefs.save();
                    self.sync_settings_texts();
                }
                "fullscreen" => {
                    if let Some(doc) = web_sys::window().unwrap().document() {
                        if let Some(el) = doc.document_element() {
                            let _ = js_call0(&el.unchecked_into::<JsValue>(), "requestFullscreen");
                        }
                    }
                }
                "clearPin" => {
                    hud_set_text("pinLabel", "");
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
        set_hidden("fieldPicker", !(self.menu_mode == 1 || self.menu_mode == 2));
        // body.suit class for suit-specific CSS (touch controls etc.)
        if let Some(doc) = web_sys::window().unwrap().document() {
            if let Some(body) = doc.body() {
                let bv: JsValue = body.unchecked_into();
                let cl = js_get(&bv, "classList");
                js_call2(
                    &cl,
                    "toggle",
                    &JsValue::from_str("suit"),
                    &JsValue::from_bool(self.craft == 3),
                );
            }
        }
        let best = self.prefs.best[self.craft];
        let course_desc = if best > 0.0 {
            format!("14 gates \u{b7} Best {}", crate::course::stamp(best))
        } else {
            "14 gates \u{b7} Beat the clock".to_string()
        };
        let touch = input_touch();
        let desc = if self.craft == 3 {
            match self.menu_mode {
                0 => "Thruster suit \u{b7} 6DOF hover + supersonic boost \u{b7} Start airborne".to_string(),
                1 => if touch { "Slide ALT up to lift off.".into() } else { "Hold F to lift off.".into() },
                2 => "Hover down to the pad and land.".into(),
                _ => course_desc,
            }
        } else {
            let p = &crate::flight::FLEET[self.craft];
            let cruise = if self.prefs.metric {
                format!("{} km/h", (p.cruise * 3.6).round() as i64)
            } else {
                format!("{} kt", (p.cruise * 1.94384).round() as i64)
            };
            match self.menu_mode {
                0 => format!("{} \u{b7} {} cruise \u{b7} Start airborne", p.type_, cruise),
                1 => if touch { "Slide THR up to take off.".into() } else { "Press F for takeoff power.".into() },
                2 => "Line up, touch down and brake.".into(),
                _ => course_desc,
            }
        };
        hud_set_text("description", &desc);
    }

    fn update_hud_full(&mut self) {
        let course_time = if self.menu_mode == 3 {
            if self.craft == 3 {
                self.course.elapsed(&self.suit)
            } else {
                self.course.elapsed(&self.flight)
            }
        } else {
            0.0
        };
        let best = self.prefs.best[self.craft];
        let opts = crate::hud::HudOpts {
            metric: self.prefs.metric,
            course_index: if self.menu_mode == 3 && !self.course.complete() {
                Some(self.course.index)
            } else {
                None
            },
            course_time,
            course_best: if best > 0.0 { Some(best) } else { None },
            course_finished: self.menu_mode == 3 && self.course.complete(),
        };
        if self.craft == 3 {
            crate::hud::update_suit(&self.suit, self.world, &opts);
        } else {
            crate::hud::update_aircraft(&self.flight, self.world, &opts);
        }
        // Audio telemetry frame.
        let frame = if self.craft == 3 {
            let t = &self.suit.suit;
            crate::audio::AudioFrame {
                kind: 2,
                speed: self.suit.vel.length(),
                throttle: self.suit.throttle,
                burner: 0.0,
                brake: t.braking,
                rpm: self.suit.engine,
                mach: t.mach,
                boosting: t.boosting,
                braking: t.braking,
                gliding: t.gliding,
                grounded: self.suit.ground,
                boost_charge: t.charge,
            }
        } else {
            crate::audio::AudioFrame {
                kind: if self.craft == 2 { 1 } else { 0 },
                speed: self.flight.speed,
                throttle: self.flight.throttle,
                burner: self.flight.burner,
                brake: self.brake_now,
                rpm: self.flight.engine,
                mach: self.flight.speed / 343.0,
                boosting: self.flight.burner > 0.02,
                braking: self.brake_now,
                gliding: false,
                grounded: self.flight.ground,
                boost_charge: 0.0,
            }
        };
        self.audio.update(&frame);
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

/// Backing size for a CSS client size at `dpr` and resolution `scale`:
/// `client * dpr * scale`, rounded, floored at 320x180, with the historical
/// 1280x720 fallback when the client size is still 0. Pure (testable native).
fn backing_size_for(client_w: f64, client_h: f64, dpr: f64, scale: f32) -> (u32, u32) {
    let scale = (scale as f64).clamp(0.4, 1.0);
    let base_w = client_w * dpr;
    let base_h = client_h * dpr;
    let w = if base_w <= 0.0 { 1280.0 } else { base_w * scale };
    let h = if base_h <= 0.0 { 720.0 } else { base_h * scale };
    (
        (w.round() as u32).max(320),
        (h.round() as u32).max(180),
    )
}

/// Backing size of `canvas` at `scale`; also writes it back to the canvas.
/// Used by both the initial surface setup and `State::apply_res_scale`.
fn backing_size(canvas: &web_sys::HtmlCanvasElement, scale: f32) -> (u32, u32) {
    let dpr = web_sys::window().unwrap().device_pixel_ratio();
    let (w, h) = backing_size_for(
        canvas.client_width() as f64,
        canvas.client_height() as f64,
        dpr,
        scale,
    );
    canvas.set_width(w);
    canvas.set_height(h);
    (w, h)
}

fn canvas_size(canvas: &web_sys::HtmlCanvasElement, scale: f32) -> (u32, u32) {
    backing_size(canvas, scale)
}

/// Pure adaptation step: see `State::adapt_resolution` for the policy.
/// Locked (`?res=`) or High quality (2) never changes the scale.
fn stepped_res_scale(current: f32, fps: f64, quality: u8, locked: bool) -> f32 {
    if locked || quality == 2 {
        return current;
    }
    let round2 = |v: f32| (v * 100.0).round() / 100.0;
    if fps < 45.0 && current > 0.55 {
        round2((current - 0.10).max(0.55))
    } else if fps > 57.0 && current < 1.0 {
        round2((current + 0.05).min(1.0))
    } else {
        current
    }
}

/// Parse `?res=<0.4..=1.0>` (clamped) from a query string; `None` when absent
/// or unparseable. Pure so it is testable on native.
fn parse_res_search(search: &str) -> Option<f32> {
    for pair in search.trim_start_matches('?').split('&') {
        if let Some(v) = pair.strip_prefix("res=") {
            return v.parse::<f32>().ok().filter(|x| x.is_finite()).map(|x| x.clamp(0.4, 1.0));
        }
    }
    None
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


fn set_hidden(id: &str, hidden: bool) {
    let window = web_sys::window().unwrap();
    if let Some(doc) = window.document() {
        if let Some(el) = doc.get_element_by_id(id) {
            if hidden {
                el.set_attribute("hidden", "").ok();
            } else {
                el.remove_attribute("hidden").ok();
            }
        }
    }
}

fn js_call0(obj: &JsValue, name: &str) -> JsValue {
    match js_get(obj, name).dyn_ref::<js_sys::Function>() {
        Some(f) => f.call0(obj).unwrap_or(JsValue::NULL),
        None => JsValue::NULL,
    }
}

fn js_call1(obj: &JsValue, name: &str, arg: &JsValue) -> JsValue {
    match js_get(obj, name).dyn_ref::<js_sys::Function>() {
        Some(f) => f.call1(obj, arg).unwrap_or(JsValue::NULL),
        None => JsValue::NULL,
    }
}

fn js_call2(obj: &JsValue, name: &str, a: &JsValue, b: &JsValue) -> JsValue {
    match js_get(obj, name).dyn_ref::<js_sys::Function>() {
        Some(f) => f.call2(obj, a, b).unwrap_or(JsValue::NULL),
        None => JsValue::NULL,
    }
}

fn js_call4(obj: &JsValue, name: &str, a: f64, b: f64, c: f64, d: f64) -> JsValue {
    match js_get(obj, name).dyn_ref::<js_sys::Function>() {
        Some(f) => f
            .call4(
                obj,
                &JsValue::from_f64(a),
                &JsValue::from_f64(b),
                &JsValue::from_f64(c),
                &JsValue::from_f64(d),
            )
            .unwrap_or(JsValue::NULL),
        None => JsValue::NULL,
    }
}

fn glue_set_kind(kind: &str) {
    let window = web_sys::window().unwrap();
    let input = js_get(window.as_ref(), "__skyflyInput");
    if !input.is_null() && !input.is_undefined() {
        js_call1(&input, "setKind", &JsValue::from_str(kind));
    }
}

fn glue_set_invert(v: bool) {
    let window = web_sys::window().unwrap();
    let input = js_get(window.as_ref(), "__skyflyInput");
    if !input.is_null() && !input.is_undefined() {
        js_call1(&input, "setInvert", &JsValue::from_bool(v));
    }
}

fn input_touch() -> bool {
    let window = web_sys::window().unwrap();
    let state = js_get(window.as_ref(), "__skyflyInputState");
    if state.is_null() || state.is_undefined() {
        return false;
    }
    js_get(&state, "touch").as_bool().unwrap_or(false)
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
            set(&obj, "courseIndex", JsValue::from_f64(st.course.index as f64));
            set(&obj, "courseComplete", JsValue::from_bool(st.course.complete()));
            set(&obj, "time", JsValue::from_f64(if st.craft == 3 { st.suit.time } else { st.flight.time }));
            set(&obj, "paused", JsValue::from_bool(st.dialog != Dialog::None));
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
                if st.menu_mode == 3 && !st.course.complete() {
                    if st.craft == 3 {
                        st.course.tick(&st.suit);
                    } else {
                        st.course.tick(&st.flight);
                    }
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
                        "WebGPU/WebGL2 unavailable in this browser — try recent Chrome/Edge/Firefox/Safari",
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

/// Parse `?backend=webgl|webgpu|auto` from the page URL (auto = default).
#[cfg(target_arch = "wasm32")]
fn backend_param() -> String {
    let window = web_sys::window().unwrap();
    let loc = js_get(window.as_ref(), "location");
    let search = js_get(&loc, "search").as_string().unwrap_or_default();
    for pair in search.trim_start_matches('?').split('&') {
        if let Some(v) = pair.strip_prefix("backend=") {
            return v.to_ascii_lowercase();
        }
    }
    "auto".to_string()
}

/// Parse the `?res=` QA override once from `location.search`.
/// Returns `(scale, locked)`: `(1.0, false)` when absent/invalid.
#[cfg(target_arch = "wasm32")]
fn res_param() -> (f32, bool) {
    let window = web_sys::window().unwrap();
    let loc = js_get(window.as_ref(), "location");
    let search = js_get(&loc, "search").as_string().unwrap_or_default();
    match parse_res_search(&search) {
        Some(s) => (s, true),
        None => (1.0, false),
    }
}

/// Try one backend: fresh instance + surface (both are tied to the instance),
/// adapter compatible with that surface, device, and a surface config.
#[cfg(target_arch = "wasm32")]
async fn try_backend(
    canvas: &web_sys::HtmlCanvasElement,
    desc: &wgpu::InstanceDescriptor,
    label: &str,
    res_scale: f32,
) -> Result<
    (
        wgpu::Surface<'static>,
        wgpu::Device,
        wgpu::Queue,
        wgpu::SurfaceConfiguration,
        wgpu::TextureFormat,
    ),
    String,
> {
    let instance = wgpu::Instance::new(desc);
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
    web_sys::console::log_1(
        &format!("adapter[{label}]: {} ({:?})", info.name, info.backend).into(),
    );
    let (device, queue) = adapter
        .request_device(
            &wgpu::DeviceDescriptor {
                label: None,
                required_features: wgpu::Features::empty(),
                // GL/WebGL2 rejects Limits::default() (e.g. compute workgroup
                // limit is 0 there); adapter limits = max supported, same on WebGPU.
                required_limits: adapter.limits(),
                trace: wgpu::Trace::Off,
                memory_hints: wgpu::MemoryHints::Performance,
            },
        )
        .await
        .map_err(|e| format!("device: {e:?}"))?;
    let caps = surface.get_capabilities(&adapter);
    if caps.formats.is_empty() {
        return Err("no surface formats".to_string());
    }
    let format = caps
        .formats
        .iter()
        .copied()
        .find(|f| f.is_srgb())
        .unwrap_or(caps.formats[0]);
    let (w, h) = canvas_size(canvas, res_scale);
    let config = wgpu::SurfaceConfiguration {
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
        format,
        width: w,
        height: h,
        present_mode: wgpu::PresentMode::Fifo,
        desired_maximum_frame_latency: 2,
        // Prefer Opaque: on the WebGL backend the first mode can be
        // Premultiplied, which lets the page background bleed through the
        // canvas and washes the whole scene out.
        alpha_mode: caps
            .alpha_modes
            .iter()
            .copied()
            .find(|m| *m == wgpu::CompositeAlphaMode::Opaque)
            .or_else(|| caps.alpha_modes.first().copied())
            .unwrap_or(wgpu::CompositeAlphaMode::Auto),
        view_formats: vec![],
    };
    surface.configure(&device, &config);
    Ok((surface, device, queue, config, format))
}

/// Acquire surface/device/queue/config, honouring `?backend=`:
/// webgl = GL only, webgpu = WebGPU only, auto (default) = WebGPU then GL.
#[cfg(target_arch = "wasm32")]
async fn acquire_gpu(
    canvas: &web_sys::HtmlCanvasElement,
    res_scale: f32,
) -> Result<
    (
        wgpu::Surface<'static>,
        wgpu::Device,
        wgpu::Queue,
        wgpu::SurfaceConfiguration,
        wgpu::TextureFormat,
    ),
    String,
> {
    let webgpu_desc = || wgpu::InstanceDescriptor {
        backends: wgpu::Backends::BROWSER_WEBGPU,
        ..Default::default()
    };
    let gl_desc = || wgpu::InstanceDescriptor {
        backends: wgpu::Backends::GL,
        ..Default::default()
    };
    let candidates: Vec<(&str, wgpu::InstanceDescriptor)> = match backend_param().as_str() {
        "webgl" => vec![("webgl", gl_desc())],
        "webgpu" => vec![("webgpu", webgpu_desc())],
        _ => vec![("webgpu", webgpu_desc()), ("webgl", gl_desc())],
    };
    let mut last_err = String::new();
    for (label, desc) in &candidates {
        match try_backend(canvas, desc, label, res_scale).await {
            Ok(gpu) => {
                web_sys::console::log_1(&format!("gpu backend ready: {label}").into());
                return Ok(gpu);
            }
            Err(e) => {
                web_sys::console::log_1(&format!("gpu backend {label} failed: {e}").into());
                last_err = format!("{label}: {e}");
            }
        }
    }
    Err(format!(
        "WebGPU/WebGL2 unavailable in this browser — try recent Chrome/Edge/Firefox/Safari ({last_err})"
    ))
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

    // `?res=` QA override, parsed once; initial surface honours it too.
    let (res_scale, res_locked) = res_param();
    let (surface, device, queue, config, format) = acquire_gpu(&canvas, res_scale).await?;

    let mut world = crate::world::World::load_default();
    let mut scenery =
        crate::scenery_render::SceneryRenderer::new(&device, &queue, format, &mut world);
    let world_ref: &'static crate::world::World = Box::leak(Box::new(world));
    let mut terrain =
        crate::terrain_render::TerrainRenderer::new(&device, &queue, format, world_ref);
    terrain.resize(&device, config.width, config.height);
    scenery.resize(&device, config.width, config.height);
    let mut aircraft = crate::aircraft_render::AircraftRenderer::new(&device, &queue, format);
    aircraft.set_world(world_ref);
    let suit_r = crate::suit_render::SuitRenderer::new(&device, &queue, format, world_ref);
    let cockpit_r = crate::cockpit_render::CockpitRenderer::new(&device, &queue, format);
    let mut flight = crate::flight::Flight::new(world_ref);
    flight.reset(Mode::Takeoff, 0, 0);
    let mut suit = crate::suit::SuitFlight::new(world_ref);
    suit.reset(Mode::Free, 3, 0);

    let prefs = crate::prefs::Prefs::load();
    let invert0 = prefs.invert;
    let mut audio = crate::audio::AudioEngine::new();
    audio.set_muted(!prefs.sound);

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
            cockpit_r,
            flight,
            suit,
            world: world_ref,
            prefs,
            audio,
            chase: crate::camera::ChaseCamera::new(),
            course: crate::course::Course::new(),
            flying: false,
            craft: 0,
            menu_mode: 0,
            field: 0,
            dialog: Dialog::None,
            cam_view: 0,
            brake_now: false,
            crashed_shown: false,
            finished_shown: false,
            suit_detail: 1,
            acc: 0.0,
            last_ms: 0.0,
            frames: 0,
            last_log_ms: 0.0,
            res_scale,
            res_locked,
            ready_sent: false,
            hud_sent_mode: false,
        });
    });
    install_qa_bridge();
    glue_set_invert(invert0);
    STATE.with(|s| {
        if let Some(st) = s.borrow_mut().as_mut() {
            st.apply_quality();
            let g = if st.prefs.gold { 0.7 } else { 0.0 };
            st.terrain.set_gold(g);
            st.scenery.set_gold(g);
            st.aircraft.set_gold(g);
            st.sync_settings_texts();
        }
    });

    // OS resize: recompute backing size at the *current* res_scale (via
    // apply_res_scale -> canvas_size(canvas, res_scale)) so adaptation and
    // window resizing never fight over the full-resolution size.
    let on_resize = Closure::wrap(Box::new(move || {
        STATE.with(|s| {
            if let Some(st) = s.borrow_mut().as_mut() {
                st.apply_res_scale();
            }
        });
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

#[cfg(test)]
mod res_tests {
    use super::*;

    #[test]
    fn backing_size_scales_and_floors() {
        assert_eq!(backing_size_for(1280.0, 720.0, 1.0, 1.0), (1280, 720));
        assert_eq!(backing_size_for(1280.0, 720.0, 1.0, 0.6), (768, 432));
        assert_eq!(backing_size_for(1280.0, 720.0, 2.0, 0.5), (1280, 720));
        assert_eq!(backing_size_for(0.0, 0.0, 1.0, 1.0), (1280, 720));
        assert_eq!(backing_size_for(320.0, 180.0, 1.0, 0.4), (320, 180));
    }

    #[test]
    fn stepped_scale_policy() {
        // Slow: -0.10 down to the 0.55 floor.
        assert_eq!(stepped_res_scale(1.0, 44.0, 0, false), 0.9);
        assert_eq!(stepped_res_scale(0.6, 20.0, 0, false), 0.55);
        assert_eq!(stepped_res_scale(0.55, 20.0, 0, false), 0.55);
        // Fast: +0.05 up, capped at 1.0.
        assert_eq!(stepped_res_scale(0.7, 58.0, 0, false), 0.75);
        assert_eq!(stepped_res_scale(0.98, 58.0, 0, false), 1.0);
        assert_eq!(stepped_res_scale(1.0, 58.0, 0, false), 1.0);
        // Middle band: unchanged.
        assert_eq!(stepped_res_scale(0.8, 50.0, 0, false), 0.8);
        // Locked and High quality never adapt.
        assert_eq!(stepped_res_scale(0.6, 10.0, 0, true), 0.6);
        assert_eq!(stepped_res_scale(1.0, 10.0, 2, false), 1.0);
        assert_eq!(stepped_res_scale(0.6, 60.0, 2, false), 0.6);
        // Economy (1) does adapt under this spec's gate.
        assert_eq!(stepped_res_scale(1.0, 44.0, 1, false), 0.9);
    }

    #[test]
    fn parse_res_search_clamps() {
        assert_eq!(parse_res_search("?qa&manual&res=0.6"), Some(0.6));
        assert_eq!(parse_res_search("?res=2"), Some(1.0));
        assert_eq!(parse_res_search("?res=0.1"), Some(0.4));
        assert_eq!(parse_res_search("?qa&manual"), None);
        assert_eq!(parse_res_search("?res=abc"), None);
        assert_eq!(parse_res_search(""), None);
    }
}
