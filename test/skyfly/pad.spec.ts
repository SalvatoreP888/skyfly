import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Controller, Pad, Stick } from '../../game/ui/pad'

test('stick travel is continuous outside a radial dead zone and caps diagonal thrust', () => {
  const stick = new Stick()
  stick.read(0.1, -0.1)
  assert.equal(stick.x, 0)
  assert.equal(stick.y, 0)
  let previous = 0
  for (let i = 15; i <= 100; i++) {
    stick.read(i / 100, 0)
    assert.ok(stick.x > previous && stick.x <= i / 100)
    previous = stick.x
  }
  assert.equal(stick.x, 1)
  stick.read(1, -1)
  assert.ok(Math.abs(Math.hypot(stick.x, stick.y) - 1) < 1e-8)
  assert.equal(stick.x, -stick.y)
})

test('a held button cannot trigger another action on launch, resume or a catch-up frame', () => {
  const pad = new Controller()
  const buttons = Array.from({ length: 17 }, () => ({ value: 0, pressed: false, touched: false }))
  const axes = [0, -1, Number.NaN, -0.6]
  const device = { index: 0, buttons, axes }
  buttons[Pad.A].pressed = true
  buttons[Pad.climb].value = 0.54
  pad.read(device)
  assert.ok(pad.pressed(Pad.A) && pad.held(Pad.A))
  assert.equal(pad.move.y, 1)
  assert.equal(pad.aim.x, 0)
  assert.ok(pad.aim.y > 0.24 && pad.aim.y < 0.46)
  assert.ok(Math.abs(pad.lift - 0.5) < 1e-6)
  pad.block()
  pad.read(device)
  assert.ok(!pad.pressed(Pad.A) && !pad.held(Pad.A))
  buttons[Pad.A].pressed = false
  pad.read(device)
  buttons[Pad.A].pressed = true
  pad.read(device)
  assert.ok(pad.pressed(Pad.A) && pad.held(Pad.A))
  pad.read(device)
  assert.ok(!pad.pressed(Pad.A) && pad.held(Pad.A))
  pad.read()
  assert.ok(!pad.active && pad.index === -1)
  assert.equal(pad.move.y, 0)
  assert.equal(pad.lift, 0)
})
