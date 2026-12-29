import { Vector3 } from 'three'
import type { Flight } from './flight'
import { smooth } from './math'

const links = 16
const back = new Vector3(),
  right = new Vector3(),
  wind = new Vector3()
const force = new Vector3(),
  tip = new Vector3(),
  sideways = new Vector3(),
  normal = new Vector3()
const joint = () => ({ p: new Vector3(), tangent: new Vector3(), across: new Vector3() })

/** A pair of split scarf tails anchored to Dhor's collar. The chain stores
 * directions rather than positions so the fabric cannot stretch or teleport
 * across the city when speed is high. Flow changes propagate down each tail. */
export class Sash {
  readonly strands = [0, 1].map(() => Array.from({ length: links + 1 }, joint))
  advance(f: Flight, dt: number, reset = false) {
    if (!f.dhor) return
    const chest = f.body.pose.chest
    const t = f.time
    back.set(0, 0, 1).applyQuaternion(chest.q)
    right.set(1, 0, 0).applyQuaternion(chest.q)
    const air = smooth(0.7, 19, f.speed * Math.sqrt(f.density))
    const speed = smooth(7, 115, f.speed)
    wind.copy(f.v).normalize().multiplyScalar(-air)
    const down = Math.max(0, 1 - air) * 0.96
    for (const [k, tail] of this.strands.entries()) {
      const step = (k === 0 ? 1.39 : 1.14) / links
      const first = tail[0]
      first.p
        .set(-0.171 + k * 0.016, 0.49, 0.218 - k * 0.004)
        .applyQuaternion(chest.q)
        .add(chest.p)
      first.tangent.copy(back).addScaledVector(right, -0.44).normalize()
      first.across.copy(right)
      for (let i = 1; i <= links; i++) {
        const u = i / links,
          prev = tail[i - 1],
          segment = tail[i]
        const phase = u * (7.8 + 2.5 * k) - t * (4.8 + air * 11.2 + speed * 5.4) + k * 1.81
        const flutter = Math.sin(phase) * (0.24 + 0.13 * air) + 0.14 * Math.sin(phase * 1.8)
        const spread = k === 0 ? 1 : 0.47
        force.copy(wind)
        force.y -= down
        // Lift clear of the shoulders first, then trail along the slipstream.
        force.addScaledVector(back, 0.79 * (1 - smooth(0, 0.42, u)) + 0.06 + air * 0.1 + u * 0.51 * flutter)
        force.addScaledVector(
          right,
          -(0.31 + 0.16 * air) * spread - 0.15 * air + 0.2 * Math.sin(t * 2 + u * 4) + u * flutter,
        )
        force.normalize()
        if (i > 1) force.lerp(prev.tangent, 0.46)
        if (reset) segment.tangent.copy(force)
        else segment.tangent.lerp(force, 1 - Math.exp((-dt * (19 + air * 12)) / (1 + u * 1.4)))
        segment.tangent.normalize()
        const clearance = prev.p.y - f.ground - 0.055
        if (clearance < step && segment.tangent.y * step < -clearance) {
          segment.tangent.y = Math.min(1, -clearance / step)
          segment.tangent.addScaledVector(back, 0.25).normalize()
        }
        segment.p.copy(prev.p).addScaledVector(segment.tangent, step)
        sideways.copy(right).addScaledVector(back, flutter * 0.8)
        normal.crossVectors(segment.tangent, sideways)
        if (normal.lengthSq() < 0.01) normal.crossVectors(segment.tangent, back)
        tip.crossVectors(normal, segment.tangent).normalize()
        if (tip.dot(prev.across) < 0) tip.negate()
        segment.across.copy(prev.across).lerp(tip, 0.71).normalize()
      }
    }
  }
}
