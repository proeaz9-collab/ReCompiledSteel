#include "guest_memory.h"

#include <cassert>
#include <cstdio>
#include <cstring>

#include <rex/ppc/context.h>
#include <rex/ppc/intrinsics.h>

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
    ctx.r3.u64 = REX_LOAD_U64(0x92000FFCu);
    ctx.cr0.compare(ctx.r3.u64, uint64_t{0}, ctx.xer);
}

PPCFunc* rex::runtime::ResolveIndirectFunction(uint32_t address) {
    assert(address == REX_CODE_BASE);
    return &GuestFunction;
}

static void TestVectorInstructions(PPCContext& ctx) {
    static_assert(REX_PLATFORM_WEB);
    volatile int8_t shift = 3;
    volatile int8_t octet_shift = 8;
    const auto count = simde_mm_set1_epi8(shift);
    const auto bits = simde_mm_set_epi64x(0x1, INT64_MIN);
    auto* vector = reinterpret_cast<simde__m128i*>(&ctx.v0);
    simde_mm_store_si128(vector, rex::ppc::simde_mm_vsl(bits, count));
    assert(ctx.v0.u64[0] == 0);
    assert(ctx.v0.u64[1] == 0xC);
    const auto octets = simde_mm_set1_epi8(octet_shift);
    const auto bytes = simde_mm_set1_epi8(0x42);
    simde_mm_store_si128(vector, rex::ppc::simde_mm_vslo(bytes, octets));
    assert(ctx.v0.u8[0] == 0 && ctx.v0.u8[1] == 0x42 && ctx.v0.u8[15] == 0x42);
    simde_mm_store_si128(vector, rex::ppc::simde_mm_vsro(bytes, octets));
    assert(ctx.v0.u8[0] == 0x42 && ctx.v0.u8[14] == 0x42 && ctx.v0.u8[15] == 0);
    ctx.cr6.setFromByteMask(simde_mm_set1_epi8(-1), 0xFFFF);
    assert(ctx.cr6.lt && !ctx.cr6.eq);
    ctx.cr6.setFromFloatMask(simde_mm_setzero_ps(), 0xF);
    assert(!ctx.cr6.lt && ctx.cr6.eq);
}

static void TestFloatingPointControl(PPCContext& ctx) {
    ctx.fpscr.InitHost();
    ctx.fpscr.storeFromGuest(rex::ppc::kRoundTowardZero);
    ctx.fpscr.enableFlushMode();
    const auto saved = ctx.fpscr.csr;
    assert(ctx.fpscr.loadFromHost() == rex::ppc::kRoundTowardZero);
    ctx.fpscr.storeFromGuest(rex::ppc::kRoundDown);
    ctx.fpscr.disableFlushMode();
    assert(ctx.fpscr.loadFromHost() == rex::ppc::kRoundDown);
    ctx.fpscr.restoreGuestBits(saved);
    assert(ctx.fpscr.loadFromHost() == rex::ppc::kRoundTowardZero);
    assert((ctx.fpscr.csr & PPCFPSCRRegister::FlushMask) != 0);
}

static void TestGuestFaults(uint8_t* base) {
    rex::initialize_seh();
    bool caught_read = false;
    SEH_TRY {
        (void)REX_LOAD_U32(0x82002000u);
    } SEH_CATCH {
        const auto& fault = rex::platform::seh_thread_state();
        assert(fault.code == rex::SehException::ACCESS_VIOLATION);
        assert(fault.info[0] == 0 && fault.info[1] == 0x82002000u);
        caught_read = true;
    } SEH_END
    assert(caught_read && !rex::platform::seh_active());

    REX_STORE_U8(0x82001FFFu, 0x7Au);
    bool caught_write = false;
    SEH_TRY {
        SEH_TRY {
            REX_STORE_U32(0x82001FFFu, 0x01234567u);
        } SEH_CATCH {
            const auto& fault = rex::platform::seh_thread_state();
            assert(fault.info[0] == 1 && fault.info[1] == 0x82001FFFu);
            SEH_RETHROW;
        } SEH_END
    } SEH_CATCH {
        caught_write = true;
    } SEH_END
    assert(caught_write && !rex::platform::seh_active());
    assert(REX_LOAD_U8(0x82001FFFu) == 0x7Au);
}

int main() {
    realsteel::web::GuestMemory memory;
    auto* base = realsteel::web::CodegenBase(memory);
    assert(reinterpret_cast<uintptr_t>(base) % 32 == 0);
    assert(memory.Map(0x82000000u, 8192));

    PPCContext ctx{};
    REX_CALL_INDIRECT_FUNC(REX_CODE_BASE);
    assert(ctx.last_indirect_target == REX_CODE_BASE);
    assert(ctx.r3.u64 == 0x0001020304050607u);
    assert(ctx.cr0.gt && !ctx.cr0.eq);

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
    TestVectorInstructions(ctx);
    TestFloatingPointControl(ctx);
    TestGuestFaults(base);
    std::puts("ReXGlue PowerPC context and generated memory macros passed");
}
