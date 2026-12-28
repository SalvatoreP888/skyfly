import * as T from 'three'
import { Batch, canvasMap } from './batch'
import { economyCoat } from './aircraft'
import type { Sky } from './sky'
import { Flight } from '../simulation/flight'
import { clamp, TAU } from '../simulation/math'

type Ctx = CanvasRenderingContext2D
const pale = '#e6f2f7',
  orange = '#ffb234'
function dot(g: Ctx, x: number, y: number, r: number, c: string) {
  g.fillStyle = c
  g.beginPath()
  g.arc(x, y, r, 0, TAU)
  g.fill()
}
function text(g: Ctx, t: string, x: number, y: number, size = 14, c = pale) {
  g.font = '600 ' + size + 'px Outfit'
  g.fillStyle = c
  g.textAlign = 'center'
  g.fillText(t, x, y)
}
function hand(g: Ctx, angle: number, v: number, c = pale) {
  g.save()
  g.rotate(angle)
  g.fillStyle = c
  g.beginPath()
  g.moveTo(-4, 17)
  g.lineTo(4, 17)
  g.lineTo(2, -v)
  g.lineTo(-2, -v)
  g.fill()
  dot(g, 0, 0, 6, '#bac7c6')
  dot(g, 0, 0, 3, '#263747')
  g.restore()
}
function dial(g: Ctx, x: number, y: number, r: number) {
  g.save()
  g.translate(x, y)
  g.scale(r / 100, r / 100)
  dot(g, 0, 0, 102, '#14202a')
  dot(g, 0, 0, 98, '#67727a')
  dot(g, 0, 0, 95, '#263540')
  const glass = g.createLinearGradient(-50, -94, 62, 42)
  glass.addColorStop(0, '#1a222a')
  glass.addColorStop(0.5, '#0d1319')
  glass.addColorStop(1, '#11181c')
  g.fillStyle = glass
  g.beginPath()
  g.arc(0, 0, 89, 0, TAU)
  g.fill()
  for (const x of [-67, 67])
    for (const y of [-67, 67]) {
      dot(g, x, y, 4.5, '#1b232a')
      g.fillStyle = '#88939a'
      g.fillRect(x - 2, y - 0.82, 4, 1.6)
    }
}
function ticks(g: Ctx, n: number, major: number, start: number, end: number, step: number) {
  for (let i = 0; i <= n; i++) {
    g.save()
    g.rotate(start + ((end - start) * i) / n)
    const bold = i % major === 0
    g.fillStyle = pale
    g.fillRect(bold ? -1.7 : -0.8, -84, bold ? 3.4 : 1.6, bold ? 11 : 6)
    if (bold) {
      g.translate(0, -60)
      g.rotate(-start - ((end - start) * i) / n)
      text(g, String(i * step), 0, 5, 15)
    }
    g.restore()
  }
}
function instruments(g: Ctx, f: Flight) {
  const bezel = g.createLinearGradient(0, 0, 0, 290)
  bezel.addColorStop(0, '#0b1016')
  bezel.addColorStop(0.21, '#283139')
  bezel.addColorStop(0.73, '#242d32')
  bezel.addColorStop(1, '#0e1217')
  g.fillStyle = bezel
  g.fillRect(0, 0, 1280, 360)
  g.fillStyle = '#1b2937'
  g.fillRect(0, 280, 1280, 90)
  g.fillStyle = '#121f2a'
  g.fillRect(0, 266, 1280, 12)
  for (const x of [25, 243, 471, 810, 1044, 1255])
    for (const y of [26, 244]) {
      dot(g, x, y, 7, '#657786')
      dot(g, x, y, 5, '#364b5c')
      g.fillStyle = '#9aabb4'
      g.fillRect(x - 4, y - 1, 8, 2)
    }
  dial(g, 134, 133, 103)
  g.strokeStyle = '#5bba9c'
  g.lineWidth = 4
  g.beginPath()
  g.arc(0, 0, 87, -2.85, -0.16)
  g.stroke()
  const maxKt = f.plane.dial
  ticks(g, 40, 4, -2.54, 2.54, maxKt / 40)
  text(g, 'KNOTS', 0, 34, 12, orange)
  hand(g, -2.54 + 5.08 * clamp((f.speed * 1.94384) / maxKt), 79)
  g.restore()
  dial(g, 357, 133, 101)
  g.save()
  g.rotate(-f.heading)
  for (let j = 0; j < 72; j++) {
    g.fillStyle = pale
    g.fillRect(-1, -83, j % 6 ? 1.3 : 3, j % 6 ? 6 : 11)
    if (j % 6 === 0)
      text(g, j % 18 === 0 ? 'NESW'[j / 18] : String(j / 2), 0, -51, 18, j % 18 === 0 ? orange : pale)
    g.rotate(TAU / 72)
  }
  g.restore()
  g.fillStyle = orange
  g.fillRect(-2, -41, 4, 72)
  g.fillRect(-34, -12, 68, 5)
  g.fillRect(-13, 24, 26, 4)
  g.restore()
  dial(g, 640, 145, 113)
  g.save()
  g.beginPath()
  g.arc(0, 0, 86, 0, TAU)
  g.clip()
  g.rotate(-f.bank)
  g.translate(0, clamp(f.pitch * 135, -98, 98))
  g.fillStyle = '#4898be'
  g.fillRect(-120, -222, 240, 222)
  g.fillStyle = '#976446'
  g.fillRect(-120, 0, 240, 222)
  for (let i = -4; i <= 4; i++) {
    const w = i === 0 ? 200 : i % 2 ? 26 : 52
    g.fillStyle = pale
    g.fillRect(-w / 2, i * 15 - 1, w, 2)
  }
  g.restore()
  g.fillStyle = orange
  g.fillRect(-67, -3, 53, 6)
  g.fillRect(14, -3, 53, 6)
  dot(g, 0, 0, 4, orange)
  for (let k = -5; k <= 5; k++) {
    g.save()
    g.rotate((k * Math.PI) / 12)
    g.fillStyle = pale
    g.fillRect(-1, -85, 2, k % 2 ? 6 : 13)
    g.restore()
  }
  g.restore()
  dial(g, 925, 133, 101)
  const feet = f.pos.y * 3.28084
  ticks(g, 49, 5, 0, TAU * 0.98, 0.2)
  text(g, 'ALT', 0, -22, 15)
  text(g, 'FEET', 0, 33, 12, orange)
  hand(g, feet * 0.0001 * TAU, 46, orange)
  hand(g, feet * 0.001 * TAU, 79)
  g.restore()
  dial(g, 1147, 133, 103)
  g.save()
  g.rotate(-Math.PI / 2)
  for (let i = -20; i <= 20; i++) {
    g.save()
    g.rotate(i * 0.135)
    g.fillStyle = pale
    g.fillRect(-1.2, -84, 2.4, i % 5 === 0 ? 12 : 6)
    if (i % 5 === 0) {
      g.translate(0, -56)
      g.rotate(Math.PI * 0.5 - i * 0.135)
      text(g, '' + Math.abs(i), 0, 4, 17)
    }
    g.restore()
  }
  g.restore()
  text(g, 'UP', 4, -28, 12)
  text(g, 'DOWN', 4, 34, 12)
  hand(g, -Math.PI * 0.5 + clamp(f.vel.y * 0.266, -2.7, 2.7), 74)
  g.restore()
  for (let j = 0; j < 6; j++) {
    dot(g, 78 + j * 58, 323, 16, '#0e1b24')
    dot(g, 78 + j * 58, 323, 12, j === 4 ? (f.burner > 0.5 ? '#e1543e' : '#54626e') : '#87949e')
  }
  text(g, f.plane.name.toUpperCase(), 640, 332, 25)
  for (let i = 0; i < 10; i++) {
    g.fillStyle = f.throttle * 10 > i ? orange : '#526371'
    g.fillRect(924 + 27 * i, 308, 21, 21)
  }
  if (f.plane.boost > 1) text(g, 'AB', 1218, 324, 17, f.burner > 0.5 ? orange : '#526371')
}
export class Cockpit {
  scene = new T.Scene()
  wings: T.Group[] = []
  camera = new T.PerspectiveCamera(72, 1, 0.026, 40)
  panel: T.CanvasTexture
  hood: T.Mesh
  rim: T.Mesh
  last = -1
  private skyRef?: Sky
  private wingSwaps: { mesh: T.Mesh; high: T.Material; low?: T.Material }[] = []
  private lastDetail = -1
  bindSky(sky: Sky) {
    this.skyRef = sky
  }
  constructor() {
    this.scene.add(new T.HemisphereLight(0xe9f4ff, 0x829499, 1.62))
    const light = new T.DirectionalLight(0xffedc3, 1.86)
    light.position.set(0.45, 0.59, -0.96)
    this.scene.add(light)
    const b = new Batch(),
      dark = 0x152431,
      metal = 0x657582
    this.hood = new T.Mesh(
      new T.SphereGeometry(1, 32, 20),
      new T.MeshPhongMaterial({ shininess: 43, specular: 0x495558 }),
    )
    this.hood.scale.set(0.492, 0.38, 1.71)
    this.hood.position.set(0, -0.813, -1.83)
    this.scene.add(this.hood)
    // The lower dash and cowl are geometry. The panel is one dynamic texture.
    b.box(0x17212b, 0, -0.538, -0.78, 1.46, 0.596, 0.249)
    b.box(0x0d161e, 0, -0.767, -0.65, 2.59, 0.46, 0.49)
    for (const side of [-1, 1]) b.box(0x0b141a, side * 0.912, -0.593, -0.239, 0.549, 0.63, 1.73)
    b.box(0x111924, 0, -0.246, -0.8, 1.39, 0.057, 0.34)
    b.rod(0x111820, [-0.706, -0.236, -0.64], [0.706, -0.236, -0.64], 0.026, 0.026, 18)
    b.rod(0x44525b, [-0.68, -0.251, -0.616], [0.68, -0.251, -0.616], 0.0015, 0.0015, 6)
    for (const side of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        b.rod(
          0x282d30,
          [side * 0.545, -0.326 - 0.063 * i, -0.65],
          [side * 0.545, -0.326 - 0.063 * i, -0.621],
          0.026,
          0.026,
          14,
        )
        b.rod(
          i === 0 ? 0xb24627 : 0x73777b,
          [side * 0.545, -0.326 - 0.063 * i, -0.628],
          [side * 0.545, -0.326 - 0.063 * i, -0.611],
          0.019,
          0.018,
          18,
        )
        b.box(0x202327, side * 0.545, -0.326 - 0.063 * i, -0.61, 0.004, 0.022, 0.002, 0, 0, 0.33 * i - 0.6)
      }
    }
    for (const sign of [-1, 1]) {
      b.rod(dark, [sign * 0.709, -0.36, -0.44], [sign * 0.586, 0.945, -0.91], 0.04, 0.031, 10)
      b.rod(metal, [sign * 0.674, -0.39, -0.461], [sign * 0.556, 0.945, -0.915], 0.013, 0.009)
      b.rod(dark, [sign * 0.68, -0.33, -0.634], [sign * 0.68, -0.129, 0.142], 0.088, 0.072)
      b.rod(metal, [sign * 0.68, -0.264, -0.634], [sign * 0.69, -0.08, 0.14], 0.025, 0.016)
    }
    this.rim = new T.Mesh(b.finish(), new T.MeshPhongMaterial({ vertexColors: true }))
    this.scene.add(this.rim)
    this.panel = canvasMap(1280, 360, () => {})
    this.panel.generateMipmaps = true
    this.panel.minFilter = T.LinearMipmapLinearFilter
    this.panel.anisotropy = 4
    const dash = new T.Mesh(new T.PlaneGeometry(1.004, 0.282), new T.MeshBasicMaterial({ map: this.panel }))
    dash.position.set(0, -0.393, -0.643)
    dash.rotation.x = -0.073
    this.scene.add(dash)
  }
  attachWings(meshes: T.Mesh[], highWing: boolean, clip = 2 * 32 * 6) {
    const group = new T.Group()
    for (const wing of meshes) {
      // Exclude the innermost rows, which are hidden by the cabin.
      // The high-wing windscreen starts ahead of the wing spar.
      const outside = wing.geometry.clone()
      outside.setDrawRange(clip, Infinity)
      const mesh = new T.Mesh(outside, wing.material)
      mesh.position.set(0, -0.812, 0.138)
      group.add(mesh)
      this.wingSwaps.push({ mesh, high: mesh.material as T.Material })
    }
    if (highWing) {
      const bars = new Batch()
      for (const side of [-1, 1]) {
        bars.rod(0xb6b9b1, [side * 0.51, -1.13, -0.09], [side * 3.52, 0.102, -0.442], 0.048)
        bars.rod(0xb6b9b1, [side * 0.51, -1.13, -0.09], [side * 3.52, 0.102, 0.48], 0.048)
      }
      const barsMesh = new T.Mesh(bars.finish(), new T.MeshPhongMaterial({ vertexColors: true }))
      group.add(barsMesh)
      this.wingSwaps.push({ mesh: barsMesh, high: barsMesh.material })
      group.position.set(0, 0.105, 0.294)
    }
    this.wings.push(group)
    this.scene.add(group)
  }
  render(
    renderer: T.WebGLRenderer,
    f: Flight,
    aspect: number,
    orbit: number,
    elevation: number,
    t: number,
    detail = 2,
  ) {
    // Cockpit wing clones follow the chase-view economy swap.
    if (detail !== this.lastDetail) {
      this.lastDetail = detail
      if (this.skyRef)
        for (const s of this.wingSwaps) {
          if (detail === 0) {
            if (!s.low && (s.high as T.MeshPhongMaterial).isMeshPhongMaterial)
              s.low = economyCoat(s.high as T.MeshPhongMaterial, this.skyRef)
            if (s.low) s.mesh.material = s.low
          } else s.mesh.material = s.high
        }
    }
    if (t - this.last > 1 / 24 || this.last > t || this.last < 0) {
      instruments(this.panel.image.getContext('2d')!, f)
      this.panel.needsUpdate = true
      this.last = t
    }
    for (let i = 0; i < this.wings.length; i++) this.wings[i].visible = i === f.craft
    this.camera.aspect = aspect
    this.camera.fov = aspect > 1 ? 78 : 87
    this.camera.rotation.set(-0.045 + elevation, orbit, 0, 'YXZ')
    this.camera.updateProjectionMatrix()
    ;(this.hood.material as T.MeshPhongMaterial).color.set(f.plane.paint)
    renderer.autoClear = false
    renderer.clearDepth()
    renderer.render(this.scene, this.camera)
    renderer.autoClear = true
  }
}
