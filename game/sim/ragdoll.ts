import R from '@dimforge/rapier3d-compat'
import { Quaternion, Vector3 } from 'three'
import { SEA, surfaceGravity } from './city'
import type { Collision } from './collision'
import { clamp, smooth } from './math'
import { hammerCenter, hammerHalf } from './hammer'
import { bones, offsets, parents, poseMap, type Joint, type Pose } from './pose'

interface Segment {
  center: Vector3
  mass: number
  length: number
  radius: number
  limit: number
  hinge?: [number, number]
}
function shape(
  y: number,
  mass: number,
  length: number,
  radius: number,
  limit: number,
  z = 0,
  hinge?: [number, number],
): Segment {
  return { center: new Vector3(0, y, z), mass, length, radius, limit, hinge }
}
// The frame for each collider is its center of mass. Rig pivots are at the ends.
const specs = poseMap((bone) => {
  if (bone === 'hip') return shape(-0.006, 16, 0.27, 0.146, 0)
  if (bone === 'chest') return shape(0.278, 30, 0.526, 0.18, 0.65, 0.018)
  if (bone === 'head') return shape(0.137, 7, 0.28, 0.127, 0.98, -0.018)
  if (bone.startsWith('arm')) return shape(-0.155, 5, 0.334, 0.087, 2.18)
  if (bone.startsWith('fore')) return shape(-0.151, 4, 0.314, 0.078, 0, 0, [-0.08, 2.43])
  if (bone.startsWith('hand')) return shape(-0.087, 1.8, 0.187, 0.061, 0.84)
  if (bone.startsWith('thigh')) return shape(-0.208, 11, 0.415, 0.106, 1.42)
  if (bone.startsWith('shin')) return shape(-0.209, 7.5, 0.41, 0.096, 0, 0, [-2.39, 0.1])
  return shape(-0.046, 3.2, 0.197, 0.082, 0, -0.04, [-0.85, 0.63])
})
type Link = { body: R.RigidBody; joint: Joint; offset: Vector3; parent: R.RigidBody }
const tmp = new Vector3(),
  spin = new Vector3(),
  axis = new Vector3()
const rot = new Quaternion(),
  rel = new Quaternion(),
  child = new Quaternion()
const unitX = { x: 1, y: 0, z: 0 }
const area = poseMap((b) => 2 * specs[b].radius * specs[b].length)
const totalArea = bones.reduce((sum, b) => sum + area[b], 0)
const totalMass = bones.reduce((sum, b) => sum + specs[b].mass, 0)
const headMass = 7.4,
  handleMass = 0.8
const malletOffset = hammerCenter.clone().sub(specs.handR.center)

// An end-on limb sheds less speed than a broadside one. Interpolate
// with sin³(angle), then weight by the side area of each segment.
// Coefficients include the suit's mass and sea-level air density. These
// game values correspond to terminal speeds of about 94 and 67 m/s.
function tumbleDrag(pose: Pose, velocity: Vector3) {
  const direction = tmp.copy(velocity).normalize()
  let exposed = 0
  for (const b of bones) {
    const cos = axis.set(0, 1, 0).applyQuaternion(pose[b].q).dot(direction)
    const sin2 = Math.max(0, 1 - cos * cos)
    exposed += area[b] * sin2 * Math.sqrt(sin2)
  }
  return 0.0011 * (1 + exposed / totalArea)
}

function inverseInertia(body: R.RigidBody, { x, y, z }: Vector3) {
  const m = body.effectiveWorldInvInertiaSqrt()
  return (
    (m.m11 * x + m.m12 * y + m.m13 * z) ** 2 +
    (m.m12 * x + m.m22 * y + m.m23 * z) ** 2 +
    (m.m13 * x + m.m23 * y + m.m33 * z) ** 2
  )
}

/** Local articulated simulation. High-speed translation is evaluated outside the float32 solver.
 * A small moving collision neighborhood avoids stepping thousands of static city colliders. */
