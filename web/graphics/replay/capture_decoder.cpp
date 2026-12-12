#include "capture_format.h"

#include <array>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#include <emscripten/emscripten.h>

namespace {
using namespace rs::capture;

constexpr uint32_t kTriangleList = 4;
constexpr uint32_t kTriangleStrip = 6;
constexpr uint32_t kQuadList = 13;
constexpr uint32_t kHeaderBytesV15 = 40 + 256 * 16 * 2 + 32;
constexpr uint32_t kDrawBytesV15 = 172 * 4;
constexpr uint32_t kMaxFrameBytes = 128u * 1024u * 1024u;
constexpr uint32_t kMaxDrawElements = 1u << 20;

struct Range {
    uint32_t address;
    uint32_t bytes;
};

struct Stream {
    Range data;
    uint32_t stride;
};

struct CommandPacket {
    uint32_t type;
    uint32_t guest_address;
    Range data;
};
static_assert(sizeof(CommandPacket) == 4 * sizeof(uint32_t));
static_assert(sizeof(ResolveRecord) == 9 * sizeof(uint32_t));

// Fixed wasm32 ABI for one normalized draw, in little-endian u32 words.
struct DrawPacket {
    uint32_t primitive;
    uint32_t count;
    uint32_t index_width;
    Range indices;
    std::array<Stream, kVertexStreamSlots> streams;
    uint32_t viewport[4];
    uint32_t vs_container[2];
    uint32_t ps_container[2];
    Range vertex_constants;
    Range fragment_constants;
    Range boolean_constants;
    Range texture_ids;
    Range texture_formats;
    Range texture_hashes;
    Range render_state;
};
static_assert(sizeof(void*) == 4 && sizeof(DrawPacket) == 39 * sizeof(uint32_t));

FrameData frame;
DrawPacket packet;
CommandPacket command_packet;
std::array<Range, 3> constant_seeds;
std::array<std::vector<uint8_t>, kVertexStreamSlots> vertices;
std::vector<uint8_t> indices;
std::string error;

uint32_t ReadU32(const uint8_t* p) {
    uint32_t result;
    std::memcpy(&result, p, sizeof(result));
    return result;
}

bool FrameSizeMatches(const uint8_t* bytes, uint32_t size) {
    if (!bytes || size < kHeaderBytesV15 || size > kMaxFrameBytes ||
        ReadU32(bytes) != kMagic || ReadU32(bytes + 4) != 15) {
        return false;
    }
    const uint64_t expected = kHeaderBytesV15 +
        uint64_t(ReadU32(bytes + 16)) * kDrawBytesV15 +
        uint64_t(ReadU32(bytes + 20)) * 16 +
        uint64_t(ReadU32(bytes + 32)) * 36 +
        uint64_t(ReadU32(bytes + 24)) + ReadU32(bytes + 28);
    return expected == size;
}

const uint8_t* Payload(uint32_t offset, uint32_t size) {
    if (offset == kInvalidPayloadOffset || size == 0 || offset > frame.payload_blob.size() ||
        size > frame.payload_blob.size() - offset) {
        return nullptr;
    }
    return frame.payload_blob.data() + offset;
}

Range Bytes(const std::vector<uint8_t>& data) {
    return {reinterpret_cast<uint32_t>(data.data()), static_cast<uint32_t>(data.size())};
}

template <typename T>
Range RecordBytes(const T& data) {
    return {reinterpret_cast<uint32_t>(&data), sizeof(data)};
}

bool Fail(const char* text) {
    error = text;
    return false;
}

bool CaptureBank(uint32_t offset, uint32_t size, Range& result) {
    if (offset == kInvalidPayloadOffset) return true;
    const auto* bytes = Payload(offset, size);
    if (!bytes) return Fail("Truncated draw constant snapshot");
    result = {reinterpret_cast<uint32_t>(bytes), size};
    return true;
}

bool DecodeVertices(const DrawRecord& draw, uint32_t& max_vertices) {
    const bool indexed = draw.kind == DrawKind::kIndexed;
    uint64_t total_bytes = 0;
    max_vertices = UINT32_MAX;
    for (unsigned slot = 0; slot < kVertexStreamSlots; ++slot) {
        if (!indexed && slot != 0) break;
        const uint32_t stride = indexed ? draw.vb_stride[slot] : draw.arg6;
        if (stride == 0 && slot != 0) continue;
        const uint32_t length = indexed ? draw.vb_bytes[slot] : draw.payload_bytes;
        const uint32_t offset = indexed ? draw.vb_payload_offset[slot] : draw.payload_offset;
        const auto* data = Payload(offset, length);
        if (!data || stride == 0 || stride % 4 != 0 || length < stride) {
            return Fail("Missing or invalid vertex snapshot");
        }
        total_bytes += length;
        if (total_bytes > kMaxFrameBytes) return Fail("Vertex snapshots are too large");
        const uint32_t available = length / stride;
        if (available < max_vertices) max_vertices = available;
        vertices[slot].resize(length);
        CopySwap32(vertices[slot].data(), data, length);
        packet.streams[slot] = {Bytes(vertices[slot]), stride};
    }
    return true;
}

bool DecodeIndices(const DrawRecord& draw, uint32_t available_vertices) {
    if (draw.kind == DrawKind::kInline) {
        if (draw.count > available_vertices) return Fail("Inline draw exceeds its vertex snapshot");
        if (draw.primitive_type != kQuadList) return true;
        if (draw.count % 4 != 0) return Fail("Incomplete inline quadrilateral");
        packet.primitive = kTriangleList;
        packet.count = (draw.count / 4) * 6;
        packet.index_width = 4;
        indices.resize(packet.count * packet.index_width);
        uint8_t* output = indices.data();
        for (uint32_t base = 0; base < draw.count; base += 4) {
            const uint32_t quad[] = {base, base + 1, base + 2, base, base + 2, base + 3};
            std::memcpy(output, quad, sizeof(quad));
            output += sizeof(quad);
        }
    } else {
        packet.index_width = draw.Uses32BitIndices() ? 4 : 2;
        const uint32_t endian = (draw.ib_flags >> 29) & 3;
        if (packet.index_width == 2 && endian > 1) {
            return Fail("Unsupported 32-bit endian mode for 16-bit indices");
        }
        const uint32_t length = packet.count * packet.index_width;
        const auto* data = Payload(draw.ib_payload_offset, draw.ib_bytes);
        if (!data || length > draw.ib_bytes) return Fail("Missing or truncated index snapshot");
        indices.resize(length);
        switch (endian) {
        case 0:
            std::memcpy(indices.data(), data, length);
            break;
        case 1:
            CopySwap16(indices.data(), data, length);
            break;
        case 2:
            CopySwap32(indices.data(), data, length);
            break;
        case 3:
            for (uint32_t offset = 0; offset < length; offset += 4) {
                const uint32_t value = ReadU32(data + offset);
                const uint32_t swapped = (value << 16) | (value >> 16);
                std::memcpy(indices.data() + offset, &swapped, 4);
            }
            break;
        }

        const uint32_t cut = packet.index_width == 2 ? 0xFFFFu : UINT32_MAX;
        for (uint32_t i = 0; i < packet.count; ++i) {
            uint32_t index = 0;
            std::memcpy(&index, indices.data() + i * packet.index_width, packet.index_width);
            const bool restart = draw.primitive_type == kTriangleStrip && index == cut;
            if (!restart && index >= available_vertices) return Fail("Index exceeds its vertex snapshot");
        }
    }
    packet.indices = Bytes(indices);
    return true;
}
}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE
bool rs_load_capture(const uint8_t* bytes, unsigned size) {
    frame = {};
    error.clear();
    if (!FrameSizeMatches(bytes, size)) return Fail("Invalid RSCP version 15 capture");
    return LoadFrameFromMemory(bytes, size, "browser capture", frame, error);
}

