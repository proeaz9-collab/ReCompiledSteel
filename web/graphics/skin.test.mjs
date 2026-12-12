import { test } from 'node:test'
import assert from 'node:assert/strict'
import { skinVertex, sameArmorPass, skinTag, locateContacts } from './live.mjs'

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

test('GPU skin data leaves material and all eleven transform bits free', () => {
  for (let a=0; a<20; ++a) for (let b=0; b<20; ++b) {
    const tag = skinTag(a | (b << 8), 0.25) | (2047 << 8) | 1
    assert.equal(tag >>> 19 & 31, a)
    assert.equal(tag >>> 24 & 31, b)
    assert.equal(tag >>> 8 & 2047, 2047)
    assert.equal(tag & 255, 1)
    assert.equal(tag >>> 30, 3)
  }
  assert.equal(skinTag(0xff13,1) >>> 30, 2)
  for (const [ids, t] of [[0xff13,0.9],[20,1],[0,NaN],[0,-0.1],[0,1.1]])
    assert.equal(skinTag(ids,t),0)
})

test('bot and shadow contacts follow the same two-bone motion as the mesh', () => {
  const v = new Float32Array(6000)
  const words = new Uint32Array(v.buffer)
  const skin = new Float32Array(1240)
  for (const i of [0,5,10,12,17,22]) skin[i] = 1
  skin[3] = 4
  skin[15] = 8
  skin[7] = skin[19] = -12
  skin[23] = 4
  skin.fill(0.25,240)
  for (let j=0; j<6000; j+=6) {
    v[j] = 2
    words[j+5] = skinTag(0x100,0.25) | 1
  }
  const out = new Float32Array(8)
  locateContacts([{vb:0,vertexEnd:24000,skinOffset:0}],v,out,skin,words)
  assert.deepEqual([...out], [9,-12,3,1,0,0,0,0])
})
