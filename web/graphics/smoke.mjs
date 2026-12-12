import { makeTestTexture } from './fixture.mjs'
import { createTextureDecoder } from './load-texture.mjs'
import { createWebGpuPresenter, uploadRgbaTexture } from './presenter.mjs'

function check(value, message) {
  if (!value) throw new Error(message)
}

const samples = [
  [0, 0, '255,0,0,255'],
  [31, 0, '0,255,0,255'],
  [0, 15, '0,0,255,255'],
  [31, 15, '128,128,128,255'],
]

async function checkCanvas(surface, device, gammaCorrected = false) {
  const pitch = Math.ceil(surface.width * 4 / 256) * 256
  const readback = device.createBuffer({
    size: pitch * surface.height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  })
  try {
    const encoder = device.createCommandEncoder()
    encoder.copyTextureToBuffer({ texture: surface }, { buffer: readback, bytesPerRow: pitch }, [
      surface.width, surface.height,
    ])
    device.queue.submit([encoder.finish()])
    await readback.mapAsync(GPUMapMode.READ)
    const rgba = new Uint8Array(readback.getMappedRange())
    function pixel(x, y) {
      const offset = y * pitch + x * 4
      const channels = rgba.slice(offset, offset + 4)
      if (surface.format.startsWith('bgra')) [channels[0], channels[2]] = [channels[2], channels[0]]
      return channels.join()
    }
    for (const [x, y, expected] of samples) {
      const actual = pixel(x * 10 + 5, y * 10 + 45)
      const output = gammaCorrected && x === 31 && y === 15 ? '64,64,64,255' : expected
      check(actual === output, `WebGPU pixel mismatch: ${actual} instead of ${output}`)
    }
    check(pixel(10, 10) === '0,0,0,255', 'Missing letterbox')
  } finally {
    readback.destroy()
  }
}

async function run() {
  const decoder = await createTextureDecoder()
  const file = makeTestTexture()
  const decoded = decoder.decode(file)
  check(decoded.width === 32 && decoded.height === 16 && decoded.layers === 1, 'Unexpected RSTX dimensions')
  for (const [x, y, expected] of samples) {
    const offset = (y * decoded.width + x) * 4
    check(decoded.rgba.subarray(offset, offset + 4).join() === expected, 'RSTX pixel mismatch')
  }

  if (typeof document !== 'undefined') {
    const canvas = document.querySelector('canvas')
    const renderer = await createWebGpuPresenter(canvas, { readable: true })
    renderer.device.pushErrorScope('validation')
    const texture = uploadRgbaTexture(renderer.device, decoded)
    try {
      await checkCanvas(renderer.present(texture), renderer.device)
      await checkCanvas(renderer.present(texture, { gamma: 2 }), renderer.device, true)
    } finally {
      texture.destroy()
      const validationError = await renderer.device.popErrorScope()
      if (validationError) throw validationError
    }
  }

  try {
    decoder.decode(file.subarray(0, -1))
  } catch (error) {
    check(error.message === 'Unsupported or malformed RSTX texture', 'Unexpected decode error')
    return typeof document === 'undefined' ? 'RSTX decoder passed' : 'RSTX to WebGPU canvas passed'
  }
  throw new Error('Malformed RSTX was accepted')
}

if (typeof document === 'undefined') {
  console.log(await run())
} else {
  const status = document.querySelector('output')
  try {
    if (new URLSearchParams(location.search).has('readback')) await (await import('./live-smoke.mjs')).checkLiveFrame()
    status.textContent = await run()
  } catch (error) {
    status.textContent = error.message
    throw error
  }
}
