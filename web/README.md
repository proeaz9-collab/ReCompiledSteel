# ReCompiled Steel web lobby

A two-player browser lobby. Enter a nickname, make a room, and share its invite link. Your friend can join with a nickname through the link or by typing the room code. The room stays open while at least one player is connected.

This package covers room discovery and membership. The game runtime, rendering, input synchronization, and fights still require a browser port. These rooms are independent of the native UDP lobby.

## Run

With Node.js 22 or newer, run from this directory:

```sh
npm ci
npm start
```

Open http://localhost:8080. On a public host, serve the Node application behind HTTPS at the domain root. Preserve the original HTTP Host header and forward the WebSocket upgrade on `/room`. Both players need to open the same deployment. The default listen address is `0.0.0.0:8080`. Set `HOST` or `PORT` to override it.

`npm test` checks invite joining, the two-player limit, disconnect cleanup, and static routes.

## WebAssembly runtime work

`runtime/guest_memory.cpp` implements a paged guest address space for the
ReXGlue memory layout. The executable's two virtual ranges and the physical
GPU/CPU views share pages. The implementation supports checked, big-endian
scalar reads and writes, including page crossings.

Build the standalone smoke test with Emscripten 4.0.10 and Node.js:

```sh
runtime/build-smoke-test.sh
```

The command verifies the Wasm module in Node. To run the same check in a
browser, serve `runtime/build` over HTTP and open `guest_memory_test.html`.
This target uses synthetic inputs. It does not require an Xbox executable or
contain game code, shaders, or assets.

The opt-in `runtime/rexglue-wasm-codegen.patch` redirects generated memory
accesses to the paged backend, passes explicit lengths for raw accesses,
and routes indirect calls through the SDK's resolver. It targets the
same ReXGlue revision as the iPadOS build, `509ed5bffcffefbdf77ad7132db8dbc2dd570b32`.
A host using it must add `web/runtime` to its include path, define
`REXGLUE_WASM_PAGED_MEMORY`, and pass `CodegenBase(memory)` to the entry
point in place of the native memory base.

Check out the pinned SDK revision, then run `git submodule update --init
thirdparty/simde` in the SDK checkout. Run `runtime/check-codegen.sh
/path/to/rexglue-sdk` to apply the patch to a temporary source tree and
compile the patched macros and real ReXGlue PowerPC context with Wasm SIMD.
The test uses mock MMIO and indirect-call handlers and leaves the SDK
checkout untouched. Regenerate guest sources when using the patched
generator. It emits distinct names for integer and floating-point SIMD masks
because both share a native vector type in WebAssembly.

The Wasm FPSCR implementation preserves guest control bits. WebAssembly
arithmetic continues to use its fixed rounding and denormal behavior.

Booting the complete game still requires a browser mode in the SDK itself.
The guest allocator, platform services, function registration and host
kernel accesses still assume the native memory model.

## WebGPU presentation

The browser build reuses the C++ Xenos texture decoder from the native
replayer. `graphics/presenter.mjs` uploads decoded RGBA textures and presents
them through WebGPU with aspect-ratio preservation and the native SDR
gamma and sharpening options. A renderer on the same WebGPU device
can hand its output texture directly to the presenter.

Build the diagnostic with Emscripten 4.0.10 and Node.js:

```sh
graphics/build-smoke-test.sh
```

The script checks a synthetic RSTX texture in Node. Serve
`graphics/build` from localhost or HTTPS and open `smoke.html` to check that
the same texture reaches the WebGPU canvas with the expected colors and
orientation. This covers texture decode and final presentation. Replaying
the game's 3D draw calls and synchronizing fights are still required.

## Translating Xenos shaders to WGSL

The browser translator accepts HLSL from the repository's patched
XenosRecomp in single-file mode, with its Real Steel prelude included.
It replaces the Vulkan descriptor heaps with fixed bindings for the slots
used by each shader. It supports 2D, volume, and cube sampling plus 2D
texture weights. It passes constant data through a uniform block and a
read-only storage buffer. It produces both WGSL and a JSON binding manifest.

```sh
python3 graphics/shaders/translate.py shader.hlsl shader.wgsl
```

The build uses DXC 1.8.2505.1 and Naga (naga-wasi-cli 0.1.0). Use
`graphics/shaders/check-shaders.sh /path/to/shader_common.h` with the patched
XenosRecomp header to compile the synthetic test shaders. Serve the output
directory over localhost or HTTPS and open `smoke.html` to check pixel
output from the translated vertex and fragment shaders in WebGPU.

Generate a local cache from the extracted game and Title Update:

```sh
python3 graphics/shaders/build-cache.py \
  --game /path/to/work/game --tu /path/to/work/tu \
  --xenosrecomp /path/to/XenosRecomp/build/XenosRecomp \
  --prelude /path/to/XenosRecomp/XenosRecomp/shader_common.h \
  --out graphics/build/game-shaders
```

The builder writes `index.json` with the container hashes, bindings,
and translation failures. Keep the output with the local game files.
Chromium WebGPU accepted all 406 shader modules from the game and
Title Update 3. Linking the game's vertex and fragment pairs, binding
textures and constants for each draw, and rendering gameplay still
require a browser draw replay pipeline.

## Replaying frame geometry

The browser reuses the C++ RSCP parser for version 15 frame captures.
It converts captured vertex streams and 16-bit and 32-bit index buffers to
WebGPU byte order. Inline quad lists become indexed triangles, and indexed
triangle strips retain restart markers. The reader exposes the captured
viewport and shader container IDs for selecting a draw pipeline.

```sh
graphics/replay/build-smoke-test.sh
```

The script verifies a synthetic RSCP capture in Node. Serve
`graphics/replay/build` over localhost or HTTPS and open `smoke.html`
to check a draw's pixels in WebGPU. Full frame replay still needs the
game's vertex layout and per-draw state, texture and constant bindings,
and render target switching.
