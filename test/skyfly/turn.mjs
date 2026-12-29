// Paired captures use the same steering timeline. Both sides start in
// their own tab at the same age. Neither reaches into the controller.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const handling = ['momentum', 'acro']
const pressure = ['full', 'partial']
export const turnModes = [...handling, ...pressure]

export function recordComparison(script, movie, clip) {
  const modes = clip === 'throttle' ? pressure : handling
  const destination = 'verification/Skyfly-' + clip
  const run = (command, ...args) => {
    const output = spawnSync(command, args, { stdio: 'inherit' })
    assert.equal(output.status, 0, output.error?.message ?? command + ' failed')
  }
  for (const mode of modes) run(process.execPath, script, 'turn-' + mode, ...(movie ? [] : ['sample']))
  const [a, b] = modes.map((mode) => 'verification/track-' + mode + (movie ? '' : '-sample'))
  const [left, right] = [a, b].map((dir) => JSON.parse(readFileSync(dir + '/positions.json', 'utf8')))
  assert.equal(left.length, right.length)
  assert.equal(left.length, 162)
  for (const [i, frame] of left.entries()) {
    assert.equal(frame.age, right[i].age)
    assert.ok(Math.abs(frame.heading - right[i].heading) < 0.002)
  }
  const p = left[117].p,
    q = right[117].p
  const separation = Math.hypot(p[0] - q[0], p[2] - q[2])
  assert.ok(Math.abs(separation - (clip === 'throttle' ? 105.36 : 136.87)) < 0.1)
  console.log('Horizontal separation after 590 ticks', separation, 'm')
  // For the throttle comparison, show the bank while both pilots are
  // still at the same altitude. The Acro comparison shows the later fall.
  const still = clip === 'throttle' ? '/00081.jpg' : '/00117.jpg'
  run(
    'ffmpeg',
    '-v',
    'error',
    '-y',
    '-i',
    a + still,
    '-i',
    b + still,
    '-filter_complex',
    'hstack=inputs=2',
    '-q:v',
    '2',
    '-frames:v',
    '1',
    destination + '.jpg',
  )
  if (!movie) return
  run(
    'ffmpeg',
    '-v',
    'error',
    '-y',
    ...[a, b].flatMap((dir) => ['-framerate', '24', '-i', dir + '/%05d.jpg']),
    ...[a, b].flatMap((dir) => ['-f', 'f32le', '-ar', '48000', '-ac', '1', '-i', dir + '/mix.f32']),
    '-filter_complex',
    '[0:v][1:v]hstack=inputs=2,format=yuv420p[v];[2:a][3:a]join=inputs=2:channel_layout=stereo,loudnorm=I=-17:TP=-2:LRA=10[a]',
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    String(left.length / 24),
    '-c:v',
    'libx264',
    '-crf',
    '17',
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    destination + '.mp4',
  )
}

