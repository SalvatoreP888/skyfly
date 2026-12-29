import { Euler, Quaternion, Vector3 } from 'three'
import type { Flight } from './flight'
import { clamp, damp, smooth } from './math'
import { surfaceGravity } from './city'

const frame = new Quaternion()
const euler = new Euler()
const force = new Vector3(),
  steering = new Vector3()

/** Damped response to dimensionless load in the pilot's control frame.
 * Semi-implicit integration runs at the 120 Hz physics rate. */
class Spring {
  readonly value = new Vector3()
  readonly rate = new Vector3()
  step(target: Vector3, frequency: number, damping: number, dt: number) {
    const k = frequency * frequency * dt
    this.rate
      .multiplyScalar(1 - 2 * damping * frequency * dt)
      .addScaledVector(target, k)
      .addScaledVector(this.value, -k)
    this.value.addScaledVector(this.rate, dt)
  }
  reset() {
    this.value.setScalar(0)
    this.rate.setScalar(0)
  }
  copy(other: Spring) {
    this.value.copy(other.value)
    this.rate.copy(other.rate)
  }
}

/** Track the load at the shoulders, belt and boots separately. All axes
 * come from the suit, never the camera. Looking around costs no impulse. */
export class Inertia {
  private readonly shoulders = new Spring()
  private readonly belt = new Spring()
  private readonly legs = new Spring()
  private readonly lastAim = new Vector3()
  readonly lead = this.shoulders.value
  readonly hips = this.belt.value
  readonly trail = this.legs.value
  readonly shift = new Vector3()
  private quiet = 0
  private armed = true
  impact = 0
  reset(f: Flight) {
    this.lastAim.copy(f.aim)
    this.legs.reset()
    this.shoulders.reset()
    this.belt.reset()
    this.shift.setScalar(0)
    this.impact = this.quiet = 0
    this.armed = true
  }
  copy(other: Inertia) {
    this.lastAim.copy(other.lastAim)
    this.legs.copy(other.legs)
    this.shoulders.copy(other.shoulders)
    this.belt.copy(other.belt)
    this.shift.copy(other.shift)
    this.impact = other.impact
    this.quiet = other.quiet
    this.armed = other.armed
    return this
  }
  step(f: Flight, priorVelocity: Vector3, dt: number) {
    if (!f.powered) {
      this.reset(f)
      return
    }
    if (f.acro) frame.copy(f.attitude.rotation)
    else frame.setFromEuler(euler.set(f.pitch, -f.yaw, 0, 'YXZ'))
    frame.invert()
    // Convert the actual change in velocity to load. Gravity alone
    // shouldn't make a falling pilot tense up. Normalize at higher gears.
    force.subVectors(f.v, priorVelocity).multiplyScalar(1 / dt)
    if (f.acro || f.coasting) force.y += surfaceGravity(f.p.y)
    const scale = 63 + 0.38 * (f.limit - 47)
    force.applyQuaternion(frame).multiplyScalar(1 / scale)
    steering
      .subVectors(f.aim, this.lastAim)
      .applyQuaternion(frame)
      .multiplyScalar(1 / dt)
    this.lastAim.copy(f.aim)
    const drive = 1 - f.glide
    const steer = smooth(3, 31, f.speed) * drive
    // At play speed a small fraction of the commanded turn reaches the
    // shoulders before the trajectory bends. Preserve a relaxed coast.
    force.x = clamp(0.92 * force.x + 0.34 * steer * clamp(steering.x / 1.9, -1, 1), -1, 1)
    force.y = clamp(0.93 * force.y + 0.3 * steer * clamp(steering.y / 1.5, -1, 1), -1, 1)
    force.z = clamp(-force.z, -1, 1)
    force.multiplyScalar(0.18 + 0.82 * drive).clampLength(0, 1.22)
    this.shoulders.step(force, 36, 0.78, dt)
    this.belt.step(force, f.dhor ? 11.4 : 14, 0.68, dt)
    this.legs.step(this.hips, f.dhor ? 10 : 12.2, 0.59, dt)
    // The collision center follows the flight path. Let the belt hang
    // back as the harness loads and swing through as the thrust comes off.
    this.shift.subVectors(this.hips, this.lead).multiplyScalar(f.dhor ? 0.19 : 0.13)
    this.shift.z *= -0.68
    this.shift.clampLength(0, f.dhor ? 0.16 : 0.11).applyQuaternion(frame.invert())
    this.shift.y *= smooth(0.25, 1.2, f.height)
    const strain = clamp(1.18 * this.lead.distanceTo(this.hips))
    this.impact = damp(this.impact, strain, strain > this.impact ? 38 : 8.5, dt)
    this.quiet = Math.max(0, this.quiet - dt)
    // One physical accent when the harness takes up a sharp load. Let
    // it relax before arming another, including during a held turn.
    if (this.impact < 0.28) this.armed = true
    if (this.armed && this.impact > 0.46) {
      this.armed = false
      // A straight launch already has its own sound. Only accent a
      // change in course or a reversal against forward momentum.
      const transverse = steering.crossVectors(f.v, priorVelocity).length()
      const changingCourse = transverse > 0.21 * f.speed * dt * scale || this.lead.z < -0.5
      if (changingCourse && this.quiet === 0 && f.speed > 7 && f.launch < 0.6 && f.braking < 0.24) {
        f.cue('strain', strain)
        this.quiet = 0.33
      }
    }
  }
}
