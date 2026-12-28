//! DOM HUD port of TS `src/ui/hud.ts` + `src/ui/chart.ts` (radar part).
//!
//! All DOM/canvas work goes through `window.__skyflyHud` helpers (web/glue.js)
//! via `js_sys::Reflect`, falling back to direct DOM/canvas calls the same way.
//! Canvas drawing uses Reflect method calls instead of typed
//! `CanvasRenderingContext2d`: this crate's web-sys feature list does not
//! enable that type and Cargo.toml is out of scope for this file. The calls
//! made (fillRect/fillText/arc/path/transforms) are the identical canvas ops.
//!
//! Native builds are a no-op: every public entry returns immediately off-wasm,
//! but all code still type-checks under `cargo check` on the host target.
//!
//! Known approximations vs TS (no camera is available to this module):
//! - `#bearing` is placed from the relative bearing angle (edge-clamped)
//!   instead of projecting the target through the camera; the arrow rotates
//!   by that same relative angle.
//! - `#glidepoint` maps the ballistic touchdown offset into heading-frame
//!   along/cross-track fractions and positions the ellipse by percentage
//!   instead of a camera projection (size/opacity formulas mirror TS).
//! - Radar is a north-up player-centred +/-4000 m window sampled from the
//!   heightfield (96x96 cells), instead of TS's pre-rendered 1024px chart
//!   image rotated by heading. Player triangle rotates by heading.
//! - TS auto-generated warning notices (stall, pull-up, ...) are not driven
//!   here; the integrator owns `#notice` via [`notice`]/[`clear_notice`].

use std::cell::{Cell, RefCell};

use wasm_bindgen::{JsCast, JsValue};

use crate::course::{stamp as course_stamp, GATES};
use crate::flight::{Mode, DEG};
use crate::math::{clamp, clamp01, round_half_up, smooth, wrap_angle};
use crate::world::{grid_index, wrap, World, CELL, HALF, STRIPS};

const TAPE_MS: f64 = 28.0; // ~35 Hz, like TS nextTape
const RADAR_MS: f64 = 100.0;
const RADAR_EXTENT: f64 = 4000.0;
const RADAR_CELLS: usize = 96;
const RADAR_SIZE: f64 = 384.0;

thread_local! {
    static LAST_RADAR_MS: Cell<f64> = const { Cell::new(-1.0e9) };
    static LAST_TAPE_MS: Cell<f64> = const { Cell::new(-1.0e9) };
    static LAST_STAB: Cell<i32> = const { Cell::new(-1) };
    static LAST_RUSH: RefCell<String> = const { RefCell::new(String::new()) };
    static LAST_RING: RefCell<String> = const { RefCell::new(String::new()) };
}

