import { Command, neutral, type CraftKind } from '../simulation/flight'
import { clamp } from '../simulation/math'
import { $ } from './layout'

const STICK_DZ = 0.06,
  STICK_SAT = 0.95,
  STICK_EDGE = 0.05,
  STICK_EXPO = 0.35
// Rescaled stick magnitude curve: a smoothstep edge over the first 0.05 of
// the rescaled range softens the dead-zone exit, then a blended-cubic expo
// keeps fine centred control gentle while full deflection still reaches 1.
const curveMag = (t: number) => {
  const x = clamp(t),
    u = clamp(x / STICK_EDGE),
    shaped = x * (u * u * (3 - 2 * u))
  return (1 - STICK_EXPO) * shaped + STICK_EXPO * shaped * shaped * shaped
}
const axis = (n: number) => {
  const a = Math.abs(n)
  return a <= STICK_DZ ? 0 : Math.sign(n) * curveMag((a - STICK_DZ) / (STICK_SAT - STICK_DZ))
}
// Mouse demand follows the raw pointer demand with an 80ms exponential lag,
// slew-limited so a snapped pointer cannot jerk the craft. sample() receives
// no frame dt, so one sample is taken as 1/60s (its once-per-frame cadence).
const MOUSE_ALPHA = 1 - Math.exp(-(1 / 60) / 0.08),
  MOUSE_STEP = 3 / 60
