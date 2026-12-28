import { type Mode, FLEET, type Flyer } from '../simulation/flight'
import { Camera, Vector3 } from 'three'
import { World, wrap, strips } from '../simulation/world'
import { Course, stamp, GATES } from '../simulation/course'
import { DEG, clamp, wrapAngle } from '../simulation/math'
import { Chart } from './chart'
import { icon } from './icons'
import { $, key, modes } from './layout'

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
  constructor(w: World) {
    this.chart = new Chart(w)
  }
  menu(mode: Mode, craft: number, field: number, best: number, touch: boolean) {
    const p = FLEET[craft]
    $('craftSymbol').innerHTML = icon('plane')
    $('modeSymbol').innerHTML = icon(mode)
    $('fieldSymbol').innerHTML = icon('pin')
    $('craftName').textContent = p.name
    $('modeName').textContent = modes[mode]
    $('fieldPicker').hidden = !['takeoff', 'approach'].includes(mode)
    $('fieldName').textContent = strips[field].name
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
  reset() {
    this.notice = ''
    this.until = this.nextMap = this.nextTape = this.nextStats = 0
    $('notice').hidden = true
    $('bearing').hidden = true
    this.lastHint = ''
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
    const H = innerHeight,
      W = innerWidth
    const px = front ? (point.x * 0.5 + 0.5) * W : dir > 0 ? W : 0,
      py = front ? (0.5 - 0.5 * point.y) * H : H * 0.42
    el.style.left = clamp(px, 65, W - 65) + 'px'
    el.style.top = clamp(py, 0.254 * H, 0.72 * H) + 'px'
    const arrow = el.querySelector('i')!
    arrow.style.transform =
      'rotate(' + (front ? Math.atan2(point.x * W, point.y * H) : Math.sign(dir) * 1.6) + 'rad)'
    const label = el.querySelector('span')!
    label.textContent = dist >= 1000 ? (dist / 1000).toFixed(1) + ' km' : Math.round(dist) + ' m'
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
      metric = this.metric
    if (t >= this.nextStats) {
      this.nextStats = t + 1 / 26
      text('speed', String(speed(f.speed, metric)))
      text('alt', Math.round(f.pos.y * (metric ? 1 : 3.28084)).toLocaleString('en-US'))
      text('spdUnit', metric ? 'KM/H' : 'KT')
      text('altUnit', metric ? 'M' : 'FT')
      const vsi = metric ? Math.round(f.vel.y * 10) / 10 : Math.round(f.vel.y * 19.685) * 10
      text('vsi', (vsi > 0 ? '+' : '') + vsi + (metric ? ' M/S' : ' FPM'))
      text('throttle', Math.round(f.throttle * 100) + '%' + (f.burner > 0.5 ? ' AB' : ''))
      $('powerFill').style.transform = 'scaleX(' + f.throttle + ')'
      $('stunt').hidden = f.plane.kind !== 'jet'
      if (touch) {
        const el = $('slider')
        el.querySelector('b')!.style.top =
          'calc(' + (1 - f.throttle) * 100 + '% + ' + (30 * f.throttle - 27) + 'px)'
        el.setAttribute('aria-valuenow', String(Math.round(100 * f.throttle)))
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
      if (f.highAlpha) {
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
      $('notice').hidden = !message
      let hint = ''
      if (steering && t >= this.until && t < this.until + 3.5)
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
        $('hint').innerHTML = hint
        $('hint').hidden = !hint
        this.lastHint = hint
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
