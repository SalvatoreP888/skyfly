import { clamp } from '../sim/math'

/** Indices for the W3C standard mapping. Ignore unknown layouts instead of
 * interpreting a pedal, hat or auxiliary trigger as a shutdown command. */
export const Pad = {
  A: 0,
  B: 1,
  X: 2,
  Y: 3,
  left: 4,
  right: 5,
  descend: 6,
  climb: 7,
  select: 8,
  start: 9,
  boost: 10,
  look: 11,
  up: 12,
  down: 13,
  prev: 14,
  next: 15,
} as const

function sample(value: number | undefined) {
  return value !== undefined && Number.isFinite(value) ? clamp(value, -1, 1) : 0
}

export class Stick {
  x = 0
  y = 0
  read(x: number, y: number) {
    const length = Math.hypot(x, y)
    const t = clamp((length - 0.145) / 0.855)
    if (!t) {
      this.x = this.y = 0
      return
    }
    // Radial dead zone, soft center for threading a gap, full throw at
    // the rim. Normalize diagonal input even on square-gated controllers.
    const power = (t * (0.55 + 0.45 * t * t)) / length
    this.x = Math.abs(x) < 0.04 ? 0 : x * power
    this.y = Math.abs(y) < 0.04 ? 0 : y * power
  }
}

export class Controller {
  readonly move = new Stick()
  readonly aim = new Stick()
  index = -1
  lift = 0
  private mask = 0
  private edges = 0
  private blocked = 0
  private disabled = false
  held(index: number) {
    return !!(this.mask & ~this.blocked & (1 << index))
  }
  pressed(index: number) {
    return !!(this.edges & (1 << index))
  }
  block() {
    // A press used to launch or select a menu item is never also a
    // command to brake or cut power when the same frame starts flight.
    this.blocked = this.mask
    this.edges = 0
  }
  get active() {
    return !!(this.mask || this.move.x || this.move.y || this.aim.x || this.aim.y || this.lift)
  }
  poll() {
    if (this.disabled || !navigator.getGamepads) return
    try {
      const pads = navigator.getGamepads()
      const current = pads[this.index]
      if (current?.connected && current.mapping === 'standard') {
        this.read(current)
        return
      }
      if (this.index !== -1) {
        this.read()
        return
      }
      for (const pad of pads) {
        if (pad?.connected && pad.mapping === 'standard') {
          this.read(pad)
          if (this.active) return
          this.read()
        }
      }
    } catch {
      // A permissions policy may disable the Gamepad API on embedded pages.
      this.disabled = true
      this.read()
    }
  }
  read(pad?: Pick<Gamepad, 'index' | 'buttons' | 'axes'>) {
    const index = pad?.index ?? -1
    if (index !== this.index) {
      this.index = index
      this.mask = this.blocked = 0
    }
    const axis = (n: number) => sample(pad?.axes[n])
    this.move.read(axis(0), -axis(1))
    this.aim.read(axis(2), -axis(3))
    const strength = (n: number) => clamp((sample(pad?.buttons[n]?.value) - 0.08) / 0.92)
    this.lift = strength(Pad.climb) - strength(Pad.descend)
    let mask = 0
    if (pad)
      for (let i = 0; i < Math.min(16, pad.buttons.length); i++) if (pad.buttons[i]?.pressed) mask |= 1 << i
    this.edges = mask & ~this.mask
    this.blocked &= mask
    this.mask = mask
  }
}
