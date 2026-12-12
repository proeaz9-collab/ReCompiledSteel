import { test } from 'node:test'
import assert from 'node:assert/strict'
import { waitingOnGame, frameWake } from './live.mjs'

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

test('publish between poll and registration triggers one catch-up', async () => {
  const word = new Int32Array(new SharedArrayBuffer(4))
  let calls = 0
  const wake = frameWake(word, () => calls++)
  const before = wake.begin()
  Atomics.add(word, 0, 1)
  wake.missed(before)
  wake.missed(before)
  await Promise.resolve()
  assert.equal(calls, 1)
})

test('next display poll cancels a stale wake and unsupported builds keep polling', async () => {
  let calls = 0
  const word = new Int32Array(new SharedArrayBuffer(4))
  for (const signal of [word, null]) {
    const wake = frameWake(signal, () => calls++)
    wake.missed(wake.begin())
    if (signal) {
      wake.begin()
      Atomics.notify(word, 0)
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(calls, 0)
})

test('a producer notification wakes an idle display once', async () => {
  const word = new Int32Array(new SharedArrayBuffer(4))
  let calls = 0
  let done
  const notified = new Promise(resolve => { done = resolve })
  const wake = frameWake(word, () => { calls++; done() })
  wake.missed(wake.begin())
  Atomics.add(word, 0, 1)
  assert.equal(Atomics.notify(word, 0), 1)
  let timer
  try {
    await Promise.race([notified, new Promise(resolve => { timer = setTimeout(resolve, 1000) })])
  } finally { clearTimeout(timer) }
  assert.equal(calls, 1)
})
