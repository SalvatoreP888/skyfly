import { Euler, Quaternion, Vector3 } from 'three'
import type { Flight } from './flight'
import { hammerCenter } from './hammer'
import { clamp, mix, smooth } from './math'
import { offsets, type Joint } from './skeleton'

const y = new Vector3(0, 1, 0),
  x = new Vector3(1, 0, 0)
const point = new Vector3()
const chest = new Quaternion(),
  shoulder = new Quaternion(),
  rotation = new Quaternion()
const angles = new Euler()
const upper = -offsets.foreR.y,
  lower = -offsets.handR.y
const head = new Vector3()
const elbowPoint = new Vector3()
const segment = new Vector3()
const closest = new Vector3()
const away = new Vector3()

// Work in the rib cage's local frame so rolls and dives need no special
// cases. Rotate about the shoulder until the limb clears the helmet.
function clearHelmet(joints: Record<Joint, Quaternion>) {
  const arm = joints.armR
  head.set(0, 0.148, -0.01).applyQuaternion(joints.head)
  head.add(offsets.head).sub(offsets.armR)
  const size = head.length()
  for (let i = 0; i < 3; i++) {
    elbowPoint.copy(offsets.foreR).applyQuaternion(arm)
    segment.copy(offsets.handR).applyQuaternion(joints.foreR).applyQuaternion(arm)
    // The upper and lower arms have slightly different radii.
    const along = head.dot(elbowPoint) / elbowPoint.lengthSq()
    closest.copy(elbowPoint).multiplyScalar(clamp(along))
    let clearance = 0.263
    const t = clamp(away.subVectors(head, elbowPoint).dot(segment) / segment.lengthSq())
    if (closest.distanceToSquared(head) >= clearance * clearance) {
      closest.copy(elbowPoint).addScaledVector(segment, t)
      clearance = 0.249
    }
    if (closest.distanceToSquared(head) >= clearance * clearance) break
    // Open the angle between shoulder-to-head and shoulder-to-contact.
    const length = closest.length()
    if (length < 1e-5) break
    const separate = Math.acos(
      clamp((size * size + length * length - clearance * clearance) / (2 * size * length), -1, 1),
    )
    const turn = separate - head.angleTo(closest)
    away.crossVectors(head, closest)
    if (away.lengthSq() < 1e-10) away.crossVectors(head, x)
    arm.premultiply(rotation.setFromAxisAngle(away.normalize(), turn + 0.003))
  }
}

/** Aim the center of the mallet, including the shaft past the wrist.
 * Solve the three rotations in the bend plane, then swing that plane
 * about the shoulder. No bone, grip or equipment is translated. */
export function reachHammer(
  f: Flight,
  joints: Record<Joint, Quaternion>,
  pose: { tuck: number; hover: number; glide: number; outside: number; crouch: number; response: number },
  dt: number,
) {
  const { tuck, hover: lift, glide, outside, crouch, response } = pose
  const { hammer, running: run } = f
  const pull = lift * hammer.tension
  const blend = smooth(0.02, 0.9, pull) * (1 - 0.65 * glide)
  const grip = Math.max(lift, 0.76 * f.charge)
  const rate = response + (1 - response) * response * 0.6 * pull
  const gather = clamp(1.9 * (hammer.draw - hammer.load))
  const snap = clamp(1.5 * hammer.load + 0.7 * f.inertia.impact + 0.26 * Math.abs(f.inertia.lead.x))
  const elbow = 0.63 + 0.59 * gather - 0.5 * snap
  const wrist = 0.725 + 0.09 * snap - 0.14 * gather
  const bend = elbow - wrist
  const dy =
    -upper - lower * Math.cos(elbow) + hammerCenter.y * Math.cos(bend) - hammerCenter.z * Math.sin(bend)
  const dz = -lower * Math.sin(elbow) + hammerCenter.y * Math.sin(bend) + hammerCenter.z * Math.cos(bend)
  const raise = Math.PI - Math.atan2(-dz, -dy)

  chest.multiplyQuaternions(joints.hip, joints.chest)
  point.copy(hammer.heading).applyQuaternion(chest.invert())
  // Sweep around the helmet when crossing the chest. A pull below the
  // feet comes around the outside of the shoulder, never through the neck.
  const low = smooth(-0.18, -0.88, point.y)
  const cross = smooth(0, -0.68, point.x)
  point.z += -0.31 + 0.68 * tuck + 0.105 * snap - low * 0.46
  point.y = Math.max(0.42, point.y) - 0.38 * low
  point.x = Math.max(
    -0.61 * Math.hypot(point.y, point.z),
    1.31 * point.x + 0.245 + 0.13 * f.inertia.lead.x + 0.68 * low,
  )
  point.normalize()
  const pole = -0.42 - 0.84 * cross + 0.09 * snap
  shoulder
    .setFromUnitVectors(y, point)
    .multiply(rotation.setFromAxisAngle(y, pole))
    .multiply(rotation.setFromAxisAngle(x, raise))

  // The resting and braking poses share the same upper arm and palm.
  // As the grip goes slack fold it back into a raised guard.
  const base =
    2.33 * grip + 0.32 * f.braking - (1 - grip) * (0.21 + 0.17 * Math.sin(f.stride) * run) + 0.13 * outside
  rotation.setFromEuler(angles.set(base, 0, 0.38 + 0.12 * lift + 0.18 * crouch, 'YXZ')).slerp(shoulder, blend)
  const turn = joints.armR.angleTo(rotation)
  joints.armR.slerp(rotation, turn > 0 ? Math.min(rate, (13.5 * dt) / turn) : rate)
  rotation.setFromEuler(
    angles.set(
      mix(0.48 + 0.17 * grip + 0.42 * run + 0.18 * crouch, elbow, blend),
      0,
      0.05 * (1 - blend),
      'YXZ',
    ),
  )
  joints.foreR.slerp(rotation, rate)
  rotation.setFromEuler(
    angles.set(
      mix(-1.09 + 0.49 * grip + 0.22 * run + 0.39 * crouch, -wrist, blend),
      (-0.35 + 0.18 * grip) * (1 - blend),
      -0.045,
      'YXZ',
    ),
  )
  joints.handR.slerp(rotation, rate)
  if (lift > 0.001 && rate > 0.02) clearHelmet(joints)
}
