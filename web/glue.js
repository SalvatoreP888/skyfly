/*
 * Skyfly (Rust build) web glue — input + HUD helpers + QA fallback.
 *
 * Loaded by index.html BEFORE the wasm pkg init. It never throws at load
 * time and works whether or not Rust has installed window.__skyfly yet.
 *
 * CONTRACT for the Rust integrator (exact shapes):
 *
 * window.__skyflyQa = { qa:boolean, manual:boolean }
 *   manual === qa && ?manual present (mirrors TS src/main.ts).
 *
 * window.__skyflyInputState (same object identity forever, mutated in place
 * on every rAF tick and on every command()/sample() call):
 *   { roll,pitch,yaw,power,lift,strafe: number (-1..1; unused channels 0),
 *     brake:boolean, stunt:boolean,
 *     throttle:number|null,        // persistent absolute 0..1; null = unset
 *     pendingThrottle:number|null, // one-shot absolute; cleared by command()
 *     lookX,lookY:number (-1..1), angle,elevation:number (radians),
 *     pressed:Set<string>,         // KeyboardEvent.code held (active only)
 *     events:string[],             // action queue (see __skyflyInput)
 *     steering,touch,padConnected:boolean,
 *     kind:'prop'|'jet'|'suit', invert:boolean,
 *     active:boolean|null }        // null = auto (active iff #flight shown)
 *   Rust poll-readers: read the numeric/boolean fields each tick via
 *   web_sys; treat `pressed` as JS/debug-only (a Set is awkward over FFI —
 *   use __skyflyInput.isPressed(code) from JS if needed).
 *
 * window.__skyflyInput = {
 *   state, events,                  // state === __skyflyInputState; events
 *                                    // is the SAME array as state.events
 *   command() / sample(),           // identical: poll+compute fresh, return
 *     {roll,pitch,yaw,power, throttle:number|undefined, throttleAbsolute,
 *      brake,stunt,lift,strafe, lookX,lookY,angle,elevation}
 *     // throttle is the TS one-shot (undefined when none pending);
 *     // throttleAbsolute mirrors state.throttle. Call ONCE per render
 *     // frame and reuse across fixed ticks (TS pattern), or just poll
 *     // __skyflyInputState. Internal rAF ticks update state but do NOT
 *     // consume pendingThrottle.
 *   poll(),                         // gamepad poll only (edge events)
 *   takeEvents():string[],          // drain queue (in place; ref stable)
 *   clearEvents(), pushEvent(name), // pushEvent also fires onAction
 *   setSteering(bool), setKind(kind), setInvert(bool),
 *   setActive(bool|null), isActive(), isPressed(code), clear(),
 *   onAction:null|((name:string)=>void),   // set by Rust; called per event
 *   onStabilizer:null|(()=>void),          // convenience; called for 'stabilizer'
 *   getThrottle:null|(()=>number)          // absolute-throttle fallback
 * }
 *   Events are TS action() names: back,pause,enter,space,camera,hud,reset,
 *   map,padUp,sound,steer,controls,left,right,up,down,light,retry,
 *   stabilizer,padBack,fly,craftNext,craftPrev,modeNext,modePrev,
 *   fieldNext,fieldPrev,resume,home,quality,invert,units,fps,fullscreen,
 *   clearPin,tab0,tab1,tab2. Any [data-action] click is queued (delegated).
 *   STEERING IS GLUE-OWNED: a 'steer' event (click-sky, T, steer button,
 *   arrow/A/D while steering) toggles state.steering inside glue BEFORE
 *   onAction/queue observers see it. Rust must NOT toggle it again.
 *   Stabilizer/camera/hud/pause are NOT glue-owned: Rust consumes the
 *   event (gamepad D-pad-down queues 'down'; Rust maps it to stabilizer
 *   for a flying suit, exactly like TS main.ts). Rust must call
 *   setKind() when the craft changes and either toggle #flight.hidden
 *   (TS pattern) or setActive(true/false) — otherwise `active` auto-
 *   detection (and thus continuous keys/pointer) stays off on the menu.
 *   Queue is capped at 256 (oldest dropped).
 *
 * window.__skyflyHud = { setText(id,v), setHTML(id,v), show(id), hide(id),
 *   toggle(id,force?), setVar(name,v), formatSpeed(ms,metric?),
 *   formatAlt(m,metric?), formatVsi(mps,metric?), formatHeading(deg),
 *   stamp(seconds), headingTape(deg), notice(msg,danger?,ms?),
 *   clearNotice(), hint(text), hintHTML(html), clearHint(),
 *   renderMenu(read?) }
 *   setVar sets a CSS custom property on <html> and mirrors it to #flight
 *   and #visor (TS sets --rush on both). notice/hint restart the CSS pop
 *   animation and auto-hide (notice only). renderMenu(read?) fills
 *   craft/mode/field names+icons, #description, body.suit and fieldPicker
 *   visibility from a read()-shaped object; with no argument it uses the
 *   synthetic fallback read (when installed) or window.__skyfly.read().
 *
 * window.__skyfly = { read():object|null, advance(seconds,hz,paint) }
 *   If absent at glue load, glue installs a synthetic fallback (menu-only:
 *   it cycles pickers and shows/hides home/flight, fakes read()/advance())
 *   and sets window.__skyflyFallback=true. Rust integration must REPLACE
 *   window.__skyfly wholesale and set __skyflyFallback=false. A
 *   window.sunward getter aliasing __skyfly is installed when absent, so
 *   legacy TS QA tests keep finding `window.sunward`.
 */
