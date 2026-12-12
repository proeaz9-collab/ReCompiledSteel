#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd -- "$script_dir/../.." && pwd)"
output_dir="${1:-$script_dir/build}"
mkdir -p -- "$output_dir"

"${EMXX:-em++}" -std=c++23 -Wall -Wextra -Werror -O2 -msimd128 \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web,node -sALLOW_MEMORY_GROWTH=1 \
    -sEXPORTED_FUNCTIONS='["_malloc","_free"]' \
    -sEXPORTED_RUNTIME_METHODS='["HEAPU8"]' \
    -I "$root/tools/replayer" "$root/tools/replayer/texture_decode.cpp" "$script_dir/texture_decoder.cpp" \
    -o "$output_dir/texture_decoder.mjs"

cp -- "$script_dir/"{load-texture.mjs,presenter.mjs,smoke.html,smoke.mjs,fixture.mjs,live.mjs,live-smoke.mjs} "$output_dir/"
node "$output_dir/smoke.mjs"
