import createInstaller from './installer.mjs?v=10'
import { BlobReader, BlobWriter, ZipReader } from './zip.mjs'

async function openPackage(file, limit = Infinity) {
  if (file.size > limit) throw new Error("Завеликий пакет DLC.")
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  const isZip = magic[0] === 0x50 && magic[1] === 0x4b
  if (!isZip && !file.name.toLowerCase().endsWith('.zip')) return file

  const archive = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  try {
    const files = (await archive.getEntries()).filter(entry => !entry.directory)
    if (files.length !== 1) {
      throw new Error(`Архів ${file.name} має містити один пакет Xbox 360.`)
    }
    if (files[0].uncompressedSize > limit) throw new Error("Завеликий пакет DLC.")
    return await files[0].getData(new BlobWriter(), { checkSignature: true })
  } finally {
    await archive.close()
  }
}

function bufferPackageReads(fileSystem) {
  const chunkSize = 256 * 1024
  const streams = new WeakMap()
  const operations = fileSystem.stream_ops
  const read = operations.read
  // STFS alternates between a file's data blocks and its hash table.
  // Cache a few Blob slices to avoid a synchronous browser read per block.
  operations.read = (stream, target, offset, length, position) => {
    if (length >= chunkSize) return read(stream, target, offset, length, position)
    let chunks = streams.get(stream.node)
    if (!chunks) {
      chunks = new Map()
      streams.set(stream.node, chunks)
    }
    let copied = 0
    while (copied < length) {
      const start = Math.floor(position / chunkSize) * chunkSize
      let bytes = chunks.get(start)
      if (bytes) {
        chunks.delete(start)
      } else {
        const chunk = new Uint8Array(chunkSize)
        const count = read(stream, chunk, 0, chunkSize, start)
        bytes = chunk.subarray(0, count)
        if (chunks.size === 4) chunks.delete(chunks.keys().next().value)
      }
      chunks.set(start, bytes)
      const local = position - start
      const size = Math.min(length - copied, bytes.length - local)
      if (size <= 0) break
      target.set(bytes.subarray(local, local + size), offset + copied)
      copied += size
      position += size
    }
    return copied
  }
}

self.onmessage = async ({ data: { game, update, addons = [], mods = [], loadExecutable, loadGuest } }) => {
  try {
    const basePackage = await openPackage(game)
    const updatePackage = await openPackage(update)
    const installer = await createInstaller()
    const { FS } = installer
    FS.mkdir('/packages')
    const files = FS.filesystems.WORKERFS
    bufferPackageReads(files)
    const blobs = [{ name: 'game', data: basePackage }, { name: 'update', data: updatePackage }]
    let budget = 256 * 1024 * 1024
    if (addons.length > 32) throw new Error('Вибери до 32 пакетів DLC.')
    for (const [i, file] of addons.entries()) {
      const data = await openPackage(file, budget)
      budget -= data.size
      blobs.push({ name: 'addon' + i, data })
    }
    FS.mount(files, { blobs }, '/packages')

    try {
      if (!installer._rs_prepare_packages(addons.length)) {
        throw new Error(installer.UTF8ToString(installer._rs_install_error()))
      }
    } finally {
      FS.unmount('/packages')
    }

    // The native installer skips unsupported packages. Check each result
    // before reporting success, including mixed valid and invalid selections.
    for (const [i, file] of addons.entries()) {
      const header = '/installed/user/0000000000000000/584111E0/Headers/00000002/addon' + i + '.header'
      if (!FS.analyzePath(header).exists)
        throw new Error('Невідповідний або пошкоджений DLC Real Steel — ' + file.name)
    }
    const replaced = await applyMods(FS, mods)
    const executableBytes = FS.stat('/installed/game/default.xex').size
    const patchBytes = FS.stat('/installed/game/default.xexp').size
    if (loadGuest) {
      const files = []
      function collect(path) {
        if (FS.isDir(FS.stat(path).mode)) {
          for (const name of FS.readdir(path)) {
            if (name !== '.' && name !== '..') collect(path + '/' + name)
          }
        } else {
          // Release each MEMFS allocation as soon as its transferable copy exists.
          files.push({ path, bytes: FS.readFile(path) })
          FS.unlink(path)
        }
      }
      collect('/installed/game')
      collect('/installed/tu')
      if (addons.length) collect('/installed/user')
      self.postMessage({ type: 'ready', files, replaced }, files.map(file => file.bytes.buffer))
    } else if (loadExecutable) {
      const executable = FS.readFile('/installed/game/default.xex')
      const patch = FS.readFile('/installed/game/default.xexp')
      self.postMessage({ type: 'ready', executable, patch }, [executable.buffer, patch.buffer])
    } else {
      self.postMessage({ type: 'ready', executableBytes, patchBytes })
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message })
  }
}

// Only replace data already installed by the verified title. Resolve names
// from MEMFS, never construct a write destination from a ZIP entry.
async function applyMods(FS, mods) {
  if (!mods.length) return 0
  const targets = new Map()
  function scan(dir, prefix) {
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue
      const path = dir + '/' + name
      const key = (prefix + name).toLowerCase()
      if (FS.isDir(FS.stat(path).mode)) scan(path, key + '/')
      else if (/\.(pac|dds|xpr|xwb|xsb|bik|wav|tga|png)$/.test(key)) targets.set(key, path)
    }
  }
  scan('/installed/game', '')
  let remaining = 128 * 1024 * 1024
  let count = 0
  for (const file of mods) {
    const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false })
    try {
      const before = count
      for await (const entry of zip.getEntriesGenerator()) {
        if (entry.directory) continue
        const name = entry.filename.replaceAll('\\', '/').toLowerCase().replace(/^game\//, '')
        const target = targets.get(name)
        if (!target || entry.encrypted || entry.unixMode && (entry.unixMode & 0xf000) === 0xa000)
          throw new Error('Непідтримуваний файл мода — ' + entry.filename)
        if (++count > 512 || !entry.uncompressedSize || entry.uncompressedSize > remaining)
          throw new Error('Ліміт модів — 512 файлів і 128 МіБ. Порожні файли заборонені.')
        const blob = await entry.getData(new BlobWriter(), { checkSignature: true })
        if (blob.size !== entry.uncompressedSize) throw new Error('Пошкоджений ZIP мода.')
        remaining -= blob.size
        FS.writeFile(target, new Uint8Array(await blob.arrayBuffer()), { canOwn: true })
      }
      if (count === before) throw new Error('Порожній ZIP мода.')
    } finally { await zip.close() }
  }
  return count
}
