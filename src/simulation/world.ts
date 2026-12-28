import { clamp } from './math'

// Right handed, SI metres. +X east, +Y altitude MSL, -Z north. The ocean
// margin lets a flight cross the chart's boundary without an end wall.
export const N = 2048,
  CELL = 16,
  PERIOD = N * CELL,
  HALF = PERIOD / 2
export const wrap = (x: number) => x - PERIOD * Math.floor((x + HALF) / PERIOD)
export const gridIndex = (x: number, z: number) => (x & (N - 1)) + (z & (N - 1)) * N
export const worldX = (i: number) => i * CELL - HALF
export const strips = [
  { name: 'Port Sol', x: 0, z: 0, length: 1720, width: 48, alt: 22, heading: 0, number: 36 },
  {
    name: 'Gull Point',
    x: 7560,
    z: -6432,
    length: 1400,
    width: 42,
    alt: 42,
    heading: Math.PI / 2,
    number: 9,
  },
  { name: 'South Cay', x: -4900, z: 8080, length: 1140, width: 36, alt: 12, heading: 0, number: 36 },
]
export type Airfield = (typeof strips)[number]
export function toStrip(s: Airfield, x: number, z: number) {
  const dx = wrap(x - s.x),
    dz = wrap(z - s.z)
  return s.heading === 0 ? { u: dx, v: dz } : { u: dz, v: -dx }
}
export function fromStrip(s: Airfield, u: number, v: number) {
  return s.heading === 0 ? { x: s.x + u, z: s.z + v } : { x: s.x - v, z: s.z + u }
}
export const bridge = { x: 1780, z: -3450, width: 2630, h: 115, tower: 262 }
export const landmarks: [string, number, number][] = [
  ['Sol Bridge', bridge.x, bridge.z],
  ['Crown Peak', -3990, -7420],
  ['The Needles', 3820, 1420],
  ['Mirage Bay', 6050, 5990],
  ['Drift Key', -9610, 2160],
  ['West Ridge', -9660, -5630],
  ['Windward', -1400, -520],
  ['Cape Aurora', 8590, -9730],
]

// The same 16 m elevation samples drive the coast, physics and chart.
// scripts/relief.cpp bakes the channels and terrain shadows together.
export class World {
  readonly heights = new Float32Array(N * N)
  static async load(url: string) {
    let packed: Uint8Array<ArrayBuffer>
    if (url.startsWith('data:')) {
      const str = atob(url.slice(url.indexOf(',') + 1))
      packed = new Uint8Array(str.length)
      for (let i = 0; i < str.length; i++) packed[i] = str.charCodeAt(i)
    } else {
      packed = new Uint8Array(await (await fetch(url)).arrayBuffer())
    }
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))
    const data = await new Response(stream).arrayBuffer()
    return new World(new Uint8Array(data))
  }
  constructor(data: Uint8Array) {
    let at = 0
    const heights = this.heights
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const k = i + j * N
        let code = data[at++]
        if (code & 128) {
          code = (code & 127) | (data[at++] << 7)
          if (code & 16384) code = (code & 16383) | (data[at++] << 14)
        }
        const delta = (code >>> 1) ^ -(code & 1)
        const predicted =
          (i ? heights[k - 1] : 0) + (j ? heights[k - N] : 0) - (i && j ? heights[k - N - 1] : 0)
        heights[k] = predicted + delta * 0.25
      }
    if (at !== data.length) throw Error('The terrain data was truncated')
  }
  // Interpolate on the exact diagonal of the full-resolution tile, including
  // the edge between neighboring tiles. Ground effects use this at 120 Hz.
  height(x: number, z: number) {
    const fx = (x + HALF) / CELL,
      fz = (z + HALF) / CELL,
      i = Math.floor(fx),
      j = Math.floor(fz)
    const u = fx - i,
      v = fz - j,
      h = this.heights
    const b = h[gridIndex(i + 1, j)],
      c = h[gridIndex(i, j + 1)]
    return u + v <= 1
      ? (1 - u - v) * h[gridIndex(i, j)] + u * b + v * c
      : (u + v - 1) * h[gridIndex(i + 1, j + 1)] + (1 - u) * c + (1 - v) * b
  }
  airfield(x: number, z: number, margin = 0) {
    for (const f of strips) {
      const { u, v } = toStrip(f, x, z)
      if (Math.abs(u) <= f.width / 2 + margin && Math.abs(v) <= f.length / 2 + margin) return f
    }
  }
  // Static obstacle footprints share the geometry descriptors used by the view.
  private obstacles = new Map<
    number,
    { x: number; z: number; radius: number; top: number; bottom: number; label: string }[]
  >()
  addObstacle(x: number, z: number, radius: number, top: number, label: string, bottom = -2) {
    const o = { x, z, radius, top, label, bottom }
    for (let j = Math.floor((z - radius - 6) / 256); j <= Math.floor((z + radius + 6) / 256); j++)
      for (let i = Math.floor((x - radius - 6) / 256); i <= Math.floor((x + radius + 6) / 256); i++) {
        const key = (i & 127) + 128 * (j & 127)
        if (!this.obstacles.has(key)) this.obstacles.set(key, [])
        this.obstacles.get(key)!.push(o)
      }
  }
  hit(x: number, y: number, z: number, r: number) {
    const list = this.obstacles.get((Math.floor(x / 256) & 127) + 128 * (Math.floor(z / 256) & 127))
    if (list)
      for (const o of list) {
        if (y + r < o.bottom || y - r > o.top) continue
        if (wrap(x - o.x) ** 2 + wrap(z - o.z) ** 2 < (r + o.radius) ** 2) return o.label
      }
    const dx = Math.abs(wrap(x - bridge.x)),
      dz = Math.abs(wrap(z - bridge.z))
    if (dx < bridge.width / 2 + r && dz < 14 + r) {
      if (y >= bridge.h - 8 - r && y <= bridge.h + 2 + r) return 'Bridge deck'
      if (
        Math.abs(dx - 460) < 13 + r &&
        y < bridge.tower + r &&
        (dz > 8 - r || y < bridge.h || y > bridge.tower - 12)
      )
        return 'Bridge tower'
      if (
        dz > 9 - r &&
        y > bridge.h &&
        y < bridge.h + 16 + (bridge.tower - bridge.h - 18) * clamp(1 - Math.abs(dx - 460) / 490) ** 2
      )
        return 'Bridge cables'
    }
    return ''
  }
}
