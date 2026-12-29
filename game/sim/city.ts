import { clamp, random } from './math'

export const AVENUE = 156,
  BLOCK = 96,
  SEA = -3,
  ROOF = 246
export const HOME = { x: -21, y: ROOF, z: 930 }
export const districts = [
  'Midtown',
  'Central Park',
  'Financial District',
  'East River',
  'The Narrows',
  'Stratosphere',
]
export const starts = [
  { name: 'Midtown', detail: 'Launch roof', ...HOME, yaw: 0.008, pitch: -0.045, airborne: false },
  { name: 'Park Avenue', detail: 'Street level', x: 0, y: 0, z: 974, yaw: 0, pitch: 0.05, airborne: false },
  { name: 'East River', detail: 'Bridge run', x: 1550, y: 18, z: 2250, yaw: -0.06, pitch: 0, airborne: true },
  {
    name: 'Downtown',
    detail: 'Spire heights',
    x: 80,
    y: 575,
    z: 3290,
    yaw: -0.13,
    pitch: -0.05,
    airborne: true,
  },
  {
    name: 'Stratosphere',
    detail: 'High dive',
    x: 0,
    y: 35000,
    z: 4000,
    yaw: 0,
    pitch: -1.43,
    airborne: true,
  },
]
export type Box = { x: number; z: number; w: number; d: number; bottom: number; top: number }
export type Tower = Box & {
  facade: number
  tint: number
  seed: number
  kind: 'office' | 'crown' | 'spire' | 'home' | 'base' | 'plant' | 'needle'
}
export type Lot = { x: number; z: number; green: boolean; shore: boolean }
export const crossings = [-2736, -1008, 1584, 2832]
export const shores = { inner: 2180, outer: 4050, limit: 4950 }
export function locationName(x: number, y: number, z: number) {
  if (y > 100000) return 'Space'
  if (y > 86000) return 'Thermosphere'
  if (y > 50000) return 'Mesosphere'
  if (y > 11500) return 'Stratosphere'
  if (y > 1700) return 'Upper air'
  if (Math.abs(z) > shores.limit || Math.abs(x) > shores.outer) return 'Atlantic'
  if (Math.abs(x) > shores.inner) return x > 0 ? 'Brooklyn' : 'West Side'
  if (Math.abs(x) > 1080 || Math.abs(z) > 3940) return x > 0 ? 'East River' : 'Hudson River'
  if (z > 1700) return 'Financial District'
  if (z < -1180 && z > -2650 && Math.abs(x) < 360) return 'Central Park'
  if (z < -1180) return 'Uptown'
  return 'Midtown'
}

