# ReCompiled Steel web lobby

A two-player browser lobby. Enter a nickname, make a room, and share its invite link. Your friend can join with a nickname through the link or by typing the room code. The room stays open while at least one player is connected.

The 2P launcher can host a single game and stream the rendered canvas to the second player. These rooms are independent of the native UDP lobby.

## Run

With Node.js 22 or newer, run from this directory:

```sh
npm ci
npm start
```

Open http://localhost:8080. On a public host, serve the Node application behind HTTPS at the domain root. Preserve the original HTTP Host header and forward the WebSocket upgrade on `/room`. Both players need to open the same deployment. The default listen address is `0.0.0.0:8080`. Set `HOST` or `PORT` to override it.

`npm test` checks invite joining, the two-player limit, disconnect cleanup, and static routes.

## Packaging the browser diagnostics

With Node.js 22 or newer and Emscripten 4.0.10 on the PATH, run these
commands from `web/`:

```sh
npm ci
./build-diagnostics.sh
```

The archive in `build/recompiled-steel-browser-diagnostics.tar.gz`
contains the lobby, local package importer, WebGPU replay diagnostic
and launch instructions. The script takes an optional archive path.

## Preparing local game packages

The browser setup diagnostic builds the same STFS installer used on iPadOS
with Emscripten 4.0.10:

```sh
npm ci
setup/build.sh
python3 -m http.server 3000 --directory setup/build
```

Open http://localhost:3000 and select the base game and Title Update 3.
Each file can be a raw STFS package or a ZIP archive containing a single
package. A Web Worker reads the ZIP locally, mounts the STFS packages
read-only and extracts them to a temporary WebAssembly filesystem. The page
reports the sizes of `default.xex` and `default.xexp` and releases the worker.
This diagnostic verifies package preparation. The separate
`browser-setup-runtime` Actions artifact also passes both executable files to
the WebAssembly ReXGlue loader and applies the title update locally. Extract
that artifact and run `python3 serve.py` from it. Open
http://127.0.0.1:8080 in a browser with WebAssembly thread support.

## GitHub Pages

Set **Settings → Pages → Build and deployment → Source** to **GitHub Actions**.
After the Browser WebAssembly check succeeds on `browser`, the Pages workflow
on `main` publishes its loader artifact to the repository's Pages site. Its service worker
sets the isolation headers needed for WebAssembly threads on static hosting.
The deployment contains the loader and runtime. Each visitor selects their
own game and title update packages, which remain on their device.

## WebAssembly runtime work

`runtime/guest_memory.cpp` implements a paged guest address space for the
ReXGlue memory layout. The executable's two virtual ranges and the physical
GPU/CPU views share pages. It supports checked, big-endian scalar access
and raw block copies, including page crossings. A block copy validates
the entire guest range before writing to the destination.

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
Apply `runtime/rexglue-wasm-platform.patch` first. A host using paged
memory must build with C++ exceptions, add `web/runtime` to its include path, define
`REXGLUE_WASM_PAGED_MEMORY`, and pass `CodegenBase(memory)` to the entry
point in place of the native memory base.

Check out the pinned SDK revision, then run `git submodule update --init
thirdparty/simde` in the SDK checkout. Run `runtime/check-codegen.sh
/path/to/rexglue-sdk` to apply the patch to a temporary source tree and
compile the patched macros and real ReXGlue PowerPC context with Wasm SIMD.
The test uses mock MMIO and indirect-call handlers and leaves the SDK
checkout untouched. Regenerate guest sources when using the patched
generator. It emits distinct names for integer and floating-point SIMD masks
because both share a native vector type in WebAssembly. An unmapped guest
read or write inside a generated `SEH_TRY` scope raises an access
violation with the guest address and operation. Host WebAssembly traps
still terminate execution.

The Wasm FPSCR implementation preserves guest control bits. WebAssembly
arithmetic continues to use its fixed rounding and denormal behavior.

The opt-in `runtime/rexglue-wasm-paged.patch` connects the SDK guest allocator
and function dispatcher to this paged memory. Apply it after the platform,
code generation and runtime patches, then set `REXGLUE_WEB_MEMORY_ROOT` to
`web/runtime` when configuring for Emscripten. Compile the SDK with
`-sMEMORY64=0 -pthread` and C++ exceptions. With the resulting runtime, run
`runtime/check-rexglue-boot.sh /path/to/sdk /path/to/wasm32-ffmpeg /path/to/output`.
The check starts the runtime, mounts game and update paths, and executes a
test guest function. The package loader additionally verifies XEX loading
and title update application. The public package loader stops after this check.

