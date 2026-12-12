#include "realsteel_init.h"
#include "strip_range.h"
#include "skinned_strip.h"
#include <memory>
#include "rexglue_memory.h"
#include <emscripten/emscripten.h>
#include <xxhash.h>

#include <algorithm>
#include <array>
#include <mutex>
#include <vector>

namespace {
using namespace realsteel::web;
struct Draw {
    uint32_t address, count, stride;
    std::array<uint32_t, 6> fetch;
    std::array<uint32_t, 8> constants;
    unsigned indices = 0, indexCount = 0;
    std::array<uint32_t, 28> matrix{};
    std::unique_ptr<BonePalette> bones{};
};
struct Texture {
    std::array<uint32_t, 6> fetch;
    uint64_t hash;
    std::vector<uint8_t> data;
};
struct Frame {
    std::vector<uint32_t> words;
    std::vector<Texture> textures;
    unsigned count = 0;
    unsigned texture_bytes = 0;
};

std::mutex frame_mutex;
std::vector<Draw> draws;
GuestMemory* memory = nullptr;
Frame latest, reading, building;

// Match the native texture capture's pitch and macro-tile padding. Copy
// each bound surface once per frame, while guest allocations are live.
unsigned snapshotTexture(const Draw& draw) {
    const auto& f = draw.fetch;
    const unsigned phys = f[1] & 0x1ffff000u;
    if (!phys || (f[0] & 1) || ((f[5] >> 9) & 3) != 1) return 0;
    auto& textures = building.textures;
    for (unsigned i = 0; i < textures.size(); ++i)
        if (textures[i].fetch == f) return i + 1;
    const unsigned format = f[1] & 63;
    const unsigned width = (f[2] & 8191) + 1;
    const unsigned height = ((f[2] >> 13) & 8191) + 1;
    const unsigned pitch = std::max(width, ((f[0] >> 22) & 511) * 32);
    const auto align = [](unsigned n) { return (n + 31) & ~31u; };
    unsigned bytes;
    if (format >= 18 && format <= 20) {
        const bool tiled = f[0] >> 31;
        const unsigned columns = tiled ? align((pitch + 3) / 4) : align(pitch) / 4;
        const unsigned rows = tiled ? align((height + 3) / 4) : align(height) / 4;
        bytes = columns * rows * (format == 18 ? 8 : 16);
    } else if (format == 6 || format == 15) {
        bytes = align(pitch) * align(height) * (format == 6 ? 4 : 2);
    } else return 0;
    // Leave 16 MiB for HUD textures when a scene has many materials.
    const unsigned limit = (draw.indices ? 32 : 48) * 1024 * 1024;
    if (bytes + building.texture_bytes > limit || bytes > 0x20000000 - phys) return 0;
    Texture texture{f, 0, std::vector<uint8_t>(bytes)};
    if (!memory->ReadBytes(0xA0000000u | phys, texture.data)) return 0;
    texture.hash = XXH64(texture.data.data(), bytes, XXH64(f.data(), 24, 0));
    building.texture_bytes += bytes;
    textures.push_back(std::move(texture));
    return textures.size();
}

// BeginVertices returns a buffer the caller fills after returning. Copy its
// final contents on the guest's present thread before it can be reused.
}  // namespace

void PublishGuestFrame() {
    std::lock_guard lock(frame_mutex);
    // When the browser is busy presenting a previous frame, avoid making
    // another large copy of the same textures on every guest swap.
    if (latest.count) {
        draws.clear();
        return;
    }
    building.words.clear();
    building.count = 0;
    building.textures.clear();
    building.texture_bytes = 0;
    unsigned meshBytes = 0;
    std::vector<uint8_t> strip, weighted;
    for (const auto& draw : draws) {
        const auto start = building.words.size();
        unsigned first = 0, count = draw.count;
        if (draw.indices) {
            strip.resize(draw.indexCount * 2);
            if (!memory->ReadBytes(draw.indices, strip) ||
                !realsteel::web::RebaseStrip(strip, draw.count, first, count)) continue;
        }
        const unsigned outputStride = draw.bones ? 32 : draw.stride;
        const unsigned bytes = count * outputStride;
        // Header, raw vertices, optional count + 7 float4 rows + BE16 indices.
        const unsigned extra = draw.indices ? 1 + draw.matrix.size() + (draw.indexCount + 1) / 2 : 0;
        if (draw.indices && meshBytes + bytes + extra * 4 > 8 * 1024 * 1024) continue;
        if (start + 20 + extra + bytes / 4 > 3 * 1024 * 1024) break;
        auto& words = building.words;
        words.push_back(count);
        words.push_back(outputStride);
        const unsigned id = draw.stride != 12 ? snapshotTexture(draw) : 0;
        if (draw.stride == 20 && !id) {
            words.resize(start);
            continue;
        }
        const auto* texture = id ? &building.textures[id - 1] : nullptr;
        words.push_back(texture ? reinterpret_cast<uintptr_t>(texture->data.data()) : 0);
        words.push_back(texture ? texture->data.size() : 0);
        words.push_back(texture ? uint32_t(texture->hash) : 0);
        words.push_back(texture ? uint32_t(texture->hash >> 32) : 0);
        words.insert(words.end(), draw.fetch.begin(), draw.fetch.end());
        words.insert(words.end(), draw.constants.begin(), draw.constants.end());
        words.resize(start + 20 + bytes / 4);
        auto* dest = reinterpret_cast<uint8_t*>(words.data() + start + 20);
        const auto address = draw.address + first * draw.stride;
        if (draw.bones) {
            weighted.resize(count * 44);
            if (!memory->ReadBytes(address, weighted) ||
                !realsteel::web::SkinStrip(weighted, {dest, bytes}, *draw.bones)) {
                words.resize(start);
                continue;
            }
        } else if (!memory->ReadBytes(address, {dest, bytes})) {
            words.resize(start);
            continue;
        }
        if (draw.indices) {
            words.push_back(draw.indexCount);
            words.insert(words.end(), draw.matrix.begin(), draw.matrix.end());
            const auto indexStart = words.size();
            words.resize(start + 20 + bytes / 4 + extra);
            auto* indices = reinterpret_cast<uint8_t*>(words.data() + indexStart);
            std::copy(strip.begin(), strip.end(), indices);
            meshBytes += bytes + extra * 4;
        }
        ++building.count;
    }
    draws.clear();
    std::swap(building, latest);
}

