import * as T from 'three'
import { Batch, canvasMap, patch } from './batch'
import { canopyGlass, economyCoat, finishCoat } from './aircraft'
import type { Sky } from './sky'
import type { World } from '../simulation/world'
import type { SuitFlight } from '../simulation/suit'
import { clamp, rng, TAU } from '../simulation/math'
import { J, N_JOINTS, SuitAnimator, FOOT_SOLE, solveLegIK, type LegIKResult } from './suitPose'
import { SuitFx } from './suitFx'

// Halcyon H1 — 1.9 m armoured humanoid. Root/body frame: origin at hip/CG,
// +Y up, forward -Z, +X right, metres. Soles at -0.97, crown at +0.93.
export const EYE = new T.Vector3(0, 0.805, -0.06)
export const SOLES_Y = -0.97

// Livery palette (original: teal/verdigris, bone, graphite, cyan glow, orange marks).
const TEAL = 0x1f6f6b
const GRAPHITE = 0x11171a
const GRAPH = 0x1c262a
const STEEL = 0x66777e
const BONE = 0xe7dcc3
const ORANGE = 0xe8742a
const DARK = 0x05090b

const Z_AXIS = new T.Vector3(0, 0, 1)
const UP_AXIS = new T.Vector3(0, 1, 0)

// --- Atlas -----------------------------------------------------------------

const AW = 1024
const AH = 512
type Rect = readonly [number, number, number, number]
const R_TEAL: Rect = [0, 0, 512, 384]
const R_BONE: Rect = [512, 0, 512, 192]
const R_NEUT: Rect = [512, 192, 512, 192]
// Unused bottom strip (y 384..512): dedicated chest nameplate and service-mark
// panels so the stencils appear once on the torso instead of repeating on every
// teal shell.
const R_TAG: Rect = [0, 384, 256, 128]
const R_MARK: Rect = [256, 384, 256, 128]
const PAD = 6

function atlasUv(rect: Rect, u: number, v: number): [number, number] {
  return [(rect[0] + PAD + u * (rect[2] - PAD * 2)) / AW, 1 - (rect[1] + PAD + v * (rect[3] - PAD * 2)) / AH]
}
const NEUT_UV: [number, number] = [(R_NEUT[0] + R_NEUT[2] * 0.5) / AW, 1 - (R_NEUT[1] + R_NEUT[3] * 0.5) / AH]

