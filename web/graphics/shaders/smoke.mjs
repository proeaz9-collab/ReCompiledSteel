async function load(device, stage) {
  const [source, description] = await Promise.all([
    fetch(`${stage}.wgsl`).then(response => response.text()),
    fetch(`${stage}.json`).then(response => response.json()),
  ])
  return { module: device.createShaderModule({ code: source }), description }
}

function bufferWithData(device, bytes, usage) {
  const buffer = device.createBuffer({ size: bytes.byteLength, usage: usage | GPUBufferUsage.COPY_DST })
  device.queue.writeBuffer(buffer, 0, bytes)
  return buffer
}

function stageTextures(device, pipeline, description, rgba) {
  const [texture] = description.textures
  const [sampler] = description.samplers
  const image = device.createTexture({
    size: [1, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  device.queue.writeTexture({ texture: image }, new Uint8Array(rgba), {}, [1, 1])
  return {
    image,
    group: texture.group,
    bindings: device.createBindGroup({
      layout: pipeline.getBindGroupLayout(texture.group),
      entries: [
        { binding: texture.binding, resource: image.createView() },
        { binding: sampler.binding, resource: device.createSampler() },
      ],
    }),
  }
}

async function run() {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU unavailable')
  const device = await adapter.requestDevice()
  const [vertex, fragment] = await Promise.all([load(device, 'vertex'), load(device, 'fragment')])
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: vertex.module, entryPoint: vertex.description.entryPoint },
    fragment: {
      module: fragment.module, entryPoint: fragment.description.entryPoint, targets: [{ format: 'rgba8unorm' }],
    },
  })

  const addresses = bufferWithData(device, new Uint32Array([0, 0, 0, 2]), GPUBufferUsage.UNIFORM)
  const arena = bufferWithData(device, new Float32Array([0, 0, 0, 0, 0.5, 1, 0.5, 1]), GPUBufferUsage.STORAGE)
  const constants = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: addresses } },
      { binding: 1, resource: { buffer: arena } },
    ],
  })
  const vertexTexture = stageTextures(device, pipeline, vertex.description, [255, 255, 255, 255])
  const fragmentTexture = stageTextures(device, pipeline, fragment.description, [255, 128, 64, 255])
  const target = device.createTexture({
    size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  })
  const readback = device.createBuffer({ size: 256 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  try {
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: target.createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    })
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, constants)
    pass.setBindGroup(vertexTexture.group, vertexTexture.bindings)
    pass.setBindGroup(fragmentTexture.group, fragmentTexture.bindings)
    pass.draw(3)
    pass.end()
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: 256 }, [4, 4])
    device.queue.submit([encoder.finish()])
    await readback.mapAsync(GPUMapMode.READ)
    const pixel = new Uint8Array(readback.getMappedRange(), 256 + 4, 4)
    if (Math.abs(pixel[0] - 128) > 1 || pixel[1] !== 128 || pixel[2] !== 32 || pixel[3] !== 255) {
      throw new Error(`Unexpected shaded pixel: ${pixel.join()}`)
    }
  } finally {
    readback.destroy()
    target.destroy()
    fragmentTexture.image.destroy()
    vertexTexture.image.destroy()
    arena.destroy()
    addresses.destroy()
    device.destroy()
  }
}

const status = document.querySelector('output')
try {
  await run()
  status.textContent = 'Translated shaders rendered correctly'
} catch (error) {
  status.textContent = error.message
  throw error
}
