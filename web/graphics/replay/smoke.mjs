import { createCaptureReader } from './capture.mjs'
import { capturePipelineState, createCapturePipeline } from './draw.mjs'
import { makeCapture } from './fixture.mjs'

function assert(value, message) {
  if (!value) throw new Error(message)
}

async function checkGpu(reader, operations, canvas) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU unavailable')
  const device = await adapter.requestDevice()
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var<uniform> addresses: vec4u;
    @group(0) @binding(1) var<storage, read> arena: array<u32>;
    @group(1) @binding(0) var image: texture_2d<f32>;
    @group(1) @binding(60) var imageSampler: sampler;
    @vertex fn vertex(@location(0) xy: vec2f) -> @builtin(position) vec4f {
      return vec4f(xy * bitcast<f32>(arena[addresses.x / 4]), 0.0, 1.0);
    }
    @fragment fn fragment() -> @location(0) vec4f {
      if (arena[(addresses.z + 320) / 4] != 256 || addresses.w != 2) {
        return vec4f(1.0, 0.0, 0.0, 1.0);
      }
      let color = textureSample(image, imageSampler, vec2f(0.5));
      return vec4f(color.r, color.g * bitcast<f32>(arena[addresses.y / 4]), color.b, color.a);
    }
  ` })
  const pipelineOptions = {
    vertex: { module, description: { entryPoint: 'vertex', textures: [], samplers: [] } },
    fragment: { module, description: {
      entryPoint: 'fragment',
      textures: [{ group: 1, binding: 0, slot: 0, dimension: '2d' }],
      samplers: [{ group: 1, binding: 60, slot: 0 }],
    } },
    buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }],
  }
  const createPipeline = draw => createCapturePipeline(device, {
    ...pipelineOptions,
    ...capturePipelineState(draw, { colorFormat: 'rgba8unorm' }),
  })
  const [listPipeline, stripPipeline] = await Promise.all([
    createPipeline(reader.geometry(0)),
    createPipeline(reader.geometry(2)),
  ])
  const texture = device.createTexture({
    size: [1, 1], format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  device.queue.writeTexture({ texture }, new Uint8Array([0, 255, 255, 255]), {}, [1, 1])
  const size = [16, 16]
  const targets = new Map([0x7000, 0x8000].map(key => [key, device.createTexture({
    size, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  })]))
  const resolved = device.createTexture({
    size, format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
  })
  const uploaded = []
  const readback = device.createBuffer({ size: 16 * 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  try {
    const encoder = device.createCommandEncoder()
    let target
    let pass
    let sampled = texture
    let viewport = [0, 0, ...size]
    let clear = [0, 0, 0, 1]
    for (const operation of operations) {
      switch (operation.type) {
        case 'target':
          assert(!pass, 'Target changed inside a pass')
          target = targets.get(operation.key)
          viewport = [0, 0, ...size]
          break
        case 'viewport':
          viewport = operation.rect
          break
        case 'clear':
          clear = [16, 8, 0, 24].map(shift => ((operation.argb >>> shift) & 255) / 255)
          break
        case 'endPass':
          pass.end()
          pass = undefined
          break
        case 'resolve':
          assert(operation.physical === 0x1200, 'Unexpected resolve destination')
          encoder.copyTextureToTexture({ texture: target }, { texture: resolved }, size)
          sampled = resolved
          break
        case 'draw': {
          pass ??= encoder.beginRenderPass({ colorAttachments: [{
            view: target.createView(), clearValue: clear, loadOp: 'clear', storeOp: 'store',
          }] })
          pass.setViewport(...viewport, 0, 1)
          const draw = reader.geometry(operation.index, operation.command)
          const pipeline = draw.topology === 'triangle-strip' ? stripPipeline : listPipeline
          const entry = pipeline.upload(draw, {
            specConstants: 2,
            resolveTexture({ id, hash }, dimension, slot) {
              assert(id === 0x1200 && hash === 0x445566778899AABbn && dimension === '2d' && slot === 0,
                'Unexpected texture lookup')
              return sampled.createView()
            },
          })
          uploaded.push(entry)
          entry.draw(pass)
          break
        }
      }
    }
    pass?.end()
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, size)
    device.queue.submit([encoder.finish()])
    await readback.mapAsync(GPUMapMode.READ)
    const pixels = new Uint8Array(readback.getMappedRange())
    const center = pixels.subarray(8 * 256 + 8 * 4, 8 * 256 + 9 * 4).join()
    assert(center === '0,64,255,255', `Unexpected shaded pixel after two passes: ${center}`)
    assert(pixels.subarray(0, 4).join() === '0,0,0,255', 'Invalid target clear')
    if (canvas) {
      const [width, height] = size
      const rgba = new Uint8ClampedArray(width * height * 4)
      for (let y = 0; y < height; y++) {
        rgba.set(pixels.subarray(y * 256, y * 256 + width * 4), y * width * 4)
      }
      canvas.width = width
      canvas.height = height
      canvas.getContext('2d').putImageData(new ImageData(rgba, width, height), 0, 0)
    }
  } finally {
    readback.destroy()
    for (const target of targets.values()) target.destroy()
    resolved.destroy()
    for (const draw of uploaded) draw.destroy()
    texture.destroy()
    device.destroy()
  }
}

export async function runReplayCheck(canvas) {
  const reader = await createCaptureReader()
  const fixture = makeCapture()
  const { drawCount, commandCount, resolveCount, frontBuffer } = reader.load(fixture)
  assert(drawCount === 3 && commandCount === 8 && resolveCount === 1 && frontBuffer === 0x1200,
    'Unexpected capture header')
  const operations = [...reader.renderOperations()]
  const expected = [
    { type: 'target', key: 0x7000 },
    { type: 'viewport', rect: [0, 0, 16, 16] },
    { type: 'clear', flags: 0x3f, argb: 0xff000000 },
    { type: 'draw', index: 0, command: 3 },
    { type: 'endPass' },
    { type: 'resolve', command: 4, texture: 0x82001000, physical: 0x1200, fetch: [1, 2, 3, 4, 5, 6] },
    { type: 'target', key: 0x8000 },
    { type: 'draw', index: 1, command: 6 },
    { type: 'draw', index: 2, command: 7 },
  ]
  assert(JSON.stringify(operations) === JSON.stringify(expected), 'Unexpected render operation order')
  const quad = reader.geometry(0)
  const vertex = new DataView(quad.streams[0].data.buffer, quad.streams[0].data.byteOffset)
  assert(Math.abs(vertex.getFloat32(0, true) + 0.8) < 0.0001, 'Vertex byte-order mismatch')
  assert(quad.viewport.join() === '0,0,16,16', 'Viewport mismatch')
  assert(quad.vertexShader === 0x2A0000000Bn, 'Shader identity mismatch')
  assert(quad.constants.boolean?.join(',') === new Uint8Array([0, 0, 1, 0, ...new Uint8Array(28)]).join(','),
    'Boolean constant snapshot mismatch')
  assert(quad.textures[0].id === 0x1200 && quad.textures[0].format === 2 << 16 &&
    quad.textures[0].hash === 0x445566778899AABbn, 'Texture identity mismatch')
  assert(quad.count === 6 && quad.indexFormat === 'uint32', 'Quad not expanded')
  const indices32 = draw => Array.from(new Uint32Array(draw.indices.buffer, draw.indices.byteOffset, draw.count))
  assert(indices32(quad).join() === '0,1,2,0,2,3', 'Quad topology mismatch')
  const triangle = reader.geometry(1)
  assert(triangle.indexFormat === 'uint16' && triangle.indices.join() === '0,0,1,0,2,0', 'Index byte-order mismatch')
  const strip = reader.geometry(2)
  assert(strip.topology === 'triangle-strip' && indices32(strip).join() === '0,1,2,4294967295,0,2,3', 'Strip restart mismatch')
  if (typeof document !== 'undefined') await checkGpu(reader, operations, canvas)

  const malformed = fixture.slice()
  const headerBytes = 40 + 256 * 16 * 2 + 32
  const missing = fixture.slice()
  new DataView(missing.buffer).setUint32(headerBytes + 73 * 4, 0xffffffff, true)
  reader.load(missing)
  assert(reader.geometry(0).constants.vertex === null, 'Missing constant snapshot was not preserved')
  const commandTable = headerBytes + 3 * 172 * 4
  const commandBlob = commandTable + 8 * 16 + 36
  const missingView = new DataView(missing.buffer)
  missingView.setUint32(40 + 16, 0x41800000)
  const viewportRecord = commandTable + 16
  const viewportPayload = commandBlob + missingView.getUint32(viewportRecord + 12, true)
  missingView.setUint32(viewportRecord, 20, true)
  missingView.setUint32(viewportPayload + 16, 1)
  missingView.setUint32(viewportPayload + 20, 0x42000000)
  reader.load(missing)
  const word = draw => new DataView(draw.constants.vertex.buffer, draw.constants.vertex.byteOffset).getUint32(16)
  assert(word(reader.geometry(0, 3)) === 0x42000000, 'Missing constant write fallback')
  assert(word(reader.geometry(0, 0)) === 0x41800000, 'Constant state did not reset for an earlier draw')
  const state = reader.geometry(0).renderState
  state[2] = 0x36 // z-test + z-write, less-equal
  state[7] = 6 // cull back, clockwise
  state[9] = 0x01010106 // source alpha / one, alpha one / one
  state[10] = 0x80000000
  const options = capturePipelineState({ ...strip, renderState: state }, {
    colorFormat: 'rgba8unorm', depthFormat: 'depth32float', useCull: true,
  })
  assert(options.depthStencil.depthCompare === 'less-equal' && options.depthStencil.depthWriteEnabled &&
    options.primitive.cullMode === 'back' && options.primitive.stripIndexFormat === 'uint32' &&
    options.targets[0].blend.color.srcFactor === 'src-alpha', 'Render-state translation mismatch')

  new DataView(malformed.buffer).setUint32(headerBytes + 73 * 4, malformed.length, true)
  reader.load(malformed)
  let snapshotError
  try {
    reader.geometry(0)
  } catch (error) {
    snapshotError = error
  }
  assert(snapshotError?.message.includes('Truncated draw constant snapshot'), 'Invalid snapshot was accepted')

  try {
    reader.load(fixture.subarray(0, fixture.length - 1))
  } catch (error) {
    assert(error.message.includes('Invalid RSCP'), 'Unexpected capture error')
    return typeof document === 'undefined' ? 'RSCP geometry passed' : 'RSCP geometry replayed through WebGPU'
  }
  throw new Error('Truncated capture was accepted')
}

if (typeof document === 'undefined') {
  console.log(await runReplayCheck())
} else if (document.querySelector('[data-replay-status]')) {
  const status = document.querySelector('[data-replay-status]')
  try {
    status.textContent = await runReplayCheck()
  } catch (error) {
    status.textContent = error.message
    throw error
  }
}
