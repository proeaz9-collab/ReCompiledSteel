#include "guest_memory.h"

#include <chrono>
#include <cstdio>

// Build separately with the release guest flags. A stride of 1,031 words
// cycles through the whole power-of-two working set without skipping pages.
int main() {
    realsteel::web::GuestMemory memory;
    constexpr uint32_t base = 0x82000000;
    constexpr unsigned iterations = 3'000'000;
    if (!memory.MapContiguous(base, 8 << 20)) return 1;
    for (unsigned bytes : {64u << 10, 8u << 20}) {
        const unsigned mask = bytes / 4 - 1;
        for (unsigned run = 0; run < 6; ++run) {
            const auto start = std::chrono::steady_clock::now();
            uint32_t sum = 0;
            for (uint32_t i = 0; i < iterations; ++i) {
                const auto address = base + 4 * ((i * 1031u) & mask);
                uint32_t value;
                if (!memory.Store(address, i) || !memory.Load(address, value)) return 2;
                sum += value;
            }
            const auto elapsed = std::chrono::steady_clock::now() - start;
            if (sum != uint32_t(uint64_t{iterations} * (iterations - 1) / 2)) return 3;
            if (run) std::printf("%u KiB: %.2f ns/store+load\n", bytes / 1024,
                std::chrono::duration<double, std::nano>(elapsed).count() / iterations);
        }
    }
}
