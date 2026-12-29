import { type PerspectiveCamera, Vector2, Vector3 } from 'three'
import { clamp, smooth } from '../sim/math'
import type { Take } from '../sim/take'
import type { Flight } from '../sim/flight'
import { SEA } from '../sim/city'

/** A temporary camera, independent of the pilot's heading and chase smoothing. */
export class Orbit {
  active = false
  directed = false
  private focus = new Vector3()
  private eye = new Vector3()
  private yaw = 0
  private pitch = 0
  private range = 4
  private fingers = new Map<number, Vector2>()
  private moved = 0
  private dirty = true
  constructor(canvas: HTMLCanvasElement) {
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.active || this.fingers.size >= 2 || e.button !== 0) return
      e.preventDefault()
      this.fingers.set(e.pointerId, new Vector2(e.clientX, e.clientY))
      canvas.setPointerCapture(e.pointerId)
      // Lifting either finger after a pinch must never hide the controls.
      this.moved = this.fingers.size > 1 ? 4 : 0
    })
    canvas.addEventListener('pointermove', (e) => {
      const point = this.fingers.get(e.pointerId)
      if (!this.active || !point) return
      if (this.fingers.size === 2) {
        for (const other of this.fingers.values()) {
          if (other === point) continue
          const before = Math.max(16, point.distanceTo(other))
          point.set(e.clientX, e.clientY)
          this.setRange((this.range * before) / Math.max(16, point.distanceTo(other)))
        }
        return
      }
      const x = e.clientX - point.x,
        y = e.clientY - point.y
      point.set(e.clientX, e.clientY)
      this.moved += Math.hypot(x, y)
      if (this.moved >= 4) this.directed = false
      this.yaw -= 0.009 * x
      this.pitch = clamp(this.pitch + 0.007 * y, -1.49, 1.49)
      this.dirty = true
    })
    const end = (e: PointerEvent) => {
      if (!this.fingers.delete(e.pointerId)) return
      if (e.type === 'pointerup' && this.moved < 4)
        document.getElementById('photo')?.classList.toggle('clean')
    }
    canvas.addEventListener('pointerup', end)
    canvas.addEventListener('pointercancel', end)
    canvas.addEventListener('lostpointercapture', end)
    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return
        e.preventDefault()
        this.zoom(clamp(e.deltaY * 0.008, -1, 1))
      },
      { passive: false },
    )
    window.addEventListener('keydown', (e) => {
      if (!this.active || e.ctrlKey || e.metaKey) return
      if (e.target instanceof HTMLInputElement) return
      switch (e.code) {
        case 'ArrowLeft':
          this.yaw -= 0.09
          break
        case 'ArrowRight':
          this.yaw += 0.09
          break
        case 'ArrowDown':
          this.pitch = clamp(this.pitch - 0.075, -1.49, 1.49)
          break
        case 'ArrowUp':
          this.pitch = clamp(this.pitch + 0.075, -1.49, 1.49)
          break
        case 'Equal':
          this.zoom(-0.7)
          break
        case 'Minus':
          this.zoom(0.7)
          break
        default:
          return
      }
      this.directed = false
      this.dirty = true
      e.preventDefault()
    })
  }
  get changed() {
    return this.active && this.dirty
  }
  turn(yaw: number, pitch: number) {
    this.yaw += yaw
    this.pitch = clamp(this.pitch + pitch, -1.49, 1.49)
    this.directed = false
    this.dirty = true
  }
  zoom(delta: number) {
    this.setRange(this.range * Math.exp(delta * 0.2))
  }
  private setRange(metres: number) {
    this.directed = false
    this.range = clamp(metres, 1.68, 24)
    this.dirty = true
  }
  open(f: Flight, cam: PerspectiveCamera, visor: boolean) {
    this.directed = false
    this.active = this.dirty = true
    this.focus.copy(f.body.pose.hip.p)
    this.focus.y += 0.092
    this.focus.y = Math.max(f.ground + 0.34, this.focus.y)
    this.eye.subVectors(cam.position, this.focus)
    const d = this.eye.length()
    this.range = visor ? 4.2 : clamp(d, 3.3, 7)
    this.yaw = visor || d < 1 ? -f.yaw : Math.atan2(this.eye.x, this.eye.z)
    this.pitch = visor ? 0.22 : Math.asin(clamp(this.eye.y / Math.max(0.01, d), -0.98, 0.98))
  }
  close() {
    this.fingers.clear()
    this.active = false
  }
  place(f: Flight, cam: PerspectiveCamera, take?: Take) {
    if (take?.active) {
      const frame = take.image
      const hip = frame.body.pose.hip.p,
        chest = frame.body.pose.chest.p
      this.focus.lerpVectors(hip, chest, 0.8)
      this.focus.y = Math.max(frame.ground + 0.24, this.focus.y)
      if (this.directed) {
        // Keep the shot on its own azimuth. Rapid steering, rolls and
        // tumbles rotate the subject instead of whipping the lens around.
        const t = take.position / Math.max(5, take.duration)
        const arc = smooth(0, 1, t)
        const portrait = Math.max(1, 0.96 / cam.aspect)
        this.yaw = -take.startYaw + (frame.dhor ? 1 : -1) * (0.44 + 2.98 * arc)
        this.pitch = 0.16 + 0.18 * Math.cos(t * 2 * Math.PI + 0.93)
        this.range = (3.42 + 0.72 * Math.sin(t * Math.PI) + 0.32 * Number(frame.dhor)) * portrait
      }
    }
    const ground = take?.active ? take.image.ground : f.ground
    // Slide around the subject at the selected range instead of pushing
    // the lens into the legs when the orbit arm reaches the ground.
    const minimum = Math.max(SEA, ground) + 0.235 - this.focus.y
    let height = this.range * Math.sin(this.pitch)
    const target = this.eye
    const horizontal = this.range * Math.cos(this.pitch)
    target.set(horizontal * Math.sin(this.yaw), height, horizontal * Math.cos(this.yaw)).add(this.focus)
    let reach = f.collision.cameraFraction(this.focus, target)
    if (height < minimum && (reach < 1 || target.y < SEA + 0.235)) {
      // Keep the full arc available off a ledge, where the sight line clears the roof.
      height = reach < 1 ? minimum : SEA + 0.235 - this.focus.y
      const length = Math.sqrt(Math.max(0, this.range ** 2 - height ** 2))
      target.set(length * Math.sin(this.yaw), height, length * Math.cos(this.yaw)).add(this.focus)
      reach = f.collision.cameraFraction(this.focus, target)
      if (!take?.active) this.pitch = Math.asin(height / this.range)
    }
    cam.position.lerpVectors(this.focus, target, reach)
    // If a wall blocks even a close shot, raise the lens along its face.
    // Check the new sight line too, as the pilot may be under a bridge.
    const clearance = Math.min(2.4, this.range)
    if (reach * this.range < clearance) {
      const side = Math.hypot(cam.position.x - this.focus.x, cam.position.z - this.focus.z)
      target.copy(cam.position)
      target.y = this.focus.y + Math.sqrt(Math.max(0, clearance ** 2 - side ** 2))
      const lift = f.collision.cameraFraction(this.focus, target)
      if (lift * clearance > reach * this.range) cam.position.lerpVectors(this.focus, target, lift)
    }
    cam.position.y = Math.max(SEA + 0.15, cam.position.y)
    cam.lookAt(this.focus)
    cam.near = 0.055
    cam.far = Math.max(13500, cam.position.y + 32000)
    cam.fov = 46
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    this.dirty = false
  }
}
