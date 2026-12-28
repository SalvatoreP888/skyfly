import * as T from 'three'
import { Batch, canvasMap, patch } from './batch'
import { canopyGlass, economyCoat } from './aircraft'
import type { Sky } from './sky'
import type { World } from '../simulation/world'
import type { SuitFlight } from '../simulation/suit'
import { clamp, damp, rng, TAU } from '../simulation/math'
import { J, N_JOINTS, SuitAnimator, FOOT_SOLE, solveLegIK, type LegIKResult } from './suitPose'
import { SuitFx } from './suitFx'

// Halcyon H1 — 1.9 m armoured humanoid. Root/body frame: origin at hip/CG,
// +Y up, forward -Z, +X right, metres. Soles at -0.97, crown at +0.93.
export const EYE = new T.Vector3(0, 0.805, -0.06)
export const SOLES_Y = -0.97

// Livery palette — "Obsidian Aurora": deep petrol-metal armour, brushed gold
// plates, pearl ceramic inlays, plasma-cyan glow and molten orange marks.
const TEAL = 0x1b666a
const GOLD = 0xd9a441
const BRONZE = 0x9a6b28
const GRAPHITE = 0x0a0f12
const GRAPH = 0x1c272b
const STEEL = 0x94a6ad
const ORANGE = 0xff7a24
const DARK = 0x040809
const PLASMA = 0x5df4ff

const X_AXIS = new T.Vector3(1, 0, 0)
const Z_AXIS = new T.Vector3(0, 0, 1)
const UP_AXIS = new T.Vector3(0, 1, 0)

// --- Atlas -----------------------------------------------------------------

const AW = 1024
const AH = 512
type Rect = readonly [number, number, number, number]
const R_ARMOR: Rect = [0, 0, 512, 384]
const R_GOLD: Rect = [512, 0, 512, 192]
const R_NEUT: Rect = [512, 192, 512, 192]
const R_IVORY: Rect = [512, 384, 512, 128]
const R_TAG: Rect = [0, 384, 256, 128]
const R_MARK: Rect = [256, 384, 256, 128]
const PAD = 6

function atlasUv(rect: Rect, u: number, v: number): [number, number] {
  return [(rect[0] + PAD + u * (rect[2] - PAD * 2)) / AW, 1 - (rect[1] + PAD + v * (rect[3] - PAD * 2)) / AH]
}
const NEUT_UV: [number, number] = [(R_NEUT[0] + R_NEUT[2] * 0.5) / AW, 1 - (R_NEUT[1] + R_NEUT[3] * 0.5) / AH]

