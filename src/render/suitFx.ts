import * as T from 'three'
import type { Sky } from './sky'
import type { World } from '../simulation/world'
import { clamp, smooth, TAU } from '../simulation/math'

// Thruster indices match SuitTelemetry.thruster:
// 0/1 boots, 2/3 palms, 4/5 back, 6/7 shoulders, 8/9 hips.
export const THRUSTER_COUNT = 10
// Plume colour families: 0 repulsor (white-blue, warms in overdrive),
// 1 afterburner booster (warm on boost), 2 manoeuvring stabiliser.
const KIND = [0, 0, 0, 0, 1, 1, 0, 0, 2, 2]
const BASE_LEN = [0.95, 0.95, 0.52, 0.52, 1.15, 1.15, 0.62, 0.62, 0.32, 0.32]
const BASE_RAD = [0.082, 0.082, 0.048, 0.048, 0.086, 0.086, 0.058, 0.058, 0.042, 0.042]

// --- Geometry templates (all prebuilt once in the constructor). ------------

function buildPlumeGeometry() {
  const R = 12
  const L = 6
  const pos: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const aIndex: number[] = []
  const aShell: number[] = []
  const aKind: number[] = []
  let base = 0
  for (let i = 0; i < THRUSTER_COUNT; i++) {
    for (let shell = 0; shell < 2; shell++) {
      for (let li = 0; li <= L; li++) {
        const z = li / L
        for (let r = 0; r <= R; r++) {
          const t = (r / R) * TAU
          pos.push(Math.cos(t), Math.sin(t), z)
          uv.push(r / R, z)
          aIndex.push(i)
          aShell.push(shell)
          aKind.push(KIND[i])
        }
      }
      for (let li = 0; li < L; li++)
        for (let r = 0; r < R; r++) {
          const a = base + li * (R + 1) + r
          const b = a + R + 1
          idx.push(a, b, a + 1, b, b + 1, a + 1)
        }
      base += (L + 1) * (R + 1)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.setAttribute('aIndex', new T.Float32BufferAttribute(aIndex, 1))
  g.setAttribute('aShell', new T.Float32BufferAttribute(aShell, 1))
  g.setAttribute('aKind', new T.Float32BufferAttribute(aKind, 1))
  g.setIndex(idx)
  return g
}

function buildGlowGeometry() {
  const pos: number[] = []
  const aIndex: number[] = []
  const aKind: number[] = []
  const idx: number[] = []
  for (let i = 0; i < THRUSTER_COUNT; i++) {
    const b = i * 4
    pos.push(-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0)
    for (let k = 0; k < 4; k++) {
      aIndex.push(i)
      aKind.push(KIND[i])
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('aIndex', new T.Float32BufferAttribute(aIndex, 1))
  g.setAttribute('aKind', new T.Float32BufferAttribute(aKind, 1))
  g.setIndex(idx)
  return g
}

function buildBlobGeometry() {
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], 3))
  g.setIndex([0, 1, 2, 0, 2, 3])
  return g
}

function buildCollarGeometry() {
  const SEG = 18
  // Cone along the body long axis (+Y = toward the head, which leads in the
  // prone cruise pose): apex just ahead of the head, opening back over the
  // torso and legs, so the vapour wraps the flight axis rather than the spine.
  const rings = [0.96, 0.66, 0.28, -0.1, -0.52, -1.05]
  const radii = [0.03, 0.15, 0.29, 0.44, 0.55, 0.63]
  const rows = rings.length
  const pos: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j <= SEG; j++) {
      const a = (j / SEG) * TAU
      const r = radii[i]
      pos.push(Math.cos(a) * r, rings[i], Math.sin(a) * r * 0.94)
      uv.push(j / SEG, i / (rows - 1))
    }
  }
  for (let i = 0; i < rows - 1; i++)
    for (let j = 0; j < SEG; j++) {
      const a = i * (SEG + 1) + j
      const b = a + SEG + 1
      idx.push(a, a + 1, b, b, a + 1, b + 1)
    }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

