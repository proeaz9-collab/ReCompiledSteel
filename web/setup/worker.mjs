import createInstaller from './installer.mjs'
import { BlobReader, BlobWriter, ZipReader } from './zip.mjs'

async function openPackage(file) {
  const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer())
  const isZip = magic[0] === 0x50 && magic[1] === 0x4b
  if (!isZip && !file.name.toLowerCase().endsWith('.zip')) return file

  const archive = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  try {
    const files = (await archive.getEntries()).filter(entry => !entry.directory)
    if (files.length !== 1) {
      throw new Error(`Архів ${file.name} має містити один пакет Xbox 360.`)
    }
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

self.onmessage = async ({ data: { game, update, loadExecutable, loadGuest } }) => {
  try {
    const basePackage = await openPackage(game)
    const updatePackage = await openPackage(update)
    const installer = await createInstaller()
    const { FS } = installer
    FS.mkdir('/packages')
    const files = FS.filesystems.WORKERFS
    bufferPackageReads(files)
    FS.mount(files, {
      blobs: [{ name: 'game', data: basePackage }, { name: 'update', data: updatePackage }],
    }, '/packages')

    try {
      if (!installer._rs_prepare_packages()) {
        throw new Error(installer.UTF8ToString(installer._rs_install_error()))
      }
    } finally {
      FS.unmount('/packages')
    }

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
      self.postMessage({ type: 'ready', files }, files.map(file => file.bytes.buffer))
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
