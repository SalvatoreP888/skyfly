import * as T from 'three'
import { AVENUE, BLOCK, banks, type City } from '../sim/city'
import { random } from '../sim/math'
import { common, type Rig } from './atmosphere'

// Street traffic is visual scale reference. Keep clear space down the middle
// of the starting avenue and synchronize the two crossing directions.
const colors = [0xf8af2a, 0xe3e4e1, 0x708498, 0x1e3147, 0xebebed, 0xa13b2d, 0x293241, 0x515966, 0xec9c23]
type Lane = {
  axis: 'x' | 'z'
  along: number
  across: number
  direction: number
  distance: number
  y: number
  loop: number
  offset: number
  paint: T.Color
}

function car() {
  const pos: number[] = [],
    normals: number[] = [],
    paints: number[] = [],
    index: number[] = []
  function part(x: number, y: number, z: number, shape: T.BufferGeometry, paint: number, angle = 0) {
    const { position, normal } = shape.attributes
    const count = position.count
    const first = pos.length / 3
    shape.rotateZ(angle)
    for (let i = 0; i < count; i++) {
      pos.push(x + position.getX(i), y + position.getY(i), z + position.getZ(i))
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i))
      paints.push(paint)
    }
    for (const k of shape.index!.array) index.push(k + first)
  }
  const box = (x: number, y: number, z: number, w: number, h: number, d: number, paint: number) => {
    part(x, y, z, new T.BoxGeometry(w, h, d), paint)
  }
  box(0, 0.033, 0, 2.07, 0.014, 4.4, 6)
  box(0, 0.58, 0, 1.82, 0.53, 4.36, 0)
  box(0, 0.38, 0, 1.8, 0.15, 4.43, 1)
  box(0, 0.84, 0, 1.79, 0.15, 4.23, 0)
  const glass = new T.BoxGeometry(1.71, 0.62, 2.95)
  const v = glass.attributes.position
  for (let i = 0; i < v.count; i++)
    if (v.getY(i) > 0) {
      v.setZ(i, 0.61 * v.getZ(i) + 0.14)
      v.setX(i, 0.86 * v.getX(i))
    }
  glass.computeVertexNormals()
  part(0, 1.17, 0.12, glass, 2)
  box(0, 1.485, 0.26, 1.48, 0.094, 1.87, 0)
  box(0, 1.63, 0.38, 0.78, 0.23, 0.25, 5)
  box(0, 0.64, -2.2, 0.86, 0.2, 0.04, 1)
  box(0, 0.6, 2.2, 0.58, 0.22, 0.04, 5)
  for (const s of [-1, 1]) {
    box(s * 0.66, 0.72, -2.2, 0.41, 0.17, 0.099, 3)
    box(s * 0.66, 0.72, 2.2, 0.4, 0.2, 0.099, 4)
    box(s * 0.946, 1.004, -0.91, 0.22, 0.14, 0.13, 0)
    for (const d of [-1, 1]) {
      part(s * 0.87, 0.33, d * 1.42, new T.CylinderGeometry(0.31, 0.31, 0.23, 8), 1, Math.PI / 2)
      part(s * 0.99, 0.33, d * 1.42, new T.CylinderGeometry(0.183, 0.183, 0.04, 8), 7, Math.PI / 2)
    }
  }
  const g = new T.InstancedBufferGeometry()
  g.setIndex(index)
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new T.Float32BufferAttribute(normals, 3))
  g.setAttribute('finish', new T.Float32BufferAttribute(paints, 1))
  return g
}

