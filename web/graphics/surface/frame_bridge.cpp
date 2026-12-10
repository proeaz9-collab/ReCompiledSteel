#include "frame_bridge.h"

#include <emscripten/emscripten.h>

namespace realsteel::web {
namespace {

EM_JS(int, PresentRgbaOnCanvas,
      (const char* selector, const uint8_t* pixels, uint32_t bytes, uint32_t width,
       uint32_t height, uint32_t pitch), {
    const present = Module['presentReXGlueRgba'];
    if (!present) return 0;
    return present(UTF8ToString(Number(selector)), Number(pixels), bytes >>> 0,
                   width >>> 0, height >>> 0, pitch >>> 0) ? 1 : 0;
});

}  // namespace

bool PresentRgba(const rex::ui::WebCanvasSurface& surface, std::span<const uint8_t> pixels,
                 uint32_t width, uint32_t height, uint32_t pitch) {
    if (pixels.size() > UINT32_MAX) return false;
    return PresentRgbaOnCanvas(surface.canvas_selector().c_str(), pixels.data(),
                               static_cast<uint32_t>(pixels.size()), width, height, pitch) != 0;
}

}  // namespace realsteel::web
