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

test(
  '2P adapter compiles with and without crowd rendering',
  {
    skip: !process.env.STEEL_2P_WASM && 'Set STEEL_2P_WASM to a local original guest.wasm',
  },
  async () => {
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
  },
)

// Expose the internal accessors only in this in-memory test instance.
// No game code, constructors or browser services are needed for cache hits.
test(
  '2P cache preserves byte order, page offsets and aligned vector pointers',
  {
    skip: !process.env.STEEL_2P_WASM && 'Requires a local original guest.wasm',
  },
  async () => {
    const source = await readFile(new URL('./mesh-compat.mjs', import.meta.url), 'utf8')
    const fn = vm.runInNewContext(source + '\nmeshRuntime', { crypto: webcrypto, Blob })
    const original = new Blob([await readFile(process.env.STEEL_2P_WASM)])
    const adapted = await fn(original)
    assert.notEqual(adapted, original)
    const b = Buffer.from(await adapted.arrayBuffer())
    // Extend only the export section (7).
    let i = 8
    function read() {
      let n = 0,
        k = 0
      do {
        n |= (b[i] & 127) << k
        k += 7
      } while (b[i++] & 128)
      return n
    }
    function leb(x) {
      return x < 128 ? [x] : [128 | (x & 127), ...leb(x >> 7)]
    }
    while (b[i] !== 7) {
      i++
      let size = read()
      i += size
    }
    let start = i++,
      length = read(),
      end = i + length,
      num = read()
    // Export the vector helper, TLS base and displaced cache for this test only.
    const ids = [524, 535, 536, 537, 544, 550, 558, 559, 30744]
    const extra = ids.flatMap((id, n) => [2, 120, 48 + n, 0, ...leb(id)]).concat([2, 116, 108, 3, 1, 2, 108, 50, 3, 29])
    let content = Buffer.concat([Buffer.from(leb(num + 11)), b.subarray(i, end), Buffer.from(extra)])
    const mod = await WebAssembly.compile(
      Buffer.concat([
        b.subarray(0, start),
        Buffer.from([7, ...leb(content.length)]),
        content,
        b.subarray(end),
      ]),
    )
    const m = new WebAssembly.Memory({ initial: 256, maximum: 32768, shared: true })
    const imports = { env: { memory: m } }
    for (const { module, name, kind } of WebAssembly.Module.imports(mod))
      if (kind === 'function')
        (imports[module] ??= {})[name] = () => {
          throw Error(name)
        }
    const { exports: e } = await WebAssembly.instantiate(mod, imports)
    const d = new DataView(m.buffer)
    // Mark the thread-local page cache initialized.
    d.setUint8(e.tl.value + 408, 1)
    const owner = 1700000,
      data = 1800000,
      out = 1900000
    e.l2.value = 2000000
    for (const [width, put, get] of [
      [1, e.x6, e.x7],
      [2, e.x4, e.x5],
      [4, e.x1, e.x0],
      [8, e.x2, e.x3],
    ]) {
      for (let n = 0; n < 4096; n++) {
        const page = 0xa0000 + (n % 512),
          off = n % (4097 - width)
        const primary = e.tl.value + 24 + 24 * (page % 16)
        const displaced = e.l2.value + 24 * (page % 512)
        const slot = n & 512 ? displaced : primary
        // A different page sharing the TLS slot must survive an L2 hit.
        d.setUint32(primary + 12, page + 16, true)
        d.setBigUint64(slot, d.getBigUint64(493912, true), true)
        d.setUint32(slot + 8, owner, true)
        d.setUint32(slot + 12, page, true)
        d.setUint32(slot + 16, data, true)
        const a = page * 4096 + off
        let v = BigInt.asUintN(width * 8, BigInt(n) * 0x89abcefe12345671n)
        if (width !== 8) v = Number(v)
        const method = width === 8 ? 'getBigUint64' : 'getUint' + width * 8
        assert.equal(put(owner, a, v), 1)
        assert.equal(d[method](data + off), v)
        assert.equal(get(owner, a, out), 1)
        assert.equal(d[method](out, true), v)
        if (slot === displaced) assert.equal(d.getUint32(primary + 12, true), page + 16)
        if (!(off % 16)) assert.equal(e.x8(owner, a), data + off)
      }
    }
  },
)

