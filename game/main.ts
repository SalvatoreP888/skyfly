import './style.css'
import RAPIER from '@dimforge/rapier3d-compat'
import { City } from './sim/city'
import { DT, Flight, modes, type Approach } from './sim/flight'
import { handlingModes, type Handling } from './sim/momentum'
import { smooth } from './sim/math'
import { byId, Overlay, preferences, touch } from './ui/overlay'
import { Input } from './ui/input'
import { Sound } from './ui/audio'
import { View } from './view/world'

const query = new URLSearchParams(location.search)
const qa = query.has('qa'),
  manual = qa && query.has('manual')
const loader = byId('loading')
function error(text: string) {
  loader.hidden = false
  loader.classList.add('error')
  loader.querySelector('span')!.textContent = text
  loader.querySelector('i')!.hidden = true
}

async function boot() {
  const options = preferences()
  if (qa && query.has('cinema')) options.quality = 2
  const ui = new Overlay(options),
    sound = new Sound(options)
  await RAPIER.init()
  const flight = new Flight(new City(), options.handling)
  flight.tumbleOnImpact = !options.absorb
  const changeHandling = (next: Handling) => {
    options.handling = next
    flight.setHandling(next)
    if (ui.screen === 'settings') ui.guide(flight, false)
    if (ui.playing) {
      ui.guide(flight, false)
      ui.toast(
        flight,
        flight.acro
          ? 'Acro · Q / E roll · B levels'
          : !flight.free
            ? 'Assisted · Release to hover'
            : 'Momentum · Release to coast',
        2.25,
      )
    }
  }
  if (options.dhor) flight.spawn(0, 'dhor')
  const view = new View(flight, options, touch)
  const canvas = view.canvas
  const take = view.take
  await view.init()
  const input = new Input(ui, flight, () => sound.unlock(), view.chase.glance, view.orbit)
  let dirty = true,
    sceneTime = 0,
    last = performance.now(),
    lastDraw = 0,
    accumulator = 0,
    starting = 0,
    cameraRate = 1
  let intro = true
  let lastTier = flight.tier
  let first = true
  let bookmark: Approach | undefined,
    fromPause = false
  byId('scrub').addEventListener('input', (event) => {
    if (!take.active) return
    view.seek((event.target as HTMLInputElement).valueAsNumber)
    sound.volume(false)
    dirty = true
  })
  const action = (key: string) => {
    if (view.lost) return
    if (ui.screen === 'photo') {
      if (key === 'back') {
        take.close()
        view.orbit.close()
        key = fromPause ? 'pause' : 'resume'
      } else {
        if (key === 'in' || key === 'out') view.orbit.zoom(key === 'in' ? -1 : 1)
        if (key === 'hide') byId('photo').classList.toggle('clean')
        if (take.active) {
          if (key === 'playback') {
            if (take.position >= take.duration) view.seek(0)
            take.running = !take.running
            sound.volume(take.running)
          }
          if (key === 'rate') take.cycleRate()
          if (key === 'director') view.orbit.directed = !view.orbit.directed
          dirty = true
        }
        if (key === 'capture') {
          paint()
          canvas.toBlob((blob) => {
            if (!blob) return
            const url = URL.createObjectURL(blob)
            const link = document.createElement('a')
            link.download =
              'Skyfly-' + Math.floor((take.active ? take.image.time : flight.time) * 1000) + '.png'
            link.href = url
            link.click()
            setTimeout(() => URL.revokeObjectURL(url), 15000)
          }, 'image/png')
        }
        return
      }
    }
    if (key === 'save') {
      if (flight.powered) {
        bookmark = flight.saveApproach(ui.location)
        ui.canRetry = true
        ui.toast(flight, 'Approach saved', 1.2)
      } else ui.toast(flight, 'Save while flying')
      if (ui.playing) return
      key = 'resume'
    }
    if (key === 'retry' && !bookmark) {
      ui.toast(flight, 'Save an approach first')
      return
    }
    if (key === 'full' && document.fullscreenEnabled) {
      const task = document.fullscreenElement
        ? document.exitFullscreen()
        : document.documentElement.requestFullscreen()
      void task.catch(() => {})
      return
    }
    if (key === 'audio') {
      options.audio = !options.audio
      if (options.audio) sound.unlock()
      sound.volume(ui.playing)
      ui.refresh()
      return
    }
    if (key === 'prev' || key === 'next') {
      ui.location += key === 'prev' ? -1 : 1
      flight.spawn(ui.location)
      view.reset()
      dirty = true
      return
    }
    if ((key === 'atlas' || key === 'dhor') && ui.screen === 'home') {
      if (flight.pilot === key) return
      options.dhor = key === 'dhor'
      flight.spawn(ui.location, key)
      bookmark = undefined
      ui.canRetry = false
      view.reset()
      ui.refresh()
      dirty = true
      return
    }
    if (key.startsWith('paint-') && /\d/.test(key)) {
      options.paint = Number(key.slice(-1))
      view.settings()
      ui.refresh()
      dirty = true
      return
    }
    if (ui.playing && (key === 'handling' || key === 'acro')) {
      const requested = key === 'acro' ? 'acro' : 'assisted'
      changeHandling(options.handling === requested ? 'momentum' : requested)
      ui.refresh()
      return
    }
    if (ui.screen === 'styles' && key.startsWith('choose-')) {
      const next = handlingModes.find((mode) => key === 'choose-' + mode)
      if (next) {
        changeHandling(next)
        ui.guide(flight, false)
        ui.refresh()
        key = 'back'
      }
    }
    if (ui.screen === 'settings' && key.includes('-')) {
      const [k, step] = key.split('-') as [keyof typeof options, string]
      const d = step === 'up' ? 1 : -1
      if (k === 'handling') {
        const i = handlingModes.indexOf(options.handling)
        changeHandling(handlingModes[(i + d + handlingModes.length) % handlingModes.length])
      } else if (k === 'absorb') {
        options.absorb = !options.absorb
        flight.tumbleOnImpact = !options.absorb
      } else if (k === 'invert' || k === 'reduced') options[k] = !options[k]
      else if (k === 'volume') {
        const vol = ((options.audio ? options.volume + 1 : 0) + d + 6) % 6
        options.audio = vol !== 0
        if (options.audio) {
          options.volume = vol - 1
          sound.unlock()
        }
      } else if (k !== 'audio' && k !== 'dhor') {
        const n = { quality: 3, sensitivity: 5, light: 3, paint: 4 }[k]
        options[k] = (options[k] + d + n) % n
      }
      ui.refresh()
      view.settings()
      dirty = true
      return
    }
    if (
      ui.playing &&
      [
        'roll',
        'leftRoll',
        'power',
        'tier',
        'street',
        'sonic',
        'stratos',
        'view',
        'rise',
        'sink',
        'boost',
        'mouse',
      ].includes(key)
    ) {
      if (key === 'view') {
        view.chase.first = !view.chase.first
        ui.toast(flight, view.chase.first ? 'Visor' : 'Chase')
      } else if (key === 'mouse') input.toggleMouse()
      else if (key === 'rise' || key === 'sink' || key === 'boost') input.access(key)
      else input.action(key)
      return
    }
    if (key === 'replay' && !take.available) {
      ui.toast(flight, 'Fly first to record a replay')
      return
    }
    // A mid-flight retry keeps the throttle but discards queued taps and turns.
    input.clear(key === 'retry' && ui.playing)
    switch (key) {
      case 'replay':
      case 'photo':
        fromPause = ui.screen === 'pause'
        if (key === 'replay') view.openReplay()
        else view.orbit.open(flight, view.chase.camera, view.chase.visor)
        ui.openShot(take)
        break
      case 'retry':
        if (!bookmark) return
        ui.location = bookmark.location
        flight.retry(bookmark)
        starting = 0
        lastTier = flight.tier
        view.reset()
        ui.show('play')
        ui.guide(flight, false)
        ui.toast(flight, 'Approach restored', 0.86)
        break
      case 'home':
        ui.location = 0
        flight.spawn(0)
        view.reset()
        ui.show('home')
        intro = true
        break
      case 'start':
      case 'restart': {
        input.resetThrottle()
        const fromTitle = key === 'start' && intro
        intro = false
        ui.show('play')
        sound.unlock()
        sound.volume(true)
        flight.spawn(ui.location)
        view.reset()
        starting = fromTitle && !options.reduced ? 1.12 : 0
        cameraRate = 1
        lastTier = flight.tier
        if (ui.location === 0) {
          if (starting) flight.prepareLaunch()
          else flight.ignite()
        }
        ui.guide(flight)
        break
      }
      case 'resume':
        ui.show('play')
        break
      case 'back':
        ui.back()
        break
      case 'pause':
        ui.canReplay = take.available
        ui.canSave = flight.powered
        ui.show('pause')
        break
      case 'settings':
      case 'controls':
      case 'styles':
      case 'locations':
        ui.show(key)
        break
      default:
        if (key.startsWith('site-')) {
          ui.location = Number(key.slice(-1))
          action('restart')
        }
        return
    }
    if (ui.playing) {
      canvas.focus({ preventScroll: true })
      sound.unlock()
    }
    sound.volume(ui.playing || take.running)
    last = performance.now()
    lastDraw = sceneTime
    accumulator = 0
    dirty = true
  }
  ui.onAction = action
  flight.cue = (event, power) => {
    take.note(event, power)
    sound.cue(event, power)
    view.effects.cue(flight, event, power)
    if (event === 'boom') ui.toast(flight, 'Mach 1')
    if (event === 'reignite') ui.toast(flight, 'Power restored', 1)
    if (event === 'land' || (event === 'slam' && flight.phase !== 'off')) ui.toast(flight, 'Touchdown', 1)
    if (event === 'return') ui.toast(flight, 'Returning to city')
  }
  function pause() {
    input.clear()
    if (take.running) {
      take.running = false
      sound.volume(false)
      dirty = true
    }
    if (ui.playing) action('pause')
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause()
  })
  window.addEventListener('blur', pause)
  window.addEventListener('resize', () => {
    view.resize()
    dirty = true
  })
  document.addEventListener('fullscreenchange', () => ui.refresh())
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault()
    pause()
    view.lost = true
    error('Graphics interrupted. Waiting for the browser to restore the view…')
  })
  canvas.addEventListener('webglcontextrestored', () => {
    view.restore()
    loader.hidden = true
    dirty = true
    if (manual) paint()
  })
  function paint() {
    const dt = Math.max(DT, sceneTime - lastDraw)
    view.draw(
      intro ? 1 : smooth(0, 1.12, starting),
      sceneTime,
      dt,
      intro || ui.inMenu || (view.orbit.active && !take.running),
    )
    if (take.active) ui.updateReplay(take, view.orbit.directed)
    if (ui.playing)
      ui.update(flight, view.chase.camera, view.chase.visor, starting > 0.4, view.chase.glance.active)
    dirty = false
    lastDraw = sceneTime
    if (first) {
      first = false
      void document.fonts.ready.then(() => {
        loader.hidden = true
      })
    }
  }
  function simulate(ticks: number) {
    input.poll(ticks)
    if (take.active) {
      if (take.running && ticks > 0) {
        view.advanceReplay(ticks * DT, (event, power) => sound.cue(event, power))
        sound.update(take.image)
        if (!take.running) sound.volume(false)
        dirty = true
      }
      return
    }
    for (let i = 0; i < ticks; i++) {
      if (ui.playing) {
        const controls = input.read(ticks - i)
        flight.tick(controls)
        take.record(flight, sceneTime + DT)
        if (!options.reduced) view.effects.sample(flight)
        // Finish the establishing shot promptly once the player takes control.
        if (
          starting > 0 &&
          (controls.forward ||
            controls.side ||
            controls.yaw ||
            controls.pitch ||
            controls.roll ||
            controls.rise ||
            controls.sink ||
            controls.boost ||
            controls.brake ||
            controls.cut)
        )
          cameraRate = 4
        starting = Math.max(0, starting - DT * cameraRate)
        if (flight.tier !== lastTier) {
          lastTier = flight.tier
          ui.toast(flight, modes[lastTier] + ' mode', 1)
        }
      }
      if (ui.playing || (intro && !ui.inMenu)) {
        if (intro && !view.still) {
          flight.time += DT
          flight.body.play(flight, DT)
          flight.sash.advance(flight, DT)
        }
        sceneTime += DT
      }
    }
    sound.update(flight)
  }
  function frame(now: number) {
    const dt = Math.min(0.12, Math.max(0, (now - last) / 1000))
    last = now
    if (!view.lost && !document.hidden) {
      accumulator += dt
      const ticks = Math.floor(accumulator / DT)
      accumulator -= DT * ticks
      simulate(ticks)
      if (
        (dirty ||
          view.orbit.changed ||
          ui.playing ||
          (intro && !view.still && !ui.inMenu && sceneTime - lastDraw >= 1 / 30)) &&
        view.ready()
      )
        paint()
    }
    requestAnimationFrame(frame)
  }
  function read() {
    return {
      screen: ui.screen,
      replay: take.active
        ? {
            position: take.position,
            duration: take.duration,
            rate: take.rate,
            playing: take.running,
            auto: view.orbit.directed,
            phase: take.image.phase,
          }
        : null,
      pilot: flight.pilot,
      handling: flight.handling,
      coasting: flight.coasting,
      crashed: flight.crashed,
      phase: flight.phase,
      age: flight.time,
      p: flight.p.toArray(),
      v: flight.v.toArray(),
      speed: flight.speed,
      thrust: flight.thrust,
      heading: flight.heading,
      up: flight.acro ? flight.attitude.up.toArray() : null,
      looking: view.chase.glance.active,
      pitch: flight.pitch,
      bank: flight.bank,
      roll: flight.roll,
      altitude: flight.altitude,
      height: flight.height,
      view: view.chase.visor ? 'visor' : 'chase',
      tier: flight.tier,
      lost: view.lost,
      stats: view.stats,
      mobile: ui.mobile,
      location: ui.location,
    }
  }
  if (qa) {
    Object.assign(window, {
      skyfly: {
        read,
        advance: (seconds: number, render = true) => {
          if (!manual) throw Error('Manual mode required')
          simulate(Math.round(seconds / DT))
          if (render) paint()
          return read()
        },
        flight,
        view,
      },
    })
  }
  ui.location = 0
  paint()
  last = performance.now()
  if (!manual) requestAnimationFrame(frame)
}
boot().catch((e) => {
  console.error(e)
  error(e instanceof Error ? e.message : 'Skyfly could not load. Refresh to try again.')
})
