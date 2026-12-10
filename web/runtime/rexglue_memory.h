#pragma once

#include "guest_memory.h"

#include <cstdio>
#include <cstdlib>
#include <string>

#include <rex/platform/exceptions.h>

namespace realsteel::web {

// Generated functions retain the SDK's (PPCContext&, uint8_t*) signature.
// In the paged-memory build the second argument carries a GuestMemory object.
inline uint8_t* CodegenBase(GuestMemory& memory) {
    return reinterpret_cast<uint8_t*>(&memory);
}

inline GuestMemory& CodegenMemory(uint8_t* base) {
    return *reinterpret_cast<GuestMemory*>(base);
}

[[noreturn]] inline void MemoryFault(const char* access, uint32_t address, unsigned size) {
    std::fprintf(stderr, "ReXGlue WASM: %s at guest address 0x%08x (%u bytes)\n",
                 access, address, size);
    std::abort();
}

[[noreturn]] inline void UnmappedGuestAccess(uint32_t address, unsigned size, bool writing) {
    if (rex::platform::seh_active()) {
        auto& fault = rex::platform::seh_thread_state();
        fault.code = rex::SehException::ACCESS_VIOLATION;
        fault.info[0] = writing ? 1 : 0;
        fault.info[1] = address;
        rex::platform::seh_rethrow();
    }
    MemoryFault(writing ? "unmapped write" : "unmapped read", address, size);
}

template <typename T>
T LoadGuest(uint8_t* base, uint32_t address) {
    T value;
    if (!CodegenMemory(base).Load(address, value)) UnmappedGuestAccess(address, sizeof(T), false);
    return value;
}

template <typename T>
void StoreGuest(uint8_t* base, uint32_t address, T value) {
    if (!CodegenMemory(base).Store(address, value)) UnmappedGuestAccess(address, sizeof(T), true);
}

inline uint8_t* PinGuest(uint8_t* base, uint32_t address, unsigned size) {
    if (auto* data = CodegenMemory(base).MappedPointer(address, size)) return data;
    MemoryFault("unmapped or noncontiguous pointer", address, size);
}

inline std::string ReadGuestString(uint8_t* base, uint32_t address, unsigned size) {
    if (size > (uint64_t{1} << 32) - address) UnmappedGuestAccess(address, size, false);
    std::string text(size, '\0');
    if (!CodegenMemory(base).ReadBytes(address, {reinterpret_cast<uint8_t*>(text.data()), size})) {
        UnmappedGuestAccess(address, size, false);
    }
    return text;
}

constexpr bool IsMmio(uint32_t address) {
    return address >= 0x7F000000u && address < 0x80000000u;
}

template <typename Handler>
uint32_t ReadRegister(uint32_t address) {
    uint32_t word;
    auto* handler = Handler::global_handler();
    if (!handler || !handler->CheckLoad(address, &word)) MemoryFault("unhandled MMIO read", address, 4);
    return word;
}

template <typename Handler>
void WriteRegister(uint32_t address, uint32_t word) {
    auto* handler = Handler::global_handler();
    if (!handler || !handler->CheckStore(address, word)) MemoryFault("unhandled MMIO write", address, 4);
}

template <typename T, typename Handler>
T LoadMmio(uint8_t* base, uint32_t address) {
    if (!IsMmio(address)) return LoadGuest<T>(base, address);
    const auto high = ReadRegister<Handler>(address);
    if constexpr (sizeof(T) == 8) {
        return (uint64_t{high} << 32) | ReadRegister<Handler>(address + 4);
    }
    return static_cast<T>(high);
}

template <typename T, typename Handler>
void StoreMmio(uint8_t* base, uint32_t address, T value) {
    if (!IsMmio(address)) {
        StoreGuest<T>(base, address, value);
        return;
    }
    if constexpr (sizeof(T) == 8) {
        WriteRegister<Handler>(address, static_cast<uint32_t>(value >> 32));
        WriteRegister<Handler>(address + 4, static_cast<uint32_t>(value));
    } else {
        WriteRegister<Handler>(address, static_cast<uint32_t>(value));
    }
}

}  // namespace realsteel::web

#define REX_RAW_ADDR(x, size) (::realsteel::web::PinGuest(base, (x), (size)))
#define REX_LOAD_STRING(x, size) (::realsteel::web::ReadGuestString(base, (x), (size)))
#define REX_LOAD_U8(x) (::realsteel::web::LoadGuest<uint8_t>(base, (x)))
#define REX_LOAD_U16(x) (::realsteel::web::LoadGuest<uint16_t>(base, (x)))
#define REX_LOAD_U32(x) (::realsteel::web::LoadGuest<uint32_t>(base, (x)))
#define REX_LOAD_U64(x) (::realsteel::web::LoadGuest<uint64_t>(base, (x)))
#define REX_STORE_U8(x, y) (::realsteel::web::StoreGuest<uint8_t>(base, (x), (y)))
#define REX_STORE_U16(x, y) (::realsteel::web::StoreGuest<uint16_t>(base, (x), (y)))
#define REX_STORE_U32(x, y) (::realsteel::web::StoreGuest<uint32_t>(base, (x), (y)))
#define REX_STORE_U64(x, y) (::realsteel::web::StoreGuest<uint64_t>(base, (x), (y)))

#define REX_MM_LOAD_U8(x) (::realsteel::web::LoadMmio<uint8_t, rex::runtime::MMIOHandler>(base, (x)))
#define REX_MM_LOAD_U16(x) (::realsteel::web::LoadMmio<uint16_t, rex::runtime::MMIOHandler>(base, (x)))
#define REX_MM_LOAD_U32(x) (::realsteel::web::LoadMmio<uint32_t, rex::runtime::MMIOHandler>(base, (x)))
#define REX_MM_LOAD_U64(x) (::realsteel::web::LoadMmio<uint64_t, rex::runtime::MMIOHandler>(base, (x)))
#define REX_MM_STORE_U8(x, y) (::realsteel::web::StoreMmio<uint8_t, rex::runtime::MMIOHandler>(base, (x), (y)))
#define REX_MM_STORE_U16(x, y) (::realsteel::web::StoreMmio<uint16_t, rex::runtime::MMIOHandler>(base, (x), (y)))
#define REX_MM_STORE_U32(x, y) (::realsteel::web::StoreMmio<uint32_t, rex::runtime::MMIOHandler>(base, (x), (y)))
#define REX_MM_STORE_U64(x, y) (::realsteel::web::StoreMmio<uint64_t, rex::runtime::MMIOHandler>(base, (x), (y)))
