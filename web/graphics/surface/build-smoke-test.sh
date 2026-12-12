#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sdk_dir="$(cd -- "${1:?Provide the patched ReXGlue SDK checkout}" && pwd)"
sdl_library="${2:?Provide the wasm32 SDL3 archive}"
output_dir="${3:-$script_dir/build}"
mkdir -p -- "$output_dir"

"${EMXX:-em++}" -std=c++23 -O1 -Wall -Wextra -Werror -sMEMORY64=0 --no-entry \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web -sALLOW_MEMORY_GROWTH=1 \
    -sEXPORTED_RUNTIME_METHODS='["HEAPU8","requestFullscreen"]' \
    -isystem "$sdk_dir/include" -isystem "$sdk_dir/thirdparty/sdl3/include" \
    "$script_dir/frame_bridge.cpp" "$script_dir/smoke.cpp" "$sdl_library" -o "$output_dir/canvas.mjs"

cp -- "$script_dir/"{frame_bridge.mjs,smoke.html,smoke.mjs} "$script_dir/../presenter.mjs" "$output_dir/"
