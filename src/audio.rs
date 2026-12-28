//! Procedural audio engine — Rust port of the TS Web Audio synth graph
//! (`src/ui/sound.ts` + `src/ui/suitSound.ts` in the TS tree).
//!
//! No audio files: every layer is oscillators, one seeded 3 s noise buffer
//! and filters on an `AudioContext` created lazily on the first user gesture
//! ([`AudioEngine::unlock`]). Until then `update`/one-shots are no-ops.
//!
//! Signal paths (mirroring TS):
//! - Aircraft: periodic-wave tone (prop drone; jet pitched ×3.2 via the
//!   FLEET `sound` factor, which is how the TS distinguishes the jet) plus a
//!   lowpass noise wind bed whose gain/cutoff follow `speed/99` and the
//!   afterburner (`burner`) term — the TS petrol/jet difference is only that
//!   factor plus burner, there is no separate jet graph.
//! - Suit: 4 emitter voices (boot L/R, palm L/R) → suit bus (0.82) →
//!   dynamics compressor ceiling → shared master; wind/buffet/boost-roar/
//!   proximity/brake/edge noise layers and a pre-built one-shot pool
//!   (2 thud slots, splash, boost kick) all feed the same bus.
//!
//! Web Audio bindings: Cargo.toml's `web-sys` feature list does not enable
//! the `Audio*` features, and this deliverable is a single new file, so the
//! small `sys` module below declares local `wasm-bindgen` bindings with the
//! same names/signatures web-sys would generate. Swapping in real web-sys
//! types later only requires adding the `Audio*` features to Cargo.toml and
//! aliasing `sys` to `web_sys` (plus `BiquadFilterType` enums).
//!
//! Approximations forced by the reduced [`AudioFrame`] (documented at each
//! site): per-emitter thruster fractions, g-load, AGL/height, sink rate,
//! flight time and cockpit/visor factors are not in the frame, so thrusters
//! share one fraction (from `throttle`), buffeting drops its `|gLoad-1|`
//! term, proximity wash keys off `grounded`, cockpit factors are 1.0, and
//! the suit brake-blast decel clock uses the audio clock instead of `f.time`.

/// One frame of flight telemetry for the synth. All values are plain
/// scalars; non-finite values are treated as 0 by the mapping helpers.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct AudioFrame {
    /// 0 = prop aircraft, 1 = jet aircraft, 2 = powered suit.
    pub kind: u8,
    /// Airspeed, m/s.
    pub speed: f64,
    /// Aircraft throttle 0..1 / suit mean thruster fraction 0..1.
    pub throttle: f64,
    /// Afterburner 0..1 (jet) / suit boost spool fraction if provided.
    pub burner: f64,
    /// Aircraft brake input held.
    pub brake: bool,
    /// Engine rpm factor 0..1 if available; values <= 0 fall back to
    /// `throttle` in the aircraft mapping.
    pub rpm: f64,
    /// Mach number (suit buffeting transonic bump).
    pub mach: f64,
    /// Suit boost currently engaged.
    pub boosting: bool,
    /// Suit brake thrusters engaged.
    pub braking: bool,
    /// Suit glide state (thruster fractions are scaled down).
    pub gliding: bool,
    /// On the ground / landed (suit proximity wash approximation).
    pub grounded: bool,
    /// Suit boost charge 0..1; only used as a tertiary boost-drive source
    /// while boosting when `burner` carries no spool signal.
    pub boost_charge: f64,
}

/// Transient previous-sample state for the suit mapping (TS `SuitAudio`
/// fields). Kept outside the wasm-only graph so the state machine is
/// identical on every target.
#[derive(Clone, Copy, Debug)]
#[allow(dead_code)]
struct SuitTransient {
    prev_boosting: bool,
    prev_mean_thrust: Option<f64>,
    prev_speed: Option<f64>,
    prev_apply_t: Option<f64>,
    decel_smooth: f64,
    last_edge_at: f64,
    /// Audio-clock time of the next suit apply (~25 Hz gate, as TS).
    next_apply_t: f64,
}

impl SuitTransient {
    fn new() -> Self {
        Self {
            prev_boosting: false,
            prev_mean_thrust: None,
            prev_speed: None,
            prev_apply_t: None,
            decel_smooth: 0.0,
            last_edge_at: f64::NEG_INFINITY,
            next_apply_t: 0.0,
        }
    }
    #[allow(dead_code)]
    fn reset(&mut self) {
        *self = Self::new();
    }
}

/// Procedural engine/suit synth. Construction is cheap and creates no
/// audio resources; call [`AudioEngine::unlock`] from a user gesture.
#[allow(dead_code)]
pub struct AudioEngine {
    muted: bool,
    unlocked: bool,
    /// True while the last update was the suit (gates hush-on-switch).
    suit_on: bool,
    suit_state: SuitTransient,
    #[cfg(target_arch = "wasm32")]
    inner: Option<sys::Inner>,
}

impl Default for AudioEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioEngine {
    pub fn new() -> Self {
        Self {
            muted: false,
            unlocked: false,
            suit_on: false,
            suit_state: SuitTransient::new(),
            #[cfg(target_arch = "wasm32")]
            inner: None,
        }
    }

    /// Create/resume the `AudioContext` on a user gesture. Safe to call
    /// repeatedly; subsequent calls only resume a suspended context and
    /// re-apply the mute state to the master gain.
    pub fn unlock(&mut self) {
        self.unlocked = true;
        #[cfg(target_arch = "wasm32")]
        {
            use sys::*;
            if let Some(inner) = self.inner.as_ref() {
                let _ = inner.ctx.resume();
                let t = inner.ctx.current_time();
                set_target(
                    &inner.master.gain(),
                    if self.muted { 0.0 } else { 0.81 },
                    t,
                    0.054,
                );
                return;
            }
            let ctx = AudioContext::new();
            let master = ctx.create_gain();
            master.gain().set_value(0.0);
            let dest = ctx.destination();
            master.connect(&dest);
            let noise = make_noise_buffer(&ctx);
            self.inner = Some(Inner {
                ctx,
                master,
                noise,
                aircraft: None,
                suit: None,
            });
            if !self.muted {
                let inner = self.inner.as_ref().unwrap();
                let t = inner.ctx.current_time();
                set_target(&inner.master.gain(), 0.81, t, 0.054);
            }
        }
    }

