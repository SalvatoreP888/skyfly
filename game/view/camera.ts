import * as T from 'three'
import type { Flight } from '../sim/flight'
import { clamp, damp, mix, smooth, wrap } from '../sim/math'
import { SEA } from '../sim/city'
import { hammerCenter, hammerHalf } from '../sim/hammer'
import { Glance } from './glance'

const anchor = new T.Vector3(),
  target = new T.Vector3(),
  offset = new T.Vector3()
const e = new T.Euler()
const mallet = new T.Vector3(),
  framing = new T.Vector3(),
  inverse = new T.Quaternion()
const radius = hammerHalf.length()

// Signed translation to get the enclosing sphere inside a pair of
// frustum planes. The two planes are x = ±slope * depth (or y).
function overhang(axis: number, depth: number, slope: number) {
  return Math.sign(axis) * Math.max(0, Math.abs(axis) + radius * Math.hypot(1, slope) - depth * slope)
}
export class Chase {
  readonly glance = new Glance()
  readonly camera = new T.PerspectiveCamera(58, 1, 0.12, 18000)
  screenHeight = 840
  private yaw = 0
  private pitch = 0
  private roll = 0
  private reach = 1
  private walk = 1
  private glide = 0
  private surge = 0
  private loose = 0
  private shoulder = 0
  private pull = 0
  private counter = 0
  private readonly room = new T.Vector3()
  private speedFov = 0
  private skimming = 0
  private shake = 0
  private leveling = 0
  private unbanked = new T.Quaternion()
  private previous = new T.Quaternion()
  private difference = new T.Quaternion()
  private tracking = false
  private freeFrame = new T.Quaternion()
  private releaseFrame = new T.Quaternion()
  private followingRoll = false
  private levelingRoll = false
  private lastIntro = 1
  private introP = new T.Vector3()
  private introQ = new T.Quaternion()
  private introFov = 48
  visibility = 1
  first = false
  reduced = false
  private actualFirst = false
  reset(f: Flight) {
    this.glance.reset()
    this.yaw = f.yaw
    this.pitch = f.pitch
    this.walk = f.phase === 'walk' ? 1 : 0
    this.speedFov = this.shake = this.roll = this.glide = this.skimming = 0
    this.surge = this.loose = this.shoulder = this.pull = this.counter = 0
    this.room.setScalar(0)
    this.tracking = false
    this.followingRoll = f.acro && (f.powered || f.phase === 'off')
    this.levelingRoll = false
    if (this.followingRoll) {
      this.freeFrame.copy(f.attitude.rotation)
      this.releaseFrame.copy(f.attitude.rotation)
    }
    this.leveling = 0
    this.reach = 1
    this.lastIntro = 1
  }
  // Near vertical, turning the heading twists the entire image. Counter only
  // that twist, then let the horizon settle as the pilot levels off.
  private orient(f: Flight, pitch: number, yaw: number, bank: number, dt: number) {
    if (f.acro && (f.powered || f.phase === 'off')) {
      // Smooth the actual orientation, not three angles that can jump at
      // vertical. Local tilt and the pilot's free look are applied last.
      if (!this.followingRoll) this.freeFrame.setFromEuler(e.set(this.pitch, -this.yaw, 0, 'YXZ'))
      this.freeFrame.slerp(f.attitude.rotation, 1 - Math.exp(-(this.actualFirst ? 48 : 25) * dt))
      this.followingRoll = true
      this.tracking = false
      this.leveling = 0
      this.camera.quaternion
        .copy(this.freeFrame)
        .multiply(this.difference.setFromEuler(e.set(pitch - this.pitch, this.yaw - yaw, bank, 'YXZ')))
      this.releaseFrame.copy(this.camera.quaternion)
      this.glance.apply(this.camera.quaternion, dt)
      return
    }
    if (this.followingRoll) {
      this.followingRoll = false
      this.levelingRoll = true
    }
    const next = this.unbanked.setFromEuler(e.set(pitch, -yaw, 0, 'YXZ'))
    const vertical = smooth(1.12, 1.385, Math.abs(Math.asin(Math.sin(pitch))))
    if (this.tracking) {
      const d = this.difference.copy(this.previous).invert().multiply(next)
      const twist = wrap(2 * Math.atan2(d.z, d.w))
      this.leveling = wrap(this.leveling - twist * vertical)
      const max = (this.reduced ? 0.35 : 0.68) * dt * (1 - vertical)
      this.leveling -= clamp(this.leveling, -max, max)
    }
    this.previous.copy(next)
    this.tracking = true
    this.camera.quaternion.setFromEuler(e.set(pitch, -yaw, bank + this.leveling, 'YXZ'))
    if (this.levelingRoll) {
      // Exit Acro or land while inverted. Limit the total angular step,
      // including the change from local tilt to a world-space horizon.
      const target = this.camera.quaternion
      this.releaseFrame.rotateTowards(target, (this.reduced ? 2.5 : 4.3) * dt)
      this.levelingRoll = this.releaseFrame.angleTo(target) > 1e-5
      target.copy(this.releaseFrame)
    }
    this.glance.apply(this.camera.quaternion, dt)
  }
  private frameHammer(f: Flight, dt: number) {
    const cam = this.camera
    const hand = f.body.pose.handR
    mallet
      .copy(hammerCenter)
      .applyQuaternion(hand.q)
      .add(hand.p)
      .sub(anchor)
      .sub(offset)
      .applyQuaternion(inverse.copy(cam.quaternion).invert())
    const vertical = Math.tan((cam.fov * Math.PI) / 360)
    const horizontal = vertical * cam.aspect
    const depth = -mallet.z
    // Anticipate the edge with a small, damped pullback. Split the
    // correction with a sideways shift so the pilot stays readable.
    const x = overhang(mallet.x, depth, 0.78 * horizontal)
    const y = overhang(mallet.y, depth, 0.78 * vertical)
    framing.set(0.56 * x, 0.56 * y, 0.44 * Math.max(Math.abs(x) / horizontal, Math.abs(y) / vertical))
    const rate = framing.z > this.room.z ? 16 : 7
    this.room.lerp(framing, 1 - Math.exp(-rate * dt))
    if (this.room.lengthSq() < 1e-8) this.room.setScalar(0)
    framing.copy(this.room)
    // Only an unusually fast sweep can outrun the damping. Keep all
    // corners in view without changing camera direction or field of view.
    framing.x += overhang(mallet.x - framing.x, depth + framing.z, 0.96 * horizontal)
    framing.y += overhang(mallet.y - framing.y, depth + framing.z, 0.96 * vertical)
    offset.add(framing.applyQuaternion(cam.quaternion))
  }
  update(f: Flight, dt: number, intro: number, time: number) {
    const cam = this.camera,
      aspect = cam.aspect
    const off = f.phase === 'off'
    this.actualFirst = this.first && !off && intro <= 0
    const motion = this.reduced ? 0 : 1
    const portrait = clamp((1.23 - aspect) / 0.54)
    const walk = f.phase === 'walk'
    this.walk = damp(this.walk, walk ? 1 : 0, 4.5, dt)
    this.skimming = damp(
      this.skimming,
      f.overWater && f.powered ? motion * (1 - smooth(2, 13, f.height)) * smooth(15, 40, f.horizontal) : 0,
      5.2,
      dt,
    )
    this.glide = damp(this.glide, smooth(7, 37, f.v.dot(f.aim)) * (off ? 0 : 1), 6, dt)
    // Let the camera fall behind the first burst, then catch up. The
    // relative arm is bounded even if the pilot is already supersonic.
    const along = f.accel.dot(f.v) / Math.max(1, f.speed)
    this.surge = damp(this.surge, motion * smooth(5, 38, f.speed) * clamp(along / 110, -1, 1), 9, dt)
    this.loose = damp(this.loose, Number(off), 9, dt)
    this.shoulder = damp(this.shoulder, motion * clamp(-f.bank, -1, 1), 5.9, dt)
    // Hold the previous line for a beat as the pilot changes course.
    // Use a bounded offset, so a sharp pull can't change the player's aim.
    const load = motion * this.glide * (1 - portrait) * (1 - this.skimming)
    const tension = f.dhor ? 0.44 * f.hammer.load + 0.56 * f.inertia.impact : f.inertia.impact
    this.pull = damp(this.pull, load * tension, 9, dt)
    this.counter = damp(this.counter, load * f.inertia.lead.x, 7.6, dt)
    this.speedFov = damp(
      this.speedFov,
      8 * smooth(0, 57, f.speed) + 10 * smooth(56, 445, f.speed) + 3 * f.boom,
      5,
      dt,
    )
    this.shake = damp(this.shake, f.impact ** 3 + f.slam ** 2 + f.boom ** 3 + 0.6 * f.launch ** 3, 10, dt)
    const turn = wrap(f.yaw - this.yaw)
    this.yaw = wrap(this.yaw + turn * (1 - Math.exp(-(this.actualFirst ? 48 : 19) * dt)))
    this.pitch = f.free
      ? wrap(this.pitch + wrap(f.pitch - this.pitch) * (1 - Math.exp(-25 * dt)))
      : damp(this.pitch, f.pitch, 25, dt)
    this.roll = damp(this.roll, (-f.bank * 0.2 - 0.149 * Math.sin(f.roll)) * motion, 7, dt)
    const shake = motion * (this.shake * 0.011 + 0.00076 * f.burn)
    const swaying = shake * Math.sin(time * 49)
    const pitch = this.pitch + swaying
    const yaw = this.yaw + shake * Math.sin(time * 67)
    if (this.actualFirst) {
      this.room.setScalar(0)
      const head = f.body.pose.head
      if (this.reduced) target.set(0, 0.74, -0.03).applyQuaternion(f.body.pose.hip.q).add(f.p)
      else target.set(0, 0.108, -0.067).applyQuaternion(head.q).add(head.p)
      anchor.copy(f.p)
      offset.copy(target).sub(anchor)
      cam.position.copy(anchor).addScaledVector(offset, f.collision.cameraFraction(anchor, target))
      this.orient(f, pitch, yaw, this.roll * 0.67, dt)
      cam.fov = 73 + this.speedFov * 0.62 * motion + portrait * 6
      this.visibility = 0
    } else {
      const roll = this.roll
      const tilt =
        (-0.048 - 0.118 * this.glide - 0.052 * this.walk - 0.135 * this.skimming - 0.066 * load) *
        (1 - smooth(1.08, 1.46, Math.abs(Math.asin(Math.sin(pitch)))))
      this.orient(f, pitch + tilt, yaw, roll, dt)
      cam.fov =
        (this.reduced ? 63 : 58 + this.speedFov - 3 * this.walk + 4 * this.loose + 4.7 * this.surge) +
        7 * portrait
      // Damping is local to the camera arm. The suit won't outrun its camera at Mach 1.
      const sideView = this.glance.profile
      // At a fixed vertical FOV the distance needed for a full swing grows
      // with inverse aspect. Reduced motion reserves that space up front.
      const narrow = clamp(0.73 / aspect - 1, 0, 1.5)
      const clearance = this.reduced ? Math.max(0.92 * (1 - portrait), 3.62 * narrow) : 0.6 * narrow
      const boom =
        3.94 +
        (f.dhor ? clearance : 0) +
        sideView * portrait * (f.dhor ? 2.02 : 1.3) +
        0.45 * portrait +
        0.35 * f.burn -
        0.29 * this.glide +
        0.54 * this.loose +
        1.61 * this.skimming +
        (1 - sideView) * (0.36 * this.pull - 0.42 * load) +
        0.27 * this.surge
      const up =
        0.55 +
        0.15 * this.walk +
        0.09 * this.glide -
        0.077 * load +
        0.09 * Math.sin(time * 26) * shake -
        0.19 * motion * f.launch ** 2
      const strafe =
        this.shoulder * (0.72 - 0.36 * portrait) +
        0.39 * this.walk * (1 - portrait) -
        0.21 * this.counter * (1 - sideView)
      offset.set(strafe, up, boom).applyQuaternion(cam.quaternion)
      if (f.dhor && f.powered) offset.addScaledVector(f.aim, sideView * 0.39)
      anchor.copy(f.p)
      if (!off) anchor.add(f.body.recovery)
      anchor.y += 0.13 + 0.38 * this.loose
      if (f.dhor && !this.reduced) this.frameHammer(f, dt)
      else this.room.setScalar(0)
      target.copy(anchor).add(offset)
      const fraction = f.collision.cameraFraction(anchor, target)
      this.reach = Math.min(fraction, damp(this.reach, fraction, 8, dt))
      cam.position.copy(anchor).addScaledVector(offset, this.reach)
      this.visibility = smooth(0.76, 1.67, cam.position.distanceTo(f.p))
    }
    if (intro > 0) {
      if (intro === 1 || this.lastIntro === 1) {
        const drift = Math.sin(time * 0.19) * 0.066 * motion
        const stacked = Number(aspect <= 1)
        const compact = stacked * clamp((840 - this.screenHeight) / 280)
        const short = (1 - stacked) * clamp((470 - this.screenHeight) / 150)
        const fov = 48 + 12 * stacked
        const pitch = f.p.y > 10000 ? -0.42 : mix(-0.112, -0.117, stacked)
        const yaw = f.yaw + mix(0.068, -0.129, stacked) + drift * 0.4
        this.introFov = fov
        this.introQ.setFromEuler(e.set(pitch, -yaw, 0, 'YXZ'))
        const right = clamp(0.23 * aspect, 0.15, 0.51) * (1 - 0.86 * stacked) - (f.dhor ? 0.095 : 0)
        // Leave space for the handling button above the helmet in a
        // short landscape viewport, and for the wordmark below in portrait.
        const distance =
          3.12 +
          0.075 * stacked +
          compact * 1.47 +
          short * 0.57 +
          (f.dhor ? 0.15 + stacked * 0.21 + clamp((0.51 - aspect) * 3, 0, 0.48) : 0)
        const w = 2 * Math.tan((fov * Math.PI) / 360) * distance
        this.introP
          .set(-right * w + drift, 0.06 - 0.75 * stacked - 0.35 * compact - 0.052 * short, distance)
          .applyQuaternion(this.introQ)
      }
      // Blend the camera arms around the moving pilot. A fixed world-space
      // start leaves the character above the top of the frame during launch.
      target.copy(f.p).add(this.introP)
      cam.position.lerp(target, intro)
      cam.position.y -= f.compression * 0.24 * motion
      cam.quaternion.slerp(this.introQ, intro)
      cam.fov = mix(cam.fov, this.introFov, intro)
    }
    this.lastIntro = intro
    cam.position.y = Math.max(SEA + 0.27, cam.position.y)
    cam.near = Math.max(Math.min(0.12, 0.205 / aspect), Math.min(0.46, (cam.position.y - 560) / 1110))
    cam.far = Math.max(13500, cam.position.y + 32000)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
  }
  get visor() {
    return this.actualFirst
  }
}
