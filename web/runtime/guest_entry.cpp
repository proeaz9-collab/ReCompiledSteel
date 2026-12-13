#include <rex/audio/sdl/sdl_audio_system.h>
#include "realsteel_gpu.h"
#include "realsteel_init.h"
#include <rex/kernel/init.h>
#include <rex/logging.h>
#include <rex/runtime.h>
#include <rex/system/xthread.h>
#include <atomic>
#include <array>
#include <cstdio>

#include <rex/input/device_assignment.h>
#include <rex/input/input_driver.h>
#include <rex/input/input_system.h>
#include <emscripten/emscripten.h>
#include <emscripten/threading.h>
#include <mutex>
#include <deque>

namespace rex::input {
namespace {
constexpr auto pad = static_cast<DeviceId>(1);
constexpr auto pad2 = static_cast<DeviceId>(2);
std::mutex state_mutex;
struct Controller {
    X_INPUT_STATE state{};
    std::deque<X_INPUT_KEYSTROKE> strokes;
};
std::array<Controller, 2> controllers;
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
        info.id = pad2;
        info.name = "Browser controller 2";
        out.push_back(info);
    }

    X_RESULT GetDeviceState(DeviceId id, X_INPUT_STATE* output) override {
        if (id != pad && id != pad2) return X_ERROR_DEVICE_NOT_CONNECTED;
        std::lock_guard lock(state_mutex);
        if (output) *output = controllers[id == pad2].state;
        ++polls;
        return X_ERROR_SUCCESS;
    }

    X_RESULT GetDeviceCapabilities(DeviceId id, uint32_t, X_INPUT_CAPABILITIES* output) override {
        if (id != pad && id != pad2) return X_ERROR_DEVICE_NOT_CONNECTED;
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
    X_RESULT GetDeviceKeystroke(DeviceId id, uint32_t, X_INPUT_KEYSTROKE* output) override {
        if (id != pad && id != pad2) return X_ERROR_DEVICE_NOT_CONNECTED;
        std::lock_guard lock(state_mutex);
        auto& strokes = controllers[id == pad2].strokes;
        if (strokes.empty()) return X_ERROR_EMPTY;
        if (!output) return X_ERROR_INVALID_PARAMETER;
        *output = strokes.front();
        strokes.pop_front();
        return X_ERROR_SUCCESS;
    }
};
}  // namespace

extern "C" EMSCRIPTEN_KEEPALIVE unsigned rs_pad_polls() { return polls.load(); }

void UpdateController(unsigned index, int buttons, int lt, int rt, int lx, int ly, int rx, int ry) {
    auto& [state, strokes] = controllers[index];
    std::lock_guard lock(state_mutex);
    state.packet_number = static_cast<uint32_t>(state.packet_number) + 1;
    // The menus read XInput keystrokes, including taps between state polls.
    constexpr uint16_t keys[] = {0x5810, 0x5811, 0x5812, 0x5813, 0x5814, 0x5815,
                                 0x5816, 0x5817, 0x5805, 0x5804, 0, 0,
                                 0x5800, 0x5801, 0x5802, 0x5803};
    const unsigned changed = static_cast<uint16_t>(state.gamepad.buttons) ^ buttons;
    for (unsigned i = 0; i < 16; ++i) {
        if (!keys[i] || !(changed & (1u << i))) continue;
        X_INPUT_KEYSTROKE stroke{};
        stroke.virtual_key = keys[i];
        stroke.flags = (buttons & (1u << i)) ? X_INPUT_KEYSTROKE_KEYDOWN : X_INPUT_KEYSTROKE_KEYUP;
        if (strokes.size() == 64) strokes.pop_front();
        strokes.push_back(stroke);
    }
    state.gamepad.buttons = buttons;
    state.gamepad.left_trigger = lt;
    state.gamepad.right_trigger = rt;
    state.gamepad.thumb_lx = lx;
    state.gamepad.thumb_ly = ly;
    state.gamepad.thumb_rx = rx;
    state.gamepad.thumb_ry = ry;
}

extern "C" EMSCRIPTEN_KEEPALIVE void rs_update_pad(int buttons, int lt, int rt,
                                                    int lx, int ly, int rx, int ry) {
    UpdateController(0, buttons, lt, rt, lx, ly, rx, ry);
}

extern "C" EMSCRIPTEN_KEEPALIVE void rs_update_pad2(int buttons, int lt, int rt,
                                                     int lx, int ly, int rx, int ry) {
    UpdateController(1, buttons, lt, rt, lx, ly, rx, ry);
}

std::unique_ptr<InputSystem> BrowserInput(bool) {
    auto input = std::make_unique<InputSystem>(nullptr);
    input->AddDriver(std::make_unique<BrowserPad>());
    input->SetDeviceAssignment(std::make_unique<SlotAssignment>());
    return input;
}
}  // namespace rex::input

namespace { std::atomic<unsigned> swaps{0}; }
extern "C" EMSCRIPTEN_KEEPALIVE uintptr_t rs_swap_counter() {
    return reinterpret_cast<uintptr_t>(&swaps);
}
bool PublishGuestFrame();
void RealSteelSwapHook() {
    const bool published = PublishGuestFrame();
    const auto count = ++swaps;
    if (published) emscripten_futex_wake(&swaps, 1);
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
