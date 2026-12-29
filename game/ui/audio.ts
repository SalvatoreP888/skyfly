import { random, smooth } from '../sim/math'
import type { FlightImage } from '../sim/take'
import type { Cue } from '../sim/flight'
import type { Options } from './overlay'

type Voice = { gain: GainNode; filter: BiquadFilterNode }
/** An engine, wind, surface and short physical events, all synthesized locally. */
export class Sound {
  private context?: AudioContext
  private master!: GainNode
  private buffer!: AudioBuffer
  private voices: Voice[] = []
  private fan!: OscillatorNode
  private motor!: GainNode
  private then = -1
  private live = false
  constructor(private options: Options) {}
  unlock() {
    if (!this.options.audio || !window.AudioContext) return
    try {
      if (!this.context) this.create()
      if (this.context?.state !== 'running') void this.context?.resume().catch(() => {})
    } catch {
      /* Gameplay can continue without an audio device. */
    }
  }
  private create() {
    const ctx = (this.context = new AudioContext())
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -12
    limiter.ratio.value = 6
    limiter.connect(ctx.destination)
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.master.connect(limiter)
    const r = random(74)
    this.buffer = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate)
    const v = this.buffer.getChannelData(0)
    for (let i = 0; i < v.length; i++) v[i] = 2 * r() - 1
    for (let i = 0; i < 4; i++) {
      const wind = ctx.createBufferSource(),
        filter = ctx.createBiquadFilter(),
        gain = ctx.createGain()
      filter.type = i === 0 ? 'lowpass' : 'bandpass'
      filter.Q.value = i === 1 ? 1.5 : 0.74
      gain.gain.value = 0
      wind.buffer = this.buffer
      wind.loop = true
      wind.connect(filter).connect(gain).connect(this.master)
      wind.start(0, 0.61 * i)
      this.voices.push({ gain, filter })
    }
    this.fan = ctx.createOscillator()
    this.fan.type = 'triangle'
    this.motor = ctx.createGain()
    this.motor.gain.value = 0
    this.fan.connect(this.motor).connect(this.master)
    this.fan.start()
  }
  volume(live: boolean) {
    this.live = live
    if (!this.context) return
    const target = live && this.options.audio ? 0.15 * (this.options.volume + 1) : 0
    this.master.gain.setTargetAtTime(target, this.context.currentTime, 0.03)
  }
  update(f: FlightImage) {
    if (!this.live || !this.context || !this.options.audio) return
    const t = this.context.currentTime
    if (t - this.then < 0.025) return
    this.then = t
    const q = f.speed * Math.sqrt(f.density),
      wind = q / (q + 105)
    const burn = f.burn,
      thrust = f.powered ? f.thrust : 0
    const flutter = 1 + 0.016 * Math.sin(f.time * 33)
    const sync = (i: number, freq: number, gain: number) => {
      this.voices[i].filter.frequency.setTargetAtTime(freq, t, 0.057)
      this.voices[i].gain.gain.setTargetAtTime(gain, t, !f.powered && i < 2 ? 0.014 : 0.061)
    }
    if (f.dhor) {
      const pulse = 0.5 + 0.5 * Math.sin(29 * f.time + Math.sin(f.time * 51))
      sync(0, 103 + thrust * 83 + burn * 91, thrust * (1.4 + 0.38 * burn))
      sync(1, (3070 + 930 * pulse) * flutter, (0.032 + 0.089 * pulse) * thrust * (0.67 + 0.5 * burn))
    } else {
      sync(0, 141 + thrust * 205 + burn * 403, thrust * (0.86 + 0.34 * burn))
      sync(1, (316 + thrust * 659 + burn * 610) * flutter, 0.125 * thrust)
    }
    sync(2, 260 + 1270 * wind, (0.015 * f.density + 0.42 * wind) * (0.98 - 0.57 * f.boom))
    const proximity = 1 - smooth(3, 37, f.height)
    sync(3, f.overWater ? 2760 : 420, wind * (proximity * 0.38 + 0.21 * smooth(0.2, 0, Math.abs(f.mach - 1))))
    this.motor.gain.setTargetAtTime(thrust * 0.083, t, f.powered ? 0.05 : 0.015)
    this.fan.frequency.setTargetAtTime(
      (f.dhor ? 51 + thrust * 46 + 36 * burn : 84 + thrust * 82 + 144 * burn) * flutter,
      t,
      0.085,
    )
  }
  cue(name: Cue, intensity: number) {
    const ctx = this.context
    if (!ctx || !this.options.audio || !this.live) return
    const event = (
      start: number,
      end: number,
      amplitude: number,
      duration: number,
      tone = false,
      delay = 0,
    ) => {
      const t = ctx.currentTime + delay
      const envelope = ctx.createGain()
      envelope.gain.setValueAtTime(0.0001, t)
      envelope.gain.exponentialRampToValueAtTime(amplitude, t + 0.012)
      envelope.gain.exponentialRampToValueAtTime(0.0001, t + duration)
      envelope.connect(this.master)
      if (tone) {
        const oscillator = ctx.createOscillator()
        oscillator.frequency.setValueAtTime(start, t)
        oscillator.frequency.exponentialRampToValueAtTime(end, t + duration * 0.82)
        oscillator.connect(envelope)
        oscillator.start(t)
        oscillator.stop(t + duration)
      } else {
        const source = ctx.createBufferSource(),
          filter = ctx.createBiquadFilter()
        source.buffer = this.buffer
        filter.type = 'lowpass'
        filter.frequency.setValueAtTime(start, t)
        filter.frequency.exponentialRampToValueAtTime(end, t + duration)
        source.connect(filter).connect(envelope)
        source.start(t, t % 1.2)
        source.stop(t + duration)
      }
    }
    switch (name) {
      case 'charge':
        event(1250, 4400, 0.14, 0.26)
        event(this.options.dhor ? 54 : 133, this.options.dhor ? 310 : 590, 0.095, 0.29, true)
        break
      case 'launch':
      case 'reignite':
        if (this.options.dhor) {
          event(6400, 210, 0.88, 0.35)
          event(1640, 185, 0.49, 0.22, false, 0.063)
          event(196, 39, 0.71, 0.77, true, 0.046)
          event(860, 71, 1.18, 1.4, false, 0.12)
          break
        }
        event(85, 282, 0.32, 0.48, true)
        event(1500, 67, 1.1, 0.94)
        event(285, 2700, 0.38, 0.54, false, 0.043)
        break
      case 'cut':
        event(276, 47, 0.23, 0.48, true)
        event(2300, 169, 0.32, 0.23)
        break
      case 'boom':
        event(4400, 110, 1, 0.39)
        event(1800, 80, 1.1, 0.76, false, 0.084)
        event(114, 38, 0.72, 0.71, true)
        break
      case 'splash':
      case 'skim':
        event(5400, 575, 0.65, 0.93)
        break
      case 'brake':
        event(3100, 690, 0.26, 0.18)
        event(274, 161, 0.12, 0.11, true, 0.085)
        event(3900, 720, 0.24, 0.13, false, 0.135)
        event(2120, 95, 0.62, 0.55)
        break
      case 'strain':
        if (this.options.dhor) {
          // The grip snaps tight, then the load reaches the cuirass.
          event(4300, 490, 0.33 * intensity, 0.14)
          event(143, 48, 0.23 * intensity, 0.34, true, 0.046)
          event(960, 90, 0.46 * intensity, 0.33, false, 0.061)
        } else {
          event(1960, 316, 0.21 * intensity, 0.12)
          event(884, 140, 0.43 * intensity, 0.21, false, 0.032)
          event(135, 66, 0.15 * intensity, 0.18, true, 0.045)
        }
        break
      case 'roll':
        event(2120, 95, 0.62, 0.55)
        event(699, 219, 0.21, 0.58, false, 0.093)
        break
      case 'step':
      case 'jump':
        event(175, 57, 0.141 * intensity, 0.154, true)
        event(1670, 68, 0.27 * intensity, 0.19)
        break
      case 'land':
      case 'slam':
      case 'scrape':
        event(155, 46, 0.44 * intensity, 0.42, true)
        event(3300, 73, 0.87 * intensity, 0.47)
        event(628, 48, 0.62 * intensity, 0.57, false, 0.058)
        break
    }
  }
}
