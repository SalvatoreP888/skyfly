import { Euler, Quaternion, Vector3 } from 'three'
import type { Controls, Flight } from './flight'
import { damp } from './math'

const delta = new Quaternion(),
  angles = new Euler(0, 0, 0, 'YXZ')
const rollRate = 3.6

/** In Acro all three controls turn in the suit's current frame. The
 * quaternion is authoritative, even at the poles. Heading and elevation
 * are readouts only and never feed the next rotation. */
export class Attitude {
  readonly rotation = new Quaternion()
  readonly right = new Vector3(1, 0, 0)
  readonly up = new Vector3(0, 1, 0)
  private level = new Quaternion()
  private leveling = false
  spin = 0
  private rolling = false
  save() {
    return { q: this.rotation.clone(), spin: this.spin, leveling: this.leveling, level: this.level.clone() }
  }
  reset(f: Flight, mark?: ReturnType<Attitude['save']>) {
    this.spin = mark?.spin ?? 0
    this.rolling = false
    this.leveling = !!mark?.leveling
    if (mark) {
      this.rotation.copy(mark.q)
      this.level.copy(mark.level)
    } else this.rotation.setFromEuler(angles.set(f.pitch, -f.yaw, 0))
    this.read(f)
  }
  private read(f: Flight) {
    this.right.set(1, 0, 0).applyQuaternion(this.rotation)
    this.up.set(0, 1, 0).applyQuaternion(this.rotation)
    const aim = f.aim.set(0, 0, -1).applyQuaternion(this.rotation)
    const horizontal = Math.hypot(aim.x, aim.z)
    if (horizontal > 1e-6) f.yaw = Math.atan2(aim.x, -aim.z)
    f.pitch = Math.atan2(aim.y, horizontal)
    f.bodyYaw = f.yaw
  }
  turn(f: Flight, c: Controls, dt: number) {
    const stop = f.powered && (c.brake || c.forward < -0.2)
    const roll = f.powered && !stop ? c.roll : 0
    if (roll && !this.rolling) f.cue('roll', 1)
    this.rolling = !!roll
    // The brake deliberately recovers level hover. A fresh steering
    // command can interrupt recovery at any angle.
    if (stop) {
      if (!this.leveling) this.level.setFromEuler(angles.set(0, -f.yaw, 0))
      this.leveling = true
    } else if (c.yaw || c.pitch || roll || !f.powered) this.leveling = false
    if (this.leveling) {
      this.spin = 0
      this.rotation.rotateTowards(this.level, 5.1 * dt)
      if (this.rotation.angleTo(this.level) < 1e-6) this.leveling = false
    } else {
      const previous = this.spin
      this.spin = damp(this.spin, roll, 17, dt)
      if (Math.abs(this.spin) < 0.0001 && !roll) this.spin = 0
      // Integrate the filtered roll rate analytically. Holding a key for
      // the same time produces the same angle at every refresh rate.
      const step = rollRate * (roll * dt + (previous - this.spin) / 17)
      delta.setFromEuler(angles.set(c.pitch, -c.yaw, -step))
      this.rotation.multiply(delta).normalize()
    }
    this.read(f)
  }
}
