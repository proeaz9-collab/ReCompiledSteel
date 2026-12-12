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