export class Traffic {
  private cars: T.Mesh<T.InstancedBufferGeometry, T.ShaderMaterial>
  private lanes: Lane[] = []
  private stream = new T.InstancedInterleavedBuffer(new Float32Array(256 * 8), 8)
  private bounds = new T.Sphere(new T.Vector3(), 2.75)
  constructor(
    root: T.Group,
    private u: Rig,
    city: City,
  ) {
    const r = random(334)
    const lane = (axis: 'x' | 'z', across: number, lo: number, hi: number, direction: number, y = 0) => {
      const distance = axis === 'x' ? AVENUE : BLOCK
      const loop = hi - lo
      for (let i = 0; i < loop; i++) {
        if (y === 0 && i !== 9 && r() > (axis === 'x' ? 0.34 : 0.67)) continue
        const offset = i + (axis === 'x' ? 0.5 : 0) + (r() - 0.5) * 0.35
        const color = i === 9 ? colors[0] : colors[Math.floor(r() * colors.length)]
        this.lanes.push({
          axis,
          across,
          along: lo,
          direction,
          distance,
          offset,
          y,
          loop,
          paint: new T.Color(color).convertLinearToSRGB(),
        })
      }
    }
    for (const dir of [-1, 1]) {
      for (let i = -6; i <= 6; i++) {
        let lo = 0,
          hi = 0
        const x = i * AVENUE
        const good = (row: number) => {
          const [a, b] = banks(row)
          return a <= x && x <= b
        }
        while (lo > -39 && good(lo - 1)) lo--
        while (hi < 39 && good(hi + 1)) hi++
        lane('z', x - dir * 5.06, lo - 0.5, hi + 0.5, dir)
        lane('z', x - dir * 8.11, lo - 0.5, hi + 0.5, dir)
      }
      for (let row = -37; row < 38; row++) {
        const left = banks(row),
          right = banks(row + 1)
        lane(
          'x',
          (row + 0.5) * BLOCK + dir * 4.82,
          Math.max(left[0], right[0]) / AVENUE,
          Math.min(left[1], right[1]) / AVENUE,
          dir,
        )
      }
      for (const b of city.bridge)
        if (b.w > 100) {
          const lo = (b.x - 0.5 * b.w) / AVENUE
          lane('x', b.z + dir * 5, lo, lo + Math.floor(b.w / AVENUE), dir, 43)
        }
    }
    const g = car()
    this.stream.setUsage(T.DynamicDrawUsage)
    g.setAttribute('center', new T.InterleavedBufferAttribute(this.stream, 3, 0))
    g.setAttribute('heading', new T.InterleavedBufferAttribute(this.stream, 2, 3))
    g.setAttribute('paint', new T.InterleavedBufferAttribute(this.stream, 3, 5))
    const material = new T.ShaderMaterial({
      uniforms: u,
      vertexShader:
        common +
        `
      attribute float finish;
      attribute vec3 center,paint;
      attribute vec2 heading;
      varying vec3 color;
      void main(){
        mat2 rotate=mat2(-heading.y,heading.x,-heading.x,-heading.y);
        vec3 world=position;
        world.xz=rotate*world.xz;
        world+=center;
        vec3 n=normal;
        n.xz=rotate*n.xz;
        vec3 view=world-cameraPosition;
        float d=length(view);
        vec3 dir=view/d;
        float lit=lightAt(center+vec3(0.,1.5,0.));
        float day=lit*max(0.,dot(sun,n));
        vec3 face=paint*(shade*(.79+.27*n.y)+direct*day);
        vec3 glass=mix(vec3(.032,.051,.087),dome(reflect(dir,n))*.64,smoothstep(.03,.45,reflect(dir,n).y));
        if(finish==1.)face=vec3(.058,.062,.074);
        else if(finish==2.)face=glass;
        else if(finish==3.)face=vec3(1.94,1.87,1.4);
        else if(finish==4.)face=vec3(1.53,.094,.029);
        else if(finish==5.){
          face=vec3(1.,.89,.57);
          if(position.y>1.5&&paint.g>=.74)world.y-=.26;
          if(position.y>1.5&&paint.r<.9)world.y-=.26;
        }else if(finish==6.)face=vec3(.039,.054,.069);
        else if(finish==7.)face=vec3(.49,.52,.58);
        else face+=.087*paint+vec3(.043);
        color=localHaze(face,dir,d,world.y);
        gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
      }`,
      fragmentShader: `varying vec3 color;void main(){gl_FragColor=vec4(color,1.);}`,
    })
    this.cars = new T.Mesh(g, material)
    this.cars.frustumCulled = false
    root.add(this.cars)
  }
  update(p: T.Vector3, frustum: T.Frustum, light: boolean) {
    const range = light ? 170 : 450
    const buf = this.stream.array
    let n = 0
    if (p.y < range && Math.abs(p.x) < 2750 && Math.abs(p.z) < 4400) {
      const time = this.u.clock.value / 10.3
      for (const c of this.lanes) {
        const xAxis = c.axis === 'x'
        if (Math.abs(c.across - (xAxis ? p.z : p.x)) > range) continue
        const offset = time * c.direction + c.offset
        const along = c.distance * (c.along + offset - Math.floor(offset / c.loop) * c.loop)
        const center = this.bounds.center.set(xAxis ? along : c.across, c.y, xAxis ? c.across : along)
        if (center.distanceToSquared(p) > range * range || !frustum.intersectsSphere(this.bounds)) continue
        buf[n++] = center.x
        buf[n++] = center.y
        buf[n++] = center.z
        buf[n++] = xAxis ? c.direction : 0
        buf[n++] = xAxis ? 0 : c.direction
        buf[n++] = c.paint.r
        buf[n++] = c.paint.g
        buf[n++] = c.paint.b
        if (n >= buf.length) break
      }
    }
    this.cars.visible = n > 0
    if (!n) return
    this.cars.geometry.instanceCount = n / 8
    this.stream.clearUpdateRanges()
    this.stream.addUpdateRange(0, n)
    this.stream.needsUpdate = true
  }
}