function buildStreakGeometry() {
  const N = 24
  const pos: number[] = []
  const aSeed: number[] = []
  const aOff: number[] = []
  const idx: number[] = []
  for (let i = 0; i < N; i++) {
    const ang = i * 2.39996
    const rad = 2.9 + 4.4 * clamp((i * 0.618 + 0.23) % 1)
    const ox = Math.cos(ang) * rad
    const oy = Math.sin(ang) * rad
    const seed = (i * 0.37 + 0.11) % 1
    const b = i * 4
    pos.push(0, -1, 0, 0, 1, 0, 1, 1, 0, 1, -1, 0)
    for (let k = 0; k < 4; k++) {
      aSeed.push(seed)
      aOff.push(ox, oy)
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  g.setAttribute('aSeed', new T.Float32BufferAttribute(aSeed, 1))
  g.setAttribute('aOff', new T.Float32BufferAttribute(aOff, 2))
  g.setIndex(idx)
  return g
}

const PARTICLE_COUNT = 128
const AURA_SIZE = 1
const TRAIL_COUNT = 4
const TRAIL_N = 40
const TRAIL_LIFE = 1.0
const TRAIL_DT = 0.03
const TRAIL_SOURCES = [4, 5, 0, 1] // back L/R, sole L/R
const Z_AXIS = new T.Vector3(0, 0, 1)

// Tiered thruster VFX for the Halcyon H1. Everything is prebuilt; update()
// writes only into preallocated vectors, uniforms and typed arrays.
export class SuitFx {
  // World-space containers: children are positioned in world coordinates.
  readonly world = new T.Group()
  // Body-local container (vapour collar inherits the root transform).
  readonly local = new T.Group()
  // Shared uniform arrays for the ten sockets.
  readonly upos: T.Vector3[] = []
  readonly uquat: T.Vector4[] = []
  readonly ushape: T.Vector4[] = []

  private plumeMesh: T.Mesh
  private glowMesh: T.Mesh
  private plumeMat: T.ShaderMaterial
  private glowMat: T.ShaderMaterial
  private blobMat: T.ShaderMaterial
  private partMat: T.ShaderMaterial
  private trailMat: T.ShaderMaterial
  private collarMat: T.ShaderMaterial
  private ringMat: T.ShaderMaterial
  private veilMat: T.ShaderMaterial
  private streakMat: T.ShaderMaterial
  private blobMesh: T.Mesh
  private partMesh: T.Mesh
  private trailMesh: T.Mesh
  private collarMesh: T.Mesh
  private ringMesh: T.Mesh
  private veilMesh: T.Mesh
  private streakMesh: T.Mesh
  private auraMesh: T.Mesh
  private auraMat: T.ShaderMaterial
  private partPosAttr: T.BufferAttribute
  private partDataAttr: T.BufferAttribute
  private trailPosAttr: T.BufferAttribute
  private trailTanAttr: T.BufferAttribute
  private trailAgeAttr: T.BufferAttribute

  // Particles.
  private pX = new Float32Array(PARTICLE_COUNT)
  private pY = new Float32Array(PARTICLE_COUNT)
  private pZ = new Float32Array(PARTICLE_COUNT)
  private pVx = new Float32Array(PARTICLE_COUNT)
  private pVy = new Float32Array(PARTICLE_COUNT)
  private pVz = new Float32Array(PARTICLE_COUNT)
  private pLife = new Float32Array(PARTICLE_COUNT)
  private pMax = new Float32Array(PARTICLE_COUNT)
  private pSize = new Float32Array(PARTICLE_COUNT)
  private pKind = new Float32Array(PARTICLE_COUNT)
  private pHead = 0
  private randState = 0x9e3779b9
  private emitAcc = 0

  // Contrails.
  private tPos = new Float32Array(TRAIL_COUNT * TRAIL_N * 3)
  private tBirth = new Float32Array(TRAIL_COUNT * TRAIL_N)
  private tCount = new Int32Array(TRAIL_COUNT)
  private trailTimer = 0
  private trailStrength = 0

  // Transonic state.
  private prevMach = 0
  private shockT = -1

  // Scratch.
  private tmpV = new T.Vector3()
  private tmpV2 = new T.Vector3()
  private tmpV3 = new T.Vector3()
  private tmpV4 = new T.Vector3()
  private tmpQ = new T.Quaternion()
  private tmpQ2 = new T.Quaternion()

  constructor(
    _sky: Sky,
    private ground: World,
  ) {
    for (let i = 0; i < THRUSTER_COUNT; i++) {
      this.upos.push(new T.Vector3())
      this.uquat.push(new T.Vector4(0, 0, 0, 1))
      this.ushape.push(new T.Vector4(0, 0, 1, 0))
    }
    this.world.matrixAutoUpdate = false
    this.world.frustumCulled = false
    const posU = { value: this.upos }
    const quatU = { value: this.uquat }
    const shapeU = { value: this.ushape }

    // 1. Merged additive plumes (double shell; shell 2 only at detail >= 1).
    this.plumeMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      side: T.DoubleSide,
      uniforms: {
        uPos: posU,
        uQuat: quatU,
        uShape: shapeU,
        uTime: { value: 0 },
        uDetail: { value: 2 },
        uWarm: { value: 0 },
      },
      vertexShader: PLUME_VERT,
      fragmentShader: PLUME_FRAG,
    })
    this.plumeMesh = new T.Mesh(buildPlumeGeometry(), this.plumeMat)
    this.plumeMesh.frustumCulled = false
    this.plumeMesh.renderOrder = 7

    // 2. Aperture glow billboards at the ten emitters.
    this.glowMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: {
        uPos: posU,
        uShape: shapeU,
        uTime: { value: 0 },
        uWarm: { value: 0 },
      },
      vertexShader: GLOW_VERT,
      fragmentShader: GLOW_FRAG,
    })
    this.glowMesh = new T.Mesh(buildGlowGeometry(), this.glowMat)
    this.glowMesh.frustumCulled = false
    this.glowMesh.renderOrder = 8

    // 3. Ground glow patch (fake illumination below the suit).
    this.blobMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: { uColor: { value: new T.Color(0.35, 0.72, 0.95) }, uOpacity: { value: 0 } },
      vertexShader: BLOB_VERT,
      fragmentShader: BLOB_FRAG,
    })
    this.blobMesh = new T.Mesh(buildBlobGeometry(), this.blobMat)
    this.blobMesh.frustumCulled = false
    this.blobMesh.renderOrder = 2
    this.blobMesh.visible = false

    // 4. Pooled dust / water-spray billboards (detail >= 1).
    const pPos = new Float32Array(PARTICLE_COUNT * 4 * 3)
    const pData = new Float32Array(PARTICLE_COUNT * 4 * 3)
    const pCorner = new Float32Array(PARTICLE_COUNT * 4 * 2)
    const pIdx: number[] = []
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const b = i * 4
      pCorner.set([-1, -1, 1, -1, 1, 1, -1, 1], b * 2)
      pIdx.push(b, b + 1, b + 2, b, b + 2, b + 3)
    }
    const partGeo = new T.BufferGeometry()
    this.partPosAttr = new T.BufferAttribute(pPos, 3).setUsage(T.DynamicDrawUsage)
    this.partDataAttr = new T.BufferAttribute(pData, 3).setUsage(T.DynamicDrawUsage)
    partGeo.setAttribute('position', this.partPosAttr)
    partGeo.setAttribute('aCorner', new T.BufferAttribute(pCorner, 2))
    partGeo.setAttribute('aData', this.partDataAttr)
    partGeo.setIndex(pIdx)
    this.partMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.NormalBlending,
      uniforms: {},
      vertexShader: PART_VERT,
      fragmentShader: PART_FRAG,
    })
    this.partMesh = new T.Mesh(partGeo, this.partMat)
    this.partMesh.frustumCulled = false
    this.partMesh.renderOrder = 6
    this.partMesh.visible = false

    // 5. Camera-facing contrail ribbons (detail 2).
    const trPos = new Float32Array(TRAIL_COUNT * TRAIL_N * 2 * 3)
    const trTan = new Float32Array(TRAIL_COUNT * TRAIL_N * 2 * 3)
    const trAge = new Float32Array(TRAIL_COUNT * TRAIL_N * 2)
    const trSide = new Float32Array(TRAIL_COUNT * TRAIL_N * 2)
    const trIdx: number[] = []
    for (let t = 0; t < TRAIL_COUNT; t++) {
      const base = t * TRAIL_N
      for (let k = 0; k < TRAIL_N; k++) {
        trSide[(base + k) * 2] = -1
        trSide[(base + k) * 2 + 1] = 1
        trAge[(base + k) * 2] = 1
        trAge[(base + k) * 2 + 1] = 1
        if (k < TRAIL_N - 1) {
          const a = (base + k) * 2
          trIdx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3)
        }
      }
    }
    const trailGeo = new T.BufferGeometry()
    this.trailPosAttr = new T.BufferAttribute(trPos, 3).setUsage(T.DynamicDrawUsage)
    this.trailTanAttr = new T.BufferAttribute(trTan, 3).setUsage(T.DynamicDrawUsage)
    this.trailAgeAttr = new T.BufferAttribute(trAge, 1).setUsage(T.DynamicDrawUsage)
    trailGeo.setAttribute('position', this.trailPosAttr)
    trailGeo.setAttribute('aTan', this.trailTanAttr)
    trailGeo.setAttribute('aAge', this.trailAgeAttr)
    trailGeo.setAttribute('aSide', new T.BufferAttribute(trSide, 1))
    trailGeo.setIndex(trIdx)
    this.trailMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.NormalBlending,
      side: T.DoubleSide,
      uniforms: { uStrength: { value: 0 }, uWarm: { value: 0 } },
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
    })
    this.trailMesh = new T.Mesh(trailGeo, this.trailMat)
    this.trailMesh.frustumCulled = false
    this.trailMesh.renderOrder = 3
    this.trailMesh.visible = false

    // 6. Body-local transonic vapour collar (detail 2).
    this.collarMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.NormalBlending,
      side: T.DoubleSide,
      uniforms: { uTime: { value: 0 }, uVap: { value: 0 } },
      vertexShader: COLLAR_VERT,
      fragmentShader: COLLAR_FRAG,
    })
    this.collarMesh = new T.Mesh(buildCollarGeometry(), this.collarMat)
    this.collarMesh.frustumCulled = false
    this.collarMesh.renderOrder = 4
    this.collarMesh.visible = false
    this.local.add(this.collarMesh)

    // 7. Mach-1 shock ring quad (detail 2).
    this.ringMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      side: T.DoubleSide,
      uniforms: { uOpacity: { value: 0 }, uTime: { value: 0 } },
      vertexShader: RING_VERT,
      fragmentShader: RING_FRAG,
    })
    this.ringMesh = new T.Mesh(new T.PlaneGeometry(1, 1), this.ringMat)
    this.ringMesh.frustumCulled = false
    this.ringMesh.renderOrder = 5
    this.ringMesh.visible = false

    // 8. Restrained heat-shimmer veil behind the back nozzles (detail 2).
    this.veilMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: {
        uCenter: { value: new T.Vector3() },
        uSize: { value: 1 },
        uTime: { value: 0 },
        uAmt: { value: 0 },
      },
      vertexShader: VEIL_VERT,
      fragmentShader: VEIL_FRAG,
    })
    this.veilMesh = new T.Mesh(new T.PlaneGeometry(1, 1), this.veilMat)
    this.veilMesh.frustumCulled = false
    this.veilMesh.renderOrder = 4
    this.veilMesh.visible = false

    // 9. Supersonic speed streaks (detail 2).
    this.streakMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      side: T.DoubleSide,
      uniforms: {
        uOrigin: { value: new T.Vector3() },
        uDir: { value: new T.Vector3(0, 0, -1) },
        uTime: { value: 0 },
        uStrength: { value: 0 },
        uSpeed: { value: 0 },
      },
      vertexShader: STREAK_VERT,
      fragmentShader: STREAK_FRAG,
    })
    this.streakMesh = new T.Mesh(buildStreakGeometry(), this.streakMat)
    this.streakMesh.frustumCulled = false
    this.streakMesh.renderOrder = 3
    this.streakMesh.visible = false

    // 10. Camera-facing boost aura: soft engine bloom halo around the suit.
    this.auraMat = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: T.AdditiveBlending,
      uniforms: {
        uCenter: { value: new T.Vector3() },
        uSize: { value: AURA_SIZE },
        uTime: { value: 0 },
        uAmt: { value: 0 },
        uWarm: { value: 0 },
      },
      vertexShader: AURA_VERT,
      fragmentShader: AURA_FRAG,
    })
    this.auraMesh = new T.Mesh(new T.PlaneGeometry(1, 1), this.auraMat)
    this.auraMesh.frustumCulled = false
    this.auraMesh.renderOrder = 2
    this.auraMesh.visible = false

    this.world.add(
      this.plumeMesh,
      this.glowMesh,
      this.blobMesh,
      this.partMesh,
      this.trailMesh,
      this.ringMesh,
      this.veilMesh,
      this.streakMesh,
      this.auraMesh,
    )
  }

  reset() {
    this.pLife.fill(0)
    this.pHead = 0
    this.emitAcc = 0
    this.tCount.fill(0)
    this.trailTimer = 0
    this.trailStrength = 0
    this.tBirth.fill(-1e9)
    this.shockT = -1
    this.prevMach = 0
    this.randState = 0x9e3779b9
  }

  // Compile every VFX shader once up front (temporarily showing the hidden
  // transonic/boost meshes) so the first supersonic frame cannot hitch on a
  // shader compile.
  warm(renderer: T.WebGLRenderer, scene: T.Object3D, camera: T.Camera) {
    this.world.traverse((o) => {
      o.visible = true
    })
    this.collarMesh.visible = true
    renderer.compile(scene, camera)
    this.world.traverse((o) => {
      o.visible = false
    })
    this.world.visible = true
    this.plumeMesh.visible = true
    this.glowMesh.visible = true
    this.blobMesh.visible = true
    this.partMesh.visible = true
    this.auraMesh.visible = false
    this.collarMesh.visible = false
  }

  private rand() {
    this.randState = (Math.imul(this.randState, 1664525) + 1013904223) >>> 0
    return this.randState / 4294967296
  }

  // root: model root (its matrix must be current); sockets: 10 anchors in
  // thruster order (world matrices must be current); power: 10 fractions.
  update(
    dt: number,
    time: number,
    detail: number,
    menu: boolean,
    sockets: T.Object3D[],
    power: Float32Array,
    boost: number,
    speed: number,
    mach: number,
    pos: T.Vector3,
    quat: T.Quaternion,
    vel: T.Vector3,
    groundY: number,
    agl: number,
    water: boolean,
  ) {
    // World-space FX live in a scene-level group with an identity matrix, so
    // socket world positions draw directly in world coordinates.
    const adt = clamp(dt, 0, 0.05)
    const warm = menu ? 0 : smooth(0.3, 0.85, boost)

    // Read sockets, scale plumes by physical thrust fractions.
    let anyPower = false
    for (let i = 0; i < THRUSTER_COUNT; i++) {
      const m = sockets[i].matrixWorld
      this.upos[i].setFromMatrixPosition(m)
      this.tmpQ.setFromRotationMatrix(m)
      this.uquat[i].set(this.tmpQ.x, this.tmpQ.y, this.tmpQ.z, this.tmpQ.w)
      // During overdrive the twin back boosters always fire visually, even when
      // the allocator puts most of the lift on the boots and shoulders.
      const p = clamp((i === 4 || i === 5 ? Math.max(power[i], 0.9 * warm) : power[i]) as number, 0, 1)
      if (p > 0.012) anyPower = true
      const sp = Math.sqrt(p)
      let len = BASE_LEN[i] * (0.2 + 0.86 * sp)
      let rad = BASE_RAD[i] * (0.55 + 0.46 * sp)
      let gain = 1
      const kind = KIND[i]
      if (kind === 1) {
        len *= 1 + 0.78 * warm * smooth(0.15, 0.85, p)
        rad *= 1 + 0.24 * warm
        gain = 0.95 + 0.35 * warm
      } else if (kind === 0) {
        len *= 1 + 0.55 * warm * smooth(0.2, 0.9, p)
        rad *= 1 + 0.16 * warm
        gain = (i === 6 || i === 7 ? 0.72 : 0.86) + 0.22 * warm
      } else {
        len *= 1 + 0.2 * warm
        gain = 0.6
      }
      this.ushape[i].set(len, rad, gain, p)
    }
    // The warm-up pass hides the whole group to compile shaders; restore it or
    // every plume, trail and ground glow is skipped by the renderer.
    if (!this.world.visible) this.world.visible = true
    this.plumeMesh.visible = anyPower
    this.glowMesh.visible = anyPower
    // Menu idle runs the plume flicker in slow motion against the breathing pose.
    const fxTime = menu ? time * 0.35 : time
    this.plumeMat.uniforms.uTime.value = fxTime
    this.plumeMat.uniforms.uDetail.value = detail
    this.plumeMat.uniforms.uWarm.value = warm
    this.glowMat.uniforms.uTime.value = fxTime
    this.glowMat.uniforms.uWarm.value = warm

    // ---- Ground glow blob (always, when near the surface) -----------------
    const down = clamp(
      (power[0] + power[1]) * 0.46 +
        (power[2] + power[3]) * 0.14 +
        (power[6] + power[7]) * 0.14 +
        (power[8] + power[9]) * 0.06,
      0,
      1.4,
    )
    const gfade = menu ? 0 : 1 - smooth(0.8, 15, agl)
    const blobOp = gfade * (0.09 + 0.42 * down) * (0.78 + 0.32 * warm)
    if (blobOp > 0.008) {
      this.blobMesh.visible = true
      this.blobMesh.position.set(pos.x, groundY + 0.12, pos.z)
      const br = (0.85 + 1.25 * down + 0.9 * warm) * (1.15 - 0.3 * gfade)
      this.blobMesh.scale.set(br, 1, br)
      this.blobMat.uniforms.uOpacity.value = blobOp
      const c = this.blobMat.uniforms.uColor.value as T.Color
      c.setRGB(0.35 + 0.6 * warm, 0.72 - 0.2 * warm, 0.95 - 0.65 * warm)
    } else {
      this.blobMesh.visible = false
    }

    // ---- Detail >= 1: dust / water spray pool -----------------------------
    if (detail >= 1 && !menu) {
      const emitOn = agl < 5.6 && down > 0.08
      if (emitOn) {
        this.emitAcc += dt * (10 + 46 * down) * (1 - smooth(2.2, 5.6, agl))
        let spawned = 0
        while (this.emitAcc >= 1 && spawned < 10) {
          this.emitAcc -= 1
          spawned++
          const i = this.pHead
          this.pHead = (this.pHead + 1) & (PARTICLE_COUNT - 1)
          const r1 = this.rand()
          const r2 = this.rand()
          const r3 = this.rand()
          const r4 = this.rand()
          const ang = r1 * TAU
          // Downwash originates at the boots, not the body centre.
          const boot = r1 > 0.5 ? this.upos[0] : this.upos[1]
          const rad = (0.08 + 0.42 * r2) * (water ? 1.35 : 1) * (0.7 + 0.4 * down)
          const sx = boot.x + Math.cos(ang) * rad
          const sz = boot.z + Math.sin(ang) * rad
          let sy: number
          if (water) sy = 0.03 + 0.06 * r3
          else sy = Math.max(0, this.ground.height(sx, sz)) + 0.04 + 0.04 * r3
          this.pX[i] = sx
          this.pY[i] = sy
          this.pZ[i] = sz
          const sp = water ? 2.4 + 3.6 * r3 : 1.2 + 2.2 * r3
          this.pVx[i] = Math.cos(ang) * sp + vel.x * 0.22
          this.pVy[i] = water ? 1.4 + 3.0 * r4 : 0.5 + 1.5 * r4
          this.pVz[i] = Math.sin(ang) * sp + vel.z * 0.22
          this.pLife[i] = this.pMax[i] = water ? 0.45 + 0.55 * r4 : 0.6 + 0.7 * r4
          this.pSize[i] = water ? 0.07 + 0.1 * r2 : 0.1 + 0.12 * r2
          this.pKind[i] = water ? 1 : 0
        }
        if (this.emitAcc > 2) this.emitAcc = 0
      } else {
        this.emitAcc = 0
      }
      const gp = this.partPosAttr.array as Float32Array
      const gd = this.partDataAttr.array as Float32Array
      let anyAlive = false
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        let life = this.pLife[i]
        if (life > 0) {
          life -= adt
          this.pLife[i] = life
          if (life > 0) {
            const waterP = this.pKind[i] > 0.5
            this.pVy[i] -= (waterP ? 5.2 : 1.6) * adt
            const drag = 1 - 2.0 * adt
            this.pVx[i] *= drag
            this.pVy[i] *= drag
            this.pVz[i] *= drag
            let nx = this.pX[i] + this.pVx[i] * adt
            let ny = this.pY[i] + this.pVy[i] * adt
            let nz = this.pZ[i] + this.pVz[i] * adt
            if (!waterP) {
              const gy = Math.max(0, this.ground.height(nx, nz)) + 0.02
              if (ny < gy) {
                ny = gy
                this.pVy[i] = 0
                this.pVx[i] *= 0.7
                this.pVz[i] *= 0.7
              }
            } else if (ny < 0.02) {
              ny = 0.02
              this.pVy[i] = 0
            }
            this.pX[i] = nx
            this.pY[i] = ny
            this.pZ[i] = nz
          }
        }
        let alpha = 0
        let size = 0
        if (life > 0) {
          anyAlive = true
          const t = life / this.pMax[i]
          const age = 1 - t
          size = this.pSize[i] * (0.7 + 1.15 * age) * (this.pKind[i] > 0.5 ? 1.15 : 1)
          alpha = Math.sqrt(Math.min(1, age * 6)) * Math.pow(t, 1.1) * (this.pKind[i] > 0.5 ? 0.56 : 0.38)
        }
        const cx = this.pX[i]
        const cy = this.pY[i]
        const cz = this.pZ[i]
        const kind = this.pKind[i]
        for (let k = 0; k < 4; k++) {
          const v = i * 4 + k
          gp[v * 3] = cx
          gp[v * 3 + 1] = cy
          gp[v * 3 + 2] = cz
          gd[v * 3] = size
          gd[v * 3 + 1] = alpha
          gd[v * 3 + 2] = kind
        }
      }
      this.partMesh.visible = anyAlive
      if (anyAlive) {
        this.partPosAttr.needsUpdate = true
        this.partDataAttr.needsUpdate = true
      }
    } else {
      // Drop stale puffs so returning to this tier never resurrects them.
      this.pLife.fill(0)
      this.partMesh.visible = false
    }

    // ---- Detail >= 2: high-speed cues -------------------------------------
    const high = detail >= 2 && !menu
    const fwd = this.tmpV.set(0, 0, -1).applyQuaternion(quat)
    const dir = this.tmpV2
    if (speed > 1) dir.copy(vel).multiplyScalar(1 / speed)
    else dir.copy(fwd)

    // Contrails behind back nozzles and boot soles (detail 1+; boost helps).
    if (detail >= 1 && !menu) {
      const wantTrail = speed > 55 || warm > 0.25
      this.trailStrength = smooth(55, 125, speed) * 0.92 + 0.22 * warm
      if (wantTrail) {
        // Distance-based sampling keeps Mach-1 ribbons smooth instead of
        // 10 m chords (frame travel bounds the densest spacing).
        const trailDt = clamp(2.2 / Math.max(speed, 20), 0.008, TRAIL_DT)
        this.trailTimer += dt
        if (this.trailTimer >= trailDt) {
          this.trailTimer %= trailDt
          for (let t = 0; t < TRAIL_COUNT; t++) {
            const base = t * TRAIL_N
            const cnt = Math.min(this.tCount[t] + 1, TRAIL_N)
            for (let k = cnt - 1; k >= 1; k--) {
              const p0 = (base + k) * 3
              const p1 = (base + k - 1) * 3
              this.tPos[p0] = this.tPos[p1]
              this.tPos[p0 + 1] = this.tPos[p1 + 1]
              this.tPos[p0 + 2] = this.tPos[p1 + 2]
              this.tBirth[base + k] = this.tBirth[base + k - 1]
            }
            const s = this.upos[TRAIL_SOURCES[t]]
            this.tPos[base * 3] = s.x
            this.tPos[base * 3 + 1] = s.y
            this.tPos[base * 3 + 2] = s.z
            this.tBirth[base] = time
            this.tCount[t] = cnt
          }
        }
      } else {
        this.trailTimer = 0
      }
      const gp = this.trailPosAttr.array as Float32Array
      const gt = this.trailTanAttr.array as Float32Array
      const ga = this.trailAgeAttr.array as Float32Array
      let anyTrail = false
      for (let t = 0; t < TRAIL_COUNT; t++) {
        const base = t * TRAIL_N
        let cnt = this.tCount[t]
        if (cnt > 0 && time - this.tBirth[base + cnt - 1] >= TRAIL_LIFE) {
          this.tCount[t] = 0
          cnt = 0
        }
        let lastTanX = dir.x
        let lastTanY = dir.y
        let lastTanZ = dir.z
        for (let k = 0; k < TRAIL_N; k++) {
          const v = (base + k) * 2
          if (k < cnt) {
            const p0 = (base + k) * 3
            const age = clamp((time - this.tBirth[base + k]) / TRAIL_LIFE, 0, 1)
            if (age < 1) anyTrail = true
            let tx = lastTanX
            let ty = lastTanY
            let tz = lastTanZ
            if (k < cnt - 1) {
              const p1 = (base + k + 1) * 3
              tx = this.tPos[p0] - this.tPos[p1]
              ty = this.tPos[p0 + 1] - this.tPos[p1 + 1]
              tz = this.tPos[p0 + 2] - this.tPos[p1 + 2]
              const l = Math.sqrt(tx * tx + ty * ty + tz * tz)
              if (l > 1e-5) {
                tx /= l
                ty /= l
                tz /= l
              } else {
                tx = lastTanX
                ty = lastTanY
                tz = lastTanZ
              }
              lastTanX = tx
              lastTanY = ty
              lastTanZ = tz
            }
            for (let s = 0; s < 2; s++) {
              gp[(v + s) * 3] = this.tPos[p0]
              gp[(v + s) * 3 + 1] = this.tPos[p0 + 1]
              gp[(v + s) * 3 + 2] = this.tPos[p0 + 2]
              gt[(v + s) * 3] = tx
              gt[(v + s) * 3 + 1] = ty
              gt[(v + s) * 3 + 2] = tz
              ga[v + s] = age
            }
          } else {
            for (let s = 0; s < 2; s++) {
              ga[v + s] = 1
              gt[(v + s) * 3] = dir.x
              gt[(v + s) * 3 + 1] = dir.y
              gt[(v + s) * 3 + 2] = dir.z
            }
          }
        }
      }
      this.trailMesh.visible = anyTrail && this.trailStrength > 0.01
      if (this.trailMesh.visible) {
        this.trailPosAttr.needsUpdate = true
        this.trailTanAttr.needsUpdate = true
        this.trailAgeAttr.needsUpdate = true
        this.trailMat.uniforms.uStrength.value = this.trailStrength
        this.trailMat.uniforms.uWarm.value = warm
      }
    } else {
      this.trailMesh.visible = false
      this.tCount.fill(0)
      this.trailTimer = 0
    }

    // Transonic vapour collar.
    let vap = 0
    if (high) {
      vap = smooth(0.84, 0.995, mach)
      if (mach > 1) vap = Math.max(vap, 0.72 + 0.1 * Math.sin(time * 27))
    }
    this.collarMesh.visible = vap > 0.012
    if (this.collarMesh.visible) {
      this.collarMat.uniforms.uVap.value = vap * 0.78
      this.collarMat.uniforms.uTime.value = time
    }

    // Mach-1 shock ring pop + sustained supersonic shimmer (touch tier too).
    if (detail >= 1 && !menu) {
      if (this.prevMach < 1 && mach >= 1) this.shockT = 0
      let popA = 0
      let popScale = 0
      if (this.shockT >= 0) {
        this.shockT += dt
        const prog = this.shockT / 0.8
        if (prog >= 1) this.shockT = -1
        else {
          popA = Math.pow(1 - prog, 1.6) * 0.85
          popScale = 2.0 + 4.0 * prog
        }
      }
      const susA = mach > 1.02 ? 0.085 + 0.03 * Math.sin(time * 31) : 0
      let ringA = 0
      let ringScale = 1
      if (popA > 0) {
        ringA = popA + susA
        ringScale = popScale
      } else if (susA > 0) {
        ringA = susA
        ringScale = 1.9 + 0.06 * Math.sin(time * 29)
      }
      this.ringMesh.visible = ringA > 0.008
      if (this.ringMesh.visible) {
        this.ringMesh.position.copy(pos).addScaledVector(dir, 0.85)
        this.ringMesh.quaternion.setFromUnitVectors(Z_AXIS, dir)
        this.ringMesh.scale.set(ringScale, ringScale, 1)
        this.ringMat.uniforms.uOpacity.value = ringA
        this.ringMat.uniforms.uTime.value = time
      }
    } else {
      this.ringMesh.visible = false
      this.shockT = -1
    }
    this.prevMach = mach

    // Heat-shimmer veil behind the boosters.
    const backPower = Math.max(power[4], power[5], 0.9 * warm * smooth(8, 55, speed))
    const veilAmt = high ? smooth(0.2, 0.75, warm) * smooth(0.2, 0.6, backPower) : 0
    this.veilMesh.visible = veilAmt > 0.02
    if (this.veilMesh.visible) {
      // Midpoint of the two back sockets, pushed downstream along the exhaust.
      this.tmpV.copy(this.upos[4]).add(this.upos[5]).multiplyScalar(0.5)
      this.tmpQ.set(this.uquat[4].x, this.uquat[4].y, this.uquat[4].z, this.uquat[4].w)
      this.tmpQ2.set(this.uquat[5].x, this.uquat[5].y, this.uquat[5].z, this.uquat[5].w)
      this.tmpV3.set(0, 0, 1).applyQuaternion(this.tmpQ)
      this.tmpV4.set(0, 0, 1).applyQuaternion(this.tmpQ2)
      this.tmpV3.add(this.tmpV4).multiplyScalar(0.5).normalize()
      this.tmpV.addScaledVector(this.tmpV3, 0.85 + 0.35 * veilAmt)
      ;(this.veilMat.uniforms.uCenter.value as T.Vector3).copy(this.tmpV)
      this.veilMat.uniforms.uSize.value = 1.05 + 0.3 * veilAmt
      this.veilMat.uniforms.uTime.value = time
      this.veilMat.uniforms.uAmt.value = veilAmt
    }

    // Engine bloom aura around the suit while boosting.
    const auraAmt = high || detail >= 1 ? clamp(warm * (0.42 + 0.25 * smooth(50, 240, speed)), 0, 0.5) : 0
    this.auraMesh.visible = auraAmt > 0.02
    if (this.auraMesh.visible) {
      ;(this.auraMat.uniforms.uCenter.value as T.Vector3).copy(pos)
      this.auraMat.uniforms.uSize.value = 2.5 + 0.5 * warm + 0.3 * smooth(120, 320, speed)
      this.auraMat.uniforms.uTime.value = time
      this.auraMat.uniforms.uAmt.value = auraAmt
      this.auraMat.uniforms.uWarm.value = warm
    }

    // Supersonic speed streaks.
    const streakAmt = high ? smooth(75, 150, speed) * 0.62 + warm * 0.42 * smooth(45, 100, speed) : 0
    this.streakMesh.visible = streakAmt > 0.02 && speed > 5
    if (this.streakMesh.visible) {
      ;(this.streakMat.uniforms.uOrigin.value as T.Vector3).copy(pos)
      ;(this.streakMat.uniforms.uDir.value as T.Vector3).copy(dir)
      this.streakMat.uniforms.uTime.value = time
      this.streakMat.uniforms.uStrength.value = clamp(streakAmt, 0, 1)
      this.streakMat.uniforms.uSpeed.value = speed
    }
  }
}

