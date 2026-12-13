#include <rex/filesystem/vfs.h>
#include <rex/logging.h>
#include <rex/kernel/init.h>
#include <rex/runtime.h>
#include <rex/ppc/function.h>
#include <rex/system/function_dispatcher.h>
#include <rex/system/thread_state.h>

#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <string_view>
#include <thread>

#include "rexglue_memory.h"

namespace {

constexpr uint32_t kEntry = 0x82400100;
constexpr uint32_t kInput = 0x12345678;

uint8_t* AdvancePointer(rex::MappedPtr<uint8_t> input) {
    return input.host_address() + 1;
}

void UpdateWord(PPCContext& ctx, uint8_t* base) {
    const uint32_t address = ctx.r3.u32;
    REX_STORE_U32(address, REX_LOAD_U32(address) ^ kInput);
}

void NoOp(PPCContext&, uint8_t*) {}

#ifdef STEEL_BENCH_DISPATCH
bool BenchmarkDispatch(rex::runtime::FunctionDispatcher* dispatcher) {
    for (int run = 0; run < 8; ++run) {
        constexpr unsigned count = 2000000;
        unsigned matches = 0;
        auto start = std::chrono::steady_clock::now();
        for (unsigned i = 0; i < count; ++i) {
            matches += dispatcher->GetFunction(kEntry + 4 * (i % 64)) == UpdateWord;
        }
        auto elapsed = std::chrono::steady_clock::now() - start;
        if (matches != count / 2) return false;
        if (run) std::printf("Dispatch %.2f ns/lookup\n",
                             std::chrono::duration<double, std::nano>(elapsed).count() / count);
    }
    return true;
}
#endif

bool Run() {
    std::filesystem::create_directory("/game");
    std::filesystem::create_directory("/update");
    std::ofstream("/game/base.test") << "base";
    std::ofstream("/update/update.test") << "update";

    rex::Runtime runtime("/game", "/user", "/update");
    rex::RuntimeConfig config{.tool_mode = true};
    if (runtime.Setup(std::move(config)) != 0) return false;
    if (!runtime.file_system()->ResolvePath("game:\\base.test") ||
        !runtime.file_system()->ResolvePath("update:\\update.test")) {
        return false;
    }

    auto* memory = runtime.memory();
    const uint32_t address = memory->SystemHeapAlloc(8192);
    if (!address) return false;
    auto* bytes = memory->TranslatePaged(address, 8192);
    if (!bytes || memory->HostToGuestVirtual(bytes + 4097) != address + 4097) return false;
    auto* dispatcher = runtime.function_dispatcher();
    if (!dispatcher->InitializeFunctionTable(kEntry, 0x100, 0x82400000, 0x10000, true) ||
        !dispatcher->SetFunction(kEntry, UpdateWord)) {
        return false;
    }
    rex::runtime::ThreadState thread(1, address + 8192, 0, memory);
    // Kernel exports must translate both incoming guest pointers and returned
    // host pointers through the page map, including across a page boundary.
    auto& context = *thread.context();
    context.r3.u64 = address + 4095;
    rex::ppc::HostToGuestFunction<AdvancePointer>(context, memory->codegen_base());
    if (context.r3.u32 != address + 4096) return false;
    uint64_t args[]{address + 4094};
    bytes[4094] = 0x12;
    bytes[4095] = 0x34;
    bytes[4096] = 0x56;
    bytes[4097] = 0x78;
    if (dispatcher->Execute(&thread, kEntry, args, 1) != args[0] || bytes[4094] || bytes[4095] ||
        bytes[4096] || bytes[4097]) {
        return false;
    }
    dispatcher->RegisterModule("test", kEntry, [](rex::runtime::IModuleRegistrar* registrar) {
        for (unsigned i = 0; i < 64; ++i) {
            registrar->SetFunction(kEntry + 4 * i, i & 1 ? NoOp : UpdateWord);
        }
    });
#ifdef STEEL_BENCH_DISPATCH
    if (!BenchmarkDispatch(dispatcher)) return false;
#endif
    if (dispatcher->GetFunction(kEntry) != UpdateWord ||
        dispatcher->GetFunction(kEntry) != UpdateWord || dispatcher->GetFunction(kEntry + 1)) {
        return false;
    }
    // Warm this thread, replace the binding from another worker, then
    // verify both ordinary and dynamically allocated targets disappear.
    bool rebound = false;
    std::thread worker([&] { rebound = dispatcher->SetFunction(kEntry, NoOp); });
    worker.join();
    if (!rebound || dispatcher->GetFunction(kEntry) != NoOp ||
        dispatcher->Execute(&thread, kEntry, args, 1) != args[0] || bytes[4094]) {
        return false;
    }
    auto thunk = dispatcher->AllocateThunk(UpdateWord, kEntry);
    if (!thunk || dispatcher->GetFunction(thunk) != UpdateWord ||
        dispatcher->GetFunction(kEntry) != NoOp || !dispatcher->UnregisterModule("test") ||
        dispatcher->GetFunction(kEntry) || dispatcher->GetFunction(thunk)) {
        return false;
    }
    memory->SystemHeapFree(address);
    return !memory->TranslateVirtual(address);
}

int LoadExecutable() {
    rex::Runtime runtime("/game", "/user", "/update");
    rex::RuntimeConfig config{.kernel_init = rex::kernel::InitializeKernel, .tool_mode = true};
    if (!std::filesystem::is_regular_file("/game/default.xex") ||
        !std::filesystem::is_regular_file("/game/default.xexp")) {
        std::fputs("The game executable or title update is missing.\n", stderr);
        return 2;
    }
    if (const auto status = runtime.Setup(std::move(config)); status != 0) {
        std::fprintf(stderr, "Runtime setup failed: %08X\n", unsigned(status));
        return 3;
    }
    if (const auto status = runtime.LoadXexImage("game:\\default.xex"); status != 0) {
        std::fprintf(stderr, "XEX load failed: %08X\n", unsigned(status));
        return 4;
    }
    std::puts("ReXGlue loaded the game executable and applied the title update");
    return 0;
}

}  // namespace

int main(int argc, char** argv) {
    rex::InitLoggingEarly();
    if (argc == 2 && std::string_view(argv[1]) == "--load-xex") return LoadExecutable();
    if (!Run()) {
        std::fputs("ReXGlue WebAssembly boot test failed\n", stderr);
        return 1;
    }
    std::puts("ReXGlue initialized, mounted game and update directories, and executed a guest function");
}
