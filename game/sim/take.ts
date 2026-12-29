import { Vector3 } from 'three'
import { DT, type Flight, type Phase, type Cue } from './flight'
import { bones, makePose, Airbrakes } from './pose'
import { Sash } from './sash'
import { clamp } from './math'

const seconds = 8
const capacity = Math.round(seconds / DT) + 1
const keys = [
  'time',
  'yaw',
  'pitch',
  'speed',
  'height',
  'ground',
  'horizontal',
  'mach',
  'thrust',
  'glide',
  'bank',
  'roll',
  'burn',
  'launch',
  'boom',
  'density',
  'charge',
] as const
const vectors = ['p', 'v', 'accel', 'aim'] as const
const flaps = ['backL', 'backR', 'legL', 'legR'] as const
const phases: Phase[] = ['walk', 'jump', 'fall', 'fly', 'off']
const flags = ['preparing', 'coasting', 'overWater', 'dhor'] as const

/** Only data consumed by the renderer and sound. No physics worlds or
 * input state are shared between the last few seconds and live flight. */
type ImageFields =
  (typeof keys)[number] | (typeof vectors)[number] | (typeof flags)[number] | 'phase' | 'powered'
export type FlightImage = { -readonly [K in ImageFields]: Flight[K] } & {
  body: Pick<Flight['body'], 'pose' | 'brakes'>
  hammer: Pick<Flight['hammer'], 'tension' | 'load' | 'draw'>
  sash: Sash
}

function makeImage(): FlightImage {
  return {
    time: 0,
    yaw: 0,
    pitch: 0,
    speed: 0,
    height: 0,
    ground: 0,
    horizontal: 0,
    mach: 0,
    thrust: 0,
    glide: 0,
    bank: 0,
    roll: 0,
    burn: 0,
    launch: 0,
    boom: 0,
    density: 1,
    charge: 0,
    p: new Vector3(),
    v: new Vector3(),
    accel: new Vector3(),
    aim: new Vector3(),
    preparing: false,
    coasting: false,
    overWater: false,
    dhor: false,
    phase: 'walk',
    get powered() {
      return this.phase === 'fly'
    },
    body: { pose: makePose(), brakes: new Airbrakes() },
    hammer: { tension: 0, load: 0, draw: 0 },
    sash: new Sash(),
  }
}
type Pulse = { key: Cue; strength: number }
type Observer = (image: FlightImage, events: ReadonlyArray<Pulse>) => void

/** A fixed-size, tick-accurate instant replay. Read the original orientations
 * even during a crash. Never re-simulate input or move the live ragdoll. */
