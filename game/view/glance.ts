import { Euler, Quaternion } from 'three'
import { clamp, wrap } from '../sim/math'

/** Camera-local offsets, separate from flight input. They keep the same
 * meaning in the middle of a loop or while looking along a banked wing. */
export class Glance {
  private aimYaw = 0
  private aimPitch = 0
  private yaw = 0
  private pitch = 0
  private readonly angles = new Euler(0, 0, 0, 'YXZ')
  private readonly rotation = new Quaternion()
  get active() {
    return Math.abs(this.pitch) + Math.abs(this.yaw) > 0.012
  }
  get profile() {
    return Math.abs(Math.sin(this.yaw)) * Math.cos(this.pitch)
  }
  turn(yaw: number, pitch: number) {
    this.aimYaw = wrap(this.aimYaw + yaw)
    this.aimPitch = clamp(this.aimPitch + pitch, -1.4, 1.4)
  }
  release() {
    this.aimYaw = this.aimPitch = 0
  }
  reset() {
    this.release()
    this.yaw = this.pitch = 0
  }
  apply(camera: Quaternion, dt: number) {
    const settle = this.aimYaw === 0 && this.aimPitch === 0
    const k = 1 - Math.exp(-(settle ? 12 : 31) * dt)
    this.yaw = wrap(this.yaw + k * wrap(this.aimYaw - this.yaw))
    this.pitch += k * (this.aimPitch - this.pitch)
    if (settle && !this.active) {
      this.reset()
      return
    }
    this.angles.set(this.pitch, -this.yaw, 0)
    camera.multiply(this.rotation.setFromEuler(this.angles))
  }
}
