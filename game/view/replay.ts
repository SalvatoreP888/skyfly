import { Vector3 } from 'three'
import { mix, smooth } from '../sim/math'
import { hammerCenter, hammerHalf } from '../sim/hammer'
import type { FlightImage, Take } from '../sim/take'

export const orbitFov = 46
const back = new Vector3(),
  right = new Vector3(),
  up = new Vector3()
const relative = new Vector3(),
  head = new Vector3(),
  focus = new Vector3()
const radius = hammerHalf.length()
const vertical = 1 / (0.946 * Math.tan((orbitFov * Math.PI) / 360))
const paddingY = Math.hypot(1, vertical)

export function replayFocus(image: FlightImage, out: Vector3) {
  const { hip, chest } = image.body.pose
  out.lerpVectors(hip.p, chest.p, 0.8)
  out.y = Math.max(image.ground + 0.24, out.y)
}

// The camera looks straight down its arm. Project each extremity onto
// the arm and add the distance necessary to fit its silhouette.
function fit(point: Vector3, r: number, horizontal: number, paddingX: number) {
  relative.subVectors(point, focus)
  return (
    back.dot(relative) +
    Math.max(
      Math.abs(right.dot(relative)) * horizontal + r * paddingX,
      Math.abs(up.dot(relative)) * vertical + r * paddingY,
    )
  )
}

/** Plan the lens distance once per take and aspect ratio. A seek to a
 * particular time must give exactly the same shot as continuous playback. */
export class ReplayShot {
  private aspect = 0
  private moving = false
  private extra: number[] = []
  private base = 0
  range = 0
  yaw = 0
  pitch = 0
  reset() {
    this.aspect = 0
  }
  private path(frame: FlightImage, seconds: number, take: Take) {
    // The hammer needs more lateral space than the folded jet suit.
    const portrait = Math.max(1, (frame.dhor ? 0.9 : 0.7) / this.aspect)
    if (!this.moving) {
      this.base = 3.65 * portrait
      return
    }
    // Rapid rolls rotate the pilot while the shot follows a slow arc.
    const t = seconds / Math.max(5, take.duration)
    this.yaw = -take.startYaw + (frame.dhor ? 1 : -1) * (0.44 + 2.98 * smooth(0, 1, t))
    this.pitch = 0.16 + 0.18 * Math.cos(t * 2 * Math.PI + 0.93)
    this.base = (3.42 + 0.72 * Math.sin(t * Math.PI) + 0.32 * Number(frame.dhor)) * portrait
  }
  private plan(take: Take) {
    const h = vertical / this.aspect
    const paddingX = Math.hypot(1, h)
    this.extra.length = 0
    take.inspect((frame, time) => {
      this.path(frame, time, take)
      const x = Math.sin(this.yaw),
        z = Math.cos(this.yaw),
        c = Math.cos(this.pitch)
      back.set(c * x, Math.sin(this.pitch), c * z)
      right.set(z, 0, -x)
      up.crossVectors(back, right)
      replayFocus(frame, focus)
      const p = frame.body.pose
      let distance = Math.max(
        fit(p.handR.p, 0.22, h, paddingX),
        fit(p.handL.p, 0.22, h, paddingX),
        fit(p.bootR.p, 0.24, h, paddingX),
        fit(p.bootL.p, 0.24, h, paddingX),
        fit(p.head.p, 0.31, h, paddingX),
      )
      if (frame.dhor) {
        head.copy(hammerCenter).applyQuaternion(p.handR.q).add(p.handR.p)
        distance = Math.max(distance, fit(head, radius, h, paddingX))
      }
      // Each one-second segment shares its largest demand with both
      // endpoints. Smooth interpolation can never dip below that demand.
      // A fixed shot uses just one segment, even during a fast reversal.
      const key = this.moving ? Math.floor(time) : 0
      const needed = distance - this.base
      this.extra[key] = Math.max(this.extra[key] ?? 0, needed)
      this.extra[key + 1] = Math.max(this.extra[key + 1] ?? 0, needed)
    })
  }
  place(take: Take, aspect: number, moving: boolean, yaw: number, pitch: number) {
    if (aspect !== this.aspect || this.moving !== moving) {
      this.aspect = aspect
      this.moving = moving
      this.yaw = yaw
      this.pitch = pitch
      this.plan(take)
    }
    this.path(take.image, take.position, take)
    const t = moving ? take.position : 0
    const k = Math.floor(t)
    this.range = this.base + mix(this.extra[k], this.extra[k + 1], smooth(0, 1, t - k))
  }
}