function drawAtlas(g: CanvasRenderingContext2D) {
  const rand = rng(47171)
  // --- Obsidian petrol armour --------------------------------------------
  {
    const [x0, y0, w, h] = R_ARMOR
    const gr = g.createLinearGradient(x0, y0, x0 + w, y0 + h)
    gr.addColorStop(0, '#06171a')
    gr.addColorStop(0.24, '#0d3438')
    gr.addColorStop(0.46, '#15555a')
    gr.addColorStop(0.66, '#0c3236')
    gr.addColorStop(1, '#051316')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    // Broad liquid sheen bands.
    for (const [cx, cy, rw, rh, a] of [
      [x0 + 130, y0 + 80, 190, 46, 0.09],
      [x0 + 390, y0 + 250, 230, 58, 0.07],
      [x0 + 240, y0 + 330, 280, 42, 0.05],
    ] as const) {
      const sh = g.createRadialGradient(cx, cy, 0, cx, cy, rw)
      sh.addColorStop(0, 'rgba(120,214,214,' + a + ')')
      sh.addColorStop(1, 'rgba(120,214,214,0)')
      g.save()
      g.translate(cx, cy)
      g.scale(1, rh / rw)
      g.translate(-cx, -cy)
      g.fillStyle = sh
      g.fillRect(cx - rw, cy - rw, rw * 2, rw * 2)
      g.restore()
    }
    // Patina clouds kept away from the wrap seam.
    for (let i = 0; i < 90; i++) {
      const x = x0 + 34 + rand() * (w - 68)
      const y = y0 + rand() * h
      const r = 8 + rand() * 30
      g.fillStyle = (rand() > 0.5 ? 'rgba(58,150,150,' : 'rgba(3,20,22,') + (0.035 + rand() * 0.055) + ')'
      g.beginPath()
      g.ellipse(x, y, r * (0.6 + rand() * 0.8), r * (0.4 + rand() * 0.5), rand() * Math.PI, 0, TAU)
      g.fill()
    }
    // Carbon micro-weave and brushed-metal streaks.
    g.lineWidth = 1
    for (let i = 0; i < 260; i++) {
      const y = y0 + rand() * h
      const x = x0 + 20 + rand() * (w - 120)
      g.strokeStyle = rand() > 0.5 ? 'rgba(150,222,220,0.045)' : 'rgba(2,14,16,0.075)'
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + 30 + rand() * 110, y + (rand() - 0.5) * 2.4)
      g.stroke()
    }
    for (let i = -h; i < w; i += 9) {
      g.strokeStyle = i % 18 === 0 ? 'rgba(140,210,208,0.028)' : 'rgba(2,12,14,0.05)'
      g.beginPath()
      g.moveTo(x0 + Math.max(0, i), y0 + Math.max(0, -i))
      g.lineTo(x0 + Math.min(w, i + h), y0 + Math.min(h, h + i - Math.max(0, i - w)))
      g.stroke()
    }
    // Armour seams: dark groove, cool catch-light, gold pinstripe.
    const vSeams = [64, 158, 262, 372, 456]
    for (const x of vSeams) {
      g.strokeStyle = 'rgba(1,8,10,0.7)'
      g.lineWidth = 3
      g.beginPath()
      g.moveTo(x0 + x, y0)
      g.lineTo(x0 + x + ((x % 3) - 1) * 4, y0 + h)
      g.stroke()
      g.strokeStyle = 'rgba(126,214,212,0.22)'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(x0 + x + 3, y0)
      g.lineTo(x0 + x + 3 + ((x % 3) - 1) * 4, y0 + h)
      g.stroke()
      g.strokeStyle = 'rgba(224,176,86,0.15)'
      g.lineWidth = 1.2
      g.beginPath()
      g.moveTo(x0 + x + (x % 2 ? 9 : -9), y0 + 24)
      g.lineTo(x0 + x + (x % 2 ? 9 : -9), y0 + h - 24)
      g.stroke()
      g.fillStyle = 'rgba(3,12,14,0.72)'
      for (let y = 18; y < h; y += 30) {
        g.fillRect(x0 + x - 9, y0 + y, 2.6, 2.6)
        g.fillRect(x0 + x + 6, y0 + y, 2.6, 2.6)
      }
    }
    const hSeams = [48, 118, 190, 262, 332]
    for (const y of hSeams) {
      g.strokeStyle = 'rgba(1,8,10,0.62)'
      g.lineWidth = 2.4
      g.beginPath()
      g.moveTo(x0, y0 + y)
      g.lineTo(x0 + w, y0 + y + 1.5)
      g.stroke()
      g.strokeStyle = 'rgba(126,214,212,0.2)'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(x0, y0 + y + 2.5)
      g.lineTo(x0 + w, y0 + y + 4)
      g.stroke()
      g.fillStyle = 'rgba(226,178,88,0.38)'
      for (let x = 26; x < w - 26; x += 42) {
        if (x % 84 === 0) g.fillRect(x0 + x, y0 + y - 6, 10, 1.6)
      }
      g.fillStyle = 'rgba(2,10,12,0.62)'
      for (let x = 14; x < w; x += 28) {
        g.fillRect(x0 + x, y0 + y - 7, 2.4, 2.4)
        g.fillRect(x0 + x + 4, y0 + y + 7, 2.4, 2.4)
      }
    }
    // Restrained technical markings.
    g.fillStyle = 'rgba(255,122,36,0.92)'
    g.fillRect(x0 + 22, y0 + 300, 132, 3.5)
    g.fillRect(x0 + 354, y0 + 58, 5, 78)
    g.fillRect(x0 + 92, y0 + 154, 88, 2.4)
    g.fillRect(x0 + 392, y0 + 236, 74, 2.4)
    // (No stencil text on the repeating armour rect — branding lives on the
    // dedicated nameplate patch and the gold plates.)
    g.strokeStyle = 'rgba(238,230,208,0.85)'
    g.lineWidth = 4
    for (let i = 0; i < 3; i++) {
      const x = x0 + 358 + i * 15
      const y = y0 + 126
      g.beginPath()
      g.moveTo(x, y + 22)
      g.lineTo(x + 11, y)
      g.lineTo(x + 22, y + 22)
      g.stroke()
    }
    g.fillStyle = 'rgba(255,122,36,0.9)'
    for (let i = 0; i < 5; i++) g.fillRect(x0 + 198 + i * 10, y0 + 246, 4, 14)
    // Hairline scratches for scale.
    for (let i = 0; i < 70; i++) {
      const x = x0 + 26 + rand() * (w - 52)
      const y = y0 + rand() * h
      g.strokeStyle = 'rgba(214,238,233,0.11)'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + (rand() - 0.5) * 18, y + (rand() - 0.5) * 7)
      g.stroke()
    }
  }
  // --- Brushed anodised gold armour plates --------------------------------
  {
    const [x0, y0, w, h] = R_GOLD
    const gr = g.createLinearGradient(x0, y0, x0 + w, y0 + h)
    gr.addColorStop(0, '#7c4f18')
    gr.addColorStop(0.22, '#c9963d')
    gr.addColorStop(0.45, '#f4d27c')
    gr.addColorStop(0.68, '#cf9b40')
    gr.addColorStop(0.86, '#9a6b28')
    gr.addColorStop(1, '#6c4214')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    // Horizontal brushed-metal streaks.
    for (let i = 0; i < 240; i++) {
      const y = y0 + rand() * h
      const x = x0 + rand() * (w * 0.55)
      const len = 40 + rand() * 280
      g.strokeStyle =
        rand() > 0.45
          ? 'rgba(255,248,222,' + (0.04 + rand() * 0.11) + ')'
          : 'rgba(74,44,10,' + (0.04 + rand() * 0.09) + ')'
      g.lineWidth = 0.8 + rand() * 1.1
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + len, y + (rand() - 0.5) * 1.6)
      g.stroke()
    }
    // Soft highlights.
    for (let i = 0; i < 14; i++) {
      const x = x0 + 40 + rand() * (w - 80)
      const y = y0 + rand() * h
      const rg = g.createRadialGradient(x, y, 0, x, y, 70)
      rg.addColorStop(0, 'rgba(255,244,206,0.14)')
      rg.addColorStop(1, 'rgba(255,244,206,0)')
      g.fillStyle = rg
      g.fillRect(x - 70, y - 70, 140, 140)
    }
    // Plate seams and rivets.
    g.lineWidth = 1.8
    for (const x of [104, 248, 388]) {
      g.strokeStyle = 'rgba(68,40,8,0.45)'
      g.beginPath()
      g.moveTo(x0 + x, y0)
      g.lineTo(x0 + x + 4, y0 + h)
      g.stroke()
      g.strokeStyle = 'rgba(255,246,214,0.42)'
      g.beginPath()
      g.moveTo(x0 + x + 2.4, y0)
      g.lineTo(x0 + x + 6.4, y0 + h)
      g.stroke()
    }
    for (const y of [46, 104, 150]) {
      g.strokeStyle = 'rgba(68,40,8,0.38)'
      g.beginPath()
      g.moveTo(x0, y0 + y)
      g.lineTo(x0 + w, y0 + y + 1)
      g.stroke()
      g.strokeStyle = 'rgba(255,246,214,0.34)'
      g.beginPath()
      g.moveTo(x0, y0 + y + 1.8)
      g.lineTo(x0 + w, y0 + y + 2.8)
      g.stroke()
    }
    g.fillStyle = 'rgba(58,34,6,0.62)'
    for (let x = 24; x < w; x += 32) {
      g.fillRect(x0 + x, y0 + 41, 2.4, 2.4)
      g.fillRect(x0 + x + 6, y0 + 105, 2.4, 2.4)
      g.fillRect(x0 + x + 2, y0 + 147, 2.2, 2.2)
    }
    // Engraved markings in dark bronze.
    g.fillStyle = 'rgba(66,38,8,0.72)'
    g.font = '700 26px Outfit, sans-serif'
    g.textAlign = 'left'
    g.fillText('H-01', x0 + 30, y0 + 88)
    g.font = '600 10px monospace'
    g.fillStyle = 'rgba(66,38,8,0.55)'
    g.fillText('AU-TI 18', x0 + 30, y0 + 102)
    g.fillText('AERO PLATE', x0 + 250, y0 + 42)
    g.fillText('NO STEP', x0 + 404, y0 + 140)
    g.fillStyle = 'rgba(255,246,214,0.5)'
    g.fillRect(x0 + 250, y0 + 74, 96, 2)
    g.fillStyle = 'rgba(255,122,36,0.85)'
    g.fillRect(x0 + 250, y0 + 82, 52, 2.6)
    g.fillStyle = 'rgba(20,92,96,0.8)'
    g.fillRect(x0 + 318, y0 + 82, 12, 2.6)
    // Fine patina scratches.
    for (let i = 0; i < 60; i++) {
      const x = x0 + rand() * w
      const y = y0 + rand() * h
      g.strokeStyle = rand() > 0.4 ? 'rgba(255,240,196,0.16)' : 'rgba(80,48,10,0.14)'
      g.lineWidth = 0.8
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + (rand() - 0.5) * 22, y + (rand() - 0.5) * 8)
      g.stroke()
    }
  }
  // --- Neutral weave for vertex-coloured undersuit / mechanical parts -----
  {
    const [x0, y0, w, h] = R_NEUT
    const gr = g.createLinearGradient(x0, y0, x0 + w, y0 + h)
    gr.addColorStop(0, '#f7f8f5')
    gr.addColorStop(0.5, '#e9edeb')
    gr.addColorStop(1, '#f3f5f2')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    g.lineWidth = 1
    for (let i = -h; i < w; i += 4) {
      g.strokeStyle = i % 8 === 0 ? 'rgba(96,118,122,0.075)' : 'rgba(255,255,255,0.2)'
      g.beginPath()
      g.moveTo(x0 + i, y0)
      g.lineTo(x0 + i + h, y0 + h)
      g.stroke()
    }
    for (let i = 0; i < w + h; i += 6) {
      g.strokeStyle = 'rgba(88,112,116,0.05)'
      g.beginPath()
      g.moveTo(x0 + Math.max(0, i - h), y0 + Math.min(h, i))
      g.lineTo(x0 + Math.min(w, i), y0 + Math.max(0, i - w))
      g.stroke()
    }
    for (let i = 0; i < 36; i++) {
      const x = x0 + rand() * w
      const y = y0 + rand() * h
      g.strokeStyle = 'rgba(84,104,108,0.11)'
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + (rand() - 0.5) * 34, y + (rand() - 0.5) * 9)
      g.stroke()
    }
  }
  // --- Pearl ceramic inlays ------------------------------------------------
  {
    const [x0, y0, w, h] = R_IVORY
    const gr = g.createLinearGradient(x0, y0, x0, y0 + h)
    gr.addColorStop(0, '#fdfbf3')
    gr.addColorStop(0.5, '#f0e8d6')
    gr.addColorStop(1, '#e2d6bf')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    for (let i = 0; i < 26; i++) {
      const x = x0 + rand() * w
      const y = y0 + rand() * h
      g.fillStyle = rand() > 0.45 ? 'rgba(255,255,250,0.22)' : 'rgba(150,128,92,0.08)'
      g.beginPath()
      g.ellipse(x, y, 30 + rand() * 70, 5 + rand() * 14, rand() * 0.6, 0, TAU)
      g.fill()
    }
    g.fillStyle = 'rgba(214,164,74,0.55)'
    g.fillRect(x0, y0 + h - 18, w, 2)
    g.fillRect(x0, y0 + 14, w, 1.4)
    g.fillStyle = 'rgba(72,52,26,0.42)'
    g.font = '600 11px monospace'
    g.textAlign = 'left'
    g.fillText('HALCYON CERAMIC · H-01', x0 + 28, y0 + 64)
    for (let i = 0; i < 24; i++) {
      const x = x0 + rand() * w
      const y = y0 + rand() * h
      g.strokeStyle = 'rgba(126,104,70,0.13)'
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + (rand() - 0.5) * 24, y + (rand() - 0.5) * 6)
      g.stroke()
    }
  }
  // --- Chest nameplate (R_TAG): obsidian panel, gold frame, H1 stencil ------
  {
    const [x0, y0, w, h] = R_TAG
    const gr = g.createLinearGradient(x0, y0, x0 + w, y0 + h)
    gr.addColorStop(0, '#0c3236')
    gr.addColorStop(1, '#061a1d')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    g.strokeStyle = 'rgba(224,176,86,0.9)'
    g.lineWidth = 3
    g.strokeRect(x0 + 6, y0 + 6, w - 12, h - 12)
    g.strokeStyle = 'rgba(120,214,212,0.35)'
    g.lineWidth = 1
    g.strokeRect(x0 + 11, y0 + 11, w - 22, h - 22)
    g.fillStyle = 'rgba(248,243,230,0.96)'
    g.font = '700 46px Outfit, sans-serif'
    g.textAlign = 'left'
    g.fillText('H1', x0 + 24, y0 + 66)
    g.font = '600 19px Outfit, sans-serif'
    g.fillText('HALCYON', x0 + 24, y0 + 94)
    g.fillStyle = '#ff7a24'
    g.fillRect(x0 + 24, y0 + 103, 124, 3)
    g.fillStyle = 'rgba(120,236,244,0.85)'
    g.fillRect(x0 + 154, y0 + 103, 24, 3)
    g.font = '500 10px monospace'
    g.fillStyle = 'rgba(240,232,214,0.62)'
    g.fillText('SERVICE PORT 07', x0 + 166, y0 + 60)
    g.fillText('LIFT VECTOR', x0 + 166, y0 + 76)
  }
  // --- Service-mark panel (R_MARK): chevrons, ticks, hazard stripes --------
  {
    const [x0, y0, w, h] = R_MARK
    const gr = g.createLinearGradient(x0, y0, x0 + w, y0 + h)
    gr.addColorStop(0, '#0c3034')
    gr.addColorStop(1, '#05171a')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    g.strokeStyle = 'rgba(246,239,220,0.92)'
    g.lineWidth = 5
    for (let i = 0; i < 4; i++) {
      const x = x0 + 24 + i * 20
      g.beginPath()
      g.moveTo(x, y0 + 58)
      g.lineTo(x + 12, y0 + 30)
      g.lineTo(x + 24, y0 + 58)
      g.stroke()
    }
    g.fillStyle = 'rgba(255,122,36,0.95)'
    g.fillRect(x0 + 24, y0 + 76, 142, 4)
    g.fillStyle = 'rgba(255,122,36,0.8)'
    for (let i = 0; i < 9; i++) g.fillRect(x0 + 24 + i * 18, y0 + 94, 8, 14)
    g.fillStyle = 'rgba(240,232,214,0.75)'
    g.font = '600 11px monospace'
    g.textAlign = 'left'
    g.fillText('NO STEP', x0 + 190, y0 + 36)
    g.fillText('HX-04', x0 + 190, y0 + 52)
    g.fillStyle = 'rgba(224,176,86,0.7)'
    g.fillRect(x0 + 190, y0 + 64, 42, 2)
  }
}

