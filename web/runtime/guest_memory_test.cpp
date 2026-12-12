#include "guest_memory.h"
#include "strip_range.h"
#include "skinned_strip.h"

#include <cassert>
#include <cstdio>

int main() {
    realsteel::web::BonePalette bones{};
    for (unsigned base : {0u, 12u}) {
        for (unsigned axis : {0u, 5u, 10u}) bones[base + axis] = 0x3f800000;
    }
    bones[15] = std::bit_cast<uint32_t>(4.0f);
    std::array<uint8_t, 44> src{};
    src[0] = 0x40; // x = 2
    src[16] = 0x3f; // weight 0.5
    src[20] = 0x3f;
    src[28] = src[29] = 255;
    src[30] = 1;
    src[40] = 0x3a;
    std::array<uint8_t, 32> dst{};
    assert(realsteel::web::SkinStrip(src, dst, bones));
    assert(dst[0] == 0x40 && dst[1] == 0x80 && dst[28] == 0x3a); // x = 4
    src[30] = 20;
    assert(!realsteel::web::SkinStrip(src, dst, bones));
    unsigned first, count;
    std::array<uint8_t, 8> strip{1, 0, 0xff, 0xff, 0, 255, 1, 1};
    assert(!realsteel::web::RebaseStrip(strip, 257, first, count));
    assert(realsteel::web::RebaseStrip(strip, 65535, first, count));
    assert(first == 255 && count == 3);
    assert((strip == std::array<uint8_t, 8>{0, 1, 255, 255, 0, 0, 0, 2}));
    realsteel::web::GuestMemory memory;
    uint64_t word = 0;
    uint32_t half = 0;
    uint8_t byte = 0;

    assert(!memory.Load(0x82240000u, word));
    assert(memory.Map(0x82240000u, 4096));
    assert(memory.Load(0x82240000u, word) && word == 0);
    assert(memory.Store<uint64_t>(0x82240003u, 0x0123456789ABCDEFu));
    assert(memory.Load(0x92240003u, word) && word == 0x0123456789ABCDEFu);
    assert(memory.Load(0x82240004u, byte) && byte == 0x23);

    assert(memory.Map(0xE0000030u, 1));
    assert(memory.Store<uint32_t>(0xE0000030u, 0xA1B2C3D4u));
    assert(memory.Load(0xA0001030u, half) && half == 0xA1B2C3D4u);
    assert(memory.Load(0xC0001030u, half) && half == 0xA1B2C3D4u);
    assert(memory.Load(0x7F001030u, half) && half == 0xA1B2C3D4u);
    assert(memory.Map(0xC0001000u, 4096));
    assert(memory.Load(0xE0000030u, half) && half == 0xA1B2C3D4u);

    // Failing across an unmapped page must leave the first page untouched.
    const std::array<uint8_t, 4> input{0x12, 0x34, 0x56, 0x78};
    std::array<uint8_t, 4> output{1, 2, 3, 4};
    const auto unchanged = output;
    assert(!memory.WriteBytes(0x82240FFEu, input));
    assert(!memory.ReadBytes(0x82240FFEu, output) && output == unchanged);
    assert(!memory.Store<uint32_t>(0x82240FFEu, 0x12345678u));
    assert(memory.Load(0x82240FFEu, byte) && byte == 0);
    assert(memory.Map(0x82240FFEu, 4));
    assert(memory.WriteBytes(0x82240FFEu, input));
    assert(memory.ReadBytes(0x92240FFEu, output) && output == input);
    assert(memory.Store<uint32_t>(0x82240FFEu, 0x12345678u));
    assert(memory.Load(0x92240FFEu, half) && half == 0x12345678u);

    // Crossing a view boundary goes to different backing on either side.
    assert(memory.Map(0x7FFFFFFFu, 2));
    assert(memory.Store<uint16_t>(0x7FFFFFFFu, 0xC0DEu));
    assert(memory.Load(0xA0FFFFFFu, byte) && byte == 0xC0);
    assert(memory.Load(0x90000000u, byte) && byte == 0xDE);

    assert(!memory.Map(0xFFFFFFFFu, 2));
    assert(memory.Map(0xFFFFFFFFu, 1));
    assert(memory.Store<uint8_t>(0xFFFFFFFFu, 42));
    assert(!memory.WriteBytes(0xFFFFFFFFu, input));
    assert(!memory.ReadBytes(0xFFFFFFFFu, output) && output == input);
    assert(memory.ReadBytes(0xFFFFFFFFu, {}) && memory.WriteBytes(0xFFFFFFFFu, {}));
    assert(!memory.Store<uint16_t>(0xFFFFFFFFu, 0xABCDu));
    assert(memory.Load(0xFFFFFFFFu, byte) && byte == 42);

    assert(memory.Map(0xFFFFFFFFu, 0));
    assert(!memory.Map(0xFFFFFFFFu, UINT64_MAX));

    assert(memory.MapContiguous(0xA0010000u, 0x3000));
    auto* span = memory.MappedPointer(0xA0010FFFu, 0x1002);
    assert(span && memory.MappedPointer(0xC0010FFFu, 0x1002) == span);
    assert(memory.MappedPointer(0xE000FFFFu, 0x1002) == span);
    assert(memory.GuestAddress(span) == 0xA0010FFFu);
    assert(!memory.GuestAddress(&half));
    assert(memory.MapContiguous(0xC0011000u, 0x1000));
    assert(memory.Store<uint16_t>(0xA0010FFFu, 0xBCDEu));
    assert(span[0] == 0xBC && span[1] == 0xDE);
    assert(!memory.MapContiguous(0xA000F000u, 0x4000));
    assert(!memory.MappedPointer(0xA000F000u, 1));
    assert(!memory.UnmapContiguous(0xA0010000u, 0x2000));
    assert(memory.Store<uint8_t>(0xA0010010u, 77));
    assert(memory.UnmapContiguous(0xC0010000u, 0x3000));
    assert(!memory.Load(0xA0010010u, byte));
    assert(!memory.Load(0xE000FFFFu, half));
    assert(memory.MapContiguous(0xA0010000u, 0x3000));
    assert(memory.Load(0xA0010010u, byte) && byte == 0);
    assert(memory.Load(0xA0010FFFu, half) && half == 0);
    assert(!memory.MapContiguous(0x7FFFF000u, 0x2000));
    std::puts("WASM guest memory smoke test passed");
}
