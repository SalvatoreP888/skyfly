import { type Mode, CRAFT, type Flyer } from '../simulation/flight'
import { Camera, Vector3 } from 'three'
import { World, wrap, strips } from '../simulation/world'
import { Course, stamp, GATES } from '../simulation/course'
import { DEG, clamp, smooth, wrapAngle } from '../simulation/math'
import { Chart } from './chart'
import { icon } from './icons'
import { $, key, modes, suitedModes } from './layout'

const point = new Vector3()
function text(id: string, v: string) {
  const el = $(id)
  if (el.textContent !== v) el.textContent = v
}
function code(n: number) {
  return String(Math.round(n + 360) % 360 || 360).padStart(3, '0')
}
function speed(v: number, metric: boolean) {
  return Math.round(v * (metric ? 3.6 : 1.94384))
}
const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
function headingTape(c: CanvasRenderingContext2D, angle: number) {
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
      const mark = d % 45 === 0 ? dirs[((d + 360) % 360) / 45] : code(d)
      c.fillText(mark, x, 34)
    }
    c.fillRect(x - 1.5, 48, 3, d % 15 === 0 ? 23 : 11)
  }
  c.restore()
}

export class HUD {
  chart: Chart
  tape = $<HTMLCanvasElement>('tape').getContext('2d')!
  metric = false
  notice = ''
  until = 0
  nextMap = 0
  nextTape = 0
  nextStats = 0
  lastHint = ''
  lastNotice = ''
  arrowA = 0
  lift = 0 // live vertical demand (−1..1) driving the touch ALT slider thumb
  constructor(w: World) {
    this.chart = new Chart(w)
  }
  menu(mode: Mode, craft: number, field: number, best: number, touch: boolean) {
    const p = CRAFT[craft]
    const suit = p.kind === 'suit'
    document.body.classList.toggle('suit', suit)
    $('craftSymbol').innerHTML = icon(suit ? 'suit' : 'plane')
    $('modeSymbol').innerHTML = icon(mode)
    $('fieldSymbol').innerHTML = icon('pin')
    $('craftName').textContent = p.name
    $('modeName').textContent = suit ? suitedModes[mode] : modes[mode]
    $('fieldPicker').hidden = !['takeoff', 'approach'].includes(mode)
    $('fieldName').textContent = strips[field].name
    for (const id of ['craftName', 'modeName', 'fieldName']) {
      const el = $(id)
      el.classList.remove('pop')
      void el.offsetWidth
      el.classList.add('pop')
    }
    if (suit) {
      $('description').textContent =
        mode === 'free'
          ? p.blurb + ' · Start airborne'
          : mode === 'course'
            ? GATES.length + ' gates · ' + (best ? 'Best ' + stamp(best) : 'Beat the clock')
            : mode === 'takeoff'
              ? touch
                ? 'Slide ALT up to lift off.'
                : 'Hold F to lift off.'
              : 'Hover down to the pad and land.'
    } else {
      const cruise = speed(p.cruise, this.metric) + (this.metric ? ' km/h' : ' kt')
      $('description').textContent =
        mode === 'free'
          ? p.type + ' · ' + cruise + ' cruise · Start airborne'
          : mode === 'course'
            ? GATES.length + ' gates · ' + (best ? 'Best ' + stamp(best) : 'Beat the clock')
            : mode === 'takeoff'
              ? touch
                ? 'Slide THR up to take off.'
                : 'Press F for takeoff power.'
              : 'Line up, touch down and brake.'
    }
  }
  reset() {
    this.notice = ''
    this.until = this.nextMap = this.nextTape = this.nextStats = 0
    $('notice').hidden = true
    $('bearing').hidden = true
    $('glidepoint').hidden = true
    $('glideHint').hidden = true
    $('glideHint').textContent = ''
    $('alt').classList.remove('sinkwarn')
    this.lastHint = ''
    this.lastNotice = ''
    $('hint').hidden = true
  }
  inform(f: Flyer, msg: string, duration = 2.25) {
    this.notice = msg
    this.until = f.time + duration
  }
  private marker(f: Flyer, c: Course, cam: Camera) {
    const el = $('bearing')
    const gate = f.mode === 'course' && !c.complete ? c.target : undefined
    const pin = gate ? null : this.chart.pin
    if (!gate && !pin) {
      el.hidden = true
      return
    }
    const x = gate?.pos.x ?? pin!.x,
      z = gate?.pos.z ?? pin!.z,
      y = gate?.pos.y ?? pin!.alt
    const dx = wrap(x - f.pos.x),
      dz = wrap(z - f.pos.z)
    const dist = Math.hypot(dx, dz),
      dir = wrapAngle(Math.atan2(dx, -dz) - f.heading)
    point.set(f.pos.x + dx, y, f.pos.z + dz).project(cam)
    const front = point.z < 1 && point.z > 0
    if (gate && front && Math.abs(point.x) < 0.69 && Math.abs(point.y) < 0.66) {
      el.hidden = true
      return
    }
    if (!gate && dist < 185) {
      el.hidden = true
      return
    }
    el.hidden = false
    const label = el.querySelector('span')!
    const distText = dist >= 1000 ? (dist / 1000).toFixed(1) + ' km' : Math.round(dist) + ' m'
    label.textContent = gate ? 'G' + (c.index + 1) + ' · ' + distText : pin!.name + ' · ' + distText
    const H = innerHeight,
      W = innerWidth
    const px = front ? (point.x * 0.5 + 0.5) * W : dir > 0 ? W : 0,
      py = front ? (0.5 - 0.5 * point.y) * H : H * 0.42
    const halfW = el.offsetWidth / 2 + 6
    el.style.left = clamp(px, halfW, W - halfW) + 'px'
    el.style.top = clamp(py, 0.254 * H, 0.72 * H) + 'px'
    const arrow = el.querySelector('i')!
    const want = front ? Math.atan2(point.x * W, point.y * H) : Math.sign(dir) * 1.6
    const delta = Math.atan2(Math.sin(want - this.arrowA), Math.cos(want - this.arrowA))
    this.arrowA += delta
    arrow.style.transform = 'rotate(' + this.arrowA + 'rad)'
  }
  update(
    f: Flyer,
    c: Course,
    cam: Camera,
    touch: boolean,
    pad: boolean,
    cockpit: boolean,
    steering: boolean,
  ) {
    const t = f.time,
      metric = this.metric,
      suit = f.plane.kind === 'suit'
    document.body.classList.toggle('suit', suit)
    if (t >= this.nextStats) {
      this.nextStats = t + 1 / 26
      text('speed', String(speed(f.speed, metric)))
      // The suit reads altitude above ground as its primary altitude; MSL sits
      // alongside it in #altMsl. Aircraft keep their MSL altimeter unchanged.
      const alt = suit ? Math.max(0, f.agl) : f.pos.y
      text('alt', Math.round(alt * (metric ? 1 : 3.28084)).toLocaleString('en-US'))
      text('spdUnit', metric ? 'KM/H' : 'KT')
      text('altUnit', metric ? 'M' : 'FT')
      const vsi = metric ? Math.round(f.vel.y * 10) / 10 : Math.round(f.vel.y * 19.685) * 10
      text('vsi', (vsi > 0 ? '+' : '') + vsi + (metric ? ' M/S' : ' FPM'))
      if (suit) {
        const s = f.suit!
        const thrust = clamp(s.thrust, 0, 1)
        text('throttle', Math.round(thrust * 100) + '%')
        $('powerFill').style.transform = 'scaleX(' + thrust + ')'
        const charge = clamp(s.charge, 0, 1)
        text('boost', Math.round(charge * 100) + '%')
        $('boostFill').style.transform = 'scaleX(' + charge + ')'
        $('suitBoost').classList.toggle('on', s.boosting)
        // Speed rush drives the visor spokes and the whole-frame warm grade;
        // quantised to 0.1 steps so the CSS animation tempo never restarts.
        const visor = $('visor')
        const rushRaw = clamp(
          (f.speed - 65) / 230 + (s.boosting && f.speed > 30 ? 0.2 : 0) + 0.15 * smooth(0.85, 1.05, s.mach),
          0,
          1,
        )
        const rush = Math.round(rushRaw * 10) / 10
        visor.style.setProperty('--rush', rush.toFixed(1))
        $('flight').style.setProperty('--rush', rush.toFixed(1))
        visor.classList.toggle('rushOn', rush > 0.06)
        visor.classList.toggle('boostOn', s.boosting)
        // Stabilizer state chip: STAB ON / OFF / RECOVER (guard righting the suit).
        const stab = s.stabilizer ? (s.stabilizerRecovering ? 'RECOVER' : 'ON') : 'OFF'
        const chip = $('stabChip')
        chip.hidden = false
        if (chip.dataset.state !== stab) {
          chip.dataset.state = stab
          chip.querySelector('b')!.textContent = stab
          chip.classList.toggle('off', stab === 'OFF')
          chip.classList.toggle('rec', stab === 'RECOVER')
          $('stab').classList.toggle('off', stab === 'OFF')
          $('stab').classList.toggle('rec', stab === 'RECOVER')
          $('stab').setAttribute('aria-pressed', String(stab !== 'OFF'))
        }
        text('gload', (s.gLoad < 0 ? '' : '+') + s.gLoad.toFixed(1) + ' G')
        text('altMsl', 'MSL ' + Math.round(f.pos.y * (metric ? 1 : 3.28084)).toLocaleString('en-US'))
        $('suitBoost').hidden = false
        $('gload').hidden = false
        $('altMsl').hidden = false
        // Best-glide chevron next to airspeed, and a sink-rate warning on the
        // altitude readout when descending fast and low.
        const glideText = s.gliding ? (f.speed < 26 ? '▲ slower' : f.speed > 58 ? '▼ faster' : '') : ''
        text('glideHint', glideText)
        $('glideHint').hidden = !glideText
        $('alt').classList.toggle('sinkwarn', f.agl < 30 && f.vel.y < -(0.5 + f.agl * 0.5))
        // Landing-point ellipse: ballistic ground point while gliding/idle.
        // Inside #instruments, so visor/hidden-HUD modes hide it with the rest.
        const glideEl = $('glidepoint')
        const showGlide = (s.gliding || s.idle) && f.speed > 15 && f.agl > 3 && f.agl < 500 && !f.ground
        if (!showGlide) {
          glideEl.hidden = true
        } else {
          let dx = 0,
            dz = 0
          if (f.vel.y < -1) {
            const t = f.agl / Math.max(1.5, -f.vel.y)
            dx = f.vel.x * t
            dz = f.vel.z * t
          } else if (Math.hypot(f.vel.x, f.vel.z) > 0.01) {
            const k = (f.agl * 2.2) / Math.hypot(f.vel.x, f.vel.z)
            dx = f.vel.x * k
            dz = f.vel.z * k
          }
          let dist = Math.hypot(dx, dz)
          if (dist < 0.01) {
            glideEl.hidden = true
          } else {
            if (dist > 1500) {
              const k = 1500 / dist
              dx *= k
              dz *= k
              dist = 1500
            }
            point.set(f.pos.x + wrap(dx), f.pos.y - f.agl, f.pos.z + wrap(dz)).project(cam)
            if (point.z < 1 && point.z > 0 && Math.abs(point.x) <= 1 && Math.abs(point.y) <= 1) {
              const size = clamp(64 - (dist / 1500) * 46, 18, 64)
              glideEl.hidden = false
              glideEl.style.left = (point.x * 0.5 + 0.5) * innerWidth + 'px'
              glideEl.style.top = (0.5 - 0.5 * point.y) * innerHeight + 'px'
              glideEl.style.width = size + 'px'
              glideEl.style.height = size + 'px'
              glideEl.style.opacity = String(
                clamp(0.95 * (1 - (dist / 1500) * 0.5) * (1 - (f.agl / 500) * 0.35), 0.25, 0.95),
              )
            } else glideEl.hidden = true
          }
        }
      } else {
        text('throttle', Math.round(f.throttle * 100) + '%' + (f.burner > 0.5 ? ' AB' : ''))
        $('powerFill').style.transform = 'scaleX(' + f.throttle + ')'
        $('suitBoost').hidden = true
        $('stabChip').hidden = true
        $('gload').hidden = true
        $('altMsl').hidden = true
        $('glidepoint').hidden = true
        text('glideHint', '')
        $('glideHint').hidden = true
        $('alt').classList.remove('sinkwarn')
      }
      $('stunt').hidden = !(f.plane.kind === 'jet' || suit)
      $('stab').hidden = !suit
      text('stunt', suit ? 'Boost' : 'Stunt')
      if (touch) {
        const el = $('slider')
        const label = el.querySelector('span')!
        if (label.textContent !== (suit ? 'ALT' : 'THR')) label.textContent = suit ? 'ALT' : 'THR'
        el.setAttribute('aria-label', suit ? 'Altitude' : 'Throttle')
        const thumb = el.querySelector('b')!
        if (suit) {
          // Spring-centred ALT slider: the thumb rides the live lift demand
          // (touch, keys, wheel nudge or triggers) and returns to centre on release.
          const lift = clamp(this.lift, -1, 1)
          const t = (1 + lift) / 2 // 0 = full sink, 1 = full climb
          thumb.style.top = 'calc(' + (1 - t) * 100 + '% + ' + (30 * t - 27) + 'px)'
          el.setAttribute('aria-valuenow', String(Math.round(100 * t)))
        } else {
          thumb.style.top = 'calc(' + (1 - f.throttle) * 100 + '% + ' + (30 * f.throttle - 27) + 'px)'
          el.setAttribute('aria-valuenow', String(Math.round(100 * f.throttle)))
        }
      }
      const obj = $('objective')
      obj.hidden = false
      if (f.mode === 'course' && !c.complete) {
        text('modeBadge', 'Channel Run')
        $('status').innerHTML =
          String(c.index + 1).padStart(2, '0') +
          ' / ' +
          GATES.length +
          '<small>' +
          stamp(c.elapsed(f)) +
          '</small>'
      } else if (this.chart.pin) {
        const pin = this.chart.pin,
          d = Math.hypot(wrap(pin.x - f.pos.x), wrap(pin.z - f.pos.z))
        text('modeBadge', pin.name)
        text('status', d < 185 ? 'Arrived' : (d / 1000).toFixed(1) + ' km')
      } else if (f.mode === 'approach' && !f.landed && f.lastTakeoff < 0) {
        const s = strips[f.field]
        text('modeBadge', s.name + ' · RWY ' + String(s.number).padStart(2, '0'))
        text(
          'status',
          Math.max(0, Math.round(f.agl * (metric ? 1 : 3.28084))) + (metric ? ' m AGL' : ' ft AGL'),
        )
      } else obj.hidden = true
      this.marker(f, c, cam)
      let message = '',
        warn = false
      if (suit) {
        // The suit never stalls and has no wings or airbrake; its warnings are
        // guard recovery, free fall, terrain, overspeed, thruster saturation and
        // ceiling. With the stabilizer off, low thrust is normal manual coasting,
        // so the assist's free-fall notice stays off.
        const s = f.suit!
        if (s.stabilizerRecovering) {
          message = 'Stabilizer recovering · Hands off'
          warn = true
        } else if (s.stabilizer && s.idle) {
          message = 'FREE FALL · CLIMB TO RECOVER'
          warn = true
        } else if (!f.ground && f.agl < 55 && f.vel.y < -6.5 && !f.world.airfield(f.pos.x, f.pos.z, 55)) {
          message = 'Pull up'
          warn = true
        } else if (s.mach > 1.05) {
          message = 'OVERSPEED · MACH ' + s.mach.toFixed(2)
          warn = true
        } else if (s.boosting) {
          message = s.mach > 0.9 ? 'SUPERSONIC DASH' : 'BOOST'
        } else if (s.saturation > 0.98) {
          message = 'THRUSTERS SATURATED'
          warn = true
        } else if (f.landed && f.ground)
          message =
            f.speed < 1
              ? 'Parked · ' +
                (metric ? f.landingRate.toFixed(1) + ' m/s' : Math.round(f.landingRate * 196.85) + ' fpm') +
                ' touchdown'
              : 'Touchdown · Hold ' +
                (touch || pad ? 'brake' : steering ? 'the brake key' : 'Space') +
                ' to stop'
        else if (f.pos.y > 4900) {
          message = 'Ceiling'
          warn = true
        } else if (t < this.until) message = this.notice
        else if (f.mode === 'course' && c.missed && !c.complete)
          message = touch
            ? 'Missed gate · Retry from pause'
            : pad
              ? 'Missed gate · Select to retry'
              : 'Missed gate · B to retry'
        else if (!f.ground && s.landing === 'ready') message = 'Landing ready · Ease down'
        else if (s.landing === 'bounce') {
          message = 'Bounce · Land softer'
          warn = true
        } else if (f.brake > 0.64) message = 'Braking'
        else if (
          s.stabilizer &&
          !f.ground &&
          Math.hypot(f.vel.x, f.vel.z) < 1.5 &&
          Math.abs(f.vel.y) < 1.5 &&
          Math.hypot(s.omegaX, s.omegaY, s.omegaZ) < 0.5
        )
          message = 'Hover hold · Assist on'
      } else if (f.highAlpha) {
        message = 'High alpha · Release to recover'
      } else if (f.stall) {
        message = 'STALL · Release pitch and add power'
        warn = true
      } else if (!f.ground && f.protection > 0) message = 'Recovering airspeed'
      else if (!f.ground && f.agl < 55 && f.vel.y < -6.5 && !f.world.airfield(f.pos.x, f.pos.z, 55)) {
        message = 'Pull up'
        warn = true
      } else if (f.landed && f.ground)
        message =
          f.speed < 1
            ? 'Parked · ' +
              (metric ? f.landingRate.toFixed(1) + ' m/s' : Math.round(f.landingRate * 196.85) + ' fpm') +
              ' touchdown'
            : 'Touchdown · Hold ' +
              (touch || pad ? 'brake' : steering ? 'the wheel button' : 'Space') +
              ' to stop'
      else if (t < this.until) message = this.notice
      else if (f.mode === 'course' && c.missed && !c.complete)
        message = touch
          ? 'Missed gate · Retry from pause'
          : pad
            ? 'Missed gate · Select to retry'
            : 'Missed gate · B to retry'
      else if (f.brake > 0.64) message = f.ground ? 'Braking' : 'Airbrake'
      if (message) {
        text('notice', message)
        $('notice').classList.toggle('danger', warn)
      }
      if (message !== this.lastNotice) {
        this.lastNotice = message
        if (message) {
          const n = $('notice')
          n.classList.remove('pop')
          void n.offsetWidth
          n.classList.add('pop')
        }
      }
      $('notice').hidden = !message
      let hint = ''
      if (suit) {
        if (steering && t >= this.until && t < this.until + 3.5)
          hint = 'Move the pointer to fly · Wheel to climb or sink'
        else if (f.mode === 'takeoff' && f.ground && t < 10 && f.speed < 3)
          hint = touch
            ? 'Slide ALT up to lift off'
            : pad
              ? 'Hold RT to lift off'
              : 'Hold ' + key('W') + ' or ' + key('F') + ' to lift off'
        else if (f.mode === 'course' && c.index === 0 && t < 8)
          hint = 'Through the first gate to start the clock'
        else if (f.mode === 'approach' && t < 8)
          hint = touch
            ? 'Slide ALT to hover · Drag stick to fly'
            : pad
              ? 'RT / LT to hover · Left stick to fly'
              : 'W / S to hover · Arrows to fly'
        else if (f.mode === 'free' && t < 7.5 && !cockpit)
          hint = touch
            ? 'Drag stick to fly · Slide ALT to climb or sink'
            : pad
              ? 'Stick to fly · RT / LT to climb or sink'
              : '↑ ↓ fly · ← → strafe · W / S climb or sink · Shift boost'
      } else if (steering && t >= this.until && t < this.until + 3.5)
        hint = 'Move left or right to turn · Wheel for power'
      else if (steering && !f.ground) hint = ''
      else if (f.ground && !f.landed && f.throttle < 0.6 && f.speed < 3) {
        hint = touch
          ? 'Slide THR up for takeoff'
          : pad
            ? 'Hold RT for takeoff'
            : steering
              ? 'Scroll up to full power for takeoff'
              : 'Press ' + key('F') + ' for takeoff power'
      } else if (f.mode === 'course' && c.index === 0 && t < 8)
        hint = 'Through the first gate to start the clock'
      else if (f.mode === 'approach' && t < 8) hint = 'Hold the glide. Brake after touchdown.'
      else if (f.mode === 'free' && t < 7.5 && !cockpit) {
        hint = touch
          ? 'Drag the left stick to steer'
          : pad
            ? 'Stick to steer · Triggers for power'
            : '<span>' +
              icon('steer') +
              'Click to steer</span><span>' +
              key('↑') +
              key('←') +
              key('↓') +
              key('→') +
              'Fly</span><span>' +
              key('W') +
              key('S') +
              'Power</span>'
      }
      if (hint !== this.lastHint) {
        const hEl = $('hint')
        hEl.innerHTML = hint
        hEl.hidden = !hint
        this.lastHint = hint
        if (hint) {
          hEl.classList.remove('pop')
          void hEl.offsetWidth
          hEl.classList.add('pop')
        }
      }
    }
    if (t >= this.nextTape) {
      this.nextTape = t + 1 / 35
      const angle = f.heading / DEG
      text('heading', code(angle) + '°')
      headingTape(this.tape, angle)
    }
    if (!touch && !cockpit && t >= this.nextMap) {
      this.nextMap = t + 0.085
      this.chart.small(f, c)
    }
  }
}