// --- Geometry assembly -----------------------------------------------------

function weldSeam(g: T.BufferGeometry, rows: number, cols: number) {
  const n = g.getAttribute('normal')
  for (let i = 0; i <= rows; i++) {
    const a = i * (cols + 1)
    const b = a + cols
    const x = n.getX(a) + n.getX(b)
    const y = n.getY(a) + n.getY(b)
    const z = n.getZ(a) + n.getZ(b)
    const l = Math.hypot(x, y, z) || 1
    n.setXYZ(a, x / l, y / l, z / l)
    n.setXYZ(b, x / l, y / l, z / l)
  }
  n.needsUpdate = true
}

class Part {
  private pos: number[] = []
  private nor: number[] = []
  private uv: number[] = []
  private col: number[] = []
  private idx: number[] = []

  addPatch(
    rows: number,
    cols: number,
    rect: Rect,
    fn: (i: number, j: number) => number[],
    reverse = false,
    seam = false,
  ) {
    const g = patch(
      rows,
      cols,
      (i, j) => {
        const p = fn(i, j)
        const [u, v] = atlasUv(rect, p[3], p[4])
        return [p[0], p[1], p[2], u, v]
      },
      reverse,
    )
    if (seam) weldSeam(g, rows, cols)
    this.append(g, false)
    g.dispose()
  }

  addBatch(bits: Batch) {
    const g = bits.finish()
    this.append(g, true)
    g.dispose()
  }

  private append(geo: T.BufferGeometry, fromBatch: boolean) {
    const base = this.pos.length / 3
    const p = geo.getAttribute('position')
    const n = geo.getAttribute('normal')
    const u = geo.getAttribute('uv')
    const c = geo.getAttribute('color')
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i))
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i))
      if (u) this.uv.push(u.getX(i), u.getY(i))
      else this.uv.push(NEUT_UV[0], NEUT_UV[1])
      if (fromBatch && c) this.col.push(c.getX(i), c.getY(i), c.getZ(i))
      else this.col.push(1, 1, 1)
    }
    const ix = geo.getIndex()
    if (ix) for (let i = 0; i < ix.count; i++) this.idx.push(base + ix.getX(i))
    else for (let i = 0; i < p.count; i++) this.idx.push(base + i)
  }

  build(): T.BufferGeometry | null {
    if (this.pos.length === 0) return null
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new T.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('uv', new T.Float32BufferAttribute(this.uv, 2))
    g.setAttribute('color', new T.Float32BufferAttribute(this.col, 3))
    g.setIndex(this.idx)
    return g
  }
}

// Elliptical loft around +Y. Rings: [y, rx, rz, cx, cz] ordered bottom -> top;
// j sweeps the angle so default winding faces outward. u wraps the atlas seam.
function loftY(
  part: Part,
  rect: Rect,
  rings: number[][],
  cols: number,
  win?: readonly [number, number, number, number],
) {
  const rows = rings.length - 1
  const u0 = win ? win[0] : 0,
    v0 = win ? win[1] : 0,
    u1 = win ? win[2] : 1,
    v1 = win ? win[3] : 1
  part.addPatch(
    rows,
    cols,
    rect,
    (i, j) => {
      const r = rings[i]
      const t = (j / cols) * TAU
      return [
        r[3] + r[1] * Math.sin(t),
        r[0],
        r[4] + r[2] * Math.cos(t),
        u0 + (j / cols) * (u1 - u0),
        v0 + (i / rows) * (v1 - v0),
      ]
    },
    false,
    true,
  )
}

function visorGeometry(): T.BufferGeometry {
  const pos: number[] = []
  const idx: number[] = []
  const ROWS = 3
  const COLS = 12
  for (let i = 0; i <= ROWS; i++) {
    const v = i / ROWS
    for (let j = 0; j <= COLS; j++) {
      const uu = (j / COLS - 0.5) * 2
      const a = uu * 0.94
      const rx = 0.106,
        rz = 0.117,
        cz = 0.008
      // Sleek angular band: taller across the eyes, tapering to the temples.
      const halfH = 0.024 * (1 - 0.34 * uu * uu)
      const y = 0.135 + (v - 0.5) * 2 * halfH - 0.005 * Math.pow(Math.abs(uu), 1.6)
      const z = cz - rz * Math.cos(a) - 0.003 * (1 - Math.abs(uu))
      pos.push(rx * Math.sin(a), y, z)
    }
  }
  for (let i = 0; i < ROWS; i++)
    for (let j = 0; j < COLS; j++) {
      const a = i * (COLS + 1) + j,
        b = a + COLS + 1
      idx.push(a, a + 1, b, b, a + 1, b + 1)
    }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

// Arc-reactor chest core: concentric plasma rings, radial energy bars and a
// white-hot centre, built in the XY plane facing -Z.
function coreGeometry(): T.BufferGeometry {
  const pos: number[] = []
  const col: number[] = []
  const idx: number[] = []
  const add = (g: T.BufferGeometry, cr: number, cg: number, cb: number) => {
    const base = pos.length / 3
    const p = g.getAttribute('position')
    const ix = g.getIndex()
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), 0)
      col.push(cr, cg, cb)
    }
    if (ix) for (let i = 0; i < ix.count; i++) idx.push(base + ix.getX(i))
    else for (let i = 0; i < p.count; i++) idx.push(base + i)
    g.dispose()
  }
  add(new T.CircleGeometry(0.062, 8), 0.01, 0.03, 0.04)
  add(new T.RingGeometry(0.052, 0.062, 8, 1), 0.1, 0.52, 0.68)
  add(new T.RingGeometry(0.044, 0.049, 8, 1), 0.42, 0.88, 0.98)
  add(new T.CircleGeometry(0.034, 8), 0.008, 0.025, 0.034)
  for (let i = 0; i < 8; i++) {
    const bar = new T.PlaneGeometry(0.006, 0.016)
    bar.translate(0, 0.036, 0)
    bar.rotateZ((i * TAU) / 8)
    add(bar, 0.28, 0.74, 0.88)
  }
  add(new T.CircleGeometry(0.014, 16), 0.72, 0.95, 1.0)
  for (const s of [-1, 1]) {
    const blade = new T.PlaneGeometry(0.008, 0.022)
    blade.translate(s * 0.011, 0.001, 0)
    add(blade, 0.4, 0.84, 0.96)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3))
  g.setIndex(idx)
  g.rotateY(Math.PI)
  return g
}

// Helmet visor glass: obsidian-cyan tint of the shared canopy shader.
function visorGlass(sky: Sky) {
  const mat = canopyGlass(sky)
  mat.fragmentShader = mat.fragmentShader
    .replace('vec3(.033,.098,.154)', 'vec3(.006,.022,.03)')
    .replace('vec3(.123,.434,.591)', 'vec3(.02,.115,.14)')
    .replace('vec3(.45,.54,.6)*smoothstep', 'vec3(.32,.68,.75)*smoothstep')
  return mat
}

// Matte dark recessed faces for the twin back boosters, so the nozzle mouths
// read as deep graphite wells instead of flat mirrored metal caps.
function nozzleCapsGeometry(): T.BufferGeometry {
  const pos: number[] = []
  const col: number[] = []
  const idx: number[] = []
  for (const s of [-1, 1]) {
    for (const [r, cr, cg, cb] of [
      [0.061, 0.012, 0.02, 0.026],
      [0.03, 0.03, 0.055, 0.066],
    ] as const) {
      const g = new T.CircleGeometry(r, 16)
      g.translate(s * 0.1055, 0.228, 0.244)
      const base = pos.length / 3
      const p = g.getAttribute('position')
      const ix = g.getIndex()
      for (let i = 0; i < p.count; i++) {
        pos.push(p.getX(i), p.getY(i), p.getZ(i))
        col.push(cr, cg, cb)
      }
      if (ix) for (let i = 0; i < ix.count; i++) idx.push(base + ix.getX(i))
      else for (let i = 0; i < p.count; i++) idx.push(base + i)
      g.dispose()
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3))
  g.setIndex(idx)
  return g
}

// Sculpted gold faceplate wrapping the front of the helmet (±64°).
function faceMask(part: Part) {
  const rows = [
    [0.022, 0.073, 0.097, 0.012],
    [0.05, 0.09, 0.103, 0.012],
    [0.082, 0.102, 0.107, 0.012],
    [0.112, 0.106, 0.111, 0.012],
    [0.142, 0.109, 0.115, 0.012],
    [0.172, 0.106, 0.115, 0.012],
    [0.2, 0.092, 0.112, 0.012],
  ]
  const cols = 12
  part.addPatch(
    rows.length - 1,
    cols,
    R_GOLD,
    (i, j) => {
      const [y, rx, rz, cz] = rows[i]
      const u = j / cols
      const a = (u - 0.5) * 2 * 1.12
      const ridge = Math.pow(Math.max(0, Math.cos(a)), 3)
      const x = rx * Math.sin(a)
      const z = cz - rz * Math.cos(a) - 0.007 * ridge
      // Map to the clean brushed-gold strip of the atlas (no stencils).
      return [x, y, z, 0.28 + u * 0.17, 0.04 + (i / (rows.length - 1)) * 0.92]
    },
    true,
  )
}

