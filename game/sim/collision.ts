import RAPIER from '@dimforge/rapier3d-compat'
import { Vector3, type Quaternion } from 'three'
import { hammerHalf } from './hammer'
import { City, SEA } from './city'
import { clamp, smooth } from './math'

const identity = { x: 0, y: 0, z: 0, w: 1 }
export const HALF = 0.96
const skin = 0.012
const cameraPadding = 0.185
const axes = ['x', 'y', 'z'] as const
export const stand = HALF + skin
export type Threat = 'dive' | 'obstacle'

/** Static scene. Sweep the entire displacement (up to 25m per step in the stratosphere). */
export class Collision {
  private world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  private suit = new RAPIER.Cuboid(0.435, HALF, 0.435)
  private mallet = new RAPIER.Cuboid(hammerHalf.x, hammerHalf.y, hammerHalf.z)
  private viewCenter = new Vector3()
  private viewHalf = new Vector3()
  private down = { x: 0, y: -1, z: 0 }
  private heading = new Vector3()
  private normal = new Vector3()
  private highest = -Infinity
  readonly wall = new Vector3()
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, this.down)
  constructor(city: City) {
    for (const t of [...city.towers, ...city.land, ...city.bridge]) {
      this.highest = Math.max(this.highest, t.top)
      this.world.createCollider(
        RAPIER.ColliderDesc.cuboid(t.w / 2, (t.top - t.bottom) / 2, t.d / 2).setTranslation(
          t.x,
          (t.top + t.bottom) / 2,
          t.z,
        ),
      )
    }
    this.world.updateSceneQueries()
  }
  dispose() {
    this.world.free()
  }
  floor(p: Vector3) {
    this.ray.origin = p
    const hit = this.world.castRay(this.ray, p.y - SEA + 1, true)
    return hit ? p.y - hit.toi : SEA
  }
  wallDistance(p: Vector3, outward: Vector3) {
    const direction = this.heading.copy(outward).negate()
    return this.world.castShape(p, identity, direction, this.suit, 6, false)?.toi ?? Infinity
  }
  sweepHammer(center: Vector3, rotation: Quaternion, velocity: Vector3, time: number) {
    const floor = this.heading.set(0, 1, 0).applyQuaternion(rotation)
    const height =
      hammerHalf.y * Math.abs(floor.y) +
      hammerHalf.x * Math.abs(this.heading.set(1, 0, 0).applyQuaternion(rotation).y) +
      hammerHalf.z * Math.abs(this.heading.set(0, 0, 1).applyQuaternion(rotation).y)
    const gap = center.y - height - SEA
    const water = gap <= 0 ? 0 : velocity.y < 0 ? -gap / velocity.y : Infinity
    const solid = this.world.castShape(center, rotation, velocity, this.mallet, time, true)
    return Math.min(water, solid?.toi ?? Infinity)
  }
  /** Let the articulated contacts handle a direct strike. Start the handoff
   * just ahead of the upright proxy so the raised fist or helmet hits first.
   * Only the speed into a surface counts. Grazing it at speed is safe. */
  hardImpact(p: Vector3, v: Vector3, dt: number, dhor: boolean) {
    if (v.lengthSq() <= 42 ** 2) return false
    const margin = dhor ? 1.56 : 0.74
    const ahead = dt + margin / v.length()
    const low = p.y + Math.min(0, v.y * ahead) - stand
    if (low > this.highest) return false
    const hit = this.world.castShape(p, identity, v, this.suit, ahead, false)
    if (hit) return -v.dot(hit.normal1) > 42
    return v.y < -42 && low <= SEA
  }
  /** Predict a hard hit if velocity is maintained. Reuse the movement sweep
   * so that a clear path under a bridge or beside a spire stays clear. */
  threat(p: Vector3, v: Vector3, off: boolean): Threat | undefined {
    const speed = v.length()
    if (speed <= (off ? 17 : 23)) return
    const dive = -v.y > (off ? 17 : 41)
    const ahead = off ? 1.1 : 0.54 + 0.38 * smooth(47, 320, speed)
    const horizon = dive ? 1.86 : ahead
    const low = p.y + Math.min(0, v.y * horizon) - stand
    if (low > this.highest) return
    const hit = this.world.castShape(p, identity, v, this.suit, horizon, false)
    if (!hit) return dive && low <= SEA ? 'dive' : undefined
    if (hit.normal1.y > 0.7) return dive ? 'dive' : undefined
    // When skirting a building only the velocity into its face matters.
    const closing = -v.dot(hit.normal1)
    if (hit.toi <= ahead && closing > (off ? 17 : 23)) return 'obstacle'
  }
  // Get a small collision neighborhood for articulated motion, in coordinates relative to p.
  nearby(p: Vector3, radius: number) {
    const shapes: { center: Vector3; half: Vector3 }[] = []
    const edges = { x: radius, y: radius, z: radius }
    this.world.collidersWithAabbIntersectingAabb(p, edges, (c) => {
      const h = c.halfExtents(),
        pos = c.translation()
      const center = new Vector3().copy(pos).sub(p)
      const lo = center.clone().sub(h).clampScalar(-radius, radius)
      const hi = center.clone().add(h).clampScalar(-radius, radius)
      const half = new Vector3().subVectors(hi, lo).multiplyScalar(0.5)
      if (Math.min(half.x, half.y, half.z) > 0.001) shapes.push({ center: lo.add(half), half })
      return true
    })
    return shapes
  }
  recover(p: Vector3, waterClearance = 1.5) {
    // Rebuild the upright volume around the limp hip. Use uncut bounds so a
    // point centered in a solid always has a definite way out, even in a seam.
    const half = { x: 0.46, y: stand, z: 0.46 }
    const low = SEA + stand + waterClearance
    p.y = Math.max(p.y, low)
    const start = p.clone()
    let top = p.y
    const correction = new Vector3()
    for (let i = 0; i < 12; i++) {
      let distance = 0
      this.world.collidersWithAabbIntersectingAabb(p, half, (c) => {
        const h = c.halfExtents(),
          a = c.translation()
        const x = h.x + half.x - Math.abs(p.x - a.x)
        const y = h.y + half.y - Math.abs(p.y - a.y)
        const z = h.z + half.z - Math.abs(p.z - a.z)
        if (Math.min(x, y, z) < 1e-5) return true
        top = Math.max(top, a.y + h.y + stand)
        // Never push below sea level, or back and forth across stacked floor seams.
        const down = p.y < a.y && a.y - h.y - stand >= low
        const dy = down ? y : a.y + h.y + stand - p.y
        const d = Math.min(x, dy, z)
        if (d > distance) {
          distance = d
          if (d === dy) correction.set(0, down ? -dy : dy, 0)
          else if (d === x) correction.set(p.x < a.x ? -x : x, 0, 0)
          else correction.set(0, 0, p.z < a.z ? -z : z)
        }
        return true
      })
      if (distance === 0) return
      if (i >= 5) {
        // Degenerate deep overlap. Ascend through each layer at the original x and z.
        p.copy(start)
        p.y = top
      } else p.add(correction)
    }
    p.y = this.highest + stand
  }
  cameraFraction(anchor: Vector3, target: Vector3) {
    if (Math.min(anchor.y, target.y) > this.highest + 0.2) return 1
    const delta = this.heading.subVectors(target, anchor)
    // Every solid is an axis-aligned box. Clip the arm against the padded
    // slabs directly. A swept sphere sometimes reported a hit in open air
    // when skimming the very wide street colliders at a shallow angle.
    const center = this.viewCenter.lerpVectors(anchor, target, 0.5)
    const half = this.viewHalf
      .set(Math.abs(delta.x), Math.abs(delta.y), Math.abs(delta.z))
      .multiplyScalar(0.5)
      .addScalar(cameraPadding)
    let fraction = 1
    this.world.collidersWithAabbIntersectingAabb(center, half, (box) => {
      const midpoint = box.translation()
      const size = box.halfExtents()
      let entry = 0,
        exit = fraction
      for (const key of axes) {
        const distance = midpoint[key] - anchor[key]
        const extent = size[key] + cameraPadding
        const step = delta[key]
        if (Math.abs(step) < 1e-8) {
          if (Math.abs(distance) > extent) return true
          continue
        }
        const middle = distance / step
        const radius = extent / Math.abs(step)
        entry = Math.max(entry, middle - radius)
        exit = Math.min(exit, middle + radius)
        if (entry > exit) return true
      }
      fraction = Math.max(0, entry - 0.025)
      return fraction > 0
    })
    return fraction
  }
  move(p: Vector3, v: Vector3, dt: number, walking: boolean) {
    let grounded = false,
      landing = 0,
      impact = 0
    if (Math.min(p.y, p.y + dt * v.y) - stand > this.highest) {
      p.addScaledVector(v, dt)
      return { grounded, landing, impact }
    }
    // The small downward probe keeps feet planted without accumulating vertical speed.
    if (walking) v.y = -3
    let time = dt
    for (let i = 0; i < 4 && time > 1e-7; i++) {
      if (v.lengthSq() < 1e-9) break
      const h = this.world.castShape(p, identity, v, this.suit, time, false)
      if (!h) {
        p.addScaledVector(v, time)
        break
      }
      p.addScaledVector(v, clamp(h.toi, 0, time))
      time -= h.toi
      const n = this.normal.copy(h.normal1)
      // Every proxy is axis-aligned. Snap edge normals to avoid climbing a wall on a glancing hit.
      const ax = Math.abs(n.x),
        ay = Math.abs(n.y),
        az = Math.abs(n.z)
      if (ay >= ax && ay >= az) n.set(0, Math.sign(n.y), 0)
      else if (ax >= az) n.set(Math.sign(n.x), 0, 0)
      else n.set(0, 0, Math.sign(n.z))
      const incoming = Math.max(0, -v.dot(n))
      p.addScaledVector(n, skin)
      if (n.y > 0) {
        grounded = true
        landing = Math.max(landing, incoming)
      } else if (incoming > impact) {
        impact = incoming
        this.wall.copy(n)
      }
      const rebound = n.y === 0 && incoming > 18 ? Math.min(12, incoming * 0.19) : 0
      v.addScaledVector(n, incoming + rebound)
    }
    if (walking && !grounded) v.y = 0
    return { grounded, landing, impact }
  }
}
