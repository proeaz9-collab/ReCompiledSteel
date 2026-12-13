#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
sdk_dir="$(cd -- "${1:?Provide the patched SDK checkout}" && pwd)"
ffmpeg_dir="$(cd -- "${2:?Provide the wasm32 FFmpeg directory}" && pwd)"
output_dir="${3:?Provide the output directory}"
mkdir -p -- "$output_dir"
sdk_lib="$sdk_dir/out/web-wasm32"

flags=(-O1)
if [[ "${STEEL_BENCH_DISPATCH:-0}" == 1 ]]; then
    flags=(-O3 -flto -sASYNCIFY_IGNORE_INDIRECT=1 -DSTEEL_BENCH_DISPATCH=1)
fi
"${EMXX:-em++}" -std=c++23 "${flags[@]}" -sMEMORY64=0 -msimd128 -fexceptions -pthread \
    -sPTHREAD_POOL_SIZE=2 -sPROXY_TO_PTHREAD=1 -sASYNCIFY=1 -sEXIT_RUNTIME=1 \
    -sALLOW_MEMORY_GROWTH=1 -sENVIRONMENT=node,web,worker \
    -sEXPORTED_RUNTIME_METHODS=FS \
    -isystem "$sdk_dir/include" -isystem "$sdk_dir/thirdparty/simde" \
    -isystem "$sdk_dir/thirdparty/fmt/include" -isystem "$sdk_dir/thirdparty/spdlog/include" \
    -isystem "$sdk_dir/thirdparty/tomlplusplus/include" \
    -DREXGLUE_WEB_GUEST_MEMORY=1 "$script_dir/rexglue_boot_test.cpp" \
    "$sdk_lib/librexruntime.a" "$sdk_lib/libSDL3.a" "$sdk_lib/libfmt.a" "$sdk_lib/libspdlog.a" \
    "$sdk_lib/libxxhash.a" "$sdk_lib/libaes128.a" "$sdk_lib/libmspack.a" "$sdk_lib/libo1heap.a" \
    "$ffmpeg_dir/lib/libavcodec.a" "$ffmpeg_dir/lib/libavutil.a" \
    -o "$output_dir/rexglue-boot-compat.mjs"

cp -- "$script_dir/rexglue_boot.html" "$output_dir/index.html"
node - "$output_dir/rexglue-boot-compat.mjs" <<'JS'
const { pathToFileURL } = require('node:url')

import(pathToFileURL(process.argv[2])).then(({ default: boot }) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Runtime boot test timed out')), 20000)
  const fail = reason => {
    clearTimeout(timer)
    reject(new Error(String(reason)))
  }
  boot({
    onAbort: fail,
    onExit(status) {
      clearTimeout(timer)
      if (status === 0) resolve()
      else fail(`Runtime boot test exited with status ${status}`)
    },
  }).catch(fail)
})).catch(error => {
  console.error(error)
  process.exit(1)
})
JS