fn wasm_only() -> bool {
    cfg!(target_arch = "wasm32")
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct HudOpts {
    pub metric: bool,
    pub course_index: Option<usize>,
    pub course_time: f64,
    pub course_best: Option<f64>,
    pub course_finished: bool,
}

impl HudOpts {
    pub fn new(metric: bool) -> Self {
        HudOpts {
            metric,
            course_index: None,
            course_time: 0.0,
            course_best: None,
            course_finished: false,
        }
    }
}

impl Default for HudOpts {
    fn default() -> Self {
        HudOpts::new(false)
    }
}

pub fn update_aircraft(f: &crate::flight::Flight<'_>, w: &crate::world::World, o: &HudOpts) {
    if !wasm_only() {
        return;
    }
    let snap = Snap {
        x: f.pos.x,
        z: f.pos.z,
        vx: f.vel.x,
        vy: f.vel.y,
        vz: f.vel.z,
        speed: f.speed,
        heading: f.heading(),
        agl: f.agl,
        mode: f.mode,
        field: f.field,
    };
    write_primary(&snap, o, f.pos.y);
    set_body_suit(false);
    // Throttle + burner badge, fill bar.
    let thr = clamp01(f.throttle);
    hud_set_text(
        "throttle",
        &format!(
            "{}%{}",
            round_half_up(thr * 100.0) as i64,
            if f.burner > 0.5 { " AB" } else { "" }
        ),
    );
    set_fill("powerFill", thr);
    hud_hide("suitBoost");
    hud_hide("stabChip");
    // G-load: prefer the integrator's load, else 1/cos(bank) (capped).
    let g = aircraft_g(f.load, f.bank, f.ground);
    hud_set_text("gload", &fmt_g(g));
    hud_show("gload");
    // Aircraft primary altimeter is MSL (pos.y); sub-readout shows AGL.
    hud_set_text("altMsl", &format!("AGL {}", fmt_alt(f.agl, o.metric)));
    hud_show("altMsl");
    clear_sinkwarn();
    // Slow-speed glide hint on approach.
    let slow = !f.ground && f.speed < f.stall_limit() * 1.25;
    write_glide_hint(if slow { "▲ faster" } else { "" });
    let show_glide = snap.mode == Mode::Approach
        && !f.ground
        && f.crash.is_empty()
        && snap.speed > 15.0
        && snap.agl > 3.0
        && snap.agl < 500.0;
    write_glidepoint(&snap, show_glide);
    // Rush: speed factor plus hard-turn / braking warmth, quantised to 0.1.
    let rush = quantise01(
        (f.speed - 65.0) / 230.0
            + 0.25 * smooth(0.7, 1.3, f.bank.abs())
            + 0.20 * clamp01(f.brake),
    );
    set_rush(rush, 0.0, false);
    write_nav(&snap, w, o);
}

pub fn update_suit(s: &crate::suit::SuitFlight<'_>, w: &crate::world::World, o: &HudOpts) {
    if !wasm_only() {
        return;
    }
    let t = &s.suit;
    let snap = Snap {
        x: s.pos.x,
        z: s.pos.z,
        vx: s.vel.x,
        vy: s.vel.y,
        vz: s.vel.z,
        speed: s.speed,
        heading: s.heading(),
        agl: s.agl,
        mode: s.mode,
        field: s.field,
    };
    // Suit primary altitude is AGL (TS); MSL sits in #altMsl.
    write_primary(&snap, o, s.agl.max(0.0));
    set_body_suit(true);
    let thrust = clamp01(t.thrust);
    hud_set_text(
        "throttle",
        &format!("{}%", round_half_up(thrust * 100.0) as i64),
    );
    set_fill("powerFill", thrust);
    let charge = clamp01(t.charge);
    hud_set_text(
        "boost",
        &format!("{}%", round_half_up(charge * 100.0) as i64),
    );
    set_fill("boostFill", charge);
    hud_show("suitBoost");
    if let Some(el) = el_by_id("suitBoost") {
        class_toggle(el.as_ref(), "on", t.boosting);
    }
    // Stabilizer chip: ON / OFF / RECOVER, styled via .off/.rec classes.
    let (stab_text, stab_code) = if !t.stabilizer {
        ("OFF", 0)
    } else if t.stabilizer_recovering {
        ("RECOVER", 2)
    } else {
        ("ON", 1)
    };
    hud_show("stabChip");
    let changed = LAST_STAB.with(|c| {
        let prev = c.get();
        c.set(stab_code);
        prev != stab_code
    });
    if changed {
        if let Some(chip) = el_by_id("stabChip") {
            class_toggle(chip.as_ref(), "off", stab_code == 0);
            class_toggle(chip.as_ref(), "rec", stab_code == 2);
            if let Ok(Some(b)) = chip.query_selector("b") {
                set_el_text(b.as_ref(), stab_text);
            }
        }
        if let Some(btn) = el_by_id("stab") {
            class_toggle(btn.as_ref(), "off", stab_code == 0);
            class_toggle(btn.as_ref(), "rec", stab_code == 2);
            let _ = invoke(
                btn.as_ref(),
                "setAttribute",
                &[
                    JsValue::from_str("aria-pressed"),
                    JsValue::from_str(if stab_code == 0 { "false" } else { "true" }),
                ],
            );
        }
    }
    hud_set_text("gload", &fmt_g(t.g_load));
    hud_show("gload");
    hud_set_text(
        "altMsl",
        &format!("MSL {}", fmt_alt(s.pos.y, o.metric)),
    );
    hud_show("altMsl");
    // Sink-rate warning on the altitude readout (TS parity).
    if let Some(el) = el_by_id("alt") {
        class_toggle(
            el.as_ref(),
            "sinkwarn",
            s.agl < 30.0 && s.vel.y < -(0.5 + s.agl * 0.5),
        );
    }
    // Best-glide chevron next to airspeed.
    let glide_text = if t.gliding {
        if s.speed < 26.0 {
            "▲ slower"
        } else if s.speed > 58.0 {
            "▼ faster"
        } else {
            ""
        }
    } else {
        ""
    };
    write_glide_hint(glide_text);
    let show_glide = (t.gliding || t.idle)
        && !s.ground
        && s.crash.is_empty()
        && snap.speed > 15.0
        && snap.agl > 3.0
        && snap.agl < 500.0;
    write_glidepoint(&snap, show_glide);
    // Speed rush drives visor spokes + whole-frame warm grade (TS formula).
    let rush = quantise01(
        (s.speed - 65.0) / 230.0
            + if t.boosting && s.speed > 30.0 { 0.2 } else { 0.0 }
            + 0.15 * smooth(0.85, 1.05, t.mach),
    );
    let ring = clamp01(smooth(0.8, 1.05, t.mach));
    set_rush(rush, ring, t.boosting);
    write_nav(&snap, w, o);
}

pub fn notice(msg: &str, danger: bool, ms: f64) {
    if !wasm_only() {
        return;
    }
    if let Some(hud) = hud_obj() {
        if invoke(
            &hud,
            "notice",
            &[
                JsValue::from_str(msg),
                JsValue::from_bool(danger),
                JsValue::from_f64(ms),
            ],
        )
        .is_some()
        {
            return;
        }
    }
    if let Some(el) = el_by_id("notice") {
        set_el_text(el.as_ref(), msg);
        class_toggle(el.as_ref(), "danger", danger);
        let _ = js_sys::Reflect::set(el.as_ref(), &JsValue::from_str("hidden"), &JsValue::from_bool(false));
    }
}

pub fn clear_notice() {
    if !wasm_only() {
        return;
    }
    if let Some(hud) = hud_obj() {
        if invoke(&hud, "clearNotice", &[]).is_some() {
            return;
        }
    }
    hud_hide("notice");
}

pub fn hint(text: &str) {
    if !wasm_only() {
        return;
    }
    if let Some(hud) = hud_obj() {
        if invoke(&hud, "hint", &[JsValue::from_str(text)]).is_some() {
            return;
        }
    }
    if let Some(el) = el_by_id("hint") {
        set_el_text(el.as_ref(), text);
        let _ = js_sys::Reflect::set(
            el.as_ref(),
            &JsValue::from_str("hidden"),
            &JsValue::from_bool(text.is_empty()),
        );
    }
}

pub fn set_var(name: &str, value: &str) {
    if !wasm_only() {
        return;
    }
    if let Some(hud) = hud_obj() {
        if invoke(
            &hud,
            "setVar",
            &[JsValue::from_str(name), JsValue::from_str(value)],
        )
        .is_some()
        {
            return;
        }
    }
    // Fallback: set on <html> and mirror to #flight/#visor (glue does both).
    if let Some(doc) = web_sys::window().and_then(|w| w.document()) {
        if let Some(root) = doc.document_element() {
            style_custom_set(root.as_ref(), name, value);
        }
    }
    for id in ["flight", "visor"] {
        if let Some(el) = el_by_id(id) {
            style_custom_set(el.as_ref(), name, value);
        }
    }
}

// ---------------------------------------------------------------------------
// Pure helpers (native-testable)
// ---------------------------------------------------------------------------

fn fmt_speed(ms: f64, metric: bool) -> String {
    format!("{}", round_half_up(ms * if metric { 3.6 } else { 1.94384 }) as i64)
}

fn fmt_alt(m: f64, metric: bool) -> String {
    let v = round_half_up(m * if metric { 1.0 } else { 3.28084 }) as i64;
    group_thousands(v)
}

fn group_thousands(mut v: i64) -> String {
    if v == 0 {
        return "0".to_string();
    }
    let neg = v < 0;
    if neg {
        v = -v;
    }
    let digits = v.to_string();
    let bytes = digits.as_bytes();
    let mut out = String::new();
    for (i, &b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(b as char);
    }
    if neg {
        format!("-{out}")
    } else {
        out
    }
}

fn fmt_vsi(mps: f64, metric: bool) -> String {
    if metric {
        let v = round_half_up(mps * 10.0) / 10.0;
        if v == v.trunc() {
            format!("{}{} M/S", if v > 0.0 { "+" } else { "" }, v as i64)
        } else {
            format!("{}{:.1} M/S", if v > 0.0 { "+" } else { "" }, v)
        }
    } else {
        let v = (round_half_up(mps * 19.685) * 10.0) as i64;
        format!("{}{} FPM", if v > 0 { "+" } else { "" }, v)
    }
}

fn heading_code(deg: f64) -> String {
    let n = round_half_up(deg).rem_euclid(360.0) as i64;
    format!("{:03}", if n == 0 { 360 } else { n })
}

fn fmt_heading_deg(deg: f64) -> String {
    format!("{}°", heading_code(deg))
}

fn dist_text(d: f64) -> String {
    if d >= 1000.0 {
        format!("{:.1} km", d / 1000.0)
    } else {
        format!("{} m", round_half_up(d) as i64)
    }
}

fn fmt_g(g: f64) -> String {
    format!("{}{:.1} G", if g < 0.0 { "" } else { "+" }, g)
}

fn quantise01(x: f64) -> f64 {
    round_half_up(clamp01(x) * 10.0) / 10.0
}

fn aircraft_g(load: f64, bank: f64, ground: bool) -> f64 {
    if load.is_finite() && load != 0.0 {
        clamp(load, -2.0, 8.0)
    } else if ground {
        0.0
    } else {
        clamp(1.0 / bank.cos().max(0.16), -2.0, 6.0)
    }
}

/// Ballistic touchdown offset (TS suit glidepoint math).
fn ballistic_offset(vx: f64, vy: f64, vz: f64, agl: f64) -> (f64, f64) {
    let mut dx = 0.0;
    let mut dz = 0.0;
    if vy < -1.0 {
        let t = agl / (-vy).max(1.5);
        dx = vx * t;
        dz = vz * t;
    } else {
        let hsp = vx.hypot(vz);
        if hsp > 0.01 {
            let k = (agl * 2.2) / hsp;
            dx = vx * k;
            dz = vz * k;
        }
    }
    (dx, dz)
}

fn stamp_text(t: f64) -> String {
    course_stamp(t)
}

// ---------------------------------------------------------------------------
// Snapshot + shared writers
// ---------------------------------------------------------------------------

struct Snap {
    x: f64,
    z: f64,
    vx: f64,
    vy: f64,
    vz: f64,
    speed: f64,
    heading: f64,
    agl: f64,
    mode: Mode,
    field: usize,
}

impl Snap {
    fn dist_to(&self, tx: f64, tz: f64) -> f64 {
        wrap(tx - self.x).hypot(wrap(tz - self.z))
    }
    fn bearing_to(&self, tx: f64, tz: f64) -> f64 {
        wrap(tx - self.x).atan2(-wrap(tz - self.z))
    }
    fn strip(&self) -> &'static crate::world::Strip {
        STRIPS.get(self.field).unwrap_or(&STRIPS[0])
    }
}

