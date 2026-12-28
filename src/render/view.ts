import { softwareRasterizer } from './pacing'
import { Cockpit } from './cockpit'
import { Scenery } from './scenery'
import { Course } from '../simulation/course'
import * as T from 'three'
import { Sky } from './sky'
import { Terrain } from './terrain'
import { Aircraft } from './aircraft'
import { World } from '../simulation/world'
import { Flight, FLEET, type Flyer } from '../simulation/flight'
import { damp, DEG, wrapAngle, clamp } from '../simulation/math'

const trailing = new T.Euler(),
  p = new T.Vector3(),
  q = new T.Quaternion(),
  v = new T.Vector3()
export class View {
  scene = new T.Scene()
  camera = new T.PerspectiveCamera(56, 1, 0.48, 36000)
  sky: Sky
  scenery: Scenery
  course = new Course()
  terrain: Terrain
  cockpit = new Cockpit()
  fleet: Aircraft[]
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
    this.sky = new Sky(this.scene, clouds)
    // Only the selected aircraft casts into this small, tightly fitted map.
    // Terrain and scenery lighting are baked independently.
    const key = this.sky.sunlight
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = T.PCFSoftShadowMap
    key.castShadow = true
    key.shadow.mapSize.set(512, 512)
    const ortho = key.shadow.camera
    ortho.left = ortho.bottom = -6.3
    ortho.right = ortho.top = 6.3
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
    for (const model of this.fleet)
      this.cockpit.attachWings(model.wings, model.id === 1, model.wingClip)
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
    this.yaw = f.course
    this.pitch = f.gamma
    this.bank = f.bank
    this.orbit = this.elevation = 0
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
      plane = this.fleet[craft],
      body = plane.root
    this.sky.uniforms.uTime.value = time
    this.sky.setDetail(this.detail)
    for (const a of this.fleet) a.root.visible = a === plane
    body.visible = menu || !cockpit
    plane.update(
      time,
      menu ? 0.65 : f.engine,
      f.rollInput,
      this.detail === 0,
      menu ? 0 : f.burner,
    )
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
        9.7,
        FLEET[craft].camera.menu / (halfHeight * aspect * (portrait ? 0.83 : 0.53)),
      )
      const x = portrait ? -0.008 : 0.16
      const y = portrait ? 0.337 : 0.494
      body.position.set(
        2 * x * distance * halfHeight * aspect,
        (1 - 2 * y) * distance * halfHeight,
        -distance,
      )
      body.position.applyQuaternion(cam.quaternion).add(cam.position)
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
      if (cockpit) {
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
    this.renderer.shadowMap.enabled = this.detail > 0 && body.visible
    const sun = this.sky.sunlight
    sun.target.position.copy(body.position)
    sun.position.copy(body.position).addScaledVector(this.sky.uniforms.uSun.value, 15)
    cam.near = menu ? 1.72 : cockpit ? 0.53 : Math.min(3.1, 1 + f.agl * 0.052)
    cam.updateProjectionMatrix()
    cam.updateMatrixWorld()
    this.terrain.update(cam, this.detail)
    this.sky.uniforms.uFar.value = this.terrain.drawRadius
    this.scenery.update(cam, time, f, this.course, menu, this.detail)
    this.renderer.info.reset()
    this.renderer.render(this.scene, cam)
    if (!menu && cockpit) this.cockpit.render(this.renderer, f as Flight, aspect, this.orbit, this.elevation, time)
  }
}
