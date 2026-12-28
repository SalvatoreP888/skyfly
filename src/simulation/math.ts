export const TAU = Math.PI * 2,
  DEG = Math.PI / 180
export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x))
export const mix = (x: number, y: number, t: number) => x + (y - x) * t
export const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const wrapAngle = (a: number) => a - TAU * Math.round(a / TAU)
export const damp = (x: number, y: number, s: number, dt: number) => mix(x, y, 1 - Math.exp(-s * dt))
export const rng = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0
  return (seed >>> 0) / 4294967296
}
function hash(x: number, y: number) {
  let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841)
  h = Math.imul(h ^ (h >>> 13), 0x85ebca6b)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
export function noise(x: number, y: number, mask = 0x7fffffff) {
  const i = Math.floor(x),
    j = Math.floor(y)
  const u = smooth(0, 1, x - i),
    v = smooth(0, 1, y - j)
  return mix(
    mix(hash(i & mask, j & mask), hash((i + 1) & mask, j & mask), u),
    mix(hash(i & mask, (j + 1) & mask), hash((i + 1) & mask, (j + 1) & mask), u),
    v,
  )
}
