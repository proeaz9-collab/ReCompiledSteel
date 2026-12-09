// SDR presentation pass corresponding to tools/replayer/present_shaders.hlsl.
const shader = `
struct Params {
    gamma: f32,
    sharpen: f32,
    texel: vec2f,
}
struct Varyings {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
}
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var source_sampler: sampler;
@group(0) @binding(2) var<uniform> params: Params;

@vertex fn vertex(@builtin(vertex_index) index: u32) -> Varyings {
    let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return Varyings(vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), uv);
}

@fragment fn fragment(v: Varyings) -> @location(0) vec4f {
    let uv = v.uv;
    let dx = vec2f(params.texel.x, 0.0);
    let dy = vec2f(0.0, params.texel.y);
    var c = textureSampleLevel(source, source_sampler, uv, 0.0).rgb;
    if (params.sharpen > 0.0) {
        let n = textureSampleLevel(source, source_sampler, uv - dy, 0.0).rgb;
        let s = textureSampleLevel(source, source_sampler, uv + dy, 0.0).rgb;
        let e = textureSampleLevel(source, source_sampler, uv + dx, 0.0).rgb;
        let w = textureSampleLevel(source, source_sampler, uv - dx, 0.0).rgb;
        let lo = min(c, min(min(n, s), min(e, w)));
        let hi = max(c, max(max(n, s), max(e, w)));
        let blur = (n + s + e + w) * 0.25;
        c = clamp(c + (c - blur) * (params.sharpen * 2.0), lo, hi);
    }
    return vec4f(pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(params.gamma)), 1.0);
}
`

export async function createWebGpuPresenter(canvas, { device, readable = false } = {}) {
  if (!navigator.gpu) throw new Error('WebGPU is unavailable')
  if (!device) {
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter) throw new Error('No WebGPU adapter is available')
    device = await adapter.requestDevice()
  }
  const context = canvas.getContext('webgpu')
  if (!context) throw new Error('Could not create a WebGPU canvas')

  const format = navigator.gpu.getPreferredCanvasFormat()
  const module = device.createShaderModule({ label: 'ReCompiled Steel SDR present shader', code: shader })
  const info = await module.getCompilationInfo()
  const errors = info.messages.filter(message => message.type === 'error')
  if (errors.length) throw new Error(errors.map(message => `${message.lineNum}: ${message.message}`).join('\n'))
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'vertex' },
    fragment: { module, entryPoint: 'fragment', targets: [{ format }] },
  })
  const params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
  const bindings = new WeakMap()
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | (readable ? GPUTextureUsage.COPY_SRC : 0)
  context.configure({ device, format, usage, alphaMode: 'opaque' })

  const values = new Float32Array(4)
  let active = true

  return {
    device,
    // An already-rendered, single-sample GPU texture can come directly from a
    // renderer using the same device, without any CPU readback.
    present(texture, { gamma = 1, sharpen = 0 } = {}) {
      if (!active) throw new Error('Presenter is closed')
      if (!Number.isFinite(gamma) || gamma <= 0 || !Number.isFinite(sharpen) || sharpen < 0 || sharpen > 1) {
        throw new RangeError('Invalid presentation settings')
      }
      let bindGroup = bindings.get(texture)
      if (!bindGroup) {
        bindGroup = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: texture.createView({ dimension: '2d' }) },
            { binding: 1, resource: sampler },
            { binding: 2, resource: { buffer: params } },
          ],
        })
        bindings.set(texture, bindGroup)
      }
      values[0] = gamma
      values[1] = sharpen
      values[2] = 1 / texture.width
      values[3] = 1 / texture.height
      device.queue.writeBuffer(params, 0, values)

      const surface = context.getCurrentTexture()
      const scale = Math.min(surface.width / texture.width, surface.height / texture.height)
      const width = Math.max(1, Math.min(surface.width, Math.round(texture.width * scale)))
      const height = Math.max(1, Math.min(surface.height, Math.round(texture.height * scale)))
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: surface.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        }],
      })
      pass.setViewport((surface.width - width) / 2, (surface.height - height) / 2, width, height, 0, 1)
      pass.setBindGroup(0, bindGroup)
      pass.setPipeline(pipeline)
      pass.draw(3)
      pass.end()
      device.queue.submit([encoder.finish()])
      // A diagnostic readback must be enqueued before the canvas is composited.
      return surface
    },
    close() {
      if (!active) return
      params.destroy()
      context.unconfigure()
      active = false
    },
  }
}

export function uploadRgbaTexture(device, { width, height, layers, rgba }, face = 0) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > device.limits.maxTextureDimension2D || height > device.limits.maxTextureDimension2D ||
      !Number.isInteger(layers) || !Number.isInteger(face) || face < 0 || face >= layers) {
    throw new RangeError('Invalid texture dimensions or face')
  }
  const stride = width * height * 4
  const offset = stride * face
  if (!(rgba instanceof Uint8Array) || offset + stride > rgba.length) {
    throw new RangeError('Incomplete texture pixels')
  }
  const texture = device.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  })
  device.queue.writeTexture(
    { texture }, rgba, { offset, bytesPerRow: width * 4, rowsPerImage: height }, [width, height],
  )
  return texture
}