export function buildSuitGeometry(): {
  joints: (T.BufferGeometry | null)[]
  core: T.BufferGeometry
  caps: T.BufferGeometry
  visor: T.BufferGeometry
  glows: { joint: number; geometry: T.BufferGeometry }[]
} {
  const parts: Part[] = []
  for (let i = 0; i < N_JOINTS; i++) parts.push(new Part())
  const P = (j: number) => parts[j]
  const glowBatches = new Map<number, Batch>()
  const glow = (j: number) => {
    let b = glowBatches.get(j)
    if (!b) {
      b = new Batch()
      glowBatches.set(j, b)
    }
    return b
  }

  // ---- Hips / pelvis + belt + tassets ------------------------------------
  {
    const q = P(J.HIPS)
    loftY(
      q,
      R_ARMOR,
      [
        [-0.168, 0.045, 0.05, 0, 0.0],
        [-0.148, 0.09, 0.082, 0, 0.0],
        [-0.1, 0.126, 0.1, 0, 0.003],
        [-0.035, 0.143, 0.106, 0, 0.005],
        [0.04, 0.145, 0.103, 0, 0.004],
        [0.1, 0.136, 0.095, 0, 0.002],
        [0.135, 0.12, 0.087, 0, 0.0],
      ],
      20,
    )
    // Slim brushed gold belt band (clean brushed strip, no stencil text).
    loftY(
      q,
      R_GOLD,
      [
        [0.08, 0.149, 0.104, 0, 0.002],
        [0.102, 0.15, 0.105, 0, 0.002],
        [0.127, 0.137, 0.096, 0, 0.001],
        [0.142, 0.121, 0.088, 0, 0.0],
      ],
      20,
      [0.78, 0.08, 0.95, 0.3],
    )
    const b = new Batch()
    b.ball(GRAPH, 0, -0.058, -0.082, 0.042, 0.062, 0.022, 12)
    b.box(GOLD, 0, -0.028, -0.103, 0.052, 0.013, 0.014, 0.12)
    b.box(GOLD, 0, 0.105, -0.104, 0.05, 0.026, 0.014)
    b.ball(GRAPH, 0, 0.015, 0.09, 0.1, 0.09, 0.048, 12)
    b.box(GOLD, 0, 0.075, 0.096, 0.082, 0.022, 0.018)
    b.box(TEAL, 0, 0.03, 0.092, 0.066, 0.032, 0.022, -0.15)
    for (const s of [-1, 1]) {
      b.ball(GRAPHITE, s * 0.1, -0.052, 0, 0.064, 0.064, 0.068, 10)
      b.ball(TEAL, s * 0.132, -0.012, 0.002, 0.034, 0.088, 0.09, 10)
      b.ball(GOLD, s * 0.154, 0.02, -0.004, 0.016, 0.062, 0.07, 10)
      b.ball(GRAPH, s * 0.15, -0.066, 0.012, 0.028, 0.058, 0.068, 10)
      b.rod(GRAPH, [s * 0.14, -0.02, 0.08], [s * 0.163, -0.022, 0.112], 0.036, 0.044, 10)
      b.rod(STEEL, [s * 0.16, -0.022, 0.108], [s * 0.171, -0.023, 0.124], 0.046, 0.04, 10)
      b.rod(GRAPH, [s * 0.1, -0.03, 0], [s * 0.1, 0.02, 0], 0.064, 0.072, 12)
      b.rod(GOLD, [s * 0.1, 0.016, 0], [s * 0.1, 0.032, 0], 0.074, 0.078, 12)
    }
    q.addBatch(b)
    const gb = glow(J.HIPS)
    gb.box(PLASMA, 0, 0.105, -0.113, 0.026, 0.011, 0.01)
    gb.box(0xd8fdff, 0, 0.105, -0.117, 0.012, 0.006, 0.008)
  }

  // ---- Spine / segmented abdomen -----------------------------------------
  {
    const q = P(J.SPINE)
    const b = new Batch()
    b.ball(GRAPHITE, 0, 0.06, 0.004, 0.11, 0.1, 0.086, 12)
    for (let i = 0; i < 3; i++) {
      const y = [0.012, 0.05, 0.088][i]
      const w = 0.106 - i * 0.008
      b.ball(TEAL, 0, y, -0.05, w, 0.018, 0.032, 10)
    }
    for (const s of [-1, 1]) {
      b.ball(TEAL, s * 0.1, 0.06, -0.012, 0.03, 0.078, 0.07, 9)
      b.box(GOLD, s * 0.118, 0.062, -0.024, 0.012, 0.058, 0.04, 0, 0, s * 0.2)
    }
    b.ball(GRAPH, 0, 0.06, 0.086, 0.06, 0.1, 0.034, 10)
    for (const y of [0.022, 0.062, 0.102]) b.box(TEAL, 0, y, 0.096, 0.068, 0.022, 0.018)
    q.addBatch(b)
  }

  // ---- Chest / sculpted torso, reactor housing, twin vectoring boosters ---
  {
    const q = P(J.CHEST)
    loftY(
      q,
      R_ARMOR,
      [
        [0.0, 0.112, 0.09, 0, 0.0],
        [0.035, 0.142, 0.106, 0, -0.003],
        [0.085, 0.178, 0.124, 0, -0.008],
        [0.15, 0.21, 0.138, 0, -0.012],
        [0.215, 0.228, 0.146, 0, -0.012],
        [0.275, 0.224, 0.138, 0, -0.006],
        [0.322, 0.176, 0.112, 0, 0.003],
        [0.352, 0.104, 0.086, 0, 0.012],
      ],
      22,
    )
    const b = new Batch()
    for (const s of [-1, 1]) {
      // Flattened gold pectoral plates framing the reactor.
      b.ball(GOLD, s * 0.086, 0.262, -0.124, 0.092, 0.042, 0.024, 12)
      b.box(TEAL, s * 0.104, 0.168, -0.128, 0.09, 0.045, 0.016, 0.1, 0, -s * 0.18)
      b.ball(TEAL, s * 0.205, 0.235, 0.004, 0.062, 0.072, 0.08, 10)
      b.box(GOLD, s * 0.155, 0.318, 0.0, 0.082, 0.026, 0.125, 0, 0, -s * 0.26)
      b.box(GRAPH, s * 0.212, 0.14, 0.0, 0.026, 0.095, 0.078)
      b.box(STEEL, s * 0.222, 0.173, 0.0, 0.012, 0.02, 0.058)
    }
    // Collar / gorget.
    b.ball(TEAL, 0, 0.348, 0.014, 0.11, 0.044, 0.094, 12)
    b.box(GOLD, 0, 0.342, -0.079, 0.092, 0.036, 0.03, 0.42)
    b.box(GRAPH, 0, 0.337, -0.102, 0.05, 0.024, 0.02, 0.42)
    // Reactor bezel.
    b.rod(GRAPH, [0, 0.205, -0.1], [0, 0.205, -0.144], 0.09, 0.079, 8)
    b.rod(GOLD, [0, 0.205, -0.142], [0, 0.205, -0.162], 0.079, 0.071, 8)
    b.rod(DARK, [0, 0.205, -0.158], [0, 0.205, -0.17], 0.065, 0.06, 8)
    // Backpack frame and twin vectoring boosters.
    b.ball(GRAPH, 0, 0.215, 0.13, 0.146, 0.135, 0.066, 12)
    b.box(GRAPH, 0, 0.205, 0.192, 0.05, 0.21, 0.028)
    for (const y of [0.15, 0.19, 0.23, 0.27]) b.box(BRONZE, 0, y, 0.206, 0.036, 0.016, 0.012)
    b.box(GOLD, 0, 0.305, 0.168, 0.042, 0.085, 0.018, -0.22)
    for (const s of [-1, 1]) {
      b.rod(GRAPH, [s * 0.078, 0.228, 0.125], [s * 0.098, 0.228, 0.198], 0.056, 0.072, 14)
      b.rod(STEEL, [s * 0.098, 0.228, 0.196], [s * 0.101, 0.228, 0.214], 0.076, 0.072, 14)
      b.rod(GOLD, [s * 0.1, 0.228, 0.212], [s * 0.105, 0.228, 0.236], 0.076, 0.072, 16)
      b.rod(GRAPHITE, [s * 0.104, 0.228, 0.23], [s * 0.105, 0.228, 0.243], 0.066, 0.06, 16)
      b.ball(TEAL, s * 0.148, 0.21, 0.132, 0.05, 0.135, 0.072, 10)
      b.box(GOLD, s * 0.172, 0.26, 0.136, 0.016, 0.082, 0.08, -0.12, 0, s * 0.12)
      b.box(ORANGE, s * 0.18, 0.175, 0.15, 0.008, 0.024, 0.034)
      // Swept booster winglets with gold tips (chase-camera silhouette).
      b.box(GRAPH, s * 0.21, 0.245, 0.165, 0.16, 0.013, 0.07, -0.12, -s * 0.4, s * 0.06)
      b.box(GOLD, s * 0.278, 0.255, 0.142, 0.045, 0.015, 0.05, -0.12, -s * 0.4, s * 0.06)
    }
    b.box(GRAPH, 0, 0.108, 0.132, 0.17, 0.036, 0.058)
    b.box(GOLD, 0, 0.108, 0.164, 0.1, 0.014, 0.012)
    b.box(ORANGE, 0, 0.108, 0.174, 0.045, 0.01, 0.008)
    q.addBatch(b)
    const gb = glow(J.CHEST)
    for (const s of [-1, 1]) {
      gb.rod(0x1b5f6a, [s * 0.105, 0.228, 0.244], [s * 0.1055, 0.228, 0.247], 0.019, 0.015, 14)
      gb.rod(0x63ccd8, [s * 0.1055, 0.228, 0.247], [s * 0.1055, 0.228, 0.249], 0.007, 0.006, 12)
      gb.box(PLASMA, s * 0.078, 0.318, -0.094, 0.018, 0.008, 0.01, 0.35)
    }
    gb.box(0x1b5f6a, 0, 0.176, 0.206, 0.01, 0.064, 0.008)
  }

  // ---- Head / sleek gold-masked helmet ------------------------------------
  {
    const q = P(J.HEAD)
    loftY(
      q,
      R_ARMOR,
      [
        [0.0, 0.05, 0.058, 0, 0.012],
        [0.028, 0.078, 0.09, 0, 0.009],
        [0.068, 0.094, 0.104, 0, 0.008],
        [0.112, 0.102, 0.112, 0, 0.008],
        [0.156, 0.1, 0.112, 0, 0.009],
        [0.195, 0.088, 0.102, 0, 0.012],
        [0.225, 0.056, 0.07, 0, 0.014],
        [0.24, 0.02, 0.026, 0, 0.016],
      ],
      20,
    )
    faceMask(q)
    const b = new Batch()
    // Angled brow plates with a centre notch, forehead crest, nose wedge.
    for (const s of [-1, 1])
      b.box(GOLD, s * 0.046, 0.176, -0.09, 0.078, 0.016, 0.022, -0.18, s * 0.22, -s * 0.14)
    b.box(GOLD, 0, 0.207, -0.08, 0.026, 0.03, 0.022, -0.45)
    b.box(GOLD, 0, 0.118, -0.102, 0.02, 0.04, 0.014, -0.1)
    b.ball(GRAPHITE, 0, 0.134, -0.035, 0.09, 0.032, 0.055, 10)
    for (const s of [-1, 1]) {
      // Temple hinge and swept-back gold ear fins.
      b.ball(GRAPH, s * 0.096, 0.13, 0.01, 0.02, 0.048, 0.052, 10)
      b.box(GOLD, s * 0.106, 0.152, 0.034, 0.014, 0.05, 0.088, -0.28, 0, s * 0.08)
      b.box(TEAL, s * 0.108, 0.118, 0.022, 0.016, 0.034, 0.054, 0.05)
      b.ball(STEEL, s * 0.088, 0.083, -0.01, 0.02, 0.033, 0.038, 10)
    }
    // Single recessed chin vent + side jaw vents (no bright bar).
    b.box(GRAPHITE, 0, 0.056, -0.094, 0.04, 0.01, 0.01, 0.22)
    for (const s of [-1, 1]) b.box(GRAPH, s * 0.052, 0.062, -0.088, 0.018, 0.008, 0.01, 0.15, 0, s * 0.3)
    // Crown stripe, rear fin and neck seal.
    b.box(GOLD, 0, 0.23, 0.03, 0.024, 0.018, 0.12, -0.32)
    b.box(TEAL, 0, 0.196, 0.086, 0.038, 0.05, 0.08, -0.55)
    b.box(GOLD, 0, 0.14, 0.112, 0.032, 0.075, 0.018, 0.1)
    b.ball(GRAPHITE, 0, -0.012, 0.006, 0.06, 0.03, 0.058, 12)
    b.rod(GOLD, [0, -0.022, 0.008], [0, 0.0, 0.008], 0.058, 0.061, 14)
    q.addBatch(b)
    const gb = glow(J.HEAD)
    for (const s of [-1, 1]) {
      gb.box(PLASMA, s * 0.047, 0.136, -0.103, 0.044, 0.011, 0.007, 0, 0, s * 0.24)
      gb.box(0xd8fdff, s * 0.047, 0.136, -0.105, 0.03, 0.005, 0.004, 0, 0, s * 0.24)
    }
  }

  // ---- Arms --------------------------------------------------------------
  for (const s of [-1, 1]) {
    const L = s < 0
    // Pauldron / shoulder joint.
    const sq = P(L ? J.SHOULDER_L : J.SHOULDER_R)
    const cx = s * 0.024
    const cz = 0.005
    loftY(
      sq,
      R_ARMOR,
      [
        [-0.095, 0.056, 0.07, cx, cz],
        [-0.058, 0.086, 0.1, cx, cz],
        [-0.008, 0.106, 0.124, cx, cz],
        [0.045, 0.108, 0.126, cx, cz],
        [0.095, 0.088, 0.106, cx, cz],
        [0.128, 0.052, 0.068, cx, cz],
        [0.146, 0.018, 0.026, cx, cz],
      ],
      16,
    )
    {
      const b = new Batch()
      b.ball(GOLD, cx + s * 0.02, 0.118, cz, 0.068, 0.032, 0.092, 12)
      b.ball(TEAL, s * 0.086, 0.022, cz, 0.04, 0.078, 0.088, 10)
      b.box(ORANGE, s * 0.132, 0.02, cz, 0.008, 0.03, 0.014)
      // Rear lamellar fin breaking the pauldron dome silhouette.
      b.box(TEAL, s * 0.1, 0.1, 0.07, 0.028, 0.085, 0.05, -0.45, 0, s * 0.15)
      b.box(GOLD, s * 0.115, 0.135, 0.085, 0.02, 0.04, 0.035, -0.45, 0, s * 0.15)
      b.rod(GOLD, [cx, -0.096, cz], [cx, -0.076, cz], 0.088, 0.098, 16)
      b.ball(GRAPHITE, 0, -0.03, 0, 0.058, 0.058, 0.058, 10)
      b.rod(GRAPH, [s * 0.076, -0.06, 0.052], [s * 0.086, -0.096, 0.06], 0.032, 0.04, 10)
      b.rod(STEEL, [s * 0.084, -0.091, 0.058], [s * 0.088, -0.104, 0.062], 0.042, 0.037, 10)
      sq.addBatch(b)
    }
    // Upper arm.
    const uq = P(L ? J.UPPER_L : J.UPPER_R)
    loftY(
      uq,
      R_ARMOR,
      [
        [-0.3, 0.042, 0.044, 0, 0],
        [-0.25, 0.05, 0.054, 0, 0],
        [-0.16, 0.062, 0.064, 0, 0],
        [-0.06, 0.068, 0.07, 0, 0],
        [0.01, 0.058, 0.06, 0, 0],
      ],
      12,
    )
    {
      const b = new Batch()
      b.ball(GRAPHITE, 0, -0.292, 0, 0.046, 0.048, 0.048, 10)
      b.ball(GRAPHITE, 0, 0.0, 0, 0.056, 0.056, 0.056, 10)
      b.ball(TEAL, s * 0.034, -0.145, 0.002, 0.032, 0.082, 0.058, 9)
      b.ball(GOLD, s * 0.05, -0.17, -0.006, 0.018, 0.07, 0.042, 10)
      b.rod(GOLD, [0, -0.105, 0], [0, -0.082, 0], 0.066, 0.069, 12)
      b.box(GRAPH, 0, -0.15, 0.056, 0.04, 0.085, 0.018)
      uq.addBatch(b)
    }
    // Forearm / gauntlet.
    const fq = P(L ? J.FOREARM_L : J.FOREARM_R)
    loftY(
      fq,
      R_ARMOR,
      [
        [-0.26, 0.046, 0.048, 0, 0],
        [-0.22, 0.062, 0.064, 0, 0.004],
        [-0.15, 0.078, 0.082, 0, 0.006],
        [-0.075, 0.074, 0.078, 0, 0.004],
        [-0.012, 0.06, 0.062, 0, 0],
        [0.018, 0.042, 0.044, 0, 0],
      ],
      14,
    )
    {
      const b = new Batch()
      b.ball(GRAPHITE, 0, 0.0, 0, 0.048, 0.048, 0.048, 10)
      b.ball(GOLD, s * 0.055, -0.145, -0.006, 0.034, 0.105, 0.058, 12)
      b.box(TEAL, 0, -0.15, -0.076, 0.055, 0.11, 0.024, 0.04)
      b.rod(GOLD, [0, -0.246, 0], [0, -0.222, 0], 0.054, 0.062, 12)
      b.box(GRAPH, s * 0.032, -0.13, 0.06, 0.036, 0.08, 0.022)
      b.box(GOLD, 0, -0.02, -0.058, 0.044, 0.04, 0.02, 0.1)
      b.box(GOLD, 0, -0.14, 0.082, 0.03, 0.11, 0.016, 0.06)
      fq.addBatch(b)
      const gb = glow(L ? J.FOREARM_L : J.FOREARM_R)
      gb.box(PLASMA, s * 0.093, -0.16, -0.004, 0.008, 0.09, 0.012)
      gb.ball(PLASMA, 0, -0.062, 0.082, 0.019, 0.019, 0.008, 10)
      gb.ball(0xd8fdff, 0, -0.062, 0.088, 0.009, 0.009, 0.005, 8)
    }
    // Hand.
    const hq = P(L ? J.HAND_L : J.HAND_R)
    {
      const b = new Batch()
      b.ball(GRAPHITE, 0, -0.044, 0, 0.038, 0.05, 0.046, 10)
      b.box(TEAL, 0, -0.045, -0.032, 0.062, 0.058, 0.022, 0.08)
      b.box(GOLD, 0, -0.056, -0.043, 0.056, 0.034, 0.014, 0.08)
      b.rod(GRAPH, [0, -0.02, 0.006], [0, -0.052, 0.03], 0.034, 0.04, 10)
      for (let k = 0; k < 4; k++) {
        const x = (k - 1.5) * 0.0175
        b.box(GRAPHITE, x, -0.113, -0.01, 0.015, 0.052, 0.028, 0.3)
        b.box(TEAL, x, -0.09, -0.028, 0.014, 0.02, 0.016, 0.2)
      }
      b.box(GRAPHITE, -s * 0.044, -0.058, -0.014, 0.021, 0.048, 0.026, 0.3, 0, -s * 0.45)
      b.box(GOLD, -s * 0.054, -0.09, -0.026, 0.016, 0.026, 0.02, 0.45, 0, -s * 0.45)
      hq.addBatch(b)
    }
  }

  // ---- Legs --------------------------------------------------------------
  for (const s of [-1, 1]) {
    const L = s < 0
    // Thigh.
    const tq = P(L ? J.THIGH_L : J.THIGH_R)
    loftY(
      tq,
      R_ARMOR,
      [
        [-0.445, 0.05, 0.054, 0, 0],
        [-0.38, 0.062, 0.068, 0, 0],
        [-0.27, 0.082, 0.09, 0, 0.004],
        [-0.165, 0.094, 0.102, 0, 0.006],
        [-0.075, 0.098, 0.108, 0, 0.004],
        [0.0, 0.08, 0.09, 0, 0],
        [0.04, 0.046, 0.05, 0, 0],
      ],
      14,
    )
    {
      const b = new Batch()
      b.ball(TEAL, 0, -0.16, -0.06, 0.074, 0.15, 0.044, 12)
      b.ball(BRONZE, s * 0.078, -0.15, -0.002, 0.028, 0.115, 0.062, 12)
      b.box(GOLD, 0, -0.12, -0.112, 0.07, 0.014, 0.012, 0.08)
      b.ball(GRAPHITE, 0, -0.438, 0, 0.06, 0.06, 0.064, 10)
      b.ball(GOLD, 0, -0.434, -0.058, 0.05, 0.05, 0.018, 10)
      b.rod(GRAPH, [0, -0.02, 0], [0, 0.045, 0], 0.066, 0.07, 12)
      b.rod(GOLD, [0, 0.0, 0], [0, 0.024, 0], 0.082, 0.086, 12)
      b.box(GRAPH, 0, -0.3, 0.088, 0.05, 0.09, 0.018)
      tq.addBatch(b)
    }
    // Shin / greave.
    const sq = P(L ? J.SHIN_L : J.SHIN_R)
    loftY(
      sq,
      R_ARMOR,
      [
        [-0.402, 0.042, 0.048, 0, 0],
        [-0.34, 0.05, 0.06, 0, 0.004],
        [-0.235, 0.066, 0.08, 0, 0.008],
        [-0.12, 0.082, 0.098, 0, 0.008],
        [-0.035, 0.074, 0.086, 0, 0.004],
        [0.02, 0.046, 0.05, 0, 0],
      ],
      14,
    )
    {
      const b = new Batch()
      b.ball(TEAL, 0, -0.18, -0.062, 0.052, 0.155, 0.04, 12)
      b.ball(BRONZE, s * 0.06, -0.18, 0.006, 0.022, 0.105, 0.055, 10)
      b.ball(GRAPH, 0, -0.2, 0.066, 0.05, 0.12, 0.036, 10)
      b.ball(GRAPHITE, 0, -0.398, 0, 0.046, 0.048, 0.05, 10)
      b.rod(GOLD, [0, -0.4, 0], [0, -0.368, 0], 0.052, 0.062, 12)
      b.rod(GRAPH, [0, -0.04, 0], [0, -0.008, 0], 0.075, 0.069, 12)
      b.rod(GOLD, [0, -0.018, 0], [0, -0.006, 0], 0.073, 0.067, 12)
      sq.addBatch(b)
      const gb = glow(L ? J.SHIN_L : J.SHIN_R)
      gb.box(PLASMA, s * 0.03, -0.17, -0.096, 0.008, 0.08, 0.008)
    }
    // Boot.
    const bq = P(L ? J.FOOT_L : J.FOOT_R)
    {
      const b = new Batch()
      b.rod(TEAL, [0, 0.008, 0], [0, 0.036, 0], 0.058, 0.05, 12)
      b.ball(TEAL, 0, -0.018, -0.022, 0.058, 0.048, 0.088, 12)
      b.ball(GOLD, 0, -0.034, -0.108, 0.052, 0.032, 0.062, 12)
      b.ball(GOLD, 0, -0.034, 0.042, 0.05, 0.04, 0.048, 10)
      b.ball(GRAPHITE, 0, -0.036, 0.054, 0.048, 0.036, 0.04, 10)
      b.box(GRAPHITE, 0, -0.062, -0.04, 0.108, 0.024, 0.25)
      b.ball(GRAPHITE, 0, -0.056, -0.04, 0.057, 0.018, 0.128, 10)
      b.rod(GRAPH, [0, -0.06, -0.015], [0, -0.074, -0.015], 0.048, 0.054, 12)
      b.rod(STEEL, [0, -0.071, -0.015], [0, -0.076, -0.015], 0.056, 0.05, 12)
      b.box(BRONZE, 0, -0.008, -0.035, 0.074, 0.014, 0.028, 0.22)
      b.box(BRONZE, 0, -0.01, 0.064, 0.03, 0.045, 0.028, 0.35)
      b.box(GRAPH, 0, -0.045, 0.075, 0.03, 0.07, 0.05, -0.3)
      bq.addBatch(b)
    }
  }

  return {
    joints: parts.map((p) => p.build()),
    core: coreGeometry(),
    caps: nozzleCapsGeometry(),
    visor: visorGeometry(),
    glows: [...glowBatches].map(([joint, b]) => ({ joint, geometry: b.finish() })),
  }
}