### Optimize an existing private 2P ZIP

The original 2P ZIP contains linked Wasm. Binaryen can optimize it without
the generated C++ sources. Use Node.js 22+, Python 3.10+ and Binaryen 125
(`wasm-opt` on PATH). The tested package used Linux and zlib 1.3.2.
Run from the repository root with an output path outside the checkout.

```sh
python3 web/runtime/optimize-2p.py /path/to/ReCompiled-Steel-2P.zip /tmp/SteelArena-2P-O3.zip
```

The tool applies the 2P adapter for each crowd setting before optimization.
It checks both the input and output SHA-256. Different compression libraries
or optimizer builds can change the ZIP digest. Keep using the original ZIP
if verification fails. Never publish either ZIP. To run the private loader
test set `STEEL_O3_ZIP` to the resulting file before `npm --prefix web test`.

### Private guest launch

Use the patched SDK and FFmpeg from the wasm32 build above. Generate the
TU3 guest translation units locally using the project manifest. From the
repository root, with Emscripten 4.0.10 active and `npm --prefix web ci`
completed, run

```sh
web/runtime/build-guest.sh /path/to/sdk /path/to/ffmpeg-wasm32 /path/to/generated/default_final /tmp/steel-local
python3 /tmp/steel-local/serve.py
```

The private build defaults to `STEEL_GUEST_PROFILE=release`. It compiles
the generated C++ and the guest hooks with `-O3 -flto` and passes the same
flags at link time. Prebuilt SDK and FFmpeg archives keep their own flags.
The TU3 release executes on pthreads without Asyncify. The diagnostic
profile keeps Asyncify for SDK fiber switching. Use
`STEEL_GUEST_PROFILE=diagnostic` for the original `-O1` profile and
`JOBS=1` on machines with little memory. These settings apply only to
source builds. They cannot change the compiler flags of an existing ZIP.

Stock ReXGlue 0.10.0 output is adapted for paged Wasm memory in a temporary
directory. Release builds also create a private `SteelArena-2P-PPC32.zip`
in the output directory and print its SHA-256. Only explicitly verified
digests in `web/setup/private-runtime.mjs` can run through the public
launcher. Local builds can run directly from their own output directory.
Set `STEEL_LTO_ZIP` to the verified archive to run the loader regression
test with `npm --prefix web test`. Never commit the archive or guest code.

In PPC32, each worker pins contiguous backing within a 16 MiB segment.
A hit checks the allocation bounds, memory owner and mapping generation.
Other accesses retain the page lookup and split-access fallback. Rebuild
both the SDK and all guest objects when changing the memory header.

The renderer consumes one complete snapshot at a time. The producer
publishes it with a release store and can reuse the slot after the consumer
swaps it out. HUD draws send four corners, scale and color per instance.
The GPU emits six vertices per quad and clips small rigid strips on
hardware adapters.

The paged web SDK caches 1,024 indirect PowerPC targets per thread. Each
hit checks the exact guest address, dispatcher and registration generation.
Rebuild the SDK with the current paged patch before linking the guest.
Set `STEEL_BENCH_DISPATCH=1` when running `runtime/check-rexglue-boot.sh`
to time seven rounds of two million lookups over 64 warmed addresses.
Compare medians on the same machine. This isolates dispatch cost and
does not measure whole-frame performance.

Open http://127.0.0.1:8080 and select the base package and Title Update 3.
The private Wasm module contains translated guest functions. Keep it outside
the repository and Pages. The browser mounts the extracted files in memory,
runs the guest entry point and reports swap calls and controller polls.
The GPU service handles guest synchronization. The live WebGPU path
renders screen-space quads and indexed triangle strips. Auto adjusts the
resolution from 180p to 720p. A fixed preset locks it for the session.
Opaque armor and floor shaders allow early depth rejection. Scenery
retains the alpha test for fences and other cutouts.

Enable **Графіка → Швидкий режим** before starting to simplify background
lighting and sample one mip level per texture lookup. This retains bilinear
filtering within that level, robot lighting, floor contact shadows and
the selected resolution policy. The default keeps trilinear filtering
and detailed arena lighting above 360p. Both paths use the existing PPC32
ZIP. No replacement runtime is required for the v33 launcher.

