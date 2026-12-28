import * as T from 'three'
import { Batch, type P } from './batch'
import { Sky, AIR } from './sky'
import { World, bridge, wrap, strips } from '../simulation/world'
import { rng, TAU, smooth, clamp, mix } from '../simulation/math'
import { airfield, makeShadow } from './airfields'
import { forest } from './woodland'
import { Grounds, village } from './grounds'
import { type Flyer } from '../simulation/flight'
import { Course, GATES } from '../simulation/course'

const CREAM = 0xc7c4b9,
  RED = 0xad482b,
  INK = 0x263f50,
  SEA = 0x488f9e
const VERT = `
attribute vec3 color; varying vec3 vLit;
void main(){
  vec3 at=(modelMatrix*vec4(position,1.)).xyz;
  vec3 n=mat3(modelMatrix)*normal;
  float dotSun=clamp(dot(n,uSun),0.,1.);
  vec3 cool=mix(vec3(.486,.539,.61),vec3(.39,.414,.529),uGold);
  vec3 warm=mix(vec3(.84,.791,.704),vec3(1.14,.728,.389),uGold);
  vec3 rgb=color*(cool*(.87+.16*n.y)+warm*dotSun);
  vLit=haze(rgb,at-cameraPosition);
  gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
}`
const FRAG = `varying vec3 vLit;void main(){gl_FragColor=vec4(vLit,1.);}`