fn write_primary(s: &Snap, o: &HudOpts, alt_primary: f64) {
    hud_set_text("speed", &fmt_speed(s.speed, o.metric));
    hud_set_text("spdUnit", if o.metric { "KM/H" } else { "KT" });
    hud_set_text("alt", &fmt_alt(alt_primary, o.metric));
    hud_set_text("altUnit", if o.metric { "M" } else { "FT" });
    hud_set_text("vsi", &fmt_vsi(s.vy, o.metric));
    write_heading_tape(s);
}

fn write_heading_tape(s: &Snap) {
    let now = now_ms();
    let due = LAST_TAPE_MS.with(|c| {
        let prev = c.get();
        if now - prev >= TAPE_MS {
            c.set(now);
            true
        } else {
            false
        }
    });
    if !due {
        return;
    }
    let deg = s.heading / DEG;
    hud_set_text("heading", &fmt_heading_deg(deg));
    // Prefer the glue tape renderer (identical TS drawing); fall back to canvas.
    if let Some(hud) = hud_obj() {
        if invoke(&hud, "headingTape", &[JsValue::from_f64(deg)]).is_some() {
            return;
        }
    }
    if let Some(ctx) = canvas_ctx("tape") {
        draw_tape(&ctx, deg);
    }
}

fn write_nav(s: &Snap, w: &World, o: &HudOpts) {
    write_objective(s, o);
    write_bearing(s, o);
    draw_radar(w, s, o);
}

