import * as T from 'three'

export type P = [number, number, number]
const UP = new T.Vector3(0, 1, 0)
const box = new T.BoxGeometry(),
  rot = new T.Quaternion(),
  mat = new T.Matrix4(),
  nm = new T.Matrix3()
const a = new T.Vector3(),
  b = new T.Vector3(),
  v = new T.Vector3(),
  n = new T.Vector3(),
  rgb = new T.Color()
const cylinder = new Map<string, T.CylinderGeometry>()
const sphere = new Map<number, T.SphereGeometry>()
function tube(sides: number, ratio: number) {
  const key = sides + ':' + ratio
  if (!cylinder.has(key)) cylinder.set(key, new T.CylinderGeometry(ratio, 1, 1, sides))
  return cylinder.get(key)!
}
// All fixed pieces using the same paint end up in one indexed buffer.
export class Batch {
  positions: number[] = []
  normals: number[] = []
  colors: number[] = []
  indices: number[] = []
  transform?: T.Matrix4
  constructor(private linear = true) {}
  piece(geo: T.BufferGeometry, color: number, at: T.Vector3, r: T.Quaternion, scale: T.Vector3) {
    mat.compose(at, r, scale)
    if (this.transform) mat.premultiply(this.transform)
    nm.getNormalMatrix(mat)
    const start = this.positions.length / 3,
      p = geo.getAttribute('position'),
      ns = geo.getAttribute('normal')
    rgb.setHex(color, this.linear ? T.SRGBColorSpace : T.LinearSRGBColorSpace)
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(mat)
      n.fromBufferAttribute(ns, i).applyNormalMatrix(nm)
      this.positions.push(v.x, v.y, v.z)
      this.normals.push(n.x, n.y, n.z)
      this.colors.push(rgb.r, rgb.g, rgb.b)
    }
    const ix = geo.getIndex()
    if (ix) for (let i = 0; i < ix.count; i++) this.indices.push(start + ix.getX(i))
    else for (let i = 0; i < p.count; i++) this.indices.push(start + i)
  }
  box(c: number, x: number, y: number, z: number, w: number, h: number, d: number, rx = 0, ry = 0, rz = 0) {
    this.piece(box, c, a.set(x, y, z), rot.setFromEuler(new T.Euler(rx, ry, rz, 'YXZ')), b.set(w, h, d))
  }
  ball(c: number, x: number, y: number, z: number, w: number, h = w, d = w, parts = 12) {
    if (!sphere.has(parts))
      sphere.set(parts, new T.SphereGeometry(1, parts, Math.max(5, Math.floor(parts * 0.65))))
    this.piece(sphere.get(parts)!, c, a.set(x, y, z), rot.identity(), b.set(w, h, d))
  }
  rod(c: number, p: P, q: P, r: number, r2 = r, parts = 7) {
    a.fromArray(p)
    b.fromArray(q)
    b.sub(a)
    const length = b.length()
    if (length < 0.00001) return
    a.addScaledVector(b, 0.5)
    rot.setFromUnitVectors(UP, b.normalize())
    const ratio = Math.round((r2 / r) * 1000) / 1000
    this.piece(tube(parts, ratio), c, a, rot, b.set(r, length, r))
  }
  tri(c: number, p: P, q: P, r: P, double = false) {
    const k = this.positions.length / 3
    a.fromArray(p)
    b.fromArray(q).sub(a)
    n.fromArray(r).sub(a)
    n.crossVectors(b, n).normalize()
    rgb.setHex(c, this.linear ? T.SRGBColorSpace : T.LinearSRGBColorSpace)
    if (this.transform) n.transformDirection(this.transform)
    for (const pt of [p, q, r]) {
      v.fromArray(pt)
      if (this.transform) v.applyMatrix4(this.transform)
      this.positions.push(v.x, v.y, v.z)
      this.normals.push(n.x, n.y, n.z)
      this.colors.push(rgb.r, rgb.g, rgb.b)
    }
    this.indices.push(k, k + 1, k + 2)
    if (double) this.indices.push(k, k + 2, k + 1)
  }
  finish() {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('normal', new T.Float32BufferAttribute(this.normals, 3))
    g.setAttribute('color', new T.Float32BufferAttribute(this.colors, 3))
    g.setIndex(this.indices)
    g.computeBoundingSphere()
    this.positions = []
    this.normals = []
    this.colors = []
    this.indices = []
    return g
  }
}
export function canvasMap(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void) {
  const el = document.createElement('canvas')
  el.width = w
  el.height = h
  const ctx = el.getContext('2d')!
  draw(ctx)
  const t = new T.CanvasTexture(el)
  t.colorSpace = T.SRGBColorSpace
  t.anisotropy = 4
  return t
}
// Helper for lofts. The caller supplies vertices and texture coordinates.
export function patch(
  rows: number,
  cols: number,
  point: (row: number, col: number) => number[],
  reverse = false,
) {
  const p: number[] = [],
    uv: number[] = [],
    ix: number[] = []
  for (let i = 0; i <= rows; i++)
    for (let j = 0; j <= cols; j++) {
      const [x, y, z, u, v] = point(i, j)
      p.push(x, y, z)
      uv.push(u, v)
      if (i < rows && j < cols) {
        const a = i * (cols + 1) + j,
          b = a + cols + 1
        if (reverse) ix.push(a, b, a + 1, b, b + 1, a + 1)
        else ix.push(a, a + 1, b, b, a + 1, b + 1)
      }
    }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.setIndex(ix)
  g.computeVertexNormals()
  return g
}
