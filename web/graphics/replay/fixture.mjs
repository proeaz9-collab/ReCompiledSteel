const headerBytes = 40 + 256 * 16 * 2 + 32
const drawBytes = 172 * 4

export function makeCapture() {
  const drawCount = 3
  const commands = [
    [39, [0, 0, 0, 0, 0x7000]],
    [33, [0, 0, 0, 0, 0, 0, 16, 16]],
    [52, [0, 0, 0, 0, 0, 0, 0x3f, 0xff000000]],
    [18, []],
    [53, []],
    [39, [0, 0, 0, 0, 0x8000]],
    [15, []],
    [56, []],
  ]
  const commandBytes = commands.reduce((total, [, words]) => total + words.length * 4, 0)
  const vertexBytes = 32
  const vertexBank = vertexBytes + 6 + 28
  const fragmentBank = vertexBank + 4096
  const booleanBank = fragmentBank + 4096
  const payloadBytes = booleanBank + 32
  const commandTable = headerBytes + drawCount * drawBytes
  const resolveTable = commandTable + commands.length * 16
  const commandBlob = resolveTable + 36
  const size = commandBlob + commandBytes + payloadBytes
  const bytes = new Uint8Array(size)
  const view = new DataView(bytes.buffer)
  const header = [0x52534350, 15, 1, 0, drawCount, commands.length, commandBytes, payloadBytes, 1, 0x1200]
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
    set(10, [0x821B1E94, 0x821B1EF4, 0][i])
    set(13, 0x1200)
    set(33, 2 << 16)
    set(53, index32 ? 0xC0000000 : 0x20000000)
    set(55, index32 ? 28 : 6)
    set(56, indexOffset)
    set(58, vertexBytes)
    set(59, 8)
    set(73, vertexBank)
    set(74, fragmentBank)
    set(75, booleanBank)
    set(78, 16)
    set(79, 16)
    set(92, 0x8899AABB)
    set(93, 0x44556677)
    set(168, 0xB)
    set(169, 0x2A)
  }
  let commandOffset = 0
  commands.forEach(([type, words], i) => {
    const base = commandTable + i * 16
    view.setUint32(base, type, true)
    view.setUint32(base + 8, words.length * 4, true)
    view.setUint32(base + 12, commandOffset, true)
    for (const word of words) {
      view.setUint32(commandBlob + commandOffset, word)
      commandOffset += 4
    }
  })
  const resolve = [4, 0x82001000, 0x1200, 1, 2, 3, 4, 5, 6]
  resolve.forEach((word, i) => view.setUint32(resolveTable + i * 4, word, true))
  const payload = size - payloadBytes
  const quad = [-0.8, -0.8, 0.8, -0.8, 0.8, 0.8, -0.8, 0.8]
  quad.forEach((value, i) => view.setFloat32(payload + i * 4, value, false))
  const triangle = [0, 1, 2]
  triangle.forEach((value, i) => view.setUint16(payload + vertexBytes + i * 2, value, false))
  const strip = [0, 1, 2, 0xFFFFFFFF, 0, 2, 3]
  strip.forEach((value, i) => {
    view.setUint32(payload + vertexBytes + 6 + i * 4, value, false)
  })
  view.setFloat32(payload + vertexBank, 1, false)
  view.setFloat32(payload + fragmentBank, 0.5, false)
  view.setUint32(payload + booleanBank, 0x100, false)
  return bytes
}
