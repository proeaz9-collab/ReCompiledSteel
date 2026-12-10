#include <cassert>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <thread>

#include <sys/ioctl.h>
#include <sys/socket.h>

#include <rex/chrono/chrono.h>
#include <rex/net/socket.h>
#include <rex/thread/atomic.h>
#include <rex/thread/fiber.h>

namespace {
using rex::thread::Fiber;

struct FiberTest {
    Fiber* main;
    int phase = 0;
};

void RunFiber(void* argument) {
    auto& test = *static_cast<FiberTest*>(argument);
    assert(Fiber::Current() != test.main);
    const int next = test.phase + 2;
    test.phase = 1;
    Fiber::SwitchTo(test.main);
    test.phase = next;
    Fiber::SwitchTo(test.main);
    std::abort();
}
}  // namespace

int main() {
    using rex::chrono::Clock;
    using rex::chrono::WinSystemClock;
    using namespace std::chrono;

    static_assert(REX_PLATFORM_WEB && !REX_PLATFORM_LINUX);
    assert(Clock::host_tick_frequency_platform() == 1000000000);
    const auto start = Clock::host_tick_count_platform();
    const auto start_ms = Clock::QueryHostUptimeMillis();
    std::this_thread::sleep_for(milliseconds(10));
    assert(Clock::host_tick_count_platform() > start);
    assert(Clock::QueryHostUptimeMillis() >= start_ms);

    const auto host = WinSystemClock::to_sys(WinSystemClock::now());
    assert(floor<seconds>(host) >= sys_days{year{2020} / January / 1});
    assert(abs(host - system_clock::now()) < seconds(5));

    int32_t shared_counter = 0;
    Fiber* worker_root = nullptr;
    std::thread worker([&] {
        worker_root = Fiber::ConvertCurrentThread();
        for (int i = 0; i < 1000; ++i) rex::thread::atomic_inc(&shared_counter);
    });
    for (int i = 0; i < 1000; ++i) rex::thread::atomic_inc(&shared_counter);
    worker.join();
    assert(shared_counter == 2000);
    assert(rex::thread::atomic_cas(2000, 1, &shared_counter));
    assert(shared_counter == 1);

    FiberTest test{Fiber::ConvertCurrentThread()};
    worker_root->Destroy();
    assert(Fiber::Current() == test.main);
    auto* fiber = Fiber::Create(256 * 1024, RunFiber, &test);
    assert(fiber);
    Fiber::SwitchTo(fiber);
    assert(Fiber::Current() == test.main && test.phase == 1);
    Fiber::SwitchTo(fiber);
    assert(Fiber::Current() == test.main && test.phase == 2);
    fiber->Destroy();
    test.main->Destroy();
    assert(!Fiber::Current());

    const int socket = ::socket(AF_INET, SOCK_STREAM, 0);
    assert(socket >= 0);
    int pending = -1;
    assert(rex::net::socket_ioctl(socket, FIONREAD, reinterpret_cast<uint8_t*>(&pending)) == 0);
    assert(pending == 0);
    assert(rex::net::socket_close(socket) == 0);
    assert(rex::net::socket_close(socket) == -1);

    std::puts("ReXGlue WebAssembly clock, shared atomics, fibers and socket descriptors passed");
}