test('finite worker sleeps keep sub-millisecond precision and the 1 ms cap', async () => {
  const source = await readFile(new URL('./mesh-compat.mjs', import.meta.url), 'utf8')
  const sleep = vm.runInNewContext(source + '\nfiniteWaitNs')()
  // Evaluate the same instruction sequence with deadline and now in
  // locals 13 and 15, mirroring the original SDK's WaitMultiple.
  const body = [1, 14, 126, 32, 0, 33, 13, 32, 1, 33, 15, ...sleep, 11]
  const { instance } = await WebAssembly.instantiate(Uint8Array.from([
    0, 97, 115, 109, 1, 0, 0, 0,
    1, 7, 1, 96, 2, 126, 126, 1, 126,
    3, 2, 1, 0,
    7, 5, 1, 1, 110, 0, 0,
    10, body.length + 2, 1, body.length, ...body,
  ]))
  const now = 123456789012345n
  for (const delta of [1n, 500000n, 999999n, 1000000n, 99999999n])
    assert.equal(instance.exports.n(now + delta, now), delta > 1000000n ? 1000000n : delta)
})

async function privateLoader() {
  const text = await readFile(new URL('./private-runtime.mjs', import.meta.url), 'utf8')
  const source = text.replace("'./zip.mjs'", JSON.stringify(import.meta.resolve('@zip.js/zip.js')))
  const module = Buffer.from('const swapCounter2P = 671484\n' + source +
    '\nexport {verifyRuntime, openRuntime}')
  return import('data:text/javascript;base64,' + module.toString('base64'))
}

test('pre-optimized archive selects the correct Wasm for each crowd setting', {
  skip: !process.env.STEEL_O3_ZIP && 'Requires a private SteelArena-2P-O3.zip',
}, async () => {
  const { verifyRuntime, openRuntime } = await privateLoader()
  const bytes = await readFile(process.env.STEEL_O3_ZIP)
  const verified = await verifyRuntime(new Blob([bytes]))
  assert.equal(verified.optimized, true)
  bytes[0] ^= 1
  await assert.rejects(verifyRuntime(new Blob([bytes])))
  for (const [crowd, size] of [[true, 22197967], [false, 22197963]]) {
    const runtime = await openRuntime(verified, crowd)
    try {
      assert.equal(runtime.swapCounter, 671484)
      const wasm = await (await fetch(runtime.options.locateFile())).arrayBuffer()
      assert.equal(wasm.byteLength, size)
      assert.equal(WebAssembly.validate(wasm), true)
    } finally {
      runtime.release()
    }
  }
})

test('LTO uses source hooks and the same binary for both crowd settings', {
  skip: !process.env.STEEL_LTO_ZIP && 'Requires a private 2P-PPC32, 2P-PPC or 2P-LTO ZIP',
}, async () => {
  const { verifyRuntime, openRuntime } = await privateLoader()
  const bytes = await readFile(process.env.STEEL_LTO_ZIP)
  const verified = await verifyRuntime(new Blob([bytes]))
  assert.equal(verified.lto, true)
  bytes[0] ^= 1
  await assert.rejects(verifyRuntime(new Blob([bytes])))
  let first
  for (const crowd of [true, false]) {
    const runtime = await openRuntime(verified, crowd)
    try {
      assert.equal(runtime.swapCounter, null)
      assert.equal(runtime.ppc, verified.ppc)
      assert.equal(runtime.direct, verified.direct)
      const wasm = await (await fetch(runtime.options.locateFile())).arrayBuffer()
      if (first) assert.deepEqual(new Uint8Array(wasm), first)
      else first = new Uint8Array(wasm)
      const glue = await (await fetch(runtime.guest)).text()
      if (verified.direct) assert.doesNotMatch(glue, /Asyncify\.instrumentWasmExports/)
      for (const name of ['_rs_swap_counter', '_rs_set_crowd', '_rs_update_pad2'])
        assert.ok(glue.includes(name), name)
      assert.equal(WebAssembly.validate(wasm), true)
    } finally {
      runtime.release()
    }
  }
})
