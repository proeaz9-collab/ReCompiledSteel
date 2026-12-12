import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachController } from './controller.mjs'

test('local pads keep separate keys, triggers and device slots', t => {
  class Element extends EventTarget {
    append() {}
    remove() {}
    setAttribute() {}
  }
  let detach
  t.after(() => detach?.())
  const devices = []
  const win = new Element()
  for (const [name, value] of Object.entries({
    window: win, document: { createElement: () => new Element() },
    navigator: { getGamepads: () => devices },
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name])
  }
  let p1, p2
  detach = attachController({
    _rs_update_pad(...state) { p1 = state },
    _rs_update_pad2(...state) { p2 = state },
  }, new Element())
  const key = (code, type = 'keydown') => win.dispatchEvent(Object.assign(new Event(type), { code }))
  key('KeyZ')
  key('KeyP')
  key('KeyY')
  assert.deepEqual(p1.slice(0, 3), [4096, 0, 0])
  assert.deepEqual(p2.slice(0, 3), [16, 255, 0])
  win.dispatchEvent(new Event('blur'))
  for (const pad of [p1, p2]) assert.deepEqual(pad.slice(0, 3), [0, 0, 0])
  win.dispatchEvent(new Event('focus'))
  devices.push(...[0, 1].map(index => ({ index, mapping: 'standard', axes: [], buttons: [{ pressed: true }] })))
  key('KeyV')
  devices[0] = null
  key('KeyV', 'keyup')
  assert.equal(p1[0], 0)
  assert.equal(p2[0], 4096)
})