// --- Shaders ---------------------------------------------------------------

const PLUME_VERT = `
uniform vec3 uPos[10];
uniform vec4 uQuat[10];
uniform vec4 uShape[10];
uniform float uDetail;
attribute float aIndex;
attribute float aShell;
attribute float aKind;
varying vec2 vUv;
varying float vFade, vPower, vKind, vShell, vSeed, vGain;
vec3 qrot(vec4 q, vec3 v){ return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void main(){
  int i = int(aIndex + 0.5);
  vec4 sh = uShape[i];
  vec4 q = uQuat[i];
  float z = position.z;
  float prof = 0.42 + 0.58 * smoothstep(0.0, 0.10, z);
  if (aShell > 0.5) prof *= 1.55 * (0.72 + 0.38 * sin(3.14159 * z)) * pow(max(1.0 - z, 0.0), 0.35);
  else prof *= pow(max(1.0 - z, 0.0), 0.55);
  vec3 radial = qrot(q, vec3(position.x, position.y, 0.0));
  vec3 axis = qrot(q, vec3(0.0, 0.0, 1.0));
  vec3 wp = uPos[i] + axis * (z * sh.x * (aShell > 0.5 ? 0.86 : 1.0)) + radial * (sh.y * prof);
  // Economy tier: collapse the outer shell to the socket (zero-area, no fill).
  if (aShell > 0.5 && uDetail < 0.5) wp = uPos[i];
  vec3 vd = normalize(cameraPosition - wp);
  float edge = abs(dot(normalize(radial), vd));
  vFade = pow(clamp(1.0 - edge * 0.92, 0.0, 1.0), 2.1);
  // Fade plumes as they approach the camera so exhaust streaming past a close
  // chase camera stays a glow instead of filling the screen.
  vFade *= smoothstep(0.6, 2.2, distance(cameraPosition, wp));
  vUv = vec2(uv.x, z);
  vPower = sh.w;
  vKind = aKind;
  vShell = aShell;
  vSeed = aIndex * 1.7;
  vGain = sh.z;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`

