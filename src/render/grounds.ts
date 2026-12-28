import * as T from 'three'
import { Batch, type P } from './batch'
import { World } from '../simulation/world'
import { rng, clamp, TAU } from '../simulation/math'

// A compact local atlas stores static contact shadows and roads around the
// central harbour. Sampling on the terrain avoids z-fighting decal meshes.
export class Grounds {
  private bytes = new Uint8Array(2048 * 2048 * 2)
  map = new T.DataTexture(this.bytes, 2048, 2048, T.RGFormat)
  constructor() {
    this.map.magFilter = T.LinearFilter
    this.map.minFilter = T.LinearMipmapLinearFilter
    this.map.generateMipmaps = true
    this.map.anisotropy = 4
    this.map.needsUpdate = true
  }
  stamp(x: number, z: number, rx: number, rz: number, strength: number, channel = 0) {
    const u = (x + 4096) * 0.25,
      v = (z + 4096) * 0.25
    if (u < 8 || u > 2040 || v < 8 || v > 2040) return
    rx *= 0.25
    rz *= 0.25
    const x0 = Math.max(8, Math.floor(u - rx)),
      z0 = Math.max(8, Math.floor(v - rz))
    for (let j = z0; j <= Math.min(2039, v + rz); j++)
      for (let i = x0; i <= Math.min(2039, u + rx); i++) {
        const w = clamp((1 - ((i + 0.5 - u) / rx) ** 2 - ((j + 0.5 - v) / rz) ** 2) * 1.82)
        const k = 2 * (i + j * 2048) + channel
        this.bytes[k] = Math.max(this.bytes[k], strength * w)
      }
  }
  lane(x: number, z: number, w: number) {
    this.stamp(x, z, w, w, 210, 1)
  }
  shade(x: number, z: number, h: number, w: number) {
    const r = Math.max(w, 5)
    this.stamp(x, z, r * 1.26, r * 1.18, 122)
    this.stamp(x - 0.52 * h, z + 0.33 * h, r * 1.39, r * 1.11, 153)
    this.stamp(x - 1.02 * h, z + 0.641 * h, r * 1.11, r, 138)
  }
}
const roofs = [0xa75c41, 0x785445, 0x956045, 0x555a5c, 0x68554a, 0x72716b, 0x514948, 0x854832]
const walls = [0xdad0b6, 0xb6aa91, 0xbac1be, 0xcdbb96, 0xb7aba0, 0x9c8972]
const at = new T.Matrix4()
function cottage(
  b: Batch,
  r: () => number,
  x: number,
  y: number,
  z: number,
  yaw: number,
  w: number,
  d: number,
  h: number,
) {
  b.transform = at.makeRotationY(yaw).setPosition(x, y, z)
  const roof = roofs[Math.floor(r() * roofs.length)],
    wall = walls[Math.floor(r() * walls.length)]
  const start = b.positions.length
  b.box(wall, 0, h / 2 - 2, 0, w * 2, h + 4, d * 2)
  for (let k = start; k < b.positions.length; k += 3) {
    if (b.positions[k + 1] >= y) continue
    b.colors[k] *= 0.39
    b.colors[k + 1] *= 0.44
    b.colors[k + 2] *= 0.51
  }
  const ridge = 1.55 + r() * 1.77
  const ul: P = [0, h + ridge, -d - 0.53],
    ur: P = [0, h + ridge, d + 0.53]
  for (const side of [-1, 1]) {
    const l: P = [side * (w + 0.61), h, -d - 0.53],
      q: P = [l[0], h, d + 0.53]
    if (side === 1) {
      b.tri(roof, ul, ur, l)
      b.tri(roof, q, l, ur)
    } else {
      b.tri(roof, ul, l, ur)
      b.tri(roof, q, ur, l)
    }
    const p: P = [side * (w + 0.15), h - 2.45, -d * 0.74],
      s: P = [p[0], h - 0.68, d * 0.74]
    b.tri(0x243641, p, [p[0], s[1], p[2]], s, true)
    b.tri(0x243641, p, s, [s[0], p[1], s[2]], true)
    b.tri(
      wall,
      side === 1 ? ur : ul,
      [-w - 0.42, h, side * (d + 0.52)],
      [w + 0.42, h, side * (d + 0.52)],
      true,
    )
    for (let i = -1; i < 2; i++) {
      const zz = side * (d + 0.15),
        ww = w * 0.163
      const a: P = [w * i * 0.61 - ww, h - 2.52, zz],
        c: P = [w * i * 0.61 + ww, h - 0.81, zz]
      b.tri(0x344142, a, [c[0], a[1], zz], c, true)
      b.tri(0x344142, a, c, [a[0], c[1], zz], true)
    }
  }
  if (r() > 0.64) b.box(0x827969, w * 0.52, h + 1, d * 0.47, 1.07, 4.4, 0.98)
  b.transform = undefined
  return h + ridge
}

