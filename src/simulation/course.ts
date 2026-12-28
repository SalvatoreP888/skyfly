import { Vector3 } from 'three'
import { Flight, trimThrottle } from './flight'
import { wrap } from './world'

// Radius is the usable opening. The course starts at the first crossing,
// leaving time to experiment with power before beginning a timed run.
export const GATES = [
  [810, 298, 1620, 106],
  [880, 300, 903, 111],
  [1130, 265, 45, 108],
  [1400, 218, -868, 102],
  [1420, 193, -1710, 99],
  [1700, 189, -2560, 96],
  [1780, 202, -3450, 79],
  [1890, 216, -4290, 105],
  [2280, 265, -5070, 106],
  [2060, 338, -5870, 118],
  [1290, 386, -6300, 125],
  [519, 395, -6010, 117],
  [232, 371, -5210, 109],
  [458, 330, -4400, 108],
].map(([x, y, z, r], i, all) => {
  const prev = all[i - 1] ?? [810, 298, 2280],
    next = all[i + 1] ?? [x, y, z]
  const normal = new Vector3(x - prev[0], 0, z - prev[2]).normalize()
  if (i + 1 < all.length) normal.add(new Vector3(next[0] - x, 0, next[2] - z).normalize()).normalize()
  return { pos: new Vector3(x, y, z), r, normal }
})
const delta = new Vector3()
export function stamp(t: number) {
  const cs = Math.round(t * 100)
  return Math.floor(cs / 6000) + ':' + ((cs % 6000) / 100).toFixed(2).padStart(5, '0')
}
export class Course {
  index = 0
  start = 0
  penalty = 0
  finish = 0
  split = 0
  missed = false
  get target() {
    return GATES[this.index]
  }
  get complete() {
    return this.index >= GATES.length
  }
  reset() {
    this.index = this.start = this.penalty = this.finish = this.split = 0
    this.missed = false
  }
  elapsed(f: Flight) {
    return this.finish || (this.index ? f.time - this.start + this.penalty : 0)
  }
  distance(f: Flight) {
    const g = this.target
    return !g ? 0 : Math.hypot(wrap(f.pos.x - g.pos.x), f.pos.y - g.pos.y, wrap(f.pos.z - g.pos.z))
  }
  tick(f: Flight) {
    const g = this.target
    if (!g || f.crash) return false
    const a = delta.subVectors(f.previous, g.pos).dot(g.normal)
    const b = delta.subVectors(f.pos, g.pos).dot(g.normal)
    if (a * b <= 0 && a !== b && Math.abs(a - b) < 10) {
      delta.lerpVectors(f.previous, f.pos, a / (a - b)).sub(g.pos)
      if (delta.lengthSq() < g.r * g.r) {
        if (!this.index) this.start = f.time
        this.index++
        this.split = f.time
        this.missed = false
        if (this.complete) this.finish = this.elapsed(f)
        return true
      }
    }
    if (b > g.r * 0.5 || this.distance(f) > 1550) this.missed = true
    if (b < -g.r && this.distance(f) < 1030) this.missed = false
    return false
  }
  retry(f: Flight) {
    if (!this.index || this.complete) {
      f.reset('course', f.craft)
      this.reset()
      return
    }
    const time = f.time
    const anchor = GATES[this.index - 1].pos
    const dst = this.target.pos
    f.reset('course', f.craft)
    f.pos.copy(anchor)
    f.course = Math.atan2(dst.x - anchor.x, anchor.z - dst.z)
    f.vel.set(Math.sin(f.course) * f.speed, 0, -Math.cos(f.course) * f.speed)
    f.engine = f.throttle = trimThrottle(f.plane, f.speed, f.pos.y)
    f.time = time
    f.agl = f.pos.y - f.plane.gear - Math.max(0, f.world.height(f.pos.x, f.pos.z))
    f.align()
    this.missed = false
    this.penalty += 5
  }
}
