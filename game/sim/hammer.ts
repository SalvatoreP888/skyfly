import { Vector3 } from 'three'
import { clamp, damp, smooth } from './math'

// Model dimensions from the wrist pivot. The mallet is part of the closed
// right fist and keeps this grip even while the rest of the rig is limp.
export const hammerCenter = new Vector3(0, -0.089, -0.56)
export const hammerHalf = new Vector3(0.328, 0.17, 0.189)
export type Pilot = 'atlas' | 'dhor'

const goal = new Vector3(),
  axis = new Vector3()

function sweep(from: Vector3, to: Vector3, limit: number, portion = 1) {
  axis.crossVectors(from, to)
  const angle = Math.atan2(axis.length(), from.dot(to))
  const step = Math.min(limit, angle * portion)
  if (step === angle || angle < 1e-6) from.copy(to)
  else {
    // A direct reversal has no preferred plane. Keep a deterministic one.
    if (axis.lengthSq() < 1e-12) {
      axis.set(0, -1, 0)
      if (Math.abs(from.y) > 0.95) axis.set(1, 0, 0)
      axis.addScaledVector(from, -axis.dot(from))
    }
    from.applyAxisAngle(axis.normalize(), step).normalize()
  }
  return step
}

/** The head swings first. The line of force through the grip catches up
 * as the elbow straightens. Both are unit directions in world space. */
export class Hammer {
  readonly heading = new Vector3()
  readonly tow = new Vector3()
  tension = 0
  draw = 0
  load = 0
  private moving = false
  get drive() {
    // Give up some authority while winding up and deliver it as the arm
    // goes taut. The existing throttle and speed limits still apply.
    return (0.58 + 0.63 * this.tension) * (1 - 0.44 * this.draw + 0.55 * this.load)
  }
  save() {
    return {
      heading: this.heading.clone(),
      tow: this.tow.clone(),
      tension: this.tension,
      draw: this.draw,
      load: this.load,
      moving: this.moving,
    }
  }
  restore(state: ReturnType<Hammer['save']>) {
    this.heading.copy(state.heading)
    this.tow.copy(state.tow)
    this.tension = state.tension
    this.draw = state.draw
    this.load = state.load
    this.moving = state.moving
  }
  reset() {
    this.moving = false
    this.tension = this.load = this.draw = 0
    this.heading.set(0, 1, 0)
    this.tow.copy(this.heading)
  }
  pull(target: Vector3, dt: number) {
    const speed = target.length()
    const active = speed > 0.1
    const grip = smooth(1, 24, speed)
    this.tension = damp(this.tension, grip, active ? 14 : 8, dt)
    let demand = 0
    if (active) {
      goal.copy(target).divideScalar(speed)
      if (!this.moving) {
        // Restart in the chosen direction, never along a stale vector.
        this.heading.copy(goal)
        this.tow.copy(goal)
      } else {
        const step = sweep(this.heading, goal, dt * 17)
        const arc = this.tow.angleTo(this.heading)
        demand = clamp((0.18 * step) / dt + smooth(0.05, 0.63, arc))
        // Small corrections stay precise. Large redirections have to take
        // up the slack before the rest of the body can change course.
        const rate = 57 - 40 * smooth(0.045, 0.22, arc)
        sweep(this.tow, this.heading, dt * 11.5, 1 - Math.exp(-rate * dt))
      }
      demand = Math.max(demand, 1 - this.tension)
      target.copy(this.tow).multiplyScalar(speed)
    }
    const strain = grip * demand
    this.draw = damp(this.draw, strain, strain > this.draw ? 39 : 10, dt)
    this.load = damp(this.load, this.draw, this.draw > this.load ? 12 : 7, dt)
    this.moving = active
  }
}
