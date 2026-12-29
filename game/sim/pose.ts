import { Euler, Quaternion, Vector3 } from 'three'
import joints from '../assets/pivots.json'
import { clamp, damp, mix, PI, smooth, wrap } from './math'
import type { Flight } from './flight'
import { Foot } from './footwork'

export type Joint = keyof typeof joints
export const bones = Object.keys(joints) as Joint[]
const euler = new Euler()
const q = new Quaternion(),
  tmp = new Vector3()
const rest = (name: Joint) => new Vector3().fromArray(joints[name].slice(1) as number[])
export function poseMap<T>(fn: (name: Joint) => T) {
  return Object.fromEntries(bones.map((b) => [b, fn(b)])) as Record<Joint, T>
}
export const parents = poseMap((name) => joints[name][0] as Joint | null)
export const offsets = poseMap((name) => {
  const parent = parents[name]
  return parent ? rest(name).sub(rest(parent)) : new Vector3(0, 0.017, 0)
})
export const makePose = () => poseMap(() => ({ p: new Vector3(), q: new Quaternion() }))
export type Pose = ReturnType<typeof makePose>

/** Airbrake positions share the 120 Hz pose clock, including during power loss. */
export class Airbrakes {
  backL = 0
  backR = 0
  legL = 0
  legR = 0
  reset() {
    this.backL = this.backR = this.legL = this.legR = 0
  }
  update(f: Flight, dt: number) {
    // A roll or bank opens the inside surface. Speed loss on a downshift
    // also opens both sides, even when the pilot keeps holding forward.
    const load = f.powered ? smooth(4, 22, f.speed * Math.sqrt(f.density)) : 0
    const decel = -f.v.dot(f.accel) / Math.max(1, f.speed)
    const brake = Math.max(f.braking * 1.36, 0.78 * smooth(70, 220, decel))
    const turn = 0.66 * f.bank + 0.48 * (f.acro ? f.attitude.spin : Math.sin(f.roll))
    const left = load * clamp(brake - Math.min(0, turn))
    const right = load * clamp(brake + Math.max(0, turn))
    // The larger surfaces lead. Torsion springs return them to the stowed
    // position after the actuators lose power.
    const close = f.powered ? 9 : 15
    this.backL = damp(this.backL, left, left > this.backL ? 27 : close, dt)
    this.backR = damp(this.backR, right, right > this.backR ? 27 : close, dt)
    this.legL = damp(this.legL, this.backL, 17, dt)
    this.legR = damp(this.legR, this.backR, 17, dt)
  }
}

