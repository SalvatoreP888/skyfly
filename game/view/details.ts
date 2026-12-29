import * as T from 'three'
import { type City, type Tower, AVENUE } from '../sim/city'
import { random } from '../sim/math'
import { common, type Rig } from './atmosphere'

// Instance data is grouped by city block for CPU culling. The selected blocks
// share one draw per shape and distance class, including all bridge cables.
const materialVertex = `
attribute vec4 center,extent;
attribute vec3 tint;
varying vec3 wp,lit;
varying float emission;
uniform vec3 direct,sun,shade;
uniform float night;
#ifdef CABLE
  uniform float bufferHeight;
  varying float coverage;
#endif
void main(){
  float angle=extent.w;
  mat2 twist=mat2(cos(angle),sin(angle),-sin(angle),cos(angle));
  vec3 size=extent.xyz;
  #ifdef CABLE
    // A narrow cable can fall entirely between consecutive samples. Give
    // it a pixel of width and blend according to its projected thickness.
    float depth=max(0.,-(viewMatrix*vec4(center.xyz,1.)).z);
    float pixel=2.*depth/(bufferHeight*projectionMatrix[1][1]);
    float width=clamp(1.12*pixel,size.z,5.);
    coverage=pow(size.z/width,.74);
    if(size.x>size.y)size.y=width;
    else size.x=width;
    size.z=width;
  #endif
  vec3 pt=position*size;
  pt.xy=twist*pt.xy;
  wp=center.xyz+pt;
  vec3 n=normal;
  n.xy=twist*n.xy;
  float l=max(0.,dot(n,sun));
  emission=center.w;
  vec3 sky=shade*(.58+.24*n.y);
  vec3 bright=direct*(.29+.45*smoothstep(1.,40.,wp.y)+.36*max(0.,n.y))*sqrt(l);
  lit=tint*(sky+bright+vec3(emission*(.82+night)));
  gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
}`
const materialFragment =
  common +
  `
varying vec3 wp,lit;
varying float emission;
#ifdef CABLE
  varying float coverage;
#endif
void main(){
  vec3 eye=wp-cameraPosition;
  float d=length(eye);
  vec3 color=lit;
  #ifdef FOLIAGE
    float flecks=texture2D(grain,(wp.xz*3.+wp.y*2.)*.00390625).r;
    color*=.55+flecks*.93;
    color+=vec3(.095,.13,.04)*flecks;
  #endif
  if(emission<.01&&d<600.&&quality>.5)color*=.7+.3*lightAt(wp);
  gl_FragColor=vec4(localHaze(color,eye/d,d,wp.y),1.);
  #ifdef CABLE
    gl_FragColor.a=coverage;
  #endif
}`

class Instances {
  private chunks = new Map<string, { values: number[]; sphere: T.Sphere }>()
  private mesh!: T.Mesh<T.InstancedBufferGeometry, T.ShaderMaterial>
  private stream!: T.InstancedInterleavedBuffer
  private size = 0
  private highest = -Infinity
  private color = new T.Color()
  constructor(
    private range: number,
    private kind: 'solid' | 'foliage' | 'cable' = 'solid',
  ) {}
  piece(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: number,
    glow = 0,
    angle = 0,
  ) {
    const X = Math.floor(x / 180),
      Z = Math.floor(z / 180),
      Y = Math.floor(y / 120)
    const key = X + '.' + Z + '.' + Y
    let bin = this.chunks.get(key)
    if (!bin) {
      bin = { values: [], sphere: new T.Sphere(new T.Vector3(X * 180 + 90, Y * 120 + 60, Z * 180 + 90), 170) }
      this.chunks.set(key, bin)
    }
    const c = this.color.setHex(color, T.SRGBColorSpace).convertLinearToSRGB()
    this.highest = Math.max(
      this.highest,
      y + 0.5 * (Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))),
    )
    bin.values.push(x, y, z, glow, w, h, d, angle, c.r, c.g, c.b)
    bin.sphere.radius = Math.max(bin.sphere.radius, Math.max(w, h, d) * 0.5 + 151)
    this.size++
  }
  beam(x1: number, y1: number, x2: number, y2: number, z: number, r: number, color: number) {
    this.piece(
      (x1 + x2) * 0.5,
      (y1 + y2) * 0.5,
      z,
      Math.hypot(x1 - x2, y1 - y2) + 0.17,
      r,
      r,
      color,
      0,
      Math.atan2(y2 - y1, x2 - x1),
    )
  }
  create(group: T.Group, u: Rig) {
    const leaves = this.kind === 'foliage',
      cable = this.kind === 'cable'
    const shape = leaves ? new T.IcosahedronGeometry(0.5, 0) : new T.BoxGeometry()
    const geo = new T.InstancedBufferGeometry()
    geo.index = shape.index
    geo.attributes = shape.attributes
    const buf = (this.stream = new T.InstancedInterleavedBuffer(new Float32Array(this.size * 11), 11))
    buf.setUsage(T.DynamicDrawUsage)
    geo.setAttribute('center', new T.InterleavedBufferAttribute(buf, 4, 0))
    geo.setAttribute('extent', new T.InterleavedBufferAttribute(buf, 4, 4))
    geo.setAttribute('tint', new T.InterleavedBufferAttribute(buf, 3, 8))
    const mat = new T.ShaderMaterial({
      uniforms: u,
      defines: leaves ? { FOLIAGE: 1 } : cable ? { CABLE: 1 } : {},
      transparent: cable,
      depthWrite: !cable,
      vertexShader: materialVertex,
      fragmentShader: materialFragment,
    })
    const m = (this.mesh = new T.Mesh(geo, mat))
    m.frustumCulled = false
    group.add(m)
  }
  update(p: T.Vector3, frustum: T.Frustum, lite: boolean) {
    const radius = this.range * (lite ? 0.42 : 1)
    let count = 0
    if (p.y < this.highest + radius) {
      for (const { values, sphere } of this.chunks.values()) {
        if (
          sphere.center.distanceToSquared(p) > (radius + sphere.radius) ** 2 ||
          !frustum.intersectsSphere(sphere)
        )
          continue
        this.stream.array.set(values, count)
        count += values.length
      }
    }
    this.mesh.visible = count > 0
    if (!count) return
    this.mesh.geometry.instanceCount = count / 11
    this.stream.clearUpdateRanges()
    this.stream.addUpdateRange(0, count)
    this.stream.needsUpdate = true
  }
}

