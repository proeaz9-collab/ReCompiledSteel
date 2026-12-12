#pragma once

#include <algorithm>
#include <cstdint>
#include <span>

namespace realsteel::web {
// Capture only the referenced part of a shared vertex buffer. The snapshot
// still carries big-endian indices, with strip restarts preserved.
inline bool RebaseStrip(std::span<uint8_t> indices, unsigned limit,
                        unsigned& first, unsigned& count) {
    if (indices.size() % 2) return false;
    first = limit;
    unsigned last = 0;
    for (size_t i = 0; i < indices.size(); i += 2) {
        const unsigned v = (unsigned(indices[i]) << 8) | indices[i+1];
        if (v == 0xffff) continue;
        if (v >= limit) return false;
        first = std::min(first, v);
        last = std::max(last, v);
    }
    if (first == limit) return false;
    count = last - first + 1;
    if (first) {
        for (size_t i = 0; i < indices.size(); i += 2) {
            const unsigned v = (unsigned(indices[i]) << 8) | indices[i+1];
            if (v == 0xffff) continue;
            indices[i] = uint8_t((v - first) >> 8);
            indices[i+1] = uint8_t(v - first);
        }
    }
    return true;
}
} // namespace realsteel::web
