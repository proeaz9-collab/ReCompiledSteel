#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
output_dir="${1:-$script_dir/build}"
mkdir -p -- "$output_dir"

"${EMXX:-em++}" -std=c++23 -Wall -Wextra -Werror -O2 -sALLOW_MEMORY_GROWTH=1 \
    "$script_dir/guest_memory.cpp" "$script_dir/guest_memory_test.cpp" \
    -o "$output_dir/guest_memory_test.html"
node "$output_dir/guest_memory_test.js"
