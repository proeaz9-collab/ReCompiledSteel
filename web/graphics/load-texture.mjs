import createDecoder from './texture_decoder.mjs'

export async function createTextureDecoder() {
  const decoder = await createDecoder()
  return {
    // The returned view stays valid until the next call to decode. Upload it to
    // WebGPU or copy it before decoding another texture.
    decode(bytes) {
      if (!(bytes instanceof Uint8Array) || bytes.length < 36 || bytes.length > 64 * 1024 * 1024 + 36) {
        throw new RangeError('Invalid RSTX file length')
      }

      const input = decoder._malloc(bytes.length)
      if (!input) throw new Error('Could not allocate texture input')
      try {
        decoder.HEAPU8.set(bytes, input)
        if (!decoder._rs_decode_texture(input, bytes.length)) {
          throw new Error('Unsupported or malformed RSTX texture')
        }
        const width = decoder._rs_texture_width()
        const height = decoder._rs_texture_height()
        const layers = decoder._rs_texture_layers()
        const pixels = decoder._rs_texture_pixels()
        return {
          width, height, layers,
          rgba: decoder.HEAPU8.subarray(pixels, pixels + width * height * layers * 4),
        }
      } finally {
        decoder._free(input)
      }
    },
  }
}