EMSCRIPTEN_KEEPALIVE uint32_t rs_capture_draw_count() { return static_cast<uint32_t>(frame.draws.size()); }
EMSCRIPTEN_KEEPALIVE uint32_t rs_capture_command_count() { return static_cast<uint32_t>(frame.commands.size()); }
EMSCRIPTEN_KEEPALIVE uint32_t rs_capture_resolve_count() { return static_cast<uint32_t>(frame.resolves.size()); }
EMSCRIPTEN_KEEPALIVE uint32_t rs_capture_front_buffer() { return frame.front_buffer_phys; }
EMSCRIPTEN_KEEPALIVE const char* rs_capture_error() { return error.c_str(); }

EMSCRIPTEN_KEEPALIVE
const Range* rs_capture_constant_seeds() {
    constant_seeds = {Bytes(frame.vs_const_bank), Bytes(frame.ps_const_bank),
                      Bytes(frame.bool_bank)};
    return constant_seeds.data();
}

EMSCRIPTEN_KEEPALIVE
const CommandPacket* rs_capture_command(uint32_t i) {
    if (i >= frame.commands.size()) {
        Fail("Command index out of range");
        return nullptr;
    }
    const auto& command = frame.commands[i];
    const auto& blob = frame.command_blob;
    if (command.blob_offset > blob.size() || command.byte_count > blob.size() - command.blob_offset) {
        Fail("Truncated command snapshot");
        return nullptr;
    }
    const uint32_t address = command.byte_count
        ? reinterpret_cast<uint32_t>(blob.data() + command.blob_offset)
        : 0;
    command_packet = {command.type, command.guest_address, {address, command.byte_count}};
    return &command_packet;
}