// Rows narrow at the ends of the island. Roads sit on grid lines in X, halfway between Z rows.
export function banks(row: number) {
  const span = Math.min(7, Math.round(7.65 - 0.0019 * row * row) - Math.max(0, row - 34) * 0.4)
  const shift = row < -22 ? 1 : row > 28 ? -1 : 0
  return [(-Math.round(span) + shift) * AVENUE, (Math.round(span) + shift) * AVENUE]
}
export class City {
  readonly towers: Tower[] = []
  readonly lots: Lot[] = []
  readonly land: Box[] = []
  readonly bridge: Box[] = []
  readonly spires: Tower[] = []
  constructor() {
    const r = random(5481)
    const b = (x: number, z: number, w: number, d: number, bottom: number, top: number): Box => ({
      x,
      z,
      w,
      d,
      bottom,
      top,
    })
    const block = (x: number, z: number, w: number, d: number, h: number, hero: string = '') => {
      const facade = Math.floor(r() * 12)
      const tint = 0.73 + 0.37 * r()
      const part = (
        w: number,
        d: number,
        lo: number,
        hi: number,
        kind: Tower['kind'],
        mat = facade,
        px = x,
        pz = z,
      ) => {
        const t = { ...b(px, pz, w, d, lo, hi), kind, facade: mat, tint, seed: Math.floor(r() * 1e6) }
        this.towers.push(t)
        if (kind === 'needle') this.spires.push(t)
      }
      if (hero === 'home') {
        part(w, d, 0, ROOF, 'home', 2)
        part(17, 15, ROOF, ROOF + 4, 'plant', 12, x - 8, z + 17)
        return
      }
      if (hero === 'empire' || hero === 'crown') {
        const f = hero === 'empire' ? 5 : 9
        const profile =
          hero === 'empire'
            ? [
                [1, 0.2],
                [0.91, 0.29],
                [0.8, 0.36],
                [0.66, 0.76],
                [0.56, 0.81],
                [0.44, 0.84],
                [0.34, 0.86],
                [0.2, 0.93],
              ]
            : [
                [1, 0.15],
                [0.89, 0.23],
                [0.73, 0.72],
                [0.61, 0.78],
                [0.51, 0.82],
                [0.42, 0.85],
                [0.32, 0.88],
                [0.22, 0.91],
                [0.13, 0.94],
              ]
        let lo = 0
        for (const [scale, height] of profile) {
          part(w * scale, d * scale, lo, h * height, 'crown', f)
          lo = h * height
        }
        part(2.2, 2.2, lo, h, 'needle', 12)
        return
      }
      const base = h > 90 && r() > 0.4 ? Math.min(38, h * 0.23) : 0
      if (base) {
        part(w, d, 0, base, 'base', (facade + 3) % 12)
        w *= 0.7 + 0.25 * r()
        d *= 0.71 + 0.23 * r()
      }
      const step = h > 132 && r() > 0.52
      const glass = hero === 'glass'
      const material = glass ? 2 : h > 180 && r() < 0.65 ? [1, 2, 6, 8][Math.floor(r() * 4)] : facade
      part(w, d, base, step ? h * 0.83 : h, 'office', material)
      if (step) {
        w *= 0.8
        d *= 0.82
        part(w, d, h * 0.83, h, 'spire', material)
      }
      if (r() < 0.7) {
        const top = h + Math.min(h * 0.13, 2 + r() * 7)
        part(w * (0.19 + r() * 0.33), d * (0.23 + r() * 0.29), h, top, 'plant', 12)
        if (h > 240 && r() < 0.47) part(1.25, 1.25, top, top + 10 + r() * 25, 'needle', 12)
      }
    }
    for (let row = -40; row <= 40; row++) {
      const z = row * BLOCK
      const [west, east] = banks(row)
      this.land.push(b((west + east) * 0.5, z, east - west + 32, BLOCK, -10, 0))
      for (let a = west / AVENUE; a < east / AVENUE; a++) {
        const x = (a + 0.5) * AVENUE
        const green = (row <= -13 && row >= -27 && a >= -2 && a < 2) || (Math.abs(row - 9) > 2 && r() < 0.046)
        this.lots.push({ x, z, green, shore: a === west / AVENUE || a === east / AVENUE - 1 })
        if (green) continue
        if (row === 10 && a === -1) {
          block(-45, z, 64, 72, ROOF, 'home')
          block(-110, z, 54, 61, 166)
          continue
        }
        if (row === 3 && a === 0) {
          block(53, z, 74, 72, 425, 'empire')
          block(116, z, 44, 65, 134)
          continue
        }
        if (row === 6 && a === -2) {
          block(-208, z, 71, 70, 362, 'crown')
          block(-272, z, 46, 53, 133)
          continue
        }
        if (row === 28 && a === 0) {
          block(67, z, 88, 70, 488, 'glass')
          continue
        }
        const count = r() < 0.38 ? 2 : 3
        for (let l = 0; l < count; l++) {
          const mid = x + ((l + 0.5 - count * 0.5) * 126) / count
          const split = r() < 0.35
          for (let j = 0; j < (split ? 2 : 1); j++) {
            const dz = split ? z + (j * 2 - 1) * 18.5 : z
            const dx = mid + (r() - 0.5) * 3
            const cluster = Math.max(
              Math.exp(-Math.pow(dx / 640, 2) - Math.pow((dz - 55) / 1100, 2)),
              Math.exp(-Math.pow((dx + 55) / 530, 2) - Math.pow((dz - 2770) / 685, 2)),
              0.48 * Math.exp(-Math.pow((dz + 1640) / 1110, 2)),
            )
            let h = 12 + r() * 39 + (32 + cluster * 255) * r() ** 2.6
            if (split) h *= 0.61
            if (Math.abs(dx) < 165 && dz > 350 && dz < 1200) h = Math.min(h, 90 + r() * 110)
            if (Math.abs(dx) < 380 && dz > 200 && dz < 1000) h = Math.min(h, 208)
            if (crossings.includes(z - 48) && Math.abs(mid) > 630) h *= 0.58
            if (row === 7 && a === 1 && l === 0) h = 279
            block(dx, dz, 126 / count - 3 - r() * 8, (split ? 35 : 72) - r() * 8, Math.floor(h))
          }
        }
      }
    }
    // Across the two rivers, lower buildings and a few taller clusters.
    for (const s of [-1, 1]) {
      this.land.push(
        b((s * (shores.inner + shores.outer)) / 2, 0, shores.outer - shores.inner, shores.limit * 2, -10, 0),
      )
      for (let i = 0; i < 12; i++)
        for (let j = -38; j < 39; j++) {
          const x = s * (shores.inner + 78 + i * 154),
            z = j * 128
          if (crossings.some((c) => Math.abs(c - z) < 105) || r() < 0.16) continue
          block(x, z, 78 + r() * 47, 62 + r() * 46, 12 + r() * 34 + (i < 4 ? 160 : 48) * r() ** 4)
        }
    }
    for (const z of crossings) {
      const dir = z === -1008 || z === 2832 ? -1 : 1
      const end = banks(Math.round(z / BLOCK))[dir < 0 ? 0 : 1]
      const from = end - dir * 140,
        to = (shores.inner + 205) * dir
      this.bridge.push(b((from + to) * 0.5, z, Math.abs(to - from), 21, 40, 43))
      for (const px of [0.29, 0.71]) {
        const x = from + (to - from) * px
        for (const side of [-1, 1]) this.bridge.push(b(x, z + side * 11, 13, 4, -8, 139))
        for (const y of [74, 115, 136]) this.bridge.push(b(x, z, 12, 26, y - 4, y))
      }
    }
  }
}
export function surfaceGravity(y: number) {
  return 9.81 * (6371000 / (6371000 + clamp(y, 0, 100000))) ** 2
}