const smoothDemand = (cur: number, raw: number) => {
  const next = cur + (raw - cur) * MOUSE_ALPHA
  return cur + clamp(next - cur, -MOUSE_STEP, MOUSE_STEP)
}
type Drag = { id: number; x: number; y: number; r: number; touch: boolean }
export class Controls {
  keys = new Set<string>()
  touch =
    matchMedia('(pointer:coarse)').matches ||
    (!matchMedia('(pointer:fine)').matches && navigator.maxTouchPoints > 1)
  invert = false
  kind: CraftKind = 'prop'
  active = false
  mouseX = 0
  mouseY = 0
  mouseSmX = 0
  mouseSmY = 0
  prevStunt = false
  prevBrake = false
  steering = false
  clickId = -1
  clickX = 0
  clickY = 0
  angle = 0
  elevation = 0
  lookX = 0
  lookY = 0
  throttle: number | undefined
  liftTouch = 0
  liftNudge = 0
  brake = false
  stunt = false
  middleBrakeId = -1
  drag?: Drag
  look?: Drag
  powerId = -1
  lastButtons: boolean[] = []
  pad: Gamepad | null = null
  stickRadius = 64
  command: Command = neutral()
  constructor(
    readonly action: (act: string) => void,
    readonly getThrottle: () => number,
  ) {
    document.body.classList.toggle('touch', this.touch)
    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.code
      if (key === 'Tab') return
      const focused = e.target instanceof HTMLButtonElement
      if (focused && (key === 'Enter' || key === 'Space')) return
      if (
        this.active &&
        [
          'Space',
          'ArrowLeft',
          'ArrowRight',
          'ArrowDown',
          'ArrowUp',
          'KeyW',
          'KeyS',
          'KeyD',
          'KeyA',
          'KeyQ',
          'KeyE',
          'KeyF',
          'KeyX',
          'ShiftLeft',
          'ShiftRight',
        ].includes(key)
      ) {
        e.preventDefault()
        if (key === 'KeyF' && this.kind !== 'suit') this.throttle = 1
        if (
          this.steering &&
          ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD'].includes(key)
        )
          this.action('steer')
        this.keys.add(key)
      }
      if (!e.repeat) {
        const events: Record<string, string> = {
          Escape: 'back',
          KeyP: 'pause',
          Enter: 'enter',
          Space: 'space',
          KeyC: 'camera',
          KeyH: 'hud',
          KeyR: 'reset',
          KeyM: 'map',
          KeyV: 'sound',
          KeyT: 'steer',
          Slash: 'controls',
          ArrowLeft: 'left',
          ArrowRight: 'right',
          ArrowUp: 'up',
          ArrowDown: 'down',
          KeyL: 'light',
          KeyB: 'retry',
          KeyZ: 'stabilizer',
        }
        if (events[key]) {
          e.preventDefault()
          this.action(events[key])
        }
      }
    })
    window.addEventListener('blur', () => this.stopRumble())
    window.addEventListener('gamepaddisconnected', () => this.stopRumble())
    window.addEventListener('keyup', (e) => this.keys.delete(e.code))
    const world = $('world')
    world.addEventListener('contextmenu', (e) => e.preventDefault())
    world.addEventListener(
      'wheel',
      (e) => {
        if (!this.active || e.ctrlKey || e.metaKey) return
        e.preventDefault()
        if (this.kind === 'suit') {
          // The suit has no persistent throttle: the wheel gives a decaying
          // climb (wheel up) or sink (wheel down) nudge.
          this.liftNudge = clamp(this.liftNudge - Math.sign(e.deltaY) * 0.25, -1, 1)
          return
        }
        // One wheel detent gives five points of power. Preserve the finer
        // increments of a touchpad instead of treating each event as a detent.
        const units = e.deltaMode === 0 ? 100 : e.deltaMode === 1 ? 3 : 1
        this.throttle = clamp((this.throttle ?? this.getThrottle()) - clamp(e.deltaY / units, -1, 1) * 0.05)
      },
      { passive: false },
    )
    const start = (e: PointerEvent, mode: string) => {
      if (!this.active) return
      const el = e.currentTarget as HTMLElement
      e.preventDefault()
      if (e.pointerType === 'touch') {
        this.touch = true
        document.body.classList.add('touch')
        if (this.steering) this.action('steer')
      } else if (e.pointerType === 'mouse' && mode === 'world') {
        this.touch = false
        document.body.classList.remove('touch')
        if (e.button === 1) {
          this.middleBrakeId = e.pointerId
          el.setPointerCapture(e.pointerId)
          return
        }
      }
      if (mode === 'world' && e.pointerType === 'mouse' && e.button === 0 && !e.shiftKey) {
        this.clickX = e.clientX
        this.clickY = e.clientY
        this.clickId = e.pointerId
        if (this.steering) {
          el.setPointerCapture(e.pointerId)
          return
        }
      }
      const rect = el.getBoundingClientRect()
      el.setPointerCapture(e.pointerId)
      if (mode === 'world' && (e.button === 2 || e.shiftKey || e.pointerType === 'touch')) {
        this.look = {
          id: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          r: Math.max(125, innerWidth * 0.28),
          touch: e.pointerType === 'touch',
        }
      } else if (mode === 'stab') {
        // Stabilizer is a tap toggle, not a hold button.
        this.action('stabilizer')
        return
      } else if (mode === 'brake') {
        this.brake = true
        $('brake').classList.add('on')
      } else if (mode === 'stunt') {
        this.stunt = true
        $('stunt').classList.add('on')
      } else if (mode === 'slider') {
        this.powerId = e.pointerId
        $('slider').classList.add('grab')
      } else if (!this.drag) {
        const fixed = mode === 'stick'
        this.stickRadius = fixed ? rect.width * 0.33 : 80
        this.drag = {
          id: e.pointerId,
          x: fixed ? rect.x + rect.width / 2 : e.clientX,
          y: fixed ? rect.y + rect.height / 2 : e.clientY,
          r: this.stickRadius,
          touch: fixed,
        }
        $('mouse').hidden = fixed
        if (fixed) $('stick').classList.add('grab')
        $('mouse').style.left = this.drag.x + 'px'
        $('mouse').style.top = this.drag.y + 'px'
      }
      move(e)
    }
    const move = (e: PointerEvent) => {
      if (!this.active) return
      if (this.clickId === e.pointerId && Math.hypot(e.clientX - this.clickX, e.clientY - this.clickY) > 5)
        this.clickId = -1
      if (this.steering && e.pointerType === 'mouse' && !this.look) {
        this.flyMouse(e.clientX, e.clientY)
      }
      if (this.drag?.id === e.pointerId) {
        const d = this.drag,
          dx = e.clientX - d.x,
          dy = d.y - e.clientY
        const r = Math.max(d.r, Math.hypot(dx, dy))
        this.mouseX = dx / r
        this.mouseY = dy / r
        const stick = d.touch ? $('stick').querySelector('b')! : $('mouse').querySelector('i')!
        stick.style.transform = 'translate(' + this.mouseX * d.r + 'px,' + -this.mouseY * d.r + 'px)'
      }
      if (this.look?.id === e.pointerId) {
        const d = this.look
        this.lookX = clamp((e.clientX - d.x) / d.r, -1, 1)
        this.lookY = clamp((e.clientY - d.y) / d.r, -1, 1)
      }
      if (this.powerId === e.pointerId) {
        const r = $('slider').getBoundingClientRect()
        if (this.kind === 'suit')
          // ALT slider: top is full climb, centre hovers, bottom is full sink.
          this.liftTouch = clamp((r.bottom - 15 - e.clientY) / (r.height - 30)) * 2 - 1
        else this.throttle = clamp((r.bottom - 15 - e.clientY) / (r.height - 30))
      }
    }
    const end = (e: PointerEvent) => {
      if (this.middleBrakeId === e.pointerId) this.middleBrakeId = -1
      if (this.drag?.id === e.pointerId) this.clearStick()
      if (this.clickId === e.pointerId) {
        this.clickId = -1
        if (this.active && e.type === 'pointerup') this.action('steer')
      }
      if (this.look?.id === e.pointerId) {
        this.look = undefined
        this.lookX = this.lookY = 0
      }
      if (this.powerId === e.pointerId) {
        this.powerId = -1
        $('slider').classList.remove('grab')
        // The suit's ALT slider is spring-centred: releasing returns to hover.
        this.liftTouch = 0
      }
      if (e.currentTarget === $('brake')) {
        this.brake = false
        $('brake').classList.remove('on')
      }
      if (e.currentTarget === $('stunt')) {
        this.stunt = false
        $('stunt').classList.remove('on')
      }
    }
    world.addEventListener('pointerleave', () => {
      if (this.steering) this.flyMouse(innerWidth / 2, innerHeight / 2)
    })
    for (const name of ['world', 'stick', 'slider', 'brake', 'stunt', 'stab']) {
      const el = $(name)
      el.addEventListener('pointerdown', (e) => start(e, name))
      el.addEventListener('pointermove', move)
      for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture'])
        el.addEventListener(evt, end as EventListener)
      el.addEventListener('contextmenu', (e) => e.preventDefault())
    }
  }
  setSteering(enabled: boolean) {
    this.clearStick()
    this.steering = enabled
    this.clickId = -1
    $('mouse').classList.toggle('follow', enabled)
    $('mouse').hidden = !enabled
    $('world').classList.toggle('follow', enabled)
    document.querySelector('[data-action="steer"]')?.setAttribute('aria-pressed', String(enabled))
    if (enabled) {
      $('mouse').style.left = '50%'
      $('mouse').style.top = '50%'
      this.flyMouse(innerWidth / 2, innerHeight / 2)
    }
  }
  private flyMouse(x: number, y: number) {
    // No pointer lock is needed. The centre dead zone releases both axes
    // and the nonlinear response makes a very shallow turn easy to hold.
    // (|d|-14)/(r-14) is exactly 0 at the dead-zone edge, so demand resumes
    // continuously there; sample() then smooths and slew-limits it.
    const scale = (d: number, r: number) =>
      Math.sign(d) * Math.pow(clamp((Math.abs(d) - 14) / (r - 14)), 1.34)
    this.mouseX = scale(x - innerWidth * 0.5, Math.max(90, innerWidth * 0.27))
    this.mouseY = scale(innerHeight * 0.5 - y, Math.max(75, innerHeight * 0.32))
    $('mouse').querySelector('i')!.style.transform =
      'translate(' + this.mouseX * 57 + 'px,' + -this.mouseY * 57 + 'px)'
  }
  clearStick() {
    this.drag = undefined
    this.mouseX = this.mouseY = 0
    this.mouseSmX = this.mouseSmY = 0
    $('stick').querySelector('b')!.style.transform = ''
    $('stick').classList.remove('grab')
    $('mouse').hidden = true
  }
  clear() {
    this.keys.clear()
    this.look = undefined
    this.powerId = -1
    this.angle = this.elevation = this.lookX = this.lookY = 0
    this.setSteering(false)
    this.brake = this.stunt = false
    this.prevBrake = this.prevStunt = false
    this.stopRumble()
    this.middleBrakeId = -1
    this.throttle = undefined
    this.liftTouch = this.liftNudge = 0
    $('brake').classList.remove('on')
    $('stunt').classList.remove('on')
    $('slider').classList.remove('grab')
    $('stick').classList.remove('grab')
  }
  poll() {
    let pad: Gamepad | null = null
    try {
      pad =
        Array.from(navigator.getGamepads?.() ?? []).find((g) => g?.connected && g.mapping === 'standard') ||
        null
    } catch {}
    if (!pad) {
      this.stopRumble(this.pad)
      if (this.pad && this.active) this.action('pause')
      this.pad = null
      this.lastButtons = []
      return
    }
    this.pad = pad
    const mappings: Record<number, string> = {
      0: 'enter',
      1: 'padBack',
      2: 'reset',
      3: 'camera',
      8: 'retry',
      9: 'pause',
      12: 'padUp',
      13: 'down',
      14: 'left',
      15: 'right',
    }
    for (let i = 0; i < pad.buttons.length; i++) {
      const down = pad.buttons[i]?.pressed || false
      if (down && !this.lastButtons[i] && mappings[i]) this.action(mappings[i])
      this.lastButtons[i] = down
    }
  }
  // Haptics are edge-triggered from sample() demand only (see sample()):
  // poll()/sample() receive no flight state, so no landing thud is attempted.
  // Every entry point is feature-guarded and swallows API failures.
  private rumble(strong: number, weak: number, duration: number) {
    try {
      const act = this.pad?.vibrationActuator
      if (!this.pad?.connected || !act || typeof act.playEffect !== 'function') return
      void act
        .playEffect('dual-rumble', {
          startDelay: 0,
          duration,
          // Master cap keeps every pattern gentle.
          strongMagnitude: clamp(strong, 0, 0.5),
          weakMagnitude: clamp(weak, 0, 0.5),
        })
        .catch(() => {})
    } catch {}
  }
  private stopRumble(pad: Gamepad | null = this.pad) {
    try {
      const act = pad?.vibrationActuator
      if (!act) return
      if (typeof act.reset === 'function') void act.reset().catch(() => {})
      else if (typeof act.playEffect === 'function')
        void act
          .playEffect('dual-rumble', { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 })
          .catch(() => {})
    } catch {}
  }
  sample() {
    const k = (n: string) => +this.keys.has(n)
    const a = (n: number) => axis(this.pad?.axes[n] ?? 0)
    const b = (n: number) => this.pad?.buttons[n]?.value || 0
    const c = this.command
    // Left stick is a paired radial input: shape the magnitude once and
    // rescale both axes by it, preserving direction (no axial DZ steps).
    const rawX = this.pad?.axes[0] ?? 0,
      rawY = this.pad?.axes[1] ?? 0,
      mag = Math.hypot(rawX, rawY)
    let padX = 0,
      padY = 0
    if (mag > STICK_DZ) {
      const s = curveMag((mag - STICK_DZ) / (STICK_SAT - STICK_DZ)) / mag
      padX = rawX * s
      padY = rawY * s
    }
    // Per-sample smoothed mouse demand toward the raw mouseX/mouseY demand.
    this.mouseSmX = smoothDemand(this.mouseSmX, this.mouseX)
    this.mouseSmY = smoothDemand(this.mouseSmY, this.mouseY)
    const mx = this.mouseSmX,
      my = this.mouseSmY
    if (this.kind === 'suit') {
      // Up always means forward / climb for the suit; the aircraft invert
      // preference only affects fixed-wing pitch.
      c.roll = 0
      c.pitch = clamp(k('ArrowUp') - k('ArrowDown') - padY + my, -1, 1)
      c.strafe = this.touch
        ? 0
        : clamp(k('KeyD') - k('KeyA') + k('ArrowRight') - k('ArrowLeft') + padX + 1.4 * mx, -1, 1)
      c.yaw = clamp(k('KeyE') - k('KeyQ') + b(5) - b(4) + (this.touch ? mx : 0), -1, 1)
      // Keyboard S is a powered sink (binary keys cannot express "partial");
      // holding X (or a fully pulled analog trigger/slider) cuts the lifters
      // into idle free fall.
      c.lift = k('KeyX')
        ? -1
        : clamp(
            k('KeyW') + k('KeyF') - 0.6 * k('KeyS') + b(7) - b(6) + this.liftTouch + this.liftNudge,
            -1,
            1,
          )
      this.liftNudge = Math.abs(this.liftNudge) < 0.0001 ? 0 : this.liftNudge * 0.88
      c.power = 0
    } else {
      c.roll = clamp(k('ArrowRight') - k('ArrowLeft') + k('KeyD') - k('KeyA') + padX + 1.4 * mx, -1, 1)
      c.pitch = clamp(k('ArrowUp') - k('ArrowDown') - padY + my, -1, 1) * (this.invert ? -1 : 1)
      c.yaw = clamp(k('KeyE') - k('KeyQ') + b(5) - b(4), -1, 1)
      c.power = clamp(k('KeyW') - k('KeyS') + b(7) - b(6), -1, 1)
      c.lift = 0
      c.strafe = 0
    }
    c.stunt = this.stunt || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || b(10) > 0.5
    c.throttle = this.throttle
    this.throttle = undefined
    c.brake = this.brake || this.middleBrakeId >= 0 || !!k('Space') || b(0) > 0.5
    this.angle = this.lookX * 2.31 - a(2) * 2.26
    this.elevation = this.lookY * 0.89 - a(3) * 0.83
    // Haptics on engagement edges only, never retriggered while held; the
    // boost/stunt thump wins if both engage in the same sample.
    if (c.stunt && !this.prevStunt) this.rumble(0.35, 0.15, 180)
    else if (c.brake && !this.prevBrake) this.rumble(0.25, 0.25, 120)
    this.prevStunt = !!c.stunt
    this.prevBrake = c.brake
    return c
  }
}