fn course_finished(o: &HudOpts) -> bool {
    o.course_finished || matches!(o.course_index, Some(i) if i >= GATES.len())
}

fn best_suffix(o: &HudOpts) -> String {
    match o.course_best {
        Some(b) => format!(" · Best {}", stamp_text(b)),
        None => String::new(),
    }
}

fn write_objective(s: &Snap, o: &HudOpts) {
    if course_finished(o) {
        hud_set_text("modeBadge", "Channel Run");
        hud_set_html(
            "status",
            &format!(
                "Finished<small>{}{}</small>",
                stamp_text(o.course_time),
                best_suffix(o)
            ),
        );
        hud_show("objective");
        return;
    }
    if let Some(idx) = o.course_index {
        if idx < GATES.len() {
            hud_set_text("modeBadge", "Channel Run");
            hud_set_html(
                "status",
                &format!(
                    "{:02} / {}<small>{}{}</small>",
                    idx + 1,
                    GATES.len(),
                    stamp_text(o.course_time),
                    best_suffix(o)
                ),
            );
            hud_show("objective");
            return;
        }
    }
    if s.mode == Mode::Approach {
        let strip = s.strip();
        hud_set_text(
            "modeBadge",
            &format!("{} · RWY {:02}", strip.name, strip.number),
        );
        hud_set_text(
            "status",
            &format!(
                "{} · {} {} AGL",
                dist_text(s.dist_to(strip.x, strip.z)),
                fmt_alt(s.agl, o.metric),
                if o.metric { "m" } else { "ft" }
            ),
        );
        hud_show("objective");
        return;
    }
    hud_hide("objective");
}

fn write_bearing(s: &Snap, o: &HudOpts) {
    let Some(el) = el_by_id("bearing") else {
        return;
    };
    // Resolve target: next gate in a course, else nearest strip on approach.
    let (tx, tz, label, hide_dist): (f64, f64, String, f64) = if !course_finished(o) {
        if let Some(idx) = o.course_index {
            match GATES.get(idx) {
                Some(g) => (
                    g.pos.x,
                    g.pos.z,
                    format!("G{} · {}", idx + 1, dist_text(s.dist_to(g.pos.x, g.pos.z))),
                    g.r * 0.9,
                ),
                None => {
                    hud_hide("bearing");
                    return;
                }
            }
        } else if s.mode == Mode::Approach {
            let mut best: Option<&crate::world::Strip> = None;
            let mut best_d = f64::INFINITY;
            for strip in STRIPS.iter() {
                let d = s.dist_to(strip.x, strip.z);
                if d < best_d {
                    best_d = d;
                    best = Some(strip);
                }
            }
            match best {
                Some(strip) => (
                    strip.x,
                    strip.z,
                    format!("{} · {}", strip.name, dist_text(best_d)),
                    185.0,
                ),
                None => {
                    hud_hide("bearing");
                    return;
                }
            }
        } else {
            hud_hide("bearing");
            return;
        }
    } else {
        hud_hide("bearing");
        return;
    };
    let dist = s.dist_to(tx, tz);
    if dist < hide_dist {
        hud_hide("bearing");
        return;
    }
    let rel = wrap_angle(s.bearing_to(tx, tz) - s.heading);
    hud_show("bearing");
    if let Ok(Some(span)) = el.query_selector("span") {
        set_el_text(span.as_ref(), &label);
    }
    // No camera projection available: place from relative bearing, clamped
    // to the central band (front) or the nearest screen edge (behind/side).
    let (px, py) = if rel.cos() > 0.35 {
        let t = clamp(rel.tan(), -1.2, 1.2);
        (50.0 + t / 1.2 * 42.0, 44.0 - rel.abs() * 8.0)
    } else if rel > 0.0 {
        (92.0, 44.0)
    } else {
        (8.0, 44.0)
    };
    style_set_el(el.as_ref(), "left", &format!("{px:.1}%"));
    style_set_el(el.as_ref(), "top", &format!("{py:.1}%"));
    if let Ok(Some(arrow)) = el.query_selector("i") {
        style_set_el(arrow.as_ref(), "transform", &format!("rotate({rel:.3}rad)"));
    }
}

