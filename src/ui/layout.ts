import { icon, crest } from './icons'
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export const modes = {
  free: 'Free flight',
  takeoff: 'Runway start',
  approach: 'Landing practice',
  course: 'Channel Run',
}
export const suitedModes: Record<keyof typeof modes, string> = {
  free: 'Free flight',
  takeoff: 'Ground start',
  approach: 'Pad landing',
  course: 'Channel Run',
}
export const modeKeys = Object.keys(modes) as (keyof typeof modes)[]
export const key = (k: string) => `<kbd>${k}</kbd>`
export function btn(
  action: string,
  glyph: string,
  label: string,
  shortcut = '',
  cls = 'round',
  show = false,
) {
  const tip = label + (shortcut ? ' (' + shortcut + ')' : '')
  return `<button class="${cls}" type="button" data-action="${action}" title="${tip}" aria-label="${tip}">${icon(glyph)}${show ? '<span>' + label + '</span>' : ''}</button>`
}
function selector(id: string, title: string) {
  return `<div class="picker" id="${id}Picker">
  <button type="button" data-action="${id}Next" class="pickName" aria-label="Change ${title}">
    <span class="pickIcon" id="${id}Symbol"></span>
    <span><span class="cap">${title}</span><strong id="${id}Name"></strong></span>
  </button>
  <div class="steppers">${btn(id + 'Prev', 'prev', 'Previous ' + title, '', 'step')}${btn(id + 'Next', 'next', 'Next ' + title, '', 'step')}</div>
  </div>`
}
export function shell() {
  const root = document.createElement('main')
  root.id = 'app'
  root.innerHTML = `<div id="home">
    <div class="bar homebar">
      ${btn('controls', 'help', 'Controls', '?', 'round labelled', true)}
      ${btn('light', 'sun', 'Change daylight')}
      ${btn('sound', 'volume', 'Sound', 'V', 'round sound')}
      ${btn('settings', 'settings', 'Settings')}
    </div>
    <div class="menu">
      <div class="brand"><div class="overline">${crest}<span>ASTER ISLES</span></div><h1>SUNWARD</h1></div>
      <div class="selection" aria-live="polite">
        ${selector('craft', 'Craft')}${selector('mode', 'Flight')}${selector('field', 'Airfield')}
        <button class="primary" data-action="fly" id="fly">${icon('fly')}<span>Fly now</span>${key('Enter')}</button>
        <div class="details" id="description"></div>
      </div>
    </div>
  </div>
  <section id="flight" hidden aria-label="Flight instruments">
    <div id="grade"><i></i></div>
    <div id="visor" hidden><i class="rush"></i><i class="ring"></i><i class="reticle"></i><i class="marker"></i></div>
    <div id="instruments">
      <div id="compass"><canvas id="tape" width="760" height="100"></canvas><b id="heading"></b></div>
      <div class="bar flightbar">${btn('steer', 'steer', 'Toggle mouse steering', 'T')}${btn('map', 'map', 'Flight map', 'M')}${btn('camera', 'camera', 'Switch camera', 'C')}${btn('pause', 'pause', 'Pause', 'Esc')}</div>
      <div class="stats">
        <div class="gauges">
          <div><div class="cap">Airspeed</div><strong id="speed">0</strong><span class="unit" id="spdUnit">KT</span><span id="glideHint" hidden></span></div>
          <div><div class="cap">Altitude</div><strong id="alt">0</strong><span class="unit" id="altUnit">FT</span></div>
        </div>
        <div class="substats"><span class="thrust">THR <b id="throttle">0%</b><em><i id="powerFill"></i></em></span><span class="thrust boost" id="suitBoost" hidden>BST <b id="boost">0%</b><em><i id="boostFill"></i></em></span><span id="stabChip" hidden>STAB <b>ON</b></span><span id="gload" hidden>+1.0 G</span><span id="altMsl" hidden></span><span id="vsi">0 FPM</span></div>
      </div>
      <div id="objective" hidden><div class="cap" id="modeBadge">Channel Run</div><div id="status"></div></div>
      <button class="mini" id="mini" data-action="map" title="Flight map (M)" aria-label="Flight map"><canvas id="radar" width="384" height="384"></canvas></button>
      <div class="context" id="hint" hidden></div>
      <div id="bearing" hidden><i></i><span></span></div>
      <div id="glidepoint" hidden><i></i></div>
    </div>
    <div id="touch">
      <div id="stick" aria-label="Flight stick"><i></i><span></span><b></b></div>
      <div id="slider" aria-label="Throttle" role="slider" aria-valuemin="0" aria-valuemax="100"><i></i><b></b><span>THR</span></div>
      <button id="stunt">Stunt</button>
      <button id="brake">Brake</button>
      <button id="stab" aria-label="Toggle stabilizer" aria-pressed="true" title="Stabilizer (Z)">Stab</button>
    </div>
    <div id="mouse" hidden><i></i></div>
    <div class="notice" id="notice" role="status" hidden></div>
  </section>
  <div id="panel" hidden><section class="dialog" id="dialog" role="dialog" aria-modal="true"></section></div>
  <div id="fps" hidden></div>`
  document.body.append(root)
}
const controls = [
  [
    ['↑ ↓', 'Climb / dive'],
    ['← →  or  A D', 'Bank and turn'],
    ['W S', 'More / less power'],
    ['Q E', 'Rudder and taxi'],
    ['F', 'Full power'],
    ['Shift', 'Stunt / high-alpha (jet)'],
    ['Space', 'Brake / airbrake'],
    ['C', 'Change view'],
    ['M', 'Flight map'],
    ['R', 'Restart flight'],
    ['P  or  Esc', 'Pause / resume'],
    ['T', 'Mouse steering'],
    ['H', 'Hide instruments'],
    ['V', 'Sound'],
    ['L', 'Change light'],
    ['B', 'Retry gate (+5 s)'],
    ['Suit ↑ ↓', 'Fly forward / back'],
    ['Suit A D', 'Strafe sideways (mouse lateral)'],
    ['Suit W S F', 'Climb / sink / full climb'],
    ['Suit X', 'Hold to cut the lifters · free-fall'],
    ['Suit Q E', 'Yaw'],
    ['Suit Shift', 'Boost dash'],
    ['Suit Space', 'Brake / hover'],
    ['Suit Z', 'Stabilizer on / off (manual)'],
  ],
  [
    ['Left stick', 'Bank and pitch'],
    ['RT / LT', 'More / less power'],
    ['LB / RB', 'Rudder and taxi'],
    ['A', 'Brake / fly'],
    ['L3', 'Stunt / high-alpha (jet)'],
    ['Y', 'Change view'],
    ['Right stick', 'Look around'],
    ['X', 'Restart flight'],
    ['D-pad ↑', 'Flight map'],
    ['Start', 'Pause / resume'],
    ['D-pad ← →', 'Choose plane in menu'],
    ['D-pad ↑ ↓', 'Choose flight in menu'],
    ['B', 'Back to menu when paused'],
    ['Select', 'Retry gate (+5 s)'],
    ['Suit left stick', 'Fly forward / back and strafe'],
    ['Suit RT / LT', 'Climb / sink (hold LT fully to free-fall)'],
    ['Suit LB / RB', 'Yaw'],
    ['Suit L3', 'Boost'],
    ['Suit A', 'Brake'],
    ['Suit D-pad ↓', 'Stabilizer on / off (manual)'],
  ],
  [
    ['Left pad', 'Drag up to climb, down to dive'],
    ['Left / right', 'Bank or steer on the runway'],
    ['THR slider', 'Set engine power'],
    ['Stunt', 'Hold with full climb (jet)'],
    ['Brake', 'Hold to slow down'],
    ['Drag sky', 'Look around'],
    ['Camera', 'Switch view'],
    ['Map', 'Set a waypoint'],
    ['Pause', 'Restart or change flights'],
    ['Suit stick', 'Drag up to fly, sideways to yaw'],
    ['Suit ALT slider', 'Climb / sink, springs back to hover'],
    ['Suit Boost', 'Hold the Boost button to dash'],
    ['Suit Brake', 'Hold to brake and hover'],
    ['Suit STAB', 'Tap to switch the stabilizer off / on'],
  ],
]
export function help(tab: number) {
  return `<div class="tabs">${['Keys / mouse', 'Gamepad', 'Touch'].map((k, i) => `<button data-action="tab${i}" aria-pressed="${tab === i}">${icon(['keys', 'help', 'touch'][i])}${k}</button>`).join('')}</div>
    <div class="bindings">${controls[tab].map(([cap, label]) => `<div><b>${cap}</b><span>${label}</span></div>`).join('')}</div>
    <p class="explain">${tab === 0 ? 'Click the sky to steer. Move left or right to turn, up to climb or down to dive. Center to level. Click again to release. Scroll for power, hold the wheel to brake and right-drag to look.' : tab === 1 ? 'Use a standard mapped controller. Press any button to connect.' : 'Fly in landscape for a wider view. Use two thumbs to steer and set power.'}</p>
    <p class="explain">Release the stick to level out. Full power gives a gentle climb. If the wing stalls, ease off the climb and add power.</p>
    <p class="explain">On the Halcyon H1 suit, W S F (or the ALT slider) climb and sink, X (or full-down sink / LT) cuts the lifters into free fall, A D strafes, Q E yaws, Space brakes and Shift / L3 / Boost dashes. Release ALT or the stick to hover. Turning with Q E carves a smooth banked turn. Z (or D-pad down / STAB) switches the stabilizer off for manual flight — then the stick commands body rotation and the climb stick is the main engine; press again to hand control back to the assist.</p>`
}
export const head = (title: string, exit = 'back') =>
  `<div class="dialogHead"><h2>${title}</h2>${btn(exit, 'close', 'Close', 'Esc')}</div>`
export const item = (id: string, label: string, symbol: string, k = '', primary = false) =>
  `<button class="option ${primary ? 'primary' : ''}" data-action="${id}">${icon(symbol)}<span>${label}</span>${k ? key(k) : ''}</button>`
