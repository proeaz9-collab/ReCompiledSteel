import { createCaptureReader, uploadCaptureGeometry } from './capture.mjs'
import { makeCapture } from './fixture.mjs'

function assert(value, message) {
  if (!value) throw new Error(message)
}

async function checkGpu(draw) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU unavailable')
  const device = await adapter.requestDevice()
  const module = device.createShaderModule({ code: `
    @vertex fn vertex(@location(0) xy: vec2f) -> @builtin(position) vec4f {
      return vec4f(xy, 0.0, 1.0);
    }
    @fragment fn fragment() -> @location(0) vec4f {
      return vec4f(0.0, 0.5, 1.0, 1.0);
    }
  ` })
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: {
      module, entryPoint: 'vertex',
      buffers: [{ arrayStride: draw.streams[0].stride, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }],
    },
    fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba8unorm' }] },
    primitive: { topology: draw.topology },
  })
  const geometry = uploadCaptureGeometry(device, draw)
  const target = device.createTexture({
    size: [16, 16], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  })
  const readback = device.createBuffer({ size: 16 * 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  try {
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: target.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store',
      }],
    })
    pass.setPipeline(pipeline)
    geometry.draw(pass)
    pass.end()
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, [16, 16])
    device.queue.submit([encoder.finish()])
    await readback.mapAsync(GPUMapMode.READ)
    const pixels = new Uint8Array(readback.getMappedRange())
    assert(pixels.subarray(8 * 256 + 8 * 4, 8 * 256 + 9 * 4).join() === '0,128,255,255', 'Draw did not reach WebGPU')
    assert(pixels.subarray(0, 4).join() === '0,0,0,255', 'Invalid target clear')
  } finally {
    readback.destroy()
    target.destroy()
    geometry.destroy()
    device.destroy()
  }
}

async function run() {
  const reader = await createCaptureReader()
  const fixture = makeCapture()
  const { drawCount, commandCount } = reader.load(fixture)
  assert(drawCount === 3 && commandCount === 1, 'Unexpected capture header')
  const quad = reader.geometry(0)
  const vertex = new DataView(quad.streams[0].data.buffer, quad.streams[0].data.byteOffset)
  assert(Math.abs(vertex.getFloat32(0, true) + 0.8) < 0.0001, 'Vertex byte-order mismatch')
  assert(quad.viewport.join() === '0,0,16,16', 'Viewport mismatch')
  assert(quad.vertexShader === 0x2A0000000Bn, 'Shader identity mismatch')
  assert(quad.count === 6 && quad.indexFormat === 'uint32', 'Quad not expanded')
  const indices32 = draw => Array.from(new Uint32Array(draw.indices.buffer, draw.indices.byteOffset, draw.count))
  assert(indices32(quad).join() === '0,1,2,0,2,3', 'Quad topology mismatch')
  if (typeof document !== 'undefined') await checkGpu(quad)

  const triangle = reader.geometry(1)
  assert(triangle.indexFormat === 'uint16' && triangle.indices.join() === '0,0,1,0,2,0', 'Index byte-order mismatch')
  const strip = reader.geometry(2)
  assert(strip.topology === 'triangle-strip' && indices32(strip).join() === '0,1,2,4294967295,0,2,3', 'Strip restart mismatch')

  try {
    reader.load(fixture.subarray(0, fixture.length - 1))
  } catch (error) {
    assert(error.message.includes('Invalid RSCP'), 'Unexpected capture error')
    return typeof document === 'undefined' ? 'RSCP geometry passed' : 'RSCP geometry replayed through WebGPU'
  }
  throw new Error('Truncated capture was accepted')
}

if (typeof document === 'undefined') {
  console.log(await run())
} else {
  const status = document.querySelector('output')
  try {
    status.textContent = await run()
  } catch (error) {
    status.textContent = error.message
    throw error
  }
}
