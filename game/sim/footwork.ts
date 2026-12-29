import { Euler, Matrix4, Quaternion, Vector3 } from 'three'
import type { Flight } from './flight'
import { clamp, mix, smooth, TAU } from './math'
import type { Pose } from './pose'

// Fractions of the gait cycle in stance shorten as the suit accelerates.
// Left/right hip pivots are independent. All lengths are in meters.
const upper = 0.411,
  lower = 0.417,
  reach = upper + lower - 0.001
export function strideLength(speed: number) {
  return 1.27 + 1.12 * smooth(1.2, 3.8, speed) + 1.57 * smooth(3.8, 8.6, speed)
}
const toward = new Vector3(),
  right = new Vector3(),
  up = new Vector3(),
  back = new Vector3()
const local = new Quaternion(),
  basis = new Matrix4(),
  angles = new Euler()
function pointBone(axis: Vector3, a: Vector3, b: Vector3, q: Quaternion) {
  up.subVectors(a, b).normalize()
  back.crossVectors(axis, up).normalize()
  q.setFromRotationMatrix(basis.makeBasis(axis, up, back))
}

export class Foot {
  private target = new Vector3()
  private planted = new Vector3()
  private locked = false
  private rotation = new Quaternion()
  private thigh: 'thighL' | 'thighR'
  private shin: 'shinL' | 'shinR'
  private boot: 'bootL' | 'bootR'
  constructor(private sign: number) {
    this.thigh = sign < 0 ? 'thighL' : 'thighR'
    this.shin = sign < 0 ? 'shinL' : 'shinR'
    this.boot = sign < 0 ? 'bootL' : 'bootR'
  }
  clear() {
    this.locked = false
  }
  place(f: Flight, pose: Pose, crouch: number) {
    const hip = pose[this.thigh].p
    const sign = this.sign
    const speed = f.horizontal
    const motion = smooth(0.04, 1.4, speed)
    const jog = smooth(1, 3.8, speed),
      sprint = smooth(3.8, 8.5, speed)
    const length = strideLength(speed)
    const stance = 0.69 / length
    const cycle = (f.stride / TAU + (sign < 0 ? 0.5 : 0)) % 1
    const step = clamp((cycle - stance) / (1 - stance))
    const lift = Math.sin(Math.PI * step) ** 2
    // Hermite return swing with derivatives matched to the planted foot.
    const travel =
      cycle < stance
        ? (cycle - stance / 2) * length
        : 0.345 * (1 - 2 * smooth(0, 1, step)) - (length - 0.69) * step * (1 - step) * (1 - 2 * step)
    const h = lift * (0.127 + 0.101 * jog + 0.174 * sprint) * (1 + 0.37 * Math.cos(Math.PI * step))
    const turn = -f.bodyYaw
    const plant = cycle < stance && motion > 0.95 && crouch < 0.03
    const depth = mix(0.092 * sign, travel, motion)
    const width = mix(0.252, 0.112, motion)
    const boot = this.target
      .set(sign * (width + 0.08 * crouch), 0.13 + h * motion, mix(depth, -0.23 * sign, crouch))
      .applyQuaternion(local.setFromEuler(angles.set(0, turn, 0)))
    boot.x += f.p.x
    boot.z += f.p.z
    boot.y += f.ground
    if (plant && this.locked && boot.distanceToSquared(this.planted) < 0.015) boot.copy(this.planted)
    else this.planted.copy(boot)
    this.locked = plant
    // Near ledges, avoid planting on an unsupported step.
    if (plant && f.ground - f.collision.floor(toward.copy(boot).setY(f.p.y)) > 0.18) {
      boot.x = mix(boot.x, f.p.x, 0.67)
      boot.z = mix(boot.z, f.p.z, 0.67)
      this.locked = false
    }
    const toe = -lift * (0.14 + 0.41 * jog + 0.3 * sprint) * Math.cos(step * Math.PI) * motion
    this.rotation.setFromEuler(
      angles.set(toe, turn - sign * (0.17 - 0.14 * motion + 0.15 * crouch), 0, 'YXZ'),
    )
    const horizontal = (boot.x - hip.x) ** 2 + (boot.z - hip.z) ** 2
    return clamp(hip.y - boot.y - Math.sqrt(Math.max(0.01, reach * reach - horizontal)), 0, 0.145)
  }
  solve(pose: Pose, joint: Record<keyof Pose, Quaternion>) {
    const hip = pose[this.thigh],
      knee = pose[this.shin],
      foot = pose[this.boot]
    const axis = toward.subVectors(this.target, hip.p)
    const d = clamp(axis.length(), 0.01, reach)
    axis.normalize()
    right.set(0, 0, -1).applyQuaternion(this.rotation).cross(axis).normalize().negate()
    const pole = back.crossVectors(right, axis)
    const x = (d * d + upper * upper - lower * lower) / (2 * d)
    knee.p
      .copy(hip.p)
      .addScaledVector(axis, x)
      .addScaledVector(pole, Math.sqrt(Math.max(0, upper * upper - x * x)))
    foot.p.copy(hip.p).addScaledVector(axis, d)
    pointBone(right, hip.p, knee.p, hip.q)
    pointBone(right, knee.p, foot.p, knee.q)
    foot.q.copy(this.rotation)
    joint[this.thigh].copy(pose.hip.q).invert().multiply(hip.q)
    joint[this.shin].copy(hip.q).invert().multiply(knee.q)
    joint[this.boot].copy(knee.q).invert().multiply(foot.q)
  }
}
