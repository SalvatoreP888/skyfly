import { Sphere, Vector3 } from 'three'
import type { Tower } from '../sim/city'

// City emits each building from the ground up. Use a common visibility
// bound for the structure so even a tiny support beneath a mast survives.
// A mechanical room with nothing above it may disappear independently.
export function skylineBounds(towers: readonly Tower[]) {
  const bounds: Sphere[] = []
  for (let i = 0; i < towers.length;) {
    const base = towers[i]
    let end = i + 1
    while (end < towers.length && towers[end].bottom > 0) end++
    const roof = towers[end - 1]
    const height = roof.top
    const building = new Sphere(
      new Vector3(base.x, height / 2, base.z),
      Math.hypot(base.w, height, base.d) / 2,
    )
    while (i < end) {
      const part = towers[i++]
      if (part === roof && part.kind === 'plant') {
        const r = Math.hypot(part.w, part.top - part.bottom, part.d) / 2
        if (r < 12) {
          bounds.push(new Sphere(new Vector3(part.x, (part.top + part.bottom) / 2, part.z), r))
          continue
        }
      }
      bounds.push(building)
    }
  }
  return bounds
}
