#include "guest_memory.h"

#include <cassert>
#include <cstdio>

int main() {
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
    std::puts("WASM guest memory smoke test passed");
}