The guest coordinate space and touch mappings stay unchanged. The status shows browser frames submitted per
second. Guest swap requests are counted separately. For software adapters that fail to
present a WebGPU canvas, open http://127.0.0.1:8080/?readback to copy
the offscreen WebGPU result through a 2D canvas. Stop the session with the stop button.
Keyboard controls are arrows, Enter, Escape, Z/X/A/S and Q/E. A standard
Gamepad API controller or the on-screen buttons also feed player one.

### Browser platform primitives

`runtime/rexglue-wasm-platform.patch` recognizes Emscripten as a separate
platform in the pinned SDK, avoids native code-model flags and X11 build
dependencies, and adds a monotonic clock, compiler atomics and Asyncify
fibers. Run
`runtime/check-platform.sh /path/to/rexglue-sdk` after initializing its
`thirdparty/fmt` submodule. The test runs the actual SDK clock and exercises
shared atomic increments from two WebAssembly threads. It suspends
and resumes a fiber with its C++ call stack intact and checks read and
close operations on a local socket descriptor. Actions runs this test
for both 32-bit and 64-bit WebAssembly.

`runtime/check-threading.sh /path/to/rexglue-sdk` uses the SDK's actual
thread implementation. Initialize its `thirdparty/cli11`, `thirdparty/fmt`,
`thirdparty/spdlog` and `thirdparty/tomlplusplus` submodules first. The
test checks that a worker has a stable thread ID, drains queued callbacks
in order during alertable waits, and can suspend and resume itself through
the thread state condition variable. The browser backend rejects suspension
of a different running worker until the guest exposes cooperative safe
points. Actions builds the SDK runtime as a wasm32 static archive with Vulkan
disabled, using `runtime/rexglue-wasm-runtime.patch` after the platform and
codegen patches, then runs the boot check with the paged allocator.

`runtime/check-dynlib.sh /path/to/rexglue-sdk` builds a small WebAssembly side
module and calls an exported function through ReXGlue's `DynamicLibrary`.
To use this loader, build the host with Emscripten's `MAIN_MODULE` setting and
give `Load` the path of a WebAssembly side module in its filesystem.

### Audio dependencies

`runtime/build-ffmpeg-wasm32.sh /path/to/rexglue-sdk /path/to/output` builds
the pinned FFmpeg submodule with Emscripten and verifies that the resulting
`wasm32` libraries contain the XMA decoder. Use Node.js 24 or newer for
the check. Set `REXGLUE_WEB_FFMPEG_ROOT` to that output directory when
configuring the WebAssembly SDK with CMake.

### SDL browser surface

The WebAssembly SDL window exposes a `WebCanvasSurface` with its canvas
selector and physical pixel dimensions. The bridge in `graphics/surface`
can upload an already-rendered RGBA8 frame from Wasm memory and present it
on that canvas. The live SDK runtime still needs a browser graphics provider
to render the game's frames.

With Emscripten 4.0.10, the patched SDK and its wasm32 SDL3 archive, build
the standalone diagnostic from the `web` directory:

```sh
graphics/surface/build-smoke-test.sh /path/to/rexglue-sdk /path/to/libSDL3.a
python3 -m http.server --directory graphics/surface/build 8080
```

Open `http://localhost:8080/smoke.html` in a browser with WebGPU.
The diagnostic checks canvas pixels after sending test
frames with padded rows and a change in resolution. GitHub Actions
publishes the same build as `browser-sdl-webgpu-smoke-test`.

## WebGPU presentation

After running `graphics/build-smoke-test.sh`, serve its output and open
`smoke.html?readback` to include a synthetic live-frame test. It checks
the orientation and depth of two overlapping strips, skips an invalid
index and verifies that a screen-space quad still appears above them.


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
Title Update 3. The capture replay pipeline can bind shaders, textures and
constants for individual draws given a shader pair and vertex layout.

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
to check a shaded pixel after two WebGPU passes. The fixture uses a
captured texture identity and per-draw vertex, fragment and boolean
constants. The second pass samples a copy of the first pass's output.

`createCaptureReader().renderOperations()` emits render-target changes,
viewport and clear commands, draw indices and resolve records in capture
order. It pairs the draw records with dispatcher and callback commands.
This sequence supports replay diagnostics. The renderer still needs the
vertex formats and attachment mappings for an actual frame.