function suspensionBridge(world: World, b: Batch, grounds: Grounds) {
  const { h, width, x, z, tower } = bridge,
    R = width / 2
  const deck = 0x3b5059,
    red = 0x9f402a,
    cap = 0xf9aa66
  b.box(deck, x, h - 3.9, z, width, 7.8, 25)
  b.box(0xf1c26c, x, h + 0.053, z, width, 0.108, 0.41)
  for (const s of [-1, 1]) {
    b.box(red, x, h - 2, z + s * 12.3, width, 6, 1.8)
    b.box(CREAM, x, h + 0.09, z + s * 10, width, 0.21, 0.49)
    for (const k of [-1, 1]) {
      const xx = x + k * 460,
        zz = z + s * 12.2
      b.box(red, xx, tower * 0.5, zz, 20, tower, 8.5)
      b.box(cap, xx, tower - 3.57, zz, 20.3, 2.9, 8.7)
      b.box(INK, xx, 8.5, zz, 33, 17, 14.9)
      b.box(0xde5732, xx, tower - 6, z, 15, 9, 24)
      b.box(red, xx, h - 14, z, 14, 13, 26)
      b.box(red, xx, 52, z, 13, 8, 26)
      grounds.shade(xx, zz, tower * 0.4, 12)
    }
    for (const [left, right, minH, maxH, mode] of [
      [-R, -460, h + 3, tower, 0],
      [-460, 460, h + 24, tower, 1],
      [460, R, h + 3, tower, 2],
    ]) {
      const at = (i: number): P => {
        const u = i / 32,
          t = mode === 0 ? u : mode === 1 ? 2 * u - 1 : 1 - u
        return [x + mix(left, right, u), mix(minH, maxH - 1, t * t), z + s * 12.55]
      }
      for (let i = 0; i < 32; i++) {
        const a = at(i),
          q = at(i + 1)
        b.rod(red, a, q, 1.73, 1.73, 8)
        if (i) b.rod(0xe9976c, a, [a[0], h, a[2]], 0.566, 0.566, 6)
      }
    }
  }
  for (const d of [-991, -820, -640, 640, 820, 991]) {
    b.box(0x788783, x + d, (h - 9) / 2, z, 13, h - 6, 21)
    world.addObstacle(x + d, z, 10, h, 'Bridge pier')
    grounds.shade(x + d, z, h * 0.45, 9)
  }
}
function lighthouse(w: World, b: Batch, x: number, z: number, grounds: Grounds) {
  const y = w.height(x, z)
  grounds.shade(x, z, 50, 9)
  b.rod(0x888484, [x, y - 6, z], [x, y + 1, z], 18, 15, 15)
  for (let j = 0; j < 4; j++) {
    b.rod(j % 2 === 0 ? CREAM : RED, [x, y + 1 + j * 11, z], [x, y + 12 + j * 11, z], 8 - j, 7 - j, 16)
  }
  b.rod(INK, [x, y + 45, z], [x, y + 47, z], 7, 7, 16)
  b.rod(0xffdf82, [x, y + 47, z], [x, y + 53, z], 4.8, 4.8, 16)
  for (let j = 0; j < 8; j++) {
    const u = x + Math.cos((j * TAU) / 8) * 4.9,
      v = z + Math.sin((j * TAU) / 8) * 4.9
    b.rod(INK, [u, y + 47, v], [u, y + 53, v], 0.29, 0.29, 5)
  }
  b.rod(RED, [x, y + 53, z], [x, y + 58, z], 6, 0.58, 16)
  b.rod(INK, [x, y + 55, z], [x, y + 62, z], 0.16)
  b.box(CREAM, x + 12, y + 3, z, 10, 8, 14)
  b.box(RED, x + 12, y + 7.6, z, 12, 1.48, 16)
  w.addObstacle(x, z, 6.1, y + 59, 'Lighthouse')
}
function turbine(w: World, b: Batch, x: number, z: number, height: number, grounds: Grounds) {
  const y = w.height(x, z)
  grounds.shade(x, z, height, 7)
  b.rod(CREAM, [x, y - 8, z], [x, y + height, z], 3.4, 1.5, 8)
  b.box(CREAM, x, y + height, z, 4.65, 4.65, 10)
  b.ball(0xf5f5d3, x, y + height, z + 5, 3)
  w.addObstacle(x, z, 3, y + height + 2, 'Wind turbine')
  w.addObstacle(x, z, 10, y + height + 27, 'Turbine blades', y + height - 26)
  return new T.Vector3(x, y + height, z + 5.5)
}
function boats(w: World, b: Batch, seed: number, cx: number, cz: number, count: number) {
  const r = rng(seed)
  for (let i = 0; i < count; i++) {
    const x = cx + r() * 1640 - 820,
      z = cz + r() * 1940 - 970
    if (w.height(x, z) > -7) continue
    const yaw = r() * TAU,
      size = 0.58 + r() * 0.79
    b.transform = new T.Matrix4()
      .makeRotationY(yaw)
      .scale(new T.Vector3(size, size, size))
      .setPosition(x, 0, z)
    b.box(INK, 0, 0.7, 0, 4.75, 1.9, 14)
    b.box(CREAM, 0, 1.6, 0, 4.85, 0.7, 14.5)
    b.tri(CREAM, [-2.4, 1.94, -7], [2.4, 1.94, -7], [0, 1.94, -11.8], true)
    b.box(SEA, 0, 2.43, 0.86, 3.55, 1.23, 5.76)
    b.rod(INK, [0, 1.91, 0], [0, 19, 0], 0.123, 0.123, 5)
    b.tri(i % 2 ? 0xf5ce56 : CREAM, [0, 18.8, 0], [0, 3.2, 8.6], [0.83, 3.2, 0.58], true)
    b.tri(i % 3 ? CREAM : RED, [0.14, 18.2, -0.37], [1.45, 3.63, -0.41], [0.14, 3.35, -6.81], true)
    if (i % 4 === 0) {
      b.tri(0x91e8df, [-2, 0.3, 3], [-6, 0.33, 24], [-2.69, 0.31, 16], true)
      b.tri(0x91e8df, [2, 0.32, 3], [6, 0.34, 24], [2.69, 0.33, 16], true)
    }
    w.addObstacle(x, z, 2.52 * size, 19 * size, 'Sailboat')
    b.transform = undefined
  }
}
export class Scenery {
  grounds = new Grounds()
  groups: { object: T.Object3D; x: number; z: number; range: number }[] = []
  rotors: T.Mesh[] = []
  trees: ReturnType<typeof forest>
  shadow = makeShadow()
  rings: T.Group[] = []
  ringBrightMat!: T.MeshBasicMaterial
  constructor(
    readonly scene: T.Scene,
    readonly w: World,
    readonly sky: Sky,
  ) {
    const mat = new T.ShaderMaterial({
      uniforms: sky.uniforms,
      vertexShader: AIR + VERT,
      fragmentShader: FRAG,
    })
    for (const s of strips) this.add(airfield(s, w, sky, mat), s.x, s.z, 9200)
    const main = new Batch(false)
    suspensionBridge(w, main, this.grounds)
    lighthouse(w, main, 763, 132, this.grounds)
    lighthouse(w, main, 434, -1293, this.grounds)
    lighthouse(w, main, 2896, 930, this.grounds)
    for (const [cx, cz, nx, nz, seed] of [
      [443, 719, 12, 14, 423],
      [382, -717, 11, 15, 918],
      [2093, 109, 16, 12, 114],
      [765, 39, 7, 9, 31],
      [-701, 1750, 17, 11, 543],
    ]) {
      const b = new Batch(false)
      village(w, b, this.grounds, cx, cz, nx, nz, seed)
      this.add(new T.Mesh(b.finish().translate(-cx, 0, -cz), mat), cx, cz, 6200)
    }
    boats(w, main, 9284, 1280, 811, 11)
    boats(w, main, 8276, 1676, -2088, 7)
    boats(w, main, 268, 3196, 372, 7)
    const blades = new Batch(false)
    for (let j = 0; j < 3; j++) {
      blades.transform = new T.Matrix4().makeRotationZ((j * TAU) / 3)
      blades.rod(CREAM, [0, 1, 0], [0.89, 30, 0], 1.52, 0.75, 5)
      blades.rod(RED, [0.89, 30, 0], [1.27, 35, 0], 0.75, 0.32, 5)
    }
    const prop = blades.finish()
    for (let i = 0; i < 8; i++) {
      const at = turbine(w, main, -737 - 84 * i, 1298 - i * 170, 79 + 8 * Math.sin(i), this.grounds)
      const rotor = new T.Mesh(prop, mat)
      rotor.position.copy(at)
      this.rotors.push(rotor)
      this.add(rotor, at.x, at.z, 11800)
    }
    this.add(new T.Mesh(main.finish(), mat), 0, 0, 11800)
    for (const [cx, cz] of [
      [7600, -6810],
      [-5330, 7780],
      [6320, 5080],
      [-8140, 1540],
      [8360, -4710],
      [-3080, 7280],
    ]) {
      const outer = new Batch(false)
      village(w, outer, this.grounds, cx, cz, 22, 17, Math.abs(cx))
      boats(w, outer, Math.abs(cz), cx + 710, cz + 530, 8)
      const model = outer.finish().translate(-cx, 0, -cz)
      this.add(new T.Mesh(model, mat), cx, cz, 6600)
    }
    this.trees = forest(w, sky, this.grounds)
    for (const t of this.trees) scene.add(t.mesh)
    scene.add(this.shadow)
    const ringGeo = new T.TorusGeometry(1, 0.036, 10, 128)
    const bright = new T.MeshBasicMaterial({ color: 0xffb225 })
    this.ringBrightMat = bright
    const rim = new T.MeshBasicMaterial({ color: 0xfff6da })
    const trace = new T.MeshBasicMaterial({
      color: 0xfbe9af,
      transparent: true,
      opacity: 0.49,
      depthWrite: false,
    })
    const traceFar = new T.MeshBasicMaterial({
      color: 0xfbe9af,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
    })
    const stripe = new T.TorusGeometry(1, 0.038, 8, 10, Math.PI * 0.095)
    for (let i = 0; i < 3; i++) {
      const g = new T.Group()
      g.add(new T.Mesh(ringGeo, i === 0 ? bright : i === 2 ? traceFar : trace))
      if (!i)
        for (let j = 0; j < 8; j++) {
          const m = new T.Mesh(stripe, rim)
          m.rotation.z = j * Math.PI * 0.25 - 0.15
          g.add(m)
        }
      this.rings.push(g)
      scene.add(g)
    }
  }
  add(object: T.Object3D, x: number, z: number, range: number) {
    this.groups.push({ object, x, z, range })
    this.scene.add(object)
  }
  update(cam: T.Camera, t: number, f: Flyer, c: Course, menu: boolean, detail: number) {
    const { x, z } = cam.position
    for (const item of this.groups) {
      const dx = wrap(item.x - x),
        dz = wrap(item.z - z)
      const limit = detail === 0 ? Math.min(item.range, 7000) : item.range
      item.object.visible = dx * dx + dz * dz < limit * limit
      item.object.position.x = dx + x
      item.object.position.z = dz + z
    }
    for (let i = 0; i < this.rotors.length; i++)
      this.rotors[i].rotation.z = 1.3 * i + t * (0.5 + (i % 4) * 0.07)
    // Tree fade ends exactly at each tier's cutoff; thinning is gradual.
    const treeFar = detail === 0 ? 3270 : detail === 1 ? 4720 : 5650
    const treeRet = detail === 0 ? 0.25 : detail === 1 ? 0.58 : 0.82
    if (this.trees.length)
      (this.trees[0].mesh.material.uniforms.uTreeFar as { value: number }).value = treeFar
    for (const o of this.trees) {
      const dx = wrap(o.x - x),
        dz = wrap(o.z - z),
        dist = Math.hypot(dx, dz)
      o.mesh.visible = dist < treeFar
      if (!o.mesh.visible) continue
      o.mesh.position.set(dx + x, 0, dz + z)
      const ret = dist < 1680 ? 1 : 1 - (1 - treeRet) * smooth(1680, treeFar, dist)
      const count = Math.ceil(o.count * ret)
      o.mesh.geometry.setDrawRange(0, count * 6)
    }
    for (let i = 0; i < this.rings.length; i++) {
      const g = this.rings[i],
        target = GATES[c.index + i]
      g.visible = !!target && !menu && f.mode === 'course'
      if (!g.visible) continue
      g.position.copy(target.pos)
      g.scale.setScalar(target.r)
      g.rotation.y = Math.atan2(target.normal.x, target.normal.z)
      if (i === 0) {
        // Slowly rotating rim stripes + gentle next-gate pulse.
        for (let j = 1; j < g.children.length; j++)
          g.children[j].rotation.z = (j - 1) * Math.PI * 0.25 - 0.15 + t * 0.35
        this.ringBrightMat.color.setHex(0xffb225).multiplyScalar(0.92 + 0.12 * Math.sin(t * 3.2))
      }
    }
    // Fake ground shadow for aircraft only (the suit has its own FX glow):
    // sun-azimuth offset, gentle-slope gate so the flat decal never slices hills.
    let shadowOk = !menu && f.plane.kind !== 'suit' && f.agl < 115
    if (shadowOk) {
      const sun = this.sky.uniforms.uSun.value
      const sx = f.pos.x - sun.x * f.agl * 0.45
      const sz = f.pos.z - sun.z * f.agl * 0.45
      const hc = Math.max(0, f.world.height(sx, sz))
      shadowOk =
        Math.abs(Math.max(0, f.world.height(sx + 3, sz)) - hc) < 2 &&
        Math.abs(Math.max(0, f.world.height(sx, sz + 3)) - hc) < 2 &&
        Math.abs(Math.max(0, f.world.height(sx - 3, sz - 3)) - hc) < 2
      if (shadowOk) {
        this.shadow.position.set(sx, hc + 0.18, sz)
        this.shadow.rotation.y = -f.course
        this.shadow.material.opacity = 0.42 * (1 - smooth(1, 115, f.agl))
        const widen = 1 + f.agl * 0.004
        this.shadow.scale.x = clamp(Math.cos(f.bank), 0.3, 1) * widen
        this.shadow.scale.z = widen
      }
    }
    this.shadow.visible = shadowOk
  }
}
