#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sdk_dir="${1:?Provide a ReXGlue SDK Git checkout}"
sdk_rev=509ed5bffcffefbdf77ad7132db8dbc2dd570b32
output_dir="${2:-$script_dir/build}"
work_dir="$(mktemp -d)"
trap 'rm -rf -- "$work_dir"' EXIT

git -C "$sdk_dir" archive "$sdk_rev" CMakeLists.txt include/rex src/core src/ui/CMakeLists.txt src/ui/renderdoc_api.cpp src/ui/window_sdl.cpp thirdparty/CMakeLists.txt \
    | tar -x -C "$work_dir"
(
    cd "$work_dir"
    git apply "$script_dir/rexglue-wasm-platform.patch"
)

mkdir -p -- "$output_dir"
compiler="${EMXX:-em++}"
"$compiler" -std=c++23 -Wall -Wextra -Werror -DREX_TEST_SIDE_MODULE \
    -sSIDE_MODULE=2 -sEXPORTED_FUNCTIONS='["_rex_test_increment"]' \
    "$script_dir/rexglue_dynlib_test.cpp" -o "$work_dir/rex_test_side.wasm"
"$compiler" -std=c++23 -Wall -Wextra -Werror -sMAIN_MODULE=2 -sENVIRONMENT=node \
    --embed-file "$work_dir/rex_test_side.wasm@/rex_test_side.wasm" -isystem "$work_dir/include" \
    "$work_dir/src/core/dynlib_posix.cpp" "$script_dir/rexglue_dynlib_test.cpp" \
    -o "$output_dir/rexglue_dynlib_test.cjs"
node "$output_dir/rexglue_dynlib_test.cjs"
