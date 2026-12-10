import createCanvasModule from './canvas.mjs'
import { attachWasmFramePresenter } from './frame_bridge.mjs'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function readPixels(device, surface, points) {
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
    return points.map(([x, y]) => {
      const offset = y * pitch + x * 4
      const pixel = rgba.slice(offset, offset + 4)
      if (surface.format.startsWith('bgra')) [pixel[0], pixel[2]] = [pixel[2], pixel[0]]
      return pixel.join()
    })
  } finally {
    readback.destroy()
  }
}

async function run() {
  const canvas = document.querySelector('canvas')
  const module = await createCanvasModule({ canvas })
  assert(module._rs_open_canvas(), 'SDL could not open its canvas')
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU unavailable')
  const device = await adapter.requestDevice()
  let readback
  let checking = true
  const bridge = await attachWasmFramePresenter(module, canvas, {
    device,
    onPresented(surface) {
      if (checking) readback = readPixels(device, surface, [[160, 40], [160, 120], [160, 200]])
    },
  })
  function close() {
    bridge.close()
    module._rs_close_canvas()
    device.destroy()
  }

  device.pushErrorScope('validation')
  try {
    assert(!module._rs_submit_canvas_frame(2) && !readback, 'A truncated Wasm frame was accepted')
    assert(module._rs_submit_canvas_frame(0), 'The first Wasm frame was rejected')
    assert((await readback).join(';') === '0,0,0,255;255,0,0,255;0,0,255,255',
      'Unexpected pixels in the letterboxed canvas frame')
    assert(module._rs_submit_canvas_frame(1), 'The resized Wasm frame was rejected')
    assert((await readback).every(pixel => pixel === '0,255,0,255'), 'Unexpected pixels after resizing')
    const validationError = await device.popErrorScope()
    if (validationError) throw validationError
    checking = false
    assert(module._rs_submit_canvas_frame(0), 'The display frame was rejected')
    window.addEventListener('pagehide', event => {
      if (!event.persisted) close()
    })
  } catch (error) {
    close()
    throw error
  }
}

const status = document.querySelector('output')
try {
  await run()
  status.textContent = 'Wasm frames presented on the SDL canvas through WebGPU'
} catch (error) {
  status.textContent = error.message
  throw error
}
