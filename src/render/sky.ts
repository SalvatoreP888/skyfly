import * as T from 'three'
import { noise, rng, TAU } from '../simulation/math'
import cloudAtlas from './clouds.webp'
import { PERIOD, type World } from '../simulation/world'

function packedNoise() {
  const S = 256,
    data = new Uint8Array(S * S * 4),
    random = rng(73434)
  for (let j = 0; j < S; j++)
    for (let i = 0; i < S; i++) {
      const k = 4 * (i + j * S)
      const a = noise(i / 4, j / 4, 63),
        b = noise(i / 8, j / 8, 31),
        c = noise(i / 16, j / 16, 15)
      data[k] = random() * 255
      data[k + 1] = (a * 0.48 + b * 0.3 + c * 0.22) * 255
      data[k + 2] = (c * 0.68 + noise(i / 32, j / 32, 7) * 0.32) * 255
      data[k + 3] = (b * 0.52 + c * 0.21 + a * 0.14 + noise(i / 2, j / 2, 127) * 0.13) * 255
    }
  const tex = new T.DataTexture(data, S, S)
  tex.generateMipmaps = true
  tex.wrapS = tex.wrapT = T.RepeatWrapping
  tex.minFilter = T.LinearMipmapLinearFilter
  tex.magFilter = T.LinearFilter
  tex.needsUpdate = true
  return tex
}

