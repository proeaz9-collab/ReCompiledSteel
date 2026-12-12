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
@vertex fn mesh(@location(0) position: vec3f, @location(1) uv: vec2f,
    @location(2) p0: vec4f, @location(3) p1: vec4f, @location(4) p2: vec4f,
    @location(5) p3: vec4f, @location(6) w0: vec4f, @location(7) w1: vec4f,
    @location(8) w2: vec4f, @location(9) normal: u32,
    @location(10) material: u32) -> Vertex {
  let v = vec4f(position, 1.0);
  let world = vec4f(dot(w0,v), dot(w1,v), dot(w2,v), 1.0);
  let clip = vec4f(dot(p0,world), dot(p1,world), dot(p2,world), dot(p3,world));
  // Signed 10:10:10 normals in the rigid vertex declaration. Keep the
  // identity path for crowd records and declarations without normals.
  if (material == 3u) {
    let tint = unpack4x8unorm(normal).bgra;
    return Vertex(clip, uv.yx, tint);
  }
  var light = 1.0;
  var gloss = 0.0;
  if (normal != 0u) {
    let raw = vec3i(vec3u(normal << 22u, normal << 12u, normal << 2u)) >> vec3u(22u);
    let n = vec3f(raw);
    let rotated = vec3f(dot(w0.xyz,n), dot(w1.xyz,n), dot(w2.xyz,n));
    let unit = rotated * inverseSqrt(max(dot(rotated, rotated), 0.001));
    let key = dot(unit, vec3f(-0.36,0.84,0.4));
    light = 0.74 + 0.61 * max(key,0.0);
    gloss = pow(max(key,0.0), 12.0);
  }
  return Vertex(clip, uv.yx, vec4f(light, gloss, f32(material), 1.0));
}
@fragment fn surface(v: Vertex) -> @location(0) vec4f {
  let texel = textureSample(image, linearSampler, v.uv);
  // The robot's BC3 atlas stores a material channel in alpha. Alpha
  // testing is still needed for the chain-link fence and other cutouts.
  if (v.color.z > 0.5) {
    let base = select(texel.rgb, vec3f(0.43,0.45,0.49), v.color.z > 1.5);
    let reflection = v.color.y * (0.16 + 0.46 * texel.a);
    return vec4f(base * v.color.x + reflection, 1.0);
  }
  if (texel.a < 0.1) { discard; }
  return vec4f(texel.rgb, 1.0);
}
@fragment fn beam(v: Vertex) -> @location(0) vec4f {
  let sampleColor = textureSample(image, linearSampler, v.uv);
  return vec4f(sampleColor.rgb * v.color.rgb, sampleColor.a * v.color.a * 0.28);
}
@fragment fn fragment(v: Vertex) -> @location(0) vec4f {
  return textureSample(image, linearSampler, v.uv) * v.color;
}`

// The 44-byte declaration carries the explicit weight of the first
// influence. The second weight is implicit. Transform normals without
// translation so highlights follow the moving armor.
export function skinVertex(view, src, palette, floats, dst, stride = 44) {
  const indices = view.getUint32(src + stride - 16)
  const a = indices & 255
  const b = indices >>> 8 & 255
  const t = stride === 32 ? 1 : view.getFloat32(src + 16)
  if (a >= 20 || !(t >= 0 && t <= 1) || (t !== 1 && b >= 20)) return -1
  const x = view.getFloat32(src), y = view.getFloat32(src + 4), z = view.getFloat32(src + 8)
  const packed = view.getUint32(src + stride - 12)
  const nx = packed << 22 >> 22, ny = packed << 12 >> 22, nz = packed << 2 >> 22
  let normal = 0
  for (let axis = 0; axis < 3; axis++) {
    const u = palette + a * 48 + axis * 16
    let m0 = view.getFloat32(u, true), m1 = view.getFloat32(u + 4, true)
    let m2 = view.getFloat32(u + 8, true), m3 = view.getFloat32(u + 12, true)
    if (t !== 1) {
      const v = palette + b * 48 + axis * 16
      m0 = t * m0 + (1-t) * view.getFloat32(v, true)
      m1 = t * m1 + (1-t) * view.getFloat32(v + 4, true)
      m2 = t * m2 + (1-t) * view.getFloat32(v + 8, true)
      m3 = t * m3 + (1-t) * view.getFloat32(v + 12, true)
    }
    floats[dst + axis] = x * m0 + y * m1 + z * m2 + m3
    const component = Math.round(nx * m0 + ny * m1 + nz * m2)
    normal |= (Math.max(-511, Math.min(511, component)) & 1023) << (axis * 10)
  }
  return normal
}

// A prepass can copy the rigid mesh to a different address. Compare
// the camera and full strip before suppressing any large unskinned copy.
export function sameArmorPass(a, b, shorts, words) {
  if (a.indexCount !== b.indexCount || a.baseVertex !== b.baseVertex) return false
  for (let i = 0; i < 16; ++i)
    if (words[a.matrix / 4 + i] !== words[b.matrix / 4 + i]) return false
  for (let i = 0; i < a.indexCount; ++i)
    if (shorts[a.ib / 2 + i] !== shorts[b.ib / 2 + i]) return false
  return true
}

export async function attachLiveRenderer(module, canvas, status, onFrame, loader = './load-texture.mjs', height = 720) {
  const { createTextureDecoder } = await import(loader)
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
  // The guest coordinate space stays 1280x720. All output widths keep
  // WebGPU copy rows aligned to 256 bytes, including software readback.
  const auto = height === 0
  let nextHeight = auto ? (software || readback ? 360 : 720) : height
  let width, depthTexture, depth, target, staging
  function resize(h) {
    if (![360, 540, 720, 1080].includes(h)) throw new RangeError('Invalid render height')
    height = h
    width = height * 16 / 9
    canvas.width = width
    canvas.height = height
    depthTexture?.destroy()
    depthTexture = device.createTexture({ size: [width, height], format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT })
    depth = depthTexture.createView()
    if (readback) {
      target?.destroy()
      staging?.destroy()
      target = device.createTexture({ size: [width, height], format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
      staging = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    } else context.configure({ device, format, alphaMode: 'opaque' })
  }
  resize(nextHeight)
  const program = device.createShaderModule({ code: shader })
  let pressure = 0, inFlight = 0
  const bindings = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
  ] })
  const layout = device.createPipelineLayout({ bindGroupLayouts: [bindings] })
  const meshDescriptor = {
    layout,
    vertex: { module: program, entryPoint: 'mesh', buffers: [
      { arrayStride: 24, attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float16x2' },
        { shaderLocation: 9, offset: 16, format: 'uint32' },
        { shaderLocation: 10, offset: 20, format: 'uint32' },
      ] },
      { arrayStride: 112, stepMode: 'instance', attributes: Array.from({ length: 7 },
        (_, i) => ({ shaderLocation: i + 2, offset: i * 16, format: 'float32x4' })) },
    ] },
    fragment: { module: program, entryPoint: 'surface', targets: [{ format }] },
    primitive: { topology: 'triangle-strip', stripIndexFormat: 'uint16' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less-equal' },
  }
  const meshPipeline = await device.createRenderPipelineAsync(meshDescriptor)
  const beamPipeline = await device.createRenderPipelineAsync({
    ...meshDescriptor,
    depthStencil: { ...meshDescriptor.depthStencil, depthWriteEnabled: false },
    fragment: { module: program, entryPoint: 'beam', targets: [{ format, blend: {
      color: { srcFactor: 'src-alpha', dstFactor: 'one' },
      alpha: { srcFactor: 'zero', dstFactor: 'one' },
    } }] },
  })
  const pipeline = await device.createRenderPipelineAsync({
    layout,
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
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
  const wrap = device.createSampler({ minFilter: 'linear', magFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' })
  const textures = new Map()
  let allocated = 0
  function upload({ width, height, rgba }, filtering = sampler) {
    const texture = device.createTexture({ size: [width, height], format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST })
    device.queue.writeTexture({ texture }, rgba, { bytesPerRow: width * 4 }, [width, height])
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: texture.createView() }, { binding: 1, resource: filtering },
    ] })
    return { texture, group, size: rgba.byteLength }
  }
  const white = upload({ width: 1, height: 1, rgba: new Uint8Array([255, 255, 255, 255]) })
  function material(view, start, mesh = false) {
    const length = view.getUint32(start + 12, true)
    if (!length) return white.group
    const hash = view.getBigUint64(start + 16, true)
    const key = mesh ? ~hash : hash
    let item = textures.get(key)
    if (!item) {
      const address = view.getUint32(start + 8, true)
      const bytes = new Uint8Array(36 + length)
      const header = new Uint32Array(bytes.buffer, 0, 9)
      header.set([0x52535458, 1])
      bytes.set(new Uint8Array(view.buffer, start + 24, 24), 8)
      header[8] = length
      bytes.set(new Uint8Array(view.buffer, address, length), 36)
      item = upload(decoder.decode(bytes), mesh ? wrap : sampler)
      allocated += item.size
    }
    textures.delete(key)
    textures.set(key, item)
    return item.group
  }

  let vertices = new Float32Array(4096)
  // Extended snapshots cap geometry at 16 MiB. Pack XYZ, half UV, matrices
  // and padded uint16 indices into a single aligned upload per frame.
  const storage = new ArrayBuffer(16 * 1024 * 1024)
  const floats = new Float32Array(storage)
  const words = new Uint32Array(storage)
  const shorts = new Uint16Array(storage)
  const geometry = device.createBuffer({ size: storage.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST })
  let buffer
  let frame
  let closed = false
  let presented = 0, lastCount = 0, lastTime = performance.now()
  const order = [0, 1, 2, 0, 2, 3]
  async function render(start) {
    const count = module._rs_draw_count()
    const view = new DataView(module.HEAPU8.buffer)
    const batches = []
    const streams = new Map()
    const armorPasses = []
    let used = 0, cursor = 0, meshes = 0
    for (let i = 0; i < count; ++i) {
      const record = start
      let size = view.getUint32(record, true)
      const stride = view.getUint32(record + 4, true)
      const scaleX = view.getFloat32(record + 48, true)
      const scaleY = view.getFloat32(record + 52, true)
      let data = record + 80
      start = data + stride * size
      if (stride === 28 || stride === 32 || stride === 44) {
        const indexCount = view.getUint32(start, true)
        const constants = start + 4
        const indices = constants + 112
        start = indices + Math.ceil(indexCount / 2) * 4
        const stream = view.getUint32(record + 56, true) * 64 + stride
        if (size >= 256) streams.set(stream, {size,data})
        if (!size) {
          const shared = streams.get(stream)
          if (!shared) continue
          data = shared.data
          size = shared.size
        }
        // Draws often reference a small slice of a shared vertex buffer.
        // Preserve strip restart and offset the original indices at draw time.
        let first = size, last = -1
        const ib = cursor
        const vb = ib + start - indices
        if (vb > storage.byteLength) continue
        for (let j = 0; j < indexCount; j++) {
          const index = view.getUint16(indices + j * 2)
          shorts[ib / 2 + j] = index
          if (index === 65535) continue
          if (index < first) first = index
          if (index > last) last = index
        }
        if (last < first || last >= size) continue
        // Legacy 2P snapshots contain only fetch slot zero. Distinguish
        // the observed 2048x1024 BC3 armor atlas from the 640x360
        // render target (no guest render-to-texture pass in this build).
        const formatId = view.getUint32(record + 28, true) & 63
        const dims = view.getUint32(record + 32, true)
        const w = (dims & 8191) + 1, h = ((dims >>> 13) & 8191) + 1
        // Exclude shadow and preview passes. They reuse the same geometry
        // but sample the previous render target or a stale audience atlas.
        const clipZ = view.getFloat32(constants + 44, true)
        const clipW = view.getFloat32(constants + 60, true)
        if ((clipZ === 750 && clipW === 1000) ||
            (formatId === 6 && w === 640 && h === 360) ||
            (clipW === 0 && clipZ === -1 && w === 512 && stride === 32)) continue
        const fallback = !view.getUint32(record + 12, true)
        const armor = stride !== 28 && formatId === 20 && w === 2048 && h === 1024
        if (stride === 44 && !armor) continue
        // Stage-light billboards and cones use vertex tint and additive
        // blending. Treating their BC3 masks as solid hides the fighters.
        const beam = stride === 32 && formatId === 20 && size <= 36 &&
          (w === 128 || w === 256) && (h === 128 || h === 256) &&
          (view.getFloat32(constants + 76, true) !== 0 ||
           view.getFloat32(constants + 92, true) !== 0 ||
           view.getFloat32(constants + 108, true) !== 0)
        const matrix = vb + (last - first + 1) * 24
        const end = matrix + 112
        if (end > storage.byteLength) continue
        const palette = view.getUint32(record + 48, true)
        const weighted = armor && palette && palette + 964 <= view.byteLength &&
          view.getUint32(palette + 960, true) === view.getUint32(record + 52, true)
        if (stride === 44 && !weighted) continue
        let valid = true
        for (let j = first; j <= last; j++) {
          const src = data + j * stride
          const dst = vb / 4 + (j - first) * 6
          if (weighted) {
            const normal = skinVertex(view, src, palette, floats, dst, stride)
            if (normal < 0) { valid = false; break }
            words[dst + 4] = normal
          } else {
            words[dst] = view.getUint32(src)
            words[dst + 1] = view.getUint32(src + 4)
            words[dst + 2] = view.getUint32(src + 8)
            words[dst + 4] = stride === 32 && (armor || fallback) ? view.getUint32(src + 20) : 0
          }
          words[dst + 3] = view.getUint32(src + stride - 4)
          if (beam) words[dst + 4] = view.getUint32(src + 24)
          words[dst + 5] = beam ? 3 : fallback ? 2 : armor ? 1 : 0
        }
        if (!valid || (weighted && view.getUint32(palette + 960, true) !== view.getUint32(record + 52, true))) continue
        for (let j = 0; j < 28; j++) words[matrix / 4 + j] = view.getUint32(constants + j * 4, true)
        if (weighted) floats.set([1,0,0,0,0,1,0,0,0,0,1,0],matrix/4+16)
        batches.push({ armor, beam, group: fallback ? white.group : material(view, record, true), indexCount, vb, matrix, ib, baseVertex: -first })
        if (armor) armorPasses.push(batches.at(-1))
        cursor = end
        meshes++
        continue
      }
      if (![12, 20].includes(stride) || Math.abs(scaleX * 1280 - 2) > 0.01 ||
          Math.abs(scaleY * 720 - 2) > 0.01) continue
      const group = stride === 12 ? white.group : material(view, record)
      const red = view.getFloat32(record + 64, true)
      const green = view.getFloat32(record + 68, true)
      const blue = view.getFloat32(record + 72, true)
      const alpha = view.getFloat32(record + 76, true)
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
          vertices[used++] = red
          vertices[used++] = green
          vertices[used++] = blue
          vertices[used++] = alpha
        }
      }
      // Only adjacent HUD draws can merge without changing transparency order.
      const previous = batches.at(-1)
      if (previous?.group === group && previous.first !== undefined) previous.count += used / 8 - first
      else batches.push({ group, first, count: used / 8 - first })
    }
    if (!used && !cursor) return
    if (nextHeight !== height) resize(nextHeight)
    if (cursor) device.queue.writeBuffer(geometry, 0, storage, 0, cursor)
    if (used && (!buffer || buffer.size < used * 4)) {
      buffer?.destroy()
      buffer = device.createBuffer({ size: vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST })
    }
    if (used) device.queue.writeBuffer(buffer, 0, vertices, 0, used)
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginRenderPass({ colorAttachments: [{
      view: (target ?? context.getCurrentTexture()).createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1],
    }], depthStencilAttachment: { view: depth, depthClearValue: 1,
      depthLoadOp: 'clear', depthStoreOp: 'discard' } })
    let activePipeline, activeGroup
    for (const batch of batches) {
      // A material pass may precede the color pass, sampling a stale
      // texture on the same robot stream. It must not write camera depth.
      if (!batch.armor && !batch.beam && batch.indexCount >= 128 &&
          armorPasses.some(pass => sameArmorPass(batch, pass, shorts, words))) continue
      const nextPipeline = batch.beam ? beamPipeline : batch.indexCount ? meshPipeline : pipeline
      if (activePipeline !== nextPipeline) {
        pass.setPipeline(nextPipeline)
        activePipeline = nextPipeline
        if (!batch.indexCount) pass.setVertexBuffer(0, buffer)
      }
      if (activeGroup !== batch.group) {
        pass.setBindGroup(0, batch.group)
        activeGroup = batch.group
      }
      if (batch.indexCount) {
        pass.setVertexBuffer(0, geometry, batch.vb, batch.matrix - batch.vb)
        pass.setVertexBuffer(1, geometry, batch.matrix, 112)
        pass.setIndexBuffer(geometry, 'uint16', batch.ib, batch.indexCount * 2)
        pass.drawIndexed(batch.indexCount, 1, 0, batch.baseVertex)
      } else {
        pass.draw(batch.count, 1, batch.first)
      }
    }
    pass.end()
    if (readback) encoder.copyTextureToBuffer({ texture: target },
      { buffer: staging, bytesPerRow: width * 4 }, [width, height])
    device.queue.submit([encoder.finish()])
    if (!readback) {
      // Do not let slow adapters accumulate stale frames and input latency.
      inFlight++
      const done = () => { inFlight-- }
      device.queue.onSubmittedWorkDone().then(done, done)
    } else {
      await staging.mapAsync(GPUMapMode.READ)
      if (closed) return
      context.putImageData(new ImageData(new Uint8ClampedArray(staging.getMappedRange()), width, height), 0, 0)
      staging.unmap()
    }
    while (allocated > 64 * 1024 * 1024) {
      const [key, item] = textures.entries().next().value
      item.texture.destroy()
      allocated -= item.size
      textures.delete(key)
    }
    onFrame?.()
    canvas.hidden = false
    const now = performance.now()
    ++presented
    if (presented === 1 || now - lastTime >= 1000) {
      const rate = presented === 1 ? '…' : ((presented - lastCount) * 1000 / (now - lastTime)).toFixed(1)
      status.textContent = `WebGPU · ${height}p · ${rate} FPS · кадр ${presented} · 3D ${meshes} · текстур ${textures.size}`
      if (auto && presented > 1) {
        const fps = Number(rate)
        const visible = !document.hidden && now - lastTime < 2500
        const direction = visible ? (fps < 43 ? -1 : fps >= 57 ? 1 : 0) : 0
        pressure = direction * pressure > 0 ? pressure + direction : direction
        if (pressure <= -2 || pressure >= 6) {
          nextHeight = Math.min(720, Math.max(360, height + direction * 180))
          pressure = 0
        }
      }
      lastTime = now
      lastCount = presented
    }
  }
  function close() {
    closed = true
    cancelAnimationFrame(frame)
    if (!readback) context.unconfigure()
    device.destroy()
  }
  async function tick() {
    try {
      const address = inFlight < 2 ? module._rs_take_frame() : 0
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