export async function captureTurn({ mode, page, button, down, up, fly, track }) {
  const acro = mode === 'acro'
  const partial = mode === 'partial'
  const comparePower = pressure.includes(mode)
  const color = acro || partial ? '#83f2ff' : '#ff9a59'
  if (acro) {
    await button('styles')
    await button('choose-acro')
  }
  await button('start')
  await page.addStyleTag({
    content: `
#hud > :not(#vector):not(#aim),#cinema {display:none!important}
#compare {position:fixed;inset:0;pointer-events:none;
background:linear-gradient(#021022af, transparent 22%, transparent 64%,#031121e8);
border-right: 1px solid #071621; color:#f5fbff; --ink:${color};font:500 21px Outfit;text-shadow:0 2px 6px #031323b8}
#compare header { display:flex;align-items:center;justify-content:space-between;margin:29px 34px; }
#compare h3 {margin:0;padding-left:15px;font:italic 700 42px/36px 'Barlow Condensed';letter-spacing:.045em;text-transform:uppercase;border-left:4px solid var(--ink)}
#compare header aside {display:flex;align-items:center;font-weight:600;gap:9px}
#compare header kbd {display:inline-flex;justify-content:center;align-items:center;min-width:32px;width:32px;height:32px;margin:0;color:white;border-radius:5px; background:#071522a8;border:1.3px solid #e3e9f686;font:500 19px 'IBM Plex Mono';}
#compare section {position:absolute;bottom:36px;left:35px;display:flex;align-items:flex-end;gap:25px}
#compare section div {display:flex;flex-direction:column;align-items:flex-start;line-height:1}
#compare section small {color:#e7f0f9;font:500 14px 'IBM Plex Mono'; letter-spacing:.11em; text-transform:uppercase}
#compare section b {font:italic 700 53px/55px 'Barlow Condensed';letter-spacing:.018em}
#compare section em {display:block;background:#9abac677;height:64px;width:1px;margin-bottom:2px}
#compare .track {position:absolute;inset:auto 32px 33px auto;background:#061323c9;width:164px;height:174px;border:1px solid #e4f0ff38;border-radius:6px;overflow:hidden}
#compare .track svg {height:100%;width:100%}
#compare .track span {color:var(--ink);position:absolute;right:10px;bottom:10px;font:500 12px 'IBM Plex Mono';letter-spacing:0.08em}
`,
  })
  await page.evaluate(
    ({ mode, color, comparePower, partial }) => {
      document.body.insertAdjacentHTML(
        'beforeend',
        `<div id="compare"><header><h3>${comparePower ? 'Momentum' : mode}</h3><aside></aside></header><section><div><b id="actualSpeed"></b><small>KM/H</small></div><em></em><div><b id="height"></b><small>M ALT</small></div></section><div class="track"><svg viewBox="0 0 164 174"><defs><pattern id="sq" width="25" height="25" patternUnits="userSpaceOnUse"><path d="M25 0H0V25" fill="none" stroke="#cde9fe29" stroke-width=".95"/></pattern></defs><rect width="164" height="174" fill="url(#sq)"/><circle cx="31" cy="154" r="4" fill="white"/><path id="path" stroke="${color}" stroke-width="3.25" fill="none" stroke-linecap="round"/><g id="route"><circle r="6" fill="#071622" stroke="${color}" stroke-width="2"/><path d="M0 -9L-5 -15L0 -13L5 -15Z" fill="white" transform="rotate(180 0 -12)"/></g></svg><span>TOP VIEW</span></div></div>`,
      )
      let line = 'M31 154'
      window.updateTrack = (r, frame) => {
        const x = 31 + (r.p[0] + 21) * 0.5,
          y = 154 + (r.p[2] - 930) * 0.5
        line += 'L' + x.toFixed(2) + ' ' + y.toFixed(2)
        document.querySelector('#compare #path').setAttribute('d', line)
        document
          .querySelector('#compare #route')
          .setAttribute(
            'transform',
            'translate(' + x + ' ' + y + ') rotate(' + (r.heading * 180) / Math.PI + ')',
          )
        document.querySelector('#compare #actualSpeed').textContent = Math.round(r.speed * 3.6)
        document.querySelector('#compare #height').textContent = Math.round(r.altitude)
        const tag = document.querySelector('#compare aside')
        if (frame === 0) tag.innerHTML = '<kbd>W</kbd> Low launch'
        if (frame === 42) {
          tag.innerHTML = '<kbd>W</kbd><kbd>→</kbd> Turn right'
          if (comparePower)
            document.querySelector('#compare h3').textContent = partial ? '20% thrust' : '100% thrust'
        }
        if (frame === 64) tag.innerHTML = '<kbd>W</kbd> Hold thrust'
        if (frame === 124) {
          tag.innerHTML = '<kbd>B</kbd> Brake'
          if (comparePower) document.querySelector('#compare h3').textContent = 'Momentum'
        }
      }
    },
    { mode, color, comparePower, partial },
  )
  await down('w')
  await fly(42)
  if (partial) for (let i = 0; i < 8; i++) await page.keyboard.press('-')
  await down('ArrowRight')
  await fly(22)
  await up('ArrowRight')
  await fly(60)
  assert.ok(track.every((r) => r.phase === 'fly' && r.handling === (acro ? 'acro' : 'momentum')))
  const along = -track.at(-1).v[2]
  assert.ok(acro ? along > 50 : partial ? along > 8 && along < 9 : Math.abs(along) < 2)
  await up('w')
  await down('b')
  await fly(38)
  await up('b')
  assert.ok(track.at(-1).speed < 0.1)
}
