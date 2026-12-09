#pragma once

#include <array>
#include <bit>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <span>
#include <type_traits>

namespace realsteel::web {

// ReXGlue's guest views mapped onto 4 KiB pages allocated in WASM linear memory.
// This class does not support concurrent access or memory-mapped I/O.
class alignas(32) GuestMemory {
public:
    bool Map(uint32_t guest_address, uint64_t size);

    // Copy raw bytes across guest pages without changing byte order.
    // Host buffers must not overlap guest memory. An invalid guest range
    // leaves the destination untouched.
    bool ReadBytes(uint32_t address, std::span<uint8_t> output) const;
    bool WriteBytes(uint32_t address, std::span<const uint8_t> input);

    uint8_t* MappedPointer(uint32_t address, unsigned size) {
        return Contiguous(address, size);
    }

    template <typename T>
    bool Load(uint32_t address, T& value) const {
        static_assert(Supported<T>());
        if (const auto* data = Contiguous(address, sizeof(T))) {
            T raw;
            std::memcpy(&raw, data, sizeof(T));
            value = BigEndian(raw);
            return true;
        }
        if (!Fits(address, sizeof(T))) return false;
        T result = 0;
        for (unsigned i = 0; i < sizeof(T); ++i) {
            const auto* byte = Contiguous(address + i, 1);
            if (!byte) return false;
            result = static_cast<T>((result << 8) | *byte);
        }
        value = result;
        return true;
    }

    template <typename T>
    bool Store(uint32_t address, T value) {
        static_assert(Supported<T>());
        if (auto* data = Contiguous(address, sizeof(T))) {
            const T raw = BigEndian(value);
            std::memcpy(data, &raw, sizeof(T));
            return true;
        }
        if (!Fits(address, sizeof(T))) return false;
        std::array<uint8_t*, sizeof(T)> bytes;
        for (unsigned i = 0; i < sizeof(T); ++i) {
            bytes[i] = Contiguous(address + i, 1);
            if (!bytes[i]) return false;
        }
        for (unsigned i = 0; i < sizeof(T); ++i) {
            *bytes[i] = static_cast<uint8_t>(value >> ((sizeof(T) - i - 1) * 8));
        }
        return true;
    }

private:
    static constexpr unsigned kPageBits = 12;
    static constexpr uint32_t kPageSize = 1u << kPageBits;
    static constexpr uint32_t kPageMask = kPageSize - 1;
    static constexpr unsigned kTableBits = 10;
    static constexpr unsigned kTableSize = 1u << kTableBits;
    static constexpr unsigned kTableMask = kTableSize - 1;

    struct alignas(16) Page : std::array<uint8_t, kPageSize> {};
    using PageTable = std::array<std::unique_ptr<Page>, kTableSize>;
    std::array<std::unique_ptr<PageTable>, kTableSize> tables_{};

    static constexpr bool Fits(uint32_t address, uint64_t size) {
        return size <= (uint64_t{1} << 32) - address;
    }

    template <typename T>
    static constexpr bool Supported() {
        return std::is_unsigned_v<T> && !std::is_same_v<T, bool> && sizeof(T) <= sizeof(uint64_t);
    }

    template <typename T>
    static constexpr T BigEndian(T value) {
        if constexpr (std::endian::native == std::endian::little) return std::byteswap(value);
        return value;
    }

    static uint32_t Canonical(uint32_t guest_address);
    static unsigned PageRemaining(uint32_t address) {
        return kPageSize - (address & kPageMask);
    }
    bool IsMapped(uint32_t address, std::size_t size) const;
    void MapPage(uint32_t canonical);
    const uint8_t* Contiguous(uint32_t address, unsigned size) const;
    uint8_t* Contiguous(uint32_t address, unsigned size) {
        return const_cast<uint8_t*>(static_cast<const GuestMemory&>(*this).Contiguous(address, size));
    }
};

}  // namespace realsteel::web
