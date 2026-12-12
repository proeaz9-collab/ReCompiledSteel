import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitingOnGame } from './live.mjs'

test('Auto preserves resolution when most polls wait for the game', () => {
  assert.equal(waitingOnGame(100, 88, 0, 28, 7, 5), true)
  assert.equal(waitingOnGame(100, 91, 0, 15, 5, 16), true)
})

test('Auto still responds to browser or GPU pressure and missing timings', () => {
  for (const stats of [
    [100, 88, 2, 28, 7, 5],
    [100, 88, 0, 210, 7, 5],
    [100, 88, 0, 28, 7, 30],
    [100, 88, 0, 0, 0, 5],
    [100, 10, 0, 28, 7, 5],
  ]) assert.equal(waitingOnGame(...stats), false)
})
