import { softwareRasterizer } from './pacing'
import { Cockpit } from './cockpit'
import { Scenery } from './scenery'
import { Course } from '../simulation/course'
import * as T from 'three'
import { Sky } from './sky'
import { Terrain } from './terrain'
import { Aircraft } from './aircraft'
import { World } from '../simulation/world'
import { Flight, FLEET, CRAFT, type Flyer } from '../simulation/flight'
import type { SuitFlight } from '../simulation/suit'
import { SuitModel, EYE } from './suit'
import { damp, DEG, wrapAngle, clamp, smooth } from '../simulation/math'

const trailing = new T.Euler(),
  p = new T.Vector3(),
  q = new T.Quaternion(),
  v = new T.Vector3()
export class View {
  scene = new T.Scene()
  camera = new T.PerspectiveCamera(56, 1, 0.48, 26000)
  sky: Sky
  scenery: Scenery
  course = new Course()
  terrain: Terrain
  cockpit = new Cockpit()
  fleet: Aircraft[]
  suit: SuitModel
  renderer: T.WebGLRenderer
  software = softwareRasterizer()
  detail = 2
  resolution = 1
  width = 0
  height = 0
  yaw = 0
  pitch = 0
  bank = 0
  orbit = 0
  private landEase = 0 // suit near-ground camera ease (hysteresis state)
  private boom = -1 // suit chase arm after terrain shortening (m)
  private speedFeel = 0 // suit chase FOV: smoothed speed 0..1 (attack/release damped)
  private boostKick = 0 // suit chase FOV: boost-entry impulse (deg, decays in ~0.5 s)
  private boostLatch = false // suit chase FOV: previous-frame boost-active latch
  elevation = 0
  constructor(el: HTMLCanvasElement, world: World, clouds: T.Texture, relief: T.Texture[]) {
    this.renderer = new T.WebGLRenderer({
      canvas: el,
      alpha: false,
      antialias: !this.software,
      powerPreference: 'high-performance',
      stencil: false,
    })
    this.renderer.info.autoReset = false
    // The world shaders are display-referred by design; lock the pipeline so a
    // future three.js default change cannot silently shift only Phong craft.
    this.renderer.toneMapping = T.NoToneMapping
    this.renderer.outputColorSpace = T.SRGBColorSpace
    this.sky = new Sky(this.scene, clouds, world)
    // Only the selected aircraft casts into this small, tightly fitted map.
    // Terrain and scenery lighting are baked independently.
    const key = this.sky.sunlight
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = T.PCFSoftShadowMap
    key.castShadow = true
    key.shadow.mapSize.set(this.software ? 512 : 1024, this.software ? 512 : 1024)
    const ortho = key.shadow.camera
    ortho.left = ortho.bottom = -7.4
    ortho.right = ortho.top = 7.4
    ortho.near = 1
    ortho.far = 29
    ortho.updateProjectionMatrix()
    key.shadow.bias = -0.00028
    key.shadow.normalBias = 0.018
    this.scene.add(key.target)
    this.scenery = new Scenery(this.scene, world, this.sky)
    this.terrain = new Terrain(world, this.scene, this.sky, relief, this.scenery.grounds.map)
    const rim = new T.DirectionalLight(0xffedcd, 0.55)
    rim.position.set(-21, 0.9, 30)
    this.scene.add(rim)
    this.fleet = FLEET.map((_, id) => new Aircraft(id, this.sky))
    this.scene.add(...this.fleet.map((a) => a.root))
    this.cockpit.bindSky(this.sky)
    for (const model of this.fleet) this.cockpit.attachWings(model.wings, model.id === 1, model.wingClip)
    this.suit = new SuitModel(this.sky, world)
    this.scene.add(this.suit.root, this.suit.overlay)
    this.suit.warm(this.renderer, this.scene, this.camera)
    // Pre-compile economy-tier variants (terrain/sea lite + cockpit scene) so
    // the first Auto downgrade, afterburner or cockpit toggle never hitches.
    try {
      for (const t of this.terrain.tiles) t.mesh.material = this.terrain.low
      this.terrain.surface.material = this.terrain.lowWater
      this.sky.mesh.material = this.sky.lite
      this.renderer.compile(this.scene, this.camera)
      this.renderer.compile(this.cockpit.scene, this.cockpit.camera)
      for (const t of this.terrain.tiles) t.mesh.material = this.terrain.material
      this.terrain.surface.material = this.terrain.water
      this.sky.mesh.material = this.sky.dome
    } catch {
      for (const t of this.terrain.tiles) t.mesh.material = this.terrain.material
      this.terrain.surface.material = this.terrain.water
      this.sky.mesh.material = this.sky.dome
    }
  }
  resize(w = innerWidth, h = innerHeight) {
    this.width = w
    this.height = h
    this.camera.aspect = w / h
    this.renderer.setPixelRatio(this.resolution)
    this.renderer.setSize(w, h, false)
    this.camera.updateProjectionMatrix()
  }
  reset(f: Flyer) {
    this.yaw = f.suit ? (f as SuitFlight).yaw : f.course
    this.pitch = f.gamma
    this.bank = f.bank
    this.orbit = this.elevation = 0
    this.landEase = 0
    this.boom = -1
    this.speedFeel = 0
    this.boostKick = 0
    this.boostLatch = false
  }
  render(
    f: Flyer,
    blend: number,
    dt: number,
    time: number,
    menu: boolean,
    cockpit: boolean,
    craft = f.craft,
  ) {
    const cam = this.camera,
      aspect = cam.aspect,
      suit = CRAFT[craft].kind === 'suit',
      plane = suit ? undefined : this.fleet[craft],
      body = suit ? this.suit.root : plane!.root
    this.sky.uniforms.uTime.value = time
    this.sky.setDetail(this.detail)
    this.suit.root.visible = suit && (menu || !cockpit)
    // World-space suit FX must never leak frozen plumes into plane flights.
    this.suit.overlay.visible = suit
    for (const a of this.fleet) a.root.visible = !suit && a === plane
    if (!suit) body.visible = menu || !cockpit
    if (menu) {
      const portrait = aspect < 0.93
      cam.fov = portrait ? 61 : 49
      cam.position.set(
        -188 + Math.sin(time * 0.04) * 95,
        688 + Math.sin(time * 0.15) * 10,
        2750 + Math.cos(time * 0.025) * 116,
      )
      cam.rotation.set(-0.101, -0.36, 0, 'YXZ')
      const halfHeight = Math.tan((cam.fov * DEG) / 2)
      const distance = Math.max(
        suit ? 2.62 : 9.7,
        CRAFT[craft].camera.menu / (halfHeight * aspect * (portrait ? 0.83 : 0.53)),
      )
      const x = portrait ? (suit ? 0.0 : -0.008) : suit ? 0.15 : 0.16
      const y = portrait ? (suit ? 0.44 : 0.337) : suit ? 0.515 : 0.494
      body.position.set(
        2 * x * distance * halfHeight * aspect,
        (1 - 2 * y) * distance * halfHeight,
        -distance,
      )
      body.position.applyQuaternion(cam.quaternion).add(cam.position)
      if (suit)
        // Front three-quarter hero pose: visor, chest core and nameplate face
        // the menu camera instead of the backpack.
        body.rotation.set(
          0.03 + Math.sin(0.48 * time) * 0.02,
          2.62 + 0.1 * Math.sin(time * 0.19),
          0.03 + 0.03 * Math.sin(0.39 * time),
          'YXZ',
        )
      else
        body.rotation.set(
          0.044 + Math.sin(0.48 * time) * 0.018,
          1.618 + 0.054 * Math.sin(time * 0.19),
          0.205 + 0.037 * Math.sin(0.39 * time),
          'YXZ',
        )
    } else {
      p.lerpVectors(f.previous, f.pos, blend)
      q.slerpQuaternions(f.prevOrientation, f.orientation, blend).normalize()
      body.position.copy(p)
      body.quaternion.copy(q)
      if (suit) {
        const sf = f as SuitFlight
        // Yaw follow ~25% slower to cut jerk; camera position has no separate
        // damp (it derives from the interpolated body position), so it is left as-is.
        this.yaw += wrapAngle(sf.yaw - this.yaw) * (1 - Math.exp(-dt * 4.1))
        this.pitch = damp(this.pitch, f.gamma, 4.2, dt)
        this.bank = damp(this.bank, f.bank, 4.5, dt)
        if (cockpit) {
          // Helmet visor: eye socket position, view along the heading/velocity,
          // widening with speed and shaking faintly under power.
          const fov = aspect > 1 ? 74 : 82
          cam.fov = fov + 5 * smooth(60, 250, f.speed) + 3 * f.burner
          cam.position.copy(EYE).applyQuaternion(q).add(p)
          const cshake = 0.6 * (0.004 + 0.014 * f.burner) * smooth(30, 280, f.speed)
          if (cshake > 0.0001) {
            cam.position.x += (Math.sin(time * 47.3) + 0.5 * Math.sin(time * 71.9)) * cshake
            cam.position.y += (Math.cos(time * 53.9) + 0.5 * Math.sin(time * 83.1)) * cshake
          }
          cam.rotation.set(
            clamp(this.pitch * 0.55, -0.6, 0.6) + this.elevation,
            -(this.yaw - this.orbit),
            clamp(this.bank, -0.5, 0.5) * 0.12,
            'YXZ',
          )
        } else {
          // Suit chase boom: yaw follows suit heading; arm/FOV grow with speed.
          const speed = f.speed
          // Near-ground landing ease with hysteresis: engages below ~4.5 m AGL
          // and slow, releases only above 6 m / 16 m/s so it cannot flutter.
          const easeWanted =
            this.landEase > 0.5 ? (f.agl < 6 && speed < 16 ? 1 : 0) : f.agl < 4.5 && speed < 12 ? 1 : 0
          this.landEase = damp(this.landEase, easeWanted, 5, dt)
          const ease = this.landEase
          // Hero framing: close enough to read the armour and exhaust glow,
          // easing back and widening with speed without shrinking the suit.
          const armWanted = Math.max(
            2.5,
            2.8 + 0.95 * smooth(6, 120, speed) + 0.25 * smooth(120, 300, speed) - 0.45 * ease,
          )
          const height = 0.72 - 0.06 * smooth(8, 40, speed) + 0.35 * ease
          const yaw = this.yaw - this.orbit
          const fx = Math.sin(yaw),
            fz = -Math.cos(yaw),
            rx = Math.cos(yaw),
            rz = Math.sin(yaw)
          const side = 0.45
          const camY = p.y + height + this.elevation * 1.2
          // Terrain clearance along the boom (chest -> camera, three samples):
          // shorten the arm at once when blocked, then re-extend slowly. Two
          // bisection steps turn the 28% probe pops into ~7% glides.
          const fits = (a: number) => {
            const cx = p.x - fx * a + rx * side,
              cz = p.z - fz * a + rz * side
            if (camY <= Math.max(0, f.world.height(cx, cz)) + 0.5) return false
            for (let j = 1; j <= 3; j++) {
              const t = j / 3
              const sx = p.x + (cx - p.x) * t,
                sz = p.z + (cz - p.z) * t,
                sy = p.y + 0.6 + (camY - p.y - 0.6) * t
              if (sy < Math.max(0, f.world.height(sx, sz)) + 0.35) return false
            }
            return true
          }
          let clearArm = armWanted * 0.72 ** 6
          let blockedArm = armWanted
          for (let k = 0; k <= 6; k++) {
            const a = armWanted * 0.72 ** k
            if (fits(a)) {
              clearArm = a
              break
            }
            blockedArm = a
            clearArm = a * 0.72
          }
          for (let k = 0; k < 2; k++) {
            const mid = Math.sqrt(clearArm * blockedArm)
            if (fits(mid)) clearArm = mid
            else blockedArm = mid
          }
          if (this.boom <= 0 || clearArm < this.boom) this.boom = clearArm
          else this.boom = damp(this.boom, Math.min(clearArm, armWanted), 2.5, dt)
          const arm = Math.min(this.boom, armWanted)
          cam.position.set(p.x - fx * arm + rx * side, camY, p.z - fz * arm + rz * side)
          const ground = Math.max(0, f.world.height(cam.position.x, cam.position.z))
          cam.position.y = Math.max(ground + 0.45, cam.position.y)
          // Subtle engine / supersonic airframe shake.
          const shake = (0.004 + 0.014 * f.burner) * smooth(30, 280, speed) + 0.002 * smooth(200, 340, speed)
          if (shake > 0.0001) {
            cam.position.x += (Math.sin(time * 47.3) + 0.5 * Math.sin(time * 71.9)) * shake
            cam.position.y += (Math.cos(time * 53.9) + 0.5 * Math.sin(time * 83.1)) * shake
          }
          // Small velocity look-ahead, clamped so reverse flight or a supersonic
          // burn cannot push the suit out of frame.
          v.copy(f.vel).multiplyScalar(0.045)
          const la = v.length()
          if (la > 1.9) v.multiplyScalar(1.9 / la)
          v.set(p.x + v.x, p.y + 0.58 + v.y * 0.35, p.z + v.z)
          cam.lookAt(v)
          // Roll coupling at 0.35x, hard-capped at ±0.31 rad so the horizon stays mostly level.
          cam.rotateZ(clamp(clamp(-this.bank, -0.5, 0.5) * 0.3 * 0.35, -0.31, 0.31))
          // Smoothed FOV feel: attack/release damping avoids step-driven widening.
          const feelWanted = smooth(100, 350, speed)
          this.speedFeel = damp(this.speedFeel, feelWanted, feelWanted > this.speedFeel ? 3.5 : 2.5, dt)
          const boosting = f.burner > 0.5
          if (boosting && !this.boostLatch) this.boostKick = 3
          this.boostLatch = boosting
          this.boostKick = Math.max(0, this.boostKick - dt * 6)
          const baseFov = 54 + (aspect < 0.8 ? 5 : 0)
          cam.fov = baseFov + Math.min(15, 12 * this.speedFeel + 3 * clamp(f.burner) + this.boostKick)
        }
      } else if (cockpit) {
        cam.fov = aspect > 1 ? 78 : 87
        cam.position.set(0, 0.812, -0.138).applyQuaternion(q).add(p)
        cam.quaternion.copy(q)
        cam.rotateY(this.orbit)
        cam.rotateX(-0.049 + this.elevation)
      } else {
        this.yaw += wrapAngle(f.course - this.yaw) * (1 - Math.exp(-dt * 6.3))
        this.pitch = damp(this.pitch, f.gamma, 4.4, dt)
        this.bank = damp(this.bank, f.bank, 4.5, dt)
        const stretch = clamp((f.speed - 37) / 65)
        cam.fov = 52.5 + stretch * 6
        const length = Math.max(
          12.3,
          FLEET[craft].camera.chase /
            (Math.tan((cam.fov * DEG) / 2) *
              aspect *
              clamp(0.362 / Math.pow(aspect / 1.55, 0.53), 0.306, 0.646)),
        )
        const pitch = this.pitch - 0.305 - this.elevation,
          yaw = this.yaw - this.orbit
        v.set(0, 0, length).applyEuler(trailing.set(pitch, -yaw, 0, 'YXZ'))
        cam.position.copy(p).add(v)
        const ground = Math.max(0, f.world.height(cam.position.x, cam.position.z))
        cam.position.y = Math.max(ground + 1.23, cam.position.y)
        cam.lookAt(p)
        cam.rotateX(0.117)
        cam.rotateZ(-this.bank * 0.19)
      }
    }
    if (suit) this.suit.update(f as SuitFlight, dt, time, menu, this.detail)
    else plane!.update(time, menu ? 0.65 : f.engine, f.rollInput, this.detail === 0, menu ? 0 : f.burner)
    this.renderer.shadowMap.enabled = this.detail > 0 && body.visible
    const sun = this.sky.sunlight
    sun.target.position.copy(body.position)
    sun.position.copy(body.position).addScaledVector(this.sky.uniforms.uSun.value, 15)
    cam.near = menu
      ? suit
        ? 0.35
        : 1.72
      : suit
        ? cockpit
          ? 0.14
          : 0.2
        : cockpit
          ? 0.53
          : Math.min(3.1, 1 + f.agl * 0.052)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    this.terrain.update(cam, this.detail)
    this.sky.uniforms.uFar.value = this.terrain.drawRadius
    this.scenery.update(cam, time, f, this.course, menu, this.detail)
    this.renderer.info.reset()
    this.renderer.render(this.scene, cam)
    if (!menu && cockpit && !suit)
      this.cockpit.render(this.renderer, f as Flight, aspect, this.orbit, this.elevation, time, this.detail)
  }
}