export class Ragdoll {
  private world = new R.World({ x: 0, y: 0, z: 0 })
  private origin = new Vector3()
  private separation = new Vector3()
  private visibleOrigin = new Vector3()
  private drift = new Vector3()
  private parts: Record<Joint, R.RigidBody>
  private links: Link[] = []
  private fixed: R.Collider[] = []
  private flying = true
  private elapsed = 0
  private quiet = 0
  private impactCooldown = 0
  private hitSpeed = 0
  private prev = new Vector3()
  constructor(
    private scene: Collision,
    pose: Pose,
    last: Pose,
    p: Vector3,
    v: Vector3,
    bank: number,
    dt: number,
    private dhor = false,
  ) {
    this.world.numSolverIterations = dhor ? 12 : 8
    this.world.integrationParameters.maxCcdSubsteps = 2
    this.origin.copy(p)
    this.drift.copy(v)
    const scale = smooth(0, 42, v.length())
    // Transfer the visible motion of each limb into the solver, including
    // mid-roll cuts. Airflow adds tumble at speed. A stationary suit gets no kick.
    const spinInAir = new Vector3(1.72, 0.42, bank * 1.8 - 1.18).multiplyScalar(scale)
    const rootDelta = pose.hip.p.clone().sub(last.hip.p)
    this.parts = poseMap((b) => {
      const { center, mass, length, radius } = specs[b]
      const m = pose[b]
      const c = center.clone().applyQuaternion(m.q).add(m.p).sub(p)
      const old = center.clone().applyQuaternion(last[b].q).add(last[b].p).add(rootDelta).sub(p)
      const vel = c.clone().sub(old).divideScalar(dt).clampLength(0, 9)
      vel.add(tmp.crossVectors(spinInAir, c))
      const delta = rot.copy(m.q).multiply(rel.copy(last[b].q).invert())
      const startSpin = new Vector3(delta.x, delta.y, delta.z)
      const angle = 2 * Math.atan2(startSpin.length(), Math.abs(delta.w))
      startSpin.setLength(Math.sign(delta.w) * Math.min(16, angle / dt)).add(spinInAir)
      const rb = this.world.createRigidBody(
        R.RigidBodyDesc.dynamic()
          .setTranslation(c.x, c.y, c.z)
          .setRotation(m.q)
          .setLinvel(vel.x, vel.y, vel.z)
          .setAngvel(startSpin)
          .setCcdEnabled(true)
          .setAngularDamping(0.29)
          .setCanSleep(false),
      )
      const collider = R.ColliderDesc.capsule(Math.max(0.004, length / 2 - radius), radius)
      this.world.createCollider(collider.setMass(mass).setRestitution(0.15).setFriction(0.69), rb)
      if (dhor && b === 'handR') {
        // A compound body keeps the handle locked into the fingers while
        // the leverage of the head is felt all the way up to the shoulder.
        const edge = 0.02
        const head = R.ColliderDesc.roundCuboid(
          hammerHalf.x - edge,
          hammerHalf.y - edge,
          hammerHalf.z - edge,
          edge,
        )
          .setTranslation(malletOffset.x, malletOffset.y, malletOffset.z)
          .setMass(headMass)
          .setFriction(0.78)
          .setRestitution(0.085)
        const grip = R.ColliderDesc.cuboid(0.033, 0.033, 0.334)
          .setTranslation(0, -0.002, -0.068)
          .setMass(handleMass)
        this.world.createCollider(head, rb)
        this.world.createCollider(grip, rb)
        rb.setLinvel(
          vel.add(tmp.crossVectors(startSpin, axis.copy(rb.localCom()).applyQuaternion(m.q))),
          true,
        )
      }
      return rb
    })
    for (const b of bones) {
      const a = parents[b]
      if (!a) continue
      const parent = this.parts[a],
        body = this.parts[b]
      const offset = offsets[b].clone().sub(specs[a].center)
      const anchor = specs[b].center.clone().negate()
      const hinge = specs[b].hinge
      const desc = hinge ? R.JointData.revolute(offset, anchor, unitX) : R.JointData.spherical(offset, anchor)
      const joint = this.world.createImpulseJoint(desc, parent, body, true)
      joint.setContactsEnabled(false)
      if (hinge) (joint as R.RevoluteImpulseJoint).setLimits(...hinge)
      this.links.push({ body, parent, offset, joint: b })
    }
    this.clearReleasePose(p)
  }
  /** The powered controller uses one compact hull. A landing or an
   * interrupted recovery can still have a shoulder through a wall or the
   * hammer below the street. Move the entire local frame clear before
   * starting contacts so the solver never pries those joints apart. */
  private clearReleasePose(p: Vector3) {
    if (p.y > 565) return
    const solids = this.scene.nearby(p, 4)
    if (p.y < SEA + 2.6) solids.push({ center: new Vector3(0, SEA - p.y - 2, 0), half: new Vector3(4, 2, 4) })
    if (!solids.length) return
    const boxes = solids.map(({ center, half }) => {
      // Only a face on the pilot's side can be an exit. At street level
      // the underside of a wall would otherwise push the hammer down
      // through the floor, which would push it straight back up.
      for (const key of ['x', 'y', 'z'] as const) {
        if (Math.abs(center[key]) <= half[key] + 0.0001) {
          center[key] = 0
          half[key] = 4
        }
      }
      return { center, box: new R.Cuboid(half.x, half.y, half.z) }
    })
    const position = new Vector3(),
      direction = new Vector3(),
      identity = new Quaternion()
    for (let pass = 0; pass < 8; pass++) {
      let depth = 0.001
      for (const { center, box } of boxes) {
        position.copy(center).sub(this.separation)
        this.world.forEachCollider((part) => {
          const contact = part.contactShape(box, position, identity, 0)
          if (contact && -contact.distance > depth) {
            direction.copy(contact.normal2)
            depth = -contact.distance
          }
        })
      }
      if (depth <= 0.001) break
      this.separation.addScaledVector(direction, depth + 0.0008)
    }
    this.origin.add(this.separation)
  }
  dispose() {
    this.world.free()
  }
  private contactFrame(p: Vector3) {
    for (const c of this.fixed) this.world.removeCollider(c, false)
    this.fixed = []
    // A roof slide or a glance off a wall can turn into another free fall.
    // Split bulk motion from limb velocities again once every part is clear.
    const released = !this.flying && p.y > SEA + 2.2 && !this.scene.nearby(p, 2.2).length
    if (released) {
      this.drift.setScalar(0)
      const extra = this.dhor ? headMass + handleMass : 0
      for (const b of bones)
        this.drift.addScaledVector(
          tmp.copy(this.parts[b].linvel()),
          (specs[b].mass + (b === 'handR' ? extra : 0)) / (totalMass + extra),
        )
    }
    for (const b of bones) {
      const body = this.parts[b]
      const delta = tmp.copy(body.translation()).add(this.origin).sub(p)
      body.setTranslation(delta, true)
      if (this.flying) {
        body.setLinvel(tmp.copy(body.linvel()).add(this.drift).clampLength(0, 24), true)
        body.setAngularDamping(3.7)
      } else if (released) {
        body.setLinvel(tmp.copy(body.linvel()).sub(this.drift), true)
        body.setAngularDamping(0.29)
      }
    }
    this.origin.copy(p)
    if (released) {
      this.flying = true
      this.world.gravity.y = 0
      this.quiet = 0
      return
    }
    this.drift.setScalar(0)
    this.flying = false
    this.world.gravity.y = -9.81
    for (const { center: c, half: h } of this.scene.nearby(p, 14)) {
      const desc = R.ColliderDesc.cuboid(h.x, h.y, h.z).setTranslation(c.x, c.y, c.z)
      this.fixed.push(this.world.createCollider(desc.setFriction(0.77)))
    }
    if (p.y < 12) {
      // A powerless suit floats at the waterline and stays unpowered.
      this.fixed.push(
        this.world.createCollider(
          R.ColliderDesc.cuboid(14, 1, 14)
            .setTranslation(0, SEA - p.y - 1, 0)
            .setFriction(0.52),
        ),
      )
    }
  }
  private substep(dt: number, wind: number) {
    // Soft angular stops on ball joints. All torques have equal and opposite reactions.
    for (const { joint: b, body, parent } of this.links) {
      const { limit, mass } = specs[b]
      if (limit === 0) continue
      rot.copy(parent.rotation())
      rel.copy(rot).invert().multiply(child.copy(body.rotation()))
      const angle = 2 * Math.acos(Math.min(1, Math.abs(rel.w)))
      axis
        .set(rel.x, rel.y, rel.z)
        .normalize()
        .applyQuaternion(rot)
        .multiplyScalar(rel.w < 0 ? -1 : 1)
      const omega = spin.copy(parent.angvel()).sub(body.angvel())
      const gap = (this.dhor && b === 'armR' ? 2.94 : limit) - angle
      // Stop outward motion before the next substep crosses the limit.
      // When an impact forces a joint past it, return over several substeps.
      const speed = -axis.dot(omega)
      const overshoot = speed - Math.max(-16, (gap * (gap > 0 ? 1 : 0.24)) / dt)
      const impulse =
        overshoot > 0 ? overshoot / (inverseInertia(parent, axis) + inverseInertia(body, axis)) : 0
      const scale = mass * 0.07 * dt
      axis.multiplyScalar(-impulse - angle * 1.4 * scale).addScaledVector(omega, 1.65 * scale)
      body.applyTorqueImpulse(axis, true)
      parent.applyTorqueImpulse(axis.negate(), true)
    }
    for (const b of bones) {
      const rb = this.parts[b]
      spin.copy(rb.angvel())
      if (spin.lengthSq() > 400) rb.setAngvel(spin.setLength(20), true)
      if (this.flying && wind > 0.05) {
        const { mass } = specs[b]
        const len = 0.1 + Math.abs(specs[b].center.y)
        const d = this.elapsed * 4.2 + mass * 2 + (b.endsWith('L') ? 2.7 : 0)
        // Gusts catch broadside panels harder than an edge-on surface.
        axis.set(0, 1, 0).applyQuaternion(rot.copy(rb.rotation()))
        tmp.copy(this.drift).normalize()
        const side = 1 - Math.abs(axis.dot(tmp))
        tmp.multiplyScalar(-wind * dt * mass * (side - 0.4) * 3)
        tmp.x += Math.sin(d) * len * wind * dt * mass * 3
        rb.applyImpulse(tmp, true)
      }
    }
    this.world.step()
    // A palm pinned under the torso can overpower the soft wrist stop.
    // Project the two terminal links around their anchors. This keeps
    // the knuckles from folding backwards without moving the forearm.
    // Allow time to release the extended powered-flight pose on a cut.
    const maximum = 1.15 + 0.64 * (1 - smooth(0, 0.065, this.elapsed))
    for (const name of ['handL', 'handR'] as const) {
      const hand = this.parts[name]
      rot.copy(this.parts[parents[name]!].rotation()).normalize()
      child.copy(hand.rotation()).normalize()
      const angle = rot.angleTo(child)
      if (angle <= maximum) continue
      const center = specs[name].center
      const pivot = axis.copy(hand.translation()).sub(tmp.copy(center).applyQuaternion(child))
      // Snapping a pinned hammer through the wall injects a large separating
      // impulse into the elbow. Limit the speed of this extra correction,
      // allowing the contact solver to move the rest of the arm with it.
      const weighted = this.dhor && name === 'handR' && !this.flying
      child.slerp(rot, weighted ? Math.min(15 * dt, angle - maximum) / angle : 1 - maximum / angle)
      hand.setRotation(child, true)
      hand.setTranslation(pivot.add(tmp.copy(center).applyQuaternion(child)), true)
    }
  }
  step(dt: number, p: Vector3, v: Vector3, pose: Pose, density: number) {
    this.elapsed += dt
    this.impactCooldown -= dt
    if (this.quiet > 0.93) {
      v.setScalar(0)
      return 0
    }
    if (this.flying) {
      this.drift.y -= dt * surfaceGravity(p.y)
      const drag = tumbleDrag(pose, this.drift)
      this.drift.multiplyScalar(1 / (1 + drag * this.drift.length() * density * dt))
      // Look ahead far enough to stop even at maximum speed. Keep translation at full
      // speed until the last meter. The armor absorbs the excess energy at impact.
      let nearest = Infinity
      if (p.y < 565) {
        const s = this.drift.length() * dt + (this.dhor ? 2.55 : 1.42)
        const nearby = this.scene.nearby(p, s)
        const sea = p.y < SEA + s
        if (nearby.length || sea) {
          if (this.dhor) {
            const hand = this.parts.handR
            rot.copy(hand.rotation())
            const center = axis
              .copy(malletOffset)
              .applyQuaternion(rot)
              .add(hand.translation())
              .add(this.origin)
            const lever = spin.copy(center).sub(this.origin).sub(hand.worldCom())
            const velocity = tmp.copy(hand.angvel()).cross(lever).add(hand.linvel()).add(this.drift)
            nearest = this.scene.sweepHammer(center, rot, velocity, dt) / dt
          }
          // Sweep each oriented capsule's bounds. A flight parallel to a roof keeps its momentum.
          for (const b of bones) {
            const part = this.parts[b]
            const { length, radius } = specs[b]
            const from = axis.copy(part.translation()).add(this.origin).sub(p)
            const end = tmp.copy(part.linvel()).add(this.drift).multiplyScalar(dt)
            const span = spin
              .set(0, 1, 0)
              .applyQuaternion(rot.copy(part.rotation()))
              .multiplyScalar(Math.max(0, length * 0.5 - radius))
            for (const { center: c, half: h } of nearby) {
              let t0 = 0,
                t1 = 1
              for (const a of ['x', 'y', 'z'] as const) {
                const pad = Math.abs(span[a]) + radius + 0.008
                const low = c[a] - from[a] - h[a] - pad,
                  high = c[a] - from[a] + h[a] + pad
                if (Math.abs(end[a]) < 1e-9) {
                  if (low > 0 || high < 0) {
                    t0 = 2
                    break
                  }
                } else {
                  const a0 = low / end[a],
                    a1 = high / end[a]
                  t0 = Math.max(t0, Math.min(a0, a1))
                  t1 = Math.min(t1, Math.max(a0, a1))
                }
              }
              if (t0 <= t1) nearest = Math.min(nearest, t0)
            }
            const gap = p.y + from.y - SEA - radius - Math.abs(span.y)
            if (sea && gap + Math.min(0, end.y) <= 0)
              nearest = Math.min(nearest, clamp(gap / Math.max(0.001, -end.y)))
          }
        }
      }
      const travel = this.drift.length()
      this.origin.addScaledVector(this.drift, dt * Math.min(nearest, 1))
      if (nearest <= 1) {
        this.hitSpeed = travel
        this.contactFrame(tmp.copy(this.parts.hip.translation()).add(this.origin).clone())
      }
    } else if (this.origin.distanceToSquared(p) > 49) this.contactFrame(p)
    const wind = smooth(1, 64, v.length() * Math.sqrt(density))
    this.prev.copy(v)
    const hardContact = this.hitSpeed > 3 || this.impactCooldown > 0 || v.lengthSq() > 16
    // Resolve the first blow of a weighted hammer in smaller increments.
    // The wrist can reverse while the torso is still moving into the wall.
    const hammerStrike = this.dhor && (this.hitSpeed > 3 || this.impactCooldown > 0.16)
    const steps = this.flying ? 2 : hammerStrike ? 12 : hardContact ? 6 : 3
    this.world.timestep = dt / steps
    for (let i = 0; i < steps; i++) this.substep(dt / steps, wind)
    // Blend the clearance into the visible motion over the first 120 ms.
    // This translation is never added to the pilot's physical velocity.
    const display = this.visibleOrigin
      .copy(this.origin)
      .addScaledVector(this.separation, smooth(0, 0.12, this.elapsed) - 1)
    for (const b of bones) {
      const rb = this.parts[b],
        target = pose[b]
      target.q.copy(rb.rotation()).normalize()
      target.p.copy(rb.translation()).sub(tmp.copy(specs[b].center).applyQuaternion(target.q)).add(display)
    }
    p.copy(pose.hip.p)
    v.copy(this.parts.hip.linvel()).add(this.drift)
    if (this.flying) return 0
    if (
      v.lengthSq() < 0.018 &&
      bones.every((b) => {
        const rb = this.parts[b]
        return tmp.copy(rb.linvel()).lengthSq() < 0.045 && tmp.copy(rb.angvel()).lengthSq() < 0.14
      })
    )
      this.quiet += dt
    else this.quiet = 0
    const change = this.prev.distanceTo(v)
    if (this.impactCooldown < 0 && (change > 3 || this.hitSpeed > 6)) {
      this.impactCooldown = 0.22
      const hit = Math.max(this.hitSpeed, this.prev.length())
      this.hitSpeed = 0
      return hit
    }
    return 0
  }
}
