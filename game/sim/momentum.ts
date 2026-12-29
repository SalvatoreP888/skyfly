import { Vector3 } from 'three'
import { clamp, damp, mix, smooth } from './math'
import { surfaceGravity } from './city'
import type { Flight } from './flight'

export const handlingModes = ['momentum', 'assisted', 'acro'] as const
export type Handling = (typeof handlingModes)[number]
export const defaultHandling: Handling = 'momentum'
const drive = new Vector3(),
  slip = new Vector3()

/** Momentum flight. Thrust can only add speed along its own axis. A lower
 * throttle or speed setting alone never requests reverse thrust. */
export function accelerate(f: Flight, request: Vector3, forward: number, effort: number, dt: number) {
  const v = f.v
  const desired = request.length()
  const axis = drive.copy(request).normalize()
  const along = axis.dot(v)
  const jet = clamp((f.limit - 47) / 409)
  const rocket = clamp((f.limit - 455) / 2000)
  // Blend smoothly into coasting at speed. Tiny stick corrections from
  // a stationary hover should still support the pilot's weight.
  const glide = smooth(5, 12, f.horizontal) * (1 - smooth(0, 0.1, effort))
  const drag = f.density * (0.00048 + 0.00016 * glide) * f.speed
  const max = (68 + 205 * jet + 1100 * rocket) * (f.dhor ? f.hammer.drive : 1)
  // A light touch should bend a glide slightly. Scale both the steering
  // gain and the limit on lateral acceleration, even at supersonic speed.
  const steering = f.acro ? 0 : clamp(forward)
  const lateral = (steering * (f.dhor ? 2.14 : 2.82)) / (1 + jet * 0.77)
  slip.copy(v).addScaledVector(axis, -along).multiplyScalar(-lateral)
  slip.clampLength(0, max * 1.51 * steering)
  const acceleration = clamp((desired - along) * (5.8 - jet * 2.9) + drag * desired, 0, max * effort)
  v.addScaledVector(axis, acceleration * dt).addScaledVector(slip, dt)
  if (f.acro) v.y -= surfaceGravity(f.p.y) * dt
  else if (glide) v.y -= surfaceGravity(f.p.y) * (1 - smooth(7, 37, f.horizontal) * 0.48) * glide * dt
  v.multiplyScalar(1 / (1 + drag * dt))
  const load = (acceleration + 0.55 * slip.length()) / max
  const demand = clamp(0.29 + load * 0.51 + f.speed / 176)
  const idle = 0.085 + (f.acro ? 0 : smooth(7, 37, f.horizontal) * 0.48 * 0.16)
  f.thrust = damp(f.thrust, mix(demand, idle, f.glide), 12, dt)
  f.burn = damp(f.burn, jet > 0 ? 1 - f.glide : 0, 7, dt)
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
