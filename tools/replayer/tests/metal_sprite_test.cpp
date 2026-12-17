// Standalone headless Vulkan test. Link instead of shader_library.cpp.
// Shader IDs exercise the iPad draw filters. The test uses its own GLSL
// programs and data, no game code or cache. Run beside sprite.{vert,frag}.spv.
#include <bit>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>

#include "shader_library.h"
#include "vk_backend.h"
using namespace rs::vk;
using namespace rs::capture;
bool ShaderLibrary::Init(const std::string&) { return true; }
const ShaderInfo* ShaderLibrary::FindByVa(uint32_t) { return nullptr; }
const ShaderInfo* ShaderLibrary::FindVariantByVa(uint32_t, uint32_t) {
  return nullptr;
}
const ShaderInfo* ShaderLibrary::FindByContainer(uint64_t id, bool vs) {
  static std::map<uint64_t, ShaderInfo> sh;
  auto& x = sh[id];
  if (x.cache_hash) return &x;
  x.container_fnv = x.cache_hash = id;
  x.is_vertex = vs;
  std::ifstream file(vs ? "sprite.vert.spv" : "sprite.frag.spv",
                     std::ios::binary | std::ios::ate);
  if (!file || file.tellg() <= 0) std::exit(1);
  x.spirv.resize(file.tellg() / 4);
  file.seekg(0);
  file.read((char*)x.spirv.data(), x.spirv.size() * 4);
  if (vs) x.fetches.push_back({id, 0, 0, 0, 5, 37, 0});
  return &x;
}
// Linear 64x64 BC3 texture with an opaque green center and transparent border.
struct Source : TextureSource {
  bool Fetch(uint32_t, uint64_t, DecodedTexture& out) override {
    uint32_t fetch[6] = {0, 20 | 64, 63 | (63 << 13), 0, 0, 0x200};
    std::vector<uint8_t> data(4096);
    for (int y = 4; y < 12; y++)
      for (int x = 4; x < 12; x++) {
        auto at = (16 * y + x) * 16;
        data[at + 1] = 255;
        data[at + 8] = 7;
        data[at + 9] = 224;
      }
    return DecodeGuestTexture("synthetic HUD BC3", fetch, std::move(data), out);
  }
};
int main() {
  Source src;
  RenderOptions o;
  o.window = false;
  o.metal_layer = (void*)1;
  o.texture_source = &src;
  o.validation = true;
  o.use_cull = true;
  Renderer r;
  if (!r.Init(o)) return 2;
  FrameData f{};
  f.version = 15;
  f.command_blob.resize(64);
  f.commands = {{52, 0, 32, 0}, {18, 0, 32, 32}};
  f.command_blob[27] = 63;
  f.command_blob[28] = f.command_blob[31] = 255;
  DrawRecord d{};
  d.kind = DrawKind::kInline;
  d.primitive_type = 13;
  d.count = 4;
  d.arg6 = 20;
  d.payload_bytes = 80;
  d.dispatch_caller = 0x821B1E94;
  d.ps_container = 0x87730216AB2B033Cull;
  d.textures[0] = 0x5000;
  d.texture_fmt[0] = 0x1114;
  d.vp_w = 1280;
  d.vp_h = 720;
  f.payload_blob.resize(80);
  float points[] = {-1, -1, 1, -1, 1, 1, -1, 1};
  for (int i = 0; i < 8; i++) {
    uint32_t u;
    memcpy(&u, &points[i], 4);
    u = std::byteswap(u);
    memcpy(f.payload_blob.data() + i / 2 * 20 + i % 2 * 4, &u, 4);
  }
  std::vector<uint8_t> img;
  constexpr unsigned center = 4 * (360 * 1280 + 640),
                     corner = 4 * (90 * 1280 + 100);
  auto test = [&](const char* name, uint64_t id, bool crowd, bool hud,
                  uint32_t depth, uint32_t blend, bool visible = true,
                  bool transparent = true) {
    d.vs_container = id;
    d.rs[2] = depth;
    d.rs[9] = blend;
    d.rs[10] = blend ? 0x80000000u : 0;
    f.draws = {d};
    r.SetLowEnd(crowd, false);
    r.SetMetalUI(hud);
    r.DrawListOnce();
    f.index++;
    if (!r.Render(f, img) || img.size() != 1280 * 720 * 4) exit(3);
    if (img[center + 1] != (visible ? 255 : 0) ||
        img[center + 2] != (visible ? 0 : 255) ||
        img[corner + 2] != (transparent ? 255 : 0)) {
      std::fprintf(stderr, "Unexpected pixel in %s\n", name);
      std::exit(4);
    }
    std::printf("PASS %s\n", name);
  };
  for (auto id : {0xF32A48B500000001ull, 0xD5D3FAC300000001ull}) {
    test("crowd_off", id, false, true, 0, 0x07010706, false);
    test("crowd_on", id, true, true, 0, 0x07010706);
  }
  auto id = 0x405BE2A6FDC8C3CDull;
  test("blue_background", id, true, false, 2, 0x07010706, false);
  f.commands[1].type = 56;
  d.dispatch_caller = 0x821DA388;
  test("inline_callback", id, true, true, 0, 0x07010706);
  f.commands[1].type = 18;
  d.dispatch_caller = 0x821B1E94;
  test("hud_normal", id, true, false, 0, 0x07010706);
  test("hud_depth_never", id, true, false, 2, 0x07010706, false);
  test("hud_recover", id, true, true, 2, 0x07010706);
  test("hud_no_blend", id, true, false, 0, 0, true, false);
  test("hud_blend_fix", id, true, true, 0, 0);
  d.rs2[2] = 1u << 16;
  test("hud_msaa", id, true, true, 0, 0);
  test("hud_msaa2", id, true, true, 0, 0);
  d.rs2[2] = 2u << 16;
  test("hud_msaa4", id, true, true, 0, 0);
  f.commands = {{52, 0, 32, 0}};
  f.draws.clear();
  f.index++;
  if (!r.Render(f, img) || img.size() != 1280 * 720 * 4 ||
      img[center + 2] != 255)
    return 5;
  std::puts("PASS clear_without_draw");
}
