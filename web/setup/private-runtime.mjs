// Only accept known private builds. Never evaluate JavaScript from a game
// package, an arbitrary user archive, or a manifest supplied by the archive.
const optimized2P = 'aa7d86b9b29c37068d48232cc0ca3695fabc92bdf3c7c9aa02ce29b20aee53e7'
const lto2P = '5865fb7562f9a18f09b23ea4f6bab5293ba439995749ec537dacf9d6a4d7c30b'
const ppc2P = '41a966c1e55503cc2fd90e65c5f501deb9a94d042627f660624b07de8cb4aedf'
const direct2P = 'e44059d76aff81b77c4443a2e397c17a1e5f9866097417383219638192a5c3f0'
const privateArchives = new Set([
  direct2P,
  ppc2P,
  lto2P,
  optimized2P,
  'c16ff530c1daf0491b028a9bb75909befee5ed2321e0fc8d8bbc239e3e00c226',
  '6f26f9dc94e8c36aea50018e797f63107fe13226450b264522b7bc7d067be3c2',
])

async function verifyRuntime(file) {
  const invalid = new Error('Вибери оригінальний ZIP 2P-PPC32, 2P-PPC, 2P, 2P-O3, 2P-LTO або Play-Lobby без перепакування.')
  if (!file || file.size > 16 * 1024 * 1024) throw invalid
  const bytes = await file.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
  if (!privateArchives.has(hash)) throw invalid
  // Use the exact bytes verified above even if the file on disk changes.
  const direct = hash === direct2P
  const ppc = direct || hash === ppc2P
  return { archive: new Blob([bytes]), optimized: hash === optimized2P, lto: hash === lto2P || ppc, ppc, direct }
}

async function openRuntime({ archive, optimized, lto, ppc, direct }, crowd) {
  const { ZipReader, BlobReader, BlobWriter } = await import('./zip.mjs')
  const zip = new ZipReader(new BlobReader(archive), { useWebWorkers: false })
  const urls = []
  const release = () => urls.splice(0).forEach(url => URL.revokeObjectURL(url))
  function url(blob) {
    const value = URL.createObjectURL(blob)
    urls.push(value)
    return value
  }
  try {
    const entries = new Map((await zip.getEntries()).map(entry => [entry.filename, entry]))
    const read = (name, type) => entries.get(name).getData(new BlobWriter(type), { checkSignature: true })
    const script = async (name, replacements = []) => {
      let source = await (await read(name, 'text/javascript')).text()
      // A pthread may grow shared memory without refreshing the main
      // thread's exported HEAPU8. Use the guest's own view refresh hook.
      if (name === 'guest.mjs' && source.includes('function growMemViews()')) {
        source = source.replace('function growMemViews()', 'Module["refreshFrameHeap"] = growMemViews;\nfunction growMemViews()')
      }
      for (const [key, value] of replacements) {
        if (!source.includes(key)) throw new Error('Несумісний модуль ' + name)
        source = source.replace(key, value)
      }
      return url(new Blob([source], { type: 'text/javascript' }))
    }
    const guest = await script('guest.mjs')
    // The O3 archive already has both adapter variants. Binaryen changes
    // code offsets, so never patch either optimized binary a second time.
    const name = optimized && !crowd ? 'guest-no-crowd.wasm' : 'guest.wasm'
    const original = await read(name, 'application/wasm')
    // Source-built LTO has native capture hooks and its own counter export.
    const binary = (lto || optimized) ? original : await meshRuntime(original, crowd)
    const decoder = await script('texture_decoder.mjs')
    const texture = url(await read('texture_decoder.wasm', 'application/wasm'))
    const loader = await script('load-texture.mjs', [
      ['./texture_decoder.mjs', decoder],
      ['createDecoder()', 'createDecoder({ locateFile: () => ' + JSON.stringify(texture) + ' })'],
    ])
    return {
      guest, release, optimized, lto, ppc, direct, swapCounter: (optimized || binary !== original) ? swapCounter2P : null,
      loader,
      options: { mainScriptUrlOrBlob: guest, locateFile: () => url(binary) },
    }
  } catch (error) {
    release()
    throw error
  } finally {
    await zip.close()
  }
}
