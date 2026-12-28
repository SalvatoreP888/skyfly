import { clamp, rng, smooth } from '../simulation/math'
import type { Flyer } from '../simulation/flight'

// Procedural audio for the Halcyon H1 powered suit. No audio files: every
// layer is built from oscillators, one seeded 3 s noise buffer and filters on
// the AudioContext owned by EngineAudio. Signal path:
//
//   4 emitter voices ─┐
//   wind / buffet     ├─► bus (0.82) ─► compressor ceiling ─► EngineAudio master ─► out
//   boost roar        │
//   ground/water wash │
//   one-shot pool    ─┘
//
// Physics → sound mapping (recomputed at ~25 Hz, smoothed with setTargetAtTime):
//   - Each boot/palm thruster fraction drives a detuned oscillator pair
//     (harmonics ≈ 1/n^1.2) through a lowpass: pitch 70–260 Hz × craft sound,
//     cutoff 280 + 4200·e, gain ∝ e^1.5–1.6, stereo pan ±0.6 scaled by thrust.
//     Boots are warmer and louder (they carry most of the hover thrust);
//     palms are brighter and thinner.
//   - Wind noise cutoff and gain rise with speed² (shared noise bed).
//   - Buffeting rumble (30–80 Hz lowpass) follows |gLoad − 1|, boost, and the
//     transonic bump in Mach.
//   - Boost overdrive roar = bandpass noise + low growl oscillator, gated by
//     suit.boosting / suit.boost.
//   - Ground/water proximity wash fades in below ~18 m AGL with boot downdraft;
//     world.height ≤ 0 selects the louder water-spray bandpass.
//   - One-shots (land, bounce, water, boost) reuse pre-built nodes whose
//     sources run silently; only gain/frequency envelopes fire, so nothing is
//     created or leaked during flight.

export type SuitSoundEvent = 'land' | 'bounce' | 'water' | 'boost'

// Control-rate parameter mapping cadence (~25 Hz).
const UPDATE_DT = 1 / 25

// Finite-number guard: telemetry can be transiently missing or NaN during resets.
function fin(x: unknown, fallback = 0): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : fallback
}

// Restart a parameter's automation from its current value without a step.
function resetParam(p: AudioParam, t: number) {
  const v = p.value
  p.cancelScheduledValues(t)
  p.setValueAtTime(v, t)
}

// Thruster table order (flight.ts / spec §3): boots L/R = 0/1, palms L/R = 2/3.
// side −1 = left (−X), +1 = right (+X) for StereoPanner. `cutoff` trims the
// 280 + 4200·e lowpass, `level` and `exp` shape the e^1.5–1.6 gain law.
const EMITTERS = [
  { index: 0, side: -1, lo: 70, hi: 210, cutoff: 0.86, q: 0.9, level: 0.15, exp: 1.6 },
  { index: 1, side: 1, lo: 70, hi: 210, cutoff: 0.86, q: 0.9, level: 0.15, exp: 1.6 },
  { index: 2, side: -1, lo: 96, hi: 260, cutoff: 1.08, q: 1.5, level: 0.095, exp: 1.55 },
  { index: 3, side: 1, lo: 96, hi: 260, cutoff: 1.08, q: 1.5, level: 0.095, exp: 1.55 },
] as const

interface Voice {
  index: number
  side: number
  lo: number
  hi: number
  cutoff: number
  level: number
  exp: number
  oscA: OscillatorNode
  oscB: OscillatorNode
  filter: BiquadFilterNode
  gain: GainNode
  pan: StereoPannerNode
}

interface ThudSlot {
  osc: OscillatorNode
  oscGain: GainNode
  noiseLP: BiquadFilterNode
  noiseGain: GainNode
  freeAt: number
}

