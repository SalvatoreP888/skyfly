import assert from 'node:assert/strict'

// A single live run per pilot. Each alternate camera follows that run
// in the in-game replay, under the replay clock, with no edits to poses.
export async function captureWeight({ page, button, key, down, up, fly, track, fps }) {
  await page.addStyleTag({
    content: `
      #hint,#keys,#reminder {display:none!important}
      #slate { position:fixed;right:var(--right);bottom:var(--bottom);text-align:right;pointer-events:none;
        text-shadow:0 2px 7px #04080f,0 0 16px #071321; color:#fff; }
      #slate strong {font:italic 700 clamp(29px,3.4vw,56px)/1 var(--display);letter-spacing:.035em}
      #slate div {display:flex;justify-content:flex-end;align-items:center;gap:.54em; margin-top:7px;
        text-transform:uppercase; letter-spacing:.1em; font:500 clamp(11px,1.08vw,20px) var(--mono)}
      #slate i {font-style:normal; background:#081422d4; line-height:1.74; min-width:1.85em; text-align:center;
        border:1px solid #ceebff70; border-radius:4px; padding:0 .22em}
      #slate span {border-right:3px solid var(--pilot);padding-right:11px;margin-right:4px}
    `,
  })
  const label = (pilot, action, keys = []) =>
    page.evaluate(
      ([pilot, action, keys]) => {
        let tag = document.getElementById('slate')
        if (!tag) {
          tag = document.body.appendChild(document.createElement('div'))
          tag.id = 'slate'
        }
        tag.replaceChildren()
        tag.style.setProperty('--pilot', pilot === 'dhor' ? '#7deefe' : '#ff884e')
        tag.appendChild(document.createElement('strong')).textContent = pilot.toUpperCase()
        const line = tag.appendChild(document.createElement('div'))
        line.appendChild(document.createElement('span')).textContent = action
        for (const name of keys) line.appendChild(document.createElement('i')).textContent = name
      },
      [pilot, action, keys],
    )
  const read = () => page.evaluate(() => skyfly.read())
  for (const pilot of ['atlas', 'dhor']) {
    const hammer = pilot === 'dhor'
    if (hammer) {
      await key('Escape')
      await button('home')
      await button('dhor')
    }
    for (let i = 0; i < 3; i++) await button('next')
    await button('start')
    await down('w')
    // Accelerate into the first shot.
    const entry = await page.evaluate(() => skyfly.advance(1.8, false))
    assert.equal(entry.pilot, pilot)
    assert.equal(entry.handling, 'momentum')
    assert.ok(entry.speed > 44)
    const began = track.length
    const drive = async (count, ...keys) => {
      await label(pilot, 'Momentum', keys)
      await fly(count)
    }
    await drive(14, 'W')
    await down('d')
    await drive(10, 'W', 'D')
    await up('d')
    await down('a')
    await drive(15, 'W', 'A')
    await up('a')
    await drive(8, 'W')
    if (!hammer) {
      await down('ArrowRight')
      await drive(11, 'W', '→')
      await up('ArrowRight', 'w')
      await down('b')
      await drive(18, 'B')
      await up('b')
      assert.ok(track.at(-1).speed < 3)
    } else {
      await down('d')
      await up('w')
      await drive(8, 'D')
      await up('d')
      await down('w', 'ArrowRight')
      await drive(14, 'W', '→')
      await up('ArrowRight')
      await drive(12, 'W')
      await up('w')
    }
    const live = track.at(-1)
    const count = track.length - began
    assert.ok(track.slice(began).every((r) => r.phase === 'fly' && r.handling === 'momentum'))
    const replay = async (first, frames, speed, start, end) => {
      await key('j')
      const state = await read()
      assert.ok(state.replay)
      const at = state.replay.duration - (count - first) / fps
      assert.ok(at > 0 && frames * speed <= count - first)
      await page.evaluate((at) => skyfly.view.seek(at), at)
      for (let i = 0; i < 3 && (await read()).replay.rate !== speed; i++) await button('rate')
      assert.equal((await read()).replay.rate, speed)
      await button('playback')
      await key('h')
      await label(pilot, 'Replay', [speed + '×'])
      await fly(frames, async (index, total) => {
        const t = index / (total - 1)
        await page.evaluate(
          ([yaw, pitch, range]) => {
            Object.assign(skyfly.view.orbit, { directed: false, yaw, pitch, range })
          },
          start.map((v, i) => v + (end[i] - v) * t),
        )
      })
      const frame = track.at(-1)
      assert.equal(frame.replay.auto, false)
      assert.ok(Math.abs(frame.replay.position - (at + (frames * speed) / fps)) < 0.02)
      assert.deepEqual(frame.p, live.p)
      assert.equal(frame.age, live.age)
      await key('j')
    }
    if (hammer) {
      await replay(11, 126, 0.25, [0.19, 1.34, 4.76], [-0.09, 1.45, 4.62])
      await replay(44, 68, 0.5, [2.67, -0.27, 4.39], [1.07, 0.16, 3.95])
    } else {
      await replay(10, 76, 0.5, [0.25, 1.15, 3.22], [-0.91, 0.58, 3.15])
      await replay(53, 74, 0.25, [1.11, 0.29, 3.17], [1.94, 0.19, 3.12])
    }
  }
}
