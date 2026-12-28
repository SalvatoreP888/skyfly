import type { Flyer } from '../simulation/flight'
import { Course, GATES } from '../simulation/course'
import {
  Airfield,
  HALF,
  N as GRID,
  PERIOD,
  World,
  wrap,
  strips,
  landmarks,
  bridge,
} from '../simulation/world'
import { clamp, TAU } from '../simulation/math'
import { $ } from './layout'
const N = 1024
type C = CanvasRenderingContext2D
export type Pin = { x: number; z: number; name: string; alt: number }

function trace(g: C, x: number, y: number, size: number, angle: number) {
  g.save()
  g.translate(x, y)
  g.rotate(angle)
  g.scale(size, size)
  g.beginPath()
  g.moveTo(0, -1)
  g.lineTo(0.63, 0.77)
  g.lineTo(0, 0.46)
  g.lineTo(-0.63, 0.77)
  g.closePath()
  g.fillStyle = '#ffd357'
  g.strokeStyle = '#172b41'
  g.lineWidth = 0.127
  g.stroke()
  g.fill()
  g.restore()
}
function airport(g: C, x: number, y: number, s: Airfield, k: number) {
  g.save()
  g.translate(x, y)
  g.rotate(s.heading)
  g.fillStyle = '#122c41'
  g.fillRect(-k * 0.58, -k * 1.6, k * 1.16, k * 3.2)
  g.strokeStyle = '#fffcdf'
  g.lineWidth = k * 0.21
  g.strokeRect(-k * 0.53, -k * 1.54, k * 1.06, k * 3.08)
  g.setLineDash([k * 0.5, k * 0.3])
  g.beginPath()
  g.moveTo(0, -1.06 * k)
  g.lineTo(0, k * 1.06)
  g.stroke()
  g.restore()
}
function label(g: C, t: string, x: number, z: number, c: string = '#fffcdf', bold = false) {
  g.textAlign = 'center'
  g.font = (bold ? '700 25' : '500 22') + 'px Outfit'
  g.strokeStyle = '#10283c9e'
  g.lineWidth = 5
  g.lineJoin = 'round'
  g.strokeText(t, x, z)
  g.fillStyle = c
  g.fillText(t, x, z)
}
export class Chart {
  base = document.createElement('canvas')
  radar = $<HTMLCanvasElement>('radar').getContext('2d')!
  pin?: Pin
  constructor(readonly world: World) {
    this.base.width = this.base.height = N
    const g = this.base.getContext('2d')!,
      img = g.createImageData(N, N),
      data = img.data,
      h = world.heights
    for (let p = 0; p < N * N; p++) {
      const i = ((p % N) + Math.floor(p / N) * GRID) * (GRID / N),
        y = h[i],
        k = p * 4
      if (y <= 0) {
        const d = clamp(1 + y / 104)
        data[k] = 24 + 21 * d
        data[k + 1] = 68 + 72 * d
        data[k + 2] = 95 + 53 * d
      } else {
        const s = clamp(
          ((h[i - 1] || 0) + (h[i - GRID] || 0) - (h[i + 1] || 0) - (h[i + GRID] || 0)) * 0.0074 + 0.84,
          0.45,
          1.23,
        )
        const p = clamp(y / 1570)
        data[k] = (y < 8 ? 233 : 106 + p * 117) * s
        data[k + 1] = (y < 8 ? 218 : 162 + p * 52) * s
        data[k + 2] = (y < 8 ? 174 : 111 + p * 99) * s
        if (Math.floor(y / 140) !== Math.floor(h[i + 1] / 140) && p > 0.15) {
          data[k] *= 0.84
          data[k + 1] *= 0.84
          data[k + 2] *= 0.84
        }
      }
      data[k + 3] = 255
    }
    g.putImageData(img, 0, 0)
    for (let i = 0; i < 16; i++) {
      g.fillStyle = '#fff1'
      g.fillRect((i * N) / 16, 0, 1, N)
      g.fillRect(0, (i * N) / 16, N, 1)
    }
  }
  route(g: C, course: Course, k: number, mini = false) {
    g.save()
    g.strokeStyle = '#ffdf71'
    g.lineWidth = mini ? 3 : 4
    g.setLineDash([7, 6])
    g.beginPath()
    for (const gate of GATES) g.lineTo(gate.pos.x * k, gate.pos.z * k)
    g.stroke()
    g.setLineDash([])
    GATES.forEach(({ pos }, i) => {
      g.fillStyle = i === course.index ? '#ffbb2e' : i < course.index ? '#fff9' : '#fff8db'
      g.beginPath()
      g.arc(pos.x * k, pos.z * k, i === course.index ? 9 : 4, 0, TAU)
      g.fill()
    })
    g.restore()
  }
  small(f: Flyer, course: Course) {
    const g = this.radar,
      k = 192 / 2890
    g.clearRect(0, 0, 384, 384)
    g.save()
    g.translate(192, 192)
    g.rotate(-f.heading)
    const x = f.pos.x,
      z = f.pos.z
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++) {
        const u = PERIOD * i - x,
          v = PERIOD * j - z
        if (Math.abs(u) > HALF + 4020 || Math.abs(v) > HALF + 4020) continue
        g.drawImage(this.base, (u - HALF) * k, (v - HALF) * k, PERIOD * k, PERIOD * k)
      }
    if (f.mode === 'course' && !course.complete) {
      g.save()
      g.translate(-x * k, -z * k)
      this.route(g, course, k, true)
      g.restore()
    }
    for (const s of strips) airport(g, wrap(s.x - x) * k, wrap(s.z - z) * k, s, 15)
    if (this.pin) {
      const dx = wrap(this.pin.x - x) * k,
        dz = wrap(this.pin.z - z) * k,
        m = Math.min(1, 163 / Math.hypot(dx, dz))
      g.strokeStyle = '#ffe28a'
      g.lineWidth = 5
      g.beginPath()
      g.arc(dx * m, dz * m, 11, 0, TAU)
      g.stroke()
    }
    g.lineWidth = 2
    g.strokeStyle = '#fff8'
    for (let i = 0; i < 36; i++) {
      g.beginPath()
      g.moveTo(0, -191)
      g.lineTo(0, i % 9 === 0 ? -170 : -181)
      g.stroke()
      g.rotate(TAU / 36)
    }
    label(g, 'N', 0, -142, '#fff', true)
    g.restore()
    trace(g, 192, 192, 29, 0)
  }
  large(f: Flyer, c: Course) {
    const el = $<HTMLCanvasElement>('chart'),
      g = el.getContext('2d')!
    const k = N / PERIOD
    g.drawImage(this.base, 0, 0)
    g.save()
    g.translate(N / 2, N / 2)
    g.strokeStyle = '#f69d56'
    g.lineWidth = 4
    g.beginPath()
    g.moveTo((bridge.x - bridge.width / 2) * k, bridge.z * k)
    g.lineTo((bridge.x + bridge.width / 2) * k, bridge.z * k)
    g.stroke()
    if (f.mode === 'course') this.route(g, c, k)
    for (const s of strips) {
      airport(g, s.x * k, s.z * k, s, 11)
      label(g, s.name, s.x * k, s.z * k + 42, '#fff8cf', true)
    }
    for (const [name, x, z] of landmarks) {
      if (name === 'Windward' || name === 'The Needles' || (f.mode === 'course' && name === 'Sol Bridge'))
        continue
      label(g, name, x * k, z * k - 9, '#e4f5f5')
    }
    if (this.pin) {
      const x = this.pin.x * k,
        z = this.pin.z * k
      g.strokeStyle = '#ffd057'
      g.lineWidth = 4
      g.setLineDash([12, 10])
      g.beginPath()
      g.moveTo(f.pos.x * k, f.pos.z * k)
      g.lineTo(x, z)
      g.stroke()
      g.setLineDash([])
      g.beginPath()
      g.arc(x, z, 11, 0, TAU)
      g.stroke()
    }
    trace(g, f.pos.x * k, f.pos.z * k, 23, f.heading)
    g.restore()
    label(g, 'N', 51, 51)
    g.fillStyle = '#fff'
    g.fillRect(23, 977, k * 4000, 4)
    label(g, '4 km', 88, 966)
    $('pinLabel').textContent = this.pin ? 'Marked ' + this.pin.name : 'Tap anywhere to mark a waypoint.'
    $('clearPin').hidden = !this.pin
    el.onclick = (e) => {
      const rect = el.getBoundingClientRect()
      const x = ((e.clientX - rect.left) / rect.width) * PERIOD - HALF,
        z = ((e.clientY - rect.top) / rect.height) * PERIOD - HALF
      const field = strips.find((s) => Math.hypot(s.x - x, s.z - z) < 980)
      const land = landmarks.find(([, u, v]) => Math.hypot(u - x, v - z) < 890)
      this.pin = field
        ? { x: field.x, z: field.z, name: field.name, alt: field.alt + 40 }
        : land
          ? {
              x: land[1],
              z: land[2],
              name: land[0],
              alt: Math.max(0, this.world.height(land[1], land[2])) + 95,
            }
          : { x, z, name: 'waypoint', alt: Math.max(0, this.world.height(x, z)) + 40 }
      this.large(f, c)
    }
  }
}