const PLUME_FRAG = `
uniform float uTime, uDetail, uWarm;
varying vec2 vUv;
varying float vFade, vPower, vKind, vShell, vSeed, vGain;
void main(){
  float along = vUv.y;
  float p = smoothstep(0.015, 0.22, vPower);
  float glow = pow(max(1.0 - along, 0.0), vShell > 0.5 ? 1.9 : 1.15);
  float wave = 0.84 + 0.16 * sin(uTime * 43.0 + along * 15.0 + vUv.x * 12.566 + vSeed * 3.1)
             * (0.6 + 0.4 * sin(uTime * 17.0 + vSeed));
  float warm = 0.0;
  if (vKind < 0.5) warm = uWarm * 0.78;
  else if (vKind < 1.5) warm = uWarm;
  else warm = uWarm * 0.2;
  vec3 inner = mix(vec3(0.62, 0.93, 1.0), vec3(1.0, 0.64, 0.24), warm);
  vec3 outer = mix(vec3(0.18, 0.52, 1.0), vec3(1.0, 0.22, 0.04), warm);
  vec3 col = vShell > 0.5 ? outer : inner;
  if (vKind > 1.5) col = mix(col, vec3(0.5, 0.62, 0.68), 0.4);
  float dia = 1.0;
  if (uDetail > 1.5 && vShell < 0.5) {
    float d = 0.5 + 0.5 * cos(along * 34.0 - 1.2 + sin(uTime * 31.0 + vSeed) * 0.35);
    dia = mix(1.0, pow(d, 4.0) * 1.3 + 0.35, smoothstep(0.25, 0.8, vPower) * (0.55 + 0.45 * warm));
  }
  float gain = (vShell > 0.5 ? (uDetail < 0.5 ? 0.0 : 0.46) : 1.02) * vGain;
  float a = glow * wave * vFade * gain * p * dia;
  vec3 hot = mix(vec3(1.0, 0.98, 0.92), vec3(1.0, 0.9, 0.68), warm);
  col = mix(col, hot, smoothstep(0.2, 0.0, along) * 0.55);
  if (a < 0.004) discard;
  gl_FragColor = vec4(col * a * (1.18 - 0.08 * warm), a);
}`