`graphics/replay/draw.mjs` builds a WebGPU pipeline from the binding
manifests produced by the shader translator. Supply the shader modules,
vertex layout and render pipeline state to `createCapturePipeline`.
Its `upload` method takes the decoded draw and a synchronous
`resolveTexture` callback that maps the captured texture ID and hash to
a `GPUTextureView`. Upload before decoding the next draw and keep its
buffers until the commands using them have been submitted. The caller
owns the textures and provides any shader-specific shared constants.

Use `geometry(operation.index, operation.command)` for draw operations.
When snapshots are missing, the reader reconstructs constant banks from
the frame seeds and preceding float register writes. Boolean constants
fall back to the frame seed. Calling `geometry(index)` alone preserves
missing snapshots as null.

`capturePipelineState(draw, { colorFormat, depthFormat, useCull })`
translates primitive, blend and depth state for a single color attachment.
Supply a depth format when the pass has a depth attachment. Culling is
opt-in and returns null for a draw with both faces culled. Full-frame
replay still requires automatic vertex layouts and render target mapping.

### Launcher and room setup

The launcher prepares packages after file selection.
Press **Play** to start the guest. Changing a file discards the prepared data.
Pages also requires a verified private SteelArena-2P-PPC32.zip, SteelArena-2P-PPC.zip, SteelArena-2P-LTO.zip, SteelArena-2P-O3.zip or ReCompiled-Steel-2P.zip (or the previous single-controller ReCompiled-Steel-Play-Lobby.zip) for Play.
The loader pins its SHA-256 before extracting any modules, keeps the archive in memory
and launches the workers from local blob URLs. Never upload this ZIP to Pages.
Select the diagnostic checkbox to test packages and WebGPU without a guest archive.

Run `python3 serve.py --lobby` in the private output directory with Node.js 22+
to start the launcher and a loopback lobby on port 43911. Loopback links work
on the same device only. To invite another device, deploy just the standalone
lobby behind HTTPS with WebSocket upgrades enabled for /room. Never serve the
private launcher directory publicly. Set LOBBY_ORIGINS to a comma-separated
list of exact additional launcher origins, e.g. `http://127.0.0.1:8080,https://proeaz9-collab.github.io`.
Enter the lobby's HTTPS origin in the launcher. Invites point to the standalone
lobby. Both players can mark themselves ready. Leaving resets readiness.
### Remote play (experimental)

Use an updated lobby server and launcher. The host imports their own game, TU3
and verified 2P archive, starts Play, creates a room and sends the link. The
guest needs only the link and a nickname. Both press **Я готовий**. The host
presses **Почати спільну гру**. Select Match Modes → Multiplayer on the host,
then press Start on the guest at robot selection. Guest keyboard mappings are
the P1 keys below, routed to P2. Leaving or cancelling readiness ends sharing.

WebRTC uses a direct video track (up to 60 fps) and an ordered data channel.
It uses Google STUN, with no TURN service. If direct connections fail, stop
sharing and select **Через сервер лобі** before restarting. This sends JPEG
frames (960×540, at most 24 fps) and P2 input via the lobby. Use only a trusted
HTTPS server and trusted friends. The relay operator can see frames and inputs.
Neither mode transfers packages or audio. A single host simulation avoids
divergent matches. Performance depends on the host, encoder and network.
GitHub Pages alone cannot host the Node service.

### Two local players

Choose Match Modes → Multiplayer, then press P2 Start on the robot screen.
The 2P module creates two independent input slots. Use the two touch panels,
two standard gamepads, or a shared keyboard.

| Player | Directions | Start / Back | A B X Y | LB RB | LT RT |
| --- | --- | --- | --- | --- | --- |
| P1 | Arrows | Enter / Esc | Z X A S | Q E | W R |
| P2 | I J K L | P / Backspace | V B N M | U O | Y H |

This mode runs in one browser. It does not use the lobby transport.

### Guest memory microbenchmark

From `web/` with Emscripten active, run

```sh
em++ -std=c++23 -O3 -flto -pthread -fexceptions -sALLOW_MEMORY_GROWTH=1 \
  runtime/guest_memory.cpp runtime/guest_memory_bench.cpp -o /tmp/steel-memory.js
node /tmp/steel-memory.js
```

Compare the medians for each working set using the same machine and Node
version. The benchmark discards the first iteration and checks the sum of
three million loads per run. Frame rate includes many other costs.