export class Take {
  readonly image = makeImage()
  private readonly stride =
    keys.length +
    3 * vectors.length +
    flags.length +
    2 + // clock and phase
    3 + // hammer tension, load and draw
    flaps.length +
    bones.length * 7 +
    this.image.sash.strands.reduce((n, s) => n + 9 * s.length, 0)
  private readonly data = new Float64Array(capacity * this.stride)
  private readonly events: Pulse[][] = Array.from({ length: capacity }, () => [])
  private pending: Pulse[] = []
  private next = 0
  private count = 0
  private frame = 0
  private fraction = 0
  private rateIndex = 1
  private readonly rates = [0.25, 0.5, 1]
  active = false
  running = false
  clock = 0
  startYaw = 0
  get available() {
    return this.count > 1
  }
  get duration() {
    return Math.max(0, this.count - 1) * DT
  }
  get position() {
    return this.frame * DT
  }
  get rate() {
    return this.rates[this.rateIndex]
  }
  cycleRate() {
    this.rateIndex = (this.rateIndex + 1) % this.rates.length
  }
  clear() {
    this.close()
    this.next = this.count = this.frame = 0
    this.pending.length = 0
  }
  note(key: Cue, strength: number) {
    if (!this.active) this.pending.push({ key, strength })
  }
  record(f: Flight, clock: number) {
    if (this.active) return
    const d = this.data
    let i = this.next * this.stride
    d[i++] = clock
    for (const k of keys) d[i++] = f[k]
    for (const k of vectors) {
      f[k].toArray(d, i)
      i += 3
    }
    for (const k of flags) d[i++] = Number(f[k])
    d[i++] = phases.indexOf(f.phase)
    d[i++] = f.hammer.tension
    d[i++] = f.hammer.load
    d[i++] = f.hammer.draw
    for (const k of flaps) d[i++] = f.body.brakes[k]
    for (const b of bones) {
      f.body.pose[b].p.toArray(d, i)
      f.body.pose[b].q.toArray(d, i + 3)
      i += 7
    }
    if (f.dhor)
      for (const tail of f.sash.strands)
        for (const joint of tail) {
          joint.p.toArray(d, i)
          joint.across.toArray(d, i + 3)
          joint.tangent.toArray(d, i + 6)
          i += 9
        }
    const old = this.events[this.next]
    this.events[this.next] = this.pending
    old.length = 0
    this.pending = old
    this.count = Math.min(this.count + 1, capacity)
    this.next = (this.next + 1) % capacity
  }
  private read(frame: number) {
    this.frame = frame
    const slot = (this.next + capacity - this.count + frame) % capacity
    const f = this.image,
      d = this.data
    let i = slot * this.stride
    this.clock = d[i++]
    for (const k of keys) f[k] = d[i++]
    for (const k of vectors) {
      f[k].fromArray(d, i)
      i += 3
    }
    for (const k of flags) f[k] = !!d[i++]
    f.phase = phases[d[i++]]
    f.hammer.tension = d[i++]
    f.hammer.load = d[i++]
    f.hammer.draw = d[i++]
    for (const k of flaps) f.body.brakes[k] = d[i++]
    for (const b of bones) {
      f.body.pose[b].p.fromArray(d, i)
      f.body.pose[b].q.fromArray(d, i + 3)
      i += 7
    }
    if (f.dhor)
      for (const tail of f.sash.strands)
        for (const joint of tail) {
          joint.p.fromArray(d, i)
          joint.across.fromArray(d, i + 3)
          joint.tangent.fromArray(d, i + 6)
          i += 9
        }
    return this.events[slot]
  }
  open() {
    if (!this.available) return false
    this.active = this.running = true
    this.fraction = 0
    this.read(0)
    this.startYaw = this.image.horizontal > 6 ? Math.atan2(this.image.v.x, -this.image.v.z) : this.image.yaw
    return true
  }
  close() {
    this.active = this.running = false
  }
  /** Inspect recorded poses without seeking, playing cues or losing a
   * fractional tick of playback. The visitor borrows the current image. */
  inspect(visit: (image: FlightImage, time: number) => void) {
    if (!this.active) return
    const at = this.frame
    try {
      for (let i = 0; i < this.count; i++) {
        this.read(i)
        visit(this.image, this.position)
      }
    } finally {
      this.read(at)
    }
  }
  seek(second: number, trace?: (frame: FlightImage) => void) {
    if (!this.active || !Number.isFinite(second)) return
    const target = clamp(Math.round(second / DT), 0, this.count - 1)
    this.fraction = 0
    this.running = false
    if (trace) {
      // Restore trails from recorded positions, even on backwards seeks.
      for (let n = Math.max(0, target - Math.ceil(1.95 / DT)); n <= target; n++) {
        this.read(n)
        trace(this.image)
      }
    } else this.read(target)
  }
  advance(dt: number, notify: Observer) {
    if (!this.active || !this.running) return
    this.fraction += (dt * this.rate) / DT
    while (this.fraction >= 1 && this.frame < this.count - 1) {
      this.fraction--
      const pulses = this.read(this.frame + 1)
      notify(this.image, pulses)
    }
    if (this.frame >= this.count - 1) this.running = false
  }
}
