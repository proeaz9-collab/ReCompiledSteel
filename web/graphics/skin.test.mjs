import { test } from 'node:test'
import assert from 'node:assert/strict'
import { skinVertex } from './live.mjs'

function fixture() {
  const view = new DataView(new ArrayBuffer(1024))
  const dst = new Float32Array(3)
  view.setFloat32(0, 2)
  for (let i = 0; i < 20; ++i) {
    const at = 64 + i * 48
    for (const d of [0, 20, 40]) view.setFloat32(at + d, 1, true)
    view.setFloat32(at + 12, i * 4, true)
  }
  return { view, dst }
}

test('rigid robot vertices can use all 20 palette slots independently', () => {
  const { view, dst } = fixture()
  view.setUint32(20, 511)
  for (let i = 0; i < 20; ++i) {
    view.setUint32(16, 0xffffff00 | i)
    assert.equal(skinVertex(view, 0, 64, dst, 0, 32), 511)
    assert.deepEqual([...dst], [2 + i * 4, 0, 0])
  }
})
test('two-bone armor blends translations but rotates normals without translating them', () => {
  const { view, dst } = fixture()
  view.setFloat32(16, 0.25)
  view.setUint32(28, 0xffff0201)
  view.setUint32(32, 513)
  assert.equal(skinVertex(view, 0, 64, dst, 0), 513)
  assert.deepEqual([...dst], [9, 0, 0])
  view.setUint32(28, 0xffffff01)
  assert.equal(skinVertex(view, 0, 64, dst, 0), -1)
  view.setFloat32(16, 1)
  assert.equal(skinVertex(view, 0, 64, dst, 0), 513)
  view.setUint32(28, 0xffffff14)
  assert.equal(skinVertex(view, 0, 64, dst, 0), -1)
})
