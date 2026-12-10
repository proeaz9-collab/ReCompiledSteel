#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sdk_dir="${1:?Provide a ReXGlue SDK Git checkout}"
sdk_rev=509ed5bffcffefbdf77ad7132db8dbc2dd570b32
output_dir="${2:-$script_dir/build}"
fmt_dir="$sdk_dir/thirdparty/fmt"
fmt_rev="$(git -C "$sdk_dir" rev-parse "$sdk_rev:thirdparty/fmt")"
if [[ "$(git -C "$fmt_dir" rev-parse HEAD)" != "$fmt_rev" ]]; then
    echo "Initialize the fmt submodule at the pinned ReXGlue revision." >&2
    exit 1
fi
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT

git -C "$sdk_dir" archive "$sdk_rev" CMakeLists.txt include/rex \
    src/core src/ui/CMakeLists.txt src/ui/renderdoc_api.cpp src/ui/window_sdl.cpp thirdparty/CMakeLists.txt |
    tar -x -C "$work_dir"
(
    cd "$work_dir"
    git apply "$script_dir/rexglue-wasm-platform.patch"
)

mkdir -p -- "$output_dir"
"${EMXX:-em++}" -std=c++23 -Wall -Wextra -Werror -O2 -pthread -sPTHREAD_POOL_SIZE=1 -sASYNCIFY=1 \
    -sENVIRONMENT=node -isystem "$work_dir/include" -isystem "$fmt_dir/include" \
    "$work_dir/src/core/"{atomic_posix.cpp,clock_posix.cpp,fiber_web.cpp,socket_posix.cpp} \
    "$script_dir/rexglue_platform_test.cpp" \
    -o "$output_dir/rexglue_platform_test.cjs"
node "$output_dir/rexglue_platform_test.cjs"
