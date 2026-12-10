#pragma once

#include <cstdint>
#include <span>

#include <rex/ui/surface_web.h>

namespace realsteel::web {

// Call synchronously on the browser UI thread. The pixels only need to
// remain valid until this call returns.
bool PresentRgba(const rex::ui::WebCanvasSurface& surface, std::span<const uint8_t> pixels,
                 uint32_t width, uint32_t height, uint32_t pitch);

}  // namespace realsteel::web