/** A running kinematic pose and the physics rig share identical joint pivots. */
export class Performer {
  pose = makePose()
  readonly brakes = new Airbrakes()
  readonly last = makePose()
  private remember() {
    for (const b of bones) {
      this.last[b].p.copy(this.pose[b].p)
      this.last[b].q.copy(this.pose[b].q)
    }
  }
  private initialOffset = new Vector3()
  readonly recovery = new Vector3()
  private angular = poseMap(() => new Quaternion())
  private previous = poseMap(() => new Quaternion())
  private local = poseMap(() => new Quaternion())
  private stretch = 0
  private float = 0
  private forward = 0
  private hover = 0
  private diving = 0
  private crouch = 0
  private bob = 0
  private settle = 0
  private swing = 0
  private palmAim = new Vector3()
  private palmCorrection = new Quaternion()
  private rate = 1
  private update(name: Joint, x: number, y = 0, z = 0, order: Euler['order'] = 'YXZ') {
    q.setFromEuler(euler.set(x, y, z, order))
    this.local[name].slerp(q, this.rate)
  }
  reset(f: Flight) {
    this.right.clear()
    this.left.clear()
    this.brakes.reset()
    this.float =
      this.stretch =
      this.forward =
      this.hover =
      this.diving =
      this.crouch =
      this.bob =
      this.settle =
      this.swing =
        0
    this.recovery.setScalar(0)
    this.play(f, 1, true)
    this.remember()
  }
  captureRagdoll() {
    for (const b of bones) {
      const parent = parents[b]
      const q = this.previous[b]
      if (parent) q.copy(this.pose[parent].q).invert().multiply(this.pose[b].q)
      else q.copy(this.pose[b].q)
    }
  }
  fromRagdoll(f: Flight) {
    for (const b of bones) {
      const a = parents[b]
      if (a) this.local[b].copy(this.pose[a].q).invert().multiply(this.pose[b].q)
      else this.local[b].copy(this.pose[b].q)
      this.angular[b].copy(this.previous[b]).invert().multiply(this.local[b])
    }
    this.bob = 0
    this.initialOffset.copy(this.pose.hip.p).sub(f.p).sub(offsets.hip)
    this.recovery.copy(this.initialOffset)
    this.settle = 1
  }
  play(f: Flight, dt: number, instant = false) {
    this.remember()
    this.brakes.update(f, dt)
    const t = f.time
    const stride = f.stride,
      run = f.running
    const dash = smooth(3.7, 8.2, f.horizontal)
    const jump = f.phase === 'jump' ? 1 : 0
    const lift = f.powered
    const falling = f.phase === 'fall' ? 1 : 0
    const acro = f.acro && lift
    const aligned = f.coasting || acro ? f.speed : mix(f.v.dot(f.aim), f.speed, f.glide)
    const flight = lift ? smooth(6, 37, aligned) * (1 - 0.78 * f.braking) : 0
    this.stretch = damp(this.stretch, flight, flight > this.stretch ? 7.8 : 10, dt)
    this.hover = damp(this.hover, lift ? 1 : 0, 8, dt)
    this.diving = damp(this.diving, falling, 5.3, dt)
    this.crouch = damp(
      this.crouch,
      clamp(f.land * 0.33 + f.slam * 1.18 + 0.87 * f.compression),
      f.preparing ? 28 : 16,
      dt,
    )
    this.settle = Math.max(0, this.settle - dt * 2)
    if (this.settle > 0) {
      for (const b of bones) {
        this.angular[b].slerp(q.identity(), 1 - Math.exp(-24 * dt))
        this.local[b].multiply(this.angular[b])
      }
      this.recovery.copy(this.initialOffset).multiplyScalar(smooth(0.18, 1, this.settle))
    }
    this.rate = instant ? 1 : 1 - Math.exp(-23 * smooth(0, 0.51, 1 - this.settle) * dt)
    const tuck = this.stretch
    this.float = damp(this.float, f.glide * smooth(5, 25, f.speed), 10 - 4 * f.glide, dt)
    const glide = this.float
    const wind = this.diving
    const twist = acro ? 0 : wrap(f.yaw - f.bodyYaw) * (1 - f.glide)
    const lean = clamp(
      (acro ? f.accel.dot(f.aim) : f.accel.x * Math.sin(f.yaw) - f.accel.z * Math.cos(f.yaw)) * 0.005,
      -0.18,
      0.26,
    )
    const along = f.v.x * Math.sin(f.bodyYaw) - f.v.z * Math.cos(f.bodyYaw)
    const slope = acro ? 0 : Math.atan2(f.v.y, f.free ? along : f.horizontal)
    const pitch = acro ? 0 : f.pitch
    const look = f.coasting ? slope : pitch + wrap(slope - pitch) * f.glide
    const targetPitch =
      tuck * (f.free ? wrap(slope - 1.49) : slope - 1.49) -
      wind * 1.18 +
      this.hover * (f.braking * 0.46 - lean * 0.64) * (1 - tuck) -
      run * (0.09 + dash * 0.18) -
      this.crouch * 0.26
    this.forward = f.free
      ? wrap(this.forward + wrap(targetPitch - this.forward) * (1 - Math.exp(-10 * dt)))
      : damp(this.forward, targetPitch, 10, dt)
    const hover = this.hover * (1 - tuck)
    const brake = f.braking
    const pull = f.dhor ? f.hammer.tension * this.hover : 0
    const land = this.crouch
    const start = f.launch
    // The chest leads the corkscrew. Tuck the inside knee while the
    // outside arm balances it, then unwind the shoulders on the exit.
    const spin = acro ? f.attitude.spin : Math.sin(0.5 * f.roll)
    const lead = acro ? spin * 0.4 : Math.sin(f.roll)
    const catchLoad = Math.sin(PI * this.settle) ** 2
    const push = Math.sin(PI * start) ** 2 * (1 - this.settle)
    const stand = clamp(1 - this.hover - jump - wind)
    const idle = stand * (1 - run)
    this.swing = damp(this.swing, jump, 8, dt)
    const bob =
      run * (0.052 * Math.sin(stride) ** 2 - 0.066) +
      hover * Math.sin(t * 2.75) * 0.037 -
      land * 0.35 -
      0.012 * idle +
      0.012 * idle * Math.sin(t * 2.6) * 0.16
    this.bob = damp(this.bob, bob, 29, dt)
    // Roll about the direction of travel, independently of the camera.
    if (acro) q.copy(f.attitude.rotation)
    else q.setFromEuler(euler.set(0, -f.bodyYaw, 0, 'YXZ'))
    q.multiply(
      this.axis.setFromEuler(
        euler.set(this.forward + (tuck * PI) / 2, 0, acro ? -f.bank * 0.35 : -f.bank - f.roll, 'XYZ'),
      ),
    )
    q.multiply(
      this.axis.setFromEuler(
        euler.set((-tuck * PI) / 2, -0.215 * idle + 0.101 * Math.sin(stride) * run, 0, 'YXZ'),
      ),
    )
    this.local.hip.slerp(q, this.rate)
    this.update(
      'chest',
      -0.047 - 0.048 * run + 0.067 * hover - 0.29 * land + 0.035 * Math.sin(2.25 * t) * idle - 0.04 * tuck,
      -0.24 * idle -
        0.13 * Math.sin(stride) * run -
        clamp(twist, -0.52, 0.52) * 0.33 +
        0.19 * pull -
        0.25 * spin -
        0.12 * lead +
        0.16 * catchLoad,
      -0.12 * f.bank + 0.037 * idle + 0.17 * pull - 0.115 * lead - 0.13 * push,
    )
    this.update(
      'head',
      clamp(
        (f.free ? wrap(look - this.forward) + 0.12 * Math.sin(this.forward) : pitch - this.forward * 0.88) +
          0.058 +
          land * 0.17 +
          0.4 * f.compression +
          0.19 * push,
        -0.51,
        1.23,
      ),
      clamp(-twist, -0.83, 0.83) - 0.18 * idle + 0.092 * idle * Math.sin(0.84 * t) + 0.12 * spin,
      f.bank * 0.3 - 0.034 * idle + 0.19 * lead,
    )
    for (const sign of [-1, 1]) {
      const id = sign === 1 ? 'R' : 'L'
      const phase = stride + (sign === 1 ? 0 : PI)
      const cycle = Math.sin(phase)
      const behind = Math.max(0, -Math.cos(phase))
      const offset = sign === -1 ? 1 : 0
      const inside = Math.max(0, spin * sign)
      const outside = Math.max(0, -spin * sign)
      const flutter = Math.sin(t * 5.3 + sign) * hover
      const legRise = this.swing * (0.29 + offset * 0.67) + wind * (0.28 + 0.12 * Math.sin(t * 4.6 + sign))
      const sweep = cycle * run * (0.51 + 0.26 * dash)
      const knee =
        pull * (offset * 0.63 + 0.07 + 0.035 * Math.sin(t * 7 + sign)) +
        run * (0.16 + (0.57 + dash * 0.53) * behind) +
        hover * (0.32 + 0.15 * offset) +
        brake * 0.58 +
        legRise +
        land * (1.4 + 0.17 * offset) +
        start * 0.21 +
        0.82 * inside +
        0.16 * outside +
        (0.11 + 0.54 * offset) * push +
        (0.29 + 0.6 * offset) * catchLoad +
        (0.09 + 0.23 * offset) * glide +
        idle * 0.16 +
        tuck * 0.082
      const thigh =
        pull * (0.34 * offset - 0.065) +
        sweep +
        knee * 0.55 +
        legRise * 0.31 +
        brake * 0.45 +
        land * (0.25 - 0.47 * offset) -
        0.17 * hover * offset +
        f.bank * sign * 0.105 +
        0.18 * inside +
        0.26 * offset * catchLoad +
        0.048 * flutter -
        0.08 * tuck +
        idle * (offset * 0.18 - 0.06)
      this.update(
        ('thigh' + id) as Joint,
        thigh,
        -sign * (0.105 * idle + 0.055 * hover),
        sign *
          (0.065 * pull +
            0.175 * idle +
            0.15 * hover +
            0.21 * brake +
            0.18 * wind +
            0.28 * land +
            0.036 * tuck +
            0.032 * run),
      )
      this.update(('shin' + id) as Joint, -knee)
      this.update(
        ('boot' + id) as Joint,
        knee -
          thigh -
          0.71 * tuck -
          0.5 * hover -
          0.16 * wind -
          0.16 * behind * run +
          0.38 * brake -
          0.12 * legRise,
      )
      const back = run * (-0.4 - 0.54 * cycle - 0.38 * dash * cycle)
      const flare = sign * f.bank
      if (f.dhor && sign === 1) {
        // The hammer is rigidly gripped. Lead with the shoulder, extend
        // the elbow under tension and swing the weight up to arrest a dive.
        const grip = Math.max(this.hover, 0.76 * f.charge)
        const swing = 0.17 * Math.sin(stride) * run
        const heading = f.hammer.heading
        const desired = acro
          ? Math.asin(clamp(f.attitude.up.dot(heading), -1, 1))
          : Math.atan2(heading.y, Math.hypot(heading.x, heading.z))
        const hammerLead = clamp(
          1.44 + (f.free ? wrap((tuck > 0.6 ? pitch : desired) - this.forward) : desired - this.forward),
          1.12,
          2.96,
        )
        const raise =
          2.33 * grip +
          (hammerLead - 2.33) * pull +
          0.32 * brake -
          (1 - grip) * (0.21 + swing) +
          0.13 * outside
        this.update(
          'armR',
          raise,
          -0.2 * pull - clamp(twist, -0.62, 0.62) * 0.53,
          0.38 + 0.11 * pull + 0.12 * hover + 0.18 * land,
        )
        this.update('foreR', 0.48 + 0.17 * grip - 0.48 * pull + 0.42 * run + 0.18 * land, 0, 0.05)
        this.update(
          'handR',
          -1.09 + 0.49 * grip + 0.22 * run + 0.39 * land,
          -0.35 + 0.18 * grip,
          -0.045 - 0.11 * pull,
        )
        continue
      }
      const open =
        0.49 * outside +
        0.12 * inside +
        0.26 * catchLoad +
        0.31 * pull +
        glide * (0.63 + 0.09 * offset + 0.055 * Math.sin(t * 3.4 + sign)) +
        0.117 +
        idle * 0.084 +
        hover * 0.32 +
        tuck * 0.055 +
        wind * 1.28 +
        brake * 0.22 +
        0.07 * flutter +
        Math.max(0, flare) * 0.4 +
        0.31 * this.swing +
        land * (0.22 + 0.39 * offset)
      const shoulder =
        0.5 * inside -
        0.34 * outside +
        0.82 * offset * catchLoad -
        0.34 * pull -
        0.24 * glide +
        back -
        0.22 * idle -
        0.42 * hover -
        0.15 * tuck +
        0.17 * wind +
        brake * 1.76 -
        0.32 * start +
        0.04 * flutter +
        land * (offset ? -0.76 : 0.65) +
        flare * 0.3
      this.update(('arm' + id) as Joint, shoulder, sign * (0.27 * tuck - 0.11 * hover), sign * open)
      const elbow =
        0.51 * inside +
        0.44 * catchLoad +
        0.21 * offset * push +
        0.27 * idle +
        run * (0.89 + dash * 0.32) +
        0.38 * hover +
        0.05 * tuck +
        0.34 * wind +
        0.35 * brake +
        0.62 * this.swing +
        0.46 * land * offset +
        0.06 * flutter
      this.update(('fore' + id) as Joint, elbow, 0, -sign * (0.046 + brake * 0.093))
      this.update(
        ('hand' + id) as Joint,
        -0.096 + hover * 0.16 + 0.12 * tuck - 0.52 * brake,
        sign * (hover * 0.11 + 0.05 * tuck),
        sign * (0.78 * hover + 1.1 * tuck + 0.52 * brake),
      )
    }
    for (const b of bones) {
      const parent = parents[b]
      const bone = this.pose[b]
      if (!parent) {
        bone.p.copy(f.p).add(offsets.hip).add(this.recovery)
        bone.p.y += this.bob
        bone.q.copy(this.local[b])
      } else {
        const anchor = this.pose[parent]
        bone.p.copy(anchor.p).add(tmp.copy(offsets[b]).applyQuaternion(anchor.q))
        bone.q.multiplyQuaternions(anchor.q, this.local[b])
      }
    }
    if (f.phase === 'walk') {
      const stance = f.preparing ? 0 : land
      const drop = Math.max(this.left.place(f, this.pose, stance), this.right.place(f, this.pose, stance))
      if (drop > 0) for (const b of bones) this.pose[b].p.y -= drop
      this.left.solve(this.pose, this.local)
      this.right.solve(this.pose, this.local)
    } else {
      this.left.clear()
      this.right.clear()
    }
    // Solve each wrist from the thrust axis. During braking, present palms to the airflow.
    if (!f.dhor && this.hover > 0.001) {
      for (const sign of [-1, 1]) {
        const hand = this.pose[sign < 0 ? 'handL' : 'handR']
        const palm = tmp.set(-sign, 0, 0).applyQuaternion(hand.q)
        const desired = this.palmAim
          .set(sign * 0.125, -1, 0.06)
          .normalize()
          .applyQuaternion(this.pose.hip.q)
        desired.lerp(f.aim, brake * 0.96).normalize()
        q.setFromUnitVectors(palm, desired)
        hand.q.premultiply(this.palmCorrection.identity().slerp(q, this.hover * 0.94 * (1 - this.settle)))
        // Favor a natural arm silhouette over forcing the nozzle to turn
        // all the way around when a brake interrupts a fast roll.
        const elbow = this.pose[sign < 0 ? 'foreL' : 'foreR']
        const angle = elbow.q.angleTo(hand.q)
        if (angle > 1.78) hand.q.slerp(elbow.q, 1 - 1.78 / angle)
      }
    }
  }
  private axis = new Quaternion()
  private left = new Foot(-1)
  private right = new Foot(1)
}
