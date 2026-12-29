import { clamp } from '../sim/math'
import { neutral, type Controls, type Flight, DT } from '../sim/flight'
import { byId, type Overlay } from './overlay'
import type { Glance } from '../view/glance'
import { TapBuffer } from './taps'

const held = [
  'KeyA',
  'KeyD',
  'KeyW',
  'KeyS',
  'Space',
  'ShiftLeft',
  'ShiftRight',
  'KeyC',
  'KeyB',
  'KeyZ',
  'ControlLeft',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]
const taps: Record<string, string> = {
  KeyX: 'power',
  KeyV: 'view',
  KeyF: 'tier',
  KeyP: 'pause',
  KeyH: 'controls',
  KeyM: 'mouse',
  KeyT: 'handling',
  KeyY: 'acro',
  KeyG: 'photo',
  KeyJ: 'replay',
  KeyK: 'save',
  KeyL: 'retry',
  KeyQ: 'leftRoll',
  KeyE: 'roll',
  KeyR: 'restart',
  Digit1: 'street',
  Digit2: 'sonic',
  Digit3: 'stratos',
}
type Hold = 'sink' | 'rise' | 'boost'
type Drag = {
  type: 'stick' | 'look' | 'glance' | 'bank' | Hold
  x: number
  y: number
  element: HTMLElement
  dragged?: boolean
}
export class Input {
  private pressed = new Set<string>()
  private pointers = new Map<number, Drag>()
  private stickX = 0
  private stickY = 0
  private touchRoll = 0
  private accessible = { rise: 0, sink: 0, boost: 0 }
  access(key: Hold) {
    this.accessible[key] = key === 'rise' ? 0.46 : key === 'boost' ? 0.75 : 0.63
  }
  private taps = new TapBuffer()
  private tapX = 0
  private tapY = 0
  private tapRoll = 0
  private brakePulse = false
  private yaw = 0
  private pitch = 0
  private rolls = 0
  private cut = 0
  private next = -1
  private current = neutral()
  constructor(
    private ui: Overlay,
    private f: Flight,
    private activate: () => void,
    private glance: Glance,
  ) {
    window.addEventListener('keydown', this.key)
    window.addEventListener('keyup', (event) => {
      this.pressed.delete(event.code)
      this.taps.end(event.code, event.timeStamp)
      if (event.code === 'KeyZ' && !this.has('glance')) this.glance.release()
    })
    window.addEventListener('pointerdown', this.down, { passive: false })
    window.addEventListener('pointermove', this.move, { passive: false })
    document.addEventListener('mousemove', (e) => {
      if (this.ui.playing && document.pointerLockElement === byId('world'))
        this.look(e.movementX, e.movementY, true, !!(e.buttons & 2))
    })
    window.addEventListener('mouseup', (e) => {
      if (e.button === 2 && document.pointerLockElement) this.glance.release()
    })
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === byId('world')
      if (!locked) this.glance.release()
      if (locked && !this.ui.playing) {
        document.exitPointerLock()
        return
      }
      this.ui.mouseSteering(locked, this.f)
    })
    document.addEventListener('pointerlockerror', this.mouseUnavailable)
    for (const type of ['pointercancel', 'pointerup', 'lostpointercapture'] as const) {
      window.addEventListener(
        type,
        (e) => this.end(e.pointerId, type === 'pointerup' ? e.timeStamp : undefined),
        true,
      )
    }
    window.addEventListener('contextmenu', (e) => {
      if (this.ui.playing) e.preventDefault()
    })
    window.addEventListener('orientationchange', () => this.clear())
    window.addEventListener('blur', () => this.clear())
  }
  private mouseUnavailable = () => {
    if (this.ui.playing) this.ui.toast(this.f, 'Mouse capture unavailable · Drag to look')
  }
  toggleMouse() {
    const canvas = byId('world')
    if (document.pointerLockElement === canvas) {
      document.exitPointerLock()
      return
    }
    for (const [id, drag] of this.pointers) if (drag.type === 'look' || drag.type === 'glance') this.end(id)
    if (!canvas.requestPointerLock) return this.mouseUnavailable()
    // Some browsers still return void and notify only through the lock events.
    try {
      canvas.requestPointerLock()?.catch(this.mouseUnavailable)
    } catch {
      this.mouseUnavailable()
    }
  }
  private look(dx: number, dy: number, mouse: boolean, glance = false) {
    const sensitivity = [0.47, 0.73, 1, 1.36, 1.82][this.ui.options.sensitivity]
    if (glance || this.pressed.has('KeyZ')) {
      const rate = sensitivity * (mouse ? 0.0085 : 0.0145)
      this.glance.turn(dx * rate, dy * rate * 0.7 * (this.ui.options.invert ? 1 : -1))
      return
    }
    const rate = mouse ? 0.0045 : 0.00785
    this.yaw += dx * sensitivity * rate
    this.pitch -= dy * sensitivity * rate * 0.78
  }
  action(key: string) {
    switch (key) {
      case 'tier':
        this.next = ((this.next < 0 ? this.f.tier : this.next) + 1) % 3
        break
      case 'street':
        this.next = 0
        break
      case 'sonic':
        this.next = 1
        break
      case 'stratos':
        this.next = 2
        break
      case 'leftRoll':
        this.rolls = -1
        break
      case 'roll':
        this.rolls = 1
        break
      case 'power':
        this.cut++
        break
    }
  }
  private key = (e: KeyboardEvent) => {
    if (e.metaKey || e.altKey || (e.ctrlKey && e.code !== 'ControlLeft')) return
    const key = e.code
    if (key === 'Escape') {
      e.preventDefault()
      if (!e.repeat && this.ui.screen !== 'home') this.ui.onAction(this.ui.playing ? 'pause' : 'back')
      return
    }
    if (!this.ui.playing) {
      if (e.repeat) return
      if (this.ui.screen === 'photo') {
        if (key === 'KeyG' || key === 'KeyJ') this.ui.onAction('back')
        if (key === 'Space' && !(document.activeElement instanceof HTMLButtonElement)) {
          e.preventDefault()
          this.ui.onAction('playback')
        }
        if (key === 'KeyH') this.ui.onAction('hide')
        return
      }
      if (this.ui.screen === 'home') {
        if (key === 'ArrowLeft' || key === 'ArrowRight')
          this.ui.onAction(key === 'ArrowLeft' ? 'prev' : 'next')
        if ((key === 'Enter' || key === 'Space') && !(document.activeElement instanceof HTMLButtonElement)) {
          e.preventDefault()
          this.ui.onAction('start')
        }
      } else if (key === 'KeyP' && this.ui.screen === 'pause') this.ui.onAction('resume')
      else if (key === 'KeyH' && this.ui.screen === 'controls') this.ui.onAction('back')
      return
    }
    if ((key === 'Space' || key === 'Enter') && document.activeElement instanceof HTMLButtonElement) return
    if (!held.includes(key) && !taps[key]) return
    e.preventDefault()
    if (e.repeat || this.pressed.has(key)) return
    this.activate()
    if (!this.ui.mobile || !navigator.maxTouchPoints) this.ui.setTouch(false)
    if (
      key !== 'KeyZ' &&
      (held.includes(key) || key === 'KeyQ' || key === 'KeyE') &&
      !(this.pressed.has('KeyZ') && key.startsWith('Arrow'))
    )
      this.taps.begin(key, e.timeStamp)
    this.pressed.add(key)
    if (taps[key]) this.ui.onAction(taps[key])
  }
  private has(type: Drag['type']) {
    for (const pointer of this.pointers.values()) if (pointer.type === type) return true
    return false
  }
  private down = (e: PointerEvent) => {
    if (e.pointerType === 'touch' && !this.ui.mobile) this.ui.setTouch(true)
    if (!this.ui.playing || (e.pointerType === 'mouse' && document.pointerLockElement)) return
    const target = e.target as HTMLElement
    const button = target.closest<HTMLButtonElement>('button')
    const cmd = button?.dataset.do
    const cameraTouch = e.pointerType === 'touch' && cmd === 'view'
    const rollTouch = this.f.acro && e.pointerType === 'touch' && cmd === 'roll'
    if (button && cmd !== 'rise' && cmd !== 'sink' && cmd !== 'boost' && !cameraTouch && !rollTouch) return
    if (e.button !== 0 && e.button !== 2) return
    e.preventDefault()
    this.activate()
    byId('world').focus({ preventScroll: true })
    const x = e.clientX,
      y = e.clientY
    const stick =
      e.pointerType !== 'mouse' &&
      x < innerWidth * (innerHeight > innerWidth ? 0.46 : 0.38) &&
      y > innerHeight - Math.min(innerHeight * 0.64, 272)
    const type: Drag['type'] = rollTouch
      ? 'bank'
      : cameraTouch || e.button === 2
        ? 'glance'
        : cmd === 'rise' || cmd === 'sink' || cmd === 'boost'
          ? cmd
          : stick
            ? 'stick'
            : 'look'
    if (this.has(type)) return
    const element = button ?? byId('world')
    this.pointers.set(e.pointerId, { x, y, type, element })
    try {
      element.setPointerCapture(e.pointerId)
    } catch {
      /* capture can be unavailable for synthetic input */
    }
    element.classList.add('pressed')
    if (type === 'bank') {
      this.touchRoll = 1
      this.ui.consumeTap(e.pointerId)
    }
    if (type === 'stick') {
      const stickEl = byId('stick'),
        radius = stickEl.offsetWidth * 0.5
      stickEl.style.left = clamp(x - radius, 0, innerWidth - radius * 2) + 'px'
      stickEl.style.top = clamp(y - radius, 0, innerHeight - radius * 2) + 'px'
      stickEl.classList.add('engaged')
    }
    if (type !== 'look' && type !== 'glance' && type !== 'stick') this.taps.begin(type, e.timeStamp)
  }
  private move = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId)
    if (!this.ui.playing || !p) return
    e.preventDefault()
    const dx = e.clientX - p.x,
      dy = e.clientY - p.y
    if (p.type === 'bank') {
      if (dx < -15) this.touchRoll = -1
      else if (dx > -6) this.touchRoll = 1
    } else if (p.type === 'look' || p.type === 'glance') {
      if (p.type === 'glance' && !p.dragged && e.pointerType === 'touch') {
        if (Math.hypot(dx, dy) < 6) return
        p.dragged = true
        this.ui.consumeTap(e.pointerId)
      }
      this.look(dx, dy, e.pointerType === 'mouse', p.type === 'glance')
      p.x = e.clientX
      p.y = e.clientY
    } else if (p.type === 'stick') {
      const d = Math.max(0.01, Math.hypot(dx, dy)),
        radius = 48
      const power = clamp((d - 6) / (radius - 6))
      if (power > 0 && !this.stickX && !this.stickY) this.taps.begin('stick', e.timeStamp)
      this.stickX = Math.abs(dx / d) < 0.09 ? 0 : (dx / d) * power
      this.stickY = Math.abs(dy / d) < 0.09 ? 0 : (-dy / d) * power
      if (this.stickY < -0.2 && this.f.powered && this.f.speed > 14) this.brakePulse = true
      const stick = byId('stick')
      stick.style.setProperty('--x', (dx / d) * power * radius * 0.74 + 'px')
      stick.style.setProperty('--y', (dy / d) * power * radius * 0.74 + 'px')
    }
  }
  private end(pointerId: number, releasedAt?: number) {
    const p = this.pointers.get(pointerId)
    if (!p) return
    this.pointers.delete(pointerId)
    const tap = this.taps.end(p.type, releasedAt)
    if (p.type === 'glance') this.glance.release()
    if (p.type === 'bank') {
      if (tap) this.tapRoll = this.touchRoll
      this.touchRoll = 0
    }
    p.element.classList.remove('pressed')
    if (p.type === 'stick') {
      if (tap) {
        this.tapX = this.stickX
        this.tapY = this.stickY
      }
      if (releasedAt === undefined) this.brakePulse = false
      this.stickX = this.stickY = 0
      byId('stick').classList.remove('engaged')
      byId('stick').removeAttribute('style')
    }
    if (p.element.hasPointerCapture(pointerId)) p.element.releasePointerCapture(pointerId)
  }
  /** Only call when a tick will consume the packet. Distribute swipe deltas across catch-up ticks. */
  read(remaining: number): Controls {
    const c = this.current
    const key = (code: string) => Number(this.pressed.has(code) || this.taps.has(code))
    c.yaw = this.yaw / remaining
    c.pitch = this.pitch / remaining
    this.yaw -= c.yaw
    this.pitch -= c.pitch
    const leftRight = key('ArrowRight') - key('ArrowLeft')
    const upDown = key('ArrowUp') - key('ArrowDown')
    const invert = this.ui.options.invert ? -1 : 1
    c.pitch *= invert
    if (key('KeyZ')) this.glance.turn(DT * leftRight * 2.9, DT * upDown * 1.8 * invert)
    else {
      c.yaw += DT * leftRight * 1.74
      c.pitch += DT * upDown * 1.28 * invert
    }
    c.rise = !!key('Space') || this.has('rise') || this.taps.has('rise') || this.accessible.rise > 0
    c.sink =
      !!key('KeyC') ||
      !!key('ControlLeft') ||
      this.has('sink') ||
      this.taps.has('sink') ||
      this.accessible.sink > 0
    this.accessible.rise -= DT
    this.accessible.sink -= DT
    const tapped = this.taps.has('stick')
    const x = tapped ? this.tapX : this.stickX
    const y = tapped ? this.tapY : this.stickY
    c.forward = clamp(key('KeyW') - key('KeyS') + y, -1, 1)
    c.side = clamp(key('KeyD') - key('KeyA') + x, -1, 1)
    c.boost = !!(
      key('ShiftLeft') ||
      key('ShiftRight') ||
      this.has('boost') ||
      this.taps.has('boost') ||
      this.accessible.boost > 0 ||
      (this.f.phase === 'walk' && Math.hypot(x, y) > 0.86)
    )
    this.accessible.boost -= DT
    c.brake = this.brakePulse || !!key('KeyB') || (this.f.powered && this.f.speed > 14 && !!key('KeyS'))
    this.brakePulse = false
    const roll = this.taps.has('bank') ? this.tapRoll : this.touchRoll
    c.roll = this.rolls || (this.f.acro ? roll : 0) || (this.f.free ? key('KeyE') - key('KeyQ') : 0)
    c.cut = this.cut > 0
    c.mode = this.next
    this.taps.sampled(remaining)
    this.rolls = 0
    this.next = -1
    this.cut = Math.max(0, this.cut - 1)
    return c
  }
  clear(keepHeld = false) {
    if (!keepHeld) {
      if (document.pointerLockElement === byId('world')) document.exitPointerLock()
      for (const id of this.pointers.keys()) this.end(id)
      this.pressed.clear()
      this.glance.reset()
      this.stickX = this.stickY = 0
    }
    this.accessible.rise = this.accessible.sink = this.accessible.boost = 0
    this.yaw = this.pitch = this.cut = this.rolls = 0
    this.brakePulse = false
    this.next = -1
    this.taps.clear()
  }
}
