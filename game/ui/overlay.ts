import { Euler, Vector3, type PerspectiveCamera } from 'three'
import { locationName, starts } from '../sim/city'
import type { Threat } from '../sim/collision'
import { modes, type Flight } from '../sim/flight'
import { defaultHandling, handlingModes, type Handling } from '../sim/momentum'
import { clamp } from '../sim/math'
import type { Take } from '../sim/take'
import { lighting } from '../view/atmosphere'
import { finishes, stormFinishes } from '../view/suit'
import { icon, logo, mark, type Icon } from './icons'

export const byId = (id: string) => document.getElementById(id)!
const txt = (id: string, text: string) => {
  const el = byId(id)
  if (el.textContent !== text) el.textContent = text
}
export const touch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0
const storageKey = 'skyfly.controls.v1'
const travel = new Vector3()
// Both symbols use the same view transform. The camera looks slightly
// downward in chase, so screen center isn't the direction of thrust.
function pointInstrument(
  el: HTMLElement,
  direction: Vector3,
  camera: PerspectiveCamera,
  enabled: boolean,
  offscreen = false,
) {
  if (enabled) {
    travel.copy(direction).transformDirection(camera.matrixWorldInverse)
    const x = travel.x * camera.projectionMatrix.elements[0]
    const y = travel.y * camera.projectionMatrix.elements[5]
    const forward = -travel.z
    if (forward > 0.1 && Math.abs(x) < 0.9 * forward && Math.abs(y) < 0.76 * forward) {
      if (el.dataset.edge) delete el.dataset.edge
      el.style.left = 50 * (1 + x / forward) + '%'
      el.style.top = 50 * (1 - y / forward) + '%'
      el.hidden = false
      return
    }
    if (offscreen) {
      // Do not perspective-divide a velocity behind the camera. Its bearing
      // must still point left when drifting left past the edge of the view.
      const wide = clamp(1 - 155 / innerWidth, 0.58, 0.86)
      const tall = clamp(1 - 212 / innerHeight, 0.44, 0.72)
      const radius = Math.hypot(x / wide, y / tall)
      const directAft = forward < -0.999
      el.dataset.edge = forward < 0 ? 'rear' : 'side'
      el.style.left = directAft ? '50%' : 50 * (1 + x / radius) + '%'
      el.style.top = 50 * (1 + (directAft ? tall : -y / radius)) + '%'
      el.style.setProperty('--course', (directAft ? Math.PI / 2 : Math.atan2(-travel.y, travel.x)) + 'rad')
      el.hidden = false
      return
    }
  }
  el.hidden = true
}
const defaults = {
  handling: defaultHandling,
  absorb: false,
  dhor: false,
  audio: true,
  invert: false,
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
  light: 0,
  paint: 0,
  quality: 0,
  sensitivity: 2,
  volume: 3,
}
export type Options = typeof defaults
export function preferences(): Options {
  const prefs = { ...defaults }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}')
    if (handlingModes.includes(saved.handling)) prefs.handling = saved.handling
    else if (saved.assisted === true) prefs.handling = 'assisted'
    for (const key of ['invert', 'reduced', 'audio', 'dhor', 'absorb'] as const)
      if (typeof saved[key] === 'boolean') prefs[key] = saved[key]
    for (const key of ['light', 'paint', 'quality', 'sensitivity', 'volume'] as const) {
      const max = { light: 2, paint: 3, quality: 2, sensitivity: 4, volume: 4 }
      if (Number.isInteger(saved[key])) prefs[key] = clamp(saved[key], 0, max[key])
    }
  } catch {
    /* local storage is optional */
  }
  return prefs
}
export function save(prefs: Options) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(prefs))
  } catch {
    /* session only */
  }
}
export const help = [
  ['Thrust / move', 'W A S D', 'Left stick', 'Left stick'],
  ['Set keyboard thrust', 'Wheel or − / =', '', ''],
  ['Full thrust', '0', '', ''],
  ['Aim', 'Drag or arrows', 'Drag the sky', 'Right stick'],
  ['Free look', 'Right drag or Z + arrows', 'Drag camera button', 'Hold R3 and aim'],
  ['Lock / release mouse', 'M', '', ''],
  ['Jump / launch', 'Tap / hold Space', 'Tap / hold up', 'Tap / hold RT'],
  ['Climb / descend', 'Space / C', 'Up / down', 'RT / LT'],
  ['Sprint / boost', 'Hold Shift', 'Run / hold »', 'Hold L3'],
  ['Brake to hover', 'S or B', 'Pull back', 'A'],
  ['Assisted / Acro', 'T / Y', 'Settings → Handling', ''],
  ['Acro on / off', '', '', 'D-pad ↓'],
  ['Speed mode', 'F or 1 2 3', 'Tap speed mode', 'D-pad ↑'],
  ['Roll', 'Q / E', 'Roll button', 'LB / RB'],
  ['Cut / restart power', 'X', 'Power button', 'X'],
  ['Camera', 'V', 'Camera button', 'Y'],
  ['Return to start', 'R', 'Pause → Restart', 'Pause → Restart'],
  ['Save / retry approach', 'K / L', 'Pause menu', 'D-pad ← / →'],
  ['Instant replay', 'J', 'Pause menu', 'Select / View'],
  ['Photo mode', 'G', 'Pause menu', 'Pause menu'],
  ['Pause', 'Esc / P', 'Pause button', 'Start / Menu'],
  ['Menu select / back', '', '', 'A / B'],
  ['Pilot / start point', '', '', 'D-pad ↕ / ↔'],
  ['Handling / paint', '', '', 'Home · Y / X'],
]
const styleInfo: Record<Handling, { name: string; icon: Icon; detail: string }> = {
  momentum: {
    name: 'Momentum',
    icon: 'drift',
    detail: 'Release thrust to glide. Steer under power to carve a turn. Brake to hover.',
  },
  assisted: {
    name: 'Assisted',
    icon: 'horizon',
    detail: 'Point and fly. Release thrust to stop and hover. The suit helps you turn.',
  },
  acro: {
    name: 'Acro',
    icon: 'roll',
    detail: 'Hold any bank, even upside down. Gravity pulls you down as you fly. Brake to level out.',
  },
}
type Screen = 'home' | 'play' | 'pause' | 'settings' | 'controls' | 'locations' | 'photo' | 'styles'
const button = (action: string, i: Icon, title: string, css = 'circle') =>
  `<button data-do="${action}" aria-label="${title}" title="${title}" class="${css}">${icon(i)}</button>`
