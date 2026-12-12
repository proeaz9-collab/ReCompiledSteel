import createDecoder from './capture_decoder.mjs'

const maxFrameBytes = 128 * 1024 * 1024
const topologies = { 4: 'triangle-list', 6: 'triangle-strip' }
const indexFormats = { 2: 'uint16', 4: 'uint32' }
const commandTypes = { drawIndexed: 15, drawInline: 18, viewport: 33, target: 39, clear: 52, resolve: 53, callback: 56 }
const drawOrigins = [null, 'indexed', 'indexed', 'inline', 'inline']

export async function createCaptureReader() {
  const decoder = await createDecoder()
  let constantState
  let nextConstantCommand = 0
  const error = () => new Error(decoder.UTF8ToString(decoder._rs_capture_error()))
  function words(pointer, count) {
    if (!pointer) throw error()
    const view = new DataView(decoder.HEAPU8.buffer, pointer, count * 4)
    return Array.from({ length: count }, (_, index) => view.getUint32(index * 4, true))
  }
  function command(index) {
    const [type, , address, length] = words(decoder._rs_capture_command(index), 4)
    return { type, data: new DataView(decoder.HEAPU8.buffer, address, length) }
  }

  function constantsAt(index) {
    if (!constantState || index < nextConstantCommand - 1) {
      const seeds = words(decoder._rs_capture_constant_seeds(), 6)
      const names = ['vertex', 'fragment', 'boolean']
      constantState = Object.fromEntries(names.map((name, slot) => {
        const size = name === 'boolean' ? 32 : 4096
        const start = seeds[slot * 2]
        return [name, seeds[slot * 2 + 1] === size
          ? decoder.HEAPU8.slice(start, start + size) : new Uint8Array(size)]
      }))
      nextConstantCommand = 0
    }
    while (nextConstantCommand <= index) {
      const { type, data } = command(nextConstantCommand++)
      const length = data.byteLength
      if (type === 19 || type === 26 || type === 201 || type === 202) {
        const bank = type === 19 || type === 201 ? constantState.vertex : constantState.fragment
        const synthetic = type >= 201
        const header = synthetic ? 0 : 16
        const values = synthetic ? 8 : 32
        if (length < values + 16) continue
        const start = data.getUint32(header)
        if (start >= 256) continue
        const count = Math.min(data.getUint32(header + 4), 256 - start, Math.floor((length - values) / 16))
        bank.set(new Uint8Array(data.buffer, data.byteOffset + values, count * 16), start * 16)
      } else if (((type >= 20 && type <= 23) || (type >= 27 && type <= 30)) && length >= 32) {
        const fragment = type >= 27
        const register = data.getUint32(16)
        if (register >= 256) continue
        const bank = fragment ? constantState.fragment : constantState.vertex
        new DataView(bank.buffer).setUint32(register * 16 + (type - (fragment ? 27 : 20)) * 4, data.getUint32(20))
      }
    }
    return constantState
  }

  return {
    load(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length > maxFrameBytes) {
        throw new RangeError('Invalid capture input or length')
      }
      constantState = undefined
      const pointer = decoder._malloc(bytes.length)
      if (!pointer) throw new Error('Could not allocate capture input')
      try {
        decoder.HEAPU8.set(bytes, pointer)
        if (!decoder._rs_load_capture(pointer, bytes.length)) throw error()
        return {
          drawCount: decoder._rs_capture_draw_count(),
          commandCount: decoder._rs_capture_command_count(),
          resolveCount: decoder._rs_capture_resolve_count(),
          frontBuffer: decoder._rs_capture_front_buffer() >>> 0,
        }
      } finally {
        decoder._free(pointer)
      }
    },
    // Draw entries refer to geometry() by index. Render-target and clear
    // entries preserve their positions relative to resolves and draws.
    *renderOperations() {
      const draws = { indexed: [], inline: [] }
      for (let index = 0; index < decoder._rs_capture_draw_count(); index++) {
        const origin = decoder._rs_capture_draw_origin(index)
        if (!origin) throw new Error('Invalid draw kind')
        draws[drawOrigins[origin]].push({ index, dispatched: origin % 2 === 0 })
      }
      const cursor = { indexed: 0, inline: 0 }
      const resolves = new Map()
      for (let index = 0; index < decoder._rs_capture_resolve_count(); index++) {
        const [command, texture, physical, ...fetch] = words(decoder._rs_capture_resolve(index), 9)
        const entries = resolves.get(command) ?? []
        entries.push({ type: 'resolve', command, texture, physical, fetch })
        resolves.set(command, entries)
      }
      for (let index = 0; index < decoder._rs_capture_command_count(); index++) {
        const { type, data } = command(index)
        const length = data.byteLength
        switch (type) {
          case commandTypes.target:
            yield { type: 'target', key: length >= 20 ? data.getUint32(16) : null }
            break
          case commandTypes.viewport:
            if (length >= 32) {
              yield { type: 'viewport', rect: [16, 20, 24, 28].map(offset => data.getUint32(offset)) }
            }
            break
          case commandTypes.clear:
            yield { type: 'clear', flags: length >= 32 ? data.getUint32(24) : 0x3f,
              argb: length >= 32 ? data.getUint32(28) : 0 }
            break
          case commandTypes.resolve:
            yield { type: 'endPass' }
            break
          case commandTypes.drawIndexed:
          case commandTypes.drawInline: {
            const kind = type === commandTypes.drawIndexed ? 'indexed' : 'inline'
            let draw
            while ((draw = draws[kind][cursor[kind]])) {
              cursor[kind]++
              yield { type: 'draw', index: draw.index, command: index }
              if (draw.dispatched) break
            }
            break
          }
          case commandTypes.callback: {
            const indexed = draws.indexed[cursor.indexed]
            const inline = draws.inline[cursor.inline]
            const firstIndexed = indexed && !indexed.dispatched
            const firstInline = inline && !inline.dispatched
            if (firstIndexed && (!firstInline || indexed.index < inline.index)) {
              cursor.indexed++
              yield { type: 'draw', index: indexed.index, command: index }
            } else if (firstInline) {
              cursor.inline++
              yield { type: 'draw', index: inline.index, command: index }
            }
            break
          }
        }
        yield* resolves.get(index) ?? []
      }
      if (cursor.indexed !== draws.indexed.length || cursor.inline !== draws.inline.length) {
        throw new Error('Capture has draws without matching commands')
      }
    },
    // Buffer views refer to WASM scratch data until the next geometry or
    // load call. Upload to the GPU or copy data before requesting another draw.
    geometry(drawIndex, commandIndex) {
      if (!Number.isInteger(drawIndex) || drawIndex < 0 || drawIndex >= decoder._rs_capture_draw_count()) {
        throw new RangeError('Draw index out of range')
      }
      if (commandIndex !== undefined && (!Number.isInteger(commandIndex) ||
          commandIndex < 0 || commandIndex >= decoder._rs_capture_command_count())) {
        throw new RangeError('Draw command index out of range')
      }
      const pointer = decoder._rs_capture_geometry(drawIndex)
      if (!pointer) throw error()
      const heap = decoder.HEAPU8
      const packet = new DataView(heap.buffer, pointer, 39 * 4)
      const word = index => packet.getUint32(index * 4, true)
      const range = index => heap.subarray(word(index), word(index) + word(index + 1))
      const streams = []
      for (let slot = 0; slot < 4; slot++) {
        const offset = 5 + slot * 3
        if (word(offset + 1)) streams.push({ slot, data: range(offset), stride: word(offset + 2) })
      }
      const bank = index => word(index + 1) ? range(index) : null
      const view = index => new DataView(heap.buffer, word(index), word(index + 1))
      const ids = view(31)
      const formats = view(33)
      const hashes = view(35)
      const textures = Array.from({ length: ids.byteLength / 4 }, (_, slot) => ({
        id: ids.getUint32(slot * 4, true),
        format: formats.getUint32(slot * 4, true),
        hash: hashes.getBigUint64(slot * 8, true),
      }))
      const snapshots = { vertex: bank(25), fragment: bank(27), boolean: bank(29) }
      if (commandIndex !== undefined && Object.values(snapshots).some(value => !value)) {
        const fallback = constantsAt(commandIndex)
        for (const name of Object.keys(snapshots)) snapshots[name] ??= fallback[name].slice()
      }
      const renderState = view(37)
      return {
        renderState: Array.from({ length: renderState.byteLength / 4 }, (_, i) => renderState.getUint32(i * 4, true)),
        topology: topologies[word(0)],
        count: word(1),
        indexFormat: indexFormats[word(2)],
        indices: word(2) ? range(3) : null,
        streams,
        viewport: [word(17), word(18), word(19), word(20)],
        vertexShader: packet.getBigUint64(21 * 4, true),
        fragmentShader: packet.getBigUint64(23 * 4, true),
        constants: snapshots,
        textures,
      }
    },
  }
}

export function uploadCaptureBuffer(device, data, usage) {
  const buffer = device.createBuffer({
    size: Math.ceil(data.byteLength / 4) * 4, usage, mappedAtCreation: true,
  })
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  buffer.unmap()
  return buffer
}

export function uploadCaptureGeometry(device, draw) {
  const streams = []
  let indices
  try {
    for (const stream of draw.streams) {
      streams.push({ slot: stream.slot, buffer: uploadCaptureBuffer(device, stream.data, GPUBufferUsage.VERTEX) })
    }
    if (draw.indices) indices = uploadCaptureBuffer(device, draw.indices, GPUBufferUsage.INDEX)
  } catch (error) {
    for (const stream of streams) stream.buffer.destroy()
    throw error
  }
  return {
    draw(pass) {
      for (const stream of streams) pass.setVertexBuffer(stream.slot, stream.buffer)
      if (indices) {
        pass.setIndexBuffer(indices, draw.indexFormat)
        pass.drawIndexed(draw.count)
      } else {
        pass.draw(draw.count)
      }
    },
    destroy() {
      for (const stream of streams) stream.buffer.destroy()
      indices?.destroy()
    },
  }
}
