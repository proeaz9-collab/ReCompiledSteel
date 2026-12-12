import { createTextureDecoder } from './load-texture.mjs'

const shader = `
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) color: vec4f,
}
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
@vertex fn vertex(@location(0) xy: vec2f, @location(1) uv: vec2f,
                  @location(2) color: vec4f) -> Vertex {
  return Vertex(vec4f(xy.x - 1.0, 1.0 - xy.y, 0.0, 1.0), uv, color);
}
@fragment fn fragment(v: Vertex) -> @location(0) vec4f {
  return textureSample(image, linearSampler, v.uv) * v.color;
}`

export async function attachLiveRenderer(module, canvas, status) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) throw new Error('WebGPU недоступний')
  const decoder = await createTextureDecoder()
  const device = await adapter.requestDevice()
  // Software adapters can render offscreen even when Chromium cannot
  // allocate a shared compositor surface for a WebGPU canvas.
  const software = adapter.info?.isFallbackAdapter || /swiftshader/i.test(adapter.info?.description ?? '')
  const readback = software || new URLSearchParams(location.search).has('readback')
  const context = canvas.getContext(readback ? '2d' : 'webgpu')
  const format = readback ? 'rgba8unorm' : navigator.gpu.getPreferredCanvasFormat()
  canvas.width = 1280
  canvas.height = 720
  let target, staging
  if (readback) {
    target = device.createTexture({ size: [1280, 720], format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
    staging = device.createBuffer({ size: 1280 * 720 * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  } else {
    context.configure({ device, format, alphaMode: 'opaque' })
  }
  const program = device.createShaderModule({ code: shader })
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module: program, entryPoint: 'vertex', buffers: [{
      arrayStride: 32, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x2' },
        { shaderLocation: 1, offset: 8, format: 'float32x2' },
        { shaderLocation: 2, offset: 16, format: 'float32x4' },
      ],
    }] },
    fragment: { module: program, entryPoint: 'fragment', targets: [{ format, blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    } }] },
  })
  const sampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' })
  const textures = new Map()
  let allocated = 0
  function upload({ width, height, rgba }) {
    const texture = device.createTexture({ size: [width, height], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
    device.queue.writeTexture({ texture }, rgba, { bytesPerRow: width * 4 }, [width, height])
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: texture.createView() }, { binding: 1, resource: sampler },
    ] })
    return { texture, group, size: rgba.byteLength }
  }
  const white = upload({ width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]) })
  function material(view, start) {
    const length = view.getUint32(start + 12, true)
    if (!length) return white.group
    const key = view.getBigUint64(start + 16, true)
    let item = textures.get(key)
    if (!item) {
      const address = view.getUint32(start + 8, true)
      const bytes = new Uint8Array(36 + length)
      const header = new Uint32Array(bytes.buffer, 0, 9)
      header.set([0x52535458, 1])
      bytes.set(new Uint8Array(view.buffer, start + 24, 24), 8)
      header[8] = length
      bytes.set(new Uint8Array(view.buffer, address, length), 36)
      item = upload(decoder.decode(bytes))
      allocated += item.size
    }
    textures.delete(key)
    textures.set(key, item)
    return item.group
  }

  let vertices = new Float32Array(4096)
  let buffer
  let frame
  let closed = false
  let presented = 0
  const order = [0, 1, 2, 0, 2, 3]
  async function render(start) {
    const count = module._rs_draw_count()
    const view = new DataView(module.HEAPU8.buffer)
    const batches = []
    let used = 0
    for (let i = 0; i < count; ++i) {
      const record = start
      const size = view.getUint32(record, true)
      const stride = view.getUint32(record + 4, true)
      const scaleX = view.getFloat32(record + 48, true)
      const scaleY = view.getFloat32(record + 52, true)
      const data = record + 80
      start = data + stride * size
      if (![12, 20].includes(stride) || Math.abs(scaleX * 1280 - 2) > 0.01 ||
          Math.abs(scaleY * 720 - 2) > 0.01) continue
      const group = stride === 12 ? white.group : material(view, record)
      const color = Array.from({ length: 4 }, (_, j) => view.getFloat32(record + 64 + j * 4, true))
      const required = used + size * 12
      if (required > vertices.length) {
        const larger = new Float32Array(Math.max(required, vertices.length * 2))
        larger.set(vertices)
        vertices = larger
      }
      const first = used / 8
      for (let quad = 0; quad < size; quad += 4) {
        for (const index of order) {
          const offset = data + (quad + index) * stride
          vertices[used++] = view.getFloat32(offset) * scaleX
          vertices[used++] = view.getFloat32(offset + 4) * scaleY
          vertices[used++] = stride === 20 ? view.getFloat32(offset + 12) : 0
          vertices[used++] = stride === 20 ? view.getFloat32(offset + 16) : 0
          vertices.set(color, used)
          used += 4
        }
      }
      batches.push({ group, first, count: used / 8 - first })
    }
    if (!used) return
    if (!buffer || buffer.size < used * 4) {
      buffer?.destroy()
      buffer = device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
    }
    device.queue.writeBuffer(buffer, 0, vertices.subarray(0, used))
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: (target ?? context.getCurrentTexture()).createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1],
    }] })
    pass.setPipeline(pipeline)
    pass.setVertexBuffer(0, buffer)
    for (const batch of batches) {
      pass.setBindGroup(0, batch.group)
      pass.draw(batch.count, 1, batch.first)
    }
    pass.end()
    if (readback) encoder.copyTextureToBuffer({ texture: target },
      { buffer: staging, bytesPerRow: 1280 * 4 }, [1280, 720])
    device.queue.submit([encoder.finish()])
    if (readback) {
      await staging.mapAsync(GPUMapMode.READ)
      if (closed) return
      context.putImageData(new ImageData(new Uint8ClampedArray(staging.getMappedRange()), 1280, 720), 0, 0)
      staging.unmap()
    }
    while (allocated > 64 * 1024 * 1024) {
      const [key, item] = textures.entries().next().value
      item.texture.destroy()
      allocated -= item.size
      textures.delete(key)
    }
    canvas.hidden = false
    if (++presented % 30 === 1) status.textContent = `WebGPU · кадр ${presented} · викликів малювання ${batches.length} · текстур ${textures.size}`
  }
  function close() {
    closed = true
    cancelAnimationFrame(frame)
    if (!readback) context.unconfigure()
    device.destroy()
  }
  async function tick() {
    try {
      const address = module._rs_take_frame()
      if (address) await render(address)
      if (closed) return
      frame = requestAnimationFrame(tick)
    } catch (error) {
      if (closed) return
      status.textContent = 'Помилка WebGPU. ' + error.message
      close()
    }
  }
  device.lost.then(info => {
    if (closed) return
    status.textContent = 'Втрачено пристрій WebGPU. ' + info.message
    close()
  })
  tick()
  return close
}
