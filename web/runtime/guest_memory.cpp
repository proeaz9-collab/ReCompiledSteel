#include "guest_memory.h"

#include <algorithm>
#include <mutex>
#include <new>

namespace realsteel::web {

uint32_t GuestMemory::Canonical(uint32_t address) {
    // Virtual GPU writeback and the three physical views share one backing.
    if (address >= 0xE0000000u) return address - 0xE0000000u + 0xA0001000u;
    if (address >= 0xC0000000u) return address - 0xC0000000u + 0xA0000000u;
    if (address >= 0xA0000000u) return address;

    // The 4 KiB and 64 KiB XEX heaps alias each other.
    if (address >= 0x90000000u) return address - 0x10000000u;
    if (address >= 0x80000000u) return address;
    if (address >= 0x7F000000u) return address - 0x7F000000u + 0xA0000000u;
    return address;
}

bool GuestMemory::FitsView(uint32_t address, uint64_t size) {
    constexpr std::array<uint64_t, 7> ends{
        0x7F000000, 0x80000000, 0x90000000, 0xA0000000,
        0xC0000000, 0xE0000000, uint64_t{1} << 32,
    };
    const uint64_t end = *std::ranges::upper_bound(ends, uint64_t{address});
    return size <= end - address;
}

GuestMemory::Block* GuestMemory::FindBlock(uint32_t page_number) const {
    const auto& table = tables_[page_number >> kTableBits];
    return table ? (*table)[page_number & kTableMask] : nullptr;
}

bool GuestMemory::FillCache(Window& window, CachedPage& page, uint32_t number) const {
    std::shared_lock lock(mutex_);
    const auto address = Canonical(number << kPageBits);
    const auto* block = FindBlock(address >> kPageBits);
    if (!block) return false;
    const auto offset = address - (block->first_page << kPageBits);
    const auto generation = generation_.load(std::memory_order_acquire);
    if (block->page_count > 1) {
        const uint32_t guest = number << kPageBits;
        const auto before = std::min(offset, guest & 0xFFFFFFu);
        const auto after = std::min(block->page_count * kPageSize - offset,
                                    0x1000000u - (guest & 0xFFFFFFu));
        window = {generation, this, guest - before, before + after,
                  std::shared_ptr<uint8_t>(block->bytes, block->bytes.get() + (offset - before))};
    }
    page = {generation, this, number,
            std::shared_ptr<uint8_t>(block->bytes, block->bytes.get() + offset)};
    return true;
}

bool GuestMemory::MapBlock(uint32_t first_page, uint32_t page_count) {
    const uint32_t last_page = first_page + page_count - 1;
    try {
        for (uint32_t index = first_page >> kTableBits; index <= last_page >> kTableBits; ++index) {
            if (!tables_[index]) tables_[index] = std::make_unique<PageTable>();
        }
        const std::size_t bytes = std::size_t(page_count) * kPageSize;
        // The guest vector instructions require aligned raw host pointers,
        // including in wasm64 where an ordinary byte allocation may be 8-aligned.
        auto* aligned = static_cast<uint8_t*>(std::aligned_alloc(16, bytes));
        if (!aligned) return false;
        auto [entry, inserted] = blocks_.try_emplace(
            first_page, Block{first_page, page_count, {aligned, &std::free}});
        if (!inserted) return false;
        std::memset(aligned, 0, bytes);
        for (uint32_t page = first_page; page <= last_page; ++page) {
            (*tables_[page >> kTableBits])[page & kTableMask] = &entry->second;
        }
        return true;
    } catch (const std::bad_alloc&) {
        return false;
    }
}

bool GuestMemory::Map(uint32_t address, uint64_t size) {
    if (!Fits(address, size)) return false;
    if (size == 0) return true;
    std::unique_lock lock(mutex_);
    const uint64_t end = uint64_t{address} + size;
    for (uint64_t page = address & ~kPageMask; page < end; page += kPageSize) {
        const uint32_t number = Canonical(static_cast<uint32_t>(page)) >> kPageBits;
        if (!FindBlock(number) && !MapBlock(number, 1)) return false;
    }
    return true;
}

bool GuestMemory::MapContiguous(uint32_t address, uint64_t size) {
    if (!FitsView(address, size) || size == 0 || size > SIZE_MAX || (address & kPageMask) ||
        (size & kPageMask)) {
        return false;
    }
    std::unique_lock lock(mutex_);
    const uint32_t first_page = Canonical(address) >> kPageBits;
    const uint32_t page_count = static_cast<uint32_t>(size >> kPageBits);
    const auto* block = FindBlock(first_page);
    for (uint32_t index = 0; index < page_count; ++index) {
        if (FindBlock(first_page + index) != block) return false;
    }
    return block || MapBlock(first_page, page_count);
}

bool GuestMemory::UnmapContiguous(uint32_t address, uint64_t size) {
    if (!FitsView(address, size) || size == 0 || (address & kPageMask) || (size & kPageMask)) return false;
    std::unique_lock lock(mutex_);
    const uint32_t first_page = Canonical(address) >> kPageBits;
    const uint32_t page_count = static_cast<uint32_t>(size >> kPageBits);
    const auto* block = FindBlock(first_page);
    if (!block || block->first_page != first_page || block->page_count != page_count) return false;
    for (uint32_t page = first_page; page < first_page + page_count; ++page) {
        (*tables_[page >> kTableBits])[page & kTableMask] = nullptr;
    }
    ++generation_;
    blocks_.erase(first_page);
    return true;
}

std::optional<uint32_t> GuestMemory::GuestAddress(const void* pointer) const {
    // Cache bounds only. Never dereference a pointer after an unmap.
    struct Bounds {
        const GuestMemory* owner;
        uint64_t generation;
        std::uintptr_t start;
        uint64_t size;
        uint32_t base;
    };
    static thread_local Bounds last{};
    const auto address = reinterpret_cast<std::uintptr_t>(pointer);
    if (last.owner == this && address >= last.start && address - last.start < last.size &&
        last.generation == generation_.load(std::memory_order_acquire))
        return last.base + static_cast<uint32_t>(address - last.start);
    std::shared_lock lock(mutex_);
    for (const auto& [first_page, block] : blocks_) {
        const auto start = reinterpret_cast<std::uintptr_t>(block.bytes.get());
        if (address >= start && address - start < uint64_t{block.page_count} * kPageSize) {
            last = {this, generation_.load(std::memory_order_acquire), start,
                    uint64_t{block.page_count} * kPageSize, first_page << kPageBits};
            return (first_page << kPageBits) + static_cast<uint32_t>(address - start);
        }
    }
    return std::nullopt;
}

bool GuestMemory::IsMapped(uint32_t address, std::size_t size) const {
    if (!Fits(address, size)) return false;
    while (size != 0) {
        const auto count = static_cast<unsigned>(std::min<std::size_t>(size, PageRemaining(address)));
        if (!Contiguous(address, count)) return false;
        address += count;
        size -= count;
    }
    return true;
}

bool GuestMemory::MatchesBytes(uint32_t address, std::span<const uint8_t> expected) const {
    if (expected.empty() || expected.size() > UINT32_MAX) return false;
    std::shared_lock lock(mutex_);
    const auto* bytes = Contiguous(address, static_cast<unsigned>(expected.size()));
    return bytes && std::memcmp(bytes, expected.data(), expected.size()) == 0;
}

bool GuestMemory::ReadBytes(uint32_t address, std::span<uint8_t> output) const {
    std::shared_lock lock(mutex_);
    if (!output.empty() && output.size() <= UINT32_MAX) {
        if (const auto* bytes = Contiguous(address, static_cast<unsigned>(output.size()))) {
            std::memcpy(output.data(), bytes, output.size());
            return true;
        }
    }
    if (!IsMapped(address, output.size())) return false;
    while (!output.empty()) {
        const auto count = static_cast<unsigned>(std::min<std::size_t>(output.size(), PageRemaining(address)));
        std::memcpy(output.data(), Contiguous(address, count), count);
        output = output.subspan(count);
        address += count;
    }
    return true;
}

bool GuestMemory::WriteBytes(uint32_t address, std::span<const uint8_t> input) {
    std::shared_lock lock(mutex_);
    if (!IsMapped(address, input.size())) return false;
    while (!input.empty()) {
        const auto count = static_cast<unsigned>(std::min<std::size_t>(input.size(), PageRemaining(address)));
        std::memcpy(Contiguous(address, count), input.data(), count);
        input = input.subspan(count);
        address += count;
    }
    return true;
}

const uint8_t* GuestMemory::Contiguous(uint32_t address, unsigned size) const {
    if (size > PageRemaining(address) && !FitsView(address, size)) return nullptr;
    const uint32_t canonical = Canonical(address);
    const auto* block = FindBlock(canonical >> kPageBits);
    if (!block) return nullptr;
    const uint32_t offset = canonical - (block->first_page << kPageBits);
    const uint64_t block_size = uint64_t{block->page_count} * kPageSize;
    if (size > block_size - offset) return nullptr;
    return block->bytes.get() + offset;
}

}  // namespace realsteel::web