export function village(
  w: World,
  b: Batch,
  grounds: Grounds,
  cx: number,
  cz: number,
  nx: number,
  nz: number,
  seed: number,
) {
  const r = rng(seed),
    theta = (r() - 0.5) * 1.12
  const phase = r() * TAU,
    c = Math.cos(theta),
    s = Math.sin(theta)
  const curve = (t: number, k: number) =>
    19 * Math.sin(0.0134 * t + phase) + 7 * Math.cos(0.0181 * t + phase + k)
  const radius = nx * 12,
    length = nz * 15
  const gx = (u: number, v: number) => cx + c * u + s * v
  const gz = (u: number, v: number) => cz + c * v - s * u
  // The streets meander along the terrain. Each lot is oriented with the
  // local tangent and set back from the road by a different distance.
  for (let k = -radius; k <= radius; k += 61 + r() * 21) {
    let next = -length + r() * 13
    for (let v = -length; v <= length; v += 3) {
      const u = k + curve(v, k),
        ax = gx(u, v),
        az = gz(u, v)
      const surface = w.height(ax, az)
      if (surface < 3 || surface > 145) continue
      grounds.lane(ax, az, 5.5)
      if (v < next) continue
      next = v + 19 + r() * 14
      for (const sign of [-1, 1]) {
        if (r() < 0.29) continue
        const width = 3.8 + r() * 4.7,
          depth = 3.41 + r() * 4.65
        const d = sign * (width + 7 + r() * 6.8),
          zz = v + (r() - 0.5) * 8
        const x = gx(u + d, zz),
          z = gz(u + d, zz),
          y = w.height(x, z)
        if (
          y < 5 ||
          y > 131 ||
          Math.abs(w.height(x + 10, z) - y) > 3.18 ||
          Math.abs(w.height(x, z + 10) - y) > 3.18
        )
          continue
        if (w.hit(x, y + 1, z, Math.max(width, depth) + 1) || w.airfield(x, z, 84)) continue
        const h = 3.31 + Math.floor(r() * 2.39) * 2.9 + r() * 1.22
        const yaw = theta + Math.atan((curve(v + 3, k) - curve(v - 3, k)) / 6) + (r() - 0.5) * 0.32
        const roof = cottage(b, r, x, y, z, yaw, width, depth, h)
        w.addObstacle(x, z, Math.max(width, depth), y + roof, 'Building')
        grounds.shade(x, z, roof, Math.max(width, depth) + 3)
        grounds.stamp(x, z, width + 8, depth + 7, 62, 1)
      }
    }
  }
  for (let j = 0; j < 2; j++) {
    const zz = (j - 0.5) * length
    for (let u = -radius; u < radius; u += 3) {
      const v = zz + 13 * Math.sin(u * 0.019 + phase)
      const x = gx(u, v),
        z = gz(u, v),
        h = w.height(x, z)
      if (h > 3 && h < 145) grounds.lane(x, z, 4.3)
    }
  }
}
