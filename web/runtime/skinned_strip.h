#pragma once
#include <array>
#include <bit>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <span>

namespace realsteel::web {
// Experiment for the two-weight declaration in shader_library.cpp.
// Keep the frame ABI stable by emitting 32-byte world-space rigid vertices.
// The 20-entry palette limit comes from the JBOY mesh table.
using BonePalette = std::array<uint32_t, 20 * 12>;

inline bool SkinStrip(std::span<const uint8_t> source, std::span<uint8_t> dest,
                      const BonePalette& bones) {
    if (source.size() % 44 || source.size() / 44 * 32 != dest.size()) return false;
    auto load = [](const uint8_t* p) {
        uint32_t v;
        std::memcpy(&v, p, 4);
        if constexpr (std::endian::native == std::endian::little) v = std::byteswap(v);
        return std::bit_cast<float>(v);
    };
    for (size_t i = 0; i < source.size() / 44; ++i) {
        const auto* in = source.data() + i * 44;
        auto* out = dest.data() + i * 32;
        float p[3]{load(in), load(in + 4), load(in + 8)};
        float w[4]{load(in + 16), load(in + 20), load(in + 24), 0};
        w[3] = 1.f - w[0] - w[1] - w[2];
        float world[3]{};
        float total = 0;
        for (unsigned slot = 0; slot < 4; ++slot) {
            // UBYTE4 is stored as a big-endian word with slot zero in the low byte.
            const unsigned bone = in[31 - slot];
            if (!std::isfinite(w[slot]) || w[slot] < -0.001f || w[slot] > 1.001f) return false;
            if (w[slot] <= 0.00001f || bone == 255) continue;
            if (bone >= 20) return false;
            total += w[slot];
            for (unsigned row = 0; row < 3; ++row) {
                const uint32_t* m = bones.data() + 12 * bone + 4 * row;
                float v = std::bit_cast<float>(m[3]);
                for (unsigned col = 0; col < 3; ++col)
                    v += p[col] * std::bit_cast<float>(m[col]);
                world[row] += w[slot] * v;
            }
        }
        if (total < 0.999f) return false;
        std::memcpy(out, in, 16);
        std::memcpy(out + 16, in + 28, 16);
        for (unsigned row = 0; row < 3; ++row) {
            if (!std::isfinite(world[row])) return false;
            auto v = std::bit_cast<uint32_t>(world[row]);
            if constexpr (std::endian::native == std::endian::little) v = std::byteswap(v);
            std::memcpy(out + row * 4, &v, 4);
        }
    }
    return true;
}
}