interface Rig {
  bus: GainNode
  comp: DynamicsCompressorNode
  voices: Voice[]
  windLP: BiquadFilterNode
  windGain: GainNode
  buffetLP: BiquadFilterNode
  buffetGain: GainNode
  roarBP: BiquadFilterNode
  roarNoiseGain: GainNode
  roarOsc: OscillatorNode
  roarLP: BiquadFilterNode
  roarOscGain: GainNode
  groundLP: BiquadFilterNode
  groundGain: GainNode
  sprayBP: BiquadFilterNode
  sprayGain: GainNode
  thuds: ThudSlot[]
  splashHP: BiquadFilterNode
  splashGain: GainNode
  kickOsc: OscillatorNode
  kickOscGain: GainNode
  kickBP: BiquadFilterNode
  kickNoiseGain: GainNode
  // Everything created at init, so dispose() can stop sources and disconnect.
  sources: AudioScheduledSourceNode[]
  nodes: AudioNode[]
}

export class SuitAudio {
  private rig?: Rig
  // Accumulator clock from f.time (no wall clock): params refresh at ~25 Hz.
  private lastTime: number | null = null
  private acc = 0

  constructor(
    private ctx: AudioContext,
    private dest: AudioNode,
  ) {}

  // Build the whole node graph once. Safe to call again (no-op).
  init() {
    if (this.rig) return
    const ac = this.ctx
    const nodes: AudioNode[] = []
    const sources: AudioScheduledSourceNode[] = []
    const track = <T extends AudioNode>(n: T): T => {
      nodes.push(n)
      return n
    }
    const run = <T extends AudioScheduledSourceNode>(n: T): T => {
      sources.push(n)
      return n
    }

    // Suit sub-mix: gentle compressor ceiling so overlapping emitters, roar and
    // landing/boost transients never clip the shared master gain.
    const bus = track(ac.createGain())
    bus.gain.value = 0.82
    const comp = track(ac.createDynamicsCompressor())
    comp.threshold.value = -10
    comp.knee.value = 8
    comp.ratio.value = 8
    comp.attack.value = 0.004
    comp.release.value = 0.18
    bus.connect(comp)
    comp.connect(this.dest)

    // One seeded 3 s white-noise buffer, looped by every noise voice.
    const buffer = ac.createBuffer(1, ac.sampleRate * 3, ac.sampleRate)
    const data = buffer.getChannelData(0)
    const seed = rng(0x51a7)
    for (let i = 0; i < data.length; i++) data[i] = seed() * 2 - 1
    const noise = (offset: number) => {
      const src = run(ac.createBufferSource())
      src.buffer = buffer
      src.loop = true
      src.start(0, offset)
      return src
    }

    // Repulsor harmonic series ≈ 1/n^1.2 (12 harmonics) for the emitter pairs.
    const real = new Float32Array(13)
    const imag = new Float32Array(13)
    for (let n = 1; n <= 12; n++) imag[n] = 1 / Math.pow(n, 1.2)
    const repulsorWave = ac.createPeriodicWave(real, imag)
    // Warmer 1/n^1.6 growl for the boost overdrive low oscillator.
    const lowReal = new Float32Array(9)
    const lowImag = new Float32Array(9)
    for (let n = 1; n <= 8; n++) lowImag[n] = 1 / Math.pow(n, 1.6)
    const growlWave = ac.createPeriodicWave(lowReal, lowImag)

    // --- 1. Four emitter voices: boot L/R (thruster 0/1), palm L/R (2/3) -----
    const voices: Voice[] = []
    for (let i = 0; i < EMITTERS.length; i++) {
      const cfg = EMITTERS[i]
      const oscA = run(ac.createOscillator())
      const oscB = run(ac.createOscillator())
      oscA.setPeriodicWave(repulsorWave)
      oscB.setPeriodicWave(repulsorWave)
      oscA.detune.value = 6 // +6 cents
      oscB.detune.value = -7 // −7 cents → slow beating between the pair
      oscA.frequency.value = cfg.lo
      oscB.frequency.value = cfg.lo
      const filter = track(ac.createBiquadFilter())
      filter.type = 'lowpass'
      filter.frequency.value = 280 * cfg.cutoff
      filter.Q.value = cfg.q
      const gain = track(ac.createGain())
      gain.gain.value = 0
      const pan = track(ac.createStereoPanner())
      pan.pan.value = cfg.side * 0.15
      oscA.connect(filter)
      oscB.connect(filter)
      filter.connect(gain)
      gain.connect(pan)
      pan.connect(bus)
      oscA.start()
      oscB.start()
      voices.push({
        index: cfg.index,
        side: cfg.side,
        lo: cfg.lo,
        hi: cfg.hi,
        cutoff: cfg.cutoff,
        level: cfg.level,
        exp: cfg.exp,
        oscA,
        oscB,
        filter,
        gain,
        pan,
      })
    }

    // --- 2. Shared noise bed: wind, buffeting, boost roar, proximity ---------
    // Wind: lowpass noise whose cutoff and gain both rise with speed².
    const windSrc = noise(0)
    const windLP = track(ac.createBiquadFilter())
    windLP.type = 'lowpass'
    windLP.frequency.value = 300
    windLP.Q.value = 0.7
    const windGain = track(ac.createGain())
    windGain.gain.value = 0
    windSrc.connect(windLP)
    windLP.connect(windGain)
    windGain.connect(bus)

    // Buffeting: 30–80 Hz rumble (low band → high gain compensates the small
    // noise energy that survives such a narrow lowpass).
    const buffetSrc = noise(0.75)
    const buffetLP = track(ac.createBiquadFilter())
    buffetLP.type = 'lowpass'
    buffetLP.frequency.value = 30
    buffetLP.Q.value = 1.2
    const buffetGain = track(ac.createGain())
    buffetGain.gain.value = 0
    buffetSrc.connect(buffetLP)
    buffetLP.connect(buffetGain)
    buffetGain.connect(bus)

    // Boost overdrive roar: bandpass noise + low growl oscillator.
    const roarSrc = noise(1.5)
    const roarBP = track(ac.createBiquadFilter())
    roarBP.type = 'bandpass'
    roarBP.frequency.value = 420
    roarBP.Q.value = 0.8
    const roarNoiseGain = track(ac.createGain())
    roarNoiseGain.gain.value = 0
    roarSrc.connect(roarBP)
    roarBP.connect(roarNoiseGain)
    roarNoiseGain.connect(bus)
    const roarOsc = run(ac.createOscillator())
    roarOsc.setPeriodicWave(growlWave)
    roarOsc.frequency.value = 50
    const roarLP = track(ac.createBiquadFilter())
    roarLP.type = 'lowpass'
    roarLP.frequency.value = 360
    roarLP.Q.value = 1.0
    const roarOscGain = track(ac.createGain())
    roarOscGain.gain.value = 0
    roarOsc.connect(roarLP)
    roarLP.connect(roarOscGain)
    roarOscGain.connect(bus)
    roarOsc.start()

    // Proximity wash: one source feeding a land lowpass and a water-spray bandpass.
    const proxSrc = noise(2.25)
    const groundLP = track(ac.createBiquadFilter())
    groundLP.type = 'lowpass'
    groundLP.frequency.value = 220
    groundLP.Q.value = 0.8
    const groundGain = track(ac.createGain())
    groundGain.gain.value = 0
    proxSrc.connect(groundLP)
    groundLP.connect(groundGain)
    groundGain.connect(bus)
    const sprayBP = track(ac.createBiquadFilter())
    sprayBP.type = 'bandpass'
    sprayBP.frequency.value = 1300
    sprayBP.Q.value = 0.7
    const sprayGain = track(ac.createGain())
    sprayGain.gain.value = 0
    proxSrc.connect(sprayBP)
    sprayBP.connect(sprayGain)
    sprayGain.connect(bus)

    // --- 3. Pre-built one-shot pool ------------------------------------------
    // Thud slots (land / bounce): sine thump + short lowpassed noise burst.
    // Sources run continuously with zero gain; events only rewrite envelopes.
    const makeThud = (offset: number): ThudSlot => {
      const osc = run(ac.createOscillator())
      osc.type = 'sine'
      osc.frequency.value = 80
      const oscGain = track(ac.createGain())
      oscGain.gain.value = 0
      osc.connect(oscGain)
      oscGain.connect(bus)
      osc.start()
      const src = noise(offset)
      const noiseLP = track(ac.createBiquadFilter())
      noiseLP.type = 'lowpass'
      noiseLP.frequency.value = 260
      noiseLP.Q.value = 0.8
      const noiseGain = track(ac.createGain())
      noiseGain.gain.value = 0
      src.connect(noiseLP)
      noiseLP.connect(noiseGain)
      noiseGain.connect(bus)
      return { osc, oscGain, noiseLP, noiseGain, freeAt: 0 }
    }
    const thuds = [makeThud(0.41), makeThud(1.37)]

    // Water splash: highpass noise with a downward filter sweep.
    const splashSrc = noise(2.13)
    const splashHP = track(ac.createBiquadFilter())
    splashHP.type = 'highpass'
    splashHP.frequency.value = 1800
    splashHP.Q.value = 0.7
    const splashGain = track(ac.createGain())
    splashGain.gain.value = 0
    splashSrc.connect(splashHP)
    splashHP.connect(splashGain)
    splashGain.connect(bus)

    // Boost kick: low sine thump + bandpass noise whoosh.
    const kickSrc = noise(0.89)
    const kickOsc = run(ac.createOscillator())
    kickOsc.type = 'sine'
    kickOsc.frequency.value = 110
    const kickOscGain = track(ac.createGain())
    kickOscGain.gain.value = 0
    kickOsc.connect(kickOscGain)
    kickOscGain.connect(bus)
    kickOsc.start()
    const kickBP = track(ac.createBiquadFilter())
    kickBP.type = 'bandpass'
    kickBP.frequency.value = 700
    kickBP.Q.value = 1.1
    const kickNoiseGain = track(ac.createGain())
    kickNoiseGain.gain.value = 0
    kickSrc.connect(kickBP)
    kickBP.connect(kickNoiseGain)
    kickNoiseGain.connect(bus)

    this.rig = {
      bus,
      comp,
      voices,
      windLP,
      windGain,
      buffetLP,
      buffetGain,
      roarBP,
      roarNoiseGain,
      roarOsc,
      roarLP,
      roarOscGain,
      groundLP,
      groundGain,
      sprayBP,
      sprayGain,
      thuds,
      splashHP,
      splashGain,
      kickOsc,
      kickOscGain,
      kickBP,
      kickNoiseGain,
      sources,
      nodes,
    }
    this.lastTime = null
    this.acc = UPDATE_DT
  }