const GLOW_VERT = `
uniform vec3 uPos[10];
uniform vec4 uShape[10];
uniform float uTime, uWarm;
attribute float aIndex;
attribute float aKind;
varying vec2 vUv;
varying float vA, vKind;
void main(){
  int i = int(aIndex + 0.5);
  float p = uShape[i].w;
  float isBoost = (aKind > 0.5 && aKind < 1.5) ? 1.0 : (aKind < 0.5 ? 0.72 : 0.15);
  float size = 0.062 + 0.16 * sqrt(p);
  size *= 1.0 + 0.34 * uWarm * isBoost;
  if (aKind > 1.5) size *= 0.72;
  size *= 0.93 + 0.07 * sin(uTime * 37.0 + aIndex * 2.3);
  vec3 c = uPos[i];
  vec3 toCam = normalize(cameraPosition - c);
  vec3 ref = abs(toCam.y) > 0.97 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 rt = normalize(cross(ref, toCam));
  vec3 up = cross(toCam, rt);
  vec3 wp = c + (rt * position.x + up * position.y) * size;
  vUv = position.xy;
  vA = smoothstep(0.015, 0.25, p) * (0.3 + 0.58 * p) * (1.0 + 0.38 * uWarm * isBoost);
  vA *= smoothstep(0.2, 1.0, distance(cameraPosition, c));
  vKind = aKind;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`

