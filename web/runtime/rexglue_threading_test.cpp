#include <atomic>
#include <cassert>
#include <chrono>
#include <cstdio>
#include <thread>
#include <rex/thread.h>

using namespace std::chrono_literals;
using namespace rex::thread;

int main() {
    const auto main_id = current_thread_system_id();
    std::atomic<unsigned> count{0};
    std::atomic<bool> about_to_suspend{false};
    Thread::CreationParameters params;
    params.create_suspended = true;
    params.initial_priority = 1;
    auto worker = Thread::Create(params, [&] {
        assert(AlertableSleep(100ms) == SleepResult::kAlerted);
        assert(AlertableSleep(100ms) == SleepResult::kAlerted);
        assert(AlertableSleep(10ms) == SleepResult::kSuccess);
        about_to_suspend = true;
        uint32_t previous = 0;
        assert(Thread::GetCurrentThread()->Suspend(&previous) && previous == 0);
    });
    assert(worker);
    const auto worker_id = worker->system_id();
    assert(worker_id && worker_id != main_id);
    assert(worker->priority() == 1);
    assert(!worker->Suspend());
    worker->QueueUserCallback([&] {
        assert(current_thread_system_id() == worker_id);
        assert(count++ == 0);
        Thread::GetCurrentThread()->QueueUserCallback([&] {
            assert(current_thread_system_id() == worker_id);
            assert(count++ == 2);
        });
        assert(count == 2);
    });
    worker->QueueUserCallback([&] {
        assert(current_thread_system_id() == worker_id);
        assert(count++ == 1);
    });
    assert(count == 0);
    uint32_t previous = 0;
    assert(worker->Resume(&previous) && previous == 1);
    const auto deadline = std::chrono::steady_clock::now() + 2s;
    while (!about_to_suspend || !worker->Resume(&previous)) {
        assert(std::chrono::steady_clock::now() < deadline);
        std::this_thread::sleep_for(1ms);
    }
    assert(previous == 1);
    assert(Wait(worker.get(), false, 1s) == WaitResult::kSuccess);
    assert(count == 3);
    std::puts("ReXGlue WebAssembly alertable callbacks and self-suspension passed");
}
