#!/usr/bin/env bash
set -euo pipefail

runtime="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$runtime/guest-optimization.sh"
src="$runtime/../../src"
sdk="$(cd -- "${1:?Provide the patched wasm32 SDK checkout}" && pwd)"
ffmpeg="$(cd -- "${2:?Provide the wasm32 FFmpeg directory}" && pwd)"
generated="$(cd -- "${3:?Provide the private generated/default_final directory}" && pwd)"
output="${4:?Provide a private output directory outside the repository}"
mkdir -p -- "$output"
output="$(cd -- "$output" && pwd -P)"
root="$(cd -- "$runtime/../.." && pwd -P)"
if [[ "$output" == "$root" || "$output" == "$root/"* ]]; then
    echo "Choose an output directory outside the repository for game-specific Wasm." >&2
    exit 1
fi
# This title runs on pthreads and does not import SwitchToFiber. Keep the
# general SDK and diagnostic build capable of unwinding fiber switches.
async_flags=(-sASYNCIFY=1 -sASYNCIFY_IGNORE_INDIRECT=1)
if [[ "${STEEL_GUEST_PROFILE:-release}" == release ]]; then
    async_flags=(-sASYNCIFY=0)
fi
sdk_lib="$sdk/out/web-wasm32"
web="$runtime/../setup"
"$web/build.sh" "$output"
cp -- "$web/serve.py" "$web/controller.mjs" "$output/"
objects="$(mktemp -d)"
trap 'rm -rf -- "$objects"' EXIT
# Stock 0.10.0 emits native address expressions. Preserve the original
# generated sources for other targets and only rewrite the temporary copy.
if grep -q '^#define REX_RAW_ADDR(x)' "$generated/realsteel_pch.h"; then
    python3 "$runtime/prepare-guest.py" "$generated" "$objects/generated"
    generated="$objects/generated"
fi
flags=(-std=c++23 "${guest_optimization[@]}" -msimd128 -fexceptions -pthread -sMEMORY64=0
    -DREXGLUE_WASM_PAGED_MEMORY=1 -DREXGLUE_WEB_GUEST_MEMORY=1
    -I"$runtime" -I"$generated" -I"$src"
    -isystem "$sdk/thirdparty/xxHash" -isystem "$sdk/include" -isystem "$sdk/thirdparty/simde"
    -isystem "$sdk/thirdparty/fmt/include" -isystem "$sdk/thirdparty/spdlog/include"
    -isystem "$sdk/thirdparty/tomlplusplus/include")
printf '%s\0' "$generated"/*.cpp | xargs -0 -n1 -P "${JOBS:-4}" bash -c '
    dir=$1
    shift
    source_file=${!#}
    "${EMXX:-em++}" "$@" -c -o "$dir/$(basename "$source_file").o"
' _ "$objects" "${flags[@]}"
"${EMXX:-em++}" "${flags[@]}" -g2 -sSTACK_SIZE=2097152 -sDEFAULT_PTHREAD_STACK_SIZE=2097152 \
    -sPTHREAD_POOL_SIZE=12 -sPROXY_TO_PTHREAD=1 "${async_flags[@]}" \
    -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1 -sENVIRONMENT=web,worker \
    -sEXPORTED_RUNTIME_METHODS=FS,HEAPU8 -sMODULARIZE=1 -sEXPORT_ES6=1 \
    "$src/realsteel_gpu.cpp" "$src/realsteel_perf.cpp" "$runtime/guest_entry.cpp" "$runtime/live_draw.cpp" "$objects/"*.o \
    "$sdk_lib/"{librexruntime.a,libSDL3.a,libfmt.a,libspdlog.a,libxxhash.a,libaes128.a,libmspack.a,libo1heap.a} \
    "$ffmpeg/lib/"{libavcodec.a,libavutil.a} -o "$output/guest.mjs"
"$runtime/../graphics/build-smoke-test.sh" "$objects/decoder"
cp -- "$objects/decoder/"{load-texture.mjs,texture_decoder.mjs,texture_decoder.wasm} \
    "$runtime/../graphics/live.mjs" "$output/"
printf 'export const includesRuntime = true\nexport const includesGuest = true\n' > "$output/runtime-config.mjs"
bash "$web/bundle-lobby.sh" "$output"
if [[ "${STEEL_GUEST_PROFILE:-release}" == release ]]; then
    if grep -q 'emscripten_fiber_swap' "$output/guest.mjs"; then
        echo "Guest requires fiber switching. Use STEEL_GUEST_PROFILE=diagnostic." >&2
        exit 1
    fi
    python3 "$runtime/package-guest.py" "$output"
fi