    /// Mute/unmute via the master gain (0.81 ↔ 0, τ 0.054 s, as in TS
    /// `volume()`). Stored when called before `unlock`.
    pub fn set_muted(&mut self, m: bool) {
        self.muted = m;
        #[cfg(target_arch = "wasm32")]
        if let Some(inner) = self.inner.as_ref() {
            let t = inner.ctx.current_time();
            sys::set_target(&inner.master.gain(), if m { 0.0 } else { 0.81 }, t, 0.054);
        }
    }

    /// Drive the continuous layers from one telemetry frame. No-op until
    /// `unlock` has created the context. Aircraft and suit graphs are
    /// created lazily on the first frame of their kind; switching kinds
    /// hushes the other side exactly as TS `EngineAudio.update` does.
    pub fn update(&mut self, f: &AudioFrame) {
        let _ = f;
        #[cfg(target_arch = "wasm32")]
        {
            use sys::*;
            let Some(mut inner) = self.inner.take() else {
                return;
            };
            let t = inner.ctx.current_time();
            if f.kind == 2 {
                // Suit: silence aircraft layers, ensure suit rig, apply.
                if let Some(air) = inner.aircraft.as_ref() {
                    set_target(&air.engine_gain.gain(), 0.0, t, 0.045);
                    set_target(&air.wind_gain.gain(), 0.0, t, 0.045);
                }
                if inner.suit.is_none() {
                    let rig = make_suit_rig(&inner.ctx, &inner.noise, &inner.master);
                    inner.suit = Some(rig);
                }
                self.suit_on = true;
                let rig = inner.suit.as_ref().unwrap();
                // ~25 Hz apply gate (TS UPDATE_DT), on the audio clock.
                if t >= self.suit_state.next_apply_t {
                    apply_suit(rig, f, t, &mut self.suit_state);
                    self.suit_state.next_apply_t = t + 0.04;
                }
            } else {
                if self.suit_on {
                    self.suit_on = false;
                    if let Some(rig) = inner.suit.as_ref() {
                        hush_suit(rig, t);
                    }
                    self.suit_state.reset();
                }
                if inner.aircraft.is_none() {
                    let rig = make_aircraft_rig(&inner.ctx, &inner.master, &inner.noise);
                    inner.aircraft = Some(rig);
                }
                let rig = inner.aircraft.as_ref().unwrap();
                apply_aircraft(rig, f, t, f.kind == 1);
            }
            self.inner = Some(inner);
        }
    }

    /// Course-gate ping: TS `EngineAudio.ping` verbatim (820 → 1420 Hz
    /// exponential sweep, 0.08 peak decaying over 0.26 s).
    pub fn gate_ping(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(inner) = self.inner.as_ref() {
            let ctx = &inner.ctx;
            let t = ctx.current_time();
            let osc = ctx.create_oscillator();
            let vol = ctx.create_gain();
            osc.frequency().set_value(820.0);
            osc.frequency().exponential_ramp_to_value_at_time(1420.0, t + 0.13);
            vol.gain().set_value(0.08);
            vol.gain()
                .exponential_ramp_to_value_at_time(0.0001, t + 0.26);
            osc.connect(&vol);
            vol.connect(&inner.master);
            osc.start();
            osc.stop_with_when(t + 0.27);
        }
    }

    /// Course-finish sting: three-note rising arpeggio (E5–G5–C6), each
    /// note a short sine with a smoothed attack/exponential decay. There
    /// is no TS equivalent; built from the same one-shot pattern as
    /// `gate_ping`.
    pub fn sting(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(inner) = self.inner.as_ref() {
            let ctx = &inner.ctx;
            let t = ctx.current_time();
            for (i, freq) in [659.25f64, 783.99, 1046.5].iter().enumerate() {
                let start = t + i as f64 * 0.09;
                let osc = ctx.create_oscillator();
                let vol = ctx.create_gain();
                osc.frequency().set_value(*freq);
                vol.gain().set_value(0.0001);
                vol.gain().linear_ramp_to_value_at_time(0.12, start + 0.012);
                vol.gain()
                    .exponential_ramp_to_value_at_time(0.0001, start + 0.4);
                osc.connect(&vol);
                vol.connect(&inner.master);
                osc.start_with_when(start);
                osc.stop_with_when(start + 0.45);
            }
        }
    }

    /// Crash thud: louder reuse of the suit landing-thud recipe (sine
    /// 92 → 37 Hz plus a lowpassed noise burst). Uses a pre-built suit
    /// thud slot when the suit rig exists, otherwise creates disposable
    /// one-shot nodes connected to the master (crashes are rare).
    pub fn crash(&mut self) {
        #[cfg(target_arch = "wasm32")]
        {
            use sys::*;
            let Some(mut inner) = self.inner.take() else {
                return;
            };
            let t = inner.ctx.current_time();
            if let Some(rig) = inner.suit.as_mut() {
                thud_envelope(rig, t, 1.5, false);
            } else {
                // Standalone thud into the master gain.
                let ctx = &inner.ctx;
                let osc = ctx.create_oscillator();
                let og = ctx.create_gain();
                osc.frequency().set_value(92.0);
                osc.frequency()
                    .exponential_ramp_to_value_at_time(37.0, t + 0.3);
                og.gain().set_value(0.0001);
                og.gain().linear_ramp_to_value_at_time(0.6, t + 0.007);
                og.gain().exponential_ramp_to_value_at_time(0.0001, t + 0.36);
                osc.connect(&og);
                og.connect(&inner.master);
                osc.start_with_when(t);
                osc.stop_with_when(t + 0.4);
                let src = ctx.create_buffer_source();
                src.set_buffer(Some(&inner.noise));
                src.set_loop(true);
                let lp = ctx.create_biquad_filter();
                set_filter_type(&lp, "lowpass");
                lp.frequency().set_value(260.0);
                lp.q().set_value(0.8);
                let ng = ctx.create_gain();
                ng.gain().set_value(0.0001);
                ng.gain().linear_ramp_to_value_at_time(0.55, t + 0.004);
                ng.gain().exponential_ramp_to_value_at_time(0.0001, t + 0.16);
                src.connect(&lp);
                lp.connect(&ng);
                ng.connect(&inner.master);
                src.start_with_when_and_offset(t, 0.37);
                src.stop_with_when(t + 0.25);
            }
            self.inner = Some(inner);
        }
    }

