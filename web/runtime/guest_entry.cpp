#include <rex/audio/sdl/sdl_audio_system.h>
#include "realsteel_gpu.h"
#include "realsteel_init.h"
#include <rex/kernel/init.h>
#include <rex/logging.h>
#include <rex/runtime.h>
#include <rex/system/xthread.h>
#include <atomic>
#include <cstdio>

#include <rex/input/device_assignment.h>
#include <rex/input/input_driver.h>
#include <rex/input/input_system.h>
#include <emscripten/emscripten.h>
#include <mutex>

namespace rex::input {
namespace {
constexpr auto pad = static_cast<DeviceId>(1);
std::mutex state_mutex;
X_INPUT_STATE state{};
std::atomic<unsigned> polls{0};

class BrowserPad final : public InputDriver {
 public:
    BrowserPad() : InputDriver(nullptr, 0) {}
    X_STATUS Setup() override { return X_STATUS_SUCCESS; }

    void EnumerateDevices(std::vector<DeviceInfo>& out) override {
        DeviceInfo info{};
        info.id = pad;
        info.name = "Browser controller";
        out.push_back(info);
    }

    X_RESULT GetDeviceState(DeviceId id, X_INPUT_STATE* output) override {
        if (id != pad) return X_ERROR_DEVICE_NOT_CONNECTED;
        std::lock_guard lock(state_mutex);
        if (output) *output = state;
        ++polls;
        return X_ERROR_SUCCESS;
    }

    X_RESULT GetDeviceCapabilities(DeviceId id, uint32_t, X_INPUT_CAPABILITIES* output) override {
        if (id != pad) return X_ERROR_DEVICE_NOT_CONNECTED;
        if (output) {
            *output = {};
            output->type = XINPUT_DEVTYPE_GAMEPAD;
            output->sub_type = 1;
            auto& caps = output->gamepad;
            caps.buttons = 0xF3FF;
            caps.left_trigger = caps.right_trigger = 255;
            caps.thumb_lx = caps.thumb_ly = caps.thumb_rx = caps.thumb_ry = 32767;
        }
        return X_ERROR_SUCCESS;
    }

    X_RESULT SetDeviceVibration(DeviceId, X_INPUT_VIBRATION*) override { return X_ERROR_SUCCESS; }
    X_RESULT GetDeviceKeystroke(DeviceId, uint32_t, X_INPUT_KEYSTROKE*) override { return X_ERROR_EMPTY; }
};
}  // namespace

extern "C" EMSCRIPTEN_KEEPALIVE unsigned rs_pad_polls() { return polls.load(); }

extern "C" EMSCRIPTEN_KEEPALIVE void rs_update_pad(int buttons, int lt, int rt,
                                                    int lx, int ly, int rx, int ry) {
    std::lock_guard lock(state_mutex);
    state.packet_number = static_cast<uint32_t>(state.packet_number) + 1;
    state.gamepad.buttons = buttons;
    state.gamepad.left_trigger = lt;
    state.gamepad.right_trigger = rt;
    state.gamepad.thumb_lx = lx;
    state.gamepad.thumb_ly = ly;
    state.gamepad.thumb_rx = rx;
    state.gamepad.thumb_ry = ry;
}

std::unique_ptr<InputSystem> BrowserInput(bool) {
    auto input = std::make_unique<InputSystem>(nullptr);
    input->AddDriver(std::make_unique<BrowserPad>());
    input->SetDeviceAssignment(std::make_unique<SlotAssignment>());
    return input;
}
}  // namespace rex::input

// This probe records the native present hook without a graphics device.
void RealSteelSwapHook() {
    static std::atomic<unsigned> swaps{0};
    const auto count = ++swaps;
    if (count == 1 || count % 120 == 0) {
        std::printf("Guest VdSwap %u\n", count);
    }
}

int main() {
    rex::InitLoggingEarly();
    rex::Runtime runtime("/game", "/user", "/update");
    rex::RuntimeConfig config{.kernel_init = rex::kernel::InitializeKernel, .tool_mode = false};
    config.input_factory = REX_INPUT_BACKEND(rex::input::BrowserInput);
    config.graphics = realsteel::gpu::Create();
    config.audio_factory = REX_AUDIO_BACKEND(rex::audio::sdl::SDLAudioSystem);
    if (const auto status = runtime.Setup(PPCImageConfig, std::move(config)); status != 0) {
        std::fprintf(stderr, "Runtime setup failed: %08X\n", unsigned(status));
        return 2;
    }
    if (const auto status = runtime.LoadXexImage("game:\\default.xex"); status != 0) {
        std::fprintf(stderr, "XEX load failed: %08X\n", unsigned(status));
        return 3;
    }
    auto thread = runtime.LaunchModule();
    if (!thread) return 4;
    std::puts("Real guest entry point scheduled");
    thread->Wait(0, 0, 0, nullptr);
    return 0;
}
