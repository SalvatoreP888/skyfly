import { type PerspectiveCamera, Vector3 } from 'three'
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
  private finger = -1
  private x = 0
  private y = 0
  private moved = 0
  private dirty = true
  constructor(canvas: HTMLCanvasElement) {
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.active || this.finger !== -1) return
      e.preventDefault()
      this.finger = e.pointerId
      canvas.setPointerCapture(e.pointerId)
      this.x = e.clientX
      this.y = e.clientY
      this.moved = 0
    })
    canvas.addEventListener('pointermove', (e) => {
      if (!this.active || this.finger !== e.pointerId) return
      const x = e.clientX - this.x,
        y = e.clientY - this.y
      this.x = e.clientX
      this.y = e.clientY
      this.moved += Math.hypot(x, y)
      if (this.moved >= 4) this.directed = false
      this.yaw -= 0.009 * x
      this.pitch = clamp(this.pitch + 0.007 * y, -1.49, 1.49)
      this.dirty = true
    })
    const end = (e: PointerEvent) => {
      if (this.finger !== e.pointerId) return
      if (e.type === 'pointerup' && this.moved < 4)
        document.getElementById('photo')?.classList.toggle('clean')
      this.finger = -1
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
  zoom(delta: number) {
    this.directed = false
    this.range = clamp(this.range * Math.exp(delta * 0.2), 1.68, 24)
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
    this.finger = -1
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
    const length = this.range * Math.cos(this.pitch)
    const target = this.eye
      .set(length * Math.sin(this.yaw), this.range * Math.sin(this.pitch), length * Math.cos(this.yaw))
      .add(this.focus)
    const reach = f.collision.cameraFraction(this.focus, target)
    cam.position.lerpVectors(this.focus, target, Math.max(0.055, reach))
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
