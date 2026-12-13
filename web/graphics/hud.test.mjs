import test from 'node:test'
import assert from 'node:assert/strict'
import { packHud } from './live.mjs'

for (const stride of [12, 20]) {
  test('HUD instances preserve all four corners, color and scale at stride ' + stride, () => {
    const src = new DataView(new ArrayBuffer(80 + 8 * stride))
    const constants = [0.125, 0.25, 1, 0.5, 0.25, 0.75]
    for (const [i, offset] of [48,52,64,68,72,76].entries())
      src.setFloat32(offset, constants[i], true)
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < stride / 4; j++)
        src.setFloat32(80 + i * stride + 4 * j, i * 10 + j)
    }
    const result = new Float32Array(66).fill(-1)
    assert.equal(packHud(src, 0, 8, stride, result, 22), 66)
    assert.ok(result.subarray(0,22).every(x => x === -1))
    for (let i = 0; i < 2; i++) {
      const base = 22 + 22 * i
      for (let j = 0; j < 4; j++) {
        const n = (4 * i + j) * 10
        const p = base + 4 * j
        assert.deepEqual([...result.subarray(p,p+4)],
          [n, n+1, stride === 20 ? n+3 : 0, stride === 20 ? n+4 : 0])
      }
      assert.deepEqual([...result.subarray(base+16,base+22)], constants)
    }
  })
}