// Colour ramps in display space by design. Terrain, ocean, props and sky
// share an analytic haze model so distant coastlines fade into the horizon.
export const AIR = `
uniform vec3 uSun;
uniform float uGold,uTime,uFar;
uniform sampler2D uNoise;
float sat(float x){return clamp(x,0.,1.);}
float spot(vec3 dir){return sat(dot(dir,uSun));}
vec3 horizon(vec3 dir){
  float s=spot(dir);
  vec3 blue=mix(vec3(.798,.85,.861),vec3(1.,.934,.798),pow(s,5.)*.85);
  vec3 gold=mix(vec3(.793,.71,.653),vec3(1.,.772,.511),pow(s,3.5));
  return mix(blue,gold,uGold);
}
vec3 haze(vec3 rgb,vec3 ray){
  float d=length(ray);
  vec3 dir=ray/max(1.,d);
  float low=exp(-max(0.,cameraPosition.y+ray.y*.58)/7100.);
  float amount=1.-exp(-d*.000102*low*(1.+.7*pow(spot(dir),5.)));
  amount=mix(amount,1.,smoothstep(uFar*.62,uFar,d));
  vec3 air=mix(mix(vec3(.376,.529,.627),vec3(.505,.481,.553),uGold),horizon(dir),.15+.85*smoothstep(.2,1.,amount));
  air=mix(air,mix(vec3(.355,.562,.721),vec3(.477,.52,.601),uGold),smoothstep(.71,1.,amount)*(1.-exp(-max(0.,dir.y)*5.8)));
  return mix(rgb,air,amount);
}
float shade(vec2 at){
  vec4 n=texture2D(uNoise,at/23800.+vec2(-uTime*.00027,.437));
  return mix(.79,1.02,smoothstep(.24,.53,n.b*.75+n.a*.25));
}
float dith(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
`
const SKY = `
varying vec3 vDir;
void main(){
  vec3 d=normalize(vDir);
  float s=spot(d);
  vec3 h=horizon(d);
  float y=max(0.,d.y);
  vec3 mid=mix(vec3(.355,.562,.721),vec3(.60,.562,.596),uGold);
  vec3 top=mix(vec3(.067,.211,.383),vec3(.153,.245,.397),uGold);
  vec3 c=mix(h,mid,1.-exp(-y*5.8));
  c=mix(c,top,smoothstep(.065,1.,y));
  if(y>.01){
    vec2 p=d.xz/max(y,.02);
    vec2 uv=p*vec2(.059,.124)+vec2(uTime*.00028,.41);
    vec3 n=texture2D(uNoise,uv).gba;
    float streaks=smoothstep(.55,.88,n.y*.68+n.z*.21+n.x*.11);
    vec3 cir=mix(vec3(1.,.982,.94),vec3(1.,.82,.62),uGold);
    c=mix(c,cir,streaks*.32*smoothstep(.03,.21,y));
  }
  vec3 glow=mix(vec3(1.,.91,.7),vec3(1.,.585,.231),uGold);
  c+=glow*(pow(s,12.)*.15+pow(s,74.)*.18+pow(s,510.)*.31+pow(s,1600.)*.22);
  float streak=pow(s,18.)*(1.-smoothstep(0.,.045,abs(d.y-uSun.y)));
  c+=glow*(streak*.10+pow(s,3.)*.045);
  c=mix(c,vec3(1.,.999,.908),smoothstep(.99978,.99985,s));
  c+=(dith(gl_FragCoord.xy)-.5)/255.;
  gl_FragColor=vec4(c,1.);
}
`
export class Sky {
  uniforms = {
    uNoise: { value: packedNoise() },
    uSun: { value: new T.Vector3(0.51, 0.53, -0.795).normalize() },
    uGold: { value: 0 },
    uTime: { value: 0 },
    uFar: { value: 16000 },
  }
  dome: T.ShaderMaterial
  lite: T.ShaderMaterial
  mesh: T.Mesh
  clouds: T.Mesh
  sunlight = new T.DirectionalLight(0xfff3d5, 2.35)
  fill = new T.HemisphereLight(0xe4f2ff, 0x95a7aa, 1.66)
  constructor(scene: T.Scene, texture: T.Texture, world?: World) {
    this.mesh = new T.Mesh(
      new T.SphereGeometry(1, 64, 40),
      new T.ShaderMaterial({
        uniforms: this.uniforms,
        depthWrite: false,
        side: T.BackSide,
        vertexShader: `varying vec3 vDir;void main(){
        vDir=position;vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
        gl_Position=p.xyww;
      }`,
        fragmentShader: AIR + SKY,
      }),
    )
    this.dome = this.mesh.material as T.ShaderMaterial
    this.lite = new T.ShaderMaterial({
      uniforms: this.uniforms,
      depthWrite: false,
      side: T.BackSide,
      vertexShader:
        AIR +
        `
        varying vec3 vBase,vRay;
        void main(){
          vRay=position;
          float y=max(0.,position.y);
          vec3 mid=mix(vec3(.355,.562,.721),vec3(.477,.52,.601),uGold);
          vec3 top=mix(vec3(.067,.211,.383),vec3(.153,.245,.397),uGold);
          vBase=mix(mix(horizon(position),mid,1.-exp(-y*5.8)),top,smoothstep(.065,1.,y));
          vec4 p=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
          gl_Position=p.xyww;
        }`,
      fragmentShader: `
        uniform vec3 uSun;uniform float uGold;
        varying vec3 vBase,vRay;
        float dith(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
        void main(){
          vec3 rd=normalize(vRay);
          float s=clamp(dot(rd,uSun),0.,1.);
          vec3 glow=mix(vec3(1.,.91,.7),vec3(1.,.585,.231),uGold);
          vec3 c=vBase+glow*(.15*smoothstep(.80,1.,s)+.3*smoothstep(.977,1.,s)+.27*smoothstep(.994,1.,s));
          float streak=pow(s,18.)*(1.-smoothstep(0.,.045,abs(rd.y-uSun.y)));
          c+=glow*(streak*.08+.06*smoothstep(.55,1.,s));
          c=mix(c,vec3(1.,.999,.908),smoothstep(.99972,.99991,s));
          c+=(dith(gl_FragCoord.xy)-.5)/255.;
          gl_FragColor=vec4(c,1.);
        }`,
    })
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 40
    const random = rng(145982)
    const geo = new T.BufferGeometry(),
      center = [],
      shape = [],
      uv = [],
      inds = []
    for (let i = 0; i < 91; i++) {
      const a = random() * TAU,
        r = Math.sqrt(random()) * 17500
      const x = Math.cos(a) * r,
        z = Math.sin(a) * r
      const breadth = 1020 + random() ** 1.53 * 4770
      let y = 962 + random() * 1610 + breadth * 0.128
      const id = Math.floor(random() * 4)
      if (world) {
        // Keep the whole billboard clear of peaks so clouds never slice slopes.
        const halfH = breadth * (0.244 + (i % 8) * 0.026) * 0.5
        let top = -1e9
        for (const [ox, oz] of [
          [0, 0],
          [breadth * 0.35, 0],
          [-breadth * 0.35, 0],
          [0, breadth * 0.35],
          [0, -breadth * 0.35],
        ] as const)
          top = Math.max(top, world.height(x + ox, z + oz))
        y = Math.max(y, top + 120 + halfH)
      }
      for (let v = 0; v < 4; v++) {
        center.push(x, y, z)
        shape.push(breadth, 0.244 + (i % 8) * 0.026, id)
        uv.push(i % 2 ? 1 - (v & 1) : v & 1, v >> 1)
      }
      const j = i * 4
      inds.push(j, j + 1, j + 2, j + 1, j + 3, j + 2)
    }
    geo.setAttribute('position', new T.Float32BufferAttribute(center, 3))
    geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
    geo.setAttribute('shape', new T.Float32BufferAttribute(shape, 3))
    geo.setIndex(inds)
    this.clouds = new T.Mesh(
      geo,
      new T.ShaderMaterial({
        uniforms: { ...this.uniforms, uClouds: { value: texture } },
        transparent: true,
        depthWrite: false,
        vertexShader: `
      attribute vec3 shape;uniform float uTime;
      varying vec2 vUv;varying vec3 vRay;varying float vAlpha;
      void main(){
        vec3 v=position;
        v.x+=mod(uTime*6.4,${PERIOD}.0);
        v.xz-=${PERIOD}.0*floor((v.xz-cameraPosition.xz)/${PERIOD}.0+.5);
        vec3 center=v-cameraPosition;
        vec3 across=normalize(vec3(-center.z,0.,center.x));
        v+=((uv.x-.5)*across+vec3(0.,(uv.y-.5)*shape.y,0.))*shape.x;
        vRay=v-cameraPosition;
        vAlpha=smoothstep(.23,.67,length(center)/shape.x)*(1.-smoothstep(11300.,16600.,length(center)));
        vUv=(uv*.989+.0055+vec2(mod(shape.z,2.),1.-floor(shape.z*.5)))*.5;
        gl_Position=projectionMatrix*viewMatrix*vec4(v,1.);
      }`,
        fragmentShader:
          AIR +
          `
      varying vec2 vUv;varying vec3 vRay;varying float vAlpha;
      uniform sampler2D uClouds;
      void main(){
        vec4 f=texture2D(uClouds,vUv);
        if(f.a*vAlpha<.008)discard;
        vec3 dir=normalize(vRay);
        float light=smoothstep(.13,.88,f.x);
        vec3 a=mix(vec3(.471,.548,.624),vec3(.386,.389,.473),uGold);
        vec3 b=mix(vec3(.987,.971,.93),vec3(.989,.745,.54),uGold);
        vec3 c=mix(a,b,light)+.024*light;
        c=mix(c,mix(vec3(.92,.62,.44),vec3(.986,.745,.54),light),uGold*.16*(1.-light));
        c=mix(c,horizon(dir),.44*smoothstep(1800.,14400.,length(vRay)));
        c+=pow(spot(dir),22.)*vec3(.28,.21,.113);
        float ca=pow(f.a*vAlpha*.91,1.3)*.95;
        gl_FragColor=vec4(c+(dith(gl_FragCoord.xy)-.5)/255.,ca);
      }`,
      }),
    )
    this.clouds.renderOrder = 1
    this.clouds.frustumCulled = false
    this.setLight(false)
    scene.add(this.mesh, this.clouds, this.sunlight, this.fill)
  }
  setDetail(detail: number) {
    this.mesh.material = detail ? this.dome : this.lite
    // Economy tiers draw fewer clouds (indices are sequential per cloud).
    this.clouds.geometry.setDrawRange(0, detail === 0 ? 240 : detail === 1 ? 384 : 546)
  }
  static async load() {
    const tex = await new T.TextureLoader().loadAsync(cloudAtlas)
    tex.anisotropy = 4
    return tex
  }
  setLight(gold: boolean) {
    this.uniforms.uGold.value = +gold
    this.uniforms.uSun.value
      .set(gold ? 0.706 : 0.827, gold ? 0.269 : 0.64, gold ? -0.655 : -0.417)
      .normalize()
    this.sunlight.position.copy(this.uniforms.uSun.value).multiplyScalar(75)
    this.sunlight.intensity = gold ? 2.84 : 2.66
    this.sunlight.color.setHex(gold ? 0xffbc82 : 0xfff3dc)
    this.fill.color.setHex(gold ? 0xd3d5ff : 0xe3f1ff)
    this.fill.groundColor.setHex(gold ? 0x938091 : 0x96a8b7)
    this.fill.intensity = gold ? 1.39 : 1.65
  }
}