  // Called every frame; cheap scalar accumulation and an early return until
  // 40 ms of simulated flight time (f.time) have passed, then a param refresh.
  update(f: Flyer, cockpit: boolean) {
    const rig = this.rig
    if (!rig) return
    const prev = this.lastTime
    const now = fin(f.time, prev ?? 0)
    if (prev === null) {
      this.lastTime = now
      this.acc = UPDATE_DT
    } else {
      let dt = now - prev
      this.lastTime = now
      // Flight restart (time jumps back) or a long hitch: refresh immediately.
      if (!(dt >= 0) || dt > 0.3) dt = UPDATE_DT
      this.acc += dt
    }
    if (this.acc < UPDATE_DT) return
    this.acc = Math.min(this.acc - UPDATE_DT, UPDATE_DT * 0.5)
    this.apply(f, cockpit, rig, this.ctx.currentTime)
  }

  // Silence all continuous layers when switching back to an aircraft.
  hush() {
    const rig = this.rig
    if (!rig) return
    this.silence(rig, this.ctx.currentTime)
    this.lastTime = null
    this.acc = 0
  }

  // One-shot hook. `strength` 1 = normal (soft landing, full water contact,
  // boost start); clamped to [0, 1.5], non-finite treated as 1.
  event(type: SuitSoundEvent, strength = 1) {
    const r = this.rig
    if (!r || this.ctx.state === 'closed') return
    const k = Number.isFinite(strength) ? clamp(strength, 0, 1.5) : 1
    if (k <= 0.02) return
    const t = this.ctx.currentTime
    if (type === 'land') this.thud(r, t, k, false)
    else if (type === 'bounce') this.thud(r, t, k * 0.62, true)
    else if (type === 'water') this.splash(r, t, k)
    else if (type === 'boost') this.boostKick(r, t, k)
  }

