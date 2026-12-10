import { createWebGpuPresenter } from './presenter.mjs'

// Attach a single SDL canvas to this Wasm module. The upload consumes the
// Wasm pixels synchronously, so the guest can reuse its buffer immediately.
export async function attachWasmFramePresenter(module, canvas, { device, onPresented } = {}) {
  if (module.presentReXGlueRgba) throw new Error('This module already has a canvas presenter')
  const pending = () => false
  module.presentReXGlueRgba = pending
  let presenter
  try {
    presenter = await createWebGpuPresenter(canvas, { device, readable: Boolean(onPresented) })
  } catch (error) {
    delete module.presentReXGlueRgba
    throw error
  }
  device = presenter.device
  let texture
  let closed = false

  function submit(selector, pointer, bytes, width, height, pitch) {
    if (canvas.ownerDocument.querySelector(selector) !== canvas) return false
    const heap = module.HEAPU8
    const limit = device.limits.maxTextureDimension2D
    const rowBytes = width * 4
    const length = (height - 1) * pitch + rowBytes
    if (!(heap instanceof Uint8Array) || !Number.isInteger(width) || !Number.isInteger(height) ||
        !Number.isInteger(pitch) || !Number.isInteger(bytes) || width < 1 || height < 1 ||
        width > limit || height > limit || pitch < rowBytes || pitch % 4 !== 0 ||
        !Number.isSafeInteger(pointer) || pointer <= 0 || !Number.isSafeInteger(length) ||
        length > bytes || length > heap.length - pointer) {
      return false
    }

    if (!texture || texture.width !== width || texture.height !== height) {
      const resized = device.createTexture({
        size: [width, height], format: 'rgba8unorm',
        usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
      })
      texture?.destroy()
      texture = resized
    }
    device.queue.writeTexture({ texture }, heap.subarray(pointer, pointer + length), {
      bytesPerRow: pitch, rowsPerImage: height,
    }, [width, height])

    const surface = presenter.present(texture)
    onPresented?.(surface)
    return true
  }

  module.presentReXGlueRgba = submit
  return {
    device,
    close() {
      if (closed) return
      closed = true
      if (module.presentReXGlueRgba === submit) delete module.presentReXGlueRgba
      texture?.destroy()
      presenter.close()
    },
  }
}