function crossings(city: City, far: Instances, cables: Instances) {
  const steel = 0x788d9b,
    rail = 0xadbac1
  for (const deck of city.bridge.filter((b) => b.w > 100)) {
    const start = deck.x - deck.w / 2
    const px = (t: number) => start + t * deck.w
    const tone = deck.x > 0 ? 0xff963b : 0x8cd1f6
    for (const sign of [-1, 1]) {
      const z = deck.z + sign * 10.85
      far.piece(deck.x, 42, z, deck.w, 3, 1.1, steel)
      far.piece(deck.x, 44.6, z, deck.w, 0.44, 0.43, rail)
      far.piece(deck.x, 40.2, z, deck.w, 0.36, 1.5, 0x364558)
      for (const t of [0.29, 0.71]) {
        const x = px(t)
        far.piece(x, 6, z, 24, 18, 9, 0x566570)
        far.piece(x, 16, z, 18, 2, 7, rail)
        for (const end of [-1, 1]) {
          far.piece(x + end * 6, 77, z, 1.9, 129, 5.6, steel)
          for (const y of [69.75, 110.75, 131.75]) {
            far.piece(x + end * 6, y, deck.z, 0.84, 0.62, 26, tone, 0.89)
          }
        }
        far.piece(x, 140, z, 15, 2.1, 6.9, rail)
        far.piece(x, 141.61, z, 2.2, 1.6, 2.5, 0xe84126, 1.2)
      }
      // Parabolic approximation with a distinct main span and two anchor spans.
      for (const [a, b, count] of [
        [0, 0.29, 30],
        [0.29, 0.71, 44],
        [0.71, 1, 30],
      ]) {
        const height = (t: number) =>
          a === 0 ? 44 + 96 * t ** 1.78 : b === 1 ? 44 + 96 * (1 - t) ** 1.78 : 61 + 79 * (2 * t - 1) ** 2
        for (let j = 0; j < count; j++) {
          const t = j / count,
            next = (j + 1) / count
          const x = px(a + (b - a) * t),
            top = height(t)
          cables.beam(x, top, px(a + (b - a) * next), height(next), z, 1.14, rail)
          if (top > 46) cables.piece(x, (44 + top) / 2, z, 0.36, top - 44, 0.36, steel)
          far.piece(x, 44, z, 0.43, 2, 0.43, steel)
          if (j % 2 === 0) {
            far.piece(x, 45.4, z, 0.87, 0.52, 0.8, tone, 0.76)
            far.piece(x, top + 0.7, z, 1.1, 0.68, 1.1, 0xffdcaa, 0.9)
          }
        }
      }
    }
  }
}

function crown(t: Tower, group: Instances) {
  const h = t.top - t.bottom,
    y = t.top - h * 0.5
  const gold = t.facade === 5
  const stone = gold ? 0xd3bf98 : 0xc7d2db,
    light = gold ? 0xffbe65 : 0xc3e1ff
  for (const sign of [-1, 1]) {
    // Twin silver bands on the western tower, single amber courses to the east.
    for (const level of gold ? [1] : [0.32, 2.1]) {
      group.piece(t.x, t.top - level, t.z + sign * t.d * 0.5, t.w + 1.8, 0.71, 1.6, light, 0.36)
      group.piece(t.x + sign * t.w * 0.5, t.top - level, t.z, 1.6, 0.71, t.d + 1.8, light, 0.36)
    }
    for (const c of [-0.45, -0.25, 0.25, 0.45]) {
      const width = gold ? 1.18 : 1.56
      group.piece(t.x + sign * t.w * 0.5, y, t.z + c * t.d, 1.1, h, width, stone)
      group.piece(t.x + c * t.w, y, t.z + sign * t.d * 0.5, width, h, 1.1, stone)
    }
    if (!gold && t.bottom > 243) {
      const z = t.z + sign * t.d * 0.5
      for (let j = 0; j < 8; j++) {
        const a = (j * Math.PI) / 8,
          b = ((j + 1) * Math.PI) / 8
        group.beam(
          t.x + Math.cos(a) * t.w * 0.52,
          t.bottom + Math.sin(a) * h,
          t.x + Math.cos(b) * t.w * 0.52,
          t.bottom + Math.sin(b) * h,
          z,
          0.87,
          light,
        )
      }
    }
  }
}

