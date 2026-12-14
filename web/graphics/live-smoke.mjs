// Open smoke.html?readback to verify live records without any game files.
import { attachLiveRenderer } from './live.mjs'
import { makeTestTexture } from './fixture.mjs'

export async function checkLiveFrame() {
  await checkMode(false)
  await checkMode(true)
}

async function checkMode(performanceMode) {
  const heap = new Uint8Array(8192)
  const view = new DataView(heap.buffer)
  const texture = makeTestTexture()
  heap.set(texture.subarray(36), 4096)
  let at = 16
  // Green foreground geometry must occlude a white strip drawn afterwards.
  // Two green strips share a draw with different transforms.
  // A fourth malformed strip must be skipped without losing the HUD.
  for (const [stride, z, bad, dx=0] of [[32, 0.2, false], [32, 0.2, false, 0.75], [28, 0.8, false], [32, 0, true]]) {
    const header = new Uint32Array(heap.buffer, at, 20)
    header.set([5, stride])
    if (z === 0.2) {
      header.set([4096, texture.length - 36, 1, 0], 2)
      heap.set(texture.subarray(8, 32), at + 24)
    }
    // Skip one unused vertex on each side of the indexed range.
    at += 80 + stride
    for (const [x, y] of [[-1, 0], [1, 0], [0, 1]]) {
      view.setFloat32(at, x)
      view.setFloat32(at + 4, y)
      view.setFloat32(at + 8, z)
      // Guest word contains U=0.75 in the high half, V=0.25 in the low half.
      view.setUint32(at + stride - 4, 0x3a003400)
      at += stride
    }
    at += stride
    view.setUint32(at, 3, true)
    const matrix = new Float32Array(heap.buffer, at + 4, 28)
    for (const i of [0, 5, 10, 15, 16, 21, 26]) matrix[i] = 1
    matrix[19] = dx
    at += 116
    view.setUint16(at, 1)
    view.setUint16(at + 2, 2)
    view.setUint16(at + 4, bad ? 5 : 3)
    at += 8
  }
  // Two armor strips share the fallback binding and draw. The first is
  // rigid, the second blends two bones. Both start at the same position.
  for (const stride of [32,44]) {
    const palette = stride === 32 ? 6144 : 7168
    const header = new Uint32Array(heap.buffer,at,20)
    header.set([3,stride])
    header[7] = 20
    header[8] = 2047 | (1023 << 13)
    header[12] = palette
    header[13] = 1
    view.setUint32(palette+960,1,true)
    const bones = new Float32Array(heap.buffer,palette,240)
    for (const i of [0,5,10,12,17,22]) bones[i] = 1
    bones[3] = stride === 32 ? -0.5 : 0.125
    bones[15] = 0.625
    at += 80
    for (const [x,y] of [[-0.2,-0.75],[0.2,-0.75],[0,-0.25]]) {
      view.setFloat32(at,x)
      view.setFloat32(at+4,y)
      view.setFloat32(at+8,0.25)
      view.setFloat32(at+16,0.25)
      view.setUint32(at+stride-16,0x100)
      at += stride
    }
    view.setUint32(at,3,true)
    const matrix = new Float32Array(heap.buffer,at+4,28)
    for (const i of [0,5,10,15]) matrix[i] = 1
    at += 116
    for (let i=0;i<3;i++) view.setUint16(at+2*i,i)
    at += 8
  }
  new Uint32Array(heap.buffer, at, 2).set([4, 12])
  new Float32Array(heap.buffer, at + 48, 8).set([2 / 1280, 2 / 720, 0, 0, 0, 1, 0, 1])
  for (const [x, y] of [[0, 0], [100, 0], [100, 100], [0, 100]]) {
    view.setFloat32(at + 80, x)
    view.setFloat32(at + 84, y)
    at += 12
  }
  const canvas = document.createElement('canvas')
  const status = document.createElement('output')
  let pending = true
  const close = await attachLiveRenderer({
    HEAPU8: heap, _rs_draw_count: () => 7,
    _rs_take_frame() { if (pending) { pending = false; return 16 } return 0 },
  }, canvas, status, undefined, undefined, 720, null, null, null, performanceMode)
  try {
    for (let i = 0; i < 200 && !status.textContent; i++) await new Promise(r => setTimeout(r, 25))
    if (!status.textContent.includes('3D 5 → 2 ·')) throw new Error('Live strips failed. ' + status.textContent)
    const ctx = canvas.getContext('2d')
    for (const x of [320,960]) {
      if (ctx.getImageData(x,540,1,1).data[0] < 40) throw new Error('Missing skinned strip at ' + x)
    }
    for (const [x, y, rgb] of [[640, 180, '0,255,0'], [1120, 180, '0,255,0'], [640, 540, '0,0,0'], [50, 50, '0,255,0']]) {
      if (ctx.getImageData(x, y, 1, 1).data.slice(0, 3).join() !== rgb) throw new Error('Live pixel mismatch at ' + [x, y])
    }
  } finally {
    close()
  }
}
