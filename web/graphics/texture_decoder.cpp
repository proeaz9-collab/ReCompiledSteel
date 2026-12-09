#include "texture_decode.h"

#include <array>
#include <cstdint>
#include <emscripten/emscripten.h>
#include <utility>
#include <vector>

namespace {
constexpr uint32_t kMagic = 0x52535458u;
constexpr unsigned kHeaderBytes = 36;
constexpr unsigned kMaxPayload = 64u * 1024 * 1024;
rs::capture::DecodedTexture decoded;

uint32_t ReadLittleEndian(const uint8_t* bytes) {
    return uint32_t(bytes[0]) | (uint32_t(bytes[1]) << 8) |
           (uint32_t(bytes[2]) << 16) | (uint32_t(bytes[3]) << 24);
}
}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE
bool rs_decode_texture(const uint8_t* bytes, unsigned length) {
    decoded = {};
    if (!bytes || length < kHeaderBytes || ReadLittleEndian(bytes) != kMagic ||
        ReadLittleEndian(bytes + 4) != 1) {
        return false;
    }
    const uint32_t payload = ReadLittleEndian(bytes + 32);
    if (payload == 0 || payload > kMaxPayload || payload > length - kHeaderBytes) return false;

    std::array<uint32_t, 6> fetch;
    for (unsigned i = 0; i < fetch.size(); ++i) {
        fetch[i] = ReadLittleEndian(bytes + 8 + i * 4);
    }

    // Limit the total decoded allocation, including all faces of a cubemap.
    const uint64_t width = (fetch[2] & 0x1FFF) + 1;
    const uint64_t height = ((fetch[2] >> 13) & 0x1FFF) + 1;
    const uint64_t layers = ((fetch[5] >> 9) & 0x3) == 3 ? 6 : 1;
    if (width * height * layers * 4 > 128u * 1024 * 1024) return false;

    auto raw = std::vector<uint8_t>(bytes + kHeaderBytes, bytes + kHeaderBytes + payload);
    return rs::capture::DecodeGuestTexture("browser texture", fetch.data(), std::move(raw), decoded);
}

EMSCRIPTEN_KEEPALIVE uint32_t rs_texture_width() { return decoded.width; }
EMSCRIPTEN_KEEPALIVE uint32_t rs_texture_height() { return decoded.height; }
EMSCRIPTEN_KEEPALIVE uint32_t rs_texture_layers() { return decoded.layers; }
EMSCRIPTEN_KEEPALIVE const uint8_t* rs_texture_pixels() { return decoded.rgba.data(); }

}  // extern "C"
