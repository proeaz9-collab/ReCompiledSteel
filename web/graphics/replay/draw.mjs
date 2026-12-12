import { uploadCaptureBuffer, uploadCaptureGeometry } from './capture.mjs'

const bankSize = 4096
const sharedOffset = 2 * bankSize
const sharedSize = 448
const booleanOffset = 320

function shaderConstants(draw, shared, specConstants) {
  const arena = new Uint8Array(sharedOffset + sharedSize)
  if (shared) arena.set(shared, sharedOffset)
  const output = new DataView(arena.buffer)
  for (const [bank, offset, size] of [
    [draw.constants.vertex, 0, bankSize],
    [draw.constants.fragment, bankSize, bankSize],
    [draw.constants.boolean, sharedOffset + booleanOffset, 32],
  ]) {
    if (!bank || bank.byteLength !== size) throw new Error('Draw is missing a constant snapshot')
    const input = new DataView(bank.buffer, bank.byteOffset, size)
    for (let address = 0; address < size; address += 4) {
      output.setUint32(offset + address, input.getUint32(address), true)
    }
  }
  const addresses = new Uint32Array([0, bankSize, sharedOffset, specConstants])
  return { arena, addresses }
}

function stageLayout(device, description, group, visibility) {
  const { textures, samplers } = description
  if ([...textures, ...samplers].some(entry => entry.group !== group)) {
    throw new Error('Unexpected shader binding group')
  }
  return device.createBindGroupLayout({
    entries: [
      ...textures.map(({ binding, dimension }) => ({
        binding, visibility, texture: { viewDimension: dimension },
      })),
      ...samplers.map(({ binding }) => ({
        binding, visibility, sampler: { type: 'filtering' },
      })),
    ],
  })
}

function addressMode(mode) {
  if (mode === 0) return 'repeat'
  if (mode === 1) return 'mirror-repeat'
  return 'clamp-to-edge'
}

// Shader modules and vertex layouts come from the caller. The resulting
// pipeline can be reused by draws with the same shaders and vertex layout.
export async function createCapturePipeline(device, { vertex, fragment, buffers, primitive, targets, depthStencil }) {
  const fragmentLayout = stageLayout(device, fragment.description, 1, GPUShaderStage.FRAGMENT)
  const vertexLayout = stageLayout(device, vertex.description, 2, GPUShaderStage.VERTEX)
  const visibility = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT
  const constantsLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility, buffer: { type: 'uniform' } },
      { binding: 1, visibility, buffer: { type: 'read-only-storage' } },
    ],
  })
  const pipeline = await device.createRenderPipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [constantsLayout, fragmentLayout, vertexLayout] }),
    vertex: { module: vertex.module, entryPoint: vertex.description.entryPoint, buffers },
    fragment: { module: fragment.module, entryPoint: fragment.description.entryPoint, targets },
    primitive,
    depthStencil,
  })
  const samplers = new Map()

  function textureBindings(layout, description, draw, resolveTexture) {
    const entries = description.textures.map(({ binding, slot, dimension }) => ({
      binding,
      resource: resolveTexture(draw.textures[slot], dimension, slot),
    }))
    entries.push(...description.samplers.map(({ binding, slot }) => {
      const clamp = (draw.textures[slot].format >>> 16) & 63
      if (!samplers.has(clamp)) {
        samplers.set(clamp, device.createSampler({
          addressModeU: addressMode(clamp & 7),
          addressModeV: addressMode(clamp >>> 3),
          magFilter: 'linear',
          minFilter: 'linear',
        }))
      }
      return { binding, resource: samplers.get(clamp) }
    }))
    return device.createBindGroup({ layout, entries })
  }

  return {
    // Resolve captured texture identities to GPUTextureViews. Texture
    // ownership stays with the caller. Upload before decoding the next draw.
    upload(draw, { resolveTexture, shared, specConstants = 0 } = {}) {
      const { addresses, arena } = shaderConstants(draw, shared, specConstants)
      const fragmentBindings = textureBindings(fragmentLayout, fragment.description, draw, resolveTexture)
      const vertexBindings = textureBindings(vertexLayout, vertex.description, draw, resolveTexture)
      const allocated = []
      let geometry
      try {
        const uniform = uploadCaptureBuffer(device, addresses, GPUBufferUsage.UNIFORM)
        allocated.push(uniform)
        const storage = uploadCaptureBuffer(device, arena, GPUBufferUsage.STORAGE)
        allocated.push(storage)
        const constants = device.createBindGroup({
          layout: constantsLayout,
          entries: [
            { binding: 0, resource: { buffer: uniform } },
            { binding: 1, resource: { buffer: storage } },
          ],
        })
        geometry = uploadCaptureGeometry(device, draw)
        return {
          draw(pass) {
            pass.setPipeline(pipeline)
            pass.setBindGroup(0, constants)
            pass.setBindGroup(1, fragmentBindings)
            pass.setBindGroup(2, vertexBindings)
            geometry.draw(pass)
          },
          destroy() {
            geometry.destroy()
            for (const buffer of allocated) buffer.destroy()
          },
        }
      } catch (error) {
        for (const buffer of allocated) buffer.destroy()
        throw error
      }
    },
  }
}

// Xenos RB_DEPTHCONTROL, RB_BLENDCONTROL and PA_SU_SC_MODE_CNTL values.
const comparisons = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always']
const blendOperations = ['add', 'subtract', 'min', 'max', 'reverse-subtract']
const blendFactors = {
  0: 'zero', 1: 'one', 4: 'src', 5: 'one-minus-src', 6: 'src-alpha',
  7: 'one-minus-src-alpha', 8: 'dst', 9: 'one-minus-dst', 10: 'dst-alpha',
  11: 'one-minus-dst-alpha', 12: 'constant', 13: 'one-minus-constant',
  14: 'constant', 15: 'one-minus-constant', 16: 'src-alpha-saturated',
}

function blendComponent(control) {
  const operation = blendOperations[(control >>> 5) & 7] ?? 'add'
  const ignoresFactors = operation === 'min' || operation === 'max'
  return {
    operation,
    srcFactor: ignoresFactors ? 'one' : blendFactors[control & 31] ?? 'one',
    dstFactor: ignoresFactors ? 'one' : blendFactors[(control >>> 8) & 31] ?? 'one',
  }
}

export function capturePipelineState(draw, { colorFormat, depthFormat, useCull = false }) {
  const state = draw.renderState
  const primitive = { topology: draw.topology }
  if (draw.topology === 'triangle-strip' && draw.indexFormat) primitive.stripIndexFormat = draw.indexFormat
  if (useCull) {
    const cull = state[7] & 3
    if (cull === 3) return null // WebGPU has no front-and-back cull mode.
    primitive.cullMode = ['none', 'front', 'back'][cull]
    primitive.frontFace = state[7] & 4 ? 'cw' : 'ccw'
  }
  const target = { format: colorFormat }
  if (state[10] >>> 31 && state[9]) {
    target.blend = { color: blendComponent(state[9]), alpha: blendComponent(state[9] >>> 16) }
  }
  const depthControl = state[2]
  const depthStencil = depthFormat && {
    format: depthFormat,
    depthWriteEnabled: Boolean(depthControl & 4),
    depthCompare: depthControl & 2 ? comparisons[(depthControl >>> 4) & 7] : 'always',
  }
  return { primitive, targets: [target], depthStencil }
}