fn write_glidepoint(s: &Snap, show: bool) {
    let Some(el) = el_by_id("glidepoint") else {
        return;
    };
    if !show {
        hud_hide("glidepoint");
        return;
    }
    let (mut dx, mut dz) = ballistic_offset(s.vx, s.vy, s.vz, s.agl);
    let mut dist = dx.hypot(dz);
    if dist < 0.01 {
        hud_hide("glidepoint");
        return;
    }
    if dist > 1500.0 {
        let k = 1500.0 / dist;
        dx *= k;
        dz *= k;
        dist = 1500.0;
    }
    // Heading-frame screenspace approximation (see module docs): cross-track
    // error moves the ellipse sideways, along-track range moves it up-screen.
    let (sh, ch) = s.heading.sin_cos();
    let along = dx * sh + dz * (-ch);
    let cross = dx * ch + dz * sh;
    let px = 50.0 + clamp(cross / 400.0, -1.0, 1.0) * 38.0;
    let py = 66.0 - clamp(along / 1500.0, 0.0, 1.0) * 28.0;
    let size = clamp(64.0 - (dist / 1500.0) * 46.0, 18.0, 64.0);
    let opacity = clamp(
        0.95 * (1.0 - (dist / 1500.0) * 0.5) * (1.0 - (s.agl / 500.0) * 0.35),
        0.25,
        0.95,
    );
    style_set_el(el.as_ref(), "left", &format!("{px:.1}%"));
    style_set_el(el.as_ref(), "top", &format!("{py:.1}%"));
    style_set_el(el.as_ref(), "width", &format!("{size:.0}px"));
    style_set_el(el.as_ref(), "height", &format!("{size:.0}px"));
    style_set_el(el.as_ref(), "opacity", &format!("{opacity:.2}"));
    hud_show("glidepoint");
}

fn write_glide_hint(text: &str) {
    hud_set_text("glideHint", text);
    if text.is_empty() {
        hud_hide("glideHint");
    } else {
        hud_show("glideHint");
    }
}

fn set_rush(rush01: f64, ring01: f64, boosting: bool) {
    let rush_s = format!("{:.1}", rush01);
    let changed = LAST_RUSH.with(|c| {
        let mut b = c.borrow_mut();
        if *b == rush_s {
            false
        } else {
            *b = rush_s.clone();
            true
        }
    });
    if changed {
        set_var("--rush", &rush_s);
    }
    let ring_s = format!("{:.2}", clamp01(ring01));
    let ring_changed = LAST_RING.with(|c| {
        let mut b = c.borrow_mut();
        if *b == ring_s {
            false
        } else {
            *b = ring_s.clone();
            true
        }
    });
    if ring_changed {
        set_var("--ring", &ring_s);
    }
    if let Some(el) = el_by_id("visor") {
        class_toggle(el.as_ref(), "rushOn", rush01 > 0.06);
        class_toggle(el.as_ref(), "boostOn", boosting);
    }
}

fn set_body_suit(on: bool) {
    if let Some(doc) = web_sys::window().and_then(|w| w.document()) {
        if let Some(body) = doc.body() {
            class_toggle(body.as_ref(), "suit", on);
        }
    }
}

fn clear_sinkwarn() {
    if let Some(el) = el_by_id("alt") {
        class_toggle(el.as_ref(), "sinkwarn", false);
    }
}

fn set_fill(id: &str, frac: f64) {
    if let Some(el) = el_by_id(id) {
        style_set_el(
            el.as_ref(),
            "transform",
            &format!("scaleX({:.3})", clamp01(frac)),
        );
    }
}

// ---------------------------------------------------------------------------
// Radar: player-centred heightfield window, north-up, triangle by heading
// ---------------------------------------------------------------------------

fn sample_height(w: &World, x: f64, z: f64) -> f64 {
    // Nearest heightfield vertex (CELL grid), torus-wrapped via grid_index.
    let i = ((wrap(x) + HALF) / CELL).floor() as i64;
    let j = ((wrap(z) + HALF) / CELL).floor() as i64;
    w.heights[grid_index(i, j)] as f64
}

fn radar_color(h: f64, next_h: f64) -> String {
    let (mut r, mut g, mut b);
    if h <= 0.0 {
        let d = clamp(1.0 + h / 104.0, 0.0, 1.0);
        r = 24.0 + 21.0 * d;
        g = 68.0 + 72.0 * d;
        b = 95.0 + 53.0 * d;
    } else {
        let p = clamp(h / 1570.0, 0.0, 1.0);
        if h < 8.0 {
            r = 233.0;
            g = 218.0;
            b = 174.0;
        } else {
            r = 106.0 + p * 117.0;
            g = 162.0 + p * 52.0;
            b = 111.0 + p * 99.0;
        }
        // Contour darkening, mirroring chart.ts.
        if p > 0.15 && (h / 140.0).floor() != (next_h / 140.0).floor() {
            r *= 0.84;
            g *= 0.84;
            b *= 0.84;
        }
    }
    format!(
        "rgb({},{},{})",
        clamp(r, 0.0, 255.0) as i64,
        clamp(g, 0.0, 255.0) as i64,
        clamp(b, 0.0, 255.0) as i64
    )
}

