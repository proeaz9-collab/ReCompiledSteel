import createDecoder from './capture_decoder.mjs'

const maxFrameBytes = 128 * 1024 * 1024
const topologies = { 4: 'triangle-list', 6: 'triangle-strip' }
const indexFormats = { 2: 'uint16', 4: 'uint32' }

export async function createCaptureReader() {
  const decoder = await createDecoder()
  const error = () => new Error(decoder.UTF8ToString(decoder._rs_capture_error()))
  return {
    load(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length > maxFrameBytes) {
        throw new RangeError('Invalid capture input or length')
      }
      const pointer = decoder._malloc(bytes.length)
      if (!pointer) throw new Error('Could not allocate capture input')
      try {
        decoder.HEAPU8.set(bytes, pointer)
        if (!decoder._rs_load_capture(pointer, bytes.length)) throw error()
        return {
          drawCount: decoder._rs_capture_draw_count(),
          commandCount: decoder._rs_capture_command_count(),
        }
      } finally {
        decoder._free(pointer)
      }
    },
    // Buffer views refer to WASM scratch data until the next geometry or
    // load call. Upload to the GPU or copy data before requesting another draw.
    geometry(drawIndex) {
      if (!Number.isInteger(drawIndex) || drawIndex < 0 || drawIndex >= decoder._rs_capture_draw_count()) {
        throw new RangeError('Draw index out of range')
      }
      const pointer = decoder._rs_capture_geometry(drawIndex)
      if (!pointer) throw error()
      const heap = decoder.HEAPU8
      const packet = new DataView(heap.buffer, pointer, 25 * 4)
      const word = index => packet.getUint32(index * 4, true)
      const range = index => heap.subarray(word(index), word(index) + word(index + 1))
      const streams = []
      for (let slot = 0; slot < 4; slot++) {
        const offset = 5 + slot * 3
        if (word(offset + 1)) streams.push({ slot, data: range(offset), stride: word(offset + 2) })
      }
      return {
        topology: topologies[word(0)],
        count: word(1),
        indexFormat: indexFormats[word(2)],
        indices: word(2) ? range(3) : null,
        streams,
        viewport: [word(17), word(18), word(19), word(20)],
        vertexShader: packet.getBigUint64(21 * 4, true),
        fragmentShader: packet.getBigUint64(23 * 4, true),
      }
    },
  }
}

function upload(device, data, usage) {
  const buffer = device.createBuffer({
    size: Math.ceil(data.byteLength / 4) * 4, usage, mappedAtCreation: true,
  })
  new Uint8Array(buffer.getMappedRange()).set(data)
  buffer.unmap()
  return buffer
}

export function uploadCaptureGeometry(device, draw) {
  const streams = draw.streams.map(stream => ({
    slot: stream.slot,
    buffer: upload(device, stream.data, GPUBufferUsage.VERTEX),
  }))
  const indices = draw.indices ? upload(device, draw.indices, GPUBufferUsage.INDEX) : null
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