extern "C" REX_FUNC(sub_82256C10) {
    const unsigned device = ctx.r3.u32, primitive = ctx.r4.u32;
    const unsigned count = ctx.r5.u32, stride = ctx.r6.u32;
    __imp__sub_82256C10(ctx, base);
    if (!device || !ctx.r3.u32 || primitive != 13 || !count || count % 4 ||
        count > 16384 || (stride != 12 && stride != 20)) return;
    Draw draw{ctx.r3.u32, count, stride, {}, {}};
    auto& guest = realsteel::web::CodegenMemory(base);
    for (unsigned i = 0; i < draw.fetch.size(); ++i)
        if (!guest.Load(device + 1152 + 4 * i, draw.fetch[i])) return;
    for (unsigned i = 0; i < draw.constants.size(); ++i)
        if (!guest.Load(device + 1920 + 4 * i, draw.constants[i])) return;
    std::lock_guard lock(frame_mutex);
    memory = &guest;
    if (draws.size() < 2048) draws.push_back(std::move(draw));
}

// Reading owns this storage until the browser requests another frame.
extern "C" EMSCRIPTEN_KEEPALIVE const uint32_t* rs_take_frame() {
    std::unique_lock lock(frame_mutex, std::try_to_lock);
    if (!lock || !latest.count) return nullptr;
    std::swap(reading, latest);
    latest.count = 0;
    return reading.words.data();
}
extern "C" EMSCRIPTEN_KEEPALIVE unsigned rs_draw_count() { return reading.count; }

namespace {
struct Stream {
    unsigned device, object, offset, stride;
};
thread_local Stream stream{};
}

extern "C" REX_FUNC(sub_82253260) {
    if (ctx.r4.u32 == 0)
        stream = {ctx.r3.u32, ctx.r5.u32, ctx.r6.u32, ctx.r7.u32};
    __imp__sub_82253260(ctx, base);
}

// Capture stream zero for 16-bit indexed triangle strips. Other vertex
// declarations and non-zero base vertices require their own fetch rules.
extern "C" REX_FUNC(sub_822570D0) {
    const unsigned device = ctx.r3.u32, primitive = ctx.r4.u32;
    const unsigned first = ctx.r6.u32, count = ctx.r7.u32, vertex = ctx.r5.u32;
    __imp__sub_822570D0(ctx, base);
    const auto [owner, vb, offset, stride] = stream;
    if (!device || owner != device || !vb || primitive != 6 || vertex ||
        count < 3 || count > 65535 || first > 65535 ||
        (stride != 32 && stride != 28 && stride != 44)) return;
    auto& guest = realsteel::web::CodegenMemory(base);
    uint32_t indexBytes, ib, flags, indices, vertices, size;
    if (!guest.Load(device + 12812, ib) || !ib || !guest.Load(ib, flags) ||
        (flags >> 31) || !guest.Load(ib + 28, indexBytes) ||
        2 * (first + count) > indexBytes || !guest.Load(ib + 24, indices) || !indices ||
        !guest.Load(vb + 24, vertices) || (vertices & 3) != 3 ||
        !guest.Load(vb + 28, size)) return;
    size &= 0x03fffffc;
    vertices &= ~3u;
    if (offset >= size || !vertices || vertices > UINT32_MAX - size ||
        indices > UINT32_MAX - 2 * (first + count)) return;
    const unsigned vertexCount = (size - offset) / stride;
    if (!vertexCount || vertexCount > 65535) return;
    Draw draw{vertices + offset, vertexCount, stride, {}, {}};
    draw.indices = indices + 2 * first;
    draw.indexCount = count;
    for (unsigned i = 0; i < draw.fetch.size(); ++i)
        if (!guest.Load(device + 1152 + 4 * i, draw.fetch[i])) return;
    // The rigid draws use c54..57 for view-projection and c74..76 for world.
    for (unsigned i = 0; i < draw.matrix.size(); ++i) {
        const unsigned word = i < 16 ? 54 * 4 + i : 74 * 4 + (i - 16);
        if (!guest.Load(device + 1920 + 4 * word, draw.matrix[i])) return;
    }
    if (stride == 44) {
        draw.bones = std::make_unique<realsteel::web::BonePalette>();
        for (unsigned i = 0; i < draw.bones->size(); ++i)
            if (!guest.Load(device + 1920 + 4 * (74 * 4 + i), (*draw.bones)[i])) return;
        // SkinStrip already transforms the positions to world space.
        for (unsigned i = 0; i < 12; ++i)
            draw.matrix[16 + i] = (i % 5 == 0) ? 0x3f800000u : 0u;
    }
    std::lock_guard lock(frame_mutex);
    memory = &guest;
    if (draws.size() < 2048) draws.push_back(std::move(draw));
}
