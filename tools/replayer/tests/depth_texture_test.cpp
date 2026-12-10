#include "texture_decode.h"

#include <cassert>
#include <cmath>
#include <utility>

namespace {

void StoreBigEndian(std::vector<uint8_t>& bytes, size_t offset, uint32_t word) {
  bytes.at(offset) = uint8_t(word >> 24);
  bytes.at(offset + 1) = uint8_t(word >> 16);
  bytes.at(offset + 2) = uint8_t(word >> 8);
  bytes.at(offset + 3) = uint8_t(word);
}

}  // namespace

int main() {
  static constexpr uint32_t kTiled = 1u << 31;
  static constexpr uint32_t kSwap32 = 2u << 6;
  uint32_t fetch[6]{kTiled, 22 | kSwap32, 1 | (1 << 13), 0, 0, 0};
  std::vector<uint8_t> tile(24);
  // In this 32-pixel-pitch tile the first two visible rows start at byte
  // offsets 0 and 16. The stencil byte varies independently of depth.
  StoreBigEndian(tile, 0, 0x000000FF);
  StoreBigEndian(tile, 4, 0x80000011);
  StoreBigEndian(tile, 16, 0xFFFFFE80);
  StoreBigEndian(tile, 20, 0xFFFFFF00);
  rs::capture::DecodedTexture decoded;
  assert(rs::capture::DecodeGuestTexture("D24 tile", fetch, tile, decoded));
  assert(decoded.width == 2 && decoded.height == 2 && decoded.layers == 1);
  assert(decoded.depth.size() == 4 && decoded.depth[0] == 0.0f && decoded.depth[3] == 1.0f);
  assert(decoded.depth[1] > 0.5f && decoded.depth[2] < 1.0f);
  assert(decoded.rgba[3] == 255 && decoded.rgba[4] == 128);

  fetch[1] = 36 | kSwap32;
  StoreBigEndian(tile, 0, 0x3E800000);
  StoreBigEndian(tile, 4, 0x3F000000);
  StoreBigEndian(tile, 16, 0x3F400000);
  StoreBigEndian(tile, 20, 0x3F800000);
  assert(rs::capture::DecodeGuestTexture("R32 tile", fetch, tile, decoded));
  assert((decoded.depth == std::vector<float>{0.25f, 0.5f, 0.75f, 1.0f}));

  tile.pop_back();
  assert(!rs::capture::DecodeGuestTexture("truncated tile", fetch, std::move(tile), decoded));
  assert(decoded.depth.empty() && decoded.width == 0);

  fetch[0] = 0;
  fetch[2] = 0;
  std::vector<uint8_t> linear(4);
  StoreBigEndian(linear, 0, 0x3F200000);
  assert(rs::capture::DecodeGuestTexture("linear R32", fetch, linear, decoded));
  assert(decoded.depth.size() == 1 && decoded.depth[0] == 0.625f);
  fetch[1] = 6 | kSwap32;
  assert(rs::capture::DecodeGuestTexture("RGBA after depth", fetch, std::move(linear), decoded));
  assert(decoded.depth.empty() && decoded.rgba.size() == 4);
}
