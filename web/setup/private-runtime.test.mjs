import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { webcrypto } from 'node:crypto'
import vm from 'node:vm'

test('reject untrusted runtime ZIPs before importing anything', async () => {
  const source = await readFile(new URL('./private-runtime.mjs', import.meta.url), 'utf8')
  const verify = vm.runInNewContext(source + '\nverifyRuntime', { crypto: webcrypto, Blob })
  await assert.rejects(verify(new Blob(['untrusted'])), /Play-Lobby/)
  await assert.rejects(verify({ size: 16777217 }), /Play-Lobby/)
})

test('mesh compatibility leaves all other module versions untouched', async () => {
  const source = await readFile(new URL('./mesh-compat.mjs', import.meta.url), 'utf8')
  const adapt = vm.runInNewContext(source + '\nmeshRuntime', { crypto: webcrypto, Blob })
  const other = new Blob(['different build'])
  assert.equal(await adapt(other), other)
})

test('2P adapter compiles with and without crowd rendering', {
  skip: !process.env.STEEL_2P_WASM && 'Set STEEL_2P_WASM to a local original guest.wasm',
}, async () => {
  const source = await readFile(new URL('./mesh-compat.mjs', import.meta.url), 'utf8')
  const adapt = vm.runInNewContext(source + '\nmeshRuntime', { crypto: webcrypto, Blob })
  const original = new Blob([await readFile(process.env.STEEL_2P_WASM)])
  const before = await WebAssembly.compile(await original.arrayBuffer())
  for (const crowd of [false, true]) {
    const result = await adapt(original, crowd)
    assert.notEqual(result, original)
    const after = await WebAssembly.compile(await result.arrayBuffer())
    assert.deepEqual(WebAssembly.Module.imports(after), WebAssembly.Module.imports(before))
    assert.deepEqual(WebAssembly.Module.exports(after), WebAssembly.Module.exports(before))
  }
})