const row = (action: string, i: Icon, title: string) =>
  `<button data-do="${action}" class="row">${icon(i)}${title}</button>`
const badge = (k: string) => `<kbd>${k}</kbd>`
function strip() {
  return Array.from({ length: 37 }, (_, i) => `<i style="left:${i * 5}%"></i>`).join('')
}
function hud() {
  return `
    <div id="hud">
      <div class="place">${mark}<span id="place"></span></div>
      <div id="heading"><div id="tape">${strip()}</div><strong id="bearing"></strong></div>
      <div id="inflight">
        ${button('power', 'power', 'Cut power (X)', 'circle power')}
        ${button('view', 'camera', 'Switch camera (V)')}
        ${button('pause', 'pause', 'Pause (Esc)')}
      </div>
      <div id="helmet">
        <div class="glass-shape"></div>
        <div id="ladder">${Array.from({ length: 13 }, (_, i) => '<i data-mark="' + (60 - i * 10) + '"></i>').join('')}</div>
      </div>
      <div id="aim"></div>
      <div id="vector" hidden aria-hidden="true">
        <svg viewBox="0 0 32 22" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="16" cy="12" r="5"/><path d="M1 12h10m10 0h10M16 1v6"/></svg>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="2.6"><path d="m10 3 9 9-9 9"/><path d="m3 5 7 7-7 7"/></svg>
      </div>
      <section class="flight-info">
        <button data-do="tier" id="gear" title="Switch speed mode (F)">${icon('boost')}<span id="geartext">Street</span>${icon('right')}</button>
        <div class="metrics">
          <div><strong id="velocity">0</strong><span id="unit">KM/H</span></div>
          <b></b>
          <div><strong id="altitude">0</strong><span id="aunit">M ALT</span></div>
        </div>
        <div id="meter"><i></i></div>
      </section>
      <div id="hint"></div>
      <div id="toast" role="status"></div>
      <div id="reminder" role="status"></div>
      <div id="touch">
        <div id="stick"><i></i></div>
        <div id="actions">
          ${button('boost', 'boost', 'Hold to boost', 'circle boost')}
          ${button('roll', 'roll', 'Barrel roll', 'circle roll')}
          ${button('rise', 'rise', 'Jump or ascend', 'circle rise')}
          ${button('sink', 'descend', 'Descend or land', 'circle sink')}
        </div>
      </div>
      <div id="keys">
        <span id="mouse-shortcut">${badge('M')} <b id="mouse-label">Mouse steering</b></span>
        <span>${badge('X')} <b id="cutlabel">Cut power</b></span>
        <span>${badge('V')} View</span>
        <span>${badge('H')} Controls</span>
      </div>
    </div>`
}
const footer = `
  <footer>
    <div class="location">
      ${icon('pin')}
      <div><small>Start point</small><strong id="launch-site">Midtown</strong></div>
      ${button('prev', 'left', 'Previous start point', 'thin')}
      ${button('next', 'right', 'Next start point', 'thin')}
    </div>
    <div id="liveries" aria-label="Armor finish">
      <span id="livery-name"></span>
      ${finishes.map((_, i) => `<button data-do="paint-${i}"><i></i></button>`).join('')}
    </div>
  </footer>`

