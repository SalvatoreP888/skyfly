import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TapBuffer } from '../../game/ui/taps'

test('a press between frames reaches physics for its measured duration, at least once', () => {
  const taps = new TapBuffer()
  taps.begin('KeyD', 101)
  taps.end('KeyD', 134)
  taps.begin('ArrowUp', 135)
  taps.end('ArrowUp', 135)
  for (let i = 0; i < 10; i++) {
    assert.equal(taps.has('KeyD'), i < 4)
    assert.equal(taps.has('ArrowUp'), i === 0)
    taps.sampled(10 - i)
  }
})

test('a sampled hold, touch cancellation, pause or blur never replays a press', () => {
  const taps = new TapBuffer()
  taps.begin('KeyW', 0)
  taps.sampled(1)
  assert.equal(taps.end('KeyW', 55), false)
  assert.equal(taps.has('KeyW'), false)
  taps.begin('stick', 55)
  assert.equal(taps.end('stick'), false)
  assert.equal(taps.has('stick'), false)
  taps.begin('boost', 58)
  taps.end('boost', 104)
  taps.begin('bank', 110)
  taps.clear()
  assert.equal(taps.end('bank', 122), false)
  assert.equal(taps.has('boost'), false)
})

test('a late frame cannot leave a released button on in the next frame', () => {
  const taps = new TapBuffer()
  taps.begin('rise', 1)
  taps.end('rise', 501)
  taps.sampled(2)
  assert.ok(taps.has('rise'))
  taps.sampled(1)
  assert.ok(!taps.has('rise'))
})