const GLOW_FRAG = `
uniform float uWarm;
varying vec2 vUv;
varying float vA, vKind;
void main(){
  float d = length(vUv);
  float a = pow(max(1.0 - d, 0.0), 2.1) * vA;
  if (a < 0.004) discard;
  float warm = (vKind < 0.5) ? uWarm * 0.78 : ((vKind > 0.5 && vKind < 1.5) ? uWarm : uWarm * 0.2);
  vec3 core = mix(vec3(0.84, 0.99, 1.0), vec3(1.0, 0.88, 0.64), warm);
  vec3 rim = mix(vec3(0.26, 0.64, 1.0), vec3(1.0, 0.38, 0.1), warm);
  vec3 col = mix(core, rim, smoothstep(0.0, 0.75, d));
  gl_FragColor = vec4(col * a * 1.35, a);
}`

const BLOB_VERT = `
varying vec2 vP;
void main(){
  vP = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

const BLOB_FRAG = `
uniform vec3 uColor;
uniform float uOpacity;
varying vec2 vP;
void main(){
  float d = length(vP);
  float k = max(1.0 - d, 0.0);
  float a = k * k * (0.62 + 0.38 * smoothstep(0.65, 0.0, d)) * uOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor * a, a);
}`

const PART_VERT = `
attribute vec2 aCorner;
attribute vec3 aData;
varying vec2 vUv;
varying float vA, vKind;
void main(){
  vec3 c = position;
  vec3 toCam = normalize(cameraPosition - c);
  vec3 ref = abs(toCam.y) > 0.97 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 rt = normalize(cross(ref, toCam));
  vec3 up = cross(toCam, rt);
  vec3 wp = c + (rt * aCorner.x + up * aCorner.y) * aData.x;
  vUv = aCorner;
  vA = aData.y;
  vKind = aData.z;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`

const PART_FRAG = `
varying vec2 vUv;
varying float vA, vKind;
void main(){
  float d = length(vUv);
  if (d > 1.0) discard;
  float a = smoothstep(1.0, 0.15, d) * vA;
  a *= 0.78 + 0.22 * sin(atan(vUv.y, vUv.x + 1e-5) * 3.0 + vKind * 7.0);
  if (a < 0.008) discard;
  vec3 col = mix(vec3(0.80, 0.74, 0.64), vec3(0.93, 0.97, 1.0), vKind);
  col *= 0.82 + 0.18 * smoothstep(1.0, 0.2, d);
  gl_FragColor = vec4(col, a);
}`

const TRAIL_VERT = `
attribute float aSide;
attribute float aAge;
attribute vec3 aTan;
uniform float uStrength;
varying float vA;
void main(){
  vec3 p = position;
  vec3 side = cross(aTan, cameraPosition - p);
  float sl = length(side);
  side = sl > 1e-5 ? side / sl : vec3(1.0, 0.0, 0.0);
  float w = mix(0.028, 0.12, aAge) * (0.65 + 0.55 * uStrength);
  vec3 wp = p + side * w * aSide;
  vA = smoothstep(0.0, 0.06, aAge) * pow(max(1.0 - aAge, 0.0), 1.25);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`

const TRAIL_FRAG = `
uniform float uStrength, uWarm;
varying float vA;
void main(){
  float a = vA * uStrength * 0.5;
  if (a < 0.004) discard;
  vec3 col = mix(vec3(0.82, 0.93, 1.0), vec3(1.0, 0.74, 0.42), uWarm * 0.75);
  gl_FragColor = vec4(col, a);
}`

const COLLAR_VERT = `
varying vec2 vUv;
varying vec3 vN, vPos;
void main(){
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPos = wp.xyz;
  vN = mat3(modelMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`

const COLLAR_FRAG = `
uniform float uTime, uVap;
varying vec2 vUv;
varying vec3 vN, vPos;
void main(){
  float along = vUv.y;
  float ang = vUv.x * 6.2832;
  float n = 0.5 + 0.5 * sin(ang * 5.0 + uTime * 9.0 + along * 11.0) * sin(ang * 3.0 - uTime * 6.0 + along * 7.0);
  float shape = smoothstep(0.0, 0.3, along) * (1.0 - smoothstep(0.45, 1.0, along));
  vec3 vd = normalize(cameraPosition - vPos);
  float rim = 1.0 - abs(dot(normalize(vN), vd));
  float a = shape * (0.16 + 0.38 * n) * (0.16 + 0.84 * pow(rim, 1.5)) * uVap * 0.65;
  if (a < 0.006) discard;
  gl_FragColor = vec4(0.86, 0.93, 1.0, a);
}`

const RING_VERT = `
varying vec2 vUv;
void main(){
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

const RING_FRAG = `
uniform float uOpacity, uTime;
varying vec2 vUv;
void main(){
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float band = smoothstep(0.66, 0.81, r) * (1.0 - smoothstep(0.83, 0.98, r));
  float shimmer = 0.82 + 0.18 * sin(atan(p.y, p.x + 1e-5) * 9.0 + uTime * 24.0);
  float haze = (1.0 - smoothstep(0.2, 0.86, r)) * 0.02;
  float a = (band * shimmer + haze) * uOpacity;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(0.82, 0.94, 1.0) * a * 1.35, a);
}`

const VEIL_VERT = `
uniform vec3 uCenter;
uniform float uSize;
varying vec2 vUv;
void main(){
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = uCenter + (right * position.x + up * position.y) * uSize;
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`

const VEIL_FRAG = `
uniform float uTime, uAmt;
varying vec2 vUv;
void main(){
  vec2 p = vUv * 2.0 - 1.0;
  float edge = smoothstep(1.0, 0.35, length(p * vec2(1.0, 0.9)));
  float w = sin(p.y * 8.0 + sin(p.x * 5.0 + uTime * 9.0) * 1.4 - uTime * 14.0);
  float bands = pow(max(0.0, w) * 0.5 + 0.5, 3.0);
  float a = edge * bands * uAmt * 0.16;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(1.0, 0.74, 0.48) * a, a);
}`

const STREAK_VERT = `
uniform vec3 uOrigin, uDir;
uniform float uTime, uStrength, uSpeed;
attribute float aSeed;
attribute vec2 aOff;
varying float vA;
void main(){
  vec3 upRef = abs(uDir.y) > 0.95 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 e1 = normalize(cross(uDir, upRef));
  vec3 e2 = cross(uDir, e1);
  float sp = fract(aSeed + uTime * (0.35 + uSpeed * 0.0075));
  float along = mix(1.0, -1.0, sp);
  vec3 radial = e1 * aOff.x + e2 * aOff.y;
  float seg = 1.8 + 1.8 * fract(aSeed * 7.3) + uSpeed * 0.01;
  vec3 center = uOrigin + uDir * (along * 24.0 + 8.0) + radial;
  vec3 side = cross(uDir, cameraPosition - center);
  float sl = length(side);
  side = sl > 1e-5 ? side / sl : e1;
  vec3 wp = center + uDir * ((position.x - 0.5) * seg) + side * (position.y * 0.016);
  vA = uStrength * smoothstep(0.0, 0.12, sp) * (1.0 - smoothstep(0.88, 1.0, sp)) * sin(3.14159 * position.x);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`

const STREAK_FRAG = `
varying float vA;
void main(){
  float a = vA * 0.55;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(0.84, 0.94, 1.0) * a, a);
}`

const AURA_VERT = `
uniform vec3 uCenter;
uniform float uSize;
varying vec2 vUv;
varying float vFade;
void main(){
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = uCenter + (right * position.x + up * position.y) * uSize;
  vUv = uv;
  vFade = smoothstep(0.6, 2.2, distance(cameraPosition, uCenter));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`

const AURA_FRAG = `
uniform float uTime, uAmt, uWarm;
varying vec2 vUv;
varying float vFade;
void main(){
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float halo = pow(max(1.0 - r, 0.0), 2.0);
  float ring = smoothstep(0.18, 0.42, r) * (1.0 - smoothstep(0.48, 0.78, r));
  float rays = pow(0.5 + 0.5 * sin(atan(p.y, p.x + 1e-5) * 9.0 + uTime * 1.5), 5.0);
  float streak = rays * smoothstep(0.18, 0.42, r) * (1.0 - smoothstep(0.62, 0.95, r));
  float a = (halo * 0.42 + ring * 0.11 + streak * 0.07 * halo) * uAmt * vFade;
  if (a < 0.004) discard;
  vec3 col = mix(mix(vec3(0.3, 0.78, 1.0), vec3(1.0, 0.5, 0.18), uWarm), vec3(1.0, 0.96, 0.88), halo * 0.3);
  gl_FragColor = vec4(col * a * 1.2, a);
}`
