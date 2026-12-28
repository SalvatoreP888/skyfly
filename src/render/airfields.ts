import * as T from 'three'
import { Batch, canvasMap } from './batch'
import { AIR, Sky } from './sky'
import { Airfield, fromStrip, World } from '../simulation/world'
import { rng, TAU } from '../simulation/math'

function asphalt(s: Airfield) {
  const random = rng(6434)
  return canvasMap(512, 4096, (g) => {
    g.fillStyle = '#505763'
    g.fillRect(0, 0, 512, 4096)
    for (let i = 0; i < 4200; i++) {
      g.fillStyle = i % 2 ? '#212d4040' : '#b6b4ab2d'
      g.fillRect(random() * 512, random() * 4096, random() * 3, random() * 2)
    }
    g.scale(512 / s.width, 4096 / s.length)
    g.translate(s.width / 2, 0)
    g.fillStyle = '#1c202d47'
    for (let i = 0; i < s.length; i += 9) g.fillRect(-s.width / 2, i, s.width, 0.153)
    for (let x = -s.width * 0.5; x < s.width / 2; x += 6) g.fillRect(x, 0, 0.055, s.length)
    g.fillStyle = '#f8f5e5'
    for (const side of [-1, 1]) g.fillRect(side * (s.width / 2 - 1.83) - 0.35, 0, 0.7, s.length)
    const count = Math.floor((s.length - 235) / 46)
    for (let i = 0; i < count; i++)
      g.fillRect(-0.575, s.length / 2 + (i - (count - 1) / 2) * 46 - 12, 1.15, 24)
    for (let side = 0; side < 2; side++) {
      g.save()
      if (!side) {
        g.translate(0, s.length)
        g.rotate(Math.PI)
      }
      g.fillStyle = '#fffdf1'
      g.fillRect(1.7 - s.width / 2, 5, s.width - 3.4, 1.49)
      for (const sign of [-1, 1]) {
        for (let k = 0; k < 6; k++) g.fillRect(sign * (2.37 + (k * (s.width - 8)) / 12) - 0.815, 12, 1.63, 29)
        g.fillRect(sign * s.width * 0.245 - 2.45, 160, 4.9, 34)
        for (let j = 0; j < 2; j++) g.fillRect(sign * (s.width * 0.21 + j * 3) - 0.74, 95, 1.48, 19)
        for (let j = 0; j < 2; j++) g.fillRect(sign * (s.width * 0.21 + j * 3) - 0.74, 269, 1.48, 19)
        g.fillRect(sign * s.width * 0.23 - 0.74, 362, 1.48, 18)
      }
      let code = side ? (s.number > 18 ? s.number - 18 : s.number + 18) : s.number
      g.save()
      // Face the arriving plane at each threshold.
      g.translate(0, 61)
      g.scale(-0.63, -1.35)
      g.font = 'italic 900 26px Barlow'
      g.textAlign = 'center'
      g.fillText(String(code).padStart(2, '0'), 0, 9, 26)
      g.restore()
      for (let j = 0; j < 202; j++) {
        const z = 114 + random() ** 1.4 * 250
        g.fillStyle = 'rgba(20,25,33,' + (0.027 + 0.09 * random()) + ')'
        g.fillRect((random() - 0.5) * 8, z, 0.15 + random() * 0.27, 12 + random() * 96)
      }
      g.restore()
    }
  })
}
const IRON = 0x435460,
  RED = 0xe24c32,
  PALE = 0xedeee2,
  DARK = 0x294454
