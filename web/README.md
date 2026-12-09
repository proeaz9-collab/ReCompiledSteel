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

The memory backend is independent of ReXGlue for now. The upstream SDK's
`rex::memory::Memory` and generated code still assume contiguous native
memory mappings. Integration requires updating scalar, SIMD and raw-pointer
accesses, implementing the guest allocator and MMIO, and adapting the SDK's
host platform and threading. A runnable game additionally needs a browser
graphics backend and browser netplay.
