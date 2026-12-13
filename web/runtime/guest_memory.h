#pragma once

#include <array>
#include <atomic>
#include <bit>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <optional>
#include <shared_mutex>
#include <span>
#include <type_traits>
#include <unordered_map>

namespace realsteel::web {

// ReXGlue's guest views mapped onto 4 KiB pages allocated in WASM linear memory.
// The mapping table is synchronized. Callers must synchronize conflicting
// accesses to guest bytes and keep mapped pointers alive during use.
class alignas(32) GuestMemory {
public:
    ~GuestMemory() { ++generation_; }
    bool Map(uint32_t guest_address, uint64_t size);

    // Give a page-aligned SDK allocation one stable backing, including across
    // page boundaries and through any aliases. Existing backing can be reused
    // when it covers the entire range. Separate blocks cannot be combined.
    bool MapContiguous(uint32_t address, uint64_t size);
    bool UnmapContiguous(uint32_t address, uint64_t size);
    std::optional<uint32_t> GuestAddress(const void* pointer) const;

    // Copy raw bytes across guest pages without changing byte order.
    // Host buffers must not overlap guest memory. An invalid guest range
    // leaves the destination untouched.
    bool MatchesBytes(uint32_t address, std::span<const uint8_t> expected) const;
    bool ReadBytes(uint32_t address, std::span<uint8_t> output) const;
    bool WriteBytes(uint32_t address, std::span<const uint8_t> input);

    uint8_t* MappedPointer(uint32_t address, unsigned size) {
        // Aligned vector and atomic accesses usually fit in a single page.
        if (size && size <= PageRemaining(address)) return CachedBytes(address, size);
        std::shared_lock lock(mutex_);
        return Contiguous(address, size);
    }

    template <typename T>
    bool Load(uint32_t address, T& value) const {
        static_assert(Supported<T>());
        if (const auto* data = CachedBytes(address, sizeof(T))) {
            T raw;
            std::memcpy(&raw, data, sizeof(T));
            value = BigEndian(raw);
            return true;
        }
        return LoadSplit(address, value);
    }

    template <typename T>
    bool Store(uint32_t address, T value) {
        static_assert(Supported<T>());
        if (auto* data = CachedBytes(address, sizeof(T))) {
            const T raw = BigEndian(value);
            std::memcpy(data, &raw, sizeof(T));
            return true;
        }
        return StoreSplit(address, value);
    }

private:
    template <typename T>
    [[gnu::noinline]] bool LoadSplit(uint32_t address, T& value) const {
        if (!Fits(address, sizeof(T))) return false;
        std::shared_lock lock(mutex_);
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
    [[gnu::noinline]] bool StoreSplit(uint32_t address, T value) {
        if (!Fits(address, sizeof(T))) return false;
        std::shared_lock lock(mutex_);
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

    static constexpr unsigned kPageBits = 12;
    static constexpr uint32_t kPageSize = 1u << kPageBits;
    static constexpr uint32_t kPageMask = kPageSize - 1;
    static constexpr unsigned kTableBits = 10;
    static constexpr unsigned kTableSize = 1u << kTableBits;
    static constexpr unsigned kTableMask = kTableSize - 1;

    struct Block {
        uint32_t first_page;
        uint32_t page_count;
        std::shared_ptr<uint8_t> bytes;
    };
    using PageTable = std::array<Block*, kTableSize>;
    mutable std::shared_mutex mutex_;
    std::array<std::unique_ptr<PageTable>, kTableSize> tables_{};
    std::unordered_map<uint32_t, Block> blocks_;

    // Guest instructions repeatedly touch the same few pages. Each worker
    // keeps its own backing references so concurrent unmapping cannot free
    // the bytes during a scalar access. A generation change invalidates all
    // hits, including when a runtime is recreated at the same address.
    inline static std::atomic<uint64_t> generation_{1};
    struct CachedPage {
        uint64_t generation = 0;
        const GuestMemory* owner = nullptr;
        uint32_t number = 0;
        std::shared_ptr<uint8_t> data;
    };
    struct Window {
        uint64_t generation = 0;
        const GuestMemory* owner = nullptr;
        uint32_t start = 0, length = 0;
        std::shared_ptr<uint8_t> bytes;
    };
    // Every alias boundary is aligned to 16 MiB. Clip the pinned range
    // to that segment so subtraction never crosses an alias or wraps.
    uint8_t* CachedBytes(uint32_t address, unsigned size) const {
        static thread_local std::array<Window, 256> windows{};
        auto& window = windows[address >> 24];
        const uint32_t offset = address - window.start;
        if (offset < window.length && size <= window.length - offset &&
            window.owner == this && window.generation == generation_.load(std::memory_order_acquire))
            return window.bytes.get() + offset;
        return LookupPage(window, address, size);
    }
    [[gnu::noinline]] uint8_t* LookupPage(Window& window, uint32_t address, unsigned size) const {
        if (size > PageRemaining(address)) return nullptr;
        static thread_local std::array<CachedPage, 512> pages{};
        const auto number = address >> kPageBits;
        auto& page = pages[number % pages.size()];
        if (page.owner != this || page.number != number ||
            page.generation != generation_.load(std::memory_order_acquire)) {
            if (!FillCache(window, page, number)) return nullptr;
        }
        return page.data.get() + (address & kPageMask);
    }
    bool FillCache(Window& window, CachedPage& page, uint32_t number) const;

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
    static bool FitsView(uint32_t address, uint64_t size);
    static unsigned PageRemaining(uint32_t address) {
        return kPageSize - (address & kPageMask);
    }
    bool IsMapped(uint32_t address, std::size_t size) const;
    Block* FindBlock(uint32_t page_number) const;
    bool MapBlock(uint32_t first_page, uint32_t page_count);
    const uint8_t* Contiguous(uint32_t address, unsigned size) const;
    uint8_t* Contiguous(uint32_t address, unsigned size) {
        return const_cast<uint8_t*>(static_cast<const GuestMemory&>(*this).Contiguous(address, size));
    }
};

}  // namespace realsteel::web