(function () {
  'use strict'
  if (window.__skyflyGlueLoaded) return
  window.__skyflyGlueLoaded = true

  const $id = (id) => document.getElementById(id)
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v))
  const cyc = (v, n) => ((v % n) + n) % n
  const on = (t, ev, fn, opts) => {
    if (t && typeof t.addEventListener === 'function') t.addEventListener(ev, fn, opts)
  }

  // ---- QA flags -----------------------------------------------------------
  let qa = false,
    manual = false
  try {
    const q = new URLSearchParams(location.search)
    qa = q.has('qa')
    manual = qa && q.has('manual')
  } catch {}
  window.__skyflyQa = { qa, manual }

  // ---- Input state (created early; HUD/menu helpers reference it) --------
  function detectTouch() {
    try {
      return (
        matchMedia('(pointer:coarse)').matches ||
        (!matchMedia('(pointer:fine)').matches && navigator.maxTouchPoints > 1)
      )
    } catch {
      return false
    }
  }
  const S = {
    roll: 0,
    pitch: 0,
    yaw: 0,
    power: 0,
    lift: 0,
    strafe: 0,
    brake: false,
    stunt: false,
    throttle: null,
    pendingThrottle: null,
    lookX: 0,
    lookY: 0,
    angle: 0,
    elevation: 0,
    pressed: new Set(),
    events: [],
    steering: false,
    touch: detectTouch(),
    padConnected: false,
    kind: 'prop',
    invert: false,
    active: null,
  }
  window.__skyflyInputState = S
  if (S.touch) document.body.classList.add('touch')

  // ---- Synthetic fallback __skyfly (menu rendering only) -----------------
  const CRAFTS = [
    { kind: 'prop', name: 'Swift S4', type: 'Sport', cruise: 65 },
    { kind: 'prop', name: 'Petrel P7', type: 'Bush plane', cruise: 48 },
    { kind: 'jet', name: 'Kestrel J2', type: 'Jet racer', cruise: 103 },
    { kind: 'suit', name: 'Halcyon H1', type: 'Powered suit', cruise: 0, blurb: 'Thruster suit · 6DOF hover + supersonic boost' },
  ]
  const MODE_KEYS = ['free', 'takeoff', 'approach', 'course']
  const MODE_LABELS = { free: 'Free flight', takeoff: 'Runway start', approach: 'Landing practice', course: 'Channel Run' }
  const SUIT_MODE_LABELS = { free: 'Free flight', takeoff: 'Ground start', approach: 'Pad landing', course: 'Channel Run' }
  const FIELD_NAMES = ['Port Sol', 'Gull Point', 'South Cay']
  const SYNTH = { craft: 0, slot: 0, field: 0, state: 'home', time: 0, issued: 0, paintedAt: 0 }
  const synthKind = () => CRAFTS[SYNTH.craft].kind
  function syntheticRead() {
    const suit = synthKind() === 'suit'
    return {
      state: SYNTH.state,
      craft: SYNTH.craft,
      kind: synthKind(),
      crafts: CRAFTS.length,
      best: [0, 0, 0, 0],
      suit: suit
        ? {
            thrust: 0, boost: 0, charge: 1, boosting: false, gLoad: 1, saturation: 0,
            landing: 'air', idle: false, mach: 0, speedOfSound: 340, omegaX: 0, omegaY: 0,
            omegaZ: 0, stabilizer: true, stabilizerRecovering: false, braking: false,
            gliding: false, liftVy: 0, assist: 'flight', hover: false,
            thruster: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
          }
        : null,
      issued: SYNTH.issued,
      paintedAt: SYNTH.paintedAt,
      detail: 0,
      mode: MODE_KEYS[SYNTH.slot],
      selection: MODE_KEYS[SYNTH.slot],
      field: SYNTH.field,
      time: SYNTH.time,
      x: 0, y: 0, z: 0, v: 0, vy: 0, course: 0, bank: 0, alpha: 0, tilt: 0, heading: 0,
      ground: true, landed: false, landing: 0, agl: 0, crash: '', stall: false, stalls: 0,
      power: typeof S.throttle === 'number' ? S.throttle : 0,
      highAlpha: false, burner: 0, steering: S.steering, look: 0, cockpit: false,
      quality: 0,
      frame: { fps: 0, ms: 0, calls: 0, triangles: 0, scale: 1 },
      gate: 0, target: null, elapsed: 0, complete: false,
      available: S.padConnected, touch: S.touch, pin: null, blocked: false,
      quat: 1, calls: 0, triangles: 0, scale: 1,
    }
  }
  function syntheticAdvance(seconds) {
    if (!manual) throw new Error('Manual clock disabled')
    const s = Number(seconds)
    if (Number.isFinite(s) && s > 0) SYNTH.time += s
  }
  const isFallback = () => window.__skyflyFallback === true
  try {
    const existing = window.__skyfly
    if (!existing || typeof existing.read !== 'function' || typeof existing.advance !== 'function') {
      window.__skyfly = { read: syntheticRead, advance: syntheticAdvance }
      window.__skyflyFallback = true
    } else {
      window.__skyflyFallback = false
    }
  } catch {
    try {
      window.__skyfly = { read: syntheticRead, advance: syntheticAdvance }
      window.__skyflyFallback = true
    } catch {}
  }
  try {
    if (!('sunward' in window))
      Object.defineProperty(window, 'sunward', { configurable: true, get: () => window.__skyfly })
  } catch {}

  // ---- HUD helpers ---------------------------------------------------------
  const ICON_PATHS = {
    plane: '<path fill="currentColor" stroke="none" d="M12 1c1 0 1.65.88 1.65 2.25V9l8.79 5.1v2.43l-8.79-2.8v5.22l3 2v1.74l-4.65-1.2-4.65 1.2v-1.74l3-2.1v-5.12l-8.79 2.8v-2.43L10.35 9V3.25C10.35 1.88 11 1 12 1Z"/>',
    suit: '<circle cx="12" cy="4" r="2.05" fill="currentColor" stroke="none"/><path fill="currentColor" stroke="none" d="M9.6 6.4 14.4 6.4C15 6.4 15.5 6.6 15.9 7L19.2 9.6 17.9 13.6 16.4 13.2 16.7 10.6 15.1 8.9 14.5 12.9 14.95 18 16 20.4 15.6 21.7 13.35 21.7 12.65 18 12.4 13.6 12 12.9 11.6 13.6 11.35 18 10.65 21.7 8.4 21.7 8 20.4 9.05 18 9.5 12.9 8.9 8.9 7.3 10.6 7.6 13.2 6.1 13.6 4.8 9.6 8.1 7C8.5 6.6 9 6.4 9.6 6.4Z"/>',
    free: '<circle cx="12" cy="12" r="9.1"/><path d="m16 8-2.2 5.8L8 16l2.2-5.8Z"/>',
    takeoff: '<path d="M8 3 4 21h16L16 3M12 4v2m0 4v2m0 4v3"/>',
    approach: '<path d="m3 6 3 4 5 1-2-8 2 .6 4.5 8.5L21 14q2 1 .5 2.5L4.8 12 2 7ZM3 21h18"/>',
    course: '<path d="M5 21V3m0 1q4-3 8 0t8 0v10q-4 3-8 0t-8 0"/><path fill="currentColor" stroke="none" d="M5 8q4-2 8 1v5q-4-3-8 0Zm8 1V4q4 3 8 0v5q-4 3-8 0Z"/>',
    pin: '<path d="M19.5 10c0 5.2-7.5 12-7.5 12S4.5 15.2 4.5 10a7.5 7.5 0 1 1 15 0Z"/><circle cx="12" cy="10" r="2.4"/>',
  }
  const iconSvg = (name) =>
    `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${ICON_PATHS[name] || ''}</svg>`
  const headingCode = (n) => String(Math.round(n + 360) % 360 || 360).padStart(3, '0')
  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

  function hudSetText(id, v) {
    const el = $id(id)
    if (!el) return
    const s = v == null ? '' : String(v)
    if (el.textContent !== s) el.textContent = s
  }
  function hudSetHTML(id, v) {
    const el = $id(id)
    if (!el) return
    const s = v == null ? '' : String(v)
    if (el.innerHTML !== s) el.innerHTML = s
  }
  function hudShow(id) {
    const el = $id(id)
    if (el) el.hidden = false
  }
  function hudHide(id) {
    const el = $id(id)
    if (el) el.hidden = true
  }
  function hudToggle(id, force) {
    const el = $id(id)
    if (!el) return
    el.hidden = typeof force === 'boolean' ? !force : !el.hidden
  }
  function hudSetVar(name, v) {
    if (!name) return
    const val = String(v)
    try { document.documentElement.style.setProperty(name, val) } catch {}
    for (const id of ['flight', 'visor']) {
      const el = $id(id)
      if (el) { try { el.style.setProperty(name, val) } catch {} }
    }
  }
  const formatSpeed = (ms, metric = false) => String(Math.round((Number(ms) || 0) * (metric ? 3.6 : 1.94384)))
  const formatAlt = (m, metric = false) =>
    Math.round((Number(m) || 0) * (metric ? 1 : 3.28084)).toLocaleString('en-US')
  const formatVsi = (mps, metric = false) => {
    const v = metric ? Math.round((Number(mps) || 0) * 10) / 10 : Math.round((Number(mps) || 0) * 19.685) * 10
    return (v > 0 ? '+' : '') + v + (metric ? ' M/S' : ' FPM')
  }
  const formatHeading = (deg) => headingCode(Number(deg) || 0) + '°'
  const stamp = (t) => {
    const cs = Math.round((Number(t) || 0) * 100)
    return Math.floor(cs / 6000) + ':' + ((cs % 6000) / 100).toFixed(2).padStart(5, '0')
  }
  function headingTape(angleDeg) {
    const cv = $id('tape')
    if (!cv || typeof cv.getContext !== 'function') return
    const c = cv.getContext('2d')
    if (!c) return
    const angle = Number(angleDeg) || 0
    c.clearRect(0, 0, 760, 100)
    c.save()
    c.textAlign = 'center'
    c.font = '650 29px Outfit'
    c.fillStyle = '#fffef7'
    c.shadowColor = '#0e3044ab'
    c.shadowBlur = 5
    c.shadowOffsetY = 2
    for (let d = Math.floor((angle - 54) / 5) * 5; d <= angle + 54; d += 5) {
      const x = 380 + (d - angle) * 7.3
      if (d % 15 === 0) {
        const mark = d % 45 === 0 ? DIRS[((d + 360) % 360) / 45] : headingCode(d)
        c.fillText(mark, x, 34)
      }
      c.fillRect(x - 1.5, 48, 3, d % 15 === 0 ? 23 : 11)
    }
    c.restore()
  }
  let noticeTimer = 0
  function pop(el, cls) {
    if (!el || !el.classList) return
    el.classList.remove(cls)
    void el.offsetWidth
    el.classList.add(cls)
  }
  function hudNotice(msg, danger = false, ms = 2250) {
    const el = $id('notice')
    if (!el) return
    if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = 0 }
    if (!msg) { el.hidden = true; return }
    hudSetText('notice', msg)
    el.classList.toggle('danger', !!danger)
    el.hidden = false
    pop(el, 'pop')
    if (Number(ms) > 0) noticeTimer = setTimeout(() => { el.hidden = true; noticeTimer = 0 }, Number(ms))
  }
  function hudHint(v, html) {
    const el = $id('hint')
    if (!el || !v) { if (el) el.hidden = true; return }
    if (html) hudSetHTML('hint', v)
    else hudSetText('hint', v)
    el.hidden = false
    pop(el, 'pop')
  }
  function safeRead() {
    try {
      const api = window.__skyfly
      if (api && typeof api.read === 'function') {
        const r = api.read()
        return r && typeof r === 'object' ? r : null
      }
    } catch {}
    return null
  }
  function renderMenu(readObj) {
    try {
      let r = readObj
      if (r == null) r = isFallback() ? syntheticRead() : safeRead()
      if (!r || typeof r !== 'object') return false
      const metric = !!r.metric
      let craftIdx = Number.isFinite(Number(r.craft)) ? cyc(Math.trunc(Number(r.craft)), CRAFTS.length) : 0
      // A live Rust read may omit `craft` but carry kind/name instead.
      let kind = typeof r.kind === 'string' ? r.kind : CRAFTS[craftIdx].kind
      if (!['prop', 'jet', 'suit'].includes(kind)) kind = CRAFTS[craftIdx].kind
      if (typeof r.craftName !== 'string' && !Number.isFinite(Number(r.craft)) && typeof r.kind === 'string') {
        const byKind = CRAFTS.findIndex((c) => c.kind === kind)
        if (byKind >= 0) craftIdx = byKind
      }
      const suit = kind === 'suit'
      const craftMeta = CRAFTS[craftIdx]
      let modeKey = typeof r.selection === 'string' ? r.selection : typeof r.mode === 'string' ? r.mode : MODE_KEYS[0]
      if (!MODE_KEYS.includes(modeKey)) modeKey = MODE_KEYS[0]
      const fieldIdx = Number.isFinite(Number(r.field)) ? cyc(Math.trunc(Number(r.field)), FIELD_NAMES.length) : 0
      const bestArr = Array.isArray(r.best) ? r.best : []
      const best = Number(bestArr[craftIdx]) || 0

      document.body.classList.toggle('suit', suit)
      const sym = (id, icon) => { const el = $id(id); if (el) el.innerHTML = iconSvg(icon) }
      sym('craftSymbol', suit ? 'suit' : 'plane')
      sym('modeSymbol', modeKey)
      sym('fieldSymbol', 'pin')
      hudSetText('craftName', typeof r.craftName === 'string' ? r.craftName : craftMeta.name)
      hudSetText('modeName', typeof r.modeName === 'string' ? r.modeName : suit ? SUIT_MODE_LABELS[modeKey] : MODE_LABELS[modeKey])
      hudSetText('fieldName', typeof r.fieldName === 'string' ? r.fieldName : FIELD_NAMES[fieldIdx])
      for (const id of ['craftName', 'modeName', 'fieldName']) {
        const el = $id(id)
        if (el && el.classList) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop') }
      }
      const fp = $id('fieldPicker')
      if (fp) fp.hidden = !['takeoff', 'approach'].includes(modeKey)

      let desc = ''
      if (suit) {
        desc =
          modeKey === 'free'
            ? craftMeta.blurb + ' · Start airborne'
            : modeKey === 'course'
              ? '14 gates · ' + (best ? 'Best ' + stamp(best) : 'Beat the clock')
              : modeKey === 'takeoff'
                ? S.touch ? 'Slide ALT up to lift off.' : 'Hold F to lift off.'
                : 'Hover down to the pad and land.'
      } else {
        const cruise = formatSpeed(craftMeta.cruise, metric) + (metric ? ' km/h' : ' kt')
        desc =
          modeKey === 'free'
            ? craftMeta.type + ' · ' + cruise + ' cruise · Start airborne'
            : modeKey === 'course'
              ? '14 gates · ' + (best ? 'Best ' + stamp(best) : 'Beat the clock')
              : modeKey === 'takeoff'
                ? S.touch ? 'Slide THR up to take off.' : 'Press F for takeoff power.'
                : 'Line up, touch down and brake.'
      }
      hudSetText('description', typeof r.description === 'string' ? r.description : desc)
      return true
    } catch {
      return false
    }
  }
  window.__skyflyHud = {
    setText: hudSetText,
    setHTML: hudSetHTML,
    show: hudShow,
    hide: hudHide,
    toggle: hudToggle,
    setVar: hudSetVar,
    formatSpeed,
    formatAlt,
    formatAltitude: formatAlt,
    formatVsi,
    formatHeading,
    stamp,
    headingTape,
    notice: hudNotice,
    clearNotice: () => hudNotice(''),
    hint: (v) => hudHint(v, false),
    hintHTML: (v) => hudHint(v, true),
    clearHint: () => hudHint(''),
    renderMenu,
  }

  // ---- Input internals (ported from TS src/ui/input.ts) -------------------
  const clamp1 = (v) => clamp(v, -1, 1)
  const STICK_DZ = 0.06,
    STICK_SAT = 0.95,
    STICK_EDGE = 0.05,
    STICK_EXPO = 0.35
  const curveMag = (t) => {
    const x = clamp(t),
      u = clamp(x / STICK_EDGE),
      shaped = x * (u * u * (3 - 2 * u))
    return (1 - STICK_EXPO) * shaped + STICK_EXPO * shaped * shaped * shaped
  }
  const axis = (n) => {
    const a = Math.abs(n)
    return a <= STICK_DZ ? 0 : Math.sign(n) * curveMag((a - STICK_DZ) / (STICK_SAT - STICK_DZ))
  }
  const MOUSE_ALPHA = 1 - Math.exp(-(1 / 60) / 0.08),
    MOUSE_STEP = 3 / 60
  const smoothDemand = (cur, raw) => {
    const next = cur + (raw - cur) * MOUSE_ALPHA
    return cur + clamp(next - cur, -MOUSE_STEP, MOUSE_STEP)
  }

  let mouseX = 0, mouseY = 0, mouseSmX = 0, mouseSmY = 0
  let prevStunt = false, prevBrake = false
  let clickId = -1, clickX = 0, clickY = 0
  let throttlePending = null // mirrors S.pendingThrottle
  let liftTouch = 0, liftNudge = 0
  let touchBrake = false, touchStunt = false
  let middleBrakeId = -1
  let drag = undefined, look = undefined, powerId = -1
  let lastButtons = []
  let padObj = null
  let lastExternalAt = 0
  let wasActive = null

  function isActive() {
    if (S.active !== null) return !!S.active
    const f = $id('flight')
    return !f || !f.hidden
  }
  function setPendingThrottle(v) {
    throttlePending = v == null ? null : clamp1(v) < 0 ? 0 : clamp(v)
    S.pendingThrottle = throttlePending
    S.throttle = throttlePending
  }
  function getThrottleFallback() {
    const api = window.__skyflyInput
    try {
      if (api && typeof api.getThrottle === 'function') {
        const v = Number(api.getThrottle())
        if (Number.isFinite(v)) return clamp(v)
      }
    } catch {}
    if (typeof S.throttle === 'number') return S.throttle
    const r = safeRead()
    if (r) {
      const v = Number(r.power ?? r.throttle)
      if (Number.isFinite(v)) return clamp(v)
    }
    return 0
  }
  function syncKindUI() {
    document.body.classList.toggle('suit', S.kind === 'suit')
    const slider = $id('slider')
    if (slider) {
      slider.setAttribute('aria-label', S.kind === 'suit' ? 'Altitude' : 'Throttle')
      const label = slider.querySelector('span')
      if (label) label.textContent = S.kind === 'suit' ? 'ALT' : 'THR'
    }
    const stunt = $id('stunt')
    if (stunt) {
      stunt.hidden = !(S.kind === 'jet' || S.kind === 'suit')
      stunt.textContent = S.kind === 'suit' ? 'Boost' : 'Stunt'
    }
    const stab = $id('stab')
    if (stab) stab.hidden = S.kind !== 'suit'
  }
  function flyMouse(x, y) {
    const scale = (d, r) =>
      Math.sign(d) * Math.pow(clamp((Math.abs(d) - 14) / (r - 14)), 1.34)
    mouseX = scale(x - innerWidth * 0.5, Math.max(90, innerWidth * 0.27))
    mouseY = scale(innerHeight * 0.5 - y, Math.max(75, innerHeight * 0.32))
    const m = $id('mouse')
    const inn = m && m.querySelector('i')
    if (inn) inn.style.transform = 'translate(' + mouseX * 57 + 'px,' + -mouseY * 57 + 'px)'
  }
  function clearStick() {
    drag = undefined
    mouseX = mouseY = 0
    mouseSmX = mouseSmY = 0
    const stick = $id('stick')
    const b = stick && stick.querySelector('b')
    if (b) b.style.transform = ''
    if (stick) stick.classList.remove('grab')
    const m = $id('mouse')
    if (m) m.hidden = true
  }
  function setSteering(enabled) {
    clearStick()
    S.steering = !!enabled
    clickId = -1
    const m = $id('mouse')
    if (m) {
      m.classList.toggle('follow', S.steering)
      m.hidden = !S.steering
    }
    const w = $id('world')
    if (w) w.classList.toggle('follow', S.steering)
    const btn = document.querySelector('[data-action="steer"]')
    if (btn) btn.setAttribute('aria-pressed', String(S.steering))
    if (S.steering) {
      if (m) { m.style.left = '50%'; m.style.top = '50%' }
      flyMouse(innerWidth / 2, innerHeight / 2)
    }
  }
  function rumble(strong, weak, duration) {
    try {
      const act = padObj && padObj.vibrationActuator
      if (!padObj || !padObj.connected || !act || typeof act.playEffect !== 'function') return
      const p = act.playEffect('dual-rumble', {
        startDelay: 0,
        duration,
        strongMagnitude: clamp(strong, 0, 0.5),
        weakMagnitude: clamp(weak, 0, 0.5),
      })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch {}
  }
  function stopRumble(pad) {
    try {
      const act = (pad || padObj) && (pad || padObj).vibrationActuator
      if (!act) return
      if (typeof act.reset === 'function') {
        const p = act.reset()
        if (p && typeof p.catch === 'function') p.catch(() => {})
      } else if (typeof act.playEffect === 'function') {
        const p = act.playEffect('dual-rumble', { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 })
        if (p && typeof p.catch === 'function') p.catch(() => {})
      }
    } catch {}
  }
  function clearInput() {
    S.pressed.clear()
    look = undefined
    powerId = -1
    S.angle = S.elevation = S.lookX = S.lookY = 0
    setSteering(false)
    touchBrake = touchStunt = false
    prevBrake = prevStunt = false
    stopRumble()
    middleBrakeId = -1
    setPendingThrottle(null)
    liftTouch = liftNudge = 0
    for (const [id, cls] of [['brake', 'on'], ['stunt', 'on'], ['slider', 'grab'], ['stick', 'grab']]) {
      const el = $id(id)
      if (el) el.classList.remove(cls)
    }
  }
  function pollGamepad() {
    let pad = null
    try {
      pad = Array.from(navigator.getGamepads?.() ?? []).find((g) => g?.connected && g.mapping === 'standard') || null
    } catch {}
    if (!pad) {
      stopRumble(padObj)
      if (padObj && isActive()) pushEvent('pause')
      padObj = null
      S.padConnected = false
      lastButtons = []
      return
    }
    padObj = pad
    S.padConnected = true
    const mappings = { 0: 'enter', 1: 'padBack', 2: 'reset', 3: 'camera', 8: 'retry', 9: 'pause', 12: 'padUp', 13: 'down', 14: 'left', 15: 'right' }
    for (let i = 0; i < pad.buttons.length; i++) {
      const down = !!(pad.buttons[i] && pad.buttons[i].pressed)
      if (down && !lastButtons[i] && mappings[i]) pushEvent(mappings[i])
      lastButtons[i] = down
    }
  }
  function syncSliderThumb() {
    if (!S.touch) return
    const slider = $id('slider')
    if (!slider) return
    syncKindUI()
    const thumb = slider.querySelector('b')
    if (!thumb) return
    let t
    if (S.kind === 'suit') t = (1 + clamp1(S.lift)) / 2
    else t = clamp(typeof S.throttle === 'number' ? S.throttle : getThrottleFallback())
    thumb.style.top = 'calc(' + (1 - t) * 100 + '% + ' + (30 * t - 27) + 'px)'
    slider.setAttribute('aria-valuenow', String(Math.round(100 * t)))
  }
  function compute() {
    const active = isActive()
    if (wasActive === null) wasActive = active
    else if (active !== wasActive) {
      wasActive = active
      if (!active) clearInput()
    }
    pollGamepad()
    if (!active) {
      S.roll = S.pitch = S.yaw = S.power = S.lift = S.strafe = 0
      S.brake = S.stunt = false
      S.lookX = S.lookY = S.angle = S.elevation = 0
      return S
    }
    const k = (n) => (S.pressed.has(n) ? 1 : 0)
    const a = (n) => axis(padObj?.axes?.[n] ?? 0)
    const b = (n) => padObj?.buttons?.[n]?.value || 0
    const rawX = padObj?.axes?.[0] ?? 0,
      rawY = padObj?.axes?.[1] ?? 0,
      mag = Math.hypot(rawX, rawY)
    let padX = 0,
      padY = 0
    if (mag > STICK_DZ) {
      const s = curveMag((mag - STICK_DZ) / (STICK_SAT - STICK_DZ)) / mag
      padX = rawX * s
      padY = rawY * s
    }
    mouseSmX = smoothDemand(mouseSmX, mouseX)
    mouseSmY = smoothDemand(mouseSmY, mouseY)
    const mx = mouseSmX,
      my = mouseSmY
    if (S.kind === 'suit') {
      S.roll = 0
      S.pitch = clamp1(k('ArrowUp') - k('ArrowDown') - padY + my)
      S.strafe = S.touch
        ? 0
        : clamp1(k('KeyD') - k('KeyA') + k('ArrowRight') - k('ArrowLeft') + padX + 1.4 * mx)
      S.yaw = clamp1(k('KeyE') - k('KeyQ') + b(5) - b(4) + (S.touch ? mx : 0))
      S.lift = k('KeyX')
        ? -1
        : clamp1(k('KeyW') + k('KeyF') - 0.6 * k('KeyS') + b(7) - b(6) + liftTouch + liftNudge)
      liftNudge = Math.abs(liftNudge) < 0.0001 ? 0 : liftNudge * 0.88
      S.power = 0
    } else {
      S.roll = clamp1(k('ArrowRight') - k('ArrowLeft') + k('KeyD') - k('KeyA') + padX + 1.4 * mx)
      S.pitch = clamp1(k('ArrowUp') - k('ArrowDown') - padY + my) * (S.invert ? -1 : 1)
      S.yaw = clamp1(k('KeyE') - k('KeyQ') + b(5) - b(4))
      S.power = clamp1(k('KeyW') - k('KeyS') + b(7) - b(6))
      S.lift = 0
      S.strafe = 0
    }
    S.stunt = !!(touchStunt || S.pressed.has('ShiftLeft') || S.pressed.has('ShiftRight') || b(10) > 0.5)
    S.brake = !!(touchBrake || middleBrakeId >= 0 || S.pressed.has('Space') || b(0) > 0.5)
    S.angle = S.lookX * 2.31 - a(2) * 2.26
    S.elevation = S.lookY * 0.89 - a(3) * 0.83
    if (S.stunt && !prevStunt) rumble(0.35, 0.15, 180)
    else if (S.brake && !prevBrake) rumble(0.25, 0.25, 120)
    prevStunt = !!S.stunt
    prevBrake = !!S.brake
    S.pendingThrottle = throttlePending
    syncSliderThumb()
    return S
  }
  function snapshotCommand() {
    const snap = {
      roll: S.roll, pitch: S.pitch, yaw: S.yaw, power: S.power,
      throttle: throttlePending == null ? undefined : throttlePending,
      throttleAbsolute: S.throttle,
      brake: S.brake, stunt: S.stunt, lift: S.lift, strafe: S.strafe,
      lookX: S.lookX, lookY: S.lookY, angle: S.angle, elevation: S.elevation,
    }
    throttlePending = null
    S.pendingThrottle = null
    return snap
  }
  function sampleCommand() {
    compute()
    lastExternalAt = Date.now()
    return snapshotCommand()
  }

  // Fallback-only menu/flight transitions (disabled once Rust replaces us).
  function syncSynthMenu() {
    api.setKind(synthKind())
    renderMenu(syntheticRead())
  }
  function handleFallback(name) {
    if (!isFallback()) return
    try {
      const homeEl = $id('home')
      const flightEl = $id('flight')
      const homeVisible = !!homeEl && !homeEl.hidden
      const showFlight = () => {
        SYNTH.state = 'flying'
        if (homeEl) homeEl.hidden = true
        if (flightEl) flightEl.hidden = false
        api.setActive(true)
      }
      const showHome = () => {
        SYNTH.state = 'home'
        if (flightEl) flightEl.hidden = true
        if (homeEl) homeEl.hidden = false
        api.setActive(null)
        clearInput()
        syncSynthMenu()
      }
      switch (name) {
        case 'craftNext':
        case 'right':
          if (homeVisible) { SYNTH.craft = cyc(SYNTH.craft + 1, CRAFTS.length); syncSynthMenu() }
          break
        case 'craftPrev':
        case 'left':
          if (homeVisible) { SYNTH.craft = cyc(SYNTH.craft - 1, CRAFTS.length); syncSynthMenu() }
          break
        case 'modeNext':
        case 'down':
          if (homeVisible) { SYNTH.slot = cyc(SYNTH.slot + 1, MODE_KEYS.length); syncSynthMenu() }
          break
        case 'modePrev':
        case 'up':
        case 'padUp':
          if (homeVisible) { SYNTH.slot = cyc(SYNTH.slot - 1, MODE_KEYS.length); syncSynthMenu() }
          break
        case 'fieldNext':
          if (homeVisible) { SYNTH.field = cyc(SYNTH.field + 1, FIELD_NAMES.length); syncSynthMenu() }
          break
        case 'fieldPrev':
          if (homeVisible) { SYNTH.field = cyc(SYNTH.field - 1, FIELD_NAMES.length); syncSynthMenu() }
          break
        case 'fly':
        case 'enter':
        case 'space':
          if (homeVisible) showFlight()
          break
        case 'home':
          if (!homeVisible) showHome()
          break
      }
    } catch {}
  }
  function pushEvent(name) {
    if (!name || typeof name !== 'string') return
    if (name === 'steer') setSteering(!S.steering)
    S.events.push(name)
    if (S.events.length > 256) S.events.splice(0, S.events.length - 256)
    const apiRef = window.__skyflyInput
    try {
      if (apiRef && typeof apiRef.onAction === 'function') apiRef.onAction(name)
    } catch (e) {
      try { console.error(e) } catch {}
    }
    try {
      if (name === 'stabilizer' && apiRef && typeof apiRef.onStabilizer === 'function') apiRef.onStabilizer()
    } catch (e) {
      try { console.error(e) } catch {}
    }
    handleFallback(name)
  }

  const api = {
    state: S,
    events: S.events,
    command: sampleCommand,
    sample: sampleCommand,
    poll: pollGamepad,
    takeEvents() {
      const out = S.events.slice()
      S.events.length = 0
      return out
    },
    clearEvents() { S.events.length = 0 },
    pushEvent,
    setSteering: (v) => setSteering(!!v),
    setKind: (kind) => {
      if (['prop', 'jet', 'suit'].includes(kind)) S.kind = kind
      syncKindUI()
    },
    setInvert: (v) => { S.invert = !!v },
    setActive: (v) => { S.active = v == null ? null : !!v },
    isActive,
    isPressed: (code) => S.pressed.has(code),
    clear: clearInput,
    onAction: null,
    onStabilizer: null,
    getThrottle: null,
  }
  Object.defineProperties(api, {
    steering: { enumerable: true, get: () => S.steering, set: (v) => setSteering(!!v) },
    touch: { enumerable: true, get: () => S.touch },
    kind: { enumerable: true, get: () => S.kind, set: (v) => api.setKind(v) },
    invert: { enumerable: true, get: () => S.invert, set: (v) => { S.invert = !!v } },
  })
  window.__skyflyInput = api

  // ---- Keyboard ------------------------------------------------------------
  const FLIGHT_KEYS = [
    'Space', 'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp',
    'KeyW', 'KeyS', 'KeyD', 'KeyA', 'KeyQ', 'KeyE', 'KeyF', 'KeyX',
    'ShiftLeft', 'ShiftRight',
  ]
  const KEY_EVENTS = {
    Escape: 'back', KeyP: 'pause', Enter: 'enter', Space: 'space', KeyC: 'camera',
    KeyH: 'hud', KeyR: 'reset', KeyM: 'map', KeyV: 'sound', KeyT: 'steer',
    Slash: 'controls', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up',
    ArrowDown: 'down', KeyL: 'light', KeyB: 'retry', KeyZ: 'stabilizer',
  }
  on(window, 'keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const key = e.code
    if (key === 'Tab') return
    try {
      if (typeof HTMLButtonElement !== 'undefined' && e.target instanceof HTMLButtonElement &&
          (key === 'Enter' || key === 'Space')) return
    } catch {}
    if (isActive() && FLIGHT_KEYS.includes(key)) {
      e.preventDefault()
      if (key === 'KeyF' && S.kind !== 'suit') setPendingThrottle(1)
      if (S.steering && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyA', 'KeyD'].includes(key))
        pushEvent('steer')
      S.pressed.add(key)
    }
    if (!e.repeat) {
      const evName = KEY_EVENTS[key]
      if (evName) {
        e.preventDefault()
        pushEvent(evName)
      }
    }
  })
  on(window, 'keyup', (e) => S.pressed.delete(e.code))
  on(window, 'blur', () => { stopRumble(); clearInput() })
  on(window, 'gamepaddisconnected', () => stopRumble())

  // ---- Pointer: world / stick / slider / brake / stunt / stab -------------
  const worldEl = $id('world')
  on(worldEl, 'contextmenu', (e) => e.preventDefault())
  on(worldEl, 'wheel', (e) => {
    if (!isActive() || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    if (S.kind === 'suit') {
      liftNudge = clamp1(liftNudge - Math.sign(e.deltaY) * 0.25)
      return
    }
    const units = e.deltaMode === 0 ? 100 : e.deltaMode === 1 ? 3 : 1
    setPendingThrottle(clamp((throttlePending ?? getThrottleFallback()) - clamp(e.deltaY / units, -1, 1) * 0.05))
  }, { passive: false })

  const startPtr = (e, mode) => {
    if (!isActive()) return
    const el = e.currentTarget
    e.preventDefault()
    try { el.setPointerCapture(e.pointerId) } catch {}
    if (e.pointerType === 'touch') {
      S.touch = true
      document.body.classList.add('touch')
      if (S.steering) pushEvent('steer')
    } else if (e.pointerType === 'mouse' && mode === 'world') {
      S.touch = false
      document.body.classList.remove('touch')
      if (e.button === 1) {
        middleBrakeId = e.pointerId
        return
      }
    }
    if (mode === 'world' && e.pointerType === 'mouse' && e.button === 0 && !e.shiftKey) {
      clickX = e.clientX
      clickY = e.clientY
      clickId = e.pointerId
      if (S.steering) return
    }
    const rect = el.getBoundingClientRect()
    if (mode === 'world' && (e.button === 2 || e.shiftKey || e.pointerType === 'touch')) {
      look = {
        id: e.pointerId, x: e.clientX, y: e.clientY,
        r: Math.max(125, innerWidth * 0.28), touch: e.pointerType === 'touch',
      }
    } else if (mode === 'stab') {
      pushEvent('stabilizer')
      return
    } else if (mode === 'brake') {
      touchBrake = true
      el.classList.add('on')
    } else if (mode === 'stunt') {
      touchStunt = true
      el.classList.add('on')
    } else if (mode === 'slider') {
      powerId = e.pointerId
      el.classList.add('grab')
    } else if (!drag) {
      const fixed = mode === 'stick'
      const radius = fixed ? rect.width * 0.33 : 80
      drag = {
        id: e.pointerId,
        x: fixed ? rect.x + rect.width / 2 : e.clientX,
        y: fixed ? rect.y + rect.height / 2 : e.clientY,
        r: radius,
        touch: fixed,
      }
      const m = $id('mouse')
      if (m) {
        m.hidden = fixed
        m.style.left = drag.x + 'px'
        m.style.top = drag.y + 'px'
      }
      if (fixed) el.classList.add('grab')
    }
    movePtr(e)
  }
  const movePtr = (e) => {
    if (!isActive()) return
    if (clickId === e.pointerId && Math.hypot(e.clientX - clickX, e.clientY - clickY) > 5) clickId = -1
    if (S.steering && e.pointerType === 'mouse' && !look) flyMouse(e.clientX, e.clientY)
    if (drag && drag.id === e.pointerId) {
      const dx = e.clientX - drag.x,
        dy = drag.y - e.clientY
      const r = Math.max(drag.r, Math.hypot(dx, dy))
      mouseX = dx / r
      mouseY = dy / r
      const host = drag.touch ? $id('stick') : $id('mouse')
      const inn = host && host.querySelector(drag.touch ? 'b' : 'i')
      if (inn) inn.style.transform = 'translate(' + mouseX * drag.r + 'px,' + -mouseY * drag.r + 'px)'
    }
    if (look && look.id === e.pointerId) {
      S.lookX = clamp1((e.clientX - look.x) / look.r)
      S.lookY = clamp1((e.clientY - look.y) / look.r)
    }
    if (powerId === e.pointerId) {
      const slider = $id('slider')
      if (!slider) return
      const r = slider.getBoundingClientRect()
      if (S.kind === 'suit') liftTouch = clamp((r.bottom - 15 - e.clientY) / (r.height - 30)) * 2 - 1
      else setPendingThrottle(clamp((r.bottom - 15 - e.clientY) / (r.height - 30)))
    }
  }
  const endPtr = (e) => {
    if (middleBrakeId === e.pointerId) middleBrakeId = -1
    if (drag && drag.id === e.pointerId) clearStick()
    if (clickId === e.pointerId) {
      clickId = -1
      if (isActive() && e.type === 'pointerup') pushEvent('steer')
    }
    if (look && look.id === e.pointerId) {
      look = undefined
      S.lookX = S.lookY = 0
    }
    if (powerId === e.pointerId) {
      powerId = -1
      const slider = $id('slider')
      if (slider) slider.classList.remove('grab')
      liftTouch = 0
    }
    const cur = e.currentTarget
    if (cur && cur === $id('brake')) {
      touchBrake = false
      cur.classList.remove('on')
    }
    if (cur && cur === $id('stunt')) {
      touchStunt = false
      cur.classList.remove('on')
    }
  }
  on(worldEl, 'pointerleave', () => {
    if (S.steering) flyMouse(innerWidth / 2, innerHeight / 2)
  })
  for (const name of ['world', 'stick', 'slider', 'brake', 'stunt', 'stab']) {
    const el = $id(name)
    if (!el) continue
    on(el, 'pointerdown', (e) => startPtr(e, name))
    on(el, 'pointermove', movePtr)
    for (const evt of ['pointerup', 'pointercancel', 'lostpointercapture']) on(el, evt, endPtr)
    on(el, 'contextmenu', (e) => e.preventDefault())
  }

  // Delegated [data-action] clicks -> event queue (Rust consumes once;
  // do not also attach Rust listeners to the same buttons).
  on(document, 'click', (e) => {
    try {
      const t = e.target
      const b = t && typeof t.closest === 'function' ? t.closest('[data-action]') : null
      if (!b) return
      const action = b.getAttribute('data-action')
      if (action) pushEvent(action)
    } catch {}
  })

  // ---- Boot: initial kind UI, menu render, rAF state loop ------------------
  syncKindUI()
  if (isFallback()) syncSynthMenu()
  else renderMenu()
  wasActive = isActive()
  const tick = () => {
    if (Date.now() - lastExternalAt > 16) compute()
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})()
