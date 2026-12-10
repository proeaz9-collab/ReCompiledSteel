#include "frame_bridge.h"

#include <emscripten/emscripten.h>

#define SDL_MAIN_HANDLED
#include <SDL3/SDL.h>
#include <SDL3/SDL_main.h>

#include <algorithm>
#include <array>

namespace {
SDL_Window* window = nullptr;
}

extern "C" {

EMSCRIPTEN_KEEPALIVE
bool rs_open_canvas() {
    SDL_SetMainReady();
    SDL_SetHint(SDL_HINT_EMSCRIPTEN_CANVAS_SELECTOR, "#sdk-canvas");
    if (!SDL_Init(SDL_INIT_VIDEO)) return false;
    window = SDL_CreateWindow("ReXGlue WebGPU diagnostic", 320, 320, 0);
    return window != nullptr;
}

EMSCRIPTEN_KEEPALIVE
bool rs_submit_canvas_frame(unsigned frame) {
    if (!window) return false;
    rex::ui::WebCanvasSurface surface(window);
    uint32_t canvas_width = 0;
    uint32_t canvas_height = 0;
    if (!surface.GetSize(canvas_width, canvas_height) || canvas_width != 320 || canvas_height != 320) {
        return false;
    }
    const uint32_t width = frame == 1 ? 4 : 8;
    constexpr uint32_t height = 4;
    constexpr uint32_t pitch = 40;
    constexpr std::array<uint8_t, 4> red{255, 0, 0, 255};
    constexpr std::array<uint8_t, 4> blue{0, 0, 255, 255};
    constexpr std::array<uint8_t, 4> green{0, 255, 0, 255};
    std::array<uint8_t, height * pitch> pixels{};
    for (uint32_t y = 0; y < height; ++y) {
        for (uint32_t x = 0; x < width; ++x) {
            const auto& color = frame == 1 ? green : y < height / 2 ? red : blue;
            std::copy(color.begin(), color.end(), pixels.begin() + y * pitch + x * 4);
        }
    }
    const uint32_t bytes = frame == 2 ? pitch : pixels.size();
    return realsteel::web::PresentRgba(surface, {pixels.data(), bytes}, width, height, pitch);
}

EMSCRIPTEN_KEEPALIVE
void rs_close_canvas() {
    SDL_DestroyWindow(window);
    window = nullptr;
    SDL_Quit();
}

}  // extern "C"
