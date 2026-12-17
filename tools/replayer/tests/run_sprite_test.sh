#!/usr/bin/env bash
# Requires glslangValidator, a C++23 compiler, Vulkan headers, Volk and a
# Vulkan driver with descriptor indexing. No game files are needed.
set -eu
: "${VOLK_DIR:?Set VOLK_DIR to the directory with volk.h and volk.c}"
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
for stage in vert frag; do
  glslangValidator -V "$root/tests/sprite.$stage" -o "sprite.$stage.spv"
done
"${CC:-cc}" -I"$VOLK_DIR" -c "$VOLK_DIR/volk.c" -o volk.o
"${CXX:-c++}" -std=c++23 -O1 -pthread -I"$root" -I"$VOLK_DIR" \
  "$root/tests/metal_sprite_test.cpp" "$root"/{capture_format,vk_backend,texture_decode}.cpp \
  volk.o -ldl -o sprite-test
./sprite-test > run.log 2>&1 || { cat run.log; exit 1; }
if grep -E 'Validation Error|SYNC-HAZARD' run.log; then exit 1; fi
grep -E 'PASS |sample mask' run.log
