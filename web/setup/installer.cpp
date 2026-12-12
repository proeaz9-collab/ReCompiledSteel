#include "install.h"

#include <emscripten/emscripten.h>

#include <exception>
#include <string>

namespace {
std::string error;

EM_JS(void, report_progress, (double fraction), {
    postMessage({ type: 'progress', fraction });
});
}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE
bool rs_prepare_packages(unsigned addon_count) {
    rs::setup::Plan plan{
        .game = "/packages/game",
        .update = "/packages/update",
        .addons = {},
        .dest = "/installed",
        .user_root = "/installed/user",
    };
    try {
        for (unsigned i = 0; i < addon_count; ++i)
            plan.addons.emplace_back("/packages/addon" + std::to_string(i));
        return rs::setup::Run(plan, [](const std::string&) {},
                              [](double fraction, const std::string&) {
                                  report_progress(fraction);
                              }, &error);
    } catch (const std::exception& exception) {
        error = exception.what();
        return false;
    }
}

EMSCRIPTEN_KEEPALIVE
const char* rs_install_error() {
    return error.c_str();
}
}
