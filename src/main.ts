import './style.css'
import terrainURL from './simulation/isles.bin?url'
import { Terrain } from './render/terrain'
import { World, strips } from './simulation/world'
import { Flight, FixedClock, CRAFT, DT, type Flyer } from './simulation/flight'
import { SuitFlight } from './simulation/suit'
import { GATES, stamp } from './simulation/course'
import { View } from './render/view'
import { DrawQueue } from './render/pacing'
import { Sky } from './render/sky'
import { clamp, damp } from './simulation/math'
import { HUD } from './ui/hud'
import { EngineAudio } from './ui/sound'
import { Controls } from './ui/input'
import { $, modeKeys, modes, suitedModes, shell, head, help, item, btn } from './ui/layout'
import { icon } from './ui/icons'
import { bestTimes } from './prefs'

type State = 'home' | 'flying' | 'pause' | 'crash' | 'finish' | 'settings' | 'map' | 'controls'
type Prefs = {
  quality: number
  invert: boolean
  metric: boolean
  sound: boolean
  gold: boolean
  fps: boolean
  best: number[]
}
const prefs: Prefs = {
  quality: 0,
  invert: false,
  metric: false,
  sound: true,
  gold: true,
  fps: false,
  best: bestTimes(undefined, CRAFT.length),
}
const store = 'sunward.aster.v1'
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(store) || '{}'))
  prefs.best = bestTimes(prefs.best, CRAFT.length)
} catch {}
const save = () => {
  try {
    localStorage.setItem(store, JSON.stringify(prefs))
  } catch {}
}
const query = new URLSearchParams(location.search)
const qa = query.has('qa')
const manual = qa && query.has('manual')
const noMotion = matchMedia('(prefers-reduced-motion: reduce)').matches
const cyclic = (v: number, count: number) => (v + count) % count
// Suit assist state shared by the HUD readout and QA telemetry: true while the
// assist is holding a stationary hover (position + altitude anchors engaged).
const hoverHold = (fl: Flyer) =>
  !!fl.suit &&
  !fl.ground &&
  fl.suit.stabilizer &&
  !fl.suit.idle &&
  Math.hypot(fl.vel.x, fl.vel.z) < 1.5 &&
  Math.abs(fl.vel.y) < 1.5 &&
  Math.hypot(fl.suit.omegaX, fl.suit.omegaY, fl.suit.omegaZ) < 0.5

