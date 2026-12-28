import * as T from 'three'
import { Batch, canvasMap, patch, type P } from './batch'
import { FLEET } from '../simulation/flight'
import { clamp, mix, TAU } from '../simulation/math'
import type { Sky } from './sky'

const NAVY = 0x112840,
  ALLOY = 0xaec5c9,
  RUBBER = 0x16202d,
  WHITE = 0xfff8df
function logo(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  g.save()
  g.translate(x, y)
  g.scale(r, r)
  g.fillStyle = color
  g.beginPath()
  g.arc(0, 0, 1, Math.PI, 2 * Math.PI)
  g.fill()
  for (let i = 0; i < 3; i++) g.fillRect(-1 + i * 0.13, 0.09 + i * 0.21, 2 - i * 0.26, 0.12)
  g.restore()
}
function poly(g: CanvasRenderingContext2D, c: string, ...v: number[]) {
  g.fillStyle = c
  g.beginPath()
  for (let i = 0; i < v.length; i += 2) g.lineTo(v[i], v[i + 1])
  g.closePath()
  g.fill()
}
function bodyMap(paint: string, id: number) {
  return canvasMap(1536, 768, (g) => {
    g.fillStyle = paint
    g.fillRect(0, 0, 1536, 768)
    const wash = g.createLinearGradient(0, 0, 0, 768)
    wash.addColorStop(0, '#fff9')
    wash.addColorStop(0.21, '#dce7ef35')
    wash.addColorStop(0.5, '#0b15245c')
    wash.addColorStop(0.79, '#dce7ef35')
    wash.addColorStop(1, '#fff9')
    g.fillStyle = wash
    g.fillRect(0, 0, 1536, 768)
    const accent = id ? '#ad3a24' : '#da602b'
    const reg = id ? 'N730PT' : 'N412SW'
    const dark = id ? '#1c494a' : '#162637'
    for (const side of [0, 1]) {
      g.save()
      if (side) {
        g.translate(0, 768)
        g.scale(1, -1)
      }
      poly(g, dark, 0, 246, 467, 243, 960, 220, 1252, 167, 1536, 89, 1536, 397, 0, 397)
      poly(g, '#435262', 0, 245, 470, 242, 912, 226, 1168, 185, 1016, 226, 465, 258, 0, 273)
      poly(
        g,
        accent,
        0,
        219,
        404,
        232,
        930,
        216,
        1194,
        177,
        1536,
        73,
        1536,
        91,
        1194,
        191,
        930,
        223,
        404,
        242,
        0,
        251,
      )
      poly(
        g,
        '#928777',
        0,
        211,
        404,
        226,
        930,
        210,
        1194,
        171,
        1536,
        67,
        1194,
        174,
        930,
        212,
        404,
        229,
        0,
        215,
      )
      poly(g, dark, 0, 0, 424, 0, 424, 36, 289, 55, 0, 73)
      // Cowling join, inspection panels, line fasteners and small warnings.
      g.strokeStyle = 'rgba(30,41,55,.4)'
      g.lineWidth = 1.6
      for (const x of [42, 135, 352, 458, 827, 1187, 1381, 1441]) {
        g.beginPath()
        g.moveTo(x, 0)
        g.lineTo(x + 8, 385)
        g.stroke()
        g.fillStyle = 'rgba(39,45,52,.55)'
        for (let y = 0; y < 384; y += 17) g.fillRect(x + 6 + y / 48, y, 2.4, 2.4)
      }
      for (let y = 111; y < 240; y += 92) {
        g.lineWidth = 0.82
        g.beginPath()
        g.moveTo(80, y)
        g.lineTo(837, y)
        g.stroke()
        for (let x = 80; x < 837; x += 12) g.fillRect(x, y + 3, 1.8, 1.8)
      }
      g.fillStyle = dark
      g.fillRect(0, 0, 29, 386)
      g.fillStyle = '#afbec3'
      g.fillRect(29, 0, 6, 386)
      g.fillStyle = accent
      g.fillRect(39, 0, 4, 386)
      g.save()
      g.translate(1045, 165)
      if (!side) g.scale(-1, 1)
      g.font = '650 61px Outfit, sans-serif'
      g.textAlign = 'center'
      g.fillStyle = dark
      g.fillText(reg, 0, 16, 243)
      g.restore()
      g.save()
      g.translate(265, 146)
      if (!side) g.scale(-1, 1)
      g.fillStyle = dark
      g.font = 'italic 900 29px Barlow, sans-serif'
      g.textAlign = 'center'
      g.fillText(id ? 'PETREL' : 'SWIFT', 0, 4, 139)
      g.restore()
      g.restore()
    }
  })
}
function wingMap(paint: string, id: number, tail = false) {
  return canvasMap(2048, 384, (g) => {
    const dark = id ? '#173f3e' : '#182c40'
    const accent = id ? '#ba4b38' : '#db6434'
    const base = g.createLinearGradient(0, 0, 0, 384)
    base.addColorStop(0, '#a7aeb2')
    base.addColorStop(0.05, paint)
    base.addColorStop(0.37, id ? '#e3e0d7' : '#f1f2ee')
    base.addColorStop(1, id ? '#b7b5ab' : '#c5cdd0')
    g.fillStyle = base
    g.fillRect(0, 0, 2048, 384)
    for (const flip of [false, true]) {
      g.save()
      if (flip) {
        g.translate(2048, 0)
        g.scale(-1, 1)
      }
      poly(g, dark, 0, 0, 81, 0, 153, 384, 0, 384)
      poly(g, accent, 84, 0, 99, 0, 173, 384, 158, 384)
      poly(g, dark, 102, 0, 107, 0, 182, 384, 178, 384)
      if (!tail) {
        const shade = g.createLinearGradient(690, 0, 1003, 0)
        shade.addColorStop(0, '#13233400')
        shade.addColorStop(0.64, '#16263511')
        shade.addColorStop(1, '#11263a9d')
        g.fillStyle = shade
        g.fillRect(690, 0, 334, 384)
        // Wing walk antiskid pads and flap tracks.
        if (!id) {
          g.fillStyle = '#25333b'
          g.fillRect(839, 171, 84, 205)
          for (let j = 0; j < 6; j++) {
            g.fillStyle = '#59616a'
            g.fillRect(846, 191 + j * 31, 71, 2)
          }
        }
        g.fillStyle = 'rgba(13,26,38,.69)'
        g.fillRect(41, 283, 875, 3)
        for (const x of [45, 467, 837]) g.fillRect(x, 284, 2.5, 100)
        g.fillStyle = 'rgba(19,29,37,.36)'
        for (let x = 176; x < 961; x += 126) {
          g.fillRect(x, 9, 1.5, 275)
          for (let j = 22; j < 284; j += 14) g.fillRect(x + 5, j, 2, 2)
        }
        for (const y of [66, 89, 204, 276, 292]) {
          g.fillRect(95, y, 813, 1)
          for (let j = 99; j < 902; j += 12) g.fillRect(j, y + 3, 1.9, 1.9)
        }
        for (const x of [112, 278, 395, 516, 682, 765]) {
          g.fillStyle = '#4c555f'
          g.fillRect(x, 281, 11, 9)
          g.fillStyle = '#99a1a5'
          g.fillRect(x + 2, 282, 7, 6)
        }
        g.strokeStyle = '#64727a'
        g.lineWidth = 2
        g.beginPath()
        g.ellipse(733, 121, 24, 27, 0, 0, TAU)
        g.stroke()
        g.fillStyle = '#46545b'
        g.beginPath()
        g.ellipse(733, 121, 19, 21, 0, 0, TAU)
        g.fill()
        g.fillStyle = '#cd573b'
        g.fillRect(716, 118, 34, 6)
        g.fillStyle = '#373f48'
        g.font = '500 10px Plex, monospace'
        g.textAlign = 'center'
        g.fillText('NO STEP', 590, 317)
        g.fillStyle = accent
        g.fillRect(806, 270, 27, 4)
      } else {
        g.fillStyle = '#263343ab'
        g.fillRect(50, 250, 834, 5)
        g.fillRect(70, 250, 3, 134)
        g.fillStyle = '#68778299'
        for (let x = 203; x < 953; x += 223) g.fillRect(x, 0, 2, 250)
      }
      g.restore()
    }
  })
}
function finMap(paint: string, id: number, mirror: boolean) {
  return canvasMap(512, 512, (g) => {
    const accent = id ? '#b6452a' : '#dd672f'
    g.fillStyle = id ? '#163f40' : '#152536'
    g.fillRect(0, 0, 512, 512)
    poly(g, paint, 0, 360, 512, 280, 512, 512, 0, 512)
    poly(g, accent, 0, 344, 512, 262, 512, 281, 0, 363)
    poly(g, accent, 0, 0, 512, 0, 512, 26, 0, 38)
    g.fillStyle = '#83929d'
    g.fillRect(0, 39, 512, 3)
    g.save()
    g.translate(226, 160)
    if (mirror) g.scale(-1, 1)
    logo(g, 0, 0, 68, '#e5e5df')
    g.fillStyle = '#e9e8dc'
    g.font = '600 30px Outfit, sans-serif'
    g.textAlign = 'center'
    g.fillText(id ? 'P7' : 'S4', 0, 94)
    g.restore()
    g.fillStyle = '#07101bbd'
    g.fillRect(381, 30, 5, 474)
    for (let j = 44; j < 480; j += 14) g.fillRect(374, j, 2, 2)
  })
}
function band(
  b: Batch,
  c: number,
  z: number,
  y: number,
  rx: number,
  ry: number,
  w: number,
  start = 0,
  end = Math.PI,
) {
  const at = (t: number): P => [Math.cos(t) * rx, y + Math.sin(t) * ry, z]
  for (let j = 0; j < 16; j++)
    b.rod(c, at(mix(start, end, j / 16)), at(mix(start, end, (j + 1) / 16)), w, w, 5)
}
function finishCoat(map: T.Texture, sky: Sky) {
  const material = new T.MeshPhongMaterial({ map, shininess: 76, specular: 0x3e444b, side: T.DoubleSide })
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
      float fres=pow(1.-clamp(dot(N,V),0.,1.),4.);
      vec3 dome=mix(vec3(.63,.73,.79),vec3(.076,.199,.395),smoothstep(.04,1.,R.y));
      dome=mix(dome,vec3(.779,.474,.275),uGold*(1.-smoothstep(.1,.69,R.y)));
      vec3 env=mix(vec3(.009,.042,.046),dome,smoothstep(-.10,.075,R.y));
      vec2 st=R.xz/max(abs(R.y),.15)*.421;
      vec4 cloud=texture2D(uNoise,st);
      float cover=.7*cloud.b+.30*cloud.g;
      env=mix(env,vec3(.844,.819,.741),smoothstep(.488,.65,cover)*smoothstep(.01,.21,R.y)*.83);
      float line=1.-smoothstep(.005,.06,abs(R.y-.035));
      env+=vec3(.199,.206,.211)*line;
      vec3 glint=mix(vec3(1.,.913,.75),vec3(1.,.64,.27),uGold);
      float s=clamp(dot(R,uSun),0.,1.);
      outgoingLight=mix(outgoingLight*.926,env,.062+.48*fres)+glint*(1.23*pow(s,238.)+.12*pow(s,39.));
      #include <opaque_fragment>
    `,
    )
  }
  return material
}
const solid = () => new T.MeshPhongMaterial({ vertexColors: true, shininess: 46, specular: 0x404751 })
const spinnerMap = () =>
  canvasMap(256, 256, (g) => {
    g.translate(128, 128)
    for (let i = 0; i < 4; i++) {
      for (let p = 0; p < 100; p++) {
        g.rotate(0.009)
        g.fillStyle = 'rgba(24,41,55,' + (0.0005 + (0.013 * p) / 100) + ')'
        g.fillRect(-9, -117, 18, 115)
        g.fillStyle = 'rgba(255,245,187,' + (0.009 * p) / 100 + ')'
        g.fillRect(-9, -122, 18, 11)
      }
      g.rotate(Math.PI / 2 - 0.9)
    }
    g.lineWidth = 4
    g.strokeStyle = '#fff8c72e'
    g.beginPath()
    g.arc(0, 0, 120, 0, TAU)
    g.stroke()
  })

// The lightweight paint shader keeps the same panel work and silhouette.
// Highlights move to the vertices on constrained devices.
function economyCoat(src: T.MeshPhongMaterial, sky: Sky) {
  return new T.ShaderMaterial({
    uniforms: { ...sky.uniforms, uTexture: { value: src.map }, uBody: { value: src.color } },
    defines: { ...(src.map ? { PAINTED: 1 } : {}), ...(src.vertexColors ? { METAL: 1 } : {}) },
    side: src.side,
    vertexShader: `
      uniform vec3 uSun,uBody;
      uniform float uGold;
      varying vec2 vUv;
      varying vec3 vLight,vGloss;
      #ifdef METAL
        attribute vec3 color;
      #endif
      void main(){
        vec3 p=(modelMatrix*vec4(position,1.)).xyz;
        vec3 n=normalize(mat3(modelMatrix)*normal);
        vec3 eye=normalize(cameraPosition-p);
        vec3 r=reflect(-eye,n);
        float light=max(0.,dot(n,uSun));
        float sky=.45+.55*n.y;
        vec3 base=uBody;
        #ifdef METAL
          base*=color;
        #endif
        vLight=base*(mix(vec3(.246,.28,.348),vec3(.21,.191,.248),uGold)*(.45+.65*sky)+
               mix(vec3(.921,.83,.672),vec3(1.19,.65,.314),uGold)*light);
        float fres=1.-max(0.,dot(n,eye));
        float gloss=pow(max(0.,dot(r,uSun)),79.)*.41;
        vGloss=vec3(.6,.67,.764)*smoothstep(-.08,.18,r.y)*(.029+.148*fres*fres*fres)+gloss;
        vUv=uv;
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
    fragmentShader: `
      uniform sampler2D uTexture;
      varying vec2 vUv;
      varying vec3 vLight,vGloss;
      void main(){
        vec3 rgb=vLight;
        #ifdef PAINTED
          rgb*=texture2D(uTexture,vUv).rgb;
        #endif
        gl_FragColor=vec4(sqrt(max(vec3(0.),rgb+vGloss)),1.);
      }`,
  })
}
export class Aircraft {
  swaps: { mesh: T.Mesh; high: T.Material; low: T.Material }[] = []
  economy = false
  root = new T.Group()
  outside = new T.Group()
  wings: T.Mesh[] = []
  prop = new T.Group()
  blades = new T.Group()
  disk: T.Mesh
  nav = new T.Group()
  controls: T.Mesh[] = []
  constructor(
    readonly id: number,
    sky: Sky,
  ) {
    const skin = (map: T.Texture) => finishCoat(map, sky)
    const spec = FLEET[id],
      paint = spec.paint,
      primary = parseInt(paint.slice(1), 16)
    const bits = new Batch()
    // z, half-width, half-height, centre. Engine cowling to tail cone.
    const profile = id
      ? [
          [-3.23, 0.08, 0.08, 0.02],
          [-3.1, 0.35, 0.36, 0.02],
          [-2.81, 0.49, 0.49, 0.01],
          [-2.5, 0.5, 0.49, 0.01],
          [-1.3, 0.55, 0.54, 0.01],
          [-0.57, 0.61, 0.58, 0.01],
          [0.59, 0.6, 0.54, 0.01],
          [1.07, 0.53, 0.49, 0.025],
          [2.2, 0.36, 0.32, 0.125],
          [3.6, 0.165, 0.184, 0.25],
          [4.04, 0.098, 0.134, 0.29],
          [4.21, 0.006, 0.016, 0.29],
        ]
      : [
          [-3.21, 0.05, 0.05, 0],
          [-3.07, 0.37, 0.36, 0],
          [-2.89, 0.44, 0.41, 0.002],
          [-2.55, 0.474, 0.46, -0.013],
          [-1.34, 0.565, 0.533, -0.03],
          [-0.81, 0.58, 0.557, -0.033],
          [0.22, 0.578, 0.564, -0.02],
          [0.97, 0.54, 0.517, 0.025],
          [1.51, 0.46, 0.434, 0.05],
          [2.82, 0.254, 0.267, 0.132],
          [3.64, 0.139, 0.16, 0.184],
          [4.12, 0.091, 0.095, 0.213],
          [4.24, 0.005, 0.01, 0.216],
        ]
    const body = patch(
      profile.length - 1,
      48,
      (i, j) => {
        const [z, rx, ry, y] = profile[i],
          t = (j * TAU) / 48
        return [rx * Math.sin(t), y + ry * Math.cos(t), z, (z + 3.21) / 7.45, 1 - j / 48]
      },
      true,
    )
    this.root.add(new T.Mesh(body, skin(bodyMap(paint, id))), this.outside, this.nav)
    const wingMaterial = skin(wingMap(paint, id))
    const stabilizer = skin(wingMap(paint, id, true))
    for (const side of [-1, 1]) {
      for (const tail of [false, true]) {
        const sections = [0, 0.07, 0.15, 0.22, 0.61, 0.83, 0.925, 0.963, 0.982, 0.994, 1]
        const geo = patch(
          sections.length - 1,
          32,
          (i, j) => {
            const u = sections[i],
              t = (TAU * j) / 32,
              chord = (1 - Math.cos(t)) * 0.5
            const r = tail ? 2.11 : spec.span / 2
            const edge = Math.sqrt(1 - clamp((u - 0.935) / 0.066) ** 2)
            const span = (tail ? mix(1.17, 0.62, u) : id ? mix(1.82, 1.37, u) : mix(2.14, 1.02, u)) * edge
            const z =
              (tail ? 3.21 + 0.55 * u : id ? -0.16 + 0.23 * u : -0.22 + 0.35 * u) + (chord - 0.5) * span
            const y =
              (tail ? (id ? 0.31 : 0.24) + u * 0.095 : id ? 0.93 + u * 0.081 : -0.249 + 0.32 * u) +
              (0.56 - chord * 0.24) * Math.sin(t) * span * (tail ? 0.11 : 0.145) +
              span * 0.012 * Math.sin(chord * Math.PI)
            return [u * side * r, y, z, 0.5 + u * side * 0.5, 1 - chord]
          },
          side < 0,
        )
        const wing = new T.Mesh(geo, tail ? stabilizer : wingMaterial)
        this.root.add(wing)
        if (!tail) this.wings.push(wing)
      }
      const finH = id ? 1.58 : 1.48
      const fin = patch(
        5,
        16,
        (i, j) => {
          const u = [0, 0.11, 0.22, 0.88, 0.976, 1][i],
            c = j / 16
          const leading = 2.02 + 1.07 * Math.sqrt(u) + 0.42 * u
          const trailing = 4.01 + 0.21 * u - 0.045 * u ** 7
          const y = 0.235 + u * finH - (u === 1 ? 0.065 * (1 - c) ** 4 : 0)
          return [
            side * (0.004 + Math.sin(c * Math.PI) ** 0.64 * (0.098 - 0.069 * u)),
            y,
            mix(leading, trailing, c),
            c,
            u,
          ]
        },
        side > 0,
      )
      this.root.add(new T.Mesh(fin, skin(finMap(paint, id, side > 0))))
      // Main struts and tyres. High wing version uses exposed wheels.
      const X = side * (id ? 1.14 : 1.01),
        Y = -spec.gear + (id ? 0.295 : 0.216)
      const Z = id ? 0.32 : 0.26
      bits.rod(NAVY, [side * 0.32, -0.255, 0.01], [X, Y, Z], 0.072, 0.047)
      bits.rod(ALLOY, [X * 0.94, Y + 0.12, Z], [X, Y, Z], 0.057)
      const r = id ? 0.295 : 0.216
      bits.rod(RUBBER, [X - 0.096, Y, Z], [X + 0.096, Y, Z], r, r, 22)
      bits.rod(0x66717d, [X - 0.1, Y, Z], [X + 0.1, Y, Z], r * 0.56, r * 0.56, 20)
      bits.rod(WHITE, [X - 0.107, Y, Z], [X + 0.107, Y, Z], r * 0.31, r * 0.31, 18)
      if (!id) {
        bits.ball(primary, X, Y + 0.073, Z + 0.031, 0.156, 0.176, 0.427)
        bits.ball(NAVY, X, Y + 0.051, Z + 0.028, 0.16, 0.065, 0.44)
      } else {
        bits.rod(WHITE, [side * 0.49, -0.34, -0.23], [side * 3.52, 0.914, -0.58], 0.045)
        bits.rod(WHITE, [side * 0.49, -0.34, -0.23], [side * 3.52, 0.914, 0.35], 0.042)
        bits.rod(NAVY, [side * 1.82, 0.23, -0.35], [side * 1.82, 0.94, -0.35], 0.022)
      }
      for (let k = 0; k < 4; k++)
        bits.rod(
          RUBBER,
          [side * (0.478 + k * 0.007), 0.04, -2.54 + k * 0.105],
          [side * (0.46 + k * 0.007), -0.168, -2.57 + k * 0.105],
          0.026,
        )
      bits.rod(0x464347, [side * 0.316, -0.363, -2.2], [side * 0.328, -0.517, -1.82], 0.065)
      bits.ball(0x1b2a38, side * 0.245, -0.082, -2.994, 0.151, 0.089, 0.044)
      bits.ball(0xe2f2ed, side * 2.58, id ? 0.968 : -0.084, id ? -0.86 : -0.89, 0.129, 0.054, 0.057)
      bits.rod(0x213744, [side * 0.518, 0.16, -0.81], [side * 0.54, 0.21, 0.66], 0.045)
      const light = new T.Mesh(
        new T.SphereGeometry(0.043, 7, 5),
        new T.MeshBasicMaterial({ color: side < 0 ? 0xff3834 : 0x45ff82 }),
      )
      light.position.set(side * (spec.span / 2 - 0.052), id ? 1 : 0.065, id ? 0.027 : 0.09)
      this.root.add(light)
      const blink = new T.Mesh(
        new T.SphereGeometry(0.065, 8, 5),
        new T.MeshBasicMaterial({ color: 0xfffee6 }),
      )
      blink.position.copy(light.position)
      blink.position.z += 0.139
      this.nav.add(blink)
      // Small animated trailing edge panels.
      const tab = new T.Mesh(
        new T.BoxGeometry(id ? 2.01 : 1.77, 0.039, 0.255),
        new T.MeshPhongMaterial({ color: primary }),
      )
      tab.position.set(side * spec.span * 0.34, id ? 0.986 : -0.03, id ? 0.772 : 0.68)
      tab.rotation.set(0, id ? 0 : side * 0.048, side * (id ? 0.015 : 0.065))
      this.root.add(tab)
      this.controls.push(tab)
    }
    bits.rod(ALLOY, [0, -0.36, -1.83], [0, -spec.gear + 0.186, -1.96], 0.047)
    bits.rod(NAVY, [0, -0.36, -1.835], [0, -0.8, -1.9], 0.069)
    bits.rod(
      RUBBER,
      [-0.075, -spec.gear + 0.181, -1.96],
      [0.075, -spec.gear + 0.181, -1.96],
      0.181,
      0.181,
      18,
    )
    bits.rod(WHITE, [-0.08, -spec.gear + 0.181, -1.96], [0.08, -spec.gear + 0.181, -1.96], 0.084)
    bits.ball(primary, 0, -spec.gear + 0.256, -1.95, 0.123, 0.136, 0.292)
    bits.rod(0x374752, [0, 0.353, 1.94], [0, 0.85, 2.11], 0.019, 0.008)
    bits.ball(0xcc3021, 0, id ? 1.84 : 1.733, 3.91, 0.041, 0.049, 0.064)
    bits.rod(NAVY, [0, 0, -3.142], [0, 0, -3.04], 0.287, 0.334, 30)
    bits.ball(0x667785, 0, 0, -3.244, 0.289, 0.289, 0.398, 21)
    bits.rod(0xb2b8ba, [0, 0, -3.251], [0, 0, -3.218], 0.292, 0.292, 32)
    this.root.add(new T.Mesh(bits.finish(), solid()))
    const blade = new Batch()
    for (let i = 0; i < (id ? 2 : 3); i++) {
      blade.transform = new T.Matrix4().makeRotationZ((i * TAU) / (id ? 2 : 3))
      blade.ball(NAVY, 0, 0.574, 0, 0.073, 0.512, 0.025, 12)
      blade.box(WHITE, 0, 1.019, 0, 0.085, 0.04, 0.034)
      blade.box(primary, 0, 0.956, 0, 0.119, 0.055, 0.034)
    }
    this.blades.add(new T.Mesh(blade.finish(), solid()))
    this.disk = new T.Mesh(
      new T.PlaneGeometry(2.27, 2.27),
      new T.MeshBasicMaterial({
        map: spinnerMap(),
        transparent: true,
        depthWrite: false,
        side: T.DoubleSide,
        opacity: 0.84,
      }),
    )
    this.prop.position.z = -3.154
    this.prop.add(this.blades, this.disk)
    this.root.add(this.prop)
    this.cabin(sky, primary)
    this.root.traverse((o) => {
      if (o instanceof T.Mesh && !o.material.transparent && o.material.isMeshPhongMaterial) {
        o.castShadow = o.receiveShadow = true
        this.swaps.push({ mesh: o, high: o.material, low: economyCoat(o.material, sky) })
      }
    })
  }
  private cabin(sky: Sky, primary: number) {
    const b = new Batch()
    const ring = this.id
      ? [
          [-1.21, 0.477, 0.104],
          [-0.662, 0.536, 0.787],
          [0.704, 0.534, 0.802],
          [1.25, 0.476, 0.235],
        ]
      : [
          [-1.41, 0.42, 0.119],
          [-1.28, 0.484, 0.298],
          [-0.887, 0.53, 0.628],
          [-0.432, 0.555, 0.788],
          [0.05, 0.573, 0.851],
          [0.48, 0.542, 0.818],
          [0.931, 0.498, 0.671],
          [1.292, 0.416, 0.436],
          [1.657, 0.311, 0.195],
        ]
    const cabin = patch(ring.length - 1, 26, (i, j) => {
      const [z, x, h] = ring[i],
        t = (j * Math.PI) / 26
      const expo = this.id ? 0.45 : 0.78
      return [
        x * Math.sign(Math.cos(t)) * Math.abs(Math.cos(t)) ** expo,
        0.2 + h * Math.max(0, Math.sin(t)) ** expo,
        z,
        0,
        0,
      ]
    })
    const glass = new T.ShaderMaterial({
      uniforms: sky.uniforms,
      side: T.DoubleSide,
      transparent: true,
      depthWrite: false,
      vertexShader: `varying vec3 wp,wn;void main(){
        wp=(modelMatrix*vec4(position,1.)).xyz;wn=mat3(modelMatrix)*normal;
        gl_Position=projectionMatrix*viewMatrix*vec4(wp,1.);
      }`,
      fragmentShader: `varying vec3 wp,wn;uniform vec3 uSun;uniform float uGold;
      void main(){
        vec3 N=normalize(wn),D=normalize(wp-cameraPosition),R=reflect(D,N);
        float fres=pow(1.-abs(dot(N,D)),3.);
        vec3 color=mix(vec3(.033,.098,.154),vec3(.123,.434,.591),smoothstep(-.15,.75,R.y));
        color+=vec3(.45,.54,.6)*smoothstep(.94,1.,1.-abs(R.y-.07));
        color+=vec3(1.,.916,.71)*pow(max(0.,dot(R,uSun)),96.);
        color=mix(color,vec3(.97,.64,.323),uGold*.32*max(0.,R.y));
        gl_FragColor=vec4(color*.89+.22*fres,.66+.29*fres);
      }`,
    })
    this.outside.add(new T.Mesh(cabin, glass))
    for (const [z, x, h] of this.id ? [ring[1], ring[2]] : [ring[2], ring[6]]) {
      band(b, NAVY, z, 0.2, x + 0.009, h + 0.023, 0.028)
    }
    for (const side of [-1, 1]) {
      for (let j = 1; j < ring.length; j++) {
        const [z, x] = ring[j],
          [z0, x0] = ring[j - 1]
        b.rod(primary, [side * x0, 0.208, z0], [side * x, 0.208, z], 0.033)
      }
      if (this.id) b.rod(NAVY, [side * 0.466, 0.32, -1.23], [side * 0.502, 0.97, -0.639], 0.043)
    }
    b.ball(0x152739, 0, 0.555, 0.03, 0.416, 0.171, 0.875)
    b.ball(0x171e2f, 0, 0.61, 0.446, 0.298, 0.311, 0.123)
    b.ball(0xa9421c, 0, 0.579, -0.058, 0.297, 0.204, 0.19)
    b.ball(WHITE, 0, 0.773, -0.109, 0.149, 0.178, 0.168)
    b.ball(0x172d40, 0, 0.791, -0.201, 0.159, 0.093, 0.122)
    b.box(primary, 0, 0.925, -0.111, 0.045, 0.036, 0.132)
    for (const s of [-1, 1]) b.ball(NAVY, s * 0.14, 0.765, -0.101, 0.045, 0.082, 0.06)
    this.outside.add(new T.Mesh(b.finish(), solid()))
  }
  update(t: number, power: number, roll: number, economy: boolean) {
    if (economy !== this.economy) {
      this.economy = economy
      for (const part of this.swaps) part.mesh.material = economy ? part.low : part.high
    }
    this.prop.rotation.z = t * (power > 0.08 ? 17 : 4.6) + power * 1.5
    this.disk.visible = power > 0.08
    this.blades.visible = !this.disk.visible
    this.nav.visible = t % 1.47 < 0.06 || (t + 0.14) % 1.47 < 0.042
    for (let i = 0; i < 2; i++) this.controls[i].rotation.x = roll * (i ? 0.32 : -0.32)
  }
}
