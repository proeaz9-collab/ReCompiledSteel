// Synthetic RSTX file exercising the original texture decoder and byte order.
export function makeTestTexture() {
  const width = 32
  const height = 16
  const headerBytes = 36
  const payload = width * height * 4
  const bytes = new Uint8Array(headerBytes + payload)
  const header = new DataView(bytes.buffer)
  const words = [
    0x52535458, 1, 1 << 22, 6 | (2 << 6), ((height - 1) << 13) | (width - 1), 0, 0, 0, payload,
  ]
  words.forEach((word, index) => header.setUint32(index * 4, word, true))

  const argb = [0xFFFF0000, 0xFF00FF00, 0xFF0000FF, 0xFF808080]
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) {
      const quadrant = Number(y >= height / 2) * 2 + Number(x >= width / 2)
      header.setUint32(headerBytes + (y * width + x) * 4, argb[quadrant], false)
    }
  }
  return bytes
}
