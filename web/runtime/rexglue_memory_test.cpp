#include "guest_memory.h"

#include <cassert>
#include <cstdio>
#include <cstring>

struct PPCContext {
    uint32_t last_indirect_target = 0;
    uint64_t result = 0;
};
using PPCFunc = void(PPCContext&, uint8_t*);

namespace rex::runtime {

class MMIOHandler {
public:
    static MMIOHandler* global_handler() {
        static MMIOHandler handler;
        return &handler;
    }

    bool CheckLoad(uint32_t address, uint32_t* value) {
        if (address == 0x7F000000u) *value = high;
        else if (address == 0x7F000004u) *value = low;
        else return false;
        return true;
    }

    bool CheckStore(uint32_t address, uint32_t value) {
        if (address == 0x7F000000u) high = value;
        else if (address == 0x7F000004u) low = value;
        else return false;
        return true;
    }

private:
    uint32_t high = 0;
    uint32_t low = 0;
};

PPCFunc* ResolveIndirectFunction(uint32_t address);

}  // namespace rex::runtime

#define REX_CODE_BASE 0x82000000u
#define REX_CODE_SIZE 0x100u
#define REX_THUNK_RESERVE_SIZE 0
#include "rexglue_test_macros.h"

static void GuestFunction(PPCContext& ctx, uint8_t* base) {
    REX_STORE_U64(0x82000FFCu, 0x0001020304050607u);
    ctx.result = REX_LOAD_U64(0x92000FFCu);
}

PPCFunc* rex::runtime::ResolveIndirectFunction(uint32_t address) {
    assert(address == REX_CODE_BASE);
    return &GuestFunction;
}

int main() {
    realsteel::web::GuestMemory memory;
    auto* base = realsteel::web::CodegenBase(memory);
    assert(reinterpret_cast<uintptr_t>(base) % 32 == 0);
    assert(memory.Map(0x82000000u, 8192));

    PPCContext ctx;
    REX_CALL_INDIRECT_FUNC(REX_CODE_BASE);
    assert(ctx.last_indirect_target == REX_CODE_BASE);
    assert(ctx.result == 0x0001020304050607u);

    assert(reinterpret_cast<uintptr_t>(REX_RAW_ADDR(0x82000FF0u, 16)) % 16 == 0);
    std::memset(REX_RAW_ADDR(0x82000FC0u, 32), 0x82, 32);
    assert(REX_LOAD_U32(0x92000FD0u) == 0x82828282u);
    assert(memory.MappedPointer(0x82000FFCu, 16) == nullptr);

    REX_STORE_U32(0x82000FFEu, 0x5761736Du);
    assert(REX_LOAD_STRING(0x82000FFEu, 4) == "Wasm");

    REX_MM_STORE_U64(0x7F000000u, 0x0123456789ABCDEFu);
    assert(REX_MM_LOAD_U32(0x7F000000u) == 0x01234567u);
    assert(REX_MM_LOAD_U32(0x7F000004u) == 0x89ABCDEFu);
    assert(REX_MM_LOAD_U64(0x7F000000u) == 0x0123456789ABCDEFu);

    // MMIO-aware instructions also access regular memory.
    REX_MM_STORE_U16(0x82000002u, 0xFACEu);
    assert(REX_MM_LOAD_U16(0x92000002u) == 0xFACEu);
    std::puts("ReXGlue generated memory macros passed");
}