fn draw_radar(w: &World, s: &Snap, o: &HudOpts) {
    let now = now_ms();
    let due = LAST_RADAR_MS.with(|c| {
        let prev = c.get();
        if now - prev >= RADAR_MS {
            c.set(now);
            true
        } else {
            false
        }
    });
    if !due {
        return;
    }
    let Some(ctx) = canvas_ctx("radar") else {
        return;
    };
    let cells = RADAR_CELLS as f64;
    let step = (2.0 * RADAR_EXTENT) / cells;
    let px = RADAR_SIZE / cells;
    let to_px = |d: f64| RADAR_SIZE / 2.0 + d / (2.0 * RADAR_EXTENT) * RADAR_SIZE;
    // Terrain cells.
    for iy in 0..RADAR_CELLS {
        let wz = s.z - RADAR_EXTENT + (iy as f64 + 0.5) * step;
        for ix in 0..RADAR_CELLS {
            let wx = s.x - RADAR_EXTENT + (ix as f64 + 0.5) * step;
            let h = sample_height(w, wx, wz);
            let next_h = if h > 0.0 {
                sample_height(w, wx + CELL, wz)
            } else {
                h
            };
            ctx_set_str(&ctx, "fillStyle", &radar_color(h, next_h));
            let _ = rect(&ctx, ix as f64 * px, iy as f64 * px, px + 0.5, px + 0.5);
        }
    }
    // Range ring.
    ctx_set_str(&ctx, "strokeStyle", "#ffffff2e");
    ctx_set_f64(&ctx, "lineWidth", 1.5);
    let _ = invoke(&ctx, "beginPath", &[]);
    let _ = invoke(
        &ctx,
        "arc",
        &[
            JsValue::from_f64(192.0),
            JsValue::from_f64(192.0),
            JsValue::from_f64(128.0),
            JsValue::from_f64(0.0),
            JsValue::from_f64(std::f64::consts::TAU),
        ],
    );
    let _ = invoke(&ctx, "stroke", &[]);
    // Course gates: faint dots, next gate a gold ring (edge-clamped if far).
    if o.course_index.is_some() || course_finished(o) {
        for (i, g) in GATES.iter().enumerate() {
            let dx = wrap(g.pos.x - s.x);
            let dz = wrap(g.pos.z - s.z);
            let is_next = o.course_index == Some(i) && !course_finished(o);
            if dx.abs() <= RADAR_EXTENT && dz.abs() <= RADAR_EXTENT {
                if is_next {
                    ctx_set_str(&ctx, "strokeStyle", "#ffbb2e");
                    ctx_set_f64(&ctx, "lineWidth", 3.0);
                    let _ = invoke(&ctx, "beginPath", &[]);
                    let _ = invoke(
                        &ctx,
                        "arc",
                        &[
                            JsValue::from_f64(to_px(dx)),
                            JsValue::from_f64(to_px(dz)),
                            JsValue::from_f64(9.0),
                            JsValue::from_f64(0.0),
                            JsValue::from_f64(std::f64::consts::TAU),
                        ],
                    );
                    let _ = invoke(&ctx, "stroke", &[]);
                } else {
                    ctx_set_str(&ctx, "fillStyle", "#fff8db");
                    let _ = invoke(&ctx, "beginPath", &[]);
                    let _ = invoke(
                        &ctx,
                        "arc",
                        &[
                            JsValue::from_f64(to_px(dx)),
                            JsValue::from_f64(to_px(dz)),
                            JsValue::from_f64(2.5),
                            JsValue::from_f64(0.0),
                            JsValue::from_f64(std::f64::consts::TAU),
                        ],
                    );
                    let _ = invoke(&ctx, "fill", &[]);
                }
            } else if is_next {
                // Clamp an out-of-window next gate to the rim, TS pin-style.
                let len = dx.hypot(dz).max(1.0);
                let k = (RADAR_EXTENT - 120.0) / len;
                let cx = dx * k;
                let cz = dz * k;
                ctx_set_str(&ctx, "strokeStyle", "#ffbb2e");
                ctx_set_f64(&ctx, "lineWidth", 3.0);
                let _ = invoke(&ctx, "beginPath", &[]);
                let _ = invoke(
                    &ctx,
                    "arc",
                    &[
                        JsValue::from_f64(to_px(cx)),
                        JsValue::from_f64(to_px(cz)),
                        JsValue::from_f64(9.0),
                        JsValue::from_f64(0.0),
                        JsValue::from_f64(std::f64::consts::TAU),
                    ],
                );
                let _ = invoke(&ctx, "stroke", &[]);
            }
        }
    }
    // Strip markers: dot + initial letter.
    ctx_set_str(&ctx, "font", "700 19px Outfit");
    ctx_set_str(&ctx, "textAlign", "center");
    for strip in STRIPS.iter() {
        let dx = wrap(strip.x - s.x);
        let dz = wrap(strip.z - s.z);
        if dx.abs() > RADAR_EXTENT || dz.abs() > RADAR_EXTENT {
            continue;
        }
        let (cx, cy) = (to_px(dx), to_px(dz));
        ctx_set_str(&ctx, "fillStyle", "#fffcdf");
        ctx_set_str(&ctx, "strokeStyle", "#122c41");
        ctx_set_f64(&ctx, "lineWidth", 2.0);
        let _ = invoke(&ctx, "beginPath", &[]);
        let _ = invoke(
            &ctx,
            "arc",
            &[
                JsValue::from_f64(cx),
                JsValue::from_f64(cy),
                JsValue::from_f64(6.0),
                JsValue::from_f64(0.0),
                JsValue::from_f64(std::f64::consts::TAU),
            ],
        );
        let _ = invoke(&ctx, "fill", &[]);
        let _ = invoke(&ctx, "stroke", &[]);
        let initial: String = strip.name.chars().take(1).collect();
        ctx_set_str(&ctx, "fillStyle", "#fff8cf");
        let _ = invoke(
            &ctx,
            "fillText",
            &[
                JsValue::from_str(&initial),
                JsValue::from_f64(cx),
                JsValue::from_f64(cy - 12.0),
            ],
        );
    }
    // Player triangle, rotated by heading (north-up map).
    let _ = invoke(&ctx, "save", &[]);
    let _ = invoke(&ctx, "translate", &[JsValue::from_f64(192.0), JsValue::from_f64(192.0)]);
    let _ = invoke(&ctx, "rotate", &[JsValue::from_f64(s.heading)]);
    ctx_set_str(&ctx, "fillStyle", "#ffd357");
    ctx_set_str(&ctx, "strokeStyle", "#172b41");
    ctx_set_f64(&ctx, "lineWidth", 3.7);
    let _ = invoke(&ctx, "beginPath", &[]);
    let _ = invoke(&ctx, "moveTo", &[JsValue::from_f64(0.0), JsValue::from_f64(-29.0)]);
    let _ = invoke(&ctx, "lineTo", &[JsValue::from_f64(18.27), JsValue::from_f64(22.33)]);
    let _ = invoke(&ctx, "lineTo", &[JsValue::from_f64(0.0), JsValue::from_f64(13.34)]);
    let _ = invoke(&ctx, "lineTo", &[JsValue::from_f64(-18.27), JsValue::from_f64(22.33)]);
    let _ = invoke(&ctx, "closePath", &[]);
    let _ = invoke(&ctx, "fill", &[]);
    let _ = invoke(&ctx, "stroke", &[]);
    let _ = invoke(&ctx, "restore", &[]);
}

