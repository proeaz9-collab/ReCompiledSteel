#include "realsteel_init.h"
#include "strip_range.h"
#include "rexglue_memory.h"
#include <emscripten/emscripten.h>
#include <xxhash.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <memory>
#include <mutex>
#include <vector>

namespace {
using namespace realsteel::web;
using Palette = std::array<uint32_t, 241>;
std::atomic<bool> crowd{true};
struct Draw {
    uint32_t address, count, stride;
    std::array<uint32_t, 6> fetch;
    std::array<uint32_t, 8> constants;
    unsigned indices = 0, indexCount = 0;
    std::array<uint32_t, 28> matrix{};
    std::unique_ptr<Palette> bones;
};
struct Texture {
    std::array<uint32_t, 6> fetch;
    uint64_t hash;
    std::shared_ptr<uint8_t[]> data;
    unsigned size;
};
struct Frame {
    std::vector<uint32_t> words;
    std::vector<Texture> textures;
    std::vector<std::unique_ptr<Palette>> palettes;
    unsigned count = 0;
    unsigned texture_bytes = 0;
};

std::mutex frame_mutex;
std::vector<Draw> draws;
GuestMemory* memory = nullptr;
Frame latest, reading, building;
// Guest producers serialize on frame_mutex. The single browser consumer
// owns latest only while ready is true. Returning ownership also publishes
// the new reading slot for the producer's read-only texture comparisons.
std::atomic<bool> ready{false};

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
    const uint32_t address = 0xA0000000u | phys;
    // reading stays immutable while ready is false. Check every byte so reuse
    // also works for HUD atlases rewritten at the same guest address.
    for (const auto& previous : reading.textures) {
        if (previous.fetch != f || previous.size != bytes) continue;
        if (memory->MatchesBytes(address, {previous.data.get(), bytes})) {
            textures.push_back(previous);
            building.texture_bytes += bytes;
            return textures.size();
        }
        break;
    }
    Texture texture{f, 0, std::make_shared_for_overwrite<uint8_t[]>(bytes), bytes};
    if (!memory->ReadBytes(address, {texture.data.get(), bytes})) return 0;
    texture.hash = XXH64(texture.data.get(), bytes, XXH64(f.data(), 24, 0));
    building.texture_bytes += bytes;
    textures.push_back(std::move(texture));
    return textures.size();
}

// BeginVertices returns a buffer the caller fills after returning. Copy its
// final contents on the guest's present thread before it can be reused.
}  // namespace

extern "C" EMSCRIPTEN_KEEPALIVE void rs_set_crowd(int enabled) {
    crowd.store(enabled != 0, std::memory_order_relaxed);
}

bool PublishGuestFrame() {
    const double started = emscripten_get_now();
    std::lock_guard lock(frame_mutex);
    // When the browser is busy presenting a previous frame, avoid making
    // another large copy of the same textures on every guest swap.
    if (ready.load(std::memory_order_acquire)) {
        draws.clear();
        return false;
    }
    building.words.clear();
    building.count = 0;
    building.textures.clear();
    building.palettes.clear();
    building.texture_bytes = 0;
    unsigned meshBytes = 0;
    static std::vector<uint8_t> strip;  // Reuse capacity under frame_mutex.
    for (auto& draw : draws) {
        const auto start = building.words.size();
        unsigned first = 0, count = draw.count;
        if (draw.indices) {
            strip.resize(draw.indexCount * 2);
            if (!memory->ReadBytes(draw.indices, strip) ||
                !realsteel::web::RebaseStrip(strip, draw.count, first, count)) continue;
        }
        const unsigned bytes = count * draw.stride;
        // Header, raw vertices, optional count + 7 float4 rows + BE16 indices.
        const unsigned extra = draw.indices ? 1 + draw.matrix.size() + (draw.indexCount + 1) / 2 : 0;
        if (draw.indices && meshBytes + bytes + extra * 4 > 16 * 1024 * 1024) continue;
        if (start + 20 + extra + bytes / 4 > 5 * 1024 * 1024) break;
        auto& words = building.words;
        words.push_back(count);
        words.push_back(draw.stride);
        const unsigned id = draw.stride != 12 ? snapshotTexture(draw) : 0;
        if (draw.stride == 20 && !id) {
            words.resize(start);
            continue;
        }
        const auto* texture = id ? &building.textures[id - 1] : nullptr;
        words.push_back(texture ? reinterpret_cast<uintptr_t>(texture->data.get()) : 0);
        words.push_back(texture ? texture->size : 0);
        words.push_back(texture ? uint32_t(texture->hash) : 0);
        words.push_back(texture ? uint32_t(texture->hash >> 32) : 0);
        words.insert(words.end(), draw.fetch.begin(), draw.fetch.end());
        words.insert(words.end(), draw.constants.begin(), draw.constants.end());
        words.resize(start + 20 + bytes / 4);
        auto* dest = reinterpret_cast<uint8_t*>(words.data() + start + 20);
        if (!memory->ReadBytes(draw.address + first * draw.stride, {dest, bytes})) {
            words.resize(start);
            continue;
        }
        if (draw.indices) {
            // Keep the palette alive until the browser releases this frame.
            if (draw.bones) {
                words[start + 12] = reinterpret_cast<uintptr_t>(draw.bones.get());
                words[start + 13] = (*draw.bones)[240];
                building.palettes.push_back(std::move(draw.bones));
            }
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
    if (!building.count) return false;
    building.words[15] = std::bit_cast<uint32_t>(float(emscripten_get_now() - started));
    std::swap(building, latest);
    ready.store(true, std::memory_order_release);
    return true;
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
    if (!ready.load(std::memory_order_acquire)) return nullptr;
    std::swap(reading, latest);
    ready.store(false, std::memory_order_release);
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
        (stride != 32 && stride != 44 && !(stride == 28 && crowd.load(std::memory_order_relaxed)))) return;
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
    // Both rigid and skinned armor sample the 2048 x 1024 atlas. c74
    // starts the 20 bone transforms used by the WebGPU vertex shader.
    if (stride != 28 && (draw.fetch[1] & 63) == 20 &&
        (draw.fetch[2] & 0x3ffffff) == (2047 | (1023 << 13))) {
        draw.bones = std::make_unique<Palette>();
        for (unsigned i = 0; i < 240; ++i)
            if (!guest.Load(device + 1920 + 74 * 16 + 4 * i, (*draw.bones)[i])) return;
        static thread_local uint32_t sequence = 0;
        (*draw.bones)[240] = ++sequence;
    }
    std::lock_guard lock(frame_mutex);
    memory = &guest;
    if (draws.size() < 2048) draws.push_back(std::move(draw));
}