EMSCRIPTEN_KEEPALIVE
const ResolveRecord* rs_capture_resolve(uint32_t i) {
    if (i >= frame.resolves.size() || frame.resolves[i].command_index >= frame.commands.size()) {
        Fail("Resolve references an invalid command");
        return nullptr;
    }
    return &frame.resolves[i];
}

EMSCRIPTEN_KEEPALIVE
uint32_t rs_capture_draw_origin(uint32_t i) {
    if (i >= frame.draws.size()) return 0;
    const auto& draw = frame.draws[i];
    switch (draw.kind) {
    case DrawKind::kIndexed:
        return draw.dispatch_caller == 0x821B1EF4u ? 2 : 1;
    case DrawKind::kInline:
        return draw.dispatch_caller == 0x821B1E94u ? 4 : 3;
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE
const DrawPacket* rs_capture_geometry(uint32_t i) {
    packet = {};
    if (i >= frame.draws.size()) {
        Fail("Draw index out of range");
        return nullptr;
    }
    const auto& draw = frame.draws[i];
    if (draw.count == 0 || draw.count > kMaxDrawElements ||
        (draw.kind != DrawKind::kInline && draw.kind != DrawKind::kIndexed)) {
        Fail("Invalid draw kind or count");
        return nullptr;
    }
    if (draw.primitive_type != kTriangleList && draw.primitive_type != kTriangleStrip &&
        !(draw.kind == DrawKind::kInline && draw.primitive_type == kQuadList)) {
        Fail("Unsupported primitive");
        return nullptr;
    }
    packet.primitive = draw.primitive_type;
    packet.count = draw.count;
    packet.viewport[0] = draw.vp_x;
    packet.viewport[1] = draw.vp_y;
    packet.viewport[2] = draw.vp_w;
    packet.viewport[3] = draw.vp_h;
    packet.vs_container[0] = static_cast<uint32_t>(draw.vs_container);
    packet.vs_container[1] = static_cast<uint32_t>(draw.vs_container >> 32);
    packet.ps_container[0] = static_cast<uint32_t>(draw.ps_container);
    packet.ps_container[1] = static_cast<uint32_t>(draw.ps_container >> 32);
    if (!CaptureBank(draw.vs_bank_offset, 4096, packet.vertex_constants) ||
        !CaptureBank(draw.ps_bank_offset, 4096, packet.fragment_constants) ||
        !CaptureBank(draw.bool_bank_offset, 32, packet.boolean_constants)) return nullptr;
    packet.texture_ids = RecordBytes(draw.textures);
    packet.texture_formats = RecordBytes(draw.texture_fmt);
    packet.texture_hashes = RecordBytes(draw.texture_hash);
    packet.render_state = RecordBytes(draw.rs);
    uint32_t available_vertices;
    if (!DecodeVertices(draw, available_vertices) || !DecodeIndices(draw, available_vertices)) return nullptr;
    return &packet;
}
}  // extern "C"
