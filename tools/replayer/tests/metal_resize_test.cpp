#include "capture_format.h"
#include "vk_backend.h"
#include "texture_decode.h"
#include <atomic>
#include <cstdio>
#include <future>
#include <vector>

// Run with a Vulkan validation layer and synchronization validation enabled.
// Only the Metal resource policy is selected. No CAMetalLayer is accessed.
struct Source : rs::vk::TextureSource {
  std::atomic<unsigned> fetches{0};
  bool Fetch(uint32_t phys, uint64_t, rs::capture::DecodedTexture& out) override {
    ++fetches;
    out.width = out.height = 64;
    out.layers = phys == 0x5000 ? 6 : 1;
    out.rgba.assign(64 * 64 * 4 * out.layers, 255);
    return true;
  }
};

namespace {
std::promise<void> reached_submit;
std::promise<void> resume;
std::atomic<bool> paused{false};
bool WaitForeground() {
  if (paused.exchange(false)) {
    reached_submit.set_value();
    resume.get_future().wait();
  }
  return true;
}
}

int main() {
  Source source;
  rs::vk::RenderOptions options{};
  options.texture_source = &source;
  options.window = false;
  options.wait_foreground = &WaitForeground;
  options.metal_layer = reinterpret_cast<void*>(1);
  options.validation = true;
  options.shaders_dir = ".";
  rs::vk::Renderer renderer;
  if (!renderer.Init(options)) return 2;
  rs::capture::FrameData frame;
  frame.version = 15;
  frame.draws.emplace_back().textures[0] = 0x4000;
  frame.draws.back().textures[1] = 0x5000;
  frame.commands = {{52, 0, 32, 0}, {53, 0, 16, 32}, {39, 0, 32, 48},
                    {52, 0, 32, 80}, {53, 0, 16, 112}, {53, 0, 16, 128}};
  frame.command_blob.assign(144, 0);
  frame.command_blob[27] = frame.command_blob[107] = 0x3F;
  frame.command_blob[28] = frame.command_blob[29] = 255;
  frame.command_blob[108] = frame.command_blob[111] = 255;
  frame.resolves.push_back({1, 1, 0x1000, {0, 6, 1279 | (719 << 13)}});
  frame.resolves.push_back({4, 1, 0x2000, {0, 22, 255 | (255 << 13)}});
  frame.resolves.push_back({5, 1, 0x3000, {0, 22, 255 | (255 << 13)}});
  std::vector<uint8_t> rgba;
  if (!renderer.Render(frame, rgba) || rgba.empty()) return 3;
  std::printf("RGBA: %u %u %u %u\n", rgba[0], rgba[1], rgba[2], rgba[3]);
  if (!renderer.Render(frame, rgba) || rgba.empty()) return 4;
  for (unsigned i=0; i<10; ++i) {
    renderer.SetLiveOptions(i%2 ? 1554 : 690, i%2 ? 1080 : 480, false, 1.0f, false);
    if (!renderer.Render(frame,rgba) || rgba.empty()) return 5;
    if (rgba[0] || rgba[1] || rgba[2] < 250) return 6;
  }
  if (source.fetches != 2) return 7;
  renderer.ReloadTextures();
  if (!renderer.Render(frame, rgba) || source.fetches != 4) return 8;
  // Simulate the OS suspending the app while a frame is being recorded.
  paused = true;
  auto pending = std::async(std::launch::async, [&] { return renderer.Render(frame, rgba); });
  const bool reached = reached_submit.get_future().wait_for(std::chrono::seconds(5)) ==
                       std::future_status::ready;
  const bool blocked = pending.wait_for(std::chrono::milliseconds(10)) == std::future_status::timeout;
  resume.set_value();
  if (!pending.get() || !reached || !blocked || rgba.empty() || rgba[2] < 250) return 9;
  std::puts("Submission paused and resumed");

  // Compare exactly the same 1440p frame with full and reduced tile areas.
  // An inset red clear must not touch the blue background outside its bounds.
  renderer.SetLiveOptions(2560, 1440, false, 1.0f, false);
  frame.commands.insert(frame.commands.end(), {{33, 0, 32, 144}, {52, 0, 32, 176},
                                                {53, 0, 16, 208}});
  frame.command_blob.resize(224);
  frame.command_blob[163] = 64;
  frame.command_blob[167] = 64;
  frame.command_blob[171] = 160;
  frame.command_blob[175] = 90;
  frame.command_blob[203] = 0x3F;
  frame.command_blob[204] = frame.command_blob[205] = 255;
  frame.resolves.push_back({8, 1, 0x40000, {0, 6, 159 | (89 << 13)}});
  renderer.SetMetalTileCulling(false);
  std::vector<uint8_t> reference;
  if (!renderer.Render(frame, reference) || reference.size() != 1280 * 720 * 4) return 10;
  renderer.DrawListOnce();
  if (!renderer.Render(frame, reference)) return 11;
  renderer.SetMetalTileCulling(true);
  renderer.DrawListOnce();
  if (!renderer.Render(frame, rgba) || rgba != reference) return 12;
  if (rgba[2] != 255 || rgba[4 * (100 * 1280 + 100)] != 255) return 13;
  std::puts("1440p full and reduced render areas match");
  std::puts("Repeated passes and back-to-back depth copies completed");
}