// --- SuitModel -------------------------------------------------------------

// Metallic clearcoat for the Halcyon armour: shares the sky's sun, noise and
// gold mode with the aircraft finish, with a stronger environment reflection,
// Fresnel sheen and sharp sun glints for painted metal and brushed gold.
function suitCoat(map: T.Texture, sky: Sky) {
  const material = new T.MeshPhongMaterial({ map, shininess: 96, specular: 0x5a6a72, side: T.FrontSide })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sky.uniforms)
    shader.fragmentShader =
      'uniform vec3 uSun;uniform float uGold;uniform sampler2D uNoise;\n' + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 N=inverseTransformDirection(normal,viewMatrix);
      vec3 V=inverseTransformDirection(normalize(vViewPosition),viewMatrix);
      vec3 R=reflect(-V,N);
      float fres=pow(1.-clamp(dot(N,V),0.,1.),4.2);
      vec3 dome=mix(vec3(.58,.72,.8),vec3(.052,.15,.33),smoothstep(.02,1.,R.y));
      dome=mix(dome,vec3(.86,.52,.27),uGold*(1.-smoothstep(.08,.7,R.y)));
      vec3 env=mix(vec3(.012,.05,.055),dome,smoothstep(-.12,.08,R.y));
      vec2 st=R.xz/max(abs(R.y),.15)*.421;
      vec4 cloud=texture2D(uNoise,st);
      float cover=.7*cloud.b+.30*cloud.g;
      env=mix(env,vec3(.86,.83,.75),smoothstep(.48,.65,cover)*smoothstep(.01,.21,R.y)*.85);
      float line=1.-smoothstep(.005,.055,abs(R.y-.035));
      env+=vec3(.21,.215,.22)*line;
      vec3 glint=mix(vec3(1.,.93,.79),vec3(1.,.67,.29),uGold);
      float s=clamp(dot(R,uSun),0.,1.);
      // Scale reflections by surface brightness so graphite joints stay matte
      // while gold keeps its rich glints (no tone mapping in this pipeline).
      float lum=clamp(dot(diffuseColor.rgb,vec3(.299,.587,.114))*1.6,0.,1.);
      float envK=.3+.7*lum;
      outgoingLight=mix(outgoingLight*.92,env,(.06+.42*fres)*envK);
      outgoingLight+=glint*(.95*pow(s,210.)+.065*pow(s,28.))*envK;
      outgoingLight+=vec3(.07,.24,.28)*fres*(.35+.65*clamp(N.y*.5+.5,0.,1.))*envK;
      #include <opaque_fragment>
    `,
    )
  }
  return material
}

const SUIT_SOLE_OFFSET = 0.97

export class SuitModel {
  readonly root = new T.Group()
  private rig = new T.Group()
  private anim = new SuitAnimator()
  private fx: SuitFx
  private world: World
  private joints: T.Object3D[] = []
  private sockets: T.Object3D[] = []
  private bodyMeshes: T.Mesh[] = []
  private bodyHigh: T.MeshPhongMaterial
  private bodyLow: T.ShaderMaterial
  private glowMat: T.MeshBasicMaterial
  private coreMat: T.MeshBasicMaterial
  private economy = false
  // W1 wing variant: deployable back wings on the chest joint (hidden on H1).
  private wingVariant = false
  private wingVis = 0
  private wingPivotL: T.Group | null = null
  private wingPivotR: T.Group | null = null
  private power = new Float32Array(10)
  private menuPower = new Float32Array(10)
  private lastTime = -1
  private lastMode = ''
  private lastCrash = ''
  private hasLastPos = false
  private lastPx = 0
  private lastPz = 0
  // Scratch.
  private rootPos = new T.Vector3()
  private rootQuat = new T.Quaternion()
  private tmpV = new T.Vector3()
  private tmpV2 = new T.Vector3()
  private tmpQ = new T.Quaternion()
  private slopeQ = new T.Quaternion()
  private yawQ = new T.Quaternion()
  private pole = new T.Vector3()
  private fkQ = new T.Quaternion()
  private outQ = new T.Quaternion()
  private ik: LegIKResult = { thigh: new T.Quaternion(), shin: new T.Quaternion(), foot: new T.Quaternion() }

  constructor(sky: Sky, world: World) {
    this.world = world
    this.root.name = 'halcyon-h1'
    this.rig.name = 'rig'
    this.root.add(this.rig)

    const atlas = canvasMap(AW, AH, drawAtlas)
    const bodyHigh = suitCoat(atlas, sky)
    bodyHigh.vertexColors = true
    this.bodyHigh = bodyHigh
    this.bodyLow = economyCoat(bodyHigh, sky)

    this.buildRig()
    const geos = buildSuitGeometry()
    for (let i = 0; i < N_JOINTS; i++) {
      const g = geos.joints[i]
      if (!g) continue
      const mesh = new T.Mesh(g, bodyHigh)
      mesh.castShadow = true
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      this.bodyMeshes.push(mesh)
      this.joints[i].add(mesh)
    }
    // Emissive glow layer (reactor, eyes, back nozzles, gauntlet and shin
    // strips). Additive basic material, excluded from economy swaps.
    const coreMat = new T.MeshBasicMaterial({ color: 0xffffff, vertexColors: true })
    this.coreMat = coreMat
    const glowMat = new T.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
    })
    this.glowMat = glowMat
    const core = new T.Mesh(geos.core, coreMat)
    core.position.set(0, 0.205, -0.171)
    core.frustumCulled = false
    core.castShadow = false
    core.receiveShadow = false
    core.renderOrder = 5
    this.joints[J.CHEST].add(core)
    const caps = new T.Mesh(geos.caps, coreMat)
    caps.frustumCulled = false
    caps.castShadow = false
    caps.receiveShadow = false
    this.joints[J.CHEST].add(caps)
    for (const g of geos.glows) {
      const mesh = new T.Mesh(g.geometry, glowMat)
      mesh.frustumCulled = false
      mesh.castShadow = false
      mesh.receiveShadow = false
      mesh.renderOrder = 5
      this.joints[g.joint].add(mesh)
    }
    // W1 deployable wings: swept panels on pivots at the backpack hardpoints,
    // folded along the pack on the H1 (hidden) and swung out in flight on W1.
    const tipMat = new T.MeshBasicMaterial({ color: 0x63ccd8 })
    for (const s of [-1, 1]) {
      const bits = new Batch()
      bits.ball(GRAPH, s * 0.03, 0, 0, 0.1, 0.055, 0.11, 10)
      bits.box(TEAL, s * 0.64, 0, 0.04, 1.08, 0.016, 0.36, 0, -s * 0.16, 0)
      bits.box(TEAL, s * 1.28, 0.012, 0.16, 0.58, 0.014, 0.27, 0, -s * 0.24, 0)
      bits.box(GOLD, s * 0.64, 0.005, -0.12, 1.08, 0.02, 0.05, 0, -s * 0.16, 0)
      bits.box(GOLD, s * 1.52, 0.012, 0.24, 0.18, 0.018, 0.22, 0, -s * 0.24, 0)
      bits.rod(GRAPH, [s * 0.02, 0, 0], [s * 1.2, 0.005, 0.16], 0.02, 0.014, 7)
      const part = new Part()
      part.addBatch(bits)
      const geo = part.build()
      const pivot = new T.Group()
      pivot.position.set(s * 0.15, 0.26, 0.16)
      pivot.visible = false
      if (geo) {
        const mesh = new T.Mesh(geo, bodyHigh)
        mesh.castShadow = true
        mesh.receiveShadow = true
        mesh.frustumCulled = false
        this.bodyMeshes.push(mesh)
        pivot.add(mesh)
      }
      const tip = new T.Mesh(new T.BoxGeometry(0.09, 0.02, 0.09), tipMat)
      tip.position.set(s * 1.54, 0.02, 0.25)
      tip.rotation.y = -s * 0.24
      tip.frustumCulled = false
      pivot.add(tip)
      this.joints[J.CHEST].add(pivot)
      if (s < 0) this.wingPivotL = pivot
      else this.wingPivotR = pivot
    }
    // Wrap-around obsidian visor glass over a dark inner backing so the face
    // reads as a sleek black visor rather than gold showing through the tint.
    const visorBack = new T.Mesh(geos.visor, new T.MeshBasicMaterial({ color: 0x02080b }))
    // Compensate the scale-about-origin drop so backing centres on the glass.
    visorBack.position.set(0, 0.008, 0.004)
    visorBack.scale.set(0.985, 0.97, 0.985)
    visorBack.frustumCulled = false
    this.joints[J.HEAD].add(visorBack)
    const visor = new T.Mesh(geos.visor, visorGlass(sky))
    visor.frustumCulled = false
    visor.castShadow = false
    visor.receiveShadow = false
    visor.renderOrder = 3
    this.joints[J.HEAD].add(visor)
    // Thruster sockets in SuitTelemetry.thruster order.
    this.buildSockets()
    this.fx = new SuitFx(sky, world)
    // World-space effects live directly in the scene (absolute coordinates);
    // only the body-local transonic collar rides along with the suit root.
    this.root.add(this.fx.local)
    this.reset()
    this.root.updateMatrixWorld(true)
  }
  // Scene-level overlay group for world-space plumes, trails and cues.
  get overlay() {
    return this.fx.world
  }

  // Wing-suit variant toggle (called by the view with the selected craft).
  setVariant(wing: boolean) {
    if (wing === this.wingVariant) return
    this.wingVariant = wing
    this.anim.wing = wing
    if (this.wingPivotL) this.wingPivotL.visible = wing
    if (this.wingPivotR) this.wingPivotR.visible = wing
    if (!wing) this.wingVis = 0
  }

  private buildRig() {
    const mk = (i: number, name: string, parent: T.Object3D, x: number, y: number, z: number) => {
      const o = new T.Object3D()
      o.name = name
      o.position.set(x, y, z)
      parent.add(o)
      this.joints[i] = o
      return o
    }
    const hips = mk(J.HIPS, 'hips', this.rig, 0, 0, 0)
    const spine = mk(J.SPINE, 'spine', hips, 0, 0.12, 0.005)
    const chest = mk(J.CHEST, 'chest', spine, 0, 0.15, -0.005)
    const neck = mk(J.NECK, 'neck', chest, 0, 0.345, 0.01)
    mk(J.HEAD, 'head', neck, 0, 0.075, 0)
    for (const s of [-1, 1] as const) {
      const L = s < 0
      const sh = mk(
        L ? J.SHOULDER_L : J.SHOULDER_R,
        L ? 'shoulderL' : 'shoulderR',
        chest,
        s * 0.225,
        0.23,
        0.005,
      )
      const ua = mk(L ? J.UPPER_L : J.UPPER_R, L ? 'upperArmL' : 'upperArmR', sh, s * -0.01, -0.015, 0)
      const fa = mk(L ? J.FOREARM_L : J.FOREARM_R, L ? 'forearmL' : 'forearmR', ua, 0, -0.29, 0)
      mk(L ? J.HAND_L : J.HAND_R, L ? 'handL' : 'handR', fa, 0, -0.26, 0)
    }
    for (const s of [-1, 1] as const) {
      const L = s < 0
      const th = mk(L ? J.THIGH_L : J.THIGH_R, L ? 'thighL' : 'thighR', hips, s * 0.1, -0.055, 0)
      const sh = mk(L ? J.SHIN_L : J.SHIN_R, L ? 'shinL' : 'shinR', th, 0, -0.44, 0)
      mk(L ? J.FOOT_L : J.FOOT_R, L ? 'footL' : 'footR', sh, 0, -0.4, 0)
    }
  }

  private buildSockets() {
    const S = (
      name: string,
      parent: T.Object3D,
      x: number,
      y: number,
      z: number,
      dx: number,
      dy: number,
      dz: number,
    ) => {
      const o = new T.Object3D()
      o.name = name
      o.position.set(x, y, z)
      this.tmpV.set(dx, dy, dz).normalize()
      o.quaternion.setFromUnitVectors(Z_AXIS, this.tmpV)
      parent.add(o)
      return o
    }
    const j = this.joints
    this.sockets = [
      S('soleL', j[J.FOOT_L], 0, -0.076, -0.015, 0, -1, 0),
      S('soleR', j[J.FOOT_R], 0, -0.076, -0.015, 0, -1, 0),
      S('palmL', j[J.HAND_L], 0, -0.062, 0.044, 0, -0.8, 0.6),
      S('palmR', j[J.HAND_R], 0, -0.062, 0.044, 0, -0.8, 0.6),
      S('backL', j[J.CHEST], -0.106, 0.228, 0.248, -0.1, 0, 1),
      S('backR', j[J.CHEST], 0.106, 0.228, 0.248, 0.1, 0, 1),
      S('shoulderL', j[J.SHOULDER_L], -0.088, -0.104, 0.062, -0.35, -0.94, 0),
      S('shoulderR', j[J.SHOULDER_R], 0.088, -0.104, 0.062, 0.35, -0.94, 0),
      S('hipL', j[J.HIPS], -0.171, -0.023, 0.124, -0.6, -0.04, 0.8),
      S('hipR', j[J.HIPS], 0.171, -0.023, 0.124, 0.6, -0.04, 0.8),
    ]
  }

  // Pre-compile all VFX shaders (called once at start-up by the view).
  warm(renderer: T.WebGLRenderer, scene: T.Object3D, camera: T.Camera) {
    this.fx.warm(renderer, scene, camera)
  }

  // Flight restart / crash: clear pose momentum, springs and VFX pools.
  reset() {
    this.anim.reset()
    if (this.fx) this.fx.reset()
    this.lastTime = -1
    this.lastMode = ''
    this.lastCrash = ''
    this.hasLastPos = false
  }

  private fillMenuPower(time: number) {
    const p = this.menuPower
    p[0] = 0.34 + 0.05 * Math.sin(time * 2.3)
    p[1] = 0.34 + 0.05 * Math.sin(time * 2.3 + 1.1)
    p[2] = 0.2 + 0.03 * Math.sin(time * 1.9 + 0.5)
    p[3] = 0.2 + 0.03 * Math.sin(time * 1.9 + 1.9)
    p[4] = 0.08 + 0.03 * Math.sin(time * 1.4 + 2.2)
    p[5] = 0.08 + 0.03 * Math.sin(time * 1.4 + 3.3)
    p[6] = 0.07 + 0.02 * Math.sin(time * 2.1 + 0.9)
    p[7] = 0.07 + 0.02 * Math.sin(time * 2.1 + 2.0)
    p[8] = 0.05 + 0.02 * Math.sin(time * 1.8 + 1.4)
    p[9] = 0.05 + 0.02 * Math.sin(time * 1.8 + 2.6)
  }

  // IMPORTANT: the view must have placed `root.position` / `root.quaternion`
  // (or menu rotation) for the current frame before calling update(); poses,
  // leg IK and VFX sockets are all derived from that root transform.
  update(f: SuitFlight, dt: number, time: number, menu: boolean, detail: number) {
    const adt = Math.min(Math.max(dt, 0), 0.05)
    this.root.updateMatrixWorld(true)
    this.rootPos.setFromMatrixPosition(this.root.matrixWorld)
    this.rootQuat.setFromRotationMatrix(this.root.matrixWorld)

    // Restart / crash / teleport detection.
    if (!menu) {
      const restart = this.lastMode === '' || f.mode !== this.lastMode || f.time + 1e-5 < this.lastTime
      if (restart) this.reset()
      else if (f.crash && !this.lastCrash) {
        this.anim.resetSprings()
        this.fx.reset()
      }
      this.lastMode = f.mode
      this.lastTime = f.time
      this.lastCrash = f.crash
    } else if (this.lastMode !== '') {
      this.reset()
    }

    const px = this.rootPos.x
    const py = this.rootPos.y
    const pz = this.rootPos.z
    if (!menu) {
      if (this.hasLastPos) {
        const dx = px - this.lastPx
        const dz = pz - this.lastPz
        // Course retry / relaunch / world wrap (well above a supersonic frame
        // step, even at low frame rates): drop stale trails & spring load.
        if (dx * dx + dz * dz > 14400) {
          this.anim.resetSprings()
          this.fx.reset()
        }
      }
      this.hasLastPos = true
      this.lastPx = px
      this.lastPz = pz
    }
    const rawH = this.world.height(px, pz)
    const water = rawH <= 0.05
    const groundY = Math.max(0, rawH)
    const clearance = Math.max(0, py - groundY - SUIT_SOLE_OFFSET)
    const grounded = !menu && (f.ground || f.landed || (clearance < 0.06 && f.speed < 1.5))

    if (menu) {
      this.anim.updateMenu(dt, time)
      this.fillMenuPower(time)
    } else {
      this.anim.update(f, adt, time, clearance, grounded)
      const src = f.suit.thruster
      for (let i = 0; i < 10; i++) this.power[i] = i < src.length ? clamp(src[i], 0, 1) : 0
      // Braking blast cue: while the arms-forward pose is up, guarantee palm
      // repulsors fire (the pose-independent allocator may be using backs/hips
      // prone). Glide dims every plume — thrusters really are off.
      const bw = this.anim.brakeW
      if (bw > 0.01) {
        const g = clamp(0.85 * bw, 0, 1)
        this.power[2] = clamp(Math.max(this.power[2], g), 0, 1)
        this.power[3] = clamp(Math.max(this.power[3], g), 0, 1)
      }
      const gw = this.anim.glideW
      if (gw > 0.01) {
        const k = 1 - 0.6 * gw
        for (let i = 0; i < 10; i++) this.power[i] *= k
      }
    }

    // Apply rig offset and joint rotations.
    this.rig.position.set(0, this.anim.rigY, 0)
    const qa = this.anim.q
    for (let i = 0; i < N_JOINTS; i++)
      this.joints[i].quaternion.set(qa[i * 4], qa[i * 4 + 1], qa[i * 4 + 2], qa[i * 4 + 3])
    this.root.updateMatrixWorld(true)

    // Two-bone leg IK to terrain when grounded / low and slow.
    const fade = menu ? 0 : this.anim.ikFade
    if (fade > 0.002) {
      this.applyLegIK(fade)
      this.root.updateMatrixWorld(true)
    }

    // Wing deploy: swing out with sim-reported deploy (menu hero pose = out),
    // fold back along the backpack when slow/braking/boosting.
    if (this.wingVariant) {
      const want = menu ? 1 : f.suit.wing
      this.wingVis = damp(this.wingVis, want, 5, adt)
      const t = this.wingVis
      if (this.wingPivotL) this.wingPivotL.rotation.set(0, 1.05 * (1 - t), -(0.1 * t - 0.5 * (1 - t)))
      if (this.wingPivotR) this.wingPivotR.rotation.set(0, -1.05 * (1 - t), 0.1 * t - 0.5 * (1 - t))
    }

    // Economy material swap (opaque body meshes only; glass/glow untouched).
    const low = detail === 0
    if (low !== this.economy) {
      this.economy = low
      const mat = low ? this.bodyLow : this.bodyHigh
      for (const m of this.bodyMeshes) m.material = mat
    }

    // Reactor / eye / nozzle glow breathes gently and flares with Boost.
    const glow = menu
      ? 0.28 + 0.08 * Math.sin(time * 1.8)
      : clamp(f.suit.boost + f.suit.thrust * 0.22, 0, 1.5)
    const pulse = 0.93 + 0.07 * Math.sin(time * (3.1 + 2.4 * glow))
    this.glowMat.color.setRGB((0.82 + 0.12 * glow) * pulse, (0.9 + 0.06 * glow) * pulse, 0.96)
    this.coreMat.color.setRGB(
      Math.min(1.12, 0.96 * pulse + 0.14 * glow),
      Math.min(1.12, 0.99 * pulse + 0.08 * glow),
      Math.min(1.12, 1.0 + 0.06 * glow),
    )

    // VFX.
    this.fx.update(
      dt,
      time,
      detail,
      menu,
      this.sockets,
      menu ? this.menuPower : this.power,
      menu ? 0 : f.suit.boost,
      menu ? 0 : f.speed,
      menu ? 0 : f.suit.mach,
      this.rootPos,
      this.rootQuat,
      f.vel,
      groundY,
      menu ? 1e4 : clearance,
      water,
    )
  }

  private applyLegIK(fade: number) {
    const hips = this.joints[J.HIPS]
    // Soles align with the suit's heading and pitch with the slope underfoot.
    this.tmpV.set(0, 0, -1).applyQuaternion(this.rootQuat)
    const fwdX = this.tmpV.x,
      fwdZ = this.tmpV.z
    const heading = Math.atan2(-fwdX, -fwdZ)
    this.yawQ.setFromAxisAngle(UP_AXIS, heading)
    // Staged blend: thigh leads, shin follows, foot settles last so the boot
    // doesn't slide through the ground during the FK->IK transition.
    const fadeT = fade
    const fadeS = Math.pow(fade, 1.35)
    const fadeF = fade * fade * (3 - 2 * fade)
    const hipsInv = this.tmpQ.setFromRotationMatrix(hips.matrixWorld).invert()
    for (let li = 0; li < 2; li++) {
      const s = li === 0 ? -1 : 1
      const iT = s < 0 ? J.THIGH_L : J.THIGH_R
      const iS = s < 0 ? J.SHIN_L : J.SHIN_R
      const iF = s < 0 ? J.FOOT_L : J.FOOT_R
      const thigh = this.joints[iT]
      const shin = this.joints[iS]
      const foot = this.joints[iF]
      this.tmpV.set(s * 0.118, 0, 0.012).applyQuaternion(this.rootQuat)
      const wx = this.rootPos.x + this.tmpV.x
      const wz = this.rootPos.z + this.tmpV.z
      const gh = Math.max(0, this.world.height(wx, wz))
      // Slope pitch from toe/heel ground samples along the heading.
      const toeH = Math.max(0, this.world.height(wx + fwdX * 0.16, wz + fwdZ * 0.16))
      const heelH = Math.max(0, this.world.height(wx - fwdX * 0.12, wz - fwdZ * 0.12))
      const slopePitch = clamp(Math.atan2(toeH - heelH, 0.28), -0.35, 0.35)
      this.tmpV2.set(wx, gh + FOOT_SOLE, wz)
      hips.worldToLocal(this.tmpV2)
      this.pole.set(s * 0.16, 0.02, -1).normalize()
      // Desired foot orientation in hips space: yaw, then slope pitch about X.
      this.slopeQ.setFromAxisAngle(X_AXIS, slopePitch)
      const footHips = this.outQ.copy(hipsInv).multiply(this.yawQ).multiply(this.slopeQ)
      solveLegIK(thigh.position, this.tmpV2, this.pole, footHips, this.ik)
      const q = this.anim.q
      let o = iT * 4
      this.fkQ.set(q[o], q[o + 1], q[o + 2], q[o + 3])
      this.outQ.slerpQuaternions(this.fkQ, this.ik.thigh, fadeT)
      thigh.quaternion.copy(this.outQ)
      o = iS * 4
      this.fkQ.set(q[o], q[o + 1], q[o + 2], q[o + 3])
      this.outQ.slerpQuaternions(this.fkQ, this.ik.shin, fadeS)
      shin.quaternion.copy(this.outQ)
      o = iF * 4
      this.fkQ.set(q[o], q[o + 1], q[o + 2], q[o + 3])
      this.outQ.slerpQuaternions(this.fkQ, this.ik.foot, fadeF)
      foot.quaternion.copy(this.outQ)
    }
  }
}
