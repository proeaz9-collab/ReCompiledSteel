#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sdk_dir="$(cd -- "${1:?Provide a ReXGlue SDK Git checkout}" && pwd)"
sdk_rev=509ed5bffcffefbdf77ad7132db8dbc2dd570b32
output_dir="${2:-$script_dir/build}"
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT

for dependency in cli11 fmt spdlog tomlplusplus; do
    dependency_dir="thirdparty/$dependency"
    expected="$(git -C "$sdk_dir" rev-parse "$sdk_rev:$dependency_dir")"
    if [[ "$(git -C "$sdk_dir/$dependency_dir" rev-parse HEAD)" != "$expected" ]]; then
        echo "Initialize $dependency at the pinned ReXGlue revision." >&2
        exit 1
    fi
done

git -C "$sdk_dir" archive "$sdk_rev" CMakeLists.txt include/rex src/core src/ui/CMakeLists.txt src/ui/renderdoc_api.cpp src/ui/window_sdl.cpp thirdparty/CMakeLists.txt |
    tar -x -C "$work_dir"
(
    cd "$work_dir"
    git apply "$script_dir/rexglue-wasm-platform.patch"
)

mkdir -p -- "$output_dir"
"${EMXX:-em++}" -std=c++23 -O1 -pthread -sPTHREAD_POOL_SIZE=1 -sENVIRONMENT=node \
    -DFMT_HEADER_ONLY -DSPDLOG_FMT_EXTERNAL -isystem "$work_dir/include" \
    -isystem "$sdk_dir/thirdparty/fmt/include" -isystem "$sdk_dir/thirdparty/spdlog/include" \
    -isystem "$sdk_dir/thirdparty/cli11/include" -isystem "$sdk_dir/thirdparty/tomlplusplus/include" \
    -isystem "$sdk_dir/thirdparty/disruptorplus/include" \
    "$work_dir/src/core/"{clock.cpp,clock_posix.cpp,cvar.cpp,logging.cpp,threading_posix.cpp,timer_queue.cpp,platform/env_posix.cpp} \
    "$script_dir/rexglue_threading_test.cpp" -o "$output_dir/rexglue_threading_test.cjs"
node "$output_dir/rexglue_threading_test.cjs"
