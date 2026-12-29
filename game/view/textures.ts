import * as T from 'three'
import { random } from '../sim/math'

// R stores stone value, G the reflection mask and B the after-dark light behind each pane.
// Separate layers keep mip levels clean when seeing the same facade from the stratosphere.
export function windows() {
  const size = 384,
    count = 13
  const cv = document.createElement('canvas')
  cv.width = cv.height = size
  const ctx = cv.getContext('2d', { willReadFrequently: true })!
  const r = random(3833),
    data = new Uint8Array(count * size * size * 4)
  function rect(x: number, y: number, w: number, h: number, v: number, glass = 0, light = 0) {
    ctx.fillStyle = 'rgb(' + Math.round(v) + ',' + Math.round(glass) + ',' + Math.round(light) + ')'
    ctx.fillRect(x, y, w, h)
  }
  const trims = [9, 2, 1, 8, 5, 7, 2, 9, 3, 6, 13, 4, 1]
  for (let i = 0; i < count; i++) {
    const cols = [8, 10, 12, 6, 8, 8, 8, 12, 8, 6, 8, 8, 8][i]
    const w = size / cols,
      h = size / 8
    const trim = trims[i],
      sill = [13, 8, 2, 16, 10, 9, 2, 16, 5, 7, 16, 13, 34][i]
    const isGlass = trim <= 3
    rect(0, 0, size, size, 120)
    for (let floor = 0; floor < 8; floor++) {
      const y = floor * h
      const occupied = r() > 0.35
      const value = isGlass ? 82 + r() * 16 : 186 + r() * 45
      for (let col = 0; col < cols; col++) {
        const x = col * w,
          margin = trim + (col % 4 === 0 && i === 5 ? 4 : 0)
        const recess = y + Math.floor(sill * 0.68)
        const depth = value * (0.83 + 0.17 * r())
        rect(x, y, w, h, depth)
        if (i === 12) {
          rect(x, y, 1, h, 87)
          rect(x + 1, y, 1, h, 198)
          rect(x, y, w, 1, 123)
          if (r() < 0.54)
            for (let row = 0; row < 11; row++) rect(x + 6, y + 8 + row * 3, w - 12, 2, 63 + r() * 23)
          continue
        }
        if (i === 10 || i === 3 || i === 7 || i === 0) {
          for (let j = 0; j < 6; j++) rect(x, y + j * 8, w, 0.9, depth * 0.78)
        }
        const bx = x + margin,
          bw = w - 2 * trim - (margin - trim),
          bh = h - sill
        const lit = occupied && r() > 0.49 ? 79 + r() * 169 : r() * 29
        const reflectivity = 140 + Math.floor(r() * 109)
        const shade = (isGlass ? 69 : 37) + r() * 53
        rect(bx - 2, recess - 2, bw + 4, bh + 4, depth * 0.53)
        rect(bx - 1, recess - 1, bw + 2, bh + 2, 30)
        rect(bx, recess, bw, bh, shade, reflectivity, lit)
        const blinds = r() < 0.38 ? Math.floor(r() * bh * 0.95) : 0
        if (blinds) {
          rect(bx, recess, bw, blinds, 104 + r() * 47, reflectivity * 0.62, lit * 0.55)
          for (let j = 1; j < blinds; j += 3) rect(bx, recess + j, bw, 1, 75, reflectivity * 0.63, lit * 0.7)
        }
        if (r() > 0.4) {
          rect(bx, recess + bh - 6, bw, 6, 42, reflectivity * 0.77, lit * 0.54)
          rect(bx + bw * 0.3, recess + bh - 10, bw * 0.41, 7, 68, reflectivity * 0.7, lit * 0.41)
        }
        rect(bx, recess, bw, 2, 39, reflectivity * 0.75, lit * 0.39)
        rect(bx, recess + bh - 1, bw, 1, 117, reflectivity, lit * 0.35)
        if (!isGlass || i === 6) rect(bx, recess + bh * (i === 5 ? 0.55 : 0.23), bw, 2, 64)
        if (bw > 27 || i === 0 || i === 9) rect(bx + Math.floor(bw * 0.5), recess, 1.5, bh, 65)
        if (i === 9 || i === 5 || i === 7 || i === 2) {
          rect(x, y, 2, h, depth * 0.69)
          rect(x + 2, y, 2, h, depth * 1.16)
          if (trim > 4) rect(bx - 2, y, 1, h, depth * 0.77)
        }
        if (i !== 5 && i !== 9) rect(x, y, w, i === 6 ? 3 : 1, depth * 0.59)
        if ((floor % 4 === 0 && i === 0) || i === 4 || i === 1) rect(x, y + 1, w, 2, depth * 1.25)
      }
    }
    data.set(ctx.getImageData(0, 0, size, size).data, i * size * size * 4)
  }
  const tex = new T.DataArrayTexture(data, size, size, count)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = 4
  tex.needsUpdate = true
  return tex
}
export function streets() {
  const canvas = document.createElement('canvas')
  const scale = 10
  canvas.width = 156 * scale
  canvas.height = 96 * scale
  const c = canvas.getContext('2d')!
  c.scale(scale, scale)
  const r = random(937)
  function box(x: number, y: number, w: number, h: number, color: string) {
    c.fillStyle = color
    c.fillRect(x, y, w, h)
  }
  box(0, 0, 156, 96, '#555960')
  for (let i = 0; i < 11; i++) box(i * 15, 0, 0.05, 96, '#303234')
  for (let i = 0; i < 13; i++) box(0, i * 8, 156, 0.06, '#343738')
  for (let k = 0; k < 4; k++) {
    c.save()
    c.translate(k % 2 ? 156 : 0, k >= 2 ? 96 : 0)
    c.scale(k % 2 ? -1 : 1, k >= 2 ? -1 : 1)
    box(10.4, 7.2, 68, 41, '#868788')
    for (let x = 10.4; x < 78; x += 2.2) box(x, 7.2, 0.045, 41, '#4f5254')
    for (let y = 7.2; y < 48; y += 2.2) box(10.4, y, 68, 0.05, '#4f5254')
    box(10.4, 7.2, 0.2, 41, '#cac5ba')
    box(10.4, 7.2, 68, 0.2, '#cac5ba')
    box(10.1, 7.2, 0.27, 41, '#33373d')
    box(10.4, 6.9, 68, 0.24, '#36383f')
    const pale = '#c5c6c0'
    for (let x = 0.4; x < 9.5; x += 0.86) box(x, 7.8, 0.44, 2.8, pale)
    for (let y = 0.1; y < 6.6; y += 0.86) box(11, y, 2.9, 0.44, pale)
    box(0.15, 12, 0.11, 36, '#e2ad5b')
    box(15.3, 0.15, 62.7, 0.11, '#e2ad5b')
    for (let x = 3.4; x < 9; x += 3.3) for (let y = 14; y <= 48; y += 6) box(x, y, 0.12, 2.8, pale)
    for (let x = 17; x < 78; x += 6) box(x, 3.5, 2.8, 0.11, pale)
    box(9.59, 12, 0.1, 36, pale)
    box(15, 6.5, 63, 0.1, pale)
    for (let x = 17; x < 78; x += 9.4) box(x, 7.2, 4, 0.2, '#d4aa61')
    box(0.4, 11.65, 9, 0.35, pale)
    box(15, 0.5, 0.35, 6, pale)
    for (let i = 0; i < 27; i++) {
      box(r() * 10, 12 + r() * 30, 0.42, 4, '#282c3215')
      box(15 + r() * 60, r() * 6.8, 6, 0.4, '#2b2b3117')
    }
    c.restore()
  }
  for (let i = 0; i < 20000; i++) box(156 * r(), 96 * r(), r() * 0.42, 0.1, '#1b1d211b')
  const tex = new T.CanvasTexture(canvas)
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.anisotropy = 4
  return tex
}
