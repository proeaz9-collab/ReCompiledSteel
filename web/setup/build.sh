#!/usr/bin/env bash
set -euo pipefail
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd -- "$script_dir/../.." && pwd)"
output_dir="${1:-$script_dir/build}"
zip_library="$root/web/node_modules/@zip.js/zip.js"
if [[ ! -f "$zip_library/index.min.js" ]]; then
    echo "Install the browser dependencies with npm ci in web/." >&2
    exit 1
fi
mkdir -p -- "$output_dir"

"${EMXX:-em++}" -std=c++23 -O2 -fexceptions -Wall -Wextra -Werror \
    --no-entry -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker \
    -sFORCE_FILESYSTEM=1 -sALLOW_MEMORY_GROWTH=1 -lworkerfs.js \
    -sEXPORTED_RUNTIME_METHODS='["FS","UTF8ToString"]' \
    -I "$root/tools/setup" "$root/tools/setup/"{install.cpp,stfs.cpp} "$script_dir/installer.cpp" \
    -o "$output_dir/installer.mjs"

cp -- "$script_dir/"{worker.mjs,arena.webp,display-cyrillic.woff2,display-latin.woff2,font-OFL.txt} "$output_dir/"
bash "$script_dir/assemble.sh" "$output_dir"
cp -- "$zip_library/index.min.js" "$output_dir/zip.mjs"
cp -- "$zip_library/LICENSE" "$output_dir/zip-LICENSE.txt"

runtime_dir="${2:-}"
if [[ -n "$runtime_dir" ]]; then
    cp -- "$runtime_dir/"{rexglue-boot-compat.mjs,rexglue-boot-compat.wasm} "$script_dir/"{serve.py,pages-isolation.js} "$output_dir/"
    cp -- "$script_dir/runtime-readme.md" "$output_dir/README.md"
    "$root/web/graphics/replay/build-smoke-test.sh" "$output_dir/replay"
    printf 'export const includesRuntime = true\n' > "$output_dir/runtime-config.mjs"
else
    printf 'export const includesRuntime = false\n' > "$output_dir/runtime-config.mjs"
fi