  dispose() {
    const r = this.rig
    if (r) {
      for (let i = 0; i < r.sources.length; i++) {
        try {
          r.sources[i].stop()
        } catch {
          // Already stopped or never started: nothing to do.
        }
      }
      for (let i = 0; i < r.nodes.length; i++) {
        try {
          r.nodes[i].disconnect()
        } catch {
          // Already disconnected.
        }
      }
      this.rig = undefined
    }
    this.lastTime = null
    this.acc = 0
  }

  private silence(r: Rig, t: number) {
    for (let i = 0; i < r.voices.length; i++) r.voices[i].gain.gain.setTargetAtTime(0, t, 0.04)
    r.windGain.gain.setTargetAtTime(0, t, 0.04)
    r.buffetGain.gain.setTargetAtTime(0, t, 0.04)
    r.roarNoiseGain.gain.setTargetAtTime(0, t, 0.04)
    r.roarOscGain.gain.setTargetAtTime(0, t, 0.04)
    r.groundGain.gain.setTargetAtTime(0, t, 0.04)
    r.sprayGain.gain.setTargetAtTime(0, t, 0.04)
  }

  // Pure mapping suit telemetry → audio params. No allocations: only scalar
  // reads and setTargetAtTime calls (τ 0.045–0.10 s).
  private apply(f: Flyer, cockpit: boolean, r: Rig, t: number) {
    const s = f.suit
    if (!s) {
      this.silence(r, t)
      return
    }
    // Helmet visor / cockpit mode: suit-mounted emitters stay present while
    // outside air layers are muffled; body-felt rumble is damped less.
    const ext = cockpit ? 0.56 : 1 // wind, boost roar noise, proximity
    const body = cockpit ? 0.76 : 1 // buffeting
    const inner = cockpit ? 0.92 : 1 // emitter voices
    const tone = clamp(fin(f.plane.sound, 1), 0.6, 1.8)

    // Thruster outputs (0..1 fractions): boots L/R = 0/1, palms L/R = 2/3.
    const th = s.thruster
    const e0 = th ? clamp(fin(th[0]), 0, 1) : 0
    const e1 = th ? clamp(fin(th[1]), 0, 1) : 0
    const e2 = th ? clamp(fin(th[2]), 0, 1) : 0
    const e3 = th ? clamp(fin(th[3]), 0, 1) : 0

    for (let i = 0; i < r.voices.length; i++) {
      const v = r.voices[i]
      const e = i === 0 ? e0 : i === 1 ? e1 : i === 2 ? e2 : e3
      const freq = (v.lo + (v.hi - v.lo) * e) * tone
      v.oscA.frequency.setTargetAtTime(freq, t, 0.05)
      v.oscB.frequency.setTargetAtTime(freq, t, 0.05)
      v.filter.frequency.setTargetAtTime((280 + 4200 * e) * v.cutoff, t, 0.06)
      v.gain.gain.setTargetAtTime(v.level * Math.pow(e, v.exp) * inner, t, 0.045)
      // Sideways/side thrust keeps a faint stereo placement; full thrust ±0.6.
      v.pan.pan.setTargetAtTime(v.side * 0.6 * (0.25 + 0.75 * e), t, 0.07)
    }

    // Wind: normalised airspeed v = speed / 150 m/s (≈ dry top speed); cutoff
    // and gain both grow with v² and exceed 1 during supersonic boost.
    const v = clamp(Math.max(0, fin(f.speed, 0)) / 150, 0, 2.6)
    const v2 = v * v
    r.windLP.frequency.setTargetAtTime(300 + 5200 * clamp(v2 * 0.32, 0, 1), t, 0.1)
    r.windGain.gain.setTargetAtTime(0.26 * Math.min(v2, 2.2) * ext, t, 0.09)

    // Buffeting: |gLoad − 1| (deviation from 1 g), boost and the transonic bump.
    const gLoad = clamp(fin(s.gLoad, 1), -4, 9)
    const boostDrive = clamp(Math.max(fin(s.boost, 0), s.boosting ? 0.65 : 0), 0, 1)
    const mach = clamp(fin(s.mach, 0), 0, 3)
    const shock = smooth(0.82, 1.05, mach) * (1 - 0.35 * smooth(1.15, 1.6, mach))
    const buffet = clamp(Math.abs(gLoad - 1) * 0.2 + boostDrive * 0.45 + shock * 0.35, 0, 1.15)
    r.buffetLP.frequency.setTargetAtTime(30 + 50 * Math.min(1, buffet), t, 0.09)
    r.buffetGain.gain.setTargetAtTime(1.9 * buffet * body, t, 0.07)

    // Boost overdrive roar: opens immediately while boosting (0.65) and then
    // tracks the spooled overdrive fraction; bandpass and growl sweep upward.
    r.roarBP.frequency.setTargetAtTime(420 + 1150 * boostDrive, t, 0.08)
    r.roarBP.Q.setTargetAtTime(0.8 + 0.5 * boostDrive, t, 0.1)
    r.roarNoiseGain.gain.setTargetAtTime(0.62 * Math.pow(boostDrive, 1.25) * ext, t, 0.045)
    r.roarOsc.frequency.setTargetAtTime(50 + 58 * boostDrive, t, 0.06)
    r.roarLP.frequency.setTargetAtTime(360 + 520 * boostDrive, t, 0.08)
    r.roarOscGain.gain.setTargetAtTime(
      0.09 * Math.pow(boostDrive, 1.3) * (0.7 + 0.3 * ext),
      t,
      0.05,
    )

    // Ground / water proximity: fades in below 18 m AGL, scaled by boot
    // downdraft and sink rate. world.height ≤ 0 means sea → water spray.
    const h = fin(f.world.height(f.pos.x, f.pos.z), 50)
    const waterMix = 1 - smooth(0.05, 1.5, h)
    const agl = Math.max(0, fin(f.agl, 100))
    const near = Math.pow(1 - clamp(agl / 18), 1.7)
    const bootAvg = (e0 + e1) * 0.5
    const sink = clamp(-fin(f.vel.y, 0) / 12, 0, 1)
    const prox = near * clamp(bootAvg * 0.8 + sink * 0.35, 0, 1)
    r.groundLP.frequency.setTargetAtTime(220 + 180 * prox, t, 0.1)
    r.groundGain.gain.setTargetAtTime(0.46 * prox * (1 - waterMix) * ext, t, 0.08)
    r.sprayBP.frequency.setTargetAtTime(1300 + 900 * prox, t, 0.1)
    r.sprayGain.gain.setTargetAtTime(0.24 * prox * waterMix * ext, t, 0.08)
  }

