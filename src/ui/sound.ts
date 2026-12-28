import { clamp, rng } from '../simulation/math'
import type { Flight } from '../simulation/flight'

// Synthesised propeller pulses and filtered air noise. No audio files or
// music. The context is created on a user gesture, never during load.
export class EngineAudio {
  ctx?: AudioContext
  master?: GainNode
  engine?: GainNode
  tone?: OscillatorNode
  wind?: GainNode
  filter?: BiquadFilterNode
  enabled = true
  init() {
    if (!this.enabled) return
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {})
      return
    }
    try {
      const ac = new AudioContext()
      this.ctx = ac
      const out = ac.createGain()
      out.gain.value = 0
      out.connect(ac.destination)
      this.master = out
      const tone = ac.createOscillator(),
        gain = ac.createGain()
      const mag = new Float32Array([0, 0.72, 0.46, 0.12, 0.21, 0.06, 0.044, 0.023, 0.05, 0.011])
      tone.setPeriodicWave(ac.createPeriodicWave(new Float32Array(mag.length), mag))
      tone.frequency.value = 33
      gain.gain.value = 0
      tone.connect(gain)
      gain.connect(out)
      tone.start()
      this.tone = tone
      this.engine = gain
      const buffer = ac.createBuffer(1, ac.sampleRate * 3, ac.sampleRate)
      const floats = buffer.getChannelData(0),
        r = rng(8041)
      for (let i = 0; i < floats.length; i++) floats[i] = r() * 2 - 1
      const src = ac.createBufferSource(),
        filter = ac.createBiquadFilter(),
        wind = ac.createGain()
      src.buffer = buffer
      src.loop = true
      filter.type = 'lowpass'
      filter.frequency.value = 720
      wind.gain.value = 0.01
      src.connect(filter)
      filter.connect(wind)
      wind.connect(out)
      src.start()
      this.wind = wind
      this.filter = filter
    } catch {
      this.enabled = false
    }
  }
  volume(play: boolean) {
    if (!this.master || !this.ctx) return
    this.master.gain.setTargetAtTime(play && this.enabled ? 0.81 : 0, this.ctx.currentTime, 0.054)
  }
  update(f: Flight, cockpit: boolean) {
    if (!this.ctx || !this.enabled) return
    const t = this.ctx.currentTime,
      p = f.engine,
      v = clamp(f.speed / 99),
      b = f.burner
    this.tone!.frequency.setTargetAtTime(
      (23 + p * 39 + v * 13 + Math.sin(t * 7) * 0.28) * f.plane.sound,
      t,
      0.088,
    )
    this.engine!.gain.setTargetAtTime((0.039 + 0.131 * p) * (cockpit ? 0.72 : 1), t, 0.15)
    this.wind!.gain.setTargetAtTime(
      (0.033 + v * v * 0.31 + f.brake * 0.09 * v + b * (0.12 + 0.22 * v)) * (cockpit ? 0.56 : 1),
      t,
      0.12,
    )
    this.filter!.frequency.setTargetAtTime(386 + v * 886 + b * 900, t, 0.18)
  }
  ping() {
    if (!this.ctx || !this.enabled) return
    const a = this.ctx,
      t = a.currentTime,
      osc = a.createOscillator(),
      vol = a.createGain()
    osc.frequency.value = 820
    osc.frequency.exponentialRampToValueAtTime(1420, t + 0.13)
    vol.gain.value = 0.08
    vol.gain.exponentialRampToValueAtTime(0.0001, t + 0.26)
    osc.connect(vol)
    vol.connect(this.master!)
    osc.start()
    osc.stop(t + 0.27)
  }
}
