#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
source "$script_dir/guest-optimization.sh"
sdk_dir="${1:?Provide a ReXGlue SDK Git checkout}"
sdk_rev=509ed5bffcffefbdf77ad7132db8dbc2dd570b32
output_dir="${2:-$script_dir/build}"
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT
simde_dir="$(cd -- "$sdk_dir/thirdparty/simde" && pwd)"
simde_rev="$(git -C "$sdk_dir" rev-parse "$sdk_rev:thirdparty/simde")"
if [[ "$(git -C "$simde_dir" rev-parse HEAD)" != "$simde_rev" ]]; then
    echo "Initialize the SIMDe submodule at the pinned ReXGlue revision." >&2
    exit 1
fi

# Work on the pinned sources without modifying the caller's checkout.
git -C "$sdk_dir" archive "$sdk_rev" CMakeLists.txt include/rex resources/templates src/codegen/builders \
    src/core src/ui/CMakeLists.txt src/ui/renderdoc_api.cpp src/ui/window_sdl.cpp thirdparty/CMakeLists.txt |
    tar -x -C "$work_dir"
(
    cd "$work_dir"
    git apply "$script_dir/rexglue-wasm-platform.patch"
    git apply "$script_dir/rexglue-wasm-codegen.patch"
)

python3 - "$work_dir/resources/templates/codegen" "$work_dir/rexglue_test_macros.h" <<'PY'
from pathlib import Path
import sys

templates, output = map(Path, sys.argv[1:])
pch = (templates / 'pch_h.inja').read_text()
guest_memory = pch.split('// Memory Access\n', 1)[1].split('// Function Dispatch\n', 1)[0]
indirect_call = (templates / '_indirect_call.inja').read_text()
output.write_text(guest_memory + indirect_call)
PY

mkdir -p -- "$output_dir"
"${EMXX:-em++}" -std=c++23 -Wall -Wextra -Werror "${guest_optimization[@]}" -msimd128 -fexceptions -DREXGLUE_WASM_PAGED_MEMORY \
    -isystem "$work_dir/include" -isystem "$simde_dir" -I "$work_dir" -I "$script_dir" \
    "$script_dir/guest_memory.cpp" "$work_dir/src/core/seh_web.cpp" "$script_dir/rexglue_memory_test.cpp" \
    -o "$output_dir/rexglue_memory_test.html"
node "$output_dir/rexglue_memory_test.js"