export function airfield(s: Airfield, world: World, light: Sky, material: T.Material) {
  const group = new T.Group()
  group.rotation.y = -s.heading
  group.position.set(s.x, s.alt, s.z)
  const b = new Batch(false)
  const r = s.width * 0.5,
    L = s.length * 0.5
  const obstacle = (u: number, v: number, radius: number, h: number) => {
    const { x, z } = fromStrip(s, u, v)
    world.addObstacle(x, z, radius, s.alt + h, 'Airfield building')
  }
  const rw = new T.Mesh(
    new T.PlaneGeometry(s.width, s.length).rotateX(-Math.PI / 2),
    new T.ShaderMaterial({
      uniforms: { ...light.uniforms, uPaint: { value: asphalt(s) } },
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -3,
      vertexShader: `varying vec2 vUv;varying vec3 vPos;
      void main(){vUv=uv;vPos=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(vPos,1.);}`,
      fragmentShader:
        AIR +
        `varying vec2 vUv;varying vec3 vPos;uniform sampler2D uPaint;
      void main(){
        vec3 c=pow(texture2D(uPaint,vUv).rgb,vec3(.47));
        vec4 gravel=texture2D(uNoise,vPos.xz*.105);
        c+=.057*(gravel.r-.5)+.032*(gravel.a-.5);
        c*=mix(vec3(1.),vec3(1.1,.826,.74),uGold)*shade(vPos.xz);
        gl_FragColor=vec4(haze(c,vPos-cameraPosition),1.);
      }`,
    }),
  )
  rw.position.y = 0.035
  group.add(rw)
  // Taxiways, turnoffs and terminal apron (stepped slab tops avoid shimmer).
  b.box(0x636d72, -80, -0.13, 0, 23, 0.44, s.length - 140)
  b.box(0x88928f, -166, -0.105, 0, 165, 0.49, s.length * 0.452)
  b.box(0xebb847, -80, 0.1, 0, 0.3, 0.06, s.length - 139)
  for (const v of [L - 81, -L + 81, 0]) {
    b.box(0x636d72, (-82 - r) / 2, -0.131, v, 82 - r, 0.442, 21)
    b.box(0xffc034, (-80 - r) / 2, 0.1, v, 80 - r, 0.06, 0.36)
    b.box(0xffc034, -r - 18, 0.1, v, 0.41, 0.06, 18)
    b.box(0xffc034, -r - 19, 0.1, v, 0.41, 0.06, 18)
    b.box(0xf7b036, -r - 18, 0.63, v + 14, 3.7, 1.26, 1)
    b.box(0x393929, -r - 18, 0.68, v + 14.62, 3.38, 0.85, 0.08)
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i < 33; i++) {
      const x = side * (r + 1.09),
        z = ((2 * i) / 32 - 1) * L
      b.rod(IRON, [x, 0, z], [x, 0.45, z], 0.087, 0.087, 5)
      b.box(0xffface, x, 0.47, z, 0.31, 0.25, 0.31)
    }
    for (let k = -6; k <= 6; k++) {
      if (!k) continue
      b.box(0x9fffbb, (k * (r - 1)) / 6, 0.25, side * (L + 1.2), 0.71, 0.32, 0.39)
    }
    for (let j = 0; j < 4; j++)
      b.box(j < 2 ? 0xf6f0c5 : 0xeb453a, side * (r + 11 + j * 4), 0.61, side * (L - 181), 1.84, 1.24, 1.1)
  }
  const hangar = (x: number, z: number, color: number) => {
    b.box(PALE, x, 6, z, 38, 12, 49)
    b.box(color, x, 11, z, 38.5, 2, 49.4)
    b.box(IRON, x + 19.2, 4.79, z, 0.67, 9.57, 44)
    for (let k = -8; k < 9; k++) b.box(0x70878a, x + 19.6, 4.89, z + k * 2.56, 0.49, 9.78, 2.46)
    b.box(DARK, x - 19.2, 7.18, z, 0.33, 2, 31)
    for (const side of [-1, 1]) {
      b.box(0x879ba2, x, 13.38, z + side * 12.58, 40, 0.84, 25.81, side * 0.13)
      b.box(DARK, x, 7.18, z + side * 24.7, 31, 2, 0.33)
    }
    for (const dz of [-15, 0, 15]) obstacle(x, z + dz, 17.7, 14)
  }
  for (let i = 0; i < 5; i++) hangar(-237, -185 + i * 76, i % 2 ? 0x3d8286 : 0xeb7040)
  for (const z of [-288, -223, 157, 233]) {
    if (Math.abs(z) > s.length * 0.22) continue
    // Parked light aircraft mark the scale of the apron.
    const x = -141
    const tint = Math.abs(z) % 2 ? 0xf8cc53 : 0x9fc4d8
    b.box(0xf8cc53, x, 0.068, z, 30, 0.025, 0.31)
    b.box(tint, x, 1.3, z, 9.1, 1.22, 1.32)
    b.box(tint, x + 0.8, 1.65, z, 1.59, 0.24, 12.5)
    b.box(RED, x - 3, 1.77, z, 1.26, 0.19, 4.3)
    b.box(RED, x - 3, 2.58, z, 1.17, 1.7, 0.24)
    b.box(DARK, x + 1, 2.09, z, 2, 0.61, 1.19)
    b.box(IRON, x + 4.85, 1.3, z, 0.16, 2.3, 0.22)
    b.ball(RED, x + 4.85, 1.3, z, 0.28)
    for (const d of [-1, 1]) {
      b.box(IRON, x + 0.2, 0.413, z + d, 0.65, 0.826, 0.45)
      b.rod(IRON, [x + 0.8, 1.2, z + d * 0.8], [x + 0.8, 1.62, z + d * 4.4], 0.045, 0.045, 5)
    }
    obstacle(x, z, 5, 3.2)
  }
  const x = -177,
    z = 66
  b.box(PALE, x, 12, z, 11, 24, 11)
  b.box(IRON, x, 24, z, 19, 2.33, 19)
  b.box(0x377d94, x, 27.8, z, 16, 6.2, 16)
  b.box(PALE, x, 31.2, z, 19, 1.28, 19)
  for (let k = -8; k <= 8; k += 4)
    for (const f of [-1, 1]) {
      b.box(DARK, x + k, 27.75, z + f * 8, 0.43, 6, 0.42)
      b.box(DARK, x + f * 8, 27.75, z + k, 0.43, 6, 0.42)
    }
  b.rod(IRON, [x, 30, z], [x, 43, z], 0.36, 0.12)
  b.ball(RED, x, 43, z, 0.63)
  b.box(0xd5d3ba, x, 4, z + 63, 33, 8, 83)
  b.box(0x649298, x, 6, z + 63, 34, 3, 84)
  b.box(PALE, x, 8.27, z + 63, 36, 0.71, 86)
  // Terminal entrance face: door, canopy and a window row.
  b.box(DARK, x + 16.7, 2.6, z + 63, 0.35, 5.2, 4.5)
  b.box(IRON, x + 18.2, 5.6, z + 63, 3.2, 0.35, 14)
  for (let k = -30; k <= 30; k += 10) b.box(DARK, x + 16.7, 5, z + 63 + k, 0.3, 1.6, 3.2)
  obstacle(x, z, 9.2, 37)
  for (let i = 0; i < 5; i++) obstacle(x, z + 26 + i * 18, 16, 8.6)
  // Low windsock, two fuel tanks and an apron service van.
  const sx = 59,
    sz = L - 211
  b.rod(PALE, [sx, 0, sz], [sx, 9, sz], 0.134, 0.098)
  for (let k = 0; k < 7; k++)
    b.rod(
      k % 2 ? PALE : RED,
      [sx + k * 0.67, 9 - 0.09 * k, sz],
      [sx + (k + 1) * 0.67, 9 - 0.09 * (k + 1), sz],
      0.69 - k * 0.066,
      0.69 - (k + 1) * 0.066,
      12,
    )
  obstacle(sx, sz, 0.61, 9.6)
  for (let i = 0; i < 2; i++) {
    const x = -182 + i * 18,
      z = -119
    b.rod(PALE, [x, 0, z], [x, 12, z], 7, 7, 16)
    b.rod(RED, [x, 9, z], [x, 11, z], 7.08, 7.08, 16)
    obstacle(x, z, 7, 12)
  }
  b.box(0xf8c344, -104, 1.34, 88, 2.8, 2.5, 6)
  b.box(0x2e5064, -104, 1.74, 89, 2.86, 0.91, 3)
  group.add(new T.Mesh(b.finish(), material))
  return group
}
export function makeShadow() {
  const map = canvasMap(256, 256, (g) => {
    g.translate(128, 128)
    g.fillStyle = '#071620'
    g.filter = 'blur(2px)'
    g.shadowColor = '#071620'
    g.shadowBlur = 6
    g.beginPath()
    g.ellipse(0, 0, 14, 83, 0, 0, TAU)
    g.fill()
    g.beginPath()
    g.moveTo(-108, -22)
    g.lineTo(108, -22)
    g.lineTo(108, -1)
    g.lineTo(0, 9)
    g.lineTo(-108, -1)
    g.closePath()
    g.fill()
    g.fillRect(-41, 60, 82, 18)
  })
  const m = new T.Mesh(
    new T.PlaneGeometry(12.1, 12.1).rotateX(-Math.PI / 2),
    new T.MeshBasicMaterial({
      map,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -6,
    }),
  )
  m.renderOrder = 3
  return m
}