// ---------------------------------------------------------------------------
// Compass tape fallback drawing (TS headingTape, via Reflect canvas calls)
// ---------------------------------------------------------------------------

fn draw_tape(ctx: &JsValue, angle: f64) {
    const DIRS: [&str; 8] = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    let _ = invoke(
        ctx,
        "clearRect",
        &[JsValue::from_f64(0.0), JsValue::from_f64(0.0), JsValue::from_f64(760.0), JsValue::from_f64(100.0)],
    );
    let _ = invoke(ctx, "save", &[]);
    ctx_set_str(ctx, "textAlign", "center");
    ctx_set_str(ctx, "font", "650 29px Outfit");
    ctx_set_str(ctx, "fillStyle", "#fffef7");
    ctx_set_str(ctx, "shadowColor", "#0e3044ab");
    ctx_set_f64(ctx, "shadowBlur", 5.0);
    ctx_set_f64(ctx, "shadowOffsetY", 2.0);
    let mut d = ((angle - 54.0) / 5.0).floor() * 5.0;
    while d <= angle + 54.0 {
        let x = 380.0 + (d - angle) * 7.3;
        let major = d.rem_euclid(15.0) == 0.0;
        if major {
            let mark = if d.rem_euclid(45.0) == 0.0 {
                DIRS[(d.rem_euclid(360.0) / 45.0) as usize]
                    .to_string()
            } else {
                heading_code(d)
            };
            let _ = invoke(
                ctx,
                "fillText",
                &[JsValue::from_str(&mark), JsValue::from_f64(x), JsValue::from_f64(34.0)],
            );
        }
        let _ = rect(ctx, x - 1.5, 48.0, 3.0, if major { 23.0 } else { 11.0 });
        d += 5.0;
    }
    let _ = invoke(ctx, "restore", &[]);
}

// ---------------------------------------------------------------------------
// DOM plumbing (glue helpers first, direct DOM fallback; all guarded)
// ---------------------------------------------------------------------------

fn hud_obj() -> Option<JsValue> {
    let win = web_sys::window()?;
    let hud = js_sys::Reflect::get(win.as_ref(), &JsValue::from_str("__skyflyHud")).ok()?;
    if hud.is_null() || hud.is_undefined() {
        None
    } else {
        Some(hud)
    }
}

fn invoke(obj: &JsValue, name: &str, args: &[JsValue]) -> Option<JsValue> {
    let f = js_sys::Reflect::get(obj, &JsValue::from_str(name)).ok()?;
    let fun = f.dyn_ref::<js_sys::Function>()?;
    let r = match args.len() {
        0 => fun.call0(obj),
        1 => fun.call1(obj, &args[0]),
        2 => fun.call2(obj, &args[0], &args[1]),
        3 => fun.call3(obj, &args[0], &args[1], &args[2]),
        4 => fun.call4(obj, &args[0], &args[1], &args[2], &args[3]),
        _ => return None,
    };
    r.ok()
}

fn el_by_id(id: &str) -> Option<web_sys::Element> {
    let doc = web_sys::window()?.document()?;
    doc.get_element_by_id(id)
}

fn hud_set_text(id: &str, v: &str) {
    if let Some(hud) = hud_obj() {
        if invoke(&hud, "setText", &[JsValue::from_str(id), JsValue::from_str(v)]).is_some() {
            return;
        }
    }
    if let Some(el) = el_by_id(id) {
        set_el_text(el.as_ref(), v);
    }
}

fn hud_set_html(id: &str, v: &str) {
    if let Some(hud) = hud_obj() {
        if invoke(&hud, "setHTML", &[JsValue::from_str(id), JsValue::from_str(v)]).is_some() {
            return;
        }
    }
    if let Some(el) = el_by_id(id) {
        let cur = js_sys::Reflect::get(el.as_ref(), &JsValue::from_str("innerHTML"))
            .ok()
            .and_then(|x| x.as_string());
        if cur.as_deref() != Some(v) {
            let _ = js_sys::Reflect::set(
                el.as_ref(),
                &JsValue::from_str("innerHTML"),
                &JsValue::from_str(v),
            );
        }
    }
}

