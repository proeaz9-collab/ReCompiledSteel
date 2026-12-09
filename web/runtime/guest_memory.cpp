#include "guest_memory.h"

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

void GuestMemory::MapPage(uint32_t canonical) {
    const uint32_t page_number = canonical >> kPageBits;
    auto& table = tables_[page_number >> kTableBits];
    if (!table) table = std::make_unique<PageTable>();
    auto& page = (*table)[page_number & kTableMask];
    if (!page) page = std::make_unique<Page>();
}

bool GuestMemory::Map(uint32_t address, uint64_t size) {
    if (!Fits(address, size)) return false;
    if (size == 0) return true;
    const uint64_t end = uint64_t{address} + size;
    for (uint64_t page = address & ~kPageMask; page < end; page += kPageSize) {
        MapPage(Canonical(static_cast<uint32_t>(page)));
    }
    return true;
}

const uint8_t* GuestMemory::Contiguous(uint32_t address, unsigned size) const {
    const uint32_t canonical = Canonical(address);
    const uint32_t offset = canonical & kPageMask;
    if (size > kPageSize - offset) return nullptr;
    const uint32_t page_number = canonical >> kPageBits;
    const auto& table = tables_[page_number >> kTableBits];
    if (!table) return nullptr;
    const auto& page = (*table)[page_number & kTableMask];
    return page ? page->data() + offset : nullptr;
}

}  // namespace realsteel::web
