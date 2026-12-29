import { Vector3 } from 'three'
import { clamp, damp, smooth } from './math'
import { surfaceGravity } from './city'
import type { Flight } from './flight'

export const handlingModes = ['momentum', 'assisted', 'acro'] as const
export type Handling = (typeof handlingModes)[number]
const drive = new Vector3(),
  slip = new Vector3()

/** Momentum flight. Thrust can only add speed along its own axis. A lower
 * throttle or speed setting alone never requests reverse thrust. */
export function accelerate(f: Flight, request: Vector3, forward: boolean, dt: number) {
  const v = f.v
  const desired = request.length()
  const axis = drive.copy(request).normalize()
  const along = axis.dot(v)
  const jet = clamp((f.limit - 47) / 409)
  const rocket = clamp((f.limit - 455) / 2000)
  const drag = f.density * 0.00048 * f.speed
  const max = (68 + 205 * jet + 1100 * rocket) * (f.dhor ? 0.58 + 0.63 * f.hammer.tension : 1)
  // Steering sheds sideslip when the pilot is actively aiming the jets.
  // A sideways or vertical burst alone leaves the other axes unbraked.
  const lateral = forward && !f.acro ? (f.dhor ? 2.14 : 2.82) / (1 + jet * 0.77) : 0
  slip.copy(v).addScaledVector(axis, -along).multiplyScalar(-lateral)
  slip.clampLength(0, max * 1.51)
  const acceleration = clamp((desired - along) * (5.8 - jet * 2.9) + drag * desired, 0, max)
  v.addScaledVector(axis, acceleration * dt).addScaledVector(slip, dt)
  if (f.acro) v.y -= surfaceGravity(f.p.y) * dt
  v.multiplyScalar(1 / (1 + drag * dt))
  const load = (acceleration + 0.55 * slip.length()) / max
  f.thrust = damp(f.thrust, clamp(0.29 + load * 0.51 + f.speed / 176), 12, dt)
  f.burn = damp(f.burn, jet > 0 ? 1 : 0, 7, dt)
  f.braking = damp(f.braking, 0, 8, dt)
}

/** Throttle released. Residual boot lift reduces sink at speed. X removes
 * lift and steering altogether and hands the entire pose to the ragdoll. */
export function coast(f: Flight, dt: number) {
  const lift = f.acro ? 0 : smooth(7, 37, f.horizontal) * 0.48
  f.v.y -= surfaceGravity(f.p.y) * (1 - lift) * dt
  f.v.multiplyScalar(1 / (1 + 0.00064 * f.density * f.speed * dt))
  f.thrust = damp(f.thrust, 0.085 + lift * 0.16, 13, dt)
  f.burn = damp(f.burn, 0, 7, dt)
  f.braking = damp(f.braking, 0, 9, dt)
}

/** Resolve a surface strike in the normal and tangential directions. A
 * shallow, fast approach can skip. Plunging straight down makes no lift.
 * Both the splash and the continuing wake cost some horizontal momentum. */
export function skim(v: Vector3, dt: number) {
  if (v.y > 0) return
  const speed = Math.hypot(v.x, v.z)
  const down = -v.y
  const slope = down / Math.max(1, speed)
  const skip = smooth(11, 38, speed) * (1 - smooth(0.24, 0.84, slope))
  const retained = Math.exp(-0.37 * dt) * clamp(1 - 0.48 * slope, 0.68, 1)
  v.x *= retained
  v.z *= retained
  v.y = down > 1.5 ? Math.min(8, 0.44 * skip * down) : 0
}
