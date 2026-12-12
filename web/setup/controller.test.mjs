import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachController } from './controller.mjs'

test('only one local pad, with hotplug, deadzone and neutral on blur', t => {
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
    requestAnimationFrame: f => { poll = f; return 1 }, cancelAnimationFrame: () => {},
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name])
  }
  let p1, p2, poll, device
  detach = attachController({
    onDevice(name) { device = name },
    _rs_update_pad(...state) { p1 = state },
    _rs_update_pad2(...state) { p2 = state },
  }, new Element())
  const key = (code, type = 'keydown') => win.dispatchEvent(Object.assign(new Event(type), { code }))
  key('KeyZ')
  key('KeyP')
  key('KeyY')
  assert.deepEqual(p1.slice(0, 3), [4096, 0, 0])
  assert.equal(p2, undefined)
  win.dispatchEvent(new Event('blur'))
  assert.deepEqual(p1.slice(0, 3), [0, 0, 0])
  win.dispatchEvent(new Event('focus'))
  devices.push(...[0, 1].map(index => ({ index, connected: true, id: 'pad'+index,
    mapping: 'standard', axes: [0.05,1], buttons: [{ pressed: true }] })))
  poll()
  assert.equal(device, 'pad0')
  assert.deepEqual(p1.slice(0,5), [4096,0,0,0,-32767])
  devices[0] = null
  poll()
  assert.equal(device, 'pad1')
  assert.equal(p2, undefined)
  devices[1] = null
  poll()
  assert.equal(device, '')
  assert.equal(p1[0], 0)
})
