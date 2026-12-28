import * as T from 'three'
import { Sky, AIR } from './sky'
import { World, strips, toStrip } from '../simulation/world'
import { rng, noise, TAU } from '../simulation/math'
import { Grounds } from './grounds'

// The tree silhouettes are generated from branching whorls and leaf
// clusters. One alpha-tested atlas covers all the forest instances.
function crowns() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 384
  const g = canvas.getContext('2d')!,
    r = rng(14552)
  for (let i = 0; i < 4; i++) {
    g.save()
    g.translate(128 + i * 256, 374)
    g.lineCap = 'round'
    const pine = i < 2
    g.fillStyle = '#3c3627'
    g.beginPath()
    g.moveTo(-6, 0)
    g.lineTo(0, -295)
    g.lineTo(6, 0)
    g.fill()
    for (let j = 0; j < (pine ? 95 : 89); j++) {
      const t = j / (pine ? 95 : 89)
      const y = pine ? -66 - t * 288 : -138 - t * 177
      const side = j % 2 ? 1 : -1
      const length = pine
        ? (i ? 98 : 76) * (1 - t * 0.89) * (0.49 + r() * 0.54)
        : 87 * Math.sqrt(1 - (2 * t - 1) ** 2) * (0.41 + r() * 0.65)
      const rise = pine ? length * (-0.18 + r() * 0.46) : -13 - r() * 34
      const x = side * length
      g.strokeStyle = '#303323'
      g.lineWidth = 1 + r() * 2.1
      g.beginPath()
      g.moveTo(0, y)
      g.lineTo(x, y + rise)
      g.stroke()
      const lit = (x < 0 ? 0.73 : 0.95) + r() * 0.22 + t * 0.15
      for (let m = 0; m < 19; m++) {
        const u = r(),
          yy = y + u * rise + (r() - 0.5) * (pine ? 23 : 48)
        const level = lit * (0.67 + r() * 0.63)
        const a = pine ? (i ? 46 : 34) : i === 2 ? 53 : 77,
          b = pine ? (i ? 74 : 61) : i === 2 ? 88 : 91
        g.fillStyle =
          'rgb(' +
          Math.floor(a * level) +
          ',' +
          Math.floor(b * level) +
          ',' +
          Math.floor((pine ? 43 : 51) * level) +
          ')'
        const xx = x * u
        if (pine) {
          g.beginPath()
          g.moveTo(xx - side * 8, yy - 10)
          g.lineTo(xx + side * (9 + r() * 11), yy + 4)
          g.lineTo(xx, yy + 6 + r() * 16)
          g.fill()
          g.lineWidth = 1.67
          g.strokeStyle = g.fillStyle
          for (let needle = 0; needle < 5; needle++) {
            g.beginPath()
            g.moveTo(xx, yy)
            g.lineTo(xx + side * (4 + r() * 28), yy + 3 + r() * 13)
            g.stroke()
          }
        } else {
          g.beginPath()
          for (let leaf = 0; leaf < 6; leaf++) {
            const dx = xx + (r() - 0.5) * 21,
              dy = yy + (r() - 0.5) * 21
            g.moveTo(dx + 6, dy)
            g.ellipse(dx, dy, 2 + r() * 6, 2 + r() * 5, r() * TAU, 0, TAU)
          }
          g.fill()
        }
      }
    }
    g.restore()
  }
  const tex = new T.CanvasTexture(canvas)
  tex.anisotropy = 4
  return tex
}
export function forest(w: World, sky: Sky, grounds: Grounds) {
  const random = rng(6472)
  const material = new T.ShaderMaterial({
    uniforms: { ...sky.uniforms, uFoliage: { value: crowns() }, uTreeFar: { value: 5650 } },
    vertexShader:
      AIR +
      `
      attribute vec4 treeData;
      uniform float uTreeFar;
      varying vec2 vTexture;
      varying vec3 vSunlit,vFog;
      float hash12(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      void main(){
        vec4 iTree=treeData*.125;
        int idx=gl_VertexID&3;
        vec2 corner=vec2(float(idx&1),1.-float(idx>>1));
        vec3 p=(modelMatrix*vec4(iTree.xyz,1.)).xyz;
        vec3 delta=cameraPosition-p;
        float d=length(delta);
        vec2 cell=floor(iTree.xz*1.7);
        float variety=hash12(cell);
        float bright=hash12(cell+19.19);
        float cells=mix(4.,2.,smoothstep(90.,230.,p.y));
        float id=floor(variety*cells); if(id>3.)id=3.;
        float flip=step(.5,hash12(cell+7.7));
        float wJit=.9+.2*hash12(cell+3.1);
        float hJit=.92+.16*hash12(cell+11.3);
        vec3 across=normalize(vec3(delta.z,0.,-delta.x)+vec3(.001,0.,0.));
        vec3 up=normalize(vec3(0.,1.,0.)-normalize(delta)*sat(delta.y/d)*.61);
        float scale=1.-smoothstep(uTreeFar*.52,uTreeFar,d);
        vec3 at=p+(across*(corner.x-.5)*(id<2.?.74:.85)*wJit+up*corner.y*hJit)*iTree.w*scale;
        float ph=iTree.x*.37+iTree.z*.51;
        float bend=corner.y*corner.y*scale;
        at.x+=(sin(uTime*1.35+ph)*.6+sin(uTime*2.3+ph*1.7)*.4)*bend*iTree.w*.012;
        at.z+=cos(uTime*1.07+ph*1.3)*bend*iTree.w*.008;
        float light=(.42+.59*corner.y)*(.69+bright*.44);
        vSunlit=haze(vec3(1.),p-cameraPosition)-haze(vec3(0.),p-cameraPosition);
        vSunlit*=mix(vec3(.847,.912,.838),vec3(.852,.649,.548),uGold)*light;
        vSunlit*=mix(vec3(.92,1.,.88),vec3(1.07,.99,.87),fract(bright*7.31));
        vFog=haze(vec3(0.),p-cameraPosition);
        float uu=mix(corner.x,1.-corner.x,flip);
        vTexture=vec2((uu*.974+.013+id)*.25,corner.y);
        gl_Position=projectionMatrix*viewMatrix*vec4(at,1.);
      }`,
    fragmentShader: `
        uniform sampler2D uFoliage;
        varying vec2 vTexture;varying vec3 vSunlit,vFog;
        void main(){
          vec4 c=texture2D(uFoliage,vTexture);
          if(c.a<.39)discard;
          c.rgb/=max(c.a,.52);
          gl_FragColor=vec4(c.rgb*vSunlit+vFog,1.);
        }`,
  })
  const output: { x: number; z: number; count: number; mesh: T.Mesh<T.BufferGeometry, T.ShaderMaterial> }[] =
    []
  const size = 2048
  for (let z = -15360; z < 16384; z += size)
    for (let x = -15360; x < 16384; x += size) {
      const trees = []
      for (let t = 0; t < 1570; t++) {
        const cx = x + size * (random() - 0.5),
          cz = z + size * (random() - 0.5)
        const y = w.height(cx, cz)
        if (y < 3 || y > 1050 || noise(cx / 347 + 23, cz / 347) < 0.27 || w.hit(cx, y + 2, cz, 4)) continue
        if (
          strips.some((s) => {
            const { u, v } = toStrip(s, cx, cz)
            return (
              (u > -348 && u < 160 && Math.abs(v) < s.length / 2 + 267) ||
              (Math.abs(u) < 119 && Math.abs(v) < s.length / 2 + 1460)
            )
          })
        )
          continue
        const num = Math.floor(2 + random() * 8)
        for (let j = 0; j < num; j++) {
          const px = cx + random() * 92 - 46,
            pz = cz + random() * 92 - 46,
            alt = w.height(px, pz)
          if (
            alt < 3 ||
            Math.abs(w.height(px + 10, pz) - alt) > 6.8 ||
            Math.abs(w.height(px, pz + 10) - alt) > 6.8 ||
            w.hit(px, alt + 2, pz, 2.1)
          )
            continue
          const h = 8 + random() * 17
          trees.push(px - x, alt - 1.75, pz - z, h)
          w.addObstacle(px, pz, h * 0.132, alt + h * 0.88, 'Treetops')
          grounds.shade(px, pz, h * 0.82, h * 0.295)
        }
      }
      if (!trees.length) continue
      // Expanded quads with shared corner indices avoid thousands of tiny
      // instanced draws on software drivers. Positions use 1/8 m precision.
      const count = trees.length / 4
      const buffer = new T.BufferGeometry()
      const vertices = new Int16Array(count * 16),
        indices = new Uint16Array(count * 6)
      for (let i = 0; i < count; i++) {
        const n = 4 * i
        for (let j = 0; j < 16; j++) vertices[16 * i + j] = Math.round(8 * trees[n + (j & 3)])
        indices.set([n, n + 2, n + 1, n + 2, n + 3, n + 1], 6 * i)
      }
      buffer.setAttribute('treeData', new T.BufferAttribute(vertices, 4))
      buffer.setIndex(new T.BufferAttribute(indices, 1))
      buffer.boundingSphere = new T.Sphere(new T.Vector3(0, 440, 0), 1670)
      const mesh = new T.Mesh(buffer, material)
      output.push({ x, z, count, mesh })
    }
  return output
}
