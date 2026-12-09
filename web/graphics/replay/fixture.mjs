const headerBytes = 40 + 256 * 16 * 2 + 32
const drawBytes = 172 * 4

export function makeCapture() {
  const drawCount = 3
  const vertexBytes = 32
  const size = headerBytes + drawCount * drawBytes + 16 + vertexBytes + 6 + 28
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  const header = [0x52534350, 15, 1, 0, drawCount, 1, 0, vertexBytes + 6 + 28, 0, 0]
  header.forEach((word, i) => view.setUint32(i * 4, word, true))
  for (let i = 0; i < drawCount; ++i) {
    const indexed = i > 0
    const indexOffset = vertexBytes + (i === 2 ? 6 : 0)
    const index32 = i === 2
    const base = headerBytes + i * drawBytes
    const set = (word, value) => view.setUint32(base + word * 4, value, true)
    set(0, indexed ? 0 : 1)
    set(2, [13, 4, 6][i])
    set(4, 8)
    set(5, [4, 3, 7][i])
    set(7, vertexBytes)
    set(53, index32 ? 0xC0000000 : 0x20000000)
    set(55, index32 ? 28 : 6)
    set(56, indexOffset)
    set(58, vertexBytes)
    set(59, 8)
    set(78, 16)
    set(79, 16)
    set(168, 0xB)
    set(169, 0x2A)
  }
  const payload = size - vertexBytes - 6 - 28
  const quad = [-0.8, -0.8, 0.8, -0.8, 0.8, 0.8, -0.8, 0.8]
  quad.forEach((value, i) => view.setFloat32(payload + i * 4, value, false))
  const triangle = [0, 1, 2]
  triangle.forEach((value, i) => view.setUint16(payload + vertexBytes + i * 2, value, false))
  const strip = [0, 1, 2, 0xFFFFFFFF, 0, 2, 3]
  strip.forEach((value, i) => {
    view.setUint32(payload + vertexBytes + 6 + i * 4, value, false)
  })
  return bytes
}