function streets(city: City, near: Instances, leaves: Instances) {
  const r = random(453),
    trees = [0x527245, 0x638c4f, 0x67824a, 0x88924a, 0x7e8641, 0x576e46, 0xb06839]
  function tree(x: number, z: number, h: number) {
    const col = trees[Math.floor(r() ** 1.6 * trees.length)]
    near.piece(x, h * 0.28, z, 0.27, h * 0.57, 0.27, 0x5d4b42)
    const w = h * (0.48 + r() * 0.17)
    leaves.piece(x, h * 0.72, z, w, h * 0.6, w, col, 0, r() * 2)
    for (let k = 0; k < 3; k++) {
      const a = k * 2.095 + r() * 0.4
      leaves.piece(
        x + Math.cos(a) * w * 0.26,
        h * (0.55 + r() * 0.16),
        z + Math.sin(a) * w * 0.26,
        w * 0.77,
        w * 0.74,
        w * 0.73,
        trees[Math.floor(r() * 5)],
        0,
        r() * 2,
      )
    }
  }
  const light = 0xffd18a,
    post = 0x465468
  for (const lot of city.lots) {
    if (lot.green) {
      for (let i = 0; i < 39; i++) {
        const x = (r() - 0.5) * 122,
          z = (r() - 0.5) * 68
        if (Math.abs(x + z * 0.46) > 3 && Math.abs(x - z * 0.79) > 3) tree(lot.x + x, lot.z + z, 5 + r() * 10)
      }
    }
    if (Math.abs(lot.x) > 800 && r() > 0.44) continue
    for (const sign of [-1, 1]) {
      const x = lot.x + sign * (AVENUE / 2 - 10.9)
      for (const step of [-1, 1]) {
        const z = lot.z + step * 30
        near.piece(x, 3.5, z, 0.175, 7, 0.175, post)
        near.piece(x + sign * 0.92, 7, z, 2.05, 0.16, 0.2, post)
        near.piece(x + sign * 1.95, 6.89, z, 0.86, 0.25, 0.46, light, 0.84)
        if (sign === step) {
          near.piece(x, 4.47, z, 0.64, 1.61, 0.71, 0x25292b)
          near.piece(x, 4.96, z + sign * 0.385, 0.33, 0.33, 0.11, 0xff452b, 1)
          near.piece(x, 4.05, z - sign * 0.385, 0.33, 0.33, 0.11, 0x73e4ac, 0.9)
          near.piece(x, 5.69, z, 2.16, 0.48, 0.092, 0x2b7562)
        }
      }
      if (!lot.green && r() > 0.23) {
        for (const j of [-1, 0, 1]) if (r() > 0.27) tree(x - sign * 0.77, lot.z + j * 18, 5.1 + r() * 3.9)
      }
    }
  }
  for (const t of city.towers) {
    if (t.bottom !== 0 || t.w < 16 || t.d < 16 || Math.abs(t.x) > 1500) continue
    const color = [0x333944, 0x476754, 0xa63b2a, 0x394757, 0xedd2a6][Math.floor(r() * 5)]
    for (const sign of [-1, 1]) {
      const size = 5 + r() * 7
      const z = t.z + sign * t.d * 0.5
      near.piece(t.x, 3.19, z + sign * 0.68, size, 0.42, 1.8, color)
      near.piece(t.x, 2.98, z + sign * 1.19, size * 0.91, 0.12, 0.24, 0xffcb83, 0.4)
      const x = t.x + sign * t.w * 0.5
      near.piece(x + sign * 0.84, 3.19, t.z, 2, 0.36, size, color)
      near.piece(x + sign * 1.8, 3.02, t.z, 0.15, 0.13, size * 0.85, 0xffcf8c, 0.46)
    }
  }
}

export class Details {
  private far = new Instances(2350)
  private cables = new Instances(2350, 'cable')
  private near = new Instances(337)
  private leaves = new Instances(488, 'foliage')
  constructor(root: T.Group, u: Rig, city: City) {
    crossings(city, this.far, this.cables)
    for (const t of city.towers) if (t.kind === 'crown') crown(t, this.far)
    streets(city, this.near, this.leaves)
    for (const g of [this.far, this.near, this.leaves, this.cables]) g.create(root, u)
  }
  update(p: T.Vector3, frustum: T.Frustum, light: boolean) {
    this.far.update(p, frustum, light)
    this.cables.update(p, frustum, light)
    this.near.update(p, frustum, light)
    this.leaves.update(p, frustum, light)
  }
}
