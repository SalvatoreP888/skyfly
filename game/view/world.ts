import * as T from 'three'
import { lightRig, makeSky, setLight } from './atmosphere'
import { Chase } from './camera'
import { Orbit } from './orbit'
import { Metropolis } from './metropolis'
import { Effects } from './effects'
import { Suit } from './suit'
import { Storm } from './storm'
import type { Flight, Cue } from '../sim/flight'
import { Take } from '../sim/take'
import type { Options } from '../ui/overlay'

export class View {
  readonly canvas: HTMLCanvasElement
  private scene = new T.Scene()
  private u = lightRig()
  private suit!: Suit
  private dhor!: Suit
  private storm!: Storm
  private city!: Metropolis
  private renderer: T.WebGLRenderer
  readonly chase = new Chase()
  readonly orbit: Orbit
  readonly take = new Take()
  effects!: Effects
  private screening!: Effects
  private lastScreenTime = 0
  private hardware: boolean
  private lowPower: boolean
  private gl: WebGL2RenderingContext
  private fence: WebGLSync | null = null
  private scale = 1
  private avg = 0
  private rateTime = 0
  private buffer = new T.Vector2()
  private lastLight = -1
  private limit = 0
  private width = 0
  private height = 0
  frames = 0
  lost = false
  constructor(
    private f: Flight,
    private prefs: Options,
    private touch: boolean,
  ) {
    const original = document.getElementById('world') as HTMLCanvasElement
    const attributes: WebGLContextAttributes = {
      stencil: true,
      antialias: !touch && prefs.quality !== 1,
      powerPreference: 'high-performance',
      alpha: false,
    }
    let gl = original.getContext('webgl2', attributes)
    if (!gl) throw new Error('WebGL 2 is required. Enable hardware acceleration or try a recent browser.')
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    this.hardware = !(
      info && /swiftshader|llvmpipe|software|lavapipe/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    )
    // Multisampling is fixed at context creation. On desktop software
    // rasterizers it can double the time per frame. Select a single-sample
    // surface before binding controls, without probing every GPU twice.
    if (!this.hardware && prefs.quality === 0 && gl.getContextAttributes()?.antialias) {
      const plain = original.cloneNode(false) as HTMLCanvasElement
      const fallback = plain.getContext('webgl2', { ...attributes, antialias: false })
      if (fallback) {
        original.replaceWith(plain)
        gl.getExtension('WEBGL_lose_context')?.loseContext()
        gl = fallback
      }
    }
    this.gl = gl
    this.canvas = gl.canvas as HTMLCanvasElement
    this.orbit = new Orbit(this.canvas)
    this.lowPower = !this.hardware || touch
    this.renderer = new T.WebGLRenderer({
      canvas: this.canvas,
      context: gl,
      stencil: true,
      antialias: gl.getContextAttributes()?.antialias,
      alpha: false,
    })
    this.renderer.setClearColor(0x1e3144)
    this.renderer.outputColorSpace = T.SRGBColorSpace
  }
  async init() {
    const [sky, suit, dhor] = await Promise.all([makeSky(this.u), Suit.load(this.u), Suit.load(this.u, true)])
    this.suit = suit
    this.dhor = dhor
    this.storm = new Storm(this.u, dhor, this.f.sash.strands[0].length)
    this.effects = new Effects(this.u, suit, dhor)
    this.screening = new Effects(this.u, suit, dhor)
    this.screening.root.visible = false
    this.scene.add(this.screening.root)
    this.city = new Metropolis(this.u, this.f.city)
    this.scene.add(sky, suit.root, dhor.root, this.city.root, this.effects.root, this.storm.root)
    this.settings()
    this.reset()
  }
  get still() {
    return !this.hardware || this.prefs.reduced
  }
  get stats() {
    return {
      frames: this.frames,
      triangles: this.renderer.info.render.triangles,
      draws: this.renderer.info.render.calls,
      width: this.buffer.x,
      height: this.buffer.y,
      software: !this.hardware,
      samples: this.gl.getContextAttributes()?.antialias ? 'multisample' : 'single',
    }
  }
  settings() {
    const { paint, light, reduced } = this.prefs
    this.suit.paint(paint)
    this.dhor.paint(paint)
    this.chase.reduced = reduced
    if (light !== this.lastLight && !this.lost) {
      setLight(this.u, light)
      this.city.bake(
        this.renderer,
        Math.min(this.renderer.capabilities.maxTextureSize, this.lowPower ? 2048 : 4096),
      )
      this.lastLight = light
    }
    this.scale = 1
    this.avg = 0
  }
  resize() {
    this.width = innerWidth
    this.height = innerHeight
    this.chase.camera.aspect = this.width / Math.max(1, this.height)
    this.chase.screenHeight = this.height
    this.limit = 0
  }
  reset() {
    this.take.clear()
    this.chase.reset(this.f)
    this.effects.reset()
    this.resize()
  }
  openReplay() {
    if (!this.take.open()) return false
    this.orbit.open(this.f, this.chase.camera, this.chase.visor)
    this.orbit.directed = !this.prefs.reduced
    this.seek(0)
    this.take.running = true
    return true
  }
  seek(seconds: number) {
    if (!this.take.active) return
    this.screening.reset()
    this.take.seek(seconds, this.prefs.reduced ? undefined : (frame) => this.screening.sample(frame))
    this.lastScreenTime = this.take.position
  }
  advanceReplay(dt: number, cue: (name: Cue, power: number) => void) {
    this.take.advance(dt, (image, events) => {
      if (!this.prefs.reduced) this.screening.sample(image)
      for (const event of events) {
        this.screening.cue(image, event.key, event.strength)
        cue(event.key, event.strength)
      }
    })
  }
  restore() {
    this.fence = null
    this.city.forgetShadow()
    this.lost = false
    this.lastLight = -1
    this.settings()
    this.resize()
  }
  ready() {
    if (this.lost) return false
    if (!this.fence) return true
    if (this.gl.clientWaitSync(this.fence, 0, 0) === this.gl.TIMEOUT_EXPIRED) return false
    this.gl.deleteSync(this.fence)
    this.fence = null
    return true
  }
  private adapt(time: number, dt: number) {
    if (this.prefs.quality !== 0 || dt > 0.29) return
    this.avg = this.avg ? this.avg * 0.91 + 0.09 * dt : dt
    if (time < this.rateTime) return
    const goal = this.hardware ? (this.touch ? 0.035 : 0.026) : 0.082
    if (this.avg > goal * 1.24) {
      this.scale = Math.max(0.62, this.scale - 0.1)
      this.rateTime = time + 0.91
    } else if (this.avg < goal * 0.83 && this.scale < 1) {
      this.scale = Math.min(1, this.scale + 0.07)
      this.rateTime = time + 3
    }
  }
  draw(intro: number, t: number, dt: number, still = false) {
    if (this.lost) return
    const quality = this.prefs.quality
    const cinema = still || quality === 2
    if (!still) this.adapt(t, dt)
    const light = !cinema && (quality === 1 || !this.hardware)
    const maxPixels = cinema
      ? this.touch
        ? 1280000
        : 2450000
      : !this.hardware
        ? 154000
        : (this.touch ? 890000 : 1720000) * (light ? 0.62 : 1)
    const scale = cinema ? 1 : this.scale
    const budget = Math.round(maxPixels * scale * scale)
    if (budget !== this.limit) {
      const pixelRatio = Math.min(devicePixelRatio, Math.sqrt(budget / Math.max(1, this.width * this.height)))
      this.renderer.setSize(
        Math.max(1, Math.floor(pixelRatio * this.width)),
        Math.max(1, Math.floor(pixelRatio * this.height)),
        false,
      )
      this.renderer.getDrawingBufferSize(this.buffer)
      this.u.bufferHeight.value = this.buffer.y
      this.limit = budget
    }
    this.u.quality.value = light ? 0.34 : cinema ? 1 : this.touch ? 0.67 : 0.96
    const replay = this.take.active
    const pilot = replay ? this.take.image : this.f
    this.u.clock.value = (replay ? this.take.clock : t) % 4000
    const cam = this.chase.camera
    if (this.orbit.active) this.orbit.place(this.f, cam, this.take)
    else this.chase.update(this.f, Math.min(dt, 0.12), intro, t)
    this.city.update(cam.position, cam)
    const visibility = this.orbit.active ? 1 : this.chase.visibility
    this.dhor.root.visible = pilot.dhor
    this.suit.root.visible = !pilot.dhor
    const active = pilot.dhor ? this.dhor : this.suit
    active.update(pilot, visibility)
    this.storm.update(pilot, cam, visibility > 0.2, this.prefs.reduced)
    this.effects.root.visible = !replay
    this.screening.root.visible = replay
    const effects = replay ? this.screening : this.effects
    effects.update(
      pilot,
      cam,
      replay
        ? Math.min(0.11, Math.max(0, this.take.position - this.lastScreenTime))
        : this.orbit.active
          ? 0
          : Math.min(dt, 0.11),
      visibility > 0.1,
      this.buffer.y,
      this.prefs.reduced,
    )
    this.lastScreenTime = this.take.position
    this.renderer.render(this.scene, cam)
    this.frames++
    if (this.fence) this.gl.deleteSync(this.fence)
    this.fence = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    this.gl.flush()
  }
}