export class Overlay {
  screen: Screen = 'home'
  canSave = false
  canReplay = false
  private pending = new Map<number, HTMLButtonElement>()
  consumeTap(pointerId: number) {
    this.pending.delete(pointerId)
  }
  canRetry = false
  private parent: 'home' | 'pause' | 'play' = 'home'
  private ui = byId('app')
  private mach = false
  private hintTime = 0
  private messageTime = 0
  private ownLocation = 0
  private standing = false
  private showCoastHint = false
  private opener = ''
  private warnUntil = 0
  private lastThreat: Threat = 'dive'
  throttle = 10
  gamepad = false
  private controlTab = touch ? 2 : 1
  onAction: (key: string) => void = () => {}
  constructor(public options: Options) {
    this.ui.innerHTML = `
      <div id="cinema"></div>
      <section id="start" aria-label="Skyfly">
        <div class="brand">
          <div class="eyebrow">${mark}<span>Free flight</span></div>
          <h1><span>Skyfly</span>${logo}</h1>
          <div id="pilots" role="group" aria-label="Choose pilot">
            <button data-do="atlas" title="Atlas · Jet suit">${icon('atlas')}Atlas</button>
            <button data-do="dhor" title="Dhor · Gravity hammer">${icon('hammer')}Dhor</button>
          </div>
          <button data-do="start" class="primary"><span id="start-label">Launch</span>${icon('arrow')}</button>
          <nav>${row('controls', 'game', 'Controls')}${row('settings', 'settings', 'Settings')}</nav>
        </div>
        ${footer}
      </section>
      <div id="corner">
        <button id="handling-picker" class="circle" data-do="styles" aria-haspopup="dialog"></button>
        ${button('audio', 'sound', 'Sound')}
        ${document.fullscreenEnabled ? button('full', 'full', 'Fullscreen') : ''}
      </div>
      ${hud()}
      <section id="photo" aria-label="Photo mode">
        <div class="place" id="shot-label">${icon('camera')} Photo mode</div>
        <div class="bar">
          ${button('out', 'minus', 'Zoom out')}
          ${button('in', 'plus', 'Zoom in')}
          ${button('hide', 'hide', 'Hide controls (H)')}
          ${button('capture', 'save', 'Save picture')}
          ${button('back', 'close', 'Exit photo mode')}
        </div>
        <div id="photo-hint"></div>
        <div id="timeline" role="group" aria-label="Replay controls" hidden>
          ${button('playback', 'pause', 'Pause replay')}
          <span id="timecode">0.0</span>
          <input id="scrub" type="range" min="0" max="8" step="any" value="0" aria-label="Replay position"/>
          <span id="duration">8.0</span>
          <button id="rate" data-do="rate" title="Change replay speed" aria-label="Change replay speed">0.5×</button>
          <button id="director" data-do="director" title="Toggle automatic camera" aria-label="Toggle automatic camera" aria-pressed="true">${icon('camera')}<span>Auto</span></button>
        </div>
      </section>
      <div id="shade"><section id="panel" role="dialog" aria-modal="true"></section></div>`
    // A browser may omit the compatibility click after a second contact or
    // orientation change. Give each HUD button its own cancellable touch.
    const pending = this.pending
    const triggered = new WeakMap<HTMLButtonElement, number>()
    byId('hud').addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || !this.playing) return
      const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-do]')
      if (!button || ['rise', 'sink', 'boost'].includes(button.dataset.do!)) return
      pending.set(e.pointerId, button)
      try {
        button.setPointerCapture(e.pointerId)
      } catch {
        /* capture may be unavailable */
      }
    })
    window.addEventListener(
      'pointerup',
      (e) => {
        const button = pending.get(e.pointerId)
        if (!button) return
        pending.delete(e.pointerId)
        triggered.set(button, performance.now())
        const r = button.getBoundingClientRect()
        if (
          this.playing &&
          e.clientX >= r.left &&
          e.clientX <= r.right &&
          e.clientY >= r.top &&
          e.clientY <= r.bottom
        ) {
          this.onAction(button.dataset.do!)
          if (this.playing) byId('world').focus({ preventScroll: true })
        }
      },
      true,
    )
    for (const type of ['pointercancel', 'lostpointercapture'] as const)
      window.addEventListener(type, (e) => pending.delete(e.pointerId), true)
    window.addEventListener('blur', () => pending.clear())
    window.addEventListener('orientationchange', () => pending.clear())
    this.ui.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-do]')
      if (!button) return
      const action = button.dataset.do!
      if (
        e.detail !== 0 &&
        (('pointerType' in e && e.pointerType === 'touch' && button.closest('#hud')) ||
          performance.now() - (triggered.get(button) ?? -1000) < 500)
      )
        return
      if (['rise', 'sink', 'boost'].includes(action) && e.detail !== 0) return
      if (action === 'keyboard' || action === 'touch' || action === 'pad') {
        this.controlTab = action === 'pad' ? 3 : action === 'touch' ? 2 : 1
        this.panel()
      } else this.onAction(action)
      if (e.detail > 0 && this.playing) byId('world').focus({ preventScroll: true })
    })
    this.ui.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && this.inMenu) {
        const all = Array.from(byId('panel').querySelectorAll('button'))
        if (
          (e.shiftKey && document.activeElement === all[0]) ||
          (!e.shiftKey && document.activeElement === all.at(-1))
        ) {
          e.preventDefault()
          all[e.shiftKey ? all.length - 1 : 0].focus()
        }
      }
    })
    this.setTouch(touch)
    this.show('home')
    this.refresh()
  }
  get inMenu() {
    return this.screen !== 'play' && this.screen !== 'home' && this.screen !== 'photo'
  }
  get inTitle() {
    return this.screen === 'home' || (this.inMenu && this.parent === 'home')
  }
  get playing() {
    return this.screen === 'play'
  }
  get location() {
    return this.ownLocation
  }
  set location(index: number) {
    this.ownLocation = (index + starts.length) % starts.length
    const l = starts[this.ownLocation]
    txt('launch-site', l.name)
    txt(
      'start-label',
      this.ownLocation === 1 ? 'Start on foot' : this.ownLocation === 4 ? 'High dive' : 'Launch',
    )
  }
  get mobile() {
    return this.ui.classList.contains('mobile')
  }
  setTouch(enabled: boolean) {
    this.ui.classList.toggle('mobile', enabled)
    this.controlTab = enabled ? 2 : 1
  }
  enablePad(active: boolean) {
    this.gamepad = active
    this.ui.classList.toggle('gamepad', active)
    this.setTouch(!active && touch)
    if (active) this.controlTab = 3
    // A pointer can take over by tapping a tab. Let the target receive
    // its click before replacing the contents of the controls panel.
    if (active && this.screen === 'controls') this.panel()
    if (this.screen === 'photo') this.photoHint()
  }
  refresh() {
    const prefs = this.options
    const palette = prefs.dhor ? stormFinishes : finishes
    this.ui.classList.toggle('dhor', prefs.dhor)
    for (const b of document.querySelectorAll<HTMLButtonElement>('#pilots button'))
      b.setAttribute('aria-pressed', String(b.dataset.do === (prefs.dhor ? 'dhor' : 'atlas')))
    this.ui.classList.toggle('reduced', prefs.reduced)
    document.querySelectorAll<HTMLButtonElement>('#liveries button').forEach((b, i) => {
      const paint = palette[i]
      b.setAttribute('aria-pressed', String(prefs.paint === i))
      b.setAttribute('aria-label', paint.name + ' paint')
      b.title = paint.name
      b.style.setProperty('--base', '#' + paint.shell.toString(16).padStart(6, '0'))
      b.style.setProperty('--stripe', '#' + paint.accent.toString(16).padStart(6, '0'))
    })
    txt('livery-name', palette[prefs.paint].name)
    const current = styleInfo[prefs.handling]
    const picker = byId('handling-picker')
    picker.innerHTML = icon(current.icon) + '<span>' + current.name + '</span>' + icon('right')
    picker.title = 'Change handling'
    picker.setAttribute('aria-label', 'Change handling. Current setting is ' + current.name)
    const a = this.ui.querySelector<HTMLButtonElement>('[data-do=audio]')!
    a.innerHTML = icon(prefs.audio ? 'sound' : 'mute')
    a.setAttribute('aria-pressed', String(prefs.audio))
    a.title = prefs.audio ? 'Mute' : 'Enable sound'
    const full = this.ui.querySelector('[data-do=full]')
    if (full) full.innerHTML = icon(document.fullscreenElement ? 'small' : 'full')
    if (this.inMenu) this.panel()
    save(prefs)
  }
  show(s: Screen) {
    if (s === 'settings' || s === 'controls' || s === 'locations' || s === 'styles') {
      this.opener = (document.activeElement as HTMLElement)?.dataset.do ?? s
    }
    if (!this.inMenu || s === 'pause' || this.screen === 'pause')
      this.parent =
        s === 'pause' || this.screen === 'pause' ? 'pause' : this.screen === 'play' ? 'play' : 'home'
    this.screen = s
    this.ui.dataset.screen = s
    this.ui.classList.toggle('title', this.inTitle)
    byId('start').inert = this.inMenu
    byId('corner').inert = this.inMenu
    byId('hud').inert = this.inMenu
    if (this.inMenu) {
      this.panel()
      byId('panel').querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
    } else {
      byId('panel').replaceChildren()
      byId('panel').className = ''
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    }
  }
  back() {
    const to = this.screen === 'pause' ? 'play' : this.parent
    this.show(to)
    if (to === 'home' || to === 'pause') {
      const panel = byId(to === 'home' ? (this.opener === 'styles' ? 'corner' : 'start') : 'panel')
      const button = panel.querySelector<HTMLButtonElement>('[data-do="' + this.opener + '"]')
      button?.focus({ preventScroll: true })
      button?.scrollIntoView({ block: 'nearest' })
    }
  }
  private panel() {
    const panel = byId('panel'),
      s = this.screen
    const pos = panel.className === s ? panel.scrollTop : 0,
      active = (document.activeElement as HTMLElement)?.dataset.do
    let content = ''
    if (s === 'pause') {
      const current = styleInfo[this.options.handling]
      content = `<button class="primary" data-do="resume">Resume ${icon('play')}</button>
      ${this.canRetry ? row('retry', 'reset', 'Retry approach') : ''}
      ${this.canSave ? row('save', 'mark', this.canRetry ? 'Update approach' : 'Save approach') : ''}
      ${this.canReplay ? row('replay', 'replay', 'Instant replay') : ''}
      ${row('photo', 'camera', 'Photo mode')}
      ${row('styles', current.icon, 'Handling · ' + current.name)}
      ${row('restart', 'reset', 'Restart at ' + starts[this.location].name)}${row('locations', 'map', 'Change start point')}${row('controls', 'game', 'Controls')}${row('settings', 'settings', 'Settings')}${row('home', 'back', 'Main menu')}`
    }
    if (s === 'styles') {
      content = handlingModes
        .map((key) => {
          const { name, detail, icon: picture } = styleInfo[key]
          const selected = this.options.handling === key
          return `<button data-do="choose-${key}" aria-pressed="${selected}" class="handling-choice">
        ${icon(picture)}<span><b>${name}</b><small>${detail}</small></span>${selected ? icon('check') : ''}
        </button>`
        })
        .join('')
    }
    if (s === 'settings') {
      const o = this.options
      const on = (v: boolean) => (v ? 'On' : 'Off')
      const items = [
        ['light', 'Time of day', lighting[o.light].name],
        ['paint', 'Armor finish', (o.dhor ? stormFinishes : finishes)[o.paint].name],
        ['handling', 'Handling', styleInfo[o.handling].name],
        ...(o.handling !== 'assisted' ? [['absorb', 'Hard impacts', o.absorb ? 'Absorb' : 'Tumble']] : []),
        ['quality', 'Graphics', ['Auto', 'Performance', 'Cinematic'][o.quality]],
        [
          'sensitivity',
          'Look sensitivity',
          ['Very low', 'Low', 'Normal', 'High', 'Very high'][o.sensitivity],
        ],
        ['invert', 'Invert pitch', on(o.invert)],
        ['reduced', 'Reduce motion', on(o.reduced)],
        ['volume', 'Sound', o.audio ? ['20%', '40%', '60%', '80%', '100%'][o.volume] : 'Off'],
      ]
      content = items
        .map(
          ([key, title, current]) => `<div class="option"><span>${title}</span><div>
        ${button(key + '-down', 'left', 'Decrease ' + title, 'thin')}<strong>${current}</strong>
        ${button(key + '-up', 'right', 'Increase ' + title, 'thin')}
      </div></div>`,
        )
        .join('')
    }
    if (s === 'locations') {
      content = starts
        .map(
          (p, i) =>
            `<button class="destination" data-do="site-${i}">${icon('pin')}<b>${p.name}</b><span>${p.detail}</span>${icon('right')}</button>`,
        )
        .join('')
    }
    if (s === 'controls') {
      const tab = this.controlTab
      const controls = ['Keyboard', 'Touch', 'Gamepad']
        .map(
          (name, i) =>
            `<button data-do="${['keyboard', 'touch', 'pad'][i]}" aria-pressed="${tab === i + 1}">${name}</button>`,
        )
        .join('')
      const level =
        tab === 2
          ? 'Slide left on roll to reverse. Pull back to level.'
          : tab === 3
            ? 'Press A to level.'
            : 'Press B to level.'
      const extra =
        tab === 3
          ? 'Use a standard controller. Press a button to connect. Use the D-pad to navigate menus. In replay, press A to play, Y for speed and left or right to scrub.'
          : tab === 1
            ? 'Adjust thrust in 10% steps. Reducing it lets you coast at speed in Momentum and Acro. Shift overrides the setting.'
            : 'Push the stick partway for a gentler approach.'
      content = `<nav class="toggle">${controls}</nav>
      <p>${this.options.dhor ? 'Aim the hammer. Dhor follows its pull.' : 'Aim and thrust to fly.'} ${this.options.handling === 'acro' ? 'Gravity stays on. Hold roll to bank and release to keep the angle. ' + level : this.options.handling === 'assisted' ? 'Release to hover.' : 'Release to coast. The winged circle tracks your path. Brake to hover.'} Cut power to tumble until you restart.</p>
      <div class="chart">${help
        .filter((line) => line[tab])
        .map((line) => `<div><span>${line[0]}</span><strong>${line[tab]}</strong></div>`)
        .join('')}</div>
      <p>${extra}</p>
      <p>Street for tight turns. Sonic for open water. In Stratos, hold climb to reach the edge of space.</p>`
    }
    panel.className = s
    const title =
      s === 'pause' ? 'Paused' : s === 'locations' ? 'Start point' : s === 'styles' ? 'Flight handling' : s
    panel.setAttribute('aria-label', title)
    panel.innerHTML =
      `<header><h2>${title}</h2>${button('back', 'close', 'Close', 'thin')}</header>` + content
    if (active)
      panel.querySelector<HTMLButtonElement>('[data-do="' + active + '"]')?.focus({ preventScroll: true })
    panel.scrollTop = pos
  }
  private photoHint() {
    txt(
      'photo-hint',
      this.gamepad
        ? 'Right stick to orbit · Left to zoom · X to hide · B to exit'
        : 'Drag to orbit · ' + (this.mobile ? 'Pinch to zoom · ' : '') + 'Tap the sky to hide controls',
    )
  }
  openShot(take: Take) {
    this.photoHint()
    this.show('photo')
    const active = take.active
    const panel = byId('photo')
    panel.classList.remove('clean')
    panel.setAttribute('aria-label', active ? 'Instant replay' : 'Photo mode')
    byId('shot-label').innerHTML = active
      ? icon('replay') + ' Instant replay'
      : icon('camera') + ' Photo mode'
    const exit = panel.querySelector<HTMLButtonElement>('[data-do=back]')!
    exit.title = active ? 'Exit replay' : 'Exit photo mode'
    exit.setAttribute('aria-label', exit.title)
    byId('timeline').hidden = !active
    byId('photo-hint').hidden = active
    if (active) {
      const timeline = byId('scrub') as HTMLInputElement
      timeline.max = String(take.duration)
      txt('duration', take.duration.toFixed(1))
    }
  }
  updateReplay(take: Take, auto: boolean) {
    const timeline = byId('scrub') as HTMLInputElement
    timeline.value = String(take.position)
    timeline.setAttribute('aria-valuetext', take.position.toFixed(1) + ' seconds')
    txt('timecode', take.position.toFixed(1))
    txt('rate', take.rate + '×')
    byId('director').setAttribute('aria-pressed', String(auto))
    const toggle = byId('timeline').querySelector<HTMLButtonElement>('[data-do=playback]')!
    const label = take.running
      ? 'Pause replay'
      : take.position >= take.duration
        ? 'Restart replay'
        : 'Play replay'
    if (toggle.dataset.label !== label) {
      toggle.dataset.label = toggle.title = label
      toggle.setAttribute('aria-label', label)
      toggle.innerHTML = icon(take.running ? 'pause' : take.position >= take.duration ? 'replay' : 'play')
    }
  }
  guide(f: Flight, showHint = true) {
    this.warnUntil = this.messageTime = 0
    this.mach = false
    this.hintTime = showHint ? f.time + 8 : 0
    this.standing = f.phase === 'walk' && !f.preparing
    this.showCoastHint = showHint && this.mobile
    byId('hint').innerHTML = this.gamepad
      ? this.standing
        ? `Left stick to move   ${badge('RT')} Hold to launch`
        : f.acro
          ? `Acro   ${badge('LB')} / ${badge('RB')} Roll   ${badge('A')} Level and brake`
          : `Left stick to fly   Right stick to aim   ${badge('A')} Brake`
      : f.acro && !this.standing
        ? this.mobile
          ? 'Acro · Hold roll or drag it left · Pull back to level'
          : `Acro   ${badge('Q')} / ${badge('E')} Roll   ${badge('B')} Level and brake`
        : this.mobile
          ? this.standing
            ? 'Hold ↑ to launch · Drag to look'
            : 'Left stick to fly · Drag to look'
          : this.standing
            ? `${badge('WASD')} Move   ${badge('Space')} Hold to launch`
            : f.free
              ? `${badge('W')} Thrust · Release to coast   ${icon('mouse')} Drag to aim   ${badge('B')} Brake`
              : `${badge('WASD')} Fly   ${icon('mouse')} Drag to look   ${badge('Space')} Rise   ${badge('C')} Land`
    byId('toast').textContent = ''
  }
  toast(f: Flight, label: string, duration = 1.7) {
    this.messageTime = f.time + duration
    txt('toast', label)
  }
  mouseSteering(locked: boolean, f: Flight) {
    txt('mouse-label', locked ? 'Release mouse' : 'Mouse steering')
    if (this.playing) {
      if (locked) this.hintTime = 0
      this.toast(f, locked ? 'Mouse steering · M to release' : 'Drag to look')
    }
  }
  update(f: Flight, cam: PerspectiveCamera, first: boolean, starting = false, looking = false) {
    pointInstrument(byId('aim'), f.aim, cam, !looking && !starting && f.phase !== 'off')
    byId('heading').hidden = looking
    const off = f.phase === 'off'
    const distance = Math.hypot(f.p.x, f.p.z)
    const toCity = (Math.round((Math.atan2(-f.p.x, f.p.z) * 180) / Math.PI) + 360) % 360
    const place =
      f.free && distance > 8000
        ? `City · ${Math.round(distance / 1000)} km · ${String(toCity).padStart(3, '0')}°`
        : locationName(f.p.x, f.p.y, f.p.z)
    txt('place', place)
    this.ui.classList.toggle('off', off)
    this.ui.classList.toggle('first', first)
    const hdg = ((Math.round((f.heading * 180) / Math.PI) % 360) + 360) % 360
    txt('bearing', String(hdg).padStart(3, '0') + '°')
    byId('tape').style.transform = 'translateX(' + (-40 - (hdg % 10)) + '%)'
    if (first) {
      const e = new Euler().setFromQuaternion(cam.quaternion, 'YXZ')
      byId('ladder').style.transform = 'rotate(' + e.z + 'rad)'
      const ticks = byId('ladder').querySelectorAll('i')
      const lens = cam.projectionMatrix.elements[5]
      ticks.forEach((el, i) => {
        const angle = e.x - ((6 - i) * Math.PI) / 18
        const sy = Math.tan(angle) * lens
        el.hidden = Math.abs(angle) > 0.72 || Math.abs(sy) > 0.36
        el.style.top = 50 + (sy * 50) / 0.52 + '%'
      })
    }
    pointInstrument(
      byId('vector'),
      f.v,
      cam,
      f.free && f.powered && !starting && f.speed > 8 && (looking || f.v.dot(f.aim) < 0.998 * f.speed),
      !looking,
    )
    const trim = !this.mobile && !this.gamepad && this.throttle < 10 ? ' · ' + this.throttle * 10 + '%' : ''
    txt('geartext', off ? 'Offline' : f.burn > 0.5 && f.tier === 0 ? 'Boost' : modes[f.tier] + trim)
    txt('cutlabel', off ? 'Restart' : 'Cut power')
    const power = document.querySelector<HTMLButtonElement>('[data-do=power]')!
    power.title = off ? 'Restart power (X)' : 'Cut power (X)'
    power.setAttribute('aria-label', power.title)
    const high = f.altitude >= 10000
    this.mach = f.mach >= 1 || (this.mach && f.mach > 0.97)
    txt('velocity', this.mach ? f.mach.toFixed(2) : String(Math.round(3.6 * f.speed)))
    txt('unit', this.mach ? 'MACH' : 'KM/H')
    txt('altitude', high ? (f.altitude / 1000).toFixed(1) : String(Math.round(f.altitude)))
    txt('aunit', high ? 'KM ALT' : 'M ALT')
    byId('meter').style.setProperty('--value', String(clamp(f.speed / f.limit)))
    if ((this.standing && f.powered) || f.speed > 19) this.hintTime = 0
    if (this.showCoastHint && f.coasting && f.speed > 15 && f.time >= this.messageTime) {
      this.showCoastHint = false
      this.toast(f, 'Coasting · Pull back to brake', 2.5)
    }
    byId('hint').hidden = off || starting || f.time > this.hintTime
    byId('toast').hidden = off || f.time >= this.messageTime
    const threat = f.collision.threat(f.p, f.v, off)
    if (threat) {
      this.lastThreat = threat
      this.warnUntil = f.time + 0.18
    }
    const danger = this.warnUntil > f.time && f.speed > 12
    const boundary = !f.free && (f.edgeDistance < 2300 || f.returning)
    const alert = f.crashed
      ? this.mobile
        ? 'Crashed  ·  Tap ⏻ to restart'
        : 'Crashed  ·  X to restart'
      : off
        ? danger
          ? this.mobile
            ? 'Impact ahead  ·  Tap ⏻'
            : 'Impact ahead  ·  X to restart'
          : this.mobile
            ? 'Power off  ·  Tap ⏻ to restart'
            : 'Power off  ·  X to restart'
        : danger
          ? this.mobile
            ? 'Pull back to brake'
            : this.lastThreat === 'dive'
              ? 'Pull up or brake · B'
              : 'Obstacle · B to brake'
          : boundary
            ? f.returning
              ? 'Turning to city'
              : 'Approaching flight limit'
            : ''
    byId('reminder').classList.toggle('urgent', danger)
    txt('reminder', this.gamepad && !off && danger ? 'Obstacle · A to brake' : alert)
    byId('reminder').hidden = !alert
    if (alert) {
      byId('hint').hidden = true
      byId('toast').hidden = true
    }
  }
}