    /// Short UI blip (1150 → 850 Hz over 50 ms, 0.07 peak). No TS
    /// equivalent; same one-shot shape as `gate_ping`, shorter.
    pub fn ui_click(&mut self) {
        #[cfg(target_arch = "wasm32")]
        if let Some(inner) = self.inner.as_ref() {
            let ctx = &inner.ctx;
            let t = ctx.current_time();
            let osc = ctx.create_oscillator();
            let vol = ctx.create_gain();
            osc.frequency().set_value(1150.0);
            osc.frequency()
                .exponential_ramp_to_value_at_time(850.0, t + 0.05);
            vol.gain().set_value(0.0001);
            vol.gain().linear_ramp_to_value_at_time(0.07, t + 0.006);
            vol.gain()
                .exponential_ramp_to_value_at_time(0.0001, t + 0.07);
            osc.connect(&vol);
            vol.connect(&inner.master);
            osc.start_with_when(t);
            osc.stop_with_when(t + 0.09);
        }
    }
}

// ---------------------------------------------------------------------------
// Pure helpers (identical on native and wasm)
// ---------------------------------------------------------------------------

#[allow(dead_code)]
fn fin(x: f64, fallback: f64) -> f64 {
    if x.is_finite() {
        x
    } else {
        fallback
    }
}

#[allow(dead_code)]
fn clamp(x: f64, lo: f64, hi: f64) -> f64 {
    x.max(lo).min(hi)
}

#[allow(dead_code)]
fn clamp01(x: f64) -> f64 {
    clamp(x, 0.0, 1.0)
}

/// TS `smooth(a, b, x)` smoothstep, clamped to [0, 1].
#[allow(dead_code)]
fn smooth(a: f64, b: f64, x: f64) -> f64 {
    let t = clamp01((x - a) / (b - a));
    t * t * (3.0 - 2.0 * t)
}

// ---------------------------------------------------------------------------
// wasm-only graph
// ---------------------------------------------------------------------------