  // Landing thud (sine ≈ 92 → 37 Hz + lowpassed noise burst) or a softer
  // double contact for a bounce. Two alternating slots let events overlap.
  private thud(r: Rig, t: number, k: number, double: boolean) {
    const slot = r.thuds[0].freeAt <= r.thuds[1].freeAt ? r.thuds[0] : r.thuds[1]
    slot.freeAt = t + (double ? 0.34 : 0.42)
    const peak = 0.4 * k
    const burst = 0.42 * k
    const oscG = slot.oscGain.gain
    const noiseG = slot.noiseGain.gain
    const f = slot.osc.frequency
    resetParam(oscG, t)
    resetParam(noiseG, t)
    if (!double) {
      f.cancelScheduledValues(t)
      f.setValueAtTime(92, t)
      f.exponentialRampToValueAtTime(37, t + 0.3)
      oscG.linearRampToValueAtTime(peak, t + 0.007)
      oscG.exponentialRampToValueAtTime(0.0001, t + 0.36)
      oscG.setValueAtTime(0, t + 0.37)
      noiseG.linearRampToValueAtTime(burst, t + 0.004)
      noiseG.exponentialRampToValueAtTime(0.0001, t + 0.12)
      noiseG.setValueAtTime(0, t + 0.13)
    } else {
      // Bounce: two quick decaying bumps as the suit absorbs the contact.
      const gap = 0.105
      f.cancelScheduledValues(t)
      f.setValueAtTime(106, t)
      f.exponentialRampToValueAtTime(46, t + 0.07)
      f.setValueAtTime(100, t + gap)
      f.exponentialRampToValueAtTime(42, t + gap + 0.2)
      oscG.linearRampToValueAtTime(peak, t + 0.007)
      oscG.exponentialRampToValueAtTime(0.0001, t + 0.075)
      oscG.setValueAtTime(0.0001, t + gap)
      oscG.linearRampToValueAtTime(peak * 0.6, t + gap + 0.007)
      oscG.exponentialRampToValueAtTime(0.0001, t + gap + 0.22)
      oscG.setValueAtTime(0, t + gap + 0.23)
      noiseG.linearRampToValueAtTime(burst, t + 0.004)
      noiseG.exponentialRampToValueAtTime(0.0001, t + 0.08)
      noiseG.setValueAtTime(0.0001, t + gap)
      noiseG.linearRampToValueAtTime(burst * 0.55, t + gap + 0.004)
      noiseG.exponentialRampToValueAtTime(0.0001, t + gap + 0.11)
      noiseG.setValueAtTime(0, t + gap + 0.12)
    }
  }