fn hud_show(id: &str) {
    if let Some(hud) = hud_obj() {
        if invoke(&hud, "show", &[JsValue::from_str(id)]).is_some() {
            return;
        }
    }
    set_el_hidden(id, false);
}

fn hud_hide(id: &str) {
    if let Some(hud) = hud_obj() {
        if invoke(&hud, "hide", &[JsValue::from_str(id)]).is_some() {
            return;
        }
    }
    set_el_hidden(id, true);
}

fn set_el_hidden(id: &str, hidden: bool) {
    if let Some(el) = el_by_id(id) {
        let _ = js_sys::Reflect::set(
            el.as_ref(),
            &JsValue::from_str("hidden"),
            &JsValue::from_bool(hidden),
        );
    }
}

fn set_el_text(el: &JsValue, v: &str) {
    let cur = js_sys::Reflect::get(el, &JsValue::from_str("textContent"))
        .ok()
        .and_then(|x| x.as_string());
    if cur.as_deref() != Some(v) {
        let _ = js_sys::Reflect::set(el, &JsValue::from_str("textContent"), &JsValue::from_str(v));
    }
}

fn style_set_el(el: &JsValue, prop: &str, val: &str) {
    if let Ok(style) = js_sys::Reflect::get(el, &JsValue::from_str("style")) {
        let _ = js_sys::Reflect::set(&style, &JsValue::from_str(prop), &JsValue::from_str(val));
    }
}

fn style_custom_set(el: &JsValue, name: &str, val: &str) {
    if let Ok(style) = js_sys::Reflect::get(el, &JsValue::from_str("style")) {
        let _ = invoke(
            &style,
            "setProperty",
            &[JsValue::from_str(name), JsValue::from_str(val)],
        );
    }
}

fn class_toggle(el: &JsValue, cls: &str, force: bool) {
    if let Ok(list) = js_sys::Reflect::get(el, &JsValue::from_str("classList")) {
        let _ = invoke(
            &list,
            "toggle",
            &[JsValue::from_str(cls), JsValue::from_bool(force)],
        );
    }
}

fn canvas_ctx(id: &str) -> Option<JsValue> {
    let el = el_by_id(id)?;
    let ctx = invoke(el.as_ref(), "getContext", &[JsValue::from_str("2d")])?;
    if ctx.is_null() || ctx.is_undefined() {
        None
    } else {
        Some(ctx)
    }
}

fn ctx_set_str(ctx: &JsValue, prop: &str, val: &str) {
    let _ = js_sys::Reflect::set(ctx, &JsValue::from_str(prop), &JsValue::from_str(val));
}

fn ctx_set_f64(ctx: &JsValue, prop: &str, val: f64) {
    let _ = js_sys::Reflect::set(ctx, &JsValue::from_str(prop), &JsValue::from_f64(val));
}

fn rect(ctx: &JsValue, x: f64, y: f64, w: f64, h: f64) -> Option<JsValue> {
    invoke(
        ctx,
        "fillRect",
        &[
            JsValue::from_f64(x),
            JsValue::from_f64(y),
            JsValue::from_f64(w),
            JsValue::from_f64(h),
        ],
    )
}

fn now_ms() -> f64 {
    web_sys::window()
        .and_then(|w| w.performance())
        .map(|p| p.now())
        .unwrap_or(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_match_glue() {
        assert_eq!(fmt_speed(51.4444, false), "100");
        assert_eq!(fmt_speed(51.4444, true), "185");
        assert_eq!(fmt_alt(1000.0, false), "3,281");
        assert_eq!(fmt_alt(1000.0, true), "1,000");
        assert_eq!(fmt_vsi(5.08, false), "+1000 FPM");
        assert_eq!(fmt_vsi(-2.54, false), "-500 FPM");
        assert_eq!(fmt_vsi(2.5, true), "+2.5 M/S");
        assert_eq!(fmt_vsi(3.0, true), "+3 M/S");
        assert_eq!(heading_code(0.0), "360");
        assert_eq!(heading_code(359.6), "360");
        assert_eq!(heading_code(90.0), "090");
        assert_eq!(heading_code(-10.0), "350");
        assert_eq!(fmt_heading_deg(45.0), "045°");
        assert_eq!(dist_text(950.0), "950 m");
        assert_eq!(dist_text(1500.0), "1.5 km");
        assert_eq!(fmt_g(1.0), "+1.0 G");
        assert_eq!(fmt_g(-0.5), "-0.5 G");
    }

    #[test]
    fn gload_and_ballistic() {
        assert_eq!(aircraft_g(2.5, 0.0, false), 2.5);
        assert_eq!(aircraft_g(0.0, 0.0, true), 0.0);
        let g = aircraft_g(0.0, std::f64::consts::FRAC_PI_3, false);
        assert!((g - 2.0).abs() < 1e-9, "{g}");
        let (dx, dz) = ballistic_offset(10.0, -5.0, 0.0, 50.0);
        assert_eq!(dx, 100.0);
        assert_eq!(dz, 0.0);
        let (dx, dz) = ballistic_offset(10.0, 0.0, 0.0, 100.0);
        assert!((dx - 220.0).abs() < 1e-9, "{dx}");
        assert_eq!(dz, 0.0);
    }

    #[test]
    fn opts_default_is_imperial_free() {
        let o = HudOpts::default();
        assert!(!o.metric && o.course_index.is_none() && o.course_best.is_none());
        assert!(!o.course_finished && o.course_time == 0.0);
    }
}