#[cfg(target_arch = "wasm32")]
mod sys {
    use super::{clamp, clamp01, fin, smooth, AudioFrame, SuitTransient};
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(extends = js_sys::Object)]
        pub type AudioNode;

        #[wasm_bindgen(method)]
        pub fn connect(this: &AudioNode, destination: &AudioNode);

        #[wasm_bindgen(method)]
        pub fn disconnect(this: &AudioNode);

        #[wasm_bindgen(extends = js_sys::Object)]
        pub type AudioParam;

        #[wasm_bindgen(method, getter)]
        pub fn value(this: &AudioParam) -> f64;

        #[wasm_bindgen(method, setter, js_name = "value")]
        pub fn set_value(this: &AudioParam, value: f64);

        #[wasm_bindgen(method, js_name = "setTargetAtTime")]
        pub fn set_target_at_time(this: &AudioParam, value: f64, start_time: f64, time_constant: f64);

        #[wasm_bindgen(method, js_name = "linearRampToValueAtTime")]
        pub fn linear_ramp_to_value_at_time(this: &AudioParam, value: f64, end_time: f64);

        #[wasm_bindgen(method, js_name = "exponentialRampToValueAtTime")]
        pub fn exponential_ramp_to_value_at_time(this: &AudioParam, value: f64, end_time: f64);

        #[wasm_bindgen(method, js_name = "cancelScheduledValues")]
        pub fn cancel_scheduled_values(this: &AudioParam, start_time: f64);

        #[wasm_bindgen(method, js_name = "setValueAtTime")]
        pub fn set_value_at_time(this: &AudioParam, value: f64, start_time: f64);

        #[wasm_bindgen(extends = AudioNode)]
        pub type AudioDestinationNode;

        #[wasm_bindgen(extends = AudioNode)]
        pub type GainNode;

        #[wasm_bindgen(method, getter)]
        pub fn gain(this: &GainNode) -> AudioParam;

        #[wasm_bindgen(extends = AudioNode)]
        pub type OscillatorNode;

        #[wasm_bindgen(method, getter)]
        pub fn frequency(this: &OscillatorNode) -> AudioParam;

        #[wasm_bindgen(method, getter)]
        pub fn detune(this: &OscillatorNode) -> AudioParam;

        #[wasm_bindgen(method, js_name = "setPeriodicWave")]
        pub fn set_periodic_wave(this: &OscillatorNode, periodic_wave: &PeriodicWave);

        #[wasm_bindgen(method)]
        pub fn start(this: &OscillatorNode);

        #[wasm_bindgen(method, js_name = "start")]
        pub fn start_with_when(this: &OscillatorNode, when: f64);

        #[wasm_bindgen(method)]
        pub fn stop(this: &OscillatorNode);

        #[wasm_bindgen(method, js_name = "stop")]
        pub fn stop_with_when(this: &OscillatorNode, when: f64);

        #[wasm_bindgen(extends = AudioNode)]
        pub type BiquadFilterNode;

        #[wasm_bindgen(method, getter)]
        pub fn frequency(this: &BiquadFilterNode) -> AudioParam;

        #[wasm_bindgen(method, getter, js_name = "Q")]
        pub fn q(this: &BiquadFilterNode) -> AudioParam;

        #[wasm_bindgen(extends = AudioNode)]
        pub type AudioBufferSourceNode;

        #[wasm_bindgen(method, setter, js_name = "buffer")]
        pub fn set_buffer(this: &AudioBufferSourceNode, buffer: Option<&AudioBuffer>);

        #[wasm_bindgen(method, setter, js_name = "loop")]
        pub fn set_loop(this: &AudioBufferSourceNode, loop_: bool);

        #[wasm_bindgen(method)]
        pub fn start(this: &AudioBufferSourceNode);

        #[wasm_bindgen(method, js_name = "start")]
        pub fn start_with_when(this: &AudioBufferSourceNode, when: f64);

        #[wasm_bindgen(method, js_name = "start")]
        pub fn start_with_when_and_offset(this: &AudioBufferSourceNode, when: f64, offset: f64);

        #[wasm_bindgen(method)]
        pub fn stop(this: &AudioBufferSourceNode);

        #[wasm_bindgen(method, js_name = "stop")]
        pub fn stop_with_when(this: &AudioBufferSourceNode, when: f64);

        #[wasm_bindgen(extends = AudioNode)]
        pub type StereoPannerNode;

        #[wasm_bindgen(method, getter)]
        pub fn pan(this: &StereoPannerNode) -> AudioParam;

        #[wasm_bindgen(extends = AudioNode)]
        pub type DynamicsCompressorNode;

        #[wasm_bindgen(method, getter)]
        pub fn threshold(this: &DynamicsCompressorNode) -> AudioParam;

        #[wasm_bindgen(method, getter)]
        pub fn knee(this: &DynamicsCompressorNode) -> AudioParam;

        #[wasm_bindgen(method, getter)]
        pub fn ratio(this: &DynamicsCompressorNode) -> AudioParam;

        #[wasm_bindgen(method, getter)]
        pub fn attack(this: &DynamicsCompressorNode) -> AudioParam;

        #[wasm_bindgen(method, getter)]
        pub fn release(this: &DynamicsCompressorNode) -> AudioParam;

        #[wasm_bindgen(extends = js_sys::Object)]
        pub type AudioBuffer;

        #[wasm_bindgen(method, js_name = "getChannelData")]
        pub fn get_channel_data(this: &AudioBuffer, channel: u32) -> js_sys::Float32Array;

        #[wasm_bindgen(extends = js_sys::Object)]
        pub type PeriodicWave;

        #[wasm_bindgen(extends = js_sys::Object)]
        pub type AudioContext;

        #[wasm_bindgen(constructor)]
        pub fn new() -> AudioContext;

        #[wasm_bindgen(method, getter, js_name = "currentTime")]
        pub fn current_time(this: &AudioContext) -> f64;

        #[wasm_bindgen(method, getter)]
        pub fn destination(this: &AudioContext) -> AudioDestinationNode;

        #[wasm_bindgen(method, getter, js_name = "sampleRate")]
        pub fn sample_rate(this: &AudioContext) -> f64;

        #[wasm_bindgen(method)]
        pub fn resume(this: &AudioContext) -> js_sys::Promise;

        #[wasm_bindgen(method, js_name = "createGain")]
        pub fn create_gain(this: &AudioContext) -> GainNode;

        #[wasm_bindgen(method, js_name = "createOscillator")]
        pub fn create_oscillator(this: &AudioContext) -> OscillatorNode;

        #[wasm_bindgen(method, js_name = "createBiquadFilter")]
        pub fn create_biquad_filter(this: &AudioContext) -> BiquadFilterNode;

        #[wasm_bindgen(method, js_name = "createBufferSource")]
        pub fn create_buffer_source(this: &AudioContext) -> AudioBufferSourceNode;

        #[wasm_bindgen(method, js_name = "createStereoPanner")]
        pub fn create_stereo_panner(this: &AudioContext) -> StereoPannerNode;

        #[wasm_bindgen(method, js_name = "createDynamicsCompressor")]
        pub fn create_dynamics_compressor(this: &AudioContext) -> DynamicsCompressorNode;

        #[wasm_bindgen(method, js_name = "createBuffer")]
        pub fn create_buffer(this: &AudioContext, number_of_channels: u32, length: u32, sample_rate: f64) -> AudioBuffer;

        #[wasm_bindgen(method, js_name = "createPeriodicWave")]
        pub fn create_periodic_wave(this: &AudioContext, real: &js_sys::Float32Array, imag: &js_sys::Float32Array) -> PeriodicWave;
    }

    // -- automation helpers -------------------------------------------------

    pub fn set_target(p: &AudioParam, v: f64, t: f64, tau: f64) {
        p.set_target_at_time(v, t, tau);
    }

    /// TS `resetParam`: restart automation from the current value.
    pub fn reset_param(p: &AudioParam, t: f64) {
        let v = p.value();
        p.cancel_scheduled_values(t);
        p.set_value_at_time(v, t);
    }

    /// `filter.type = ...` — set via Reflect because `type` is a Rust
    /// keyword and the local binding avoids a setter name clash.
    pub fn set_filter_type(f: &BiquadFilterNode, kind: &str) {
        let _ = js_sys::Reflect::set(
            f.as_ref(),
            &JsValue::from_str("type"),
            &JsValue::from_str(kind),
        );
    }

    fn f32_array(vals: &[f32]) -> js_sys::Float32Array {
        js_sys::Float32Array::from(vals)
    }

    fn gain_node(ctx: &AudioContext, initial: f64) -> GainNode {
        let g = ctx.create_gain();
        g.gain().set_value(initial);
        g
    }

    fn filter_node(ctx: &AudioContext, kind: &str, freq: f64, q: f64) -> BiquadFilterNode {
        let f = ctx.create_biquad_filter();
        set_filter_type(&f, kind);
        f.frequency().set_value(freq);
        f.q().set_value(q);
        f
    }

    /// TS `rng(seed)`: LCG `seed = seed*1664525 + 1013904223 (mod 2^32)`.
    pub fn make_noise_buffer(ctx: &AudioContext) -> AudioBuffer {
        let sr = ctx.sample_rate();
        let len = (sr * 3.0) as u32;
        let buf = ctx.create_buffer(1, len, sr);
        let data = buf.get_channel_data(0);
        let mut samples = Vec::with_capacity(len as usize);
        let mut seed: u32 = 8041;
        for _ in 0..len {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let v = seed as f64 / 4294967296.0 * 2.0 - 1.0;
            samples.push(v as f32);
        }
        data.copy_from(&samples);
        buf
    }

    fn noise_src(ctx: &AudioContext, buf: &AudioBuffer, offset: f64) -> AudioBufferSourceNode {
        let src = ctx.create_buffer_source();
        src.set_buffer(Some(buf));
        src.set_loop(true);
        src.start_with_when_and_offset(0.0, offset);
        src
    }

    // -- aircraft rig (TS EngineAudio tone + wind) --------------------------

    #[allow(dead_code)]
    pub struct AircraftRig {
        pub tone: OscillatorNode,
        pub engine_gain: GainNode,
        pub wind_gain: GainNode,
        pub wind_filter: BiquadFilterNode,
    }

    pub fn make_aircraft_rig(
        ctx: &AudioContext,
        master: &GainNode,
        noise: &AudioBuffer,
    ) -> AircraftRig {
        // Propeller periodic wave magnitudes (TS sound.ts).
        let mag: [f32; 10] = [0.0, 0.72, 0.46, 0.12, 0.21, 0.06, 0.044, 0.023, 0.05, 0.011];
        let wave = ctx.create_periodic_wave(
            &f32_array(&[0.0; 10]),
            &f32_array(&mag),
        );
        let tone = ctx.create_oscillator();
        tone.set_periodic_wave(&wave);
        tone.frequency().set_value(33.0);
        let engine_gain = gain_node(ctx, 0.0);
        tone.connect(&engine_gain);
        engine_gain.connect(master);
        tone.start();

        let src = noise_src(ctx, noise, 0.0);
        // TS sets only type/frequency here, leaving Q at the default 1.
        let wind_filter = filter_node(ctx, "lowpass", 720.0, 1.0);
        let wind_gain = gain_node(ctx, 0.0);
        src.connect(&wind_filter);
        wind_filter.connect(&wind_gain);
        wind_gain.connect(master);

        AircraftRig {
            tone,
            engine_gain,
            wind_gain,
            wind_filter,
        }
    }

    /// TS aircraft mapping (`EngineAudio.update`), minus the cockpit
    /// factor (not in `AudioFrame`; awaited gains are the outside values).
    pub fn apply_aircraft(rig: &AircraftRig, f: &AudioFrame, t: f64, is_jet: bool) {
        let p_raw = if fin(f.rpm, 0.0) > 0.0 { f.rpm } else { f.throttle };
        let p = clamp01(fin(p_raw, 0.0));
        let v = clamp01(fin(f.speed, 0.0) / 99.0);
        let b = clamp01(fin(f.burner, 0.0));
        let brake_amt = if f.brake { 1.0 } else { 0.0 };
        // FLEET `sound`: prop 1.0 (Petrel 0.84 indistinguishable here),
        // jet 3.2 — this is the entire TS prop/jet distinction.
        let sound = if is_jet { 3.2 } else { 1.0 };

        let freq = (23.0 + p * 39.0 + v * 13.0 + (t * 7.0).sin() * 0.28) * sound;
        set_target(&rig.tone.frequency(), freq, t, 0.088);
        set_target(&rig.engine_gain.gain(), 0.039 + 0.131 * p, t, 0.15);
        let wind = 0.033 + v * v * 0.31 + brake_amt * 0.09 * v + b * (0.12 + 0.22 * v);
        set_target(&rig.wind_gain.gain(), wind, t, 0.12);
        set_target(&rig.wind_filter.frequency(), 386.0 + v * 886.0 + b * 900.0, t, 0.18);
    }

    // -- suit rig (TS SuitAudio) ---------------------------------------------

    #[allow(dead_code)]
    pub struct SuitVoice {
        pub osc_a: OscillatorNode,
        pub osc_b: OscillatorNode,
        pub filter: BiquadFilterNode,
        pub gain: GainNode,
        pub pan: StereoPannerNode,
        pub side: f64,
        pub lo: f64,
        pub hi: f64,
        pub cutoff: f64,
        pub level: f64,
        pub exp: f64,
    }

    #[allow(dead_code)]
    pub struct ThudSlot {
        pub osc: OscillatorNode,
        pub osc_gain: GainNode,
        pub noise_gain: GainNode,
        pub free_at: f64,
    }

    #[allow(dead_code)]
    pub struct SuitRig {
        pub bus: GainNode,
        pub comp: DynamicsCompressorNode,
        pub voices: Vec<SuitVoice>,
        pub wind_lp: BiquadFilterNode,
        pub wind_gain: GainNode,
        pub buffet_lp: BiquadFilterNode,
        pub buffet_gain: GainNode,
        pub roar_bp: BiquadFilterNode,
        pub roar_noise_gain: GainNode,
        pub roar_osc: OscillatorNode,
        pub roar_lp: BiquadFilterNode,
        pub roar_osc_gain: GainNode,
        pub ground_lp: BiquadFilterNode,
        pub ground_gain: GainNode,
        pub spray_bp: BiquadFilterNode,
        pub spray_gain: GainNode,
        pub brake_bp: BiquadFilterNode,
        pub brake_gain: GainNode,
        pub edge_bp: BiquadFilterNode,
        pub edge_gain: GainNode,
        pub thuds: Vec<ThudSlot>,
        pub splash_hp: BiquadFilterNode,
        pub splash_gain: GainNode,
        pub kick_osc: OscillatorNode,
        pub kick_osc_gain: GainNode,
        pub kick_bp: BiquadFilterNode,
        pub kick_noise_gain: GainNode,
    }

    // TS EMITTERS table: boots L/R then palms L/R.
    const EMITTERS: [(f64, f64, f64, f64, f64, f64, f64); 4] = [
        // side, lo, hi, cutoff, q, level, exp
        (-1.0, 70.0, 210.0, 0.86, 0.9, 0.15, 1.6),
        (1.0, 70.0, 210.0, 0.86, 0.9, 0.15, 1.6),
        (-1.0, 96.0, 260.0, 1.08, 1.5, 0.095, 1.55),
        (1.0, 96.0, 260.0, 1.08, 1.5, 0.095, 1.55),
    ];

    pub fn make_suit_rig(
        ctx: &AudioContext,
        noise: &AudioBuffer,
        master: &GainNode,
    ) -> SuitRig {
        let bus = gain_node(ctx, 0.82);
        let comp = ctx.create_dynamics_compressor();
        comp.threshold().set_value(-10.0);
        comp.knee().set_value(8.0);
        comp.ratio().set_value(8.0);
        comp.attack().set_value(0.004);
        comp.release().set_value(0.18);
        bus.connect(&comp);
        comp.connect(master);

        // Harmonic series ≈ 1/n^1.2 (repulsor) and 1/n^1.6 (growl).
        let mut rep_imag = [0.0f32; 13];
        for n in 1..=12u32 {
            rep_imag[n as usize] = (1.0 / (n as f64).powf(1.2)) as f32;
        }
        let rep_wave = ctx.create_periodic_wave(&f32_array(&[0.0; 13]), &f32_array(&rep_imag));
        let mut low_imag = [0.0f32; 9];
        for n in 1..=8u32 {
            low_imag[n as usize] = (1.0 / (n as f64).powf(1.6)) as f32;
        }
        let growl_wave = ctx.create_periodic_wave(&f32_array(&[0.0; 9]), &f32_array(&low_imag));

        let mut voices = Vec::new();
        for &(side, lo, hi, cutoff, q, level, exp) in EMITTERS.iter() {
            let osc_a = ctx.create_oscillator();
            let osc_b = ctx.create_oscillator();
            osc_a.set_periodic_wave(&rep_wave);
            osc_b.set_periodic_wave(&rep_wave);
            osc_a.detune().set_value(6.0);
            osc_b.detune().set_value(-7.0);
            osc_a.frequency().set_value(lo);
            osc_b.frequency().set_value(lo);
            let filter = filter_node(ctx, "lowpass", 280.0 * cutoff, q);
            let gain = gain_node(ctx, 0.0);
            let pan = ctx.create_stereo_panner();
            pan.pan().set_value(side * 0.15);
            osc_a.connect(&filter);
            osc_b.connect(&filter);
            filter.connect(&gain);
            gain.connect(&pan);
            pan.connect(&bus);
            osc_a.start();
            osc_b.start();
            voices.push(SuitVoice {
                osc_a,
                osc_b,
                filter,
                gain,
                pan,
                side,
                lo,
                hi,
                cutoff,
                level,
                exp,
            });
        }

        let wind_src = noise_src(ctx, noise, 0.0);
        let wind_lp = filter_node(ctx, "lowpass", 300.0, 0.7);
        let wind_gain = gain_node(ctx, 0.0);
        wind_src.connect(&wind_lp);
        wind_lp.connect(&wind_gain);
        wind_gain.connect(&bus);

        let buffet_src = noise_src(ctx, noise, 0.75);
        let buffet_lp = filter_node(ctx, "lowpass", 30.0, 1.2);
        let buffet_gain = gain_node(ctx, 0.0);
        buffet_src.connect(&buffet_lp);
        buffet_lp.connect(&buffet_gain);
        buffet_gain.connect(&bus);

        let roar_src = noise_src(ctx, noise, 1.5);
        let roar_bp = filter_node(ctx, "bandpass", 420.0, 0.8);
        let roar_noise_gain = gain_node(ctx, 0.0);
        roar_src.connect(&roar_bp);
        roar_bp.connect(&roar_noise_gain);
        roar_noise_gain.connect(&bus);
        let roar_osc = ctx.create_oscillator();
        roar_osc.set_periodic_wave(&growl_wave);
        roar_osc.frequency().set_value(50.0);
        let roar_lp = filter_node(ctx, "lowpass", 360.0, 1.0);
        let roar_osc_gain = gain_node(ctx, 0.0);
        roar_osc.connect(&roar_lp);
        roar_lp.connect(&roar_osc_gain);
        roar_osc_gain.connect(&bus);
        roar_osc.start();

        let prox_src = noise_src(ctx, noise, 2.25);
        let ground_lp = filter_node(ctx, "lowpass", 220.0, 0.8);
        let ground_gain = gain_node(ctx, 0.0);
        prox_src.connect(&ground_lp);
        ground_lp.connect(&ground_gain);
        ground_gain.connect(&bus);
        let spray_bp = filter_node(ctx, "bandpass", 1300.0, 0.7);
        let spray_gain = gain_node(ctx, 0.0);
        prox_src.connect(&spray_bp);
        spray_bp.connect(&spray_gain);
        spray_gain.connect(&bus);

        let brake_src = noise_src(ctx, noise, 1.05);
        let brake_bp = filter_node(ctx, "bandpass", 260.0, 0.9);
        let brake_gain = gain_node(ctx, 0.0);
        brake_src.connect(&brake_bp);
        brake_bp.connect(&brake_gain);
        brake_gain.connect(&bus);

        let edge_src = noise_src(ctx, noise, 1.71);
        let edge_bp = filter_node(ctx, "bandpass", 920.0, 1.0);
        let edge_gain = gain_node(ctx, 0.0);
        edge_src.connect(&edge_bp);
        edge_bp.connect(&edge_gain);
        edge_gain.connect(&bus);

        let mut thuds = Vec::new();
        for offset in [0.41f64, 1.37] {
            let osc = ctx.create_oscillator();
            osc.frequency().set_value(80.0);
            let osc_gain = gain_node(ctx, 0.0);
            osc.connect(&osc_gain);
            osc_gain.connect(&bus);
            osc.start();
            let src = noise_src(ctx, noise, offset);
            let nlp = filter_node(ctx, "lowpass", 260.0, 0.8);
            let noise_gain = gain_node(ctx, 0.0);
            src.connect(&nlp);
            nlp.connect(&noise_gain);
            noise_gain.connect(&bus);
            thuds.push(ThudSlot {
                osc,
                osc_gain,
                noise_gain,
                free_at: 0.0,
            });
        }

        let splash_src = noise_src(ctx, noise, 2.13);
        let splash_hp = filter_node(ctx, "highpass", 1800.0, 0.7);
        let splash_gain = gain_node(ctx, 0.0);
        splash_src.connect(&splash_hp);
        splash_hp.connect(&splash_gain);
        splash_gain.connect(&bus);

        let kick_src = noise_src(ctx, noise, 0.89);
        let kick_osc = ctx.create_oscillator();
        kick_osc.frequency().set_value(110.0);
        let kick_osc_gain = gain_node(ctx, 0.0);
        kick_osc.connect(&kick_osc_gain);
        kick_osc_gain.connect(&bus);
        kick_osc.start();
        let kick_bp = filter_node(ctx, "bandpass", 700.0, 1.1);
        let kick_noise_gain = gain_node(ctx, 0.0);
        kick_src.connect(&kick_bp);
        kick_bp.connect(&kick_noise_gain);
        kick_noise_gain.connect(&bus);

        SuitRig {
            bus,
            comp,
            voices,
            wind_lp,
            wind_gain,
            buffet_lp,
            buffet_gain,
            roar_bp,
            roar_noise_gain,
            roar_osc,
            roar_lp,
            roar_osc_gain,
            ground_lp,
            ground_gain,
            spray_bp,
            spray_gain,
            brake_bp,
            brake_gain,
            edge_bp,
            edge_gain,
            thuds,
            splash_hp,
            splash_gain,
            kick_osc,
            kick_osc_gain,
            kick_bp,
            kick_noise_gain,
        }
    }

    pub fn hush_suit(rig: &SuitRig, t: f64) {
        for v in rig.voices.iter() {
            set_target(&v.gain.gain(), 0.0, t, 0.04);
        }
        set_target(&rig.wind_gain.gain(), 0.0, t, 0.04);
        set_target(&rig.buffet_gain.gain(), 0.0, t, 0.04);
        set_target(&rig.roar_noise_gain.gain(), 0.0, t, 0.04);
        set_target(&rig.roar_osc_gain.gain(), 0.0, t, 0.04);
        set_target(&rig.ground_gain.gain(), 0.0, t, 0.04);
        set_target(&rig.spray_gain.gain(), 0.0, t, 0.04);
        set_target(&rig.brake_gain.gain(), 0.0, t, 0.04);
        let g = rig.edge_gain.gain();
        g.cancel_scheduled_values(t);
        set_target(&g, 0.0, t, 0.04);
    }

    fn boost_drive(f: &AudioFrame) -> f64 {
        let burner = clamp01(fin(f.burner, 0.0));
        let mut d = burner;
        if f.boosting {
            d = d.max(0.65);
            if burner <= 0.0 {
                // Tertiary source only, and only while boosting, so a
                // full-but-idle charge can never roar on its own.
                d = d.max(clamp01(fin(f.boost_charge, 0.0)) * 0.65);
            }
        }
        clamp01(d)
    }

    /// TS `SuitAudio.apply`, adapted to `AudioFrame` (see module docs).
    /// Cockpit factors are all 1.0 (no visor flag in the frame).
    pub fn apply_suit(rig: &SuitRig, f: &AudioFrame, t: f64, st: &mut SuitTransient) {
        let tone = 1.4; // suit Plane.sound in TS flight.ts
        // One shared thruster fraction drives all four voices; the
        // per-voice level/exp/cutoff/pan laws stay TS-exact.
        let e_raw = clamp01(fin(f.throttle, 0.0));
        let mut e = if e_raw > 0.0 {
            e_raw
        } else {
            clamp01(fin(f.rpm, 0.0))
        };
        if f.gliding {
            e *= 0.25;
        }

        for v in rig.voices.iter() {
            let freq = (v.lo + (v.hi - v.lo) * e) * tone;
            set_target(&v.osc_a.frequency(), freq, t, 0.05);
            set_target(&v.osc_b.frequency(), freq, t, 0.05);
            set_target(&v.filter.frequency(), (280.0 + 4200.0 * e) * v.cutoff, t, 0.06);
            set_target(&v.gain.gain(), v.level * e.powf(v.exp), t, 0.045);
            set_target(&v.pan.pan(), v.side * 0.6 * (0.25 + 0.75 * e), t, 0.07);
        }

        // Wind (no throttle term; follows airspeed alone).
        let speed_ms = fin(f.speed, 0.0).max(0.0);
        let v = clamp(speed_ms / 150.0, 0.0, 2.6);
        let v2 = v * v;
        let wind_by_speed = smooth(20.0, 160.0, speed_ms);
        set_target(
            &rig.wind_lp.frequency(),
            300.0 + 5200.0 * clamp(v2 * 0.32, 0.0, 1.0),
            t,
            0.1,
        );
        let wind_gain = clamp(
            (0.26 * v2.min(2.2)).max(0.34 * wind_by_speed),
            0.0,
            0.58,
        );
        set_target(&rig.wind_gain.gain(), wind_gain, t, 0.09);

        // Brake blast: measured decel (audio-clock dt) gated by braking.
        if let (Some(prev_t), Some(prev_speed)) = (st.prev_apply_t, st.prev_speed) {
            let dt = t - prev_t;
            if (0.005..=0.5).contains(&dt) {
                let raw = clamp((prev_speed - speed_ms) / dt, -30.0, 60.0);
                let blend = 1.0 - (-dt / 0.15f64).exp();
                st.decel_smooth += (raw - st.decel_smooth) * blend;
            } else {
                st.decel_smooth = 0.0;
            }
        }
        st.prev_apply_t = Some(t);
        st.prev_speed = Some(speed_ms);
        let brake_amt = if f.braking || f.brake { 1.0 } else { 0.0 };
        let measured_brake = clamp01(st.decel_smooth / 18.0);
        let fallback_brake = brake_amt * smooth(15.0, 90.0, speed_ms) * 0.35;
        let brake_drive = clamp01((brake_amt * measured_brake).max(fallback_brake));
        set_target(&rig.brake_bp.frequency(), 260.0 + 140.0 * brake_drive, t, 0.08);
        set_target(&rig.brake_gain.gain(), 0.38 * brake_drive.powf(0.85), t, 0.06);

        // Buffeting (sans the |gLoad-1| term: not in the frame).
        let boost = boost_drive(f);
        let mach = clamp(fin(f.mach, 0.0), 0.0, 3.0);
        let shock = smooth(0.82, 1.05, mach) * (1.0 - 0.35 * smooth(1.15, 1.6, mach));
        let buffet = clamp(boost * 0.45 + shock * 0.35, 0.0, 1.15);
        set_target(&rig.buffet_lp.frequency(), 30.0 + 50.0 * buffet.min(1.0), t, 0.09);
        set_target(&rig.buffet_gain.gain(), 1.9 * buffet, t, 0.07);

        // Boost overdrive roar.
        set_target(&rig.roar_bp.frequency(), 420.0 + 1150.0 * boost, t, 0.08);
        set_target(&rig.roar_bp.q(), 0.8 + 0.5 * boost, t, 0.1);
        set_target(&rig.roar_noise_gain.gain(), 0.62 * boost.powf(1.25), t, 0.045);
        set_target(&rig.roar_osc.frequency(), 50.0 + 58.0 * boost, t, 0.06);
        set_target(&rig.roar_lp.frequency(), 360.0 + 520.0 * boost, t, 0.08);
        set_target(&rig.roar_osc_gain.gain(), 0.09 * boost.powf(1.3), t, 0.05);

        // Proximity wash: `grounded` stands in for "<18 m AGL + boot
        // downdraft"; the water-spray branch stays silent (no height
        // field in the frame to select it).
        let prox = if f.grounded { clamp01(e * 0.8) } else { 0.0 };
        set_target(&rig.ground_lp.frequency(), 220.0 + 180.0 * prox, t, 0.1);
        set_target(&rig.ground_gain.gain(), 0.46 * prox, t, 0.08);
        set_target(&rig.spray_bp.frequency(), 1300.0 + 900.0 * prox, t, 0.1);
        set_target(&rig.spray_gain.gain(), 0.0, t, 0.08);

        // Edge transients: boost rising edge + abrupt thrust jumps,
        // debounced ≥120 ms (TS edgeSwell); the boost kick fires on the
        // rising edge itself (TS main.ts `event('boost')`).
        let mean_thrust = e;
        let rising = f.boosting && !st.prev_boosting;
        let mut edge_mag = 0.0f64;
        if rising {
            edge_mag = 1.0;
        }
        if let Some(prev) = st.prev_mean_thrust {
            let d = (mean_thrust - prev).abs();
            if d >= 0.18 {
                edge_mag = edge_mag.max(clamp01(d / 0.5));
            }
        }
        st.prev_boosting = f.boosting;
        st.prev_mean_thrust = Some(mean_thrust);
        if rising {
            boost_kick(rig, t, 1.0);
        }
        if edge_mag > 0.0 && t - st.last_edge_at >= 0.12 {
            st.last_edge_at = t;
            edge_swell(rig, t, edge_mag);
        }
    }

    fn edge_swell(rig: &SuitRig, t: f64, mag: f64) {
        let peak = 0.26 * clamp01(mag);
        if peak <= 0.001 {
            return;
        }
        let g = rig.edge_gain.gain();
        reset_param(&g, t);
        g.linear_ramp_to_value_at_time(peak, t + 0.018);
        g.exponential_ramp_to_value_at_time(0.0001, t + 0.25);
        g.set_value_at_time(0.0, t + 0.26);
    }

    fn boost_kick(rig: &SuitRig, t: f64, k: f64) {
        let og = rig.kick_osc_gain.gain();
        let ng = rig.kick_noise_gain.gain();
        let of = rig.kick_osc.frequency();
        let bf = rig.kick_bp.frequency();
        reset_param(&og, t);
        reset_param(&ng, t);
        of.cancel_scheduled_values(t);
        of.set_value_at_time(118.0, t);
        of.exponential_ramp_to_value_at_time(43.0, t + 0.34);
        og.linear_ramp_to_value_at_time(0.36 * k, t + 0.012);
        og.exponential_ramp_to_value_at_time(0.0001, t + 0.42);
        og.set_value_at_time(0.0, t + 0.43);
        bf.cancel_scheduled_values(t);
        bf.set_value_at_time(520.0, t);
        bf.exponential_ramp_to_value_at_time(1750.0, t + 0.12);
        bf.exponential_ramp_to_value_at_time(580.0, t + 0.44);
        ng.linear_ramp_to_value_at_time(0.3 * k, t + 0.045);
        ng.exponential_ramp_to_value_at_time(0.0001, t + 0.46);
        ng.set_value_at_time(0.0, t + 0.47);
    }

    /// TS `thud` (single-contact form; `double` kept for parity but the
    /// public API only needs the single form used by `crash`).
    pub fn thud_envelope(rig: &mut SuitRig, t: f64, k: f64, double: bool) {
        let idx = if rig.thuds[0].free_at <= rig.thuds[1].free_at {
            0
        } else {
            1
        };
        rig.thuds[idx].free_at = t + if double { 0.34 } else { 0.42 };
        let slot = &rig.thuds[idx];
        let peak = 0.4 * k;
        let burst = 0.42 * k;
        let osc_g = slot.osc_gain.gain();
        let noise_g = slot.noise_gain.gain();
        let f = slot.osc.frequency();
        reset_param(&osc_g, t);
        reset_param(&noise_g, t);
        if !double {
            f.cancel_scheduled_values(t);
            f.set_value_at_time(92.0, t);
            f.exponential_ramp_to_value_at_time(37.0, t + 0.3);
            osc_g.linear_ramp_to_value_at_time(peak, t + 0.007);
            osc_g.exponential_ramp_to_value_at_time(0.0001, t + 0.36);
            osc_g.set_value_at_time(0.0, t + 0.37);
            noise_g.linear_ramp_to_value_at_time(burst, t + 0.004);
            noise_g.exponential_ramp_to_value_at_time(0.0001, t + 0.12);
            noise_g.set_value_at_time(0.0, t + 0.13);
        } else {
            let gap = 0.105;
            f.cancel_scheduled_values(t);
            f.set_value_at_time(106.0, t);
            f.exponential_ramp_to_value_at_time(46.0, t + 0.07);
            f.set_value_at_time(100.0, t + gap);
            f.exponential_ramp_to_value_at_time(42.0, t + gap + 0.2);
            osc_g.linear_ramp_to_value_at_time(peak, t + 0.007);
            osc_g.exponential_ramp_to_value_at_time(0.0001, t + 0.075);
            osc_g.set_value_at_time(0.0001, t + gap);
            osc_g.linear_ramp_to_value_at_time(peak * 0.6, t + gap + 0.007);
            osc_g.exponential_ramp_to_value_at_time(0.0001, t + gap + 0.22);
            osc_g.set_value_at_time(0.0, t + gap + 0.23);
            noise_g.linear_ramp_to_value_at_time(burst, t + 0.004);
            noise_g.exponential_ramp_to_value_at_time(0.0001, t + 0.08);
            noise_g.set_value_at_time(0.0001, t + gap);
            noise_g.linear_ramp_to_value_at_time(burst * 0.55, t + gap + 0.004);
            noise_g.exponential_ramp_to_value_at_time(0.0001, t + gap + 0.11);
            noise_g.set_value_at_time(0.0, t + gap + 0.12);
        }
    }

    pub struct Inner {
        pub ctx: AudioContext,
        pub master: GainNode,
        pub noise: AudioBuffer,
        pub aircraft: Option<AircraftRig>,
        pub suit: Option<SuitRig>,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_smoke_no_panic() {
        let mut e = AudioEngine::new();
        let suit = AudioFrame {
            kind: 2,
            speed: 120.0,
            throttle: 0.5,
            burner: 0.0,
            brake: false,
            rpm: 0.5,
            mach: 1.2,
            boosting: true,
            braking: false,
            gliding: false,
            grounded: false,
            boost_charge: 0.8,
        };
        let jet = AudioFrame {
            kind: 1,
            speed: 180.0,
            throttle: 0.9,
            burner: 0.7,
            brake: true,
            rpm: 0.9,
            mach: 0.5,
            boosting: false,
            braking: false,
            gliding: false,
            grounded: true,
            boost_charge: 0.0,
        };
        // Before unlock everything must be a harmless no-op.
        e.update(&suit);
        e.gate_ping();
        e.sting();
        e.crash();
        e.ui_click();
        e.unlock();
        e.unlock();
        e.set_muted(true);
        e.update(&suit);
        e.update(&jet);
        e.gate_ping();
        e.sting();
        e.crash();
        e.ui_click();
        e.set_muted(false);
        e.update(&AudioFrame::default());
    }
}