function drawAtlas(g: CanvasRenderingContext2D) {
  const rand = rng(47171)
  // --- Teal / verdigris armour panels -----------------------------------
  {
    const [x0, y0, w, h] = R_TEAL
    const gr = g.createLinearGradient(x0, y0, x0, y0 + h)
    gr.addColorStop(0, '#1c6763')
    gr.addColorStop(0.34, '#247c76')
    gr.addColorStop(0.68, '#1b6560')
    gr.addColorStop(1, '#14514d')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    // Patina clouds, kept away from the u seam edges.
    for (let i = 0; i < 110; i++) {
      const x = x0 + 34 + rand() * (w - 68)
      const y = y0 + rand() * h
      const r = 8 + rand() * 30
      g.fillStyle = (rand() > 0.5 ? 'rgba(70,156,144,' : 'rgba(9,52,52,') + (0.04 + rand() * 0.06) + ')'
      g.beginPath()
      g.ellipse(x, y, r * (0.6 + rand() * 0.8), r * (0.4 + rand() * 0.5), rand() * Math.PI, 0, TAU)
      g.fill()
    }
    for (let i = 0; i < 160; i++) {
      const x = x0 + 30 + rand() * (w - 80)
      const y = y0 + rand() * h
      g.strokeStyle = rand() > 0.5 ? 'rgba(150,214,205,0.06)' : 'rgba(6,36,36,0.08)'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + 10 + rand() * 40, y + (rand() - 0.5) * 5)
      g.stroke()
    }
    // Panel seams with rivets and a light catch.
    g.lineWidth = 2
    for (const x of [58, 148, 262, 388, 462]) {
      g.strokeStyle = 'rgba(5,32,32,0.55)'
      g.beginPath()
      g.moveTo(x0 + x, y0)
      g.lineTo(x0 + x + ((x % 3) - 1) * 4, y0 + h)
      g.stroke()
      g.strokeStyle = 'rgba(150,222,214,0.2)'
      g.beginPath()
      g.moveTo(x0 + x + 2, y0)
      g.lineTo(x0 + x + 2 + ((x % 3) - 1) * 4, y0 + h)
      g.stroke()
      g.fillStyle = 'rgba(4,22,22,0.55)'
      for (let y = 16; y < h; y += 26) {
        g.fillRect(x0 + x - 8, y0 + y, 2.6, 2.6)
        g.fillRect(x0 + x + 6, y0 + y, 2.6, 2.6)
      }
    }
    g.lineWidth = 1.6
    for (const y of [44, 116, 196, 276, 344]) {
      g.strokeStyle = 'rgba(5,32,32,0.5)'
      g.beginPath()
      g.moveTo(x0, y0 + y)
      g.lineTo(x0 + w, y0 + y + 1.5)
      g.stroke()
      g.strokeStyle = 'rgba(150,222,214,0.18)'
      g.beginPath()
      g.moveTo(x0, y0 + y + 2)
      g.lineTo(x0 + w, y0 + y + 3.5)
      g.stroke()
      g.fillStyle = 'rgba(4,22,22,0.5)'
      for (let x = 14; x < w; x += 30) {
        g.fillRect(x0 + x, y0 + y - 7, 2.4, 2.4)
        g.fillRect(x0 + x, y0 + y + 6, 2.4, 2.4)
      }
    }
    // Hairline orange service marks, chevrons and stencils.
    g.fillStyle = '#e8742a'
    g.fillRect(x0 + 24, y0 + 306, 150, 3.5)
    g.fillRect(x0 + 334, y0 + 62, 6, 92)
    g.fillRect(x0 + 100, y0 + 152, 96, 2.6)
    g.fillRect(x0 + 382, y0 + 246, 84, 2.6)
    g.strokeStyle = '#efe5ce'
    g.lineWidth = 5
    for (let i = 0; i < 3; i++) {
      const x = x0 + 372 + i * 16
      const y = y0 + 130
      g.beginPath()
      g.moveTo(x, y + 24)
      g.lineTo(x + 12, y)
      g.lineTo(x + 24, y + 24)
      g.stroke()
    }
    g.fillStyle = 'rgba(232,116,42,0.9)'
    for (let i = 0; i < 5; i++) g.fillRect(x0 + 206 + i * 10, y0 + 250, 4, 14)
    for (let i = 0; i < 60; i++) {
      const x = x0 + 26 + rand() * (w - 52)
      const y = y0 + rand() * h
      g.strokeStyle = 'rgba(214,238,233,0.12)'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + (rand() - 0.5) * 16, y + (rand() - 0.5) * 7)
      g.stroke()
    }
  }
  // --- Bone ceramic panels ----------------------------------------------
  {
    const [x0, y0, w, h] = R_BONE
    const gr = g.createLinearGradient(x0, y0, x0, y0 + h)
    gr.addColorStop(0, '#f2e9d5')
    gr.addColorStop(0.5, '#e7dcc3')
    gr.addColorStop(1, '#d5c8ac')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    for (let i = 0; i < 70; i++) {
      const x = x0 + 30 + rand() * (w - 60)
      const y = y0 + rand() * h
      g.fillStyle = rand() > 0.4 ? 'rgba(255,250,238,0.10)' : 'rgba(140,122,92,0.07)'
      g.beginPath()
      g.ellipse(x, y, 12 + rand() * 34, 5 + rand() * 16, rand() * Math.PI, 0, TAU)
      g.fill()
    }
    g.lineWidth = 1.5
    for (const x of [96, 236, 372]) {
      g.strokeStyle = 'rgba(96,82,60,0.32)'
      g.beginPath()
      g.moveTo(x0 + x, y0)
      g.lineTo(x0 + x + 4, y0 + h)
      g.stroke()
      g.strokeStyle = 'rgba(255,250,240,0.45)'
      g.beginPath()
      g.moveTo(x0 + x + 2, y0)
      g.lineTo(x0 + x + 6, y0 + h)
      g.stroke()
    }
    for (const y of [48, 144]) {
      g.strokeStyle = 'rgba(96,82,60,0.28)'
      g.beginPath()
      g.moveTo(x0, y0 + y)
      g.lineTo(x0 + w, y0 + y + 1)
      g.stroke()
    }
    g.fillStyle = 'rgba(74,62,46,0.42)'
    for (let x = 18; x < w; x += 28) {
      g.fillRect(x0 + x, y0 + 43, 2.2, 2.2)
      g.fillRect(x0 + x, y0 + 150, 2.2, 2.2)
    }
    g.fillStyle = '#e8742a'
    g.fillRect(x0, y0 + 160, w, 3)
    g.fillRect(x0 + 300, y0 + 26, 110, 3)
    g.fillStyle = 'rgba(64,54,42,0.7)'
    g.font = '700 24px Outfit, sans-serif'
    g.textAlign = 'left'
    g.fillText('H-01', x0 + 38, y0 + 92)
    g.font = '600 12px monospace'
    g.fillStyle = 'rgba(64,54,42,0.55)'
    g.fillText('CERAMIC LATTICE', x0 + 250, y0 + 82)
    g.fillText('NO STEP', x0 + 398, y0 + 122)
    for (let i = 0; i < 46; i++) {
      const x = x0 + 20 + rand() * (w - 40)
      const y = y0 + rand() * h
      g.strokeStyle = 'rgba(110,96,72,0.16)'
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + (rand() - 0.5) * 20, y + (rand() - 0.5) * 6)
      g.stroke()
    }
  }
  // --- Neutral weave for vertex-coloured undersuit / mechanical parts ---
  {
    const [x0, y0, w, h] = R_NEUT
    const gr = g.createLinearGradient(x0, y0, x0 + w, y0 + h)
    gr.addColorStop(0, '#f8f8f5')
    gr.addColorStop(0.5, '#efefec')
    gr.addColorStop(1, '#f5f5f2')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    g.lineWidth = 1
    for (let i = -h; i < w; i += 5) {
      g.strokeStyle = i % 10 === 0 ? 'rgba(120,132,134,0.07)' : 'rgba(255,255,255,0.18)'
      g.beginPath()
      g.moveTo(x0 + i, y0)
      g.lineTo(x0 + i + h, y0 + h)
      g.stroke()
    }
    for (let i = 0; i < w + h; i += 7) {
      g.strokeStyle = 'rgba(110,124,126,0.045)'
      g.beginPath()
      g.moveTo(x0 + Math.max(0, i - h), y0 + Math.min(h, i))
      g.lineTo(x0 + Math.min(w, i), y0 + Math.max(0, i - w))
      g.stroke()
    }
    for (let i = 0; i < 40; i++) {
      const x = x0 + rand() * w
      const y = y0 + rand() * h
      g.strokeStyle = 'rgba(100,112,114,0.12)'
      g.beginPath()
      g.moveTo(x, y)
      g.lineTo(x + (rand() - 0.5) * 34, y + (rand() - 0.5) * 10)
      g.stroke()
    }
  }
  // --- Chest nameplate (R_TAG): teal panel with the H1 / HALCYON stencil -----
  {
    const [x0, y0, w, h] = R_TAG
    const gr = g.createLinearGradient(x0, y0, x0, y0 + h)
    gr.addColorStop(0, '#1c6763')
    gr.addColorStop(1, '#15534f')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    g.strokeStyle = 'rgba(5,32,32,0.6)'
    g.lineWidth = 2
    g.strokeRect(x0 + 6, y0 + 6, w - 12, h - 12)
    g.strokeStyle = 'rgba(150,222,214,0.25)'
    g.lineWidth = 1
    g.strokeRect(x0 + 9, y0 + 9, w - 18, h - 18)
    g.fillStyle = 'rgba(236,228,206,0.88)'
    g.font = '700 44px Outfit, sans-serif'
    g.textAlign = 'left'
    g.fillText('H1', x0 + 24, y0 + 62)
    g.font = '600 19px Outfit, sans-serif'
    g.fillText('HALCYON', x0 + 24, y0 + 90)
    g.fillStyle = '#e8742a'
    g.fillRect(x0 + 24, y0 + 100, 120, 3)
    g.font = '500 10px monospace'
    g.fillStyle = 'rgba(236,228,206,0.6)'
    g.fillText('SERVICE PORT 07', x0 + 160, y0 + 60)
    g.fillText('LIFT VECTOR', x0 + 160, y0 + 76)
  }
  // --- Service-mark panel (R_MARK): chevrons, ticks and hazard stripes -------
  {
    const [x0, y0, w, h] = R_MARK
    const gr = g.createLinearGradient(x0, y0, x0, y0 + h)
    gr.addColorStop(0, '#1a615d')
    gr.addColorStop(1, '#124b48')
    g.fillStyle = gr
    g.fillRect(x0, y0, w, h)
    g.strokeStyle = '#efe5ce'
    g.lineWidth = 5
    for (let i = 0; i < 4; i++) {
      const x = x0 + 24 + i * 20
      g.beginPath()
      g.moveTo(x, y0 + 54)
      g.lineTo(x + 12, y0 + 28)
      g.lineTo(x + 24, y0 + 54)
      g.stroke()
    }
    g.fillStyle = '#e8742a'
    g.fillRect(x0 + 24, y0 + 74, 150, 4)
    for (let i = 0; i < 9; i++) g.fillRect(x0 + 24 + i * 18, y0 + 92, 8, 14)
    g.fillStyle = 'rgba(236,228,206,0.7)'
    g.font = '500 11px monospace'
    g.textAlign = 'left'
    g.fillText('NO STEP', x0 + 190, y0 + 36)
    g.fillText('HX-04', x0 + 190, y0 + 52)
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
function loftY(part: Part, rect: Rect, rings: number[][], cols: number) {
  const rows = rings.length - 1
  part.addPatch(
    rows,
    cols,
    rect,
    (i, j) => {
      const r = rings[i]
      const t = (j / cols) * TAU
      return [r[3] + r[1] * Math.sin(t), r[0], r[4] + r[2] * Math.cos(t), j / cols, i / rows]
    },
    false,
    true,
  )
}

function visorGeometry(): T.BufferGeometry {
  const pos: number[] = []
  const idx: number[] = []
  const ROWS = 4
  const COLS = 5
  for (const s of [-1, 1]) {
    const base = pos.length / 3
    for (let i = 0; i <= ROWS; i++)
      for (let j = 0; j <= COLS; j++) {
        const u = j / COLS
        const v = i / ROWS
        const yb = 0.062 + 0.022 * u
        const yt = 0.184 - 0.034 * u
        const y = yb + v * (yt - yb)
        const x = s * (0.006 + u * 0.1)
        const z = -0.121 + 0.064 * Math.pow(u, 1.6) - 0.008 * Math.sin(Math.PI * v)
        pos.push(x, y, z)
      }
    for (let i = 0; i < ROWS; i++)
      for (let j = 0; j < COLS; j++) {
        const a = base + i * (COLS + 1) + j
        const b = a + COLS + 1
        idx.push(a, a + 1, b, b, a + 1, b + 1)
      }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

// Engineered chest core: an octagonal cyan bezel around a recessed field with
// a bright vertical split bar and two dimmer flank bars (reads as a machined
// power cell rather than a plain white disc).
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
  add(new T.RingGeometry(0.033, 0.048, 8, 1), 0.42, 0.9, 0.98)
  add(new T.CircleGeometry(0.034, 8), 0.04, 0.14, 0.17)
  const bar = new T.PlaneGeometry(0.012, 0.052)
  add(bar, 0.8, 0.99, 1.0)
  for (const s of [-1, 1]) {
    const flank = new T.PlaneGeometry(0.014, 0.028)
    flank.translate(s * 0.021, 0, 0)
    add(flank, 0.34, 0.78, 0.86)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3))
  g.setIndex(idx)
  g.rotateY(Math.PI)
  return g
}

// Helmet visor glass: the shared canopy shader with a teal-cyan tint so the
// visor reads clearly against the bone helmet and differs from aircraft glass.
function visorGlass(sky: Sky) {
  const mat = canopyGlass(sky)
  mat.fragmentShader = mat.fragmentShader
    .replace('vec3(.033,.098,.154)', 'vec3(.024,.105,.118)')
    .replace('vec3(.123,.434,.591)', 'vec3(.13,.52,.57)')
    .replace('vec3(.45,.54,.6)*smoothstep', 'vec3(.46,.68,.72)*smoothstep')
  return mat
}

export function buildSuitGeometry(): {
  joints: (T.BufferGeometry | null)[]
  core: T.BufferGeometry
  visor: T.BufferGeometry
} {
  const parts: Part[] = []
  for (let i = 0; i < N_JOINTS; i++) parts.push(new Part())
  const P = (j: number) => parts[j]

  // ---- Hips / pelvis ----------------------------------------------------
  {
    const q = P(J.HIPS)
    loftY(
      q,
      R_MARK,
      [
        [-0.165, 0.05, 0.05, 0, -0.01],
        [-0.145, 0.1, 0.085, 0, 0.0],
        [-0.09, 0.152, 0.112, 0, 0.004],
        [-0.02, 0.17, 0.12, 0, 0.006],
        [0.055, 0.166, 0.114, 0, 0.004],
        [0.115, 0.142, 0.102, 0, 0.0],
        [0.15, 0.116, 0.094, 0, 0.0],
      ],
      18,
    )
    const b = new Batch()
    b.ball(GRAPHITE, 0, 0.118, 0, 0.152, 0.032, 0.108, 12)
    b.box(BONE, 0, 0.118, -0.106, 0.055, 0.034, 0.018)
    b.box(ORANGE, 0, 0.118, -0.116, 0.02, 0.018, 0.008)
    b.ball(TEAL, 0, -0.035, -0.078, 0.092, 0.105, 0.058, 10)
    b.box(BONE, 0, -0.118, -0.06, 0.05, 0.055, 0.02, 0.28)
    for (const s of [-1, 1]) {
      b.ball(TEAL, s * 0.158, 0.005, 0.0, 0.048, 0.098, 0.098, 10)
      b.box(BONE, s * 0.192, -0.015, 0.005, 0.022, 0.085, 0.085, 0, 0, s * 0.1)
      b.rod(GRAPH, [s * 0.145, -0.015, 0.06], [s * 0.178, -0.012, 0.118], 0.038, 0.046, 9)
      b.rod(STEEL, [s * 0.176, -0.012, 0.112], [s * 0.19, -0.011, 0.132], 0.048, 0.05, 10)
      b.box(ORANGE, s * 0.186, 0.056, -0.03, 0.008, 0.026, 0.02)
      b.box(TEAL, s * 0.07, -0.03, 0.1, 0.085, 0.09, 0.028, -0.12, 0, s * 0.08)
      b.ball(GRAPHITE, s * 0.1, -0.055, 0, 0.068, 0.068, 0.072, 10)
    }
    b.ball(GRAPH, 0, 0.02, 0.098, 0.105, 0.085, 0.05, 10)
    b.box(BONE, 0, 0.072, 0.098, 0.07, 0.03, 0.022)
    q.addBatch(b)
  }

  // ---- Spine / abdomen --------------------------------------------------
  {
    const q = P(J.SPINE)
    const b = new Batch()
    b.ball(GRAPHITE, 0, 0.06, 0.002, 0.126, 0.105, 0.094, 12)
    for (const y of [0.008, 0.05, 0.092]) {
      b.box(TEAL, 0, y, -0.088, 0.17, 0.03, 0.026, 0.06)
      b.box(GRAPH, 0, y, 0.086, 0.13, 0.024, 0.018)
    }
    for (const s of [-1, 1]) {
      b.ball(TEAL, s * 0.112, 0.06, 0.0, 0.038, 0.075, 0.072, 9)
      b.box(BONE, s * 0.118, 0.09, -0.02, 0.02, 0.035, 0.04, 0, 0, s * 0.2)
    }
    b.box(GRAPH, 0, 0.065, 0.096, 0.05, 0.13, 0.024)
    q.addBatch(b)
  }

  // ---- Chest / torso, core housing, backpack + twin nozzles -------------
  {
    const q = P(J.CHEST)
    loftY(
      q,
      R_TAG,
      [
        [0.0, 0.132, 0.1, 0, 0.0],
        [0.045, 0.17, 0.12, 0, -0.004],
        [0.12, 0.196, 0.132, 0, -0.009],
        [0.2, 0.208, 0.14, 0, -0.009],
        [0.265, 0.198, 0.128, 0, -0.003],
        [0.315, 0.152, 0.106, 0, 0.006],
        [0.345, 0.088, 0.08, 0, 0.01],
      ],
      20,
    )
    const b = new Batch()
    b.ball(BONE, 0, 0.296, -0.056, 0.142, 0.05, 0.07, 10)
    for (const s of [-1, 1]) {
      b.ball(TEAL, s * 0.088, 0.24, -0.104, 0.084, 0.074, 0.048, 10)
      b.ball(BONE, s * 0.138, 0.3, -0.032, 0.06, 0.036, 0.062, 9)
      b.box(ORANGE, s * 0.15, 0.24, -0.112, 0.008, 0.058, 0.008, 0, 0, s * 0.25)
      b.ball(TEAL, s * 0.195, 0.23, 0.005, 0.064, 0.07, 0.078, 10)
      b.box(BONE, s * 0.15, 0.268, 0.0, 0.055, 0.028, 0.125, 0, 0, -s * 0.25)
      b.box(GRAPH, s * 0.2, 0.13, 0.0, 0.024, 0.09, 0.072)
      b.box(STEEL, s * 0.21, 0.165, 0.0, 0.012, 0.02, 0.06)
      // Twin canted back nozzles.
      b.rod(GRAPH, [s * 0.07, 0.205, 0.15], [s * 0.092, 0.205, 0.19], 0.052, 0.064, 12)
      b.rod(STEEL, [s * 0.091, 0.205, 0.185], [s * 0.099, 0.205, 0.218], 0.066, 0.07, 12)
      b.box(TEAL, s * 0.1, 0.19, 0.14, 0.06, 0.19, 0.088, 0, 0, -s * 0.07)
      b.box(BONE, s * 0.128, 0.272, 0.155, 0.018, 0.1, 0.07, -0.22, 0, s * 0.12)
    }
    // Chest core bezel.
    b.rod(GRAPH, [0, 0.205, -0.12], [0, 0.205, -0.158], 0.074, 0.066, 14)
    b.rod(BONE, [0, 0.205, -0.156], [0, 0.205, -0.17], 0.066, 0.058, 14)
    b.rod(DARK, [0, 0.205, -0.163], [0, 0.205, -0.174], 0.052, 0.048, 12)
    // Collar / gorget.
    b.ball(TEAL, 0, 0.345, 0.012, 0.118, 0.045, 0.098, 10)
    b.box(TEAL, 0, 0.342, -0.068, 0.14, 0.048, 0.05, 0.42)
    b.box(GRAPH, 0, 0.338, -0.096, 0.07, 0.03, 0.022, 0.42)
    // Backpack shell: teal aero fairing with a graphite heat-sink spine.
    b.ball(TEAL, 0, 0.195, 0.124, 0.12, 0.128, 0.066, 12)
    b.box(GRAPH, 0, 0.195, 0.186, 0.085, 0.15, 0.014)
    b.box(BONE, 0, 0.305, 0.135, 0.15, 0.034, 0.07)
    b.box(ORANGE, 0, 0.305, 0.172, 0.09, 0.012, 0.008)
    b.box(GRAPH, 0, 0.115, 0.115, 0.18, 0.03, 0.05)
    q.addBatch(b)
  }

  // ---- Head / helmet ----------------------------------------------------
  {
    const q = P(J.HEAD)
    loftY(
      q,
      R_TEAL,
      [
        [0.0, 0.062, 0.066, 0, 0.012],
        [0.03, 0.088, 0.094, 0, 0.008],
        [0.075, 0.104, 0.105, 0, 0.008],
        [0.13, 0.11, 0.112, 0, 0.009],
        [0.175, 0.104, 0.112, 0, 0.01],
        [0.212, 0.086, 0.096, 0, 0.012],
        [0.234, 0.05, 0.06, 0, 0.014],
        [0.242, 0.016, 0.02, 0, 0.015],
      ],
      18,
    )
    const b = new Batch()
    // Dark backing behind the split visor, set back so the glass sits proud.
    b.ball(GRAPHITE, 0, 0.108, -0.028, 0.084, 0.084, 0.06, 10)
    // Brow ridge and narrow centre splitter between the two lens panes.
    b.ball(TEAL, 0, 0.188, -0.088, 0.108, 0.03, 0.052, 10)
    b.box(TEAL, 0, 0.12, -0.119, 0.02, 0.094, 0.026, -0.08)
    for (const s of [-1, 1]) {
      b.ball(TEAL, s * 0.078, 0.05, -0.045, 0.038, 0.05, 0.064, 9)
      b.box(BONE, s * 0.09, 0.095, -0.03, 0.018, 0.024, 0.062, 0, s * 0.35)
      b.rod(GRAPH, [s * 0.052, 0.052, -0.068], [s * 0.08, 0.046, -0.058], 0.02, 0.015, 7)
      b.rod(GRAPH, [s * 0.094, 0.104, 0.01], [s * 0.118, 0.104, 0.01], 0.042, 0.036, 10)
      b.box(BONE, s * 0.121, 0.104, 0.01, 0.01, 0.03, 0.055)
      b.box(ORANGE, s * 0.126, 0.115, 0.012, 0.006, 0.01, 0.03)
    }
    b.rod(GRAPHITE, [0, 0.046, -0.082], [0, 0.034, -0.112], 0.038, 0.028, 10)
    b.box(STEEL, 0, 0.04, -0.114, 0.05, 0.014, 0.016, 0.2)
    b.box(BONE, 0, 0.226, 0.012, 0.03, 0.026, 0.135, -0.12)
    b.box(TEAL, 0, 0.2, 0.03, 0.05, 0.04, 0.16, -0.25)
    b.box(BONE, 0, 0.14, 0.116, 0.036, 0.085, 0.018, 0.12)
    b.box(GRAPH, 0, 0.075, 0.112, 0.07, 0.04, 0.02, -0.2)
    b.rod(GRAPHITE, [0, -0.02, 0.008], [0, 0.028, 0.01], 0.068, 0.076, 12)
    q.addBatch(b)
  }

  // ---- Arms -------------------------------------------------------------
  for (const s of [-1, 1]) {
    const L = s < 0
    // Pauldron / shoulder joint.
    const sq = P(L ? J.SHOULDER_L : J.SHOULDER_R)
    const cx = s * 0.03
    const cz = 0.005
    loftY(
      sq,
      R_TEAL,
      [
        [-0.085, 0.06, 0.07, cx, cz],
        [-0.06, 0.08, 0.09, cx, cz],
        [-0.02, 0.088, 0.1, cx, cz],
        [0.03, 0.092, 0.108, cx, cz],
        [0.075, 0.08, 0.094, cx, cz],
        [0.105, 0.05, 0.062, cx, cz],
        [0.118, 0.018, 0.022, cx, cz],
      ],
      14,
    )
    {
      const b = new Batch()
      b.ball(TEAL, s * 0.082, 0.028, cz, 0.04, 0.076, 0.086, 10)
      b.box(ORANGE, s * 0.126, 0.036, cz, 0.01, 0.045, 0.012)
      b.rod(BONE, [cx, -0.088, cz], [cx, -0.072, cz], 0.082, 0.09, 14)
      b.ball(GRAPHITE, 0, -0.03, 0, 0.06, 0.06, 0.06, 10)
      b.rod(GRAPH, [s * 0.05, -0.045, 0.052], [s * 0.072, -0.078, 0.066], 0.03, 0.036, 8)
      b.rod(STEEL, [s * 0.07, -0.074, 0.065], [s * 0.081, -0.09, 0.071], 0.037, 0.04, 8)
      sq.addBatch(b)
    }
    // Upper arm.
    const uq = P(L ? J.UPPER_L : J.UPPER_R)
    loftY(
      uq,
      R_TEAL,
      [
        [-0.3, 0.042, 0.044, 0, 0],
        [-0.25, 0.052, 0.054, 0, 0],
        [-0.16, 0.062, 0.064, 0, 0],
        [-0.06, 0.07, 0.072, 0, 0],
        [0.01, 0.072, 0.074, 0, 0],
        [0.035, 0.05, 0.052, 0, 0],
      ],
      12,
    )
    {
      const b = new Batch()
      b.ball(GRAPHITE, 0, -0.292, 0, 0.048, 0.05, 0.05, 10)
      b.ball(GRAPHITE, 0, 0.0, 0, 0.058, 0.058, 0.058, 10)
      b.ball(TEAL, s * 0.036, -0.13, 0.0, 0.032, 0.072, 0.058, 9)
      b.ball(TEAL, 0, -0.295, 0.026, 0.046, 0.052, 0.042, 9)
      b.box(GRAPH, 0, -0.15, 0.056, 0.04, 0.085, 0.018)
      b.box(ORANGE, s * 0.062, -0.095, -0.015, 0.008, 0.03, 0.016)
      uq.addBatch(b)
    }
    // Forearm / gauntlet.
    const fq = P(L ? J.FOREARM_L : J.FOREARM_R)
    loftY(
      fq,
      R_TEAL,
      [
        [-0.26, 0.046, 0.048, 0, 0],
        [-0.225, 0.062, 0.064, 0, 0.004],
        [-0.15, 0.072, 0.074, 0, 0.006],
        [-0.06, 0.074, 0.076, 0, 0.004],
        [-0.005, 0.058, 0.06, 0, 0],
        [0.018, 0.04, 0.042, 0, 0],
      ],
      14,
    )
    {
      const b = new Batch()
      b.ball(GRAPHITE, 0, 0.0, 0, 0.05, 0.05, 0.05, 10)
      b.ball(TEAL, s * 0.04, -0.115, 0.002, 0.04, 0.086, 0.06, 10)
      b.rod(GRAPH, [0, -0.262, 0], [0, -0.236, 0], 0.052, 0.05, 12)
      b.box(GRAPH, s * 0.058, -0.13, 0.024, 0.02, 0.072, 0.026)
      b.box(ORANGE, s * 0.063, -0.1, -0.02, 0.007, 0.03, 0.014)
      b.box(TEAL, 0, -0.17, -0.062, 0.05, 0.1, 0.024, 0.08)
      fq.addBatch(b)
    }
    // Hand.
    const hq = P(L ? J.HAND_L : J.HAND_R)
    {
      const b = new Batch()
      b.ball(GRAPHITE, 0, -0.044, 0.0, 0.04, 0.054, 0.05, 10)
      b.box(TEAL, 0, -0.042, -0.036, 0.064, 0.066, 0.024, 0.08)
      b.box(BONE, 0, -0.078, -0.032, 0.07, 0.02, 0.026, 0.1)
      b.rod(GRAPH, [0, -0.02, 0.006], [0, -0.052, 0.03], 0.036, 0.042, 10)
      b.rod(STEEL, [0, -0.05, 0.028], [0, -0.064, 0.039], 0.044, 0.046, 10)
      for (let k = 0; k < 4; k++) {
        const x = (k - 1.5) * 0.0175
        b.box(GRAPHITE, x, -0.113, -0.01, 0.015, 0.054, 0.028, 0.3)
        b.box(TEAL, x, -0.09, -0.028, 0.014, 0.02, 0.016, 0.2)
      }
      b.box(GRAPHITE, -s * 0.044, -0.058, -0.014, 0.021, 0.048, 0.026, 0.3, 0, -s * 0.45)
      b.box(GRAPHITE, -s * 0.054, -0.09, -0.026, 0.017, 0.03, 0.022, 0.45, 0, -s * 0.45)
      hq.addBatch(b)
    }
  }

  // ---- Legs -------------------------------------------------------------
  for (const s of [-1, 1]) {
    const L = s < 0
    // Thigh.
    const tq = P(L ? J.THIGH_L : J.THIGH_R)
    loftY(
      tq,
      R_TEAL,
      [
        [-0.445, 0.056, 0.06, 0, 0],
        [-0.4, 0.068, 0.072, 0, 0],
        [-0.3, 0.086, 0.09, 0, 0.004],
        [-0.18, 0.102, 0.105, 0, 0.006],
        [-0.06, 0.108, 0.112, 0, 0.004],
        [0.015, 0.088, 0.094, 0, 0],
        [0.04, 0.05, 0.055, 0, 0],
      ],
      14,
    )
    {
      const b = new Batch()
      b.ball(TEAL, 0, -0.16, -0.064, 0.076, 0.15, 0.052, 10)
      b.ball(BONE, s * 0.078, -0.17, 0.012, 0.048, 0.15, 0.084, 10)
      b.ball(GRAPHITE, -s * 0.052, -0.2, 0.0, 0.052, 0.185, 0.084, 8)
      b.ball(GRAPHITE, 0, -0.438, 0, 0.062, 0.062, 0.066, 10)
      b.ball(TEAL, 0, -0.438, -0.058, 0.055, 0.068, 0.044, 10)
      b.rod(GRAPH, [0, -0.02, 0], [0, 0.045, 0], 0.068, 0.07, 12)
      b.box(ORANGE, s * 0.124, -0.16, 0.02, 0.007, 0.035, 0.02)
      b.box(GRAPH, 0, -0.3, 0.078, 0.05, 0.09, 0.02)
      tq.addBatch(b)
    }
    // Shin / greave.
    const sq = P(L ? J.SHIN_L : J.SHIN_R)
    loftY(
      sq,
      R_TEAL,
      [
        [-0.402, 0.044, 0.048, 0, 0],
        [-0.34, 0.054, 0.06, 0, 0.004],
        [-0.24, 0.068, 0.078, 0, 0.008],
        [-0.12, 0.084, 0.098, 0, 0.01],
        [-0.035, 0.084, 0.094, 0, 0.004],
        [0.02, 0.05, 0.056, 0, 0],
      ],
      14,
    )
    {
      const b = new Batch()
      b.ball(GRAPHITE, 0, -0.137, 0.052, 0.06, 0.128, 0.058, 10)
      b.ball(BONE, 0, -0.17, -0.07, 0.048, 0.152, 0.04, 10)
      b.box(ORANGE, 0, -0.135, -0.108, 0.014, 0.036, 0.008)
      b.ball(GRAPHITE, 0, -0.398, 0, 0.046, 0.048, 0.05, 10)
      b.rod(BONE, [0, -0.045, 0.0], [0, -0.02, 0.0], 0.086, 0.09, 12)
      b.box(GRAPH, s * 0.072, -0.25, 0.02, 0.02, 0.09, 0.034, 0, 0, s * 0.05)
      sq.addBatch(b)
    }
    // Boot.
    const bq = P(L ? J.FOOT_L : J.FOOT_R)
    {
      const b = new Batch()
      b.rod(TEAL, [0, 0.008, 0], [0, 0.036, 0], 0.06, 0.054, 12)
      b.ball(TEAL, 0, -0.02, -0.022, 0.062, 0.05, 0.095, 10)
      b.ball(GRAPHITE, 0, -0.036, 0.048, 0.058, 0.048, 0.05, 10)
      b.ball(BONE, 0, -0.038, -0.128, 0.056, 0.036, 0.07, 10)
      b.box(GRAPHITE, 0, -0.062, -0.045, 0.118, 0.026, 0.262)
      b.ball(GRAPHITE, 0, -0.055, -0.045, 0.063, 0.02, 0.135, 10)
      b.rod(GRAPH, [0, -0.06, -0.02], [0, -0.073, -0.02], 0.05, 0.055, 12)
      b.rod(STEEL, [0, -0.071, -0.02], [0, -0.0755, -0.02], 0.056, 0.052, 12)
      b.box(BONE, 0, -0.014, 0.07, 0.032, 0.05, 0.03, 0.35)
      b.box(ORANGE, s * 0.062, -0.03, -0.03, 0.008, 0.02, 0.048)
      b.box(GRAPHITE, 0, -0.038, -0.06, 0.09, 0.016, 0.02)
      bq.addBatch(b)
    }
  }

  return {
    joints: parts.map((p) => p.build()),
    core: coreGeometry(),
    visor: visorGeometry(),
  }
}

// --- SuitModel -------------------------------------------------------------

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
  private economy = false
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
    const bodyHigh = finishCoat(atlas, sky)
    bodyHigh.vertexColors = true
    bodyHigh.side = T.FrontSide
    bodyHigh.shininess = 62
    bodyHigh.specular.setHex(0x4a565e)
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
    // Emissive chest core (basic glow material, excluded from economy swaps).
    const glowMat = new T.MeshBasicMaterial({ color: 0xffffff, vertexColors: true })
    const core = new T.Mesh(geos.core, glowMat)
    core.position.set(0, 0.205, -0.1746)
    core.frustumCulled = false
    core.castShadow = false
    core.receiveShadow = false
    this.joints[J.CHEST].add(core)
    // Split visor glass (teal-tinted variant of the canopy shader).
    const visor = new T.Mesh(geos.visor, visorGlass(sky))
    visor.frustumCulled = false
    visor.castShadow = false
    visor.receiveShadow = false
    visor.renderOrder = 3
    this.joints[J.HEAD].add(visor)
    // Thruster sockets in SuitTelemetry.thruster order.
    this.buildSockets()
    this.fx = new SuitFx(sky, world)
    this.root.add(this.fx.world, this.fx.local)
    this.reset()
    this.root.updateMatrixWorld(true)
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
      S('soleL', j[J.FOOT_L], 0, -0.076, -0.02, 0, -1, 0),
      S('soleR', j[J.FOOT_R], 0, -0.076, -0.02, 0, -1, 0),
      S('palmL', j[J.HAND_L], 0, -0.064, 0.039, 0, -0.8, 0.6),
      S('palmR', j[J.HAND_R], 0, -0.064, 0.039, 0, -0.8, 0.6),
      S('backL', j[J.CHEST], -0.099, 0.205, 0.218, -0.14, 0, 1),
      S('backR', j[J.CHEST], 0.099, 0.205, 0.218, 0.14, 0, 1),
      S('shoulderL', j[J.SHOULDER_L], -0.081, -0.088, 0.071, -0.35, -0.94, 0),
      S('shoulderR', j[J.SHOULDER_R], 0.081, -0.088, 0.071, 0.35, -0.94, 0),
      S('hipL', j[J.HIPS], -0.19, -0.011, 0.132, -0.6, 0, 0.8),
      S('hipR', j[J.HIPS], 0.19, -0.011, 0.132, 0.6, 0, 0.8),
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

    // Economy material swap (opaque body meshes only; glass/glow untouched).
    const low = detail === 0
    if (low !== this.economy) {
      this.economy = low
      const mat = low ? this.bodyLow : this.bodyHigh
      for (const m of this.bodyMeshes) m.material = mat
    }

    // VFX.
    this.fx.update(
      dt,
      time,
      detail,
      menu,
      this.root,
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
    // Soles stay flat and aligned with the suit's heading.
    this.tmpV.set(0, 0, -1).applyQuaternion(this.rootQuat)
    const heading = Math.atan2(-this.tmpV.x, -this.tmpV.z)
    this.yawQ.setFromAxisAngle(UP_AXIS, heading)
    this.tmpQ.setFromRotationMatrix(hips.matrixWorld).invert().multiply(this.yawQ)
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
      this.tmpV2.set(wx, gh + FOOT_SOLE, wz)
      hips.worldToLocal(this.tmpV2)
      this.pole.set(s * 0.16, 0.02, -1).normalize()
      solveLegIK(thigh.position, this.tmpV2, this.pole, this.tmpQ, this.ik)
      const q = this.anim.q
      let o = iT * 4
      this.fkQ.set(q[o], q[o + 1], q[o + 2], q[o + 3])
      this.outQ.slerpQuaternions(this.fkQ, this.ik.thigh, fade)
      thigh.quaternion.copy(this.outQ)
      o = iS * 4
      this.fkQ.set(q[o], q[o + 1], q[o + 2], q[o + 3])
      this.outQ.slerpQuaternions(this.fkQ, this.ik.shin, fade)
      shin.quaternion.copy(this.outQ)
      o = iF * 4
      this.fkQ.set(q[o], q[o + 1], q[o + 2], q[o + 3])
      this.outQ.slerpQuaternions(this.fkQ, this.ik.foot, fade)
      foot.quaternion.copy(this.outQ)
    }
  }
}