  // Water splash: highpass noise sweeping 2200 → 650 Hz over ~0.33 s.
  private splash(r: Rig, t: number, k: number) {
    const g = r.splashGain.gain
    const hp = r.splashHP.frequency
    resetParam(g, t)
    hp.cancelScheduledValues(t)
    hp.setValueAtTime(2200, t)
    hp.exponentialRampToValueAtTime(650, t + 0.28)
    g.linearRampToValueAtTime(0.34 * k, t + 0.014)
    g.exponentialRampToValueAtTime(0.0001, t + 0.33)
    g.setValueAtTime(0, t + 0.34)
  }

  // Boost kick: low thump (118 → 43 Hz) plus a bandpass whoosh opening to
  // 1.75 kHz and settling back, ~0.45 s total — the loudest transient.
  private boostKick(r: Rig, t: number, k: number) {
    const og = r.kickOscGain.gain
    const ng = r.kickNoiseGain.gain
    const of = r.kickOsc.frequency
    const bf = r.kickBP.frequency
    resetParam(og, t)
    resetParam(ng, t)
    of.cancelScheduledValues(t)
    of.setValueAtTime(118, t)
    of.exponentialRampToValueAtTime(43, t + 0.34)
    og.linearRampToValueAtTime(0.36 * k, t + 0.012)
    og.exponentialRampToValueAtTime(0.0001, t + 0.42)
    og.setValueAtTime(0, t + 0.43)
    bf.cancelScheduledValues(t)
    bf.setValueAtTime(520, t)
    bf.exponentialRampToValueAtTime(1750, t + 0.12)
    bf.exponentialRampToValueAtTime(580, t + 0.44)
    ng.linearRampToValueAtTime(0.3 * k, t + 0.045)
    ng.exponentialRampToValueAtTime(0.0001, t + 0.46)
    ng.setValueAtTime(0, t + 0.47)
  }
}
