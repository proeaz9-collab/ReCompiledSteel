import { test } from 'node:test'
import assert from 'node:assert/strict'
import { skinVertex, sameArmorPass } from './live.mjs'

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

test('copied armor passes require the same camera and complete index strip', () => {
  const a = { indexCount: 4, ib: 0, matrix: 0, baseVertex: -3 }
  const b = { ...a, ib: 8, matrix: 64 }
  const indices = Uint16Array.of(3, 7, 5, 6, 3, 7, 5, 6)
  const camera = new Uint32Array(32)
  const matches = () => sameArmorPass(a, b, indices, camera)
  assert.equal(matches(), true)
  camera[31] = 1
  assert.equal(matches(), false)
  camera[31] = 0
  indices[7] = 4
  assert.equal(matches(), false)
})