async function boot() {
  const loader = $('loader')
  const canvas = $<HTMLCanvasElement>('world')
  if (!window.WebGL2RenderingContext)
    throw Error('This game needs a browser with WebGL 2 and hardware acceleration.')
  shell()
  const [world, cloudAtlas, relief] = await Promise.all([
    World.load(terrainURL),
    Sky.load(),
    Terrain.load(),
    document.fonts.load('italic 900 70px Barlow'),
    document.fonts.load('600 20px Outfit'),
    document.fonts.load('500 16px Plex'),
  ])
  let flight: Flyer = new Flight(world)
  const newFlyer = () =>
    CRAFT[craft].kind === 'suit'
      ? new SuitFlight(world, { wing: !!(CRAFT[craft] as { wing?: boolean }).wing })
      : new Flight(world)
  const view = new View(canvas, world, cloudAtlas, relief),
    course = view.course,
    clock = new FixedClock()
  const animatedHome = !noMotion && !view.software
  const queue = new DrawQueue(view.renderer.getContext() as WebGL2RenderingContext)
  const hud = new HUD(world),
    sound = new EngineAudio()
  const input = new Controls(action, () => flight.throttle)
  let state: State = 'home',
    returnTo: State = 'home',
    slot = 0,
    field = 0,
    craft = 0,
    cockpit = false,
    mousePreferred = false
  let hiddenHud = false,
    blocked = false,
    tab = input.touch ? 2 : 0
  let last = performance.now(),
    scenic = 1,
    drawStep = 0,
    win = 0,
    frames = 0,
    adjust = 0,
    smoothed = 16.7
  let bestMsg = '',
    issued = 0,
    paintedAt = 0,
    resizePending = true,
    needsPaint = true
  let audioPrev = { landed: false, bounce: false, boosting: false, water: false }
  let qualityCeiling = 1
  let stats = { fps: 0, ms: 0, calls: 0, triangles: 0, scale: 1 }
  const qualityNames = ['Auto', 'Economy', 'High']
  const pickMode = () => modeKeys[slot]
  function updateSettings() {
    hud.metric = !!prefs.metric
    input.invert = !!prefs.invert
    sound.enabled = !!prefs.sound
    view.sky.setLight(prefs.gold)
    for (const el of document.querySelectorAll<HTMLElement>('.sound')) {
      el.innerHTML = icon(prefs.sound ? 'volume' : 'mute')
      el.setAttribute('aria-label', prefs.sound ? 'Mute sound (V)' : 'Enable sound (V)')
      el.setAttribute('aria-pressed', String(prefs.sound))
    }
    const light = document.querySelector<HTMLElement>('.homebar [data-action="light"]')!
    light.innerHTML = icon(prefs.gold ? 'sunset' : 'sun')
    light.title = prefs.gold ? 'Switch to daylight (L)' : 'Switch to golden hour (L)'
    light.setAttribute('aria-label', light.title)
    $('fps').hidden = !prefs.fps
    hud.nextStats = 0
    needsPaint = true
  }
  const adaptiveFloor = () =>
    Math.min(qualityCeiling, 1.1, Math.max(0.34, Math.sqrt(264000 / (innerWidth * innerHeight))))
  function resolution() {
    const pixels = innerWidth * innerHeight
    qualityCeiling = Math.max(0.52, Math.min(devicePixelRatio || 1, 1.6, Math.sqrt(2450000 / pixels)))
    if (prefs.quality === 2) {
      view.resolution = Math.min(Math.max(1, devicePixelRatio), 1.8, Math.sqrt(4200000 / pixels))
      view.detail = 2
    } else if (prefs.quality === 1) {
      view.resolution = Math.min(0.82, Math.sqrt(835000 / pixels))
      view.detail = 0
    } else {
      // A static menu can afford full detail. When the browser has no
      // hardware graphics, start at the known low budget instead of
      // spending the first seconds of an actual flight calibrating down.
      const fallback = view.software && $('home').hidden
      view.resolution = fallback ? adaptiveFloor() : qualityCeiling
      view.detail = fallback ? 0 : input.touch ? 1 : 2
    }
    view.resize()
    adjust = 0
    smoothed = 16.7
    resizePending = false
    needsPaint = true
  }
  function adapt(dt: number) {
    if (prefs.quality !== 0 || dt <= 0 || dt > 1 || manual) return
    smoothed = damp(smoothed, Math.min(dt * 1000, 150), 1.8, dt)
    adjust += dt
    if (adjust < 2.35) return
    const old = view.resolution
    if (smoothed > 22.7) {
      // Cheaper first (resolution), detail only at the resolution floor so a
      // slow stretch never cliffs every material/shadow/water mode at once.
      if (old > adaptiveFloor() + 0.015)
        view.resolution = Math.max(adaptiveFloor(), old * (smoothed > 36 ? 0.75 : 0.88))
      else if (view.detail > 0) view.detail--
      adjust = 0
    } else if (smoothed < 17.35 && adjust > 7) {
      view.resolution = Math.min(qualityCeiling, old + 0.11)
      if (view.detail < 2 && view.resolution >= qualityCeiling - 0.02) view.detail++
      adjust = 0
    }
    if (Math.abs(old - view.resolution) > 0.015) view.resize()
  }
  function menu() {
    input.kind = CRAFT[craft].kind
    hud.menu(pickMode(), craft, field, prefs.best[craft], input.touch)
    needsPaint = true
  }
  const settings = () => {
    const row = (id: string, name: string, value: string) =>
      `<button class="setting" data-action="${id}"><span>${name}</span><b>${value}</b></button>`
    return (
      head('Settings') +
      row('quality', 'Graphics', qualityNames[prefs.quality]) +
      row('light', 'Light', prefs.gold ? 'Golden hour' : 'Daylight') +
      row('sound', 'Engine sound', prefs.sound ? 'On' : 'Off') +
      row('invert', 'Pitch input', prefs.invert ? 'Inverted' : 'Up to climb') +
      row('units', 'Digital units', prefs.metric ? 'Metric' : 'Knots / feet') +
      row('fps', 'Show frame rate', prefs.fps ? 'On' : 'Off') +
      (document.fullscreenEnabled
        ? row('fullscreen', 'Full screen', document.fullscreenElement ? 'Exit' : 'Enter')
        : '')
    )
  }
  function panel() {
    const el = $('dialog'),
      prior = (document.activeElement as HTMLElement | null)?.dataset?.action
    el.className = 'dialog'
    const buttons = `<div class="bar">
        ${btn('controls', 'help', 'Controls', '?', 'round labelled', true)}
        ${btn('map', 'map', 'Flight map', 'M')}
        ${btn('settings', 'settings', 'Settings')}
        ${btn('sound', prefs.sound ? 'volume' : 'mute', 'Sound', 'V', 'round sound')}
      </div>`
    let content = ''
    if (state === 'controls') content = head('Controls') + help(tab)
    if (state === 'settings') content = settings()
    if (state === 'map') {
      el.classList.add('map')
      content =
        head('Aster Isles') +
        '<canvas id="chart" width="1024" height="1024" aria-label="Map of the Aster Isles"></canvas><div class="foot"><span id="pinLabel"></span><button data-action="clearPin" id="clearPin">Clear</button></div>'
    }
    if (state === 'pause') {
      el.classList.add('narrow')
      content =
        head('Paused') +
        `<p class="summary">${flight.plane.name} · ${(flight.plane.kind === 'suit' ? suitedModes : modes)[flight.mode]}</p>` +
        item('resume', 'Resume', 'resume', 'P', true) +
        (flight.mode === 'course' && course.index && !course.complete
          ? item('retry', 'Retry gate  +5s', 'course', 'B')
          : '') +
        item('reset', 'Restart flight', 'reset', 'R') +
        item('home', 'Choose flight', 'home') +
        buttons
    }
    if (state === 'crash') {
      el.classList.add('narrow')
      const retry = flight.mode === 'course' && course.index && !course.complete,
        reason = flight.crash
      const suggestion =
        flight.plane.kind === 'suit'
          ? reason === 'Water contact'
            ? 'Hover above the water and pull up before touching the surface.'
            : reason === 'Hard landing' || reason === 'Tumble'
              ? 'Ease the sink rate and keep the suit upright before touchdown.'
              : 'Mind the terrain and keep clear of obstacles in your flight path.'
          : reason === 'Hard landing' || reason === 'Unstable approach'
            ? 'Keep your wings level and ease the nose up before the wheels touch.'
            : reason === 'Water contact'
              ? 'Pull up sooner or add power to gain height.'
              : 'Give yourself room to climb. Release the stick to level your wings.'
      content =
        `<div class="dialogHead"><h2>Flight ended</h2></div><p class="summary"><b>${reason}.</b> ${suggestion}</p>` +
        (retry ? item('retry', 'Retry gate  +5s', 'course', 'B', true) : '') +
        item('reset', 'Try again', 'reset', 'R', !retry) +
        item('home', 'Choose flight', 'home', 'Esc')
    }
    if (state === 'finish') {
      el.classList.add('narrow')
      content =
        `<div class="dialogHead"><h2>Course clear</h2></div><p class="summary">${GATES.length} gates · ${stamp(course.finish)}<br>${bestMsg}</p>` +
        item('resume', 'Keep flying', 'resume', 'Enter', true) +
        item('reset', 'Run again', 'reset', 'R') +
        item('home', 'Choose flight', 'home')
    }
    el.innerHTML = content
    el.setAttribute('aria-label', el.querySelector('h2')?.textContent || state)
    if (state === 'map') hud.chart.large(flight, course)
    if (prior)
      el.querySelector<HTMLButtonElement>('[data-action="' + prior + '"]')?.focus({ preventScroll: true })
  }
  function change(next: State) {
    if (blocked) return
    const old = state
    if (['controls', 'settings', 'map'].includes(next) && next !== old) {
      returnTo = old === 'flying' ? 'flying' : old
    }
    state = next
    const home = state === 'home' || (['controls', 'settings'].includes(state) && returnTo === 'home')
    const modal = state !== 'home' && state !== 'flying'
    $('home').hidden = !home
    $('flight').hidden = home
    $('home').inert = modal
    $('flight').inert = modal
    $('panel').hidden = !modal
    document.body.classList.toggle('cockpit', cockpit && !home)
    document.body.classList.toggle('visor', cockpit && state === 'flying' && flight.plane.kind === 'suit')
    $('instruments').hidden = hiddenHud && !modal
    $('touch').hidden = modal
    input.active = state === 'flying'
    input.clear()
    // Keep the selected control method across a pause, map or restart.
    // Release all button states and recenter the virtual stick on return.
    if (home) mousePreferred = false
    if (input.active && mousePreferred) input.setSteering(true)
    sound.volume(input.active)
    ;(document.activeElement as HTMLElement)?.blur?.()
    if (modal) panel()
    if (home) {
      if (!animatedHome && prefs.quality === 0 && old !== 'home') resizePending = true
      menu()
    }
    hud.nextMap = 0
    hud.nextStats = 0
    hud.nextTape = 0
    last = performance.now()
    drawStep = win = frames = 0
    needsPaint = true
  }
  function begin(retry = false) {
    if (retry) course.retry(flight)
    else {
      // Plane identity (not just kind): H1 <-> W1 share kind 'suit' but must not
      // reuse each other's flyer (different tuning/presentation).
      if (flight.plane !== CRAFT[craft]) flight = newFlyer()
      course.reset()
      flight.reset(pickMode(), craft, field)
      if (state === 'home') {
        if (view.software && prefs.quality === 0) resizePending = true
        cockpit = false
        hud.chart.pin = undefined
      }
    }
    input.kind = flight.plane.kind
    audioPrev = { landed: false, bounce: false, boosting: false, water: false }
    hiddenHud = false
    clock.accumulator = 0
    view.reset(flight)
    hud.reset()
    if (retry && course.index) hud.inform(flight, 'Retry · 5 second penalty')
    sound.init()
    change('flying')
  }
  // Switch the suit's stabilizer on or off mid-flight (Z / D-pad down / STAB).
  function toggleStabilizer() {
    if (state !== 'flying' || !(flight instanceof SuitFlight)) return
    flight.toggleStabilizer()
    hud.inform(
      flight,
      flight.stabilizer ? 'Stabilizer on · Assisted flight' : 'Stabilizer off · Manual control',
      2,
    )
    hud.nextStats = 0
    needsPaint = true
  }
  function action(id: string) {
    if (blocked || !id) return
    const home = state === 'home',
      flying = state === 'flying'
    if (flying && (id === 'stabilizer' || (id === 'down' && flight.plane.kind === 'suit'))) {
      toggleStabilizer()
      return
    }
    if (
      id === 'sound' ||
      id === 'light' ||
      id === 'quality' ||
      id === 'invert' ||
      id === 'units' ||
      id === 'fps'
    ) {
      switch (id) {
        case 'sound':
          prefs.sound = !prefs.sound
          if (prefs.sound) sound.init()
          break
        case 'light':
          prefs.gold = !prefs.gold
          break
        case 'quality':
          prefs.quality = cyclic(prefs.quality + 1, 3)
          resizePending = true
          break
        case 'invert':
          prefs.invert = !prefs.invert
          break
        case 'units':
          prefs.metric = !prefs.metric
          break
        case 'fps':
          prefs.fps = !prefs.fps
          break
      }
      updateSettings()
      save()
      sound.volume(flying)
      if (state === 'settings' || state === 'pause') panel()
      if (home || (state === 'settings' && returnTo === 'home')) menu()
      return
    }
    if (id === 'fullscreen') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
      else document.documentElement.requestFullscreen().catch(() => {})
      return
    }
    if (id === 'back' || id === 'padBack' || id === 'pause') {
      if (flying) change('pause')
      else if (state === 'pause') change(id === 'padBack' ? 'home' : 'flying')
      else if (state === 'crash') change('home')
      else if (state === 'finish') change('flying')
      else if (home && id === 'pause') begin()
      else if (!home) change(returnTo)
      return
    }
    if (id === 'enter' || id === 'space' || id === 'fly') {
      if (home) begin()
      else if (state === 'crash') begin(flight.mode === 'course' && course.index > 0 && !course.complete)
      else if (state === 'finish' || state === 'pause') change('flying')
      else if (state === 'map') change(returnTo)
      return
    }
    if (id === 'home') {
      change('home')
      return
    }
    if (id === 'resume') {
      change('flying')
      return
    }
    if (id === 'steer' && flying) {
      input.setSteering(!input.steering)
      mousePreferred = input.steering
      hud.inform(
        flight,
        input.steering ? 'Mouse steering · Center to level · Click to release' : 'Mouse steering off',
        2.7,
      )
      hud.nextStats = 0
    }
    if (id === 'camera' && flying) {
      cockpit = !cockpit
      document.body.classList.toggle('cockpit', cockpit)
      document.body.classList.toggle('visor', cockpit && flight.plane.kind === 'suit')
      view.reset(flight)
      view.cockpit.last = -1
      hud.nextMap = 0
      needsPaint = true
    }
    if (id === 'hud' && flying) {
      hiddenHud = !hiddenHud
      $('instruments').hidden = hiddenHud
    }
    if (id === 'reset' && ['flying', 'pause', 'crash', 'finish'].includes(state)) begin()
    if (id === 'retry' && flight.mode === 'course' && ['flying', 'pause', 'crash'].includes(state))
      begin(true)
    if (id === 'controls' && ['home', 'pause', 'flying', 'controls'].includes(state)) {
      tab = input.touch ? 2 : input.pad ? 1 : 0
      change(state === 'controls' ? returnTo : 'controls')
    }
    if (id.startsWith('tab') && state === 'controls') {
      tab = Number(id.slice(3))
      panel()
    }
    if (id === 'settings' && (home || state === 'pause')) change('settings')
    if ((id === 'map' || id === 'padUp') && !home && ['pause', 'flying', 'map'].includes(state))
      change(state === 'map' ? returnTo : 'map')
    if (id === 'clearPin') {
      hud.chart.pin = undefined
      hud.chart.large(flight, course)
    }
    if (!home) return
    switch (id) {
      case 'right':
      case 'craftNext':
        craft = cyclic(craft + 1, CRAFT.length)
        break
      case 'left':
      case 'craftPrev':
        craft = cyclic(craft - 1, CRAFT.length)
        break
      case 'modeNext':
      case 'down':
        slot = cyclic(slot + 1, modeKeys.length)
        break
      case 'modePrev':
      case 'up':
      case 'padUp':
        slot = cyclic(slot - 1, modeKeys.length)
        break
      case 'fieldNext':
        field = cyclic(field + 1, strips.length)
        break
      case 'fieldPrev':
        field = cyclic(field - 1, strips.length)
        break
      default:
        return
    }
    menu()
  }
  function step(dt: number) {
    if (state !== 'flying') return
    let cmd: ReturnType<Controls['sample']> | undefined
    clock.step(dt, () => {
      if (state !== 'flying') return
      cmd ??= input.sample()
      flight.step(cmd)
      cmd.throttle = undefined
      const st = flight.suit
      if (st) {
        // Suit sound one-shots on state edges.
        if (st.boosting && !audioPrev.boosting) sound.event('boost', 1)
        if (st.landing === 'bounce' && !audioPrev.bounce) sound.event('bounce', 1)
        if (flight.ground && flight.landed && !audioPrev.landed)
          sound.event('land', clamp(flight.landingRate / 4))
        if (flight.crash === 'Water contact' && !audioPrev.water) sound.event('water', 1)
        audioPrev.boosting = st.boosting
        audioPrev.bounce = st.landing === 'bounce'
        audioPrev.landed = flight.ground && flight.landed
        audioPrev.water = flight.crash === 'Water contact'
      }
      if (flight.crash) {
        change('crash')
        return
      }
      if (flight.mode === 'course' && course.tick(flight)) {
        sound.ping()
        if (course.complete) {
          const old = prefs.best[craft] || 0
          if (!old || course.finish < old) {
            prefs.best[craft] = course.finish
            save()
            bestMsg = 'New best for the ' + flight.plane.name
          } else bestMsg = 'Best time ' + stamp(old)
          change('finish')
        } else if (course.index === 1) hud.inform(flight, 'Clock started', 1.2)
      }
    })
    view.orbit = damp(view.orbit, input.angle * (cockpit ? 0.58 : 1), 10, dt)
    view.elevation = damp(view.elevation, input.elevation, 10, dt)
    sound.update(flight, cockpit)
  }
  function draw(dt: number) {
    const menu = !$('home').hidden
    const blend = state === 'flying' ? clamp(clock.accumulator / DT) : 1
    view.render(flight, blend, dt, menu ? scenic : flight.time, menu, cockpit, craft)
    if (!menu) {
      hud.lift = input.command.lift ?? 0
      hud.update(flight, course, view.camera, input.touch, !!input.pad, cockpit, input.steering)
    }
    needsPaint = false
  }
  function frame(now: number) {
    requestAnimationFrame(frame)
    if (blocked) return
    const dt = Math.max((now - last) / 1000, 0)
    last = now
    if (resizePending) resolution()
    input.poll()
    if (!manual) {
      if (state === 'home' && animatedHome) scenic += Math.min(dt, 0.083)
      if (state === 'flying') step(dt)
    }
    if (needsPaint || (!manual && (state === 'flying' || (state === 'home' && animatedHome)))) {
      drawStep += dt
      if (!manual && !queue.ready()) return
      const presented = drawStep
      drawStep = 0
      draw(Math.min(0.12, presented))
      if (!manual) queue.submitted()
      if (qa) {
        issued++
        paintedAt = performance.now()
      }
      if ((state === 'home' && animatedHome) || state === 'flying') adapt(presented)
      frames++
      win += presented
      if (win > 0.76) {
        stats = {
          fps: frames / win,
          ms: (1000 * win) / frames,
          calls: view.renderer.info.render.calls,
          triangles: view.renderer.info.render.triangles,
          scale: view.resolution,
        }
        $('fps').textContent = stats.fps.toFixed(0) + ' FPS · ' + stats.ms.toFixed(1) + ' ms'
        frames = 0
        win = 0
      }
    }
  }
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'touch' && hiddenHud && state === 'flying') action('hud')
    },
    true,
  )
  document.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement)?.closest<HTMLButtonElement>('button[data-action]')
    if (el) {
      const id = el.dataset.action!
      el.blur()
      action(id)
    } else if (e.target === $('panel')) action('back')
  })
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || $('panel').hidden) return
    const all = Array.from($('dialog').querySelectorAll<HTMLButtonElement>('button:not([hidden])'))
    if (!all.length) return
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    e.preventDefault()
    all[cyclic(i < 0 ? 0 : i + (e.shiftKey ? -1 : 1), all.length)].focus()
  })
  const blur = () => {
    input.clear()
    if (state === 'flying') change('pause')
  }
  window.addEventListener('blur', blur)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) blur()
    last = performance.now()
  })
  window.addEventListener('resize', () => {
    resizePending = true
  })
  document.addEventListener('fullscreenchange', () => {
    if (state === 'settings') panel()
  })
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    queue.lost()
    blur()
    blocked = true
    loader.hidden = false
    $('loading').textContent = 'Graphics paused. Waiting for the browser to restore WebGL…'
  })
  canvas.addEventListener('webglcontextrestored', () => {
    blocked = false
    loader.hidden = true
    resizePending = true
    needsPaint = true
  })
  updateSettings()
  resolution()
  change('home')
  draw(0)
  loader.hidden = true
  document.body.dataset.ready = 'true'
  if (qa) {
    // Read-only telemetry plus deterministic stepping. Browser tests still use
    // actual controls. No teleport, velocity setter or collision bypass.
    Object.assign(window, {
      sunward: {
        read: () => ({
          state,
          craft,
          kind: CRAFT[craft].kind,
          crafts: CRAFT.length,
          best: [...prefs.best],
          suit: flight.suit
            ? {
                thrust: flight.suit.thrust,
                boost: flight.suit.boost,
                charge: flight.suit.charge,
                boosting: flight.suit.boosting,
                gLoad: flight.suit.gLoad,
                saturation: flight.suit.saturation,
                landing: flight.suit.landing,
                idle: flight.suit.idle,
                mach: flight.suit.mach,
                speedOfSound: flight.suit.speedOfSound,
                omegaX: flight.suit.omegaX,
                omegaY: flight.suit.omegaY,
                omegaZ: flight.suit.omegaZ,
                stabilizer: flight.suit.stabilizer,
                stabilizerRecovering: flight.suit.stabilizerRecovering,
                braking: flight.suit.braking,
                gliding: flight.suit.gliding,
                wing: flight.suit.wing,
                liftVy: flight.vel.y,
                assist: !flight.suit.stabilizer
                  ? 'manual'
                  : flight.suit.idle
                    ? 'freefall'
                    : flight.ground
                      ? 'ground'
                      : flight.suit.boosting
                        ? 'boost'
                        : flight.brake > 0.5
                          ? 'brake'
                          : hoverHold(flight)
                            ? 'hover'
                            : 'flight',
                hover: hoverHold(flight),
                thruster: [...flight.suit.thruster],
              }
            : null,
          issued,
          paintedAt,
          detail: view.detail,
          mode: flight.mode,
          selection: pickMode(),
          field,
          time: flight.time,
          x: flight.pos.x,
          y: flight.pos.y,
          z: flight.pos.z,
          v: flight.speed,
          vy: flight.vel.y,
          course: flight.course,
          bank: flight.bank,
          alpha: flight.alpha,
          tilt: Math.acos(
            clamp(
              1 -
                2 *
                  (flight.orientation.x * flight.orientation.x + flight.orientation.z * flight.orientation.z),
              -1,
              1,
            ),
          ),
          heading: flight.heading,
          ground: flight.ground,
          landed: flight.landed,
          landing: flight.landingRate,
          agl: flight.agl,
          crash: flight.crash,
          stall: flight.stall,
          stalls: flight.stallCount,
          power: flight.throttle,
          highAlpha: flight.highAlpha,
          burner: flight.burner,
          steering: input.steering,
          look: view.orbit,
          cockpit,
          quality: prefs.quality,
          frame: stats,
          gate: course.index,
          target: course.target?.pos.toArray(),
          elapsed: course.elapsed(flight),
          complete: course.complete,
          available: !!input.pad,
          touch: input.touch,
          pin: hud.chart.pin,
          blocked,
          quat: flight.orientation.length(),
          calls: view.renderer.info.render.calls,
          triangles: view.renderer.info.render.triangles,
          scale: view.resolution,
        }),
        advance: (seconds: number, hz = 60, paint = true) => {
          if (!manual) throw Error('Manual clock disabled')
          const count = Math.round(seconds * hz)
          for (let i = 0; i < count; i++) {
            input.poll()
            step(1 / hz)
          }
          if (paint) draw(0.1)
        },
      },
    })
  }
  last = performance.now()
  requestAnimationFrame(frame)
}
boot().catch((e) => {
  console.error(e)
  $('loader').hidden = false
  $('loading').textContent =
    'Unable to start. Open this file in an updated browser with WebGL 2 and hardware acceleration enabled.'
})
