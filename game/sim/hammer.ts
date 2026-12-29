import { Vector3 } from 'three'
import { damp, smooth } from './math'

// Model dimensions from the wrist pivot. The mallet is part of the closed
// right fist and keeps this grip even while the rest of the rig is limp.
export const hammerCenter = new Vector3(0, -0.089, -0.56)
export const hammerHalf = new Vector3(0.328, 0.17, 0.189)
export type Pilot = 'atlas' | 'dhor'

const goal = new Vector3(),
  axis = new Vector3()

/** Kinematic guide for the flying hammer. The hammer swings onto the requested
 * path first. Tension builds behind it, pulling the body onto a wider arc. */
export class Hammer {
  readonly heading = new Vector3()
  tension = 0
  private moving = false
  save() {
    return { heading: this.heading.clone(), tension: this.tension, moving: this.moving }
  }
  restore(state: ReturnType<Hammer['save']>) {
    this.heading.copy(state.heading)
    this.tension = state.tension
    this.moving = state.moving
  }
  reset() {
    this.moving = false
    this.tension = 0
    this.heading.set(0, 1, 0)
  }
  pull(target: Vector3, dt: number) {
    const speed = target.length()
    const active = speed > 0.1
    this.tension = damp(this.tension, smooth(1, 24, speed), active ? 14 : 8, dt)
    if (active) {
      goal.copy(target).divideScalar(speed)
      if (!this.moving) this.heading.copy(goal)
      else {
        axis.crossVectors(this.heading, goal)
        const angle = Math.atan2(axis.length(), this.heading.dot(goal))
        const slew = dt * 11.5
        if (angle <= slew) this.heading.copy(goal)
        else {
          if (axis.lengthSq() < 1e-8) {
            axis.set(0, -1, 0)
            if (Math.abs(goal.y) > 0.95) axis.set(1, 0, 0)
            axis.addScaledVector(this.heading, -axis.dot(this.heading))
          }
          this.heading.applyAxisAngle(axis.normalize(), slew).normalize()
        }
      }
      target.copy(this.heading).multiplyScalar(speed)
    }
    this.moving = active
  }
}
